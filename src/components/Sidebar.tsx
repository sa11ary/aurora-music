import { motion } from "framer-motion";
import { Disc3 } from "lucide-react";
import { useEffect, useState } from "react";
import {
  BarChart3,
  Heart,
  Home,
  Library,
  Plus,
  Search,
  Settings2,
  Sparkles,
  UserRound,
} from "lucide-react";
import clsx from "clsx";
import { Cover } from "./Cover";
import { PlatformSwitcher } from "./PlatformSwitcher";
import { WaveIcon } from "./WaveIcon";
import { CreatePlaylistModal } from "./CreatePlaylistModal";
import { useLibrary } from "../state/LibraryContext";
import { initials } from "../lib/format";
import type { Playlist, View } from "../types";

interface SidebarProps {
  playlists: Playlist[];
  view: View;
  onNavigate: (view: View) => void;
  onOpenSettings: () => void;
  channelTitle: string | null;
  demo: boolean;
}

const NAV = [
  { id: "wave", label: "Моя волна", icon: WaveIcon },
  { id: "home", label: "Главная", icon: Home },
  { id: "search", label: "Поиск", icon: Search },
  { id: "liked", label: "Мне нравится", icon: Heart },
  { id: "releases", label: "Новые релизы", icon: Disc3 },
  { id: "stats", label: "Итоги месяца", icon: BarChart3 },
] as const;

