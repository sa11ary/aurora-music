import { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Copy, Radio, Users, X } from "lucide-react";
import { useJam } from "../state/JamContext";
import { usePlayer } from "../state/PlayerContext";
import { useToast } from "../state/ToastContext";

export function JamPanel() {
  const jam = useJam();
  const player = usePlayer();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [joinCode, setJoinCode] = useState("");
  const [supaUrl, setSupaUrl] = useState(jam.supabaseUrl);
  const [supaKey, setSupaKey] = useState(jam.supabaseAnonKey);
  // The queue panel slides over the bottom-right corner; the floating Jam pill
  // must not stick out on top of it.
  const hiddenByQueue = player.isQueueOpen;

  return (
    <>
      {/* Jam button */}
      <motion.button
        type="button"
        aria-label="Aurora Jam"
        aria-hidden={hiddenByQueue}
        tabIndex={hiddenByQueue ? -1 : 0}
        onClick={() => setOpen(true)}
        whileHover={{ scale: 1.06 }}
        whileTap={{ scale: 0.94 }}
        animate={{ opacity: hiddenByQueue ? 0 : 1, scale: hiddenByQueue ? 0.9 : 1 }}
        transition={{ duration: 0.16, ease: "easeOut" }}
        style={{ pointerEvents: hiddenByQueue ? "none" : "auto" }}
        className={"fixed bottom-[116px] right-4 z-[60] flex items-center gap-2 rounded-full px-3.5 py-2 text-[12px] font-semibold shadow-lg " + (jam.active ? "liquid-glass text-[#ff8fa6]" : "liquid-glass text-white/80")}
      >
        <Radio className="h-4 w-4" />
        Jam{jam.active && jam.members.length > 0 ? ` · ${jam.members.length}` : ""}
      </motion.button>

      <AnimatePresence>
        {open && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-[120] flex items-center justify-center bg-black/55 px-6" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
            <motion.div initial={{ opacity: 0, scale: 0.96, y: 12 }} animate={{ opacity: 1, scale: 1, y: 0 }} transition={{ type: "spring", stiffness: 320, damping: 30 }} className="liquid-glass max-h-[88vh] w-full max-w-[460px] overflow-y-auto rounded-[26px] p-5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2"><Radio className="h-4 w-4 text-[#ff8fa6]" /><h3 className="text-[15px] font-semibold text-white">Aurora Jam</h3></div>
                <motion.button type="button" aria-label="Закрыть" onClick={() => setOpen(false)} whileHover={{ scale: 1.1 }} whileTap={{ scale: 0.9 }} className="flex h-8 w-8 items-center justify-center rounded-full text-white/45 hover:bg-white/[0.1] hover:text-white"><X className="h-4 w-4" /></motion.button>
              </div>
              <p className="mt-1 text-[11px] text-white/45">Совместное прослушивание в реальном времени. Аудио каждый тянет сам; по сети идут лёгкие события. Задержка &lt; 100 мс.</p>

              {/* Supabase setup (once) */}
              <div className="liquid-glass-inner mt-3 rounded-xl p-3">
                <div className="mb-1.5 text-[11px] font-semibold text-white/70">Aurora Jam (Supabase Realtime)</div>
                <input value={supaUrl} onChange={(e) => setSupaUrl(e.target.value)} placeholder="Supabase Project URL" className="liquid-glass-inner mb-2 w-full rounded-lg px-3 py-2 text-[12px] text-white outline-none placeholder:text-white/30" />
                <input value={supaKey} onChange={(e) => setSupaKey(e.target.value)} placeholder="Supabase Anon Key" type="password" className="liquid-glass-inner mb-2 w-full rounded-lg px-3 py-2 text-[12px] text-white outline-none placeholder:text-white/30" />
                <button type="button" onClick={async () => { await jam.setSupabaseConfig(supaUrl, supaKey); toast.push("Supabase сохранён", "success"); }} className="rounded-lg border border-white/15 bg-white/[0.05] px-3 py-1.5 text-[11.5px] font-medium text-white/85">Сохранить</button>
                <ol className="mt-2 space-y-1 text-[10.5px] leading-relaxed text-white/45">
                  <li><b className="text-white/70">1.</b> Бесплатно на supabase.com → <b>New project</b> (~1 мин).</li>
                  <li><b className="text-white/70">2.</b> Project Settings → API → скопируйте <b>Project URL</b> и <b>anon public key</b>.</li>
                  <li><b className="text-white/70">3.</b> Вставьте сюда → «Сохранить». (Realtime включён по умолчанию.)</li>
                </ol>
              </div>

              {!jam.active ? (
                <div className="mt-3 space-y-3">
                  <button type="button" disabled={!jam.ready} onClick={() => jam.createRoom()} className="w-full rounded-xl border border-[#ff8fa6]/30 bg-[#ff8fa6]/15 px-4 py-2.5 text-[13px] font-semibold text-[#ff8fa6] disabled:opacity-50">Создать комнату</button>
                  <div className="liquid-glass-inner rounded-xl p-3">
                    <div className="mb-1.5 text-[11px] font-semibold text-white/70">Войти в комнату</div>
                    <div className="flex gap-2"><input value={joinCode} onChange={(e) => setJoinCode(e.target.value)} placeholder="AURORA-4821" className="liquid-glass-inner flex-1 rounded-lg px-3 py-2 text-[12px] uppercase text-white outline-none placeholder:text-white/30" /><button type="button" disabled={!jam.ready} onClick={() => jam.joinRoom(joinCode)} className="rounded-lg border border-white/15 bg-white/[0.05] px-3 py-2 text-[12px] font-semibold text-white/85 disabled:opacity-50">Подключиться</button></div>
                  </div>
                </div>
              ) : (
                <div className="mt-3 space-y-3">
                  <div className="liquid-glass-inner rounded-xl p-3">
                    <div className="mb-1 text-[10px] uppercase tracking-[0.16em] text-white/40">Код комнаты</div>
                    <div className="flex items-center justify-between"><span className="text-[18px] font-bold tracking-[0.12em] text-white">{jam.code}</span><button type="button" onClick={() => void jam.copyCode()} className="flex items-center gap-1 rounded-md bg-white/[0.08] px-2 py-1 text-[11px] text-white/80 hover:bg-white/[0.14]"><Copy className="h-3 w-3" />Копировать</button></div>
                    <div className={"mt-1 text-[10.5px] " + (jam.connStatus === "SUBSCRIBED" || jam.connStatus === "SYNCED" ? "text-[#1ed760]" : "text-white/40")}>{jam.connStatus === "SYNCED" ? `Синхронизировано • ${jam.members.length} участников` : (jam.connStatus === "SUBSCRIBED" ? `В комнате • ${jam.members.length} участников` : (jam.connError ? `Ошибка подключения: ${jam.connError}` : "Подключение к серверу..."))}</div>
                    <div className="mt-1 text-[10.5px] text-white/40">задержка {Math.round(jam.latencyMs)} мс · смещение часов {Math.round(jam.clockOffset)} мс</div>
                  </div>

                  {/* members */}
                  <div className="liquid-glass-inner rounded-xl p-3">
                    <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-white/70"><Users className="h-3.5 w-3.5" />Участники · {jam.members.length}</div>
                    <div className="flex flex-wrap gap-1.5">{jam.members.map((m) => <span key={m.userId} className="rounded-full bg-white/[0.06] px-2 py-1 text-[11px] text-white/75">{m.name}{m.userId === undefined ? "" : ""}</span>)}</div>
                  </div>

                  {jam.isHost && (
                    <div className="liquid-glass-inner rounded-xl p-3">
                      <div className="mb-1.5 text-[11px] font-semibold text-white/70">Права доступа (хост)</div>
                      <div className="grid grid-cols-2 gap-1 rounded-full bg-black/25 p-1 text-[11.5px] font-semibold">
                        <button type="button" onClick={() => jam.setControlMode("all")} className={"rounded-full px-2 py-1.5 " + (jam.controlMode === "all" ? "bg-white/[0.12] text-white" : "text-white/50")}>Управляют все</button>
                        <button type="button" onClick={() => jam.setControlMode("host")} className={"rounded-full px-2 py-1.5 " + (jam.controlMode === "host" ? "bg-white/[0.12] text-white" : "text-white/50")}>Только хост</button>
                      </div>
                    </div>
                  )}

                  <button type="button" onClick={() => jam.leaveRoom()} className="w-full rounded-xl border border-white/15 bg-white/[0.05] px-4 py-2.5 text-[13px] font-medium text-white/85">Выйти из комнаты</button>
                </div>
              )}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
