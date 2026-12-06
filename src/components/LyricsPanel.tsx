import { useEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";
import { Mic2, X } from "lucide-react";
import { api } from "../lib/api";
import { usePlayer, usePlayerProgress } from "../state/PlayerContext";

interface LrcLine { time: number; text: string }

function parseLrc(lrc: string): LrcLine[] {
  const out: LrcLine[] = [];
  for (const line of lrc.split(/\r?\n/)) {
    const m = line.match(/\[(\d{1,2}):(\d{1,2})(?:\.(\d{1,3}))?\]/g);
    const text = line.replace(/\[\d{1,2}:\d{1,2}(?:\.\d{1,3})?\]/g, "").trim();
    if (!m) { if (text) out.push({ time: -1, text }); continue; }
    for (const tag of m) {
      const mm = tag.match(/\[(\d{1,2}):(\d{1,2})(?:\.(\d{1,3}))?\]/);
      if (!mm) continue;
      const min = parseInt(mm[1], 10); const sec = parseInt(mm[2], 10); const frac = mm[3] ? parseInt((mm[3] + "00").slice(0, 3), 10) / 1000 : 0;
      out.push({ time: min * 60 + sec + frac, text });
    }
  }
  return out.filter((l) => l.text.length > 0).sort((a, b) => a.time - b.time);
}

export function LyricsPanel({ onClose }: { onClose: () => void }) {
  const player = usePlayer();
  const { progress } = usePlayerProgress();
  const [synced, setSynced] = useState<LrcLine[]>([]);
  const [plain, setPlain] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const activeRef = useRef<HTMLButtonElement>(null);

  const trackId = player.track?.id;
  const artist = player.track?.artist ?? "";
  const title = player.track?.title ?? "";

  useEffect(() => {
    let active = true; setLoading(true); setSynced([]); setPlain("");
    void (async () => {
      try {
        const res = await api.getLyrics(artist, title);
        if (!active) return;
        const sl = res?.syncedLyrics as string | null | undefined;
        const pl = res?.plainLyrics as string | null | undefined;
        if (sl) setSynced(parseLrc(sl)); else if (pl) setPlain(pl); else setPlain("");
      } catch { if (active) setPlain(""); }
      finally { if (active) setLoading(false); }
    })();
    return () => { active = false; };
  }, [trackId, artist, title]);

  const activeIndex = useMemo(() => {
    if (synced.length === 0) return -1;
    let idx = -1;
    for (let i = 0; i < synced.length; i++) { if (synced[i].time <= progress + 0.15) idx = i; else break; }
    return idx;
  }, [synced, progress]);

  useEffect(() => { activeRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }); }, [activeIndex]);

  return (
    <motion.div initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 24 }} className="liquid-glass absolute bottom-[106px] right-3 top-3 z-40 flex w-[380px] flex-col overflow-hidden rounded-[22px]">
      <div className="flex items-center justify-between border-b border-white/[0.06] px-4 py-3">
        <div className="flex items-center gap-2"><Mic2 className="h-4 w-4 text-[#ff8fa6]" /><span className="text-[13px] font-semibold text-white/85">Текст трека</span></div>
        <motion.button type="button" aria-label="Закрыть" onClick={onClose} whileHover={{ scale: 1.1 }} whileTap={{ scale: 0.9 }} className="flex h-7 w-7 items-center justify-center rounded-full text-white/45 hover:bg-white/[0.1] hover:text-white"><X className="h-3.5 w-3.5" /></motion.button>
      </div>
      <div className="scroll-area flex-1 overflow-y-auto px-4 py-4">
        {loading && <div className="text-[12px] text-white/40">Загрузка текста…</div>}
        {!loading && synced.length > 0 && synced.map((line, i) => {
          const active = i === activeIndex;
          const seekable = line.time >= 0;
          return (
            <button
              key={`${i}-${line.time}`}
              ref={active ? activeRef : undefined}
              type="button"
              onClick={() => { if (seekable) player.seek(line.time); }}
              className={"block w-full origin-left py-1.5 text-left transition-all duration-200 " + (active ? "scale-[1.04] text-white" : "text-white/45") + (seekable ? " hover:text-white" : "")}
              style={{ fontSize: active ? "15px" : "13px", fontWeight: active ? 700 : 500 }}
            >{line.text}</button>
          );
        })}
        {!loading && synced.length === 0 && plain && <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-white/75">{plain}</p>}
        {!loading && synced.length === 0 && !plain && <div className="text-[12px] text-white/40">Текст не найден.</div>}
      </div>
    </motion.div>
  );
}