export function Sidebar({
  playlists,
  view,
  onNavigate,
  onOpenSettings,
  channelTitle,
  demo,
}: SidebarProps) {
  const { platform, setPlatform, spotifyLibrary } = useLibrary();
  const [creating, setCreating] = useState(false);
  const [playlistCounts, setPlaylistCounts] = useState<Record<string, { count: number; hiddenCount: number }>>({});
  const shownPlaylists = platform === "spotify" ? spotifyLibrary : playlists;

  useEffect(() => {
    const onCount = (event: Event) => {
      const detail = (event as CustomEvent<{ playlistId: string; count: number; hiddenCount: number }>).detail;
      if (!detail?.playlistId) return;
      setPlaylistCounts((prev) => ({ ...prev, [detail.playlistId]: { count: detail.count, hiddenCount: detail.hiddenCount } }));
    };
    window.addEventListener("aurora:playlist-count", onCount);
    return () => window.removeEventListener("aurora:playlist-count", onCount);
  }, []);

  return (
    <aside className="liquid-glass-soft flex h-full w-[248px] shrink-0 flex-col rounded-[22px] px-3 pb-3 pt-1">
      <PlatformSwitcher platform={platform} onChange={setPlatform} />
      <button type="button" onClick={() => window.dispatchEvent(new Event("aurora:open-spotlight"))} className="liquid-glass-inner mt-2 flex w-full items-center gap-3 rounded-xl px-3 py-[9px] text-left text-[12.5px] font-medium text-white/55 transition-colors hover:text-white/85"><Search className="h-[16px] w-[16px] text-white/45" /><span>Поиск</span><span className="ml-auto rounded border border-white/10 px-1.5 py-0.5 text-[9px] text-white/35">Ctrl K</span></button>
      <nav className="mt-2 space-y-0.5">
        {NAV.map((item) => {
          const active = view.type === item.id;
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onNavigate({ type: item.id } as View)}
              className={clsx(
                "group relative flex w-full items-center gap-3 rounded-xl px-3 py-[9px] text-left text-[13px] font-medium transition-colors",
                active ? "text-white" : "text-white/55 hover:text-white/85",
              )}
            >
              {active && (
                <motion.span
                  layoutId="nav-active"
                  transition={{ type: "spring", stiffness: 480, damping: 40 }}
                  className="absolute inset-0 rounded-xl border border-white/[0.07] bg-white/[0.075] shadow-[0_8px_24px_-18px_rgba(0,0,0,0.9)]"
                />
              )}
              <Icon
                className={clsx(
                  "relative h-[17px] w-[17px] transition-colors",
                  active ? "text-[#ff6f8d]" : "text-white/45 group-hover:text-white/70",
                )}
                strokeWidth={2}
              />
              <span className="relative">{item.label}</span>
              {item.id === "liked" && (
                <span className="relative ml-auto text-[10px] text-white/25">LL</span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Smart playlists */}
      <div className="mt-4 px-3 pb-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-white/30">Умные плейлисты</div>
      <button type="button" onClick={() => { onNavigate({ type: "smart" }); }} className="flex w-full items-center gap-2 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2 py-[6px] text-[12px] font-medium text-white/70 transition-colors hover:bg-white/[0.07] hover:text-white"><Sparkles className="h-3.5 w-3.5 text-[#ff8fa6]" />Авто-плейлисты</button>
      <button type="button" onClick={() => { onNavigate({ type: "smart" }); window.dispatchEvent(new Event("aurora:create-smart")); }} className="mt-1 flex w-full items-center gap-2 rounded-lg px-2 py-[6px] text-[12px] font-medium text-white/55 transition-colors hover:bg-white/[0.05] hover:text-white"><Plus className="h-3.5 w-3.5" />Создать умный плейлист</button>

      <div className="mt-5 flex items-center justify-between px-3">
        <div className="flex items-center gap-2 text-[10.5px] font-semibold uppercase tracking-[0.16em] text-white/30">
          <Library className="h-3.5 w-3.5" />
          Медиатека
        </div>
        <span className="text-[10px] tabular-nums text-white/25">{shownPlaylists.length}</span>
      </div>

      {platform === "youtube" && (
        <button type="button" onClick={() => setCreating(true)} className="mt-2 flex w-full items-center gap-2 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2 py-[6px] text-[12px] font-medium text-white/70 transition-colors hover:bg-white/[0.07] hover:text-white">
          <Plus className="h-3.5 w-3.5" /> Создать плейлист
        </button>
      )}

      <div className="scroll-area mt-2 flex-1 space-y-0.5 overflow-y-auto pr-0.5">
        {shownPlaylists.length === 0 && (
          <div className="px-3 py-4 text-[12px] leading-relaxed text-white/30">
            Плейлисты появятся после входа в аккаунт.
          </div>
        )}
        {shownPlaylists.map((playlist) => {
          const active = view.type === "playlist" && view.id === playlist.id;
          const knownCount = playlistCounts[playlist.id];
          const count = knownCount?.count ?? playlist.trackCount;
          const hiddenCount = knownCount?.hiddenCount ?? 0;
          return (
            <button
              key={playlist.id}
              type="button"
              onClick={() => onNavigate({ type: "playlist", id: playlist.id })}
              className={clsx(
                "group flex w-full items-center gap-2.5 rounded-lg px-2 py-[6px] text-left transition-colors",
                active ? "bg-white/[0.08]" : "hover:bg-white/[0.05]",
              )}
            >
              <Cover
                src={playlist.cover}
                alt={playlist.title}
                className="h-[34px] w-[34px]"
                rounded="rounded-[6px]"
                iconClassName="h-4 w-4"
              />
              <div className="min-w-0 flex-1">
                <div
                  className={clsx(
                    "truncate text-[12.5px] font-medium leading-tight",
                    active ? "text-white" : "text-white/72 group-hover:text-white/92",
                  )}
                >
                  {playlist.title}
                </div>
                <div
                  className="mt-0.5 truncate text-[10.5px] text-white/32"
                  title={hiddenCount > 0 ? `${hiddenCount} скрытых / недоступных элементов · доступно ${count}` : `${count} доступных треков`}
                >
                  {count > 0 ? `${count} треков` : "Плейлист"}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      <div className="mt-3 rounded-2xl border border-white/[0.07] bg-white/[0.035] p-2.5">
        <div className="flex items-center gap-2.5">
          <div className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[#ff5c7a] to-[#8b3dff] text-[11px] font-bold text-white">
            {channelTitle ? initials(channelTitle) : <UserRound className="h-4 w-4" />}
            {demo && (
              <span className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-[#141419] bg-amber-400" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[12px] font-medium text-white/85">
              {channelTitle || "Гостевой режим"}
            </div>
            <div className="flex items-center gap-1 truncate text-[10.5px] text-white/35">
              {demo ? (
                <>
                  <Sparkles className="h-2.5 w-2.5" />
                  Демо-библиотека
                </>
              ) : (
                "YouTube Music"
              )}
            </div>
          </div>
          <motion.button
            type="button"
            aria-label="Настройки"
            whileHover={{ rotate: 24, backgroundColor: "rgba(255,255,255,0.1)" }}
            whileTap={{ scale: 0.9 }}
            onClick={onOpenSettings}
            className="flex h-7 w-7 items-center justify-center rounded-lg text-white/45 transition-colors hover:text-white"
          >
            <Settings2 className="h-3.5 w-3.5" />
          </motion.button>
        </div>
      </div>
      {creating && <CreatePlaylistModal onClose={() => setCreating(false)} />}
    </aside>
  );
}
