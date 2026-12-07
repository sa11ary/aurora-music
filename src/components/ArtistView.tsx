import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { ArrowLeft, Disc3, Play, Radio, UserRound, Waves } from "lucide-react";
import { usePlayer } from "../state/PlayerContext";
import { useWave } from "../state/WaveContext";
import { AddToPlaylist } from "./AddToPlaylist";
import type { Track } from "../types";

interface DeezerArtistFull { id:number; name:string; picture_big?:string; picture_medium?:string; nb_fan?:number; nb_album?:number }
interface DeezerTrack { id:number; title:string; duration?:number; album?:{ title?:string; cover_medium?:string }; artist?:{ name?:string } }
interface DeezerAlbum { id:number; title:string; cover_medium?:string; record_type?:string; release_date?:string; artist?:{ name?:string }; nb_tracks?:number }
interface AlbumTracks { data?: Array<{ id:number; title:string; duration?:number; artist?:{name?:string} }>; tracks?: { data?: Array<{id:number;title:string;duration?:number;artist?:{name?:string}}> } }

function trackOf(t: DeezerTrack, artistName: string): Track { const artist=t.artist?.name ?? artistName; return { id:`spotify::${artist}::${t.title}`, title:t.title, artist, album:t.album?.title ?? "", cover:t.album?.cover_medium ?? "", duration:t.duration ?? 0 }; }

