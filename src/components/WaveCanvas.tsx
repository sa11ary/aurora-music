import { useEffect, useRef } from "react";

function lerp(a: number, b: number, t: number): number { return a + (b - a) * t; }

// Live generative wave. Pulses to music frequencies via Web Audio AnalyserNode.
export function WaveCanvas({ analyser, color, color2, active, burst = 0 }: { analyser: AnalyserNode | null; color: string; color2?: string; active: boolean; burst?: number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const colorRef = useRef(color); colorRef.current = color;
  const color2Ref = useRef(color2 ?? color); color2Ref.current = color2 ?? color;
  const activeRef = useRef(active); activeRef.current = active;
  const burstRef = useRef(0); burstRef.current = burst;
  const dataRef = useRef<Uint8Array<ArrayBuffer>>(new Uint8Array(0));

  useEffect(() => {
    const canvas = canvasRef.current; if (!canvas) return;
    const ctx = canvas.getContext("2d"); if (!ctx) return;
    let raf = 0; let t = 0; let stopped = false;
    let pulse = 0; let lastBurst = 0;
    let smoothBass = 0; let smoothTreble = 0; // exponential smoothing + decay
    let hidden = document.hidden || !document.hasFocus();

    const bins = analyser ? analyser.frequencyBinCount : 0;
    dataRef.current = analyser ? new Uint8Array(bins) : new Uint8Array(0);
    const data = dataRef.current; // ONE reusable `Uint8Array`, no per-frame allocations.

    const resize = () => { const dpr = window.devicePixelRatio || 1; const r = canvas.getBoundingClientRect(); canvas.width = Math.max(1, r.width * dpr); canvas.height = Math.max(1, r.height * dpr); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); };
    const stop = () => { if (raf) cancelAnimationFrame(raf); raf = 0; };
    const schedule = () => { if (!stopped && !hidden && !raf) raf = requestAnimationFrame(draw); };

    const draw = () => {
      raf = 0;
      if (stopped || hidden) return;
      const r = canvas.getBoundingClientRect(); const w = r.width; const h = r.height; ctx.clearRect(0, 0, w, h);
      let bass = 0; let treble = 0;
      if (analyser && activeRef.current) {
        analyser.getByteFrequencyData(data);
        const n = data.length; const bassEnd = Math.floor(n * 0.12); const trebleStart = Math.floor(n * 0.6);
        for (let i = 0; i < bassEnd; i++) bass += data[i]; for (let i = trebleStart; i < n; i++) treble += data[i];
        bass = bassEnd ? bass / bassEnd / 255 : 0; treble = (n - trebleStart) ? treble / (n - trebleStart) / 255 : 0;
      }

      // smooth + exponential decay
      smoothBass = lerp(smoothBass, bass, 0.18) * (bass === 0 ? 0.96 : 0.995);
      smoothTreble = lerp(smoothTreble, treble, 0.22) * (treble === 0 ? 0.94 : 0.995);
      if (burstRef.current !== lastBurst) { pulse += 0.8; lastBurst = burstRef.current; }
      const target = activeRef.current ? 0.35 + smoothBass * 0.9 : 0.25;
      pulse = lerp(pulse, target, 0.12); pulse *= 0.998;

      t += 0.02;
      const cx = w / 2; const cy = h / 2; const baseR = Math.min(w, h) * 0.22;
      const color = colorRef.current;

      for (let layer = 0; layer < 3; layer++) {
        const amp = pulse + layer * 0.08 + smoothTreble * 0.4;
        const R = baseR * (0.85 + 0.18 * layer + amp);
        ctx.beginPath();
        const points = 96;
        for (let i = 0; i <= points; i++) {
          const a = (i / points) * Math.PI * 2;
          const noise = Math.sin(a * 3 + t + layer) * 0.12 + Math.sin(a * 5 - t * 1.3 + layer * 2) * 0.07 + Math.sin(a * 7 + t * 0.7) * 0.05;
          const rr = R * (1 + noise * (0.6 + amp) + smoothBass * 0.25 * Math.sin(a * 4 + t * 2));
          const x = cx + Math.cos(a) * rr; const y = cy + Math.sin(a) * rr;
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.closePath();
        const grad = ctx.createRadialGradient(cx, cy, R * 0.2, cx, cy, R * 1.2);
        grad.addColorStop(0, hexA(color, 0.28 - layer * 0.06 + smoothTreble * 0.3));
        grad.addColorStop(0.55, hexA(color2Ref.current, 0.12 + smoothTreble * 0.15));
        grad.addColorStop(1, hexA(color, 0.0));
        ctx.fillStyle = grad; ctx.fill();
        ctx.lineWidth = 1.5 + smoothTreble * 2; ctx.strokeStyle = hexA(color, 0.35 + smoothTreble * 0.4); ctx.stroke();
      }
      // treble sparkles
      if (smoothTreble > 0.12) { for (let i = 0; i < 12; i++) { const a = Math.random() * Math.PI * 2; const rr = baseR * (0.9 + Math.random() * 0.5); ctx.beginPath(); ctx.arc(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr, 1 + Math.random() * 2, 0, Math.PI * 2); ctx.fillStyle = hexA("#ffffff", Math.min(0.8, smoothTreble)); ctx.fill(); } }
      schedule();
    };

    const syncVisibility = () => {
      hidden = document.hidden || !document.hasFocus();
      if (hidden) stop(); else schedule();
    };

    resize(); window.addEventListener("resize", resize);
    document.addEventListener("visibilitychange", syncVisibility);
    window.addEventListener("blur", syncVisibility);
    window.addEventListener("focus", syncVisibility);
    window.addEventListener("pagehide", syncVisibility);
    schedule();

    return () => {
      stopped = true; stop();
      window.removeEventListener("resize", resize);
      document.removeEventListener("visibilitychange", syncVisibility);
      window.removeEventListener("blur", syncVisibility);
      window.removeEventListener("focus", syncVisibility);
      window.removeEventListener("pagehide", syncVisibility);
      dataRef.current = new Uint8Array(0);
    };
  }, [analyser]);

  return <canvas ref={canvasRef} className="h-full w-full" />;
}

function parseColor(c: string): [number, number, number] {
  if (c.startsWith("rgb")) { const m = c.match(/\d+/g) || []; return [parseInt(m[0] || "0", 10), parseInt(m[1] || "0", 10), parseInt(m[2] || "0", 10)]; }
  const h = c.replace("#", ""); const n = parseInt(h.length === 3 ? h.split("").map((x) => x + x).join("") : h, 16);
  if (Number.isNaN(n)) return [255, 143, 166];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function hexA(color: string, a: number): string {
  const [r, g, b] = parseColor(color); return `rgba(${r},${g},${b},${Math.max(0, Math.min(1, a))})`;
}
