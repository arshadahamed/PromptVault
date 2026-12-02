/**
 * motionsites.ai → PromptVault Supabase Vibe Coding sync
 *
 * Strictly scrapes ONLY publicly accessible free website prompts (`is_free === true`)
 * from https://motionsites.ai/, including:
 *   - Full website recreation prompt (`prompt_text`)
 *   - Public source code section if provided (`code_snippet`, `code_language`)
 *   - Poster images (.webp / .png / .jpg) + motion previews (.mp4 / .gif) uploaded to Cloudflare R2
 *   - Title, stack/category tags, likes, and live/repo preview URL
 *
 * Usage:
 *   node scripts/scrape-motionsites.mjs [--limit=N] [--dry-run] [--skip-video-upload]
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

const MOTIONSITES_ORIGIN = 'https://motionsites.ai';
const DEFAULT_MS_SB_URL = 'https://mjofeydconwqhnyyylsd.supabase.co';
const DEFAULT_MS_SB_KEY = 'sb_publishable_m58T-CGj4u5RoaWo2-1ILw_meZ7yjDk';

const MAX_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB
const MAX_VIDEO_BYTES = 25 * 1024 * 1024; // 25 MB R2 upload cap (larger videos keep direct CDN URL)
const CONCURRENCY = 4;
const MIN_PROMPT_INTERVAL_MS = 3050; // Respect MotionSites 20/min sliding-window rate limit politely
const FLUSH_EVERY = 16;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let nextPromptSlotAt = 0;

async function waitForPoliteSlot() {
  const now = Date.now();
  const scheduled = Math.max(now, nextPromptSlotAt);
  nextPromptSlotAt = scheduled + MIN_PROMPT_INTERVAL_MS;
  const waitMs = scheduled - now;
  if (waitMs > 0) await sleep(waitMs);
}

function parseCliArgs(argv) {
  const out = { dryRun: false, limit: Infinity, skipVideoUpload: false };
  for (const a of argv) {
    if (a === '--dry-run') out.dryRun = true;
    else if (a === '--skip-video-upload') out.skipVideoUpload = true;
    else if (a.startsWith('--limit=')) {
      const n = parseInt(a.slice('--limit='.length), 10);
      if (Number.isFinite(n) && n > 0) out.limit = n;
    }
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
    const u = new URL(raw.trim());
    return u.protocol === 'https:';
  } catch {
    return false;
  }
}

function inferExtAndMime(url, contentType = '') {
  const ct = contentType.toLowerCase();
  const cleanPath = (url || '').split(/[?#]/)[0].toLowerCase();
  if (ct.includes('video/mp4') || cleanPath.endsWith('.mp4')) {
    return { ext: 'mp4', mime: 'video/mp4' };
  }
  if (ct.includes('video/webm') || cleanPath.endsWith('.webm')) {
    return { ext: 'webm', mime: 'video/webm' };
  }
  if (ct.includes('image/gif') || cleanPath.endsWith('.gif')) {
    return { ext: 'gif', mime: 'image/gif' };
  }
  if (ct.includes('image/png') || cleanPath.endsWith('.png')) {
    return { ext: 'png', mime: 'image/png' };
  }
  if (ct.includes('image/webp') || cleanPath.endsWith('.webp') || url.includes('output=webp')) {
    return { ext: 'webp', mime: 'image/webp' };
  }
  return { ext: 'jpg', mime: 'image/jpeg' };
}

async function r2KeyExists(r2, bucket, key) {
  try {
    await r2.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return true;
  } catch (e) {
    if (e?.$metadata?.httpStatusCode === 404 || e?.name === 'NotFound') return false;
    return false;
  }
}

/**
 * Downloads `sourceUrl` (if within `maxBytes`) and uploads to R2 if not already present.
 * Returns the R2 public URL on success, or `sourceUrl` as safe fallback.
 */
