import { motion } from "framer-motion";
import { SlidersHorizontal, X } from "lucide-react";
import { usePlayer } from "../state/PlayerContext";
import { EQ_LABELS } from "../lib/useEqualizer";

export function EqualizerPanel({ onClose }: { onClose: () => void }) {
  const player = usePlayer();
  const eq = player.equalizer;
  const { settings, ready, setEnabled, setBand, setPreset, presets } = eq;

  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-[150] flex items-center justify-center bg-black/55 px-6" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <motion.div initial={{ opacity: 0, scale: 0.96, y: 12 }} animate={{ opacity: 1, scale: 1, y: 0 }} transition={{ type: "spring", stiffness: 320, damping: 30 }} className="liquid-glass w-full max-w-[520px] rounded-[24px] p-5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2"><SlidersHorizontal className="h-4 w-4 text-[#ff8fa6]" /><h3 className="text-[15px] font-semibold text-white">Эквалайзер</h3></div>
          <motion.button type="button" aria-label="Закрыть" onClick={onClose} whileHover={{ scale: 1.1 }} whileTap={{ scale: 0.9 }} className="flex h-8 w-8 items-center justify-center rounded-full text-white/45 hover:bg-white/[0.1] hover:text-white"><X className="h-4 w-4" /></motion.button>
        </div>

        <div className="mt-3 flex items-center justify-between">
          <label className="flex items-center gap-2 text-[12px] font-medium text-white/75">
            <input type="checkbox" checked={settings.enabled} onChange={(e) => setEnabled(e.target.checked)} className="accent-[#ff8fa6]" /> Эквалайзер вкл.
          </label>
          <select value={settings.preset} onChange={(e) => setPreset(e.target.value)} className="liquid-glass-inner rounded-lg px-2 py-1.5 text-[12px] text-white outline-none">
            {presets.map((p) => <option key={p} value={p}>{presetLabel(p)}</option>)}
          </select>
        </div>

        {!ready && <div className="mt-2 text-[10.5px] text-white/40">Web Audio инициализируется… (если звук пропадёт — перезапустите трек).</div>}

        <div className="mt-4 flex items-end justify-between gap-1.5" style={{ height: 170 }}>
          {EQ_LABELS.map((label, i) => (
            <div key={label} className="flex flex-1 flex-col items-center gap-1">
              <input
                type="range" min={-12} max={12} step={1} value={settings.bands[i] ?? 0}
                onChange={(e) => setBand(i, Number(e.target.value))}
                disabled={!settings.enabled}
                className="eq-slider h-32 w-full cursor-pointer accent-[#ff8fa6] disabled:opacity-40"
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
}

function presetLabel(p: string): string {
  const map: Record<string, string> = {
    Flat: "По умолчанию (Flat)", Acoustic: "Акустика", "Bass Booster": "Усиление басов", "Bass Reducer": "Уменьшение басов",
    Classical: "Классика", Dance: "Танцевальная", Deep: "Глубокий", Electronic: "Электроника", "Hip-Hop": "Хип-хоп", Jazz: "Джаз",
    Latin: "Латино", Loudness: "Громкость", Lounge: "Лаунж", Piano: "Пианино", Pop: "Поп", "R&B": "R&B", Rock: "Рок",
    "Small Speakers": "Маленькие динамики", "Spoken Word": "Разговорный жанр", "Treble Booster": "Усиление высоких",
    "Treble Reducer": "Уменьшение высоких", "Vocal Booster": "Усиление вокала", Custom: "Пользовательский",
  };
  return map[p] ?? p;
}
