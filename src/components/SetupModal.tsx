import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { SpotifySettings } from "./SpotifySettings";
import { SyncSettings } from "./SyncSettings";
import {
  AlertTriangle,
  CheckCircle2,
  Cookie,
  ExternalLink,
  Eye,
  EyeOff,
  FolderOpen,
  HardDrive,
  Loader2,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UserRound,
  X,
} from "lucide-react";
import clsx from "clsx";
import { api, errorMessage, humanizeError, type YouTubeQuotaStatus } from "../lib/api";
import { useLibrary } from "../state/LibraryContext";
import { useToast } from "../state/ToastContext";

const CONSOLE_URL = "https://console.cloud.google.com/apis/credentials";
const API_URL = "https://console.cloud.google.com/apis/library/youtube.googleapis.com";

export function SetupModal() {
  const { settingsOpen, setSettingsOpen, status, library, refresh, setStatus } = useLibrary();
  // crossfade persisted `%APPDATA%...\config.json`
  useEffect(() => { void api.getCrossfade().then((c)=>{ setCrossfadeState(!!c.crossfade); setCrossfadeDurationState(Math.max(1,Math.min(12,c.crossfadeDuration||4))); }).catch(()=>undefined); }, []);
  const toast = useToast();

  const [clientId, setClientId] = useState(status?.clientId ?? "");
  const [clientSecret, setClientSecret] = useState("");
  const [youtubeDataApiKey, setYoutubeDataApiKey] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [showYoutubeDataApiKey, setShowYoutubeDataApiKey] = useState(false);
  const [youtubeQuota, setYoutubeQuota] = useState<YouTubeQuotaStatus | null>(null);

  useEffect(() => { setClientId(status?.clientId ?? ""); }, [status?.clientId]);
  const [crossfade, setCrossfadeState] = useState(false);
  const [crossfadeDuration, setCrossfadeDurationState] = useState(4);
  const [saving, setSaving] = useState(false);
  const [loggingIn, setLoggingIn] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [youtubeBusy, setYoutubeBusy] = useState<string | null>(null);
  const cookiesFileRef = useRef<HTMLInputElement | null>(null);

  const authenticated = Boolean(status?.authenticated);
  const hasCredentials = Boolean(status?.hasCredentials);

  useEffect(() => {
    if (!settingsOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !loggingIn) {
        setSettingsOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [settingsOpen, loggingIn, setSettingsOpen]);

  const refreshYoutubeQuota = async () => {
    try { setYoutubeQuota(await api.getYoutubeQuota()); } catch { /* keyless fallback */ }
  };

  useEffect(() => { if (settingsOpen) void refreshYoutubeQuota(); }, [settingsOpen]);

  const close = () => {
    if (loggingIn) return;
    setSettingsOpen(false);
  };

  const saveYoutubeDataApiKey = async () => {
    try {
      const next = await api.setYoutubeDataApiKey(youtubeDataApiKey.trim());
      setStatus(next);
      setYoutubeDataApiKey("");
      await refreshYoutubeQuota();
      toast.push("YouTube Data API v3 key сохранён.", "success");
    } catch (error) {
      toast.push(humanizeError(errorMessage(error)), "error");
    }
  };

  const saveCredentials = async (): Promise<boolean> => {
    if (!clientId.trim()) {
      toast.push("Укажите OAuth Client ID.", "error");
      return false;
    }
    if (!clientSecret.trim() && !status?.clientSecretSet) {
      toast.push("Укажите OAuth Client Secret.", "error");
      return false;
    }
    setSaving(true);
    try {
      const next = await api.saveCredentials(clientId.trim(), clientSecret.trim());
      setStatus(next);
      setClientSecret("");
      toast.push("OAuth-ключи сохранены.", "success");
      return true;
    } catch (error) {
      toast.push(humanizeError(errorMessage(error)), "error");
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const saved = await saveCredentials();
    if (!saved) return;
    setLoggingIn(true);
    try {
      const next = await api.login();
      setStatus(next);
      await refresh(true);
      toast.push("Аккаунт Google подключён.", "success");
      setSettingsOpen(false);
    } catch (error) {
      toast.push(humanizeError(errorMessage(error)), "error");
    } finally {
      setLoggingIn(false);
    }
  };

  const handleLogin = async () => {
    setLoggingIn(true);
    try {
      const next = await api.login();
      setStatus(next);
      await refresh(true);
      toast.push("Аккаунт Google подключён.", "success");
      setSettingsOpen(false);
    } catch (error) {
      toast.push(humanizeError(errorMessage(error)), "error");
    } finally {
      setLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    setBusy("logout");
    try {
      const next = await api.logout();
      setStatus(next);
      await refresh(true);
      toast.push("Вы вышли из аккаунта. Библиотека переключена в демо-режим.", "info");
    } catch (error) {
      toast.push(humanizeError(errorMessage(error)), "error");
    } finally {
      setBusy(null);
    }
  };

  const handleYoutubeLogin = async () => {
    setYoutubeBusy("login");
    try {
      const next = await api.youtubeLogin();
      setStatus(next);
      toast.push("YouTube подключён — cookies.txt сохранён автоматически.", "success");
    } catch (error) {
      const raw = errorMessage(error);
      if (raw.startsWith("LOGIN_CANCELLED")) toast.push("Вход в YouTube отменён.", "info");
      else toast.push(humanizeError(raw), "error");
    } finally {
      setYoutubeBusy(null);
    }
  };

  const handleCookiesFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setYoutubeBusy("import");
    try {
      const content = await file.text();
      const next = await api.importCookiesText(content);
      setStatus(next);
      toast.push("cookies.txt сохранён в папку Aurora Music.", "success");
    } catch (error) {
      toast.push(humanizeError(errorMessage(error)), "error");
    } finally {
      setYoutubeBusy(null);
    }
  };

  const handleYoutubeLogout = async () => {
    setYoutubeBusy("logout");
    try {
      const next = await api.youtubeLogout();
      setStatus(next);
      toast.push("Вы вышли из YouTube: cookies.txt удалён.", "info");
    } catch (error) {
      toast.push(humanizeError(errorMessage(error)), "error");
    } finally {
      setYoutubeBusy(null);
    }
  };

  const handleRefresh = async () => {
    setBusy("refresh");
    try {
      await refresh(true);
      setStatus(await api.status());
      toast.push("Библиотека обновлена.", "success");
    } catch (error) {
      toast.push(humanizeError(errorMessage(error)), "error");
    } finally {
      setBusy(null);
    }
  };

  const handleClearCache = async () => {
    setBusy("cache");
    try {
      const freed = await api.clearCache();
      setStatus(await api.status());
      toast.push(`Кэш очищен, освобождено ${freed.toFixed(1)} МБ.`, "success");
    } catch (error) {
      toast.push(humanizeError(errorMessage(error)), "error");
    } finally {
      setBusy(null);
    }
  };

  const openLink = (url: string) => {
    api.openUrl(url).catch((error) => toast.push(errorMessage(error), "error"));
  };

  return (
    <AnimatePresence>
      {settingsOpen && (
        <motion.div
          key="setup"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/55 px-6"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) close();
          }}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.955, y: 18 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97, y: 10 }}
            transition={{ type: "spring", stiffness: 320, damping: 30 }}
            className="scroll-area relative flex max-h-[88vh] w-full max-w-[660px] flex-col overflow-y-auto rounded-[26px] liquid-glass"
          >
            <div className="sticky top-0 z-10 flex items-start gap-4 border-b border-white/[0.07] bg-[#121218]/95 px-7 pb-5 pt-6">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[#ff5c7a] via-[#c043b0] to-[#7a3cff] shadow-[0_12px_30px_-10px_rgba(255,55,95,0.7)]">
                <ShieldCheck className="h-5 w-5 text-white" />
              </div>
              <div className="min-w-0 flex-1">
                <h2 className="text-[19px] font-semibold tracking-[-0.02em] text-white">
                  {authenticated
                    ? "Аккаунт и настройки"
                    : hasCredentials
                      ? "Войдите в YouTube Music"
                      : "Подключите YouTube Music"}
                </h2>
                <p className="mt-1 text-[12px] leading-relaxed text-white/42">
                  {authenticated
                    ? "Управляйте подключением, cookies и локальным кэшем."
                    : "Нужен OAuth-клиент Google типа «Desktop app». Это займёт пару минут."}
                </p>
              </div>
              <motion.button
                type="button"
                aria-label="Закрыть"
                whileHover={{ scale: 1.08, backgroundColor: "rgba(255,255,255,0.1)" }}
                whileTap={{ scale: 0.92 }}
                onClick={close}
                disabled={loggingIn}
                className="flex h-8 w-8 items-center justify-center rounded-full text-white/45 transition-colors hover:text-white disabled:opacity-30"
              >
                <X className="h-4 w-4" />
              </motion.button>
            </div>

            <div className="space-y-6 px-7 pb-7 pt-5">
              <section className="rounded-2xl border border-white/[0.07] bg-white/[0.03] p-4">
                <div className="flex items-center gap-3">
                  <div className="relative flex h-10 w-10 items-center justify-center rounded-full bg-gradient-to-br from-[#ff5c7a] to-[#8b3dff] text-[12px] font-bold text-white">
                    <UserRound className="h-4.5 w-4.5" />
                    <span
                      className={clsx(
                        "absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-[#14141b]",
                        authenticated ? "bg-emerald-400" : "bg-amber-400",
                      )}
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-semibold text-white/88">
                      {authenticated
                        ? status?.channelTitle || "Google-аккаунт подключён"
                        : "Демо-режим"}
                    </div>
                    <div className="text-[11px] text-white/38">
                      {authenticated
                        ? "Доступ только на чтение: плейлисты и лайки."
                        : "Плеер работает, но библиотека — демонстрационная."}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <motion.button
                      type="button"
                      whileHover={{ scale: 1.05 }}
                      whileTap={{ scale: 0.95 }}
                      onClick={handleRefresh}
                      disabled={busy !== null}
                      className="flex h-8 items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.05] px-3 text-[11px] font-medium text-white/70"
                    >
                      {busy === "refresh" ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3 w-3" />
                      )}
                      Обновить
                    </motion.button>
                    {authenticated && (
                      <motion.button
                        type="button"
                        whileHover={{ scale: 1.05 }}
                        whileTap={{ scale: 0.95 }}
                        onClick={handleLogout}
                        disabled={busy !== null}
                        className="flex h-8 items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.05] px-3 text-[11px] font-medium text-white/70"
                      >
                        {busy === "logout" ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <LogOut className="h-3 w-3" />
                        )}
                        Выйти
                      </motion.button>
                    )}
                  </div>
                </div>
              </section>

              {!authenticated && (
                <section className="rounded-2xl border border-white/[0.07] bg-white/[0.025] p-4">
                  <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-white/32">
                    Как получить ключи
                  </div>
                  <ol className="mt-3 space-y-2 text-[12px] leading-relaxed text-white/52">
                    <li className="flex gap-2.5">
                      <Step n="1" />
                      <span>
                        Создайте проект в{" "}
                        <button
                          type="button"
                          onClick={() => openLink(CONSOLE_URL)}
                          className="inline-flex items-center gap-0.5 font-medium text-[#ff8ba3] hover:underline"
                        >
                          Google Cloud Console
                          <ExternalLink className="h-2.5 w-2.5" />
                        </button>{" "}
                        и включите{" "}
                        <button
                          type="button"
                          onClick={() => openLink(API_URL)}
                          className="inline-flex items-center gap-0.5 font-medium text-[#ff8ba3] hover:underline"
                        >
                          YouTube Data API v3
                          <ExternalLink className="h-2.5 w-2.5" />
                        </button>
                        .
                      </span>
                    </li>
                    <li className="flex gap-2.5">
                      <Step n="2" />
                      <span>
                        В разделе «Credentials» нажмите «Create credentials» → «OAuth client
                        ID» → тип <span className="text-white/75">Desktop app</span>.
                      </span>
                    </li>
                    <li className="flex gap-2.5">
                      <Step n="3" />
                      <span>
                        Скопируйте <span className="text-white/75">Client ID</span> и{" "}
                        <span className="text-white/75">Client Secret</span> в поля ниже.
                      </span>
                    </li>
                    <li className="flex gap-2.5">
                      <Step n="4" />
                      <span>
                        На экране согласия добавьте свой Google-аккаунт в тестовые
                        пользователи, если приложение в статусе Testing.
                      </span>
                    </li>
                  </ol>
                </section>
              )}

              <form onSubmit={handleSubmit} className="space-y-3.5">
                <Field
                  label="YouTube Data API v3 Key"
                  hint={status?.youtubeDataApiKeySet ? "ключ уже подключён — введите новый, чтобы заменить" : "опционально; можно подхватить из .env / окружения"}
                >
                  <div className="relative">
                    <input
                      value={youtubeDataApiKey}
                      onChange={(event) => setYoutubeDataApiKey(event.target.value)}
                      type={showYoutubeDataApiKey ? "text" : "password"}
                      placeholder={status?.youtubeDataApiKeySet ? "••••••••••••••••" : "AIza..."}
                      spellCheck={false}
                      autoComplete="off"
                      className="h-10 w-full rounded-xl border border-white/[0.09] bg-black/25 px-3 pr-10 text-[12.5px] text-white/88 placeholder:text-white/22 outline-none transition-colors focus:border-white/20"
                    />
                    <button
                      type="button"
                      aria-label={showYoutubeDataApiKey ? "Скрыть" : "Показать"}
                      onClick={() => setShowYoutubeDataApiKey((current) => !current)}
                      className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-white/35 transition-colors hover:bg-white/5 hover:text-white/70"
                    >
                      {showYoutubeDataApiKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => void saveYoutubeDataApiKey()}
                      className="rounded-full border border-white/15 bg-white/[0.05] px-3 py-1.5 text-[11px] font-medium text-white/75 hover:bg-white/[0.1]"
                    >
                      Сохранить API key
                    </button>
                    <span className="text-[10.5px] tabular-nums text-white/45">
                      Использовано сегодня: {youtubeQuota?.usedToday ?? 0} / {youtubeQuota?.softDailyLimit ?? 2500} units
                      <span className="ml-1 text-white/30">(бесплатно {youtubeQuota?.freeDailyLimit ?? 10000}; reset {youtubeQuota?.reset ?? "00:00 PST"})</span>
                    </span>
                  </div>
                </Field>

                <Field label="OAuth Client ID">
                  <input
                    value={clientId}
                    onChange={(event) => setClientId(event.target.value)}
                    placeholder="1234567890-abc123.apps.googleusercontent.com"
                    spellCheck={false}
                    autoComplete="off"
                    className="h-10 w-full rounded-xl border border-white/[0.09] bg-black/25 px-3 text-[12.5px] text-white/88 placeholder:text-white/22 outline-none transition-colors focus:border-white/20"
                  />
                </Field>

                <Field
                  label="OAuth Client Secret"
                  hint={status?.clientSecretSet ? "уже сохранён — оставьте пустым, чтобы не менять" : undefined}
                >
                  <div className="relative">
                    <input
                      value={clientSecret}
                      onChange={(event) => setClientSecret(event.target.value)}
                      type={showSecret ? "text" : "password"}
                      placeholder={status?.clientSecretSet ? "••••••••••••••••" : "GOCSPX-..."}
                      spellCheck={false}
                      autoComplete="off"
                      className="h-10 w-full rounded-xl border border-white/[0.09] bg-black/25 px-3 pr-10 text-[12.5px] text-white/88 placeholder:text-white/22 outline-none transition-colors focus:border-white/20"
                    />
                    <button
                      type="button"
                      aria-label={showSecret ? "Скрыть" : "Показать"}
                      onClick={() => setShowSecret((current) => !current)}
                      className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-white/35 transition-colors hover:bg-white/5 hover:text-white/70"
                    >
                      {showSecret ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                </Field>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <motion.button
                    type="submit"
                    whileHover={{ scale: 1.02 }}
                    whileTap={{ scale: 0.98 }}
                    disabled={saving || loggingIn}
                    className="flex h-10 items-center gap-2 rounded-full bg-white px-5 text-[12.5px] font-semibold text-black shadow-[0_12px_30px_-12px_rgba(255,255,255,0.55)] disabled:opacity-50"
                  >
                    {saving || loggingIn ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <ShieldCheck className="h-4 w-4" />
                    )}
                    {loggingIn ? "Ожидаем вход…" : "Сохранить и войти"}
                  </motion.button>
                  <motion.button
                    type="button"
                    whileHover={{ scale: 1.02, backgroundColor: "rgba(255,255,255,0.1)" }}
                    whileTap={{ scale: 0.98 }}
                    disabled={saving || loggingIn}
                    onClick={() => void saveCredentials()}
                    className="flex h-10 items-center gap-2 rounded-full border border-white/10 bg-white/[0.045] px-4 text-[12.5px] font-medium text-white/75 disabled:opacity-50"
                  >
                    {saving && !loggingIn ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    )}
                    Только сохранить
                  </motion.button>
                  {hasCredentials && !authenticated && (
                    <motion.button
                      type="button"
                      whileHover={{ scale: 1.02 }}
                      whileTap={{ scale: 0.98 }}
                      disabled={saving || loggingIn}
                      onClick={handleLogin}
                      className="flex h-10 items-center gap-2 rounded-full border border-white/10 bg-white/[0.045] px-4 text-[12.5px] font-medium text-white/75 disabled:opacity-50"
                    >
                      <UserRound className="h-3.5 w-3.5" />
                      Войти в Google
                    </motion.button>
                  )}
                </div>

                <AnimatePresence>
                  {loggingIn && (
                    <motion.div
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: "auto" }}
                      exit={{ opacity: 0, height: 0 }}
                      className="overflow-hidden"
                    >
                      <div className="mt-2 flex items-start gap-2.5 rounded-xl border border-sky-400/20 bg-sky-400/[0.07] px-3.5 py-3 text-[11.5px] leading-relaxed text-sky-100/70">
                        <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-sky-300" />
                        <span>
                          Открылось окно браузера. Выберите Google-аккаунт и разрешите
                          доступ только на чтение. Окно вернётся сюда автоматически.
                        </span>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </form>

              <section className="space-y-3 border-t border-white/[0.06] pt-5">
                <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-white/32">
                  Воспроизведение
                </div>

                <div className="flex items-center gap-2.5 rounded-xl border border-white/[0.07] bg-white/[0.025] px-3.5 py-3">
                  <div
                    className={clsx(
                      "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg",
                      status?.ytDlpFound
                        ? "bg-emerald-400/10 text-emerald-300"
                        : "bg-amber-400/10 text-amber-300",
                    )}
                  >
                    {status?.ytDlpFound ? (
                      <CheckCircle2 className="h-4 w-4" />
                    ) : (
                      <AlertTriangle className="h-4 w-4" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-[12px] font-medium text-white/80">yt-dlp</div>
                    <div className="text-[10.5px] text-white/35">
                      {status?.ytDlpFound
                        ? "Найден — аудио извлекается локально без рекламы."
                        : "Не найден. Установите: winget install yt-dlp.yt-dlp"}
                    </div>
                  </div>
                </div>

                <div className="liquid-glass-inner rounded-xl px-3.5 py-3">
                  <div className="flex items-center gap-2.5">
                    <div
                      className={clsx(
                        "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg",
                        status?.youtubeAuthorized
                          ? "bg-emerald-400/10 text-emerald-300"
                          : "bg-white/[0.05] text-white/50",
                      )}
                    >
                      <Cookie className="h-4 w-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-[12px] font-medium text-white/80">
                        YouTube и треки 18+
                      </div>
                      <div className="text-[10.5px] leading-relaxed text-white/35">
                        {status?.youtubeAuthorized ? (
                          <span className="text-emerald-300/80">Авторизован</span>
                        ) : (
                          <span className="text-amber-300/80">Не авторизован</span>
                        )}
                        {" · "}вход убирает проверку «вы не бот» и открывает треки 18+.
                      </div>
                      {status?.cookiesPath && (
                        <div className="mt-1 truncate text-[10px] text-white/25" title={status.cookiesPath}>
                          {status.cookiesPath}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="mt-2.5 flex flex-wrap gap-2">
                    <motion.button
                      type="button"
                      whileHover={{ scale: 1.03 }}
                      whileTap={{ scale: 0.97 }}
                      onClick={handleYoutubeLogin}
                      disabled={youtubeBusy !== null}
                      className="flex h-9 items-center gap-1.5 rounded-lg border border-[#ff5c7a]/30 bg-[#ff5c7a]/15 px-3 text-[11px] font-semibold text-[#ff9db0] disabled:opacity-40"
                    >
                      {youtubeBusy === "login" ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <UserRound className="h-3 w-3" />
                      )}
                      Войти в YouTube
                    </motion.button>
                    <input
                      ref={cookiesFileRef}
                      type="file"
                      accept=".txt,text/plain"
                      className="hidden"
                      onChange={handleCookiesFile}
                    />
                    <motion.button
                      type="button"
                      whileHover={{ scale: 1.03 }}
                      whileTap={{ scale: 0.97 }}
                      onClick={() => cookiesFileRef.current?.click()}
                      disabled={youtubeBusy !== null}
                      className="flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.05] px-3 text-[11px] font-medium text-white/70 disabled:opacity-40"
                    >
                      {youtubeBusy === "import" ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <FolderOpen className="h-3 w-3" />
                      )}
                      Выбрать cookies.txt
                    </motion.button>
                    {status?.youtubeAuthorized && (
                      <motion.button
                        type="button"
                        whileHover={{ scale: 1.03 }}
                        whileTap={{ scale: 0.97 }}
                        onClick={handleYoutubeLogout}
                        disabled={youtubeBusy !== null}
                        className="flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-3 text-[11px] font-medium text-white/60 disabled:opacity-40"
                      >
                        {youtubeBusy === "logout" ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <LogOut className="h-3 w-3" />
                        )}
                        Выйти
                      </motion.button>
                    )}
                  </div>
                </div>

                {/* Smooth transitions (crossfade) */}
                <div className="liquid-glass-inner rounded-xl px-3.5 py-3">
                  <label className="flex items-center justify-between gap-3 text-[12px] font-medium text-white/80">
                    <span className="flex items-center gap-2"><input type="checkbox" checked={crossfade} onChange={(e) => { const v=e.target.checked; setCrossfadeState(v); void api.setCrossfade(v, crossfadeDuration).catch(()=>undefined); window.dispatchEvent(new Event("aurora:crossfade-changed")); }} className="h-4 w-4 accent-[#ff8fa6]" />Плавный переход (Кроссфейд)</span>
                    <span className="tabular-nums text-white/55">{crossfadeDuration} сек</span>
                  </label>
                  <input type="range" min={1} max={12} step={1} value={crossfadeDuration} disabled={!crossfade} onChange={(e) => { const v=Math.max(1,Math.min(12,Number(e.target.value))); setCrossfadeDurationState(v); void api.setCrossfade(crossfade, v).catch(()=>undefined); window.dispatchEvent(new Event("aurora:crossfade-changed")); }} className="mt-2 w-full accent-[#ff8fa6] disabled:opacity-40" aria-label="Длительность кроссфейда" />
                </div>

                <div className="flex items-center gap-2.5 rounded-xl border border-white/[0.07] bg-white/[0.025] px-3.5 py-3">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/[0.05] text-white/50">
                    <HardDrive className="h-4 w-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-[12px] font-medium text-white/80">
                      Локальный кэш аудио
                    </div>
                    <div className="text-[10.5px] text-white/35">
                      Кэш аудио: {(status?.cacheMb ?? 0).toFixed(1)} МБ / 1.5 ГБ
                    </div>
                  </div>
                  <motion.button
                    type="button"
                    whileHover={{ scale: 1.03 }}
                    whileTap={{ scale: 0.97 }}
                    onClick={handleClearCache}
                    disabled={busy !== null}
                    className="flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-3 text-[11px] font-medium text-white/60 transition-colors hover:text-white disabled:opacity-40"
                  >
                    {busy === "cache" ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Trash2 className="h-3 w-3" />
                    )}
                    Очистить кэш
                  </motion.button>
                </div>
              </section>

              {status?.needsWritePermission && (
                <div className="rounded-xl border border-amber-400/20 bg-amber-400/[0.07] px-3.5 py-3 text-[11.5px] leading-relaxed text-amber-100/75">
                  Для синхронизации нужны права на запись. Ваш токен Google создан с `youtube.readonly`.
                  <button type="button" onClick={async () => { try { setStatus(await api.googleRefreshPermissions()); } catch { /* ignore */ } }} className="mt-2 rounded-lg border border-amber-300/30 bg-amber-300/[0.1] px-3 py-1.5 text-[11px] font-semibold text-amber-100">
                    Обновить права Google
                  </button>
                </div>
              )}

              {library?.authError && (
                <div className="rounded-xl border border-amber-400/15 bg-amber-400/[0.06] px-3.5 py-3 text-[11.5px] leading-relaxed text-amber-100/65">
                  {library.authError}
                </div>
              )}

              <SpotifySettings />
              <SyncSettings />
              <div className="flex items-center justify-between pt-1 text-[10.5px] text-white/25">
                <span>
                  Aurora Music v{status?.version ?? "0.1.0"} · Rust + Tauri
                </span>
                <button type="button" onClick={() => window.dispatchEvent(new CustomEvent("aurora-check-update"))} className="rounded-full border border-white/15 bg-white/[0.05] px-3 py-1 text-[11px] font-medium text-white/75 hover:bg-white/[0.1]">Проверить обновления</button>
                <button
                  type="button"
                  onClick={close}
                  className="text-white/35 transition-colors hover:text-white/70"
                >
                  Готово
                </button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <div className="mb-1.5 flex items-baseline justify-between">
        <span className="text-[11px] font-medium text-white/50">{label}</span>
        {hint && <span className="text-[10px] text-white/25">{hint}</span>}
      </div>
      {children}
    </label>
  );
}

function Step({ n }: { n: string }) {
  return (
    <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-white/[0.07] text-[9px] font-bold text-white/50">
      {n}
    </span>
  );
}
