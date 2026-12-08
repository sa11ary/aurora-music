/**
 * «Умное перемешивание» (Smart Shuffle) — рекомендации вплетаются в очередь
 * ровно по схеме Spotify: 3 трека плейлиста → 1 рекомендация → 3 → 1 …
 *
 * Модуль намеренно не зависит от React: пять случайных треков плейлиста
 * (Fisher–Yates) задают Related / Radio seeds; рекомендации фильтруются
 * (official audio only) и вплетаются строго по шаблону 3 к 1.
 */

import { api } from "./api";
import { parseTrackArtists } from "./artists";
import { isAllowedAudioTrack, isBlockedAudioTitle } from "./musicFilters";
import type { ShuffleMode, Track } from "../types";

export type { ShuffleMode };

/** Рекомендации внедряются блоками: первые ~35 треков очереди. */
export const SMART_WINDOW = 35;
/** Smart Shuffle uses exactly five random playlist tracks as Related/Radio seeds. */
export const SMART_SEED_MIN = 5;
export const SMART_SEED_MAX = 5;
/** Таймаут одного запроса рекомендаций. */
const REC_TIMEOUT_MS = 12000;

export function smartArtistKey(artist: string): string {
  return artist
    .trim()
    .toLowerCase()
    .replace(/\s*[-–—]\s*(topic|vevo|official.*)$/i, "")
    .replace(/\s+/g, " ");
}

export function smartTrackKey(track: { artist: string; title: string }): string {
  return `${track.artist}::${track.title}`.toLowerCase().trim();
}

/** Все исполнители трека (feat. из поля artist и из title) в виде ключей. */
export function smartArtistKeys(track: { artist: string; title?: string }): string[] {
  const parsed = parseTrackArtists(track.artist, track.title ?? "");
  const names = parsed.length > 0 ? parsed : [track.artist];
  return names.map(smartArtistKey).filter(Boolean);
}

export function isSmartJunk(track: { artist: string; title: string }): boolean {
  return isBlockedAudioTitle(track.artist, track.title);
}

function sharesArtist(a: { artist: string; title?: string }, keys: string[]): boolean {
  if (keys.length === 0) return false;
  const own = smartArtistKeys(a);
  return own.some((key) => keys.includes(key));
}

function isDisliked(
  track: { artist: string; title: string },
  dislikedTracks: Set<string>,
  dislikedArtists: Set<string>,
): boolean {
  if (dislikedTracks.has(smartTrackKey(track))) return true;
  return smartArtistKeys(track).some((key) => dislikedArtists.has(key));
}

export interface SmartTaste {
  /** `artist::title` → вес прослушивания (лайки и дослушивания > 70 % выше). */
  trackScore: Map<string, number>;
  likedArtists: Set<string>;
  dislikedTracks: Set<string>;
  dislikedArtists: Set<string>;
  /** Keys (`artist::title`) already heard in Aurora or wave history; soft-lower priority, not exclusion. */
  playedTrackKeys?: Set<string>;
}

/**
 * Fisher–Yates shuffle with `Math.random()`, returning a new array.
 * No restoration of an older order and no deterministic taste pre-sort.
 */
