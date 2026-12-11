import { ListMusic, Play, Sparkles, Shuffle, X } from "lucide-react";
import clsx from "clsx";
import { usePlayer } from "../state/PlayerContext";
import { useEffect, useMemo, useRef, useState } from "react";
import { formatTime } from "../lib/format";
import { api } from "../lib/api";
import { AddToPlaylist } from "./AddToPlaylist";
import { ArtistLinks } from "./ArtistLinks";
import { Cover } from "./Cover";
import { Equalizer } from "./Equalizer";
import { useTrackMeta } from "../lib/trackMeta";
import { useToast } from "../state/ToastContext";
import type { Track } from "../types";

/** Renders «Умное перемешивание» for a queue row; only the first visible rows
 *  request metadata so opening a 1300-track queue never triggers a storm. */
function QueueArtists({ track, withMeta }: { track: Track; withMeta: boolean }) {
  const meta = useTrackMeta(withMeta ? track.artist : "", withMeta ? track.title : "");
  return <ArtistLinks artist={track.artist} title={track.title} artists={meta?.artists} />;
}

const PAST_VISIBLE = 5;
const UPCOMING_VISIBLE = 50;
const META_ROWS = 15;
/** Floating `PlayerDock` height (86 px) + its 12 px inset + a small gap, so the
 *  panel ends above the dock instead of extending past the bottom bar. */
const DOCK_CLEARANCE = 106;

