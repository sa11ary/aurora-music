import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createClient, type RealtimeChannel, type SupabaseClient } from "@supabase/supabase-js";
import { api } from "../lib/api";
import { usePlayer } from "./PlayerContext";
import type { Track } from "../types";

const DRIFT_TOLERANCE_S = 0.3; // 300 ms
const HEARTBEAT_MS = 4000; // every 4 s
const PREPARE_LEAD_MS = 1800; // startAtHostTime = now + 1.8s

type ControlMode = "all" | "host";

interface JamMember { userId: string; name: string }

interface JamContextValue {
  ready: boolean;
  active: boolean;
  code: string | null;
  isHost: boolean;
  members: JamMember[];
  controlMode: ControlMode;
  latencyMs: number;
  connStatus: string;
  connError: string | null;
  sessionId: string;
  clockOffset: number;
  supabaseUrl: string;
  supabaseAnonKey: string;
  setSupabaseConfig: (url: string, anonKey: string) => Promise<void>;
  createRoom: () => void;
  joinRoom: (code: string) => void;
  leaveRoom: () => void;
  setControlMode: (mode: ControlMode) => void;
  copyCode: () => Promise<void>;
  // broadcast hooks (no-ops when inactive / not allowed)
  notifyPlay: () => void;
  notifyPause: () => void;
  notifySeek: (seconds: number) => void;
  notifyTrackChange: (track: Track, opts?: { prepare?: boolean }) => void;
  notifyQueueAdd: (track: Track) => void;
  notifyQueueSync: (queue: Track[], index: number) => void;
  canControl: () => boolean;
}

const JamContext = createContext<JamContextValue | null>(null);

function normalizeSupabaseUrl(url: string): string {
  let u = url.trim().replace(/dvagvhkccssqeogoihx\.supabase\.co/gi, "dvagvhkccssqceogoihx.supabase.co");
  u = u.replace(/\/rest\/v1\/?$/i, "");
  u = u.replace(/\/+$/, "");
  return u;
}

function randomCode(): string {
  const n = Math.floor(1000 + Math.random() * 9000);
  return `AURORA-${n}`;
}
const DEFAULT_SUPABASE_URL = "https://dvagvhkccssqceogoihx.supabase.co";
const DEFAULT_SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImR2YWd2aGtjY3NzcWNlb2dvaWh4Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY1ODQ5MDQsImV4cCI6MjExMjE2MDkwNH0.urqFCgMPdVhU_VuxH-Y7w7hOjjaXyEOOlLICMn3jMes";

const SESSION_ID: string = (typeof crypto !== "undefined" && crypto.randomUUID) ? crypto.randomUUID() : `s-${Math.random().toString(36).slice(2)}-${Date.now()}`; // per-window, in-memory only

function loadOrCreateUser(): { userId: string; name: string } {
  let name = localStorage.getItem("aurora.jam.name");
  if (!name) { name = `Гость ${Math.floor(100 + Math.random() * 900)}`; localStorage.setItem("aurora.jam.name", name); }
  return { userId: SESSION_ID, name };
}

