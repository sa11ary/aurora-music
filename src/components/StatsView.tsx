import { useEffect, useMemo, useState } from "react";
import { motion } from "framer-motion";
import { BarChart3, CalendarRange, ChevronLeft, ChevronRight, Clock3, Music2, Sparkles, UserRound } from "lucide-react";
import { api, type ListeningStats } from "../lib/api";

function currentMonth(){ const d=new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}`; }
function shiftMonth(month:string,delta:number){ const [y,m]=month.split("-").map(Number); const d=new Date(y,m-1+delta,1); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}`; }
function monthTitle(month:string){ const [y,m]=month.split("-").map(Number); return new Date(y,m-1,1).toLocaleDateString("ru-RU",{month:"long",year:"numeric"}); }
function duration(totalSeconds:number){ const h=Math.floor(totalSeconds/3600); const m=Math.floor((totalSeconds%3600)/60); return h>0 ? `${h} ч ${m} мин` : `${m} мин`; }
function openArtist(name:string){ window.dispatchEvent(new CustomEvent("aurora:navigate",{detail:{type:"artist",name}})); }

export function StatsView() {
  const [month,setMonth]=useState(currentMonth()); const [stats,setStats]=useState<ListeningStats|null>(null); const [loading,setLoading]=useState(true);
  useEffect(()=>{ let active=true; setLoading(true); void api.listeningStats(month).then((s)=>{if(active)setStats(s);}).catch(()=>{if(active)setStats(null);}).finally(()=>{if(active)setLoading(false);}); return()=>{active=false;}; },[month]);
  const maxArtist=useMemo(()=>Math.max(1,...(stats?.topArtists.map(a=>a.count)??[1])),[stats]);

  return (
    <div className="scroll-area h-full overflow-y-auto px-8 pb-10 pt-4">
      <div className="mx-auto max-w-[1100px]">
        <div className="flex flex-wrap items-center justify-between gap-3"><h1 className="flex items-center gap-2 text-[22px] font-bold text-white"><BarChart3 className="h-5 w-5 text-[#ff8fa6]" />Итоги месяца</h1>
          <div className="liquid-glass-inner flex items-center gap-1 rounded-full p-1"><motion.button type="button" aria-label="Прошлый месяц" onClick={()=>setMonth(m=>shiftMonth(m,-1))} className="flex h-7 w-7 items-center justify-center rounded-full text-white/55 hover:text-white"><ChevronLeft className="h-4 w-4" /></motion.button><span className="min-w-[120px] text-center text-[12px] font-medium capitalize text-white/80">{monthTitle(month)}</span><motion.button type="button" aria-label="Следующий месяц" onClick={()=>setMonth(m=>shiftMonth(m,1))} className="flex h-7 w-7 items-center justify-center rounded-full text-white/55 hover:text-white"><ChevronRight className="h-4 w-4" /></motion.button></div>
        </div>

        {loading && <div className="mt-8 text-[12px] text-white/45">Считаем вайб месяца…</div>}
        {!loading && <>
          <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="liquid-glass rounded-[22px] p-4"><div className="flex items-center gap-2 text-white/45"><Clock3 className="h-4 w-4" /><span className="text-[11px] uppercase tracking-wide">Всего прослушано</span></div><div className="mt-2 text-[24px] font-bold text-white">{duration(stats?.totalSeconds ?? 0)}</div><div className="mt-1 text-[11px] text-white/45">{stats?.totalTracks ?? 0} треков · {stats?.totalMinutes ?? 0} мин</div></div>
            <div className="liquid-glass rounded-[22px] p-4"><div className="flex items-center gap-2 text-white/45"><Music2 className="h-4 w-4" /><span className="text-[11px] uppercase tracking-wide">Главный трек месяца</span></div><div className="mt-2 truncate text-[17px] font-bold text-white">{stats?.topTrack?.title ?? "—"}</div><div className="mt-1 truncate text-[11px] text-white/45">{stats?.topTrack?.artist ? `${stats.topTrack.artist}${stats.topTrack.count?` · ${stats.topTrack.count}`:""}` : "Слушайте треки"}</div></div>
            <div className="liquid-glass rounded-[22px] p-4"><div className="flex items-center gap-2 text-white/45"><CalendarRange className="h-4 w-4" /><span className="text-[11px] uppercase tracking-wide">Месяц</span></div><div className="mt-2 text-[17px] font-bold capitalize text-white">{monthTitle(month)}</div><div className="mt-1 text-[11px] text-white/45">Локальный трекер</div></div>
          </div>

          <div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-2">
            <div className="liquid-glass rounded-[22px] p-4"><h2 className="flex items-center gap-2 text-[14px] font-semibold text-white"><UserRound className="h-4 w-4 text-[#ff8fa6]" />Топ-5 артистов месяца</h2><div className="mt-3 flex flex-col gap-2">{(stats?.topArtists??[]).slice(0,5).map((a,i)=>(<motion.button key={a.name} type="button" onClick={()=>openArtist(a.name)} className="flex items-center gap-3 rounded-xl px-2 py-1.5 text-left hover:bg-white/[0.05]"><span className="w-5 text-right text-[11px] text-white/35">{i+1}</span><span className="min-w-0 flex-1 truncate text-[12.5px] text-white">{a.name}</span><div className="h-1.5 w-20 overflow-hidden rounded-full bg-white/[0.08]"><div className="h-full rounded-full bg-[#ff5c7a]" style={{width:`${(a.count/maxArtist)*100}%`}} /></div><span className="w-8 text-right text-[11px] tabular-nums text-white/45">{a.count}</span></motion.button>))}{(stats?.topArtists??[]).length===0 && <div className="text-[12px] text-white/45">Пока нет данных.</div>}</div></div>

            <div className="liquid-glass rounded-[22px] p-4"><h2 className="flex items-center gap-2 text-[14px] font-semibold text-white"><Sparkles className="h-4 w-4 text-[#ff8fa6]" />Вайб месяца в «Моей волне»</h2><div className="mt-3 text-[13px] leading-relaxed text-white/75">{stats?.vibe?.text ?? "Послушайте «Мою волну», чтобы собрать статистику."}</div>{stats?.vibe?.artist && <motion.button type="button" onClick={()=>openArtist(String(stats.vibe.artist))} className="mt-3 rounded-full border border-white/15 px-3 py-1.5 text-[11px] text-white/75 hover:text-white">Открыть артиста</motion.button>}</div>
          </div>
        </>}
      </div>
    </div>
  );
}