/** Smart rec: one click saves into the currently playing playlist; + -> ✓. */
function SmartAddButton({ track }: { track: Track }) {
  const player = usePlayer();
  const toast = useToast();
  const [added, setAdded] = useState(false);
  const [busy, setBusy] = useState(false);
  const currentPlaylistId = player.currentPlaylistId;
  const canQuickAdd = Boolean(
    currentPlaylistId &&
      currentPlaylistId !== "LL" &&
      !currentPlaylistId.startsWith("spotify"),
  );

  if (!canQuickAdd || !currentPlaylistId) return <AddToPlaylist track={track} />;
  const playlistId = currentPlaylistId;

  const onClick = async (event: React.MouseEvent) => {
    event.stopPropagation();
    event.preventDefault();
    if (added || busy) return;
    setBusy(true);
    try {
      const savedTrack: Track = { ...track, isSmartShuffle: false, source: undefined };
      if (playlistId.startsWith("local-")) {
        await api.localAddToPlaylist(playlistId, savedTrack);
      } else {
        await api.addToPlaylist(playlistId, track.id);
      }
      setAdded(true);
      toast.push("Рекомендация добавлена в текущий плейлист", "success");
    } catch (error) {
      toast.push(typeof error === "string" ? error : "Не удалось добавить", "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      aria-label={added ? "Добавлено в плейлист" : "Добавить в плейлист"}
      title={added ? "Добавлено" : "Добавить в плейлист"}
      disabled={busy || added}
      onMouseDown={(event) => event.stopPropagation()}
      onClick={(event) => void onClick(event)}
      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-white/10 bg-white/[0.06] text-white/70 shadow-[inset_0_1px_0_rgba(255,255,255,0.10)] transition hover:bg-white/[0.12] hover:text-white disabled:cursor-default disabled:opacity-90"
    >
      <span aria-hidden="true" className="text-[13px] leading-none">{added ? "✓" : "+"}</span>
    </button>
  );
}

export function QueuePanel() {
  const player = usePlayer();
  const activeRef = useRef<HTMLDivElement | null>(null);
  const rawQueue = Array.isArray(player.queue) ? player.queue : [];
  const upNextQueue = Array.isArray(player.upNextQueue) ? player.upNextQueue : [];
  const smart = player.shuffleMode === "smart";
  const [extraUpcoming, setExtraUpcoming] = useState(UPCOMING_VISIBLE);

  // Self-healing view model: `queue` + `index` are two separate states in
  // `PlayerContext` and can briefly disagree (the sounding track was removed
  // from the queue, wave mode appended beyond the tail, smart rebuild swapped
  // the queue). Never show «Очередь 0» / «Очередь пуста» while a track is
  // actually selected or playing — the sounding track is the source of truth.
  const track = player.track;
  const queue = useMemo<Track[]>(
    () => (rawQueue.length > 0 ? rawQueue : track ? [track] : []),
    [rawQueue, track],
  );
  const current = useMemo(() => {
    if (queue.length === 0) return -1;
    const id = track?.id;
    if (id) {
      const found = queue.findIndex((item) => item.id === id);
      if (found >= 0) return found;
    }
    return player.index >= 0 && player.index < queue.length ? player.index : 0;
  }, [queue, player.index, track]);

  // Sliding window: at most 5 played + N upcoming tracks are ever in the DOM.
  const start = current >= 0 ? Math.max(0, current - PAST_VISIBLE) : 0;
  const anchor = current >= 0 ? current : 0;
  const end = Math.min(queue.length, anchor + extraUpcoming);
  const hasMore = end < queue.length;

  const open = player.isQueueOpen;

  // Fresh window every time the panel opens.
  useEffect(() => {
    if (!open) return;
    setExtraUpcoming(UPCOMING_VISIBLE);
  }, [open]);

  // Scroll the active row into view — only inside the queue, never the whole
  // workspace (no reflow jolt). Re-runs when the queue/current track settles, so
  // a freshly opened panel always lands on the right row.
  useEffect(() => {
    if (!open) return;
    const id = requestAnimationFrame(() => {
      const el = activeRef.current;
      if (!el) return;
      const scroller = el.closest(".scroll-area");
      if (!(scroller instanceof HTMLElement)) return;
      const er = el.getBoundingClientRect();
      const sr = scroller.getBoundingClientRect();
      scroller.scrollTop += er.top - sr.top - (scroller.clientHeight - er.height) / 2;
    });
    return () => cancelAnimationFrame(id);
  }, [open, current]);

  // One readable mode badge instead of the old duplicated (raw `smart` + truncated
  // «✦ Умное переме…») pair.
  const modeBadge = smart
    ? { label: "Умное перемешивание", icon: <Sparkles className="h-3 w-3 shrink-0" />, smart: true }
    : player.shuffleMode === "shuffle"
      ? { label: "Перемешивание", icon: <Shuffle className="h-3 w-3 shrink-0" />, smart: false }
      : null;

  return (
    <>
      {/* Lightweight scrim: no reflow; blocks stray clicks only while open. */}
      <div
        aria-hidden={!open}
        onClick={() => player.setQueueOpen(false)}
        style={{
          position: "absolute",
          inset: 0,
          zIndex: 30,
          backgroundColor: "rgba(0,0,0,.22)",
          opacity: open ? 1 : 0,
          transition: "opacity 180ms ease",
          pointerEvents: open ? "auto" : "none",
          visibility: open ? "visible" : "hidden",
        }}
      />
      <aside
        key="queue-panel"
        aria-hidden={!open}
        // Overlay slides in with GPU-only `transform`; `<main>` never reflows.
        className="flex flex-col overflow-hidden rounded-[22px] liquid-glass"
        style={{
          position: "absolute",
          top: 0,
          right: 0,
          // Stop above the floating PlayerDock so the panel never extends past
          // the bottom bar; no extra bottom padding needed anymore.
          bottom: DOCK_CLEARANCE,
          zIndex: 40,
          width: "min(380px, 88vw)",
          transform: open ? "translate3d(0, 0, 0)" : "translate3d(100%, 0, 0)",
          pointerEvents: open ? "auto" : "none",
          visibility: open ? "visible" : "hidden",
          transition: "transform 220ms cubic-bezier(0.22, 1, 0.36, 1), visibility 220ms",
          willChange: "transform",
          contain: "layout paint style",
          // Liquid Glass: translucent tinted base + light gradient sheen so the
          // AmbientBackground glows through while text stays readable.
          background:
            "linear-gradient(180deg, rgba(255,255,255,0.10) 0%, rgba(255,255,255,0.035) 16%, rgba(255,255,255,0) 42%), linear-gradient(180deg, rgba(30,30,38,0.60) 0%, rgba(17,17,23,0.68) 100%)",
          backdropFilter: "blur(32px) saturate(170%)",
          WebkitBackdropFilter: "blur(32px) saturate(170%)",
          border: "1px solid rgba(255,255,255,0.14)",
          boxShadow:
            "inset 0 1px 0 0 rgba(255,255,255,0.22), inset 1px 0 0 0 rgba(255,255,255,0.07), 0 24px 64px rgba(0,0,0,0.50), -18px 0 48px rgba(0,0,0,0.35)",
        }}
      >
        <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] bg-gradient-to-b from-white/[0.045] to-transparent px-4 py-3.5">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <ListMusic className="h-4 w-4 shrink-0 text-white/45" />
            <span className="shrink-0 text-[13px] font-semibold text-white/85">Очередь</span>
            <span className="shrink-0 rounded-full border border-white/10 bg-white/[0.06] px-1.5 py-[1px] text-[10.5px] font-semibold tabular-nums text-white/50 shadow-[inset_0_1px_0_rgba(255,255,255,0.10)]">
              {queue.length}
            </span>
            {modeBadge && (
              <span
                title={modeBadge.label}
                className={clsx(
                  "flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[10px] font-semibold leading-none shadow-[inset_0_1px_0_rgba(255,255,255,0.10)]",
                  modeBadge.smart
                    ? "border-[#ff8fa6]/[0.35] bg-[#ff8fa6]/[0.12] text-[#ffb3c6]"
                    : "border-white/10 bg-white/[0.05] text-white/60",
                )}
              >
                {modeBadge.icon}
                <span>{modeBadge.label}</span>
              </span>
            )}
          </div>
          <button
            type="button"
            aria-label="Закрыть очередь"
            onClick={() => player.setQueueOpen(false)}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-white/10 bg-white/[0.06] text-white/50 shadow-[inset_0_1px_0_rgba(255,255,255,0.10)] transition-colors hover:bg-white/[0.12] hover:text-white active:scale-90"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="scroll-area flex-1 overflow-y-auto px-2.5 py-2">
          {upNextQueue.length > 0 && (
            <div className="mb-2">
              <div className="mb-1 flex items-center justify-between px-1.5">
                <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-white/40">Далее в очереди</span>
                <button type="button" onClick={() => player.clearUpNext()} className="text-[10px] text-white/40 hover:text-white/80">Очистить</button>
              </div>
              {upNextQueue.map((t, i) => (
                <div key={`upnext-${t.id}-${i}`} className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 transition-colors hover:bg-white/[0.06]">
                  <span className="min-w-0 truncate text-[12px] text-white/80">{t.title} · <QueueArtists track={t} withMeta={i < 5} /></span>
                  <button type="button" aria-label="Удалить" onClick={() => player.removeUpNext(i)} className="text-white/40 hover:text-white/80">✕</button>
                </div>
              ))}
            </div>
          )}

          <div className="px-1.5 pb-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-white/40">
            {smart ? "Дальше из плейлиста и рекомендации" : "Дальше из плейлиста"}
          </div>
          {queue.length === 0 && (
            <div className="px-4 py-10 text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-white/10 bg-white/[0.05] text-white/35 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]">
                <Play className="h-5 w-5" />
              </div>
              <div className="mt-3 text-[13px] font-medium text-white/60">Очередь пуста</div>
              <p className="mt-1 text-[11.5px] leading-relaxed text-white/32">
                Запустите плейлист или трек — продолжение появится здесь.
              </p>
            </div>
          )}

          {queue.slice(start, end).map((item, i) => {
            const index = start + i;
            const active = index === current;
            const isSmart = item.isSmartShuffle === true;
            const withMeta = i < META_ROWS; // lazy metadata: only the first 15 visible rows
            return (
              <div
                key={`${item.id}-${index}`}
                ref={active ? activeRef : undefined}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); player.jumpTo(index); } }}
                onClick={() => player.jumpTo(index)}
                className={clsx(
                  "group relative flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors duration-150",
                  active
                    ? "bg-white/[0.075] shadow-[inset_0_1px_0_rgba(255,255,255,0.12),inset_0_0_0_1px_rgba(255,255,255,0.08)]"
                    : "bg-transparent hover:bg-white/[0.045]",
                  isSmart &&
                    "bg-[#ff8fa6]/[0.055] before:absolute before:bottom-1.5 before:left-0 before:top-1.5 before:w-[2px] before:rounded-full before:bg-[#ff8fa6]/60",
                  isSmart && !active && "hover:bg-[#ff8fa6]/[0.085]",
                )}
              >
                <div className="relative shrink-0">
                  <Cover
                    src={item.cover}
                    trackId={item.id}
                    alt={item.title}
                    artist={item.artist}
                    title={item.title}
                    className="h-9 w-9"
                    rounded="rounded-[6px]"
                    iconClassName="h-4 w-4"
                    small
                  />
                  <span
                    className={clsx(
                      "absolute inset-0 flex items-center justify-center rounded-[6px] bg-black/45 opacity-0 transition-opacity group-hover:opacity-100",
                      active && "opacity-100",
                    )}
                  >
                    {active ? (
                      <Equalizer playing={player.isPlaying} bars={3} className="h-2.5 text-white" />
                    ) : (
                      <Play className="h-3.5 w-3.5 fill-white text-white" />
                    )}
                  </span>
                </div>
                <div className="min-w-0 flex-1">
                  <div
                    className={clsx(
                      "truncate text-[12px] font-medium leading-tight",
                      active ? "text-[#ff7c98]" : "text-white/82",
                    )}
                  >
                    {item.title}
                  </div>
                  <div className="mt-0.5 truncate text-[10.5px] leading-tight text-white/38">
                    <QueueArtists track={item} withMeta={withMeta} />
                  </div>
                  {isSmart && (
                    <span className="mt-1 inline-flex items-center gap-1 rounded-full border border-[#ff8fa6]/25 bg-[#ff8fa6]/10 px-1.5 py-[1px] text-[9px] font-semibold leading-tight text-[#ffb3c6] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]">
                      <span aria-hidden="true">✦</span>
                      Рекомендация
                    </span>
                  )}
                </div>
                {isSmart ? <SmartAddButton track={item} /> : <AddToPlaylist track={item} />}
                <span className="text-[10px] tabular-nums text-white/28">
                  {formatTime(item.duration)}
                </span>
              </div>
            );
          })}

          {hasMore && (
            <button
              type="button"
              onClick={() => setExtraUpcoming((count) => count + UPCOMING_VISIBLE)}
              className="mt-1 w-full rounded-xl border border-white/10 bg-white/[0.05] px-3 py-2 text-[11.5px] font-medium text-white/60 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] transition-colors hover:bg-white/[0.09] hover:text-white/85"
            >
              Показать ещё {Math.min(UPCOMING_VISIBLE, queue.length - end)}
            </button>
          )}
        </div>

        {queue.length > 0 && (
          <div className="relative px-5 py-3 text-[10.5px] text-white/30">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-4 top-0 h-px bg-gradient-to-r from-transparent via-white/[0.10] to-transparent"
            />
            {player.repeat === "one"
              ? "Повтор текущего трека"
              : smart
                ? "Умное перемешивание: 3 трека плейлиста → 1 рекомендация ✨"
                : player.shuffleMode === "shuffle"
                  ? "Перемешивание включено"
                  : player.repeat === "all"
                    ? "Повтор всей очереди"
                    : "Конец очереди после последнего трека"}
          </div>
        )}
      </aside>
    </>
  );
}
