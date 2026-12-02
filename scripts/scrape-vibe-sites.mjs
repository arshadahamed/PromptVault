/**
 * Multi-source Vibe Coding prompt & image scraper → PromptVault Supabase + Cloudflare R2
 *
 * Sources (all publicly accessible, free, unauthenticated, respecting robots.txt):
 *   1. VibeFather (`github.com/liyupi/awesome-vibe-coding-websites`, CC BY-NC 4.0)
 *      - Strictly filters `access === "free"` (243+ original website templates)
 *      - Full exact website build prompt (`prompt.md`), multi-variant WebP screenshots, live demo URL
 *   2. VibePrompts.dev (`https://vibeprompts.dev/`)
 *      - 221+ Tailwind CSS & HTML UI layout prompts
 *      - Full AI prompt + ready-to-paste HTML/JS source code + AVIF preview screenshot
 *
 * Usage:
 *   node scripts/scrape-vibe-sites.mjs [--source=all|vibefather|vibeprompts] [--limit=N] [--dry-run]
 */

import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { createClient } from '@supabase/supabase-js';
import { S3Client, PutObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import {
  loadEnv,
  loadExistingSourceIds,
  makeIdSequencer,
  gradientForId,
  withBackoff,
  writeSyncLog,
} from './scrape-meigen.mjs';

const VF_RAW_BASE = 'https://raw.githubusercontent.com/liyupi/awesome-vibe-coding-websites/main';
const VP_ORIGIN = 'https://vibeprompts.dev';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36';

const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const CONCURRENCY = 8;
const FLUSH_EVERY = 24;

function parseCliArgs(argv) {
  const out = { source: 'all', limit: Infinity, dryRun: false };
  for (const a of argv) {
    if (a === '--dry-run') out.dryRun = true;
    else if (a.startsWith('--source=')) out.source = a.slice('--source='.length).toLowerCase();
    else if (a.startsWith('--limit=')) {
      const n = parseInt(a.slice('--limit='.length), 10);
      if (Number.isFinite(n) && n > 0) out.limit = n;
    }
  }
  if (!['all', 'vibefather', 'vibeprompts'].includes(out.source)) {
    throw new Error(`Invalid --source=${out.source} (use all|vibefather|vibeprompts)`);
  }
  return out;
}

function sanitizeKeySlug(id) {
  return String(id || '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'item';
}

function isSafeHttpsUrl(raw) {
  if (!raw || typeof raw !== 'string') return false;
  try {
    return new URL(raw.trim()).protocol === 'https:';
  } catch {
    return false;
  }
}

function decodeHtmlEntities(str) {
  if (!str) return '';
  return str
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&mdash;/g, '—')
    .replace(/&ndash;/g, '–')
    .replace(/&amp;/g, '&');
}

function inferImageExtAndMime(url, contentType = '') {
  const ct = contentType.toLowerCase();
  const clean = (url || '').split(/[?#]/)[0].toLowerCase();
  if (ct.includes('image/avif') || clean.endsWith('.avif')) return { ext: 'avif', mime: 'image/avif' };
  if (ct.includes('image/webp') || clean.endsWith('.webp')) return { ext: 'webp', mime: 'image/webp' };
  if (ct.includes('image/png') || clean.endsWith('.png')) return { ext: 'png', mime: 'image/png' };
  if (ct.includes('image/gif') || clean.endsWith('.gif')) return { ext: 'gif', mime: 'image/gif' };
  return { ext: 'jpg', mime: 'image/jpeg' };
}

async function r2KeyExists(r2, bucket, key) {
  try {
    await r2.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return true;
  } catch {
    return false;
  }
}

async function mirrorImageToR2(r2, { bucket, publicBase, keyPrefix, sourceUrl, dryRun }) {
  if (!sourceUrl || !isSafeHttpsUrl(sourceUrl)) return '';
  const guess = inferImageExtAndMime(sourceUrl);
  const guessedKey = `${keyPrefix}.${guess.ext}`;
  if (dryRun) return `${publicBase}/${guessedKey}`;

  try {
    if (await r2KeyExists(r2, bucket, guessedKey)) {
      return `${publicBase}/${guessedKey}`;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    let res;
    try {
      res = await fetch(sourceUrl, { signal: controller.signal, headers: { 'User-Agent': UA } });
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) return '';

    const lenHeader = Number(res.headers.get('content-length') || '0');
    if (lenHeader > MAX_IMAGE_BYTES) {
      try { await res.body?.cancel(); } catch {}
      return sourceUrl;
    }

    const { ext, mime } = inferImageExtAndMime(sourceUrl, res.headers.get('content-type') || '');
    const finalKey = `${keyPrefix}.${ext}`;

    if (finalKey !== guessedKey && (await r2KeyExists(r2, bucket, finalKey))) {
      try { await res.body?.cancel(); } catch {}
      return `${publicBase}/${finalKey}`;
    }

    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0 || buf.length > MAX_IMAGE_BYTES) return '';

    await r2.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: finalKey,
        Body: buf,
        ContentType: mime,
        CacheControl: 'public, max-age=31536000, immutable',
      })
    );
    return `${publicBase}/${finalKey}`;
  } catch (err) {
    console.warn(`\n  ⚠ R2 upload fallback (${keyPrefix}): ${err.message}`);
    return sourceUrl;
  }
}

