//! Spotify — OFFICIAL OAuth 2.0 API ONLY.
//! No `sp_dc`, no public-link mode, no embed scraping, no clienttoken.
//!   local callback `http://127.0.0.1:43821/callback`, PKCE,
//!   scopes `playlist-read-private playlist-read-collaborative user-library-read`,
//!   `access_token` + `refresh_token` in `spotify_auth.json`, auto refresh,
//!   `GET /v1/me/playlists?limit=50`, `GET /v1/playlists/{id}/items?offset=N&limit=100`
//!   (`item` + `track`, fallback `/tracks`, full `next` pagination, no 100 cap).
//! Playback reuses the YouTube audio engine. `spotify::artist::title` ids resolve on YouTube.

use std::{collections::HashMap, io::{Read, Write}, net::{TcpListener, TcpStream}, path::PathBuf, thread, time::{Duration, Instant}};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter};
use url::Url;

use crate::models::{Playlist, Track};
use crate::state::{now_unix, AppState};

const SPOTIFY_API: &str = "https://api.spotify.com/v1";
const SPOTIFY_OAUTH_AUTH: &str = "https://accounts.spotify.com/authorize";
const SPOTIFY_OAUTH_TOKEN: &str = "https://accounts.spotify.com/api/token";
pub const SCOPES: &str = "playlist-read-private playlist-read-collaborative user-library-read";
pub const SPOTIFY_REDIRECT: &str = "http://127.0.0.1:43821/callback";
const SPOTIFY_CALLBACK_ADDR: &str = "127.0.0.1:43821";
const BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

pub fn spotify_auth_path(state: &AppState) -> PathBuf { state.auth_path.with_file_name("spotify_auth.json") }

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", default)]
pub struct SpotifyAuth {
    pub client_id: Option<String>,
    pub client_secret: Option<String>,
    pub access_token: Option<String>,
    pub refresh_token: Option<String>,
    pub expires_at: Option<i64>,
    pub scope: Option<String>,
    pub profile: Option<Value>,
}

