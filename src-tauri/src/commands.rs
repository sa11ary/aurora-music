use std::collections::HashMap;

use tauri::{AppHandle, State};
use url::Url;

use crate::{
    auth,
    media::MediaCmd,
    models::{Library, Playlist, Track},
    state::{AppState, AuthStatus},
    youtube, ytdlp,
};

#[tauri::command]
pub fn get_status(state: State<'_, AppState>) -> AuthStatus {
    state.status()
}

#[tauri::command]
pub fn save_credentials(
    state: State<'_, AppState>,
    client_id: String,
    client_secret: String,
) -> Result<AuthStatus, String> {
    let id = client_id.trim().to_string();
    let secret_input = client_secret.trim().to_string();

    if id.is_empty() {
        return Err("Укажите OAuth Client ID.".into());
    }

    let mut cfg = state.snapshot_config();
    let secret = if secret_input.is_empty() {
        cfg.client_secret
            .clone()
            .filter(|s| !s.is_empty())
            .ok_or("Укажите OAuth Client Secret.")?
    } else {
        secret_input
    };

    let changed = cfg.client_id.as_deref() != Some(id.as_str())
        || cfg.client_secret.as_deref() != Some(secret.as_str());

    cfg.client_id = Some(id);
    cfg.client_secret = Some(secret);
    if changed {
        cfg.tokens = None;
        cfg.channel_title = None;
    }

    state.save_config(&cfg)?;
    Ok(state.status())
}

#[tauri::command]
pub async fn oauth_login(state: State<'_, AppState>) -> Result<AuthStatus, String> {
    auth::login(&state).await
}

#[tauri::command]
pub fn logout(state: State<'_, AppState>) -> Result<AuthStatus, String> {
    let mut cfg = state.snapshot_config();
    cfg.tokens = None;
    cfg.channel_title = None;
    state.save_config(&cfg)?;
    Ok(state.status())
}

#[tauri::command]
pub fn set_cookies_path(state: State<'_, AppState>, path: String) -> Result<AuthStatus, String> {
    let trimmed = path.trim().to_string();
    if !trimmed.is_empty() {
        let candidate = std::path::PathBuf::from(&trimmed);
        if !candidate.is_file() {
            return Err("Файл cookies.txt не найден по указанному пути.".into());
        }
    }

    let mut cfg = state.snapshot_config();
    cfg.cookies_path = if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    };
    state.save_config(&cfg)?;
    Ok(state.status())
}

#[tauri::command]
pub async fn get_library(app: AppHandle, state: State<'_, AppState>) -> Result<Library, String> {
    Ok(youtube::library(&state, Some(&app)).await)
}

#[tauri::command]
pub async fn get_playlist(
    app: AppHandle,
    state: State<'_, AppState>,
    playlist_id: String,
) -> Result<Vec<Track>, String> {
    youtube::playlist_tracks(&state, &playlist_id, Some(&app)).await
}

#[tauri::command]
pub async fn search_tracks(
    state: State<'_, AppState>,
    query: String,
) -> Result<Vec<Track>, String> {
    youtube::search(&state, &query).await
}

#[tauri::command]
pub async fn resolve_track(
    state: State<'_, AppState>,
    video_id: String,
) -> Result<String, String> {
    // Spotify-sourced tracks carry `spotify::<artist>::<title>`; resolve audio via YouTube.
    if let Some(rest) = video_id.strip_prefix("spotify::") {
        let mut parts = rest.splitn(2, "::");
        let artist = parts.next().unwrap_or_default();
        let title = parts.next().unwrap_or_default();
        return resolve_spotify(&state, artist, title).await;
    }
    ytdlp::resolve(&state, &video_id).await
}

async fn resolve_spotify(state: &AppState, artist: &str, title: &str) -> Result<String, String> {
    let query = format!("{artist} - {title}");
    let cache_key = format!("{artist}::{title}");
    // NO YouTube API. Single `yt-dlp` call `ytsearch1... --print id --print urls` + caches (fast paths local/stream).
    ytdlp::resolve_query_stream(state, &cache_key, &query).await
}

#[tauri::command]
pub fn clear_audio_cache(state: State<'_, AppState>) -> Result<f64, String> {
    ytdlp::clear_cache(&state)
}

