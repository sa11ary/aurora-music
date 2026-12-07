import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, errorMessage } from "../lib/api";
import { usePlayer, usePlayerProgress } from "./PlayerContext";
import { useToast } from "./ToastContext";
import type { Track } from "../types";
import type { WaveFilters, WaveSeed } from "../lib/api";

export const CHARACTERS = ["Всё подряд", "Любимое", "Незнакомое", "Популярное"] as const;
export const MOODS = ["Бодрое", "Весёлое", "Спокойное", "Грустное"] as const;
export const ACTIVITIES = ["Просыпаюсь", "В дороге", "Работаю / Учусь", "Тренируюсь", "Вечеринка", "Засыпаю"] as const;
export const LANGUAGES = ["Все", "На русском", "Иностранные", "Без слов"] as const;

export const DEFAULT_FILTERS: WaveFilters = { character: "Всё подряд", mood: "", activity: "", language: "Все" };

function trackKey(t: { artist: string; title: string }): string { return `${t.artist}::${t.title}`.toLowerCase().trim(); }

/** Hot pool: prefetch up to `count` upcoming tracks, `parallel` at a time. */
async function prefetchWave(tracks: { id: string }[], count = 3, parallel = 2): Promise<void> {
  const picks = tracks.slice(1, 1 + count); // next `count` after currently playing
  for (let i = 0; i < picks.length; i += parallel) {
    await Promise.allSettled(picks.slice(i, i + parallel).map((t) => api.resolve(t.id).catch(() => undefined)));
  }
}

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
  const progressValue = usePlayerProgress();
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

  const refreshRecent = useCallback(async () => { const p = await api.waveProfile(); setRecentlyPlayed((p?.recentlyPlayed ?? []).slice(0, 8)); }, []);

  useEffect(() => {
    void api.waveProfile().then((p) => { if (p?.filters) setFiltersState({ ...DEFAULT_FILTERS, ...p.filters }); setRecentlyPlayed((p?.recentlyPlayed ?? []).slice(0, 8)); }).catch(() => undefined);
  }, []);

  const appendQueue = player.appendQueue;

  const ensureMore = useCallback(async () => {
    if (!runningRef.current || loadingMoreRef.current || adjustingRef.current) return;
    loadingMoreRef.current = true; setLoadingMore(true);
    try {
      const existing = new Set(player.queue.map(trackKey));
      const exclude = [...existing];
      const more = await api.waveGenerate(filtersRef.current, seedRef.current, 20, exclude);
      const fresh = more.filter((t) => !existing.has(trackKey(t)));
      if (fresh.length > 0) {
        appendQueue(fresh);
        // hot pool: prefetch next 3 (15s rule: seamless transition), max 2 parallel
        void prefetchWave([{ id: "" }, ...fresh], 3, 2);
      }
    } catch { /* keep playing; next trigger retries */ }
    finally { loadingMoreRef.current = false; setLoadingMore(false); }
  }, [appendQueue, player.queue]);

  const ensureMoreRef = useRef(ensureMore); ensureMoreRef.current = ensureMore;
  useEffect(() => {
    player.setWaveMore(() => { void ensureMoreRef.current(); });
    return () => player.setWaveMore(null);
  }, [player]);

  // append + prefetch when 15 seconds remain OR at last queued track
  const { progress, duration } = progressValue;
  useEffect(() => {
    if (!running || !player.isPlaying) return;
    const remaining = duration > 0 ? duration - progress : Infinity;
    const nearEnd = duration > 0 && remaining <= 15;
    const atLast = player.queue.length > 0 && player.index >= player.queue.length - 1;
    if (nearEnd || atLast) void ensureMore();
  }, [running, player.isPlaying, progress, duration, player.index, player.queue.length, ensureMore]);

  // record recently played (drives taste + exclusion)
  const lastRecordedRef = useRef<string | null>(null);
  useEffect(() => {
    const t: Track | null = player.track; if (!t || !running) return;
    const k = trackKey(t); if (lastRecordedRef.current === k) return; lastRecordedRef.current = k;
    void api.waveRecord(t.artist, t.title, "play", t.id).then(refreshRecent).catch(() => undefined);
  }, [player.track, running, refreshRecent]);

  const startWave = useCallback(async (waveSeed?: WaveSeed | null) => {
    const s = waveSeed ?? null;
    setSeed(s); seedRef.current = s;
    setRunning(true); runningRef.current = true;
    setAdjusting(true); adjustingRef.current = true;
    player.setWaveMode(true);
    player.clearUpNext(); // clear old preloaded queue + prefetch buffer immediately
    lastRecordedRef.current = null;
    try {
      const tracks = await api.waveGenerate(filtersRef.current, s, 24, []);
      if (tracks.length > 0) { player.playFrom(tracks, 0); void prefetchWave(tracks, 3, 2); } // hot pool: next 3, max 2 parallel
    } catch { /* silently skip in Моя волна; no `Не найдено на YouTube` / `Не удалось получить аудио` */ }
    finally { adjustingRef.current = false; setAdjusting(false); }
  }, [player]);

  const stopWave = useCallback(() => { setRunning(false); runningRef.current = false; player.setWaveMode(false); }, [player]);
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
    void api.waveRecord(t.artist, t.title, "like", t.id).catch(() => undefined);
    setBurst((b) => b + 1);
    toastRef.current("❤️ Добавлено во вкус Моей волны", "success");
  }, [player.track]);

  const dislikeCurrent = useCallback(() => {
    const t = player.track; if (!t) return;
    const idx = player.index;
    void api.waveRecord(t.artist, t.title, "dislike", t.id).catch(() => undefined);
    void api.waveRecord(t.artist, t.title, "skip", t.id).catch(() => undefined);
    player.removeFromQueue(idx); // skip + exclude current
    void ensureMore();
  }, [ensureMore, player]);

  const likeRecent = useCallback((artist: string, title: string) => { void api.waveRecord(artist, title, "like", "").then(refreshRecent).catch(() => undefined); setBurst((b) => b + 1); }, [refreshRecent]);
  const replayRecent = useCallback((artist: string, title: string) => { void startWave({ kind: "track", artist, title, trackId: "" }); }, [startWave]);

  const [waveColor, waveColor2] = useMemo(() => {
    const mood = MOOD_COLORS[filters.mood];
    const palette = player.palette?.[0];
    const palette2 = player.palette?.[1] ?? player.palette?.[0];
    const trackColor = palette ? `rgb(${palette[0]},${palette[1]},${palette[2]})` : "#ff8fa6";
    const trackColor2 = palette2 ? `rgb(${palette2[0]},${palette2[1]},${palette2[2]})` : trackColor;
    return mood ?? [trackColor, trackColor2];
  }, [filters.mood, player.palette]);

  const hasActiveFilters = filters.character !== "Всё подряд" || filters.mood !== "" || filters.activity !== "" || filters.language !== "Все";

  const value = useMemo<WaveContextValue>(() => ({
    filters, setFilters, resetFilters, hasActiveFilters, running, loadingMore, seed,
    startWave, stopWave, shake, likeCurrent, dislikeCurrent, burst, waveColor, waveColor2,
    adjusting, recentlyPlayed, replayRecent, likeRecent,
  }), [filters, setFilters, resetFilters, hasActiveFilters, running, loadingMore, seed, startWave, stopWave, shake, likeCurrent, dislikeCurrent, burst, waveColor, waveColor2, adjusting, recentlyPlayed, replayRecent, likeRecent]);

  return <WaveContext.Provider value={value}>{children}</WaveContext.Provider>;
}

export function useWave(): WaveContextValue {
  const ctx = useContext(WaveContext);
  if (!ctx) throw new Error("useWave должен использоваться внутри WaveProvider");
  return ctx;
}
