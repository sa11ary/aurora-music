import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, errorMessage, humanizeError } from "../lib/api";
import { useLibrary } from "../state/LibraryContext";
import { useToast } from "../state/ToastContext";
import { CollectionView } from "./CollectionView";
import type { Track } from "../types";

interface PlaylistProgress {
  playlist_id: string;
  loaded: number;
  total: number | null;
}

interface PlaylistPageEvent extends PlaylistProgress {
  tracks: Track[];
}

function appendTracks(prev: Track[], incoming: Track[]): Track[] {
  if (incoming.length === 0) return prev;
  const seen = new Set(prev.map((t) => t.id));
  const out = [...prev];
  for (const track of incoming) {
    if (!seen.has(track.id)) {
      seen.add(track.id);
      out.push(track);
    }
  }
  return out;
}

export function PlaylistView({ playlistId }: { playlistId: string }) {
  const { library, loading: libraryLoading, platform, spotifyLibrary } = useLibrary();
  const toast = useToast();
  const [tracks, setTracks] = useState<Track[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ loaded: number; total: number | null } | null>(null);
  const [spDcSet, setSpDcSet] = useState(true);
  const requestToken = useRef(0);

  const playlist = (platform === "spotify" ? spotifyLibrary : (library?.playlists ?? [])).find((item) => item.id === playlistId);

  const load = useCallback(async () => {
    const token = ++requestToken.current;
    setLoading(true);
    setError(null);
    setProgress(null);
    setTracks([]);
    try {
      const result = platform === "spotify" ? await api.spotifyPlaylist(playlistId) : await api.playlist(playlistId);
      if (token !== requestToken.current) return;
      setTracks(result);
    } catch (cause) {
      if (token !== requestToken.current) return;
      const message = humanizeError(errorMessage(cause));
      setError(message);
      setTracks([]);
      toast.push(message, "error");
    } finally {
      if (token === requestToken.current) {
        setLoading(false);
        setProgress(null);
      }
    }
  }, [playlistId, toast, platform]);

  useEffect(() => {
    if (libraryLoading && !library) return;
    void load();
    return () => {
      requestToken.current += 1;
    };
  }, [load, libraryLoading, library]);

  useEffect(() => { if (platform === "spotify") void api.spotifyStatus().then((s) => setSpDcSet(Boolean((s as { spDcSet?: boolean }).spDcSet))).catch(() => undefined); }, [platform, tracks.length]);

  // Progress while the backend paginates the full playlist (50 tracks per page).
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    void listen<PlaylistProgress>("playlist-progress", (event) => {
      if (!active) return;
      if (event.payload.playlist_id !== playlistId) return;
      setProgress({ loaded: event.payload.loaded, total: event.payload.total ?? null });
    }).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, [playlistId]);

  // Progressive rendering: render the first page instantly, append background pages,
  // and replace with the authoritative full list (incl. durations) when it arrives.
  useEffect(() => {
    let active = true;
    let unlistenPage: (() => void) | undefined;
    let unlistenUpdate: (() => void) | undefined;
    void listen<PlaylistPageEvent>("playlist-page", (event) => {
      if (!active) return;
      if (event.payload.playlist_id !== playlistId) return;
      // First page arrives before the rest — render immediately.
      setLoading(false);
      if (event.payload.tracks.length > 0) {
        setTracks((prev) => appendTracks(prev, event.payload.tracks));
      }
    }).then((fn) => {
      if (active) unlistenPage = fn;
      else fn();
    });
    void listen<PlaylistPageEvent>("playlist-updated", (event) => {
      if (!active) return;
      if (event.payload.playlist_id !== playlistId) return;
      setLoading(false);
      setTracks(event.payload.tracks);
    }).then((fn) => {
      if (active) unlistenUpdate = fn;
      else fn();
    });
    return () => {
      active = false;
      unlistenPage?.();
      unlistenUpdate?.();
    };
  }, [playlistId]);

  const isUserYtPlaylist = platform === "youtube" && playlistId !== "LL" && !playlistId.startsWith("spotify");

  const onRemoveTrack = useCallback(async (track: Track) => {
    const itemId = track.playlistItemId;
    if (!itemId) return;
    setTracks((prev) => prev.filter((t) => t.playlistItemId !== itemId));
    try {
      await api.removeFromPlaylist(playlistId, itemId);
    } catch (e) {
      toast.push(typeof e === "string" ? e : "Не удалось удалить", "error");
      void load();
    }
  }, [playlistId, toast, load]);

  return (
    <CollectionView
      kind="Плейлист"
      title={playlist?.title ?? "Плейлист"}
      description={playlist?.description}
      cover={playlist?.cover ?? tracks[0]?.cover}
      tracks={tracks}
      loading={loading}
      error={error}
      progress={progress}
      removable={isUserYtPlaylist}
      onRemove={onRemoveTrack}
      notice={platform === "spotify" && !loading && tracks.length === 100 && !spDcSet ? (
        <div className="mb-3 rounded-xl border border-amber-400/20 bg-amber-400/[0.07] px-3.5 py-3 text-[11.5px] leading-relaxed text-amber-100/75">
          Загружены первые 100 треков. Чтобы загружать плейлисты на 1000+ треков, добавьте cookie `sp_dc` в настройках.
        </div>
      ) : undefined}
      onRetry={() => { if (platform === "spotify") void api.spotifyRefreshPlaylist(playlistId); void load(); }}
    />
  );
}
