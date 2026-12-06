import { motion } from "framer-motion";
import { Play } from "lucide-react";
import { Cover } from "./Cover";
import { pluralTracks } from "../lib/format";
import type { Playlist } from "../types";

interface PlaylistCardProps {
  playlist: Playlist;
  onOpen: () => void;
  onPlay: () => void;
}

export function PlaylistCard({ playlist, onOpen, onPlay }: PlaylistCardProps) {
  return (
    <motion.div
      whileHover={{ y: -4 }}
      transition={{ type: "spring", stiffness: 320, damping: 28 }}
      className="group relative cursor-default"
      onClick={onOpen}
      role="button"
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === "Enter") onOpen();
      }}
    >
      <div className="relative overflow-hidden rounded-2xl shadow-card">
        <Cover
          src={playlist.cover}
          alt={playlist.title}
          className="aspect-square w-full"
          rounded="rounded-2xl"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-black/45 via-transparent to-transparent opacity-60" />
        <motion.button
          type="button"
          whileHover={{ scale: 1.08 }}
          whileTap={{ scale: 0.92 }}
          onClick={(event) => {
            event.stopPropagation();
            onPlay();
          }}
          aria-label={`Слушать ${playlist.title}`}
          className="absolute bottom-3 right-3 flex h-10 w-10 translate-y-2 items-center justify-center rounded-full bg-white text-black opacity-0 shadow-xl transition-all duration-300 group-hover:translate-y-0 group-hover:opacity-100"
        >
          <Play className="ml-0.5 h-4 w-4 fill-current" />
        </motion.button>
      </div>
      <div className="mt-3 px-0.5">
        <div className="truncate text-[13.5px] font-semibold text-white/90">
          {playlist.title}
        </div>
        <div className="mt-0.5 truncate text-[11.5px] text-white/40">
          {pluralTracks(playlist.trackCount)}
        </div>
      </div>
    </motion.div>
  );
}
