import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, errorMessage } from "../lib/api";
import { usePlayer } from "./PlayerContext";
import { useToast } from "./ToastContext";
import { filterWavePlayed, readWavePlayedIds, rememberWavePlayed, wavePlayedExclusions, WAVE_PLAYED_IDS_MAX } from "../lib/wavePlayedIds";
import { enforceArtistGapSix, isAllowedAudioTrack, isBlockedAudioTitle, normalizedArtistName } from "../lib/musicFilters";
import { fisherYatesShuffle } from "../lib/smartShuffle";
import type { Track } from "../types";
import type { WaveFilters, WaveSeed } from "../lib/api";

export const CHARACTERS = ["Всё подряд", "Любимое", "Незнакомое", "Популярное"] as const;
export const MOODS = ["Бодрое", "Весёлое", "Спокойное", "Грустное"] as const;
export const ACTIVITIES = ["Просыпаюсь", "В дороге", "Работаю / Учусь", "Тренируюсь", "Вечеринка", "Засыпаю"] as const;
export const LANGUAGES = ["Все", "На русском", "Иностранные", "Без слов"] as const;

export const DEFAULT_FILTERS: WaveFilters = { character: "Всё подряд", mood: "", activity: "", language: "Все" };

function trackKey(t: { artist: string; title: string }): string { return `${t.artist}::${t.title}`.toLowerCase().trim(); }

// mood -> two colors
const MOOD_COLORS: Record<string, [string, string]> = {
  "Бодрое": ["#ff5c5c", "#ff9f43"],   // red/orange
  "Весёлое": ["#ffd93d", "#ff6f91"],  // yellow/pink
  "Спокойное": ["#2dd4a7", "#3bb2ff"], // green/teal
  "Грустное": ["#5b6cff", "#9b6dff"], // blue/violet
};

interface WaveContextValue {
  filters: WaveFilters;
  setFilters: (next: Partial<WaveFilters>) => void;
  resetFilters: () => void;
  hasActiveFilters: boolean;
  running: boolean;
  loadingMore: boolean;
  seed: WaveSeed | null;
  startWave: (seed?: WaveSeed | null) => Promise<void>;
  stopWave: () => void;
  shake: () => Promise<void>;
  likeCurrent: () => void;
  dislikeCurrent: () => void;
  isLikedCurrent: boolean;
  isDislikedCurrent: boolean;
  burst: number;
  waveColor: string;
  waveColor2: string;
  adjusting: boolean;
  recentlyPlayed: { artist: string; title: string; at: number }[];
  replayRecent: (artist: string, title: string) => void;
  likeRecent: (artist: string, title: string) => void;
}

const WaveContext = createContext<WaveContextValue | null>(null);

