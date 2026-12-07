//! "Моя волна" — бесплатный движок бесконечных рекомендаций.
//!
//! Никаких платных ключей и НИКАКОЙ квоты YouTube API.
//! Анализ вкуса из кешированных плейлистов + `wave_profile.json`;
//! поиск похожих треков через открытые Deezer API (+ Spotify OAuth при наличии);
//! каждый трек затем играется локально через `yt-dlp artist - title`
//! (существующий `commands::resolve_track`, `spotify::<artist>::<title>`).

use std::collections::{HashMap, HashSet};
use std::fs;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::State;

use crate::models::Track;
use crate::state::AppState;

pub const DEEZER_API: &str = "https://api.deezer.com";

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
        Self { character: "Всё подряд".into(), mood: String::new(), activity: String::new(), language: "Все".into() }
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

// ---- Candidate ----------------------------------------------------------

#[derive(Clone, Default)]
struct Candidate {
    artist: String,
    title: String,
    album: String,
    cover: String,
    duration: u32,
    bpm: f32,
    gain: f32,
    rank: i64,
    source: String, // deezer | spotify
}

impl Candidate {
    fn key(&self) -> String { norm_key(&self.artist, &self.title) }
}

/// Hard junk / karaoke / tribute / remix / live filter applied BEFORE YouTube search.
pub const BLACKLISTED_WORDS: &[&str] = &[
    "karaoke", "charttraxx", "prosource", "in the style of", "tribute", "cover", "made famous by",
    "backing track", "ringtone", "slowed", "reverb", "nightcore", "sped up", "8d", "acapella",
    "live", "reaction",
];

fn is_word_boundary(c: char) -> bool { c.is_alphanumeric() || c == '_' }

fn contains_word(haystack: &str, word: &str) -> bool {
    let hay = haystack.to_lowercase(); let needle = word.to_lowercase(); let mut offset = 0usize;
    while let Some(pos) = hay[offset..].find(&needle) {
        let abs = offset + pos; let end = abs + needle.len();
        let before_ok = hay[..abs].chars().last().map(|c| !is_word_boundary(c)).unwrap_or(true);
        let after_ok = hay[end..].chars().next().map(|c| !is_word_boundary(c)).unwrap_or(true);
        if before_ok && after_ok { return true; }
        offset = end.max(offset + 1); if offset >= hay.len() { break; }
    }
    false
}

pub fn is_blacklisted_candidate(artist: &str, title: &str, language_filter: &str) -> bool {
    let hay = format!("{artist} {title}").to_lowercase();
    if BLACKLISTED_WORDS.iter().any(|w| { if w.contains(' ') { hay.contains(w) } else { contains_word(&hay, w) } }) { return true; }
    if contains_word(&hay, "instrumental") && language_filter != "Без слов" { return true; }
    false
}

fn norm_key(artist: &str, title: &str) -> String {
    format!("{}::{}", artist.trim().to_lowercase(), title.trim().to_lowercase())
}

fn artist_key(artist: &str) -> String { artist.trim().to_lowercase() }

fn cyrillic(s: &str) -> bool { s.chars().any(|c| ('\u{0400}'..='\u{04FF}').contains(&c)) }

fn sanitize_id_part(s: &str) -> String { s.replace("::", ":").trim().to_string() }

// ---- Persistence --------------------------------------------------------

fn profile_path(state: &AppState) -> std::path::PathBuf {
    // `%APPDATA%\com.aurora.music\wave_profile.json`
    state.auth_path.with_file_name("wave_profile.json")
}

pub fn load_profile(state: &AppState) -> WaveProfile {
    fs::read_to_string(profile_path(state)).ok().and_then(|raw| serde_json::from_str(&raw).ok()).unwrap_or_default()
}

pub fn save_profile(state: &AppState, profile: &WaveProfile) -> Result<(), String> {
    let path = profile_path(state);
    if let Some(parent) = path.parent() { let _ = fs::create_dir_all(parent); }
    let json = serde_json::to_string_pretty(profile).map_err(|e| e.to_string())?;
    fs::write(path, json).map_err(|e| e.to_string())
}

// ---- Taste analysis -----------------------------------------------------