async function mirrorMediaToR2(r2, { bucket, publicBase, keyPrefix, sourceUrl, maxBytes, dryRun }) {
  if (!sourceUrl || !isSafeHttpsUrl(sourceUrl)) return '';
  const initialGuess = inferExtAndMime(sourceUrl);
  const guessedKey = `${keyPrefix}.${initialGuess.ext}`;

  if (dryRun) return `${publicBase}/${guessedKey}`;

  try {
    if (await r2KeyExists(r2, bucket, guessedKey)) {
      return `${publicBase}/${guessedKey}`;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 35000);
    let res;
    try {
      res = await fetch(sourceUrl, { signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) {
      return sourceUrl;
    }

    const lenHeader = Number(res.headers.get('content-length') || '0');
    if (lenHeader > maxBytes) {
      // Cancel body stream and fall back to verified direct HTTPS URL for huge videos
      try { await res.body?.cancel(); } catch {}
      return sourceUrl;
    }

    const { ext, mime } = inferExtAndMime(sourceUrl, res.headers.get('content-type') || '');
    const finalKey = `${keyPrefix}.${ext}`;

    if (finalKey !== guessedKey && (await r2KeyExists(r2, bucket, finalKey))) {
      try { await res.body?.cancel(); } catch {}
      return `${publicBase}/${finalKey}`;
    }

    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0 || buf.length > maxBytes) {
      return sourceUrl;
    }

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
    console.warn(`  ⚠ Media mirror fallback (${keyPrefix}): ${err.message}`);
    return sourceUrl;
  }
}

/**
 * Parses static catalog entries and asset URLs from MotionSites' main JS bundle
 * so older free designs with null DB preview columns still resolve their poster & GIF/MP4.
 */
async function loadBundleStaticCatalog() {
  const staticMap = new Map();
  let sbUrl = DEFAULT_MS_SB_URL;
  let sbKey = DEFAULT_MS_SB_KEY;

  try {
    const html = await (await fetch(MOTIONSITES_ORIGIN)).text();
    const scriptMatch = html.match(/src="(\/assets\/index-[^"]+\.js)"/);
    if (!scriptMatch) return { staticMap, sbUrl, sbKey };

    const js = await (await fetch(`${MOTIONSITES_ORIGIN}${scriptMatch[1]}`)).text();

    const foundUrl = js.match(/https:\/\/[a-z0-9]+\.supabase\.co/)?.[0];
    const foundKey = js.match(/sb_publishable_[A-Za-z0-9_-]+/)?.[0];
    if (foundUrl) sbUrl = foundUrl;
    if (foundKey) sbKey = foundKey;

    const varMap = new Map();
    const varRe = /\b([A-Za-z0-9_$]{1,5})=`(\/assets\/[^`]+|https?:\/\/[^`]+)`/g;
    let m;
    while ((m = varRe.exec(js)) !== null) {
      const val = m[2].startsWith('/') ? `${MOTIONSITES_ORIGIN}${m[2]}` : m[2];
      varMap.set(m[1], val);
    }

    const objRe = /\{id:`([^`]+)`,title:`([^`]+)`([^}]*(?:\{[^}]*\}[^}]*)*)\}/g;
    while ((m = objRe.exec(js)) !== null) {
      const id = m[1];
      const title = m[2];
      const rest = m[3];
      const resolveField = (name) => {
        const lit = rest.match(new RegExp(`${name}:\`([^\`]+)\``));
        if (lit) return lit[1].startsWith('/') ? `${MOTIONSITES_ORIGIN}${lit[1]}` : lit[1];
        const ref = rest.match(new RegExp(`${name}:([A-Za-z0-9_$]{1,5})\\b`));
        if (ref && varMap.has(ref[1])) return varMap.get(ref[1]);
        return null;
      };
      staticMap.set(id, {
        id,
        title,
        image: resolveField('image'),
        poster: resolveField('poster'),
        videoPreview: resolveField('videoPreview'),
        liveUrl:
          resolveField('liveUrl') ||
          resolveField('previewUrl') ||
          resolveField('googleAiStudioUrl') ||
          null,
      });
    }
  } catch (err) {
    console.warn(`  ⚠ Could not parse bundle static catalog: ${err.message}`);
  }

  return { staticMap, sbUrl, sbKey };
}

