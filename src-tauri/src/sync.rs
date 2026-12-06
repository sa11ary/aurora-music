//! Spotify -> YouTube auto-synchronization ("Автосинхронизация Spotify → YouTube").
//! Links stored in sync_links.json; added-track bookkeeping in synced_tracks.json.
//! Background worker checks links on startup + every 3 minutes, skipping work when
//! Spotify `snapshot_id` is unchanged (saves YouTube API quota).

use std::{collections::HashMap, path::PathBuf, time::Duration};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};

use crate::{auth, spotify, state::AppState, state::PlaylistCache, state::now_unix, youtube};

const YOUTUBE_API: &str = "https://www.googleapis.com/youtube/v3";
const CHECK_INTERVAL_SECS: u64 = 180;

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct SyncLink {
    pub id: String,
    pub spotify_playlist_id: String,
    pub spotify_playlist_name: String,
    pub youtube_playlist_id: String,
    pub youtube_playlist_title: String,
    pub enabled: bool,
    pub last_checked_at: Option<i64>,
    pub last_snapshot_id: Option<String>,
    pub last_synced_at: Option<i64>,
    pub added_count: u64,
}

fn links_path(state: &AppState) -> PathBuf { state.auth_path.with_file_name("sync_links.json") }
fn synced_path(state: &AppState) -> PathBuf { state.auth_path.with_file_name("synced_tracks.json") }

