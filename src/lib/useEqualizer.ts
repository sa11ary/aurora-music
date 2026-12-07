import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

export const EQ_BANDS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
export const EQ_LABELS = ["32", "64", "125", "250", "500", "1k", "2k", "4k", "8k", "16k"];

export const EQ_PRESETS: Record<string, number[]> = {
  Flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  Acoustic: [5, 4, 3, 1, 2, 2, 3, 3, 3, 2],
  "Bass Booster": [8, 7, 6, 4, 2, 0, 0, 0, 0, 0],
  "Bass Reducer": [-8, -7, -6, -4, -2, 0, 0, 0, 0, 0],
  Classical: [4, 3, 2, 1, -1, -1, 0, 2, 3, 4],
  Dance: [6, 5, 2, 0, 0, -1, -1, 0, 1, 2],
  Deep: [5, 4, 2, 1, 0, 0, -1, -2, -2, -3],
  Electronic: [5, 4, 1, 0, -1, 1, 0, 1, 4, 5],
  "Hip-Hop": [5, 4, 1, 2, -1, -1, 1, 0, 2, 3],
  Jazz: [4, 3, 1, 2, -1, -1, 0, 1, 2, 3],
  Latin: [4, 3, 0, 0, -1, -1, -1, 0, 2, 3],
  Loudness: [6, 4, 0, 0, -2, 0, -1, -5, 4, 1],
  Lounge: [-3, -2, -1, 0, 2, 3, 2, 1, -1, -2],
  Piano: [3, 2, 0, 2, 3, 1, 3, 4, 3, 2],
  Pop: [-1, -1, 0, 2, 4, 4, 2, 0, -1, -1],
  "R&B": [3, 5, 4, 1, -1, -1, 2, 2, 2, 3],
  Rock: [5, 3, -1, -1, 1, 2, 3, 4, 4, 4],
  "Small Speakers": [5, 4, 3, 2, 1, 0, -1, -2, -3, -4],
  "Spoken Word": [-3, -1, 0, 1, 3, 4, 3, 2, 1, 0],
  "Treble Booster": [0, 0, 0, 0, 0, 1, 2, 3, 4, 5],
  "Treble Reducer": [0, 0, 0, 0, 0, -1, -2, -3, -4, -5],
  "Vocal Booster": [-2, -3, -3, 1, 3, 3, 3, 2, 1, 0],
  Custom: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
};

export interface EqualizerSettings { enabled: boolean; preset: string; bands: number[] }

const DEFAULT_SETTINGS: EqualizerSettings = { enabled: false, preset: "Flat", bands: [...EQ_PRESETS.Flat] };

function clamp(v: number, lo: number, hi: number): number { return Math.max(lo, Math.min(hi, v)); }
function normalizeBands(raw: unknown): number[] { const arr = Array.isArray(raw) ? raw : []; return EQ_BANDS.map((_, i) => clamp(Number(arr[i] ?? 0) || 0, -12, 12)); }

