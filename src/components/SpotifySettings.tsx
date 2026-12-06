import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { useLibrary } from "../state/LibraryContext";
import { useToast } from "../state/ToastContext";

// Spotify — OFFICIAL OAuth 2.0 API ONLY (no sp_dc, no public-link mode, no keyless).
export function SpotifySettings() {
  const toast = useToast();
  const { refreshSpotify } = useLibrary();
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [connected, setConnected] = useState(false);
  const [accountName, setAccountName] = useState<string | null>(null);
  const [hasCredentials, setHasCredentials] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const redirectUri = "http://127.0.0.1:43821/callback";

  const refreshStatus = async () => {
    try {
      const s = (await api.spotifyStatus()) as { authenticated?: boolean; hasCredentials?: boolean; accountName?: string };
      setConnected(Boolean(s.authenticated)); setHasCredentials(Boolean(s.hasCredentials)); setAccountName(s.accountName ?? null);
    } catch { /* ignore */ }
  };
  useEffect(() => { void refreshStatus(); void refreshSpotify(); }, []);

  const copy = async (v: string) => { try { await navigator.clipboard.writeText(v); toast.push("Скопировано", "success"); } catch { /* ignore */ } };

  return (
    <section className="liquid-glass-inner rounded-2xl border border-white/[0.1] p-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2"><span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#1ed760]/20 text-[#1ed760]"><SpotifyMark /></span><h3 className="text-[13px] font-semibold text-white">Spotify</h3></div>
        <span className={"rounded-full px-2 py-0.5 text-[10px] font-semibold " + (connected ? "bg-[#1ed760]/15 text-[#1ed760]" : "bg-white/[0.06] text-white/45")}>{connected ? "Подключено" : "Не подключено"}</span>
      </div>

      <div className="mt-3 space-y-2">
        <input value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="Spotify Client ID" className="liquid-glass-inner w-full rounded-lg px-3 py-2 text-[12px] text-white outline-none placeholder:text-white/30" />
        <input value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} placeholder="Spotify Client Secret" type="password" className="liquid-glass-inner w-full rounded-lg px-3 py-2 text-[12px] text-white outline-none placeholder:text-white/30" />
        <div className="flex items-center justify-between gap-2 rounded-lg bg-black/25 px-3 py-2 text-[11px] text-white/55"><span className="truncate">Redirect URI: <span className="text-white/80">{redirectUri}</span></span><button type="button" onClick={() => void copy(redirectUri)} className="rounded-md bg-white/[0.08] px-2 py-1 text-white/80 hover:bg-white/[0.14]">Копировать</button></div>
        {!connected ? (
          <button type="button" disabled={busy || !clientId} onClick={async () => { setBusy(true); try { await api.spotifyLogin(clientId, clientSecret); await refreshStatus(); void refreshSpotify(); toast.push("Spotify подключён", "success"); } catch (e) { toast.push(typeof e === "string" ? e : "Ошибка Spotify", "error"); } finally { setBusy(false); } }} className="w-full rounded-lg border border-[#1ed760]/30 bg-[#1ed760]/15 px-3 py-2 text-[12px] font-semibold text-[#1ed760] disabled:opacity-50">{busy ? "Подключение…" : "Подключить Spotify"}</button>
        ) : (
          <div className="flex items-center justify-between gap-2 rounded-lg bg-white/[0.04] px-3 py-2 text-[12px] text-white/80">
            <span className="truncate">{accountName ?? "Аккаунт Spotify"}</span>
            <button type="button" onClick={async () => { await api.spotifyLogout(); await refreshStatus(); void refreshSpotify(); }} className="rounded-md bg-white/[0.06] px-2 py-1 text-[11px] font-medium text-white/80 hover:bg-red-500/20 hover:text-red-300">Отключить</button>
          </div>
        )}
      </div>

      {/* built-in beginner guide */}
      <div className="mt-3 rounded-xl border border-white/[0.08] bg-white/[0.03]">
        <button type="button" onClick={() => setHelpOpen((v) => !v)} className="flex w-full items-center justify-between px-3 py-2.5 text-[12px] font-semibold text-white/80"><span>Как подключить Spotify (инструкция)</span><span className="text-white/40">{helpOpen ? "▾" : "▸"}</span></button>
        {helpOpen && (
          <ol className="space-y-2 px-3 pb-3 pt-1 text-[11px] leading-relaxed text-white/55">
            <li><b className="text-white/80">Шаг 1.</b> Друг с подпиской Spotify Premium заходит на <a href="https://developer.spotify.com/dashboard" onClick={(e) => { e.preventDefault(); void api.openUrl("https://developer.spotify.com/dashboard"); }} className="cursor-pointer text-[#1ed760] underline-offset-2 hover:underline">developer.spotify.com/dashboard</a> → нажимает <b className="text-white/80">Create app</b>.</li>
            <li><b className="text-white/80">Шаг 2.</b> В поле <b className="text-white/80">Redirect URIs</b> вписывает <span className="text-white/80">http://127.0.0.1:43821/callback</span>, нажимает <b className="text-white/80">Add</b>, ставит галочку <b className="text-white/80">Web API</b> и жмёт <b className="text-white/80">Save</b>.</li>
            <li><b className="text-white/80">Шаг 3.</b> В <b className="text-white/80">Settings</b> копирует <b className="text-white/80">Client ID</b> и <b className="text-white/80">Client Secret</b>, а во вкладке <b className="text-white/80">User Management</b> добавляет ваш email (до 5 человек).</li>
            <li><b className="text-white/80">Шаг 4.</b> Вы вставляете эти два ключа сюда и нажимаете <b className="text-white/80">«Подключить Spotify»</b>.</li>
          </ol>
        )}
      </div>
      {hasCredentials && !connected && <div className="mt-2 text-[10.5px] text-white/35">Ключи сохранены — нажмите «Подключить Spotify».</div>}
    </section>
  );
}

function SpotifyMark() { return (<svg viewBox="0 0 24 24" fill="currentColor" className="h-3.5 w-3.5"><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm4.6 14.4c-.2.3-.5.4-.8.2-2.3-1.4-5.1-1.7-8.5-.9-.3.1-.6-.1-.7-.4-.1-.3.1-.6.4-.7 3.7-.8 6.7-.5 9.3 1.1.3.1.4.5.3.7Zm1.2-2.7c-.2.3-.6.5-.9.2-2.6-1.6-6.6-2.1-9.7-1.1-.4.1-.7-.1-.8-.5-.1-.4.1-.7.5-.8 3.6-1.1 7.9-.5 10.8 1.3.3.2.4.6.1.9Zm.1-2.8C13.9 9 8.8 8.8 5.8 9.8c-.4.1-.8-.1-1-.5-.1-.4.1-.8.5-1 3.4-1 9-.8 12.6 1.3.4.2.5.7.3 1.1-.2.3-.7.4-1.1.1Z" /></svg>); }
