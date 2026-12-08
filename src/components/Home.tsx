import { motion } from "framer-motion";
import { ArrowRight, Play, Shuffle, Sparkles } from "lucide-react";
import { useLibrary } from "../state/LibraryContext";
import { usePlayer } from "../state/PlayerContext";
import { useToast } from "../state/ToastContext";
import { api, errorMessage, humanizeError } from "../lib/api";
import { greeting, pluralTracks } from "../lib/format";
import { Cover } from "./Cover";
import { PlaylistCard } from "./PlaylistCard";
import { TrackRow } from "./TrackRow";
import type { Playlist, Track } from "../types";

interface HomeProps {
  onOpenPlaylist: (id: string) => void;
}

const container = {
  hidden: {},
  show: { transition: { staggerChildren: 0.045 } },
};

const item = {
  hidden: { opacity: 0, y: 16 },
  show: { opacity: 1, y: 0, transition: { type: "spring", stiffness: 300, damping: 30 } },
};

export function Home({ onOpenPlaylist }: HomeProps) {
  const { library, status, loading } = useLibrary();
  const player = usePlayer();
  const toast = useToast();

  const playlists = Array.isArray(library?.playlists) ? library.playlists : [];
  const liked = Array.isArray(library?.liked) ? library.liked : [];
  const featured = playlists[0];

  const playTracks = (tracks: Track[], shuffle = false) => {
    if (tracks.length === 0) {
      toast.push("В этом плейлисте пока нет треков.", "info");
      return;
    }
    player.playFrom(tracks, 0, shuffle);
  };

  const playPlaylist = async (playlist: Playlist, shuffle = false) => {
    try {
      const tracks = await api.playlist(playlist.id);
      playTracks(tracks, shuffle);
    } catch (error) {
      toast.push(humanizeError(errorMessage(error)), "error");
    }
  };

  if (loading && !library) {
    return <HomeSkeleton />;
  }

  return (
    <div className="scroll-area h-full overflow-y-auto px-8 pb-10 pt-4">
      <motion.div variants={container} initial="hidden" animate="show" className="mx-auto max-w-[1180px]">
        <motion.header variants={item} className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-white/35">
              {greeting()}
              {library?.demo && (
                <span className="flex items-center gap-1 rounded-full border border-amber-300/20 bg-amber-300/10 px-2 py-0.5 text-[9.5px] tracking-[0.12em] text-amber-200/80">
                  <Sparkles className="h-2.5 w-2.5" />
                  демо
                </span>
              )}
            </div>
            <h1 className="mt-1.5 text-[32px] font-bold leading-tight tracking-[-0.035em] text-white">
              {status?.channelTitle
                ? `${greeting()}, ${(status.channelTitle.trim().split(/\s+/)[0] ?? "")}`
                : "Ваша музыка здесь"}
            </h1>
            <p className="mt-1 text-[13px] text-white/45">
              {library?.demo
                ? "Включите демо-треки или подключите YouTube Music в настройках."
                : "Слушайте свою библиотеку без рекламы, в высоком качестве."}
            </p>
          </div>

          {library?.demo && (
            <div className="rounded-full border border-white/[0.08] bg-white/[0.04] px-3.5 py-1.5 text-[11px] text-white/45">
              {liked.length} демо-треков доступно
            </div>
          )}
        </motion.header>

        {featured && (
          <motion.section variants={item} className="relative mt-7 overflow-hidden rounded-[26px] border border-white/[0.08] p-7 shadow-[0_40px_100px_-50px_rgba(0,0,0,1)]">
            <img
              src={featured.cover}
              alt=""
              className="absolute inset-0 h-full w-full scale-110 object-cover opacity-30 blur-[64px]"
              draggable={false}
            />
            <div className="absolute inset-0 bg-gradient-to-r from-[#0a0a10]/88 via-[#0a0a10]/55 to-[#0a0a10]/15" />
            <div className="relative flex flex-wrap items-center gap-6">
              <Cover
                src={featured.cover}
                alt={featured.title}
                className="h-[164px] w-[164px] shadow-[0_30px_60px_-24px_rgba(0,0,0,0.95)]"
                rounded="rounded-2xl"
              />
              <div className="min-w-0 flex-1">
                <div className="text-[10.5px] font-semibold uppercase tracking-[0.2em] text-white/45">
                  Ваш плейлист
                </div>
                <h2 className="mt-2 max-w-[560px] truncate text-[30px] font-bold leading-tight tracking-[-0.03em] text-white">
                  {featured.title}
                </h2>
                <p className="mt-2 line-clamp-2 max-w-[560px] text-[13px] leading-relaxed text-white/50">
                  {featured.description || "Персональная подборка из вашей медиатеки."}
                </p>
                <div className="mt-4 flex items-center gap-2.5">
                  <motion.button
                    type="button"
                    whileHover={{ scale: 1.04, backgroundColor: "#ffffff" }}
                    whileTap={{ scale: 0.96 }}
                    onClick={() => void playPlaylist(featured)}
                    className="flex h-10 items-center gap-2 rounded-full bg-white px-5 text-[13px] font-semibold text-black shadow-[0_14px_34px_-12px_rgba(255,255,255,0.55)]"
                  >
                    <Play className="h-4 w-4 fill-current" />
                    Слушать
                  </motion.button>
                  <motion.button
                    type="button"
                    whileHover={{ scale: 1.04, backgroundColor: "rgba(255,255,255,0.12)" }}
                    whileTap={{ scale: 0.96 }}
                    onClick={() => void playPlaylist(featured, true)}
                    className="flex h-10 items-center gap-2 rounded-full border border-white/15 bg-white/[0.06] px-5 text-[13px] font-medium text-white"
                  >
                    <Shuffle className="h-3.5 w-3.5" />
                    Перемешать
                  </motion.button>
                </div>
              </div>
              <div className="hidden self-end text-right text-[11px] text-white/35 xl:block">
                {pluralTracks(featured.trackCount)}
              </div>
            </div>
          </motion.section>
        )}

        {playlists.length > 0 && (
          <motion.section variants={item} className="mt-9">
            <SectionHeading
              title="Из вашей медиатеки"
              action="Все плейлисты"
              onAction={() => onOpenPlaylist(playlists[0]?.id ?? "")}
            />
            <div className="mt-4 grid grid-cols-2 gap-x-5 gap-y-7 sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
              {playlists.slice(0, 10).map((playlist) => (
                <PlaylistCard
                  key={playlist.id}
                  playlist={playlist}
                  onOpen={() => onOpenPlaylist(playlist.id)}
                  onPlay={() => void playPlaylist(playlist)}
                />
              ))}
            </div>
          </motion.section>
        )}

        {liked.length > 0 && (
          <motion.section variants={item} className="mt-10">
            <SectionHeading
              title="Любимые треки"
              action="Открыть все"
              onAction={() => player.playFrom(liked, 0)}
            />
            <div className="mt-3 space-y-0.5">
              {liked.slice(0, 7).map((track, index) => (
                <TrackRow
                  key={track.id}
                  track={track}
                  index={index}
                  active={player.track?.id === track.id}
                  playing={player.isPlaying}
                  onPlay={() => {
                    if (player.track?.id === track.id) player.toggle();
                    else player.playFrom(liked, index);
                  }}
                />
              ))}
            </div>
          </motion.section>
        )}

        {library?.authError && (
          <motion.div
            variants={item}
            className="mt-8 rounded-2xl border border-amber-400/15 bg-amber-400/[0.06] px-5 py-4 text-[12.5px] leading-relaxed text-amber-100/70"
          >
            <div className="font-semibold text-amber-100/90">Библиотека временно недоступна</div>
            <div className="mt-1">{library.authError}</div>
            <div className="mt-1 text-amber-100/50">
              Показана демо-подборка, чтобы вы могли проверить плеер.
            </div>
          </motion.div>
        )}

        {!featured && liked.length === 0 && (
          <motion.div
            variants={item}
            className="mt-10 flex flex-col items-center justify-center rounded-3xl border border-dashed border-white/10 px-8 py-16 text-center"
          >
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-white/[0.05] text-white/40">
              <ArrowRight className="h-6 w-6" />
            </div>
            <div className="mt-4 text-[15px] font-semibold text-white/75">Библиотека пуста</div>
            <p className="mt-1 max-w-sm text-[12.5px] leading-relaxed text-white/40">
              Подключите аккаунт Google в настройках, чтобы увидеть плейлисты и любимые треки.
            </p>
          </motion.div>
        )}
      </motion.div>
    </div>
  );
}