// ─── Source 1: VibeFather (awesome-vibe-coding-websites) ──────────────────────

function mapVibeFatherModel(item) {
  const firstDemo = Array.isArray(item.demos) ? item.demos[0] : null;
  const tool = String(firstDemo?.tool || '').toLowerCase();
  const model = String(firstDemo?.model || '').toLowerCase();
  if (tool.includes('cursor')) return 'Cursor';
  if (model.includes('claude')) return 'Claude';
  if (model.includes('gemini')) return 'Gemini';
  if (model.includes('gpt')) return 'ChatGPT';
  return 'Claude';
}

function buildVibeFatherTags(item) {
  const tags = [];
  const add = (t) => {
    const clean = String(t || '').trim().slice(0, 40);
    if (!clean) return;
    if (!tags.some((x) => x.toLowerCase() === clean.toLowerCase())) tags.push(clean);
  };

  const stack = String(item.stack || '');
  if (/\bnext\.?js\b/i.test(stack)) add('Next.js');
  if (/\breact\b/i.test(stack)) add('React');
  if (/\btailwind\b/i.test(stack)) add('Tailwind CSS');
  if (/\bmotion\b|\bframer\b/i.test(stack)) add('Framer Motion');
  if (/\bgsap\b/i.test(stack)) add('GSAP');
  if (/\bthree\b|\bwebgl\b/i.test(stack) || (item.effects || []).includes('3d')) {
    add('Three.js');
    add('3D / WebGL');
  }
  if (/vanilla css|html/i.test(stack) && !tags.includes('React')) add('HTML/CSS');

  for (const t of item.types || []) {
    if (t === 'landing-page') add('Landing Page');
    else if (t === 'dashboard') add('Dashboard');
    else if (t === 'portfolio') add('Portfolio');
    else if (t === 'saas') add('SaaS UI');
    else if (t === 'ecommerce' || t === 'store') add('E-commerce');
    else if (t) add(t.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()));
  }
  for (const s of item.styles || []) {
    if (s) add(s.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()));
  }

  return tags.slice(0, 8);
}

