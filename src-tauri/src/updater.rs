//! Simple self-updater (no signing keys, no installer, no tauri-plugin-updater).
//! `check_update` -> GitHub Releases `latest`; `install_update` downloads new
//! `aurora-music.exe`, swaps `aurora-music.exe.old`, spawns new, exits.
//! On startup any leftover `aurora-music.exe.old` is removed.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

const GITHUB_OWNER: &str = "sa11ary";
const GITHUB_REPO: &str = "aurora-music";
const GITHUB_LATEST_API: &str = "https://api.github.com/repos/sa11ary/aurora-music/releases/latest";
const RELEASE_ASSET_NAME: &str = "aurora-music.exe";
const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub has_update: bool,
    pub version: String,
    pub current_version: String,
    pub notes: String,
    pub download_url: Option<String>,
    pub release_url: Option<String>,
}

fn strip_v(tag: &str) -> String { tag.trim().trim_start_matches('v').trim().to_string() }

fn version_newer(candidate: &str, current: &str) -> bool {
    let parse = |s: &str| -> Vec<u64> { s.split('.').map(|p| p.trim().parse().unwrap_or(0)).collect() };
    let a = parse(candidate); let b = parse(current);
    for i in 0..a.len().max(b.len()) {
        let x = a.get(i).copied().unwrap_or(0); let y = b.get(i).copied().unwrap_or(0);
        if x != y { return x > y; }
    }
    false
}

fn old_exe_path(current: &std::path::Path) -> PathBuf { current.with_extension("exe.old") }
fn new_exe_path(current: &std::path::Path) -> PathBuf { current.with_extension("exe.new") }

/// Remove leftover `aurora-music.exe.old` from a previous update (call on startup).
pub fn startup_cleanup() {
    if let Ok(current) = std::env::current_exe() {
        let old = old_exe_path(&current);
        if old.exists() { let _ = std::fs::remove_file(&old); }
    }
}

pub async fn check_update(http: &reqwest::Client) -> Result<UpdateInfo, String> {
    let current = APP_VERSION.to_string();
    let res = http
        .get(GITHUB_LATEST_API)
        .header("User-Agent", "Aurora-Music")
        .header("Accept", "application/vnd.github+json")
        .send().await
        .map_err(|e| e.to_string())?;
    if !res.status().is_success() { return Ok(UpdateInfo { has_update: false, current_version: current, ..Default::default() }); }
    let json: serde_json::Value = res.json().await.map_err(|e| e.to_string())?;

    let tag = json["tag_name"].as_str().unwrap_or("").to_string();
    let version = strip_v(&tag);
    let notes = json["body"].as_str().unwrap_or("").to_string();
    let release_url = json["html_url"].as_str().map(|s| s.to_string());

    // find `aurora-music.exe` asset
    let mut download_url = None;
    if let Some(assets) = json["assets"].as_array() {
        for a in assets {
            if a["name"].as_str().map(|n| n.eq_ignore_ascii_case(RELEASE_ASSET_NAME)).unwrap_or(false) {
                download_url = a["browser_download_url"].as_str().map(|s| s.to_string());
                break;
            }
        }
    }

    let has_update = !version.is_empty() && version_newer(&version, &current) && download_url.is_some();
    Ok(UpdateInfo { has_update, version, current_version: current, notes, download_url, release_url })
}

pub async fn install_update(app: &AppHandle, http: &reqwest::Client, download_url: &str) -> Result<(), String> {
    let current = std::env::current_exe().map_err(|e| e.to_string())?;
    let new_path = new_exe_path(&current);
    let old_path = old_exe_path(&current);

    let mut res = http.get(download_url).header("User-Agent", "Aurora-Music").send().await.map_err(|e| e.to_string())?.error_for_status().map_err(|e| e.to_string())?;
    let total = res.content_length().unwrap_or(0);
    let mut downloaded: u64 = 0;
    let mut file = std::fs::File::create(&new_path).map_err(|e| e.to_string())?;
    use std::io::Write;

    while let Some(chunk) = res.chunk().await.map_err(|e| e.to_string())? {
        file.write_all(&chunk).map_err(|e| e.to_string())?;
        downloaded += chunk.len() as u64;
        let percent = if total > 0 { (downloaded as f64 / total as f64 * 100.0).clamp(0.0, 100.0) } else { 0.0 };
        let _ = app.emit("update-progress", percent);
    }
    drop(file);
    let _ = app.emit("update-progress", 100.0);

    // swap: current -> .old, .new -> current (Windows allows renaming a running exe)
    if old_path.exists() { let _ = std::fs::remove_file(&old_path); }
    std::fs::rename(&current, &old_path).map_err(|e| e.to_string())?;
    if let Err(e) = std::fs::rename(&new_path, &current) {
        // restore
        let _ = std::fs::rename(&old_path, &current);
        return Err(e.to_string());
    }

    // launch updated app, then exit current process (hidden, no console window)
    crate::ytdlp::no_window_std(std::process::Command::new(&current)).spawn().map_err(|e| e.to_string())?;
    std::process::exit(0);
}

// GitHub repo placeholders (fill in your repo before release; see AGENTS.md).
pub fn github_owner_repo() -> (&'static str, &'static str) { (GITHUB_OWNER, GITHUB_REPO) }
