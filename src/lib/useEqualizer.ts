import { useCallback, useEffect, useMemo, useRef, useState } from "react";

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

const STORAGE_KEY = "aurora.eq";

function loadSettings(): { enabled: boolean; preset: string; bands: number[] } {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
    return { enabled: !!raw.enabled, preset: raw.preset ?? "Flat", bands: Array.isArray(raw.bands) ? raw.bands : [...EQ_PRESETS.Flat] };
  } catch { return { enabled: false, preset: "Flat", bands: [...EQ_PRESETS.Flat] }; }
}

export function useEqualizer(audio: HTMLAudioElement | null) {
  const [settings, setSettings] = useState(loadSettings);
  const ctxRef = useRef<AudioContext | null>(null);
  const filtersRef = useRef<BiquadFilterNode[]>([]);
  const sourceRef = useRef<MediaElementAudioSourceNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const [ready, setReady] = useState(false);

  // Build AudioContext + 10-band filter chain once, when audio exists.
  useEffect(() => {
    if (!audio || ctxRef.current) return;
    try {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new Ctx();
      const source = ctx.createMediaElementSource(audio);
      const filters = EQ_BANDS.map((freq, i) => {
        const f = ctx.createBiquadFilter();
        f.type = i === 0 ? "lowshelf" : i === EQ_BANDS.length - 1 ? "highshelf" : "peaking";
        f.frequency.value = freq;
        f.Q.value = 1.0;
        f.gain.value = settings.bands[i] ?? 0;
        return f;
      });
      // analyser taps source for visualization (non-destructive)
      const analyser = ctx.createAnalyser(); analyser.fftSize = 256; source.connect(analyser); analyserRef.current = analyser;
      // connect chain: source -> f0 -> f1 ... -> f9 -> destination
      source.connect(filters[0]);
      for (let i = 0; i < filters.length - 1; i++) filters[i].connect(filters[i + 1]);
      filters[filters.length - 1].connect(ctx.destination);
      ctxRef.current = ctx; sourceRef.current = source; filtersRef.current = filters; setReady(true);
      // ensure not silenced by CORS
      void ctx.resume().catch(() => undefined);
    } catch {
      // If Web Audio cannot attach (e.g. CORS), leave the plain audio element playing.
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audio]);

  // apply enabled + band gains
  useEffect(() => {
    const ctx = ctxRef.current; const filters = filtersRef.current; if (!ctx) return;
    const gains = settings.enabled ? settings.bands : EQ_PRESETS.Flat;
    filters.forEach((f, i) => { f.gain.value = gains[i] ?? 0; });
  }, [settings]);

  // resume on interaction
  useEffect(() => { const resume = () => { void ctxRef.current?.resume().catch(() => undefined); }; window.addEventListener("pointerdown", resume); return () => window.removeEventListener("pointerdown", resume); }, []);

  const persist = useCallback((next: { enabled: boolean; preset: string; bands: number[] }) => {
    setSettings(next); localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  }, []);

  const setEnabled = useCallback((enabled: boolean) => persist({ ...settings, enabled }), [persist, settings]);
  const setBand = useCallback((index: number, value: number) => {
    const bands = settings.bands.slice(); bands[index] = Math.max(-12, Math.min(12, value));
    persist({ ...settings, bands, preset: "Custom" });
  }, [persist, settings]);
  const setPreset = useCallback((preset: string) => {
    if (preset === "Custom") { persist({ ...settings, preset }); return; }
    persist({ ...settings, preset, bands: [...(EQ_PRESETS[preset] ?? EQ_PRESETS.Flat)] });
  }, [persist, settings]);

  const analyser = analyserRef.current;
  return useMemo(() => ({ settings, ready, setEnabled, setBand, setPreset, bands: settings.bands, presets: Object.keys(EQ_PRESETS), analyser }), [settings, ready, setEnabled, setBand, setPreset, analyser]);
}