export function ArtistView({ name }: { name: string }) {
  const player=usePlayer(); const wave=useWave();
  const [artist,setArtist]=useState<DeezerArtistFull|null>(null); const [top,setTop]=useState<DeezerTrack[]>([]); const [albums,setAlbums]=useState<DeezerAlbum[]>([]); const [related,setRelated]=useState<DeezerArtistFull[]>([]); const [loading,setLoading]=useState(true); const [selectedAlbum,setSelectedAlbum]=useState<(DeezerAlbum & { tracks?: Track[] })|null>(null); const [albumLoading,setAlbumLoading]=useState(false);

  useEffect(()=>{ let active=true; const controller=new AbortController(); setLoading(true); setSelectedAlbum(null); void (async()=>{ try { const q=encodeURIComponent(name); const search=await fetch(`https://api.deezer.com/search/artist?q=${q}`,{signal:controller.signal}).then(r=>r.json()); const first=search?.data?.[0]; if(!first){ if(active)setLoading(false); return; } const id=first.id; const [a,t,al,rel]=await Promise.all([ fetch(`https://api.deezer.com/artist/${id}`,{signal:controller.signal}).then(r=>r.json()), fetch(`https://api.deezer.com/artist/${id}/top?limit=15`,{signal:controller.signal}).then(r=>r.json()), fetch(`https://api.deezer.com/artist/${id}/albums?limit=12`,{signal:controller.signal}).then(r=>r.json()), fetch(`https://api.deezer.com/artist/${id}/related?limit=8`,{signal:controller.signal}).then(r=>r.json()) ]); if(!active)return; setArtist(a); setTop(t?.data ?? []); setAlbums(al?.data ?? []); setRelated(rel?.data ?? []); }catch{/*silent*/}finally{ if(active)setLoading(false); } })(); return()=>{active=false;controller.abort();}; },[name]);

  const topTracks=top.map(t=>trackOf(t,name)); const start=()=>{ if(topTracks.length)player.playFrom(topTracks,0); }; const startWave=()=>{ void wave.startWave({kind:"artist",artist:name,title:"",trackId:""}); window.dispatchEvent(new CustomEvent("aurora:navigate",{detail:{type:"wave"}})); };

  const openAlbum=async(a:DeezerAlbum)=>{ setSelectedAlbum({...a}); setAlbumLoading(true); try { const j=await fetch(`https://api.deezer.com/album/${a.id}`).then(r=>r.json()); const tracks=(j as AlbumTracks)?.data ?? (j as AlbumTracks)?.tracks?.data ?? []; const cover=(a.cover_medium ?? ""); const mapped=tracks.map((x)=>{ const artistName=(x.artist?.name ?? a.artist?.name ?? name); const t={id:x.id,title:x.title,duration:x.duration,artist:{name:artistName},album:{title:a.title,cover_medium:cover}}; return trackOf(t,name); }); setSelectedAlbum({...a, tracks: mapped}); }catch{setSelectedAlbum({...a,tracks:[]});}finally{setAlbumLoading(false);} };

  const playAlbum=()=>{ if(selectedAlbum?.tracks && selectedAlbum.tracks.length>0) player.playFrom(selectedAlbum.tracks,0); };

  return (
    <div className="scroll-area h-full overflow-y-auto px-8 pb-10 pt-4">
      <div className="mx-auto max-w-[1100px]">
        <motion.button type="button" onClick={()=>window.dispatchEvent(new Event("aurora:back"))} className="mb-4 flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1.5 text-[12px] text-white/70 hover:text-white"><ArrowLeft className="h-3.5 w-3.5" />Назад</motion.button>
        {loading && <div className="text-[12px] text-white/45">Загрузка артиста…</div>}
        {!loading && !artist && <div className="text-[12px] text-white/45">Артист не найден.</div>}
        {artist && (
          <>
            <div className="liquid-glass flex items-center gap-5 rounded-[24px] p-5">
              {(artist.picture_big||artist.picture_medium) ? <img src={artist.picture_big||artist.picture_medium} alt={artist.name} className="h-32 w-32 rounded-2xl object-cover" /> : <div className="flex h-32 w-32 items-center justify-center rounded-2xl bg-white/[0.06]"><UserRound className="h-10 w-10 text-white/30" /></div>}
              <div className="min-w-0 flex-1"><h1 className="truncate text-[26px] font-bold text-white">{artist.name}</h1><div className="mt-1 text-[12px] text-white/45">{(artist.nb_fan ?? 0).toLocaleString("ru-RU")} фанатов · {artist.nb_album ?? albums.length} альбомов</div>
                <div className="mt-3 flex flex-wrap gap-2"><motion.button type="button" onClick={start} whileTap={{scale:0.95}} className="flex items-center gap-1.5 rounded-full bg-[#ff5c7a] px-4 py-2 text-[12px] font-semibold text-white"><Play className="h-4 w-4 fill-current" />Слушать топ</motion.button><motion.button type="button" onClick={startWave} whileTap={{scale:0.95}} className="liquid-glass-inner flex items-center gap-1.5 rounded-full px-4 py-2 text-[12px] font-semibold text-white"><Waves className="h-4 w-4" />Моя волна по артисту</motion.button></div></div>
            </div>

            <h2 className="mt-6 text-[15px] font-semibold text-white">Популярные треки</h2>
            <div className="mt-2 flex flex-col gap-1">{top.map((t,i)=>{const track=trackOf(t,name);return(<div key={t.id} className="group flex items-center gap-3 rounded-xl px-3 py-2 hover:bg-white/[0.05]"><span className="w-6 text-right text-[11px] text-white/35">{i+1}</span><button type="button" onClick={()=>player.playFrom(topTracks,i)} className="min-w-0 flex-1 text-left"><div className="truncate text-[13px] font-medium text-white">{t.title}</div><div className="truncate text-[11px] text-white/45">{t.album?.title}</div></button><AddToPlaylist track={track} /></div>);})}</div>

            <h2 className="mt-6 text-[15px] font-semibold text-white">Дискография</h2>
            <div className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">{albums.map((a)=>(<motion.button key={a.id} type="button" onClick={()=>void openAlbum(a)} whileTap={{scale:0.97}} className="liquid-glass-inner rounded-2xl p-3 text-left"><div className="mb-2 flex h-28 w-full items-center justify-center overflow-hidden rounded-xl bg-white/[0.05]">{a.cover_medium?<img src={a.cover_medium} alt="" className="h-full w-full object-cover" />:<Disc3 className="h-6 w-6 text-white/30" />}</div><div className="truncate text-[12.5px] font-semibold text-white">{a.title}</div><div className="truncate text-[10.5px] text-white/45">{a.record_type ?? "album"}{a.release_date ? ` · ${a.release_date.slice(0,4)}`:""}</div></motion.button>))}</div>

            {selectedAlbum && (<div className="liquid-glass mt-5 rounded-[22px] p-4"><div className="flex items-center justify-between"><h3 className="text-[14px] font-semibold text-white">{selectedAlbum.title}</h3><motion.button type="button" onClick={playAlbum} disabled={!selectedAlbum.tracks?.length} className="rounded-full border border-white/15 px-3 py-1.5 text-[11px] text-white/80 disabled:opacity-40"><Play className="mr-1 inline h-3.5 w-3.5" />Слушать альбом</motion.button></div>{albumLoading && <div className="mt-3 text-[12px] text-white/45">Загрузка треклиста…</div>}{!albumLoading && selectedAlbum.tracks && (selectedAlbum.tracks.length===0 ? <div className="mt-3 text-[12px] text-white/45">Треклист недоступен.</div> : <div className="mt-2">{selectedAlbum.tracks.map((t,i)=>(<div key={t.id} className="group flex items-center gap-3 rounded-xl px-2 py-1.5 hover:bg-white/[0.05]"><span className="w-6 text-right text-[11px] text-white/35">{i+1}</span><button type="button" onClick={()=>player.playFrom(selectedAlbum.tracks ?? [],i)} className="min-w-0 flex-1 truncate text-left text-[12.5px] text-white">{t.title}</button><AddToPlaylist track={t} /></div>))}</div>)}</div>)}

            <h2 className="mt-6 text-[15px] font-semibold text-white">Похожие исполнители</h2>
            <div className="mt-2 flex flex-wrap gap-3">{related.map((r)=>(<motion.button key={r.id} type="button" onClick={()=>window.dispatchEvent(new CustomEvent("aurora:navigate",{detail:{type:"artist",name:r.name}}))} className="liquid-glass-inner flex items-center gap-2 rounded-full px-3 py-1.5 text-[11px] text-white/75"><Radio className="h-3 w-3 text-white/35" />{r.name}</motion.button>))}</div>
          </>
        )}
      </div>
    </div>
  );
}
