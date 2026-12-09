use std::collections::HashMap;
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager, State};
use url::Url;

use crate::{
    auth,
    media::MediaCmd,
    models::{Library, Playlist, Track},
    state::{AppState, AuthStatus},
    youtube, ytdlp,
};

// ---- Crash diagnostics (renderer recovery + global JS ErrorBoundary) ------

pub fn append_crash_log_line(path: &std::path::Path, message: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .map_err(|e| e.to_string())?;
    use std::io::Write;
    writeln!(file, "{}", message).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn append_crash_log(state: State<'_, AppState>, message: String) -> Result<(), String> {
    let path = state.config_path.with_file_name("crash.log");
    append_crash_log_line(&path, &message)
}

#[tauri::command]
pub fn get_status(state: State<'_, AppState>) -> AuthStatus {
    state.status()
}

#[tauri::command]
pub fn save_credentials(
    state: State<'_, AppState>,
    client_id: String,
    client_secret: String,
) -> Result<AuthStatus, String> {
    let id = client_id.trim().to_string();
    let secret_input = client_secret.trim().to_string();

    if id.is_empty() {
        return Err("Укажите OAuth Client ID.".into());
    }

    let mut cfg = state.snapshot_config();
    let secret = if secret_input.is_empty() {
        cfg.client_secret
            .clone()
            .filter(|s| !s.is_empty())
            .ok_or("Укажите OAuth Client Secret.")?
    } else {
        secret_input
    };

    let changed = cfg.client_id.as_deref() != Some(id.as_str())
        || cfg.client_secret.as_deref() != Some(secret.as_str());

    cfg.client_id = Some(id);
    cfg.client_secret = Some(secret);
    if changed {
        cfg.tokens = None;
        cfg.channel_title = None;
    }

    state.save_config(&cfg)?;
    Ok(state.status())
}

#[tauri::command]
pub async fn oauth_login(state: State<'_, AppState>) -> Result<AuthStatus, String> {
    auth::login(&state).await
}

#[tauri::command]
pub fn set_youtube_data_api_key(
    state: State<'_, AppState>,
    api_key: String,
) -> Result<AuthStatus, String> {
    let mut cfg = state.snapshot_config();
    let trimmed = api_key.trim();
    cfg.youtube_data_api_key = if trimmed.is_empty() { None } else { Some(trimmed.to_string()) };
    state.save_config(&cfg)?;
    Ok(state.status())
}

#[tauri::command]
pub fn get_youtube_quota(state: State<'_, AppState>) -> crate::youtube_quota::QuotaStatus {
    crate::youtube_quota::status(&state)
}

#[tauri::command]
pub fn logout(state: State<'_, AppState>) -> Result<AuthStatus, String> {
    let mut cfg = state.snapshot_config();
    cfg.tokens = None;
    cfg.channel_title = None;
    state.save_config(&cfg)?;
    Ok(state.status())
}

#[tauri::command]
pub fn set_cookies_path(state: State<'_, AppState>, path: String) -> Result<AuthStatus, String> {
    let trimmed = path.trim().to_string();
    if !trimmed.is_empty() {
        let candidate = std::path::PathBuf::from(&trimmed);
        if !candidate.is_file() {
            return Err("Файл cookies.txt не найден по указанному пути.".into());
        }
    }

    let mut cfg = state.snapshot_config();
    cfg.cookies_path = if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    };
    state.save_config(&cfg)?;
    Ok(state.status())
}

// ---- YouTube sign-in (auto `cookies.txt` for 18+ / bot-check tracks) ------

const YOUTUBE_LOGIN_LABEL: &str = "youtube-login";
const YOUTUBE_LOGIN_URL: &str = "https://accounts.google.com/ServiceLogin?service=youtube";

fn cookie_names_have_session<'a>(names: impl Iterator<Item = &'a str>) -> bool {
    let mut found_sid = false;
    let mut found_sapisid = false;
    let mut found_login_info = false;
    for name in names {
        match name {
            "SID" | "__Secure-3PSID" | "__Secure-1PSID" => found_sid = true,
            "SAPISID" | "__Secure-3PAPISID" | "__Secure-1PAPISID" => found_sapisid = true,
            "LOGIN_INFO" => found_login_info = true,
            _ => {}
        }
    }
    found_sid || found_sapisid || found_login_info
}

