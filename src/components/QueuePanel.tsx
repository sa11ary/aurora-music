import { AnimatePresence, motion } from "framer-motion";
import { ListMusic, Play, Sparkles, X } from "lucide-react";
import clsx from "clsx";
import { usePlayer } from "../state/PlayerContext";
import { useEffect, useRef } from "react";
import { formatTime } from "../lib/format";
import { AddToPlaylist } from "./AddToPlaylist";
import { ArtistLinks } from "./ArtistLinks";
import { Cover } from "./Cover";
import { Equalizer } from "./Equalizer";
import { useTrackMeta } from "../lib/trackMeta";
import type { Track } from "../types";

function QueueArtists({ track }: { track: Track }) {
  const meta = useTrackMeta(track.artist, track.title);
  return <ArtistLinks artist={track.artist} title={track.title} artists={meta?.artists} />;
}

export function QueuePanel() {
  const player = usePlayer();
  const activeRef = useRef<HTMLDivElement | null>(null);
  const queue = Array.isArray(player.queue) ? player.queue : [];
  const upNextQueue = Array.isArray(player.upNextQueue) ? player.upNextQueue : [];
  const smart = player.shuffleMode === "smart";

  useEffect(() => {
    if (!player.isQueueOpen) return;
    const id = requestAnimationFrame(() => activeRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }));
    return () => cancelAnimationFrame(id);
  }, [player.isQueueOpen, player.index]);

  return (
    <AnimatePresence>
      {player.isQueueOpen && (
        <>
          <motion.div
            key="queue-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            onClick={() => player.setQueueOpen(false)}
            className="absolute inset-0 z-30 bg-black/20"
          />
          <motion.aside
            key="queue-panel"
            initial={{ x: 340, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: 340, opacity: 0 }}
            transition={{ type: "spring", stiffness: 320, damping: 34 }}
            className="absolute bottom-[106px] right-3 top-3 z-30 flex w-[336px] flex-col overflow-hidden rounded-[22px] liquid-glass"
          >
            <div className="flex items-center justify-between border-b border-white/[0.06] px-5 py-4">
              <div className="flex items-center gap-2">
                <ListMusic className="h-4 w-4 text-white/45" />
                <span className="text-[13px] font-semibold text-white/85">Очередь</span>
                <span className="text-[11px] text-white/30">{queue.length}</span>
                {smart && (
                  <span className="flex items-center gap-1 rounded-full border border-[#ff8fa6]/30 bg-[#ff8fa6]/10 px-2 py-0.5 text-[10px] font-semibold text-[#ffb3c6]">
                    <Sparkles className="h-3 w-3" />
                    Умное перемешивание
                  </span>
                )}
              </div>
              <motion.button
                type="button"
                aria-label="Закрыть очередь"
                whileHover={{ scale: 1.1, backgroundColor: "rgba(255,255,255,0.1)" }}
                whileTap={{ scale: 0.9 }}
                onClick={() => player.setQueueOpen(false)}
                className="flex h-7 w-7 items-center justify-center rounded-full text-white/45"
              >
                <X className="h-3.5 w-3.5" />
              </motion.button>
            </div>

            <div className="scroll-area flex-1 overflow-y-auto px-2.5 py-2">

              {upNextQueue.length > 0 && (
                <div className="mb-2">
                  <div className="mb-1 flex items-center justify-between px-1.5">
                    <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-white/40">Далее в очереди</span>
                    <button type="button" onClick={() => player.clearUpNext()} className="text-[10px] text-white/40 hover:text-white/80">Очистить</button>
                  </div>
                  {upNextQueue.map((t, i) => (
                    <div key={`upnext-${t.id}-${i}`} className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-white/[0.05]">
                      <span className="min-w-0 truncate text-[12px] text-white/80">{t.title} · <QueueArtists track={t} /></span>
                      <button type="button" aria-label="Удалить" onClick={() => player.removeUpNext(i)} className="text-white/40 hover:text-white/80">✕</button>
                    </div>
                  ))}
                </div>
              )}

              <div className="px-1.5 pb-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-white/40">Дальше из плейлиста</div>
              {queue.length === 0 && (
                <div className="px-4 py-10 text-center">
                  <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-white/[0.04] text-white/30">
                    <Play className="h-5 w-5" />
                  </div>
                  <div className="mt-3 text-[13px] font-medium text-white/60">Очередь пуста</div>
                  <p className="mt-1 text-[11.5px] leading-relaxed text-white/32">
                    Запустите плейлист или трек — продолжение появится здесь.
                  </p>
                </div>
              )}

              {queue.map((track, index) => {
                const active = index === player.index;
                return (
                  <motion.div
                    key={`${track.id}-${index}`}
                    ref={active ? activeRef : undefined}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); player.jumpTo(index); } }}
                    whileHover={{ backgroundColor: "rgba(255,255,255,0.055)" }}
                    whileTap={{ scale: 0.99 }}
                    onClick={() => player.jumpTo(index)}
                    className={clsx(
                      "group relative flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors",
                      active && "bg-white/[0.075]",
                      track.smartInserted &&
                        "bg-[#ff8fa6]/[0.055] before:absolute before:bottom-1.5 before:left-0 before:top-1.5 before:w-[2px] before:rounded-full before:bg-[#ff8fa6]/60",
                    )}
                  >
                    <div className="relative">
                      <Cover
                        src={track.cover}
                        trackId={track.id}
                        alt={track.title}
                        className="h-9 w-9"
                        rounded="rounded-[6px]"
                        iconClassName="h-4 w-4"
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
                        {track.title}{track.smartInserted ? <span className="ml-1 text-[#ff8fa6]" title="Рекомендовано Умным перемешиванием">✨</span> : null}
                      </div>
                      <div className="mt-0.5 truncate text-[10.5px] leading-tight text-white/38">
                        <QueueArtists track={track} />{track.smartInserted ? <span className="ml-1 text-[#ff8fa6]">· рекомендация ✨</span> : ""}
                      </div>
                    </div>
                    <AddToPlaylist track={track} />
                    <span className="text-[10px] tabular-nums text-white/28">
                      {formatTime(track.duration)}
                    </span>
                  </motion.div>
                );
              })}
            </div>

            {player.queue.length > 0 && (
              <div className="border-t border-white/[0.06] px-5 py-3 text-[10.5px] text-white/30">
                {player.repeat === "one"
                  ? "Повтор текущего трека"
                  : smart
                    ? "Умное перемешивание: рекомендации вплетены в очередь ✨"
                    : player.shuffle
                      ? "Перемешивание включено"
                      : player.repeat === "all"
                        ? "Повтор всей очереди"
                        : "Конец очереди после последнего трека"}
              </div>
            )}
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  );
}