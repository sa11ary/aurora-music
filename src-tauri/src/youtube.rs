use std::collections::{HashMap, HashSet};

use tauri::{AppHandle, Emitter, Manager};

use serde_json::Value;
use url::Url;

use crate::{
    auth,
    demo,
    models::{cover_for, Library, Playlist, Track},
    state::AppState,
};

const API: &str = "https://www.googleapis.com/youtube/v3";

pub fn strip_html(raw: &str) -> String {
    let mut out = String::new();
    let mut in_tag = false;
    for c in raw.chars() {
        match c {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ => { if !in_tag { out.push(c); } }
        }
    }
    out.replace("&nbsp;", " ").replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#39;", "'").trim().to_string()
}

pub const QUOTA_MESSAGE: &str = "Дневной лимит YouTube API исчерпан. Добавление треков заработает после сброса квоты в 10:00 или при замене ключей Google Cloud";

fn api_error(json: &Value) -> String {
    let message = strip_html(json["error"]["message"].as_str().unwrap_or("ошибка YouTube API"));
    let reason = json["error"]["errors"][0]["reason"].as_str().unwrap_or("");
    match reason {
        "quotaExceeded" => QUOTA_MESSAGE.to_string(),
        "authError" | "unauthorized" => format!("YouTube API: {message}"),
        _ => format!("YouTube API: {message}"),
    }
}

async fn get_json(state: &AppState, url: &str) -> Result<Value, String> {
    let token = auth::refresh(state).await?;
    let response = state
        .http
        .get(url)
        .bearer_auth(token)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| format!("Сетевая ошибка YouTube: {e}"))?;

    let status = response.status();
    let json: Value = response
        .json()
        .await
        .map_err(|e| format!("Некорректный ответ YouTube API: {e}"))?;

    if !status.is_success() {
        return Err(api_error(&json));
    }
    Ok(json)
}

/// Confirmed YouTube Music ids only: `videos.list` + `snippet.categoryId == "10"`.
/// Unconfirmed, private/deleted, non-music (Gaming / Education / Blogs…), or
/// uncheckable videos are simply absent from the returned set.
pub async fn music_video_ids(state: &AppState, ids: &[String]) -> HashSet<String> {
    let mut out = HashSet::new();
    let ids: Vec<String> = ids
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| {
            s.len() == 11
                && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        })
        .collect();
    for chunk in ids.chunks(50) {
        let mut url = match Url::parse(&format!("{API}/videos")) {
            Ok(u) => u,
            Err(_) => continue,
        };
        url.query_pairs_mut()
            .append_pair("part", "snippet,contentDetails")
            .append_pair("maxResults", "50")
            .append_pair("id", &chunk.join(","))
            .append_pair("fields", "items(id,snippet(categoryId))");
        let Ok(json) = get_json(state, url.as_str()).await else { continue };
        if let Some(items) = json["items"].as_array() {
            for item in items {
                let music = item["snippet"]["categoryId"].as_str() == Some("10");
                let id = item["id"].as_str().unwrap_or_default().trim();
                if music && !id.is_empty() {
                    out.insert(id.to_string());
                }
            }
        }
    }
    out
}

fn best_thumb(thumbnails: &Value) -> String {
    for key in ["maxres", "standard", "high", "medium", "default"] {
        if let Some(url) = thumbnails[key]["url"].as_str() {
            if !url.is_empty() {
                return url.to_string();
            }
        }
    }
    String::new()
}

pub fn parse_duration(iso: &str) -> u32 {
    let mut seconds: u32 = 0;
    let mut current: u32 = 0;
    for ch in iso.chars() {
        match ch {
            'P' | 'T' | 'D' => {}
            'H' => {
                seconds += current * 3600;
                current = 0;
            }
            'M' => {
                seconds += current * 60;
                current = 0;
            }
            'S' => {
                seconds += current;
                current = 0;
            }
            'W' => {
                seconds += current * 604800;
                current = 0;
            }
            c if c.is_ascii_digit() => {
                current = current.saturating_mul(10).saturating_add(c.to_digit(10).unwrap_or(0));
            }
            _ => {}
        }
    }
    seconds
}

fn clean_artist(raw: &str) -> String {
    let mut artist = raw.trim().to_string();
    for suffix in [" - Topic", " - topic", " VEVO", "VEVO"] {
        if artist.ends_with(suffix) {
            artist = artist[..artist.len() - suffix.len()].trim().to_string();
        }
    }
    if artist.is_empty() {
        "Неизвестный исполнитель".to_string()
    } else {
        artist
    }
}