export function WaveProvider({ children }: { children: ReactNode }) {
  const player = usePlayer();
  const toast = useToast();
  const toastRef = useRef(toast.push); toastRef.current = toast.push;

  const [filters, setFiltersState] = useState<WaveFilters>(DEFAULT_FILTERS);
  const filtersRef = useRef(filters); filtersRef.current = filters;
  const [running, setRunning] = useState(false);
  const runningRef = useRef(false); runningRef.current = running;
  const [adjusting, setAdjusting] = useState(false);
  const adjustingRef = useRef(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadingMoreRef = useRef(false);
  const [seed, setSeed] = useState<WaveSeed | null>(null);
  const seedRef = useRef<WaveSeed | null>(null); seedRef.current = seed;
  const [burst, setBurst] = useState(0);
  const [recentlyPlayed, setRecentlyPlayed] = useState<{ artist: string; title: string; at: number }[]>([]);
  const waveRequestRef = useRef(0); // cancels stale filter/request responses
  const [likedTracks, setLikedTracks] = useState<{ artist: string; title: string }[]>([]);
  const [dislikedTracks, setDislikedTracks] = useState<{ artist: string; title: string }[]>([]);

  const refreshRecent = useCallback(async () => { const p = await api.waveProfile(); setRecentlyPlayed((p?.recentlyPlayed ?? []).slice(0, 8)); }, []);

  useEffect(() => {
    void api.waveProfile().then((p) => {
      if (p?.filters) setFiltersState({ ...DEFAULT_FILTERS, ...p.filters });
      setRecentlyPlayed((p?.recentlyPlayed ?? []).slice(0, 8));
      setLikedTracks(p?.likedTracks ?? []);
      setDislikedTracks(p?.dislikedTracks ?? []);
    }).catch(() => undefined);
  }, []);

  const appendQueue = player.appendQueue;

  const cleanWaveTracks = useCallback((tracks: Track[]): Track[] => {
    let result = (Array.isArray(tracks) ? tracks : [])
      .filter((track): track is Track => Boolean(track?.artist && track.title))
      .filter(isAllowedAudioTrack)
      .filter((track) => !isBlockedAudioTitle(track.artist, track.title))
      .filter((track) => !readWavePlayedIds().includes(track.id))
      .filter((track) => !track.isSmartShuffle || track.source === "smart_shuffle");
    result = filterWavePlayed(result);
    const seen = new Set<string>();
    result = result.filter((track) => {
      const k = track.id || trackKey(track);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    return enforceArtistGapSix(result);
  }, []);

  const requestRecommendations = useCallback(async (seed: WaveSeed | null, count: number, extraExclude: string[] = []): Promise<Track[]> => {
    const existing = player.queue.map(trackKey);
    const existingIds = player.queue.map((track) => track.id);
    const current = player.track ? [trackKey(player.track)] : [];
    const currentIds = player.track ? [player.track.id] : [];
    const exclude = [...existing, ...existingIds, ...current, ...currentIds, ...wavePlayedExclusions(), ...extraExclude];
    try { return cleanWaveTracks(await api.waveGenerate(filtersRef.current, seed, count, exclude)); }
    catch { return []; }
  }, [cleanWaveTracks, player.queue, player.track]);

  const rebuildSkipped = useCallback(async () => {
    if (!runningRef.current) return;
    const requestId = waveRequestRef.current;
    const replacements = await requestRecommendations(player.track ? { kind: "artist", artist: player.track.artist, title: player.track.title, trackId: player.track.id } : null, 5);
    if (waveRequestRef.current !== requestId) return; // filters/request changed while loading
    player.addNextTracks(replacements.slice(0, 4));
  }, [player, requestRecommendations]);

  const injectLikedRecommendations = useCallback(async (t: Track) => {
    const requestId = waveRequestRef.current;
    const replacements = await requestRecommendations({ kind: "artist", artist: t.artist, title: t.title, trackId: t.id }, 5, [trackKey(t)]);
    if (waveRequestRef.current !== requestId) return; // stale request
    player.addNextTracks(replacements.slice(0, 3)); // 2–3 fresh hits by this artist + related artists
  }, [player, requestRecommendations]);

  const ensureMore = useCallback(async () => {
    if (!runningRef.current || loadingMoreRef.current || adjustingRef.current) return;
    loadingMoreRef.current = true; setLoadingMore(true);
    const requestId = waveRequestRef.current;
    const filtersSnapshot = filtersRef.current;
    const seedSnapshot = seedRef.current;
    try {
      const existingKeys = new Set(player.queue.map(trackKey));
      const existingIds = new Set(player.queue.map((track) => track.id));
      if (player.track) { existingKeys.add(trackKey(player.track)); existingIds.add(player.track.id); }
      const exclude = [...existingKeys, ...existingIds, ...wavePlayedExclusions()];
      const more = await api.waveGenerate(filtersSnapshot, seedSnapshot, 20, exclude);
      if (!runningRef.current || waveRequestRef.current !== requestId) return; // stale filter / request
      const candidates = cleanWaveTracks(Array.isArray(more) ? more : []).filter((track) =>
        !existingKeys.has(trackKey(track)) && !existingIds.has(track.id),
      );
      const priorArtists = [...(player.track ? [player.track.artist] : []), ...player.queue.map((track) => track.artist)];
      const fresh = enforceArtistGapSix(candidates, priorArtists).filter((track) => !readWavePlayedIds().includes(track.id));
      if (fresh.length > 0) appendQueue(fresh); // append-only; currently playing + already-heard tracks are untouched
    } catch { /* keep playing; next trigger retries */ }
    finally { loadingMoreRef.current = false; setLoadingMore(false); }
  }, [appendQueue, cleanWaveTracks, player.queue, player.track]);

  const ensureMoreRef = useRef(ensureMore); ensureMoreRef.current = ensureMore;
  useEffect(() => {
    player.setWaveMore(() => { void ensureMoreRef.current(); });
    return () => player.setWaveMore(null);
  }, [player]);

  useEffect(() => {
    const onSkip = () => { void rebuildSkipped(); };
    window.addEventListener("aurora:wave-skip", onSkip);
    return () => window.removeEventListener("aurora:wave-skip", onSkip);
  }, [rebuildSkipped]);

  // Append + prefetch when 15 seconds remain OR at last queued track. Player
  // calls this event; Wave itself does not subscribe to per-tick progress.
  useEffect(() => {
    player.setOnTrackEndCheck(() => { if (runningRef.current) void ensureMoreRef.current(); });
    return () => player.setOnTrackEndCheck(null);
  }, [player]);

  // record recently played (drives taste + exclusion)
  const lastRecordedRef = useRef<string | null>(null);
  useEffect(() => {
    const t: Track | null = player.track; if (!t || !running) return;
    const k = trackKey(t); if (lastRecordedRef.current === k) return; lastRecordedRef.current = k;
    rememberWavePlayed(t); // last 300 played + skipped, localStorage `wavePlayedIds`
    void api.waveRecord(t.artist, t.title, "play", t.id).then(refreshRecent).catch(() => undefined);
  }, [player.track, running, refreshRecent]);

  const startWave = useCallback(async (waveSeed?: WaveSeed | null) => {
    const s = waveSeed ?? null;
    const wasRunning = runningRef.current;
    const currentlyPlaying = player.track;
    const requestId = ++waveRequestRef.current;
    const isCurrent = () => runningRef.current && waveRequestRef.current === requestId;

    setSeed(s); seedRef.current = s;
    setRunning(true); runningRef.current = true;
    setAdjusting(true); adjustingRef.current = true;
    setLoadingMore(false); loadingMoreRef.current = false;
    player.setWaveMode(true);
    player.clearUpNext(); // clear old preloaded queue + prefetch buffer immediately
    if (wasRunning) {
      // Filter restarts clear ONLY the unplayed tail; currently sounding audio stays.
      player.clearQueueAfterCurrent();
    } else {
      // Brand-new wave / playlist source: hard-stop BOTH channels BEFORE any await.
      player.resetPlayback();
    }
    lastRecordedRef.current = null;

    const failsafe = window.setTimeout(() => {
      if (!isCurrent()) return;
      adjustingRef.current = false; setAdjusting(false);
      loadingMoreRef.current = false; setLoadingMore(false);
    }, 6500);

    const known = new Set<string>();
    const knownIds = new Set<string>();
    if (currentlyPlaying) { known.add(trackKey(currentlyPlaying)); knownIds.add(currentlyPlaying.id); } // never remove what's sounding
    if (wasRunning && player.index > 0) {
      player.queue.slice(0, player.index).forEach((t) => { if (t?.artist && t?.title) known.add(trackKey(t)); if (t?.id) knownIds.add(t.id); });
    }

    const pickWaveSeeds = async (): Promise<WaveSeed[]> => {
      if (s) return [s]; // explicit track/artist requests stay explicit
      const pool: { artist: string; title: string }[] = [];
      try {
        const profile = await api.waveProfile();
        pool.push(...(profile.likedTracks ?? []));
        pool.push(...(profile.recentlyPlayed ?? []));
      } catch { /* history unavailable */ }
      try {
        const events = await api.listeningEvents();
        pool.push(...events.filter((event) => event.artist && event.title));
      } catch { /* history unavailable */ }
      // Recover track-shaped localStorage history (`spotify::artist::title`) as seeds too.
      for (const id of readWavePlayedIds().slice(-100)) {
        if (!id.startsWith("spotify::")) continue;
        const rest = id.slice("spotify::".length);
        const split = rest.indexOf("::");
        if (split > 0) pool.push({ artist: rest.slice(0, split), title: rest.slice(split + 2) });
      }
      const seen = new Set<string>();
      const unique = pool.filter((item) => {
        if (!item.artist?.trim() || !item.title?.trim()) return false;
        const key = trackKey(item);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      // Fisher–Yates over ALL liked + history entries; never just the first N.
      return fisherYatesShuffle(unique).slice(0, 5).map((item): WaveSeed => ({
        kind: "track",
        artist: item.artist,
        title: item.title,
        trackId: "",
      }));
    };

    const generate = async (): Promise<Track[]> => {
      const exclude = [...known, ...knownIds, ...wavePlayedExclusions()];
      const seeds = await pickWaveSeeds();
      const count = 24;
      if (seeds.length === 0) {
        return api.waveGenerate(filtersRef.current, null, count, exclude).catch(() => [] as Track[]);
      }
      const perSeed = Math.max(1, Math.ceil(count / seeds.length));
      const batches = await Promise.all(seeds.map((seed) =>
        api.waveGenerate(filtersRef.current, seed, perSeed, exclude).catch(() => [] as Track[]),
      ));
      const merged = cleanWaveTracks(fisherYatesShuffle(batches.flat()))
        .filter((track) => !known.has(trackKey(track)) && !knownIds.has(track.id) && !readWavePlayedIds().includes(track.id));
      const spaced = enforceArtistGapSix(merged);
      return spaced.slice(0, count);
    };

    const deliver = (raw: Track[]): Track[] => {
      const generated = Array.isArray(raw) ? raw : [];
      let list = cleanWaveTracks(generated)
        .filter((track) => track?.artist && track.title)
        .filter((track) => !known.has(trackKey(track)) && !knownIds.has(track.id));
      if (list.length === 0) return [];
      const priorArtists = currentlyPlaying ? [currentlyPlaying.artist, ...player.queue.map((track) => track.artist)] : player.queue.map((track) => track.artist);
      list = enforceArtistGapSix(list, priorArtists);
      if (wasRunning) player.replaceRemainingQueue(list); else player.playFrom(list, 0);
      list.forEach((track) => { known.add(trackKey(track)); knownIds.add(track.id); });
      adjustingRef.current = false; setAdjusting(false);
      return list;
    };

    // 1) Instant first responder: matching `wave_cache.json` + verified cached
    // library; full network recommendations are appended in background.
    let startedFromCache = false;
    try {
      const local = await api.waveLocalSeed(12, [...known, ...knownIds, ...wavePlayedExclusions()], filtersRef.current, s);
      if (!isCurrent()) return;
      const list = deliver(Array.isArray(local) ? local : []);
      startedFromCache = list.length > 0;
    } catch { /* no cache yet — fall through to the network request */ }

    if (startedFromCache) {
      void generate().then((more) => {
        if (!isCurrent()) return;
        const fresh = cleanWaveTracks(Array.isArray(more) ? more : [])
          .filter((track) => track?.artist && track.title && !known.has(trackKey(track)) && !knownIds.has(track.id));
        fresh.forEach((track) => { known.add(trackKey(track)); knownIds.add(track.id); });
        if (fresh.length > 0) player.appendQueue(fresh); // APPEND only, never rewrite queue[0]
        window.clearTimeout(failsafe);
        adjustingRef.current = false; setAdjusting(false);
        if (isCurrent() && fresh.length < 10) window.setTimeout(() => { if (isCurrent()) void ensureMoreRef.current(); }, 0);
      });
      return;
    }

    // 2) No cache: race the first responder with 2.5 s; meanwhile the same
    // request stays in flight and NOTHING extra is launched. First ready wins.
    let thin = false;
    try {
      const request = generate();
      const first = await Promise.race([
        request,
        new Promise<Track[]>((resolve) => { window.setTimeout(() => resolve([]), 2500); }),
      ]);
      if (!isCurrent()) return;
      let list = Array.isArray(first) ? first : [];
      if (list.length === 0) {
        list = await request;
        if (!isCurrent()) return;
      }
      thin = list.length < 10;
      if (list.length > 0) deliver(list);
    } catch { /* silently skip in Моя волна */ }
    finally {
      window.clearTimeout(failsafe);
      if (isCurrent()) adjustingRef.current = false; setAdjusting(false);
      if (isCurrent() && thin) window.setTimeout(() => { if (isCurrent()) void ensureMoreRef.current(); }, 0);
    }
  }, [player]);

  const stopWave = useCallback(() => { waveRequestRef.current += 1; setRunning(false); runningRef.current = false; player.setWaveMode(false); }, [player]);
  const shake = useCallback(async () => { await startWave(seedRef.current); }, [startWave]);

  const setFilters = useCallback((next: Partial<WaveFilters>) => {
    const merged = { ...filtersRef.current, ...next };
    filtersRef.current = merged; setFiltersState(merged); void api.waveSetFilters(merged).catch(() => undefined); return merged;
  }, []);

  const resetFilters = useCallback(() => {
    filtersRef.current = DEFAULT_FILTERS; setFiltersState(DEFAULT_FILTERS);
    void api.waveSetFilters(DEFAULT_FILTERS).catch(() => undefined);
    // Before Play the chips are silent; once the wave runs, reset rebuilds it.
    if (runningRef.current) void startWave(seedRef.current);
  }, [startWave]);

  const likeCurrent = useCallback(() => {
    const t = player.track; if (!t) return;
    const k = trackKey(t); const wasLiked = likedTracks.some((x) => trackKey(x) === k);
    // Optimistic 0 ms + durable `liked_tracks.json` + `wave_profile.json`.
    setLikedTracks((prev) => [...prev.filter((x) => trackKey(x) !== k), { artist: t.artist, title: t.title }]);
    setDislikedTracks((prev) => prev.filter((x) => trackKey(x) !== k));
    setBurst((b) => b + 1);
    toastRef.current("❤️ Добавлено во вкус Моей волны", "success");
    void api.waveRecord(t.artist, t.title, "like", t.id).then(refreshRecent).catch(() => undefined);
    if (runningRef.current && !wasLiked) void injectLikedRecommendations(t);
  }, [player.track, likedTracks, injectLikedRecommendations, refreshRecent]);

  const dislikeCurrent = useCallback(() => {
    const t = player.track; if (!t) return;
    const k = trackKey(t); const artist = t.artist; const artistPrefix = artist.trim().toLowerCase();
    // Optimistic 0 ms + permanent `disliked_tracks.json`; artist is hard-filtered in `wave_engine`.
    setDislikedTracks((prev) => [...prev.filter((x) => trackKey(x) !== k), { artist, title: t.title }]);
    setLikedTracks((prev) => prev.filter((x) => trackKey(x) !== k));
    setBurst((b) => b + 1);
    toastRef.current("👎 Не будем рекомендовать этот трек и артиста", "info");
    void (async () => {
      const requestId = waveRequestRef.current;
      try { await api.waveRecord(artist, t.title, "dislike", t.id); } catch { /* local instant UX stays */ }
      const replacements = await requestRecommendations(null, 6, [k, artistPrefix]);
      if (waveRequestRef.current !== requestId) return; // filters/request changed
      player.removeArtistAndReplace(artist, replacements);
    })();
  }, [player, requestRecommendations]);

  const likeRecent = useCallback((artist: string, title: string) => {
    const k = trackKey({ artist, title });
    setLikedTracks((prev) => [...prev.filter((x) => trackKey(x) !== k), { artist, title }]);
    setDislikedTracks((prev) => prev.filter((x) => trackKey(x) !== k));
    void api.waveRecord(artist, title, "like", "").then(refreshRecent).catch(() => undefined); setBurst((b) => b + 1);
  }, [refreshRecent]);
  const replayRecent = useCallback((artist: string, title: string) => { void startWave({ kind: "track", artist, title, trackId: "" }); }, [startWave]);

  const [waveColor, waveColor2] = useMemo(() => {
    const mood = MOOD_COLORS[filters.mood];
    const paletteArr = Array.isArray(player.palette) ? player.palette : [];
    const palette = paletteArr[0];
    const palette2 = paletteArr[1] ?? paletteArr[0];
    const trackColor = palette && palette[0] != null && palette[1] != null && palette[2] != null
      ? `rgb(${palette[0]},${palette[1]},${palette[2]})`
      : "#ff8fa6";
    const trackColor2 = palette2 && palette2[0] != null && palette2[1] != null && palette2[2] != null
      ? `rgb(${palette2[0]},${palette2[1]},${palette2[2]})`
      : trackColor;
    return mood ?? [trackColor, trackColor2];
  }, [filters.mood, player.palette]);

  const hasActiveFilters = filters.character !== "Всё подряд" || filters.mood !== "" || filters.activity !== "" || filters.language !== "Все";

  const value = useMemo<WaveContextValue>(() => ({
    filters, setFilters, resetFilters, hasActiveFilters, running, loadingMore, seed,
    startWave, stopWave, shake, likeCurrent, dislikeCurrent, isLikedCurrent: Boolean(player.track && likedTracks.some((x) => trackKey(x) === trackKey(player.track!))), isDislikedCurrent: Boolean(player.track && dislikedTracks.some((x) => trackKey(x) === trackKey(player.track!))), burst, waveColor, waveColor2,
    adjusting, recentlyPlayed, replayRecent, likeRecent,
  }), [filters, setFilters, resetFilters, hasActiveFilters, running, loadingMore, seed, startWave, stopWave, shake, likeCurrent, dislikeCurrent, likedTracks, dislikedTracks, player.track, burst, waveColor, waveColor2, adjusting, recentlyPlayed, replayRecent, likeRecent]);

  return <WaveContext.Provider value={value}>{children}</WaveContext.Provider>;
}

export function useWave(): WaveContextValue {
  const ctx = useContext(WaveContext);
  if (!ctx) throw new Error("useWave должен использоваться внутри WaveProvider");
  return ctx;
}
