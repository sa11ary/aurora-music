//! "Моя волна" — бесплатный движок бесконечных рекомендаций.
//!
//! Никаких платных ключей и НИКАКОЙ квоты YouTube API.
//! Вкус собирается из кешированных плейлистов + `listening_stats.json`
//! (дослушанные >70% и лайки — семена; ранние скипы — антипатии).
//! Похожие популярные треки ищутся через открытые Deezer API и Apple iTunes
//! Search API (для русскоязычной музыки), затем играются локально через
//! `yt-dlp artist - title` (0 квоты YouTube).

use std::collections::{HashMap, HashSet};
use std::fs;

use futures_util::stream::{self, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::State;

use crate::models::Track;
use crate::state::AppState;

pub const DEEZER_API: &str = "https://api.deezer.com";
pub const ITUNES_API: &str = "https://itunes.apple.com";
const MAX_WAVE_HISTORY: usize = 200;
/// Deezer `rank` ниже этого порога — «фоновый мусор», не берём.
const MIN_POPULARITY_RANK: i64 = 40_000;

// ---- Filters / seed / profile -------------------------------------------

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WaveFilters {
    /// Всё подряд | Любимое | Незнакомое | Популярное
    pub character: String,
    /// Бодрое | Весёлое | Спокойное | Грустное ("" = без фильтра)
    pub mood: String,
    /// Просыпаюсь | В дороге | Работаю / Учусь | Тренируюсь | Вечеринка | Засыпаю ("" = без фильтра)
    pub activity: String,
    /// Все | На русском | Иностранные | Без слов
    pub language: String,
}

impl Default for WaveFilters {
    fn default() -> Self {
        Self {
            character: "Всё подряд".into(),
            mood: String::new(),
            activity: String::new(),
            language: "Все".into(),
        }
    }
}

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct WaveSeed {
    /// "track" | "artist" | "none"
    pub kind: String,
    pub artist: String,
    pub title: String,
    pub track_id: String,
}

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct WaveTrackRef {
    pub artist: String,
    pub title: String,
}

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct WavePlayed {
    pub artist: String,
    pub title: String,
    pub at: i64,
}

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct WaveProfile {
    pub liked_artists: Vec<String>,
    pub liked_tracks: Vec<WaveTrackRef>,
    pub disliked_artists: Vec<String>,
    pub disliked_tracks: Vec<WaveTrackRef>,
    pub recently_played: Vec<WavePlayed>,
    pub artist_weights: HashMap<String, f64>,
    pub filters: WaveFilters,
}

// ---- Anti-repeat history (`wave_history.json`) --------------------------

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct WaveHistory {
    tracks: Vec<WaveTrackRef>,
}

fn history_path(state: &AppState) -> std::path::PathBuf {
    state.auth_path.with_file_name("wave_history.json")
}

fn load_history(state: &AppState) -> WaveHistory {
    fs::read_to_string(history_path(state))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

fn save_history(state: &AppState, history: &WaveHistory) {
    let path = history_path(state);
    if let Some(parent) = path.parent() { let _ = fs::create_dir_all(parent); }
    if let Ok(json) = serde_json::to_string(history) { let _ = fs::write(path, json); }
}

fn push_history(state: &AppState, artist: &str, title: &str) {
    let artist = artist.trim();
    let title = title.trim();
    if artist.is_empty() || title.is_empty() { return; }
    let key = norm_key(artist, title);
    let mut history = load_history(state);
    history.tracks.retain(|t| norm_key(&t.artist, &t.title) != key);
    history.tracks.insert(0, WaveTrackRef { artist: artist.to_string(), title: title.to_string() });
    history.tracks.truncate(MAX_WAVE_HISTORY);
    save_history(state, &history);
}

fn history_keys(history: &WaveHistory) -> HashSet<String> {
    history.tracks.iter().map(|t| norm_key(&t.artist, &t.title)).collect()
}

// ---- Candidate ----------------------------------------------------------

#[derive(Clone, Default)]
struct Candidate {
    /// Deezer track id (needed for real BPM via `GET /track/{id}`).
    id: Option<i64>,
    artist: String,
    title: String,
    album: String,
    cover: String,
    duration: u32,
    bpm: f32,
    genre: String,
    rank: i64,
    source: String, // deezer | itunes | spotify | history
}

impl Candidate {
    fn key(&self) -> String { norm_key(&self.artist, &self.title) }
}

/// Hard junk / karaoke / tribute / slowed / live filter applied BEFORE YouTube search.
pub const BLACKLISTED_WORDS: &[&str] = &[
    "karaoke", "charttraxx", "prosource", "in the style of", "tribute", "cover", "made famous by",
    "backing track", "ringtone", "slowed", "reverb", "nightcore", "sped up", "speed up", "8d",
    "acapella", "live", "reaction", "remix", "mashup",
];

fn is_word_boundary(c: char) -> bool { c.is_alphanumeric() || c == '_' }

fn contains_word(haystack: &str, word: &str) -> bool {
    let hay = haystack.to_lowercase();
    let needle = word.to_lowercase();
    let mut offset = 0usize;
    while let Some(pos) = hay[offset..].find(&needle) {
        let abs = offset + pos;
        let end = abs + needle.len();
        let before_ok = hay[..abs].chars().last().map(|c| !is_word_boundary(c)).unwrap_or(true);
        let after_ok = hay[end..].chars().next().map(|c| !is_word_boundary(c)).unwrap_or(true);
        if before_ok && after_ok { return true; }
        offset = end.max(offset + 1);
        if offset >= hay.len() { break; }
    }
    false
}

pub fn is_blacklisted_candidate(artist: &str, title: &str, language_filter: &str) -> bool {
    let hay = format!("{artist} {title}").to_lowercase();
    if BLACKLISTED_WORDS.iter().any(|w| {
        if w.contains(' ') { hay.contains(w) } else { contains_word(&hay, w) }
    }) {
        return true;
    }
    if contains_word(&hay, "instrumental") && language_filter != "Без слов" { return true; }
    false
}

fn strip_title_junk(title: &str) -> String {
    crate::ytdlp::clean_track_title(title).trim().to_lowercase()
}

/// Главный исполнитель для ключа/дедупликации (фиты не создают дубли).
fn primary_artist_name(artist: &str) -> String {
    let mut a = artist.trim().to_string();
    for sep in [",", "&", " feat.", " ft.", " Feat.", " Ft.", " / ", " x ", " X ", ";", "×"] {
        if let Some(pos) = a.find(sep) { a.truncate(pos); }
    }
    a.replace(" - topic", "").replace(" vevo", "").trim().to_string()
}

fn norm_key(artist: &str, title: &str) -> String {
    format!("{}::{}", primary_artist_name(artist).to_lowercase(), strip_title_junk(title))
}

fn artist_key(artist: &str) -> String { primary_artist_name(artist).to_lowercase() }

fn cyrillic(s: &str) -> bool { s.chars().any(|c| ('\u{0400}'..='\u{04FF}').contains(&c)) }

fn sanitize_id_part(s: &str) -> String { s.replace("::", ":").trim().to_string() }

// ---- Persistence --------------------------------------------------------

fn profile_path(state: &AppState) -> std::path::PathBuf {
    state.auth_path.with_file_name("wave_profile.json")
}

pub fn load_profile(state: &AppState) -> WaveProfile {
    fs::read_to_string(profile_path(state))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

pub fn save_profile(state: &AppState, profile: &WaveProfile) -> Result<(), String> {
    let path = profile_path(state);
    if let Some(parent) = path.parent() { let _ = fs::create_dir_all(parent); }
    let json = serde_json::to_string_pretty(profile).map_err(|e| e.to_string())?;
    fs::write(path, json).map_err(|e| e.to_string())
}

// ---- Listening stats ----------------------------------------------------

#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct ListeningSeed {
    at: i64,
    artist: String,
    title: String,
    seconds: i32,
    kind: String,
}

fn listening_path(state: &AppState) -> std::path::PathBuf {
    state.auth_path.with_file_name("listening_stats.json")
}

fn load_listening(state: &AppState) -> Vec<ListeningSeed> {
    fs::read_to_string(listening_path(state))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

// ---- Taste analysis -----------------------------------------------------

#[derive(Default)]
struct Taste {
    artists: Vec<String>,
    affinity: HashMap<String, f64>,
    known_artists: HashSet<String>,
    known_tracks: HashSet<String>,
    liked_artists: HashSet<String>,
    liked_tracks: HashSet<String>,
    completed_tracks: HashSet<String>,
    playlist_tracks: HashSet<String>,
    skipped_tracks: HashSet<String>,
    /// Original-case refs for "Любимое" (65% already loved tracks).
    completed_refs: Vec<WaveTrackRef>,
    liked_refs: Vec<WaveTrackRef>,
}

fn add_artist(taste: &mut Taste, artist: &str, liked: bool, weight: f64) {
    let trimmed = primary_artist_name(artist);
    if trimmed.is_empty() { return; }
    let key = artist_key(&trimmed);
    if !taste.known_artists.insert(key.clone()) {
        *taste.affinity.entry(key.clone()).or_insert(0.0) += weight;
    } else {
        *taste.affinity.entry(key).or_insert(0.0) += weight;
        taste.artists.push(trimmed);
    }
    if liked { taste.liked_artists.insert(artist_key(artist)); }
}

fn push_ref(out: &mut Vec<WaveTrackRef>, artist: &str, title: &str) {
    let key = norm_key(artist, title);
    if out.iter().any(|t| norm_key(&t.artist, &t.title) == key) { return; }
    out.push(WaveTrackRef { artist: artist.to_string(), title: title.to_string() });
}

fn collect_taste(state: &AppState, profile: &WaveProfile) -> Taste {
    let mut taste = Taste::default();
    let now = crate::state::now_unix();

    // Likes from local wave profile first (strongest signal).
    for a in &profile.liked_artists { add_artist(&mut taste, a, true, 2.0); }
    for t in &profile.liked_tracks {
        add_artist(&mut taste, &t.artist, true, 1.5);
        let k = norm_key(&t.artist, &t.title);
        taste.liked_tracks.insert(k.clone());
        taste.known_tracks.insert(k);
        push_ref(&mut taste.liked_refs, &t.artist, &t.title);
    }

    // Completed / liked / skipped from `listening_stats.json`.
    for event in load_listening(state) {
        if event.artist.trim().is_empty() || event.title.trim().is_empty() { continue; }
        let k = norm_key(&event.artist, &event.title);
        let recency = if event.at > 0 && now - event.at < 60 * 86_400 { 1.0 } else { 0.35 };
        taste.known_tracks.insert(k.clone());
        match event.kind.as_str() {
            "skipped" => {
                taste.skipped_tracks.insert(k);
                if let Some(w) = taste.affinity.get_mut(&artist_key(&event.artist)) { *w -= 1.2; }
            }
            "like" => {
                taste.liked_tracks.insert(k);
                taste.liked_artists.insert(artist_key(&event.artist));
                add_artist(&mut taste, &event.artist, true, 2.0 * recency);
                push_ref(&mut taste.liked_refs, &event.artist, &event.title);
            }
            "completed" => {
                taste.completed_tracks.insert(k);
                add_artist(&mut taste, &event.artist, true, 1.6 * recency);
                push_ref(&mut taste.completed_refs, &event.artist, &event.title);
            }
            _ => {
                // `listening` = played > 30s, a weaker completion signal.
                if event.seconds >= 30 {
                    taste.completed_tracks.insert(k);
                    add_artist(&mut taste, &event.artist, false, 0.5 * recency);
                } else if event.seconds < 15 {
                    taste.skipped_tracks.insert(k);
                }
            }
        }
    }

    // Cached library: hearts are strong seeds (❤️ counts as a like). Playlist
    // tracks are NOT seeds — they only mark what to avoid in "Всё подряд" and
    // "Незнакомое", so the wave is never a playlist clone.
    if let Some(lib) = state.get_cached_library() {
        for t in &lib.liked {
            add_artist(&mut taste, &t.artist, true, 1.5);
            let k = norm_key(&t.artist, &t.title);
            taste.liked_tracks.insert(k.clone());
            taste.known_tracks.insert(k);
            push_ref(&mut taste.liked_refs, &t.artist, &t.title);
        }
        for pl in &lib.playlists {
            let mut absorb = |cache: Option<crate::state::PlaylistCache>| {
                if let Some(cache) = cache {
                    for t in &cache.tracks {
                        let k = norm_key(&t.artist, &t.title);
                        taste.playlist_tracks.insert(k.clone());
                        taste.known_tracks.insert(k);
                    }
                }
            };
            absorb(state.get_cached_playlist(&pl.id));
            absorb(state.get_cached_playlist(&format!("spotify_{}", pl.id)));
        }
    }

    // Learned weights from wave likes/dislikes.
    for (artist, w) in &profile.artist_weights {
        if *w != 0.0 { add_artist(&mut taste, artist, *w >= 1.0, *w * 0.6); }
    }
    for a in &profile.disliked_artists { *taste.affinity.entry(artist_key(a)).or_insert(0.0) -= 3.0; }

    taste.artists.sort_by(|a, b| {
        taste.affinity.get(&artist_key(b)).unwrap_or(&0.0)
            .partial_cmp(taste.affinity.get(&artist_key(a)).unwrap_or(&0.0))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    taste
}

// ---- Deezer (open, no key) ---------------------------------------------

fn encode(value: &str) -> String { url::form_urlencoded::byte_serialize(value.as_bytes()).collect() }

async fn deezer_get(client: &reqwest::Client, url: &str) -> Option<Value> {
    let res = client.get(url).send().await.ok()?;
    if !res.status().is_success() { return None; }
    res.json::<Value>().await.ok()
}

async fn deezer_artist_id(client: &reqwest::Client, name: &str) -> Option<i64> {
    let q = encode(name);
    let json = deezer_get(client, &format!("{DEEZER_API}/search/artist?q={q}&limit=5")).await?;
    let arr = json["data"].as_array()?;
    let target = name.trim().to_lowercase();
    let exact = arr.iter().find(|a| a["name"].as_str().unwrap_or("").trim().to_lowercase() == target);
    exact.or_else(|| arr.first()).and_then(|a| a["id"].as_i64())
}

fn parse_deezer_track(t: &Value) -> Option<Candidate> {
    let title = t["title"].as_str()?.trim().to_string();
    let artist = t["artist"]["name"].as_str().unwrap_or_default().trim().to_string();
    if title.is_empty() || artist.is_empty() { return None; }
    Some(Candidate {
        id: t["id"].as_i64(),
        artist,
        title,
        album: t["album"]["title"].as_str().unwrap_or_default().to_string(),
        cover: t["album"]["cover_medium"].as_str()
            .or_else(|| t["album"]["cover_big"].as_str())
            .or_else(|| t["album"]["cover"].as_str())
            .unwrap_or_default().to_string(),
        duration: t["duration"].as_u64().unwrap_or(0) as u32,
        bpm: t["bpm"].as_f64().unwrap_or(0.0) as f32,
        genre: t["genre"]["name"].as_str().unwrap_or_default().to_string(),
        rank: t["rank"].as_i64().unwrap_or(0),
        source: "deezer".into(),
    })
}

fn collect_array(json: &Value, out: &mut Vec<Candidate>) {
    if let Some(arr) = json["data"].as_array() {
        for t in arr { if let Some(c) = parse_deezer_track(t) { out.push(c); } }
    }
}

async fn deezer_search(client: &reqwest::Client, term: &str, limit: usize, out: &mut Vec<Candidate>) {
    let q = encode(term);
    if let Some(j) = deezer_get(client, &format!("{DEEZER_API}/search?q={q}&order=RANKING&limit={limit}")).await {
        collect_array(&j, out);
    }
}

async fn deezer_artist_top(client: &reqwest::Client, id: i64, limit: usize) -> Vec<Candidate> {
    let mut out = Vec::new();
    if let Some(j) = deezer_get(client, &format!("{DEEZER_API}/artist/{id}/top?limit={limit}")).await {
        collect_array(&j, &mut out);
    }
    out
}

async fn deezer_related(client: &reqwest::Client, id: i64, limit: usize) -> Vec<(i64, String)> {
    let mut out = Vec::new();
    if let Some(j) = deezer_get(client, &format!("{DEEZER_API}/artist/{id}/related?limit={limit}")).await {
        if let Some(arr) = j["data"].as_array() {
            for a in arr {
                if let (Some(rid), Some(name)) = (a["id"].as_i64(), a["name"].as_str()) {
                    out.push((rid, name.to_string()));
                }
            }
        }
    }
    out
}

/// Top tracks of related artists (up to `per_artist` each), collected concurrently.
async fn deezer_related_tops(client: &reqwest::Client, related: &[(i64, String)], per_artist: usize) -> Vec<Candidate> {
    if related.is_empty() { return Vec::new(); }
    let ids: Vec<i64> = related.iter().take(10).map(|(id, _)| *id).collect();
    let futures = ids.into_iter().map(|id| {
        let client = client.clone();
        async move { deezer_artist_top(&client, id, per_artist).await }
    });
    let sets: Vec<Vec<Candidate>> = stream::iter(futures).buffer_unordered(5).collect().await;
    sets.into_iter().flatten().collect()
}

/// Full artist discovery: top 15 + radio + related top tracks + artist search by rank.
async fn deezer_artist_candidates(client: &reqwest::Client, artist: &str, out: &mut Vec<Candidate>, related_limit: usize) {
    if let Some(id) = deezer_artist_id(client, artist).await {
        out.extend(deezer_artist_top(client, id, 15).await);
        if let Some(j) = deezer_get(client, &format!("{DEEZER_API}/artist/{id}/radio")).await {
            collect_array(&j, out);
        }
        let related = deezer_related(client, id, related_limit).await;
        out.extend(deezer_related_tops(client, &related, 10).await);
    }
    // Direct artist search sorted by popularity (order=RANKING) as a supplement.
    let expr = format!("artist:\"{}\"", artist.replace('"', ""));
    deezer_search(client, &expr, 25, out).await;
}

async fn deezer_seed_track_candidates(client: &reqwest::Client, artist: &str, title: &str, out: &mut Vec<Candidate>) {
    // Seed track itself is filtered later; this adds the artist's ecosystem.
    deezer_search(client, &format!("{artist} {title}"), 8, out).await;
    deezer_artist_candidates(client, artist, out, 12).await;
}

async fn deezer_chart(client: &reqwest::Client, out: &mut Vec<Candidate>) {
    if let Some(j) = deezer_get(client, &format!("{DEEZER_API}/chart/0/tracks?limit=50")).await {
        collect_array(&j, out);
    }
}

async fn deezer_track_bpm(client: &reqwest::Client, id: i64) -> f32 {
    match deezer_get(client, &format!("{DEEZER_API}/track/{id}")).await {
        Some(j) => j["bpm"].as_f64().unwrap_or(0.0) as f32,
        None => 0.0,
    }
}

/// Real BPM for the most popular candidates lacking it (`GET /track/{id}`), max 24.
async fn enrich_bpm(client: &reqwest::Client, pool: &mut [Candidate]) {
    let targets: Vec<(usize, i64)> = pool.iter().enumerate()
        .filter(|(_, c)| c.bpm <= 0.0 && c.id.is_some() && c.source == "deezer")
        .map(|(i, c)| (i, c.id.unwrap_or(0)))
        .take(24)
        .collect();
    if targets.is_empty() { return; }
    let futures = targets.into_iter().map(|(index, id)| {
        let client = client.clone();
        async move { (index, deezer_track_bpm(&client, id).await) }
    });
    let results: Vec<(usize, f32)> = stream::iter(futures).buffer_unordered(6).collect().await;
    for (index, bpm) in results { if bpm > 0.0 { pool[index].bpm = bpm; } }
}

// ---- Apple iTunes Search (free, no key) ---------------------------------

fn parse_itunes_results(json: &Value) -> Vec<Candidate> {
    let mut out = Vec::new();
    let Some(arr) = json["results"].as_array() else { return out; };
    for (index, t) in arr.iter().enumerate() {
        if t["wrapperType"].as_str() != Some("track") && t["kind"].as_str() != Some("song") { continue; }
        let title = t["trackName"].as_str().unwrap_or_default().trim().to_string();
        let artist = t["artistName"].as_str().unwrap_or_default().trim().to_string();
        if title.is_empty() || artist.is_empty() { continue; }
        let cover = t["artworkUrl100"].as_str().unwrap_or_default()
            .replace("100x100bb", "600x600bb")
            .replace("100x100", "600x600");
        out.push(Candidate {
            id: None,
            artist,
            title,
            album: t["collectionName"].as_str().unwrap_or_default().to_string(),
            cover,
            duration: (t["trackTimeMillis"].as_u64().unwrap_or(0) / 1000) as u32,
            bpm: 0.0,
            genre: t["primaryGenreName"].as_str().unwrap_or_default().to_string(),
            // iTunes has no `rank`; keep chart-position popularity so it survives filter.
            rank: 900_000i64.saturating_sub(index as i64 * 20_000).max(120_000),
            source: "itunes".into(),
        });
    }
    out
}

async fn itunes_search(client: &reqwest::Client, term: &str, country: &str, limit: usize) -> Vec<Candidate> {
    let q = encode(term);
    let url = format!("{ITUNES_API}/search?term={q}&country={country}&media=music&entity=song&limit={limit}");
    match client.get(url).send().await {
        Ok(res) if res.status().is_success() => res.json::<Value>().await.map(|j| parse_itunes_results(&j)).unwrap_or_default(),
        _ => Vec::new(),
    }
}

async fn itunes_artist_tracks(client: &reqwest::Client, artist: &str, country: &str, limit: usize) -> Vec<Candidate> {
    let target = artist.trim().to_lowercase();
    itunes_search(client, artist, country, limit).await.into_iter()
        .filter(|c| {
            let name = c.artist.to_lowercase();
            name.contains(&target) || target.contains(&name)
        })
        .collect()
}

// ---- Spotify (optional, OAuth; graceful fallback) ----------------------

async fn spotify_recommendations(state: &AppState, seeds: &[String], out: &mut Vec<Candidate>) {
    if !crate::spotify::is_authenticated(state) || seeds.is_empty() { return; }
    let mut artist_ids: Vec<String> = Vec::new();
    for name in seeds.iter().take(3) {
        let q = encode(name);
        if let Ok(j) = crate::spotify::spotify_get_public(state, &format!("https://api.spotify.com/v1/search?q={q}&type=artist&limit=1")).await {
            if let Some(id) = j["artists"]["items"].as_array().and_then(|a| a.first()).and_then(|x| x["id"].as_str()) {
                artist_ids.push(id.to_string());
            }
        }
    }
    if artist_ids.is_empty() { return; }

    for id in artist_ids.iter().take(2) {
        if let Ok(j) = crate::spotify::spotify_get_public(state, &format!("https://api.spotify.com/v1/artists/{id}/related-artists")).await {
            if let Some(arr) = j["artists"].as_array() {
                for rel in arr.iter().take(3) {
                    if let Some(rid) = rel["id"].as_str() {
                        if let Ok(tj) = crate::spotify::spotify_get_public(state, &format!("https://api.spotify.com/v1/artists/{rid}/top-tracks?market=from_token")).await {
                            push_spotify_tracks(&tj, out);
                        }
                    }
                }
            }
        }
    }

    let seed = artist_ids.iter().take(5).cloned().collect::<Vec<_>>().join(",");
    if let Ok(j) = crate::spotify::spotify_get_public(state, &format!("https://api.spotify.com/v1/recommendations?seed_artists={seed}&limit=20")).await {
        push_spotify_tracks(&j, out);
    }
}

fn push_spotify_tracks(json: &Value, out: &mut Vec<Candidate>) {
    let arr = json["tracks"].as_array().or_else(|| json["items"].as_array());
    if let Some(arr) = arr {
        for t in arr {
            let title = t["name"].as_str().unwrap_or_default().trim().to_string();
            let artist = t["artists"].as_array()
                .map(|a| a.iter().filter_map(|x| x["name"].as_str()).collect::<Vec<_>>().join(", "))
                .unwrap_or_default();
            if title.is_empty() || artist.is_empty() { continue; }
            let cover = t["album"]["images"].as_array()
                .and_then(|a| a.last().or_else(|| a.first()))
                .and_then(|i| i["url"].as_str())
                .unwrap_or_default().to_string();
            out.push(Candidate {
                id: None,
                artist,
                title,
                album: t["album"]["name"].as_str().unwrap_or_default().to_string(),
                cover,
                duration: (t["duration_ms"].as_u64().unwrap_or(0) / 1000) as u32,
                bpm: 0.0,
                genre: String::new(),
                rank: t["popularity"].as_i64().unwrap_or(0) * 10_000,
                source: "spotify".into(),
            });
        }
    }
}

// ---- Filtering + weighting ---------------------------------------------

fn recently_played_keys(profile: &WaveProfile) -> HashSet<String> {
    profile.recently_played.iter().take(120).map(|p| norm_key(&p.artist, &p.title)).collect()
}

fn disliked_keys(profile: &WaveProfile) -> HashSet<String> {
    let mut s: HashSet<String> = profile.disliked_tracks.iter().map(|t| norm_key(&t.artist, &t.title)).collect();
    for a in &profile.disliked_artists { s.insert(format!("artist::{}", artist_key(a))); }
    s
}

fn is_instrumental(c: &Candidate) -> bool {
    let t = format!("{} {}", c.title, c.album).to_lowercase();
    t.contains("instrumental") || t.contains("karaoke") || t.contains("no vocals") || t.contains("без слов")
}

fn is_energetic_genre(genre: &str) -> bool {
    let g = genre.to_lowercase();
    ["hip-hop", "hip hop", "rap", "trap", "phonk", "dance", "pop", "rock", "electro", "edm", "house", "techno", "drum"]
        .iter().any(|w| g.contains(w))
}

fn is_calm_genre(genre: &str) -> bool {
    let g = genre.to_lowercase();
    ["chill", "r&b", "rnb", "acoustic", "lo-fi", "lofi", "ambient", "singer", "ballad", "soul"]
        .iter().any(|w| g.contains(w))
}

fn mood_score(c: &Candidate, mood: &str) -> f32 {
    let bpm = c.bpm;
    match mood {
        "Бодрое" => if bpm >= 118.0 { 3.0 } else if bpm >= 100.0 { 1.0 } else if is_energetic_genre(&c.genre) { 1.5 } else { 0.0 },
        "Весёлое" => if (105.0..=145.0).contains(&bpm) { 2.0 } else if bpm >= 95.0 || is_energetic_genre(&c.genre) { 0.5 } else { 0.0 },
        "Спокойное" => if bpm > 0.0 && bpm <= 105.0 { 3.0 } else if is_calm_genre(&c.genre) { 2.0 } else if bpm <= 115.0 { 0.5 } else { 0.0 },
        "Грустное" => if bpm > 0.0 && bpm <= 110.0 { 2.5 } else if is_calm_genre(&c.genre) { 1.5 } else { 0.0 },
        _ => 0.0,
    }
}

fn activity_score(c: &Candidate, activity: &str) -> f32 {
    let bpm = c.bpm;
    match activity {
        "Просыпаюсь" => if (95.0..=130.0).contains(&bpm) { 1.5 } else if is_energetic_genre(&c.genre) { 0.5 } else { 0.0 },
        "В дороге" => if (95.0..=130.0).contains(&bpm) { 1.5 } else if bpm > 0.0 { 0.3 } else { 0.0 },
        "Работаю / Учусь" => if (70.0..=110.0).contains(&bpm) || bpm == 0.0 { 1.0 } else { -0.5 },
        "Тренируюсь" => if bpm >= 118.0 { 3.0 } else if bpm >= 105.0 || is_energetic_genre(&c.genre) { 1.0 } else { 0.0 },
        "Вечеринка" => if bpm >= 118.0 { 3.0 } else if bpm >= 100.0 || is_energetic_genre(&c.genre) { 1.0 } else { 0.0 },
        "Засыпаю" => if bpm > 0.0 && bpm <= 95.0 { 3.0 } else if is_calm_genre(&c.genre) { 2.0 } else if bpm <= 105.0 { 1.0 } else { 0.0 },
        _ => 0.0,
    }
}

fn is_wordless_genre(genre: &str) -> bool {
    let g = genre.to_lowercase();
    ["phonk", "lo-fi", "lofi", "electronic", "ambient", "instrumental", "soundtrack", "chill", "downtempo", "edm", "house", "techno", "trap"]
        .iter().any(|w| g.contains(w))
}

/// "Без слов": instrumental flag or an explicitly wordless genre. Unknown genre
/// (common for Deezer) is kept — scoring still favors instrumentals.
fn passes_wordless(c: &Candidate) -> bool {
    if is_instrumental(c) { return true; }
    let g = c.genre.trim();
    g.is_empty() || is_wordless_genre(g)
}

fn passes_language(c: &Candidate, language: &str) -> bool {
    match language {
        "На русском" => cyrillic(&c.artist) || cyrillic(&c.title),
        "Иностранные" => !cyrillic(&c.artist) && !cyrillic(&c.title),
        _ => true, // Все / Без слов
    }
}

fn passes_popularity(c: &Candidate) -> bool {
    match c.source.as_str() {
        "deezer" => c.rank <= 0 || c.rank >= MIN_POPULARITY_RANK,
        _ => true,
    }
}

fn passes_mood_hard(c: &Candidate, mood: &str, activity: &str) -> bool {
    let energetic = mood == "Бодрое" || activity == "Тренируюсь" || activity == "Вечеринка";
    let calm = mood == "Спокойное" || activity == "Засыпаю" || mood == "Грустное";
    // When BPM is known, enforce the requested tempo. Unknown BPM falls back to
    // genre hints (or is kept with a score penalty) — many Deezer tracks report 0.
    if energetic && c.bpm > 0.0 && c.bpm < 118.0 && !is_energetic_genre(&c.genre) { return false; }
    if calm && c.bpm > 0.0 {
        let limit = if mood == "Грустное" { 110.0 } else { 105.0 };
        if c.bpm > limit && !is_calm_genre(&c.genre) { return false; }
    }
    true
}

// ---- Discovery helpers --------------------------------------------------

async fn gather_deezer_artists(client: &reqwest::Client, artists: &[String], related_limit: usize, out: &mut Vec<Candidate>) {
    if artists.is_empty() { return; }
    let futures = artists.iter().take(6).cloned().map(|artist: String| {
        let client = client.clone();
        async move {
            let mut local = Vec::new();
            deezer_artist_candidates(&client, &artist, &mut local, related_limit).await;
            local
        }
    });
    let sets: Vec<Vec<Candidate>> = stream::iter(futures).buffer_unordered(3).collect().await;
    for mut set in sets { out.append(&mut set); }
}

async fn gather_itunes_artists(client: &reqwest::Client, artists: &[String], country: &str, out: &mut Vec<Candidate>) {
    if artists.is_empty() { return; }
    let futures = artists.iter().take(6).cloned().map(|artist: String| {
        let client = client.clone();
        let country = country.to_string();
        async move { itunes_artist_tracks(&client, &artist, &country, 25).await }
    });
    let sets: Vec<Vec<Candidate>> = stream::iter(futures).buffer_unordered(3).collect().await;
    for mut set in sets { out.append(&mut set); }
}

async fn gather_genre_queries(client: &reqwest::Client, queries: &[&str], country: &str, out: &mut Vec<Candidate>) {
    let owned: Vec<String> = queries.iter().map(|q| q.to_string()).collect();
    let futures = owned.into_iter().map(|q| {
        let client = client.clone();
        let country = country.to_string();
        async move {
            let mut deezer = Vec::new();
            deezer_search(&client, &q, 25, &mut deezer).await;
            let mut itunes = itunes_search(&client, &q, &country, 25).await;
            deezer.append(&mut itunes);
            deezer
        }
    });
    let sets: Vec<Vec<Candidate>> = stream::iter(futures).buffer_unordered(3).collect().await;
    for mut set in sets { out.append(&mut set); }
}

/// Discover unknown artists (related to liked seeds) for the "Незнакомое" mode.
async fn gather_unknown_artists(client: &reqwest::Client, seeds: &[String], taste: &Taste, country: &str, out: &mut Vec<Candidate>) {
    let mut related_names: Vec<String> = Vec::new();
    for seed in seeds.iter().take(6) {
        let Some(id) = deezer_artist_id(client, seed).await else { continue; };
        for (_, name) in deezer_related(client, id, 20).await {
            if !taste.known_artists.contains(&artist_key(&name))
                && !related_names.iter().any(|n| artist_key(n) == artist_key(&name)) {
                related_names.push(name);
            }
        }
    }
    related_names.truncate(10);
    gather_deezer_artists(client, &related_names, 6, out).await;
    gather_itunes_artists(client, &related_names, country, out).await;
}

fn filter_and_score(
    pool: Vec<Candidate>,
    filters: &WaveFilters,
    taste: &Taste,
    profile: &WaveProfile,
    seed: Option<&WaveSeed>,
    character: &str,
    history: &HashSet<String>,
    excluded: &HashSet<String>,
) -> Vec<Candidate> {
    let disliked_artist_keys: HashSet<String> = profile.disliked_artists.iter().map(|a| artist_key(a)).collect();
    let mut seen: HashSet<String> = HashSet::new();
    let mut scored: Vec<(f32, Candidate)> = Vec::new();

    for c in pool {
        if c.title.trim().is_empty() || c.artist.trim().is_empty() { continue; }
        if !passes_popularity(&c) { continue; }
        if is_blacklisted_candidate(&c.artist, &c.title, &filters.language) { continue; }
        if !passes_language(&c, &filters.language) { continue; }
        if filters.language == "Без слов" && !passes_wordless(&c) { continue; }
        if !passes_mood_hard(&c, &filters.mood, &filters.activity) { continue; }

        let key = c.key();
        if key == "::" || excluded.contains(&key) || history.contains(&key) || seen.contains(&key) { continue; }
        if taste.skipped_tracks.contains(&key) { continue; }
        if disliked_artist_keys.contains(&artist_key(&c.artist)) { continue; }
        if let Some(s) = seed {
            if s.kind == "track" && norm_key(&s.artist, &s.title) == key { continue; }
        }
        // Do not clone user playlists in "Всё подряд"/"Незнакомое".
        if (character == "Всё подряд" || character == "Незнакомое") && taste.playlist_tracks.contains(&key) { continue; }
        if character == "Незнакомое" && (taste.known_tracks.contains(&key) || taste.known_artists.contains(&artist_key(&c.artist))) { continue; }

        let ak = artist_key(&c.artist);
        let mut score = 1.0_f32;
        score += (c.rank as f32 / 250_000.0).min(4.0);
        score += (*taste.affinity.get(&ak).unwrap_or(&0.0) as f32).clamp(-3.0, 4.0);
        if taste.liked_artists.contains(&ak) { score += 2.5; }
        if taste.liked_tracks.contains(&key) { score += 3.5; }
        if taste.completed_tracks.contains(&key) { score += 2.5; }
        if taste.playlist_tracks.contains(&key) { score += 0.8; }
        score += mood_score(&c, &filters.mood);
        score += activity_score(&c, &filters.activity);
        if filters.language == "Без слов" && is_instrumental(&c) { score += 2.0; }
        if filters.language == "На русском" && cyrillic(&c.artist) { score += 1.0; }
        if filters.language == "Иностранные" && !cyrillic(&c.artist) { score += 0.5; }
        // Explicit seed artist/ecosystem.
        if let Some(s) = seed {
            if artist_key(&s.artist) == ak { score += 4.5; }
        }
        if character == "Популярное" { score += (c.rank as f32 / 80_000.0).min(6.0); }
        if character == "Незнакомое" && !taste.known_artists.contains(&ak) { score += 2.0; }
        if c.source == "itunes" { score += 0.4; }
        if c.source == "spotify" { score += 0.2; }
        // Small jitter so repeated "Встряхнуть волну" is not identical, but
        // never enough to push low-ranked background tracks to the top.
        score += rand::random::<f32>() * 0.35;

        seen.insert(key);
        scored.push((score, c));
    }

    scored.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    scored.into_iter().map(|(_, c)| c).collect()
}

fn select_tracks(mut ranked: Vec<Candidate>, character: &str, want: usize) -> Vec<Candidate> {
    let seed_artist = None::<String>; // reserved: artist cap below is uniform
    let _ = seed_artist;
    let mut out: Vec<Candidate> = Vec::new();
    let mut artist_counts: HashMap<String, usize> = HashMap::new();
    let cap = 2usize;

    if character == "Любимое" {
        // 65% already completed/liked + 35% fresh hits from the same artists.
        let known_quota = (want * 13) / 20;
        let (known, fresh): (Vec<Candidate>, Vec<Candidate>) = ranked.drain(..).partition(|c| c.source == "history");
        let take = |items: Vec<Candidate>, quota: usize, out: &mut Vec<Candidate>, counts: &mut HashMap<String, usize>| {
            for c in items {
                if out.len() >= quota { break; }
                let ak = artist_key(&c.artist);
                let n = counts.get(&ak).copied().unwrap_or(0);
                if n >= cap { continue; }
                counts.insert(ak, n + 1);
                out.push(c);
            }
        };
        take(known, known_quota, &mut out, &mut artist_counts);
        take(fresh, want - out.len(), &mut out, &mut artist_counts);
        return out;
    }

    for c in ranked.drain(..) {
        if out.len() >= want { break; }
        let ak = artist_key(&c.artist);
        let n = artist_counts.get(&ak).copied().unwrap_or(0);
        if n >= cap { continue; }
        artist_counts.insert(ak, n + 1);
        out.push(c);
    }
    out
}

// ---- Public generation --------------------------------------------------

#[tauri::command]
pub async fn wave_generate(
    state: State<'_, AppState>,
    filters: WaveFilters,
    seed: Option<WaveSeed>,
    count: Option<usize>,
    exclude: Option<Vec<String>>,
) -> Result<Vec<Track>, String> {
    let profile = load_profile(&state);
    let filters = if filters.character.is_empty() && filters.language.is_empty() { profile.filters.clone() } else { filters };
    let want = count.unwrap_or(24).clamp(4, 60);
    let character = filters.character.clone();
    let language = filters.language.clone();
    let country = if language == "На русском" { "ru" } else { "us" };

    let client = state.http.clone();
    let taste = collect_taste(&state, &profile);
    let history = history_keys(&load_history(&state));
    let mut pool: Vec<Candidate> = Vec::new();

    // ---- Seeds / seed discovery ----------------------------------------
    let mut seed_artists: Vec<String> = Vec::new();
    if let Some(s) = &seed {
        let artist = primary_artist_name(&s.artist);
        if !artist.is_empty() { seed_artists.push(artist.clone()); }
        let seed_country = if cyrillic(&artist) { "ru" } else { country };
        if s.kind == "track" && !s.title.trim().is_empty() {
            deezer_seed_track_candidates(&client, &artist, s.title.trim(), &mut pool).await;
            pool.extend(itunes_artist_tracks(&client, &artist, seed_country, 25).await);
        } else if s.kind == "artist" && !artist.is_empty() {
            deezer_artist_candidates(&client, &artist, &mut pool, 12).await;
            pool.extend(itunes_artist_tracks(&client, &artist, seed_country, 25).await);
        }
    }

    // Language-aware favourite seeds (Russian artists only for "На русском").
    let mut liked_seeds: Vec<String> = taste.artists.iter()
        .filter(|a| match language.as_str() {
            "На русском" => cyrillic(a),
            "Иностранные" => !cyrillic(a),
            _ => true,
        })
        .cloned()
        .collect();
    if language == "На русском" && liked_seeds.is_empty() {
        // No Russian seeds in the library: use Apple's RU catalogue as seeds.
        pool.extend(itunes_search(&client, "русская музыка", "ru", 25).await);
    }
    liked_seeds.truncate(8);

    // ---- Character-specific discovery ----------------------------------
    match character.as_str() {
        "Популярное" => {
            deezer_chart(&client, &mut pool).await;
            let queries: &[&str] = if language == "На русском" {
                &["русские хиты", "популярные песни", "новинки музыка"]
            } else {
                &["top hits", "popular songs", "new music hits"]
            };
            gather_genre_queries(&client, queries, country, &mut pool).await;
            gather_deezer_artists(&client, &liked_seeds, 6, &mut pool).await;
            gather_itunes_artists(&client, &liked_seeds, country, &mut pool).await;
        }
        "Незнакомое" => {
            let seeds = if seed_artists.is_empty() { liked_seeds.clone() } else { seed_artists.clone() };
            gather_unknown_artists(&client, &seeds, &taste, country, &mut pool).await;
            deezer_chart(&client, &mut pool).await;
        }
        "Любимое" => {
            // Known completed/liked tracks enter the pool as "history" candidates.
            for t in taste.completed_refs.iter().chain(taste.liked_refs.iter()) {
                pool.push(Candidate {
                    id: None,
                    artist: t.artist.clone(),
                    title: t.title.clone(),
                    album: String::new(),
                    cover: String::new(),
                    duration: 0,
                    bpm: 0.0,
                    genre: String::new(),
                    rank: 700_000,
                    source: "history".into(),
                });
            }
            let favourite_seeds: Vec<String> = if seed_artists.is_empty() { liked_seeds.clone() } else { seed_artists.clone() };
            gather_deezer_artists(&client, &favourite_seeds, 8, &mut pool).await;
            gather_itunes_artists(&client, &favourite_seeds, country, &mut pool).await;
        }
        _ => {
            let seeds: Vec<String> = if seed_artists.is_empty() { liked_seeds.clone() } else { seed_artists.clone() };
            gather_deezer_artists(&client, &seeds, 10, &mut pool).await;
            gather_itunes_artists(&client, &seeds, country, &mut pool).await;
            deezer_chart(&client, &mut pool).await;
        }
    }

    // ---- Language / mood / activity fillers ----------------------------
    if language == "На русском" {
        gather_itunes_artists(&client, &liked_seeds, "ru", &mut pool).await;
        gather_genre_queries(&client, &["русский рэп", "русская поп-музыка", "русский рок"], "ru", &mut pool).await;
    } else if language == "Иностранные" {
        gather_itunes_artists(&client, &liked_seeds, "us", &mut pool).await;
    } else if language == "Без слов" {
        gather_genre_queries(
            &client,
            &["phonk", "lo-fi", "electronic", "ambient", "instrumental", "soundtrack"],
            "us",
            &mut pool,
        ).await;
    }

    let energetic = filters.mood == "Бодрое" || filters.activity == "Тренируюсь" || filters.activity == "Вечеринка";
    let calm = filters.mood == "Спокойное" || filters.activity == "Засыпаю" || filters.mood == "Грустное";
    if energetic {
        gather_genre_queries(&client, &["hip-hop hits", "trap", "phonk", "dance pop"], country, &mut pool).await;
    } else if calm {
        gather_genre_queries(&client, &["chill", "acoustic", "r&b", "lo-fi"], country, &mut pool).await;
    }

    if pool.len() < want * 3 {
        deezer_chart(&client, &mut pool).await;
        gather_genre_queries(&client, &["pop hits", "хиты"], country, &mut pool).await;
    }

    // ---- Real BPM for tempo-sensitive filters --------------------------
    if !filters.mood.is_empty() || !filters.activity.is_empty() {
        enrich_bpm(&client, &mut pool).await;
    }

    // ---- Filter + score + select ---------------------------------------
    let mut excluded: HashSet<String> = exclude.unwrap_or_default().into_iter().collect();
    excluded.extend(recently_played_keys(&profile));
    excluded.extend(disliked_keys(&profile));
    excluded.extend(history.iter().cloned());

    let ranked = filter_and_score(pool, &filters, &taste, &profile, seed.as_ref(), &character, &history, &excluded);
    let selected = if ranked.len() < want / 2 {
        // Last-resort popular chart (never random background junk).
        let mut fallback = Vec::new();
        deezer_chart(&client, &mut fallback).await;
        filter_and_score(fallback, &filters, &taste, &profile, seed.as_ref(), &character, &history, &excluded)
    } else {
        ranked
    };
    let picked = select_tracks(selected, &character, want);

    let tracks: Vec<Track> = picked.into_iter().map(|c| {
        let artist = sanitize_id_part(&c.artist);
        let title = sanitize_id_part(&c.title);
        Track {
            id: format!("spotify::{artist}::{title}"),
            title: c.title.clone(),
            artist: c.artist.clone(),
            album: c.album.clone(),
            cover: c.cover.clone(),
            duration: c.duration,
            playlist_item_id: None,
        }
    }).collect();

    Ok(tracks)
}

// ---- Profile mutations --------------------------------------------------

const MAX_RECENT: usize = 120;

#[tauri::command]
pub fn wave_profile(state: State<'_, AppState>) -> WaveProfile { load_profile(&state) }

#[tauri::command]
pub fn wave_reset(state: State<'_, AppState>) -> Result<(), String> {
    save_profile(&state, &WaveProfile::default())?;
    save_history(&state, &WaveHistory::default());
    Ok(())
}

#[tauri::command]
pub fn wave_set_filters(state: State<'_, AppState>, filters: WaveFilters) -> Result<(), String> {
    let mut p = load_profile(&state);
    p.filters = filters;
    save_profile(&state, &p)
}

#[tauri::command]
pub fn wave_record(state: State<'_, AppState>, artist: String, title: String, kind: String, track_id: Option<String>) -> Result<(), String> {
    let artist = artist.trim().to_string();
    let title = title.trim().to_string();
    if artist.is_empty() || title.is_empty() { return Ok(()); }
    let akey = artist_key(&artist);
    let tkey = norm_key(&artist, &title);

    // Anti-repeat memory: played / skipped / disliked tracks never come back soon.
    if matches!(kind.as_str(), "play" | "skip" | "dislike") {
        push_history(&state, &artist, &title);
    }

    let mut p = load_profile(&state);
    match kind.as_str() {
        "like" => {
            if !p.liked_artists.iter().any(|a| artist_key(a) == akey) { p.liked_artists.push(artist.clone()); }
            if !p.liked_tracks.iter().any(|t| norm_key(&t.artist, &t.title) == tkey) {
                p.liked_tracks.push(WaveTrackRef { artist: artist.clone(), title: title.clone() });
            }
            p.disliked_tracks.retain(|t| norm_key(&t.artist, &t.title) != tkey);
            p.disliked_artists.retain(|a| artist_key(a) != akey);
            *p.artist_weights.entry(akey).or_insert(0.0) += 1.0;
        }
        "dislike" => {
            if !p.disliked_artists.iter().any(|a| artist_key(a) == akey) { p.disliked_artists.push(artist.clone()); }
            if !p.disliked_tracks.iter().any(|t| norm_key(&t.artist, &t.title) == tkey) {
                p.disliked_tracks.push(WaveTrackRef { artist: artist.clone(), title: title.clone() });
            }
            p.liked_tracks.retain(|t| norm_key(&t.artist, &t.title) != tkey);
            *p.artist_weights.entry(akey).or_insert(0.0) -= 1.0;
        }
        "skip" => { *p.artist_weights.entry(akey).or_insert(0.0) -= 0.25; }
        _ => {
            p.recently_played.retain(|x| norm_key(&x.artist, &x.title) != tkey);
            p.recently_played.insert(0, WavePlayed { artist, title, at: crate::state::now_unix() });
            p.recently_played.truncate(MAX_RECENT);
        }
    }
    let _ = track_id;
    save_profile(&state, &p)
}
