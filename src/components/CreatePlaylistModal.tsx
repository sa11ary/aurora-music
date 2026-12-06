import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { api } from "../lib/api";
import { useLibrary } from "../state/LibraryContext";
import { useToast } from "../state/ToastContext";

export function CreatePlaylistModal({ onClose, initialTitle = "" }: { onClose: () => void; initialTitle?: string }) {
  const { refresh } = useLibrary();
  const toast = useToast();
  const [title, setTitle] = useState(initialTitle);
  const [description, setDescription] = useState("");
  const [privacy, setPrivacy] = useState<"private" | "unlisted" | "public">("private");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!title.trim()) return;
    setBusy(true);
    try {
      await api.createPlaylist(title.trim(), description.trim() || null, privacy);
      toast.push(`Плейлист «${title.trim()}» создан`, "success");
      void refresh(true);
      onClose();
    } catch (e) {
      toast.push(typeof e === "string" ? e : "Не удалось создать плейлист", "error");
    } finally { setBusy(false); }
  };

  return (
    <AnimatePresence>
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        className="fixed inset-0 z-[120] flex items-center justify-center bg-black/55 px-6"
        onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
      >
        <motion.div
          initial={{ opacity: 0, scale: 0.96, y: 12 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          transition={{ type: "spring", stiffness: 320, damping: 30 }}
          className="liquid-glass w-full max-w-[420px] rounded-[24px] p-5"
        >
          <h3 className="text-[15px] font-semibold text-white">Новый плейлист</h3>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Название плейлиста"
            autoFocus
            className="liquid-glass-inner mt-3 w-full rounded-xl px-3 py-2.5 text-[13px] text-white outline-none placeholder:text-white/30"
          />
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Описание (необязательно)"
            rows={2}
            className="liquid-glass-inner mt-2 w-full resize-none rounded-xl px-3 py-2.5 text-[13px] text-white outline-none placeholder:text-white/30"
          />
          <div className="mt-3">
            <div className="mb-1.5 text-[11px] font-medium text-white/50">Уровень доступа</div>
            <div className="liquid-glass-inner grid grid-cols-3 gap-1 rounded-xl p-1">
              {([["private", "Приватный"], ["unlisted", "По ссылке"], ["public", "Открытый"]] as const).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setPrivacy(value)}
                  className={"rounded-lg px-2 py-1.5 text-[11.5px] font-medium transition-colors " + (privacy === value ? "bg-white/[0.12] text-white" : "text-white/50 hover:text-white/80")}
                >{label}</button>
              ))}
            </div>
          </div>
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" onClick={onClose} className="rounded-full border border-white/15 bg-white/[0.05] px-4 py-2 text-[12px] text-white/80">Отмена</button>
            <button type="button" disabled={busy || !title.trim()} onClick={() => void submit()} className="rounded-full bg-white px-4 py-2 text-[12px] font-semibold text-black disabled:opacity-50">{busy ? "Создание…" : "Создать"}</button>
          </div>
        </motion.div>
      </motion.div>
    </AnimatePresence>
  );
}
