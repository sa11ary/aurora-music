import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { listen } from "@tauri-apps/api/event";
import { api, errorMessage } from "../lib/api";
import { useToast } from "./ToastContext";
import type { AuthStatus, Library, Platform, Playlist } from "../types";

interface LibraryContextValue {
  status: AuthStatus | null;
  library: Library | null;
  platform: Platform;
  setPlatform: (platform: Platform) => void;
  spotifyLibrary: Playlist[];
  refreshSpotify: () => Promise<void>;
  loading: boolean;
  error: string | null;
  refresh: (silent?: boolean) => Promise<void>;
  setStatus: (status: AuthStatus) => void;
  settingsOpen: boolean;
  setSettingsOpen: (open: boolean) => void;
}

const LibraryContext = createContext<LibraryContextValue | null>(null);

export function LibraryProvider({ children }: { children: ReactNode }) {
  const toast = useToast();
  const toastRef = useRef(toast.push);
  toastRef.current = toast.push;

  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [library, setLibrary] = useState<Library | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpenState] = useState(false);
  const [platform, setPlatformState] = useState<Platform>("youtube");
  const [spotifyLibrary, setSpotifyLibrary] = useState<Playlist[]>([]);
  const warnedRef = useRef(false);

  const setSettingsOpen = useCallback((open: boolean) => {
    setSettingsOpenState(open);
    if (open) localStorage.setItem("aurora.onboarded", "1");
  }, []);

  const refresh = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const nextStatus = await api.status();
      const nextLibrary = await api.library();
      setStatus(nextStatus);
      setLibrary(nextLibrary);

      if (!nextStatus.ytDlpFound && !warnedRef.current) {
        warnedRef.current = true;
        toastRef.current(
          "yt-dlp не найден — воспроизведение недоступно. Установите yt-dlp или укажите путь в настройках.",
          "error",
        );
      }

      if (!nextStatus.authenticated && !localStorage.getItem("aurora.onboarded")) {
        setSettingsOpenState(true);
        localStorage.setItem("aurora.onboarded", "1");
      }
    } catch (cause) {
      const message = errorMessage(cause);
      setError(message);
      toastRef.current(message, "error");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Background revalidation of cached library.
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    void listen<Library>("library-updated", (event) => {
      if (active) setLibrary(event.payload);
    }).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  const refreshSpotify = useCallback(async () => {
    try { setSpotifyLibrary(await api.spotifyLibrary()); } catch { /* keep cached */ }
  }, []);

  const setPlatform = useCallback((next: Platform) => {
    setPlatformState(next);
    if (next === "spotify") void refreshSpotify();
  }, [refreshSpotify]);

  const value = useMemo<LibraryContextValue>(
    () => ({
      status,
      library,
      loading,
      error,
      refresh,
      setStatus,
      settingsOpen,
      setSettingsOpen,
      platform,
      setPlatform,
      spotifyLibrary,
      refreshSpotify,
    }),
    [status, library, loading, error, refresh, settingsOpen, setSettingsOpen, platform, setPlatform, spotifyLibrary, refreshSpotify],
  );

  return <LibraryContext.Provider value={value}>{children}</LibraryContext.Provider>;
}

export function useLibrary(): LibraryContextValue {
  const context = useContext(LibraryContext);
  if (!context) {
    throw new Error("useLibrary должен использоваться внутри LibraryProvider");
  }
  return context;
}
