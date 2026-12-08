use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{mpsc::Sender, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};

use crate::{media::MediaCmd, models::Playlist};

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tokens {
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub expires_at: i64,
    pub scope: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct EqualizerSettings {
    pub enabled: bool,
    pub preset: String,
    pub bands: Vec<f64>,
}

impl Default for EqualizerSettings {
    fn default() -> Self { Self { enabled: false, preset: "Flat".into(), bands: vec![0.0; 10] } }
}

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppConfig {
    pub client_id: Option<String>,
    pub client_secret: Option<String>,
    /// Optional official YouTube Data API v3 key; playback remains keyless via yt-dlp.
    pub youtube_data_api_key: Option<String>,
    pub tokens: Option<Tokens>,
    pub cookies_path: Option<String>,
    pub channel_title: Option<String>,
    #[serde(default)]
    pub supabase_url: Option<String>,
    #[serde(default)]
    pub supabase_anon_key: Option<String>,
    #[serde(default)]
    pub equalizer: EqualizerSettings,
    /// Smooth transitions (crossfade) between tracks; duration in seconds (1–12, default 4).
    #[serde(default)]
    pub crossfade: bool,
    #[serde(default = "default_crossfade_duration")]
    pub crossfade_duration: i32,
    /// Remembered volume before Mute for Unmute restore.
    #[serde(default = "default_last_volume")]
    pub last_volume: f64,
    #[serde(default)]
    pub is_muted: bool,
}

fn default_crossfade_duration() -> i32 { 4 }
fn default_last_volume() -> f64 { 0.75 }

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", default)]
pub struct AuthFile {
    pub client_id: Option<String>,
    pub client_secret: Option<String>,
    pub access_token: Option<String>,
    pub refresh_token: Option<String>,
    pub expires_at: Option<i64>,
    pub scope: Option<String>,
    pub channel_title: Option<String>,
    pub profile: serde_json::Value,
    pub playlists: Vec<Playlist>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthStatus {
    pub authenticated: bool,
    pub needs_write_permission: bool,
    pub has_credentials: bool,
    pub demo: bool,
    pub channel_title: Option<String>,
    pub client_id: Option<String>,
    pub client_secret_set: bool,
    pub youtube_data_api_key_set: bool,
    pub yt_dlp_found: bool,
    pub cookies_set: bool,
    /// `cookies.txt` exists and contains a real YouTube session (SID / SAPISID / LOGIN_INFO).
    pub youtube_authorized: bool,
    pub cookies_path: Option<String>,
    pub cache_mb: f64,
    pub version: String,
}

pub struct AppState {
    pub http: reqwest::Client,
    pub config: Mutex<AppConfig>,
    pub config_path: PathBuf,
    pub audio_dir: PathBuf,
    pub palette_cache: Mutex<HashMap<String, Vec<[u8; 3]>>>,
    pub media_tx: Mutex<Option<Sender<MediaCmd>>>,
    #[allow(dead_code)]
    pub download_lock: tokio::sync::Mutex<()>,
    pub yt_dlp: Mutex<Option<PathBuf>>,
    pub version: String,
    // Playlist cache: in-memory + on-disk, reopened instantly; revalidated in background.
    pub playlist_cache: Mutex<HashMap<String, PlaylistCache>>,
    pub playlist_cache_dir: PathBuf,
    pub auth_path: PathBuf,
    pub library_cache_path: PathBuf,
}

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistCache {
    pub tracks: Vec<crate::models::Track>,
    pub total: u64,
    pub fetched_at: i64,
}

impl AppState {
    pub fn new(config_path: PathBuf, audio_dir: PathBuf, yt_dlp: Option<PathBuf>) -> Self {
        let auth_path = config_path
            .parent()
            .map(|p| p.join("auth.json"))
            .unwrap_or_else(|| config_path.with_file_name("auth.json"));
        let config = load_config(&config_path, &auth_path);
        let _ = fs::create_dir_all(&audio_dir);
        // On-disk playlist cache next to audio, created on demand.
        let playlist_cache_dir = audio_dir
            .parent()
            .map(|p| p.join("playlist_cache"))
            .unwrap_or_else(|| audio_dir.join("playlist_cache"));
        let _ = fs::create_dir_all(&playlist_cache_dir);
        let library_cache_path = config_path
            .parent()
            .map(|p| p.join("library_cache.json"))
            .unwrap_or_else(|| config_path.with_file_name("library_cache.json"));
        let http = reqwest::Client::builder()
            .user_agent("AuroraMusic/0.1 (Windows; Tauri)")
            .timeout(std::time::Duration::from_secs(30))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        Self {
            http,
            config: Mutex::new(config),
            config_path,
            audio_dir,
            palette_cache: Mutex::new(HashMap::new()),
            media_tx: Mutex::new(None),
            download_lock: tokio::sync::Mutex::new(()),
            yt_dlp: Mutex::new(yt_dlp),
            version: env!("CARGO_PKG_VERSION").to_string(),
            playlist_cache: Mutex::new(HashMap::new()),
            playlist_cache_dir,
            auth_path,
            library_cache_path,
        }
    }

    fn cache_file(&self, id: &str) -> PathBuf {
        let safe: String = id
            .chars()
            .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
            .collect();
        self.playlist_cache_dir.join(format!("{safe}.json"))
    }

    pub fn get_cached_playlist(&self, id: &str) -> Option<PlaylistCache> {
        // In-memory first.
        if let Some(cached) = self.playlist_cache.lock().unwrap().get(id).cloned() {
            return Some(cached);
        }
        // Fall back to disk, and populate memory.
        let raw = fs::read_to_string(self.cache_file(id)).ok()?;
        let cached: PlaylistCache = serde_json::from_str(&raw).ok()?;
        self.playlist_cache.lock().unwrap().insert(id.to_string(), cached.clone());
        Some(cached)
    }

    pub fn set_cached_playlist(&self, id: &str, cache: PlaylistCache) {
        self.playlist_cache.lock().unwrap().insert(id.to_string(), cache.clone());
        if let Ok(json) = serde_json::to_string(&cache) {
            let _ = fs::write(self.cache_file(id), json);
        }
    }

    pub fn get_cached_library(&self) -> Option<crate::models::Library> {
        // Full cached library, else reconstruct from auth.json cached playlists.
        if let Some(lib) = fs::read_to_string(&self.library_cache_path).ok().and_then(|raw| serde_json::from_str::<crate::models::Library>(&raw).ok()) {
            return Some(lib);
        }
        let auth = read_auth_json(&self.auth_path)?;
        if auth.playlists.is_empty() && auth.channel_title.is_none() { return None; }
        Some(crate::models::Library {
            demo: false,
            playlists: auth.playlists,
            liked: Vec::new(),
            channel_title: auth.channel_title,
            auth_error: None,
        })
    }

    pub fn set_cached_library(&self, library: &crate::models::Library) {
        if let Ok(json) = serde_json::to_string(library) {
            let _ = fs::write(&self.library_cache_path, json);
        }
        // also mirror cached playlists into auth.json
        if let Some(mut auth) = read_auth_json(&self.auth_path) {
            auth.playlists = library.playlists.clone();
            if let Ok(json) = serde_json::to_string_pretty(&auth) {
                let _ = fs::write(&self.auth_path, json);
            }
        }
    }

    pub fn snapshot_config(&self) -> AppConfig {
        self.config.lock().unwrap().clone()
    }

    pub fn save_config(&self, cfg: &AppConfig) -> Result<(), String> {
        if let Some(parent) = self.config_path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("Не удалось создать папку настроек: {e}"))?;
        }
        let json = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
        fs::write(&self.config_path, json).map_err(|e| format!("Не удалось сохранить настройки: {e}"))?;
        write_auth_json(&self.auth_path, cfg)?;
        Ok(())
    }

    pub fn status(&self) -> AuthStatus {
        let cfg = self.snapshot_config();
        let authenticated = cfg
            .tokens
            .as_ref()
            .map(|t| !t.access_token.is_empty() || t.refresh_token.is_some())
            .unwrap_or(false);

        let needs_write_permission = authenticated && !scope_has_write(&cfg.tokens.as_ref().and_then(|t| t.scope.clone()));
        let cookies_path = self.cookies_path();
        let youtube_authorized = cookies_path.as_ref().map(|p| cookies_file_authorized(p)).unwrap_or(false);
        AuthStatus {
            authenticated,
            needs_write_permission,
            has_credentials: cfg.client_id.is_some() && cfg.client_secret.is_some(),
            demo: !authenticated,
            channel_title: cfg.channel_title.clone(),
            client_id: cfg.client_id.clone(),
            client_secret_set: cfg.client_secret.is_some(),
            youtube_data_api_key_set: crate::youtube_quota::key_set(self),
            yt_dlp_found: self.yt_dlp.lock().unwrap().is_some(),
            cookies_set: cookies_path.is_some(),
            youtube_authorized,
            cookies_path: cookies_path.map(|p| p.to_string_lossy().to_string()),
            cache_mb: self.cache_size_mb(),
            version: self.version.clone(),
        }
    }

    pub fn credentials(&self) -> Result<(String, String), String> {
        let cfg = self.snapshot_config();
        match (cfg.client_id, cfg.client_secret) {
            (Some(id), Some(secret)) if !id.is_empty() && !secret.is_empty() => Ok((id, secret)),
            _ => Err("NO_CREDENTIALS: сначала укажите OAuth Client ID и Client Secret в настройках.".into()),
        }
    }

    pub fn cookies_path(&self) -> Option<PathBuf> {
        let explicit = self
            .snapshot_config()
            .cookies_path
            .filter(|p| !p.trim().is_empty())
            .map(PathBuf::from)
            .filter(|p| p.is_file() && cookies_file_size(p) > 0);
        explicit.or_else(|| {
            let fallback = self.default_cookies_path();
            if cookies_file_size(&fallback) > 0 { Some(fallback) } else { None }
        })
    }

    /// Canonical auto-created cookies file: `%APPDATA%\com.aurora.music\cookies.txt`.
    pub fn default_cookies_path(&self) -> PathBuf {
        self.config_path
            .parent()
            .map(|p| p.join("cookies.txt"))
            .unwrap_or_else(|| self.config_path.with_file_name("cookies.txt"))
    }

    pub fn cache_size_mb(&self) -> f64 {
        let mut total: u64 = 0;
        // local LRU audio cache `%APPDATA%\com.aurora.music\audio_cache` (+ legacy `audio`)
        let cache_dir = self.audio_dir.parent().map(|p| p.join("audio_cache")).unwrap_or_else(|| self.audio_dir.clone());
        for dir in [cache_dir, self.audio_dir.clone()] {
            if let Ok(entries) = fs::read_dir(&dir) {
                for entry in entries.flatten() {
                    if let Ok(meta) = entry.metadata() {
                        if meta.is_file() { total += meta.len(); }
                    }
                }
            }
        }
        (total as f64 / 1024.0 / 1024.0 * 10.0).round() / 10.0
    }

    pub fn set_media_sender(&self, tx: Sender<MediaCmd>) {
        *self.media_tx.lock().unwrap() = Some(tx);
    }

    pub fn send_media(&self, cmd: MediaCmd) {
        if let Ok(guard) = self.media_tx.lock() {
            if let Some(tx) = guard.as_ref() {
                let _ = tx.send(cmd);
            }
        }
    }
}


