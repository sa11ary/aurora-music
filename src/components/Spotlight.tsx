import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { motion } from "framer-motion";
import { CalendarRange, ListMusic, Music2, Search, SlidersHorizontal, Sparkles, UserRound, Waves, X } from "lucide-react";
import { useLibrary } from "../state/LibraryContext";
import { usePlayer } from "../state/PlayerContext";
import { useWave } from "../state/WaveContext";
import { useJam } from "../state/JamContext";
import { AddToPlaylist } from "./AddToPlaylist";
import { ArtistLinks } from "./ArtistLinks";
import { Cover } from "./Cover";
import { useTrackMeta } from "../lib/trackMeta";
import type { Track, View } from "../types";

function SpotlightArtists({ track, onNavigate }: { track: Track; onNavigate: () => void }) {
  const meta = useTrackMeta(track.artist, track.title);
  return <ArtistLinks artist={track.artist} title={track.title} artists={meta?.artists} onNavigate={onNavigate} />;
}

interface DeezerTrack { id: number; title: string; artist?: { name?: string }; album?: { title?: string; cover_medium?: string }; duration?: number }
interface DeezerArtist { id: number; name: string; picture_medium?: string; nb_fan?: number }

interface Item {
  key: string; kind: "playlist" | "track" | "artist" | "command"; title: string; subtitle?: string; cover?: string; track?: Track; view?: View; run?: () => void;
}

function navigate(view: View) { window.dispatchEvent(new CustomEvent("aurora:navigate", { detail: view })); }

