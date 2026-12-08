use std::{
    collections::HashMap,
    ffi::OsString,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        atomic::{AtomicU64, Ordering},
        OnceLock, RwLock,
    },
    time::Duration,
};

use tauri::{AppHandle, Manager};
use tokio::process::Command;

use crate::state::AppState;

/// Windows `CREATE_NO_WINDOW`: never open a console window for child processes.
pub const CREATE_NO_WINDOW: u32 = 0x08000000;

/// App-data directory `%APPDATA%\com.aurora.music` (Windows).
fn app_data_dir() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    { std::env::var_os("APPDATA").map(PathBuf::from).map(|a| a.join("com.aurora.music")) }
    #[cfg(not(target_os = "windows"))]
    { std::env::var_os("XDG_DATA_HOME").map(PathBuf::from).or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/share"))).map(|a| a.join("com.aurora.music")) }
}

/// Resolve the `yt-dlp` binary.
/// Priority: `AURORA_YTDLP` override → app-data `yt-dlp.exe` → app-data `bin/yt-dlp.exe`
/// → app/exe dir → system `PATH`. NOTE: yt-dlp shims (e.g. `WinGet\Links\yt-dlp.exe`)
/// are still safe because `ytdlp_command()` hides the console window.
fn resolve_ytdlp_binary() -> OsString {
    if let Some(explicit) = std::env::var_os("AURORA_YTDLP") {
        if Path::new(&explicit).is_file() { return explicit; }
    }
    if let Some(dir) = app_data_dir() {
        for candidate in [dir.join("yt-dlp.exe"), dir.join("bin").join("yt-dlp.exe"), dir.join("yt-dlp"), dir.join("bin").join("yt-dlp")] {
            if candidate.is_file() { return candidate.into_os_string(); }
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for candidate in [dir.join("yt-dlp.exe"), dir.join("resources").join("yt-dlp.exe"), dir.join("yt-dlp"), dir.join("resources").join("yt-dlp")] {
                if candidate.is_file() { return candidate.into_os_string(); }
            }
        }
    }
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        let candidate = Path::new(&local).join("Microsoft").join("WinGet").join("Links").join("yt-dlp.exe");
        if candidate.is_file() { return candidate.into_os_string(); }
    }
    if let Some(p) = which("yt-dlp.exe") { return p.into_os_string(); }
    if let Some(p) = which("yt-dlp") { return p.into_os_string(); }
    OsString::from(if cfg!(target_os = "windows") { "yt-dlp.exe" } else { "yt-dlp" })
}

/// Apply hidden-background flags: null stdin + `CREATE_NO_WINDOW` on Windows.
fn no_window_tokio(mut cmd: Command) -> Command {
    cmd.stdin(Stdio::null());
    #[cfg(target_os = "windows")]
    {
        // tokio re-exports `std::os::windows::process::CommandExt` semantics.
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// Apply hidden-background flags to a `std::process::Command`.
pub fn no_window_std(mut cmd: std::process::Command) -> std::process::Command {
    cmd.stdin(Stdio::null());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// Single shared constructor for `yt-dlp` child processes.
///
/// - On Windows (`target_os = "windows"`): always `.creation_flags(0x08000000)`
///   (`CREATE_NO_WINDOW` via `std::os::windows::process::CommandExt`) +
///   `.stdin(Stdio::null())`, so neither `yt-dlp.exe` nor a `WinGet` shim opens a console.
/// - Prefers a local `yt-dlp.exe` in app data `%APPDATA%\com.aurora.music\yt-dlp.exe`
///   (then `...\bin\yt-dlp.exe`), only falling back to `yt-dlp` from `PATH`.
/// - Binary path is cached **in memory** (no per-track PATH/WinGet scan).
pub fn ytdlp_command() -> Command {
    let prog = ytdlp_binary_cell().lock().ok().and_then(|g| g.clone()).unwrap_or_else(resolve_ytdlp_binary);
    no_window_tokio(Command::new(prog))
}

fn ytdlp_binary_cell() -> &'static std::sync::Mutex<Option<OsString>> {
    static CELL: std::sync::OnceLock<std::sync::Mutex<Option<OsString>>> = std::sync::OnceLock::new();
    CELL.get_or_init(|| std::sync::Mutex::new(None))
}

/// Cache the resolved `yt-dlp` binary path in memory (called at startup / after download).
pub fn set_ytdlp_binary(path: &Path) {
    if let Ok(mut g) = ytdlp_binary_cell().lock() { *g = Some(path.as_os_str().to_os_string()); }
}
const AUDIO_EXTS: [&str; 7] = ["m4a", "webm", "opus", "mp3", "ogg", "aac", "mp4"];

fn which(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .map(|dir| dir.join(name))
        .find(|candidate| candidate.is_file())
}

pub fn find_binary(app: &AppHandle) -> Option<PathBuf> {
    let found = find_binary_inner(app);
    if let Some(p) = &found { set_ytdlp_binary(p); }
    found
}

fn find_binary_inner(app: &AppHandle) -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("AURORA_YTDLP") {
        let path = PathBuf::from(explicit);
        if path.is_file() {
            return Some(path);
        }
    }

    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for candidate in [dir.join("yt-dlp.exe"), dir.join("resources").join("yt-dlp.exe")] {
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }

    if let Ok(resource_dir) = app.path().resource_dir() {
        let candidate = resource_dir.join("yt-dlp.exe");
        if candidate.is_file() {
            return Some(candidate);
        }
    }

    if let Some(candidate) = which("yt-dlp.exe") {
        return Some(candidate);
    }

    if let Ok(appdata) = app.path().app_data_dir() {
        // prefer app-data root `yt-dlp.exe`, then `bin\yt-dlp.exe`
        let root_candidate = appdata.join("yt-dlp.exe");
        if root_candidate.is_file() {
            return Some(root_candidate);
        }
        let candidate = appdata.join("bin").join("yt-dlp.exe");
        if candidate.is_file() {
            return Some(candidate);
        }
    }

    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        let candidate = Path::new(&local)
            .join("Microsoft")
            .join("WinGet")
            .join("Links")
            .join("yt-dlp.exe");
        if candidate.is_file() {
            return Some(candidate);
        }
    }

    None
}

