import { invoke } from "@tauri-apps/api/core";
import type { AuthStatus, Library, Playlist, RGB, SyncLink, Track } from "../types";

export const api = {
  status: () => invoke<AuthStatus>("get_status"),
  saveCredentials: (clientId: string, clientSecret: string) =>
    invoke<AuthStatus>("save_credentials", { clientId, clientSecret }),
  setYoutubeDataApiKey: (apiKey: string) => invoke<AuthStatus>("set_youtube_data_api_key", { apiKey }),
  getYoutubeQuota: () => invoke<YouTubeQuotaStatus>("get_youtube_quota"),
  login: () => invoke<AuthStatus>("oauth_login"),
  logout: () => invoke<AuthStatus>("logout"),
  setCookiesPath: (path: string) => invoke<AuthStatus>("set_cookies_path", { path }),
  youtubeLogin: () => invoke<AuthStatus>("youtube_login"),
  importCookiesText: (content: string) => invoke<AuthStatus>("import_cookies_text", { content }),
  youtubeLogout: () => invoke<AuthStatus>("youtube_logout"),
  library: () => invoke<Library>("get_library"),
  playlist: (playlistId: string) =>
    invoke<Track[]>("get_playlist", { playlistId }),
  search: (query: string) => invoke<Track[]>("search_tracks", { query }),
  resolve: (videoId: string, expectedDurationSec?: number, generation?: number) =>
    invoke<string>("resolve_track", { videoId, expectedDurationSec, generation }),
  palette: (url: string) => invoke<RGB[]>("get_palette", { url }),
  clearCache: () => invoke<number>("clear_audio_cache"),
  invalidateStream: (videoId: string) => invoke<void>("invalidate_stream", { videoId }),
  getVolumeState: () => invoke<{ lastVolume: number; isMuted: boolean }>("get_volume_state"),
  setVolumeState: (lastVolume: number, isMuted: boolean) => invoke<void>("set_volume_state", { lastVolume, isMuted }),
  getCrossfade: () => invoke<{ crossfade: boolean; crossfadeDuration: number }>("get_crossfade"),
  setCrossfade: (crossfade: boolean, crossfadeDuration: number) => invoke<void>("set_crossfade", { crossfade, crossfadeDuration }),
  mediaMetadata: (payload: {
    title: string;
    artist: string;
    album: string;
    cover: string;
    durationMs: number;
  }) => invoke<void>("media_metadata", payload),
  mediaPlayback: (playing: boolean, positionMs: number) =>
    invoke<void>("media_playback", { playing, positionMs }),
  mediaProgress: (positionMs: number) =>
    invoke<void>("media_progress", { positionMs }),
  mediaStop: () => invoke<void>("media_stop"),
  quit: () => invoke<void>("quit_app"),
  createPlaylist: (title: string, description: string | null, privacy: string) => invoke<Playlist>("create_playlist", { title, description, privacy }),
  addToPlaylist: (playlistId: string, videoId: string) => invoke<string | null>("add_to_playlist", { playlistId, videoId }),
  removeFromPlaylist: (playlistId: string, playlistItemId: string) => invoke<void>("remove_from_playlist", { playlistId, playlistItemId }),
  findYoutubeVideoId: (query: string) => invoke<string>("find_youtube_video_id", { query }),
  spotifyStatus: () => invoke<unknown>("spotify_status"),
  spotifyRedirectUri: () => invoke<string>("spotify_redirect_uri"),
  spotifyLogin: (clientId: string, clientSecret: string) => invoke<void>("spotify_login", { clientId, clientSecret }),
  spotifyLogout: () => invoke<void>("spotify_logout"),
  spotifyRefreshPlaylist: (id: string) => invoke<void>("spotify_refresh_playlist", { id }),
  spotifyLibrary: () => invoke<Playlist[]>("spotify_library"),
  spotifyPlaylist: (playlistId: string) => invoke<Track[]>("spotify_playlist", { playlistId }),
  syncList: () => invoke<SyncLink[]>("sync_list"),
  syncUpsert: (link: SyncLink) => invoke<SyncLink[]>("sync_upsert", { link }),
  syncRemove: (id: string) => invoke<SyncLink[]>("sync_remove", { id }),
  syncNow: (id: string) => invoke<number>("sync_now", { id }),
  googleRefreshPermissions: () => invoke<AuthStatus>("google_refresh_permissions"),
  getSupabaseConfig: () => invoke<{ supabaseUrl: string | null; supabaseAnonKey: string | null }>("get_supabase_config"),
  setSupabaseConfig: (supabaseUrl: string | null, supabaseAnonKey: string | null) => invoke<void>("set_supabase_config", { supabaseUrl, supabaseAnonKey }),
  checkUpdate: () => invoke<UpdateInfo>("check_update"),
  getLyrics: (artist: string, title: string) => invoke<{ syncedLyrics?: string | null; plainLyrics?: string | null }>("get_lyrics", { artist, title }),
  installUpdate: (downloadUrl: string) => invoke<void>("install_update", { downloadUrl }),
  openUrl: (url: string) => invoke<void>("open_external", { url }),
  albumForTrack: (artist: string, title: string) => invoke<string>("album_for_track", { artist, title }),
  trackMetadata: (artist: string, title: string) => invoke<TrackMeta>("track_metadata", { artist, title }),
  /** Verified square album artwork for a track ("" when no exact match). */
  trackCover: (artist: string, title: string) => invoke<string>("track_cover", { artist, title }),
  smartPlaylists: () => invoke<Playlist[]>("smart_playlists"),
  smartCreatePlaylist: (rule: { name:string; days:number; minPlays:number; onlyLiked:boolean; artistFilter:string; limit:number; sort:string }) => invoke<Playlist>("smart_create_playlist", { name:rule.name, days:rule.days, min_plays:rule.minPlays, only_liked:rule.onlyLiked, artist_filter:rule.artistFilter, limit:rule.limit, sort:rule.sort }),
  smartPlaylistTracks: (playlistId: string) => invoke<Track[]>("smart_playlist_tracks", { id: playlistId }),
  localPlaylists: () => invoke<Playlist[]>("local_playlists"),
  localCreatePlaylist: (title: string) => invoke<Playlist>("local_create_playlist", { title }),
  localAddToPlaylist: (playlistId: string, track: Track) => invoke<void>("local_add_to_playlist", { playlistId, track }),
  localRemoveFromPlaylist: (playlistId: string, trackId: string) => invoke<void>("local_remove_from_playlist", { playlistId, trackId }),
  localReplaceFromPlaylist: (playlistId: string, trackId: string, replacement: Track) => invoke<void>("local_replace_from_playlist", { playlistId, trackId, replacement }),
  checkTrack: (track: Track) => invoke<boolean>("check_track", { trackId: track.id, artist: track.artist, title: track.title }),
  findReplacement: (track: Track) => invoke<Track>("find_replacement", { trackId: track.id, artist: track.artist, title: track.title }),
  recordListening: (payload: { artist: string; title: string; trackId: string; month: string; seconds: number; wave: boolean; kind?: "listening" | "skipped" | "completed" | "like" | string }) => invoke<void>("record_listening", { kind: "listening", ...payload }),
  listeningStats: (month: string) => invoke<ListeningStats>("listening_stats", { month }),
  listeningEvents: () => invoke<ListeningEvent[]>("listening_events"),
  // «Моя волна» — бесплатный движок рекомендаций (без YouTube API квоты)
  waveGenerate: (filters: WaveFilters, seed: WaveSeed | null, count: number, exclude: string[]) =>
    invoke<Track[]>("wave_generate", { filters, seed, count, exclude }),
  /** Network-free first tracks from `wave_cache.json` + verified cached library. */
  waveLocalSeed: (count: number, exclude: string[], filters: WaveFilters, seed: WaveSeed | null) =>
    invoke<Track[]>("wave_local_seed", { count, exclude, filters, seed }),
  waveRecord: (artist: string, title: string, kind: "like" | "dislike" | "play" | "skip", trackId?: string) =>
    invoke<void>("wave_record", { artist, title, kind, trackId }),
  waveProfile: () => invoke<WaveProfile>("wave_profile"),
  waveReset: () => invoke<void>("wave_reset"),
  waveSetFilters: (filters: WaveFilters) => invoke<void>("wave_set_filters", { filters }),
};

