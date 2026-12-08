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
import { parseTrackArtists } from "../lib/artists";
import { useEqualizer } from "../lib/useEqualizer";
import { useToast } from "./ToastContext";
import type { RGB, Track } from "../types";

export type RepeatMode = "off" | "all" | "one";
export type ShuffleMode = "off" | "normal" | "smart";

function isHttpUrl(s: string): boolean { return /^https?:\/\//i.test(s); }

function artistNameKey(artist: string): string {
  return artist.trim().toLowerCase().replace(/\s*[-–—]\s*(topic|vevo|official.*)$/i, "").replace(/\s+/g, " ");
}
function artistKeysForTrack(artist: string, title = ""): string[] {
  const parsed = parseTrackArtists(artist, title);
  const source = parsed.length > 0 ? parsed : [artist];
  return source.map(artistNameKey).filter(Boolean);
}
function artistMatches(artist: string, title: string, key: string): boolean { return artistKeysForTrack(artist, title).includes(key); }
function artistMatchesAny(artist: string, title: string, keys: string[]): boolean {
  if (keys.length === 0) return false;
  return artistKeysForTrack(artist, title).some((key) => keys.includes(key));
}
function trackKey(t: { artist: string; title: string }): string { return `${t.artist}::${t.title}`.toLowerCase().trim(); }

function notifyWaveSkip(t: Track): void {
  void api.waveRecord(t.artist, t.title, "skip", t.id).catch(() => undefined);
  window.dispatchEvent(new CustomEvent<Track>("aurora:wave-skip", { detail: t }));
}

/** `play()` aborted because `pause()` / a new `load()` interrupted it — harmless, never a red toast. */
function isAbortError(error: unknown): boolean {
  if (!error) return false;
  const name = (error as { name?: unknown }).name;
  const message = typeof error === "string" ? error : (error as { message?: unknown }).message;
  const msg = typeof message === "string" ? message : String(message ?? "");
  if (name === "AbortError") return true;
  const lower = msg.toLowerCase();
  return (
    lower.includes("interrupted by a call to pause") ||
    lower.includes("interrupted by a new load request") ||
    lower.includes("the play() request was interrupted") ||
    lower.includes("interrupted because the page was paused") ||
    lower.includes("aborterror") ||
    lower.includes("play() request was interrupted")
  );
}

/** `audio.play()` that swallows benign AbortError / pause-vs-load races; rethrows real failures. */
async function safePlay(audio: HTMLAudioElement): Promise<void> {
  try { await audio.play(); }
  catch (error) { if (isAbortError(error)) return; throw error; }
}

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

/** Junk the smart mixer must never insert: karaoke / covers / slowed / live rips. */
const SMART_JUNK_RE = /karaoke|cover|slowed|reverb|nightcore|\blive\b/i;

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
  shuffleMode: ShuffleMode;
  setShuffleMode: (mode: ShuffleMode) => void;
  repeat: RepeatMode;
  volume: number;
  /** Remembered volume before Mute (restored on Unmute); persisted `config.json`. */
  lastVolume: number;
  isMuted: boolean;
  toggleMute: () => void;
  setMuted: (muted: boolean) => void;
  palette: RGB[];
  isQueueOpen: boolean;
  playFrom: (queue: Track[], index: number, shuffleStart?: boolean) => void;
  playTrack: (track: Track, queue?: Track[]) => void;
  toggle: () => void;
  next: (crossfadeSecs?: number) => void;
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
  /** Remove current + remaining tracks by artist; insert replacements at current position and advance. */
  removeArtistAndReplace: (artist: string, replacements: Track[]) => void;
  /** Insert recommendations at the front of immediate up-next; returns count inserted. */
  addNextTracks: (tracks: Track[]) => number;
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

function readStoredLastVolume(): number { const raw=localStorage.getItem("aurora.lastVolume"); const v=Number(raw); return Number.isFinite(v) && v>0 ? Math.min(1,v):0.75; }

function readStoredRepeat(): RepeatMode {
  const raw = localStorage.getItem("aurora.repeat");
  return raw === "all" || raw === "one" ? raw : "off";
}

export function PlayerProvider({ children }: { children: ReactNode }) {
  const toast = useToast();
  const toastRef = useRef(toast.push);
  toastRef.current = toast.push;

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioARef = useRef<HTMLAudioElement | null>(null);
  const audioBRef = useRef<HTMLAudioElement | null>(null);
  const [audioEl, setAudioEl] = useState<HTMLAudioElement | null>(null);
  const [audioBEl, setAudioBEl] = useState<HTMLAudioElement | null>(null);
  const resolvedRef = useRef(new Map<string, string>());
  const retryStreamRef = useRef<Set<string>>(new Set());
  // Monotonic foreground-play id: every click bumps it, the Rust resolver drops
  // older `yt-dlp` results so quick track switching can never stall the last one.
  const playGenerationRef = useRef(0);
  const skippedTrackIds = useRef<Set<string>>(new Set()); // «Моя волна» silently skipped (session)
  const recordedListeningRef = useRef<string | null>(null); // count once per track after 30s
  const seekedCurrentTrackRef = useRef(false); // early-skip only if no rewind/seek on current track
  // crossfade (smooth transitions 1–12s, saved `config.json`)
  const crossfadeEnabledRef = useRef(false);
  const crossfadeDurationRef = useRef(4);
  const isCrossfadingRef = useRef(false);
  const activeChannelRef = useRef<"A" | "B">("A");
  const fadeTimerRef = useRef<number | null>(null);
  const prefetchTimerRef = useRef<number | null>(null);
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
    const safeValue = Array.isArray(value) ? value : [];
    queueRef.current = safeValue;
    setQueueState(safeValue);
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
  const [lastVolume, setLastVolumeState] = useState(readStoredLastVolume); const lastVolumeRef = useRef(lastVolume); lastVolumeRef.current=lastVolume;
  const [isMuted, setMutedState] = useState(() => readStoredVolume()===0); const mutedRef = useRef(isMuted); mutedRef.current=isMuted;

  const [shuffle, setShuffleState] = useState(
    () => localStorage.getItem("aurora.shuffle") === "1",
  );
  const shuffleRef = useRef(shuffle);
  shuffleRef.current = shuffle;
  const [shuffleMode, setShuffleModeState] = useState<ShuffleMode>(() => { const m=localStorage.getItem("aurora.shuffleMode"); return m==="normal"||m==="smart"||m==="off" ? m : (shuffle?"normal":"off"); });
  const shuffleModeRef = useRef(shuffleMode); shuffleModeRef.current=shuffleMode;

  const [repeat, setRepeatState] = useState<RepeatMode>(readStoredRepeat);
  const repeatRef = useRef(repeat);
  repeatRef.current = repeat;

  const [palette, setPaletteState] = useState<RGB[]>(() => fallbackPalette("aurora"));
  const paletteRef = useRef(palette);
  paletteRef.current = palette;
  const setPalette = useCallback((value: RGB[] | undefined | null) => {
    const incoming = Array.isArray(value) ? value : [];
    const safeValue = incoming.length > 0 ? incoming : fallbackPalette("aurora");
    paletteRef.current = safeValue;
    setPaletteState(safeValue);
  }, []);

  const [isQueueOpen, setQueueOpen] = useState(false);

  // «Моя волна» infinite-stream mode.
  const waveModeRef = useRef(false);
  const waveMoreRef = useRef<(() => void) | null>(null);

  const endedRef = useRef<() => void>(() => {});
  const nextRef = useRef<(crossfadeSecs?: number) => void>(() => {});
  const seekRef = useRef<(seconds: number) => void>(() => {});

  function hasNextTrack(): boolean {
    if (upNextRef.current.length > 0) return true;
    const q = queueRef.current; if (q.length === 0) return false;
    if (q.length === 1) return repeatRef.current !== "off";
    return true;
  }

  /** Fully stop a channel so it cannot keep playing or emit `ended` in the background. */
  const stopChannel = useCallback((el: HTMLAudioElement | null) => {
    if (!el) return;
    try {
      el.pause();
      el.currentTime = 0;
      el.removeAttribute("src");
      el.load();
    } catch { /* ignore */ }
  }, []);

  const clearFadeTimer = useCallback(() => {
    if (fadeTimerRef.current !== null) {
      window.clearTimeout(fadeTimerRef.current);
      fadeTimerRef.current = null;
    }
  }, []);

  /** Exactly one gain is audible at rest: active = 1, other = 0. */
  const resetGains = useCallback((active: "A" | "B") => {
    const eq = equalizerRef.current;
    if (!eq.audioContext) return;
    const now = eq.audioContext.currentTime;
    const pairs: Array<["A" | "B", GainNode | null]> = [["A", eq.gainA], ["B", eq.gainB]];
    for (const [which, gain] of pairs) {
      if (!gain) continue;
      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(which === active ? 1 : 0, now);
    }
  }, []);

  /** Low-frequency lookahead: warm the next TWO tracks, 500 ms apart. */
  const schedulePrefetch = useCallback((token: number) => {
    if (prefetchTimerRef.current !== null) window.clearTimeout(prefetchTimerRef.current);
    prefetchTimerRef.current = window.setTimeout(() => {
      prefetchTimerRef.current = null;
      if (token !== loadToken.current) return;
      // Queue up to two distinct upcoming tracks (upNext overrides playlist order).
      const upcoming: Track[] = [];
      for (const t of [...upNextRef.current, ...queueRef.current.slice(indexRef.current + 1)]) {
        if (!t || t.id === trackRef.current?.id) continue;
        if (upcoming.some((x) => x.id === t.id)) continue;
        upcoming.push(t);
        if (upcoming.length >= 2) break;
      }
      // One resolve at a time with a 500 ms gap: no parallel bursts that trip
      // YouTube bot checks, but the next two tracks are warm by the time they play.
      const warm = (i: number) => {
        if (i >= upcoming.length || token !== loadToken.current) return;
        const item = upcoming[i];
        if (resolvedRef.current.has(item.id) || skippedTrackIds.current.has(item.id)) {
          warm(i + 1);
          return;
        }
        void api.resolve(item.id, item.duration || undefined, playGenerationRef.current)
          .then((value) => { if (!isHttpUrl(value)) resolvedRef.current.set(item.id, value); })
          .catch(() => undefined)
          .finally(() => {
            if (i + 1 < upcoming.length && token === loadToken.current) {
              window.setTimeout(() => warm(i + 1), 500);
            }
          });
      };
      warm(0);
    }, 600);
  }, []);

  const crossfadeTo = useCallback(async (nextTrack: Track, secs = 4) => {
    const activeEl = audioRef.current ?? audioARef.current; if (!activeEl) return;
    const wasA = activeEl === audioARef.current;
    const inactiveEl = wasA ? audioBRef.current : audioARef.current;
    if (!inactiveEl) return;
    const eq = equalizerRef.current;
    const ctx = eq.audioContext; if (!ctx) return;
    const gainActive = wasA ? eq.gainA : eq.gainB;
    const gainInactive = wasA ? eq.gainB : eq.gainA;
    const token = ++loadToken.current;
    recordedListeningRef.current = null; seekedCurrentTrackRef.current = false;
    const fade = Math.max(0.1, Math.min(12, secs || 4));
    isCrossfadingRef.current = true;
    clearFadeTimer();

    // Switch the single source of truth immediately: only the NEW channel may
    // update `progress` / `duration` from now on. Reset the timer to 0 right away.
    audioRef.current = inactiveEl;
    activeChannelRef.current = wasA ? "B" : "A";
    setLoading(true); setTrack(nextTrack); setProgress(0); setDuration(nextTrack.duration || 0);

    // New channel starts silent; the old one keeps its current gain until the fade.
    if (gainInactive) {
      gainInactive.gain.cancelScheduledValues(ctx.currentTime);
      gainInactive.gain.setValueAtTime(0, ctx.currentTime);
    }

    api.palette(nextTrack.cover).then((colors)=>{ if(loadToken.current===token && Array.isArray(colors) && colors.length>0) setPalette(colors); }).catch(()=>undefined);
    api.mediaMetadata({ title:nextTrack.title, artist:nextTrack.artist, album:nextTrack.album, cover:nextTrack.cover, durationMs:Math.round((nextTrack.duration||0)*1000) }).catch(()=>undefined);

    try {
      let path = resolvedRef.current.get(nextTrack.id);
      if (!path) { path = await api.resolve(nextTrack.id, nextTrack.duration || undefined, ++playGenerationRef.current); if (!isHttpUrl(path)) resolvedRef.current.set(nextTrack.id,path); }
      if (token !== loadToken.current) return;
      const src = toAudioSrc(path);

      inactiveEl.pause(); inactiveEl.src = src; inactiveEl.currentTime = 0;
      inactiveEl.volume = volumeRef.current; inactiveEl.crossOrigin = "anonymous";
      await safePlay(inactiveEl);
      if (token !== loadToken.current) { inactiveEl.pause(); return; }

      const t0 = ctx.currentTime;
      void ctx.resume().catch(()=>undefined);
      if (gainActive) {
        gainActive.gain.cancelScheduledValues(t0);
        gainActive.gain.setValueAtTime(gainActive.gain.value, t0);
        gainActive.gain.linearRampToValueAtTime(0, t0 + fade);
      }
      if (gainInactive) {
        gainInactive.gain.cancelScheduledValues(t0);
        gainInactive.gain.setValueAtTime(0, t0);
        gainInactive.gain.linearRampToValueAtTime(1, t0 + fade);
      }
      setLoading(false); setPlaying(true); setProgress(0);
      schedulePrefetch(token);

      fadeTimerRef.current = window.setTimeout(() => {
        fadeTimerRef.current = null;
        if (loadToken.current !== token) return;
        // Hard-stop the old channel: no background audio, no phantom `ended`.
        stopChannel(activeEl);
        resetGains(activeChannelRef.current);
        isCrossfadingRef.current = false;
      }, fade * 1000);
    } catch (error) {
      if (token !== loadToken.current) return;
      if (isAbortError(error)) {
        // `play()` / `pause()` / `load()` race — harmless; don't toast.
        isCrossfadingRef.current = false;
        if (inactiveEl.paused) {
          audioRef.current = activeEl; activeChannelRef.current = wasA ? "A" : "B";
          stopChannel(inactiveEl); resetGains(activeChannelRef.current); // restore old audible channel
        } else resetGains(activeChannelRef.current);
        setLoading(false); return;
      }
      // Roll back to the channel that was already playing.
      audioRef.current = activeEl;
      activeChannelRef.current = wasA ? "A" : "B";
      stopChannel(inactiveEl);
      resetGains(activeChannelRef.current);
      isCrossfadingRef.current = false;
      setLoading(false);
    }
  }, [setDuration,setLoading,setPalette,setPlaying,setProgress,setTrack,clearFadeTimer,stopChannel,resetGains,schedulePrefetch]);

  const loadAndPlay = useCallback(
    async (nextTrack: Track, opts?: { crossfade?: number }) => {
      const audio = audioRef.current;
      if (!audio) return;

      // smooth transitions: dual-channel crossfade (fade out active + fade in inactive)
      const curDur = (Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : durationRef.current) || 0;
      const fadeSecs = (opts?.crossfade && opts.crossfade > 0) ? opts.crossfade : 0;
      const canFade = Boolean(opts?.crossfade && opts.crossfade > 0 && curDur > (opts.crossfade || 0) * 2);
      if (canFade && fadeSecs > 0 && audio.src && !audio.paused && equalizerRef.current.audioContext && (audioBRef.current || audioARef.current)) {
        await crossfadeTo(nextTrack, opts!.crossfade); return;
      }

      const token = ++loadToken.current; recordedListeningRef.current = null; seekedCurrentTrackRef.current = false;
      // Manual switch / hard transition: stop any fade and fully silence the other channel first.
      clearFadeTimer();
      isCrossfadingRef.current = false;
      const wasA = audio === audioARef.current;
      activeChannelRef.current = wasA ? "A" : "B";
      // Reset ONLY the inactive channel; never pause / touch `audio`, which is about to get `src`.
      stopChannel(wasA ? audioBRef.current : audioARef.current);
      resetGains(activeChannelRef.current);
      audio.currentTime = 0; // may still hold old `src`; harmless if empty
      setLoading(true);
      setPlaying(true); // mark playing first; `isPlaying` sync must not `pause()` the new active channel
      setTrack(nextTrack);
      setProgress(0);
      setDuration(nextTrack.duration || 0);

      const fallback = fallbackPalette(nextTrack.id);
      setPalette(fallback);

      api
        .palette(nextTrack.cover)
        .then((colors) => {
          if (loadToken.current === token && Array.isArray(colors) && colors.length > 0) setPalette(colors);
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
          const generation = ++playGenerationRef.current; // supersede older clicks immediately
          const resolvePromise = api.resolve(nextTrack.id, nextTrack.duration || undefined, generation);
          path = waveModeRef.current ? await withTimeout(resolvePromise, 5000) : await resolvePromise; // wave mode: max 5s
          // only cache local file paths for 0ms repeat; streams are re-resolved (TTL) + local fallback
          if (!isHttpUrl(path)) resolvedRef.current.set(nextTrack.id, path);
        }
        if (token !== loadToken.current) return;

        audio.src = toAudioSrc(path);
        audio.volume = volumeRef.current;
        audio.currentTime = 0;
        const playPromise = safePlay(audio); // swallow `AbortError` / `pause()` vs `play()` races
        if (waveModeRef.current) { await withTimeout(playPromise, 5000); } else { await playPromise; } // wave mode: max 5s
        if (token !== loadToken.current) {
          audio.pause();
          return;
        }
        setLoading(false);
        setPlaying(true);
        setProgress(0);
        retryStreamRef.current.delete(nextTrack.id);

        // Lookahead prefetch: next TWO tracks, 500 ms apart, after this one starts.
        schedulePrefetch(token);
      } catch (error) {
        if (token !== loadToken.current) return;
        if (isAbortError(error)) { setLoading(false); return; } // `play()` interrupted by pause/load — harmless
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

        const raw = errorMessage(error);
        if (raw.includes("STALE_REQUEST")) return; // superseded by a newer play request — stay silent
        if (raw.includes("NEED_COOKIES")) {
          // 18+ / bot check without cookies.txt — one tidy prompt, not a raw yt-dlp dump.
          toastRef.current(
            "Трек недоступен без входа в YouTube (18+). Авторизуйтесь в Настройках",
            "error",
            { label: "Настройки", onClick: () => window.dispatchEvent(new Event("aurora:open-settings")) },
          );
          return;
        }
        const msg = humanizeError(raw);
        if (/Не найдено на YouTube|Не удалось получить аудио|timeout/.test(msg)) { skippedTrackIds.current.add(nextTrack.id); return; }
        toastRef.current(msg, "error");
      }
    },
    [setDuration, setLoading, setPalette, setPlaying, setProgress, setTrack, setQueue, setIndex, crossfadeTo, clearFadeTimer, resetGains, schedulePrefetch],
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

  const recordCurrentOutcome = useCallback((kind: "skipped" | "completed") => {
    const t=trackRef.current; if(!t) return; const active=audioRef.current; const cur=active?.currentTime ?? progressRef.current; const total=durationRef.current || t.duration || active?.duration || 0; const d=new Date(); const month=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}`;
    if(kind==="skipped" && !(cur<15 && !seekedCurrentTrackRef.current)) return; if(kind==="completed" && !(total>0 && cur/total>0.7)) return;
    void api.recordListening({artist:t.artist,title:t.title,trackId:t.id,month,seconds:Math.floor(cur),wave:waveModeRef.current,kind}).catch(()=>undefined);
  }, []);

  // "Следующий трек" / auto-advance: strictly follow the current queue order.
  // When Shuffle is on, `queue` IS the Fisher-Yates shuffled queue (no random-on-the-fly).
  const next = useCallback((crossfadeSecs?: number) => {
    const leaving = queueRef.current[indexRef.current] ?? trackRef.current;
    if (waveModeRef.current && leaving && progressRef.current < 15 && !seekedCurrentTrackRef.current) notifyWaveSkip(leaving);
    recordCurrentOutcome("completed"); recordCurrentOutcome("skipped"); // full listen + early-skip tracking
    const currentQueue = queueRef.current;
    const upNext = upNextRef.current;
    const fade = crossfadeSecs ?? (crossfadeEnabledRef.current ? 0.4 : undefined); // manual «Следующий» micro-crossfade 0.4s; auto uses N
    if (upNext.length > 0) { const t = upNext[0]; upNextRef.current = upNext.slice(1); setUpNextQueueState(upNextRef.current); void loadAndPlay(t, { crossfade: fade }); return; }
    if (currentQueue.length === 0) return;
    let target = indexRef.current + 1;
    if (target >= currentQueue.length) {
      if (waveModeRef.current) { waveMoreRef.current?.(); return; } // infinite wave: ask for more, don't wrap
      target = 0;
    }
    setIndex(target);
    void loadAndPlay(currentQueue[target], { crossfade: fade });
  }, [loadAndPlay, setIndex, recordCurrentOutcome]);
  nextRef.current = next;

  const previous = useCallback(() => {
    const leaving = queueRef.current[indexRef.current] ?? trackRef.current;
    if (waveModeRef.current && leaving && progressRef.current < 15 && !seekedCurrentTrackRef.current) notifyWaveSkip(leaving);
    recordCurrentOutcome("completed"); recordCurrentOutcome("skipped");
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
  }, [loadAndPlay, setIndex, recordCurrentOutcome]);

  const seek = useCallback(
    (seconds: number) => {
      const audio = audioRef.current;
      const max = durationRef.current || audio?.duration || 0;
      const clamped = Math.min(Math.max(0, seconds), max > 0 ? max : seconds);
      seekedCurrentTrackRef.current = true; // early-skip only applies if no rewind
      if (audio && Number.isFinite(clamped)) {
        audio.currentTime = clamped;
      }
      // Manual seek during a fade: finish it immediately so the old channel is silent.
      if (isCrossfadingRef.current) {
        clearFadeTimer();
        const channel = activeChannelRef.current;
        stopChannel(channel === "A" ? audioBRef.current : audioARef.current);
        resetGains(channel);
        isCrossfadingRef.current = false;
      }
      setProgress(clamped);
      api.mediaProgress(Math.round(clamped * 1000)).catch(() => undefined);
    },
    [setProgress, clearFadeTimer, stopChannel, resetGains],
  );
  seekRef.current = seek;

  const toggle = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !trackRef.current) return;
    if (loadingRef.current) return;
    if (audio.paused) {
      safePlay(audio).catch((error) => {
        if (isAbortError(error)) return; // `pause()` / new load raced `play()` — harmless
        setLoading(false);
        toastRef.current(humanizeError(errorMessage(error)), "error");
      });
    } else {
      audio.pause();
    }
  }, []);

  const setVolume = useCallback((value: number) => {
    const clamped = Math.min(1, Math.max(0, value)); setVolumeState(clamped); localStorage.setItem("aurora.volume", String(clamped));
    if(clamped>0){ lastVolumeRef.current=clamped; setLastVolumeState(clamped); localStorage.setItem("aurora.lastVolume", String(clamped)); }
    mutedRef.current=clamped===0; setMutedState(clamped===0);
    void api.setVolumeState(lastVolumeRef.current, clamped===0).catch(()=>undefined); // `config.json`
    if (audioRef.current) audioRef.current.volume = clamped; if (audioARef.current) audioARef.current.volume = clamped; if (audioBRef.current) audioBRef.current.volume = clamped;
  }, []);

  const setMuted = useCallback((muted: boolean) => { if(muted){ if(volumeRef.current>0){lastVolumeRef.current=volumeRef.current;setLastVolumeState(volumeRef.current);localStorage.setItem("aurora.lastVolume",String(volumeRef.current));} setVolume(0); } else { setVolume(lastVolumeRef.current>0?lastVolumeRef.current:0.75); } }, []);
  const toggleMute = useCallback(() => { if (mutedRef.current || volumeRef.current===0) { const restore=lastVolumeRef.current>0?lastVolumeRef.current:0.75; setVolume(restore); } else { lastVolumeRef.current=volumeRef.current;setLastVolumeState(volumeRef.current);localStorage.setItem("aurora.lastVolume",String(volumeRef.current)); setVolume(0); } }, []);
  const toggleMuteRef = useRef(toggleMute); toggleMuteRef.current=toggleMute;
  useEffect(()=>{ void api.getVolumeState().then((s)=>{ if(s.lastVolume>0){lastVolumeRef.current=s.lastVolume;setLastVolumeState(s.lastVolume);localStorage.setItem("aurora.lastVolume",String(s.lastVolume));} }).catch(()=>undefined); },[]);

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

  // «Умное перемешивание»: weighted Fisher-Yates + 1 recommendation per 2–3 source tracks.
  const enableSmartShuffle = useCallback(async () => {
    const originalAll = (originalQueueRef.current.length > 0 ? originalQueueRef.current : queueRef.current).slice();
    const original = originalAll.filter((t) => !t.smartInserted);
    originalQueueRef.current = original; if (original.length===0) return;
    const currentId = trackRef.current?.id; const currentTrack = currentId ? original.find((t)=>t.id===currentId) ?? trackRef.current : original[0];
    const key = (t: Track) => `${t.artist}::${t.title}`.toLowerCase().trim(); const ids=new Set(original.map((t)=>t.id)); const keys=new Set(original.map(key));
    const rest = original.filter((t) => t.id!==currentTrack?.id);
    // scoring from local listening history + likes
    let events: { artist:string; title:string; kind?:string; at?:number }[] = []; try { events = await api.listeningEvents(); } catch { /* offline */ }
    const score = new Map<string,number>(); const now=Date.now()/1000;
    for (const e of events) { const k=key(e as Track); const kind=e.kind??""; let s=kind==="completed"||kind==="like"||kind==="listening" ? 1.2 : kind==="skipped" ? -1 : 0.3; if((e.at??0)>0 && now-(e.at??0) < 14*86400) s+=0.3; score.set(k,(score.get(k)??0)+s); }
    try { const prof=await api.waveProfile(); for(const t of prof.likedTracks??[]) score.set(key(t as Track),(score.get(key(t as Track))??0)+1.5); } catch { /* ignore */ }
    const shuffled = fisherYates(rest);
    shuffled.sort((a,b)=>((score.get(key(b))??0)-(score.get(key(a))??0)) * 0.35 + (Math.random()-0.5)); // weighted shuffle, not plain random-on-the-fly
    const source = currentTrack ? [currentTrack, ...shuffled.filter((t)=>t.id!==currentTrack.id)] : shuffled;

    // recommendations: 8–12 smart picks, inserted after EVERY 2 source tracks.
    let recs: Track[] = [];
    try {
      const seedArtist = currentTrack?.artist || original[0]?.artist || ""; const exclude=[...keys,...original.map(key)];
      const recCount = Math.min(12, Math.max(8, Math.ceil(original.length / 4)));
      const generated = await api.waveGenerate({character:"Всё подряд",mood:"",activity:"",language:"Все"}, seedArtist ? {kind:"artist",artist:seedArtist,title:"",trackId:""} : null, recCount, exclude);
      recs = generated.filter((t)=>!ids.has(t.id)&&!keys.has(key(t))&&!SMART_JUNK_RE.test(`${t.title} ${t.artist}`)).map((t)=>({...t,smartInserted:true}));
    } catch { /* recommendations best-effort; still smart-shuffle local */ }

    const working: Track[] = []; let recIdx=0; let since=0; const sourceRest = source.slice(currentTrack?1:0); if(currentTrack) working.push(currentTrack);
    for (let i=0;i<sourceRest.length;i++) { working.push(sourceRest[i]); since++; if(since>=2 && recIdx<recs.length){ working.push(recs[recIdx++]); since=0; } }
    // Leftover recommendations go to the tail so the smart mix never loses them.
    while (recIdx < recs.length) working.push(recs[recIdx++]);
    setQueue(working); setIndex(0); // currently playing track remains first; source order restored on off
  }, [setIndex,setQueue]);

  const setShuffleMode = useCallback((mode: ShuffleMode) => {
    const prev=shuffleModeRef.current; if(prev===mode) return; shuffleModeRef.current=mode; localStorage.setItem("aurora.shuffleMode",mode); localStorage.setItem("aurora.shuffle",mode==="off"?"0":"1"); shuffleRef.current=mode!=="off"; setShuffleModeState(mode); setShuffleState(mode!=="off");
    if(mode==="off") disableShuffle(); else if(mode==="normal") enableShuffle(); else void enableSmartShuffle();
  }, [disableShuffle,enableShuffle,enableSmartShuffle]);

  const toggleShuffle = useCallback(() => { setShuffleMode(shuffleModeRef.current==="off" ? "normal" : "off"); }, [setShuffleMode]);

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
        void safePlay(audio).catch((error) => {
          if (isAbortError(error)) return; // `pause()` / `load()` raced `play()` — harmless
          toastRef.current(humanizeError(errorMessage(error)), "error");
        });
      }
      return;
    }
    if (waveModeRef.current) {
      // infinite wave: never stop at the end; fetch more + advance
      waveMoreRef.current?.();
      nextRef.current();
      return;
    }
    if (shuffleModeRef.current === "smart" && indexRef.current >= currentQueue.length - 1) {
      // Smart Shuffle never dead-ends: append a fresh batch of recommendations
      // to the tail (marked ✨ in the queue), then keep going.
      const seed = trackRef.current;
      const known = new Set(currentQueue.map((t) => `${t.artist}::${t.title}`.toLowerCase().trim()));
      void api
        .waveGenerate(
          { character: "Всё подряд", mood: "", activity: "", language: "Все" },
          seed ? { kind: "artist", artist: seed.artist, title: "", trackId: "" } : null,
          6,
          [...known],
        )
        .then((more) => {
          const fresh = (Array.isArray(more) ? more : [])
            .filter((t) => {
              const k = `${t.artist}::${t.title}`.toLowerCase().trim();
              if (known.has(k)) return false;
              if (SMART_JUNK_RE.test(`${t.title} ${t.artist}`)) return false;
              known.add(k);
              return true;
            })
            .map((t) => ({ ...t, smartInserted: true }));
          if (fresh.length > 0) setQueue([...queueRef.current, ...fresh]);
          nextRef.current();
        })
        .catch(() => nextRef.current());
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
    const audio = new Audio(); const audioB = new Audio(); // audioA + audioB crossfade channels
    audio.preload = "auto"; audioB.preload = "auto"; audio.crossOrigin = "anonymous"; audioB.crossOrigin = "anonymous";
    audio.volume = volumeRef.current; audioB.volume = volumeRef.current; audioB.pause();
    setAudioEl(audio); setAudioBEl(audioB); audioRef.current = audio; audioARef.current = audio; audioBRef.current = audioB;

    const onTime = (event?: Event) => {
      if (event?.target && event.target !== audioRef.current) return;
      const active = audioRef.current ?? audio;
      const raw = active.currentTime || 0;
      // Never show `currentTime` past the real duration (`5:00 из 3:00`).
      const known = Number.isFinite(active.duration) && active.duration > 0 ? active.duration : durationRef.current;
      const cur = known > 0 ? Math.min(raw, known) : raw;
      setProgress(cur);
      // listening stats: count a track once if it played >30 seconds
      const t = trackRef.current;
      if (t && cur >= 30 && recordedListeningRef.current !== t.id) {
        recordedListeningRef.current = t.id; const d = new Date();
        void api.recordListening({ artist:t.artist, title:t.title, trackId:t.id, month:`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}`, seconds:Math.max(30,Math.floor(cur)), wave:waveModeRef.current }).catch(()=>undefined);
      }
      // trigger crossfade N seconds before end when enabled + next track available
      const dur = active.duration || durationRef.current || 0; const remaining = dur > 0 ? dur - cur : Infinity;
      if (crossfadeEnabledRef.current && !isCrossfadingRef.current && dur > crossfadeDurationRef.current * 2 && remaining > 0.05 && remaining <= crossfadeDurationRef.current && hasNextTrack()) {
        isCrossfadingRef.current = true; nextRef.current(crossfadeDurationRef.current); // `next` uses crossfade + matching fade
      }
    };
    const onDuration = (event?: Event) => {
      if (event?.target && event.target !== audioRef.current) return;
      const active = audioRef.current ?? audio;
      if (Number.isFinite(active.duration) && active.duration > 0) {
        setDuration(active.duration);
        if (progressRef.current > active.duration) setProgress(active.duration);
      }
    };
    const onPlay = (event?: Event) => { if (event?.target && event.target !== audioRef.current) return; setPlaying(true); };
    const onPause = (event?: Event) => { if (event?.target && event.target !== audioRef.current) return; setPlaying(false); };
    const onEnded = (event?: Event) => { if (event?.target && event.target !== audioRef.current) return; if (isCrossfadingRef.current) return; endedRef.current(); };
    const onError = (event?: Event) => {
      const failed = (event?.target as HTMLAudioElement | null) ?? audio; if (!failed.src) return; if (event?.target && event.target !== audioRef.current) return;
      const mediaErr = failed.error;
      // `MEDIA_ERR_ABORTED` / `AbortError`: `pause()` / new `load()` interrupted `play()` — harmless.
      if (mediaErr?.code === 1 || isAbortError(mediaErr) || isAbortError(mediaErr?.message)) return;
      setLoading(false); setPlaying(false);
      if (waveModeRef.current) return;
      const t = trackRef.current;
      if (t && isHttpUrl(failed.src) && !retryStreamRef.current.has(t.id)) { retryStreamRef.current.add(t.id); void api.invalidateStream(t.id).catch(() => undefined); resolvedRef.current.delete(t.id); void loadAndPlay(t); return; }
      toastRef.current("Не удалось воспроизвести аудиофайл.", "error");
    };

    for (const el of [audio, audioB]) { el.addEventListener("timeupdate", onTime); el.addEventListener("loadedmetadata", onDuration); el.addEventListener("durationchange", onDuration); el.addEventListener("play", onPlay); el.addEventListener("pause", onPause); el.addEventListener("ended", onEnded); el.addEventListener("error", onError); }
    const cleanup = (el: HTMLAudioElement) => { el.pause(); el.removeAttribute("src"); el.load(); el.removeEventListener("timeupdate", onTime); el.removeEventListener("loadedmetadata", onDuration); el.removeEventListener("durationchange", onDuration); el.removeEventListener("play", onPlay); el.removeEventListener("pause", onPause); el.removeEventListener("ended", onEnded); el.removeEventListener("error", onError); };
    return () => { cleanup(audio); cleanup(audioB); if (audioRef.current === audio || audioRef.current === audioB) audioRef.current = null; if (audioARef.current === audio) audioARef.current = null; if (audioBRef.current === audioB) audioBRef.current = null; };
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
  const setPlaybackRate = useCallback((rate: number) => { if (audioRef.current) audioRef.current.playbackRate = rate; if (audioBRef.current) audioBRef.current.playbackRate = rate; }, []);

  const equalizer = useEqualizer(audioEl, audioBEl); // audioA + audioB crossfade channels -> shared EQ + analyser
  const equalizerRef = useRef(equalizer); equalizerRef.current = equalizer;

  // load persisted `config.json` crossfade settings
  useEffect(() => {
    const load = () => void api.getCrossfade().then((c) => { crossfadeEnabledRef.current = !!c.crossfade; crossfadeDurationRef.current = Math.max(1, Math.min(12, c.crossfadeDuration || 4)); }).catch(() => undefined);
    load(); window.addEventListener("aurora:crossfade-changed", load); return () => window.removeEventListener("aurora:crossfade-changed", load);
  }, []);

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

  const removeArtistAndReplace = useCallback((artist: string, replacements: Track[]) => {
    const dislikedKeys = artistKeysForTrack(artist); if (dislikedKeys.length === 0) return;
    const notDisliked = (t: Track) => !artistMatchesAny(t.artist, t.title, dislikedKeys);
    // Filter immediate up-next + shuffle source + remaining queue, not just one snapshot.
    upNextRef.current = upNextRef.current.filter(notDisliked); setUpNextQueueState(upNextRef.current);
    originalQueueRef.current = originalQueueRef.current.filter(notDisliked);
    const current = queueRef.current.slice();
    const cur = indexRef.current;
    if (current.length === 0) return;
    const before = current.slice(0, cur);
    const after = current.slice(cur + 1).filter((t) => !artistMatchesAny(t.artist, t.title, dislikedKeys));
    // Prevent duplicate replacements against kept items.
    const keptKeys = new Set<string>([...before.map(trackKey), ...after.map(trackKey)]);
    const inserted: Track[] = [];
    for (const t of replacements) {
      if (!t.artist || !t.title) continue;
      if (artistMatchesAny(t.artist, t.title, dislikedKeys)) continue;
      const k = trackKey(t); if (keptKeys.has(k) || inserted.some((x) => trackKey(x) === k)) continue;
      inserted.push(t);
    }
    const nextQueue = [...before, ...inserted, ...after];
    const nextIndex = cur;
    const nextTrack = nextQueue[nextIndex];
    setQueue(nextQueue);
    if (nextTrack) { setIndex(nextIndex); void loadAndPlay(nextTrack); return; }
    setIndex(Math.max(0, Math.min(cur, nextQueue.length - 1)));
    stopChannel(audioRef.current); setPlaying(false); setProgress(0);
    void (waveModeRef.current ? waveMoreRef.current?.() : null);
  }, [loadAndPlay, setIndex, setProgress, setPlaying, setQueue, stopChannel]);

  const setWaveMode = useCallback((on: boolean) => { waveModeRef.current = on; if (on) skippedTrackIds.current.clear(); }, []);
  const setWaveMore = useCallback((handler: (() => void) | null) => { waveMoreRef.current = handler; }, []);

  const addNext = useCallback((track: Track) => {
    upNextRef.current = [...upNextRef.current, track]; setUpNextQueueState(upNextRef.current);
  }, []);

  const addNextTracks = useCallback((tracks: Track[]): number => {
    if (tracks.length === 0) return 0;
    const seen = new Set(upNextRef.current.map(trackKey));
    const current = trackRef.current; if (current) seen.add(trackKey(current));
    for (const t of queueRef.current) seen.add(trackKey(t));
    const fresh: Track[] = [];
    for (const t of tracks) {
      if (!t.artist || !t.title) continue;
      const k = trackKey(t); if (seen.has(k)) continue;
      seen.add(k); fresh.push(t);
    }
    if (fresh.length === 0) return 0;
    // Put recommendations at the FRONT of immediate up-next, preserving remaining up-next.
    upNextRef.current = [...fresh, ...upNextRef.current]; setUpNextQueueState(upNextRef.current);
    return fresh.length;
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
      shuffleMode,
      setShuffleMode,
      repeat,
      volume,
      lastVolume,
      isMuted,
      toggleMute,
      setMuted,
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
      removeArtistAndReplace,
      addNextTracks,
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
      shuffleMode,
      setShuffleMode,
      repeat,
      volume,
      lastVolume,
      isMuted,
      toggleMute,
      setMuted,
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
      removeArtistAndReplace,
      addNextTracks,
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