export function Spotlight({ onClose }: { onClose: () => void }) {
  const player = usePlayer(); const library = useLibrary(); const wave = useWave(); const jam = useJam();
  const [query, setQuery] = useState(""); const [active, setActive] = useState(0); const [remoteTracks, setRemoteTracks] = useState<DeezerTrack[]>([]); const [remoteArtists, setRemoteArtists] = useState<DeezerArtist[]>([]);
  const inputRef = useRef<HTMLInputElement>(null); const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => { inputRef.current?.focus(); }, []);
  useEffect(() => { const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); }; window.addEventListener("keydown", onKey); return () => window.removeEventListener("keydown", onKey); }, [onClose]);

  // live Deezer `/search?q=&limit=8`, `/search/artist`; local filters are instant; debounce 200ms
  useEffect(() => {
    let cancelled = false; const controller = new AbortController(); const q = query.trim(); if (!q) { setRemoteTracks([]); setRemoteArtists([]); return; }
    const timer = setTimeout(() => { void (async () => {
      try { const [tr, ar] = await Promise.all([ fetch(`https://api.deezer.com/search?q=${encodeURIComponent(q)}&limit=8`,{signal:controller.signal}).then((r)=>r.json()), fetch(`https://api.deezer.com/search/artist?q=${encodeURIComponent(q)}&limit=8`,{signal:controller.signal}).then((r)=>r.json()) ]); if (cancelled) return; setRemoteTracks(Array.isArray(tr?.data) ? tr.data : []); setRemoteArtists(Array.isArray(ar?.data) ? ar.data : []); } catch { /* silent */ }
    })(); }, 200);
    return () => { cancelled = true; controller.abort(); clearTimeout(timer); };
  }, [query]);

  const localItems = useMemo<Item[]>(() => {
    const q = query.trim().toLowerCase(); if (!q) return [];
    const playlists = [...(library.library?.playlists ?? []), ...library.spotifyLibrary].filter((p) => p.title.toLowerCase().includes(q)).map((p): Item => ({ key: `pl-${p.id}`, kind: "playlist", title: p.title, subtitle: `${p.trackCount} треков`, cover: p.cover, view: { type: "playlist", id: p.id } }));
    const tracks = (library.library?.liked ?? []).filter((t) => `${t.title} ${t.artist}`.toLowerCase().includes(q)).map((t): Item => ({ key: `tr-${t.id}`, kind: "track", title: t.title, subtitle: t.artist, cover: t.cover, track: t }));
    return [...playlists, ...tracks].slice(0, 12);
  }, [query, library.library, library.spotifyLibrary]);

  const remoteItems = useMemo<Item[]>(() => {
    const tracks = remoteTracks.map((t): Item => { const title = typeof t.title === "string" ? t.title : ""; const artist=t.artist?.name ?? ""; return { key:`deezer-track-${t.id}`, kind:"track", title, subtitle:artist, cover:t.album?.cover_medium, track:{ id:`spotify::${artist || "Неизвестный исполнитель"}::${title || "Без названия"}`, title: title || "Без названия", artist: artist || "Неизвестный исполнитель", album:t.album?.title ?? "", cover:t.album?.cover_medium ?? "", duration:t.duration ?? 0 } }; });
    const artists = remoteArtists.map((a): Item => { const name = typeof a.name === "string" && a.name.trim() ? a.name : "Неизвестный исполнитель"; return { key:`deezer-artist-${a.id}`, kind:"artist", title:name, subtitle:`${a.nb_fan ?? 0} фанатов`, cover:a.picture_medium, view:{ type:"artist", name } }; });
    return [...tracks, ...artists];
  }, [remoteTracks, remoteArtists]);

  const commands = useMemo<Item[]>(() => {
    const q=query.trim().toLowerCase(); const list: Item[] = [
      { key:"cmd-wave", kind:"command", title:"Включить Мою волну", subtitle:"бесконечный поток", run:()=>{ void wave.startWave(null).catch(() => undefined); navigate({type:"wave"}); } },
      { key:"cmd-eq", kind:"command", title:"Открыть эквалайзер", subtitle:"10 полос + пресеты", run:()=>{ window.dispatchEvent(new Event("aurora:open-equalizer")); } },
      { key:"cmd-jam", kind:"command", title:"Создать комнату Aurora Jam", subtitle:"совместное прослушивание", run:()=>{ if (jam.ready) { try { jam.createRoom(); } catch { /* keep Spotlight safe */ } } } },
      { key:"cmd-stats", kind:"command", title:"Итоги месяца", subtitle:"личная статистика", view:{ type:"stats" } },
    ]; return q ? list.filter((c)=>`${c.title} ${c.subtitle}`.toLowerCase().includes(q)) : list;
  }, [query, wave, jam]);

  const groups = useMemo(()=>[ { title:"Мои плейлисты и треки", items: localItems.filter(i=>i.kind!=="track"||i.track), kind:"mine" }, { title:"Треки и артисты", items: remoteItems, kind:"remote" }, { title:"Быстрые команды", items: commands, kind:"commands" } ], [localItems,remoteItems,commands]);
  const flat = useMemo(()=>groups.flatMap(g=>g.items),[groups]);
  useEffect(()=>{ setActive(0); },[query,remoteTracks.length,remoteArtists.length]); useEffect(()=>{ const el=listRef.current?.querySelector(`[data-i="${active}"]`); el?.scrollIntoView({block:"nearest"}); },[active]);

  const run = (item: Item | undefined) => {
    if(!item) return;
    onClose();
    try {
      if(item.run) { item.run(); return; }
      if(item.track) { player.playTrack(item.track); return; }
      if(item.view) navigate(item.view);
    } catch { /* a single bad result must never break Spotlight */ }
  };

  const panel = (
    <motion.div key="spotlight" initial={{opacity:0}} animate={{opacity:1}} className="fixed inset-0 z-[300] flex items-start justify-center bg-black/55 px-4 pt-[11vh]" onMouseDown={(e)=>{ if(e.target===e.currentTarget) onClose(); }}>
      <motion.div initial={{opacity:0,scale:0.97,y:12}} animate={{opacity:1,scale:1,y:0}} transition={{type:"spring",stiffness:340,damping:32}} className="liquid-glass w-full max-w-[640px] overflow-hidden rounded-[24px] shadow-[0_32px_90px_rgba(0,0,0,0.6)]" onMouseDown={(e)=>e.stopPropagation()}>
        <div className="flex items-center gap-3 border-b border-white/[0.08] px-4 py-3">
          <Search className="h-4 w-4 text-white/50" />
          <input ref={inputRef} value={query} onChange={(e)=>setQuery(e.target.value)} placeholder="Найти треки, артистов, плейлисты, команды…" className="flex-1 bg-transparent text-[15px] text-white outline-none placeholder:text-white/35" onKeyDown={(e)=>{ if(e.key==="ArrowDown"){e.preventDefault();setActive(a=>Math.min(a+1,flat.length-1));} if(e.key==="ArrowUp"){e.preventDefault();setActive(a=>Math.max(a-1,0));} if(e.key==="Enter"){e.preventDefault();run(flat[active]);} if(e.key==="Escape"){e.preventDefault();onClose();} }} />
          <motion.button type="button" aria-label="Закрыть" onClick={onClose} className="text-white/45 hover:text-white"><X className="h-4 w-4" /></motion.button>
        </div>
        <div ref={listRef} className="scroll-area max-h-[52vh] overflow-y-auto px-2 py-2">
          {flat.length===0 && <div className="px-4 py-8 text-center text-[12px] text-white/45">Нет результатов. Начните вводить.</div>}
          {groups.map((g)=> g.items.length===0 ? null : (
            <div key={g.kind} className="mb-1">
              <div className="px-2 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-white/35">{g.title}</div>
              {g.items.map((item)=>{ const i=flat.indexOf(item); const sel=i===active; return (
                <div key={item.key} data-i={i} onMouseEnter={()=>setActive(i)} onClick={()=>run(item)} className={"group flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2 "+(sel?"bg-white/[0.1] text-white":"text-white/80 hover:bg-white/[0.06]")}>
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-white/[0.05] text-white/45">
                    {item.kind==="track" && item.track ? <Cover src={item.cover} trackId={item.track.id} alt={item.track.title} artist={item.track.artist} title={item.track.title} className="h-8 w-8" rounded="rounded-lg" small /> : item.cover ? <img src={item.cover} alt="" className="h-full w-full object-cover" /> : item.kind==="artist" ? <UserRound className="h-4 w-4" /> : item.kind==="command" ? <Sparkles className="h-4 w-4" /> : item.kind==="playlist" ? <ListMusic className="h-4 w-4" /> : <Music2 className="h-4 w-4" />}
                  </div>
                  <div className="min-w-0 flex-1"><div className="truncate text-[13px] font-medium">{item.title}</div>{item.track ? <div className="truncate text-[11px] text-white/45"><SpotlightArtists track={item.track} onNavigate={onClose} /></div> : item.subtitle && <div className="truncate text-[11px] text-white/45">{item.subtitle}</div>}</div>
                  {item.kind==="command" ? <SlidersHorizontal className="h-3.5 w-3.5 text-white/35" /> : item.kind==="playlist" ? <CalendarRange className="h-3.5 w-3.5 text-white/35" /> : null}
                  {item.track && <span onClick={(e)=>e.stopPropagation()}><AddToPlaylist track={item.track} /></span>}
                </div>
              );})}
            </div>
          ))}
        </div>
      </motion.div>
    </motion.div>
  );
  return createPortal(panel, document.body);
}