fn find_cached(dir: &Path, video_id: &str) -> Option<PathBuf> {
    for ext in AUDIO_EXTS {
        let path = dir.join(format!("{video_id}.{ext}"));
        if path.is_file() {
            if let Ok(meta) = path.metadata() {
                if meta.len() > 4096 {
                    return Some(path);
                }
            }
        }
    }

    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if !name.starts_with(video_id) {
                continue;
            }
            if let Some(ext) = name.rsplit('.').next() {
                if AUDIO_EXTS.contains(&ext) {
                    return Some(entry.path());
                }
            }
        }
    }
    None
}

fn validate_id(video_id: &str) -> Result<(), String> {
    if video_id.is_empty()
        || video_id.len() > 20
        || !video_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("Некорректный идентификатор трека.".into());
    }
    Ok(())
}

/// `Sign in to confirm you're not a bot`, age-gated / 18+ tracks, auth walls.
/// A stable code lets the UI offer «Войти в YouTube» instead of a raw yt-dlp dump.
pub fn is_auth_error(text: &str) -> bool {
    let lower = text.to_lowercase();
    lower.contains("sign in to confirm")
        || lower.contains("not a bot")
        || lower.contains("confirm you're not a bot")
        || lower.contains("confirm your age")
        || lower.contains("age-restricted")
        || lower.contains("age restricted")
        || lower.contains("inappropriate for some users")
        || lower.contains("login required")
        || lower.contains("this video requires payment")
        || (lower.contains("age") && lower.contains("confirm"))
}

fn friendly_error(stderr: &str) -> String {
    if is_auth_error(stderr) {
        return "NEED_COOKIES: YouTube требует вход для этого трека.".into();
    }
    let lower = stderr.to_lowercase();
    if lower.contains("video unavailable") {
        return "Трек недоступен в вашем регионе.".into();
    }
    if lower.contains("private video") {
        return "Это приватное видео — нет доступа.".into();
    }
    if lower.contains("http error 403") {
        return "YouTube временно ограничил потоковую выдачу. Попробуйте ещё раз или обновите yt-dlp.".into();
    }
    let detail = stderr
        .lines()
        .rev()
        .find(|line| line.to_lowercase().contains("error"))
        .or_else(|| stderr.lines().rev().find(|line| !line.trim().is_empty()))
        .unwrap_or("неизвестная ошибка");
    let detail = if detail.chars().count() > 300 {
        detail.chars().take(300).collect::<String>()
    } else {
        detail.to_string()
    };
    format!("Не удалось получить аудио: {detail}")
}

// ---- Fast resolution + stream cache + local LRU audio cache -------------

/// Fast YouTube extraction: force IPv4, no playlist, no warnings, no cert checks,
/// short socket timeout, best available audio. (No restrictive `player_client`.)
pub const FAST_FORMAT: &str = "bestaudio[ext=webm]/bestaudio[ext=m4a]/bestaudio";
pub const STREAM_TTL_SECS: i64 = 14_400; // 4 hours in-memory + on-disk stream cache
pub const MAX_CACHE_BYTES: u64 = 1_536 * 1024 * 1024; // 1.5 GB
pub const TARGET_CACHE_BYTES: u64 = 1_200 * 1024 * 1024; // shrink to 1.2 GB

/// Apply the fast `yt-dlp` flags used for `-g` stream resolution + background download.
///
/// Standard `yt-dlp` clients + `bestaudio/best`; `--cookies` (see [`apply_cookies`])
/// is added ONLY when a non-empty `cookies.txt` exists, for 18+ / bot-check tracks.
pub fn apply_fast_flags(cmd: &mut Command) {
    cmd.arg("--force-ipv4")
        .arg("--no-playlist")
        .arg("--no-warnings")
        .arg("--no-check-certificates")
        .arg("--socket-timeout").arg("5")
        .arg("-f").arg(FAST_FORMAT);
}

/// Attach `--cookies <file>` to every `yt-dlp` invocation when a non-empty
/// `%APPDATA%\com.aurora.music\cookies.txt` (or a manually chosen file) exists.
pub fn apply_cookies(cmd: &mut Command, state: &AppState) {
    if let Some(cookies) = state.cookies_path() {
        cmd.arg("--cookies").arg(cookies);
    }
}

fn watch_url(video_id: &str) -> String { format!("https://www.youtube.com/watch?v={video_id}") }

fn app_data_of(state: &AppState) -> PathBuf { state.audio_dir.parent().map(|p| p.to_path_buf()).unwrap_or_else(|| state.audio_dir.clone()) }

/// `%APPDATA%\com.aurora.music\audio_cache`
pub fn audio_cache_dir(state: &AppState) -> PathBuf { app_data_of(state).join("audio_cache") }
fn stream_cache_path(state: &AppState) -> PathBuf { app_data_of(state).join("stream_cache.json") }
fn search_cache_path(state: &AppState) -> PathBuf { app_data_of(state).join("search_cache.json") }

#[derive(serde::Serialize, serde::Deserialize, Default, Clone)]
pub struct StreamEntry { pub stream_url: String, pub expires_at: i64 }

fn now_unix() -> i64 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0) }

/// In-memory direct-stream cache (`<150 ms` replays, survives disk reads).
/// Disk `stream_cache.json` stays as a warm-start companion; the hot path never
/// touches the filesystem for a hit.
fn mem_stream_cache() -> &'static RwLock<HashMap<String, StreamEntry>> {
    static CELL: OnceLock<RwLock<HashMap<String, StreamEntry>>> = OnceLock::new();
    CELL.get_or_init(|| RwLock::new(HashMap::new()))
}

