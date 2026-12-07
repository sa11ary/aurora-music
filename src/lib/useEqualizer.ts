import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

export const EQ_BANDS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
export const EQ_LABELS = ["32", "64", "125", "250", "500", "1k", "2k", "4k", "8k", "16k"];

// Spotify-style 10-band presets (dB per band).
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

export function useEqualizer(audio: HTMLAudioElement | null) {
  const [settings, setSettingsState] = useState<EqualizerSettings>({ ...DEFAULT_SETTINGS, bands: [...DEFAULT_SETTINGS.bands] });
  const settingsRef = useRef(settings); settingsRef.current = settings;
  const ctxRef = useRef<AudioContext | null>(null);
  const filtersRef = useRef<BiquadFilterNode[]>([]);
  const sourceRef = useRef<MediaElementAudioSourceNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const [ready, setReady] = useState(false);

  // load persisted `%APPDATA%\com.aurora.music\config.json` equalizer settings
  useEffect(() => {
    let active = true;
    void invoke<EqualizerSettings>("get_equalizer").then((saved) => {
      if (!active || !saved) return;
      const next = { enabled: !!saved.enabled, preset: saved.preset ?? "Flat", bands: normalizeBands(saved.bands) };
      settingsRef.current = next; setSettingsState(next);
    }).catch(() => undefined);
    return () => { active = false; };
  }, []);

  // Build AudioContext + 10-band filter chain once per <audio>.
  useEffect(() => {
    if (!audio || ctxRef.current) return;
    try {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new Ctx();
      const source = ctx.createMediaElementSource(audio);   // exactly one per <audio>
      const filters = EQ_BANDS.map((freq) => {
        const f = ctx.createBiquadFilter();
        f.type = "peaking";                                  // 10 peaking bands
        f.frequency.value = freq;
        f.Q.value = 1.0;
        f.gain.value = 0;
        return f;
      });
      // analyser taps source (non-destructive) for visualization
      const analyser = ctx.createAnalyser(); analyser.fftSize = 256; source.connect(analyser); analyserRef.current = analyser;
      // source -> 10x BiquadFilterNode(peaking) -> destination
      source.connect(filters[0]);
      for (let i = 0; i < filters.length - 1; i++) filters[i].connect(filters[i + 1]);
      filters[filters.length - 1].connect(ctx.destination);
      ctxRef.current = ctx; sourceRef.current = source; filtersRef.current = filters; setReady(true);
      void ctx.resume().catch(() => undefined); // don't let output stay suspended
    } catch { /* leave plain <audio> path if Web Audio can't attach */ }
  }, [audio]);

  // apply enabled + band gains instantly
  useEffect(() => {
    const filters = filtersRef.current; if (filters.length === 0) return;
    const gains = settings.enabled ? settings.bands : EQ_PRESETS.Flat;
    filters.forEach((f, i) => { f.gain.value = clamp(gains[i] ?? 0, -12, 12); });
  }, [settings]);

  // resume audio context on EQ enable + track start + any interaction
  useEffect(() => {
    if (!audio) return;
    const resume = () => { void ctxRef.current?.resume().catch(() => undefined); };
    const onPlay = resume;
    audio.addEventListener("play", onPlay);
    window.addEventListener("pointerdown", resume);
    if (settings.enabled) resume();
    return () => { audio.removeEventListener("play", onPlay); window.removeEventListener("pointerdown", resume); };
  }, [audio, settings.enabled]);

  const persist = useCallback((next: EqualizerSettings) => {
    const cleaned = { ...next, bands: normalizeBands(next.bands) };
    settingsRef.current = cleaned; setSettingsState(cleaned);
    void invoke<void>("set_equalizer", { equalizer: cleaned }).catch(() => undefined); // `%APPDATA%...\config.json`
  }, []);

  const setEnabled = useCallback((enabled: boolean) => {
    persist({ ...settingsRef.current, enabled });
    if (enabled) void ctxRef.current?.resume().catch(() => undefined);
  }, [persist]);

  const setBand = useCallback((index: number, value: number) => {
    const bands = normalizeBands(settingsRef.current.bands); bands[index] = clamp(value, -12, 12);
    persist({ ...settingsRef.current, bands, preset: "Custom" });
  }, [persist]);

  const setPreset = useCallback((preset: string) => {
    void ctxRef.current?.resume().catch(() => undefined);
    if (preset === "Custom") { persist({ ...settingsRef.current, preset }); return; }
    persist({ ...settingsRef.current, preset, bands: [...(EQ_PRESETS[preset] ?? EQ_PRESETS.Flat)] });
  }, [persist]);

  const reset = useCallback(() => persist({ ...settingsRef.current, preset: "Flat", bands: [...EQ_PRESETS.Flat] }), [persist]);

  return useMemo(() => ({ settings, ready, setEnabled, setBand, setPreset, reset, bands: settings.bands, presets: Object.keys(EQ_PRESETS), analyser: analyserRef.current }), [settings, ready, setEnabled, setBand, setPreset, reset]);
}
