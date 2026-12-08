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
use std::time::Duration;

use futures_util::stream::{self, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::State;

use crate::models::Track;
use crate::state::AppState;

pub const DEEZER_API: &str = "https://api.deezer.com";
pub const ITUNES_API: &str = "https://itunes.apple.com";
/// Bump whenever source filtering / scoring changes; stale `wave_cache.json` rebuilds.
const WAVE_CACHE_VERSION: u32 = 4;
const WAVE_CACHE_TTL_SECS: i64 = 600;
/// Hard per-request timeout: «Моя волна» must never spin forever on a slow API.
const WAVE_NET_TIMEOUT: Duration = Duration::from_secs(4);
const MAX_WAVE_HISTORY: usize = 300;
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

// ---- Disk cache: version + filter key, music-only output ------------------

#[derive(Serialize, Deserialize, Default)]
struct WaveCacheFile {
    version: u32,
    entries: HashMap<String, WaveCacheEntry>,
}

#[derive(Serialize, Deserialize, Default, Clone)]
struct WaveCacheEntry {
    key: String,
    saved_at: i64,
    tracks: Vec<Track>,
}

fn wave_cache_path(state: &AppState) -> std::path::PathBuf {
    state.auth_path.with_file_name("wave_cache.json")
}

fn read_wave_cache(state: &AppState) -> WaveCacheFile {
    let mut cache: WaveCacheFile = fs::read_to_string(wave_cache_path(state))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default();
    if cache.version != WAVE_CACHE_VERSION { return WaveCacheFile { version: WAVE_CACHE_VERSION, entries: HashMap::new() }; }
    cache.entries.retain(|_, e| !e.tracks.is_empty());
    cache
}

fn write_wave_cache(state: &AppState, cache: &WaveCacheFile) {
    let path = wave_cache_path(state);
    if let Some(parent) = path.parent() { let _ = fs::create_dir_all(parent); }
    if let Ok(json) = serde_json::to_string(cache) { let _ = fs::write(path, json); }
}

fn wave_cache_key(filters: &WaveFilters, seed: Option<&WaveSeed>) -> String {
    let filters_json = serde_json::to_string(filters).unwrap_or_default();
    let seed_json = serde_json::to_string(&seed).unwrap_or_default();
    format!("v{WAVE_CACHE_VERSION}::music-only::{filters_json}::{seed_json}")
}

fn cached_wave_tracks(mut tracks: Vec<Track>, language_filter: &str, excluded: &HashSet<String>) -> Vec<Track> {
    tracks.retain(|t| {
        if t.artist.trim().is_empty() || t.title.trim().is_empty() { return false; }
        if !music_duration_ok(t.duration) { return false; }
        if !wave_text_ok(&t.artist, &t.title) { return false; }
        if is_blacklisted_candidate(&t.artist, &t.title, language_filter) { return false; }
        let key = norm_key(&t.artist, &t.title);
        let id = t.id.trim();
        !excluded.contains(&key) && (id.is_empty() || !excluded.contains(id))
    });
    tracks
}

fn save_wave_cache(state: &AppState, key: String, tracks: Vec<Track>, language_filter: &str) {
    let mut cache = read_wave_cache(state);
    cache.version = WAVE_CACHE_VERSION;
    let cleaned = cached_wave_tracks(tracks, language_filter, &HashSet::new());
    cache.entries.insert(key.clone(), WaveCacheEntry { key, saved_at: crate::state::now_unix(), tracks: cleaned });
    // Keep a small filter-keyed cache; stale/invalid entries never survive.
    if cache.entries.len() > 32 {
        let mut entries: Vec<_> = cache.entries.into_iter().collect();
        entries.sort_by(|a, b| b.1.saved_at.cmp(&a.1.saved_at));
        entries.truncate(32);
        cache.entries = entries.into_iter().collect();
    }
    write_wave_cache(state, &cache);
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
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string(history) {
        let _ = fs::write(path, json);
    }
}

/// Reset a stale `wave_cache.json` once per process. Current «Моя волна» reads
/// source caches only after music verification; old caches built from `LL` must
/// not keep injecting ordinary YouTube videos after upgrading.
pub fn reset_stale_wave_cache_once(state: &AppState) {
    static WAVE_CACHE_RESET: std::sync::OnceLock<()> = std::sync::OnceLock::new();
    if WAVE_CACHE_RESET.set(()).is_err() { return; }
    let path = state.auth_path.with_file_name("wave_cache.json");
    if path.exists() { let _ = fs::remove_file(path); }
}

fn push_history(state: &AppState, artist: &str, title: &str) {
    let artist = artist.trim();
    let title = title.trim();
    if artist.is_empty() || title.is_empty() {
        return;
    }
    let key = norm_key(artist, title);
    let mut history = load_history(state);
    history
        .tracks
        .retain(|t| norm_key(&t.artist, &t.title) != key);
    history.tracks.insert(
        0,
        WaveTrackRef {
            artist: artist.to_string(),
            title: title.to_string(),
        },
    );
    history.tracks.truncate(MAX_WAVE_HISTORY);
    save_history(state, &history);
}

fn history_keys(history: &WaveHistory) -> HashSet<String> {
    history
        .tracks
        .iter()
        .map(|t| norm_key(&t.artist, &t.title))
        .collect()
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
    /// Deezer `gain` (loudness metadata) when `/track/{id}` is available.
    gain: f32,
    genre: String,
    rank: i64,
    source: String, // deezer | itunes | spotify | history
    kind: String,   // default mix bucket: favorite | related | known | mixed
}

impl Candidate {
    fn key(&self) -> String {
        norm_key(&self.artist, &self.title)
    }
}

/// Hard junk / karaoke / tribute / slowed / live filter applied BEFORE YouTube search.
pub const BLACKLISTED_WORDS: &[&str] = &[
    "karaoke",
    "кавер",
    // Video-clip / live / lyric / loop junk: official audio only.
    "official video",
    "official music video",
    "music video",
    "musicvideo",
    "video clip",
    "videoclip",
    "mv",
    "клип",
    "видеоклип",
    "concert",
    "концерт",
    "lyric",
    "lyrics",
    "текст",
    "snippet",
    "1 hour",
    "1hour",
    "1-hour",
    "one hour",
    "charttraxx",
    "prosource",
    "in the style of",
    "tribute",
    "cover",
    "made famous by",
    "backing track",
    "ringtone",
    "slowed",
    "reverb",
    "nightcore",
    "sped up",
    "speed up",
    "8d",
    "acapella",
    "live",
    "reaction",
    "remix",
    "mashup",
    // Non-music videos: vlogs / bloggers / challenges / Shorts / podcasts / streams / films...
    "vlog",
    "challenge",
    "prank",
    "interview",
    "podcast",
    "stream",
    "review",
    "episode",
    "series",
    "show",
    "film",
    "movie",
    "trailer",
    "shorts",
    "documentary",
    "влог",
    "челлендж",
    "пранк",
    "интервью",
    "подкаст",
    "стрим",
    "реакция",
    "обзор",
    "выпуск",
    "серия",
    "шоу",
    "фильм",
    "трейлер",
    "документальный",
    "документальн",
    "лекция",
    "блогер",
    "блогерский",
    "разбор",
    "караоке",
    // Lessons / tutorials / streams / vlogs / non-music videos, RU + EN.
    "урок",
    "уроки",
    "lesson",
    "lessons",
    "tutorial",
    "туториал",
    "марафон",
    "прохождение",
    "гайд",
    "guide",
    "walkthrough",
    "playthrough",
    "gameplay",
    "геймплей",
    "обучение",
    "stream",
    "стрим",
    "vlog",
    "влог",
    "podcast",
    "подкаст",
    "trailer",
    "трейлер",
    "shorts",
];

fn is_word_boundary(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

fn contains_word(haystack: &str, word: &str) -> bool {
    let hay = haystack.to_lowercase();
    let needle = word.to_lowercase();
    let mut offset = 0usize;
    while let Some(pos) = hay[offset..].find(&needle) {
        let abs = offset + pos;
        let end = abs + needle.len();
        let before_ok = hay[..abs]
            .chars()
            .last()
            .map(|c| !is_word_boundary(c))
            .unwrap_or(true);
        let after_ok = hay[end..]
            .chars()
            .next()
            .map(|c| !is_word_boundary(c))
            .unwrap_or(true);
        if before_ok && after_ok {
            return true;
        }
        offset = end.max(offset + 1);
        if offset >= hay.len() {
            break;
        }
    }
    false
}

pub fn is_blacklisted_candidate(artist: &str, title: &str, language_filter: &str) -> bool {
    let hay = format!("{artist} {title}").to_lowercase();
    if BLACKLISTED_WORDS.iter().any(|w| {
        if w.contains(' ') {
            hay.contains(w)
        } else {
            contains_word(&hay, w)
        }
    }) {
        return true;
    }
    if contains_word(&hay, "instrumental") && language_filter != "Без слов" {
        return true;
    }
    false
}

fn strip_title_junk(title: &str) -> String {
    crate::ytdlp::clean_track_title(title).trim().to_lowercase()
}

/// Главный исполнитель для ключа/дедупликации (фиты не создают дубли).
fn primary_artist_name(artist: &str) -> String {
    let mut a = artist.trim().to_string();
    for sep in [
        ",", "&", " feat.", " ft.", " Feat.", " Ft.", " / ", " x ", " X ", ";", "×",
    ] {
        if let Some(pos) = a.find(sep) {
            a.truncate(pos);
        }
    }
    a.replace(" - topic", "")
        .replace(" vevo", "")
        .trim()
        .to_string()
}

fn norm_key(artist: &str, title: &str) -> String {
    format!(
        "{}::{}",
        primary_artist_name(artist).to_lowercase(),
        strip_title_junk(title)
    )
}

fn artist_key(artist: &str) -> String {
    primary_artist_name(artist).to_lowercase()
}

fn artist_name_key(artist: &str) -> String {
    let mut a = artist.trim().to_lowercase();
    for noise in [" - topic", " vevo", " official", " - official"] {
        if a.ends_with(noise) {
            let keep = a.len() - noise.len();
            a.truncate(keep);
        }
    }
    a.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn artist_names(artist: &str) -> Vec<String> {
    let mut s = artist.trim().to_lowercase();
    s = s
        .replace(',', "\n")
        .replace('&', "\n")
        .replace(';', "\n")
        .replace('×', "\n");
    for marker in [" feat.", " feat ", " ft.", " ft ", " x ", " + ", " and "] {
        s = s.replace(marker, "\n");
    }
    if s.starts_with("feat.") {
        s = s.replacen("feat.", "", 1);
    }
    if s.starts_with("feat ") {
        s = s.replacen("feat ", "", 1);
    }
    if s.starts_with("ft.") {
        s = s.replacen("ft.", "", 1);
    }
    if s.starts_with("ft ") {
        s = s.replacen("ft ", "", 1);
    }
    s.split('\n')
        .map(artist_name_key)
        .filter(|x| !x.is_empty())
        .collect()
}

fn artist_name_matches(actual: &str, wanted: &str) -> bool {
    let wanted = artist_name_key(wanted);
    if wanted.is_empty() {
        return false;
    }
    if artist_name_key(actual) == wanted || artist_key(actual) == wanted {
        return true;
    }
    artist_names(actual).iter().any(|name| name == &wanted)
}

fn track_has_artist(artist: &str, title: &str, disliked_keys: &HashSet<String>) -> bool {
    let _ = title;
    let mut names = artist_names(artist);
    let primary = artist_key(artist);
    if !primary.is_empty() {
        names.push(primary);
    }
    let name = artist_name_key(artist);
    if !name.is_empty() {
        names.push(name);
    }
    names.iter().any(|n| disliked_keys.contains(n))
}

fn cyrillic(s: &str) -> bool {
    s.chars().any(|c| ('\u{0400}'..='\u{04FF}').contains(&c))
}

fn sanitize_id_part(s: &str) -> String {
    s.replace("::", ":").trim().to_string()
}

// ---- Persistence --------------------------------------------------------

fn profile_path(state: &AppState) -> std::path::PathBuf {
    state.auth_path.with_file_name("wave_profile.json")
}

fn feedback_path(state: &AppState, file: &str) -> std::path::PathBuf {
    state.auth_path.with_file_name(file)
}

fn read_feedback_file(path: &std::path::Path) -> Vec<WaveTrackRef> {
    let Some(json) = fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
    else {
        return Vec::new();
    };
    let items = json
        .as_array()
        .or_else(|| json["tracks"].as_array())
        .or_else(|| json["liked"].as_array())
        .or_else(|| json["disliked"].as_array());
    let Some(items) = items else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(|x| {
            let artist = x["artist"].as_str().unwrap_or_default().trim().to_string();
            let title = x["title"]
                .as_str()
                .or_else(|| x["name"].as_str())
                .unwrap_or_default()
                .trim()
                .to_string();
            if artist.is_empty() || title.is_empty() {
                None
            } else {
                Some(WaveTrackRef { artist, title })
            }
        })
        .collect()
}

fn write_feedback_file(path: &std::path::Path, tracks: &[WaveTrackRef]) {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string_pretty(tracks) {
        let _ = fs::write(path, json);
    }
}

fn sync_feedback_files(state: &AppState, profile: &WaveProfile) {
    write_feedback_file(
        &feedback_path(state, "liked_tracks.json"),
        &profile.liked_tracks,
    );
    write_feedback_file(
        &feedback_path(state, "disliked_tracks.json"),
        &profile.disliked_tracks,
    );
}

pub fn load_profile(state: &AppState) -> WaveProfile {
    let mut profile: WaveProfile = fs::read_to_string(profile_path(state))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default();
    let liked = feedback_path(state, "liked_tracks.json");
    if liked.exists() {
        profile.liked_tracks = read_feedback_file(&liked);
    }
    let disliked = feedback_path(state, "disliked_tracks.json");
    if disliked.exists() {
        profile.disliked_tracks = read_feedback_file(&disliked);
    }
    profile
}

pub fn save_profile(state: &AppState, profile: &WaveProfile) -> Result<(), String> {
    let path = profile_path(state);
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let json = serde_json::to_string_pretty(profile).map_err(|e| e.to_string())?;
    fs::write(path, json).map_err(|e| e.to_string())?;
    sync_feedback_files(state, profile);
    Ok(())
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
    if trimmed.is_empty() {
        return;
    }
    let key = artist_key(&trimmed);
    if !taste.known_artists.insert(key.clone()) {
        *taste.affinity.entry(key.clone()).or_insert(0.0) += weight;
    } else {
        *taste.affinity.entry(key).or_insert(0.0) += weight;
        taste.artists.push(trimmed);
    }
    if liked {
        taste.liked_artists.insert(artist_key(artist));
    }
}

fn push_ref(out: &mut Vec<WaveTrackRef>, artist: &str, title: &str) {
    let key = norm_key(artist, title);
    if out.iter().any(|t| norm_key(&t.artist, &t.title) == key) {
        return;
    }
    out.push(WaveTrackRef {
        artist: artist.to_string(),
        title: title.to_string(),
    });
}

fn collect_taste(state: &AppState, profile: &WaveProfile) -> Taste {
    let mut taste = Taste::default();
    let now = crate::state::now_unix();

    // Likes from local wave profile first (strongest signal).
    for a in &profile.liked_artists {
        add_artist(&mut taste, a, true, 2.0);
    }
    for t in &profile.liked_tracks {
        if !wave_text_ok(&t.artist, &t.title) { continue; } // no non-music titles in «Моя волна»
        add_artist(&mut taste, &t.artist, true, 1.5);
        let k = norm_key(&t.artist, &t.title);
        taste.liked_tracks.insert(k.clone());
        taste.known_tracks.insert(k);
        push_ref(&mut taste.liked_refs, &t.artist, &t.title);
    }

    // Completed / liked / skipped from `listening_stats.json`.
    for event in load_listening(state) {
        if event.artist.trim().is_empty() || event.title.trim().is_empty() {
            continue;
        }
        if !wave_text_ok(&event.artist, &event.title) { continue; } // no lessons / vlogs / streams / non-music
        let k = norm_key(&event.artist, &event.title);
        let recency = if event.at > 0 && now - event.at < 60 * 86_400 {
            1.0
        } else {
            0.35
        };
        taste.known_tracks.insert(k.clone());
        match event.kind.as_str() {
            "skipped" => {
                taste.skipped_tracks.insert(k);
                if let Some(w) = taste.affinity.get_mut(&artist_key(&event.artist)) {
                    *w -= 1.2;
                }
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

    // Cached library + EVERY playlist + liked: automatic taste profile, no picker.
    // Give extra weight to the largest playlist (often the main ~1355-track library)
    // and recently added items; keep `playlist_tracks` for dedup / known checks.
    if let Some(lib) = state.get_cached_library() {
        for t in &lib.liked {
            if !music_duration_ok(t.duration) { continue; } // drop Shorts / vlogs / streams / podcasts
            if !wave_text_ok(&t.artist, &t.title) { continue; } // ordinary LL videos are not music seeds
            add_artist(&mut taste, &t.artist, true, 1.5);
            let k = norm_key(&t.artist, &t.title);
            taste.liked_tracks.insert(k.clone());
            taste.known_tracks.insert(k);
            push_ref(&mut taste.liked_refs, &t.artist, &t.title);
        }

        let cache_len = |pl: &crate::models::Playlist| -> usize {
            let cached = state
                .get_cached_playlist(&pl.id)
                .or_else(|| state.get_cached_playlist(&format!("spotify_{}", pl.id)));
            let cached_len = cached.as_ref().map(|c| c.tracks.len()).unwrap_or(0);
            let cached_total = cached.as_ref().map(|c| c.total as usize).unwrap_or(0);
            cached_len.max(cached_total).max(pl.track_count as usize)
        };
        let largest_playlist_id = lib
            .playlists
            .iter()
            .max_by_key(|pl| cache_len(pl))
            .map(|pl| pl.id.clone());

        for pl in &lib.playlists {
            let cached = state
                .get_cached_playlist(&pl.id)
                .or_else(|| state.get_cached_playlist(&format!("spotify_{}", pl.id)));
            let is_largest = largest_playlist_id.as_deref() == Some(pl.id.as_str());
            let artist_weight = if is_largest { 0.85 } else { 0.24 };
            let recent_cut = cached
                .as_ref()
                .map(|c| c.tracks.len().saturating_sub(50))
                .unwrap_or(0);

            if let Some(cache) = cached.as_ref() {
                for (i, t) in cache.tracks.iter().enumerate() {
                    if !music_duration_ok(t.duration) { continue; } // shorts/vlogs/streams/podcasts are not music seeds
                    if !wave_text_ok(&t.artist, &t.title) { continue; } // no lessons / reviews / non-music titles
                    let k = norm_key(&t.artist, &t.title);
                    taste.playlist_tracks.insert(k.clone());
                    taste.known_tracks.insert(k);
                    add_artist(&mut taste, &t.artist, false, artist_weight);
                    // No per-track `added_at` in cache; scan the tail of returned
                    // playlist order as recently added, plus full-library artist weights.
                    if i >= recent_cut {
                        add_artist(&mut taste, &t.artist, false, 0.35);
                    }
                }
            } else {
                // Known keys from cached metadata even when full tracks aren't loaded.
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
    }

    // Learned weights from wave likes/dislikes.
    for (artist, w) in &profile.artist_weights {
        if *w != 0.0 {
            add_artist(&mut taste, artist, *w >= 1.0, *w * 0.6);
        }
    }
    for a in &profile.disliked_artists {
        *taste.affinity.entry(artist_key(a)).or_insert(0.0) -= 3.0;
    }

    taste.artists.sort_by(|a, b| {
        taste
            .affinity
            .get(&artist_key(b))
            .unwrap_or(&0.0)
            .partial_cmp(taste.affinity.get(&artist_key(a)).unwrap_or(&0.0))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    taste
}

// ---- Deezer (open, no key) ---------------------------------------------

fn encode(value: &str) -> String {
    url::form_urlencoded::byte_serialize(value.as_bytes()).collect()
}

async fn deezer_get(client: &reqwest::Client, url: &str) -> Option<Value> {
    let res = tokio::time::timeout(WAVE_NET_TIMEOUT, client.get(url).send())
        .await
        .ok()?
        .ok()?;
    if !res.status().is_success() {
        return None;
    }
    tokio::time::timeout(WAVE_NET_TIMEOUT, res.json::<Value>())
        .await
        .ok()?
        .ok()
}

async fn deezer_artist_id(client: &reqwest::Client, name: &str) -> Option<i64> {
    let q = encode(name);
    let json = deezer_get(
        client,
        &format!("{DEEZER_API}/search/artist?q={q}&limit=12"),
    )
    .await?;
    let arr = json["data"].as_array()?;
    // Strict exact artist match (case-insensitive, feat parsing); never take `arr.first()`.
    let target = name.trim();
    let exact = arr.iter().find(|a| {
        let candidate = a["name"].as_str().unwrap_or("").trim();
        artist_name_matches(candidate, target)
    })?;
    exact["id"].as_i64()
}

fn parse_deezer_track(t: &Value) -> Option<Candidate> {
    let title = t["title"].as_str()?.trim().to_string();
    let artist = t["artist"]["name"]
        .as_str()
        .unwrap_or_default()
        .trim()
        .to_string();
    if title.is_empty() || artist.is_empty() {
        return None;
    }
    Some(Candidate {
        id: t["id"].as_i64(),
        artist,
        title,
        album: t["album"]["title"].as_str().unwrap_or_default().to_string(),
        cover: t["album"]["cover_medium"]
            .as_str()
            .or_else(|| t["album"]["cover_big"].as_str())
            .or_else(|| t["album"]["cover"].as_str())
            .unwrap_or_default()
            .to_string(),
        duration: t["duration"].as_u64().unwrap_or(0) as u32,
        bpm: t["bpm"].as_f64().unwrap_or(0.0) as f32,
        gain: t["gain"].as_f64().unwrap_or(0.0) as f32,
        genre: t["genre"]["name"].as_str().unwrap_or_default().to_string(),
        rank: t["rank"].as_i64().unwrap_or(0),
        source: "deezer".into(),
        kind: String::new(),
    })
}

fn collect_array(json: &Value, out: &mut Vec<Candidate>) {
    if let Some(arr) = json["data"].as_array() {
        for t in arr {
            if let Some(c) = parse_deezer_track(t) {
                out.push(c);
            }
        }
    }
}

async fn deezer_search(
    client: &reqwest::Client,
    term: &str,
    limit: usize,
    out: &mut Vec<Candidate>,
) {
    let q = encode(term);
    if let Some(j) = deezer_get(
        client,
        &format!("{DEEZER_API}/search?q={q}&order=RANKING&limit={limit}"),
    )
    .await
    {
        collect_array(&j, out);
    }
}

async fn deezer_artist_top(client: &reqwest::Client, id: i64, limit: usize) -> Vec<Candidate> {
    let mut out = Vec::new();
    if let Some(j) = deezer_get(
        client,
        &format!("{DEEZER_API}/artist/{id}/top?limit={limit}"),
    )
    .await
    {
        collect_array(&j, &mut out);
    }
    out
}

async fn deezer_related(client: &reqwest::Client, id: i64, limit: usize) -> Vec<(i64, String)> {
    let mut out = Vec::new();
    if let Some(j) = deezer_get(
        client,
        &format!("{DEEZER_API}/artist/{id}/related?limit={limit}"),
    )
    .await
    {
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
async fn deezer_related_tops(
    client: &reqwest::Client,
    related: &[(i64, String)],
    per_artist: usize,
) -> Vec<Candidate> {
    if related.is_empty() {
        return Vec::new();
    }
    let ids: Vec<i64> = related.iter().take(12).map(|(id, _)| *id).collect();
    let futures = ids.into_iter().map(|id| {
        let client = client.clone();
        async move { deezer_artist_top(&client, id, per_artist).await }
    });
    let sets: Vec<Vec<Candidate>> = stream::iter(futures).buffer_unordered(5).collect().await;
    sets.into_iter().flatten().collect()
}

/// Full artist discovery: top 15 + radio + related top tracks + artist search by rank.
async fn deezer_artist_candidates(
    client: &reqwest::Client,
    artist: &str,
    out: &mut Vec<Candidate>,
    related_limit: usize,
) {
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

async fn deezer_seed_track_candidates(
    client: &reqwest::Client,
    artist: &str,
    title: &str,
    out: &mut Vec<Candidate>,
) {
    // Seed track itself is filtered later; this adds the artist's ecosystem.
    deezer_search(client, &format!("{artist} {title}"), 8, out).await;
    deezer_artist_candidates(client, artist, out, 12).await;
}

async fn gather_favorite_top(
    client: &reqwest::Client,
    artists: &[String],
    country: &str,
    out: &mut Vec<Candidate>,
) {
    if artists.is_empty() {
        return;
    }
    let futures = artists.iter().take(10).cloned().map(|artist: String| {
        let client = client.clone();
        let country = country.to_string();
        async move {
            let mut local = Vec::new();
            if let Some(id) = deezer_artist_id(&client, &artist).await {
                let mut tracks = Vec::new();
                let expr = format!("artist:\"{}\"", artist.replace('"', ""));
                deezer_search(&client, &expr, 10, &mut tracks).await; // `order=RANKING`, only top-10
                tracks.retain(|t| artist_name_matches(&t.artist, &artist)); // strict exact artist match
                if tracks.is_empty() {
                    tracks = deezer_artist_top(&client, id, 10).await;
                } // source fallback
                for t in &mut tracks {
                    t.kind = "favorite".into();
                }
                local.extend(tracks.into_iter().take(10));
            }
            let mut itunes = itunes_artist_tracks(&client, &artist, if cyrillic(&artist) { "ru" } else { country.as_str() }, 12).await; // supplement RU/CIS + exact match
            for t in &mut itunes {
                t.kind = "favorite".into();
            }
            itunes.truncate(10);
            local.extend(itunes);
            local
        }
    });
    let sets: Vec<Vec<Candidate>> = stream::iter(futures).buffer_unordered(3).collect().await;
    for mut set in sets {
        out.append(&mut set);
    }
}

async fn gather_related_top(
    client: &reqwest::Client,
    artists: &[String],
    country: &str,
    out: &mut Vec<Candidate>,
) {
    if artists.is_empty() {
        return;
    }
    let futures = artists.iter().take(6).cloned().map(|artist: String| {
        let client = client.clone();
        let country = country.to_string();
        async move {
            let mut local = Vec::new();
            let Some(id) = deezer_artist_id(&client, &artist).await else {
                return local;
            };
            let related = deezer_related(&client, id, 12).await; // `related?limit=12`
            let names: Vec<(i64, String)> = related.iter().take(12).cloned().collect();
            let mut tops = deezer_related_tops(&client, &names, 5).await; // `/top?limit=5`
            for t in &mut tops {
                t.kind = "related".into();
            }
            local.extend(tops);
            // RU/CIS + exact-match supplement for related artists (iTunes `country=ru` when relevant).
            let related_names: Vec<String> = names.iter().map(|(_, n)| n.clone()).collect();
            for rel_name in related_names.iter().take(4) {
                let rel_country = if cyrillic(rel_name) {
                    "ru"
                } else {
                    country.as_str()
                };
                let mut extra = itunes_artist_tracks(&client, rel_name, rel_country, 8).await;
                for t in &mut extra {
                    t.kind = "related".into();
                }
                extra.truncate(3);
                local.extend(extra);
            }
            local
        }
    });
    let sets: Vec<Vec<Candidate>> = stream::iter(futures).buffer_unordered(3).collect().await;
    for mut set in sets {
        out.append(&mut set);
    }
}

async fn known_library_candidates(
    state: &AppState,
    history: &HashSet<String>,
    recently_played: &HashSet<String>,
    out: &mut Vec<Candidate>,
) {
    let pool = cached_music_pool(state);
    let mut youtube_ids: Vec<String> = Vec::new();
    for t in &pool {
        let id = t.id.trim();
        if !id.is_empty() && !id.starts_with("spotify::") { youtube_ids.push(id.to_string()); }
    }
    let verified_music_ids = crate::youtube::music_video_ids(state, &youtube_ids).await;

    let mut seen = HashSet::new();
    let mut add_track = |t: &crate::models::Track, out: &mut Vec<Candidate>| {
        if t.artist.trim().is_empty() || t.title.trim().is_empty() { return; }
        if !music_duration_ok(t.duration) { return; } // Shorts / vlogs / streams / podcasts / interviews are not music
        if !wave_text_ok(&t.artist, &t.title) { return; } // no lessons / reviews / streams / non-music titles
        let id = t.id.trim();
        if id.is_empty() { return; }
        let verified_music = id.starts_with("spotify::") || verified_music_ids.contains(id);
        if !verified_music { return; } // ordinary `LL`, non-Music category, uncheckable video
        let key = norm_key(&t.artist, &t.title);
        if history.contains(&key) || recently_played.contains(&key) || !seen.insert(key) { return; }
        out.push(Candidate {
            id: None,
            artist: t.artist.clone(),
            title: t.title.clone(),
            album: t.album.clone(),
            cover: t.cover.clone(),
            duration: t.duration,
            bpm: 0.0,
                gain: 0.0,
            genre: String::new(),
            rank: 550_000,
            source: "history".into(),
            kind: "known".into(),
        });
    };
    for t in &pool { add_track(t, out); }
}

async fn deezer_chart(client: &reqwest::Client, out: &mut Vec<Candidate>) {
    if let Some(j) = deezer_get(client, &format!("{DEEZER_API}/chart/0/tracks?limit=50")).await {
        collect_array(&j, out);
    }
}

async fn deezer_track_details(client: &reqwest::Client, id: i64) -> (f32, f32, String) {
    let Some(j) = deezer_get(client, &format!("{DEEZER_API}/track/{id}")).await else { return (0.0, 0.0, String::new()); };
    let bpm = j["bpm"].as_f64().unwrap_or(0.0) as f32;
    let gain = j["gain"].as_f64().unwrap_or(0.0) as f32;
    let mut genre = j["genre"].as_str().unwrap_or_default().trim().to_string();
    if genre.is_empty() {
        if let Some(album_id) = j["album"]["id"].as_i64() {
            if let Some(aj) = deezer_get(client, &format!("{DEEZER_API}/album/{album_id}")).await {
                genre = aj["genres"]["data"][0]["name"].as_str().unwrap_or_default().trim().to_string();
            }
        }
    }
    if genre.is_empty() {
        if let Some(artist_id) = j["artist"]["id"].as_i64() {
            if let Some(aj) = deezer_get(client, &format!("{DEEZER_API}/artist/{artist_id}")).await {
                genre = aj["genre"].as_str().unwrap_or_default().trim().to_string();
            }
        }
    }
    (bpm, gain, genre)
}

// ---- Apple iTunes Search (free, no key) ---------------------------------

fn parse_itunes_results(json: &Value) -> Vec<Candidate> {
    let mut out = Vec::new();
    let Some(arr) = json["results"].as_array() else {
        return out;
    };
    for (index, t) in arr.iter().enumerate() {
        if t["wrapperType"].as_str() != Some("track") && t["kind"].as_str() != Some("song") {
            continue;
        }
        let title = t["trackName"]
            .as_str()
            .unwrap_or_default()
            .trim()
            .to_string();
        let artist = t["artistName"]
            .as_str()
            .unwrap_or_default()
            .trim()
            .to_string();
        if title.is_empty() || artist.is_empty() {
            continue;
        }
        let cover = t["artworkUrl100"]
            .as_str()
            .unwrap_or_default()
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
                gain: 0.0,
            genre: t["primaryGenreName"]
                .as_str()
                .unwrap_or_default()
                .to_string(),
            // iTunes has no `rank`; keep chart-position popularity so it survives filter.
            rank: 900_000i64
                .saturating_sub(index as i64 * 20_000)
                .max(120_000),
            source: "itunes".into(),
            kind: String::new(),
        });
    }
    out
}

async fn itunes_search(
    client: &reqwest::Client,
    term: &str,
    country: &str,
    limit: usize,
) -> Vec<Candidate> {
    let q = encode(term);
    let url = format!(
        "{ITUNES_API}/search?term={q}&country={country}&media=music&entity=song&limit={limit}"
    );
    let Ok(Ok(res)) = tokio::time::timeout(WAVE_NET_TIMEOUT, client.get(url).send()).await else {
        return Vec::new();
    };
    if !res.status().is_success() {
        return Vec::new();
    }
    match tokio::time::timeout(WAVE_NET_TIMEOUT, res.json::<Value>()).await {
        Ok(Ok(json)) => parse_itunes_results(&json),
        _ => Vec::new(),
    }
}

async fn itunes_artist_tracks(
    client: &reqwest::Client,
    artist: &str,
    country: &str,
    limit: usize,
) -> Vec<Candidate> {
    let target = artist.trim();
    itunes_search(client, artist, country, limit)
        .await
        .into_iter()
        .filter(|c| artist_name_matches(&c.artist, target)) // exact name match; no `contains`
        .collect()
}

// ---- Spotify (optional, OAuth; graceful fallback) ----------------------

async fn spotify_recommendations(state: &AppState, seeds: &[String], out: &mut Vec<Candidate>) {
    if !crate::spotify::is_authenticated(state) || seeds.is_empty() {
        return;
    }
    let mut artist_ids: Vec<String> = Vec::new();
    for name in seeds.iter().take(3) {
        let q = encode(name);
        if let Ok(j) = crate::spotify::spotify_get_public(
            state,
            &format!("https://api.spotify.com/v1/search?q={q}&type=artist&limit=1"),
        )
        .await
        {
            if let Some(id) = j["artists"]["items"]
                .as_array()
                .and_then(|a| a.first())
                .and_then(|x| x["id"].as_str())
            {
                artist_ids.push(id.to_string());
            }
        }
    }
    if artist_ids.is_empty() {
        return;
    }

    for id in artist_ids.iter().take(2) {
        if let Ok(j) = crate::spotify::spotify_get_public(
            state,
            &format!("https://api.spotify.com/v1/artists/{id}/related-artists"),
        )
        .await
        {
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

    let seed = artist_ids
        .iter()
        .take(5)
        .cloned()
        .collect::<Vec<_>>()
        .join(",");
    if let Ok(j) = crate::spotify::spotify_get_public(
        state,
        &format!("https://api.spotify.com/v1/recommendations?seed_artists={seed}&limit=20"),
    )
    .await
    {
        push_spotify_tracks(&j, out);
    }
}

fn push_spotify_tracks(json: &Value, out: &mut Vec<Candidate>) {
    let arr = json["tracks"]
        .as_array()
        .or_else(|| json["items"].as_array());
    if let Some(arr) = arr {
        for t in arr {
            let title = t["name"].as_str().unwrap_or_default().trim().to_string();
            let artist = t["artists"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .filter_map(|x| x["name"].as_str())
                        .collect::<Vec<_>>()
                        .join(", ")
                })
                .unwrap_or_default();
            if title.is_empty() || artist.is_empty() {
                continue;
            }
            let cover = t["album"]["images"]
                .as_array()
                .and_then(|a| a.last().or_else(|| a.first()))
                .and_then(|i| i["url"].as_str())
                .unwrap_or_default()
                .to_string();
            out.push(Candidate {
                id: None,
                artist,
                title,
                album: t["album"]["name"].as_str().unwrap_or_default().to_string(),
                cover,
                duration: (t["duration_ms"].as_u64().unwrap_or(0) / 1000) as u32,
                bpm: 0.0,
                gain: 0.0,
                genre: String::new(),
                rank: t["popularity"].as_i64().unwrap_or(0) * 10_000,
                source: "spotify".into(),
                kind: String::new(),
            });
        }
    }
}

// ---- Filtering + weighting ---------------------------------------------

fn recently_played_keys(profile: &WaveProfile) -> HashSet<String> {
    profile
        .recently_played
        .iter()
        .take(120)
        .map(|p| norm_key(&p.artist, &p.title))
        .collect()
}

fn disliked_keys(profile: &WaveProfile) -> HashSet<String> {
    let mut s: HashSet<String> = profile
        .disliked_tracks
        .iter()
        .map(|t| norm_key(&t.artist, &t.title))
        .collect();
    for a in &profile.disliked_artists {
        s.insert(format!("artist::{}", artist_key(a)));
    }
    s
}

fn disliked_artist_keys(profile: &WaveProfile) -> HashSet<String> {
    profile
        .disliked_artists
        .iter()
        .flat_map(|a| {
            let mut keys = artist_names(a);
            let k = artist_key(a);
            let n = artist_name_key(a);
            keys.push(k);
            keys.push(n);
            keys
        })
        .filter(|x| !x.is_empty())
        .collect()
}

fn is_instrumental(c: &Candidate) -> bool {
    let t = format!("{} {}", c.title, c.album).to_lowercase();
    t.contains("instrumental")
        || t.contains("karaoke")
        || t.contains("no vocals")
        || t.contains("без слов")
}

fn is_energetic_genre(genre: &str) -> bool {
    let g = genre.to_lowercase();
    [
        "hip-hop", "hip hop", "rap", "trap", "phonk", "dance", "pop", "rock", "electro", "edm",
        "house", "techno", "drum",
    ]
    .iter()
    .any(|w| g.contains(w))
}

fn is_calm_genre(genre: &str) -> bool {
    let g = genre.to_lowercase();
    [
        "chill", "r&b", "rnb", "acoustic", "lo-fi", "lofi", "ambient", "singer", "ballad", "soul",
    ]
    .iter()
    .any(|w| g.contains(w))
}

fn mood_score(c: &Candidate, mood: &str) -> f32 {
    let bpm = c.bpm;
    match mood {
        "Бодрое" => {
            if bpm >= 115.0 {
                3.0
            } else if bpm >= 100.0 {
                1.0
            } else if is_energetic_genre(&c.genre) {
                1.5
            } else {
                0.0
            }
        }
        "Весёлое" => {
            if (105.0..=145.0).contains(&bpm) {
                2.0
            } else if bpm >= 95.0 || is_energetic_genre(&c.genre) {
                0.5
            } else {
                0.0
            }
        }
        "Спокойное" => {
            if bpm > 0.0 && bpm <= 105.0 {
                3.0
            } else if is_calm_genre(&c.genre) {
                2.0
            } else if bpm <= 115.0 {
                0.5
            } else {
                0.0
            }
        }
        "Грустное" => {
            if bpm > 0.0 && bpm <= 110.0 {
                2.5
            } else if is_calm_genre(&c.genre) {
                1.5
            } else {
                0.0
            }
        }
        _ => 0.0,
    }
}

fn activity_score(c: &Candidate, activity: &str) -> f32 {
    let bpm = c.bpm;
    match activity {
        "Просыпаюсь" => {
            if (95.0..=130.0).contains(&bpm) {
                1.5
            } else if is_energetic_genre(&c.genre) {
                0.5
            } else {
                0.0
            }
        }
        "В дороге" => {
            if (95.0..=130.0).contains(&bpm) {
                1.5
            } else if bpm > 0.0 {
                0.3
            } else {
                0.0
            }
        }
        "Работаю / Учусь" => {
            if (70.0..=110.0).contains(&bpm) || bpm == 0.0 {
                1.0
            } else {
                -0.5
            }
        }
        "Тренируюсь" => {
            if bpm >= 118.0 {
                3.0
            } else if bpm >= 105.0 || is_energetic_genre(&c.genre) {
                1.0
            } else {
                0.0
            }
        }
        "Вечеринка" => {
            if bpm >= 118.0 {
                3.0
            } else if bpm >= 100.0 || is_energetic_genre(&c.genre) {
                1.0
            } else {
                0.0
            }
        }
        "Засыпаю" => {
            if bpm > 0.0 && bpm <= 95.0 {
                3.0
            } else if is_calm_genre(&c.genre) {
                2.0
            } else if bpm <= 105.0 {
                1.0
            } else {
                0.0
            }
        }
        _ => 0.0,
    }
}

fn is_wordless_genre(genre: &str) -> bool {
    let g = genre.to_lowercase();
    [
        "phonk",
        "lo-fi",
        "lofi",
        "electronic",
        "ambient",
        "instrumental",
        "soundtrack",
        "chill",
        "downtempo",
        "edm",
        "house",
        "techno",
        "trap",
    ]
    .iter()
    .any(|w| g.contains(w))
}

/// "Без слов": instrumental flag or an explicitly wordless genre. Unknown genre
/// (common for Deezer) is kept — scoring still favors instrumentals.
fn passes_wordless(c: &Candidate) -> bool {
    if is_instrumental(c) {
        return true;
    }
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
    // Explicit mood wins over potentially conflicting activity; otherwise activity
    // adds a tempo preference. Unknown BPM is retained (not misread as 0), and
    // known conflicting BPM is filtered. Genre/title checks still work when BPM=0.
    let energetic = mood == "Бодрое"
        || (mood.is_empty() && (activity == "Тренируюсь" || activity == "Вечеринка"));
    let calm = mood == "Спокойное"
        || mood == "Грустное"
        || (mood.is_empty() && (activity == "Засыпаю" || activity == "Работаю / Учусь"));

    if mood == "Бодрое" && c.bpm > 0.0 && c.bpm < 100.0 { return false; }
    if energetic && c.bpm > 0.0 && c.bpm < 100.0 { return false; }
    if mood == "Спокойное" && c.bpm > 122.0 { return false; }
    if calm && c.bpm > 122.0 { return false; }
    true
}

// ---- Discovery helpers --------------------------------------------------

async fn itunes_music_artist_verified(client: &reqwest::Client, name: &str, country: &str) -> bool {
    let target = name.trim(); if target.is_empty() { return false; }
    let q = encode(target);
    let url = format!("{ITUNES_API}/search?term={q}&country={country}&media=music&entity=musicArtist&limit=3");
    let Ok(Ok(res)) = tokio::time::timeout(WAVE_NET_TIMEOUT, client.get(url).send()).await else {
        return false;
    };
    if !res.status().is_success() { return false; }
    let Ok(Ok(json)) = tokio::time::timeout(WAVE_NET_TIMEOUT, res.json::<Value>()).await else {
        return false;
    };
    json["results"].as_array().map(|arr| arr.iter().any(|a| {
        let candidate = a["artistName"].as_str().unwrap_or("").trim();
        artist_name_matches(candidate, target)
    })).unwrap_or(false)
}

async fn deezer_music_artist_verified(client: &reqwest::Client, name: &str) -> bool {
    let target = name.trim(); if target.is_empty() { return false; }
    let q = encode(target);
    let Some(json) = deezer_get(client, &format!("{DEEZER_API}/search/artist?q={q}&limit=3")).await else { return false; };
    let Some(arr) = json["data"].as_array() else { return false; };
    arr.iter().take(3).any(|a| artist_name_matches(a["name"].as_str().unwrap_or("").trim(), target))
}

async fn music_artist_verified(client: &reqwest::Client, name: &str) -> bool {
    let name = name.trim(); if name.is_empty() { return false; }
    if deezer_music_artist_verified(client, name).await { return true; }
    let country = if cyrillic(name) { "ru" } else { "us" };
    itunes_music_artist_verified(client, name, country).await
}

/// YouTube Music Related / Radio for one real playlist track.
///
/// Uses `yt-dlp` against `music.youtube.com/watch?v=…&list=RDAMVM…` (no YouTube
/// Data API quota). Every returned item still passes the same official-audio,
/// title, duration and blacklist filters as every other source.
async fn gather_youtube_music_related(
    state: &AppState,
    artist: &str,
    title: &str,
    track_id: &str,
    out: &mut Vec<Candidate>,
) {
    let _ = crate::ytdlp::ensure_binary(state, None).await;
    let query = format!("{artist} - {title}");
    let cache_key = format!("spotify::{}::{}", sanitize_id_part(artist), sanitize_id_part(title));
    let video_id = if track_id.len() == 11 && track_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        track_id.to_string()
    } else if let Ok(id) = crate::ytdlp::find_youtube_video_id(state, &cache_key, &query).await {
        id
    } else {
        return;
    };
    if video_id.is_empty() { return; }

    let url = format!("https://music.youtube.com/watch?v={video_id}&list=RDAMVM{video_id}");
    let mut cmd = crate::ytdlp::ytdlp_command();
    cmd.arg("--force-ipv4")
        .arg("--no-warnings")
        .arg("--no-check-certificates")
        .arg("--socket-timeout").arg("5")
        .arg("--flat-playlist")
        .arg("--dump-single-json")
        .arg("--skip-download")
        .arg("--playlist-end").arg("30")
        .arg(url);
    crate::ytdlp::apply_cookies(&mut cmd, state);
    let output = match tokio::time::timeout(Duration::from_secs(8), cmd.output()).await {
        Ok(Ok(output)) if output.status.success() => output,
        _ => return,
    };
    let Ok(json) = serde_json::from_slice::<Value>(&output.stdout) else { return };
    let Some(entries) = json["entries"].as_array() else { return };

    for entry in entries {
        let id = entry["id"].as_str().unwrap_or("").trim();
        if id.is_empty() || id == video_id { continue; }
        let title = entry["title"].as_str().unwrap_or("").trim();
        let raw_artist = entry["artist"].as_str()
            .or_else(|| entry["channel"].as_str())
            .or_else(|| entry["uploader"].as_str())
            .unwrap_or("")
            .trim();
        let artist = raw_artist
            .strip_suffix("- Topic")
            .or_else(|| raw_artist.strip_suffix(" - Topic"))
            .unwrap_or(raw_artist)
            .trim();
        if title.is_empty() || artist.is_empty() { continue; }
        if !music_duration_ok(entry["duration"].as_f64().unwrap_or(0.0).max(0.0) as u32) { continue; }
        if is_blacklisted_candidate(artist, title, "Все") { continue; }
        let duration = entry["duration"].as_f64().unwrap_or(0.0).max(0.0) as u32;
        let cover = entry["thumbnails"].as_array()
            .and_then(|thumbs| thumbs.last())
            .and_then(|thumb| thumb["url"].as_str())
            .unwrap_or("")
            .to_string();
        let cover = if cover.is_empty() { format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg") } else { cover };
        out.push(Candidate {
            id: None,
            artist: artist.to_string(),
            title: title.to_string(),
            album: entry["album"].as_str().unwrap_or("").to_string(),
            cover,
            duration,
            bpm: 0.0,
            gain: 0.0,
            genre: String::new(),
            rank: 800_000,
            source: "ytmusic".into(),
            kind: "related".into(),
        });
    }
}

async fn verified_music_artists(client: &reqwest::Client, artists: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for artist in artists {
        let trimmed = artist.trim(); if trimmed.is_empty() { continue; }
        let key = artist_key(trimmed); if key.is_empty() || !seen.insert(key) { continue; }
        // Discard blogger / YouTube-channel seeds that aren't real music artists.
        if music_artist_verified(client, trimmed).await { out.push(trimmed.to_string()); }
    }
    out
}

fn music_duration_ok(duration: u32) -> bool { (60..=420).contains(&duration) }

fn filter_unknown_only(state: &AppState, mut tracks: Vec<Track>) -> Vec<Track> {
    let profile = load_profile(state);
    let taste = collect_taste(state, &profile);
    tracks.retain(|track| {
        let key = norm_key(&track.artist, &track.title);
        let ak = artist_key(&track.artist);
        !taste.known_tracks.contains(&key)
            && !taste.playlist_tracks.contains(&key)
            && !taste.liked_tracks.contains(&key)
            && !taste.known_artists.contains(&ak)
    });
    tracks
}

async fn gather_deezer_artists(
    client: &reqwest::Client,
    artists: &[String],
    related_limit: usize,
    out: &mut Vec<Candidate>,
) {
    if artists.is_empty() {
        return;
    }
    let futures = artists.iter().take(6).cloned().map(|artist: String| {
        let client = client.clone();
        async move {
            let mut local = Vec::new();
            deezer_artist_candidates(&client, &artist, &mut local, related_limit).await;
            local
        }
    });
    let sets: Vec<Vec<Candidate>> = stream::iter(futures).buffer_unordered(3).collect().await;
    for mut set in sets {
        out.append(&mut set);
    }
}

async fn gather_itunes_artists(
    client: &reqwest::Client,
    artists: &[String],
    country: &str,
    out: &mut Vec<Candidate>,
) {
    if artists.is_empty() {
        return;
    }
    let futures = artists.iter().take(6).cloned().map(|artist: String| {
        let client = client.clone();
        let country = country.to_string();
        async move { itunes_artist_tracks(&client, &artist, &country, 25).await }
    });
    let sets: Vec<Vec<Candidate>> = stream::iter(futures).buffer_unordered(3).collect().await;
    for mut set in sets {
        out.append(&mut set);
    }
}

async fn gather_genre_queries(
    client: &reqwest::Client,
    queries: &[&str],
    country: &str,
    out: &mut Vec<Candidate>,
) {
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
    for mut set in sets {
        out.append(&mut set);
    }
}

/// Discover unknown artists (related to liked seeds) for the "Незнакомое" mode.
async fn gather_unknown_artists(
    client: &reqwest::Client,
    seeds: &[String],
    taste: &Taste,
    country: &str,
    out: &mut Vec<Candidate>,
) {
    let mut related_names: Vec<String> = Vec::new();
    for seed in seeds.iter().take(6) {
        let Some(id) = deezer_artist_id(client, seed).await else {
            continue;
        };
        for (_, name) in deezer_related(client, id, 20).await {
            if !taste.known_artists.contains(&artist_key(&name))
                && !related_names
                    .iter()
                    .any(|n| artist_key(n) == artist_key(&name))
            {
                related_names.push(name);
            }
        }
    }
    related_names.truncate(10);
    gather_deezer_artists(client, &related_names, 6, out).await;
    gather_itunes_artists(client, &related_names, country, out).await;
}

/// Background metadata hydration for Deezer candidates: `/track/{id}` in
/// bounded parallel batches + `/album/{id}` / `/artist/{id}` genre fallback.
/// Unknown BPM / gain stay unknown; verification does not discard real music.
async fn hydrate_deezer_metadata(client: &reqwest::Client, pool: &mut Vec<Candidate>) {
    let jobs: Vec<(usize, i64)> = pool
        .iter()
        .enumerate()
        .filter(|(_, c)| c.source == "deezer" && c.id.is_some() && (c.bpm <= 0.0 || c.gain == 0.0 || c.genre.trim().is_empty()))
        .take(180)
        .filter_map(|(i, c)| c.id.map(|id| (i, id)))
        .collect();
    if jobs.is_empty() { return; }

    let futures = jobs.iter().cloned().map(|(index, id)| {
        let client = client.clone();
        async move { (index, deezer_track_details(&client, id).await) }
    });
    let results: Vec<(usize, (f32, f32, String))> = stream::iter(futures).buffer_unordered(4).collect().await;
    for (index, (bpm, gain, genre)) in results {
        if let Some(c) = pool.get_mut(index) {
            if bpm > 0.0 { c.bpm = bpm; }
            if gain != 0.0 { c.gain = gain; }
            if !genre.trim().is_empty() && c.genre.trim().is_empty() { c.genre = genre; }
        }
    }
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
    let disliked_artist_keys = disliked_artist_keys(profile);
    let mut seen: HashSet<String> = HashSet::new();
    let mut scored: Vec<(f32, Candidate)> = Vec::new();

    for c in pool {
        if c.title.trim().is_empty() || c.artist.trim().is_empty() {
            continue;
        }
        if !passes_popularity(&c) {
            continue;
        }
        // My Wave is MUSIC ONLY. Reject video / live / lyric / clip / remix /
        // slowed / nightcore / one-hour spam; require an official 60…420 s audio track.
        if !music_duration_ok(c.duration) {
            continue;
        }
        if is_blacklisted_candidate(&c.artist, &c.title, &filters.language) {
            continue;
        }
        if !passes_language(&c, &filters.language) {
            continue;
        }
        if filters.language == "Без слов" && !passes_wordless(&c) {
            continue;
        }
        if !passes_mood_hard(&c, &filters.mood, &filters.activity) {
            continue;
        }

        let key = c.key();
        if key == "::" || excluded.contains(&key) || history.contains(&key) || seen.contains(&key) {
            continue;
        }
        if taste.skipped_tracks.contains(&key) {
            continue;
        }
        if track_has_artist(&c.artist, &c.title, &disliked_artist_keys) {
            continue;
        }
        if let Some(s) = seed {
            if s.kind == "track" && norm_key(&s.artist, &s.title) == key {
                continue;
            }
        }
        // Do not clone user playlists in "Всё подряд"/"Незнакомое".
        if (character == "Всё подряд" || character == "Незнакомое")
            && taste.playlist_tracks.contains(&key)
        {
            continue;
        }
        if character == "Незнакомое"
            && (taste.known_tracks.contains(&key)
                || taste.known_artists.contains(&artist_key(&c.artist)))
        {
            continue;
        }

        let ak = artist_key(&c.artist);
        let mut score = 1.0_f32;
        score += (c.rank as f32 / 250_000.0).min(4.0);
        score += (*taste.affinity.get(&ak).unwrap_or(&0.0) as f32).clamp(-3.0, 4.0);
        if taste.liked_artists.contains(&ak) {
            score += 2.5;
        }
        if taste.liked_tracks.contains(&key) {
            score += 3.5;
        }
        if taste.completed_tracks.contains(&key) {
            score += 2.5;
        }
        if taste.playlist_tracks.contains(&key) {
            score += 0.8;
        }
        score += mood_score(&c, &filters.mood);
        score += activity_score(&c, &filters.activity);
        if c.gain != 0.0 { score += c.gain.clamp(-8.0, 4.0) * 0.08; } // Deezer `gain`, when known
        if filters.language == "Без слов" && is_instrumental(&c) {
            score += 2.0;
        }
        if filters.language == "На русском" && cyrillic(&c.artist) {
            score += 1.0;
        }
        if filters.language == "Иностранные" && !cyrillic(&c.artist) {
            score += 0.5;
        }
        // Explicit seed artist/ecosystem.
        if let Some(s) = seed {
            if artist_key(&s.artist) == ak {
                score += 4.5;
            }
        }
        if character == "Популярное" {
            score += (c.rank as f32 / 80_000.0).min(6.0);
        }
        if character == "Незнакомое" && !taste.known_artists.contains(&ak) {
            score += 2.0;
        }
        if c.source == "itunes" {
            score += 0.4;
        }
        if c.source == "spotify" {
            score += 0.2;
        }
        // Small jitter so repeated "Встряхнуть волну" is not identical, but
        // never enough to push low-ranked background tracks to the top.
        score += rand::random::<f32>() * 0.35;

        seen.insert(key);
        scored.push((score, c));
    }

    scored.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    scored.into_iter().map(|(_, c)| c).collect()
}

fn take_default_kind(
    ranked: &[Candidate],
    kind: &str,
    quota: usize,
    out: &mut Vec<Candidate>,
    artist_counts: &mut HashMap<String, usize>,
    used: &mut HashSet<String>,
) {
    if quota == 0 {
        return;
    }
    let target_len = out.len() + quota;
    for c in ranked {
        if out.len() >= target_len {
            break;
        }
        if c.kind != kind {
            continue;
        }
        let key = c.key();
        let ak = artist_key(&c.artist);
        if used.contains(&key) {
            continue;
        }
        let n = artist_counts.get(&ak).copied().unwrap_or(0);
        if n >= 2 {
            continue;
        }
        artist_counts.insert(ak, n + 1);
        used.insert(key);
        out.push(c.clone());
    }
}

fn enforce_artist_gap_six(source: Vec<Candidate>) -> Vec<Candidate> {
    let mut remaining = source;
    let mut out: Vec<Candidate> = Vec::new();
    while !remaining.is_empty() {
        let mut recent: Vec<String> = out
            .iter()
            .rev()
            .take(5)
            .map(|candidate| artist_key(&candidate.artist))
            .collect();
        recent.reverse();
        let picked_index = remaining.iter().position(|candidate| {
            let key = artist_key(&candidate.artist);
            key.is_empty() || !recent.contains(&key)
        });
        let Some(picked_index) = picked_index else { break };
        out.push(remaining.remove(picked_index));
    }
    out
}

fn select_tracks_unspaced(mut ranked: Vec<Candidate>, character: &str, want: usize) -> Vec<Candidate> {
    let seed_artist = None::<String>; // reserved: artist cap below is uniform
    let _ = seed_artist;

    // DEFAULT «Моя волна» / Всё подряд mix:
    //   45% other top hits from favorite artists (not already in playlists)
    //   45% top hits from similar artists
    //   10% verified long-unplayed library / liked tracks
    // Fill any shortfall from the remaining ranked pool; never pad with junk.
    if character == "Всё подряд" {
        let mut out: Vec<Candidate> = Vec::new();
        let mut artist_counts: HashMap<String, usize> = HashMap::new();
        let mut used: HashSet<String> = HashSet::new();
        let want_favorite = want * 45 / 100;
        let want_related = want * 45 / 100;
        let want_known = want - want_favorite - want_related;
        take_default_kind(
            &ranked,
            "favorite",
            want_favorite,
            &mut out,
            &mut artist_counts,
            &mut used,
        );
        take_default_kind(
            &ranked,
            "related",
            want_related,
            &mut out,
            &mut artist_counts,
            &mut used,
        );
        take_default_kind(
            &ranked,
            "known",
            want_known,
            &mut out,
            &mut artist_counts,
            &mut used,
        );
        for c in &ranked {
            if out.len() >= want {
                break;
            }
            let key = c.key();
            let ak = artist_key(&c.artist);
            if used.contains(&key) {
                continue;
            }
            let n = artist_counts.get(&ak).copied().unwrap_or(0);
            if n >= 2 {
                continue;
            }
            artist_counts.insert(ak, n + 1);
            used.insert(key);
            out.push(c.clone());
        }
        out.truncate(want);
        return out;
    }

    let mut out: Vec<Candidate> = Vec::new();
    let mut artist_counts: HashMap<String, usize> = HashMap::new();
    let cap = 2usize;

    if character == "Любимое" {
        // 75% already heard/liked + verified playlist tracks; 25% fresh hits.
        let known_quota = (want * 3) / 4;
        let (known, fresh): (Vec<Candidate>, Vec<Candidate>) =
            ranked.drain(..).partition(|c| c.source == "history");
        let take = |items: Vec<Candidate>,
                    quota: usize,
                    out: &mut Vec<Candidate>,
                    counts: &mut HashMap<String, usize>| {
            for c in items {
                if out.len() >= quota {
                    break;
                }
                let ak = artist_key(&c.artist);
                let n = counts.get(&ak).copied().unwrap_or(0);
                if n >= cap {
                    continue;
                }
                counts.insert(ak, n + 1);
                out.push(c);
            }
        };
        take(known, known_quota, &mut out, &mut artist_counts);
        take(fresh, want - out.len(), &mut out, &mut artist_counts);
        return out;
    }

    for c in ranked.drain(..) {
        if out.len() >= want {
            break;
        }
        let ak = artist_key(&c.artist);
        let n = artist_counts.get(&ak).copied().unwrap_or(0);
        if n >= cap {
            continue;
        }
        artist_counts.insert(ak, n + 1);
        out.push(c);
    }
    out
}

fn select_tracks(ranked: Vec<Candidate>, character: &str, want: usize) -> Vec<Candidate> {
    let selected = select_tracks_unspaced(ranked, character, want);
    let mut spaced = enforce_artist_gap_six(selected);
    // Do not pad with conflicting artists; output remains shorter when no safe
    // six-track spacing exists. `want` is an upper bound, not permission to repeat.
    if spaced.len() > want { spaced.truncate(want); }
    spaced
}

// ---- Public generation --------------------------------------------------

fn cached_music_pool(state: &AppState) -> Vec<crate::models::Track> {
    let mut pool: Vec<crate::models::Track> = Vec::new();
    let Some(lib) = state.get_cached_library() else { return pool; };
    for t in &lib.liked { pool.push(t.clone()); }
    for pl in &lib.playlists {
        let cache = state
            .get_cached_playlist(&pl.id)
            .or_else(|| state.get_cached_playlist(&format!("spotify_{}", pl.id)));
        if let Some(cache) = cache {
            for t in &cache.tracks { pool.push(t.clone()); }
        }
    }
    pool
}

fn wave_text_ok(artist: &str, title: &str) -> bool {
    let hay = format!("{artist} {title}").to_lowercase();
    !BLACKLISTED_WORDS.iter().any(|w| {
        if w.contains(' ') { hay.contains(w) } else { contains_word(&hay, w) }
    })
}

/// Level 3 of the wave cascade: tracks from the user's own library, but ONLY
/// real music. Ordinary YouTube likes (`LL`, Gaming / Education / Blogs,
/// lessons, streams…) are verified out via `snippet.categoryId == "10"`;
/// `spotify::` music and title/duration checks stay available without YouTube.
async fn music_local_fallback_tracks(state: &AppState, want: usize, skip: &HashSet<String>) -> Vec<Track> {
    let mut out: Vec<Track> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let pool = cached_music_pool(state);

    // Verify every raw YouTube id; don't trust cached `LL` / ordinary liked videos.
    let mut youtube_ids: Vec<String> = Vec::new();
    for t in &pool {
        let id = t.id.trim();
        if !id.is_empty() && !id.starts_with("spotify::") { youtube_ids.push(id.to_string()); }
    }
    let verified_music_ids = crate::youtube::music_video_ids(state, &youtube_ids).await;

    for t in pool {
        if out.len() >= want || t.artist.trim().is_empty() || t.title.trim().is_empty() { break; }
        if !music_duration_ok(t.duration) { continue; }
        if !wave_text_ok(&t.artist, &t.title) { continue; }
        let id = t.id.trim();
        if id.is_empty() { continue; } // unverified videos are not wave sources
        let verified_music = id.starts_with("spotify::") || verified_music_ids.contains(id);
        if !verified_music { continue; } // e.g. `LL`, non-Music category, uncheckable
        let key = norm_key(&t.artist, &t.title);
        if skip.contains(&key) || skip.contains(id) || !seen.insert(key) { continue; }
        out.push(t.clone());
        if out.len() >= want { break; }
    }
    out
}

/// Instant, network-free seed for «Моя волна»: cached-library tracks so playback
/// can start in well under a second while the full recommendation request runs
/// in the background and is appended to the tail.
#[tauri::command]
pub async fn wave_local_seed(
    state: State<'_, AppState>,
    count: Option<usize>,
    exclude: Option<Vec<String>>,
    filters: Option<WaveFilters>,
    seed: Option<WaveSeed>,
) -> Result<Vec<Track>, String> {
    let want = count.unwrap_or(8).clamp(3, 20);
    let skip: HashSet<String> = exclude.unwrap_or_default().into_iter().collect();
    reset_stale_wave_cache_once(&state);

    // First responder 1: exact matching `wave_cache.json` entry (versioned +
    // filter/seed keyed, music-only). First responder 2: verified cached library.
    let filters = filters.unwrap_or_default();
    let key = wave_cache_key(&filters, seed.as_ref());
    if let Some(entry) = read_wave_cache(&state).entries.get(&key).cloned() {
        if crate::state::now_unix() - entry.saved_at <= WAVE_CACHE_TTL_SECS {
            let tracks = cached_wave_tracks(entry.tracks, &filters.language, &skip);
            let tracks = if filters.character == "Незнакомое" { filter_unknown_only(&state, tracks) } else { tracks };
            if !tracks.is_empty() { return Ok(tracks.into_iter().take(want).collect()); }
        }
    }

    if filters.character == "Незнакомое" {
        return Ok(Vec::new()); // never pad «Незнакомое» with known local tracks
    }
    Ok(music_local_fallback_tracks(&state, want, &skip).await)
}

#[tauri::command]
pub async fn wave_generate(
    state: State<'_, AppState>,
    filters: WaveFilters,
    seed: Option<WaveSeed>,
    count: Option<usize>,
    exclude: Option<Vec<String>>,
) -> Result<Vec<Track>, String> {
    reset_stale_wave_cache_once(&state);
    let profile = load_profile(&state);
    let filters = if filters.character.is_empty() && filters.language.is_empty() {
        profile.filters.clone()
    } else {
        filters
    };
    let want = count.unwrap_or(24).clamp(4, 60);
    let cache_key = wave_cache_key(&filters, seed.as_ref());
    let supplied_excluded: HashSet<String> = exclude.clone().unwrap_or_default().into_iter().collect();
    let language = filters.language.clone(); // used by cache validation below
    if let Some(entry) = read_wave_cache(&state).entries.get(&cache_key).cloned() {
        if crate::state::now_unix() - entry.saved_at <= WAVE_CACHE_TTL_SECS {
            let tracks = cached_wave_tracks(entry.tracks, &language, &supplied_excluded);
            let tracks = if filters.character == "Незнакомое" { filter_unknown_only(&state, tracks) } else { tracks };
            if !tracks.is_empty() { return Ok(tracks.into_iter().take(want).collect()); }
        }
    }
    let character = filters.character.clone();
    let country = if language == "На русском" {
        "ru"
    } else {
        "us"
    };

    let client = state.http.clone();
    let taste = collect_taste(&state, &profile);
    let history = history_keys(&load_history(&state));
    let mut pool: Vec<Candidate> = Vec::new();

    // ---- Seeds / seed discovery ----------------------------------------
    // Bounded discovery: a slow upstream must never hold «Моя волна» for
    // minutes. Whatever arrived within 2.5 s is kept, the rest is topped up
    // from charts + a guaranteed local library fallback below.
    let _ = tokio::time::timeout(Duration::from_millis(8000), async {
    let mut seed_artists: Vec<String> = Vec::new();
    if let Some(s) = &seed {
        let artist = primary_artist_name(&s.artist);
        let artist_verified = !artist.is_empty() && s.kind != "track" && music_artist_verified(&client, &artist).await;
        let seed_country = if cyrillic(&artist) { "ru" } else { country };
        if s.kind == "track" && !s.title.trim().is_empty() {
            // Five random playlist tracks -> YouTube Music Related / Radio.
            gather_youtube_music_related(
                &state,
                &s.artist,
                s.title.trim(),
                s.track_id.trim(),
                &mut pool,
            ).await;
            if artist_verified {
                deezer_seed_track_candidates(&client, &artist, s.title.trim(), &mut pool).await;
                pool.extend(itunes_artist_tracks(&client, &artist, seed_country, 25).await);
            }
            if artist_verified && !artist.is_empty() && !seed_artists.contains(&artist) { seed_artists.push(artist.clone()); }
        } else if artist_verified && s.kind == "artist" && !artist.is_empty() {
            seed_artists.push(artist.clone()); // never use blogger / non-music channel seeds
            deezer_artist_candidates(&client, &artist, &mut pool, 12).await;
            pool.extend(itunes_artist_tracks(&client, &artist, seed_country, 25).await);
        }
    }

    // Language-aware favourite seeds (Russian artists only for "На русском").
    let liked_seeds_input: Vec<String> = taste
        .artists
        .iter()
        .filter(|a| match language.as_str() {
            "На русском" => cyrillic(a),
            "Иностранные" => !cyrillic(a),
            _ => true,
        })
        .cloned()
        .collect();
    let mut liked_seeds = verified_music_artists(&client, &liked_seeds_input).await; // Deezer / iTunes artists only
    if language == "На русском" && liked_seeds.is_empty() {
        // No verified Russian music seeds in the library: use Apple's RU music catalogue.
        pool.extend(itunes_search(&client, "русская музыка", "ru", 25).await);
    }
    liked_seeds.truncate(10); // top-10 listened / liked artists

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
            let seeds = if seed_artists.is_empty() {
                liked_seeds.clone()
            } else {
                seed_artists.clone()
            };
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
                gain: 0.0,
                    genre: String::new(),
                    rank: 700_000,
                    source: "history".into(),
                    kind: "known".into(),
                });
            }
            let favourite_seeds: Vec<String> = if seed_artists.is_empty() {
                liked_seeds.clone()
            } else {
                seed_artists.clone()
            };
            gather_deezer_artists(&client, &favourite_seeds, 8, &mut pool).await;
            gather_itunes_artists(&client, &favourite_seeds, country, &mut pool).await;
        }
        _ if character == "Всё подряд" => {
            // 45 / 45 / 10 pools; `select_tracks` enforces the output quotas.
            let mut seeds: Vec<String> = if seed_artists.is_empty() {
                liked_seeds.clone()
            } else {
                seed_artists.clone()
            };
            if seeds.is_empty() {
                seeds = liked_seeds.clone();
            }
            // Always use the full automatic taste profile; no per-playlist selection.
            gather_favorite_top(&client, &seeds, country, &mut pool).await;
            gather_related_top(&client, &seeds, country, &mut pool).await;
            let recently = recently_played_keys(&profile);
            known_library_candidates(&state, &history, &recently, &mut pool).await;
            if pool.is_empty() {
                deezer_chart(&client, &mut pool).await;
            }
        }
        _ => {
            let seeds: Vec<String> = if seed_artists.is_empty() {
                liked_seeds.clone()
            } else {
                seed_artists.clone()
            };
            gather_deezer_artists(&client, &seeds, 10, &mut pool).await;
            gather_itunes_artists(&client, &seeds, country, &mut pool).await;
            deezer_chart(&client, &mut pool).await;
        }
    }

    // ---- Language / mood / activity fillers ----------------------------
    if language == "На русском" {
        gather_itunes_artists(&client, &liked_seeds, "ru", &mut pool).await;
        gather_genre_queries(
            &client,
            &["русский рэп", "русская поп-музыка", "русский рок"],
            "ru",
            &mut pool,
        )
        .await;
    } else if language == "Иностранные" {
        gather_itunes_artists(&client, &liked_seeds, "us", &mut pool).await;
    } else if language == "Без слов" {
        gather_genre_queries(
            &client,
            &[
                "phonk",
                "lo-fi",
                "electronic",
                "ambient",
                "instrumental",
                "soundtrack",
            ],
            "us",
            &mut pool,
        )
        .await;
    }

    let energetic = filters.mood == "Бодрое"
        || filters.activity == "Тренируюсь"
        || filters.activity == "Вечеринка";
    let calm = filters.mood == "Спокойное" || filters.activity == "Засыпаю";
    let happy = filters.mood == "Весёлое" || filters.activity == "Вечеринка";
    let sad = filters.mood == "Грустное" || filters.activity == "Засыпаю";
    if energetic {
        gather_genre_queries(
            &client,
            &["hip-hop hits", "trap", "phonk", "dance pop"],
            country,
            &mut pool,
        )
        .await;
    }
    if calm {
        gather_genre_queries(
            &client,
            &["chill", "acoustic", "r&b", "lo-fi"],
            country,
            &mut pool,
        )
        .await;
    }
    if happy {
        let queries: &[&str] = if language == "На русском" {
            &["весёлые песни", "танцевальная музыка", "feel good", "dance pop"]
        } else {
            &["happy pop", "feel good", "dance", "party", "summer hits"]
        };
        gather_genre_queries(&client, queries, country, &mut pool).await;
    }
    if sad {
        let queries: &[&str] = if language == "На русском" {
            &["грустные песни", "лиричный рэп", "melodic", "sad indie", "ballad"]
        } else {
            &["sad", "melancholy", "heartbreak", "indie", "melodic rap", "ballad"]
        };
        gather_genre_queries(&client, queries, country, &mut pool).await;
    }

    if pool.len() < want * 3 {
        deezer_chart(&client, &mut pool).await;
        gather_genre_queries(&client, &["pop hits", "хиты"], country, &mut pool).await;
    }
    })
    .await;

    // ---- Level 2: instant charts if discovery came back thin ------------
    if pool.len() < 12 {
        let top_up = async {
            deezer_chart(&client, &mut pool).await;
            if language == "На русском" {
                gather_genre_queries(&client, &["русские хиты", "русская поп-музыка"], "ru", &mut pool)
                    .await;
                pool.extend(itunes_search(&client, "русская музыка", "ru", 25).await);
            } else {
                gather_genre_queries(&client, &["top hits", "pop hits"], country, &mut pool).await;
            }
        };
        let _ = tokio::time::timeout(Duration::from_millis(2500), top_up).await;
    }

    // ---- Filter + score + select ---------------------------------------
    let mut excluded: HashSet<String> = exclude.unwrap_or_default().into_iter().collect();
    excluded.extend(recently_played_keys(&profile));
    excluded.extend(disliked_keys(&profile));
    excluded.extend(history.iter().cloned());
    // «Моя волна»: never loop back into already liked tracks; liked entries are
    // seeds for NEW recommendations, not replacements for fresh discovery.
    excluded.extend(taste.liked_tracks.iter().cloned());

    // Hydrate Deezer BPM / gain / genre in background bounded batches before
    // hard filtering + mood scoring. Unknown metadata does not reject real music.
    let _ = tokio::time::timeout(Duration::from_millis(3000), hydrate_deezer_metadata(&client, &mut pool)).await;

    let ranked = filter_and_score(
        pool,
        &filters,
        &taste,
        &profile,
        seed.as_ref(),
        &character,
        &history,
        &excluded,
    );
    let selected = if ranked.len() < want / 2 {
        // Last-resort popular chart (never random background junk), bounded to 2 s
        // so even an empty taste profile returns within a few seconds.
        let mut fallback = Vec::new();
        let _ = tokio::time::timeout(Duration::from_millis(2000), deezer_chart(&client, &mut fallback)).await;
        filter_and_score(
            fallback,
            &filters,
            &taste,
            &profile,
            seed.as_ref(),
            &character,
            &history,
            &excluded,
        )
    } else {
        ranked
    };
    let picked = select_tracks(selected, &character, want);

    let mut tracks: Vec<Track> = picked
        .into_iter()
        .map(|c| {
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
        })
        .collect();

    // ---- Level 3: guaranteed local fallback (0 network requests) --------
    // «Незнакомое» must contain 0% known tracks; never pad it with local likes.
    if tracks.len() < 3 && character != "Незнакомое" {
        let mut skip: HashSet<String> = excluded.clone();
        for t in &tracks {
            skip.insert(norm_key(&t.artist, &t.title));
            skip.insert(norm_key(&primary_artist_name(&t.artist), &t.title));
        }
        let local = music_local_fallback_tracks(&state, want.saturating_sub(tracks.len()).max(3), &skip).await;
        tracks.extend(local);
    }

    let tracks = cached_wave_tracks(tracks, &language, &excluded);
    let tracks = if character == "Незнакомое" { filter_unknown_only(&state, tracks) } else { tracks };
    save_wave_cache(&state, cache_key, tracks.clone(), &language);
    Ok(tracks)
}

// ---- Profile mutations --------------------------------------------------

const MAX_RECENT: usize = 120;

#[tauri::command]
pub fn wave_profile(state: State<'_, AppState>) -> WaveProfile {
    load_profile(&state)
}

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

async fn sync_like_to_liked_playlist(state: &AppState, track_id: &str) -> Result<(), String> {
    let track_id = track_id.trim();
    if track_id.is_empty() {
        return Ok(());
    }
    let liked_playlist_id = if let Some(lib) = state.get_cached_library() {
        lib.playlists
            .iter()
            .find(|pl| {
                let title = pl.title.trim().to_lowercase();
                [
                    "понравившиеся",
                    "мне нравится",
                    "liked videos",
                    "liked music",
                    "liked songs",
                    "избранное",
                    "favorites",
                ]
                .iter()
                .any(|x| title.contains(x))
            })
            .map(|pl| pl.id.clone())
    } else {
        None
    }
    .unwrap_or_else(|| "LL".into());
    // Best-effort quota/auth safe sync; local like is already durable.
    let _ = crate::youtube::add_to_playlist(state, &liked_playlist_id, track_id).await;
    Ok(())
}

async fn boost_related_artists(state: &AppState, artist: &str, p: &mut WaveProfile, akey: &str) {
    let Some(id) = deezer_artist_id(&state.http, artist).await else {
        return;
    };
    let related = deezer_related(&state.http, id, 12).await;
    for (_, name) in related.into_iter().take(12) {
        let rkey = artist_key(&name);
        if rkey.is_empty() || rkey == akey {
            continue;
        }
        *p.artist_weights.entry(rkey).or_insert(0.0) += 0.35;
    }
}

#[tauri::command]
pub async fn wave_record(
    state: State<'_, AppState>,
    artist: String,
    title: String,
    kind: String,
    track_id: Option<String>,
) -> Result<(), String> {
    let artist = artist.trim().to_string();
    let title = title.trim().to_string();
    if artist.is_empty() || title.is_empty() {
        return Ok(());
    }
    let akey = artist_key(&artist);
    let tkey = norm_key(&artist, &title);

    // Anti-repeat memory: played / skipped / disliked tracks never come back soon.
    if matches!(kind.as_str(), "play" | "skip" | "dislike") {
        push_history(&state, &artist, &title);
    }

    let mut p = load_profile(&state);
    match kind.as_str() {
        "like" => {
            if !p.liked_artists.iter().any(|a| artist_key(a) == akey) {
                p.liked_artists.push(artist.clone());
            }
            if !p
                .liked_tracks
                .iter()
                .any(|t| norm_key(&t.artist, &t.title) == tkey)
            {
                p.liked_tracks.push(WaveTrackRef {
                    artist: artist.clone(),
                    title: title.clone(),
                });
            }
            p.disliked_tracks
                .retain(|t| norm_key(&t.artist, &t.title) != tkey);
            p.disliked_artists.retain(|a| artist_key(a) != akey);
            *p.artist_weights.entry(akey.clone()).or_insert(0.0) += 1.0;
            boost_related_artists(&state, &artist, &mut p, &akey).await;
        }
        "dislike" => {
            if !p.disliked_artists.iter().any(|a| artist_key(a) == akey) {
                p.disliked_artists.push(artist.clone());
            }
            if !p
                .disliked_tracks
                .iter()
                .any(|t| norm_key(&t.artist, &t.title) == tkey)
            {
                p.disliked_tracks.push(WaveTrackRef {
                    artist: artist.clone(),
                    title: title.clone(),
                });
            }
            p.liked_tracks
                .retain(|t| norm_key(&t.artist, &t.title) != tkey);
            p.liked_artists.retain(|a| artist_key(a) != akey);
            *p.artist_weights.entry(akey).or_insert(0.0) -= 4.0; // strongly downweight artist + genre cluster
        }
        "skip" => {
            *p.artist_weights.entry(akey).or_insert(0.0) -= 0.35;
        } // moderate session/taste downweight
        _ => {
            p.recently_played
                .retain(|x| norm_key(&x.artist, &x.title) != tkey);
            p.recently_played.insert(
                0,
                WavePlayed {
                    artist,
                    title,
                    at: crate::state::now_unix(),
                },
            );
            p.recently_played.truncate(MAX_RECENT);
        }
    }
    let track_id = track_id.unwrap_or_default();
    save_profile(&state, &p)?;
    if kind == "like" {
        let _ = sync_like_to_liked_playlist(&state, &track_id).await;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mix_candidate(kind: &str, artist: &str, title: &str) -> Candidate {
        Candidate { artist: artist.into(), title: title.into(), kind: kind.into(), rank: 500_000, source: "deezer".into(), ..Candidate::default() }
    }

    #[test]
    fn default_wave_mix_is_45_45_10() {
        let mut ranked = Vec::new();
        for i in 0..12 { ranked.push(mix_candidate("favorite", &format!("fav{i}"), &format!("favorite song {i}"))); }
        for i in 0..12 { ranked.push(mix_candidate("related", &format!("rel{i}"), &format!("related song {i}"))); }
        for i in 0..8 { ranked.push(mix_candidate("known", &format!("known{i}"), &format!("known song {i}"))); }
        let picked = select_tracks(ranked, "Всё подряд", 20);
        let favorite = picked.iter().filter(|c| c.kind == "favorite").count();
        let related = picked.iter().filter(|c| c.kind == "related").count();
        let known = picked.iter().filter(|c| c.kind == "known").count();
        assert_eq!((favorite, related, known), (9, 9, 2));
        assert_eq!(favorite + related + known, 20);
    }

    #[test]
    fn artist_matching_is_exact_not_substring_and_understands_feat() {
        assert!(artist_name_matches("Kino", "kino"));
        assert!(!artist_name_matches("Kino2", "kino"));
        assert!(!artist_name_matches("Kinopoisk", "kino"));
        assert!(artist_name_matches("A feat. B", "a"));
        assert!(artist_name_matches("A, B", "b"));
    }
}