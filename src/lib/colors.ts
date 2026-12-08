import type { RGB } from "../types";

const FALLBACK_RGB: [number, number, number] = [255, 55, 95];

function safeRgb(color: unknown, fallback: [number, number, number] = FALLBACK_RGB): [number, number, number] {
  if (!Array.isArray(color) || color.length === 0) return [...fallback];
  const n = (value: unknown, fallbackValue: number) => {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : fallbackValue;
  };
  return [n(color[0], fallback[0]), n(color[1], fallback[1] ?? fallback[0]), n(color[2], fallback[2] ?? fallback[0])];
}

export function rgba(color: RGB | undefined | null, alpha: number): string {
  const [r, g, b] = safeRgb(color);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function css(color: RGB | undefined | null): string {
  const [r, g, b] = safeRgb(color);
  return `rgb(${r}, ${g}, ${b})`;
}

function hashString(value: string | undefined | null): number {
  const text = String(value ?? "");
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) {
    hash = (hash << 5) - hash + text.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash);
}

function hslToRgb(h: number, s: number, l: number): RGB {
  const hue = ((h % 360) + 360) % 360;
  const sat = Math.min(1, Math.max(0, s));
  const light = Math.min(1, Math.max(0, l));
  const c = (1 - Math.abs(2 * light - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = light - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hue < 60) [r, g, b] = [c, x, 0];
  else if (hue < 120) [r, g, b] = [x, c, 0];
  else if (hue < 180) [r, g, b] = [0, c, x];
  else if (hue < 240) [r, g, b] = [0, x, c];
  else if (hue < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [
    Math.round((r + m) * 255),
    Math.round((g + m) * 255),
    Math.round((b + m) * 255),
  ];
}

export function fallbackPalette(seed: string | undefined | null): RGB[] {
  const hash = hashString(seed);
  const hue = hash % 360;
  return [
    hslToRgb(hue, 0.72, 0.55),
    hslToRgb(hue + 48, 0.62, 0.4),
    hslToRgb(hue + 200, 0.55, 0.38),
  ];
}

export const DEFAULT_PALETTE: RGB[] = [
  [255, 55, 95],
  [126, 72, 220],
  [30, 130, 160],
];