pub fn read_links(state: &AppState) -> Vec<SyncLink> {
    std::fs::read_to_string(links_path(state)).ok().and_then(|r| serde_json::from_str(&r).ok()).unwrap_or_default()
}
pub fn write_links(state: &AppState, links: &[SyncLink]) -> Result<(), String> {
    std::fs::write(links_path(state), serde_json::to_string_pretty(links).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

fn read_synced(state: &AppState) -> HashMap<String, Vec<String>> {
    std::fs::read_to_string(synced_path(state)).ok().and_then(|r| serde_json::from_str(&r).ok()).unwrap_or_default()
}
fn write_synced(state: &AppState, synced: &HashMap<String, Vec<String>>) -> Result<(), String> {
    std::fs::write(synced_path(state), serde_json::to_string_pretty(synced).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

fn key(artist: &str, title: &str) -> String { format!("{}::{}", artist.trim().to_lowercase(), title.trim().to_lowercase()) }

async fn add_to_youtube_playlist(state: &AppState, playlist_id: &str, video_id: &str) -> Result<(), String> {
    let token = auth::refresh(state).await?;
    let res = state
        .http
        .post(format!("{YOUTUBE_API}/playlistItems?part=snippet"))
        .bearer_auth(token)
        .json(&serde_json::json!({
            "snippet": { "playlistId": playlist_id, "resourceId": { "kind": "youtube#video", "videoId": video_id } }
        }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = res.status();
    let json: Value = res.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        if status.as_u16() == 403 || json["error"]["errors"][0]["reason"].as_str().unwrap_or("").contains("quotaExceeded") { return Err(crate::youtube::QUOTA_MESSAGE.to_string()); }
        return Err(format!("playlistItems.insert {}: {}", status.as_u16(), crate::youtube::strip_html(json["error"]["message"].as_str().unwrap_or("ошибка"))));
    }
    Ok(())
}

async fn existing_youtube_ids(state: &AppState, playlist_id: &str) -> Vec<String> {
    youtube::playlist_tracks(state, playlist_id, None).await.unwrap_or_default().into_iter().map(|t| t.id).collect()
}

/// Sync a single link. Returns number of newly added tracks.
pub async fn sync_link(app: &AppHandle, link_id: &str, force: bool) -> Result<usize, String> {
    let st = app.state::<AppState>();
    let state = st.inner();

    let mut links = read_links(state);
    let Some(link) = links.iter_mut().find(|l| l.id == link_id).cloned() else { return Ok(0); };
    if !link.enabled && !force { return Ok(0); }

    // 1) Cheap snapshot check first.
    let snapshot = spotify::snapshot_id(state, &link.spotify_playlist_id).await.unwrap_or_default();
    if !force && snapshot == link.last_snapshot_id.clone().unwrap_or_default() {
        let _ = update_link(app, link_id, |l| { l.last_checked_at = Some(now_unix()); });
        return Ok(0);
    }

    // 2) Pull Spotify tracks.
    let tracks = spotify::playlist_tracks(state, &link.spotify_playlist_id, None).await?;
    let mut synced = read_synced(state);
    let synced_list = synced.entry(link.id.clone()).or_default();
    let synced_set: std::collections::HashSet<String> = synced_list.iter().cloned().collect();

    // 3) Existing YouTube target ids for duplicate checking.
    let existing = existing_youtube_ids(state, &link.youtube_playlist_id).await;

    let mut added = 0usize;
    for track in tracks {
        let artist = track.artist.clone();
        let title = track.title.clone();
        let k = key(&artist, &title);
        if synced_set.contains(&k) { continue; }

        // 4) Find YouTube audio `"{artist} - {title}"`.
        let query = format!("{artist} - {title}");
        // NO YouTube search.list (0 quota): local yt-dlp ytsearch1 + cached mapping.
        let Ok(yt_id) = crate::ytdlp::find_youtube_video_id(state, &format!("{artist}::{title}"), &query).await else { continue; };
        if yt_id.is_empty() || yt_id.starts_with("spotify::") { continue; }

        // 5) Duplicate check against target playlist + bookkeeping.
        if !existing.contains(&yt_id) {
            match add_to_youtube_playlist(state, &link.youtube_playlist_id, &yt_id).await {
                Ok(()) => { added += 1; }
                Err(e) => { eprintln!("[sync] add failed {k}: {e}"); if is_quota_error(&e) { break; } continue; }
            }
        }
        synced_list.push(k);
    }
    write_synced(state, &synced)?;

    // 6) Refresh target YouTube cache.
    let fresh = existing_youtube_ids(state, &link.youtube_playlist_id).await;
    let _ = state.set_cached_playlist(&link.youtube_playlist_id, PlaylistCache { tracks: vec![], total: fresh.len() as u64, fetched_at: now_unix() });
    // rebuild full cache
    if let Ok(full) = youtube::playlist_tracks(state, &link.youtube_playlist_id, None).await {
        state.set_cached_playlist(&link.youtube_playlist_id, PlaylistCache { total: full.len() as u64, tracks: full, fetched_at: now_unix() });
    }

    let _ = update_link(app, link_id, |l| {
        l.last_checked_at = Some(now_unix());
        l.last_snapshot_id = if snapshot.is_empty() { l.last_snapshot_id.clone() } else { Some(snapshot.clone()) };
        l.last_synced_at = Some(now_unix());
        l.added_count += added as u64;
    });

    if added > 0 {
        let _ = app.emit("sync-toast", format!("Добавлено {added} новых треков из Spotify в YouTube"));
    }
    Ok(added)
}

fn update_link(app: &AppHandle, id: &str, f: impl Fn(&mut SyncLink)) -> Result<(), String> {
    let st = app.state::<AppState>();
    let mut links = read_links(st.inner());
    if let Some(link) = links.iter_mut().find(|l| l.id == id) { f(link); }
    write_links(st.inner(), &links)
}

pub async fn sync_all(app: &AppHandle) {
    let ids: Vec<String> = {
        let st = app.state::<AppState>();
        read_links(st.inner()).into_iter().filter(|l| l.enabled).map(|l| l.id).collect()
    };
    for id in ids { let _ = sync_link(app, &id, false).await; }
}

pub fn start_worker(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        // check on startup
        sync_all(&app).await;
        loop {
            tokio::time::sleep(Duration::from_secs(CHECK_INTERVAL_SECS)).await;
            sync_all(&app).await;
        }
    });
}

fn is_quota_error(e: &str) -> bool { e.contains("quotaExceeded") || e.contains("403") || e.to_lowercase().contains("quota") }