fn read_stream_cache(state: &AppState) -> HashMap<String, StreamEntry> {
    std::fs::read_to_string(stream_cache_path(state)).ok().and_then(|r| serde_json::from_str(&r).ok()).unwrap_or_default()
}
fn write_stream_cache(state: &AppState, cache: &HashMap<String, StreamEntry>) {
    let path = stream_cache_path(state);
    if let Some(parent) = path.parent() { let _ = std::fs::create_dir_all(parent); }
    if let Ok(json) = serde_json::to_string(cache) { let _ = std::fs::write(path, json); }
}
fn stream_cache_get(state: &AppState, video_id: &str) -> Option<String> {
    let now = now_unix();
    // 1) hot in-memory cache
    if let Ok(mem) = mem_stream_cache().read() {
        if let Some(e) = mem.get(video_id) {
            if e.expires_at > now && !e.stream_url.is_empty() { return Some(e.stream_url.clone()); }
        }
    }
    // 2) warm disk cache -> promote into memory
    let disk = read_stream_cache(state);
    if let Some(e) = disk.get(video_id) {
        if e.expires_at > now && !e.stream_url.is_empty() {
            if let Ok(mut mem) = mem_stream_cache().write() { mem.insert(video_id.to_string(), e.clone()); }
            return Some(e.stream_url.clone());
        }
    }
    None
}
fn stream_cache_put(state: &AppState, video_id: &str, stream_url: &str) {
    let entry = StreamEntry { stream_url: stream_url.to_string(), expires_at: now_unix() + STREAM_TTL_SECS };
    if let Ok(mut mem) = mem_stream_cache().write() { mem.insert(video_id.to_string(), entry.clone()); }
    let mut cache = read_stream_cache(state);
    cache.insert(video_id.to_string(), entry);
    write_stream_cache(state, &cache);
}
/// On playback error from a cached link: delete entry + next `resolve` fetches fresh.
pub fn invalidate_stream(state: &AppState, video_id: &str) {
    if let Ok(mut mem) = mem_stream_cache().write() { mem.remove(video_id); }
    let mut cache = read_stream_cache(state); cache.remove(video_id); write_stream_cache(state, &cache);
}

// ---- Play-request generations (fast clicking) ---------------------------
// The renderer bumps a monotonically increasing id for every foreground play.
// Every `yt-dlp` resolution carries the generation it was started for; stale
// results are dropped and never written into the caches, so 3–5 rapid clicks
// cannot make the latest track wait on older extractions.
static PLAY_GENERATION: AtomicU64 = AtomicU64::new(0);

pub fn note_generation(generation: u64) {
    if generation == 0 { return; }
    PLAY_GENERATION.fetch_max(generation, Ordering::SeqCst);
}
pub fn is_stale_generation(generation: Option<u64>) -> bool {
    let Some(g) = generation.filter(|g| *g > 0) else { return false; };
    g < PLAY_GENERATION.load(Ordering::SeqCst)
}

/// Drop `search_cache` (+ legacy `spotify_to_youtube`) entries mapping anything to `video_id`.
fn clear_search_for_id(state: &AppState, video_id: &str) {
    let mut search = read_search_cache(state); let before = search.len();
    search.retain(|_, v| v != video_id);
    if search.len() != before { write_search_cache(state, &search); }
    let legacy_path = app_data_of(state).join("spotify_to_youtube.json");
    if let Ok(raw) = std::fs::read_to_string(&legacy_path) {
        if let Ok(mut legacy) = serde_json::from_str::<std::collections::HashMap<String, String>>(&raw) {
            let len = legacy.len(); legacy.retain(|_, v| v != video_id);
            if legacy.len() != len { if let Ok(json) = serde_json::to_string(&legacy) { let _ = std::fs::write(legacy_path, json); } }
        }
    }
}

/// Background `yt-dlp -U` self-update (hidden `CREATE_NO_WINDOW`, no console). Best-effort.
fn spawn_ytdlp_update() {
    tokio::spawn(async move {
        let mut cmd = ytdlp_command();
        cmd.arg("-U").stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).kill_on_drop(true);
        #[cfg(target_os = "windows")]
        { cmd.creation_flags(CREATE_NO_WINDOW); }
        let _ = tokio::time::timeout(Duration::from_secs(120), cmd.output()).await;
    });
}

/// On audio-extraction error: clear broken caches + try a background `yt-dlp` update.
fn on_extract_error(state: &AppState, video_id: &str) {
    invalidate_stream(state, video_id);   // stream_cache
    clear_search_for_id(state, video_id); // search_cache (+ legacy)
    spawn_ytdlp_update();                 // `yt-dlp -U`
}

// ---- Search cache (normalized "artist - title" -> youtube_video_id) -----

pub fn normalize_query(q: &str) -> String { q.trim().to_lowercase().split_whitespace().collect::<Vec<_>>().join(" ") }

/// Strip `(...)`, `[...]`, `feat.`, `ft.`, `remastered`, `radio edit`, `single version`, `explicit`.
pub fn clean_track_title(raw: &str) -> String {
    let mut s = raw.trim().to_string();
    // remove bracketed segments
    let mut out = String::with_capacity(s.len());
    let mut depth = 0i32; let mut square = 0i32;
    for c in s.drain(..) {
        match c {
            '(' => { depth += 1; }
            ')' => { if depth > 0 { depth -= 1; } }
            '[' => { square += 1; }
            ']' => { if square > 0 { square -= 1; } }
            _ => { if depth == 0 && square == 0 { out.push(c); } }
        }
    }
    s = out;
    // Choose the earliest marker in each pass; loop because truncation can
    // expose no new markers, and remove markers in chronological title order.
    loop {
        let lower = s.to_lowercase(); let mut hit: Option<usize> = None;
        for marker in ["feat.", "ft.", "feat ", "ft ", "remastered", "radio edit", "single version", "explicit"] {
            if let Some(pos) = lower.find(marker) { hit = Some(match hit { Some(h) => h.min(pos), None => pos }); }
        }
        if let Some(pos) = hit { s.truncate(pos); } else { break; }
    }
    // tidy leftover separators
    let cleaned: Vec<&str> = s.trim().trim_matches(['-', '–', '—', ':', ',']).trim().split_whitespace().collect();
    cleaned.join(" ")
}