export interface YouTubeQuotaStatus {
  usedToday: number;
  softDailyLimit: number;
  freeDailyLimit: number;
  remainingSoft: number;
  reset: string;
  keySet: boolean;
}

export interface ListeningEvent { at:number; month:string; artist:string; title:string; trackId:string; seconds:number; wave:boolean; kind?:string; }

export interface ListeningStats {
  month: string; totalTracks: number; totalSeconds: number; totalMinutes: number;
  topTrack: { artist: string; title: string; count: number } | null;
  topArtists: { name: string; count: number; wave?: boolean }[];
  vibe: { title: string; text: string; artist?: string; waveCount?: number };
}

export interface WaveFilters { character: string; mood: string; activity: string; language: string; }
export interface WaveSeed { kind: "track" | "artist" | "none"; artist: string; title: string; trackId?: string; }
export interface WaveProfile {
  likedArtists: string[]; likedTracks: { artist: string; title: string }[];
  dislikedArtists: string[]; dislikedTracks: { artist: string; title: string }[];
  recentlyPlayed: { artist: string; title: string; at: number }[];
  artistWeights: Record<string, number>; filters: WaveFilters;
}

export interface UpdateInfo { hasUpdate: boolean; version: string; currentVersion: string; notes: string; downloadUrl: string | null; releaseUrl: string | null; }

/** Full artists + album + square artwork reconstructed from Deezer / Apple iTunes (RU). */
export interface TrackMeta { album: string; artists: string[]; cover: string; }

export function errorMessage(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return String(error ?? "Неизвестная ошибка");
}

export function humanizeError(raw: string): string {
  const text = raw.replace(/^Error:\s*/i, "").trim();
  if (text.startsWith("YTDLP_MISSING:")) {
    return text.replace("YTDLP_MISSING:", "").trim();
  }
  if (text.startsWith("NO_CREDENTIALS:")) {
    return text.replace("NO_CREDENTIALS:", "").trim();
  }
  if (text.startsWith("SESSION_EXPIRED:")) {
    return text.replace("SESSION_EXPIRED:", "").trim();
  }
  if (text.startsWith("NEED_COOKIES:")) {
    return text.replace("NEED_COOKIES:", "").trim();
  }
  if (text.startsWith("LOGIN_CANCELLED:")) {
    return text.replace("LOGIN_CANCELLED:", "").trim();
  }
  if (text.startsWith("LOGIN_TIMEOUT:")) {
    return text.replace("LOGIN_TIMEOUT:", "").trim();
  }
  return text;
}