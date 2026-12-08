import clsx from "clsx";
import { motion } from "framer-motion";
import { ListStart, Pause, Play, Plus, Trash2 } from "lucide-react";
import { usePlayer } from "../state/PlayerContext";
import { useWave } from "../state/WaveContext";
import { memo, useEffect, useRef, useState } from "react";
import { WaveIcon } from "./WaveIcon";
import { AddToPlaylist } from "./AddToPlaylist";
import { ArtistLinks } from "./ArtistLinks";
import { Cover } from "./Cover";
import { primaryArtist } from "../lib/artists";
import { useTrackMeta } from "../lib/trackMeta";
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

function AlbumCell({ track }: { track: Track }) {
  const ref = useRef<HTMLSpanElement>(null); const [album, setAlbum] = useState(track.album?.trim() || "");
  useEffect(() => { let active=true; if (album || !track.artist || !track.title || track.title==="Deleted video" || track.title==="Private video") return; const el=ref.current; if(!el) return;
    const artist = primaryArtist(track.artist, track.title);
    const observer=new IntersectionObserver((entries)=>{ if(!entries.some(e=>e.isIntersecting)) return; observer.disconnect(); void apiAlbumForTrack(artist,track.title).then((v)=>{if(active&&v)setAlbum(v);}).catch(()=>undefined); },{rootMargin:"200px"}); observer.observe(el); return()=>{active=false;observer.disconnect();}; }, [album,track.artist,track.title]);
  return <span ref={ref} className="block truncate text-left" title={album}>{album}</span>;
}
async function apiAlbumForTrack(artist:string,title:string):Promise<string>{ const { api }=await import("../lib/api"); return api.albumForTrack(artist,title); }

function TrackRowBase({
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
  const wave = useWave();
  const [menuOpen, setMenuOpen] = useState(false);
  const meta = useTrackMeta(track.artist, track.title);
  const startWave = (kind: "track" | "artist") => {
    setMenuOpen(false);
    const artist = primaryArtist(track.artist, track.title);
    void wave.startWave(kind === "track" ? { kind: "track", artist, title: track.title, trackId: track.id } : { kind: "artist", artist, title: "", trackId: "" });
    window.dispatchEvent(new CustomEvent("aurora:navigate", { detail: { type: "wave" } }));
  };
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onPlay}
      onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); setMenuOpen(true); }}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onPlay();
        }
      }}
      className={clsx(
        "group relative grid cursor-default grid-cols-[26px_minmax(0,1fr)_auto] items-center gap-3 rounded-xl px-3 py-2 transition-[opacity,transform] duration-200",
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
            <ArtistLinks artist={track.artist} title={track.title} artists={meta?.artists} />
          </div>
        </div>
      </div>

      {showAlbum && (
        <div className="hidden min-w-0 items-center truncate text-left text-[12px] text-white/38 lg:block">
          <AlbumCell track={track} />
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

      {/* right-click context menu: «Моя волна по треку / по артисту» */}
      {menuOpen && (
        <>
          <div className="fixed inset-0 z-[9990]" onClick={(e) => { e.stopPropagation(); setMenuOpen(false); }} onContextMenu={(e) => { e.preventDefault(); setMenuOpen(false); }} />
          <motion.div
            initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }}
            className="liquid-glass absolute right-3 top-1/2 z-[9999] -translate-y-1/2 rounded-2xl p-1.5 shadow-[0_16px_48px_rgba(0,0,0,0.55)]"
            onClick={(e) => e.stopPropagation()}
          >
            <button type="button" onClick={(e) => { e.stopPropagation(); window.dispatchEvent(new CustomEvent("aurora:open-add-playlist",{detail:{trackId:track.id}})); setMenuOpen(false); }} className="flex w-52 items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[12.5px] text-white/85 hover:bg-white/[0.08] hover:text-white"><Plus className="h-4 w-4 text-[#ff8fa6]" />Добавить в плейлист</button>
            <button type="button" onClick={(e) => { e.stopPropagation(); startWave("track"); }} className="flex w-52 items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[12.5px] text-white/85 hover:bg-white/[0.08] hover:text-white"><WaveIcon className="h-4 w-4 text-[#ff8fa6]" />Моя волна по треку</button>
            <button type="button" onClick={(e) => { e.stopPropagation(); startWave("artist"); }} className="flex w-52 items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[12.5px] text-white/85 hover:bg-white/[0.08] hover:text-white"><WaveIcon className="h-4 w-4 text-[#ff8fa6]" />Моя волна по артисту</button>
          </motion.div>
        </>
      )}
    </div>
  );
}

export const TrackRow = memo(TrackRowBase);
