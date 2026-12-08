export const WAVE_PLAYED_IDS_KEY = "wavePlayedIds";
export const WAVE_PLAYED_IDS_MAX = 300;

type WavePlayedTrack = { id?: string; artist?: string; title?: string };

function trackId(track: WavePlayedTrack | string): string {
  if (typeof track === "string") return track.trim();
  return (track.id ?? "").trim();
}

export function readWavePlayedIds(): string[] {
  try {
    const raw = localStorage.getItem(WAVE_PLAYED_IDS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    const ids = parsed.filter((value): value is string => typeof value === "string" && value.trim().length > 0).map((value) => value.trim());
    return ids.slice(-WAVE_PLAYED_IDS_MAX);
  } catch {
    return [];
  }
}

export function rememberWavePlayed(track: WavePlayedTrack | string): void {
  const id = trackId(track);
  if (!id) return;
  try {
    const ids = readWavePlayedIds().filter((value) => value !== id);
    ids.push(id);
    localStorage.setItem(WAVE_PLAYED_IDS_KEY, JSON.stringify(ids.slice(-WAVE_PLAYED_IDS_MAX)));
  } catch {
    /* storage unavailable / quota — in-memory exclusion still has current queue */
  }
}

/** Values accepted by `wave_generate(exclude)`: ids + artist::title + spotify ids. */
export function wavePlayedExclusions(): string[] {
  const ids = readWavePlayedIds();
  const keys = new Set<string>(ids);
  for (const id of ids) {
    if (id.startsWith("spotify::")) {
      const rest = id.slice("spotify::".length);
      const split = rest.indexOf("::");
      if (split >= 0) keys.add(`${rest.slice(0, split)}::${rest.slice(split + 2)}`.toLowerCase().trim());
    }
  }
  return [...keys];
}

export function filterWavePlayed<T extends { id?: string }>(tracks: T[]): T[] {
  const played = new Set(readWavePlayedIds());
  if (played.size === 0) return tracks;
  return tracks.filter((track) => !track.id || !played.has(track.id));
}
