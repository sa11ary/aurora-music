use std::{
    ffi::OsString,
    path::{Path, PathBuf},
    process::Stdio,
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
pub fn ytdlp_command() -> Command { no_window_tokio(Command::new(resolve_ytdlp_binary())) }
const AUDIO_EXTS: [&str; 7] = ["m4a", "webm", "opus", "mp3", "ogg", "aac", "mp4"];

fn which(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .map(|dir| dir.join(name))
        .find(|candidate| candidate.is_file())
}

pub fn find_binary(app: &AppHandle) -> Option<PathBuf> {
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

fn friendly_error(stderr: &str) -> String {
    let lower = stderr.to_lowercase();
    if lower.contains("sign in to confirm") || lower.contains("age") && lower.contains("confirm") {
        return "YouTube требует вход для этого трека. Укажите cookies.txt в настройках.".into();
    }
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

pub async fn resolve(state: &AppState, video_id: &str) -> Result<String, String> {
    validate_id(video_id)?;

    if let Some(path) = find_cached(&state.audio_dir, video_id) {
        return Ok(path.to_string_lossy().to_string());
    }

    let _guard = state.download_lock.lock().await;

    if let Some(path) = find_cached(&state.audio_dir, video_id) {
        return Ok(path.to_string_lossy().to_string());
    }

    let _binary = ensure_binary(state, None).await.ok_or("YTDLP_MISSING: yt-dlp not found and auto-download failed")?;

    let output_template = state.audio_dir.join(format!("{video_id}.%(ext)s"));
    let watch_url = format!("https://www.youtube.com/watch?v={video_id}");

    let mut cmd = ytdlp_command();
    cmd.arg("--no-playlist")
        .arg("--no-progress")
        .arg("--no-warnings")
        .arg("--no-mtime")
        .arg("--retries")
        .arg("3")
        .arg("-f")
        .arg("bestaudio[ext=m4a]/bestaudio")
        .arg("-o")
        .arg(&output_template);

    if let Some(cookies) = state.cookies_path() {
        cmd.arg("--cookies").arg(cookies);
    }

    cmd.arg(&watch_url);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let output = tokio::time::timeout(Duration::from_secs(150), cmd.output())
        .await
        .map_err(|_| "Загрузка аудио заняла слишком много времени.".to_string())?
        .map_err(|e| format!("Не удалось запустить yt-dlp: {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        eprintln!("[yt-dlp] {stderr}");
        return Err(friendly_error(&stderr));
    }

    if let Some(path) = find_cached(&state.audio_dir, video_id) {
        Ok(path.to_string_lossy().to_string())
    } else {
        Err("yt-dlp завершился, но аудиофайл не найден в кэше.".into())
    }
}

pub fn clear_cache(state: &AppState) -> Result<f64, String> {
    let freed = state.cache_size_mb();
    if state.audio_dir.exists() {
        std::fs::remove_dir_all(&state.audio_dir)
            .map_err(|e| format!("Не удалось очистить кэш: {e}"))?;
    }
    std::fs::create_dir_all(&state.audio_dir)
        .map_err(|e| format!("Не удалось восстановить папку кэша: {e}"))?;
    Ok(freed)
}

const YTDLP_DOWNLOAD_URL: &str = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe";

pub async fn ensure_binary(state: &crate::state::AppState, app: Option<&tauri::AppHandle>) -> Option<PathBuf> {
    if let Some(p) = state.yt_dlp.lock().unwrap().clone() { if p.is_file() { return Some(p); } }

    // search common locations again
    let appdata = state.audio_dir.parent().map(|p| p.to_path_buf());
    let appdata_bin = appdata.clone().map(|p| p.join("bin").join("yt-dlp.exe"));
    if let Some(c) = &appdata_bin { if c.is_file() { *state.yt_dlp.lock().unwrap() = Some(c.clone()); return Some(c.clone()); } }

    // auto-download latest yt-dlp.exe
    let target = appdata_bin?;
    if let Some(parent) = target.parent() { let _ = std::fs::create_dir_all(parent); }
    emit_status(app, "downloading yt-dlp.exe…");
    let client = reqwest::Client::builder().user_agent("AuroraMusic/0.1").timeout(std::time::Duration::from_secs(120)).build().ok()?;
    let bytes = client.get(YTDLP_DOWNLOAD_URL).send().await.ok()?.error_for_status().ok()?.bytes().await.ok()?;
    let tmp = target.with_extension("exe.download");
    std::fs::write(&tmp, &bytes).ok()?;
    std::fs::rename(&tmp, &target).ok()?;
    *state.yt_dlp.lock().unwrap() = Some(target.clone());
    emit_status(app, "yt-dlp ready");
    Some(target)
}

fn emit_status(app: Option<&tauri::AppHandle>, msg: &str) { if let Some(a)=app { let _=tauri::Emitter::emit(a, "ytdlp-status", msg); } }

/// Find a YouTube videoId WITHOUT YouTube Data API (0 quota): local `yt-dlp ytsearch1`.
/// Caches `spotify_track_id -> youtube_video_id` in %APPDATA%\com.aurora.music\spotify_to_youtube.json.
pub async fn find_youtube_video_id(state: &crate::state::AppState, cache_key: &str, query: &str) -> Result<String, String> {
    let cache_path = state.audio_dir.parent().map(|p| p.join("spotify_to_youtube.json")).unwrap_or_else(|| state.audio_dir.join("spotify_to_youtube.json"));
    let mut cache: std::collections::HashMap<String, String> = std::fs::read_to_string(&cache_path).ok().and_then(|r| serde_json::from_str(&r).ok()).unwrap_or_default();
    if let Some(hit) = cache.get(cache_key) { if !hit.is_empty() { return Ok(hit.clone()); } }

    let _binary = ensure_binary(state, None).await.ok_or("YTDLP_MISSING")?;
    let search = format!("ytsearch1:{query}");
    let output = ytdlp_command()
        .arg(&search).arg("--get-id").arg("--no-playlist").arg("--skip-download").arg("--no-warnings")
        .output().await.map_err(|e| e.to_string())?;
    let id = String::from_utf8_lossy(&output.stdout).trim().lines().next().unwrap_or("").trim().to_string();
    if id.is_empty() { return Err(format!("Не найдено на YouTube: {query}")); }

    cache.insert(cache_key.to_string(), id.clone());
    if let Ok(json) = serde_json::to_string(&cache) { let _ = std::fs::write(&cache_path, json); }
    Ok(id)
}
