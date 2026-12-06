import { motion } from "framer-motion";
import type { Platform } from "../types";

export function PlatformSwitcher({
  platform,
  onChange,
}: {
  platform: Platform;
  onChange: (platform: Platform) => void;
}) {
  const options: { id: Platform; label: string; icon: JSX.Element; accent: string }[] = [
    { id: "youtube", label: "YouTube", icon: <YouTubeIcon />, accent: "text-[#ff4d4d]" },
    { id: "spotify", label: "Spotify", icon: <SpotifyIcon />, accent: "text-[#1ed760]" },
  ];

  return (
    <div className="liquid-glass-inner relative mx-1 mb-1 grid grid-cols-2 rounded-full p-1">
      {options.map((option) => {
        const active = platform === option.id;
        return (
          <button
            key={option.id}
            type="button"
            onClick={() => onChange(option.id)}
            aria-pressed={active}
            className="relative flex items-center justify-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] font-semibold transition-colors duration-200"
          >
            {active && (
              <motion.span
                layoutId="platform-active"
                transition={{ type: "spring", stiffness: 420, damping: 34 }}
                className="absolute inset-0 rounded-full border border-white/[0.12] bg-white/[0.12] shadow-[0_6px_18px_-8px_rgba(0,0,0,0.6),inset_0_1px_0_0_rgba(255,255,255,0.22)]"
              />
            )}
            <span className={"relative flex items-center gap-1.5 " + (active ? option.accent : "text-white/55")}>
              <span className="h-3.5 w-3.5 shrink-0">{option.icon}</span>
              {option.label}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function YouTubeIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className="h-full w-full">
      <path d="M23 12s0-3.2-.4-4.7a2.5 2.5 0 0 0-1.8-1.8C19.3 5 12 5 12 5s-7.3 0-8.8.5A2.5 2.5 0 0 0 1.4 7.3C1 8.8 1 12 1 12s0 3.2.4 4.7a2.5 2.5 0 0 0 1.8 1.8C4.7 19 12 19 12 19s7.3 0 8.8-.5a2.5 2.5 0 0 0 1.8-1.8C23 15.2 23 12 23 12ZM9.8 15.3V8.7l5.7 3.3-5.7 3.3Z" />
    </svg>
  );
}

function SpotifyIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className="h-full w-full">
      <path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm4.6 14.4c-.2.3-.5.4-.8.2-2.3-1.4-5.1-1.7-8.5-.9-.3.1-.6-.1-.7-.4-.1-.3.1-.6.4-.7 3.7-.8 6.7-.5 9.3 1.1.3.1.4.5.3.7Zm1.2-2.7c-.2.3-.6.5-.9.2-2.6-1.6-6.6-2.1-9.7-1.1-.4.1-.7-.1-.8-.5-.1-.4.1-.7.5-.8 3.6-1.1 7.9-.5 10.8 1.3.3.2.4.6.1.9Zm.1-2.8C13.9 9 8.8 8.8 5.8 9.8c-.4.1-.8-.1-1-.5-.1-.4.1-.8.5-1 3.4-1 9-.8 12.6 1.3.4.2.5.7.3 1.1-.2.3-.7.4-1.1.1Z" />
    </svg>
  );
}
