import { useEffect, useState } from "react";

/** After this long hidden/unfocused, switch to idle mode (minimal GPU load). */
const IDLE_AFTER_MS = 5 * 60 * 1000;

let idleTimer: number | null = null;

/** Start the idle countdown (idempotent — safe to call from multiple hook instances). */
function scheduleIdle() {
  if (idleTimer !== null) return;
  idleTimer = window.setTimeout(() => {
    idleTimer = null;
    // Re-check: focus may have returned while the timer was pending.
    if (isHidden()) document.documentElement.classList.add("app-idle");
  }, IDLE_AFTER_MS);
}

/** Cancel the countdown and leave idle mode immediately (on focus/restore). */
function cancelIdle() {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  document.documentElement.classList.remove("app-idle");
}

/**
 * Tracks whether the window is hidden/minimized OR not focused (`document.hidden`
 * / `!document.hasFocus()`). Used to pause infinite animations and reduce GPU work.
 * After ~5 minutes hidden, adds `app-idle` to <html> for minimal-load mode
 * (blurs off, ambient blobs hidden); removed instantly on focus.
 */
export function useDocumentHidden(): boolean {
  const [hidden, setHidden] = useState(isHidden);

  useEffect(() => {
    const update = () => {
      const value = isHidden();
      setHidden(value);
      document.documentElement.classList.toggle("app-hidden", value);
      if (value) scheduleIdle();
      else cancelIdle();
    };
    update();
    document.addEventListener("visibilitychange", update);
    window.addEventListener("focus", update);
    window.addEventListener("blur", update);
    return () => {
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", update);
    };
  }, []);

  return hidden;
}

function isHidden(): boolean {
  return document.hidden || !document.hasFocus();
}
