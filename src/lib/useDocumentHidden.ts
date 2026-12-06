import { useEffect, useState } from "react";

/**
 * Tracks whether the window is hidden/minimized OR not focused (`document.hidden`
 * / `!document.hasFocus()`). Used to pause infinite animations and reduce GPU work.
 */
export function useDocumentHidden(): boolean {
  const [hidden, setHidden] = useState(isHidden);

  useEffect(() => {
    const update = () => {
      const value = isHidden();
      setHidden(value);
      document.documentElement.classList.toggle("app-hidden", value);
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