fn clean_title(raw: &str) -> String {
    let mut title = raw.trim().to_string();
    let noise = [
        "official",
        "video",
        "audio",
        "lyric",
        "visualizer",
        "performance",
        "remaster",
        "explicit",
        "music clip",
        "hd",
        "4k",
        "8d",
        "mv",
    ];
    for open in ['(', '['] {
        if let Some(idx) = title.find(open) {
            let tail = title[idx + 1..].to_lowercase();
            if noise.iter().any(|n| tail.contains(n)) {
                title = title[..idx].trim_end_matches([' ', '-', '|']).to_string();
            }
        }
    }
    if let Some(idx) = title.rfind(" | ") {
        let tail = title[idx..].to_lowercase();
        if noise.iter().any(|n| tail.contains(n)) {
            title = title[..idx].to_string();
        }
    }
    if title.is_empty() {
        raw.trim().to_string()
    } else {
        title
    }
}

fn track_from_video(video: &Value) -> Option<Track> {
    let id = video["id"].as_str()?.to_string();
    let snippet = &video["snippet"];
    let title = snippet["title"].as_str()?;
    if title.eq_ignore_ascii_case("private video") || title.eq_ignore_ascii_case("deleted video") {
        return None;
    }
    let artist = snippet["channelTitle"]
        .as_str()
        .map(clean_artist)
        .unwrap_or_else(|| "YouTube Music".to_string());
    let duration = parse_duration(video["contentDetails"]["duration"].as_str().unwrap_or("PT0S"));

    Some(Track {
        id: id.clone(),
        title: clean_title(title),
        artist,
        album: String::new(),
        cover: {
            let cover = best_thumb(&snippet["thumbnails"]);
            if cover.is_empty() { cover_for(&id) } else { cover }
        },
        duration,
        ..Default::default()
    })
}

fn track_from_playlist_item(item: &Value) -> Option<Track> {
    let snippet = &item["snippet"];
    let id = item["contentDetails"]["videoId"]
        .as_str()
        .or_else(|| snippet["resourceId"]["videoId"].as_str())?
        .to_string();
    let title = snippet["title"].as_str()?;
    if title.eq_ignore_ascii_case("private video")
        || title.eq_ignore_ascii_case("deleted video")
        || title.eq_ignore_ascii_case("deleted video")
    {
        return None;
    }
    let artist = snippet["videoOwnerChannelTitle"]
        .as_str()
        .or_else(|| snippet["channelTitle"].as_str())
        .map(clean_artist)
        .unwrap_or_else(|| "YouTube Music".to_string());

    Some(Track {
        id: id.clone(),
        title: clean_title(title),
        artist,
        album: String::new(),
        cover: {
            let cover = best_thumb(&snippet["thumbnails"]);
            if cover.is_empty() { cover_for(&id) } else { cover }
        },
        duration: 0,
        // `item.id` (playlistItem id) needed to DELETE from a playlist; differs from videoId.
        playlist_item_id: item["id"].as_str().map(|s| s.to_string()),
        ..Default::default()
    })
}

async fn fill_durations(state: &AppState, tracks: &mut [Track]) -> Result<(), String> {
    let ids: Vec<String> = tracks
        .iter()
        .filter(|t| t.duration == 0)
        .map(|t| t.id.clone())
        .collect();
    if ids.is_empty() {
        return Ok(());
    }

    let mut durations: HashMap<String, u32> = HashMap::new();
    for chunk in ids.chunks(50) {
        let mut url = Url::parse(&format!("{API}/videos")).map_err(|e| e.to_string())?;
        url.query_pairs_mut()
            .append_pair("part", "contentDetails")
            .append_pair("maxResults", "50")
            .append_pair("id", &chunk.join(","));
        let json = get_json(state, url.as_str()).await?;
        if let Some(items) = json["items"].as_array() {
            for item in items {
                let id = item["id"].as_str().unwrap_or_default();
                let duration =
                    parse_duration(item["contentDetails"]["duration"].as_str().unwrap_or("PT0S"));
                if !id.is_empty() && duration > 0 {
                    durations.insert(id.to_string(), duration);
                }
            }
        }
    }

    for track in tracks.iter_mut() {
        if let Some(d) = durations.get(&track.id) {
            track.duration = *d;
        }
    }
    Ok(())
}

