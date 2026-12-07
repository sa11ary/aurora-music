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
import { convertFileSrc } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, errorMessage, humanizeError } from "../lib/api";
import { fallbackPalette } from "../lib/colors";
import { useEqualizer } from "../lib/useEqualizer";
import { useToast } from "./ToastContext";
import type { RGB, Track } from "../types";

export type RepeatMode = "off" | "all" | "one";

function isHttpUrl(s: string): boolean { return /^https?:\/\//i.test(s); }

/** Local file -> Tauri asset protocol; direct stream URLs pass through untouched. */
function toAudioSrc(path: string): string { return isHttpUrl(path) ? path : convertFileSrc(path); }

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), ms); })]); }
  finally { if (timer) clearTimeout(timer); }
}

/** Fisher–Yates shuffle: returns a new array; every permutation equally likely; no repeats. */
function fisherYates<T>(input: T[]): T[] {
  const result = input.slice();
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

interface PlayerContextValue {
  track: Track | null;
  queue: Track[];
  upNextQueue: Track[];
  addNext: (track: Track) => void;
  removeUpNext: (index: number) => void;
  clearUpNext: () => void;
  index: number;
  isPlaying: boolean;
  loading: boolean;
  shuffle: boolean;
  repeat: RepeatMode;
  volume: number;
  palette: RGB[];
  isQueueOpen: boolean;
  playFrom: (queue: Track[], index: number, shuffleStart?: boolean) => void;
  playTrack: (track: Track, queue?: Track[]) => void;
  toggle: () => void;
  next: () => void;
  previous: () => void;
  seek: (seconds: number) => void;
  setVolume: (value: number) => void;
  toggleShuffle: () => void;
  cycleRepeat: () => void;
  setQueueOpen: (open: boolean) => void;
  getAudio: () => HTMLAudioElement | null;
  equalizer: ReturnType<typeof useEqualizer>;
  setPlaybackRate: (rate: number) => void;
  jumpTo: (index: number) => void;
  /** Append tracks to the end of the current queue (used by infinite «Моя волна»). */
  appendQueue: (tracks: Track[]) => void;
  /** Remove a queue entry by index; if it's current, advance to the next. */
  removeFromQueue: (index: number) => void;
  /** «Моя волна» infinite-stream mode. */
  setWaveMode: (on: boolean) => void;
  /** Register a callback invoked when the wave needs more tracks appended. */
  setWaveMore: (handler: (() => void) | null) => void;
}

interface ProgressValue {
  progress: number;
  duration: number;
}

const PlayerContext = createContext<PlayerContextValue | null>(null);
const ProgressContext = createContext<ProgressValue>({ progress: 0, duration: 0 });

interface MediaEventPayload {
  type: string;
  positionMs?: number;
  seconds?: number;
}

function readStoredVolume(): number {
  const raw = localStorage.getItem("aurora.volume");
  if (raw === null) return 0.75;
  const value = Number(raw);
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0.75;
}

function readStoredRepeat(): RepeatMode {
  const raw = localStorage.getItem("aurora.repeat");
  return raw === "all" || raw === "one" ? raw : "off";
}

export function PlayerProvider({ children }: { children: ReactNode }) {
  const toast = useToast();
  const toastRef = useRef(toast.push);
  toastRef.current = toast.push;

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [audioEl, setAudioEl] = useState<HTMLAudioElement | null>(null);
  const resolvedRef = useRef(new Map<string, string>());
  const retryStreamRef = useRef<Set<string>>(new Set());
  const skippedTrackIds = useRef<Set<string>>(new Set()); // «Моя волна» silently skipped (session)
  const loadToken = useRef(0);

  const [track, setTrackState] = useState<Track | null>(null);
  const trackRef = useRef<Track | null>(null);
  const setTrack = useCallback((value: Track | null) => {
    trackRef.current = value;
    setTrackState(value);
  }, []);

  const [queue, setQueueState] = useState<Track[]>([]);
  const [upNextQueue, setUpNextQueueState] = useState<Track[]>([]);
  const upNextRef = useRef<Track[]>([]);
  const queueRef = useRef<Track[]>([]);
  // Original (pre-shuffle) order of the current source queue; used to restore
  // normal order when Shuffle is turned off, starting from the current track.
  const originalQueueRef = useRef<Track[]>([]);
  const setQueue = useCallback((value: Track[]) => {
    queueRef.current = value;
    setQueueState(value);
  }, []);

  const [index, setIndexState] = useState(-1);
  const indexRef = useRef(-1);
  const setIndex = useCallback((value: number) => {
    indexRef.current = value;
    setIndexState(value);
  }, []);

  const [isPlaying, setPlayingState] = useState(false);
  const playingRef = useRef(false);
  const setPlaying = useCallback((value: boolean) => {
    playingRef.current = value;
    setPlayingState(value);
  }, []);

  const [loading, setLoadingState] = useState(false);
  const loadingRef = useRef(false);
  const setLoading = useCallback((value: boolean) => {
    loadingRef.current = value;
    setLoadingState(value);
  }, []);

  const [progress, setProgressState] = useState(0);
  const progressRef = useRef(0);
  const setProgress = useCallback((value: number) => {
    progressRef.current = value;
    setProgressState(value);
  }, []);

  const [duration, setDurationState] = useState(0);
  const durationRef = useRef(0);
  const setDuration = useCallback((value: number) => {
    durationRef.current = value;
    setDurationState(value);
  }, []);

  const [volume, setVolumeState] = useState(readStoredVolume);
  const volumeRef = useRef(volume);
  volumeRef.current = volume;

  const [shuffle, setShuffleState] = useState(
    () => localStorage.getItem("aurora.shuffle") === "1",
  );
  const shuffleRef = useRef(shuffle);
  shuffleRef.current = shuffle;

  const [repeat, setRepeatState] = useState<RepeatMode>(readStoredRepeat);
  const repeatRef = useRef(repeat);
  repeatRef.current = repeat;

  const [palette, setPaletteState] = useState<RGB[]>(() => fallbackPalette("aurora"));
  const paletteRef = useRef(palette);
  paletteRef.current = palette;
  const setPalette = useCallback((value: RGB[]) => {
    paletteRef.current = value;
    setPaletteState(value);
  }, []);

  const [isQueueOpen, setQueueOpen] = useState(false);

  // «Моя волна» infinite-stream mode.
  const waveModeRef = useRef(false);
  const waveMoreRef = useRef<(() => void) | null>(null);

  const endedRef = useRef<() => void>(() => {});
  const nextRef = useRef<() => void>(() => {});
  const seekRef = useRef<(seconds: number) => void>(() => {});

  const loadAndPlay = useCallback(
    async (nextTrack: Track) => {
      const audio = audioRef.current;
      if (!audio) return;

      const token = ++loadToken.current;
      audio.pause();
      setLoading(true);
      setPlaying(false);
      setTrack(nextTrack);
      setProgress(0);
      setDuration(nextTrack.duration || 0);

      const fallback = fallbackPalette(nextTrack.id);
      setPalette(fallback);

      api
        .palette(nextTrack.cover)
        .then((colors) => {
          if (loadToken.current === token && colors.length > 0) setPalette(colors);
        })
        .catch(() => undefined);

      api
        .mediaMetadata({
          title: nextTrack.title,
          artist: nextTrack.artist,
          album: nextTrack.album,
          cover: nextTrack.cover,
          durationMs: Math.round((nextTrack.duration || 0) * 1000),
        })
        .catch(() => undefined);

      try {
        let path = resolvedRef.current.get(nextTrack.id);
        if (!path) {
          const resolvePromise = api.resolve(nextTrack.id);
          path = waveModeRef.current ? await withTimeout(resolvePromise, 5000) : await resolvePromise; // wave mode: max 5s
          // only cache local file paths for 0ms repeat; streams are re-resolved (TTL) + local fallback
          if (!isHttpUrl(path)) resolvedRef.current.set(nextTrack.id, path);
        }
        if (token !== loadToken.current) return;

        audio.src = toAudioSrc(path);
        audio.volume = volumeRef.current;
        audio.currentTime = 0;
        const playPromise = audio.play();
        if (waveModeRef.current) { await withTimeout(playPromise, 5000); } else { await playPromise; } // wave mode: max 5s
        if (token !== loadToken.current) {
          audio.pause();
          return;
        }
        setLoading(false);
        setPlaying(true);
        retryStreamRef.current.delete(nextTrack.id);

        // Lookahead prefetch: next 2 tracks (upNext + queue/wave), max 2 parallel, non-blocking.
        void (async () => {
          const currentQueue = queueRef.current;
          const currentIndex = indexRef.current;
          const picked: Track[] = [];
          const push = (t: Track | undefined | null) => {
            if (!t || t.id === nextTrack.id || picked.length >= 2) return;
            if (picked.some((x) => x.id === t.id)) return;
            if (resolvedRef.current.has(t.id)) return;
            picked.push(t);
          };
          for (const t of upNextRef.current) { if (picked.length >= 2) break; push(t); }
          for (let k = 1; k < currentQueue.length && picked.length < 2; k++) push(currentQueue[(currentIndex + k) % currentQueue.length]);
          await Promise.allSettled(picked.slice(0, 2).map((t) => api.resolve(t.id).then((value) => { if (!isHttpUrl(value)) resolvedRef.current.set(t.id, value); }).catch(() => undefined)));
        })();
      } catch (error) {
        if (token !== loadToken.current) return;
        setLoading(false); setPlaying(false);

        if (waveModeRef.current) {
          // silently skip in «Моя волна» + background prefetch: no red toasts,
          // no `Не найдено на YouTube` / `Не удалось получить аудио`, instantly next preloaded.
          skippedTrackIds.current.add(nextTrack.id);
          const failedId = nextTrack.id;
          const current = queueRef.current.slice(); const i = current.findIndex((t) => t.id === failedId);
          if (i >= 0) current.splice(i, 1); setQueue(current);
          const available = current.filter((t) => !skippedTrackIds.current.has(t.id));
          if (available.length > 0) {
            const at = i >= 0 ? i : indexRef.current; const target = current[Math.min(at, current.length - 1)] ?? current[0];
            const pick = (target && !skippedTrackIds.current.has(target.id)) ? target : available[0];
            setIndex(current.indexOf(pick)); void loadAndPlay(pick); return;
          }
          void waveMoreRef.current?.(); return; // ask wave engine for more; never toast
        }

        const msg = humanizeError(errorMessage(error));
        if (/Не найдено на YouTube|Не удалось получить аудио|timeout/.test(msg)) { skippedTrackIds.current.add(nextTrack.id); return; }
        toastRef.current(msg, "error");
      }
    },
    [setDuration, setLoading, setPalette, setPlaying, setProgress, setTrack, setQueue, setIndex],
  );

  const playFrom = useCallback(
    (nextQueue: Track[], startIndex: number, shuffleStart = false) => {
      if (nextQueue.length === 0) return;
      // Keep the original order so Shuffle can be turned off later.
      originalQueueRef.current = nextQueue.slice();
      let working = nextQueue.slice();
      let target = Math.max(0, Math.min(startIndex, working.length - 1));
      const shuffle = shuffleStart || shuffleRef.current;
      if (shuffleStart) {
        setShuffleState(true);
        shuffleRef.current = true;
        localStorage.setItem("aurora.shuffle", "1");
      }
      if (shuffle && working.length > 1) {
        // Fisher-Yates: build a fresh shuffled queue; every order equally likely; no repeats.
        if (shuffleStart) {
          // Clicking "Перемешать": shuffle the WHOLE list fairly, start the first track.
          working = fisherYates(working);
          target = 0;
        } else {
          // Shuffle already active: keep the chosen track first, shuffle the rest.
          const chosen = working[target];
          const rest = working.filter((_, index) => index !== target);
          working = [chosen, ...fisherYates(rest)];
          target = 0;
        }
      }
      setQueue(working);
      setIndex(target);
      void loadAndPlay(working[target]);
    },
    [loadAndPlay, setIndex, setQueue],
  );

  const playTrack = useCallback(
    (nextTrack: Track, nextQueue?: Track[]) => {
      const source = nextQueue && nextQueue.length > 0 ? nextQueue : [nextTrack];
      const foundIndex = source.findIndex((item) => item.id === nextTrack.id);
      playFrom(source, foundIndex >= 0 ? foundIndex : 0);
    },
    [playFrom],
  );

  // "Следующий трек" / auto-advance: strictly follow the current queue order.
  // When Shuffle is on, `queue` IS the Fisher-Yates shuffled queue (no random-on-the-fly).
  const next = useCallback(() => {
    const currentQueue = queueRef.current;
    const upNext = upNextRef.current;
    if (upNext.length > 0) { const t = upNext[0]; upNextRef.current = upNext.slice(1); setUpNextQueueState(upNextRef.current); void loadAndPlay(t); return; }
    if (currentQueue.length === 0) return;
    let target = indexRef.current + 1;
    if (target >= currentQueue.length) {
      if (waveModeRef.current) { waveMoreRef.current?.(); return; } // infinite wave: ask for more, don't wrap
      target = 0;
    }
    setIndex(target);
    void loadAndPlay(currentQueue[target]);
  }, [loadAndPlay, setIndex]);
  nextRef.current = next;

  const previous = useCallback(() => {
    const currentQueue = queueRef.current;
    if (currentQueue.length === 0) return;
    const audio = audioRef.current;
    if (audio && audio.currentTime > 3) {
      seekRef.current(0);
      return;
    }
    let target = indexRef.current - 1;
    if (target < 0) target = currentQueue.length - 1;
    setIndex(target);
    void loadAndPlay(currentQueue[target]);
  }, [loadAndPlay, setIndex]);

  const seek = useCallback(
    (seconds: number) => {
      const audio = audioRef.current;
      const max = durationRef.current || audio?.duration || 0;
      const clamped = Math.min(Math.max(0, seconds), max > 0 ? max : seconds);
      if (audio && Number.isFinite(clamped)) {
        audio.currentTime = clamped;
      }
      setProgress(clamped);
      api.mediaProgress(Math.round(clamped * 1000)).catch(() => undefined);
    },
    [setProgress],
  );
  seekRef.current = seek;

  const toggle = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !trackRef.current) return;
    if (loadingRef.current) return;
    if (audio.paused) {
      audio.play().catch((error) => {
        setLoading(false);
        toastRef.current(humanizeError(errorMessage(error)), "error");
      });
    } else {
      audio.pause();
    }
  }, []);

  const setVolume = useCallback((value: number) => {
    const clamped = Math.min(1, Math.max(0, value));
    setVolumeState(clamped);
    localStorage.setItem("aurora.volume", String(clamped));
    if (audioRef.current) audioRef.current.volume = clamped;
  }, []);

  // Turn Shuffle ON: build a Fisher-Yates shuffled queue from the original order,
  // keep the currently playing track first so music is not interrupted.
  const enableShuffle = useCallback(() => {
    const original = (originalQueueRef.current.length > 0 ? originalQueueRef.current : queueRef.current).slice();
    originalQueueRef.current = original;
    if (original.length <= 1) return;
    const currentId = trackRef.current?.id;
    const shuffled = fisherYates(original);
    if (currentId) {
      const idx = shuffled.findIndex((item) => item.id === currentId);
      if (idx > 0) {
        const tmp = shuffled[0];
        shuffled[0] = shuffled[idx];
        shuffled[idx] = tmp;
      }
    }
    setQueue(shuffled);
    setIndex(0); // current track already first; no reload / no interruption
  }, [setIndex, setQueue]);

  // Turn Shuffle OFF: restore normal order, starting from the currently playing
  // track, WITHOUT interrupting playback.
  const disableShuffle = useCallback(() => {
    const original = (originalQueueRef.current.length > 0 ? originalQueueRef.current : queueRef.current).slice();
    const currentId = trackRef.current?.id;
    const found = currentId ? original.findIndex((item) => item.id === currentId) : -1;
    const target = found >= 0 ? found : Math.min(indexRef.current, Math.max(0, original.length - 1));
    setQueue(original);
    setIndex(target); // no reload / no interruption
  }, [setIndex, setQueue]);

  const toggleShuffle = useCallback(() => {
    const next = !shuffleRef.current;
    shuffleRef.current = next;
    localStorage.setItem("aurora.shuffle", next ? "1" : "0");
    if (next) enableShuffle();
    else disableShuffle();
    setShuffleState(next);
  }, [disableShuffle, enableShuffle]);

  const cycleRepeat = useCallback(() => {
    setRepeatState((current) => {
      const nextMode: RepeatMode =
        current === "off" ? "all" : current === "all" ? "one" : "off";
      localStorage.setItem("aurora.repeat", nextMode);
      return nextMode;
    });
  }, []);

  const jumpTo = useCallback(
    (target: number) => {
      const currentQueue = queueRef.current;
      if (!currentQueue[target]) return;
      setIndex(target);
      void loadAndPlay(currentQueue[target]);
    },
    [loadAndPlay, setIndex],
  );

  endedRef.current = () => {
    const currentQueue = queueRef.current;
    if (currentQueue.length === 0) return;
    if (repeatRef.current === "one") {
      const audio = audioRef.current;
      if (audio) {
        audio.currentTime = 0;
        void audio.play();
      }
      return;
    }
    if (waveModeRef.current) {
      // infinite wave: never stop at the end; fetch more + advance
      waveMoreRef.current?.();
      nextRef.current();
      return;
    }
    if (repeatRef.current === "off" && indexRef.current >= currentQueue.length - 1) {
      setPlaying(false);
      setProgress(durationRef.current);
      return;
    }
    nextRef.current();
  };

  useEffect(() => {
    const audio = new Audio();
    audio.preload = "auto";
    audio.crossOrigin = "anonymous";
    setAudioEl(audio);
    audio.volume = volumeRef.current;
    audioRef.current = audio;

    const onTime = () => {
      setProgress(audio.currentTime || 0);
    };
    const onDuration = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        setDuration(audio.duration);
      }
    };
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    const onEnded = () => endedRef.current();
    const onError = () => {
      if (!audio.src) return;
      setLoading(false); setPlaying(false);
      if (waveModeRef.current) return; // silently skip; `loadAndPlay` handles advance + no toast
      const t = trackRef.current;
      // cached stream link may have expired -> delete stream_cache entry + refetch fresh once
      if (t && isHttpUrl(audio.src) && !retryStreamRef.current.has(t.id)) {
        retryStreamRef.current.add(t.id);
        void api.invalidateStream(t.id).catch(() => undefined);
        resolvedRef.current.delete(t.id);
        void loadAndPlay(t);
        return;
      }
      toastRef.current("Не удалось воспроизвести аудиофайл.", "error");
    };

    audio.addEventListener("timeupdate", onTime);
    audio.addEventListener("loadedmetadata", onDuration);
    audio.addEventListener("durationchange", onDuration);
    audio.addEventListener("play", onPlay);
    audio.addEventListener("pause", onPause);
    audio.addEventListener("ended", onEnded);
    audio.addEventListener("error", onError);

    return () => {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      audio.removeEventListener("timeupdate", onTime);
      audio.removeEventListener("loadedmetadata", onDuration);
      audio.removeEventListener("durationchange", onDuration);
      audio.removeEventListener("play", onPlay);
      audio.removeEventListener("pause", onPause);
      audio.removeEventListener("ended", onEnded);
      audio.removeEventListener("error", onError);
      if (audioRef.current === audio) audioRef.current = null;
    };
  }, [setDuration, setPlaying, setProgress, setLoading]);

  useEffect(() => {
    api.mediaPlayback(isPlaying, Math.round(progressRef.current * 1000)).catch(() => undefined);
  }, [isPlaying, track?.id]);

  useEffect(() => {
    if (!isPlaying) return;
    const timer = window.setInterval(() => {
      api.mediaProgress(Math.round(progressRef.current * 1000)).catch(() => undefined);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [isPlaying]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const element = event.target as HTMLElement | null;
      if (
        element &&
        (element.tagName === "INPUT" ||
          element.tagName === "TEXTAREA" ||
          element.isContentEditable)
      ) {
        return;
      }
      if (event.code === "Space") {
        event.preventDefault();
        toggle();
      } else if (event.code === "ArrowRight" && event.shiftKey) {
        event.preventDefault();
        next();
      } else if (event.code === "ArrowLeft" && event.shiftKey) {
        event.preventDefault();
        previous();
      } else if (event.code === "ArrowRight") {
        seek(progressRef.current + 5);
      } else if (event.code === "ArrowLeft") {
        seek(progressRef.current - 5);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [next, previous, seek, toggle]);

  useEffect(() => {
    let disposed = false;
    const unlisteners: Array<() => void> = [];

    const setup = async () => {
      try {
        const removeMedia = await listen<MediaEventPayload>("media-control", (event) => {
          const payload = event.payload;
          const audio = audioRef.current;
          switch (payload.type) {
            case "play":
            case "pause":
            case "toggle":
              toggle();
              break;
            case "next":
              next();
              break;
            case "previous":
              previous();
              break;
            case "stop":
              audio?.pause();
              seek(0);
              break;
            case "seekTo":
              if (typeof payload.positionMs === "number") {
                seek(payload.positionMs / 1000);
              }
              break;
            case "seekBy":
              if (typeof payload.seconds === "number") {
                seek(progressRef.current + payload.seconds);
              }
              break;
            case "raise": {
              const window = getCurrentWindow();
              void window.show();
              void window.setFocus();
              break;
            }
            case "quit":
              void api.quit();
              break;
            default:
              break;
          }
        });
        if (disposed) removeMedia();
        else unlisteners.push(removeMedia);

        const removeTray = await listen<string>("tray-action", (event) => {
          if (event.payload === "toggle") toggle();
          if (event.payload === "next") next();
          if (event.payload === "previous") previous();
        });
        if (disposed) removeTray();
        else unlisteners.push(removeTray);
      } catch {
        // running outside Tauri (plain browser preview) — ignore
      }
    };

    void setup();
    return () => {
      disposed = true;
      unlisteners.forEach((unlisten) => unlisten());
    };
  }, [next, previous, seek, toggle]);

  const getAudio = useCallback(() => audioRef.current, []);
  const setPlaybackRate = useCallback((rate: number) => { if (audioRef.current) audioRef.current.playbackRate = rate; }, []);

  const equalizer = useEqualizer(audioEl);

  const appendQueue = useCallback((tracks: Track[]) => {
    if (tracks.length === 0) return;
    const q = [...queueRef.current, ...tracks];
    originalQueueRef.current = [...originalQueueRef.current, ...tracks];
    setQueue(q);
  }, [setQueue]);

  const removeFromQueue = useCallback((index: number) => {
    const q = queueRef.current.slice();
    if (index < 0 || index >= q.length) return;
    q.splice(index, 1);
    const cur = indexRef.current;
    setQueue(q);
    if (index < cur) { setIndex(cur - 1); return; }
    if (index === cur) {
      const target = Math.min(cur, q.length - 1);
      setIndex(target);
      const nextTrack = q[target];
      if (nextTrack) void loadAndPlay(nextTrack);
    }
  }, [loadAndPlay, setIndex, setQueue]);

  const setWaveMode = useCallback((on: boolean) => { waveModeRef.current = on; if (on) skippedTrackIds.current.clear(); }, []);
  const setWaveMore = useCallback((handler: (() => void) | null) => { waveMoreRef.current = handler; }, []);

  const addNext = useCallback((track: Track) => {
    upNextRef.current = [...upNextRef.current, track]; setUpNextQueueState(upNextRef.current);
  }, []);
  const removeUpNext = useCallback((index: number) => { upNextRef.current = upNextRef.current.filter((_, i) => i !== index); setUpNextQueueState(upNextRef.current); }, []);
  const clearUpNext = useCallback(() => { upNextRef.current = []; setUpNextQueueState([]); }, []);


  const value = useMemo<PlayerContextValue>(
    () => ({
      track,
      queue,
      upNextQueue,
      addNext,
      removeUpNext,
      clearUpNext,
      index,
      isPlaying,
      loading,
      shuffle,
      repeat,
      volume,
      palette,
      isQueueOpen,
      playFrom,
      playTrack,
      toggle,
      next,
      previous,
      seek,
      setVolume,
      toggleShuffle,
      cycleRepeat,
      setQueueOpen,
      getAudio,
      equalizer,
      setPlaybackRate,
      jumpTo,
      appendQueue,
      removeFromQueue,
      setWaveMode,
      setWaveMore,
    }),
    [
      track,
      queue,
      upNextQueue,
      addNext,
      removeUpNext,
      clearUpNext,
      index,
      isPlaying,
      loading,
      shuffle,
      repeat,
      volume,
      palette,
      isQueueOpen,
      playFrom,
      playTrack,
      toggle,
      next,
      previous,
      seek,
      setVolume,
      toggleShuffle,
      cycleRepeat,
      jumpTo,
      appendQueue,
      removeFromQueue,
      setWaveMode,
      setWaveMore,
    ],
  );

  const progressValue = useMemo(
    () => ({ progress, duration }),
    [progress, duration],
  );

  return (
    <PlayerContext.Provider value={value}>
      <ProgressContext.Provider value={progressValue}>{children}</ProgressContext.Provider>
    </PlayerContext.Provider>
  );
}

export function usePlayer(): PlayerContextValue {
  const context = useContext(PlayerContext);
  if (!context) throw new Error("usePlayer должен использоваться внутри PlayerProvider");
  return context;
}

export function usePlayerProgress(): ProgressValue {
  return useContext(ProgressContext);
}