/// Read persisted 10-band equalizer settings from `%APPDATA%\com.aurora.music\config.json`.
#[tauri::command]
pub fn get_equalizer(state: State<'_, AppState>) -> crate::state::EqualizerSettings {
    state.snapshot_config().equalizer
}

/// Persist 10-band equalizer settings to `%APPDATA%\com.aurora.music\config.json`.
#[tauri::command]
pub fn set_equalizer(state: State<'_, AppState>, equalizer: crate::state::EqualizerSettings) -> Result<(), String> {
    let mut eq = equalizer;
    // clamp -12..+12, exactly 10 bands
    eq.bands = (0..10).map(|i| eq.bands.get(i).copied().unwrap_or(0.0).clamp(-12.0, 12.0)).collect();
    let mut cfg = state.snapshot_config();
    cfg.equalizer = eq;
    state.save_config(&cfg)?;
    *state.config.lock().unwrap() = cfg;
    Ok(())
}

#[tauri::command]
pub fn get_crossfade(state: State<'_, AppState>) -> serde_json::Value {
    let cfg = state.snapshot_config();
    let duration = if cfg.crossfade_duration <= 0 { 4 } else { cfg.crossfade_duration.clamp(1, 12) };
    serde_json::json!({ "crossfade": cfg.crossfade, "crossfadeDuration": duration })
}

#[tauri::command]
pub fn set_crossfade(state: State<'_, AppState>, crossfade: bool, crossfade_duration: i32) -> Result<(), String> {
    let mut cfg = state.snapshot_config(); cfg.crossfade = crossfade; cfg.crossfade_duration = crossfade_duration.clamp(1, 12); state.save_config(&cfg)?; *state.config.lock().unwrap() = cfg; Ok(())
}

// ---- Lazy real album titles (`album_cache.json`, Deezer, no YouTube quota) ----

fn album_cache_path(state:&AppState)->std::path::PathBuf{ state.auth_path.with_file_name("album_cache.json") }
fn read_album_cache(state:&AppState)->std::collections::HashMap<String,String>{ std::fs::read_to_string(album_cache_path(state)).ok().and_then(|r|serde_json::from_str(&r).ok()).unwrap_or_default() }
fn write_album_cache(state:&AppState,m:&std::collections::HashMap<String,String>){ let p=album_cache_path(state); if let Some(parent)=p.parent(){let _=std::fs::create_dir_all(parent);} if let Ok(j)=serde_json::to_string(m){let _=std::fs::write(p,j);} }

#[tauri::command]
pub async fn album_for_track(state:State<'_,AppState>, artist:String, title:String)->Result<String,String>{
    let clean=crate::ytdlp::clean_track_title(&title); let key=format!("{}::{}",artist.trim().to_lowercase(),clean.trim().to_lowercase()); let key=key.split_whitespace().collect::<Vec<_>>().join(" ");
    if let Some(hit)=read_album_cache(&state).get(&key){ return Ok(hit.clone()); }
    let q=format!("{artist} {clean}"); let enc:String=url::form_urlencoded::byte_serialize(q.as_bytes()).collect();
    let url=format!("https://api.deezer.com/search?q={enc}&limit=1"); let mut out=String::new();
    if let Ok(res)=state.http.get(url).send().await{ if let Ok(j)=res.json::<serde_json::Value>().await { out=j["data"].as_array().and_then(|a|a.first()).and_then(|x|x["album"]["title"].as_str()).unwrap_or_default().to_string(); } }
    let mut cache=read_album_cache(&state); cache.insert(key,out.clone()); write_album_cache(&state,&cache); Ok(out) // negative cache avoids repeats; caller keeps `album`/hides placeholder
}

// ---- Local playlists (`%APPDATA%\com.aurora.music\local_playlists.json`) ----

#[derive(serde::Serialize, serde::Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct LocalPlaylist { pub id: String, pub title: String, pub description: String, pub cover: String, pub track_count: u32, pub tracks: Vec<Track> }

fn local_playlists_path(state: &AppState) -> std::path::PathBuf { state.auth_path.with_file_name("local_playlists.json") }
fn read_local_playlists(state:&AppState)->Vec<LocalPlaylist>{ std::fs::read_to_string(local_playlists_path(state)).ok().and_then(|r|serde_json::from_str(&r).ok()).unwrap_or_default() }
fn write_local_playlists(state:&AppState,v:&[LocalPlaylist])->Result<(),String>{ let p=local_playlists_path(state); if let Some(parent)=p.parent(){let _=std::fs::create_dir_all(parent);} std::fs::write(p,serde_json::to_string_pretty(v).map_err(|e|e.to_string())?).map_err(|e|e.to_string()) }