fn cookie_list_has_session(cookies: &[tauri::webview::Cookie<'static>]) -> bool {
    cookie_names_have_session(
        cookies
            .iter()
            .filter(|c| {
                c.domain()
                    .map(|d| {
                        let d = d.to_lowercase();
                        d.ends_with("youtube.com") || d.ends_with("google.com")
                    })
                    .unwrap_or(false)
            })
            .map(|c| c.name()),
    )
}

/// Netscape HTTP Cookie File (the format `yt-dlp --cookies` expects).
fn netscape_cookie_file(cookies: &[tauri::webview::Cookie<'static>]) -> Option<String> {
    let mut out = String::from(
        "# Netscape HTTP Cookie File\n# Generated by Aurora Music (YouTube sign-in)\n\n",
    );
    let mut count = 0usize;
    for c in cookies {
        let Some(domain) = c.domain().map(|d| d.to_string()) else {
            continue;
        };
        let lower = domain.to_lowercase();
        if !(lower.ends_with("youtube.com") || lower.ends_with("google.com")) {
            continue;
        }
        let name = c.name();
        let value = c.value();
        if name.is_empty() || value.contains('\t') || value.contains('\n') || value.contains('\r') {
            continue;
        }
        let include_subdomains = if domain.starts_with('.') {
            "TRUE"
        } else {
            "FALSE"
        };
        let path = c.path().unwrap_or("/");
        let secure = if c.secure().unwrap_or(false) {
            "TRUE"
        } else {
            "FALSE"
        };
        let expiry = c
            .expires_datetime()
            .map(|d| d.unix_timestamp())
            .unwrap_or(0);
        out.push_str(&format!(
            "{domain}\t{include_subdomains}\t{path}\t{secure}\t{expiry}\t{name}\t{value}\n"
        ));
        count += 1;
    }
    if count == 0 {
        None
    } else {
        Some(out)
    }
}

/// Open a dedicated WebView2 sign-in window, wait for YouTube session cookies,
/// write `%APPDATA%\com.aurora.music\cookies.txt`, close the window automatically.
#[tauri::command]
pub async fn youtube_login(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<AuthStatus, String> {
    // Never `close()` + recreate: WebView2 rejects a second controller on the shared
    // profile while the first is still being torn down (`HRESULT(0x8007139F)`).
    if let Some(win) = app.get_webview_window(YOUTUBE_LOGIN_LABEL) {
        let _ = win.set_focus();
        return Ok(state.status());
    }
    let url = Url::parse(YOUTUBE_LOGIN_URL).map_err(|e| e.to_string())?;
    tauri::WebviewWindowBuilder::new(&app, YOUTUBE_LOGIN_LABEL, tauri::WebviewUrl::External(url))
        .title("Вход в YouTube — Aurora Music")
        .inner_size(540.0, 780.0)
        .min_inner_size(420.0, 560.0)
        .resizable(true)
        .center()
        .build() // shared WebView2 profile of the main `AppHandle`; no separate `.data_directory(...)`
        .map_err(|e| format!("Не удалось открыть окно входа: {e}"))?;

    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(300);
    loop {
        if std::time::Instant::now() >= deadline {
            if let Some(window) = app.get_webview_window(YOUTUBE_LOGIN_LABEL) {
                let _ = window.close();
            }
            return Err("LOGIN_TIMEOUT: Время ожидания входа истекло. Попробуйте ещё раз.".into());
        }
        let Some(window) = app.get_webview_window(YOUTUBE_LOGIN_LABEL) else {
            return Err("LOGIN_CANCELLED: Окно входа закрыто.".into());
        };
        // `WebviewWindow::cookies()` deadlocks on the main thread on Windows — read
        // them on a separate blocking thread.
        let reader = window.clone();
        let cookies: Vec<tauri::webview::Cookie<'static>> =
            match tauri::async_runtime::spawn_blocking(move || reader.cookies()).await {
                Ok(Ok(list)) => list,
                Ok(Err(_)) | Err(_) => Vec::new(),
            };

        if cookie_list_has_session(&cookies) {
            if let Some(text) = netscape_cookie_file(&cookies) {
                let path = state.default_cookies_path();
                if let Some(parent) = path.parent() {
                    let _ = std::fs::create_dir_all(parent);
                }
                std::fs::write(&path, text)
                    .map_err(|e| format!("Не удалось сохранить cookies.txt: {e}"))?;
                let mut cfg = state.snapshot_config();
                cfg.cookies_path = Some(path.to_string_lossy().to_string());
                state.save_config(&cfg)?;
                *state.config.lock().unwrap() = cfg;
                let _ = window.close();
                let status = state.status();
                let _ = app.emit("youtube-auth", status.youtube_authorized);
                return Ok(status);
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(900)).await;
    }
}

/// Save a manually chosen cookie file into `%APPDATA%\com.aurora.music\cookies.txt`.
#[tauri::command]
pub fn import_cookies_text(
    state: State<'_, AppState>,
    content: String,
) -> Result<AuthStatus, String> {
    let trimmed = content.trim();
    if trimmed.is_empty() {
        return Err("Файл cookies пуст.".into());
    }
    // Netscape cookie files for YouTube contain `.youtube.com` / `.google.com` domains.
    let lower = trimmed.to_lowercase();
    if !(lower.contains("youtube") || lower.contains("google")) {
        return Err(
            "В файле нет cookies YouTube. Выберите cookies.txt, экспортированный из браузера."
                .into(),
        );
    }
    let path = state.default_cookies_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    std::fs::write(&path, content).map_err(|e| format!("Не удалось сохранить cookies.txt: {e}"))?;
    let mut cfg = state.snapshot_config();
    cfg.cookies_path = Some(path.to_string_lossy().to_string());
    state.save_config(&cfg)?;
    *state.config.lock().unwrap() = cfg;
    Ok(state.status())
}

/// «Выйти»: delete the cookie file(s) so YouTube treats the app as signed out.
#[tauri::command]
pub fn youtube_logout(state: State<'_, AppState>) -> Result<AuthStatus, String> {
    let mut cfg = state.snapshot_config();
    if let Some(path) = cfg.cookies_path.take() {
        let _ = std::fs::remove_file(path);
    }
    let _ = std::fs::remove_file(state.default_cookies_path());
    state.save_config(&cfg)?;
    *state.config.lock().unwrap() = cfg;
    Ok(state.status())
}

#[tauri::command]
pub async fn get_library(app: AppHandle, state: State<'_, AppState>) -> Result<Library, String> {
    Ok(youtube::library(&state, Some(&app)).await)
}

#[tauri::command]
pub async fn get_playlist(
    app: AppHandle,
    state: State<'_, AppState>,
    playlist_id: String,
) -> Result<Vec<Track>, String> {
    youtube::playlist_tracks(&state, &playlist_id, Some(&app)).await
}

#[tauri::command]
pub async fn search_tracks(
    state: State<'_, AppState>,
    query: String,
) -> Result<Vec<Track>, String> {
    youtube::search(&state, &query).await
}

#[tauri::command]
pub async fn resolve_track(
    state: State<'_, AppState>,
    video_id: String,
    expected_duration_sec: Option<u32>,
    generation: Option<u64>,
) -> Result<String, String> {
    // Spotify-sourced tracks carry `spotify::<artist>::<title>`; resolve audio via YouTube.
    if let Some(rest) = video_id.strip_prefix("spotify::") {
        let mut parts = rest.splitn(2, "::");
        let artist = parts.next().unwrap_or_default();
        let title = parts.next().unwrap_or_default();
        return resolve_spotify(&state, artist, title, expected_duration_sec, generation).await;
    }
    ytdlp::resolve(&state, &video_id, generation).await
}

async fn resolve_spotify(
    state: &AppState,
    artist: &str,
    title: &str,
    expected_duration_sec: Option<u32>,
    generation: Option<u64>,
) -> Result<String, String> {
    let query = format!("{artist} - {title}");
    let cache_key = format!("spotify::{artist}::{title}");
    // Fast `ytsearch1` first (no `--print-json` rescoring); fall back to the
    // robust `ytsearch5` picker. Source-verified music only. No re-prints.
    match ytdlp::resolve_fast_query(state, &cache_key, &query, expected_duration_sec, generation).await {
        Ok(v) => Ok(v),
        Err(e) if e.starts_with("NEED_COOKIES") || e == "STALE_REQUEST" || e == "timeout" => Err(e),
        Err(_) => ytdlp::resolve_query_stream(state, &cache_key, &query, expected_duration_sec, generation).await,
    }
}

#[tauri::command]
pub fn clear_audio_cache(state: State<'_, AppState>) -> Result<f64, String> {
    ytdlp::clear_cache(&state)
}

/// Read persisted 10-band equalizer settings from `%APPDATA%\com.aurora.music\config.json`.
#[tauri::command]
pub fn get_equalizer(state: State<'_, AppState>) -> crate::state::EqualizerSettings {
    state.snapshot_config().equalizer
}

/// Persist 10-band equalizer settings to `%APPDATA%\com.aurora.music\config.json`.
#[tauri::command]
pub fn set_equalizer(
    state: State<'_, AppState>,
    equalizer: crate::state::EqualizerSettings,
) -> Result<(), String> {
    let mut eq = equalizer;
    // clamp -12..+12, exactly 10 bands
    eq.bands = (0..10)
        .map(|i| eq.bands.get(i).copied().unwrap_or(0.0).clamp(-12.0, 12.0))
        .collect();
    let mut cfg = state.snapshot_config();
    cfg.equalizer = eq;
    state.save_config(&cfg)?;
    *state.config.lock().unwrap() = cfg;
    Ok(())
}

#[tauri::command]
pub fn get_crossfade(state: State<'_, AppState>) -> serde_json::Value {
    let cfg = state.snapshot_config();
    let duration = if cfg.crossfade_duration <= 0 {
        4
    } else {
        cfg.crossfade_duration.clamp(1, 12)
    };
    serde_json::json!({ "crossfade": cfg.crossfade, "crossfadeDuration": duration })
}

#[tauri::command]
pub fn set_crossfade(
    state: State<'_, AppState>,
    crossfade: bool,
    crossfade_duration: i32,
) -> Result<(), String> {
    let mut cfg = state.snapshot_config();
    cfg.crossfade = crossfade;
    cfg.crossfade_duration = crossfade_duration.clamp(1, 12);
    state.save_config(&cfg)?;
    *state.config.lock().unwrap() = cfg;
    Ok(())
}

// ---- Lazy real album titles (`album_cache.json`, Deezer, no YouTube quota) ----

fn album_cache_path(state: &AppState) -> std::path::PathBuf {
    // v2: the 0.2.0 file could contain albums of similar-but-different songs.
    state.auth_path.with_file_name("album_cache_v2.json")
}
fn read_album_cache(state: &AppState) -> std::collections::HashMap<String, String> {
    std::fs::read_to_string(album_cache_path(state))
        .ok()
        .and_then(|r| serde_json::from_str(&r).ok())
        .unwrap_or_default()
}
fn write_album_cache(state: &AppState, m: &std::collections::HashMap<String, String>) {
    let p = album_cache_path(state);
    if let Some(parent) = p.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(j) = serde_json::to_string(m) {
        let _ = std::fs::write(p, j);
    }
}

#[tauri::command]
pub async fn album_for_track(
    state: State<'_, AppState>,
    artist: String,
    title: String,
) -> Result<String, String> {
    let clean = crate::ytdlp::clean_track_title(&title);
    let key = format!(
        "{}::{}",
        artist.trim().to_lowercase(),
        clean.trim().to_lowercase()
    );
    let key = key.split_whitespace().collect::<Vec<_>>().join(" ");
    if let Some(hit) = read_album_cache(&state).get(&key) {
        return Ok(hit.clone());
    }
    let q = format!("{artist} {clean}");
    let enc: String = url::form_urlencoded::byte_serialize(q.as_bytes()).collect();
    let url = format!("https://api.deezer.com/search?q={enc}&limit=5");
    let mut out = String::new();
    if let Ok(res) = state.http.get(url).send().await {
        if let Ok(j) = res.json::<serde_json::Value>().await {
            if let Some(items) = j["data"].as_array() {
                // Only the same song by the same artist may supply a title.
                let hit = items.iter().find(|item| {
                    metadata_artist_matches(
                        item["artist"]["name"].as_str().unwrap_or_default(),
                        &artist,
                    ) && metadata_title_matches(
                        item["title"].as_str().unwrap_or_default(),
                        &title,
                    )
                });
                if let Some(hit) = hit {
                    out = hit["album"]["title"].as_str().unwrap_or_default().to_string();
                }
            }
        }
    }
    let mut cache = read_album_cache(&state);
    cache.insert(key, out.clone());
    write_album_cache(&state, &cache);
    Ok(out) // negative cache avoids repeats; caller keeps `album`/hides placeholder
}

// ---- Lazy full artists + album (`metadata_cache.json`) -------------------
//
// YouTube only exposes the upload channel, so feats are reconstructed from
// open metadata: Deezer `artist.name` + `contributors[] + title` and Apple
// iTunes `artistName` (RU/CIS). Results are merged with the frontend
// `parseTrackArtists()` and cached on disk so every table row / dock / queue
// shows ALL artists without extra network round-trips.

#[derive(serde::Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct TrackMeta {
    pub album: String,
    pub artists: Vec<String>,
    /// Square album artwork resolved from Deezer / iTunes with a strict
    /// artist + title match. Empty when nothing could be verified.
    pub cover: String,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
struct TrackMetaEntry {
    album: String,
    artists: Vec<String>,
    cover: String,
    at: i64,
}

/// `metadata_cache.json` shipped wrong artist lists / covers in 0.2.0 (lookups
/// accepted the first search hit), so 0.2.1+ writes a fresh file instead of
/// trusting stale entries for the next 180 days.
fn metadata_cache_path(state: &AppState) -> std::path::PathBuf {
    state.auth_path.with_file_name("metadata_cache_v2.json")
}

/// One in-memory store for the whole process: rows / dock / queue / wave can
/// request metadata concurrently, so entries are upserted under a mutex and the
/// disk file is rewritten from the merged map (no lost updates, no read-per-call).
struct MetaStore {
    loaded: bool,
    map: HashMap<String, TrackMetaEntry>,
}

fn meta_store() -> &'static std::sync::Mutex<MetaStore> {
    static CELL: std::sync::OnceLock<std::sync::Mutex<MetaStore>> = std::sync::OnceLock::new();
    CELL.get_or_init(|| {
        std::sync::Mutex::new(MetaStore {
            loaded: false,
            map: HashMap::new(),
        })
    })
}

fn meta_get(state: &AppState, key: &str) -> Option<TrackMetaEntry> {
    let mut store = meta_store().lock().unwrap();
    if !store.loaded {
        store.map = std::fs::read_to_string(metadata_cache_path(state))
            .ok()
            .and_then(|r| serde_json::from_str(&r).ok())
            .unwrap_or_default();
        store.loaded = true;
    }
    store.map.get(key).cloned()
}

fn meta_upsert(state: &AppState, key: String, entry: TrackMetaEntry) {
    let mut store = meta_store().lock().unwrap();
    if !store.loaded {
        store.map = std::fs::read_to_string(metadata_cache_path(state))
            .ok()
            .and_then(|r| serde_json::from_str(&r).ok())
            .unwrap_or_default();
        store.loaded = true;
    }
    store.map.insert(key, entry);
    let p = metadata_cache_path(state);
    if let Some(parent) = p.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(j) = serde_json::to_string(&store.map) {
        let _ = std::fs::write(p, j);
    }
}

fn meta_key(artist: &str, title: &str) -> String {
    let clean = crate::ytdlp::clean_track_title(title);
    let key = format!("{}::{}", artist.trim().to_lowercase(), clean.trim().to_lowercase());
    key.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn has_cyrillic(text: &str) -> bool {
    text.chars().any(|c| matches!(c, '\u{0400}'..='\u{04FF}'))
}

fn collapse_spaces(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn clean_artist_token(raw: &str) -> String {
    let mut s = collapse_spaces(raw);
    let lower = s.to_lowercase();
    for lead in [
        "feat.", "feat ", "ft.", "ft ", "featuring ", "prod. ", "prod ",
        "при уч. ", "при уч ", "уч. ", "уч ", "official ", "audio ", "video ",
    ] {
        if lower.starts_with(lead) {
            s = collapse_spaces(&s[lead.len()..]);
            break;
        }
    }
    let lower = s.to_lowercase();
    for suffix in [" - topic", " - vevo", " vevo", " official video", " official audio", " official", " topic"] {
        if lower.ends_with(suffix) {
            let keep = s.len() - suffix.len();
            s.truncate(keep);
            break;
        }
    }
    s.trim_matches(|c: char| {
        c.is_whitespace() || matches!(c, '-' | '–' | '—' | ',' | ';' | '&' | '/' | '|' | '.')
    })
    .to_string()
}

/// Split an artist string into tokens.
///
/// `loose = false` is used for *names*: the artist field of a video is one
/// uploader name, and `Simon & Garfunkel` / `Tyler, The Creator` must stay
/// intact. `loose = true` is used for explicit feature lists
/// (`"A, B & C feat. D"`) where commas and ampersands really are separators.
fn split_artist_tokens(raw: &str, loose: bool) -> Vec<String> {
    let chars: Vec<char> = raw.chars().collect();
    let mut tokens: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut i = 0usize;
    while i < chars.len() {
        let c = chars[i];
        let separator = if loose {
            matches!(c, ',' | '&' | '×' | ';' | '|')
        } else {
            matches!(c, '×' | ';' | '|')
        };
        if separator {
            tokens.push(std::mem::take(&mut current));
            i += 1;
            continue;
        }
        if c == '+' || c == '/' {
            let previous_space = i == 0 || chars[i - 1].is_whitespace();
            let next_space = i + 1 >= chars.len() || chars[i + 1].is_whitespace();
            // `Florence + the Machine` is one name; a `+` only separates loose
            // feature lists. `AC/DC` is protected by the space requirement.
            if previous_space && next_space && (loose || c == '/') {
                tokens.push(std::mem::take(&mut current));
                i += 1;
                continue;
            }
        }
        if c.is_whitespace() {
            let rest: String = chars[i..].iter().collect();
            let lower = rest.to_lowercase();
            // `feat.` / `ft.` / `vs.` are matched with their trailing dot, so
            // `A feat. B` splits exactly like `A feat B`.
            let mut candidates: Vec<&str> = vec![
                " featuring", " feat.", " feat", " ft.", " ft", " with", " vs.", " vs", " versus",
                " при уч.", " при уч", " уч.", " уч", " /",
            ];
            if loose {
                candidates.extend([" x", " +"]);
            }
            let mut matched = 0usize;
            for sep in candidates {
                if !lower.starts_with(sep) { continue; }
                let after = i + sep.chars().count();
                if after < chars.len() && !chars[after].is_whitespace() { continue; }
                matched = sep.chars().count();
                break;
            }
            if matched > 0 {
                tokens.push(std::mem::take(&mut current));
                i += matched;
                continue;
            }
        }
        current.push(c);
        i += 1;
    }
    tokens.push(current);
    tokens
}

fn merge_artist_ex(
    out: &mut Vec<String>,
    seen: &mut std::collections::HashSet<String>,
    raw: &str,
    loose: bool,
) {
    for token in split_artist_tokens(raw, loose) {
        let name = clean_artist_token(&token);
        if name.is_empty() {
            continue;
        }
        let lower = name.to_lowercase();
        if matches!(
            lower.as_str(),
            "feat" | "ft" | "featuring" | "with" | "vs" | "versus" | "prod" | "при" | "уч" | "official" | "audio" | "video" | "x"
        ) {
            continue;
        }
        let key = lower
            .trim()
            .replace(['.', ',', ';', '&', '×'], "")
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        if key.is_empty() || !seen.insert(key) {
            continue;
        }
        out.push(name);
    }
}

/// Authoritative names (Deezer / iTunes / uploader): one name per token, so
/// commas and ampersands inside a single name are preserved.
fn merge_artist(out: &mut Vec<String>, seen: &mut std::collections::HashSet<String>, raw: &str) {
    merge_artist_ex(out, seen, raw, false);
}

/// Explicit feature lists (`feat. X & Y`, `при уч. Z, W`): loose splitting.
fn merge_artist_list(out: &mut Vec<String>, seen: &mut std::collections::HashSet<String>, raw: &str) {
    merge_artist_ex(out, seen, raw, true);
}

/// Featured artists inside `Song (feat. X) [ft. Y]` and trailing `feat. Z`.
fn merge_title_features(out: &mut Vec<String>, seen: &mut std::collections::HashSet<String>, title: &str) {
    let mut idx = 0usize;
    while let Some(rel) = title[idx..].find(['(', '[']) {
        let start = idx + rel;
        let Some(close_rel) = title[start..].find([')', ']']) else { break; };
        let inner = &title[start + 1..start + close_rel];
        let lower = inner.to_lowercase();
        if lower.contains("feat") || lower.contains("ft.") || lower.contains("with")
            || lower.contains("featuring") || lower.contains("vs") || lower.contains("versus")
            || lower.contains("при уч") || lower.contains("уч.")
        {
            merge_artist_list(out, seen, inner);
        }
        idx = start + close_rel + 1;
        if idx >= title.len() {
            break;
        }
    }
    let lower = title.to_lowercase();
    // `with` is only trusted inside brackets: «Dancing with Myself» must not
    // invent a featured artist called «Myself».
    for marker in [" feat. ", " feat ", " ft. ", " ft ", " featuring ", " vs. ", " vs ", " versus ", " при уч. ", " при уч ", " уч. ", " уч "] {
        if let Some(pos) = lower.rfind(marker) {
            let tail = &title[pos + marker.len()..];
            // Stop at a bracket / dash that likely starts a suffix, not an artist.
            let tail = tail.split(['(', '[', ')', ']']).next().unwrap_or(tail);
            merge_artist_list(out, seen, tail);
        }
    }
}

fn metadata_artist_matches(actual: &str, query: &str) -> bool {
    if actual.trim().is_empty() || query.trim().is_empty() {
        return false;
    }
    fn normalize(value: &str) -> String {
        let mut text = value.trim().to_lowercase();
        // Drop uploader noise so `A - Topic` / `A VEVO` / `A Official` match `A`.
        for suffix in [" - topic", " topic", " vevo", " official video", " official audio", " official"] {
            if text.ends_with(suffix) {
                text.truncate(text.len() - suffix.len());
            }
        }
        text.split(|c: char| !c.is_alphanumeric())
            .filter(|word| !word.is_empty() && !matches!(*word, "topic" | "vevo" | "official" | "music"))
            .collect::<Vec<_>>()
            .join(" ")
    }
    let wanted_names = artist_names_for_metadata(query)
        .into_iter()
        .chain([query.to_string()])
        .map(|name| normalize(&name))
        .filter(|name| !name.is_empty())
        .collect::<Vec<_>>();
    let actual_names = artist_names_for_metadata(actual)
        .into_iter()
        .chain([actual.to_string()])
        .map(|name| normalize(&name))
        .filter(|name| !name.is_empty())
        .collect::<Vec<_>>();
    actual_names
        .iter()
        .any(|actual_name| wanted_names.iter().any(|wanted| actual_name == wanted))
}

/// Individual names of a (possibly multi-artist) string, used only for
/// matching search results. Uses the same loose separators as feature lists.
fn artist_names_for_metadata(value: &str) -> Vec<String> {
    split_artist_tokens(value, true)
        .into_iter()
        .map(|part| clean_artist_token(&part))
        .filter(|part| !part.is_empty())
        .collect()
}

fn metadata_title_matches(actual: &str, wanted: &str) -> bool {
    let wanted = crate::ytdlp::clean_track_title(wanted);
    let actual = crate::ytdlp::clean_track_title(actual);
    actual.trim().to_lowercase() == wanted.trim().to_lowercase()
}

fn square_deezer_cover(item: &serde_json::Value) -> String {
    for key in ["cover_xl", "cover_big", "cover_medium"] {
        if let Some(url) = item["album"][key].as_str() {
            let url = url.trim();
            if !url.is_empty() {
                return url.to_string();
            }
        }
    }
    String::new()
}

fn square_itunes_cover(item: &serde_json::Value) -> String {
    let url = item["artworkUrl100"].as_str().unwrap_or_default().trim();
    if url.is_empty() {
        return String::new();
    }
    // 100x100bb.jpg -> 600x600bb.jpg (square, hi-dpi friendly).
    url.replace("100x100", "600x600")
}

async fn deezer_meta_lookup(
    state: &AppState,
    artist: &str,
    title: &str,
) -> (String, Vec<String>, String) {
    let clean = crate::ytdlp::clean_track_title(title);
    let q = format!("{artist} {clean}");
    let enc: String = url::form_urlencoded::byte_serialize(q.as_bytes()).collect();
    let url = format!("https://api.deezer.com/search?q={enc}&limit=5");
    let mut album = String::new();
    let mut artists: Vec<String> = Vec::new();
    let mut cover = String::new();
    let mut seen = std::collections::HashSet::new();
    let request = state.http.get(url).send();
    let Ok(Ok(res)) = tokio::time::timeout(Duration::from_secs(4), request).await else {
        return (album, artists, cover);
    };
    if !res.status().is_success() {
        return (album, artists, cover);
    }
    let Ok(Ok(json)) = tokio::time::timeout(Duration::from_secs(4), res.json::<serde_json::Value>()).await else {
        return (album, artists, cover);
    };
    let results = json["data"].as_array().cloned().unwrap_or_default();
    let result_artist = |item: &serde_json::Value| item["artist"]["name"].as_str().unwrap_or_default().to_string();
    let result_title = |item: &serde_json::Value| item["title"].as_str().unwrap_or_default().to_string();
    let Some(first) = results.iter().find(|item| {
        metadata_artist_matches(&result_artist(item), artist) && metadata_title_matches(&result_title(item), title)
    }) else {
        // No verified matching song: keep only original artist; never inject
        // contributors / title features / artwork from a random similar result.
        return (album, artists, cover);
    };
    album = first["album"]["title"].as_str().unwrap_or_default().to_string();
    cover = square_deezer_cover(first);
    if let Some(name) = first["artist"]["name"].as_str() {
        merge_artist(&mut artists, &mut seen, name);
    }
    if let Some(list) = first["contributors"].as_array() {
        for c in list {
            if let Some(name) = c["name"].as_str() {
                merge_artist(&mut artists, &mut seen, name);
            }
        }
    }
    if let Some(t) = first["title"].as_str() {
        merge_title_features(&mut artists, &mut seen, t);
    }
    (album, artists, cover)
}

async fn itunes_meta_lookup(
    state: &AppState,
    artist: &str,
    title: &str,
) -> (String, Vec<String>, String) {
    let clean = crate::ytdlp::clean_track_title(title);
    let q = format!("{artist} {clean}");
    let enc: String = url::form_urlencoded::byte_serialize(q.as_bytes()).collect();
    let url = format!(
        "https://itunes.apple.com/search?term={enc}&country=ru&media=music&entity=song&limit=5"
    );
    let mut album = String::new();
    let mut artists: Vec<String> = Vec::new();
    let mut cover = String::new();
    let mut seen = std::collections::HashSet::new();
    let request = state.http.get(url).send();
    let Ok(Ok(res)) = tokio::time::timeout(Duration::from_secs(4), request).await else {
        return (album, artists, cover);
    };
    if !res.status().is_success() {
        return (album, artists, cover);
    }
    let Ok(Ok(json)) = tokio::time::timeout(Duration::from_secs(4), res.json::<serde_json::Value>()).await else {
        return (album, artists, cover);
    };
    let results = json["results"].as_array().cloned().unwrap_or_default();
    let result_artist = |item: &serde_json::Value| item["artistName"].as_str().unwrap_or_default().to_string();
    let result_title = |item: &serde_json::Value| item["trackName"].as_str().unwrap_or_default().to_string();
    // Only trust a result that actually is the same song by the same artist;
    // iTunes happily returns similar tracks for the same query.
    let Some(first) = results.iter().find(|item| {
        metadata_artist_matches(&result_artist(item), artist)
            && metadata_title_matches(&result_title(item), title)
    }) else {
        return (album, artists, cover);
    };
    album = first["collectionName"].as_str().unwrap_or_default().to_string();
    cover = square_itunes_cover(first);
    if let Some(name) = first["artistName"].as_str() {
        merge_artist(&mut artists, &mut seen, name);
    }
    if let Some(t) = first["trackName"].as_str() {
        merge_title_features(&mut artists, &mut seen, t);
    }
    (album, artists, cover)
}

#[tauri::command]
pub async fn track_metadata(
    state: State<'_, AppState>,
    artist: String,
    title: String,
) -> Result<TrackMeta, String> {
    Ok(resolve_track_meta(&state, &artist, &title).await)
}

/// Square album artwork for a track, resolved with a strict artist + title
/// match (Deezer first, iTunes second) and cached together with metadata.
/// Empty string means "no verified artwork" — the caller keeps its own cover
/// or shows the generated placeholder, never another track's image.
#[tauri::command]
pub async fn track_cover(
    state: State<'_, AppState>,
    artist: String,
    title: String,
) -> Result<String, String> {
    Ok(resolve_track_meta(&state, &artist, &title).await.cover)
}

async fn resolve_track_meta(state: &AppState, artist: &str, title: &str) -> TrackMeta {
    if artist.trim().is_empty() || title.trim().is_empty() {
        return TrackMeta::default();
    }
    let artist = artist.to_string();
    let title = title.to_string();
    let key = meta_key(&artist, &title);
    let now = crate::state::now_unix();
    if let Some(hit) = meta_get(state, &key) {
        let ttl = if hit.artists.len() > 1 || !hit.album.is_empty() { 180 * 86_400 } else { 7 * 86_400 };
        // Entries without artwork are re-checked after a day: Deezer/iTunes
        // catalogs grow, and a cached "nothing found" must not be permanent.
        let fresh = now.saturating_sub(hit.at) < ttl;
        let artwork_fresh = !hit.cover.is_empty() || now.saturating_sub(hit.at) < 86_400;
        if fresh && artwork_fresh {
            return TrackMeta { album: hit.album, artists: hit.artists, cover: hit.cover };
        }
    }

    let (mut album, mut artists, mut cover) = deezer_meta_lookup(state, &artist, &title).await;
    let needs_itunes = cover.is_empty() || has_cyrillic(&artist) || has_cyrillic(&title) || artists.len() < 2;
    if needs_itunes {
        let (it_album, it_artists, it_cover) = itunes_meta_lookup(state, &artist, &title).await;
        if album.trim().is_empty() {
            album = it_album;
        }
        if cover.trim().is_empty() {
            cover = it_cover;
        }
        let mut merged = artists;
        for name in it_artists {
            let k = name.to_lowercase().trim().to_string();
            if k.is_empty() || merged.iter().any(|x| x.to_lowercase().trim() == k) {
                continue;
            }
            merged.push(name);
        }
        artists = merged;
    }
    if album.trim().is_empty() {
        album = read_album_cache(state).get(&key).cloned().unwrap_or_default();
    }

    // Always keep the original (YouTube) artist first: Deezer's `data[0]` can
    // point at a different song with a similar title, but the uploader name is
    // still the most trustworthy hint. Extra names are appended without dups.
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut ordered: Vec<String> = Vec::new();
    merge_artist(&mut ordered, &mut seen, &artist);
    for name in artists {
        merge_artist(&mut ordered, &mut seen, &name);
    }
    artists = ordered;

    meta_upsert(
        state,
        key,
        TrackMetaEntry { album: album.clone(), artists: artists.clone(), cover: cover.clone(), at: now },
    );
    TrackMeta { album, artists, cover }
}

// ---- Local playlists (`%APPDATA%\com.aurora.music\local_playlists.json`) ----

#[derive(serde::Serialize, serde::Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct LocalPlaylist {
    pub id: String,
    pub title: String,
    pub description: String,
    pub cover: String,
    pub track_count: u32,
    pub tracks: Vec<Track>,
}

fn local_playlists_path(state: &AppState) -> std::path::PathBuf {
    state.auth_path.with_file_name("local_playlists.json")
}
fn read_local_playlists(state: &AppState) -> Vec<LocalPlaylist> {
    std::fs::read_to_string(local_playlists_path(state))
        .ok()
        .and_then(|r| serde_json::from_str(&r).ok())
        .unwrap_or_default()
}
fn write_local_playlists(state: &AppState, v: &[LocalPlaylist]) -> Result<(), String> {
    let p = local_playlists_path(state);
    if let Some(parent) = p.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    std::fs::write(
        p,
        serde_json::to_string_pretty(v).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn local_playlists(state: State<'_, AppState>) -> Vec<Playlist> {
    read_local_playlists(&state)
        .into_iter()
        .map(|p| Playlist {
            id: p.id,
            title: p.title,
            description: p.description,
            cover: p.cover,
            track_count: p.tracks.len() as u32,
        })
        .collect()
}

#[tauri::command]
pub fn local_create_playlist(
    state: State<'_, AppState>,
    title: String,
) -> Result<Playlist, String> {
    let mut all = read_local_playlists(&state);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let id = format!("local-{nanos}");
    let pl = LocalPlaylist {
        id: id.clone(),
        title: if title.trim().is_empty() {
            "Мой плейлист".into()
        } else {
            title.trim().to_string()
        },
        description: String::new(),
        cover: String::new(),
        track_count: 0,
        tracks: Vec::new(),
    };
    let out = Playlist {
        id: pl.id.clone(),
        title: pl.title.clone(),
        description: pl.description.clone(),
        cover: pl.cover.clone(),
        track_count: 0,
    };
    all.push(pl);
    write_local_playlists(&state, &all)?;
    Ok(out)
}

#[tauri::command]
pub fn local_add_to_playlist(
    state: State<'_, AppState>,
    playlist_id: String,
    track: Track,
) -> Result<(), String> {
    let mut all = read_local_playlists(&state);
    let Some(pl) = all.iter_mut().find(|p| p.id == playlist_id) else {
        return Err("Локальный плейлист не найден".into());
    };
    if !pl.tracks.iter().any(|t| t.id == track.id) {
        pl.tracks.push(track);
    }
    pl.track_count = pl.tracks.len() as u32;
    write_local_playlists(&state, &all)
}

#[tauri::command]
pub fn local_remove_from_playlist(
    state: State<'_, AppState>,
    playlist_id: String,
    track_id: String,
) -> Result<(), String> {
    let mut all = read_local_playlists(&state);
    let Some(pl) = all.iter_mut().find(|p| p.id == playlist_id) else {
        return Err("local playlist not found".into());
    };
    pl.tracks.retain(|t| t.id != track_id);
    pl.track_count = pl.tracks.len() as u32;
    write_local_playlists(&state, &all)
}

#[tauri::command]
pub fn local_replace_from_playlist(
    state: State<'_, AppState>,
    playlist_id: String,
    track_id: String,
    replacement: Track,
) -> Result<(), String> {
    let mut all = read_local_playlists(&state);
    let Some(pl) = all.iter_mut().find(|p| p.id == playlist_id) else {
        return Err("local playlist not found".into());
    };
    let pos = pl.tracks.iter().position(|t| t.id == track_id);
    if let Some(i) = pos {
        pl.tracks[i] = replacement;
    } else {
        pl.tracks.push(replacement);
    }
    pl.track_count = pl.tracks.len() as u32;
    write_local_playlists(&state, &all)
}

// ---- Listening stats (`listening_stats.json`) ----------------------------

#[derive(serde::Serialize, serde::Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ListeningRecord {
    pub at: i64,
    pub month: String,
    pub artist: String,
    pub title: String,
    pub track_id: String,
    pub seconds: i32,
    pub wave: bool,
    #[serde(default)]
    pub kind: String,
}

fn listening_path(state: &AppState) -> std::path::PathBuf {
    state.auth_path.with_file_name("listening_stats.json")
}
fn read_listening(state: &AppState) -> Vec<ListeningRecord> {
    std::fs::read_to_string(listening_path(state))
        .ok()
        .and_then(|r| serde_json::from_str(&r).ok())
        .unwrap_or_default()
}

#[tauri::command]
pub fn record_listening(
    state: State<'_, AppState>,
    artist: String,
    title: String,
    track_id: String,
    month: String,
    seconds: i32,
    wave: bool,
    kind: String,
) -> Result<(), String> {
    let mut v = read_listening(&state);
    let kind2 = if kind.is_empty() {
        "listening".into()
    } else {
        kind.clone()
    };
    let secs =
        if kind2 == "listening" || kind2 == "listen" || kind2 == "completed" || kind2 == "like" {
            seconds.max(30)
        } else {
            seconds.max(0)
        };
    v.push(ListeningRecord {
        at: crate::state::now_unix(),
        month,
        artist,
        title,
        track_id,
        seconds: secs,
        wave,
        kind: kind2,
    });
    let p = listening_path(&state);
    if let Some(parent) = p.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    std::fs::write(p, serde_json::to_string(&v).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn listening_events(state: State<'_, AppState>) -> Vec<ListeningRecord> {
    read_listening(&state)
}

#[tauri::command]
pub fn listening_stats(state: State<'_, AppState>, month: String) -> serde_json::Value {
    let all = read_listening(&state);
    let recs: Vec<_> = all.into_iter().filter(|r| r.month == month).collect();
    let total_tracks = recs.len();
    let total_seconds: i64 = recs.iter().map(|r| (r.seconds as i64).max(30)).sum();
    let mut artist_counts: std::collections::HashMap<String, (i32, bool)> =
        std::collections::HashMap::new();
    let mut track_counts: std::collections::HashMap<(String, String), i32> =
        std::collections::HashMap::new();
    for r in &recs {
        let a = artist_counts.entry(r.artist.clone()).or_insert((0, false));
        a.0 += 1;
        a.1 |= r.wave;
        *track_counts
            .entry((r.artist.clone(), r.title.clone()))
            .or_insert(0) += 1;
    }
    let mut top_artists: Vec<_> = artist_counts
        .iter()
        .map(|(name, (count, wave))| serde_json::json!({"name":name,"count":count,"wave":wave}))
        .collect();
    top_artists.sort_by(|a, b| {
        b["count"]
            .as_i64()
            .unwrap_or(0)
            .cmp(&a["count"].as_i64().unwrap_or(0))
    });
    top_artists.truncate(5);
    let mut top_tracks:Vec<_>=track_counts.iter().map(|((artist,title),count)|serde_json::json!({"artist":artist,"title":title,"count":count})).collect();
    top_tracks.sort_by(|a, b| {
        b["count"]
            .as_i64()
            .unwrap_or(0)
            .cmp(&a["count"].as_i64().unwrap_or(0))
    });
    let top_track = top_tracks
        .first()
        .cloned()
        .unwrap_or(serde_json::Value::Null);
    let vibe = if top_artists.is_empty() {
        serde_json::json!({"title":"Вайб месяца в «Моей волне»","text":"Послушайте «Мою волну», чтобы собрать статистику."})
    } else {
        let a = &top_artists[0];
        serde_json::json!({"title":"Вайб месяца в «Моей волне»","text":format!("{} возвращается чаще всего; ваш месяц построен вокруг этого артиста.",a["name"].as_str().unwrap_or("")),"artist":a["name"],"waveCount":recs.iter().filter(|r|r.wave).count()})
    };
    serde_json::json!({ "month":month, "totalTracks":total_tracks, "totalSeconds":total_seconds, "totalMinutes":total_seconds/60, "topTrack":top_track, "topArtists":top_artists, "vibe":vibe })
}

#[tauri::command]
pub fn get_volume_state(state: State<'_, AppState>) -> serde_json::Value {
    let c = state.snapshot_config();
    serde_json::json!({"volume": null,"lastVolume": if c.last_volume>0.0 {c.last_volume}else{0.75},"isMuted":c.is_muted})
}
#[tauri::command]
pub fn set_volume_state(
    state: State<'_, AppState>,
    last_volume: f64,
    is_muted: bool,
) -> Result<(), String> {
    let mut cfg = state.snapshot_config();
    if last_volume > 0.0 {
        cfg.last_volume = last_volume.clamp(0.0, 1.0);
    }
    cfg.is_muted = is_muted;
    state.save_config(&cfg)?;
    *state.config.lock().unwrap() = cfg;
    Ok(())
}

// ---- Playlist Doctor helpers (no YouTube API; local + replacement checks via `yt-dlp`) ----

#[tauri::command]
pub async fn check_track(
    state: State<'_, AppState>,
    track_id: String,
    artist: String,
    title: String,
) -> Result<bool, String> {
    if let Some(rest) = track_id.strip_prefix("spotify::") {
        let mut p = rest.splitn(2, "::");
        let a = p.next().unwrap_or(&artist);
        let t = p.next().unwrap_or(&title);
        return Ok(check_track_available_inner(&state, a, t).await);
    }
    if track_id.starts_with("spotify::") {
        return Ok(check_track_available_inner(&state, &artist, &title).await);
    }
    if track_id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        && track_id.len() <= 20
    {
        return Ok(crate::ytdlp::check_youtube_id(&state, &track_id).await);
    }
    Ok(check_track_available_inner(&state, &artist, &title).await)
}
async fn check_track_available_inner(state: &AppState, artist: &str, title: &str) -> bool {
    let q = format!("{artist} - {title}");
    match crate::ytdlp::find_youtube_video_id(state, &format!("check::{artist}::{title}"), &q).await
    {
        Ok(id) => crate::ytdlp::check_youtube_id(state, &id).await,
        Err(_) => false,
    }
}

#[tauri::command]
pub async fn find_replacement(
    state: State<'_, AppState>,
    track_id: String,
    artist: String,
    title: String,
) -> Result<Track, String> {
    let _ = track_id;
    let clean = crate::ytdlp::clean_track_title(&title);
    let query = format!("{artist} - {clean} audio");
    let cache_key = format!("{artist}::{clean}");
    let id = crate::ytdlp::find_youtube_video_id(&state, &cache_key, &query).await?;
    Ok(Track {
        id,
        title: clean,
        artist,
        album: String::new(),
        cover: String::new(),
        duration: 0,
        playlist_item_id: None,
    })
}

/// On playback error from a cached stream link: delete `stream_cache.json` entry + refetch fresh.
#[tauri::command]
pub fn invalidate_stream(state: State<'_, AppState>, video_id: String) {
    ytdlp::invalidate_stream(&state, &video_id);
}

#[tauri::command]
pub fn media_metadata(
    state: State<'_, AppState>,
    title: String,
    artist: String,
    album: String,
    cover: String,
    duration_ms: u64,
) {
    state.send_media(MediaCmd::Metadata {
        title,
        artist,
        album,
        cover,
        duration_ms,
    });
}

#[tauri::command]
pub fn media_playback(state: State<'_, AppState>, playing: bool, position_ms: u64) {
    state.send_media(MediaCmd::Playback {
        playing,
        position_ms,
    });
}

#[tauri::command]
pub fn media_progress(state: State<'_, AppState>, position_ms: u64) {
    state.send_media(MediaCmd::Progress(position_ms));
}

#[tauri::command]
pub fn media_stop(state: State<'_, AppState>) {
    state.send_media(MediaCmd::Stop);
}

#[tauri::command]
pub fn quit_app(app: AppHandle) {
    app.exit(0);
}

#[tauri::command]
pub fn open_external(url: String) -> Result<(), String> {
    let parsed = Url::parse(&url).map_err(|_| "Некорректная ссылка.".to_string())?;
    if parsed.scheme() != "https" {
        return Err("Разрешены только защищённые https-ссылки.".into());
    }
    let host = parsed.host_str().unwrap_or_default();
    let allowed = host == "console.cloud.google.com"
        || host == "developers.google.com"
        || host == "support.google.com"
        || host == "myaccount.google.com"
        || host == "github.com"
        || host == "developer.spotify.com"
        || host == "open.spotify.com"
        || host.ends_with(".spotify.com");
    if !allowed {
        return Err("Этот домен не разрешён.".into());
    }
    open::that(parsed.as_str()).map_err(|e| format!("Не удалось открыть браузер: {e}"))
}

fn allowed_image_host(url: &Url) -> bool {
    if url.scheme() != "https" {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    host.ends_with("ytimg.com")
        || host.ends_with("googleusercontent.com")
        || host.ends_with("ggpht.com")
        || host.ends_with("scdn.co")
}

fn boost(mut color: [u8; 3]) -> [u8; 3] {
    let max = *color.iter().max().unwrap_or(&1) as f32;
    let scale = if max < 110.0 {
        (110.0 / max.max(12.0)).min(2.4)
    } else {
        1.0
    };
    for channel in color.iter_mut() {
        let value = *channel as f32 * scale * 0.9 + 255.0 * 0.1;
        *channel = value.min(255.0) as u8;
    }
    color
}

fn distance(a: &[u8; 3], b: &[u8; 3]) -> f32 {
    let dr = a[0] as f32 - b[0] as f32;
    let dg = a[1] as f32 - b[1] as f32;
    let db = a[2] as f32 - b[2] as f32;
    (dr * dr + dg * dg + db * db).sqrt()
}

async fn fetch_cover_bytes(state: &AppState, url: Url) -> Result<Vec<u8>, String> {
    let response = state
        .http
        .get(url)
        .send()
        .await
        .map_err(|e| format!("Не удалось загрузить обложку: {e}"))?;
    if !response.status().is_success() {
        return Err(format!("Обложка вернула HTTP {}.", response.status()));
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|e| format!("Не удалось прочитать обложку: {e}"))?;
    if bytes.len() > 12 * 1024 * 1024 {
        return Err("Обложка слишком большая.".into());
    }
    Ok(bytes.to_vec())
}

#[tauri::command]
pub async fn get_palette(state: State<'_, AppState>, url: String) -> Result<Vec<[u8; 3]>, String> {
    let parsed = Url::parse(&url).map_err(|_| "Некорректная ссылка на обложку.".to_string())?;
    if !allowed_image_host(&parsed) {
        return Err("Недопустимый домен обложки.".into());
    }

    if let Some(cached) = state.palette_cache.lock().unwrap().get(&url).cloned() {
        return Ok(cached);
    }

    let bytes = match fetch_cover_bytes(&state, parsed.clone()).await {
        Ok(bytes) => bytes,
        Err(error) => {
            // maxresdefault is missing for older uploads; hqdefault always exists.
            let fallback_url = url.replace("maxresdefault.jpg", "hqdefault.jpg");
            if fallback_url == url {
                return Err(error);
            }
            let fallback = Url::parse(&fallback_url)
                .map_err(|_| "Некорректная ссылка на обложку.".to_string())?;
            fetch_cover_bytes(&state, fallback)
                .await
                .map_err(|_| error)?
        }
    };

    let image = image::load_from_memory(&bytes).map_err(|e| format!("Битая обложка: {e}"))?;
    let small = image
        .resize_exact(48, 48, image::imageops::FilterType::Triangle)
        .to_rgb8();

    let mut buckets: HashMap<(u8, u8, u8), (f32, f32, f32, f32)> = HashMap::new();
    for pixel in small.pixels() {
        let [r, g, b] = pixel.0;
        let rf = r as f32 / 255.0;
        let gf = g as f32 / 255.0;
        let bf = b as f32 / 255.0;
        let max = rf.max(gf).max(bf);
        let min = rf.min(gf).min(bf);
        if max < 0.07 {
            continue;
        }
        let saturation = if max > 0.0 { (max - min) / max } else { 0.0 };
        let weight = 0.02 + saturation.powf(0.7) * max;
        let entry = buckets
            .entry((r / 32, g / 32, b / 32))
            .or_insert((0.0, 0.0, 0.0, 0.0));
        entry.0 += weight;
        entry.1 += r as f32 * weight;
        entry.2 += g as f32 * weight;
        entry.3 += b as f32 * weight;
    }

    let mut ranked: Vec<((u8, u8, u8), (f32, f32, f32, f32))> = buckets.into_iter().collect();
    ranked.sort_by(|a, b| {
        b.1 .0
            .partial_cmp(&a.1 .0)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    let mut palette: Vec<[u8; 3]> = Vec::new();
    for (_, (weight, rs, gs, bs)) in ranked {
        if weight <= 0.0 {
            continue;
        }
        let color = boost([
            (rs / weight).round().clamp(0.0, 255.0) as u8,
            (gs / weight).round().clamp(0.0, 255.0) as u8,
            (bs / weight).round().clamp(0.0, 255.0) as u8,
        ]);
        if palette
            .iter()
            .all(|existing| distance(existing, &color) > 58.0)
        {
            palette.push(color);
        }
        if palette.len() >= 3 {
            break;
        }
    }

    if palette.is_empty() {
        palette = vec![[255, 55, 95], [126, 72, 220], [30, 130, 160]];
    }

    state
        .palette_cache
        .lock()
        .unwrap()
        .insert(url.clone(), palette.clone());

    Ok(palette)
}

// ---- Spotify (public links, no keys/OAuth) ----
#[tauri::command]
pub fn spotify_status(state: State<'_, AppState>) -> serde_json::Value {
    let auth = crate::spotify::read_spotify_auth(&state);
    let authenticated = crate::spotify::is_authenticated(&state);
    serde_json::json!({ "authenticated": authenticated, "hasCredentials": auth.client_id.is_some() && auth.client_secret.is_some(), "clientId": auth.client_id, "redirectUri": crate::spotify::SPOTIFY_REDIRECT, "scopes": crate::spotify::SCOPES, "accountName": crate::spotify::profile_name(&state) })
}

#[tauri::command]
pub async fn spotify_library(state: State<'_, AppState>) -> Result<Vec<Playlist>, String> {
    crate::spotify::playlists(&state).await
}

#[tauri::command]
pub async fn spotify_playlist(
    app: AppHandle,
    state: State<'_, AppState>,
    playlist_id: String,
) -> Result<Vec<Track>, String> {
    crate::spotify::playlist_tracks(&state, &playlist_id, Some(&app)).await
}

// ---- Spotify -> YouTube sync (Task 4) ----
#[tauri::command]
pub fn sync_list(state: State<'_, AppState>) -> Vec<crate::sync::SyncLink> {
    crate::sync::read_links(&state)
}

#[tauri::command]
pub fn sync_upsert(
    state: State<'_, AppState>,
    link: crate::sync::SyncLink,
) -> Result<Vec<crate::sync::SyncLink>, String> {
    let mut links = crate::sync::read_links(&state);
    if let Some(existing) = links.iter_mut().find(|l| l.id == link.id) {
        *existing = link;
    } else {
        links.push(link);
    }
    crate::sync::write_links(&state, &links)?;
    Ok(links)
}

#[tauri::command]
pub fn sync_remove(
    state: State<'_, AppState>,
    id: String,
) -> Result<Vec<crate::sync::SyncLink>, String> {
    let mut links = crate::sync::read_links(&state);
    links.retain(|l| l.id != id);
    crate::sync::write_links(&state, &links)?;
    Ok(links)
}

#[tauri::command]
pub async fn sync_now(app: AppHandle, id: String) -> Result<usize, String> {
    crate::sync::sync_link(&app, &id, true).await
}

// Re-auth with write scope (`https://www.googleapis.com/auth/youtube`).
#[tauri::command]
pub async fn google_refresh_permissions(
    state: State<'_, AppState>,
) -> Result<crate::state::AuthStatus, String> {
    auth::login(&state).await
}

#[tauri::command]
pub async fn create_playlist(
    state: State<'_, AppState>,
    title: String,
    description: Option<String>,
    privacy: String,
) -> Result<Playlist, String> {
    youtube::create_playlist(&state, title, description, privacy).await
}

#[tauri::command]
pub async fn add_to_playlist(
    state: State<'_, AppState>,
    playlist_id: String,
    video_id: String,
) -> Result<Option<String>, String> {
    youtube::add_to_playlist(&state, &playlist_id, &video_id).await
}

#[tauri::command]
pub async fn remove_from_playlist(
    state: State<'_, AppState>,
    playlist_id: String,
    playlist_item_id: String,
) -> Result<(), String> {
    youtube::remove_from_playlist(&state, &playlist_id, &playlist_item_id).await
}

#[tauri::command]
pub async fn find_youtube_video_id(
    state: State<'_, AppState>,
    query: String,
) -> Result<String, String> {
    youtube::find_youtube_video_id(&state, &query).await
}

#[tauri::command]
pub fn spotify_refresh_playlist(state: State<'_, AppState>, id: String) {
    crate::spotify::refresh_playlist_cache(&state, &id);
}
#[tauri::command]
pub fn spotify_redirect_uri() -> String {
    crate::spotify::SPOTIFY_REDIRECT.to_string()
}

#[tauri::command]
pub async fn spotify_login(
    state: State<'_, AppState>,
    client_id: String,
    client_secret: String,
) -> Result<(), String> {
    crate::spotify::login(&state, client_id, client_secret).await
}

#[tauri::command]
pub async fn spotify_logout(state: State<'_, AppState>) -> Result<(), String> {
    crate::spotify::logout(&state).await
}
#[tauri::command]
pub fn get_supabase_config(state: State<'_, AppState>) -> serde_json::Value {
    let cfg = state.snapshot_config();
    serde_json::json!({ "supabaseUrl": cfg.supabase_url, "supabaseAnonKey": cfg.supabase_anon_key })
}

#[tauri::command]
pub fn set_supabase_config(
    state: State<'_, AppState>,
    supabase_url: Option<String>,
    supabase_anon_key: Option<String>,
) -> Result<(), String> {
    let mut cfg = state.snapshot_config();
    cfg.supabase_url = supabase_url.filter(|s| !s.trim().is_empty());
    cfg.supabase_anon_key = supabase_anon_key.filter(|s| !s.trim().is_empty());
    state.save_config(&cfg)
}
#[tauri::command]
pub async fn check_update(
    state: State<'_, AppState>,
) -> Result<crate::updater::UpdateInfo, String> {
    crate::updater::check_update(&state.http).await
}

#[tauri::command]
pub async fn install_update(
    app: AppHandle,
    state: State<'_, AppState>,
    download_url: String,
) -> Result<(), String> {
    crate::updater::install_update(&app, &state.http, &download_url).await
}

#[tauri::command]
pub async fn get_lyrics(artist: String, title: String) -> Result<serde_json::Value, String> {
    let artist_c = clean_query(&artist);
    let title_c = clean_query(&title);
    let client = reqwest::Client::builder()
        .user_agent("AuroraMusic/0.1")
        .build()
        .map_err(|e| e.to_string())?;
    let url = format!(
        "https://lrclib.net/api/get?artist_name={}&track_name={}",
        urlencoding(&artist_c),
        urlencoding(&title_c)
    );
    if let Ok(res) = client.get(&url).send().await {
        if res.status().is_success() {
            if let Ok(j) = res.json::<serde_json::Value>().await {
                return Ok(j);
            }
        }
    }
    let q = format!("{} {}", artist_c, title_c);
    let url2 = format!("https://lrclib.net/api/search?q={}", urlencoding(&q));
    if let Ok(res) = client.get(&url2).send().await {
        if let Ok(arr) = res.json::<Vec<serde_json::Value>>().await {
            if let Some(first) = arr.into_iter().next() {
                return Ok(first);
            }
        }
    }
    Ok(serde_json::json!({ "syncedLyrics": null, "plainLyrics": null }))
}

fn clean_query(s: &str) -> String {
    let mut out = s.to_string();
    for marker in [
        "(official video)",
        "(official music video)",
        "[official video]",
        "[lyrics]",
        "(lyrics)",
        "[audio]",
        "(audio)",
        "official video",
        "official music video",
        "(feat.",
        "(ft.",
        "[feat.",
        "[ft.",
    ] {
        let lower = out.to_lowercase();
        if let Some(pos) = lower.find(marker) {
            out.truncate(pos);
        }
    }
    out.trim().to_string()
}
fn urlencoding(s: &str) -> String {
    url::form_urlencoded::byte_serialize(s.as_bytes()).collect()
}

#[tauri::command]
pub async fn new_releases(
    state: tauri::State<'_, AppState>,
    kind: String,
    force: Option<bool>,
) -> Result<Vec<crate::new_releases::ReleaseItem>, String> {
    crate::new_releases::new_releases(&state, &kind, force.unwrap_or(false)).await
}

#[cfg(test)]
mod artist_tests {
    use super::*;

    fn names(raw: &str, loose: bool) -> Vec<String> {
        let mut out = Vec::new();
        let mut seen = std::collections::HashSet::new();
        merge_artist_ex(&mut out, &mut seen, raw, loose);
        out
    }

    #[test]
    fn band_names_stay_whole() {
        assert_eq!(names("Simon & Garfunkel", false), vec!["Simon & Garfunkel".to_string()]);
        assert_eq!(names("Tyler, The Creator", false), vec!["Tyler, The Creator".to_string()]);
        assert_eq!(names("Florence + the Machine", false), vec!["Florence + the Machine".to_string()]);
        assert_eq!(names("AC/DC", false), vec!["AC/DC".to_string()]);
    }

    #[test]
    fn feature_lists_split_and_clean() {
        assert_eq!(names("feat. A & B", true), vec!["A".to_string(), "B".to_string()]);
        assert_eq!(names("A, B & C", true), vec!["A".to_string(), "B".to_string(), "C".to_string()]);
        let mut out = Vec::new();
        let mut seen = std::collections::HashSet::new();
        merge_artist(&mut out, &mut seen, "A feat. B");
        assert_eq!(out, vec!["A".to_string(), "B".to_string()]);
    }

    #[test]
    fn titles_do_not_invent_features_from_with() {
        let mut out = Vec::new();
        let mut seen = std::collections::HashSet::new();
        merge_title_features(&mut out, &mut seen, "Dancing with Myself");
        assert!(out.is_empty(), "unexpected fits: {out:?}");
        merge_title_features(&mut out, &mut seen, "Song (feat. B & C)");
        assert_eq!(out, vec!["B".to_string(), "C".to_string()]);
        assert_eq!(names("A - Topic", false), vec!["A".to_string()]);
        assert_eq!(names("A VEVO", false), vec!["A".to_string()]);
    }

    #[test]
    fn metadata_matching_is_strict_but_noise_tolerant() {
        assert!(metadata_artist_matches("A - Topic", "A feat. B"));
        assert!(!metadata_artist_matches("Other Artist", "A feat. B"));
        assert!(metadata_title_matches("Song (feat. B)", "Song"));
        assert!(!metadata_title_matches("Another Song", "Song"));
    }
}