async fn fetch_playlists(state: &AppState) -> Result<Vec<Playlist>, String> {
    let mut playlists = Vec::new();
    let mut page_token: Option<String> = None;

    loop {
        let mut url = Url::parse(&format!("{API}/playlists")).map_err(|e| e.to_string())?;
        url.query_pairs_mut()
            .append_pair("part", "snippet,contentDetails")
            .append_pair("mine", "true")
            .append_pair("maxResults", "50");
        if let Some(token) = &page_token {
            url.query_pairs_mut().append_pair("pageToken", token);
        }

        let json = get_json(state, url.as_str()).await?;
        if let Some(items) = json["items"].as_array() {
            for item in items {
                let id = item["id"].as_str().unwrap_or_default().to_string();
                let snippet = &item["snippet"];
                let title = snippet["title"].as_str().unwrap_or("Без названия").to_string();
                let description = snippet["description"].as_str().unwrap_or("").to_string();
                let mut cover = best_thumb(&snippet["thumbnails"]);
                if cover.is_empty() {
                    cover = format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg");
                }
                let track_count = item["contentDetails"]["itemCount"].as_u64().unwrap_or(0) as u32;
                playlists.push(Playlist {
                    id,
                    title,
                    description,
                    cover,
                    track_count,
                });
            }
        }

        page_token = json["nextPageToken"].as_str().map(|s| s.to_string());
        if page_token.is_none() {
            break;
        }
    }

    Ok(playlists)
}

const PLAYLIST_ITEMS_FIELDS: &str = "nextPageToken,pageInfo,items(id,snippet(title,thumbnails/default,thumbnails/medium,resourceId/videoId,videoOwnerChannelTitle),contentDetails(videoId,videoPublishedAt))";

async fn fetch_playlist_items(
    state: &AppState,
    playlist_id: &str,
    app: Option<&AppHandle>,
) -> Result<Vec<Track>, String> {
    let mut tracks: Vec<Track> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut page_token: Option<String> = None;
    let mut total: Option<u64> = None;

    // Full pagination: no artificial track/page cap. Keep requesting while the
    // API returns a non-empty nextPageToken. First page is emitted immediately
    // (before remaining pages) so the UI can render tracks instantly.
    let mut has_more = true;
    while has_more {
        let mut url = Url::parse(&format!("{API}/playlistItems")).map_err(|e| e.to_string())?;
        url.query_pairs_mut()
            .append_pair("part", "snippet,contentDetails")
            .append_pair("playlistId", playlist_id)
            .append_pair("maxResults", "50")
            // Trim payload: only fields we use; speeds up network + parsing.
            .append_pair("fields", PLAYLIST_ITEMS_FIELDS);
        if let Some(token) = &page_token {
            url.query_pairs_mut().append_pair("pageToken", token);
        }

        let json = get_json(state, url.as_str()).await?;

        if total.is_none() {
            total = json["pageInfo"]["totalResults"].as_u64();
        }

        let mut page_tracks: Vec<Track> = Vec::new();
        if let Some(items) = json["items"].as_array() {
            for item in items {
                // Deleted ("Deleted video") and private ("Private video") entries
                // can lack videoId / thumbnails; track_from_playlist_item returns
                // None for them and never aborts the page loop.
                if let Some(track) = track_from_playlist_item(item) {
                    if seen.insert(track.id.clone()) {
                        page_tracks.push(track.clone());
                        tracks.push(track);
                    }
                }
            }
        }

        if let Some(app) = app {
            // Emit each 50-track page as it arrives so the UI appends progressively.
            let _ = app.emit(
                "playlist-page",
                PlaylistPage {
                    playlist_id: playlist_id.to_string(),
                    tracks: page_tracks,
                    loaded: tracks.len(),
                    total,
                },
            );
            let _ = app.emit(
                "playlist-progress",
                PlaylistProgress {
                    playlist_id: playlist_id.to_string(),
                    loaded: tracks.len(),
                    total,
                },
            );
        }

        // Continue only while nextPageToken is present and non-empty.
        let next = json["nextPageToken"].as_str().unwrap_or("").trim().to_string();
        has_more = !next.is_empty();
        if has_more {
            page_token = Some(next);
        }
    }

    fill_durations(state, &mut tracks).await?;
    Ok(tracks)
}

