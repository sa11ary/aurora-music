import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { motion } from "framer-motion";
import { Clock3, Play, RefreshCw, Shuffle, Stethoscope } from "lucide-react";
import { usePlayer } from "../state/PlayerContext";
import { useToast } from "../state/ToastContext";
import { formatTotal, pluralTracks } from "../lib/format";
import { Cover } from "./Cover";
import { TrackRow } from "./TrackRow";
import type { Track } from "../types";

interface CollectionViewProps {
  kind: string;
  title: string;
  description?: string;
  cover?: string;
  /** Current playlist id for Smart Shuffle quick-save recommendations. */
  sourceId?: string | null;
  tracks: Track[];
  loading?: boolean;
  error?: string | null;
  icon?: ReactNode;
  onRetry?: () => void;
  progress?: { loaded: number; total: number | null } | null;
  hiddenCount?: number;
  removable?: boolean;
  onRemove?: (track: Track) => void;
  onDoctor?: () => void;
  notice?: ReactNode;
}

export function CollectionView({
  kind,
  title,
  description,
  cover,
  sourceId = null,
  tracks,
  loading = false,
  error,
  icon,
  onRetry,
  progress,
  hiddenCount = 0,
  removable = false,
  onRemove,
  onDoctor,
  notice,
}: CollectionViewProps) {
  const player = usePlayer();
  const toast = useToast();
  const scrollRef = useRef<HTMLDivElement>(null);

  const totalSeconds = useMemo(
    () => tracks.reduce((sum, track) => sum + (track.duration || 0), 0),
    [tracks],
  );

  const start = (shuffle = false) => {
    if (tracks.length === 0) {
      toast.push("Здесь пока нет треков.", "info");
      return;
    }
    player.playFrom(tracks, 0, shuffle, sourceId);
  };

  const currentTrackId = player.track?.id ?? null;
  const isPlaying = player.isPlaying;
  const playFrom = player.playFrom;
  const toggle = player.toggle;
  const renderRow = useCallback(
    (track: Track, index: number) => (
      <TrackRow
        track={track}
        index={index}
        active={currentTrackId === track.id}
        playing={isPlaying}
        onPlay={() => {
          if (currentTrackId === track.id) toggle();
          else playFrom(tracks, index, false, sourceId);
        }}
        removable={removable}
        onRemove={() => onRemove?.(track)}
      />
    ),
    [currentTrackId, isPlaying, onRemove, playFrom, removable, sourceId, toggle, tracks],
  );

  return (
    <div ref={scrollRef} className="scroll-area h-full overflow-y-auto">
      <div className="relative mb-2 px-8 pb-6 pt-2">
        {/* Seamless full-width header fade. Absolute, no clipping, pointer-events-none,
            z-index below the track table; fades to transparent so there is no hard seam
            with the app background, stays put on scroll, never clipped at edges. */}
        <div className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-[560px]" aria-hidden>
          {cover ? (
            <img
              src={cover}
              alt=""
              draggable={false}
              className="absolute inset-0 h-full w-full scale-110 object-cover opacity-[0.24] blur-[32px]"
            />
          ) : (
            <div className="absolute inset-0 bg-gradient-to-b from-white/[0.04] to-transparent" />
          )}
          <div className="absolute inset-0 bg-gradient-to-b from-[#07070b]/85 via-[#07070b]/45 to-transparent" />
          <div
            className="absolute inset-0"
            style={{
              background:
                "linear-gradient(to bottom, transparent 0%, transparent 34%, rgba(7,7,11,0.14) 50%, rgba(7,7,11,0.32) 62%, rgba(7,7,11,0.55) 74%, rgba(7,7,11,0.75) 85%, rgba(7,7,11,0.88) 94%, transparent 100%)",
            }}
          />
        </div>

        <div className="mx-auto flex max-w-[1180px] flex-wrap items-end gap-7 pt-7">
          <motion.div
            initial={{ opacity: 0, scale: 0.94, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            transition={{ type: "spring", stiffness: 260, damping: 28 }}
            className="relative"
          >
            {cover || !icon ? (
              <Cover
                src={cover}
                alt={title}
                className="h-[190px] w-[190px] shadow-[0_34px_70px_-26px_rgba(0,0,0,0.95)]"
                rounded="rounded-[18px]"
                iconClassName="h-14 w-14"
              />
            ) : (
              <div className="flex h-[190px] w-[190px] items-center justify-center rounded-[18px] bg-gradient-to-br from-[#ff5c7a] via-[#c043b0] to-[#7a3cff] text-white shadow-[0_34px_70px_-26px_rgba(255,55,95,0.6)]">
                {icon}
              </div>
            )}
          </motion.div>

          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.05, type: "spring", stiffness: 260, damping: 28 }}
            className="min-w-0 flex-1 pb-1"
          >
            <div className="text-[10.5px] font-semibold uppercase tracking-[0.2em] text-white/45">
              {kind}
            </div>
            <h1 className="mt-2 max-w-[720px] text-[42px] font-bold leading-[1.05] tracking-[-0.045em] text-white">
              {title}
            </h1>
            {description && (
              <p className="mt-3 max-w-[620px] text-[13px] leading-relaxed text-white/48">
                {description}
              </p>
            )}
            <div className="mt-4 flex flex-wrap items-center gap-2 text-[11.5px] text-white/38">
              <span title={hiddenCount > 0 ? `${hiddenCount} скрытых / недоступных элементов` : undefined}>
                {pluralTracks(tracks.length)}
              </span>
              {totalSeconds > 0 && (
                <>
                  <span className="text-white/15">•</span>
                  <span className="flex items-center gap-1">
                    <Clock3 className="h-3 w-3" />
                    {formatTotal(totalSeconds)}
                  </span>
                </>
              )}
            </div>
            {loading && progress && (
              <div className="mt-2 text-[11.5px] font-medium tabular-nums text-white/45">
                Загружено {progress.loaded}
                {progress.total != null ? ` из ${progress.total}` : ""}…
              </div>
            )}

            <div className="mt-5 flex items-center gap-2.5">
              <motion.button
                type="button"
                whileHover={{ scale: 1.045 }}
                whileTap={{ scale: 0.95 }}
                onClick={() => start()}
                disabled={loading}
                className="flex h-11 items-center gap-2 rounded-full bg-white px-6 text-[13px] font-semibold text-black shadow-[0_16px_38px_-14px_rgba(255,255,255,0.5)] disabled:opacity-50"
              >
                <Play className="h-4 w-4 fill-current" />
                Слушать
              </motion.button>
              <motion.button
                type="button"
                whileHover={{ scale: 1.045 }}
                whileTap={{ scale: 0.95 }}
                onClick={() => start(true)}
                disabled={loading}
                aria-pressed={player.shuffleMode === "shuffle"}
                className={player.shuffleMode === "shuffle"
                  ? "flex h-11 items-center gap-2 rounded-full border border-[#ff6f8d]/45 bg-[#ff6f8d]/[0.16] px-5 text-[13px] font-medium text-[#ff8fa6] shadow-[0_10px_26px_-14px_rgba(255,111,141,0.55)] disabled:opacity-50"
                  : "flex h-11 items-center gap-2 rounded-full border border-white/15 bg-white/[0.05] px-5 text-[13px] font-medium text-white/85 disabled:opacity-50"}
              >
                <Shuffle className={player.shuffleMode === "shuffle" ? "h-3.5 w-3.5 text-[#ff6f8d]" : "h-3.5 w-3.5"} />
                Перемешать
              </motion.button>
              {onDoctor && (
                <motion.button type="button" onClick={onDoctor} disabled={loading} className="flex h-11 items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.05] px-4 text-[12px] font-medium text-white/80 disabled:opacity-40"><Stethoscope className="h-3.5 w-3.5" />Доктор плейлиста</motion.button>
              )}
              {onRetry && (
                <motion.button
                  type="button"
                  whileHover={{ scale: 1.045 }}
                  whileTap={{ scale: 0.95 }}
                  onClick={onRetry}
                  disabled={loading}
                  aria-label="Обновить"
                  className="flex h-11 items-center gap-2 rounded-full border border-white/15 bg-white/[0.05] px-4 text-[13px] font-medium text-white/85 disabled:opacity-50"
                >
                  <RefreshCw className={loading ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"} />
                  Обновить
                </motion.button>
              )}
            </div>
          </motion.div>
        </div>
      </div>

      <div className="mx-auto max-w-[1180px] px-8 pb-10">
        {loading && (
          <div className="space-y-1">
            {progress && progress.loaded > 0 && (
              <div className="px-3 py-1.5 text-[11.5px] font-medium tabular-nums text-white/45">
                Загружено {progress.loaded}
                {progress.total != null ? ` из ${progress.total}` : ""}…
              </div>
            )}
            {Array.from({ length: 9 }).map((_, index) => (
              <div key={index} className="flex items-center gap-3 px-3 py-2.5">
                <div className="h-10 w-10 animate-pulse rounded-[7px] bg-white/[0.05]" />
                <div className="flex-1">
                  <div className="h-3 w-1/3 animate-pulse rounded-full bg-white/[0.06]" />
                  <div className="mt-2 h-2.5 w-1/5 animate-pulse rounded-full bg-white/[0.04]" />
                </div>
              </div>
            ))}
          </div>
        )}

        {!loading && error && (
          <div className="rounded-2xl border border-white/[0.07] bg-white/[0.03] px-6 py-10 text-center">
            <div className="text-[14px] font-semibold text-white/75">Не удалось загрузить</div>
            <p className="mx-auto mt-1.5 max-w-md text-[12.5px] leading-relaxed text-white/40">
              {error}
            </p>
            {onRetry && (
              <motion.button
                type="button"
                whileHover={{ scale: 1.04 }}
                whileTap={{ scale: 0.96 }}
                onClick={onRetry}
                className="mt-4 rounded-full border border-white/15 bg-white/[0.06] px-4 py-2 text-[12px] font-medium text-white/80"
              >
                Повторить
              </motion.button>
            )}
          </div>
        )}

        {notice}
        {!loading && !error && tracks.length > 0 && (
          <>
            <div className="mb-2 grid grid-cols-[26px_minmax(0,1fr)_auto] items-center gap-3 border-b border-white/[0.06] px-3 pb-2.5 text-[10px] font-semibold uppercase tracking-[0.15em] text-white/28 lg:grid-cols-[26px_minmax(0,2.4fr)_minmax(0,1.3fr)_auto]">
              <span>#</span>
              <span>Название</span>
              <span className="hidden lg:block">Альбом</span>
              <Clock3 className="h-3 w-3" />
            </div>
            {tracks.length > VIRTUAL_THRESHOLD ? (
              <VirtualizedTracks
                tracks={tracks}
                scrollParentRef={scrollRef}
                renderRow={renderRow}
              />
            ) : (
              <div className="space-y-0.5">
                {tracks.map((track, index) => (
                  <motion.div
                    key={`${track.id}-${index}`}
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: Math.min(index * 0.014, 0.35) }}
                    style={{ contentVisibility: "auto", containIntrinsicSize: "auto 58px" }}
                  >
                    {renderRow(track, index)}
                  </motion.div>
                ))}
              </div>
            )}
          </>
        )}

        {!loading && !error && tracks.length === 0 && (
          <div className="rounded-2xl border border-dashed border-white/[0.08] px-6 py-14 text-center">
            <div className="text-[14px] font-semibold text-white/65">Пока пусто</div>
            <p className="mt-1 text-[12.5px] text-white/35">
              Добавьте треки в этот плейлист на YouTube Music — они появятся здесь.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

const VIRTUAL_THRESHOLD = 120;
const ROW_HEIGHT = 58;
const OVERSCAN = 8;

const VirtualizedTracks = memo(function VirtualizedTracks({
  tracks,
  scrollParentRef,
  renderRow,
}: {
  tracks: Track[];
  scrollParentRef: React.RefObject<HTMLDivElement>;
  renderRow: (track: Track, index: number) => ReactNode;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState({ start: 0, end: 40 });

  const recompute = useCallback(() => {
    const list = listRef.current;
    const parent = scrollParentRef.current;
    if (!list || !parent) return;
    const listRect = list.getBoundingClientRect();
    const parentRect = parent.getBoundingClientRect();
    const listTop = listRect.top - parentRect.top + parent.scrollTop;
    const scrolledInto = parent.scrollTop - listTop;
    const viewport = parent.clientHeight;
    const start = Math.max(0, Math.floor(scrolledInto / ROW_HEIGHT) - OVERSCAN);
    const end = Math.min(tracks.length, Math.ceil((scrolledInto + viewport) / ROW_HEIGHT) + OVERSCAN);
    setRange((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
  }, [tracks.length, scrollParentRef]);

  useLayoutEffect(() => {
    recompute();
  }, [recompute, tracks.length]);

  useEffect(() => {
    const parent = scrollParentRef.current;
    if (!parent) return;
    parent.addEventListener("scroll", recompute, { passive: true });
    window.addEventListener("resize", recompute);
    const observer = new ResizeObserver(recompute);
    observer.observe(parent);
    if (listRef.current) observer.observe(listRef.current);
    return () => {
      parent.removeEventListener("scroll", recompute);
      window.removeEventListener("resize", recompute);
      observer.disconnect();
    };
  }, [recompute, scrollParentRef]);

  const total = tracks.length * ROW_HEIGHT;
  const visible: ReactNode[] = [];
  for (let index = range.start; index < range.end; index++) {
    visible.push(
      <div
        key={`${tracks[index].id}-${index}`}
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          height: ROW_HEIGHT,
          transform: `translateY(${index * ROW_HEIGHT}px)`,
          contentVisibility: "auto",
          containIntrinsicSize: `auto ${ROW_HEIGHT}px`,
        }}
      >
        {renderRow(tracks[index], index)}
      </div>,
    );
  }

  return (
    <div ref={listRef} style={{ position: "relative", height: total }}>
      {visible}
    </div>
  );
});