function buildStackTags(item, promptText) {
  const tags = [];
  const add = (t) => {
    const clean = (t || '').trim().slice(0, 40);
    if (!clean) return;
    if (!tags.some((x) => x.toLowerCase() === clean.toLowerCase())) {
      tags.push(clean);
    }
  };

  const cat = (item.category || '').trim();
  const type = (item.type || '').trim().toLowerCase();

  if (/^hero$/i.test(cat) || /^hero section$/i.test(cat) || type === 'hero') add('Hero Section');
  if (/landing/i.test(cat) || type.includes('landing')) add('Landing Page');
  if (/saas/i.test(cat)) add('SaaS UI');
  if (/3d/i.test(cat) || type.includes('3d')) add('3D / WebGL');
  if (/dashboard/i.test(cat) || type === 'dashboard') add('Dashboard');
  if (/pricing/i.test(cat) || type === 'pricing') add('Pricing');
  if (/navbar/i.test(cat)) add('Navbar');
  if (type === 'footer' || /footer/i.test(cat)) add('Footer Section');
  if (type === 'mobile') add('Mobile App');

  if (
    cat &&
    !/^(hero|hero section|landing page|saas|3d|3d website|dashboard|pricing|navbar|footer|footer section)$/i.test(cat)
  ) {
    add(cat);
  }

  const txt = promptText || '';
  if (/\bnext\.?js\b/i.test(txt)) add('Next.js');
  if (/\breact\b/i.test(txt)) add('React');
  if (/\btailwind\b/i.test(txt)) add('Tailwind CSS');
  if (/\bframer[\s-]?motion\b|\bmotion\/react\b/i.test(txt)) add('Framer Motion');
  if (/\bgsap\b|\bscrolltrigger\b/i.test(txt)) add('GSAP');
  if (/\bthree\.?js\b|\bwebgl\b|\b@react-three\b|\bglsl\b|\bshader\b/i.test(txt)) {
    add('Three.js');
    add('3D / WebGL');
  }
  if (/<!doctype html|\bsingle[\s-]file html\b|\bvanilla html\b/i.test(txt) && !tags.includes('React')) {
    add('HTML/CSS');
  }
  if (/\bbento\b/i.test(txt)) add('Bento Grid');

  return tags.slice(0, 8);
}

function inferVibeModel(promptText, staticEntry) {
  if (staticEntry?.liveUrl?.includes('ai.studio')) return 'Gemini';
  if (/\blovable\.dev\b/i.test(promptText)) return 'Lovable';
  if (/\bbolt\.new\b/i.test(promptText)) return 'Bolt.new';
  if (/\bv0\.dev\b/i.test(promptText)) return 'v0';
  return 'Claude';
}

