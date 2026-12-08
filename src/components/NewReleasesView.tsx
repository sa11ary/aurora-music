import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { motion } from "framer-motion";
import { Disc3, RefreshCw } from "lucide-react";
import { usePlayer } from "../state/PlayerContext";
import { useWave } from "../state/WaveContext";
import { WaveIcon } from "./WaveIcon";
import { AddToPlaylist } from "./AddToPlaylist";
import { ArtistLinks } from "./ArtistLinks";
import { Cover } from "./Cover";
import { primaryArtist } from "../lib/artists";
import type { Track } from "../types";

interface ReleaseItem {
  kind: "album" | "track";
  source: string;
  id: string;
  title: string;
  artist: string;
  cover: string;
  albumType?: string;
  releaseDate?: string | null;
}

type Filter = "all" | "single" | "album";

export function NewReleasesView() {
  const player = usePlayer();
  const wave = useWave();
  const [items, setItems] = useState<ReleaseItem[]>([]);
  const [filter, setFilter] = useState<Filter>("all");
  const [loading, setLoading] = useState(true);

  const load = async (f: Filter, force = false) => {
    setLoading(true);
    try { const res = await invoke<ReleaseItem[]>("new_releases", { kind: f, force }); setItems(res); }
    catch { setItems([]); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(filter); }, [filter]);

  const playTrack = (it: ReleaseItem) => {
    const artist = primaryArtist(it.artist, it.title);
    // Real `- Topic` / Songs ids play directly; other releases resolve as artist - title.
    const id = it.kind === "track" && it.source === "youtube" && it.id ? it.id : `spotify::${artist}::${it.title}`;
    const playable: Track = { id, title: it.title, artist: it.artist, album: it.title, cover: it.cover, duration: 0 };
    player.playFrom([playable], 0);
  };

  const startArtistWave = (it: ReleaseItem) => {
    const artist = primaryArtist(it.artist, it.title);
    void wave.startWave({ kind: "artist", artist, title: "", trackId: "" });
    window.dispatchEvent(new CustomEvent("aurora:navigate", { detail: { type: "wave" } }));
  };

  return (
    <div className="scroll-area h-full overflow-y-auto px-8 pb-10 pt-4">
      <div className="mx-auto max-w-[1100px]">
        <div className="flex items-center justify-between">
          <h1 className="flex items-center gap-2 text-[22px] font-bold text-white"><Disc3 className="h-5 w-5 text-[#ff8fa6]" />Новые релизы</h1>
          <motion.button type="button" onClick={() => void load(filter, true)} whileHover={{ scale: 1.05 }} whileTap={{ scale: 0.95 }} className="flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.05] px-3 py-1.5 text-[12px] text-white/80"><RefreshCw className={loading ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"} />Обновить</motion.button>
        </div>
        <div className="liquid-glass-inner mt-3 inline-flex gap-1 rounded-full p-1 text-[12px] font-semibold">
          {([["all", "Все"], ["single", "Синглы и треки"], ["album", "Альбомы"]] as const).map(([v, label]) => (
            <button key={v} type="button" onClick={() => setFilter(v)} className={"rounded-full px-3 py-1.5 " + (filter === v ? "bg-white/[0.12] text-white" : "text-white/50")}>{label}</button>
          ))}
        </div>

        <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {items.map((it, i) => (
            <motion.div key={`${it.source}-${it.id}-${i}`} role="button" tabIndex={0} onClick={() => playTrack(it)} onKeyDown={(e)=>{if(e.key==="Enter")playTrack(it);}}
              onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); startArtistWave(it); }} whileHover={{ scale: 1.03 }} whileTap={{ scale: 0.97 }} className="liquid-glass-inner flex flex-col gap-2 rounded-2xl p-3 text-left">
              <Cover src={it.cover} alt={it.title} artist={it.artist} title={it.title} className="aspect-square w-full" rounded="rounded-xl" />
              <div className="truncate text-[13px] font-semibold text-white">{it.title}</div>
              <button type="button" onClick={(e) => { e.stopPropagation(); startArtistWave(it); }} className="flex items-center gap-1 text-[10px] text-white/45 hover:text-[#ff8fa6]"><WaveIcon className="h-3 w-3" />Моя волна</button>
              <div className="truncate text-[11px] text-white/45"><ArtistLinks artist={it.artist} title={it.title} />{it.albumType ? ` · ${it.albumType}` : ""}</div>
              {it.releaseDate && <div className="truncate text-[10px] text-white/32">{it.releaseDate.slice(0, 10)}</div>}
              <AddToPlaylist track={{ id: it.kind === "track" && it.source === "youtube" && it.id ? it.id : `spotify::${it.artist}::${it.title}`, title: it.title, artist: it.artist, album: it.title, cover: it.cover, duration: 0 }} />
            </motion.div>
          ))}
        </div>
        {!loading && items.length === 0 && <div className="mt-10 text-center text-[12px] text-white/40">Нет данных. Попробуйте обновить.</div>}
      </div>
    </div>
  );
}
