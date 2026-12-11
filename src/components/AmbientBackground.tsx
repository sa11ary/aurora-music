import { motion } from "framer-motion";
import type { RGB } from "../types";
import { rgba } from "../lib/colors";
import { useDocumentHidden } from "../lib/useDocumentHidden";

const FALLBACK_PRIMARY: RGB = [255, 55, 95];
const FALLBACK_SECONDARY: RGB = [126, 72, 220];
const FALLBACK_TERTIARY: RGB = [30, 130, 160];

export function AmbientBackground({ palette }: { palette: RGB[] | undefined | null }) {
  const safePalette = Array.isArray(palette) ? palette : [];
  const primary = safePalette[0] ?? FALLBACK_PRIMARY;
  const secondary = safePalette[1] ?? primary ?? FALLBACK_SECONDARY;
  const tertiary = safePalette[2] ?? safePalette[0] ?? FALLBACK_TERTIARY;
  // Pause infinite animations when window hidden/unfocused to save GPU.
  const hidden = useDocumentHidden();

  return (
    <div className="pointer-events-none absolute inset-0 -z-10 overflow-hidden bg-[#07070b]/78">
      <motion.div
        animate={{
          background: `radial-gradient(55% 55% at 18% 4%, ${rgba(primary, 0.5)} 0%, transparent 72%)`,
        }}
        transition={{ duration: 1.2, ease: "easeInOut" }}
        className="absolute inset-0"
      />
      <motion.div
        animate={{
          background: `radial-gradient(48% 48% at 84% 12%, ${rgba(secondary, 0.34)} 0%, transparent 74%)`,
        }}
        transition={{ duration: 1.2, ease: "easeInOut" }}
        className="absolute inset-0"
      />
      <motion.div
        animate={{
          background: `radial-gradient(60% 50% at 55% 108%, ${rgba(tertiary, 0.26)} 0%, transparent 72%)`,
        }}
        transition={{ duration: 1.2, ease: "easeInOut" }}
        className="absolute inset-0"
      />

      <motion.div
        animate={{
          x: [0, 42, -26, 0],
          y: [0, -34, 22, 0],
          opacity: [0.5, 0.72, 0.48, 0.5],
        }}
        transition={{ duration: 26, repeat: hidden ? 0 : Infinity, ease: "easeInOut" }}
        className="ambient-blob absolute -left-40 top-[-18%] h-[640px] w-[640px] rounded-full blur-[72px]"
        style={{ backgroundColor: rgba(primary, 0.28) }}
      />
      <motion.div
        animate={{
          x: [0, -48, 30, 0],
          y: [0, 36, -18, 0],
          opacity: [0.42, 0.6, 0.4, 0.42],
        }}
        transition={{ duration: 31, repeat: hidden ? 0 : Infinity, ease: "easeInOut" }}
        className="ambient-blob absolute -right-48 top-[4%] h-[680px] w-[680px] rounded-full blur-[80px]"
        style={{ backgroundColor: rgba(secondary, 0.22) }}
      />
      <motion.div
        animate={{
          x: [0, 34, -22, 0],
          y: [0, -22, 14, 0],
          opacity: [0.3, 0.46, 0.3, 0.3],
        }}
        transition={{ duration: 24, repeat: hidden ? 0 : Infinity, ease: "easeInOut" }}
        className="ambient-blob absolute bottom-[-28%] left-[32%] h-[560px] w-[760px] rounded-full blur-[88px]"
        style={{ backgroundColor: rgba(tertiary, 0.2) }}
      />

      <div className="noise absolute inset-0 opacity-[0.035] mix-blend-soft-light" />
      <div className="absolute inset-0 bg-[radial-gradient(120%_90%_at_50%_10%,transparent_35%,rgba(2,2,5,0.66)_100%)]" />
    </div>
  );
}
