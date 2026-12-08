import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Minus, Square, X } from "lucide-react";

export function TitleBar() {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    let disposed = false;
    try {
      void getCurrentWindow().isMaximized().then((value) => { if (!disposed) setMaximized(value); }).catch(() => undefined);
    } catch { /* previewing outside Tauri */ }
    return () => { disposed = true; };
  }, []);

  const handleToggle = async () => {
    try {
      const win = getCurrentWindow();
      await win.toggleMaximize();
      setMaximized(await win.isMaximized());
    } catch {
      // ignore when previewing outside Tauri
    }
  };

  return (
    <div className="relative z-50 flex h-10 shrink-0 items-center justify-between pl-4 pr-1.5">
      <div
        className="drag-region flex flex-1 items-center gap-2.5 self-stretch"
        data-tauri-drag-region
        onDoubleClick={handleToggle}
      >
        <div className="flex h-[18px] w-[18px] items-center justify-center rounded-[5px] bg-gradient-to-br from-[#ff5c7a] to-[#a83eff] shadow-[0_4px_14px_-4px_rgba(255,55,95,0.9)]">
          <span className="text-[9px] font-black leading-none text-white">A</span>
        </div>
        <span className="text-[11px] font-semibold tracking-[0.14em] text-white/38">
          AURORA MUSIC
        </span>
      </div>

      <div className="no-drag flex items-center">
        <WindowButton label="Свернуть" onClick={() => void getCurrentWindow().minimize()}>
          <Minus className="h-3.5 w-3.5" />
        </WindowButton>
        <WindowButton label={maximized ? "Восстановить" : "Развернуть"} onClick={handleToggle}>
          <Square className="h-2.5 w-2.5" />
        </WindowButton>
        <WindowButton
          label="Закрыть"
          danger
          onClick={() => void getCurrentWindow().close()}
        >
          <X className="h-3.5 w-3.5" />
        </WindowButton>
      </div>
    </div>
  );
}

function WindowButton({
  children,
  label,
  onClick,
  danger = false,
}: {
  children: React.ReactNode;
  label: string;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <motion.button
      type="button"
      aria-label={label}
      title={label}
      whileHover={{ backgroundColor: danger ? "rgba(232,17,35,0.85)" : "rgba(255,255,255,0.09)" }}
      whileTap={{ scale: 0.9 }}
      onClick={onClick}
      className="flex h-[30px] w-[42px] items-center justify-center rounded-[7px] text-white/60 transition-colors hover:text-white"
    >
      {children}
    </motion.button>
  );
}