async function scrapeVibeFather({ seen, nextId, r2, R2_BUCKET, R2_PUBLIC_URL, limit, dryRun, flush }) {
  console.log('\n📦 [Source 1/2] VibeFather (awesome-vibe-coding-websites)…');
  const res = await fetch(`${VF_RAW_BASE}/data/templates.json`, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`VibeFather templates.json HTTP ${res.status}`);
  const allTemplates = await res.json();

  // Strictly filter to free templates (`access === 'free'`)
  const freeTemplates = allTemplates.filter(
    (t) => t && t.access === 'free' && typeof t.slug === 'string' && t.prompt
  );
  const candidates = freeTemplates
    .filter((t) => !seen.has(`vf_${t.slug}`))
    .slice(0, limit);

  console.log(
    `   Catalog: ${allTemplates.length} | Free: ${freeTemplates.length} | Unseen to ingest: ${candidates.length}`
  );

  let saved = 0;
  let uploaded = 0;
  let skipped = 0;
  const errors = [];
  const pending = [];
  let sample = null;

  for (let i = 0; i < candidates.length; i += CONCURRENCY) {
    const slice = candidates.slice(i, i + CONCURRENCY);
    const results = await Promise.all(
      slice.map(async (item) => {
        const sourceId = `vf_${item.slug}`;
        const keyBase = `vf_${sanitizeKeySlug(item.slug)}`;
        try {
          const promptText = await withBackoff(
            async () => {
              const pRes = await fetch(`${VF_RAW_BASE}/${item.prompt}`, { headers: { 'User-Agent': UA } });
              if (!pRes.ok) throw new Error(`prompt.md HTTP ${pRes.status}`);
              return (await pRes.text()).trim();
            },
            { maxAttempts: 3, baseMs: 1000 }
          );

          if (promptText.length < 40) {
            skipped++;
            return null;
          }

          const demoImages = Array.from(
            new Set(
              (item.demos || [])
                .map((d) => d?.image)
                .filter((u) => isSafeHttpsUrl(u))
            )
          ).slice(0, 3);

          if (demoImages.length === 0) {
            skipped++;
            return null;
          }

          const mirroredUrls = [];
          for (let imgIdx = 0; imgIdx < demoImages.length; imgIdx++) {
            const keyPrefix = imgIdx === 0 ? keyBase : `${keyBase}_${imgIdx + 1}`;
            const mirrored = await mirrorImageToR2(r2, {
              bucket: R2_BUCKET,
              publicBase: R2_PUBLIC_URL,
              keyPrefix,
              sourceUrl: demoImages[imgIdx],
              dryRun,
            });
            if (mirrored) {
              mirroredUrls.push(mirrored);
              if (mirrored.startsWith(R2_PUBLIC_URL)) uploaded++;
            }
          }

          const localImg = mirroredUrls[0] || '';
          if (!localImg) {
            skipped++;
            return null;
          }

          const { gradientFrom, gradientTo } = gradientForId(sourceId);
          return {
            source_id: sourceId,
            title: String(item.title || item.slug).trim(),
            prompt_text: promptText,
            image_url: demoImages[0],
            local_img: localImg,
            author_name: 'VibeFather',
            handle: '@vibefather',
            model: mapVibeFatherModel(item),
            tab: 'Vibe Coding',
            category: 'Vibe Coding',
            likes: 0,
            views: 0,
            gradient_from: gradientFrom,
            gradient_to: gradientTo,
            aspect_ratio: '16/9',
            featured: false,
            published: true,
            code_snippet: '',
            code_language: '',
            stack_tags: buildVibeFatherTags(item),
            gallery_images: mirroredUrls.slice(1),
            preview_url: isSafeHttpsUrl(item.url) ? item.url : '',
          };
        } catch (err) {
          errors.push(`vf:${item.slug}: ${err.message}`);
          return null;
        }
      })
    );

    for (const partial of results) {
      if (!partial) continue;
      const row = { id: nextId(), ...partial };
      seen.add(row.source_id);
      if (!sample) sample = row;
      pending.push(row);
    }

    if (!dryRun && pending.length >= FLUSH_EVERY) {
      const chunk = pending.splice(0, pending.length);
      await flush(chunk);
      saved += chunk.length;
    }

    process.stdout.write(
      `\r   VibeFather ${Math.min(i + CONCURRENCY, candidates.length)}/${candidates.length} | saved=${dryRun ? pending.length : saved + pending.length} | r2Imgs=${uploaded} | skipped=${skipped}   `
    );
  }

  if (!dryRun && pending.length > 0) {
    const chunk = pending.splice(0, pending.length);
    await flush(chunk);
    saved += chunk.length;
  } else if (dryRun) {
    saved = pending.length;
  }

  console.log(`\n   ✅ VibeFather done — saved=${saved}, r2Imgs=${uploaded}, skipped=${skipped}, errors=${errors.length}`);
  return { saved, uploaded, skipped, errors, sample };
}

// ─── Source 2: VibePrompts.dev ────────────────────────────────────────────────

const VP_CATEGORY_TAG_MAP = {
  auth: 'Auth UI',
  pricing: 'Pricing',
  features: 'Features',
  hero: 'Hero Section',
  cta: 'CTA Section',
  stats: 'Stats',
  nav: 'Navbar',
  testimonials: 'Testimonials',
  footer: 'Footer Section',
  faq: 'FAQ',
  dashboards: 'Dashboard',
  onboarding: 'Onboarding',
};

