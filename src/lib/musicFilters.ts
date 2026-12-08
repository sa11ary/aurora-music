/**
 * Strict "official audio only" gate shared by Smart Shuffle / «Моя волна».
 * Reject video rips, live versions, lyric videos, slowed/nightcore spam,
 * karaoke-style remakes, 1-hour loops and anything outside 60…420 seconds.
 */

export const MIN_AUDIO_DURATION_SEC = 60;
export const MAX_AUDIO_DURATION_SEC = 420;

const BLOCKED_TITLE_PARTS = [
  "official video",
  "official music video",
  "music video",
  "musicvideo",
  "video clip",
  "videoclip",
  "клип",
  "видеоклип",
  "концерт",
  "concert",
  "lyric",
  "lyrics",
  "текст",
  "slowed",
  "reverb",
  "nightcore",
  "8d",
  "1 hour",
  "1hour",
  "1-hour",
  "1 hour version",
  "one hour",
  "remix",
  // Karaoke / cover junk is not an official audio track either.
  "karaoke",
  "караоке",
  "cover",
  "кавер",
];

const BLOCKED_TITLE_WORDS = [
  "mv",
  "live",
  "concert",
  "remix",
  "slowed",
  "reverb",
  "nightcore",
  "8d",
];

const BLOCKED_TITLE_RES = [
  /\bofficial\s+video\b/i,
  /\bofficial\s+music\s+video\b/i,
  /\bmusic\s+video\b/i,
  /\bmv\b/i,
  /\blive\b/i,
  /\bconcert\b/i,
  /\blyrics?\b/i,
  /\bremix\b/i,
  /\bslowed\b/i,
  /\breverb\b/i,
  /\bnightcore\b/i,
  /\b8d\b/i,
  /\b1\s*hour\b/i,
  /\b1hour\b/i,
  /\b1-hour\b/i,
];

export function isBlockedAudioTitle(artist: string, title: string): boolean {
  const hay = `${artist} ${title}`.toLowerCase();
  if (BLOCKED_TITLE_PARTS.some((part) => hay.includes(part))) return true;
  if (BLOCKED_TITLE_WORDS.some((word) => new RegExp(`(^|[^\\p{L}\\p{N}_])${escapeRegExp(word)}(?![\\p{L}\\p{N}_])`, "iu").test(hay))) return true;
  return BLOCKED_TITLE_RES.some((re) => re.test(hay));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function normalizedArtistName(artist: string): string {
  return artist
    .trim()
    .toLowerCase()
    .replace(/\s*[-–—]\s*(topic|vevo|official.*)$/i, "")
    .replace(/\s+/g, " ");
}

/** Greedy Fisher-Yates-friendly pass: one artist at most once per six tracks. */
export function enforceArtistGapSix<T extends { artist?: string }>(source: T[], prior: string[] = []): T[] {
  const remaining = source.slice();
  const out: T[] = [];
  let recent = prior.slice(-5).map((artist) => normalizedArtistName(artist)).filter(Boolean);
  while (remaining.length > 0) {
    const pickedIndex = remaining.findIndex((track) => {
      const artist = normalizedArtistName(track.artist ?? "");
      return !artist || !recent.includes(artist);
    });
    if (pickedIndex < 0) {
      // Cannot satisfy the hard cap; drop conflicts instead of emitting repeats.
      break;
    }
    const [picked] = remaining.splice(pickedIndex, 1);
    const artist = normalizedArtistName(picked.artist ?? "");
    out.push(picked);
    recent = [...recent, artist].slice(-5);
  }
  return out;
}

export function isAllowedAudioTrack(track: { artist?: string; title?: string; duration?: number }): boolean {
  const artist = (track.artist ?? "").trim();
  const title = (track.title ?? "").trim();
  if (!artist || !title) return false;
  if (isBlockedAudioTitle(artist, title)) return false;
  const duration = Number(track.duration ?? 0);
  if (!Number.isFinite(duration)) return false;
  if (duration < MIN_AUDIO_DURATION_SEC || duration > MAX_AUDIO_DURATION_SEC) return false;
  return true;
}