export function JamProvider({ children }: { children: ReactNode }) {
  const identityRef = useRef(loadOrCreateUser());

  const player = usePlayer(); const playerRef = useRef(player); playerRef.current = player;

  const [supabaseUrl, setSupabaseUrl] = useState(DEFAULT_SUPABASE_URL);
  const [supabaseAnonKey, setSupabaseAnonKey] = useState(DEFAULT_SUPABASE_ANON_KEY);
  const [active, setActive] = useState(false);
  const [code, setCode] = useState<string | null>(null);
  const [isHost, setIsHost] = useState(false);
  const [members, setMembers] = useState<JamMember[]>([]);
  const [controlMode, setControlModeState] = useState<ControlMode>("all");
  const [latencyMs, setLatencyMs] = useState(0);
  const [connStatus, setConnStatus] = useState<string>("idle");
  const [connError, setConnError] = useState<string | null>(null);
  const [clockOffset, setClockOffset] = useState(0);
  const clockOffsetRef = useRef(0); clockOffsetRef.current = clockOffset;
  const isHostRef = useRef(isHost); isHostRef.current = isHost;
  const controlModeRef = useRef(controlMode); controlModeRef.current = controlMode;
  const activeRef = useRef(active); activeRef.current = active;
  const supabaseRef = useRef<SupabaseClient | null>(null);
  const channelRef = useRef<RealtimeChannel | null>(null);
  const applyingRemoteRef = useRef(false);
  const suppressHeartbeatUntilRef = useRef(0); // suppress HEARTBEAT rollback for 2.5s
  const heartbeatTimer = useRef<number | undefined>(undefined);
  const prepareTimers = useRef<number[]>([]);

  const ready = (supabaseUrl.trim() || DEFAULT_SUPABASE_URL).length > 0 && ((supabaseAnonKey.trim() && !supabaseAnonKey.startsWith("sb_publishable_") ? supabaseAnonKey.trim() : DEFAULT_SUPABASE_ANON_KEY)).length > 0;

  useEffect(() => { void api.getSupabaseConfig().then((c) => { const savedUrl = normalizeSupabaseUrl(c.supabaseUrl ?? "");
    const savedKey = c.supabaseAnonKey ?? "";
    setSupabaseUrl(savedUrl && !savedUrl.includes("sb_publishable_") ? savedUrl : DEFAULT_SUPABASE_URL);
    setSupabaseAnonKey(savedKey && !savedKey.startsWith("sb_publishable_") ? savedKey : DEFAULT_SUPABASE_ANON_KEY); }).catch(() => undefined); }, []);

  const setSupabaseConfig = useCallback(async (url: string, anonKey: string) => {
    const cleanUrl = normalizeSupabaseUrl(url); setSupabaseUrl(cleanUrl || DEFAULT_SUPABASE_URL); setSupabaseAnonKey(anonKey.startsWith("sb_publishable_") ? DEFAULT_SUPABASE_ANON_KEY : (anonKey.trim() || DEFAULT_SUPABASE_ANON_KEY));
    await api.setSupabaseConfig(normalizeSupabaseUrl(url) || DEFAULT_SUPABASE_URL, anonKey.startsWith("sb_publishable_") ? DEFAULT_SUPABASE_ANON_KEY : (anonKey.trim() || DEFAULT_SUPABASE_ANON_KEY)).catch(() => undefined);
  }, []);

  const send = useCallback((event: string, payload: unknown) => {
    const ch = channelRef.current; if (!ch) return;
    const body = (payload && typeof payload === "object") ? { ...(payload as object), senderId: SESSION_ID } : { senderId: SESSION_ID, value: payload };
    void ch.send({ type: "broadcast", event, payload: body });
  }, []);

  const canControl = useCallback(() => {
    if (!activeRef.current) return true;
    return controlModeRef.current === "all" || isHostRef.current;
  }, []);

  // ---- clock sync ----
  const measureClock = useCallback(() => {
    const ch = channelRef.current; if (!ch) return;
    const t0 = Date.now();
    // PING -> host PONG
    void ch.send({ type: "broadcast", event: "PING", payload: { t0, from: SESSION_ID, senderId: SESSION_ID } });
    // respond to PING handled in subscription; PONG handler below computes offset.
    const _t = t0; void _t;
  }, []);

  // ---- remote application ----
  const audioNow = () => playerRef.current.getAudio();

  const remotePlay = useCallback((position?: number) => {
    const a = audioNow(); if (!a) return; applyingRemoteRef.current = true;
    if (typeof position === "number") a.currentTime = position;
    void a.play().catch(() => undefined); setTimeout(() => { applyingRemoteRef.current = false; }, 50);
  }, []);
  const remotePause = useCallback((position?: number) => {
    const a = audioNow(); if (!a) return; applyingRemoteRef.current = true;
    if (typeof position === "number") a.currentTime = position; a.pause(); setTimeout(() => { applyingRemoteRef.current = false; }, 50);
  }, []);
  const remoteSeek = useCallback((seconds: number) => { const a = audioNow(); applyingRemoteRef.current = true; suppressHeartbeatUntilRef.current = Date.now() + 2500; suppressHeartbeatUntilRef.current = Date.now() + 2500; playerRef.current.seek(seconds); if (a) a.currentTime = seconds; setTimeout(() => { applyingRemoteRef.current = false; }, 50); }, []);
  const remoteSetRate = useCallback((rate: number) => { const a = audioNow(); if (a) a.playbackRate = rate; }, []);

  const hostTime = useCallback(() => Date.now() + clockOffsetRef.current, []);

  const scheduleStart = useCallback((startAtHostTime: number) => {
    const a = audioNow(); if (!a) return;
    a.pause(); a.currentTime = 0;
    const delay = Math.max(0, startAtHostTime - hostTime());
    const id = window.setTimeout(() => { a.playbackRate = 1; void a.play().catch(() => undefined); }, delay);
    prepareTimers.current.push(id);
  }, [hostTime]);

  const applyPrepareTrack = useCallback((payload: { videoId: string; title: string; artist: string; cover: string; duration: number; startAtHostTime: number }) => {
    const track: Track = { id: payload.videoId, title: payload.title, artist: payload.artist, album: "", cover: payload.cover, duration: payload.duration };
    applyingRemoteRef.current = true; suppressHeartbeatUntilRef.current = Date.now() + 2500;
    // pre-buffer through yt-dlp BEFORE the scheduled start, paused at 0:00
    void api.resolve(payload.videoId).catch(() => undefined);
    playerRef.current.playFrom([track], 0);
    const a = audioNow();
    const pauseWhenReady = () => { const el = audioNow(); if (!el) return; el.pause(); el.currentTime = 0; scheduleStart(payload.startAtHostTime); };
    if (a) { a.pause(); a.currentTime = 0; }
    // let resolution + buffering finish, then schedule exact start
    window.setTimeout(pauseWhenReady, 250);
    window.setTimeout(() => { applyingRemoteRef.current = false; }, PREPARE_LEAD_MS + 500);
  }, [scheduleStart]);

  const applySyncState = useCallback((payload: { track?: Track | null; position?: number; isPlaying?: boolean; queue?: Track[]; index?: number; sentAt?: number; controlMode?: ControlMode; upNextQueue?: Track[] }) => {
    if (!payload) return; applyingRemoteRef.current = true; setConnStatus("SYNCED"); if ((payload as { controlMode?: string }).controlMode === "all" || (payload as { controlMode?: string }).controlMode === "host") { setControlModeState((payload as { controlMode: ControlMode }).controlMode); controlModeRef.current = (payload as { controlMode: ControlMode }).controlMode; }
    const p = playerRef.current;
    const q = payload.queue && payload.queue.length > 0 ? payload.queue : (payload.track ? [payload.track] : []);
    const idx = typeof payload.index === "number" ? payload.index : 0;
    if (q.length > 0) { p.playFrom(q, Math.min(idx, q.length - 1)); }
    if (payload.upNextQueue) { p.clearUpNext(); payload.upNextQueue.forEach((t) => p.addNext(t)); }
    window.setTimeout(() => {
      const a = p.getAudio(); if (!a) { applyingRemoteRef.current = false; return; }
      const netLag = payload.sentAt ? Math.max(0,(Date.now()+clockOffsetRef.current-payload.sentAt)/1000) : 0; a.currentTime = Math.max(0, (payload.position ?? 0) + (payload.isPlaying ? netLag : 0));
      if (payload.isPlaying) { void a.play().catch(() => undefined); } else { a.pause(); }
      applyingRemoteRef.current = false;
    }, 300);
  }, []);

  const applyQueueSync = useCallback((payload: { queue?: Track[]; index?: number }) => {
    if (!payload?.queue || payload.queue.length === 0) return; applyingRemoteRef.current = true;
    playerRef.current.playFrom(payload.queue, typeof payload.index === "number" ? payload.index : playerRef.current.index, );
    setTimeout(() => { applyingRemoteRef.current = false; }, 50);
  }, []);

  const applyHeartbeat = useCallback((payload: { trackId?: string | null; position?: number; currentTime?: number; isPlaying: boolean; sentAt?: number }) => {
    if (Date.now() < suppressHeartbeatUntilRef.current) return;
    const p = playerRef.current; const a = audioNow(); if (!a) return;
    const raw = payload.position ?? payload.currentTime ?? 0;
    const netLag = payload.sentAt ? Math.max(0, (Date.now() + clockOffsetRef.current - payload.sentAt) / 1000) : 0;
    const expected = raw + (payload.isPlaying ? netLag : 0);
    applyingRemoteRef.current = true;
    if (payload.isPlaying && a.paused) { void a.play().catch(() => undefined); } else if (!payload.isPlaying && !a.paused) { a.pause(); }
    const drift = a.currentTime - expected;
    if (Math.abs(drift) > DRIFT_TOLERANCE_S) { a.currentTime = Math.max(0, expected); }
    setTimeout(() => { applyingRemoteRef.current = false; }, 50);
  }, []);

// ---- subscription ----
  const subscribe = useCallback((roomCode: string, host: boolean) => {
    if (!supabaseRef.current) return;
    const me = identityRef.current;
    const rc = roomCode.trim().toUpperCase(); const ch = supabaseRef.current.channel(`jam:${rc}`, { config: { broadcast: { self: false }, presence: { key: SESSION_ID } } });
    channelRef.current = ch;

    ch.on("broadcast", { event: "PING" }, ({ payload }) => {
      // host replies PONG with its time
      if (!isHostRef.current) return;
      void ch.send({ type: "broadcast", event: "PONG", payload: { t0: payload?.t0, tHost: Date.now(), to: payload?.from, senderId: SESSION_ID } });
    });
    ch.on("broadcast", { event: "PONG" }, ({ payload }) => {
      if (payload?.to && payload.to !== SESSION_ID) return;
      const t0 = payload?.t0 ?? 0; const tHost = payload?.tHost ?? Date.now(); const now = Date.now();
      const rtt = now - t0; const offset = tHost - (t0 + rtt / 2);
      setLatencyMs(rtt); setClockOffset(offset); clockOffsetRef.current = offset;
    });
    ch.on("broadcast", { event: "PREPARE_TRACK" }, ({ payload }) => { if (payload?.senderId === SESSION_ID) return; applyPrepareTrack(payload); });
    ch.on("broadcast", { event: "PLAY_TRACK" }, ({ payload }) => { if (payload?.senderId === SESSION_ID) return; applyPrepareTrack(payload); });
    ch.on("broadcast", { event: "QUEUE_SYNC" }, ({ payload }) => { if (payload?.senderId === SESSION_ID) return; applyQueueSync(payload); });
    ch.on("broadcast", { event: "PAUSE" }, ({ payload }) => { if (payload?.senderId === SESSION_ID) return; remotePause(payload?.position); });
    ch.on("broadcast", { event: "PLAY" }, ({ payload }) => { if (payload?.senderId === SESSION_ID) return; remotePlay(payload?.position); });
    ch.on("broadcast", { event: "SEEK" }, ({ payload }) => { if (payload?.senderId === SESSION_ID) return; remoteSeek(payload?.position ?? 0); });
    ch.on("broadcast", { event: "RATE" }, ({ payload }) => remoteSetRate(payload?.rate ?? 1));
    ch.on("broadcast", { event: "HEARTBEAT" }, ({ payload }) => { if (payload?.senderId === SESSION_ID) return; if (!isHostRef.current) applyHeartbeat(payload); });
    ch.on("broadcast", { event: "CONTROL_MODE" }, ({ payload }) => { if (payload?.senderId === SESSION_ID) return; setControlModeState(payload?.mode === "all" ? "all" : "host"); });
    ch.on("broadcast", { event: "SYNC_STATE" }, ({ payload }) => { if (payload?.senderId === SESSION_ID) return; if (payload?.to && payload.to !== SESSION_ID) return; applySyncState(payload); });
    ch.on("broadcast", { event: "QUEUE_ADD" }, ({ payload }) => { if (payload?.senderId === SESSION_ID) return;
      const t: Track = payload?.track; if (!t) return; applyingRemoteRef.current = true;
      const p = playerRef.current; const q = [...p.queue, t]; p.playFrom(q, p.index >= 0 ? p.index : 0); setTimeout(() => { applyingRemoteRef.current = false; }, 50);
    });

    // When a new participant joins, host immediately sends full SYNC_STATE.
    ch.on("presence", { event: "join" }, ({ newPresences }) => {
      if (!isHostRef.current) return;
      const p = playerRef.current; const a = p.getAudio();
      const joiners = (newPresences ?? []) as Array<{ sessionId?: string }>;
      const payload = { track: p.track, position: a?.currentTime ?? 0, isPlaying: p.isPlaying, queue: p.queue, index: p.index, upNextQueue: p.upNextQueue, senderId: SESSION_ID, controlMode: controlModeRef.current, to: null as string | null };
      if (joiners.length === 0) { void ch.send({ type: "broadcast", event: "SYNC_STATE", payload }); return; }
      for (const j of joiners) { if (j.sessionId && j.sessionId === SESSION_ID) continue; void ch.send({ type: "broadcast", event: "SYNC_STATE", payload: { ...payload, to: j.sessionId ?? null } }); }
    });

    ch.on("broadcast", { event: "REQUEST_STATE" }, ({ payload }) => { if (payload?.senderId === SESSION_ID) return; if (!isHostRef.current) return; const p = playerRef.current; const a = p.getAudio(); void ch.send({ type: "broadcast", event: "SYNC_STATE", payload: { track: p.track, position: a?.currentTime ?? 0, isPlaying: p.isPlaying, queue: p.queue, index: p.index, upNextQueue: p.upNextQueue, senderId: SESSION_ID, to: payload?.senderId ?? null, sentAt: Date.now(), controlMode: controlModeRef.current } }); });
    ch.on("presence", { event: "sync" }, () => {
      const state = ch.presenceState() as Record<string, Array<{ name?: string }>>;
      const list: JamMember[] = []; for (const [key, arr] of Object.entries(state)) { const name = arr[0]?.name ?? key; list.push({ userId: key, name }); }
      setMembers(list);
    });

    void ch.subscribe((status, err) => {
      setConnStatus(status);
      setConnError(status === "CHANNEL_ERROR" || status === "TIMED_OUT" ? (err?.message ?? "ошибка подключения") : null);
      if (status === "SUBSCRIBED") { setConnError(null); void ch.track({ userId: me.userId, name: me.name, host, sessionId: SESSION_ID, joinedAt: Date.now() }); if (!host) { measureClock(); void ch.send({ type: "broadcast", event: "REQUEST_STATE", payload: { senderId: SESSION_ID } }); } }
    });
  }, [applyHeartbeat, applyPrepareTrack, measureClock, remotePause, remotePlay, remoteSeek, remoteSetRate]);

  // ---- public actions ----
  // WebView2 autoplay unlock on user gesture (create/join room).
  const unlockAudio = useCallback(() => {
    try { const a = playerRef.current.getAudio(); if (a) { a.load(); } } catch { /* ignore */ }
    try {
      const Ctx = (window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (Ctx) { const ctx = new Ctx(); void ctx.resume(); }
    } catch { /* ignore */ }
  }, []);

  const createRoom = useCallback(() => {
    if (!ready) return; unlockAudio(); const roomCode = randomCode(); setIsHost(true); isHostRef.current = true; setCode(roomCode); setActive(true); activeRef.current = true; setControlModeState("all"); controlModeRef.current = "all";
    supabaseRef.current = createClient(normalizeSupabaseUrl(supabaseUrl) || DEFAULT_SUPABASE_URL, (supabaseAnonKey.trim() && !supabaseAnonKey.startsWith("sb_publishable_") ? supabaseAnonKey.trim() : DEFAULT_SUPABASE_ANON_KEY));
    subscribe(roomCode, true);
    // host heartbeat every 5s
    window.clearInterval(heartbeatTimer.current);
    heartbeatTimer.current = window.setInterval(() => { const p = playerRef.current; const a = p.getAudio(); send("HEARTBEAT", { trackId: p.track?.id ?? null, position: a?.currentTime ?? 0, isPlaying: p.isPlaying, sentAt: Date.now() }); }, HEARTBEAT_MS);
  }, [ready, send, subscribe, supabaseUrl, supabaseAnonKey]);

  const joinRoom = useCallback((roomCode: string) => {
    if (!ready) return; unlockAudio(); const rc = roomCode.trim().toUpperCase(); if (!rc) return;
    setIsHost(false); isHostRef.current = false; setCode(rc); setActive(true); activeRef.current = true;
    supabaseRef.current = createClient(normalizeSupabaseUrl(supabaseUrl) || DEFAULT_SUPABASE_URL, (supabaseAnonKey.trim() && !supabaseAnonKey.startsWith("sb_publishable_") ? supabaseAnonKey.trim() : DEFAULT_SUPABASE_ANON_KEY));
    subscribe(rc, false);
  }, [ready, subscribe, supabaseUrl, supabaseAnonKey]);

  const leaveRoom = useCallback(() => {
    window.clearInterval(heartbeatTimer.current); for (const t of prepareTimers.current) window.clearTimeout(t); prepareTimers.current = [];
    void channelRef.current?.untrack(); void supabaseRef.current?.removeChannel(channelRef.current!); channelRef.current = null;
    setActive(false); activeRef.current = false; setCode(null); setIsHost(false); setMembers([]);
  }, []);

  const setControlMode = useCallback((mode: ControlMode) => { setControlModeState(mode); if (isHostRef.current) send("CONTROL_MODE", { mode }); }, [send]);
  const copyCode = useCallback(async () => { if (code) { try { await navigator.clipboard.writeText(code); } catch { /* ignore */ } } }, [code]);

  // ---- broadcast hooks (called from UI / player) ----
  const notifyPlay = useCallback(() => { if (!activeRef.current || !canControl() || applyingRemoteRef.current) return; const a = audioNow(); send("PLAY", { position: a?.currentTime ?? 0 }); }, [canControl, send]);
  const notifyPause = useCallback(() => { if (!activeRef.current || !canControl() || applyingRemoteRef.current) return; const a = audioNow(); send("PAUSE", { position: a?.currentTime ?? 0 }); }, [canControl, send]);
  const notifySeek = useCallback((seconds: number) => { if (!activeRef.current || !canControl() || applyingRemoteRef.current) return; send("SEEK", { position: seconds, sentAt: Date.now() }); suppressHeartbeatUntilRef.current = Date.now() + 2500; }, [canControl, send]);
  const notifyTrackChange = useCallback((track: Track, opts?: { prepare?: boolean }) => {
    if (!activeRef.current || !canControl() || applyingRemoteRef.current) return;
    // find YouTube videoId (Spotify `spotify::...` resolves via YouTube search on receivers)
    let videoId = track.id; if (videoId.startsWith("spotify::")) { /* receivers resolve `spotify::artist::title`? use title search */ }
    const payload = { videoId, track, title: track.title, artist: track.artist, cover: track.cover, duration: track.duration, position: 0, sentAt: Date.now(), startAtHostTime: Date.now() + PREPARE_LEAD_MS };
    send("PLAY_TRACK", payload);
    send("PREPARE_TRACK", payload);
    send("QUEUE_SYNC", { queue: playerRef.current.queue, index: playerRef.current.index, senderId: SESSION_ID }); suppressHeartbeatUntilRef.current = Date.now() + 2500; suppressHeartbeatUntilRef.current = Date.now() + 2500;
    void opts;
  }, [canControl, send]);
  const notifyQueueAdd = useCallback((track: Track) => { if (!activeRef.current || !canControl() || applyingRemoteRef.current) return; send("QUEUE_ADD", { track, name: identityRef.current.name, avatarUrl: null, sessionId: SESSION_ID }); }, [canControl, send]);
  const notifyQueueSync = useCallback((queue: Track[], index: number) => { if (!activeRef.current || !canControl() || applyingRemoteRef.current) return; send("QUEUE_SYNC", { queue, index, upNextQueue: playerRef.current.upNextQueue, senderId: SESSION_ID, name: identityRef.current.name, avatarUrl: null, sessionId: SESSION_ID }); }, [canControl, send]);

  useEffect(() => () => { window.clearInterval(heartbeatTimer.current); }, []);

  const value = useMemo<JamContextValue>(() => ({
    ready, active, code, isHost, members, controlMode, latencyMs, clockOffset, supabaseUrl, supabaseAnonKey, connStatus, connError, sessionId: SESSION_ID,
    setSupabaseConfig, createRoom, joinRoom, leaveRoom, setControlMode, copyCode,
    notifyPlay, notifyPause, notifySeek, notifyTrackChange, notifyQueueAdd, notifyQueueSync, canControl,
  }), [ready, active, code, isHost, members, controlMode, latencyMs, clockOffset, supabaseUrl, supabaseAnonKey, connStatus, connError, setSupabaseConfig, createRoom, joinRoom, leaveRoom, setControlMode, copyCode, notifyPlay, notifyPause, notifySeek, notifyTrackChange, notifyQueueAdd, notifyQueueSync, canControl]);

  // Connect PlayerContext + JamContext: broadcast track/play changes from any allowed participant.
  const prevTrackRef = useRef<string | null>(null);
  useEffect(() => {
    if (!activeRef.current || applyingRemoteRef.current || !canControl()) { prevTrackRef.current = player.track?.id ?? null; return; }
    if (player.track && player.track.id !== prevTrackRef.current) { notifyTrackChange(player.track); }
    prevTrackRef.current = player.track?.id ?? null;
  }, [player.track, canControl, notifyTrackChange]);

  return <JamContext.Provider value={value}>{children}</JamContext.Provider>;
}

export function useJam(): JamContextValue {
  const ctx = useContext(JamContext); if (!ctx) throw new Error("useJam inside JamProvider"); return ctx;
}