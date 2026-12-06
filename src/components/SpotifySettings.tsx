import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { useLibrary } from "../state/LibraryContext";
import { useToast } from "../state/ToastContext";

// Spotify DUAL MODE in Apple Liquid Glass.
//   Mode 1 "Вход через Spotify API (рекомендуется)": Client ID/Secret + OAuth, no 100 cap, private.
//   Mode 2 "Без входа (по публичной ссылке)": public playlist URL + optional `sp_dc`.
type SpotifyMode = "oauth" | "public";

export function SpotifySettings() {
  const toast = useToast();
  const { refreshSpotify } = useLibrary();
  const [mode, setMode] = useState<SpotifyMode>("oauth");
  const [helpOpen, setHelpOpen] = useState(false);

  // Mode 1
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [connected, setConnected] = useState(false);
  const [hasCredentials, setHasCredentials] = useState(false);

  // Mode 2
  const [link, setLink] = useState("");
  const [spDc, setSpDc] = useState("");
  const [showSpDc, setShowSpDc] = useState(false);
  const [spDcSet, setSpDcSet] = useState(false);

  const [busy, setBusy] = useState(false);
  const [playlists, setPlaylists] = useState<{ id: string; title: string }[]>([]);
  const redirectUri = "http://127.0.0.1:43821/callback";

  const refresh = async () => { try { setPlaylists(await api.spotifyLibrary()); } catch { /* ignore */ } };
  const refreshStatus = async () => {
    try {
      const s = (await api.spotifyStatus()) as { authenticated?: boolean; hasCredentials?: boolean; spDcSet?: boolean };
      setConnected(Boolean(s.authenticated)); setHasCredentials(Boolean(s.hasCredentials)); setSpDcSet(Boolean(s.spDcSet));
    } catch { /* ignore */ }
  };
  useEffect(() => { void refresh(); void refreshStatus(); }, []);

  const copy = async (v: string) => { try { await navigator.clipboard.writeText(v); toast.push("Скопировано", "success"); } catch { /* ignore */ } };

  return (
    <section className="liquid-glass-inner rounded-2xl border border-white/[0.1] p-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2"><span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#1ed760]/20 text-[#1ed760]"><SpotifyMark /></span><h3 className="text-[13px] font-semibold text-white">Spotify</h3></div>
        <span className={"rounded-full px-2 py-0.5 text-[10px] font-semibold " + (connected || mode === "public" ? "bg-[#1ed760]/15 text-[#1ed760]" : "bg-white/[0.06] text-white/45")}>{connected ? "Подключено" : mode === "public" ? "Без входа" : "Не подключено"}</span>
      </div>

      {/* mode switcher */}
      <div className="liquid-glass-inner mt-3 grid grid-cols-2 gap-1 rounded-full p-1 text-[11.5px] font-semibold">
        <button type="button" onClick={() => setMode("oauth")} className={"rounded-full px-2 py-1.5 transition-colors " + (mode === "oauth" ? "bg-white/[0.12] text-white" : "text-white/50 hover:text-white/80")}>Вход через Spotify API</button>
        <button type="button" onClick={() => setMode("public")} className={"rounded-full px-2 py-1.5 transition-colors " + (mode === "public" ? "bg-white/[0.12] text-white" : "text-white/50 hover:text-white/80")}>Без входа (по ссылке)</button>
      </div>

      {mode === "oauth" ? (
        <div className="mt-3 space-y-2">
          <p className="text-[10.5px] leading-relaxed text-white/40">Рекомендуется, если есть ключи от друга с Premium. Загружает все личные и приватные плейлисты без лимита в 100 треков.</p>
          <input value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="Spotify Client ID" className="liquid-glass-inner w-full rounded-lg px-3 py-2 text-[12px] text-white outline-none placeholder:text-white/30" />
          <input value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} placeholder="Spotify Client Secret" type="password" className="liquid-glass-inner w-full rounded-lg px-3 py-2 text-[12px] text-white outline-none placeholder:text-white/30" />
          <div className="flex items-center justify-between gap-2 rounded-lg bg-black/25 px-3 py-2 text-[11px] text-white/55"><span className="truncate">Redirect URI: <span className="text-white/80">{redirectUri}</span></span><button type="button" onClick={() => void copy(redirectUri)} className="rounded-md bg-white/[0.08] px-2 py-1 text-white/80 hover:bg-white/[0.14]">Копировать</button></div>
          <div className="flex gap-2">
            {!connected ? (
              <button type="button" disabled={busy || !clientId} onClick={async () => { setBusy(true); try { await api.spotifyLogin(clientId, clientSecret); await refreshStatus(); await refresh(); void refreshSpotify(); toast.push("Spotify подключён", "success"); } catch (e) { toast.push(typeof e === "string" ? e : "Ошибка Spotify", "error"); } finally { setBusy(false); } }} className="flex-1 rounded-lg border border-[#1ed760]/30 bg-[#1ed760]/15 px-3 py-2 text-[12px] font-semibold text-[#1ed760] disabled:opacity-50">{busy ? "Подключение…" : "Подключить Spotify"}</button>
            ) : (
              <button type="button" onClick={async () => { await api.spotifyLogout(); await refreshStatus(); await refresh(); void refreshSpotify(); }} className="flex-1 rounded-lg border border-white/15 bg-white/[0.05] px-3 py-2 text-[12px] font-medium text-white/80">Выйти</button>
            )}
          </div>
        </div>
      ) : (
        <div className="mt-3 space-y-2">
          <p className="text-[10.5px] leading-relaxed text-white/40">Добавьте публичный плейлист `https://open.spotify.com/playlist/…`. Никакие ключи не нужны; аудио ищется на YouTube.</p>
          <div className="flex gap-2">
            <input value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://open.spotify.com/playlist/<id>" className="liquid-glass-inner flex-1 rounded-lg px-3 py-2 text-[12px] text-white outline-none placeholder:text-white/30" />
            <button type="button" disabled={busy || !link.trim()} onClick={async () => { setBusy(true); try { await api.spotifyAddPlaylist(link.trim()); toast.push("Плейлист Spotify добавлен", "success"); setLink(""); await refresh(); void refreshSpotify(); } catch (e) { toast.push(typeof e === "string" ? e : "Не удалось добавить", "error"); } finally { setBusy(false); } }} className="rounded-lg border border-[#1ed760]/30 bg-[#1ed760]/15 px-3 py-2 text-[12px] font-semibold text-[#1ed760] disabled:opacity-50">Добавить</button>
          </div>
          {/* optional sp_dc */}
          <div className="rounded-xl border border-white/[0.08] bg-white/[0.03] p-3">
            <div className="mb-1.5 flex items-center justify-between"><span className="text-[11px] font-medium text-white/55">Spotify Cookie (`sp_dc`) — опц. для 1000+</span><span className={"rounded-full px-2 py-0.5 text-[9px] font-semibold " + (spDcSet ? "bg-[#1ed760]/15 text-[#1ed760]" : "bg-white/[0.06] text-white/40")}>{spDcSet ? "Задано" : "Не задано"}</span></div>
            <div className="flex gap-2">
              <div className="relative flex-1"><input value={spDc} onChange={(e) => setSpDc(e.target.value)} type={showSpDc ? "text" : "password"} placeholder="значение sp_dc" className="liquid-glass-inner w-full rounded-lg px-3 py-2 pr-9 text-[12px] text-white outline-none placeholder:text-white/30" /><button type="button" onClick={() => setShowSpDc((v) => !v)} className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] text-white/45 hover:text-white/80">{showSpDc ? "Скрыть" : "Показать"}</button></div>
              <button type="button" disabled={busy} onClick={async () => { setBusy(true); try { await api.spotifySetSpDc(spDc.trim()); setSpDcSet(spDc.trim().length > 0); toast.push("sp_dc сохранена, кэш сброшен", "success"); await refresh(); void refreshSpotify(); } catch (e) { toast.push(typeof e === "string" ? e : "Не удалось", "error"); } finally { setBusy(false); } }} className="rounded-lg border border-white/15 bg-white/[0.05] px-3 py-2 text-[12px] font-semibold text-white/85 disabled:opacity-50">Сохранить</button>
            </div>
            <p className="mt-2 text-[10.5px] leading-relaxed text-white/40">Откройте open.spotify.com → F12 → Application (Приложение) → Cookies → скопируйте значение `sp_dc`. Бесплатно, без Premium.</p>
          </div>
        </div>
      )}

      {/* built-in beginner guide */}
      <div className="mt-3 rounded-xl border border-white/[0.08] bg-white/[0.03]">
        <button type="button" onClick={() => setHelpOpen((v) => !v)} className="flex w-full items-center justify-between px-3 py-2.5 text-[12px] font-semibold text-white/80"><span>Как подключить Spotify (простая инструкция)</span><span className="text-white/40">{helpOpen ? "▾" : "▸"}</span></button>
        {helpOpen && (
          <ol className="space-y-2 px-3 pb-3 pt-1 text-[11px] leading-relaxed text-white/55">
            <li><b className="text-white/80">Шаг 1.</b> Друг с подпиской Spotify Premium заходит на <span className="text-white/80">developer.spotify.com/dashboard</span> → нажимает <b className="text-white/80">Create app</b>.</li>
            <li><b className="text-white/80">Шаг 2.</b> В поле <b className="text-white/80">Redirect URIs</b> вписывает <span className="text-white/80">http://127.0.0.1:43821/callback</span> и обязательно нажимает <b className="text-white/80">Add</b>; ниже ставит галочку <b className="text-white/80">Web API</b> и жмёт <b className="text-white/80">Save</b>.</li>
            <li><b className="text-white/80">Шаг 3.</b> В <b className="text-white/80">Settings</b> копирует <b className="text-white/80">Client ID</b> и <b className="text-white/80">Client Secret</b>; во вкладке <b className="text-white/80">User Management</b> добавляет ваш email (до 5 человек).</li>
            <li><b className="text-white/80">Шаг 4.</b> Вставьте эти два ключа сюда и нажмите <b className="text-white/80">«Подключить Spotify»</b>. <span className="text-white/40">(Или выберите «Без входа» и добавьте публичный плейлист по ссылке.)</span></li>
          </ol>
        )}
      </div>

      {playlists.length > 0 && (
        <div className="mt-3 space-y-1.5">
          {playlists.map((p) => (<div key={p.id} className="flex items-center justify-between gap-2 rounded-lg bg-white/[0.04] px-3 py-2 text-[12px] text-white/80"><span className="truncate">{p.title}</span><button type="button" onClick={async () => { await api.spotifyRemovePlaylist(p.id); await refresh(); void refreshSpotify(); }} className="rounded-md bg-white/[0.06] px-2 py-1 text-[10px] text-white/55 hover:bg-red-500/20 hover:text-red-300">Удалить</button></div>))}
        </div>
      )}
      {hasCredentials && !connected && <div className="mt-2 text-[10.5px] text-white/35">Ключи сохранены — нажмите «Подключить Spotify».</div>}
    </section>
  );
}

function SpotifyMark() { return (<svg viewBox="0 0 24 24" fill="currentColor" className="h-3.5 w-3.5"><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm4.6 14.4c-.2.3-.5.4-.8.2-2.3-1.4-5.1-1.7-8.5-.9-.3.1-.6-.1-.7-.4-.1-.3.1-.6.4-.7 3.7-.8 6.7-.5 9.3 1.1.3.1.4.5.3.7Zm1.2-2.7c-.2.3-.6.5-.9.2-2.6-1.6-6.6-2.1-9.7-1.1-.4.1-.7-.1-.8-.5-.1-.4.1-.7.5-.8 3.6-1.1 7.9-.5 10.8 1.3.3.2.4.6.1.9Zm.1-2.8C13.9 9 8.8 8.8 5.8 9.8c-.4.1-.8-.1-1-.5-.1-.4.1-.8.5-1 3.4-1 9-.8 12.6 1.3.4.2.5.7.3 1.1-.2.3-.7.4-1.1.1Z" /></svg>); }