async function scrapeVibePrompts({ seen, nextId, r2, R2_BUCKET, R2_PUBLIC_URL, limit, dryRun, flush }) {
  console.log('\n📦 [Source 2/2] VibePrompts.dev (Tailwind UI Prompts + HTML Code)…');
  const smRes = await fetch(`${VP_ORIGIN}/sitemap.xml`, { headers: { 'User-Agent': UA } });
  if (!smRes.ok) throw new Error(`VibePrompts sitemap HTTP ${smRes.status}`);
  const sitemapXml = await smRes.text();

  const itemEntries = [...sitemapXml.matchAll(/<loc>([^<]+)<\/loc>/g)]
    .map((m) => m[1].trim())
    .map((url) => {
      try {
        const parts = new URL(url).pathname.split('/').filter(Boolean);
        if (parts.length === 2 && !['blog', 'contact', 'bonus'].includes(parts[0])) {
          return { url, cat: parts[0], slug: parts[1] };
        }
      } catch {}
      return null;
    })
    .filter(Boolean);

  const candidates = itemEntries
    .filter((e) => !seen.has(`vp_${e.slug}`))
    .slice(0, limit);

  console.log(
    `   Catalog: ${itemEntries.length} | Unseen to ingest: ${candidates.length}`
  );

  let saved = 0;
  let uploaded = 0;
  let skipped = 0;
  const errors = [];
  const pending = [];
  let sample = null;

  for (let i = 0; i < candidates.length; i += CONCURRENCY) {
    const slice = candidates.slice(i, i + CONCURRENCY);
    const results = await Promise.all(
      slice.map(async ({ url, cat, slug }) => {
        const sourceId = `vp_${slug}`;
        const keyBase = `vp_${sanitizeKeySlug(slug)}`;
        try {
          const html = await withBackoff(
            async () => {
              const r = await fetch(url, { headers: { 'User-Agent': UA } });
              if (!r.ok) throw new Error(`HTTP ${r.status}`);
              return r.text();
            },
            { maxAttempts: 3, baseMs: 1000 }
          );

          const codeMatches = [...html.matchAll(/<pre[^>]*>\s*<code[^>]*>([\s\S]*?)<\/code>\s*<\/pre>/gi)];
          if (codeMatches.length === 0) {
            skipped++;
            return null;
          }

          const promptText = decodeHtmlEntities(codeMatches[0][1]).trim();
          if (promptText.length < 40) {
            skipped++;
            return null;
          }

          const htmlSnippet = codeMatches[1] ? decodeHtmlEntities(codeMatches[1][1]).trim() : '';
          const jsSnippet = codeMatches[2] ? decodeHtmlEntities(codeMatches[2][1]).trim() : '';
          let codeSnippet = htmlSnippet;
          if (htmlSnippet && jsSnippet) {
            codeSnippet = `${htmlSnippet}\n\n<script>\n${jsSnippet}\n</script>`;
          }

          const rawName =
            html.match(/data-name="([^"]+)"/)?.[1] ||
            html.match(/<title>([^<—–|]+)/i)?.[1] ||
            slug.replace(/-/g, ' ');
          const title = decodeHtmlEntities(rawName).trim();

          const rawTag = html.match(/data-tag="([^"]+)"/)?.[1] || VP_CATEGORY_TAG_MAP[cat] || cat;
          const catTag = decodeHtmlEntities(rawTag).trim();

          const previewImgUrl = `${VP_ORIGIN}/previews/${slug}.avif`;
          const localImg = await mirrorImageToR2(r2, {
            bucket: R2_BUCKET,
            publicBase: R2_PUBLIC_URL,
            keyPrefix: keyBase,
            sourceUrl: previewImgUrl,
            dryRun,
          });

          if (!localImg) {
            skipped++;
            return null;
          }
          if (localImg.startsWith(R2_PUBLIC_URL)) uploaded++;

          const stackTags = Array.from(
            new Set([
              VP_CATEGORY_TAG_MAP[cat] || catTag,
              'Tailwind CSS',
              'HTML/CSS',
              ...(jsSnippet ? ['JavaScript'] : []),
              ...(cat === 'hero' ? ['Landing Page'] : []),
            ].filter(Boolean))
          ).slice(0, 8);

          const { gradientFrom, gradientTo } = gradientForId(sourceId);
          return {
            source_id: sourceId,
            title,
            prompt_text: promptText,
            image_url: previewImgUrl,
            local_img: localImg,
            author_name: 'VibePrompt',
            handle: '@vibeprompts',
            model: 'Claude',
            tab: 'Vibe Coding',
            category: 'Vibe Coding',
            likes: 0,
            views: 0,
            gradient_from: gradientFrom,
            gradient_to: gradientTo,
            aspect_ratio: '16/9',
            featured: false,
            published: true,
            code_snippet: codeSnippet,
            code_language: codeSnippet ? 'html' : '',
            stack_tags: stackTags,
            gallery_images: [],
            preview_url: url,
          };
        } catch (err) {
          errors.push(`vp:${slug}: ${err.message}`);
          return null;
        }
      })
    );

    for (const partial of results) {
      if (!partial) continue;
      const row = { id: nextId(), ...partial };
      seen.add(row.source_id);
      if (!sample) sample = row;
      pending.push(row);
    }

    if (!dryRun && pending.length >= FLUSH_EVERY) {
      const chunk = pending.splice(0, pending.length);
      await flush(chunk);
      saved += chunk.length;
    }

    process.stdout.write(
      `\r   VibePrompts ${Math.min(i + CONCURRENCY, candidates.length)}/${candidates.length} | saved=${dryRun ? pending.length : saved + pending.length} | r2Imgs=${uploaded} | skipped=${skipped}   `
    );
  }

  if (!dryRun && pending.length > 0) {
    const chunk = pending.splice(0, pending.length);
    await flush(chunk);
    saved += chunk.length;
  } else if (dryRun) {
    saved = pending.length;
  }

  console.log(`\n   ✅ VibePrompts done — saved=${saved}, r2Imgs=${uploaded}, skipped=${skipped}, errors=${errors.length}`);
  return { saved, uploaded, skipped, errors, sample };
}