#[tauri::command]
pub fn local_playlists(state:State<'_,AppState>)->Vec<Playlist>{ read_local_playlists(&state).into_iter().map(|p|Playlist{id:p.id,title:p.title,description:p.description,cover:p.cover,track_count:p.tracks.len() as u32}).collect() }

#[tauri::command]
pub fn local_create_playlist(state:State<'_,AppState>, title:String)->Result<Playlist,String>{
    let mut all=read_local_playlists(&state); let nanos=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d|d.as_nanos()).unwrap_or(0); let id=format!("local-{nanos}");
    let pl=LocalPlaylist{ id:id.clone(), title: if title.trim().is_empty(){"Мой плейлист".into()}else{title.trim().to_string()}, description:String::new(), cover:String::new(), track_count:0, tracks:Vec::new() };
    let out=Playlist{id:pl.id.clone(),title:pl.title.clone(),description:pl.description.clone(),cover:pl.cover.clone(),track_count:0}; all.push(pl); write_local_playlists(&state,&all)?; Ok(out)
}

#[tauri::command]
pub fn local_add_to_playlist(state:State<'_,AppState>, playlist_id:String, track:Track)->Result<(),String>{
    let mut all=read_local_playlists(&state); let Some(pl)=all.iter_mut().find(|p|p.id==playlist_id) else { return Err("Локальный плейлист не найден".into()); };
    if !pl.tracks.iter().any(|t|t.id==track.id){ pl.tracks.push(track); } pl.track_count=pl.tracks.len() as u32; write_local_playlists(&state,&all)
}

