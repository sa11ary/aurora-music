import { useEffect, useState } from "react";
import clsx from "clsx";
import { Music2 } from "lucide-react";
import { fallbackPalette } from "../lib/colors";

interface CoverProps {
  src?: string | null;
  trackId?: string;
  alt: string;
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
  className,
  rounded = "rounded-xl",
  iconClassName,
  small = false,
}: CoverProps) {
  const [stage, setStage] = useState(0);

  useEffect(() => {
    setStage(0);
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

  return (
    <div
      className={clsx(
        "relative shrink-0 overflow-hidden bg-white/[0.05]",
        rounded,
        className,
      )}
    >
      {rendered ? (
        <img
          src={rendered}
          alt={alt}
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setStage((current) => current + 1)}
          className="h-full w-full object-cover"
        />
      ) : (
        <div
          className="flex h-full w-full items-center justify-center"
          style={{
            background: `linear-gradient(145deg, ${palette
              .map((color) => `rgb(${color[0]},${color[1]},${color[2]})`)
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
