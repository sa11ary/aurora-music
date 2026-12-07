import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { motion } from "framer-motion";
import { Mic2, RefreshCw, X } from "lucide-react";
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

const NO_TRACK = "Включите трек, чтобы увидеть текст";
const LOADING = "Поиск текста...";
const NOT_FOUND = "Текст для этого трека не найден";

export function LyricsPanel({ onClose }: { onClose: () => void }) {
  const player = usePlayer();
  const { progress } = usePlayerProgress();
  const [synced, setSynced] = useState<LrcLine[]>([]);
  const [plain, setPlain] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const activeRef = useRef<HTMLButtonElement>(null);

  const hasTrack = Boolean(player.track);
  const trackId = player.track?.id ?? "";
  const artist = player.track?.artist ?? "";
  const title = player.track?.title ?? "";

  useEffect(() => {
    let active = true;
    setSynced([]); setPlain("");
    if (!hasTrack) { setLoading(false); return () => { active = false; }; }
    setLoading(true);
    void (async () => {
      try {
        // LRCLIB `/api/get` + fallback `/api/search` (Rust `commands::get_lyrics`)
        const res = await api.getLyrics(artist, title);
        if (!active) return;
        const sl = res?.syncedLyrics as string | null | undefined;
        const pl = res?.plainLyrics as string | null | undefined;
        if (sl) setSynced(parseLrc(sl));
        else if (pl) setPlain(pl.trim());
      } catch { /* show NOT_FOUND, never empty */ }
      finally { if (active) setLoading(false); }
    })();
    return () => { active = false; };
  }, [hasTrack, trackId, artist, title, reloadKey]);

  const activeIndex = useMemo(() => {
    if (synced.length === 0) return -1;
    let idx = -1;
    for (let i = 0; i < synced.length; i++) { if (synced[i].time >= 0 && synced[i].time <= progress + 0.15) idx = i; else if (synced[i].time > progress + 0.15) break; }
    return idx;
  }, [synced, progress]);

  useEffect(() => { activeRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }); }, [activeIndex]);

  const found = synced.length > 0 || plain.length > 0;

  const panel = (
    <motion.div
      key="lyrics-panel"
      initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 24 }}
      className="liquid-glass fixed bottom-[108px] right-4 top-4 z-[10000] flex w-[400px] max-w-[92vw] flex-col overflow-hidden rounded-[22px] shadow-[0_24px_80px_rgba(0,0,0,0.55)]"
      style={{ pointerEvents: "auto" }}
    >
      <div className="flex items-center justify-between border-b border-white/[0.08] px-4 py-3">
        <div className="flex items-center gap-2"><Mic2 className="h-4 w-4 text-[#ff8fa6]" /><span className="text-[13px] font-semibold text-white">Текст трека</span></div>
        <motion.button type="button" aria-label="Закрыть" onClick={onClose} whileHover={{ scale: 1.1 }} whileTap={{ scale: 0.9 }} className="flex h-7 w-7 items-center justify-center rounded-full text-white/55 hover:bg-white/[0.1] hover:text-white"><X className="h-3.5 w-3.5" /></motion.button>
      </div>
      <div className="scroll-area flex-1 overflow-y-auto px-4 py-4">
        {!hasTrack && <div className="mt-4 text-center text-[13px] leading-relaxed text-white">{NO_TRACK}</div>}
        {hasTrack && loading && <div className="mt-4 flex items-center justify-center gap-2 text-[13px] text-white"><RefreshCw className="h-3.5 w-3.5 animate-spin" />{LOADING}</div>}
        {hasTrack && !loading && synced.length > 0 && synced.map((line, i) => {
          const active = i === activeIndex;
          const seekable = line.time >= 0;
          return (
            <button
              key={`${i}-${line.time}`}
              ref={active ? activeRef : undefined}
              type="button"
              onClick={() => { if (seekable) player.seek(line.time); }}
              className={"block w-full origin-left py-1.5 text-left transition-all duration-200 " + (active ? "scale-[1.04] text-white" : "text-white/65") + (seekable ? " hover:text-white" : "")}
              style={{ fontSize: active ? "15px" : "13px", fontWeight: active ? 700 : 500 }}
            >{line.text}</button>
          );
        })}
        {hasTrack && !loading && synced.length === 0 && plain && <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-white">{plain}</p>}
        {hasTrack && !loading && !found && (
          <div className="mt-4 flex flex-col items-center gap-3 text-center">
            <div className="text-[13px] text-white">{NOT_FOUND}</div>
            <motion.button type="button" onClick={() => setReloadKey((k) => k + 1)} whileTap={{ scale: 0.95 }} className="flex items-center gap-1.5 rounded-full border border-white/20 bg-white/[0.06] px-3 py-1.5 text-[12px] font-medium text-white hover:bg-white/[0.12]"><RefreshCw className="h-3.5 w-3.5" />Обновить</motion.button>
          </div>
        )}
      </div>
    </motion.div>
  );

  return createPortal(panel, document.body);
}