fn sanitize_plain(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() { if c.is_alphanumeric() || c.is_whitespace() || c == '-' { out.push(c); } else { out.push(' '); } }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn primary_artist(artist: &str) -> String {
    let mut a = artist.trim().to_string();
    for sep in [",", "&", " feat.", " ft.", " Feat.", " Ft.", " / ", " x ", " X ", ";"] { if let Some(pos) = a.find(sep) { a.truncate(pos); } }
    sanitize_plain(a.trim())
}

/// First + fallback query shaping. `query` = `"<artist> - <title>"`.
pub fn query_attempts(query: &str) -> Vec<String> {
    let query = query.trim();
    if let Some((artist, title)) = query.split_once(" - ") {
        let artist = artist.trim(); let title = clean_track_title(title);
        let first = format!("{artist} - {title} audio");
        let second = sanitize_plain(&format!("{} {title}", primary_artist(artist)));
        let mut attempts = vec![first]; if !second.trim().is_empty() && !attempts.contains(&second) { attempts.push(second); } attempts
    } else {
        let cleaned = clean_track_title(query); let mut attempts = vec![format!("{cleaned} audio")]; let simple = sanitize_plain(&cleaned); if !simple.is_empty() && !attempts.contains(&simple) { attempts.push(simple); } attempts
    }
}

fn read_search_cache(state: &AppState) -> std::collections::HashMap<String, String> {
    std::fs::read_to_string(search_cache_path(state)).ok().and_then(|r| serde_json::from_str(&r).ok()).unwrap_or_default()
}
fn write_search_cache(state: &AppState, cache: &std::collections::HashMap<String, String>) {
    let path = search_cache_path(state);
    if let Some(parent) = path.parent() { let _ = std::fs::create_dir_all(parent); }
    if let Ok(json) = serde_json::to_string(cache) { let _ = std::fs::write(path, json); }
}

// ---- Local LRU audio cache ---------------------------------------------

fn find_cached_audio(state: &AppState, video_id: &str) -> Option<String> {
    find_cached(&audio_cache_dir(state), video_id)
        .or_else(|| find_cached(&state.audio_dir, video_id))
        .map(|p| { let _ = std::fs::File::open(&p); p.to_string_lossy().to_string() })
}

fn touch(path: &str) { let _ = std::fs::OpenOptions::new().read(true).open(path); }

/// Total size in bytes of `dir`.
fn dir_size(dir: &Path) -> u64 {
    let mut total = 0u64;
    if let Ok(entries) = std::fs::read_dir(dir) { for e in entries.flatten() { if let Ok(m) = e.metadata() { if m.is_file() { total += m.len(); } } } }
    total
}

/// LRU eviction: while `dir` > `max`, delete oldest by atime/mtime until < `target`.
pub fn enforce_lru(dir: &Path, max: u64, target: u64) {
    if dir_size(dir) <= max { return; }
    let mut files: Vec<(PathBuf, std::time::SystemTime, u64)> = Vec::new();
    if let Ok(entries) = std::fs::read_dir(dir) {
        for e in entries.flatten() {
            if let Ok(m) = e.metadata() {
                if m.is_file() { let t = m.accessed().or_else(|_| m.modified()).unwrap_or(std::time::SystemTime::UNIX_EPOCH); files.push((e.path(), t, m.len())); }
            }
        }
    }
    files.sort_by(|a, b| a.1.cmp(&b.1)); // oldest first
    let mut total = dir_size(dir);
    for (path, _, len) in files { if total <= target { break; } if std::fs::remove_file(&path).is_ok() { total = total.saturating_sub(len); } }
}

/// Background download of the track to `audio_cache\<id>.m4a`, then LRU. Non-blocking.
fn spawn_local_download(state: &AppState, video_id: &str) {
    let cache_dir = audio_cache_dir(state);
    let video_id = video_id.to_string();
    let cookies = state.cookies_path();
    let output_template = cache_dir.join(format!("{video_id}.%(ext)s"));
    let url = watch_url(&video_id);
    tokio::spawn(async move {
        let _ = tokio::fs::create_dir_all(&cache_dir).await;
        let mut cmd = ytdlp_command();
        apply_fast_flags(&mut cmd);
        cmd.arg("--no-progress").arg("--no-mtime").arg("-o").arg(&output_template);
        if let Some(c) = cookies { cmd.arg("--cookies").arg(c); }
        cmd.arg(&url).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).kill_on_drop(true);
        #[cfg(target_os = "windows")]
        { cmd.creation_flags(CREATE_NO_WINDOW); }
        let _ = tokio::time::timeout(Duration::from_secs(300), cmd.output()).await;
        enforce_lru(&cache_dir, MAX_CACHE_BYTES, TARGET_CACHE_BYTES);
    });
}

/// `yt-dlp ... -g <url>` fast -> direct stream URL. `url` may be a watch URL or `ytsearch1:`.
async fn run_get_url(state: &AppState, url: &str) -> Result<String, String> {
    let mut cmd = ytdlp_command();
    apply_fast_flags(&mut cmd);
    cmd.arg("-g");
    if let Some(cookies) = state.cookies_path() { cmd.arg("--cookies").arg(cookies); }
    cmd.arg(url).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    #[cfg(target_os = "windows")]
    { cmd.creation_flags(CREATE_NO_WINDOW); }
    let output = tokio::time::timeout(Duration::from_secs(15), cmd.output())
        .await.map_err(|_| "Таймаут получения потока.".to_string())?
        .map_err(|e| format!("Не удалось запустить yt-dlp: {e}"))?;
    if !output.status.success() { let stderr = String::from_utf8_lossy(&output.stderr); eprintln!("[yt-dlp] {stderr}"); return Err(friendly_error(&stderr)); }
    let url = String::from_utf8_lossy(&output.stdout).lines().map(|l| l.trim()).find(|l| !l.is_empty()).unwrap_or("").to_string();
    if url.is_empty() { return Err("Не удалось получить прямую ссылку на аудио.".into()); }
    Ok(url)
}

pub async fn resolve(state: &AppState, video_id: &str, generation: Option<u64>) -> Result<String, String> {
    validate_id(video_id)?;
    note_generation(generation.unwrap_or(0));
    if is_stale_generation(generation) { return Err("STALE_REQUEST".into()); }

    // 0 ms: local cached audio file.
    if let Some(path) = find_cached_audio(state, video_id) { touch(&path); return Ok(path); }

    // fast: cached direct stream URL (in-memory RwLock, <150 ms).
    if let Some(url) = stream_cache_get(state, video_id) { spawn_local_download(state, video_id); return Ok(crate::audio_proxy::proxied_or_direct(&url)); }

    // ensure binary (cached in memory), then `yt-dlp ... -g` fast.
    let _binary = ensure_binary(state, None).await.ok_or("YTDLP_MISSING: yt-dlp not found and auto-download failed")?;
    if is_stale_generation(generation) { return Err("STALE_REQUEST".into()); }
    let url = match run_get_url(state, &watch_url(video_id)).await {
        Ok(u) => u,
        Err(e) => {
            // Auth / 18+ is not a broken cache: don't invalidate or force a binary update.
            if !e.starts_with("NEED_COOKIES") { on_extract_error(state, video_id); } // clear broken caches + `yt-dlp -U`
            return Err(e);
        }
    };
    // A newer play request has superseded this one: don't poison caches.
    if is_stale_generation(generation) { return Err("STALE_REQUEST".into()); }
    stream_cache_put(state, video_id, &url);
    spawn_local_download(state, video_id); // background: save local for 0 ms replay + LRU 1.5GB->1.2GB
    Ok(crate::audio_proxy::proxied_or_direct(&url))
}