fn scope_has_write(scope: &Option<String>) -> bool {
    scope
        .as_deref()
        .map(|s| s.split_whitespace().any(|part| part == "https://www.googleapis.com/auth/youtube"))
        .unwrap_or(false)
}

/// Byte length of `cookies.txt` (0 when missing/unreadable).
fn cookies_file_size(path: &Path) -> u64 {
    fs::metadata(path).map(|m| m.len()).unwrap_or(0)
}

/// True when `cookies.txt` contains a real YouTube session (not just any random file).
pub fn cookies_file_authorized(path: &Path) -> bool {
    let Ok(raw) = fs::read_to_string(path) else { return false };
    if raw.trim().is_empty() { return false; }
    let mut has_youtube = false;
    for line in raw.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') { continue; }
        let mut fields = line.split('\t');
        let domain = fields.next().unwrap_or("").to_lowercase();
        let _flag = fields.next();
        let _path = fields.next();
        let _secure = fields.next();
        let _expiry = fields.next();
        let name = fields.next().unwrap_or("");
        if domain.contains("youtube.com") || domain.contains("google.com") {
            has_youtube = true;
            if matches!(name, "SID" | "SAPISID" | "LOGIN_INFO" | "__Secure-3PSID" | "__Secure-1PSID" | "HSID" | "SSID") {
                return true;
            }
        }
    }
    // Accept a non-empty (e.g. exported) YouTube cookie file even if names differ.
    has_youtube
}

