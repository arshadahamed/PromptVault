import type { CSSProperties } from 'react';

export interface BrandLogoSvgProps {
  id?: string;
  variant: 'intro' | 'nav' | 'drawer';
  className?: string;
  style?: CSSProperties;
  siteName?: string;
}

/**
 * Splits a brand name into primary + accent halves (e.g. "PromptVault" -> ["Prompt", "Vault"]).
 * Falls back cleanly for custom names set in admin settings.
 */
function splitBrandName(raw?: string): [string, string] {
  const clean = (raw || 'PromptVault').trim();
  if (clean.toLowerCase() === 'promptvault') return ['Prompt', 'Vault'];
  const spaceIdx = clean.indexOf(' ');
  if (spaceIdx > 0) {
    return [clean.slice(0, spaceIdx), clean.slice(spaceIdx)];
  }
  const camelMatch = clean.match(/^([A-Z][a-z]+)([A-Z].*)$/);
  if (camelMatch) return [camelMatch[1], camelMatch[2]];
  return [clean, ''];
}

/**
 * Unified inline vector brand logo for PromptVault.
 *
 * Uses an identical tightened `viewBox="0 0 206 46"` for both `#intro-logo-svg`
 * and `#nav-brand-svg` so FLIP `getBoundingClientRect()` docking lands pixel-accurately
 * with zero distortion or jump. Gradient IDs are scoped by `variant` so unmounting
 * `#intro-logo-svg` after handoff never breaks `#nav-brand-svg` fills.
 */