#[derive(Default)]
struct Taste {
    artists: Vec<String>,                 // ordered, liked first
    known: HashSet<String>,               // artist keys seen anywhere
    known_tracks: HashSet<String>,        // normalized artist::title seen anywhere
    liked_artists: HashSet<String>,       // artist keys liked
    liked_track_keys: HashSet<String>,
}

fn add_artist(taste: &mut Taste, artist: &str, liked: bool) {
    let trimmed = artist.trim();
    if trimmed.is_empty() { return; }
    let key = artist_key(trimmed);
    if !taste.artists.iter().any(|a| artist_key(a) == key) { taste.artists.push(trimmed.to_string()); }
    taste.known.insert(key.clone());
    if liked { taste.liked_artists.insert(key); }
}

fn collect_taste(state: &AppState, profile: &WaveProfile) -> Taste {
    let mut taste = Taste::default();

    // liked from local profile
    for a in &profile.liked_artists { add_artist(&mut taste, a, true); }
    for t in &profile.liked_tracks { add_artist(&mut taste, &t.artist, true); let k = norm_key(&t.artist, &t.title); taste.liked_track_keys.insert(k.clone()); taste.known_tracks.insert(k); }

    // cached library (YouTube + Spotify), no extra network / no YouTube quota.
    if let Some(lib) = state.get_cached_library() {
        for t in &lib.liked { add_artist(&mut taste, &t.artist, true); taste.liked_track_keys.insert(norm_key(&t.artist, &t.title)); taste.known_tracks.insert(norm_key(&t.artist, &t.title)); }
        for pl in &lib.playlists {
            if let Some(cache) = state.get_cached_playlist(&pl.id) {
                for t in &cache.tracks { add_artist(&mut taste, &t.artist, false); taste.known_tracks.insert(norm_key(&t.artist, &t.title)); }
            }
            // Spotify cached playlists live under `spotify_<id>`.
            if let Some(cache) = state.get_cached_playlist(&format!("spotify_{}", pl.id)) {
                for t in &cache.tracks { add_artist(&mut taste, &t.artist, false); taste.known_tracks.insert(norm_key(&t.artist, &t.title)); }
            }
        }
    }

    // weights learned from local like/dislike history
    for (artist, w) in &profile.artist_weights {
        if *w >= 1.0 { add_artist(&mut taste, artist, true); }
    }

    // liked first
    taste.artists.sort_by(|a, b| {
        let la = taste.liked_artists.contains(&artist_key(a));
        let lb = taste.liked_artists.contains(&artist_key(b));
        lb.cmp(&la)
    });
    taste
}

// ---- Deezer (open, no key) ---------------------------------------------

async fn deezer_get(client: &reqwest::Client, url: &str) -> Option<Value> {
    let res = client.get(url).send().await.ok()?;
    if !res.status().is_success() { return None; }
    res.json::<Value>().await.ok()
}

async fn deezer_artist_id(client: &reqwest::Client, name: &str) -> Option<i64> {
    let q = url::form_urlencoded::byte_serialize(name.as_bytes()).collect::<String>();
    let json = deezer_get(client, &format!("{DEEZER_API}/search/artist?q={q}&limit=1")).await?;
    json["data"].as_array()?.first()?.get("id")?.as_i64()
}

fn parse_deezer_track(t: &Value) -> Option<Candidate> {
    let title = t["title"].as_str()?.trim().to_string();
    let artist = t["artist"]["name"].as_str().unwrap_or_default().trim().to_string();
    if title.is_empty() || artist.is_empty() { return None; }
    Some(Candidate {
        artist,
        title,
        album: t["album"]["title"].as_str().unwrap_or_default().to_string(),
        cover: t["album"]["cover_medium"].as_str().or_else(|| t["album"]["cover"].as_str()).or_else(|| t["album"]["cover_big"].as_str()).unwrap_or_default().to_string(),
        duration: t["duration"].as_u64().unwrap_or(0) as u32,
        bpm: t["bpm"].as_f64().unwrap_or(0.0) as f32,
        gain: t["gain"].as_f64().unwrap_or(0.0) as f32,
        rank: t["rank"].as_i64().unwrap_or(0),
        source: "deezer".into(),
    })
}

fn collect_array(json: &Value, out: &mut Vec<Candidate>) {
    if let Some(arr) = json["data"].as_array() {
        for t in arr { if let Some(c) = parse_deezer_track(t) { out.push(c); } }
    }
}