#[tauri::command]
pub fn local_remove_from_playlist(state:State<'_,AppState>, playlist_id:String, track_id:String)->Result<(),String>{ let mut all=read_local_playlists(&state); let Some(pl)=all.iter_mut().find(|p|p.id==playlist_id)else{return Err("local playlist not found".into());}; pl.tracks.retain(|t|t.id!=track_id); pl.track_count=pl.tracks.len() as u32; write_local_playlists(&state,&all) }

#[tauri::command]
pub fn local_replace_from_playlist(state:State<'_,AppState>, playlist_id:String, track_id:String, replacement:Track)->Result<(),String>{ let mut all=read_local_playlists(&state); let Some(pl)=all.iter_mut().find(|p|p.id==playlist_id)else{return Err("local playlist not found".into());}; let pos=pl.tracks.iter().position(|t|t.id==track_id); if let Some(i)=pos{ pl.tracks[i]=replacement; } else { pl.tracks.push(replacement); } pl.track_count=pl.tracks.len() as u32; write_local_playlists(&state,&all) }

// ---- Listening stats (`listening_stats.json`) ----------------------------

#[derive(serde::Serialize, serde::Deserialize, Clone, Default)]
#[serde(rename_all="camelCase",default)]
pub struct ListeningRecord { pub at:i64, pub month:String, pub artist:String, pub title:String, pub track_id:String, pub seconds:i32, pub wave:bool, #[serde(default)] pub kind:String }

fn listening_path(state:&AppState)->std::path::PathBuf{ state.auth_path.with_file_name("listening_stats.json") }
fn read_listening(state:&AppState)->Vec<ListeningRecord>{ std::fs::read_to_string(listening_path(state)).ok().and_then(|r|serde_json::from_str(&r).ok()).unwrap_or_default() }

#[tauri::command]
pub fn record_listening(state:State<'_,AppState>, artist:String, title:String, track_id:String, month:String, seconds:i32, wave:bool, kind:String)->Result<(),String>{
    let mut v=read_listening(&state); let kind2=if kind.is_empty(){"listening".into()}else{kind.clone()}; let secs=if kind2=="listening"||kind2=="listen"||kind2=="completed"||kind2=="like" { seconds.max(30) } else { seconds.max(0) }; v.push(ListeningRecord{ at:crate::state::now_unix(), month, artist, title, track_id, seconds: secs, wave, kind:kind2 }); let p=listening_path(&state); if let Some(parent)=p.parent(){let _=std::fs::create_dir_all(parent);} std::fs::write(p,serde_json::to_string(&v).map_err(|e|e.to_string())?).map_err(|e|e.to_string())
}

#[tauri::command]
pub fn listening_events(state:State<'_,AppState>)->Vec<ListeningRecord>{ read_listening(&state) }

#[tauri::command]
pub fn listening_stats(state:State<'_,AppState>, month:String)->serde_json::Value{
    let all=read_listening(&state); let recs:Vec<_>=all.into_iter().filter(|r|r.month==month).collect(); let total_tracks=recs.len(); let total_seconds:i64=recs.iter().map(|r|(r.seconds as i64).max(30)).sum();
    let mut artist_counts:std::collections::HashMap<String,(i32,bool)>=std::collections::HashMap::new(); let mut track_counts:std::collections::HashMap<(String,String),i32>=std::collections::HashMap::new();
    for r in &recs { let a=artist_counts.entry(r.artist.clone()).or_insert((0,false)); a.0+=1; a.1|=r.wave; *track_counts.entry((r.artist.clone(),r.title.clone())).or_insert(0)+=1; }
    let mut top_artists:Vec<_>=artist_counts.iter().map(|(name,(count,wave))|serde_json::json!({"name":name,"count":count,"wave":wave})).collect(); top_artists.sort_by(|a,b|b["count"].as_i64().unwrap_or(0).cmp(&a["count"].as_i64().unwrap_or(0))); top_artists.truncate(5);
    let mut top_tracks:Vec<_>=track_counts.iter().map(|((artist,title),count)|serde_json::json!({"artist":artist,"title":title,"count":count})).collect(); top_tracks.sort_by(|a,b|b["count"].as_i64().unwrap_or(0).cmp(&a["count"].as_i64().unwrap_or(0))); let top_track=top_tracks.first().cloned().unwrap_or(serde_json::Value::Null); 
    let vibe=if top_artists.is_empty(){serde_json::json!({"title":"Вайб месяца в «Моей волне»","text":"Послушайте «Мою волну», чтобы собрать статистику."})}else{ let a=&top_artists[0]; serde_json::json!({"title":"Вайб месяца в «Моей волне»","text":format!("{} возвращается чаще всего; ваш месяц построен вокруг этого артиста.",a["name"].as_str().unwrap_or("")),"artist":a["name"],"waveCount":recs.iter().filter(|r|r.wave).count()}) };
    serde_json::json!({ "month":month, "totalTracks":total_tracks, "totalSeconds":total_seconds, "totalMinutes":total_seconds/60, "topTrack":top_track, "topArtists":top_artists, "vibe":vibe })
}

#[tauri::command]
pub fn get_volume_state(state: State<'_, AppState>) -> serde_json::Value { let c=state.snapshot_config(); serde_json::json!({"volume": null,"lastVolume": if c.last_volume>0.0 {c.last_volume}else{0.75},"isMuted":c.is_muted}) }
#[tauri::command]
pub fn set_volume_state(state: State<'_, AppState>, last_volume: f64, is_muted: bool)->Result<(),String>{ let mut cfg=state.snapshot_config(); if last_volume>0.0{cfg.last_volume=last_volume.clamp(0.0,1.0);} cfg.is_muted=is_muted; state.save_config(&cfg)?; *state.config.lock().unwrap()=cfg; Ok(()) }

// ---- Playlist Doctor helpers (no YouTube API; local + replacement checks via `yt-dlp`) ----

#[tauri::command]
pub async fn check_track(state:State<'_,AppState>, track_id:String, artist:String, title:String)->Result<bool,String>{
    if let Some(rest)=track_id.strip_prefix("spotify::") { let mut p=rest.splitn(2,"::"); let a=p.next().unwrap_or(&artist); let t=p.next().unwrap_or(&title); return Ok(check_track_available_inner(&state,a,t).await); }
    if track_id.starts_with("spotify::"){ return Ok(check_track_available_inner(&state,&artist,&title).await); }
    if track_id.chars().all(|c|c.is_ascii_alphanumeric()||c=='-'||c=='_') && track_id.len()<=20 { return Ok(crate::ytdlp::check_youtube_id(&state,&track_id).await); }
    Ok(check_track_available_inner(&state,&artist,&title).await)
}
async fn check_track_available_inner(state:&AppState,artist:&str,title:&str)->bool{ let q=format!("{artist} - {title}"); match crate::ytdlp::find_youtube_video_id(state,&format!("check::{artist}::{title}"),&q).await { Ok(id)=> crate::ytdlp::check_youtube_id(state,&id).await, Err(_)=>false } }

#[tauri::command]
pub async fn find_replacement(state:State<'_,AppState>, track_id:String, artist:String, title:String)->Result<Track,String>{
    let _=track_id; let clean=crate::ytdlp::clean_track_title(&title); let query=format!("{artist} - {clean} audio"); let cache_key=format!("{artist}::{clean}"); let id=crate::ytdlp::find_youtube_video_id(&state,&cache_key,&query).await?; Ok(Track{ id, title:clean, artist, album:String::new(), cover:String::new(), duration:0, playlist_item_id:None })
}

/// On playback error from a cached stream link: delete `stream_cache.json` entry + refetch fresh.
#[tauri::command]
pub fn invalidate_stream(state: State<'_, AppState>, video_id: String) {
    ytdlp::invalidate_stream(&state, &video_id);
}

#[tauri::command]
pub fn media_metadata(
    state: State<'_, AppState>,
    title: String,
    artist: String,
    album: String,
    cover: String,
    duration_ms: u64,
) {
    state.send_media(MediaCmd::Metadata {
        title,
        artist,
        album,
        cover,
        duration_ms,
    });
}

#[tauri::command]
pub fn media_playback(state: State<'_, AppState>, playing: bool, position_ms: u64) {
    state.send_media(MediaCmd::Playback {
        playing,
        position_ms,
    });
}

#[tauri::command]
pub fn media_progress(state: State<'_, AppState>, position_ms: u64) {
    state.send_media(MediaCmd::Progress(position_ms));
}

#[tauri::command]
pub fn media_stop(state: State<'_, AppState>) {
    state.send_media(MediaCmd::Stop);
}

#[tauri::command]
pub fn quit_app(app: AppHandle) {
    app.exit(0);
}

#[tauri::command]
pub fn open_external(url: String) -> Result<(), String> {
    let parsed = Url::parse(&url).map_err(|_| "Некорректная ссылка.".to_string())?;
    if parsed.scheme() != "https" {
        return Err("Разрешены только защищённые https-ссылки.".into());
    }
    let host = parsed.host_str().unwrap_or_default();
    let allowed = host == "console.cloud.google.com"
        || host == "developers.google.com"
        || host == "support.google.com"
        || host == "myaccount.google.com"
        || host == "github.com"
        || host == "developer.spotify.com"
        || host == "open.spotify.com"
        || host.ends_with(".spotify.com");
    if !allowed {
        return Err("Этот домен не разрешён.".into());
    }
    open::that(parsed.as_str()).map_err(|e| format!("Не удалось открыть браузер: {e}"))
}

fn allowed_image_host(url: &Url) -> bool {
    if url.scheme() != "https" {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    host.ends_with("ytimg.com")
        || host.ends_with("googleusercontent.com")
        || host.ends_with("ggpht.com")
        || host.ends_with("scdn.co")
}

fn boost(mut color: [u8; 3]) -> [u8; 3] {
    let max = *color.iter().max().unwrap_or(&1) as f32;
    let scale = if max < 110.0 {
        (110.0 / max.max(12.0)).min(2.4)
    } else {
        1.0
    };
    for channel in color.iter_mut() {
        let value = *channel as f32 * scale * 0.9 + 255.0 * 0.1;
        *channel = value.min(255.0) as u8;
    }
    color
}

fn distance(a: &[u8; 3], b: &[u8; 3]) -> f32 {
    let dr = a[0] as f32 - b[0] as f32;
    let dg = a[1] as f32 - b[1] as f32;
    let db = a[2] as f32 - b[2] as f32;
    (dr * dr + dg * dg + db * db).sqrt()
}

async fn fetch_cover_bytes(state: &AppState, url: Url) -> Result<Vec<u8>, String> {
    let response = state
        .http
        .get(url)
        .send()
        .await
        .map_err(|e| format!("Не удалось загрузить обложку: {e}"))?;
    if !response.status().is_success() {
        return Err(format!("Обложка вернула HTTP {}.", response.status()));
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|e| format!("Не удалось прочитать обложку: {e}"))?;
    if bytes.len() > 12 * 1024 * 1024 {
        return Err("Обложка слишком большая.".into());
    }
    Ok(bytes.to_vec())
}

#[tauri::command]
pub async fn get_palette(state: State<'_, AppState>, url: String) -> Result<Vec<[u8; 3]>, String> {    let parsed = Url::parse(&url).map_err(|_| "Некорректная ссылка на обложку.".to_string())?;
    if !allowed_image_host(&parsed) {
        return Err("Недопустимый домен обложки.".into());
    }

    if let Some(cached) = state.palette_cache.lock().unwrap().get(&url).cloned() {
        return Ok(cached);
    }

    let bytes = match fetch_cover_bytes(&state, parsed.clone()).await {
        Ok(bytes) => bytes,
        Err(error) => {
            // maxresdefault is missing for older uploads; hqdefault always exists.
            let fallback_url = url.replace("maxresdefault.jpg", "hqdefault.jpg");
            if fallback_url == url {
                return Err(error);
            }
            let fallback = Url::parse(&fallback_url)
                .map_err(|_| "Некорректная ссылка на обложку.".to_string())?;
            fetch_cover_bytes(&state, fallback)
                .await
                .map_err(|_| error)?
        }
    };

    let image = image::load_from_memory(&bytes).map_err(|e| format!("Битая обложка: {e}"))?;
    let small = image
        .resize_exact(48, 48, image::imageops::FilterType::Triangle)
        .to_rgb8();

    let mut buckets: HashMap<(u8, u8, u8), (f32, f32, f32, f32)> = HashMap::new();
    for pixel in small.pixels() {
        let [r, g, b] = pixel.0;
        let rf = r as f32 / 255.0;
        let gf = g as f32 / 255.0;
        let bf = b as f32 / 255.0;
        let max = rf.max(gf).max(bf);
        let min = rf.min(gf).min(bf);
        if max < 0.07 {
            continue;
        }
        let saturation = if max > 0.0 { (max - min) / max } else { 0.0 };
        let weight = 0.02 + saturation.powf(0.7) * max;
        let entry = buckets.entry((r / 32, g / 32, b / 32)).or_insert((0.0, 0.0, 0.0, 0.0));
        entry.0 += weight;
        entry.1 += r as f32 * weight;
        entry.2 += g as f32 * weight;
        entry.3 += b as f32 * weight;
    }

    let mut ranked: Vec<((u8, u8, u8), (f32, f32, f32, f32))> =
        buckets.into_iter().collect();
    ranked.sort_by(|a, b| b.1 .0.partial_cmp(&a.1 .0).unwrap_or(std::cmp::Ordering::Equal));

    let mut palette: Vec<[u8; 3]> = Vec::new();
    for (_, (weight, rs, gs, bs)) in ranked {
        if weight <= 0.0 {
            continue;
        }
        let color = boost([
            (rs / weight).round().clamp(0.0, 255.0) as u8,
            (gs / weight).round().clamp(0.0, 255.0) as u8,
            (bs / weight).round().clamp(0.0, 255.0) as u8,
        ]);
        if palette.iter().all(|existing| distance(existing, &color) > 58.0) {
            palette.push(color);
        }
        if palette.len() >= 3 {
            break;
        }
    }

    if palette.is_empty() {
        palette = vec![[255, 55, 95], [126, 72, 220], [30, 130, 160]];
    }

    state
        .palette_cache
        .lock()
        .unwrap()
        .insert(url.clone(), palette.clone());

    Ok(palette)
}

// ---- Spotify (public links, no keys/OAuth) ----
#[tauri::command]
pub fn spotify_status(state: State<'_, AppState>) -> serde_json::Value {
    let auth = crate::spotify::read_spotify_auth(&state);
    let authenticated = crate::spotify::is_authenticated(&state);
    serde_json::json!({ "authenticated": authenticated, "hasCredentials": auth.client_id.is_some() && auth.client_secret.is_some(), "clientId": auth.client_id, "redirectUri": crate::spotify::SPOTIFY_REDIRECT, "scopes": crate::spotify::SCOPES, "accountName": crate::spotify::profile_name(&state) })
}

#[tauri::command]
pub async fn spotify_library(state: State<'_, AppState>) -> Result<Vec<Playlist>, String> { crate::spotify::playlists(&state).await }

#[tauri::command]
pub async fn spotify_playlist(app: AppHandle, state: State<'_, AppState>, playlist_id: String) -> Result<Vec<Track>, String> { crate::spotify::playlist_tracks(&state, &playlist_id, Some(&app)).await }



// ---- Spotify -> YouTube sync (Task 4) ----
#[tauri::command]
pub fn sync_list(state: State<'_, AppState>) -> Vec<crate::sync::SyncLink> {
    crate::sync::read_links(&state)
}

#[tauri::command]
pub fn sync_upsert(state: State<'_, AppState>, link: crate::sync::SyncLink) -> Result<Vec<crate::sync::SyncLink>, String> {
    let mut links = crate::sync::read_links(&state);
    if let Some(existing) = links.iter_mut().find(|l| l.id == link.id) { *existing = link; } else { links.push(link); }
    crate::sync::write_links(&state, &links)?;
    Ok(links)
}

#[tauri::command]
pub fn sync_remove(state: State<'_, AppState>, id: String) -> Result<Vec<crate::sync::SyncLink>, String> {
    let mut links = crate::sync::read_links(&state);
    links.retain(|l| l.id != id);
    crate::sync::write_links(&state, &links)?;
    Ok(links)
}

#[tauri::command]
pub async fn sync_now(app: AppHandle, id: String) -> Result<usize, String> {
    crate::sync::sync_link(&app, &id, true).await
}

// Re-auth with write scope (`https://www.googleapis.com/auth/youtube`).
#[tauri::command]
pub async fn google_refresh_permissions(state: State<'_, AppState>) -> Result<crate::state::AuthStatus, String> {
    auth::login(&state).await
}

#[tauri::command]
pub async fn create_playlist(state: State<'_, AppState>, title: String, description: Option<String>, privacy: String) -> Result<Playlist, String> {
    youtube::create_playlist(&state, title, description, privacy).await
}

#[tauri::command]
pub async fn add_to_playlist(state: State<'_, AppState>, playlist_id: String, video_id: String) -> Result<Option<String>, String> {
    youtube::add_to_playlist(&state, &playlist_id, &video_id).await
}

#[tauri::command]
pub async fn remove_from_playlist(state: State<'_, AppState>, playlist_id: String, playlist_item_id: String) -> Result<(), String> {
    youtube::remove_from_playlist(&state, &playlist_id, &playlist_item_id).await
}

#[tauri::command]
pub async fn find_youtube_video_id(state: State<'_, AppState>, query: String) -> Result<String, String> {
    youtube::find_youtube_video_id(&state, &query).await
}

#[tauri::command]
pub fn spotify_refresh_playlist(state: State<'_, AppState>, id: String) { crate::spotify::refresh_playlist_cache(&state, &id); }
#[tauri::command]
pub fn spotify_redirect_uri() -> String { crate::spotify::SPOTIFY_REDIRECT.to_string() }

#[tauri::command]
pub async fn spotify_login(state: State<'_, AppState>, client_id: String, client_secret: String) -> Result<(), String> { crate::spotify::login(&state, client_id, client_secret).await }

#[tauri::command]
pub async fn spotify_logout(state: State<'_, AppState>) -> Result<(), String> { crate::spotify::logout(&state).await }
#[tauri::command]
pub fn get_supabase_config(state: State<'_, AppState>) -> serde_json::Value { let cfg=state.snapshot_config(); serde_json::json!({ "supabaseUrl": cfg.supabase_url, "supabaseAnonKey": cfg.supabase_anon_key }) }

#[tauri::command]
pub fn set_supabase_config(state: State<'_, AppState>, supabase_url: Option<String>, supabase_anon_key: Option<String>) -> Result<(), String> { let mut cfg=state.snapshot_config(); cfg.supabase_url=supabase_url.filter(|s|!s.trim().is_empty()); cfg.supabase_anon_key=supabase_anon_key.filter(|s|!s.trim().is_empty()); state.save_config(&cfg) }
#[tauri::command]
pub async fn check_update(state: State<'_, AppState>) -> Result<crate::updater::UpdateInfo, String> { crate::updater::check_update(&state.http).await }

#[tauri::command]
pub async fn install_update(app: AppHandle, state: State<'_, AppState>, download_url: String) -> Result<(), String> { crate::updater::install_update(&app, &state.http, &download_url).await }

#[tauri::command]
pub async fn get_lyrics(artist: String, title: String) -> Result<serde_json::Value, String> {
    let artist_c = clean_query(&artist); let title_c = clean_query(&title);
    let client = reqwest::Client::builder().user_agent("AuroraMusic/0.1").build().map_err(|e| e.to_string())?;
    let url = format!("https://lrclib.net/api/get?artist_name={}&track_name={}", urlencoding(&artist_c), urlencoding(&title_c));
    if let Ok(res) = client.get(&url).send().await { if res.status().is_success() { if let Ok(j)=res.json::<serde_json::Value>().await { return Ok(j); } } }
    let q = format!("{} {}", artist_c, title_c);
    let url2 = format!("https://lrclib.net/api/search?q={}", urlencoding(&q));
    if let Ok(res) = client.get(&url2).send().await { if let Ok(arr)=res.json::<Vec<serde_json::Value>>().await { if let Some(first)=arr.into_iter().next() { return Ok(first); } } }
    Ok(serde_json::json!({ "syncedLyrics": null, "plainLyrics": null }))
}

fn clean_query(s: &str) -> String {
    let mut out = s.to_string();
    for marker in ["(official video)","(official music video)","[official video]","[lyrics]","(lyrics)","[audio]","(audio)","official video","official music video","(feat.","(ft.","[feat.","[ft."] {
        let lower = out.to_lowercase(); if let Some(pos) = lower.find(marker) { out.truncate(pos); }
    }
    out.trim().to_string()
}
fn urlencoding(s: &str) -> String { url::form_urlencoded::byte_serialize(s.as_bytes()).collect() }

#[tauri::command]
pub async fn new_releases(state: tauri::State<'_, AppState>, kind: String) -> Result<Vec<serde_json::Value>, String> {
    let client = reqwest::Client::builder().user_agent("AuroraMusic/0.1").build().map_err(|e| e.to_string())?;
    let mut out: Vec<serde_json::Value> = Vec::new();

    // Spotify new-releases when OAuth connected
    if crate::spotify::is_authenticated(&state) {
        if let Ok(json) = crate::spotify::spotify_browse_new_releases(&state).await {
            if let Some(items) = json.pointer("/albums/items").and_then(|a| a.as_array()) {
                for a in items {
                    let cover = a["images"].as_array().and_then(|i| i.first()).and_then(|i| i["url"].as_str()).unwrap_or_default().to_string();
                    let artist = a["artists"].as_array().map(|x| x.iter().filter_map(|y| y["name"].as_str()).collect::<Vec<_>>().join(", ")).unwrap_or_default();
                    out.push(serde_json::json!({ "kind":"album","source":"spotify","id":a["id"].as_str().unwrap_or_default(),"title":a["name"].as_str().unwrap_or_default(),"artist":artist,"cover":cover,"albumType":a["album_type"].as_str().unwrap_or("album") }));
                }
            }
        }
    }

    // Deezer always (no keys)
    if let Ok(res) = client.get("https://api.deezer.com/editorial/0/releases").send().await {
        if let Ok(j) = res.json::<serde_json::Value>().await {
            if let Some(items) = j["data"].as_array() {
                for a in items {
                    let cover = a["cover_medium"].as_str().or_else(|| a["cover"].as_str()).unwrap_or_default().to_string();
                    let id = a["id"].to_string();
                    out.push(serde_json::json!({ "kind":"album","source":"deezer","id":id,"title":a["title"].as_str().unwrap_or_default(),"artist":a["artist"]["name"].as_str().unwrap_or_default(),"cover":cover,"albumType":a["record_type"].as_str().unwrap_or("album") }));
                }
            }
        }
    }
    if let Ok(res) = client.get("https://api.deezer.com/chart/0/tracks").send().await {
        if let Ok(j) = res.json::<serde_json::Value>().await {
            if let Some(items) = j["data"].as_array() {
                for t in items {
                    let cover = t["album"]["cover_medium"].as_str().unwrap_or_default().to_string();
                    let id = t["id"].to_string();
                    out.push(serde_json::json!({ "kind":"track","source":"deezer","id":id,"title":t["title"].as_str().unwrap_or_default(),"artist":t["artist"]["name"].as_str().unwrap_or_default(),"cover":cover,"albumType":"single" }));
                }
            }
        }
    }

    let k = kind.to_lowercase();
    if k.contains("single") { out.retain(|x| x["kind"].as_str() == Some("track") || x["albumType"].as_str().map(|s| s == "single").unwrap_or(false)); }
    else if k.contains("album") { out.retain(|x| x["kind"].as_str() == Some("album")); }
    Ok(out)
}