// ─── Main ─────────────────────────────────────────────────────────────────────

export async function main() {
  const __dir = dirname(fileURLToPath(import.meta.url));
  const root = join(__dir, '..');
  loadEnv(root);

  const args = parseCliArgs(process.argv.slice(2));
  const startedAt = new Date().toISOString();

  console.log('\n=== Multi-Source Vibe Coding → PromptVault Sync ===');
  console.log(`  source=${args.source} | limit=${Number.isFinite(args.limit) ? args.limit : '∞'} | dryRun=${args.dryRun}`);

  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  const r2 = new S3Client({
    region: 'auto',
    endpoint: `https://${process.env.CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: process.env.R2_ACCESS_KEY_ID,
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
    },
  });
  const R2_BUCKET = process.env.R2_BUCKET_NAME;
  const R2_PUBLIC_URL = process.env.R2_PUBLIC_URL.replace(/\/$/, '');

  console.log('\nLoading existing PromptVault source_ids…');
  const { ids: seen, maxNum } = await loadExistingSourceIds(supabase);
  console.log(`  ${seen.size} existing rows, max sequential id = p${String(maxNum).padStart(4, '0')}`);
  const nextId = makeIdSequencer(maxNum);

  const flush = async (rows) => {
    if (args.dryRun || rows.length === 0) return;
    await withBackoff(
      async () => {
        const { error } = await supabase.from('prompts').upsert(rows, { onConflict: 'source_id' });
        if (error) throw new Error(error.message);
      },
      { maxAttempts: 3, baseMs: 1200 }
    );
  };

  let totalSaved = 0;
  let totalUploaded = 0;
  let totalSkipped = 0;
  const allErrors = [];
  const samples = [];

  if (args.source === 'all' || args.source === 'vibefather') {
    const r = await scrapeVibeFather({
      seen, nextId, r2, R2_BUCKET, R2_PUBLIC_URL,
      limit: args.limit, dryRun: args.dryRun, flush,
    });
    totalSaved += r.saved;
    totalUploaded += r.uploaded;
    totalSkipped += r.skipped;
    allErrors.push(...r.errors);
    if (r.sample) samples.push(r.sample);
  }

  if (args.source === 'all' || args.source === 'vibeprompts') {
    const r = await scrapeVibePrompts({
      seen, nextId, r2, R2_BUCKET, R2_PUBLIC_URL,
      limit: args.limit, dryRun: args.dryRun, flush,
    });
    totalSaved += r.saved;
    totalUploaded += r.uploaded;
    totalSkipped += r.skipped;
    allErrors.push(...r.errors);
    if (r.sample) samples.push(r.sample);
  }

  if (args.dryRun) {
    console.log(`\n[DRY RUN] ${totalSaved} prompts ready. Samples:`);
    for (const s of samples) {
      console.log(JSON.stringify({ ...s, prompt_text: s.prompt_text.slice(0, 200) + '…', code_snippet: s.code_snippet.slice(0, 160) + (s.code_snippet ? '…' : '') }, null, 2));
    }
    return;
  }

  console.log('\n=== Vibe Coding multi-source sync complete ===');
  console.log(`  ➕ Inserted / Updated: ${totalSaved}`);
  console.log(`  📤 R2 Images Mirrored: ${totalUploaded}`);
  console.log(`  ⏭  Skipped:            ${totalSkipped}`);
  console.log(`  ⚠  Errors:             ${allErrors.length}`);

  await writeSyncLog(supabase, root, {
    startedAt,
    sort: `vibe-${args.source}`,
    scanned: totalSaved + totalSkipped,
    inserted: totalSaved,
    skipped: totalSkipped,
    fallback: 0,
    uploaded: totalUploaded,
    errors: allErrors,
    dryRun: false,
  });
}

if (
  import.meta.url === `file://${process.argv[1]}` ||
  process.argv[1]?.endsWith('scrape-vibe-sites.mjs')
) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
