import { useMemo } from "react";
import { mergeArtistNames, parseTrackArtists } from "../lib/artists";

interface ArtistLinksProps {
  artist: string | null | undefined;
  title?: string | null;
  /** Полный список из `track_metadata` (Deezer / iTunes RU), если уже загружен. */
  artists?: string[] | null;
  className?: string;
  linkClassName?: string;
  /** Called after navigation (e.g. close Spotlight). */
  onNavigate?: () => void;
}

interface NavDetail { type: "artist"; name: string }

/**
 * Все исполнители трека через запятую; каждое имя — отдельная ссылка на карточку.
 * Rendered as spans (role="link") so links can safely live inside other buttons —
 * no invalid nested <button> markup.
 */
export function ArtistLinks({ artist, title, artists, className, linkClassName, onNavigate }: ArtistLinksProps) {
  const names = useMemo(
    () => mergeArtistNames(artists ?? [], parseTrackArtists(artist, title)),
    [artist, title, artists],
  );
  if (names.length === 0) return <span className={className}>{artist ?? ""}</span>;

  const open = (name: string) => {
    window.dispatchEvent(new CustomEvent<NavDetail>("aurora:navigate", { detail: { type: "artist", name } }));
    onNavigate?.();
  };

  return (
    <span className={className}>
      {names.map((name, index) => (
        <span key={`${name}-${index}`}>
          <span
            role="link"
            tabIndex={0}
            title={`Открыть карточку: ${name}`}
            onClick={(event) => {
              event.stopPropagation();
              event.preventDefault();
              open(name);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.stopPropagation();
                event.preventDefault();
                open(name);
              }
            }}
            className={
              "cursor-pointer text-inherit transition-colors hover:text-white hover:underline " +
              (linkClassName ?? "")
            }
          >
            {name}
          </span>
          {index < names.length - 1 ? <span className="text-inherit">, </span> : null}
        </span>
      ))}
    </span>
  );
}