#[derive(Clone, serde::Serialize)]
struct PlaylistPage {
    playlist_id: String,
    tracks: Vec<Track>,
    loaded: usize,
    total: Option<u64>,
}
#[derive(Clone, serde::Serialize)]
struct PlaylistProgress {
    playlist_id: String,
    loaded: usize,
    total: Option<u64>,
}

async fn real_library(state: &AppState) -> Result<Library, String> {
    let mut cfg = state.snapshot_config();

    if cfg.channel_title.is_none() {
        let mut url = Url::parse(&format!("{API}/channels")).map_err(|e| e.to_string())?;
        url.query_pairs_mut()
            .append_pair("part", "snippet")
            .append_pair("mine", "true");
        if let Ok(json) = get_json(state, url.as_str()).await {
            if let Some(title) = json["items"][0]["snippet"]["title"].as_str() {
                cfg.channel_title = Some(title.to_string());
                let _ = state.save_config(&cfg);
            }
        }
    }

    let playlists = fetch_playlists(state).await?;
    let liked = fetch_playlist_items(state, "LL", None).await.unwrap_or_default();

    Ok(Library {
        demo: false,
        playlists,
        liked,
        channel_title: cfg.channel_title,
        auth_error: None,
    })
}

pub async fn library(state: &AppState, app: Option<&AppHandle>) -> Library {
    if !state.status().authenticated {
        return demo::library(None);
    }

    // Optimistic auth: show cached profile + playlists instantly (0ms, no network),
    // refresh in the background, emit "library-updated" when fresh data arrives.
    if let Some(cached) = state.get_cached_library() {
        if let Some(app) = app.cloned() {
            tauri::async_runtime::spawn(async move {
                let st = app.state::<AppState>();
                if let Ok(fresh) = real_library(st.inner()).await {
                    st.inner().set_cached_library(&fresh);
                    let _ = app.emit("library-updated", fresh);
                }
            });
        }
        return cached;
    }

    match real_library(state).await {
        Ok(lib) => {
            state.set_cached_library(&lib);
            lib
        }
        Err(error) => {
            eprintln!("[library] {error}");
            demo::library(Some(error))
        }
    }
}

pub async fn playlist_tracks(
    state: &AppState,
    playlist_id: &str,
    app: Option<&AppHandle>,
) -> Result<Vec<Track>, String> {
    if let Some(tracks) = demo::playlist_tracks(playlist_id) {
        return Ok(tracks);
    }
    if !state.status().authenticated {
        return Err("Подключите аккаунт, чтобы открыть этот плейлист.".into());
    }

    // Local cache: reopen instantly from memory/disk, revalidate in background.
    if let Some(cached) = state.get_cached_playlist(playlist_id) {
        let tracks = cached.tracks.clone();
        if let Some(app) = app {
            let total = cached.total;
            let _ = app.emit(
                "playlist-page",
                PlaylistPage {
                    playlist_id: playlist_id.to_string(),
                    tracks: tracks.clone(),
                    loaded: tracks.len(),
                    total: Some(total),
                },
            );
            let _ = app.emit(
                "playlist-progress",
                PlaylistProgress {
                    playlist_id: playlist_id.to_string(),
                    loaded: tracks.len(),
                    total: Some(total),
                },
            );
        }
        // Background revalidation: re-fetch, update cache, notify if changed.
        if let Some(app) = app.cloned() {
            let id = playlist_id.to_string();
            tauri::async_runtime::spawn(async move {
                let st = app.state::<AppState>();
                let _ = revalidate_playlist(st.inner(), &id, &app).await;
            });
        }
        return Ok(tracks);
    }

    let tracks = fetch_playlist_items(state, playlist_id, app).await?;
    state.set_cached_playlist(
        playlist_id,
        crate::state::PlaylistCache {
            tracks: tracks.clone(),
            total: tracks.len() as u64,
            fetched_at: crate::state::now_unix(),
        },
    );
    Ok(tracks)
}

async fn revalidate_playlist(state: &AppState, playlist_id: &str, app: &AppHandle) -> Result<(), String> {
    // Revalidate without streaming page events; emit a final update for the UI.
    let fresh = fetch_playlist_items(state, playlist_id, None).await?;
    let total = fresh.len() as u64;
    state.set_cached_playlist(
        playlist_id,
        crate::state::PlaylistCache {
            tracks: fresh.clone(),
            total,
            fetched_at: crate::state::now_unix(),
        },
    );
    let _ = app.emit(
        "playlist-updated",
        PlaylistPage {
            playlist_id: playlist_id.to_string(),
            tracks: fresh,
            loaded: total as usize,
            total: Some(total),
        },
    );
    Ok(())
}

