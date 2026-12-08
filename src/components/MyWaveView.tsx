import { motion } from "framer-motion";
import { Heart, Pause, Play, RefreshCw, Repeat, ThumbsDown, Waves } from "lucide-react";
import { usePlayer } from "../state/PlayerContext";
import { useWave, CHARACTERS, MOODS, ACTIVITIES, LANGUAGES } from "../state/WaveContext";
import { WaveCanvas } from "./WaveCanvas";
import { AddToPlaylist } from "./AddToPlaylist";
import { ArtistLinks } from "./ArtistLinks";
import { Cover } from "./Cover";
import { useTrackMeta } from "../lib/trackMeta";
import type { Track } from "../types";

function MetaArtistLinks({ artist, title }: { artist: string; title: string }) {
  const meta = useTrackMeta(artist, title);
  return <ArtistLinks artist={artist} title={title} artists={meta?.artists} />;
}

function WaveArtists({ track }: { track: Track }) {
  return <MetaArtistLinks artist={track.artist} title={track.title} />;
}

function Chip({ active, onClick, children, disabled = false }: { active: boolean; onClick: () => void; children: React.ReactNode; disabled?: boolean }) {
  return (
    <motion.button
      type="button"
      onClick={onClick}
      disabled={disabled}
      whileTap={disabled ? undefined : { scale: 0.95 }}
      className={
        "rounded-full border px-3 py-1.5 text-[12px] font-medium transition-colors " +
        (active ? "border-white/25 bg-white/[0.14] text-white" : "border-white/10 bg-white/[0.04] text-white/55 hover:bg-white/[0.08] hover:text-white/85") +
        (disabled ? " disabled:cursor-wait disabled:opacity-55" : "")
      }
    >
      {children}
    </motion.button>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mt-3">
      <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-[0.16em] text-white/35">{title}</div>
      <div className="flex flex-wrap gap-1.5">{children}</div>
    </div>
  );
}

