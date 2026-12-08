//! Fresh releases for artists the listener already likes.
//!
//! Strictly recent (<=90 days), official audio-only. iTunes + Deezer provide
//! release metadata; optional official YouTube Data API v3 checks are quota
//! guarded. A 12-hour per-kind cache avoids rebuilding on every home visit.

use std::{collections::HashMap, fs};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::state::AppState;

const RELEASE_WINDOW_SECS: i64 = 90 * 86_400;
const CACHE_TTL_SECS: i64 = 12 * 3_600;
const ARTIST_LIMIT: usize = 20;
const API: &str = "https://www.googleapis.com/youtube/v3";
const ITUNES_API: &str = "https://itunes.apple.com";
const DEEZER_API: &str = "https://api.deezer.com";

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseItem {
    pub kind: String,
    pub source: String,
    pub id: String,
    pub title: String,
    pub artist: String,
    pub cover: String,
    #[serde(default)]
    pub album_type: Option<String>,
    #[serde(default)]
    pub release_date: Option<String>,
}

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct CacheEntry { saved_at: i64, items: Vec<ReleaseItem> }

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct CacheFile { entries: HashMap<String, CacheEntry> }

fn cache_path(state: &AppState) -> std::path::PathBuf { state.config_path.with_file_name("new_releases_cache.json") }

fn read_cache(state: &AppState) -> CacheFile {
    fs::read_to_string(cache_path(state)).ok().and_then(|raw| serde_json::from_str(&raw).ok()).unwrap_or_default()
}

fn write_cache(state: &AppState, cache: &CacheFile) {
    let path = cache_path(state);
    if let Some(parent) = path.parent() { let _ = fs::create_dir_all(parent); }
    if let Ok(json) = serde_json::to_string_pretty(cache) { let _ = fs::write(path, json); }
}

fn encode(value: &str) -> String { url::form_urlencoded::byte_serialize(value.as_bytes()).collect() }

fn normalized_artist(value: &str) -> String {
    let mut lower = value.trim().to_lowercase();
    for suffix in [" - topic", " vevo", " - vevo", " official"] {
        if let Some(stripped) = lower.strip_suffix(suffix) { lower = stripped.to_string(); }
    }
    lower.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn primary_artist(artist: &str) -> String {
    let mut out = artist.trim().to_string();
    for marker in [",", "&", " feat.", " feat ", " ft.", " ft ", " / ", " x ", " X ", ";", "×"] {
        if let Some(pos) = out.find(marker) { out.truncate(pos); }
    }
    out.trim().to_string()
}

fn artist_matches(actual: &str, wanted: &str) -> bool {
    let actual = normalized_artist(&primary_artist(actual));
    let wanted = normalized_artist(&primary_artist(wanted));
    !wanted.is_empty() && actual == wanted
}

fn title_blocked(artist: &str, title: &str) -> bool {
    // Shared word-aware blacklist: official video, music video / MV, live,
    // concert, lyric, remix, cover, slowed, reverb, nightcore, 8D, 1-hour,
    // snippet / reaction, RU + EN markers, plus shorts / streams / interviews.
    crate::wave_engine::is_blacklisted_candidate(artist, title, "Все")
}

fn days_from_civil(y: i32, m: u32, d: u32) -> i64 {
    let mut y = y;
    let m = m as i32;
    let d = d as i32;
    if m <= 2 { y -= 1; }
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = m + if m > 2 { -3 } else { 9 };
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    (era * 146_097 + doe - 719_468) as i64
}

fn parse_date_prefix(value: &str) -> Option<i64> {
    let value = value.trim();
    if value.len() < 10 { return None; }
    let y = value.get(0..4)?.parse::<i32>().ok()?;
    let m = value.get(5..7)?.parse::<u32>().ok()?;
    let d = value.get(8..10)?.parse::<u32>().ok()?;
    if value.as_bytes().get(4) != Some(&b'-') || value.as_bytes().get(7) != Some(&b'-') { return None; }
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) { return None; }
    let mut timestamp = days_from_civil(y, m, d) * 86_400;
    if value.as_bytes().get(10) == Some(&b'T') {
        if let (Some(h), Some(min), Some(sec)) = (value.get(11..13), value.get(14..16), value.get(17..19)) {
            timestamp += h.parse::<i64>().unwrap_or(0) * 3_600 + min.parse::<i64>().unwrap_or(0) * 60 + sec.parse::<i64>().unwrap_or(0);
        }
    }
    // Apple / Deezer commonly return UTC; date-only values start at midnight.
    Some(timestamp)
}

