import clsx from "clsx";
import { motion } from "framer-motion";
import { ListStart, Pause, Play, Trash2 } from "lucide-react";
import { usePlayer } from "../state/PlayerContext";
import { AddToPlaylist } from "./AddToPlaylist";
import { Cover } from "./Cover";
import { Equalizer } from "./Equalizer";
import { formatTime } from "../lib/format";
import type { Track } from "../types";

interface TrackRowProps {
  track: Track;
  index: number;
  active: boolean;
  playing: boolean;
  onPlay: () => void;
  showAlbum?: boolean;
  removable?: boolean;
  onRemove?: () => void;
}

export function TrackRow({
  track,
  index,
  active,
  playing,
  onPlay,
  showAlbum = true,
  removable = false,
  onRemove,
}: TrackRowProps) {
  const player = usePlayer();
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onPlay}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onPlay();
        }
      }}
      className={clsx(
        "group grid cursor-default grid-cols-[26px_minmax(0,1fr)_auto] items-center gap-3 rounded-xl px-3 py-2 transition-[opacity,transform] duration-200",
        showAlbum && "lg:grid-cols-[26px_minmax(0,2.4fr)_minmax(0,1.3fr)_auto]",
        // hover uses only opacity + transform; no heavy shadow/filter per row
        active ? "bg-white/[0.075]" : "hover:translate-x-px hover:opacity-90",
      )}
    >
      <div className="relative flex h-5 w-5 items-center justify-center">
        <span
          className={clsx(
            "text-[12px] tabular-nums transition-opacity",
            active ? "text-[#ff6f8d] opacity-0" : "text-white/35 group-hover:opacity-0",
          )}
        >
          {index + 1}
        </span>
        {active && (
          <span className="absolute text-[#ff6f8d] group-hover:opacity-0">
            <Equalizer playing={playing} />
          </span>
        )}
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            onPlay();
          }}
          aria-label={active && playing ? "Пауза" : "Играть"}
          className="absolute inset-0 flex items-center justify-center text-white opacity-0 transition-opacity group-hover:opacity-100"
        >
          {active && playing ? (
            <Pause className="h-3.5 w-3.5 fill-current" />
          ) : (
            <Play className="h-3.5 w-3.5 fill-current" />
          )}
        </button>
      </div>

      <div className="flex min-w-0 items-center gap-3">
        <Cover
          src={track.cover}
          trackId={track.id}
          alt={track.title}
          className="h-10 w-10"
          rounded="rounded-[7px]"
          small
        />
        <div className="min-w-0">
          <div
            className={clsx(
              "truncate text-[13.5px] font-medium leading-tight",
              active ? "text-[#ff7b96]" : "text-white/92",
            )}
          >
            {track.title}
          </div>
          <div className="mt-0.5 truncate text-[12px] leading-tight text-white/45">
            {track.artist}
          </div>
        </div>
      </div>

      {showAlbum && (
        <div className="hidden truncate text-[12px] text-white/38 lg:block">
          {track.album || "YouTube Music"}
        </div>
      )}

      <div className="flex items-center gap-1.5">
        <AddToPlaylist track={track} />
        <motion.button type="button" aria-label="Играть следующим" whileHover={{ scale: 1.12 }} whileTap={{ scale: 0.9 }} onClick={(event) => { event.stopPropagation(); player.addNext(track); }} className="flex h-7 w-7 items-center justify-center rounded-full border border-white/10 bg-white/[0.06] text-white/70 opacity-0 transition-opacity group-hover:opacity-100 hover:bg-white/[0.12] hover:text-white"><ListStart className="h-3.5 w-3.5" /></motion.button>
        {removable && (
          <motion.button
            type="button"
            aria-label="Удалить из плейлиста"
            whileHover={{ scale: 1.12 }}
            whileTap={{ scale: 0.9 }}
            onClick={(event) => { event.stopPropagation(); onRemove?.(); }}
            className="flex h-7 w-7 items-center justify-center rounded-full border border-white/10 bg-white/[0.06] text-white/70 opacity-0 transition-opacity group-hover:opacity-100 hover:bg-red-500/20 hover:text-red-300"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </motion.button>
        )}
        <span className="w-10 text-right text-[12px] tabular-nums text-white/35">
          {formatTime(track.duration)}
        </span>
      </div>
    </div>
  );
}