export function MyWaveView() {
  const player = usePlayer();
  const wave = useWave();

  // No autoplay on opening the tab: the wave starts only after an explicit Play.
  // A track that is already playing (from a playlist) is never interrupted.
  const track = wave.running ? player.track : null;

  const onMainButton = () => {
    if (!wave.running) { void wave.startWave(wave.seed ?? null); return; }
    player.toggle();
  };

  const applyFilter = (next: Parameters<typeof wave.setFilters>[0]) => {
    if (wave.adjusting) return; // no double-clicks while rebuilding
    wave.setFilters(next);      // active chip highlights immediately
    if (wave.running) void wave.shake();
  };

  return (
    <div className="scroll-area h-full overflow-y-auto px-8 pb-10 pt-6">
      <div className="mx-auto flex max-w-[760px] flex-col items-center">
        <h1 className="self-start text-[22px] font-bold text-white">Моя волна</h1>
        <p className="mt-1 self-start text-[12.5px] text-white/45">Бесконечный поток под ваш вкус · без квот YouTube API</p>

        {/* Live generative wave */}
        <div
          className="liquid-glass relative mt-5 h-[420px] w-full overflow-hidden rounded-[28px]"
          style={{ background: `radial-gradient(circle at 50% 45%, ${wave.waveColor}22, transparent 70%)`, transition: "background 1.2s ease" }}
        >
          <WaveCanvas analyser={player.equalizer.analyser} color={wave.waveColor} color2={wave.waveColor2} active={player.isPlaying} burst={wave.burst} />

          {/* center: glass Play/Pause + track + actions */}
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-6 text-center">
            <motion.button
              type="button"
              aria-label={wave.running && player.isPlaying ? "Пауза" : "Запустить Мою волну"}
              onClick={onMainButton}
              whileHover={{ scale: 1.06 }}
              whileTap={{ scale: 0.94 }}
              className={"liquid-glass pointer-events-auto flex items-center justify-center rounded-full border border-white/25 shadow-[0_16px_48px_rgba(0,0,0,0.5)] " + (wave.adjusting ? "h-20 min-w-[210px] px-5" : wave.running ? "h-20 w-20" : "h-20 min-w-[190px] px-5")}
              style={{ boxShadow: `0 0 60px ${wave.waveColor}55` }}
            >
              {wave.adjusting ? (
                <span className="flex items-center gap-1.5 text-[11px] font-semibold text-white"><RefreshCw className="h-4 w-4 animate-spin" />Перестраиваем волну...</span>
              ) : !wave.running ? (
                <span className="flex items-center gap-2 text-[14px] font-semibold text-white"><Waves className="h-5 w-5" />Моя волна <Play className="h-4 w-4 fill-current" /></span>
              ) : player.loading ? (
                <div className="h-7 w-7 animate-spin rounded-full border-2 border-white/30 border-t-white" />
              ) : player.isPlaying ? (
                <Pause className="h-8 w-8 fill-current text-white" />
              ) : (
                <Play className="h-8 w-8 translate-x-0.5 fill-current text-white" />
              )}
            </motion.button>

            <div className="pointer-events-auto mt-4 flex max-w-[420px] items-center gap-3">
              {track ? <Cover src={track.cover} trackId={track.id} alt={track.title} artist={track.artist} title={track.title} className="h-11 w-11 shrink-0" rounded="rounded-lg" /> : null}
              <div className="min-w-0 text-left">
                <div className="truncate text-[15px] font-semibold text-white">{track?.title ?? "Моя волна"}</div>
                <div className="truncate text-[12.5px] text-white/55">{track ? <WaveArtists track={track} /> : "Нажмите Play, чтобы запустить поток"}</div>
              </div>
            </div>

            <div className="pointer-events-auto mt-3 flex items-center gap-2">
              <motion.button type="button" aria-label="Лайк" title="Лайк" onClick={wave.likeCurrent} disabled={!wave.running || !player.track} whileTap={{ scale: 0.88 }} className="liquid-glass-inner flex h-11 w-11 items-center justify-center rounded-full text-white/80 hover:text-[#ff6f8d] disabled:opacity-40"><Heart className="h-5 w-5" /></motion.button>
              {track && <AddToPlaylist track={track} />}
              <motion.button type="button" aria-label="Не нравится / Пропустить" title="Не нравится" onClick={wave.dislikeCurrent} disabled={!wave.running || !player.track} whileTap={{ scale: 0.88 }} className="liquid-glass-inner flex h-11 w-11 items-center justify-center rounded-full text-white/80 hover:text-red-300 disabled:opacity-40"><ThumbsDown className="h-5 w-5" /></motion.button>
              <motion.button type="button" aria-label="Встряхнуть волну" title="Встряхнуть волну" onClick={() => void wave.shake()} whileTap={{ scale: 0.88 }} className="liquid-glass-inner flex h-11 items-center gap-1.5 rounded-full px-4 text-[12.5px] font-semibold text-white/85 hover:text-white"><RefreshCw className={wave.loadingMore || wave.adjusting ? "h-4 w-4 animate-spin" : "h-4 w-4"} />Встряхнуть волну</motion.button>
            </div>
          </div>
        </div>

        {/* Filters */}
        <div className="liquid-glass-inner mt-5 w-full rounded-[22px] p-4">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-semibold text-white/85">Настройки Моей волны</span>
            {wave.hasActiveFilters && (
              <motion.button type="button" disabled={wave.adjusting} onClick={() => { if (!wave.adjusting) wave.resetFilters(); }} whileTap={wave.adjusting ? undefined : { scale: 0.95 }} className="rounded-full border border-white/15 bg-white/[0.05] px-2.5 py-1 text-[11px] text-white/70 hover:bg-white/[0.1] hover:text-white disabled:cursor-wait disabled:opacity-55">Сбросить</motion.button>
            )}
          </div>

          <Group title="По характеру">
            {CHARACTERS.map((c) => <Chip key={c} disabled={wave.adjusting} active={wave.filters.character === c} onClick={() => applyFilter({ character: c })}>{c}</Chip>)}
          </Group>
          <Group title="Под настроение">
            {MOODS.map((m) => <Chip key={m} disabled={wave.adjusting} active={wave.filters.mood === m} onClick={() => applyFilter({ mood: wave.filters.mood === m ? "" : m })}>{m}</Chip>)}
          </Group>
          <Group title="Под занятие">
            {ACTIVITIES.map((a) => <Chip key={a} disabled={wave.adjusting} active={wave.filters.activity === a} onClick={() => applyFilter({ activity: wave.filters.activity === a ? "" : a })}>{a}</Chip>)}
          </Group>
          <Group title="По языку">
            {LANGUAGES.map((l) => <Chip key={l} disabled={wave.adjusting} active={wave.filters.language === l} onClick={() => applyFilter({ language: l })}>{l}</Chip>)}
          </Group>

          <p className="mt-3 text-[10.5px] leading-relaxed text-white/30">
            {wave.running
              ? "Фильтры применяются сразу: волна перестраивается под новый вкус."
              : "Выберите настроение и язык, затем нажмите Play — поток соберётся под ваши плейлисты и статистику."}{" "}
            Популярность и BPM — открытые метаданные Deezer / Apple iTunes; без квот YouTube API, воспроизведение локально через yt-dlp.
          </p>
        </div>

        {/* Недавно играло в волне */}
        {wave.recentlyPlayed.length > 0 && (
          <div className="liquid-glass-inner mt-3 w-full rounded-[22px] p-4">
            <div className="mb-2 text-[13px] font-semibold text-white/85">Недавно играло в волне</div>
            <div className="flex flex-col gap-1">
              {wave.recentlyPlayed.slice(0, 8).map((t, i) => (
                <div key={`${t.artist}-${t.title}-${i}`} className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-white/[0.05]">
                  <button type="button" onClick={() => wave.replayRecent(t.artist, t.title)} className="min-w-0 flex-1 text-left">
                    <div className="truncate text-[12.5px] font-medium text-white/85">{t.title}</div>
                    <div className="truncate text-[11px] text-white/45"><MetaArtistLinks artist={t.artist} title={t.title} /></div>
                  </button>
                  <button type="button" aria-label="Лайк" onClick={() => wave.likeRecent(t.artist, t.title)} className="flex h-7 w-7 items-center justify-center rounded-full text-white/55 hover:bg-white/[0.08] hover:text-[#ff6f8d]">❤️</button>
                  <span className="group"><AddToPlaylist track={{ id: `spotify::${t.artist}::${t.title}`, title: t.title, artist: t.artist, album: "", cover: "", duration: 0 }} /></span>
                  <button type="button" aria-label="Повторный запуск" onClick={() => wave.replayRecent(t.artist, t.title)} className="flex h-7 w-7 items-center justify-center rounded-full text-white/55 hover:bg-white/[0.08] hover:text-white"><Repeat className="h-3.5 w-3.5" /></button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