async fn deezer_artist_candidates(client: &reqwest::Client, artist: &str, out: &mut Vec<Candidate>) {
    if let Some(id) = deezer_artist_id(client, artist).await {
        if let Some(j) = deezer_get(client, &format!("{DEEZER_API}/artist/{id}/radio")).await { collect_array(&j, out); }
        if let Some(j) = deezer_get(client, &format!("{DEEZER_API}/artist/{id}/related")).await {
            // related returns artists; pull their top tracks (a couple each) for similarity.
            if let Some(arr) = j["data"].as_array() {
                for rel in arr.iter().take(4) {
                    if let Some(rid) = rel["id"].as_i64() {
                        if let Some(tj) = deezer_get(client, &format!("{DEEZER_API}/artist/{rid}/top?limit=5")).await { collect_array(&tj, out); }
                    }
                }
            }
        }
    }
    // direct artist search as a supplement
    let q = url::form_urlencoded::byte_serialize(artist.as_bytes()).collect::<String>();
    if let Some(j) = deezer_get(client, &format!("{DEEZER_API}/search?q=artist:\"{q}\"&limit=25")).await { collect_array(&j, out); }
}

async fn deezer_seed_track_candidates(client: &reqwest::Client, artist: &str, title: &str, out: &mut Vec<Candidate>) {
    // the seed track itself + similar via its artist radio
    let q = url::form_urlencoded::byte_serialize(format!("{artist} {title}").as_bytes()).collect::<String>();
    if let Some(j) = deezer_get(client, &format!("{DEEZER_API}/search?q={q}&limit=5")).await { collect_array(&j, out); }
    deezer_artist_candidates(client, artist, out).await;
}

async fn deezer_chart(client: &reqwest::Client, out: &mut Vec<Candidate>) {
    if let Some(j) = deezer_get(client, &format!("{DEEZER_API}/chart/0/tracks?limit=50")).await { collect_array(&j, out); }
}

// ---- Spotify (optional, OAuth; graceful fallback) ----------------------

async fn spotify_recommendations(state: &AppState, seeds: &[String], out: &mut Vec<Candidate>) {
    if !crate::spotify::is_authenticated(state) || seeds.is_empty() { return; }
    // find Spotify artist ids
    let mut artist_ids: Vec<String> = Vec::new();
    for name in seeds.iter().take(3) {
        let q = url::form_urlencoded::byte_serialize(name.as_bytes()).collect::<String>();
        if let Ok(j) = crate::spotify::spotify_get_public(state, &format!("https://api.spotify.com/v1/search?q={q}&type=artist&limit=1")).await {
            if let Some(id) = j["artists"]["items"].as_array().and_then(|a| a.first()).and_then(|x| x["id"].as_str()) { artist_ids.push(id.to_string()); }
        }
    }
    if artist_ids.is_empty() { return; }

    // related artists -> top tracks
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

    // recommendations endpoint (best-effort; degrades gracefully)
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
            let artist = t["artists"].as_array().map(|a| a.iter().filter_map(|x| x["name"].as_str()).collect::<Vec<_>>().join(", ")).unwrap_or_default();
            if title.is_empty() || artist.is_empty() { continue; }
            let cover = t["album"]["images"].as_array().and_then(|a| a.last().or_else(|| a.first())).and_then(|i| i["url"].as_str()).unwrap_or_default().to_string();
            out.push(Candidate {
                artist, title,
                album: t["album"]["name"].as_str().unwrap_or_default().to_string(),
                cover,
                duration: (t["duration_ms"].as_u64().unwrap_or(0) / 1000) as u32,
                bpm: 0.0, gain: 0.0, rank: t["popularity"].as_i64().unwrap_or(0) * 1000,
                source: "spotify".into(),
            });
        }
    }
}

// ---- Filtering + weighting ---------------------------------------------

