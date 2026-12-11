import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { motion } from "framer-motion";
import { Check, ListMusic, Plus } from "lucide-react";
import { api } from "../lib/api";
import { useLibrary } from "../state/LibraryContext";
import { useToast } from "../state/ToastContext";
import type { Playlist, Track } from "../types";
import { CreatePlaylistModal } from "./CreatePlaylistModal";

// "+" -> add track to a YouTube playlist. Menu is rendered in a React Portal on
// document.body with `position: fixed` + high z-index so it is never clipped by
// row `overflow:hidden` / `content-visibility`, and never triggers row play.
export function AddToPlaylist({ track }: { track: Track }) {
  const { library, refresh } = useLibrary();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState(false);
  const [localPlaylists, setLocalPlaylists] = useState<Playlist[]>([]);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const playlists: Playlist[] = (library?.playlists ?? []).filter((p) => p.id !== "LL" && !p.id.startsWith("spotify")); // YouTube own playlists
  const allPlaylists: Playlist[] = [...playlists, ...localPlaylists]; // + local playlists

  useEffect(() => { if (open) void api.localPlaylists().then(setLocalPlaylists).catch(() => undefined); }, [open]);

  const MENU_WIDTH = 240;
  const MENU_MAX_HEIGHT = 288;

  const place = () => {
    const btn = buttonRef.current;
    if (!btn) return;
    const r = btn.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const left = Math.min(Math.max(8, r.right - MENU_WIDTH), vw - MENU_WIDTH - 8);
    // open downward; flip up if not enough space below
    const spaceBelow = vh - r.bottom;
    const openUp = spaceBelow < MENU_MAX_HEIGHT && r.top > spaceBelow;
    const top = openUp ? Math.max(8, r.top - 6 - MENU_MAX_HEIGHT) : r.bottom + 6;
    setPos({ top, left });
  };

  useLayoutEffect(() => { if (open) place(); }, [open]);

  // context-menu `+` / «Добавить в плейлист» triggers this instance for matching track
  useEffect(() => {
    const onOpen = (e: Event) => { const id=(e as CustomEvent<{trackId?:string}>).detail?.trackId; if(id && id!==track.id) return; e.stopPropagation(); setOpen(true); place(); requestAnimationFrame(place); };
    window.addEventListener("aurora:open-add-playlist", onOpen as EventListener); return () => window.removeEventListener("aurora:open-add-playlist", onOpen as EventListener);
  }, [track.id]);

  useEffect(() => {
    if (!open) return;
    const reposition = () => place();
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node;
      const insideBtn = buttonRef.current?.contains(target);
      const insideMenu = menuRef.current?.contains(target);
      if (!insideBtn && !insideMenu) setOpen(false);
    };
    document.addEventListener("mousedown", onDocDown, true);
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
    return () => {
      document.removeEventListener("mousedown", onDocDown, true);
      window.removeEventListener("scroll", reposition, true);
      window.removeEventListener("resize", reposition);
    };
  }, [open]);

  const add = async (playlist: Playlist | null) => {
    if (busy) return;
    if (!playlist) { setCreating(true); setOpen(false); return; }
    setBusy(true);
    try {
      if (playlist.id.startsWith("local-")) {
        await api.localAddToPlaylist(playlist.id, track); // instant local; no YouTube quota
      } else {
        // YouTube track -> videoId; Spotify/Deezer `spotify::artist::title` / wave resolved on backend.
        await api.addToPlaylist(playlist.id, track.id); // `playlistItems.insert`
      }
      toast.push(`Добавлено в «${playlist.title}»`, "success");
      setAdded(true);
      setOpen(false);
      void refresh(true);
    } catch (e) {
      toast.push(typeof e === "string" ? e : "Не удалось добавить", "error");
    } finally { setBusy(false); }
  };

  const addLocal = async () => {
    if (busy) return; setBusy(true);
    try { const p = await api.localCreatePlaylist("Мой локальный плейлист"); await api.localAddToPlaylist(p.id, track); setLocalPlaylists(await api.localPlaylists()); toast.push(`Добавлено в «${p.title}»`, "success"); setAdded(true); setOpen(false); }
    catch { toast.push("Не удалось создать локальный плейлист", "error"); } finally { setBusy(false); }
  };

  const stop = (e: React.SyntheticEvent) => e.stopPropagation();

  return (
    <>
      <motion.button
        ref={buttonRef}
        type="button"
        aria-label="В плейлист"
        whileHover={{ scale: 1.12 }}
        whileTap={{ scale: 0.9 }}
        onMouseDown={stop}
        onClick={(e) => { e.stopPropagation(); e.preventDefault(); setOpen((v) => { const next = !v; if (next) requestAnimationFrame(place); return next; }); }}
        onKeyDown={(e) => e.stopPropagation()}
        className="flex h-7 w-7 items-center justify-center rounded-full border border-white/10 bg-white/[0.06] text-white/70 opacity-90 shadow-[inset_0_1px_0_rgba(255,255,255,0.10)] transition-opacity hover:bg-white/[0.12] hover:text-white"
      >
        {added ? <Check className="h-3.5 w-3.5 text-[#ff8fa6]" /> : <Plus className="h-3.5 w-3.5" />}
      </motion.button>

      {open && pos && createPortal(
        <motion.div
          ref={menuRef}
          initial={{ opacity: 0, y: -6, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: 0.14 }}
          className="liquid-glass fixed z-[9999] max-h-72 w-60 overflow-y-auto rounded-2xl p-1.5"
          style={{ top: pos.top, left: pos.left }}
          onMouseDown={stop}
          onClick={stop}
          onPointerDown={stop}
        >
          <div className="px-2 py-1.5 text-[10px] font-semibold uppercase tracking-[0.16em] text-white/35">Добавить в плейлист</div>
          {playlists.length === 0 && <div className="px-2 py-2 text-[11px] text-white/40">Нет своих плейлистов</div>}
          {allPlaylists.map((p) => (
            <button
              key={p.id}
              type="button"
              disabled={busy}
              onMouseDown={stop}
              onClick={(e) => { e.stopPropagation(); void add(p); }}
              className="flex w-full items-center gap-2 rounded-xl px-2 py-2 text-left text-[12px] text-white/85 hover:bg-white/[0.08] disabled:opacity-50"
            >
              <ListMusic className="h-3.5 w-3.5 shrink-0 text-white/45" />
              <span className="truncate">{p.title}</span>
              {p.id.startsWith("local-") && <span className="ml-auto text-[9px] text-white/30">local</span>}
            </button>
          ))}
          <div className="my-1 h-px bg-white/[0.06]" />
          <button
            type="button"
            disabled={busy}
            onMouseDown={stop}
            onClick={(e) => { e.stopPropagation(); void add(null); }}
            className="flex w-full items-center gap-2 rounded-xl px-2 py-2 text-left text-[12px] font-semibold text-[#ff8fa6] hover:bg-white/[0.08] disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" /> Новый плейлист
          </button>
          <button type="button" disabled={busy} onMouseDown={stop} onClick={(e)=>{e.stopPropagation();void addLocal();}} className="flex w-full items-center gap-2 rounded-xl px-2 py-2 text-left text-[12px] font-semibold text-white/75 hover:bg-white/[0.08] disabled:opacity-50"><Plus className="h-3.5 w-3.5" /> Локальный плейлист</button>
        </motion.div>,
        document.body,
      )}

      {creating && <CreatePlaylistModal onClose={() => setCreating(false)} initialTitle="" />}
    </>
  );
}