export function fisherYatesShuffle<T>(source: T[]): T[] {
  const result = source.slice();
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/**
 * Вкусовой профиль из локальных данных (без новых сетевых источников):
 * `listening_events.json` + `wave_profile` (лайки / дизлайки).
 */
export async function loadSmartTaste(): Promise<SmartTaste> {
  const trackScore = new Map<string, number>();
  const likedArtists = new Set<string>();
  const dislikedTracks = new Set<string>();
  const dislikedArtists = new Set<string>();
  const playedTrackKeys = new Set<string>();

  try {
    const events = await api.listeningEvents();
    const now = Date.now() / 1000;
    for (const e of events) {
      if (!e?.artist || !e?.title) continue;
      const key = smartTrackKey(e);
      playedTrackKeys.add(key); // lower priority for anything heard in earlier sessions
      const kind = e.kind ?? "";
      let weight = kind === "completed" || kind === "like" || kind === "listening" ? 1.2 : kind === "skipped" ? -1 : 0.3;
      // Свежесть: последние две недели весят больше.
      if ((e.at ?? 0) > 0 && now - (e.at ?? 0) < 14 * 86_400) weight += 0.3;
      trackScore.set(key, (trackScore.get(key) ?? 0) + weight);
    }
  } catch {
    /* офлайн — работаем только с лайками */
  }

  try {
    const profile = await api.waveProfile();
    for (const t of profile.likedTracks ?? []) {
      if (!t?.artist || !t?.title) continue;
      const key = smartTrackKey(t);
      trackScore.set(key, (trackScore.get(key) ?? 0) + 1.5);
      for (const name of parseTrackArtists(t.artist, t.title)) likedArtists.add(smartArtistKey(name));
    }
    for (const a of profile.likedArtists ?? []) {
      if (a) likedArtists.add(smartArtistKey(a));
    }
    for (const t of profile.dislikedTracks ?? []) {
      if (t?.artist && t?.title) dislikedTracks.add(smartTrackKey(t));
    }
    for (const t of profile.recentlyPlayed ?? []) {
      if (t?.artist && t?.title) playedTrackKeys.add(smartTrackKey(t));
    }
    for (const a of profile.dislikedArtists ?? []) {
      if (a) dislikedArtists.add(smartArtistKey(a));
    }
  } catch {
    /* профиль недоступен — рекомендации всё равно соберём по артистам плейлиста */
  }

  return { trackScore, likedArtists, dislikedTracks, dislikedArtists, playedTrackKeys };
}

/** Fresh Fisher–Yates shuffle for every Smart Shuffle activation; no restored order. */
export function weightedShuffle(source: Track[], _score: Map<string, number>): Track[] {
  return fisherYatesShuffle(source);
}

/** Five randomly sampled playlist tracks (Fisher–Yates); never the first N. */
export function pickSmartSeedTracks(playlist: Track[], _taste?: SmartTaste, limit = SMART_SEED_MAX): Track[] {
  const usable = playlist.filter((track) => track?.id && track.artist?.trim() && track.title?.trim());
  const shuffled = fisherYatesShuffle(usable);
  return shuffled.slice(0, Math.max(0, Math.min(limit, shuffled.length)));
}

/** Перемешивает кандидатов так, чтобы подряд не шли два одинаковых автора. */
export function interleaveDistinctArtists(source: Track[]): Track[] {
  const pool = source.map((track) => ({ track, keys: smartArtistKeys(track) }));
  const out: Track[] = [];
  while (pool.length > 0) {
    const prev = out.length > 0 ? smartArtistKeys(out[out.length - 1]) : [];
    let index = pool.findIndex((entry) => !entry.keys.some((key) => prev.includes(key)));
    if (index < 0) index = 0;
    out.push(pool.splice(index, 1)[0].track);
  }
  return out;
}

function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("smart-recs-timeout")), ms);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Запрашивает похожие аудио-треки (Related / Radio, в т.ч. YouTube Music)
 * для пяти случайных seed-треков. Один медленный апстрим не блокирует остальные.
 */
export async function fetchSmartRecommendations(opts: {
  playlist: Track[];
  /** Five random playlist tracks; each one requests Related / Radio. */
  seeds: Track[];
  taste: SmartTaste;
  extraExcludedKeys?: Iterable<string>;
  perSeed?: number;
}): Promise<Track[]> {
  const { playlist, seeds, taste } = opts;
  const perSeed = Math.max(2, Math.min(3, opts.perSeed ?? 3));
  const playlistKeys = new Set(playlist.map(smartTrackKey));
  const playlistIds = new Set(playlist.map((track) => track.id));
  const excludedKeys = new Set<string>(playlistKeys);
  for (const key of opts.extraExcludedKeys ?? []) excludedKeys.add(key);

  const results = await Promise.allSettled(
    seeds.map((seed) =>
      withDeadline(
        api.waveGenerate(
          { character: "Всё подряд", mood: "", activity: "", language: "Все" },
          {
            kind: "track",
            artist: seed.artist,
            title: seed.title,
            trackId: seed.id.startsWith("spotify::") ? "" : seed.id,
          },
          perSeed,
          [...excludedKeys],
        ),
        REC_TIMEOUT_MS,
      ),
    ),
  );

  const seen = new Set<string>();
  const candidates: Track[] = [];
  for (const result of results) {
    if (result.status !== "fulfilled") continue;
    for (const track of Array.isArray(result.value) ? result.value : []) {
      if (!track?.id || !track.artist || !track.title) continue;
      if (playlistIds.has(track.id)) continue;
      if (!isAllowedAudioTrack(track)) continue;
      if (isSmartJunk(track)) continue;
      if (isDisliked(track, taste.dislikedTracks, taste.dislikedArtists)) continue;
      const key = smartTrackKey(track);
      if (playlistKeys.has(key) || excludedKeys.has(key) || seen.has(key)) continue;
      seen.add(key);
      candidates.push(track);
    }
  }

  // Fisher–Yates random pool + stable random partition: never heard before first,
  // but previously played tracks are only down-weighted, never silently dropped.
  const shuffled = fisherYatesShuffle(candidates);
  const played = taste.playedTrackKeys ?? new Set<string>();
  const fresh = shuffled.filter((track) => !played.has(smartTrackKey(track)));
  const replayed = shuffled.filter((track) => played.has(smartTrackKey(track)));
  return interleaveDistinctArtists([...fresh, ...replayed]);
}

