import { useEffect, useState } from "react";
import { api, errorMessage, humanizeError } from "../lib/api";
import { useToast } from "../state/ToastContext";
import type { Playlist, SyncLink } from "../types";

export function SyncSettings() {
  const toast = useToast();
  const [links, setLinks] = useState<SyncLink[]>([]);
  const [spotifyPlaylists, setSpotifyPlaylists] = useState<Playlist[]>([]);
  const [youtubePlaylists, setYoutubePlaylists] = useState<Playlist[]>([]);
  const [spotifyId, setSpotifyId] = useState("");
  const [youtubeId, setYoutubeId] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void api.syncList().then(setLinks).catch(() => undefined);
    void api.spotifyLibrary().then(setSpotifyPlaylists).catch(() => undefined);
    void api.library().then((lib) => setYoutubePlaylists(lib.playlists)).catch(() => undefined);
  }, []);

  const spotifyName = spotifyPlaylists.find((p) => p.id === spotifyId)?.title ?? "";
  const youtubeName = youtubePlaylists.find((p) => p.id === youtubeId)?.title ?? "";
  const showError = (error: unknown) => toast.push(humanizeError(errorMessage(error)), "error");

  return (
    <section className="liquid-glass-inner rounded-2xl border border-white/[0.1] p-4">
      <h3 className="text-[13px] font-semibold text-white">Автосинхронизация Spotify → YouTube</h3>
      <p className="mt-1 text-[11px] leading-relaxed text-white/45">
        Новые треки из плейлиста Spotify добавляются в связанный плейлист YouTube. Проверка при запуске и каждые 3 минуты; не тратит квоту, если `snapshot_id` не изменился.
      </p>

      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <select value={spotifyId} onChange={(e) => setSpotifyId(e.target.value)} className="liquid-glass-inner rounded-lg px-3 py-2 text-[12px] text-white outline-none">
          <option value="">Плейлист Spotify…</option>
          {spotifyPlaylists.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
        </select>
        <select value={youtubeId} onChange={(e) => setYoutubeId(e.target.value)} className="liquid-glass-inner rounded-lg px-3 py-2 text-[12px] text-white outline-none">
          <option value="">Плейлист YouTube…</option>
          {youtubePlaylists.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
        </select>
      </div>
      <button
        type="button"
        disabled={!spotifyId || !youtubeId}
        onClick={async () => {
          const link: SyncLink = {
            id: `${spotifyId}->${youtubeId}`,
            spotifyPlaylistId: spotifyId,
            spotifyPlaylistName: spotifyName,
            youtubePlaylistId: youtubeId,
            youtubePlaylistTitle: youtubeName,
            enabled: true,
            lastCheckedAt: null,
            lastSnapshotId: null,
            lastSyncedAt: null,
            addedCount: 0,
          };
          setLinks(await api.syncUpsert(link));
        }}
        className="mt-2 rounded-lg border border-white/15 bg-white/[0.05] px-3 py-2 text-[12px] font-medium text-white/85 disabled:opacity-50"
      >Связать плейлисты</button>

      <div className="mt-3 space-y-2">
        {links.length === 0 && <div className="text-[11px] text-white/35">Связок пока нет.</div>}
        {links.map((link) => (
          <div key={link.id} className="rounded-xl bg-white/[0.04] p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0 text-[12px] text-white/80">
                <span className="text-[#1ed760]">{link.spotifyPlaylistName || link.spotifyPlaylistId}</span>
                <span className="text-white/30"> → </span>
                <span className="text-[#ff4d4d]">{link.youtubePlaylistTitle || link.youtubePlaylistId}</span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={async () => setLinks(await api.syncUpsert({ ...link, enabled: !link.enabled }))}
                  className={"rounded-md px-2 py-1 text-[10px] font-semibold " + (link.enabled ? "bg-[#1ed760]/15 text-[#1ed760]" : "bg-white/[0.06] text-white/45")}
                >{link.enabled ? "Вкл" : "Выкл"}</button>
                <button type="button" onClick={async () => setLinks(await api.syncRemove(link.id))} className="rounded-md bg-white/[0.06] px-2 py-1 text-[10px] text-white/55">Удалить</button>
              </div>
            </div>
            <div className="mt-2 flex items-center justify-between gap-2 text-[10px] text-white/40">
              <span>
                {link.lastCheckedAt ? `Проверено: ${new Date(link.lastCheckedAt * 1000).toLocaleTimeString()}` : "Ещё не проверялось"}
                {link.lastSyncedAt ? ` · синхр. ${new Date(link.lastSyncedAt * 1000).toLocaleTimeString()}` : ""}
                {link.addedCount ? ` · добавлено ${link.addedCount}` : ""}
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    const added = await api.syncNow(link.id);
                    toast.push(added > 0 ? `Добавлено ${added} новых треков из Spotify в YouTube` : "Новых треков нет", added > 0 ? "success" : "info");
                    setLinks(await api.syncList());
                  } catch (e) { showError(e); }
                  finally { setBusy(false); }
                }}
                className="rounded-md border border-white/15 bg-white/[0.05] px-2 py-1 font-semibold text-white/80 disabled:opacity-50"
              >Синхронизировать сейчас</button>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