fn release_is_fresh(value: Option<&str>) -> bool {
    let Some(timestamp) = value.and_then(parse_date_prefix) else { return false };
    let now = crate::state::now_unix();
    timestamp >= now - RELEASE_WINDOW_SECS && timestamp <= now + 86_400
}

fn format_rfc3339_utc(timestamp: i64) -> String {
    let days = timestamp.div_euclid(86_400);
    let secs = timestamp.rem_euclid(86_400);
    // Convert days since epoch back to a civil date (inverse of days_from_civil).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let mut y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    if m <= 2 { y += 1; }
    let hh = secs / 3_600;
    let mm = (secs % 3_600) / 60;
    let ss = secs % 60;
    format!("{y:04}-{m:02}-{d:02}T{hh:02}:{mm:02}:{ss:02}Z")
}

fn duration_secs(value: &str) -> Option<u32> {
    // ISO-8601 `PT3M42S`, enough for YouTube `contentDetails.duration`.
    let mut seconds = 0u32;
    let mut number = String::new();
    let mut in_time = false;
    for ch in value.chars() {
        match ch {
            'T' => in_time = true,
            'P' => {}
            '0'..='9' => number.push(ch),
            'H' if in_time => { seconds += number.parse::<u32>().unwrap_or(0) * 3_600; number.clear(); }
            'M' if in_time => { seconds += number.parse::<u32>().unwrap_or(0) * 60; number.clear(); }
            'S' if in_time => { seconds += number.parse::<u32>().unwrap_or(0); number.clear(); }
            'M' if !in_time => number.clear(),
            _ => {}
        }
    }
    if seconds == 0 { None } else { Some(seconds) }
}

fn duration_ok(seconds: Option<u32>) -> bool { matches!(seconds, Some(60..=420)) }

fn square_cover(url: &str) -> String {
    url.replace("100x100bb", "600x600bb").replace("100x100", "600x600")
}

fn add_artist(counts: &mut HashMap<String, (String, u64)>, artist: &str, weight: u64) {
    let display = primary_artist(artist);
    let key = normalized_artist(&display);
    if key.is_empty() || matches!(key.as_str(), "unknown" | "various artists" | "youtube music" | "artist" | "unknown artist") { return; }
    let entry = counts.entry(key).or_insert_with(|| (display.clone(), 0));
    entry.1 += weight;
}

fn listening_path(state: &AppState) -> std::path::PathBuf { state.auth_path.with_file_name("listening_stats.json") }

async fn favorite_artists(state: &AppState) -> Vec<String> {
    let mut counts: HashMap<String, (String, u64)> = HashMap::new();

    // 1) Liked tracks in «Моя волна».
    let profile = crate::wave_engine::load_profile(state);
    for track in &profile.liked_tracks { add_artist(&mut counts, &track.artist, 4); }

    // 2) Cached YouTube liked + all playlists (favorite artists across library).
    if let Some(library) = state.get_cached_library() {
        for track in &library.liked { add_artist(&mut counts, &track.artist, 3); }
        for playlist in &library.playlists {
            let cache = state.get_cached_playlist(&playlist.id).or_else(|| state.get_cached_playlist(&format!("spotify_{}", playlist.id)));
            if let Some(cache) = cache { for track in &cache.tracks { add_artist(&mut counts, &track.artist, 1); } }
        }
    }

    // 3) Listening history.
    if let Ok(raw) = fs::read_to_string(listening_path(state)) {
        if let Ok(events) = serde_json::from_str::<Vec<Value>>(&raw) {
            for event in events {
                if let Some(artist) = event["artist"].as_str() {
                    let kind = event["kind"].as_str().unwrap_or("listening");
                    let weight = if kind == "like" || kind == "completed" { 2 } else { 1 };
                    add_artist(&mut counts, artist, weight);
                }
            }
        }
    }

    // 4) Every Spotify playlist (artist seeds only; no quota from Spotify).
    if crate::spotify::is_authenticated(state) {
        if let Ok(playlists) = crate::spotify::playlists(state).await {
            for playlist in playlists.iter().take(30) {
                if let Ok(tracks) = crate::spotify::playlist_tracks(state, &playlist.id, None).await {
                    for track in tracks { add_artist(&mut counts, &track.artist, 1); }
                }
            }
        }
    }

    let mut ranked: Vec<(String, u64)> = counts.into_values().map(|(name, weight)| (name, weight)).collect();
    ranked.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.to_lowercase().cmp(&b.0.to_lowercase())));
    ranked.into_iter().take(ARTIST_LIMIT).map(|(name, _)| name).collect()
}

