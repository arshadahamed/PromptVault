'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BrandLogoSvg } from './BrandLogoSvg';

interface Props {
  siteName?: string;
  tagline?: string;
}

const CONSTRUCTION_MS = 2000;
const FONT_TIMEOUT_MS = 950;
const DOCK_DURATION_MS = 900;
const HANDOFF_FALLBACK_MS = DOCK_DURATION_MS + 250;
const NAV_SHEEN_MS = 950;

/**
 * Full-screen brand logo loading intro with choreographed piece-by-piece SVG
 * construction (~2.0s) followed by a pixel-accurate FLIP zoom-out & dock (~0.9s)
 * directly onto `#nav-brand-svg`.
 */
export function BrandIntro({
  siteName = 'PromptVault',
  tagline = 'AI Prompt & Vibe Coding Studio',
}: Props) {
  const [phase, setPhase] = useState<'constructing' | 'docking' | 'done'>('constructing');
  const [skippedEarly, setSkippedEarly] = useState(false);

  const startedDockRef = useRef(false);
  const handoffDoneRef = useRef(false);
  const timersRef = useRef<number[]>([]);
  const rafsRef = useRef<number[]>([]);

  const clearScheduled = useCallback(() => {
    for (const id of timersRef.current) window.clearTimeout(id);
    timersRef.current = [];
    for (const id of rafsRef.current) window.cancelAnimationFrame(id);
    rafsRef.current = [];
  }, []);

  const completeHandoff = useCallback(
    (withSheen: boolean) => {
      if (handoffDoneRef.current) return;
      handoffDoneRef.current = true;
      clearScheduled();

      document.body.classList.remove('is-intro-active', 'is-intro-docking');

      if (withSheen) {
        const navbar = document.getElementById('site-navbar');
        if (navbar) {
          navbar.classList.remove('is-nav-sheen');
          // Force reflow so one-shot sheen starts cleanly
          void navbar.offsetWidth;
          navbar.classList.add('is-nav-sheen');
          window.setTimeout(() => {
            navbar.classList.remove('is-nav-sheen');
          }, NAV_SHEEN_MS);
        }
      }

      setPhase('done');
    },
    [clearScheduled]
  );

  const startDock = useCallback(
    (opts?: { skipped?: boolean }) => {
      if (startedDockRef.current || handoffDoneRef.current) return;
      startedDockRef.current = true;

      if (opts?.skipped) {
        setSkippedEarly(true);
      }

      const introSvg = document.getElementById('intro-logo-svg') as SVGSVGElement | null;
      const navSvg = document.getElementById('nav-brand-svg') as SVGSVGElement | null;

      if (!introSvg || !navSvg) {
        completeHandoff(false);
        return;
      }

      const src = introSvg.getBoundingClientRect();
      const dst = navSvg.getBoundingClientRect();

      if (src.width <= 0 || dst.width <= 0 || src.height <= 0 || dst.height <= 0) {
        completeHandoff(false);
        return;
      }

      const dx = dst.left + dst.width / 2 - (src.left + src.width / 2);
      const dy = dst.top + dst.height / 2 - (src.top + src.height / 2);
      const scale = dst.width / src.width;

      // Keep #nav-brand-svg hidden at opacity:0 while navbar container fades in
      document.body.classList.remove('is-intro-active');
      document.body.classList.add('is-intro-docking');
      setPhase('docking');

      // Ensure starting transform is clean before double-rAF FLIP flight
      introSvg.style.transition = 'none';
      introSvg.style.transform = 'translate3d(0px, 0px, 0) scale(1)';

      const onTransitionEnd = (e: TransitionEvent) => {
        if (e.target !== introSvg || e.propertyName !== 'transform') return;
        introSvg.removeEventListener('transitionend', onTransitionEnd);
        completeHandoff(true);
      };
      introSvg.addEventListener('transitionend', onTransitionEnd);

      const fallbackId = window.setTimeout(() => {
        introSvg.removeEventListener('transitionend', onTransitionEnd);
        completeHandoff(true);
      }, HANDOFF_FALLBACK_MS);
      timersRef.current.push(fallbackId);

      // Double requestAnimationFrame ensures layout/opacity class changes flush before flight
      const raf1 = window.requestAnimationFrame(() => {
        const raf2 = window.requestAnimationFrame(() => {
          if (handoffDoneRef.current) return;
          introSvg.style.transition = `transform ${DOCK_DURATION_MS}ms cubic-bezier(0.76, 0, 0.24, 1)`;
          introSvg.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(${scale})`;
        });
        rafsRef.current.push(raf2);
      });
      rafsRef.current.push(raf1);
    },
    [completeHandoff]
  );

  useEffect(() => {
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (prefersReduced) {
      completeHandoff(false);
      return;
    }

    // Ensure intro lock class is active on fresh mount when animations are allowed
    if (!startedDockRef.current && !handoffDoneRef.current) {
      document.body.classList.add('is-intro-active');
    }

    let cancelled = false;

    const constructionWait = new Promise<void>((resolve) => {
      const id = window.setTimeout(resolve, CONSTRUCTION_MS);
      timersRef.current.push(id);
    });

    const fontsWait = new Promise<void>((resolve) => {
      const capId = window.setTimeout(resolve, FONT_TIMEOUT_MS);
      timersRef.current.push(capId);
      if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(
          () => resolve(),
          () => resolve()
        );
      } else {
        resolve();
      }
    });

    Promise.all([constructionWait, fontsWait]).then(() => {
      if (!cancelled) {
        startDock({ skipped: false });
      }
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === ' ' || e.key === 'Enter') {
        startDock({ skipped: true });
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      cancelled = true;
      window.removeEventListener('keydown', onKeyDown);
      clearScheduled();
      document.body.classList.remove('is-intro-active', 'is-intro-docking');
    };
  }, [clearScheduled, completeHandoff, startDock]);

  if (phase === 'done') return null;

  const isDocking = phase === 'docking';

  return (
    <div
      id="brand-intro"
      role="presentation"
      onClick={() => startDock({ skipped: true })}
      className={isDocking ? 'brand-intro is-docking' : 'brand-intro'}
    >
      {/* Layer 1: Dark brand radial backdrop (fades via opacity ONLY) */}
      <div className="intro-backdrop" aria-hidden="true" />

      {/* Layer 2: Ambient violet/cyan radial glow + subtle dashed orbit ring */}
      <div className="intro-ambient" aria-hidden="true">
        <div className="intro-glow" />
        <div className="intro-ring" />
      </div>

      {/* Layer 3: Centered stage holding the flying SVG + tagline below */}
      <div className="intro-stage">
        <BrandLogoSvg
          id="intro-logo-svg"
          variant="intro"
          siteName={siteName}
          className={
            skippedEarly
              ? 'intro-logo-svg is-skip-complete'
              : isDocking
              ? 'intro-logo-svg is-docking-svg'
              : 'intro-logo-svg'
          }
        />

        {/* Thin accent rule + brand tagline (fades via opacity ONLY so flex center never shifts) */}
        <div className="intro-meta" aria-hidden="true">
          <div className="intro-rule" />
          <p className="intro-tagline">{tagline}</p>
        </div>
      </div>

      <span className="intro-skip-hint" aria-hidden="true">
        Tap anywhere to skip
      </span>
    </div>
  );
}
