/**
 * Ленивые метаданные трека (все исполнители + альбом) из бэкенда.
 *
 * YouTube отдаёт только канал-загрузчик, поэтому фиты восстанавливаются из
 * Deezer / Apple iTunes (RU) в `track_metadata` и кешируются на диск в Rust.
 * Здесь — общий in-memory кэш + подписки, чтобы каждая строка таблицы,
 * PlayerDock, очередь и «Моя волна» показывали всех артистов без дублей
 * сетевых запросов. Запросы ограничены 3 параллельными и лёгким дебаунсом,
 * поэтому виртуализированный скролл не создаёт шторм вызовов.
 */

import { useEffect, useRef, useState } from "react";
import { api, type TrackMeta } from "./api";

const MAX_CONCURRENT = 3;
const DEBOUNCE_MS = 140;
const RETRY_AFTER_MS = 30 * 60 * 1000;

const cache = new Map<string, TrackMeta>();
const failedAt = new Map<string, number>();
const inflight = new Map<string, Promise<TrackMeta>>();
const listeners = new Set<() => void>();
let active = 0;

interface Waiter { run: () => void }
const waiters: Waiter[] = [];

function pump() {
  while (active < MAX_CONCURRENT && waiters.length > 0) {
    const next = waiters.shift();
    next?.run();
  }
}

export function trackMetaKey(artist: string | null | undefined, title: string | null | undefined): string {
  return `${(artist ?? "").trim().toLowerCase()}::${(title ?? "").trim().toLowerCase()}`;
}

export function getTrackMeta(artist: string | null | undefined, title: string | null | undefined): TrackMeta | undefined {
  if (!artist || !title) return undefined;
  return cache.get(trackMetaKey(artist, title));
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

function publish(key: string, meta: TrackMeta) {
  cache.set(key, meta);
  listeners.forEach((cb) => cb());
}

function enqueue<T>(job: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    waiters.push({
      run: () => {
        active += 1;
        job()
          .then(resolve, reject)
          .finally(() => { active -= 1; pump(); });
      },
    });
    pump();
  });
}

export function loadTrackMeta(artist: string, title: string): Promise<TrackMeta> {
  const a = artist.trim();
  const t = title.trim();
  const key = trackMetaKey(a, t);
  const hit = cache.get(key);
  if (hit) return Promise.resolve(hit);
  const running = inflight.get(key);
  if (running) return running;
  const failed = failedAt.get(key);
  if (failed && Date.now() - failed < RETRY_AFTER_MS) {
    return Promise.resolve({ album: "", artists: [], cover: "" });
  }
  const job = enqueue(() => api.trackMetadata(a, t))
    .then((meta) => {
      const safe: TrackMeta = {
        album: typeof meta?.album === "string" ? meta.album : "",
        artists: Array.isArray(meta?.artists) ? meta.artists.filter((n): n is string => typeof n === "string" && n.trim().length > 0) : [],
        cover: typeof meta?.cover === "string" ? meta.cover : "",
      };
      publish(key, safe);
      return safe;
    })
    .catch(() => {
      failedAt.set(key, Date.now());
      return { album: "", artists: [], cover: "" } as TrackMeta;
    })
    .finally(() => { inflight.delete(key); });
  inflight.set(key, job);
  return job;
}

/**
 * Метаданные для одного трека. Возвращает `undefined`, пока ответ не пришёл
 * (тогда `ArtistLinks` продолжает показывать имена, разобранные из title).
 */
export function useTrackMeta(
  artist: string | null | undefined,
  title: string | null | undefined,
): TrackMeta | undefined {
  const key = trackMetaKey(artist, title);
  const [meta, setMeta] = useState<TrackMeta | undefined>(() => cache.get(key));
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!artist || !title) { setMeta(undefined); return; }
    const cached = cache.get(key);
    if (cached) { setMeta(cached); return; }
    setMeta(undefined);
    let alive = true;
    const unsubscribe = subscribe(() => {
      const next = cache.get(key);
      if (alive && next) setMeta(next);
    });
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      void loadTrackMeta(artist, title).then((result) => {
        if (alive && (result.artists.length > 0 || result.album)) setMeta(result);
      });
    }, DEBOUNCE_MS);
    return () => {
      alive = false;
      unsubscribe();
      if (timerRef.current !== null) { window.clearTimeout(timerRef.current); timerRef.current = null; }
    };
  }, [artist, title, key]);

  return meta;
}