function SectionHeading({
  title,
  action,
  onAction,
}: {
  title: string;
  action?: string;
  onAction?: () => void;
}) {
  return (
    <div className="flex items-end justify-between">
      <h3 className="text-[16px] font-semibold tracking-[-0.01em] text-white/90">{title}</h3>
      {action && (
        <motion.button
          type="button"
          whileHover={{ x: 2, color: "rgba(255,255,255,0.8)" }}
          whileTap={{ scale: 0.97 }}
          onClick={onAction}
          className="text-[11.5px] font-medium text-white/40"
        >
          {action}
        </motion.button>
      )}
    </div>
  );
}

function HomeSkeleton() {
  return (
    <div className="h-full px-8 pt-10">
      <div className="h-3 w-28 animate-pulse rounded-full bg-white/[0.06]" />
      <div className="mt-3 h-9 w-72 animate-pulse rounded-xl bg-white/[0.06]" />
      <div className="mt-8 h-[220px] animate-pulse rounded-[26px] bg-white/[0.045]" />
      <div className="mt-9 grid grid-cols-2 gap-5 sm:grid-cols-3 xl:grid-cols-4">
        {Array.from({ length: 4 }).map((_, index) => (
          <div key={index}>
            <div className="aspect-square animate-pulse rounded-2xl bg-white/[0.05]" />
            <div className="mt-3 h-3 w-32 animate-pulse rounded-full bg-white/[0.05]" />
          </div>
        ))}
      </div>
    </div>
  );
}