pub fn read_spotify_auth(state: &AppState) -> SpotifyAuth {
    std::fs::read_to_string(spotify_auth_path(state)).ok().and_then(|r| serde_json::from_str(&r).ok()).unwrap_or_default()
}
fn write_spotify_auth(state: &AppState, auth: &SpotifyAuth) -> Result<(), String> {
    std::fs::write(spotify_auth_path(state), serde_json::to_string_pretty(auth).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

pub fn is_authenticated(state: &AppState) -> bool { read_spotify_auth(state).refresh_token.is_some() }

pub fn profile_name(state: &AppState) -> Option<String> {
    read_spotify_auth(state).profile.as_ref().and_then(|p| p["display_name"].as_str().or_else(|| p["id"].as_str()).map(|s| s.to_string()))
}

// ---- OAuth 2.0 ----

pub async fn login(state: &AppState, client_id: String, client_secret: String) -> Result<(), String> {
    let mut auth = read_spotify_auth(state);
    auth.client_id = Some(client_id.clone()); auth.client_secret = Some(client_secret.clone()); write_spotify_auth(state, &auth)?;
    let (code, verifier) = tauri::async_runtime::spawn_blocking(move || wait_for_code(&client_id)).await.map_err(|e| e.to_string())??;
    let client_id = auth.client_id.clone().unwrap_or_default();
    let res = state.http.post(SPOTIFY_OAUTH_TOKEN)
        .form(&[("grant_type","authorization_code"),("code",code.as_str()),("redirect_uri",SPOTIFY_REDIRECT),("code_verifier",verifier.as_str()),("client_id",client_id.as_str())])
        .send().await.map_err(|e| e.to_string())?;
    let status = res.status(); let json: Value = res.json().await.map_err(|e| e.to_string())?;
    if !status.is_success() { return Err(format!("Spotify token: {}", json["error_description"].as_str().or_else(|| json["error"].as_str()).unwrap_or("ошибка"))); }
    let mut auth = read_spotify_auth(state);
    auth.access_token = json["access_token"].as_str().map(|s| s.to_string());
    auth.refresh_token = json["refresh_token"].as_str().map(|s| s.to_string()).or(auth.refresh_token);
    auth.expires_at = Some(now_unix() + json["expires_in"].as_i64().unwrap_or(3600) - 30);
    auth.scope = json["scope"].as_str().map(|s| s.to_string()); write_spotify_auth(state, &auth)?;
    if let Ok(profile) = spotify_get(state, "/me").await { let mut a = read_spotify_auth(state); a.profile = Some(profile); let _ = write_spotify_auth(state, &a); }
    Ok(())
}

pub async fn logout(state: &AppState) -> Result<(), String> {
    let auth = read_spotify_auth(state);
    write_spotify_auth(state, &SpotifyAuth { client_id: auth.client_id, client_secret: auth.client_secret, ..Default::default() })
}

fn wait_for_code(client_id: &str) -> Result<(String, String), String> {
    let listener = TcpListener::bind(SPOTIFY_CALLBACK_ADDR).map_err(|e| e.to_string())?; listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let verifier = random_string(64);
    let challenge = { use sha2::Digest; base64::Engine::encode(&base64::engine::general_purpose::URL_SAFE_NO_PAD, sha2::Sha256::digest(verifier.as_bytes())) };
    let csrf = random_string(28);
    let mut url = Url::parse(SPOTIFY_OAUTH_AUTH).map_err(|e| e.to_string())?;
    url.query_pairs_mut().append_pair("client_id", client_id).append_pair("response_type","code").append_pair("redirect_uri",SPOTIFY_REDIRECT).append_pair("scope",SCOPES).append_pair("state",&csrf).append_pair("code_challenge",&challenge).append_pair("code_challenge_method","S256");
    open::that(url.as_str()).map_err(|e| format!("Не удалось открыть браузер: {e}"))?;
    let deadline = Instant::now() + Duration::from_secs(180);
    loop {
        if Instant::now() > deadline { return Err("Время авторизации Spotify истекло.".into()); }
        match listener.accept() {
            Ok((mut stream, _)) => { let _ = stream.set_read_timeout(Some(Duration::from_secs(4))); let mut buf=[0u8;8192]; let n=stream.read(&mut buf).unwrap_or(0); let req=String::from_utf8_lossy(&buf[..n]); let target=req.lines().next().and_then(|l|l.split_whitespace().nth(1)).unwrap_or("/"); let path=target.split('?').next().unwrap_or("/");
                if !path.starts_with("/callback") { respond(&mut stream,"404 Not Found","not found"); continue; }
                if let Ok(parsed)=Url::parse(&format!("http://{SPOTIFY_CALLBACK_ADDR}{target}")) { let params:HashMap<String,String>=parsed.query_pairs().into_owned().collect();
                    if let Some(error)=params.get("error"){ respond(&mut stream,"200 OK","Spotify отменён."); return Err(format!("Spotify: {error}")); }
                    if let (Some(code),Some(state))=(params.get("code"),params.get("state")){ if state!=&csrf{ respond(&mut stream,"400 Bad Request","state mismatch"); return Err("OAuth state mismatch".into()); } respond(&mut stream,"200 OK","Spotify подключён."); return Ok((code.clone(), verifier)); }
                }
                respond(&mut stream,"404 Not Found","ожидается redirect"); }
            Err(ref e) if e.kind()==std::io::ErrorKind::WouldBlock => thread::sleep(Duration::from_millis(120)),
            Err(e) => return Err(format!("callback-сервер: {e}")),
        }
    }
}

fn respond(stream:&mut TcpStream,status:&str,body:&str){ let r=format!("HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n{body}",body.as_bytes().len()); let _=stream.write_all(r.as_bytes()); let _=stream.flush(); }
fn random_string(len:usize)->String{ const C:&[u8]=b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"; let mut rng=rand::thread_rng(); (0..len).map(|_|C[rand::Rng::gen_range(&mut rng,0..C.len())] as char).collect() }

async fn access_token(state:&AppState)->Result<String,String>{
    let auth=read_spotify_auth(state);
    if let (Some(t),Some(exp))=(auth.access_token.clone(),auth.expires_at){ if now_unix()<exp-30 && !t.is_empty(){ return Ok(t); } }
    refresh_oauth(state).await
}

async fn refresh_oauth(state:&AppState)->Result<String,String>{
    let auth=read_spotify_auth(state);
    let rt=auth.refresh_token.clone().ok_or("Spotify: нет refresh_token")?;
    let client_id=auth.client_id.clone().unwrap_or_default();
    let res=state.http.post(SPOTIFY_OAUTH_TOKEN).form(&[("grant_type","refresh_token"),("refresh_token",rt.as_str()),("client_id",client_id.as_str())]).send().await.map_err(|e|e.to_string())?;
    let json:Value=res.json().await.unwrap_or(Value::Null);
    if json["error"].as_str()==Some("invalid_grant"){ let mut a=read_spotify_auth(state); a.access_token=None;a.refresh_token=None;let _=write_spotify_auth(state,&a); return Err("Spotify session expired".into()); }
    let access=json["access_token"].as_str().ok_or("refresh failed")?.to_string();
    let mut a=read_spotify_auth(state); a.access_token=Some(access.clone()); a.expires_at=Some(now_unix()+json["expires_in"].as_i64().unwrap_or(3600)-30); if let Some(nr)=json["refresh_token"].as_str(){a.refresh_token=Some(nr.to_string());} write_spotify_auth(state,&a)?; Ok(access)
}

async fn spotify_get(state:&AppState,path_or_url:&str)->Result<Value,String>{ let token=access_token(state).await.ok(); let url=if path_or_url.starts_with("http"){path_or_url.to_string()}else{format!("{SPOTIFY_API}{path_or_url}")}; spotify_get_auth(state,&url,token.as_deref()).await }
async fn spotify_get_auth(state:&AppState,url:&str,token:Option<&str>)->Result<Value,String>{
    let mut req=state.http.get(url).header("User-Agent",BROWSER_UA).header("Accept","application/json").header("app-platform","WebPlayer").header("Origin","https://open.spotify.com").header("Referer","https://open.spotify.com/"); if let Some(t)=token{ req=req.bearer_auth(t); }
    let res=req.send().await.map_err(|e|e.to_string())?; let status=res.status(); let json:Value=res.json().await.map_err(|e|e.to_string())?;
    if !status.is_success(){ return Err(format!("Spotify {}: {}",status.as_u16(),json["error"]["message"].as_str().unwrap_or("ошибка"))); } Ok(json)
}

// ---- playlists ----

pub async fn playlists(state:&AppState)->Result<Vec<Playlist>,String>{
    let token=access_token(state).await?;
    let mut list=Vec::new(); let mut seen=std::collections::HashSet::new();
    let mut url=format!("{SPOTIFY_API}/me/playlists?limit=50");
    loop { match spotify_get_auth(state,&url,Some(token.as_str())).await { Ok(json)=>{ if let Some(items)=json["items"].as_array(){ for item in items { let id=item["id"].as_str().unwrap_or_default().to_string(); if id.is_empty()||!seen.insert(id.clone()){continue;} let cover=item["images"].as_array().and_then(|a|a.first()).and_then(|i|i["url"].as_str()).unwrap_or_default().to_string(); list.push(Playlist{ id, title:item["name"].as_str().unwrap_or("Плейлист").to_string(), description:item["description"].as_str().unwrap_or_default().to_string(), cover, track_count:item["tracks"]["total"].as_u64().or_else(||item["items"]["total"].as_u64()).unwrap_or(0) as u32 }); } } match json["next"].as_str(){Some(n) if !n.is_empty()=>url=n.to_string(),_=>break} } Err(_)=>break } }
    Ok(list)
}

pub async fn playlist_tracks(state:&AppState,playlist_id:&str,app:Option<&AppHandle>)->Result<Vec<Track>,String>{
    let id=playlist_id.to_string();
    let cache=state.auth_path.with_file_name("playlist_cache").join(format!("spotify_{}.json",safe(&id)));
    let cached:Option<Vec<Track>>=std::fs::read_to_string(&cache).ok().and_then(|r|serde_json::from_str(&r).ok());
    match fetch_tracks(state,&id,app,playlist_id).await {
        Ok(tracks)=>{ if let Some(parent)=cache.parent(){ let _=std::fs::create_dir_all(parent); } let _=std::fs::write(&cache,serde_json::to_string(&tracks).unwrap_or_default()); Ok(tracks) }
        Err(e)=>cached.ok_or(e),
    }
}

pub fn refresh_playlist_cache(state:&AppState,playlist_id:&str){ let _=std::fs::remove_file(state.auth_path.with_file_name("playlist_cache").join(format!("spotify_{}.json",safe(playlist_id)))); }

async fn fetch_tracks(state:&AppState,id:&str,app:Option<&AppHandle>,orig:&str)->Result<Vec<Track>,String>{
    let token=access_token(state).await?;
    if let Ok(t)=fetch_tracks_items(state,id,token.as_str(),app,orig,"items").await { if !t.is_empty(){ return Ok(t); } }
    fetch_tracks_items(state,id,token.as_str(),app,orig,"tracks").await
}

async fn fetch_tracks_items(state:&AppState,id:&str,token:&str,app:Option<&AppHandle>,orig:&str,endpoint:&str)->Result<Vec<Track>,String>{
    let mut tracks:Vec<Track>=Vec::new(); let mut offset:usize=0; let mut total:Option<u64>=None; let mut has_more=true;
    while has_more {
        let url=format!("{SPOTIFY_API}/playlists/{id}/{endpoint}?offset={offset}&limit=100");
        let json=spotify_get_auth(state,&url,Some(token)).await?;
        if total.is_none(){ total=json["total"].as_u64(); }
        let items=json["items"].as_array().cloned().unwrap_or_default(); let page_len=items.len(); let before=tracks.len();
        collect_items(Some(&items),&mut tracks);
        if let Some(app)=app { let _=app.emit("playlist-page",serde_json::json!({"playlist_id":orig,"tracks":tracks[before..].to_vec(),"loaded":tracks.len(),"total":total})); }
        let next_present=!json["next"].is_null()&&!json["next"].as_str().unwrap_or("").is_empty();
        if !next_present||page_len==0{has_more=false;}else{offset+=100;}
    }
    Ok(tracks)
}

fn collect_items(items:Option<&Vec<Value>>,tracks:&mut Vec<Track>){
    if let Some(items)=items { for item in items {
        let t= if !item["track"].is_null(){ &item["track"] } else if !item["item"].is_null(){ &item["item"] } else { &Value::Null };
        if t.is_null()||t["is_local"].as_bool().unwrap_or(false){continue;}
        let title=t["name"].as_str().or_else(||t["title"].as_str()).unwrap_or_default().to_string(); if title.is_empty(){continue;}
        let artist=t["artists"].as_array().map(|a|a.iter().filter_map(|x|x["name"].as_str()).collect::<Vec<_>>().join(", ")).unwrap_or_default();
        let album=t["album"]["name"].as_str().unwrap_or_default().to_string();
        let cover=t["album"]["images"].as_array().and_then(|a|a.last().or_else(||a.first())).and_then(|i|i["url"].as_str()).unwrap_or_default().to_string();
        let duration=(t["duration_ms"].as_u64().unwrap_or(0)/1000) as u32;
        tracks.push(Track{ id:format!("spotify::{artist}::{title}"), title, artist, album, cover, duration, ..Default::default() });
    } }
}

pub async fn snapshot_id(state:&AppState,playlist_id:&str)->Result<String,String>{
    let token=access_token(state).await.ok();
    if let Ok(json)=spotify_get_auth(state,&format!("{SPOTIFY_API}/playlists/{playlist_id}?fields=snapshot_id"),token.as_deref()).await { if let Some(s)=json["snapshot_id"].as_str(){ if !s.is_empty(){return Ok(s.to_string());}}}
    Err("no snapshot_id".into())
}

fn safe(id:&str)->String{id.chars().map(|c|if c.is_alphanumeric()||c=='-'||c=='_'{c}else{'_'}).collect()}

/// GET /v1/browse/new-releases?limit=30 (OAuth).
pub async fn spotify_browse_new_releases(state: &AppState) -> Result<Value, String> {
    let token = access_token(state).await.ok();
    spotify_get_auth(state, &format!("{SPOTIFY_API}/browse/new-releases?limit=30"), token.as_deref()).await
}


/// Public Spotify GET for wave_engine (best-effort; errors bubble up).
pub async fn spotify_get_public(state: &AppState, url: &str) -> Result<Value, String> {
    let token = access_token(state).await.ok();
    spotify_get_auth(state, url, token.as_deref()).await
}