export function useEqualizer(audioA: HTMLAudioElement | null, audioB: HTMLAudioElement | null = null) {
  const [settings, setSettingsState] = useState<EqualizerSettings>({ ...DEFAULT_SETTINGS, bands: [...DEFAULT_SETTINGS.bands] });
  const settingsRef = useRef(settings); settingsRef.current = settings;
  const ctxRef = useRef<AudioContext | null>(null);
  const filtersRef = useRef<BiquadFilterNode[]>([]);
  const sourceARef = useRef<MediaElementAudioSourceNode | null>(null);
  const sourceBRef = useRef<MediaElementAudioSourceNode | null>(null);
  const gainARef = useRef<GainNode | null>(null);
  const gainBRef = useRef<GainNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const [isReady, setIsReady] = useState(false); // real readiness, mirrors refs
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const apply = useCallback((s: EqualizerSettings) => {
    const filters = filtersRef.current; if (filters.length === 0) return;
    const gains = s.enabled ? s.bands : EQ_PRESETS.Flat; // real bypass
    filters.forEach((f, i) => { f.gain.value = clamp(gains[i] ?? 0, -12, 12); });
  }, []);

  useEffect(() => {
    let active = true;
    void invoke<EqualizerSettings>("get_equalizer").then((saved) => {
      if (!active || !saved) return;
      const next = { enabled: !!saved.enabled, preset: saved.preset ?? "Flat", bands: normalizeBands(saved.bands) };
      settingsRef.current = next; setSettingsState(next); apply(next);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [apply]);

  // Build AudioContext + 10 peaking filters once. audioA + audioB -> gainA + gainB -> filters -> analyser->dest.
  useEffect(() => {
    if (!audioA || ctxRef.current) return;
    try {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new Ctx();

      const sourceA = ctx.createMediaElementSource(audioA); // exactly one per <audio>
      const gainA = ctx.createGain(); gainA.gain.value = 1; sourceA.connect(gainA);
      let sourceB: MediaElementAudioSourceNode | null = null; let gainB: GainNode | null = null;
      if (audioB) { sourceB = ctx.createMediaElementSource(audioB); gainB = ctx.createGain(); gainB.gain.value = 0; sourceB.connect(gainB); } // audioB source + gainB

      const filters = EQ_BANDS.map((freq) => { const f = ctx.createBiquadFilter(); f.type = "peaking"; f.frequency.value = freq; f.Q.value = 1.0; f.gain.value = 0; return f; });

      // audioA/audioB -> GainNodes -> shared 10x BiquadFilterNode(peaking) -> destination (+analyser)
      gainA.connect(filters[0]); if (gainB) gainB.connect(filters[0]);
      for (let i = 0; i < filters.length - 1; i++) filters[i].connect(filters[i + 1]);
      const analyser = ctx.createAnalyser(); analyser.fftSize = 256; filters[filters.length - 1].connect(analyser); analyser.connect(ctx.destination);
      // tap both sources into analyser too? no: post-EQ analyser shows combined EQ output. source->gain->filters->analyser->destination.

      ctxRef.current = ctx; sourceARef.current = sourceA; sourceBRef.current = sourceB; gainARef.current = gainA; gainBRef.current = gainB; filtersRef.current = filters; analyserRef.current = analyser;
      apply(settingsRef.current); setIsReady(true); // readiness for UI, not only refs
      void ctx.resume().catch(() => undefined);
    } catch { /* plain <audio> fallback */ }
  }, [audioA, audioB, apply]);

  useEffect(() => { apply(settings); }, [settings, apply]);

  useEffect(() => {
    if (!audioA) return;
    const resume = () => { void ctxRef.current?.resume().catch(() => undefined); };
    audioA.addEventListener("play", resume); audioB?.addEventListener("play", resume); window.addEventListener("pointerdown", resume);
    if (settings.enabled) resume();
    return () => { audioA.removeEventListener("play", resume); audioB?.removeEventListener("play", resume); window.removeEventListener("pointerdown", resume); };
  }, [audioA, audioB, settings.enabled]);

  const scheduleSave = useCallback((next: EqualizerSettings) => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => { void invoke<void>("set_equalizer", { equalizer: next }).catch(() => undefined); }, 300); // debounce 300ms -> `%APPDATA%...\config.json`
  }, []);

  const persist = useCallback((next: EqualizerSettings) => {
    const cleaned = { ...next, bands: normalizeBands(next.bands) };
    settingsRef.current = cleaned; setSettingsState(cleaned); apply(cleaned); scheduleSave(cleaned); // optimistic 0ms + instant filters
  }, [apply, scheduleSave]);

  const setEnabled = useCallback((enabled: boolean) => { persist({ ...settingsRef.current, enabled }); if (enabled) void ctxRef.current?.resume().catch(() => undefined); }, [persist]);
  const setBand = useCallback((index: number, value: number) => { const bands = normalizeBands(settingsRef.current.bands); bands[index] = clamp(value, -12, 12); persist({ ...settingsRef.current, bands, preset: "Custom" }); }, [persist]);
  const setPreset = useCallback((preset: string) => {
    void ctxRef.current?.resume().catch(() => undefined);
    if (preset === "Custom") { persist({ ...settingsRef.current, preset }); return; }
    persist({ ...settingsRef.current, preset, bands: [...(EQ_PRESETS[preset] ?? EQ_PRESETS.Flat)] });
  }, [persist]);
  const reset = useCallback(() => persist({ ...settingsRef.current, preset: "Flat", bands: [...EQ_PRESETS.Flat] }), [persist]);

  useEffect(() => () => { if (saveTimer.current) clearTimeout(saveTimer.current); }, []);

  return useMemo(() => ({
    settings, ready: isReady, isReady, setEnabled, setBand, setPreset, reset, bands: settings.bands, presets: Object.keys(EQ_PRESETS), analyser: analyserRef.current,
    gainA: gainARef.current, gainB: gainBRef.current, audioContext: ctxRef.current,
  }), [settings, isReady, setEnabled, setBand, setPreset, reset]);
}