async fn itunes_releases(client: &reqwest::Client, artist: &str) -> Vec<ReleaseItem> {
    let url = format!("{ITUNES_API}/search?term={}&entity=song&limit=25", encode(artist));
    let Ok(res) = client.get(url).send().await else { return Vec::new() };
    let Ok(json) = res.json::<Value>().await else { return Vec::new() };
    let mut out = Vec::new();
    let Some(items) = json["results"].as_array() else { return out };
    for track in items {
        if track["wrapperType"].as_str() != Some("track") || track["kind"].as_str() != Some("song") { continue; }
        let title = track["trackName"].as_str().unwrap_or("").trim();
        let actual_artist = track["artistName"].as_str().unwrap_or("").trim();
        if title.is_empty() || !artist_matches(actual_artist, artist) || title_blocked(actual_artist, title) { continue; }
        let release_date = track["releaseDate"].as_str();
        if !release_is_fresh(release_date) { continue; }
        let duration = track["trackTimeMillis"].as_u64().map(|ms| (ms / 1_000) as u32);
        if !duration_ok(duration) { continue; }
        let cover = square_cover(track["artworkUrl100"].as_str().unwrap_or_default());
        out.push(ReleaseItem {
            kind: "track".into(), source: "itunes".into(),
            id: track["trackId"].as_u64().map(|id| id.to_string()).unwrap_or_default(),
            title: title.to_string(), artist: actual_artist.to_string(), cover,
            album_type: Some("single".into()), release_date: release_date.map(str::to_string),
        });
    }
    out
}

async fn deezer_albums(client: &reqwest::Client, artist: &str, kind: &str) -> Vec<ReleaseItem> {
    let search_url = format!("{DEEZER_API}/search/artist?q={}&limit=3", encode(artist));
    let Ok(res) = client.get(search_url).send().await else { return Vec::new() };
    let Ok(json) = res.json::<Value>().await else { return Vec::new() };
    let Some(artist_id) = json["data"].as_array().and_then(|items| items.first()).and_then(|item| item["id"].as_i64()) else { return Vec::new() };
    let url = format!("{DEEZER_API}/artist/{artist_id}/albums?limit=50");
    let Ok(res) = client.get(url).send().await else { return Vec::new() };
    let Ok(json) = res.json::<Value>().await else { return Vec::new() };
    let mut out = Vec::new();
    let Some(items) = json["data"].as_array() else { return out };
    for album in items {
        let title = album["title"].as_str().unwrap_or("").trim();
        if title.is_empty() || title_blocked(artist, title) { continue; }
        let release_date = album["release_date"].as_str();
        if !release_is_fresh(release_date) { continue; }
        let album_type = album["record_type"].as_str().unwrap_or("album");
        if kind.contains("single") && !(album_type == "single" || album_type == "ep") { continue; }
        if kind.contains("album") && !(album_type == "album" || album_type == "ep") { continue; }
        let cover = album["cover_xl"].as_str().or_else(|| album["cover_medium"].as_str()).unwrap_or_default().to_string();
        out.push(ReleaseItem {
            kind: "album".into(), source: "deezer".into(), id: album["id"].to_string(), title: title.to_string(),
            artist: artist.to_string(), cover, album_type: Some(album_type.into()), release_date: release_date.map(str::to_string),
        });
    }
    out
}

