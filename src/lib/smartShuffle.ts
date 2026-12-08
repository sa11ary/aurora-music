/**
 * «Умное перемешивание» (Smart Shuffle) — рекомендации вплетаются в очередь
 * ровно по схеме Spotify: 3 трека плейлиста → 1 рекомендация → 3 → 1 …
 *
 * Модуль намеренно не зависит от React: он собирает вкусовой профиль из
 * истории прослушиваний / лайков / дизлайков, выбирает 6–8 артистов текущего
 * плейлиста, запрашивает по 2–3 трека их «похожих» исполнителей во «Моей
 * волне» (Deezer related + Apple iTunes) и перемешивает кандидатов так, чтобы
 * два одинаковых исполнителя никогда не шли подряд.
 */

import { api } from "./api";
import { parseTrackArtists } from "./artists";
import type { Track } from "../types";

/** Рекомендации внедряются блоками: первые ~35 треков очереди. */
export const SMART_WINDOW = 35;
/** Сколько артистов плейлиста анализируем (6–8 разных авторов). */
export const SMART_SEED_MIN = 6;
export const SMART_SEED_MAX = 8;
/** Таймаут одного запроса рекомендаций (Deezer / iTunes). */
const REC_TIMEOUT_MS = 3000;

/** Мусор, который умное перемешивание не должно подмешивать. */
const SMART_JUNK_RE =
  /karaoke|караоке|cover|кавер|slowed|reverb|nightcore|vlog|влог|stream|стрим|\blive\b|live at|8d audio|asmr|урок|lesson|марафон|прохождение|гайд|tutorial|обзор|reaction|реакция|выпуск|серия|шоу|show|podcast|подкаст|интервью|interview|trailer|трейлер|shorts/i;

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
  return SMART_JUNK_RE.test(`${track.title} ${track.artist}`);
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

/** 6–8 randomly sampled distinct playlist artists; neither liked nor frequent artists are pre-ranked. */
export function pickSmartSeeds(playlist: Track[], _taste: SmartTaste, limit = SMART_SEED_MAX): string[] {
  const byArtist = new Map<string, string>();
  for (const track of playlist) {
    if (!track?.artist) continue;
    const names = parseTrackArtists(track.artist, track.title);
    for (const name of names.length > 0 ? names : [track.artist]) {
      const key = smartArtistKey(name);
      if (!key || byArtist.has(key)) continue;
      byArtist.set(key, name.trim());
    }
  }
  const shuffled = fisherYatesShuffle([...byArtist.values()]);
  const max = Math.max(0, Math.min(limit, shuffled.length));
  const min = Math.min(max, SMART_SEED_MIN);
  const count = min === max ? max : min + Math.floor(Math.random() * (max - min + 1));
  return shuffled.slice(0, count);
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
 * Запрашивает по 2–3 трека «похожих» исполнителей для каждого seed-артиста
 * через «Мою волну» (Deezer `/artist/{id}/related` → `/top?limit=5`, Apple
 * iTunes Search API с `country=ru` для русскоязычных). Один медленный апстрим
 * обрывается на 3 секундах и не блокирует остальные.
 */
export async function fetchSmartRecommendations(opts: {
  playlist: Track[];
  seeds: string[];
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
    seeds.map((artist) =>
      withDeadline(
        api.waveGenerate(
          { character: "Всё подряд", mood: "", activity: "", language: "Все" },
          { kind: "artist", artist, title: "", trackId: "" },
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
  before: Track | null = null,
): Track[] {
  const ordered = orderedSource.filter((track) => !track.isSmartShuffle);
  const smart = fisherYatesShuffle(
    recs
      .filter((track) => track?.id && track.artist && track.title && !isSmartJunk(track))
      .map((track) => track.isSmartShuffle ? track : { ...track, isSmartShuffle: true }),
  );
  // `fetchSmartRecommendations` already shuffles; this keeps every caller random.
  const out: Track[] = [];
  let prev = before ? smartArtistKeys(before) : [];
  let cursor = 0;
  let playlistCount = Math.max(0, Math.min(3, playlistSinceLastSmart));

  while (cursor < ordered.length) {
    // Reorder only remaining playlist tracks to avoid consecutive artists.
    if (prev.length > 0) {
      const alt = ordered.findIndex((track, i) => i >= cursor && !sharesArtist(track, prev));
      if (alt > cursor) {
        const [picked] = ordered.splice(alt, 1);
        ordered.splice(cursor, 0, picked);
      }
    }
    out.push(ordered[cursor]);
    cursor += 1;
    prev = smartArtistKeys(out[out.length - 1]);
    playlistCount += 1;

    if (playlistCount >= 3 && smart.length > 0) {
      const next = cursor < ordered.length ? smartArtistKeys(ordered[cursor]) : [];
      let pick = smart.findIndex((track) => !sharesArtist(track, prev) && !sharesArtist(track, next));
      if (pick >= 0) {
        out.push(smart.splice(pick, 1)[0]);
        prev = smartArtistKeys(out[out.length - 1]);
        playlistCount = 0;
      }
      // If no safe recommendation exists, try again after another playlist track;
      // never insert a conflicting artist and never drop a playlist track.
    }
  }
  return out;
}

export function buildSmartQueue(
  orderedSource: Track[],
  current: Track | null,
  recs: Track[],
  before: Track | null = null,
): Track[] {
  if (orderedSource.length === 0) return [];
  const ordered = orderedSource.filter((track) => !track.isSmartShuffle);
  if (current) {
    const index = ordered.findIndex((track) => track.id === current.id);
    if (index > 0) ordered.unshift(...ordered.splice(index, 1));
    else if (index < 0) ordered.unshift(current);
  }

  const playlistKeys = new Set(orderedSource.map(smartTrackKey));
  const seen = new Set<string>();
  const smart: Track[] = [];
  for (const track of recs) {
    if (!track?.id || !track.artist || !track.title) continue;
    if (isSmartJunk(track)) continue;
    const key = smartTrackKey(track);
    if (playlistKeys.has(key) || seen.has(key)) continue;
    seen.add(key);
    smart.push(track.isSmartShuffle ? track : { ...track, isSmartShuffle: true });
  }

  const out: Track[] = [];
  const initialPrevKeys = before ? smartArtistKeys(before) : [];
  let cursor = 0;
  while (cursor < ordered.length) {
    let added = 0;
    while (added < 3 && cursor < ordered.length) {
      // По возможности не ставим рядом двух исполнителей одного трека.
      const prev = out.length > 0 ? smartArtistKeys(out[out.length - 1]) : initialPrevKeys;
      if (prev.length > 0) {
        const alt = ordered.findIndex((track, i) => i >= cursor && !sharesArtist(track, prev));
        if (alt > cursor) {
          const [picked] = ordered.splice(alt, 1);
          ordered.splice(cursor, 0, picked);
        }
      }
      out.push(ordered[cursor]);
      cursor += 1;
      added += 1;
    }
    if (cursor >= ordered.length || smart.length === 0) continue;
    // 1 умный трек после каждых 3 треков плейлиста.
    const prev = out.length > 0 ? smartArtistKeys(out[out.length - 1]) : initialPrevKeys;
    const next = smartArtistKeys(ordered[cursor]);
    let pick = smart.findIndex((track) => !sharesArtist(track, prev) && !sharesArtist(track, next));
    if (pick < 0) continue; // skip a conflicting recommendation, NEVER drop playlist tracks or make a gap
    out.push(smart.splice(pick, 1)[0]);
  }

  return out;
}