export function BrandLogoSvg({
  id,
  variant,
  className,
  style,
  siteName = 'PromptVault',
}: BrandLogoSvgProps) {
  const [primaryWord, accentWord] = splitBrandName(siteName);
  const p = `pv-${variant}`;
  const isIntro = variant === 'intro';

  return (
    <svg
      id={id}
      viewBox="0 0 206 46"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label={siteName || 'PromptVault'}
      className={className}
      style={style}
    >
      <defs>
        <linearGradient id={`${p}-globe`} x1="4" y1="5" x2="36" y2="41" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#a855f7" />
          <stop offset="52%" stopColor="#6366f1" />
          <stop offset="100%" stopColor="#2563eb" />
        </linearGradient>

        <linearGradient id={`${p}-door`} x1="25" y1="13" x2="43" y2="41" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#8b5cf6" />
          <stop offset="48%" stopColor="#4f46e5" />
          <stop offset="100%" stopColor="#1d4ed8" />
        </linearGradient>

        <linearGradient id={`${p}-door-edge`} x1="23" y1="14" x2="42" y2="40" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#c4b5fd" />
          <stop offset="55%" stopColor="#60a5fa" />
          <stop offset="100%" stopColor="#22d3ee" />
        </linearGradient>

        <linearGradient id={`${p}-word`} x1="126" y1="12" x2="202" y2="36" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#a78bfa" />
          <stop offset="55%" stopColor="#818cf8" />
          <stop offset="100%" stopColor="#22d3ee" />
        </linearGradient>

        <linearGradient id={`${p}-spark`} x1="37" y1="4" x2="45" y2="12" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="100%" stopColor="#38bdf8" />
        </linearGradient>
      </defs>

      {/* ── STAGE 1: Structural Globe Wireframe (drawn via pathLength=100) ── */}
      <g className={isIntro ? 'pv-stage-globe' : undefined}>
        {/* Outer globe meridian opening for the vault door (center 20.5,23 r=17.5) */}
        <path
          className={isIntro ? 'pv-stroke pv-stroke-outer' : undefined}
          pathLength={100}
          d="M 35.01 13.21 A 17.5 17.5 0 1 0 27.90 38.86"
          stroke={`url(#${p}-globe)`}
          strokeWidth="2.35"
          strokeLinecap="round"
        />

        {/* Vertical axis meridian */}
        <path
          className={isIntro ? 'pv-stroke pv-stroke-axis' : undefined}
          pathLength={100}
          d="M 20.5 5.5 L 20.5 40.5"
          stroke={`url(#${p}-globe)`}
          strokeWidth="2.05"
          strokeLinecap="round"
        />

        {/* Left curved longitude */}
        <path
          className={isIntro ? 'pv-stroke pv-stroke-meridian-l' : undefined}
          pathLength={100}
          d="M 20.5 5.5 C 11.4 12.0 11.4 34.0 20.5 40.5"
          stroke={`url(#${p}-globe)`}
          strokeWidth="1.95"
          strokeLinecap="round"
        />

        {/* Upper right longitude curving into the vault */}
        <path
          className={isIntro ? 'pv-stroke pv-stroke-meridian-r' : undefined}
          pathLength={100}
          d="M 20.5 5.5 C 25.8 7.8 29.1 10.7 30.8 14.4"
          stroke={`url(#${p}-globe)`}
          strokeWidth="1.95"
          strokeLinecap="round"
        />

        {/* Latitude arcs (upper, equator, lower) */}
        <path
          className={isIntro ? 'pv-stroke pv-stroke-lat-1' : undefined}
          pathLength={100}
          d="M 5.35 14.25 Q 20.2 18.2 35.01 13.21"
          stroke={`url(#${p}-globe)`}
          strokeWidth="1.9"
          strokeLinecap="round"
        />
        <path
          className={isIntro ? 'pv-stroke pv-stroke-lat-2' : undefined}
          pathLength={100}
          d="M 3.0 23.0 Q 11.8 25.6 20.5 25.4"
          stroke={`url(#${p}-globe)`}
          strokeWidth="1.9"
          strokeLinecap="round"
        />
        <path
          className={isIntro ? 'pv-stroke pv-stroke-lat-3' : undefined}
          pathLength={100}
          d="M 6.71 33.77 Q 13.6 35.6 20.5 35.4"
          stroke={`url(#${p}-globe)`}
          strokeWidth="1.9"
          strokeLinecap="round"
        />
      </g>

      {/* ── STAGE 2: Vault Door Frame, Sculpted Plate, Keyhole & AI Sparkle ── */}
      <g className={isIntro ? 'pv-stage-vault' : undefined}>
        {/* Vault spine / 3D bezel edge */}
        <path
          className={isIntro ? 'pv-stroke pv-stroke-bezel' : undefined}
          pathLength={100}
          d="M 24.4 17.6 L 24.4 37.2 C 24.4 38.8 25.6 39.8 27.1 39.6"
          stroke={`url(#${p}-globe)`}
          strokeWidth="2.1"
          strokeLinecap="round"
        />

        {/* Sculpted cobalt-violet vault door */}
        <path
          className={isIntro ? 'pv-pop pv-pop-door' : undefined}
          d="M 27.6 16.2 L 38.3 13.3 C 40.1 12.8 41.7 14.0 42.1 15.9 C 43.2 21.8 43.0 28.4 41.1 33.6 C 40.0 36.4 37.8 38.4 35.0 39.2 L 29.0 40.7 C 27.2 41.2 25.7 39.8 25.7 37.9 L 25.7 18.6 C 25.7 17.4 26.5 16.5 27.6 16.2 Z"
          fill={`url(#${p}-door)`}
          stroke={`url(#${p}-door-edge)`}
          strokeWidth="1.15"
        />

        {/* Vault hinge latch */}
        <rect
          className={isIntro ? 'pv-pop pv-pop-hinge' : undefined}
          x="22.8"
          y="23.2"
          width="3.0"
          height="7.2"
          rx="1.1"
          fill={`url(#${p}-door)`}
          stroke="#e0e7ff"
          strokeOpacity="0.45"
          strokeWidth="0.65"
        />

        {/* Symmetric glowing keyhole cutout emblem (300deg head + tapered slot) */}
        <path
          className={isIntro ? 'pv-pop pv-pop-keyhole' : undefined}
          d="M 33.08 27.10 A 2.65 2.65 0 1 1 35.72 27.10 L 36.4 32.4 L 32.4 32.4 Z"
          fill="#ffffff"
        />

        {/* Subtle AI 4-point sparkle glint above vault */}
        <path
          className={isIntro ? 'pv-pop pv-pop-spark' : undefined}
          d="M 41.0 3.6 L 41.95 6.45 L 44.8 7.4 L 41.95 8.35 L 41.0 11.2 L 40.05 8.35 L 37.2 7.4 L 40.05 6.45 Z"
          fill={`url(#${p}-spark)`}
        />
      </g>

      {/* ── STAGE 3: Brand Wordmark Typography ── */}
      <g className={isIntro ? 'pv-stage-wordmark' : undefined}>
        <text
          x="52"
          y="30.5"
          fontFamily="var(--font-poppins), Poppins, -apple-system, BlinkMacSystemFont, sans-serif"
          fontSize="21.5"
          fontWeight="700"
          letterSpacing="-0.55"
        >
          <tspan
            className={isIntro ? 'pv-word-primary pv-word-primary-intro' : 'pv-word-primary'}
            fill={isIntro ? '#f8fafc' : 'var(--fg-primary)'}
          >
            {primaryWord}
          </tspan>
          {accentWord ? (
            <tspan fill={`url(#${p}-word)`}>{accentWord}</tspan>
          ) : null}
        </text>
      </g>
    </svg>
  );
}