async fn verify_youtube_videos(state: &AppState, ids: Vec<String>, artist: &str) -> Vec<ReleaseItem> {
    let mut out = Vec::new();
    let Some(api_key) = crate::youtube_quota::api_key(state) else { return out };
    for chunk in ids.chunks(50) {
        if chunk.is_empty() { continue; }
        if !crate::youtube_quota::try_spend(state, 1) { break; }
        let url = format!("{API}/videos?part=snippet,contentDetails&id={}&key={}", chunk.join(","), encode(&api_key));
        let Ok(res) = state.http.get(url).send().await else { continue };
        let Ok(json) = res.json::<Value>().await else { continue };
        let Some(items) = json["items"].as_array() else { continue };
        for video in items {
            let id = video["id"].as_str().unwrap_or_default();
            let snippet = &video["snippet"];
            let title = snippet["title"].as_str().unwrap_or("").trim();
            let video_artist = snippet["videoOwnerChannelTitle"].as_str().or_else(|| snippet["channelTitle"].as_str()).unwrap_or(artist).trim();
            if id.is_empty() || title.is_empty() || title_blocked(video_artist, title) { continue; }
            let published = snippet["publishedAt"].as_str();
            if !release_is_fresh(published) { continue; }
            if snippet["categoryId"].as_str() != Some("10") { continue; } // official Music category
            let channel = snippet["channelTitle"].as_str().unwrap_or_default();
            let topic = channel.ends_with("- Topic") || channel.ends_with("- topic");
            if !topic && !artist_matches(channel, artist) { continue; } // `Songs` / `- Topic`, not random clips
            let seconds = video["contentDetails"]["duration"].as_str().and_then(duration_secs);
            if !duration_ok(seconds) { continue; }
            let thumbnails = &snippet["thumbnails"];
            let cover = thumbnails["maxres"]["url"].as_str().or_else(|| thumbnails["standard"]["url"].as_str()).or_else(|| thumbnails["high"]["url"].as_str()).unwrap_or_default().to_string();
            out.push(ReleaseItem {
                kind: "track".into(), source: "youtube".into(), id: id.into(), title: title.into(), artist: video_artist.into(), cover,
                album_type: Some("single".into()), release_date: published.map(str::to_string),
            });
        }
    }
    out
}

async fn gather_youtube_releases(state: &AppState, artist: &str) -> Vec<ReleaseItem> {
    if !crate::youtube_quota::can_spend(state, 100) { return Vec::new(); } // fall back silently
    let Some(api_key) = crate::youtube_quota::api_key(state) else { return Vec::new() };
    if !crate::youtube_quota::try_spend(state, 100) { return Vec::new(); }
    let after = format_rfc3339_utc(crate::state::now_unix() - RELEASE_WINDOW_SECS);
    let query = format!("{artist} - Topic"); // `Songs` / `- Topic`, not arbitrary video channels
    let url = format!(
        "{API}/search?part=snippet&type=video&videoCategoryId=10&publishedAfter={}&maxResults=10&order=date&q={}&key={}",
        encode(&after), encode(&query), encode(&api_key),
    );
    let Ok(res) = state.http.get(url).send().await else { return Vec::new() };
    let Ok(json) = res.json::<Value>().await else { return Vec::new() };
    let ids = json["items"].as_array().cloned().unwrap_or_default().into_iter()
        .filter_map(|item| item["id"]["videoId"].as_str().map(str::to_string)).collect::<Vec<_>>();
    let mut verified = verify_youtube_videos(state, ids.clone(), artist).await;
    if verified.is_empty() {
        // Official `- Topic` / Songs playlist fallback: `playlistItems.list`
        // (1 unit/page) still receives identical recency + audio checks.
        if let Some(first_id) = ids.first() {
            verified.extend(gather_youtube_playlist_items(state, &format!("RDAMVM{first_id}"), artist).await);
        }
    }
    verified
}

/// Playlist source (`playlistItems.list`, 1 unit/page + `videos.list`, 1/50).
/// Used for official album / playlist releases when a concrete playlist id is
/// known; ids still receive identical recency + official-audio verification.
pub async fn gather_youtube_playlist_items(state: &AppState, playlist_id: &str, artist: &str) -> Vec<ReleaseItem> {
    if playlist_id.trim().is_empty() { return Vec::new(); }
    let Some(api_key) = crate::youtube_quota::api_key(state) else { return Vec::new() };
    let mut ids = Vec::new();
    let mut page_token = String::new();
    loop {
        if !crate::youtube_quota::try_spend(state, 1) { break; }
        let token = if page_token.is_empty() { String::new() } else { format!("&pageToken={}", encode(&page_token)) };
        let url = format!("{API}/playlistItems?part=snippet,contentDetails&maxResults=50&playlistId={}&key={}{}", encode(playlist_id), encode(&api_key), token);
        let Ok(res) = state.http.get(url).send().await else { break };
        let Ok(json) = res.json::<Value>().await else { break };
        if let Some(items) = json["items"].as_array() {
            ids.extend(items.iter().filter_map(|item| item["contentDetails"]["videoId"].as_str().or_else(|| item["snippet"]["resourceId"]["videoId"].as_str()).map(str::to_string)));
        }
        page_token = json["nextPageToken"].as_str().unwrap_or_default().to_string();
        if page_token.is_empty() { break; }
    }
    verify_youtube_videos(state, ids, artist).await
}

