import { useEffect, useState } from "react";
import clsx from "clsx";
import { Music2 } from "lucide-react";
import { css, fallbackPalette } from "../lib/colors";

interface CoverProps {
  src?: string | null;
  trackId?: string;
  alt: string;
  /** Artist + title for square iTunes artwork fallback. */
  artist?: string | null;
  title?: string | null;
  className?: string;
  rounded?: string;
  iconClassName?: string;
  /** Small list thumbnails use YouTube `mqdefault`/`default`, never heavy HD. */
  small?: boolean;
}

export function Cover({
  src,
  trackId,
  alt,
  artist,
  title,
  className,
  rounded = "rounded-xl",
  iconClassName,
  small = false,
}: CoverProps) {
  const [stage, setStage] = useState(0);
  const [itunesCover, setItunesCover] = useState<string | null>(null);

  useEffect(() => {
    setStage(0);
    setItunesCover(null);
  }, [src]);

  // YouTube only guarantees hqdefault; maxresdefault exists for most but not
  // all uploads, so walk down the ladder before giving up on artwork.
  const fallback = trackId
    ? `https://i.ytimg.com/vi/${trackId}/hqdefault.jpg`
    : undefined;
  const medium = trackId
    ? `https://i.ytimg.com/vi/${trackId}/mqdefault.jpg`
    : undefined;
  const source =
    stage === 0 ? src || fallback : stage === 1 ? fallback : stage === 2 ? medium : undefined;
  // Small row thumbnails: downscale YouTube art to `mqdefault` (medium) instead of HD.
  const rendered = small ? smallVariant(source, trackId) : source;
  const palette = fallbackPalette(trackId || alt || "aurora");
  const hasSquareGoogleCover = Boolean(rendered?.startsWith("https://lh3.googleusercontent.com"));
  const displayedCover = hasSquareGoogleCover ? rendered : (itunesCover ?? rendered);

  useEffect(() => {
    let cancelled = false;
    setItunesCover(null);
    const queryArtist = (artist ?? "").trim();
    const queryTitle = (title ?? alt).trim();
    if (hasSquareGoogleCover || !queryTitle) return () => { cancelled = true; };

    const term = encodeURIComponent(`${queryArtist} ${queryTitle}`.trim());
    const url = `https://itunes.apple.com/search?term=${term}&entity=song&limit=1`;
    void fetch(url)
      .then((response) => (response.ok ? response.json() : null))
      .then((json: { results?: { artworkUrl100?: string }[] } | null) => {
        if (cancelled) return;
        const artwork = json?.results?.[0]?.artworkUrl100;
        if (artwork) setItunesCover(artwork.replace("100x100", "600x600"));
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [alt, artist, hasSquareGoogleCover, title]);

  return (
    <div
      className={clsx(
        "relative shrink-0 overflow-hidden bg-white/[0.05]",
        rounded,
        className,
      )}
    >
      {displayedCover ? (
        <img
          src={displayedCover}
          alt={alt}
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => { if (itunesCover) setItunesCover(null); else setStage((current) => current + 1); }}
          className="h-full w-full object-cover"
          style={{ aspectRatio: "1 / 1", objectFit: "cover" }}
        />
      ) : (
        <div
          className="flex h-full w-full items-center justify-center"
          style={{
            background: `linear-gradient(145deg, ${palette
              .map((color) => css(color))
              .join(", ")})`,
          }}
        >
          <Music2 className={clsx("h-1/3 w-1/3 text-white/55", iconClassName)} />
        </div>
      )}
      <div className="pointer-events-none absolute inset-0 ring-1 ring-inset ring-white/10" />
    </div>
  );
}

function smallVariant(url: string | null | undefined, trackId?: string): string | null | undefined {
  if (url) {
    // Rewrite YouTube artwork to medium thumbnail for tiny list icons.
    return url.replace(/\/(maxresdefault|sddefault|hqdefault|hq720|default)\.jpg/i, "/mqdefault.jpg");
  }
  return trackId ? `https://i.ytimg.com/vi/${trackId}/mqdefault.jpg` : url;
}