fn write_auth_json(auth_path: &Path, cfg: &AppConfig) -> Result<(), String> {
    let auth = AuthFile {
        client_id: cfg.client_id.clone(),
        client_secret: cfg.client_secret.clone(),
        access_token: cfg.tokens.as_ref().map(|t| t.access_token.clone()),
        refresh_token: cfg.tokens.as_ref().and_then(|t| t.refresh_token.clone()),
        expires_at: cfg.tokens.as_ref().map(|t| t.expires_at),
        scope: cfg.tokens.as_ref().and_then(|t| t.scope.clone()),
        channel_title: cfg.channel_title.clone(),
        profile: read_auth_json(auth_path).map(|a| a.profile).unwrap_or_else(|| serde_json::json!({ "channelTitle": cfg.channel_title })),
        playlists: read_auth_json(auth_path).map(|a| a.playlists).unwrap_or_default(),
    };
    let json = serde_json::to_string_pretty(&auth).map_err(|e| e.to_string())?;
    if let Some(parent) = auth_path.parent() { let _ = fs::create_dir_all(parent); }
    fs::write(auth_path, json).map_err(|e| e.to_string())
}

pub fn read_auth_json(auth_path: &Path) -> Option<AuthFile> {
    let raw = fs::read_to_string(auth_path).ok()?;
    serde_json::from_str::<AuthFile>(&raw).ok()
}