function resolveItemMedia(item, staticEntry, appearanceEntry) {
  let img =
    item.image_preview_url ||
    appearanceEntry?.image_preview_url ||
    staticEntry?.poster ||
    (staticEntry?.image &&
    !staticEntry.image.toLowerCase().endsWith('.gif') &&
    !staticEntry.image.toLowerCase().endsWith('.mp4')
      ? staticEntry.image
      : null) ||
    null;

  let vid =
    item.video_preview_url ||
    appearanceEntry?.video_preview_url ||
    staticEntry?.videoPreview ||
    (staticEntry?.image?.toLowerCase().endsWith('.mp4') ? staticEntry.image : null) ||
    null;

  let animImg =
    staticEntry?.image?.toLowerCase().endsWith('.gif') ? staticEntry.image : null;

  // Some MotionSites `video_preview_url` entries are actually animated .webp or .gif images
  if (vid) {
    const cleanVid = vid.split(/[?#]/)[0].toLowerCase();
    if (cleanVid.endsWith('.webp') || cleanVid.endsWith('.gif') || cleanVid.endsWith('.png') || cleanVid.endsWith('.jpg')) {
      if (!img) img = vid;
      else if (!animImg) animImg = vid;
      vid = null;
    } else if (vid.includes('stream.mux.com/')) {
      const muxId = vid.match(/stream\.mux\.com\/([^./?]+)/)?.[1];
      if (muxId) {
        const muxThumb = `https://image.mux.com/${muxId}/thumbnail.webp?width=1280&time=2`;
        const muxAnim = `https://image.mux.com/${muxId}/animated.webp?width=640&fps=15`;
        if (!img) img = muxThumb;
        if (!animImg) animImg = muxAnim;
      }
      vid = null;
    }
  }

  const primaryImage = img || animImg || null;
  const extraAnim = img && animImg && animImg !== img ? animImg : null;
  const mp4Video = vid && /\.(mp4|webm)(\?|$)/i.test(vid) ? vid : null;

  return { primaryImage, extraAnim, mp4Video };
}

async function fetchMotionSitesCatalog(sbUrl, sbKey) {
  const headers = { apikey: sbKey, 'Content-Type': 'application/json' };

  const [promptsRes, appearancesRes, likes0Res, likes1Res] = await Promise.all([
    fetch(
      `${sbUrl}/rest/v1/prompts?select=id,title,category,sort_order,type,types,created_at,page_type,row_span,is_free,image_preview_url,video_preview_url,has_assets,natural_ratio,github_url&order=sort_order.asc&limit=2000`,
      { headers }
    ),
    fetch(`${sbUrl}/rest/v1/rpc/get_prompt_appearances`, {
      method: 'POST',
      headers,
      body: '{}',
    }),
    fetch(`${sbUrl}/rest/v1/rpc/get_prompt_like_counts?offset=0&limit=1000`, { headers }),
    fetch(`${sbUrl}/rest/v1/rpc/get_prompt_like_counts?offset=1000&limit=1000`, { headers }),
  ]);

  if (!promptsRes.ok) {
    throw new Error(`Failed to fetch MotionSites prompts: HTTP ${promptsRes.status}`);
  }

  const prompts = await promptsRes.json();
  const appearances = appearancesRes.ok ? await appearancesRes.json() : [];
  const likes0 = likes0Res.ok ? await likes0Res.json() : [];
  const likes1 = likes1Res.ok ? await likes1Res.json() : [];

  const appearanceByDesign = new Map();
  for (const a of Array.isArray(appearances) ? appearances : []) {
    if (a?.design_id && !appearanceByDesign.has(a.design_id)) {
      appearanceByDesign.set(a.design_id, a);
    }
  }

  const likesMap = new Map();
  for (const l of [...(Array.isArray(likes0) ? likes0 : []), ...(Array.isArray(likes1) ? likes1 : [])]) {
    if (l?.prompt_id) {
      likesMap.set(l.prompt_id, Number(l.count) || 0);
    }
  }

  return { prompts, appearanceByDesign, likesMap };
}

async function fetchFreePromptDetail(sbUrl, sbKey, promptId) {
  let lastErr;
  for (let attempt = 1; attempt <= 8; attempt++) {
    try {
      await waitForPoliteSlot();
      const res = await fetch(`${sbUrl}/functions/v1/get-prompt`, {
        method: 'POST',
        headers: {
          apikey: sbKey,
          'Content-Type': 'application/json',
          Referer: 'https://motionsites.ai/',
        },
        body: JSON.stringify({ prompt_id: promptId }),
      });
      if (res.status === 429) {
        nextPromptSlotAt = Math.max(nextPromptSlotAt, Date.now() + 15000);
        await sleep(15000);
        continue;
      }
      if (!res.ok) {
        throw new Error(`get-prompt(${promptId}) HTTP ${res.status}`);
      }
      const data = await res.json();
      if (data?.code === 'daily_limit_reached' || data?.daily_state?.remaining === 0) {
        return data;
      }
      if (data?.code === 'too_fast' || /too many/i.test(data?.error || '')) {
        // Push global slot forward so all workers pause politely until the 1-min window resets
        const coolDown = 14000 + attempt * 3000;
        nextPromptSlotAt = Math.max(nextPromptSlotAt, Date.now() + coolDown);
        await sleep(coolDown);
        continue;
      }
      return data;
    } catch (err) {
      lastErr = err;
      await sleep(2000 * attempt);
    }
  }
  throw lastErr || new Error(`get-prompt(${promptId}) rate-limited after retries`);
}

export async function main() {
  const __dir = dirname(fileURLToPath(import.meta.url));
  const root = join(__dir, '..');
  loadEnv(root);

  const args = parseCliArgs(process.argv.slice(2));
  const startedAt = new Date().toISOString();

  console.log('\n=== motionsites.ai → PromptVault Vibe Coding sync ===');
  console.log(
    `  limit=${Number.isFinite(args.limit) ? args.limit : '∞'} | dryRun=${args.dryRun} | skipVideoUpload=${args.skipVideoUpload}`
  );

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

  console.log('\n1. Loading existing PromptVault source_ids…');
  const { ids: seen, maxNum } = await loadExistingSourceIds(supabase);
  console.log(`   ${seen.size} existing rows, max sequential id = p${String(maxNum).padStart(4, '0')}`);
  const nextId = makeIdSequencer(maxNum);

  console.log('\n2. Discovering MotionSites public catalog & bundle assets…');
  const { staticMap, sbUrl, sbKey } = await loadBundleStaticCatalog();
  const { prompts, appearanceByDesign, likesMap } = await fetchMotionSitesCatalog(sbUrl, sbKey);

  // Strictly filter to publicly accessible free prompts (`is_free === true`)
  const freeItems = prompts.filter((p) => p && p.is_free === true && typeof p.id === 'string');
  const candidates = freeItems.filter((p) => !seen.has(`ms_${p.id}`)).slice(0, args.limit);

  console.log(
    `   Total catalogue: ${prompts.length} | Free public prompts: ${freeItems.length} | New (unseen): ${candidates.length}`
  );

  if (candidates.length === 0) {
    console.log('\n✅ All free MotionSites website prompts are already in PromptVault!\n');
    return;
  }

  let inserted = 0;
  let uploadedAssets = 0;
  let skippedEmpty = 0;
  let hitDailyLimit = false;
  const errors = [];
  const pendingRows = [];
  let sampleRow = null;

  const flushRows = async (rowsToFlush) => {
    if (args.dryRun || rowsToFlush.length === 0) return;
    await withBackoff(
      async () => {
        const { error } = await supabase
          .from('prompts')
          .upsert(rowsToFlush, { onConflict: 'source_id' });
        if (error) throw new Error(error.message);
      },
      { maxAttempts: 3, baseMs: 1200 }
    );
    inserted += rowsToFlush.length;
  };

  console.log(`\n3. Scraping full prompts & mirroring media to R2 (concurrency=${CONCURRENCY})…`);

  for (let i = 0; i < candidates.length; i += CONCURRENCY) {
    const slice = candidates.slice(i, i + CONCURRENCY);

    const batchResults = await Promise.all(
      slice.map(async (item) => {
        const sourceId = `ms_${item.id}`;
        const slug = sanitizeKeySlug(item.id);
        const staticEntry = staticMap.get(item.id);
        const appearanceEntry = appearanceByDesign.get(item.id);

        try {
          const detail = await fetchFreePromptDetail(sbUrl, sbKey, item.id);
          if (detail?.code === 'daily_limit_reached' || detail?.daily_state?.remaining === 0) {
            hitDailyLimit = true;
            return null;
          }
          const promptText = typeof detail?.prompt_text === 'string' ? detail.prompt_text.trim() : '';
          if (promptText.length < 40) {
            skippedEmpty++;
            return null;
          }

          // Extract public code section if provided for free item
          let codeSnippet = '';
          let codeLanguage = '';
          if (Array.isArray(detail?.sections)) {
            const sec = detail.sections.find(
              (s) => typeof s?.text === 'string' && s.text.trim().length > 0
            );
            if (sec) {
              codeSnippet = sec.text.trim();
              const secName = String(sec.name || '').toLowerCase();
              codeLanguage =
                secName.includes('html') || /^\s*<!doctype html|^\s*<html/i.test(codeSnippet)
                  ? 'html'
                  : 'tsx';
            }
          }

          const { primaryImage, extraAnim, mp4Video } = resolveItemMedia(
            item,
            staticEntry,
            appearanceEntry
          );

          let mirroredImg = '';
          let mirroredAnim = '';
          let mirroredVideo = '';

          if (primaryImage) {
            mirroredImg = await mirrorMediaToR2(r2, {
              bucket: R2_BUCKET,
              publicBase: R2_PUBLIC_URL,
              keyPrefix: `ms_${slug}`,
              sourceUrl: primaryImage,
              maxBytes: MAX_IMAGE_BYTES,
              dryRun: args.dryRun,
            });
            if (mirroredImg.startsWith(R2_PUBLIC_URL)) uploadedAssets++;
          }

          if (extraAnim) {
            mirroredAnim = await mirrorMediaToR2(r2, {
              bucket: R2_BUCKET,
              publicBase: R2_PUBLIC_URL,
              keyPrefix: `ms_${slug}_anim`,
              sourceUrl: extraAnim,
              maxBytes: MAX_IMAGE_BYTES,
              dryRun: args.dryRun,
            });
            if (mirroredAnim.startsWith(R2_PUBLIC_URL)) uploadedAssets++;
          }

          if (mp4Video) {
            if (args.skipVideoUpload) {
              mirroredVideo = mp4Video;
            } else {
              mirroredVideo = await mirrorMediaToR2(r2, {
                bucket: R2_BUCKET,
                publicBase: R2_PUBLIC_URL,
                keyPrefix: `ms_${slug}_vid`,
                sourceUrl: mp4Video,
                maxBytes: MAX_VIDEO_BYTES,
                dryRun: args.dryRun,
              });
              if (mirroredVideo.startsWith(R2_PUBLIC_URL)) uploadedAssets++;
            }
          }

          const localImg = mirroredImg || mirroredVideo || '';
          const galleryImages = [];
          if (mirroredVideo && mirroredVideo !== localImg) galleryImages.push(mirroredVideo);
          if (mirroredAnim && mirroredAnim !== localImg) galleryImages.push(mirroredAnim);

          // Skip if completely lacking both image and video
          if (!localImg) {
            skippedEmpty++;
            return null;
          }

          const likes = likesMap.get(item.id) ?? 0;
          const { gradientFrom, gradientTo } = gradientForId(sourceId);
          const stackTags = buildStackTags(item, promptText);
          const model = inferVibeModel(promptText, staticEntry);
          const rawPreviewUrl =
            item.github_url || appearanceEntry?.github_url || staticEntry?.liveUrl || '';
          const previewUrl = isSafeHttpsUrl(rawPreviewUrl) ? rawPreviewUrl : '';
          const aspectRatio = item.type === 'mobile' ? '3/4' : '16/9';

          return {
            source_id: sourceId,
            title: (item.title || staticEntry?.title || item.id).trim(),
            prompt_text: promptText,
            image_url: primaryImage || mp4Video || '',
            local_img: localImg,
            author_name: 'MotionSites',
            handle: '@motionsites',
            model,
            tab: 'Vibe Coding',
            category: 'Vibe Coding',
            likes,
            views: Math.max(likes * 4, 0),
            gradient_from: gradientFrom,
            gradient_to: gradientTo,
            aspect_ratio: aspectRatio,
            featured: likes >= 120,
            published: true,
            code_snippet: codeSnippet,
            code_language: codeLanguage,
            stack_tags: stackTags,
            gallery_images: galleryImages,
            preview_url: previewUrl,
          };
        } catch (err) {
          const msg = `${item.id}: ${err.message}`;
          console.warn(`\n  ⚠ ${msg}`);
          errors.push(msg);
          return null;
        }
      })
    );

    for (const partial of batchResults) {
      if (!partial) continue;
      const row = { id: nextId(), ...partial };
      seen.add(row.source_id);
      if (!sampleRow) sampleRow = row;
      pendingRows.push(row);
    }

    if (pendingRows.length >= FLUSH_EVERY) {
      const chunk = pendingRows.splice(0, pendingRows.length);
      try {
        await flushRows(chunk);
      } catch (err) {
        console.warn(`\n  ⚠ Upsert batch error: ${err.message}`);
        errors.push(`upsert: ${err.message}`);
      }
    }

    process.stdout.write(
      `\r   Processed ${Math.min(i + CONCURRENCY, candidates.length)}/${candidates.length} | saved=${args.dryRun ? pendingRows.length : inserted + pendingRows.length} | r2Media=${uploadedAssets} | skipped=${skippedEmpty}   `
    );

    if (hitDailyLimit) {
      console.log(
        '\n\n🛑 MotionSites daily fair-use cap (100 prompts/day) reached. Run `npm run sync:motionsites` again tomorrow to ingest the next batch of unseen prompts.'
      );
      break;
    }
  }

  if (pendingRows.length > 0 && !args.dryRun) {
    try {
      await flushRows(pendingRows.splice(0, pendingRows.length));
    } catch (err) {
      console.warn(`\n  ⚠ Final upsert error: ${err.message}`);
      errors.push(`upsert: ${err.message}`);
    }
  }

  if (args.dryRun) {
    console.log(`\n\n[DRY RUN] ${pendingRows.length} Vibe Coding prompts ready. Sample row:`);
    console.log(JSON.stringify(sampleRow, null, 2));
    console.log('\n=== dry run complete (no writes) ===\n');
    return;
  }

  console.log('\n\n=== MotionSites Vibe Coding sync complete ===');
  console.log(`  ➕ Inserted / Updated: ${inserted}`);
  console.log(`  📤 R2 Media Mirrored:  ${uploadedAssets}`);
  console.log(`  ⏭  Skipped (empty):    ${skippedEmpty}`);
  console.log(`  ⚠  Errors:             ${errors.length}`);

  await writeSyncLog(supabase, root, {
    startedAt,
    sort: 'motionsites-vibe',
    scanned: candidates.length,
    inserted,
    skipped: freeItems.length - candidates.length + skippedEmpty,
    fallback: 0,
    uploaded: uploadedAssets,
    errors,
    dryRun: false,
  });
}

if (
  import.meta.url === `file://${process.argv[1]}` ||
  process.argv[1]?.endsWith('scrape-motionsites.mjs')
) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
