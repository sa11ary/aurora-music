export interface Track {
  id: string;
  title: string;
  artist: string;
  album: string;
  cover: string;
  duration: number;
  /** YouTube playlistItem id (`item.id`), required to delete from a playlist. */
  playlistItemId?: string | null;
  /** «Умное перемешивание» temporary recommended insertion (not saved to source playlist). */
  smartInserted?: boolean;
  /** All artists (incl. feats) from Deezer / Apple iTunes metadata, when known. */
  artists?: string[];
}

export interface Playlist {
  id: string;
  title: string;
  description: string;
  cover: string;
  trackCount: number;
}

export interface Library {
  demo: boolean;
  playlists: Playlist[];
  liked: Track[];
  channelTitle: string | null;
  authError: string | null;
}

export interface AuthStatus {
  authenticated: boolean;
  /** Old Google token only has read scope; needs one-time re-consent for `youtube`. */
  needsWritePermission: boolean;
  hasCredentials: boolean;
  demo: boolean;
  channelTitle: string | null;
  clientId: string | null;
  clientSecretSet: boolean;
  ytDlpFound: boolean;
  cookiesSet: boolean;
  /** `cookies.txt` has a real YouTube session (SID / SAPISID / LOGIN_INFO). */
  youtubeAuthorized: boolean;
  cookiesPath: string | null;
  cacheMb: number;
  version: string;
}

export type RGB = [number, number, number];

export type View =
  | { type: "wave" }
  | { type: "home" }
  | { type: "search" }
  | { type: "liked" }
  | { type: "playlist"; id: string }
  | { type: "releases" }
  | { type: "artist"; name: string }
  | { type: "stats" }
  | { type: "smart" };

export type Platform = "youtube" | "spotify";

export interface SpotifyStatus {
  authenticated: boolean;
  hasCredentials: boolean;
  clientId: string | null;
  profile: unknown;
  redirectUri: string;
  scopes: string;
}

export interface SyncLink {
  id: string;
  spotifyPlaylistId: string;
  spotifyPlaylistName: string;
  youtubePlaylistId: string;
  youtubePlaylistTitle: string;
  enabled: boolean;
  lastCheckedAt: number | null;
  lastSnapshotId: string | null;
  lastSyncedAt: number | null;
  addedCount: number;
}
