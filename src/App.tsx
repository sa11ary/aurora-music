import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { listen } from "@tauri-apps/api/event";
import { ToastProvider } from "./state/ToastContext";
import { LibraryProvider, useLibrary } from "./state/LibraryContext";
import { PlayerProvider, usePlayer } from "./state/PlayerContext";
import { JamProvider } from "./state/JamContext";
import { WaveProvider } from "./state/WaveContext";
import { GlobalErrorBoundary } from "./components/GlobalErrorBoundary";
import { MyWaveView } from "./components/MyWaveView";
import { Spotlight } from "./components/Spotlight";
import { ArtistView } from "./components/ArtistView";
import { StatsView } from "./components/StatsView";
import { SmartPlaylistsView } from "./components/SmartPlaylistsView";
import { JamPanel } from "./components/JamPanel";
import { UpdateBanner } from "./components/UpdateBanner";
import { useToast } from "./state/ToastContext";
import { AmbientBackground } from "./components/AmbientBackground";
import { TitleBar } from "./components/TitleBar";
import { Sidebar } from "./components/Sidebar";
import { Home } from "./components/Home";
import { SearchView } from "./components/SearchView";
import { LikedView } from "./components/LikedView";
import { PlaylistView } from "./components/PlaylistView";
import { NewReleasesView } from "./components/NewReleasesView";
import { PlayerDock } from "./components/PlayerDock";
import { QueuePanel } from "./components/QueuePanel";
import { SetupModal } from "./components/SetupModal";
import { useDocumentHidden } from "./lib/useDocumentHidden";
import type { View } from "./types";

export default function App() {
  return (
    <ToastProvider>
      <LibraryProvider>
        <PlayerProvider>
          <JamProvider>
            <WaveProvider>
              <GlobalErrorBoundary>
                <Shell />
              </GlobalErrorBoundary>
            </WaveProvider>
          </JamProvider>
        </PlayerProvider>
      </LibraryProvider>
    </ToastProvider>
  );
}

function Shell() {
  const player = usePlayer();
  const { library, settingsOpen, setSettingsOpen } = useLibrary();
  const [view, setView] = useState<View>({ type: "home" });
  const [spotlightOpen, setSpotlightOpen] = useState(false);
  const backRef = useRef<View[]>([]);
  const toast = useToast();
  // Pause infinite animations + reduce GPU work when window is hidden/unfocused.
  useDocumentHidden();

  const navigate = useCallback(
    (next: View) => { setView((cur)=>{ backRef.current.push(cur); return next; }); player.setQueueOpen(false); },
    [player],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSpotlightOpen(true); // macOS Spotlight-style quick search
      }
      if ((event.ctrlKey || event.metaKey) && event.key === ",") {
        event.preventDefault();
        setSettingsOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [setSettingsOpen]);

  // cross-component navigation (e.g. context menu → «Моя волна»)
  useEffect(() => {
    const onNav = (e: Event) => { const detail = (e as CustomEvent<View>).detail; if (detail?.type) navigate(detail); };
    window.addEventListener("aurora:navigate", onNav as EventListener);
    const onSpotlight = () => setSpotlightOpen(true); const onBack = () => setView(backRef.current.pop() ?? { type: "home" });
    window.addEventListener("aurora:open-spotlight", onSpotlight); window.addEventListener("aurora:back", onBack);
    const onOpenSettings = () => setSettingsOpen(true);
    window.addEventListener("aurora:open-settings", onOpenSettings);
    return () => { window.removeEventListener("aurora:navigate", onNav as EventListener); window.removeEventListener("aurora:open-spotlight", onSpotlight); window.removeEventListener("aurora:back", onBack); window.removeEventListener("aurora:open-settings", onOpenSettings); };
  }, [navigate, setSettingsOpen]);

  // Liquid Glass toasts: sync results + yt-dlp status.
  useEffect(() => {
    let active = true;
    let unlistenSync: (() => void) | undefined;
    let unlistenYt: (() => void) | undefined;
    void listen<string>("sync-toast", (e) => { if (active) toast.push(e.payload, "success"); }).then((fn) => { if (active) unlistenSync = fn; else fn(); });
    void listen<string>("ytdlp-status", (e) => { if (active) toast.push(e.payload, "info"); }).then((fn) => { if (active) unlistenYt = fn; else fn(); });
    return () => { active = false; unlistenSync?.(); unlistenYt?.(); };
  }, [toast]);

  useEffect(() => {
    const onRecover = () => {
      backRef.current = [];
      setView({ type: "home" });
      setSpotlightOpen(false);
      setSettingsOpen(false);
      player.setQueueOpen(false);
    };
    window.addEventListener("aurora:recover", onRecover);
    return () => window.removeEventListener("aurora:recover", onRecover);
  }, [player, setSettingsOpen]);

  const key =
    view.type === "playlist" ? `playlist-${view.id}` : view.type;

  return (
    <div className="relative flex h-screen w-screen select-none flex-col overflow-hidden bg-transparent text-white">
      <AmbientBackground palette={player.palette} />
      <TitleBar />

      <div className="flex min-h-0 flex-1 gap-2 p-2">
        <Sidebar
          playlists={library?.playlists ?? []}
          view={view}
          onNavigate={navigate}
          onOpenSettings={() => setSettingsOpen(true)}
          channelTitle={library?.channelTitle ?? null}
          demo={library?.demo ?? true}
        />

        <main className="liquid-glass-soft relative min-w-0 flex-1 overflow-hidden rounded-[24px]">
          <div className="absolute inset-x-0 bottom-[106px] top-0">
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={key}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                className="h-full"
              >
                {view.type === "wave" && <MyWaveView />}
                {view.type === "home" && (
                  <Home onOpenPlaylist={(id) => navigate({ type: "playlist", id })} />
                )}
                {view.type === "search" && <SearchView />}
                {view.type === "liked" && <LikedView />}
                {view.type === "playlist" && <PlaylistView playlistId={view.id} />}
                {view.type === "releases" && <NewReleasesView />}
                {view.type === "artist" && <ArtistView name={view.name} />}
                {view.type === "stats" && <StatsView />}
                {view.type === "smart" && <SmartPlaylistsView />}
              </motion.div>
            </AnimatePresence>
          </div>

          <QueuePanel />
          <PlayerDock />
        </main>
      </div>

      {settingsOpen && <SetupModal />}
      {spotlightOpen && <Spotlight onClose={() => setSpotlightOpen(false)} />}
      <JamPanel />
      <UpdateBanner />
    </div>
  );
}