// ---- Single-call `yt-dlp`: `ytsearch1:<query> --print id --print urls -f bestaudio/best` ----

pub async fn check_youtube_id(state:&AppState,id:&str)->bool{ validate_id(id).is_ok() && run_get_url(state,&watch_url(id)).await.is_ok() }

/// `yt-dlp` one-call resolution for Spotify / «Моя волна» / «Новые релизы» / `spotify::` tracks:
/// `ytsearch1:<query> --print id --print urls -f bestaudio/best`, storing `video_id` in `search_cache`
/// + direct stream in `stream_cache`. Fast `-g` style. `cache_key` alias `"artist::title"`.
const MIN_MUSIC_SECONDS: i64 = 50;
const MAX_MUSIC_SECONDS: i64 = 480;
const DURATION_TOLERANCE_SECONDS: i64 = 25;

const NON_MUSIC_MARKERS: &[&str] = &[
    // EN
    "vlog", "challenge", "prank", "interview", "podcast", "stream", "reaction", "review",
    "episode", "series", "show", "film", "movie", "trailer", "shorts", "short film",
    "documentary", "lecture", "talk", "press conference", "karaoke", "cover", "tribute",
    // RU / CIS
    "влог", "челлендж", "пранк", "интервью", "подкаст", "стрим", "реакция", "обзор",
    "выпуск", "серия", "шоу", "фильм", "трейлер", "shorts", "документальный", "документальн",
    "лекция", "концерт реклам", "вечеринка блог", "блогер", "блогерский", "разбор",
    "karaoke", "караоке", "cover", "трибьют", "tribute",
];

fn has_non_music_marker(artist: &str, title: &str, channel: &str) -> bool {
    let hay = format!("{artist} {title} {channel}").to_lowercase();
    NON_MUSIC_MARKERS.iter().any(|marker| hay.contains(marker))
}

fn categories_are_music(v: &serde_json::Value) -> bool {
    v["categories"].as_array().map(|arr| {
        arr.iter().filter_map(|x| x.as_str()).any(|x| x.trim().eq_ignore_ascii_case("Music"))
    }).unwrap_or(false)
}

fn channel_name(v: &serde_json::Value) -> String {
    v["channel"].as_str()
        .or_else(|| v["uploader"].as_str())
        .or_else(|| v["artist"].as_str())
        .or_else(|| v["channel_title"].as_str())
        .unwrap_or_default()
        .trim().to_string()
}

fn stream_url(v: &serde_json::Value) -> Option<String> {
    if let Some(url) = v["url"].as_str().or_else(|| v["urls"].as_str()).filter(|u| !u.trim().is_empty()) {
        return Some(url.trim().to_string());
    }
    // Fallback: first selected audio format (still `-f bestaudio/best`, never a YouTube webpage URL).
    if let Some(formats) = v["formats"].as_array() {
        for f in formats {
            let acodec = f["acodec"].as_str().unwrap_or("");
            if acodec == "none" { continue; }
            if let Some(url) = f["url"].as_str().filter(|u| !u.trim().is_empty()) { return Some(url.trim().to_string()); }
        }
    }
    None
}

fn music_video_score(v: &serde_json::Value, expected_duration_sec: Option<u32>) -> Option<i32> {
    let title = v["title"].as_str().unwrap_or_default().trim();
    if title.is_empty() { return None; }
    let artist = v["artist"].as_str().unwrap_or_default();
    let channel = channel_name(v);
    let hay_title_channel = format!("{title} {channel}").to_lowercase();
    let webpage_url = v["webpage_url"].as_str()
        .or_else(|| v["original_url"].as_str())
        .unwrap_or_default().to_lowercase();
    if webpage_url.contains("/shorts/") || webpage_url.contains("/live") || webpage_url.contains("/stream") { return None; }

    // Hard reject anything that is not a music track, including Shorts / vlogs /
    // podcasts / streams / challenges / blogger videos, regardless of source.
    if has_non_music_marker(artist, title, &channel) { return None; }
    if stream_url(v).is_none() { return None; }

    let actual_duration = v["duration"].as_f64().unwrap_or(0.0);
    if !actual_duration.is_finite() { return None; }
    let actual = actual_duration.round() as i64;
    if actual < MIN_MUSIC_SECONDS || actual > MAX_MUSIC_SECONDS { return None; }

    let expected = expected_duration_sec.filter(|d| *d > 0).map(|d| d as i64);
    if let Some(expected_duration) = expected {
        if (actual - expected_duration).abs() > DURATION_TOLERANCE_SECONDS { return None; }
    }

    let mut score = 0;
    if categories_are_music(v) { score += 5; } // prefer category == Music
    let lower_channel = channel.to_lowercase();
    let official_channel = lower_channel.ends_with(" - topic")
        || lower_channel.ends_with("- topic")
        || lower_channel.contains("vevo")
        || lower_channel.contains("official audio")
        || lower_channel.contains("official");
    let official_title = hay_title_channel.contains("official audio")
        || hay_title_channel.contains("official music video")
        || hay_title_channel.contains("official video");
    if official_channel { score += 4; }
    if official_title { score += 3; }
    if v["is_live"].as_bool().unwrap_or(false) { return None; }
    if let Some(status) = v["live_status"].as_str() {
        if matches!(status, "is_live" | "is_upcoming" | "was_live" | "post_live" | "live") { return None; }
    }
    if let Some(expected_duration) = expected {
        let diff = (actual - expected_duration).abs();
        score += ((DURATION_TOLERANCE_SECONDS - diff).max(0) / 5) as i32;
    }
    Some(score)
}