pub async fn search(state: &AppState, query: &str) -> Result<Vec<Track>, String> {
    let query = query.trim();
    if query.is_empty() {
        return Ok(Vec::new());
    }
    if !state.status().authenticated {
        return Ok(demo::search(query));
    }

    let mut url = Url::parse(&format!("{API}/search")).map_err(|e| e.to_string())?;
    url.query_pairs_mut()
        .append_pair("part", "snippet")
        .append_pair("type", "video")
        .append_pair("videoCategoryId", "10")
        .append_pair("maxResults", "30")
        .append_pair("q", query);

    let json = get_json(state, url.as_str()).await?;
    let ids: Vec<String> = json["items"]
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item["id"]["videoId"].as_str())
                .map(|s| s.to_string())
                .collect()
        })
        .unwrap_or_default();

    if ids.is_empty() {
        return Ok(Vec::new());
    }

    let mut tracks = Vec::new();
    for chunk in ids.chunks(50) {
        let mut video_url = Url::parse(&format!("{API}/videos")).map_err(|e| e.to_string())?;
        video_url
            .query_pairs_mut()
            .append_pair("part", "snippet,contentDetails")
            .append_pair("maxResults", "50")
            .append_pair("id", &chunk.join(","));
        let videos = get_json(state, video_url.as_str()).await?;
        if let Some(items) = videos["items"].as_array() {
            for item in items {
                if let Some(track) = track_from_video(item) {
                    tracks.push(track);
                }
            }
        }
    }

    Ok(tracks)
}


#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn keeps_real_track() {
        let item = json!({
            "snippet": {
                "title": "Blinding Lights",
                "videoOwnerChannelTitle": "The Weeknd",
                "thumbnails": {},
                "resourceId": { "videoId": "4NRXx6U8ABQ" }
            },
            "contentDetails": { "videoId": "4NRXx6U8ABQ" }
        });
        let track = track_from_playlist_item(&item).expect("track");
        assert_eq!(track.id, "4NRXx6U8ABQ");
        assert_eq!(track.title, "Blinding Lights");
    }

    #[test]
    fn skips_deleted_and_private_videos() {
        // "Deleted video" / "Private video": no thumbnails, no videoPublishedAt,
        // may lack a usable id — must return None, never panic.
        for item in [
            json!({ "snippet": { "title": "Deleted video" }, "contentDetails": {} }),
            json!({ "snippet": { "title": "Private video", "resourceId": { "kind": "youtube#video" } } }),
            json!({ "snippet": { "title": "deleted video" }, "contentDetails": { "videoId": "x" } }),
            json!({ "snippet": { "title": "PRIVATE VIDEO" }, "contentDetails": { "videoId": "x" } }),
            json!({ "snippet": { "title": "Без названия", "thumbnails": null }, "contentDetails": { "videoId": null } }),
        ] {
            assert!(track_from_playlist_item(&item).is_none(), "should skip {item}");
        }
    }

    #[test]
    fn tolerates_missing_fields() {
        let item = json!({ "snippet": { "title": "Song", "thumbnails": null }, "contentDetails": { "videoId": "abc" } });
        assert!(track_from_playlist_item(&item).is_some());
    }
}

// ---- YouTube playlist management (Task 1) ----