fn retain_fresh(items: &mut Vec<ReleaseItem>) { items.retain(|item| release_is_fresh(item.release_date.as_deref()) && !title_blocked(&item.artist, &item.title)); }

fn apply_kind(items: &mut Vec<ReleaseItem>, kind: &str) {
    let k = kind.to_lowercase();
    if k.contains("single") {
        items.retain(|item| item.kind == "track" || item.album_type.as_deref().map(|value| value == "single" || value == "ep").unwrap_or(false));
    } else if k.contains("album") {
        items.retain(|item| item.kind == "album"); // singles / tracks cannot satisfy album filter
    }
}

pub async fn new_releases(state: &AppState, kind: &str, force: bool) -> Result<Vec<ReleaseItem>, String> {
    let cache_kind = kind.to_lowercase();
    let mut cache = read_cache(state);
    if !force {
        if let Some(entry) = cache.entries.get(&cache_kind) {
            if crate::state::now_unix() - entry.saved_at <= CACHE_TTL_SECS {
                let mut items = entry.items.clone();
                retain_fresh(&mut items); // date expiry is rechecked even inside 12 h cache
                apply_kind(&mut items, &cache_kind);
                return Ok(items);
            }
        }
    }

    let client = reqwest::Client::builder().user_agent("AuroraMusic/0.1").timeout(std::time::Duration::from_secs(12)).build().map_err(|e| e.to_string())?;
    let artists = favorite_artists(state).await;
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();

    for artist in artists {
        // iTunes + Deezer release metadata are queried independently.
        let mut artist_items = itunes_releases(&client, &artist).await;
        artist_items.extend(deezer_albums(&client, &artist, &cache_kind).await);
        if crate::youtube_quota::can_spend(state, 100) { artist_items.extend(gather_youtube_releases(state, &artist).await); }
        for item in artist_items {
            if !release_is_fresh(item.release_date.as_deref()) || title_blocked(&item.artist, &item.title) { continue; }
            let key = format!("{}::{}", normalized_artist(&primary_artist(&item.artist)), item.title.trim().to_lowercase());
            if !seen.insert(key) { continue; }
            out.push(item);
        }
    }

    // Strictly newest first; nothing older than 90 days can slip through.
    out.sort_by(|a, b| b.release_date.cmp(&a.release_date));
    retain_fresh(&mut out);
    apply_kind(&mut out, &cache_kind);
    // Keep all-kind cache complete; per-kind results are derived at return time.
    cache.entries.insert(cache_kind.clone(), CacheEntry { saved_at: crate::state::now_unix(), items: out.clone() });
    write_cache(state, &cache);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rfc3339_and_release_window_are_strict_90_days() {
        let now = crate::state::now_unix();
        assert!(release_is_fresh(Some(&format_rfc3339_utc(now - 89 * 86_400))));
        assert!(!release_is_fresh(Some(&format_rfc3339_utc(now - 91 * 86_400))));
        assert!(!release_is_fresh(Some("2020-01-01")));
        assert!(!release_is_fresh(None));
        assert_eq!(format_rfc3339_utc(0), "1970-01-01T00:00:00Z");
    }

    #[test]
    fn iso_duration_and_blocked_video_titles() {
        assert_eq!(duration_secs("PT3M42S"), Some(222));
        assert_eq!(duration_secs("PT1H2M3S"), Some(3723));
        assert!(!duration_ok(duration_secs("PT30S")));
        assert!(!duration_ok(duration_secs("PT8M")));
        assert!(duration_ok(duration_secs("PT3M42S")));
        assert!(title_blocked("Artist", "Song Official Video"));
        assert!(title_blocked("Artist", "Song Snippet"));
        assert!(title_blocked("Artist", "Song Live at Wembley"));
        assert!(!title_blocked("Artist", "Song"));
    }
}
