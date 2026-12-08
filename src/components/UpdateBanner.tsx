import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { motion, AnimatePresence } from "framer-motion";
import { Download, RefreshCw, Sparkles, X } from "lucide-react";
import { api, type UpdateInfo } from "../lib/api";
import { useToast } from "../state/ToastContext";

// Simple self-updater banner (Apple Liquid Glass). No signing keys / installer.
export function UpdateBanner() {
  const toast = useToast();
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [visible, setVisible] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState(0);

  const check = async (silent = true) => {
    try {
      const result = await api.checkUpdate();
      if (result.hasUpdate) { setInfo(result); setVisible(true); }
      else if (!silent) toast.push("У вас установлена последняя версия", "info");
    } catch (e) { if (!silent) toast.push(typeof e === "string" ? e : "Не удалось проверить обновления", "error"); }
  };

  useEffect(() => {
    // check ~3s after startup
    const t = window.setTimeout(() => void check(true), 3000);
    // manual trigger from Settings
    const onManual = () => void check(false);
    window.addEventListener("aurora-check-update", onManual);
    // progress events
    let active = true; let unlisten: (() => void) | undefined;
    void listen<number>("update-progress", (e) => { if (active) setProgress(Math.round(e.payload)); }).then((fn) => { if (active) unlisten = fn; else fn(); });
    return () => { window.clearTimeout(t); window.removeEventListener("aurora-check-update", onManual); active = false; unlisten?.(); };
  }, []);

  const install = async () => {
    if (!info?.downloadUrl) {
      const releaseUrl = info?.releaseUrl ?? "https://github.com";
      try { await api.openUrl(releaseUrl); } catch (e) { toast.push(typeof e === "string" ? e : "Не удалось открыть страницу релиза", "error"); }
      return;
    }
    setInstalling(true); setProgress(0);
    try { await api.installUpdate(info.downloadUrl); }
    catch (e) {
      setInstalling(false);
      toast.push((typeof e === "string" ? e : "Обновление не удалось") + " — " + (info.releaseUrl ? `Скачайте вручную: ${info.releaseUrl}` : "Откройте страницу релиза"), "error");
    }
  };

  return (
    <AnimatePresence>
      {visible && info && (
        <motion.div initial={{ opacity: 0, y: -16 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -16 }} transition={{ type: "spring", stiffness: 320, damping: 30 }} className="liquid-glass fixed left-1/2 top-3 z-[200] w-[min(560px,calc(100vw-32px))] -translate-x-1/2 rounded-2xl p-4">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#ff8fa6]/15 text-[#ff8fa6]"><Sparkles className="h-4 w-4" /></span>
            <div className="min-w-0 flex-1">
              <div className="text-[13.5px] font-semibold text-white">Доступно обновление Aurora Music v{info.version}</div>
              <div className="mt-0.5 text-[11px] text-white/45">текущая v{info.currentVersion}</div>
              {info.notes && <p className="mt-1.5 line-clamp-3 whitespace-pre-wrap text-[11.5px] leading-relaxed text-white/55">{info.notes}</p>}
              {installing ? (
                <div className="mt-3">
                  <div className="mb-1 text-[11px] tabular-nums text-white/55">Загрузка… {progress}%</div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]"><div className="h-full rounded-full bg-[#ff8fa6] transition-[width] duration-200" style={{ width: `${progress}%` }} /></div>
                </div>
              ) : (
                <div className="mt-3 flex items-center gap-2">
                  <motion.button type="button" whileHover={{ scale: 1.04 }} whileTap={{ scale: 0.96 }} onClick={() => void install()} className="flex items-center gap-1.5 rounded-full bg-white px-4 py-1.5 text-[12px] font-semibold text-black"><Download className="h-3.5 w-3.5" />Обновить</motion.button>
                  {info.releaseUrl && <button type="button" onClick={() => { void api.openUrl(info.releaseUrl!).catch(() => undefined); }} className="text-[11px] text-white/45 hover:text-white/80">страница релиза</button>}
                </div>
              )}
            </div>
            {!installing && <motion.button type="button" aria-label="Закрыть" onClick={() => setVisible(false)} whileHover={{ scale: 1.1 }} whileTap={{ scale: 0.9 }} className="flex h-7 w-7 items-center justify-center rounded-full text-white/45 hover:bg-white/[0.1] hover:text-white"><X className="h-3.5 w-3.5" /></motion.button>}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

// helper icon export for settings
export { RefreshCw };