pub async fn resolve_query_stream(
    state: &AppState,
    cache_key: &str,
    query: &str,
    expected_duration_sec: Option<u32>,
    generation: Option<u64>,
) -> Result<String, String> {
    let nkey = normalize_query(query); let akey = normalize_query(cache_key);
    note_generation(generation.unwrap_or(0));
    if is_stale_generation(generation) { return Err("STALE_REQUEST".into()); }
    let _binary = ensure_binary(state, None).await.ok_or("YTDLP_MISSING")?;

    // Cached video id: return the already-verified stream immediately. The id was
    // music/duration-checked when it was stored, so no extra 12 s `--print-json`
    // round-trip before playback (this was the "вечный поиск треков" bottleneck).
    if let Some(vid) = find_search(state, cache_key, query) {
        if let Some(p) = find_cached_audio(state, &vid) { touch(&p); return Ok(p); }
        if let Some(url) = stream_cache_get(state, &vid) { spawn_local_download(state, &vid); return Ok(crate::audio_proxy::proxied_or_direct(&url)); }
        if !is_stale_generation(generation) {
            if let Ok(url) = run_get_url(state, &watch_url(&vid)).await {
                if !is_stale_generation(generation) {
                    stream_cache_put(state, &vid, &url); spawn_local_download(state, &vid);
                    return Ok(crate::audio_proxy::proxied_or_direct(&url));
                }
            }
        }
    }

    let base_query = query.trim().trim_end_matches("official audio").trim();
    let search_arg = format!("ytsearch5:{base_query} official audio");
    let mut last_err = String::new();
    let mut auth_blocked = false;

    let mut cmd = ytdlp_command(); apply_fast_flags(&mut cmd); apply_cookies(&mut cmd, state);
    let output = match tokio::time::timeout(Duration::from_secs(18), cmd
        .arg(&search_arg).arg("--print-json").arg("--skip-download")
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true)
        .output()).await { Ok(Ok(o)) => o, Ok(Err(e)) => { last_err=e.to_string(); return Err(last_err); } Err(_) => return Err("timeout".into()) };
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).to_string();
        if is_auth_error(&stderr) { auth_blocked = true; } else { last_err = stderr; }
    } else {
        let stdout = String::from_utf8_lossy(&output.stdout);
        let mut accepted: Vec<(i32, serde_json::Value)> = Vec::new();
        for line in stdout.lines() {
            let trimmed = line.trim(); if trimmed.is_empty() { continue; }
            let Ok(json) = serde_json::from_str::<serde_json::Value>(trimmed) else { continue; };
            if let Some(score) = music_video_score(&json, expected_duration_sec) { accepted.push((score, json)); }
        }
        accepted.sort_by(|a, b| b.0.cmp(&a.0));
        if let Some((_, v)) = accepted.into_iter().next() {
            let video_id = v["id"].as_str().unwrap_or_default().trim().to_string();
            let stream = stream_url(&v).unwrap_or_default();
            if !video_id.is_empty() && validate_id(&video_id).is_ok() && !stream.is_empty() {
                if is_stale_generation(generation) { return Err("STALE_REQUEST".into()); }
                let mut search = read_search_cache(state); search.insert(nkey.clone(), video_id.clone()); search.insert(akey.clone(), video_id.clone()); write_search_cache(state, &search);
                let legacy_path = app_data_of(state).join("spotify_to_youtube.json");
                if let Ok(raw)=std::fs::read_to_string(&legacy_path) { if let Ok(mut legacy)=serde_json::from_str::<std::collections::HashMap<String,String>>(&raw){ legacy.insert(cache_key.to_string(),video_id.clone()); if let Ok(j)=serde_json::to_string(&legacy){let _=std::fs::write(legacy_path,j);} } }
                stream_cache_put(state, &video_id, &stream); spawn_local_download(state, &video_id);
                return Ok(crate::audio_proxy::proxied_or_direct(&stream));
            }
        }
    }

    if auth_blocked { return Err("NEED_COOKIES: YouTube требует вход для этого трека.".into()); }
    on_extract_error(state, &akey);
    Err(if last_err.is_empty() { format!("Не найдено музыкальное аудио на YouTube: {query}") } else { friendly_error(&last_err) })
}

