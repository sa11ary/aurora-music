import { useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { Music2 } from "lucide-react";
import { css, fallbackPalette } from "../lib/colors";
import { primaryArtist } from "../lib/artists";
import { getTrackMeta, loadTrackMeta } from "../lib/trackMeta";

interface CoverProps {
  src?: string | null;
  trackId?: string;
  alt: string;
  /** Artist + title of THIS track: used for the verified square artwork lookup. */
  artist?: string | null;
  title?: string | null;
  className?: string;
  rounded?: string;
  iconClassName?: string;
  /** Small list thumbnails request a small artwork size, never heavy HD. */
  small?: boolean;
}

/**
 * YouTube only serves 16:9 video stills (`i.ytimg.com`) — screenshots with
 * text, not album art. A verified square cover (Deezer / iTunes, resolved by
 * the backend with a strict artist + title match) is therefore preferred, and
 * the video still stays as the fallback.
 */
function isVideoStill(url: string | null | undefined): boolean {
  return Boolean(url && /^https?:\/\/(?:i|img)\.ytimg\.com\//i.test(url));
}

/** Sources that already are square album artwork. */
function isSquareArtwork(url: string | null | undefined): boolean {
  if (!url) return false;
  return (
    /^https?:\/\/lh3\.googleusercontent\.com\//i.test(url) ||
    /^https?:\/\/i\.scdn\.co\//i.test(url) ||
    /^https?:\/\/cdn-images\.dzcdn\.net\//i.test(url) ||
    /^https?:\/\/is\d*-ssl\.mzstatic\.com\//i.test(url)
  );
}

function isPlaceholderArtist(artist: string): boolean {
  const key = artist.trim().toLowerCase();
  return (
    !key ||
    key === "youtube music" ||
    key === "yt music" ||
    key === "youtube" ||
    key === "неизвестный исполнитель" ||
    key === "unknown artist" ||
    key === "unknown" ||
    key === "various artists"
  );
}

function isUnplayableTitle(title: string): boolean {
  const key = title.trim().toLowerCase();
  return key === "deleted video" || key === "private video" || !key;
}

function smallVariant(url: string, small: boolean): string {
  if (!small) return url;
  let out = url.replace(/\/(maxresdefault|sddefault|hqdefault|hq720|default)\.jpg/i, "/mqdefault.jpg");
  out = out.replace(/\/600x600(?:bb)?\.(jpg|png|webp)$/i, "/200x200bb.$1");
  return out;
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
  const cleanArtist = (artist ?? "").trim();
  const cleanTitle = (title ?? "").trim() || alt.trim();
  const coverKey = `${trackId ?? ""}::${cleanArtist}::${cleanTitle}::${src ?? ""}`;

  const [artworkState, setArtwork] = useState<{ key: string; url: string } | null>(null);
  const [stage, setStage] = useState(0);
  const [visible, setVisible] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  // Bound to `coverKey`: a late answer for the previous track is ignored.
  const artwork = artworkState && artworkState.key === coverKey ? artworkState.url : "";
  const squareSource = isSquareArtwork(src) ? (src ?? null) : null;
  const wantsArtwork =
    !squareSource &&
    (!src || isVideoStill(src)) &&
    !isPlaceholderArtist(primaryArtist(cleanArtist, cleanTitle)) &&
    !isUnplayableTitle(cleanTitle) &&
    Boolean(trackId || isVideoStill(src));

  // Only artwork that comes into view is resolved: scrolling a 2000-row
  // playlist must not spawn thousands of lookups (`loadTrackMeta` also caps
  // concurrency and shares its cache with the artists/album columns).
  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "320px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!wantsArtwork || !visible || !cleanArtist) return;
    let cancelled = false;
    const key = coverKey;
    const cached = getTrackMeta(cleanArtist, cleanTitle)?.cover;
    if (cached) {
      setArtwork({ key, url: cached });
      return () => {
        cancelled = true;
      };
    }
    void loadTrackMeta(cleanArtist, cleanTitle).then((meta) => {
      if (cancelled || !meta?.cover) return;
      setArtwork((current) => (current?.key === key ? current : { key, url: meta.cover }));
    });
    return () => {
      cancelled = true;
    };
  }, [wantsArtwork, visible, cleanArtist, cleanTitle, coverKey]);

  // A different track starts from its own first candidate again.
  useEffect(() => {
    setStage(0);
  }, [coverKey, artwork]);

  const fallbackHq = trackId ? `https://i.ytimg.com/vi/${trackId}/hqdefault.jpg` : "";
  const fallbackMq = trackId ? `https://i.ytimg.com/vi/${trackId}/mqdefault.jpg` : "";

  const ladder = useMemo(() => {
    const list: string[] = [];
    if (squareSource) {
      list.push(squareSource);
    } else {
      if (artwork) list.push(artwork);
      if (src) list.push(src);
    }
    if (fallbackHq) list.push(fallbackHq);
    if (fallbackMq) list.push(fallbackMq);
    const unique: string[] = [];
    for (const url of list) {
      const sized = smallVariant(url, small);
      if (sized && !unique.includes(sized)) unique.push(sized);
    }
    return unique;
  }, [squareSource, artwork, src, fallbackHq, fallbackMq, small]);

  const displayed = ladder[stage] ?? null;
  const palette = useMemo(() => fallbackPalette(trackId || alt || "aurora"), [trackId, alt]);

  return (
    <div
      ref={containerRef}
      className={clsx("relative shrink-0 overflow-hidden bg-white/[0.05]", rounded, className)}
    >
      {displayed ? (
        <img
          key={displayed}
          src={displayed}
          alt={alt}
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setStage((current) => current + 1)}
          className="h-full w-full object-cover"
          style={{ aspectRatio: "1 / 1", objectFit: "cover" }}
        />
      ) : (
        <div
          className="flex h-full w-full items-center justify-center"
          style={{
            background: `linear-gradient(145deg, ${palette.map((color) => css(color)).join(", ")})`,
          }}
        >
          <Music2 className={clsx("h-1/3 w-1/3 text-white/55", iconClassName)} />
        </div>
      )}
      <div className="pointer-events-none absolute inset-0 ring-1 ring-inset ring-white/10" />
    </div>
  );
}
