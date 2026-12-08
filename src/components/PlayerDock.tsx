import { useEffect, useState, type CSSProperties } from "react";
import { motion } from "framer-motion";
import {
  Heart,
  ListMusic,
  Loader2,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  Sparkles,
  SkipBack,
  SkipForward,
  ThumbsDown,
  Volume1,
  Volume2,
  VolumeX,
} from "lucide-react";
import clsx from "clsx";
import { usePlayer, usePlayerProgress } from "../state/PlayerContext";
import { useJam } from "../state/JamContext";
import { EqualizerPanel } from "./EqualizerPanel";
import { LyricsPanel } from "./LyricsPanel";
import { Mic2 } from "lucide-react";
import { SlidersHorizontal } from "lucide-react";
import { AnimatePresence } from "framer-motion";
import { createPortal } from "react-dom";
import { formatTime } from "../lib/format";
import { rgba } from "../lib/colors";
import { Cover } from "./Cover";
import { AddToPlaylist } from "./AddToPlaylist";
import { ArtistLinks } from "./ArtistLinks";
import { useTrackMeta } from "../lib/trackMeta";
import { Equalizer } from "./Equalizer";
import { useWave } from "../state/WaveContext";

export function PlayerDock() {
  const player = usePlayer();
  const jam = useJam();
  const wave = useWave();
  const [eqOpen, setEqOpen] = useState(false);
  const [lyricsOpen, setLyricsOpen] = useState(false);
  const [shuffleOpen, setShuffleOpen] = useState(false);
  useEffect(() => { const open = () => setEqOpen(true); window.addEventListener("aurora:open-equalizer", open); return () => window.removeEventListener("aurora:open-equalizer", open); }, []);
  const { progress, duration } = usePlayerProgress();
  const [hovering, setHovering] = useState(false);
  const meta = useTrackMeta(player.track?.artist, player.track?.title);

  const hasTrack = Boolean(player.track);
  const palette = Array.isArray(player.palette) ? player.palette : [];
  const accent = palette[0] ?? [255, 55, 95];
  const total = duration || player.track?.duration || 0;
  // Never render `5:00 из 3:00` while the fade swaps channels.
  const shown = total > 0 ? Math.min(progress, total) : progress;
  const percent = total > 0 ? Math.min(100, (shown / total) * 100) : 0;

  return (
    <div className="pointer-events-none absolute inset-x-3 bottom-3 z-40">
      <motion.div
        initial={{ y: 26, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={{ type: "spring", stiffness: 240, damping: 30, delay: 0.15 }}
        onMouseEnter={() => setHovering(true)}
        onMouseLeave={() => setHovering(false)}
        className="pointer-events-auto relative overflow-hidden rounded-[22px] liquid-glass shadow-dock"
      >
        <div
          className="pointer-events-none absolute inset-x-0 top-0 h-px opacity-80"
          style={{
            background: `linear-gradient(90deg, transparent, ${rgba(accent, 0.65)}, transparent)`,
          }}
        />
        <div
          className="pointer-events-none absolute -left-24 top-0 h-full w-[420px] opacity-[0.16] blur-3xl transition-opacity duration-700"
          style={{ background: `radial-gradient(closest-side, ${rgba(accent, 0.9)}, transparent)` }}
        />

        <div className="relative flex h-[86px] items-center gap-4 px-4">
          <div className="flex w-[210px] min-w-0 items-center gap-3 xl:w-[280px]">
            <motion.div
              animate={{
                scale: player.isPlaying ? 1 : 0.86,
                y: player.isPlaying ? 0 : 4,
              }}
              transition={{ type: "spring", stiffness: 320, damping: 26 }}
              className="relative"
            >
              <Cover
                src={player.track?.cover}
                trackId={player.track?.id}
                alt={player.track?.title ?? "Aurora Music"}
                className="h-[54px] w-[54px] shadow-[0_14px_28px_-12px_rgba(0,0,0,0.9)]"
                rounded="rounded-[10px]"
                iconClassName="h-5 w-5"
              />
              {player.isPlaying && (
                <span className="absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full border-2 border-[#14141b] bg-[#181820] text-[#ff7c98]">
                  <Equalizer playing bars={3} className="h-2.5 gap-[1.5px]" />
                </span>
              )}
            </motion.div>
            <div className="min-w-0">
              <div className="truncate text-[13px] font-semibold leading-tight text-white/92">
                {player.track?.title ?? "Ничего не играет"}
              </div>
              <div className="mt-1 truncate text-[11.5px] leading-tight text-white/42">
                {player.track?.artist ? (
                  <ArtistLinks artist={player.track.artist} title={player.track.title} artists={meta?.artists} className="block truncate" />
                ) : "Выберите трек из библиотеки"}
              </div>
            </div>
          </div>

          <div className="flex min-w-0 flex-1 flex-col items-center gap-1">
            <div className="flex items-center gap-1.5">
              <DockButton
                label="Перемешать"
                active={player.shuffle}
                onClick={() => setShuffleOpen((v)=>!v)}
              >
                {player.shuffleMode === "smart" ? <Sparkles className="h-[15px] w-[15px]" /> : <Shuffle className="h-[15px] w-[15px]" />}
              </DockButton>
              <DockButton label="Предыдущий" onClick={() => { player.previous(); }} disabled={!hasTrack || !jam.canControl()}>
                <SkipBack className="h-[17px] w-[17px] fill-current" />
              </DockButton>

              <motion.button
                type="button"
                aria-label={player.isPlaying ? "Пауза" : "Играть"}
                whileHover={{ scale: 1.06 }}
                whileTap={{ scale: 0.93 }}
                onClick={() => { player.toggle(); if (player.isPlaying) jam.notifyPause(); else jam.notifyPlay(); }}
                disabled={!hasTrack || player.loading || !jam.canControl()}
                className="mx-1 flex h-10 w-10 items-center justify-center rounded-full bg-white text-black shadow-[0_8px_22px_-8px_rgba(255,255,255,0.65)] transition-opacity disabled:opacity-40"
              >
                {player.loading ? (
                  <Loader2 className="h-[17px] w-[17px] animate-spin" />
                ) : player.isPlaying ? (
                  <Pause className="h-[17px] w-[17px] fill-current" />
                ) : (
                  <Play className="ml-0.5 h-[17px] w-[17px] fill-current" />
                )}
              </motion.button>

              <DockButton label="Следующий" onClick={() => { player.next(); }} disabled={!hasTrack || !jam.canControl()}>
                <SkipForward className="h-[17px] w-[17px] fill-current" />
              </DockButton>
              {wave.running && hasTrack && (
                <>
                  <DockButton label="Лайк" title="❤️ Лайк" active={wave.isLikedCurrent} onClick={wave.likeCurrent}>
                    <Heart className="h-[15px] w-[15px]" fill={wave.isLikedCurrent ? "currentColor" : "none"} />
                  </DockButton>
                  <DockButton label="Не нравится" title="👎 Не нравится" active={wave.isDislikedCurrent} onClick={wave.dislikeCurrent}>
                    <ThumbsDown className="h-[15px] w-[15px]" fill={wave.isDislikedCurrent ? "currentColor" : "none"} />
                  </DockButton>
                </>
              )}
              <DockButton
                label="Повтор"
                active={player.repeat !== "off"}
                onClick={player.cycleRepeat}
              >
                {player.repeat === "one" ? (
                  <Repeat1 className="h-[15px] w-[15px]" />
                ) : (
                  <Repeat className="h-[15px] w-[15px]" />
                )}
              </DockButton>
            </div>

            <div className="flex w-full max-w-[560px] items-center gap-2.5">
              <span className="w-9 text-right text-[10px] tabular-nums text-white/35">
                {formatTime(shown)}
              </span>
              <SeekBar
                value={percent}
                disabled={!hasTrack || !jam.canControl()}
                onSeek={(ratio) => { const s = ratio * (total || 0); player.seek(s); jam.notifySeek(s); }}
              />
              <span className="w-9 text-[10px] tabular-nums text-white/35">
                {formatTime(total)}
              </span>
            </div>
          </div>

          <div className="flex w-[160px] items-center justify-end gap-1.5 xl:w-[250px]">
            {player.track && <AddToPlaylist track={player.track} />}
            <DockButton label="Текст" onClick={() => setLyricsOpen((v) => !v)} active={lyricsOpen}>
                <Mic2 className="h-[15px] w-[15px]" />
              </DockButton>
              <DockButton label="Эквалайзер" onClick={() => setEqOpen(true)} active={player.equalizer.settings.enabled}>
                <SlidersHorizontal className="h-[15px] w-[15px]" />
              </DockButton>
              <DockButton
              label="Очередь"
              active={player.isQueueOpen}
              onClick={() => player.setQueueOpen(!player.isQueueOpen)}
            >
              <ListMusic className="h-[16px] w-[16px]" />
            </DockButton>
            <div
              className={clsx(
                "flex items-center gap-1.5 transition-all duration-300",
                hovering ? "w-[116px] opacity-100" : "w-[94px] opacity-90",
              )}
            >
              <VolumeIcon volume={player.volume} onClick={player.toggleMute} />
              <VolumeBar value={player.volume} onChange={(v)=>{ if(v>0 && player.isMuted) player.setMuted(false); player.setVolume(v); }} />
            </div>
          </div>
        </div>

        {player.loading && (
          <motion.div
            initial={{ scaleX: 0 }}
            animate={{ scaleX: 1 }}
            transition={{ duration: 1.4, repeat: Infinity, ease: "easeInOut" }}
            className="absolute bottom-0 left-0 h-[2px] w-full origin-left bg-gradient-to-r from-transparent via-white/60 to-transparent"
          />
        )}
      </motion.div>
      {shuffleOpen && createPortal(<ShuffleModeMenu mode={player.shuffleMode} onClose={()=>setShuffleOpen(false)} onSelect={(m)=>{ player.setShuffleMode(m); setShuffleOpen(false); }} />, document.body)}
      <AnimatePresence>{eqOpen && <EqualizerPanel onClose={() => setEqOpen(false)} />}</AnimatePresence>
      <AnimatePresence>{lyricsOpen && <LyricsPanel onClose={() => setLyricsOpen(false)} />}</AnimatePresence>
    </div>
  );
}

function ShuffleModeMenu({ mode, onClose, onSelect }: { mode:"off"|"normal"|"smart"; onClose:()=>void; onSelect:(m:"off"|"normal"|"smart")=>void }) {
  return (
    <motion.div key="shuffle-menu" initial={{opacity:0}} animate={{opacity:1}} onClick={onClose} className="fixed inset-0 z-[170]" >
      <motion.div initial={{opacity:0,y:8,scale:0.97}} animate={{opacity:1,y:0,scale:1}} onClick={(e)=>e.stopPropagation()} className="liquid-glass absolute bottom-[112px] left-1/2 w-[280px] -translate-x-1/2 rounded-[22px] p-1.5 shadow-[0_24px_70px_rgba(0,0,0,0.55)]" style={{left:"50%"}}>
        <div className="px-3 pb-1 pt-1.5 text-[10px] font-semibold uppercase tracking-[0.16em] text-white/35">Перемешивание</div>
        <button type="button" onClick={()=>onSelect("normal")} className={"flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[12.5px] "+(mode==="normal"?"bg-white/[0.1] text-white":"text-white/75 hover:bg-white/[0.06]")}><Shuffle className="h-4 w-4" />Обычное перемешивание</button>
        <button type="button" onClick={()=>onSelect("smart")} className={"flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[12.5px] "+(mode==="smart"?"bg-white/[0.1] text-[#ff8fa6]":"text-white/75 hover:bg-white/[0.06]")}><Sparkles className="h-4 w-4 text-[#ff8fa6]" />Умное перемешивание ✨</button>
        <button type="button" onClick={()=>onSelect("off")} className={"flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[12.5px] "+(mode==="off"?"bg-white/[0.1] text-white":"text-white/75 hover:bg-white/[0.06]")}><Shuffle className="h-4 w-4 opacity-50" />Выключить перемешивание</button>
      </motion.div>
    </motion.div>
  );
}

function DockButton({
  children,
  label,
  title,
  onClick,
  active = false,
  disabled = false,
}: {
  children: React.ReactNode;
  label: string;
  title?: string;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
}) {
  return (
    <motion.button
      type="button"
      aria-label={label}
      title={title ?? label}
      whileHover={{ scale: disabled ? 1 : 1.12, backgroundColor: disabled ? undefined : "rgba(255,255,255,0.08)" }}
      whileTap={{ scale: disabled ? 1 : 0.9 }}
      onClick={onClick}
      disabled={disabled}
      className={clsx(
        "relative flex h-8 w-8 items-center justify-center rounded-full transition-colors disabled:opacity-30",
        active ? "text-[#ff7c98]" : "text-white/58 hover:text-white/90",
      )}
    >
      {children}
      {active && (
        <motion.span
          layoutId="dock-active-dot"
          className="absolute bottom-0.5 h-[2.5px] w-[2.5px] rounded-full bg-current"
        />
      )}
    </motion.button>
  );
}

function SeekBar({
  value,
  disabled,
  onSeek,
}: {
  value: number;
  disabled?: boolean;
  onSeek: (ratio: number) => void;
}) {
  const [dragging, setDragging] = useState(false);
  const [draft, setDraft] = useState(0);
  const shown = dragging ? draft : value;

  return (
    <input
      type="range"
      min={0}
      max={1000}
      step={1}
      value={Math.round(shown * 10)}
      disabled={disabled}
      onChange={(event) => {
        setDragging(true);
        setDraft(Number(event.target.value) / 10);
      }}
      onPointerUp={(event) => {
        const ratio = Number((event.target as HTMLInputElement).value) / 1000;
        setDragging(false);
        onSeek(ratio);
      }}
      onKeyUp={(event) => {
        const ratio = Number((event.target as HTMLInputElement).value) / 1000;
        setDragging(false);
        onSeek(ratio);
      }}
      className="apple-range disabled:cursor-default disabled:opacity-50"
      style={{ "--p": `${shown}%` } as CSSProperties}
      aria-label="Позиция трека"
    />
  );
}

function VolumeBar({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  return (
    <input
      type="range"
      min={0}
      max={100}
      step={1}
      value={Math.round(value * 100)}
      onChange={(event) => onChange(Number(event.target.value) / 100)}
      className="apple-range w-[86px]"
      style={{ "--p": `${value * 100}%` } as CSSProperties}
      aria-label="Громкость"
    />
  );
}

function VolumeIcon({ volume, onClick }: { volume: number; onClick: () => void }) {
  const Icon = volume <= 0.01 ? VolumeX : volume < 0.5 ? Volume1 : Volume2;
  return (
    <motion.button
      type="button"
      aria-label="Без звука"
      whileHover={{ scale: 1.12 }}
      whileTap={{ scale: 0.9 }}
      onClick={onClick}
      className="flex h-7 w-6 items-center justify-center text-white/55 transition-colors hover:text-white/85"
    >
      <Icon className="h-[15px] w-[15px]" />
    </motion.button>
  );
}