pub async fn create_playlist(
    state: &AppState,
    title: String,
    description: Option<String>,
    privacy: String,
) -> Result<Playlist, String> {
    let token = auth::refresh(state).await?;
    let status = match privacy.as_str() {
        "unlisted" => "unlisted",
        "public" => "public",
        _ => "private",
    };
    let desc = description.clone().unwrap_or_default();
    let res = state
        .http
        .post(format!("{API}/playlists?part=snippet,status"))
        .bearer_auth(token)
        .json(&serde_json::json!({
            "snippet": { "title": title, "description": desc },
            "status": { "privacyStatus": status }
        }))
        .send()
        .await
        .map_err(|e| format!("Не удалось создать плейлист: {e}"))?;
    let http_status = res.status();
    let json: Value = res.json().await.map_err(|e| e.to_string())?;
    if !http_status.is_success() {
        return Err(format!("playlists.insert {}: {}", http_status.as_u16(), strip_html(json["error"]["message"].as_str().unwrap_or("ошибка"))));
    }
    let id = json["id"].as_str().unwrap_or_default().to_string();
    let cover = best_thumb(&json["snippet"]["thumbnails"]);
    let playlist = Playlist {
        id,
        title,
        description: desc.clone(),
        cover,
        track_count: 0,
    };
    // cache empty track list + mirror into library cache
    state.set_cached_playlist(&playlist.id, crate::state::PlaylistCache { tracks: vec![], total: 0, fetched_at: crate::state::now_unix() });
    if let Some(mut lib) = state.get_cached_library() {
        lib.playlists.insert(0, playlist.clone());
        state.set_cached_library(&lib);
    }
    Ok(playlist)
}

pub async fn add_to_playlist(state: &AppState, playlist_id: &str, video_id: &str) -> Result<Option<String>, String> {
    // Spotify-sourced tracks (`spotify::artist::title`) are resolved to a YouTube videoId first.
    let video_id = if let Some(rest) = video_id.strip_prefix("spotify::") {
        let mut parts = rest.splitn(2, "::");
        let artist = parts.next().unwrap_or_default();
        let title = parts.next().unwrap_or_default();
        crate::ytdlp::find_youtube_video_id(state, &format!("{artist}::{title}"), &format!("{artist} - {title}")).await?
    } else {
        video_id.to_string()
    };

    let token = auth::refresh(state).await?;
    let res = state
        .http
        .post(format!("{API}/playlistItems?part=snippet"))
        .bearer_auth(token)
        .json(&serde_json::json!({
            "snippet": { "playlistId": playlist_id, "resourceId": { "kind": "youtube#video", "videoId": video_id } }
        }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let http_status = res.status();
    let json: Value = res.json().await.map_err(|e| e.to_string())?;
    if !http_status.is_success() {
        return Err(format!("playlistItems.insert {}: {}", http_status.as_u16(), strip_html(json["error"]["message"].as_str().unwrap_or("ошибка"))));
    }
    let item_id = json["id"].as_str().map(|s| s.to_string());

    // update local cache: append a track
    let track = Track {
        id: video_id.clone(),
        title: json["snippet"]["title"].as_str().unwrap_or_default().to_string(),
        artist: json["snippet"]["videoOwnerChannelTitle"].as_str().or_else(|| json["snippet"]["channelTitle"].as_str()).map(clean_artist).unwrap_or_else(|| "YouTube Music".into()),
        album: String::new(),
        cover: cover_for(&video_id),
        duration: 0,
        playlist_item_id: item_id.clone(),
    };
    if let Some(cached) = state.get_cached_playlist(playlist_id) {
        let mut tracks = cached.tracks;
        tracks.push(track);
        let total = tracks.len() as u64;
        state.set_cached_playlist(playlist_id, crate::state::PlaylistCache { tracks, total, fetched_at: crate::state::now_unix() });
    }
    // refresh durations in background best-effort
    Ok(item_id)
}

pub async fn remove_from_playlist(state: &AppState, playlist_id: &str, playlist_item_id: &str) -> Result<(), String> {
    let token = auth::refresh(state).await?;
    let res = state
        .http
        .delete(format!("{API}/playlistItems?id={playlist_item_id}"))
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let http_status = res.status();
    if !http_status.is_success() {
        let json: Value = res.json().await.unwrap_or(Value::Null);
        return Err(format!("playlistItems.delete {}: {}", http_status.as_u16(), strip_html(json["error"]["message"].as_str().unwrap_or("ошибка"))));
    }
    // update cache: remove
    if let Some(cached) = state.get_cached_playlist(playlist_id) {
        let tracks: Vec<Track> = cached.tracks.into_iter().filter(|t| t.playlist_item_id.as_deref() != Some(playlist_item_id)).collect();
        let total = tracks.len() as u64;
        state.set_cached_playlist(playlist_id, crate::state::PlaylistCache { tracks, total, fetched_at: crate::state::now_unix() });
    }
    Ok(())
}

pub async fn find_youtube_video_id(state: &AppState, query: &str) -> Result<String, String> {
    // NO YouTube search.list: resolve videoId via local yt-dlp (0 quota).
    crate::ytdlp::find_youtube_video_id(state, query, query).await
}
