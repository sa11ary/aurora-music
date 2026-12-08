import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { motion } from "framer-motion";
import { CopyCheck, Stethoscope, Trash2, Wrench, X } from "lucide-react";
import { api } from "../lib/api";
import type { Track } from "../types";

function cleanTitle(raw:string | null | undefined):string{ let s=(raw ?? "").replace(/\[[^\]]*\]/g,"").replace(/\([^)]*\)/g,""); for(const m of ["official video","official music video","lyrics","audio","feat.","ft.","remastered","radio edit","single version","explicit"]){ const i=s.toLowerCase().indexOf(m); if(i>=0){s=s.slice(0,i);} } s=s.replace(/\b(feat\.|ft\.)\b.*$/i,""); return s.trim().replace(/\s+/g," "); }
function norm(s:string | null | undefined):string{ return (s ?? "").toLowerCase().trim().replace(/\s+/g," "); }
function matchKey(t:Track | null | undefined):string{ return `${norm(t?.artist)}::${norm(cleanTitle(t?.title))}`; }
function dupKey(t:Track):string{ return matchKey(t); }

interface DuplicateGroup { key:string; items:Track[] }
interface Broken { original:Track; replacement?:Track }

export function PlaylistDoctor({ playlistId, tracks, kind="youtube", local=false, onClose }:{ playlistId:string; tracks:Track[]; kind?:"youtube"|"local"; local?:boolean; onClose:()=>void }) {
  const [mode,setMode]=useState<"duplicates"|"broken">("duplicates"); const [duplicates,setDuplicates]=useState<DuplicateGroup[]>([]); const [broken,setBroken]=useState<Broken[]>([]); const [scanning,setScanning]=useState(false); const [replacing,setReplacing]=useState(false); const abortRef=useRef<AbortController|null>(null); const isLocal=local||kind==="local";

  const scanDuplicates=()=>{ const map=new Map<string,Track[]>(); for(const t of tracks){ const k=dupKey(t); if(!k||k==="::")continue; const a=map.get(k)??[];a.push(t);map.set(k,a); } setDuplicates([...map.entries()].filter(([,v])=>v.length>1).map(([key,items])=>({key,items}))); };

  const removeTrack=async(t:Track)=>{ if(isLocal){ await api.localRemoveFromPlaylist(playlistId,t.id); } else if(t.playlistItemId){ await api.removeFromPlaylist(playlistId,t.playlistItemId); } };
  const addTrack=async(t:Track)=>{ if(isLocal){ /* local add duplicates; local replace used elsewhere */ await api.localAddToPlaylist(playlistId,t); } else { await api.addToPlaylist(playlistId,t.id); } };

  const removeDuplicates=async()=>{ setScanning(true); try{ for(const g of duplicates){ const [,...extra]=g.items; for(const t of extra){ await removeTrack(t); } } scanDuplicates(); }finally{setScanning(false);} };

  const scanBroken=async()=>{ setScanning(true); setBroken([]); abortRef.current=new AbortController(); const signal=abortRef.current.signal; const input=tracks.slice(); let i=0; const results:Broken[]=[];
    const worker=async()=>{ while(i<input.length && !signal.aborted){ const t=input[i++]; let ok=false; try{ ok=await api.checkTrack(t); }catch{ok=false;} if(!ok && !signal.aborted){ let replacement:Track|undefined; try{ replacement=await api.findReplacement(t); }catch{replacement=undefined;} results.push({original:t,replacement}); setBroken((b)=>[...b,{original:t,replacement}]); } } }; try{ await Promise.all([worker(),worker()]); }finally{ if(!signal.aborted) setScanning(false); } }; // max 2 parallel; UI remains responsive

  const replaceBroken=async()=>{ setReplacing(true); try{ for(const b of broken){ if(!b.replacement)continue; const rep=b.replacement; if(isLocal){ await api.localReplaceFromPlaylist(playlistId,b.original.id,rep); } else { if(b.original.playlistItemId){ await api.addToPlaylist(playlistId,rep.id); await api.removeFromPlaylist(playlistId,b.original.playlistItemId); } else { await addTrack(rep); } } } }finally{setReplacing(false);} };

  useEffect(()=>{ scanDuplicates(); return()=>{ abortRef.current?.abort(); }; // eslint-disable-next-line react-hooks/exhaustive-deps
  },[tracks]);

  const total=mode==="duplicates" ? duplicates.length : broken.length;

  return createPortal(<motion.div key="doctor" initial={{opacity:0}} animate={{opacity:1}} className="fixed inset-0 z-[180] flex items-center justify-center bg-black/55 px-4" onMouseDown={(e)=>{if(e.target===e.currentTarget)onClose();}}><motion.div className="liquid-glass flex max-h-[78vh] w-full max-w-[620px] flex-col rounded-[24px] p-5" onMouseDown={(e)=>e.stopPropagation()} initial={{opacity:0,scale:0.96,y:12}} animate={{opacity:1,scale:1,y:0}}>
    <div className="flex items-center justify-between"><h3 className="flex items-center gap-2 text-[15px] font-semibold text-white"><Stethoscope className="h-4 w-4 text-[#ff8fa6]" />Доктор плейлиста</h3><button type="button" onClick={onClose}><X className="h-4 w-4 text-white/45 hover:text-white" /></button></div>
    <div className="liquid-glass-inner mt-3 inline-flex rounded-full p-1 text-[12px]"><button type="button" onClick={()=>{setMode("duplicates");scanDuplicates();}} className={"rounded-full px-3 py-1.5 "+(mode==="duplicates"?"bg-white/[0.12] text-white":"text-white/50")}><CopyCheck className="mr-1 inline h-3.5 w-3.5" />Поиск дубликатов</button><button type="button" onClick={()=>{setMode("broken");void scanBroken();}} className={"rounded-full px-3 py-1.5 "+(mode==="broken"?"bg-white/[0.12] text-white":"text-white/50")}><Wrench className="mr-1 inline h-3.5 w-3.5" />Недоступные треки</button></div>
    <div className="scroll-area mt-3 flex-1 overflow-y-auto"><div className="text-[11px] text-white/40">{scanning ? "Проверяем… (не более 2 параллельных проверок)" : `Найдено: ${total}`}</div>
      {mode==="duplicates" ? duplicates.map((g)=>(<div key={g.key} className="liquid-glass-inner mt-2 rounded-xl p-3"><div className="text-[12px] font-semibold text-white">{g.items[0]?.artist} — {cleanTitle(g.items[0]?.title??"")}</div><div className="mt-1 text-[11px] text-white/45">{g.items.length} копий; будут оставлены первые, удалены {g.items.length-1}</div><div className="mt-2 space-y-1">{g.items.map((t,i)=>(<div key={t.id+i} className="flex items-center justify-between text-[11px] text-white/60"><span className="truncate">{i===0?"оставить":"удалить"} · {t.title}</span></div>))}</div></div>)) : broken.map((b,i)=>(<div key={b.original.id+i} className="liquid-glass-inner mt-2 rounded-xl p-3"><div className="truncate text-[12px] font-semibold text-white">{b.original.artist} — {b.original.title}</div><div className="mt-1 truncate text-[11px] text-[#ff8fa6]">{b.replacement ? `замена: ${b.replacement.artist} - ${b.replacement.title}` : "рабочая замена не найдена"}</div></div>))}</div>
    <div className="mt-4 flex justify-end gap-2">{mode==="duplicates" ? <motion.button type="button" onClick={()=>void removeDuplicates()} disabled={scanning||duplicates.length===0} className="flex items-center gap-1.5 rounded-lg bg-[#ff5c7a] px-3 py-2 text-[12px] font-semibold disabled:opacity-40"><Trash2 className="h-3.5 w-3.5" />Удалить лишние копии</motion.button> : <motion.button type="button" onClick={()=>void replaceBroken()} disabled={replacing||broken.every(b=>!b.replacement)} className="flex items-center gap-1.5 rounded-lg bg-[#ff5c7a] px-3 py-2 text-[12px] font-semibold disabled:opacity-40"><Wrench className="h-3.5 w-3.5" />Заменить все найденные</motion.button>}</div>
  </motion.div></motion.div>,document.body);
}