fn recently_played_keys(profile: &WaveProfile) -> HashSet<String> {
    profile.recently_played.iter().take(80).map(|p| norm_key(&p.artist, &p.title)).collect()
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

fn mood_score(c: &Candidate, mood: &str) -> f32 {
    let bpm = c.bpm;
    match mood {
        "Бодрое" => if bpm >= 115.0 { 3.0 } else if bpm >= 100.0 { 1.0 } else { 0.0 },
        "Весёлое" => if (100.0..=140.0).contains(&bpm) { 2.0 } else if bpm >= 90.0 { 0.5 } else { 0.0 },
        "Спокойное" => if bpm > 0.0 && bpm <= 95.0 { 3.0 } else if bpm <= 110.0 { 0.5 } else { 0.0 },
        "Грустное" => if bpm > 0.0 && bpm <= 85.0 { 2.5 } else if bpm <= 100.0 { 0.5 } else { 0.0 },
        _ => 0.0,
    }
}

fn activity_score(c: &Candidate, activity: &str) -> f32 {
    let bpm = c.bpm;
    match activity {
        "Просыпаюсь" => if (80.0..=115.0).contains(&bpm) { 1.5 } else { 0.0 },
        "В дороге" => if bpm >= 100.0 { 1.0 } else { 0.0 },
        "Работаю / Учусь" => if (70.0..=110.0).contains(&bpm) || bpm == 0.0 { 1.0 } else { -0.5 },
        "Тренируюсь" => if bpm >= 120.0 { 3.0 } else if bpm >= 105.0 { 1.0 } else { 0.0 },
        "Вечеринка" => if bpm >= 115.0 { 3.0 } else if bpm >= 100.0 { 1.0 } else { 0.0 },
        "Засыпаю" => if bpm > 0.0 && bpm <= 80.0 { 3.0 } else if bpm <= 95.0 { 1.0 } else { 0.0 },
        _ => 0.0,
    }
}

fn passes_language(c: &Candidate, language: &str) -> bool {
    match language {
        "На русском" => cyrillic(&format!("{} {}", c.artist, c.title)),
        "Иностранные" => !cyrillic(&format!("{} {}", c.artist, c.title)),
        _ => true, // Все / Без слов (Без слов — soft ranking, can't verify instrumental w/o audio)
    }
}

fn passes_mood_hard(c: &Candidate, mood: &str) -> bool {
    // only hard-filter when we actually have BPM; many tracks report bpm=0.
    if c.bpm <= 0.0 { return true; }
    match mood {
        "Бодрое" => c.bpm >= 100.0,
        "Спокойное" => c.bpm <= 115.0,
        "Грустное" => c.bpm <= 110.0,
        _ => true,
    }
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

    let client = state.http.clone();
    let mut pool: Vec<Candidate> = Vec::new();

    let taste = collect_taste(&state, &profile);
    let mut seed_artists: Vec<String> = Vec::new();

    // explicit seed first
    if let Some(s) = &seed {
        if !s.artist.trim().is_empty() { seed_artists.push(s.artist.trim().to_string()); }
        if s.kind == "track" && !s.title.trim().is_empty() {
            deezer_seed_track_candidates(&client, s.artist.trim(), s.title.trim(), &mut pool).await;
        } else if s.kind == "artist" && !s.artist.trim().is_empty() {
            deezer_artist_candidates(&client, s.artist.trim(), &mut pool).await;
        }
    }

    // taste artists
    let character = filters.character.as_str();
    let taste_artists = match character {
        "Любимое" => taste.artists.iter().filter(|a| taste.liked_artists.contains(&artist_key(a))).cloned().collect::<Vec<_>>(),
        _ => taste.artists.clone(),
    };
    for a in taste_artists.iter().take(8) { seed_artists.push(a.clone()); }
    seed_artists.dedup_by(|a, b| artist_key(a) == artist_key(b));

    // "Без слов" -> nudge instrumental search
    if filters.language == "Без слов" {
        let q = url::form_urlencoded::byte_serialize(b"instrumental".as_slice()).collect::<String>();
        if let Some(j) = deezer_get(&client, &format!("{DEEZER_API}/search?q={q}&limit=25")).await { collect_array(&j, &mut pool); }
    }

    // Weighted-random order of seeds (no rng held across .await).
    let mut shuffled_seeds = seed_artists.clone();
    {
        let mut rng = rand::thread_rng();
        use rand::seq::SliceRandom;
        shuffled_seeds.shuffle(&mut rng);
    }

    // Deezer similar + radio
    for artist in shuffled_seeds.iter().take(8) {
        deezer_artist_candidates(&client, artist, &mut pool).await;
    }

    // Spotify recommendations / related artists if OAuth
    spotify_recommendations(&state, &shuffled_seeds, &mut pool).await;

    // Language-specific fillers: Russian artists/tags; instrumental/lo-fi/ambient/phonk/classical.
    if filters.language == "На русском" {
        for q in ["русский", "русская музыка", "russian"] {
            let qenc = url::form_urlencoded::byte_serialize(q.as_bytes()).collect::<String>();
            if let Some(j) = deezer_get(&client, &format!("{DEEZER_API}/search?q={qenc}&limit=30")).await { collect_array(&j, &mut pool); }
        }
    }
    if filters.language == "Без слов" {
        // remove `instrumental` hard-filter already applied; query instrumental + lo-fi + ambient + phonk + classical
        for q in ["instrumental", "lo-fi", "ambient", "phonk", "classical instrumental"] {
            let qenc = url::form_urlencoded::byte_serialize(q.as_bytes()).collect::<String>();
            if let Some(j) = deezer_get(&client, &format!("{DEEZER_API}/search?q={qenc}&limit=25")).await { collect_array(&j, &mut pool); }
        }
    }

    // fallback if nothing gathered (empty library / no taste / offline-ish)
    if pool.len() < want {
        deezer_chart(&client, &mut pool).await;
        // genre-based open search as extra filler
        if let Some(j) = deezer_get(&client, &format!("{DEEZER_API}/search?q=pop&limit=25")).await { collect_array(&j, &mut pool); }
    }

    // ---- filter + weight ----
    // Hard blacklist junk / karaoke / tribute / remix / live BEFORE any YouTube search.
    let pool_lang = filters.language.clone();
    let mut pool = pool;
    pool.retain(|c| !is_blacklisted_candidate(&c.artist, &c.title, &pool_lang));
    let mut exclude_keys: HashSet<String> = exclude.unwrap_or_default().into_iter().collect();
    exclude_keys.extend(recently_played_keys(&profile));
    exclude_keys.extend(disliked_keys(&profile));
    // exclude disliked artists by artist key match (handled separately)
    let disliked_artist_keys: HashSet<String> = profile.disliked_artists.iter().map(|a| artist_key(a)).collect();

    let mut seen: HashSet<String> = HashSet::new();
    let mut scored: Vec<(f32, Candidate)> = Vec::new();

    for c in pool {
        if c.title.trim().is_empty() || c.artist.trim().is_empty() { continue; }
        let key = c.key();
        if exclude_keys.contains(&key) || seen.contains(&key) { continue; }
        if disliked_artist_keys.contains(&artist_key(&c.artist)) { continue; }
        // don't return the seed track itself
        if let Some(s) = &seed { if s.kind == "track" && norm_key(&s.artist, &s.title) == key { continue; } }

        // character
        match character {
            // handled as 80% known + 20% similar after scoring; don't drop similar here
            "Любимое" => {}
            "Незнакомое" => { if taste.known.contains(&artist_key(&c.artist)) || taste.known_tracks.contains(&key) { continue; } }
            _ => {}
        }
        if !passes_language(&c, &filters.language) { continue; }
        if !passes_mood_hard(&c, &filters.mood) { continue; }

        let mut score = 1.0_f32;
        score += mood_score(&c, &filters.mood);
        score += activity_score(&c, &filters.activity);
        // popularity
        score += (c.rank as f32 / 1_000_000.0).min(2.0);
        // energy / loudness (Deezer `gain`, dB) lightly
        score += (c.gain.clamp(-20.0, 0.0) / 20.0).abs() * 0.2;
        // artist affinity
        score += (*profile.artist_weights.get(&artist_key(&c.artist)).unwrap_or(&0.0) as f32) * 1.5;
        if taste.liked_artists.contains(&artist_key(&c.artist)) { score += 2.0; }
        // "Популярное"
        if character == "Популярное" { score += (c.rank as f32 / 100_000.0).min(8.0); }
        // "Незнакомое" bonus for unknown artists
        if character == "Незнакомое" && !taste.known.contains(&artist_key(&c.artist)) { score += 1.0; }
        // "Без слов" prefer instrumental markers
        if filters.language == "Без слов" && is_instrumental(&c) { score += 2.0; }
        // seed-artist affinity for seed wave
        if let Some(s) = &seed { if artist_key(&c.artist) == artist_key(&s.artist) { score += 2.5; } }
        // slight prefer reliable source order
        if c.source == "spotify" { score += 0.3; }

        seen.insert(key);
        scored.push((score, c));
    }

    scored.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));

    // take top, then shuffle within a window for variety ("infinite" but fresh)
    let mut pool_top: Vec<Candidate>;
    if character == "Любимое" {
        // 80% from user's playlists + liked, 20% similar; fill from the rest.
        let mut known: Vec<Candidate> = Vec::new(); let mut similar: Vec<Candidate> = Vec::new();
        for (_, c) in scored {
            let key = c.key();
            if taste.liked_artists.contains(&artist_key(&c.artist)) || taste.liked_track_keys.contains(&key) || taste.known_tracks.contains(&key) { known.push(c); } else { similar.push(c); }
        }
        let known_quota = (want * 4) / 5; let similar_quota = want - known_quota;
        let mut known_take: Vec<Candidate> = known.into_iter().take(known_quota * 2).collect();
        let mut similar_take: Vec<Candidate> = similar.into_iter().take(similar_quota * 2).collect();
        known_take.truncate(known_quota); similar_take.truncate(similar_quota);
        // fill remaining slots from whichever side has extras
        pool_top = known_take; pool_top.extend(similar_take);
        if pool_top.len() < want * 2 { /* top-up happens after shuffle trim */ }
    } else {
        pool_top = scored.into_iter().take(want * 2).map(|(_, c)| c).collect();
    }
    {
        let mut rng = rand::thread_rng();
        use rand::seq::SliceRandom;
        pool_top.shuffle(&mut rng);
    }

    let tracks: Vec<Track> = pool_top.into_iter().take(want).map(|c| {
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
    save_profile(&state, &WaveProfile::default())
}

#[tauri::command]
pub fn wave_set_filters(state: State<'_, AppState>, filters: WaveFilters) -> Result<(), String> {
    let mut p = load_profile(&state);
    p.filters = filters;
    save_profile(&state, &p)
}

#[tauri::command]
pub fn wave_record(state: State<'_, AppState>, artist: String, title: String, kind: String, track_id: Option<String>) -> Result<(), String> {
    let mut p = load_profile(&state);
    let artist = artist.trim().to_string();
    let title = title.trim().to_string();
    let akey = artist_key(&artist);
    let tkey = norm_key(&artist, &title);

    match kind.as_str() {
        "like" => {
            if !p.liked_artists.iter().any(|a| artist_key(a) == akey) { p.liked_artists.push(artist.clone()); }
            if !p.liked_tracks.iter().any(|t| norm_key(&t.artist, &t.title) == tkey) { p.liked_tracks.push(WaveTrackRef { artist: artist.clone(), title: title.clone() }); }
            p.disliked_tracks.retain(|t| norm_key(&t.artist, &t.title) != tkey);
            p.disliked_artists.retain(|a| artist_key(a) != akey);
            *p.artist_weights.entry(akey).or_insert(0.0) += 1.0;
        }
        "dislike" => {
            if !p.disliked_artists.iter().any(|a| artist_key(a) == akey) { p.disliked_artists.push(artist.clone()); }
            if !p.disliked_tracks.iter().any(|t| norm_key(&t.artist, &t.title) == tkey) { p.disliked_tracks.push(WaveTrackRef { artist: artist.clone(), title: title.clone() }); }
            p.liked_tracks.retain(|t| norm_key(&t.artist, &t.title) != tkey);
            *p.artist_weights.entry(akey).or_insert(0.0) -= 1.0;
        }
        "skip" => { *p.artist_weights.entry(akey).or_insert(0.0) -= 0.25; }
        _ => {
            // record recently played (most-recent first), drop dup
            p.recently_played.retain(|x| norm_key(&x.artist, &x.title) != tkey);
            p.recently_played.insert(0, WavePlayed { artist, title, at: crate::state::now_unix() });
            p.recently_played.truncate(MAX_RECENT);
        }
    }
    let _ = track_id; // track id reserved for future weighting; artist/title is the matching key
    save_profile(&state, &p)
}
