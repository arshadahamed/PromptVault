'use client';
import { useState, useCallback, useEffect, useRef } from 'react';
import { isVideoUrl } from '@/lib/vibe-coding';

interface LazyImageProps {
  src: string;
  videoSrc?: string;
  playVideo?: boolean;
  alt: string;
  className?: string;
  style?: React.CSSProperties;
  gradientFrom: string;
  gradientTo: string;
  eager?: boolean;
  highPriority?: boolean;
}

/**
 * Ultra-fast image + motion video preview component:
 * - Renders `<img>` directly in SSR HTML so the browser preload scanner starts fetching
 *   above-the-fold images before React hydration even finishes.
 * - Uses native C++ browser `loading="lazy"` for below-the-fold images (0 JS IntersectionObservers).
 * - Detects already-cached images synchronously on mount via `img.complete` so cached images
 *   appear in 0ms with no fade delay.
 * - Supports optional hover-triggered `videoSrc` overlay OR direct video `src` with `preload="metadata"`.
 */
export function LazyImage({
  src,
  videoSrc,
  playVideo = false,
  alt,
  className,
  style,
  gradientFrom,
  gradientTo,
  eager = false,
  highPriority = false,
}: LazyImageProps) {
  const primaryIsVideo = isVideoUrl(src);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [videoReady, setVideoReady] = useState(false);
  const [videoFailed, setVideoFailed] = useState(false);
  const primaryVideoRef = useRef<HTMLVideoElement | null>(null);

  const handleImgRef = useCallback((img: HTMLImageElement | null) => {
    if (img && img.complete) {
      if (img.naturalWidth > 0) {
        setLoaded(true);
      }
    }
  }, []);

  useEffect(() => {
    if (!primaryIsVideo || !primaryVideoRef.current) return;
    const vid = primaryVideoRef.current;
    if (playVideo) {
      vid.play().catch(() => {});
    } else {
      vid.pause();
    }
  }, [primaryIsVideo, playVideo]);

  return (
    <div className="absolute inset-0">
      {/* Lightweight gradient placeholder (fades out in 150ms when media is ready) */}
      <div
        className="absolute inset-0 pointer-events-none"
        style={{
          background: `linear-gradient(135deg, ${gradientFrom}, ${gradientTo})`,
          opacity: loaded && !failed ? 0 : 1,
          transition: 'opacity 0.15s ease-out',
        }}
      />

      {!failed && primaryIsVideo ? (
        <video
          ref={primaryVideoRef}
          src={src}
          muted
          loop
          playsInline
          preload={eager ? 'metadata' : 'none'}
          aria-label={alt}
          className={className}
          style={{
            ...style,
            opacity: loaded ? 1 : 0,
            transition: 'opacity 0.15s ease-out, transform 0.35s cubic-bezier(0.16, 1, 0.3, 1)',
          }}
          onLoadedData={() => setLoaded(true)}
          onCanPlay={() => setLoaded(true)}
          onError={() => setFailed(true)}
        />
      ) : (
        !failed && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            ref={handleImgRef}
            src={src}
            alt={alt}
            className={className}
            style={{
              ...style,
              opacity: loaded ? 1 : 0,
              transition: 'opacity 0.15s ease-out, transform 0.35s cubic-bezier(0.16, 1, 0.3, 1)',
            }}
            loading={eager ? 'eager' : 'lazy'}
            decoding="async"
            fetchPriority={highPriority ? 'high' : eager ? 'auto' : 'low'}
            onLoad={() => setLoaded(true)}
            onError={() => setFailed(true)}
          />
        )
      )}

      {/* Optional hover motion video layered seamlessly over the static poster */}
      {!primaryIsVideo && videoSrc && playVideo && !videoFailed && (
        <video
          src={videoSrc}
          autoPlay
          muted
          loop
          playsInline
          preload="metadata"
          className={className}
          style={{
            ...style,
            opacity: videoReady ? 1 : 0,
            transition: 'opacity 0.2s ease-out, transform 0.35s cubic-bezier(0.16, 1, 0.3, 1)',
          }}
          onPlaying={() => setVideoReady(true)}
          onLoadedData={() => setVideoReady(true)}
          onError={() => setVideoFailed(true)}
        />
      )}
    </div>
  );
}