pub fn load_config(path: &Path, auth_path: &Path) -> AppConfig {
    let mut cfg = fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<AppConfig>(&raw).ok())
        .unwrap_or_default();
    // Optimistic auth: overlay session from auth.json if present (no network needed).
    if let Some(auth) = read_auth_json(auth_path) {
        if auth.client_id.is_some() { cfg.client_id = auth.client_id; }
        if auth.client_secret.is_some() { cfg.client_secret = auth.client_secret; }
        if auth.channel_title.is_some() { cfg.channel_title = auth.channel_title; }
        if auth.refresh_token.is_some() || auth.access_token.is_some() {
            cfg.tokens = Some(Tokens {
                access_token: auth.access_token.unwrap_or_default(),
                refresh_token: auth.refresh_token,
                expires_at: auth.expires_at.unwrap_or(0),
                scope: auth.scope,
            });
        }
    }
    // Pick up an existing official API key from process env or project `.env`.
    if cfg.youtube_data_api_key.as_deref().map(str::trim).filter(|s| !s.is_empty()).is_none() {
        // `youtube_quota::api_key` checks env/.env; only copy process env into
        // config memory here so `snapshot_config` callers see it too.
        for name in ["YOUTUBE_DATA_API_KEY", "YOUTUBE_DATA_API_V3_KEY", "YOUTUBE_API_KEY", "GOOGLE_API_KEY", "VITE_YOUTUBE_DATA_API_KEY", "VITE_YOUTUBE_API_KEY"] {
            if let Ok(value) = std::env::var(name) {
                let trimmed = value.trim();
                if !trimmed.is_empty() { cfg.youtube_data_api_key = Some(trimmed.to_string()); break; }
            }
        }
    }
    cfg
}

pub fn now_unix() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}