/// Fast `ytsearch1` resolution for tracks WITHOUT a YouTube id (Smart Shuffle /
/// «Моя волна» `spotify::artist::title`, Deezer / Apple picks): one print call,
/// no `--print-json` rescoring round-trip. Stores `video_id` + stream URL in
/// `stream_cache`, serves audio through `audio_proxy` with `Range`/`206`.
pub async fn resolve_fast_query(
    state: &AppState,
    cache_key: &str,
    query: &str,
    expected_duration_sec: Option<u32>,
    generation: Option<u64>,
) -> Result<String, String> {
    let nkey = normalize_query(query); let akey = normalize_query(cache_key);
    note_generation(generation.unwrap_or(0));
    if is_stale_generation(generation) { return Err("STALE_REQUEST".into()); }
    let _binary = ensure_binary(state, None).await.ok_or("YTDLP_MISSING")?;

    // Warm caches first (id already known / stream already extracted).
    if let Some(vid) = find_search(state, cache_key, query) {
        if let Some(p) = find_cached_audio(state, &vid) { touch(&p); return Ok(p); }
        if let Some(url) = stream_cache_get(state, &vid) { spawn_local_download(state, &vid); return Ok(crate::audio_proxy::proxied_or_direct(&url)); }
    }

    let base_query = query.trim().trim_end_matches("official audio").trim();
    let search_arg = format!("ytsearch1:{base_query} official audio");

    let mut cmd = ytdlp_command(); apply_fast_flags(&mut cmd); apply_cookies(&mut cmd, state);
    let output = match tokio::time::timeout(Duration::from_secs(12), cmd
        .arg(&search_arg)
        .arg("--skip-download")
        .arg("--print").arg("%(id)s\t%(duration)s\t%(url)s")
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true)
        .output()).await { Ok(Ok(o)) => o, Ok(Err(e)) => return Err(e.to_string()), Err(_) => return Err("timeout".into()) };

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).to_string();
        if is_auth_error(&stderr) { return Err("NEED_COOKIES: YouTube требует вход для этого трека.".into()); }
        return Err(friendly_error(&stderr));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut chosen: Option<(String, String)> = None; // (video_id, stream_url)
    for line in stdout.lines() {
        let trimmed = line.trim(); if trimmed.is_empty() { continue; }
        let mut parts = trimmed.splitn(3, '\t');
        let id = parts.next().unwrap_or_default().trim().to_string();
        let dur_raw = parts.next().unwrap_or_default().trim();
        let url = parts.next().unwrap_or_default().trim().to_string();
        let Ok(dur_f) = dur_raw.parse::<f64>() else { continue; };
        if !dur_f.is_finite() { continue; }
        let duration = dur_f.round() as i64;
        if id.is_empty() || validate_id(&id).is_err() || url.is_empty() { continue; }
        if duration < MIN_MUSIC_SECONDS || duration > MAX_MUSIC_SECONDS { continue; }
        if let Some(expected_duration) = expected_duration_sec.filter(|d| *d > 0).map(|d| d as i64) {
            if (duration - expected_duration).abs() > DURATION_TOLERANCE_SECONDS { continue; }
        }
        chosen = Some((id, url)); break;
    }

    let Some((video_id, stream)) = chosen else {
        return Err(format!("Не найдено музыкальное аудио на YouTube: {query}"));
    };
    if is_stale_generation(generation) { return Err("STALE_REQUEST".into()); }
    let mut search = read_search_cache(state); search.insert(nkey.clone(), video_id.clone()); search.insert(akey.clone(), video_id.clone()); write_search_cache(state, &search);
    let legacy_path = app_data_of(state).join("spotify_to_youtube.json");
    if let Ok(raw)=std::fs::read_to_string(&legacy_path) { if let Ok(mut legacy)=serde_json::from_str::<std::collections::HashMap<String,String>>(&raw){ legacy.insert(cache_key.to_string(),video_id.clone()); if let Ok(j)=serde_json::to_string(&legacy){let _=std::fs::write(legacy_path,j);} } }
    stream_cache_put(state, &video_id, &stream); spawn_local_download(state, &video_id);
    Ok(crate::audio_proxy::proxied_or_direct(&stream))
}

fn find_search(state: &AppState, cache_key: &str, query: &str) -> Option<String> {
    let search = read_search_cache(state); let nkey = normalize_query(query); let akey = normalize_query(cache_key);
    if let Some(hit)=search.get(&nkey){ if !hit.is_empty(){return Some(hit.clone());} }
    if let Some(hit)=search.get(&akey){ if !hit.is_empty(){return Some(hit.clone());} }
    let spotify_key = if cache_key.starts_with("spotify::") { normalize_query(cache_key) } else { normalize_query(&format!("spotify::{cache_key}")) };
    if let Some(hit)=search.get(&spotify_key){ if !hit.is_empty(){return Some(hit.clone());} }
    let artist_title_key = cache_key.strip_prefix("spotify::").unwrap_or(cache_key);
    if artist_title_key != cache_key { if let Some(hit)=search.get(&normalize_query(artist_title_key)){ if !hit.is_empty(){return Some(hit.clone());} } }
    // legacy
    let legacy_path=app_data_of(state).join("spotify_to_youtube.json");
    if let Ok(raw)=std::fs::read_to_string(legacy_path){ if let Ok(legacy)=serde_json::from_str::<std::collections::HashMap<String,String>>(&raw){ if let Some(hit)=legacy.get(cache_key){ if !hit.is_empty(){return Some(hit.clone());} } } }
    None
}

pub fn clear_cache(state: &AppState) -> Result<f64, String> {
    let freed = state.cache_size_mb();
    let cache_dir = audio_cache_dir(state);
    if state.audio_dir.exists() {
        std::fs::remove_dir_all(&state.audio_dir)
            .map_err(|e| format!("Не удалось очистить кэш: {e}"))?;
    }
    if cache_dir.exists() {
        let _ = std::fs::remove_dir_all(&cache_dir);
    }
    std::fs::create_dir_all(&state.audio_dir)
        .map_err(|e| format!("Не удалось восстановить папку кэша: {e}"))?;
    let _ = std::fs::create_dir_all(&cache_dir);
    Ok(freed)
}

const YTDLP_DOWNLOAD_URL: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe";

pub async fn ensure_binary(state: &crate::state::AppState, app: Option<&tauri::AppHandle>) -> Option<PathBuf> {
    if let Some(p) = state.yt_dlp.lock().unwrap().clone() { if p.is_file() { set_ytdlp_binary(&p); return Some(p); } }

    // search common locations again (app-data root `yt-dlp.exe`, then `bin\yt-dlp.exe`)
    let appdata = state.audio_dir.parent().map(|p| p.to_path_buf());
    if let Some(dir) = &appdata {
        let root = dir.join("yt-dlp.exe");
        if root.is_file() { *state.yt_dlp.lock().unwrap() = Some(root.clone()); set_ytdlp_binary(&root); return Some(root.clone()); }
    }
    let appdata_bin = appdata.clone().map(|p| p.join("bin").join("yt-dlp.exe"));
    if let Some(c) = &appdata_bin { if c.is_file() { *state.yt_dlp.lock().unwrap() = Some(c.clone()); set_ytdlp_binary(c); return Some(c.clone()); } }

    // auto-download latest yt-dlp.exe
    let target = appdata_bin?;
    if let Some(parent) = target.parent() { let _ = std::fs::create_dir_all(parent); }
    emit_status(app, "downloading yt-dlp.exe…");
    let client = reqwest::Client::builder().user_agent("AuroraMusic/0.1").timeout(std::time::Duration::from_secs(120)).build().ok()?;
    let bytes = client.get(YTDLP_DOWNLOAD_URL).send().await.ok()?.error_for_status().ok()?.bytes().await.ok()?;
    let tmp = target.with_extension("exe.download");
    std::fs::write(&tmp, &bytes).ok()?;
    std::fs::rename(&tmp, &target).ok()?;
    *state.yt_dlp.lock().unwrap() = Some(target.clone()); set_ytdlp_binary(&target);
    emit_status(app, "yt-dlp ready");
    Some(target)
}

