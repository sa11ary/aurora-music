import { memo } from "react";
import { motion } from "framer-motion";
import { createPortal } from "react-dom";
import { RotateCcw, SlidersHorizontal, X } from "lucide-react";
import { usePlayer } from "../state/PlayerContext";
import { EQ_LABELS } from "../lib/useEqualizer";

function EqualizerPanelBase({ onClose }: { onClose: () => void }) {
  const player = usePlayer();
  const eq = player.equalizer;
  const { settings, isReady, ready, setEnabled, setBand, setPreset, reset, presets } = eq;
  const initialized = isReady ?? ready;

  const panel = (
    <motion.div key="eq-panel" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-[150] flex items-center justify-center bg-black/55 px-6" style={{ pointerEvents: "auto" }} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <motion.div initial={{ opacity: 0, scale: 0.96, y: 12 }} animate={{ opacity: 1, scale: 1, y: 0 }} transition={{ type: "spring", stiffness: 320, damping: 30 }} className="liquid-glass w-full max-w-[560px] rounded-[24px] p-5" onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2"><SlidersHorizontal className="h-4 w-4 text-[#ff8fa6]" /><h3 className="text-[15px] font-semibold text-white">Эквалайзер</h3></div>
          <motion.button type="button" aria-label="Закрыть" onClick={onClose} whileHover={{ scale: 1.1 }} whileTap={{ scale: 0.9 }} className="flex h-8 w-8 items-center justify-center rounded-full text-white/45 hover:bg-white/[0.1] hover:text-white"><X className="h-4 w-4" /></motion.button>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <label className="flex items-center gap-2 text-[12px] font-medium text-white/75">
            <input type="checkbox" checked={settings.enabled} onChange={(e) => setEnabled(e.target.checked)} className="h-4 w-4 accent-[#ff8fa6]" /> Эквалайзер вкл.
          </label>
          <div className="flex items-center gap-1.5">
            <motion.button type="button" onClick={reset} whileTap={{ scale: 0.95 }} className="flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-[11px] text-white/70 hover:bg-white/[0.08] hover:text-white"><RotateCcw className="h-3 w-3" />Сброс</motion.button>
            <select value={settings.preset} onChange={(e) => setPreset(e.target.value)} className="liquid-glass-inner max-w-[210px] rounded-lg px-2 py-1.5 text-[12px] text-white outline-none" aria-label="Пресет">
              {presets.map((p) => <option key={p} value={p}>{presetLabel(p)}</option>)}
            </select>
          </div>
        </div>

        {!initialized && <div className="mt-2 text-[10.5px] text-white/40">Web Audio инициализируется…</div>}

        <div className="mt-4 flex items-end justify-between gap-1.5" style={{ height: 178 }}>
          {EQ_LABELS.map((label, i) => (
            <div key={label} className="flex flex-1 flex-col items-center gap-1">
              <input
                type="range" min={-12} max={12} step={1} value={settings.bands[i] ?? 0}
                onChange={(e) => setBand(i, Number(e.target.value))}
                className="eq-slider h-32 w-full cursor-pointer accent-[#ff8fa6]"
                style={{ writingMode: "vertical-lr" as const, direction: "rtl" }}
                aria-label={`${label} Hz`}
              />
              <span className="text-[9px] text-white/45">{label}</span>
              <span className="text-[9px] tabular-nums text-white/30">{(settings.bands[i] ?? 0) > 0 ? "+" : ""}{settings.bands[i] ?? 0}</span>
            </div>
          ))}
        </div>
      </motion.div>
    </motion.div>
  );

  return createPortal(panel, document.body);
}

export const EqualizerPanel = memo(EqualizerPanelBase);

function presetLabel(p: string): string {
  const map: Record<string, string> = {
    Flat: "Flat", Acoustic: "Acoustic", "Bass Booster": "Bass Booster", "Bass Reducer": "Bass Reducer",
    Classical: "Classical", Dance: "Dance", Deep: "Deep", Electronic: "Electronic", "Hip-Hop": "Hip-Hop", Jazz: "Jazz",
    Latin: "Latin", Loudness: "Loudness", Lounge: "Lounge", Piano: "Piano", Pop: "Pop", "R&B": "R&B", Rock: "Rock",
    "Small Speakers": "Small Speakers", "Spoken Word": "Spoken Word", "Treble Booster": "Treble Booster",
    "Treble Reducer": "Treble Reducer", "Vocal Booster": "Vocal Booster", Custom: "Custom",
  };
  return map[p] ?? p;
}