/**
 * Собирает очередь по схеме 3:1, начиная с текущего трека.
 *
 * - `orderedSource` — треки плейлиста (уже перемешаны с учётом вкуса).
 * - `current` — играющий сейчас трек; он всегда остаётся первым, поэтому
 *   пересборка очереди никогда не прерывает воспроизведение.
 * - `recs` — рекомендации; лишние (если плейлист короткий) отбрасываются,
 *   чтобы никогда не было двух умных треков подряд.
 */
/** Rebuild an unplayed tail while honoring the pattern already scheduled in `head`. */
export function scheduleSmartTail(
  orderedSource: Track[],
  recs: Track[],
  playlistSinceLastSmart = 0,
  _before: Track | null = null,
): Track[] {
  const ordered = orderedSource.filter((track) => !track.isSmartShuffle);
  const smart = fisherYatesShuffle(
    recs
      .filter((track) =>
        track?.id &&
        track.artist &&
        track.title &&
        isAllowedAudioTrack(track) &&
        !isSmartJunk(track),
      )
      .map((track): Track => ({
        ...track,
        isSmartShuffle: true,
        source: "smart_shuffle",
      })),
  );
  const out: Track[] = [];
  let cursor = 0;
  let playlistCount = Math.max(0, Math.min(3, playlistSinceLastSmart));

  while (cursor < ordered.length) {
    out.push(ordered[cursor]);
    cursor += 1;
    playlistCount += 1;
    if (playlistCount >= 3 && smart.length > 0) {
      out.push(smart.shift()!);
      playlistCount = 0;
    }
  }
  return out;
}

export function buildSmartQueue(
  orderedSource: Track[],
  current: Track | null,
  recs: Track[],
  _before: Track | null = null,
): Track[] {
  const ordered = orderedSource.filter((track) => track && !track.isSmartShuffle);
  if (ordered.length === 0) return [];

  // Put `current` first without reordering any other already-Fisher-Yates tracks.
  if (current) {
    const index = ordered.findIndex((track) => track.id === current.id);
    if (index > 0) ordered.unshift(...ordered.splice(index, 1));
    else if (index < 0) ordered.unshift(current);
  }

  const playlistKeys = new Set(orderedSource.map(smartTrackKey));
  if (current) playlistKeys.add(smartTrackKey(current));
  const seen = new Set<string>();
  const smart: Track[] = [];
  for (const track of recs) {
    if (!track?.id || !track.artist || !track.title) continue;
    if (!isAllowedAudioTrack(track)) continue;
    if (isSmartJunk(track)) continue;
    const key = smartTrackKey(track);
    if (playlistKeys.has(key) || seen.has(key)) continue;
    seen.add(key);
    smart.push({
      ...track,
      isSmartShuffle: true,
      source: "smart_shuffle",
    });
  }

  const out: Track[] = [];
  let playlistSinceRec = 0;
  let cursor = 0;
  while (cursor < ordered.length) {
    out.push(ordered[cursor]);
    cursor += 1;
    playlistSinceRec += 1;

    // Strict Spotify template: 3 playlist tracks -> 1 recommendation -> 3 -> 1.
    // Never insert two smart picks together, never drop/reorder playlist tracks,
    // and stop inserting recommendations when the rec pool is exhausted.
    if (playlistSinceRec >= 3 && smart.length > 0) {
      out.push(smart.shift()!);
      playlistSinceRec = 0;
    }
  }

  return out;
}
