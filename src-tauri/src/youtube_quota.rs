//! Persistent per-day guard for optional official YouTube Data API v3 calls.
//! Playback never uses this guard. Google resets quota at midnight Pacific Time;
//! we use PST (UTC-8), matching the requested conservative reset boundary.

use std::{fs, path::PathBuf};

use serde::{Deserialize, Serialize};

use crate::state::AppState;

pub const FREE_DAILY_UNITS: u64 = 10_000;
pub const SOFT_DAILY_LIMIT: u64 = 2_500;

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct QuotaFile {
    day: i64,
    used: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaStatus {
    pub used_today: u64,
    pub soft_daily_limit: u64,
    pub free_daily_limit: u64,
    pub remaining_soft: u64,
    pub reset: String,
    pub key_set: bool,
}

fn quota_path(state: &AppState) -> PathBuf {
    state.config_path.with_file_name("youtube_data_api_quota.json")
}

fn pacific_day() -> i64 {
    let unix = crate::state::now_unix();
    (unix - 8 * 3_600).div_euclid(86_400)
}

fn read(state: &AppState) -> QuotaFile {
    let mut file = fs::read_to_string(quota_path(state))
        .ok()
        .and_then(|raw| serde_json::from_str::<QuotaFile>(&raw).ok())
        .unwrap_or_default();
    if file.day != pacific_day() {
        file = QuotaFile { day: pacific_day(), used: 0 };
    }
    file
}

fn write(state: &AppState, file: &QuotaFile) {
    let path = quota_path(state);
    if let Some(parent) = path.parent() { let _ = fs::create_dir_all(parent); }
    if let Ok(json) = serde_json::to_string_pretty(file) { let _ = fs::write(path, json); }
}

const API_KEY_ENV_NAMES: &[&str] = &[
    "YOUTUBE_DATA_API_KEY",
    "YOUTUBE_DATA_API_V3_KEY",
    "YOUTUBE_API_KEY",
    "GOOGLE_API_KEY",
    "VITE_YOUTUBE_DATA_API_KEY",
    "VITE_YOUTUBE_API_KEY",
];

pub fn api_key(state: &AppState) -> Option<String> {
    let cfg = state.snapshot_config();
    if let Some(key) = cfg.youtube_data_api_key.as_deref().map(str::trim).filter(|value| !value.is_empty()) {
        return Some(key.to_string());
    }
    for name in API_KEY_ENV_NAMES {
        if let Ok(value) = std::env::var(name) {
            let trimmed = value.trim();
            if !trimmed.is_empty() { return Some(trimmed.to_string()); }
        }
    }
    // Development convenience: read simple KEY=value lines from `.env`.
    if let Ok(raw) = fs::read_to_string(".env") {
        for line in raw.lines() {
            let line = line.trim();
            if line.is_empty() || line.starts_with('#') { continue; }
            let Some((name, value)) = line.split_once('=') else { continue };
            if !API_KEY_ENV_NAMES.contains(&name.trim()) { continue; }
            let value = value.trim().trim_matches('"').trim_matches('\'');
            if !value.is_empty() { return Some(value.to_string()); }
        }
    }
    None
}

pub fn key_set(state: &AppState) -> bool {
    api_key(state).is_some()
}

pub fn status(state: &AppState) -> QuotaStatus {
    let file = read(state);
    QuotaStatus {
        used_today: file.used,
        soft_daily_limit: SOFT_DAILY_LIMIT,
        free_daily_limit: FREE_DAILY_UNITS,
        remaining_soft: SOFT_DAILY_LIMIT.saturating_sub(file.used),
        reset: "00:00 PST".into(),
        key_set: key_set(state),
    }
}

/// Atomically reserve `units`, but never above the conservative 2500/day cap.
/// Returns false without changing the counter when key is absent or cap reached.
pub fn try_spend(state: &AppState, units: u64) -> bool {
    if units == 0 { return true; }
    if !key_set(state) { return false; }
    static QUOTA_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = QUOTA_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut file = read(state);
    if file.used.saturating_add(units) > SOFT_DAILY_LIMIT { return false; }
    file.used += units;
    file.day = pacific_day();
    write(state, &file);
    true
}

pub fn can_spend(state: &AppState, units: u64) -> bool {
    key_set(state) && read(state).used.saturating_add(units) <= SOFT_DAILY_LIMIT
}