fn emit_status(app: Option<&tauri::AppHandle>, msg: &str) { if let Some(a)=app { let _=tauri::Emitter::emit(a, "ytdlp-status", msg); } }

/// Find a YouTube videoId WITHOUT YouTube Data API (0 quota): local `yt-dlp ytsearch1`.
/// Caches `spotify_track_id -> youtube_video_id` in %APPDATA%\com.aurora.music\spotify_to_youtube.json.
pub async fn find_youtube_video_id(state: &crate::state::AppState, cache_key: &str, query: &str) -> Result<String, String> {
    // legacy spotify_to_youtube.json
    let legacy_path = state.audio_dir.parent().map(|p| p.join("spotify_to_youtube.json")).unwrap_or_else(|| state.audio_dir.join("spotify_to_youtube.json"));
    let mut legacy: std::collections::HashMap<String, String> = std::fs::read_to_string(&legacy_path).ok().and_then(|r| serde_json::from_str(&r).ok()).unwrap_or_default();
    if let Some(hit) = legacy.get(cache_key) { if !hit.is_empty() { return Ok(hit.clone()); } }

    // search_cache.json aliases: query / artist::title / spotify::artist::title.
    let nkey = normalize_query(query);
    if let Some(hit) = find_search(state, cache_key, query) { return Ok(hit); }
    let mut search = read_search_cache(state);

    let _binary = ensure_binary(state, None).await.ok_or("YTDLP_MISSING")?;

    let mut id = String::new();
    for attempt in query_attempts(query) {
        let search_arg = format!("ytsearch1:{attempt}");
        let mut cmd = ytdlp_command(); apply_fast_flags(&mut cmd); apply_cookies(&mut cmd, state);
        let output = match tokio::time::timeout(Duration::from_secs(10), cmd
            .arg(&search_arg).arg("--print").arg("id").arg("--skip-download")
            .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped())
            .output()).await { Ok(Ok(o)) => o, _ => continue };
        let got = String::from_utf8_lossy(&output.stdout).trim().lines().next().unwrap_or("").trim().to_string();
        if !got.is_empty() { id = got; break; }
    }
    if id.is_empty() { return Err(format!("Не найдено на YouTube: {query}")); }

    // write search_cache.json (normalized query -> id) + legacy spotify_to_youtube.json
    let spotify_key = if cache_key.starts_with("spotify::") { normalize_query(cache_key) } else { normalize_query(&format!("spotify::{cache_key}")) };
    let artist_title_key = cache_key.strip_prefix("spotify::").unwrap_or(cache_key);
    search.insert(nkey, id.clone());
    search.insert(normalize_query(cache_key), id.clone());
    search.insert(normalize_query(artist_title_key), id.clone());
    search.insert(spotify_key, id.clone());
    write_search_cache(state, &search);
    legacy.insert(cache_key.to_string(), id.clone());
    if let Ok(json) = serde_json::to_string(&legacy) { let _ = std::fs::write(&legacy_path, json); }
    Ok(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auth_errors_are_detected_and_stable() {
        let bot_check = "ERROR: [youtube] abc: Sign in to confirm you're not a bot.";
        assert!(is_auth_error(bot_check));
        assert_eq!(
            friendly_error(bot_check),
            "NEED_COOKIES: YouTube требует вход для этого трека."
        );

        let age = "ERROR: This video is age-restricted. Please confirm your age.";
        assert!(is_auth_error(age));
        assert_eq!(
            friendly_error(age),
            "NEED_COOKIES: YouTube требует вход для этого трека."
        );

        let plain = "ERROR: Video unavailable in your region";
        assert!(!is_auth_error(plain));
    }
}


#[cfg(test)]
mod music_filter_tests {
    use super::*;

    fn probe(title: &str, duration: u32) -> serde_json::Value {
        serde_json::json!({
            "id": "abc123",
            "title": title,
            "channel": "Artist - Topic",
            "duration": duration,
            "categories": ["Music"],
            "url": "https://example.invalid/audio"
        })
    }

    #[test]
    fn music_only_filter_rejects_non_music_and_wrong_duration() {
        let good = probe("Artist - Song (Official Audio)", 180);
        assert!(music_video_score(&good, Some(180)).unwrap() >= 5 + 4 + 3);

        for marker in ["vlog", "челлендж", "пранк", "интервью", "подкаст", "стрим", "реакция", "обзор", "выпуск", "серия", "шоу", "фильм", "трейлер", "Shorts", "влог"] {
            let bad = probe(&format!("Song {marker}"), 180);
            assert!(music_video_score(&bad, Some(180)).is_none(), "marker accepted: {marker}");
        }
        assert!(music_video_score(&probe("Song", 49), None).is_none());
        assert!(music_video_score(&probe("Song", 481), None).is_none());
        assert!(music_video_score(&probe("Song", 50), None).is_some());
        assert!(music_video_score(&probe("Song", 480), None).is_some());
        assert!(music_video_score(&probe("Song", 173), Some(199)).is_none()); // diff > 25
        assert!(music_video_score(&probe("Song", 174), Some(199)).is_some()); // diff == 25
        assert!(music_video_score(&probe("Song", 175), Some(199)).is_some()); // diff == 24
        assert!(music_video_score(&probe("Song", 223), Some(199)).is_some()); // diff == 24
        assert!(music_video_score(&probe("Song", 224), Some(199)).is_some()); // diff == 25
        assert!(music_video_score(&probe("Song", 225), Some(199)).is_none()); // diff > 25
        let mut shorts = probe("Song", 60); shorts["webpage_url"] = serde_json::json!("https://www.youtube.com/shorts/abc"); assert!(music_video_score(&shorts, None).is_none());
    }

    #[test]
    fn music_category_and_official_source_have_priority() {
        let mut official = probe("Artist - Song Official Audio", 180); official["channel"] = serde_json::json!("ArtistVEVO");
        let official_score = music_video_score(&official, None).unwrap();
        let mut plain = probe("Song", 180); plain["channel"] = serde_json::json!("Random channel"); plain["categories"] = serde_json::json!([]);
        let plain_score = music_video_score(&plain, None).unwrap();
        assert!(official_score > plain_score);
    }
}