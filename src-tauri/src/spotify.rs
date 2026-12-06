//! Spotify — DUAL MODE.
//!   Mode 1 "OAuth API": Client ID + Secret + local callback `http://127.0.0.1:43821/callback`,
//!     scopes `playlist-read-private playlist-read-collaborative user-library-read`, refresh_token,
//!     private playlists, no 100 cap. Tokens in `spotify_auth.json`.
//!   Mode 2 "No login": public playlists by URL + optional `sp_dc` session cookie.
//!   `spotify_playlists.json` = user-added links; tracks cache in `playlist_cache`.
//! Playback reuses the YouTube audio engine.

use std::{collections::HashMap, io::{Read, Write}, net::{TcpListener, TcpStream}, path::PathBuf, thread, time::{Duration, Instant}};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use url::Url;
use tauri::Emitter;
use base64::Engine;

use crate::models::{Playlist, Track};
use crate::state::{now_unix, AppState};

const SPOTIFY_API: &str = "https://api.spotify.com/v1";
const SPOTIFY_ANON_TOKEN_ENDPOINT: &str = "https://open.spotify.com/get_access_token?reason=transport&productType=web_player";
const SPOTIFY_OAUTH_AUTH: &str = "https://accounts.spotify.com/authorize";
const SPOTIFY_OAUTH_TOKEN: &str = "https://accounts.spotify.com/api/token";
pub const SCOPES: &str = "playlist-read-private playlist-read-collaborative user-library-read";
pub const SPOTIFY_REDIRECT: &str = "http://127.0.0.1:43821/callback";
const SPOTIFY_CALLBACK_ADDR: &str = "127.0.0.1:43821";
const BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

fn playlists_path(state: &AppState) -> PathBuf { state.auth_path.with_file_name("spotify_playlists.json") }
pub fn spotify_auth_path(state: &AppState) -> PathBuf { state.auth_path.with_file_name("spotify_auth.json") }

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case", default)]
pub struct SpotifyAuth {
    pub client_id: Option<String>,
    pub client_secret: Option<String>,
    pub access_token: Option<String>,
    #[serde(rename = "accessToken")]
    pub web_access_token: Option<String>,
    pub client_token: Option<String>,
    pub refresh_token: Option<String>,
    pub expires_at: Option<i64>,
    pub scope: Option<String>,
    pub sp_dc: Option<String>,
    pub is_anonymous: Option<bool>,
    pub profile: Option<Value>,
}

pub fn read_spotify_auth(state: &AppState) -> SpotifyAuth {
    std::fs::read_to_string(spotify_auth_path(state)).ok().and_then(|r| serde_json::from_str(&r).ok()).unwrap_or_default()
}
fn write_spotify_auth(state: &AppState, auth: &SpotifyAuth) -> Result<(), String> {
    std::fs::write(spotify_auth_path(state), serde_json::to_string_pretty(auth).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

pub fn is_authenticated(state: &AppState) -> bool { read_spotify_auth(state).refresh_token.is_some() }
pub fn has_sp_dc(state: &AppState) -> bool { read_spotify_auth(state).sp_dc.as_deref().map(|s| !s.trim().is_empty()).unwrap_or(false) }

// ---- user-added public playlists ----
pub fn read_user_playlists(state: &AppState) -> Vec<Playlist> { std::fs::read_to_string(playlists_path(state)).ok().and_then(|r| serde_json::from_str(&r).ok()).unwrap_or_default() }
fn write_user_playlists(state: &AppState, playlists: &[Playlist]) -> Result<(), String> { std::fs::write(playlists_path(state), serde_json::to_string_pretty(playlists).map_err(|e| e.to_string())?).map_err(|e| e.to_string()) }

pub fn add_user_playlist(state: &AppState, url: &str) -> Result<Playlist, String> {
    let id = parse_playlist_id(url).ok_or("Не удалось распознать ссылку Spotify. Формат: https://open.spotify.com/playlist/<id>")?;
    let mut list = read_user_playlists(state);
    let playlist = Playlist { id: id.clone(), title: format!("Spotify {}", &id[..id.len().min(6)]), description: url.to_string(), cover: String::new(), track_count: 0 };
    if let Some(existing) = list.iter_mut().find(|p| p.id == id) { *existing = playlist.clone(); } else { list.push(playlist.clone()); }
    write_user_playlists(state, &list)?;
    Ok(playlist)
}
pub fn remove_user_playlist(state: &AppState, id: &str) -> Result<Vec<Playlist>, String> {
    let id = parse_playlist_id(id).unwrap_or_else(|| id.to_string());
    let mut list = read_user_playlists(state); list.retain(|p| p.id != id); write_user_playlists(state, &list)?; Ok(list)
}

// ---- sp_dc ----
pub fn set_sp_dc(state: &AppState, sp_dc: &str) -> Result<(), String> {
    let mut auth = read_spotify_auth(state);
    auth.sp_dc = if sp_dc.trim().is_empty() { None } else { Some(sp_dc.trim().to_string()) };
    auth.web_access_token = None; auth.expires_at = None; write_spotify_auth(state, &auth)?; clear_spotify_track_cache(state); Ok(())
}
pub fn clear_spotify_track_cache(state: &AppState) {
    let dir = state.auth_path.with_file_name("playlist_cache");
    if let Ok(entries) = std::fs::read_dir(&dir) { for e in entries.flatten() { let n = e.file_name().to_string_lossy().to_string(); if n.starts_with("spotify_") && n.ends_with(".json") { let _ = std::fs::remove_file(e.path()); } } }
}
pub fn refresh_playlist_cache(state: &AppState, playlist_id: &str) { let id = parse_playlist_id(playlist_id).unwrap_or_else(|| playlist_id.to_string()); let _ = std::fs::remove_file(state.auth_path.with_file_name("playlist_cache").join(format!("spotify_{}.json", safe(&id)))); }

// ---- OAuth (Mode 1) ----

pub async fn login(state: &AppState, client_id: String, client_secret: String) -> Result<(), String> {
    let mut auth = read_spotify_auth(state);
    auth.client_id = Some(client_id.clone()); auth.client_secret = Some(client_secret.clone()); write_spotify_auth(state, &auth)?;
    let (code, verifier) = tauri::async_runtime::spawn_blocking(move || wait_for_code(&client_id)).await.map_err(|e| e.to_string())??;
    let res = state.http.post(SPOTIFY_OAUTH_TOKEN)
        .form(&[("grant_type","authorization_code"),("code",code.as_str()),("redirect_uri",SPOTIFY_REDIRECT),("code_verifier",verifier.as_str()),("client_id",auth.client_id.as_deref().unwrap_or(""))])
        .send().await.map_err(|e| e.to_string())?;
    let status = res.status(); let json: Value = res.json().await.map_err(|e| e.to_string())?;
    if !status.is_success() { return Err(format!("Spotify token: {}", json["error_description"].as_str().or_else(|| json["error"].as_str()).unwrap_or("ошибка"))); }
    let mut auth = read_spotify_auth(state);
    auth.access_token = json["access_token"].as_str().map(|s| s.to_string());
    auth.refresh_token = json["refresh_token"].as_str().map(|s| s.to_string()).or(auth.refresh_token);
    auth.expires_at = Some(now_unix() + json["expires_in"].as_i64().unwrap_or(3600) - 30);
    auth.scope = json["scope"].as_str().map(|s| s.to_string());
    auth.is_anonymous = Some(false); write_spotify_auth(state, &auth)?;
    Ok(())
}

pub async fn logout(state: &AppState) -> Result<(), String> {
    let auth = read_spotify_auth(state);
    write_spotify_auth(state, &SpotifyAuth { client_id: auth.client_id, client_secret: auth.client_secret, sp_dc: auth.sp_dc, ..Default::default() })
}

fn wait_for_code(client_id: &str) -> Result<(String, String), String> {
    let listener = TcpListener::bind(SPOTIFY_CALLBACK_ADDR).map_err(|e| e.to_string())?; listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let verifier = random_string(64);
    let challenge = { use sha2::Digest; base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(sha2::Sha256::digest(verifier.as_bytes())) };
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

async fn refresh_oauth(state:&AppState)->Result<String,String>{
    let auth=read_spotify_auth(state);
    let rt=auth.refresh_token.clone().ok_or("Spotify: нет refresh_token")?;
    let res=state.http.post(SPOTIFY_OAUTH_TOKEN).form(&[("grant_type","refresh_token"),("refresh_token",rt.as_str()),("client_id",auth.client_id.as_deref().unwrap_or(""))]).send().await.map_err(|e|e.to_string())?;
    let json:Value=res.json().await.unwrap_or(Value::Null);
    if json["error"].as_str()==Some("invalid_grant"){ let mut a=read_spotify_auth(state); a.access_token=None;a.refresh_token=None;let _=write_spotify_auth(state,&a); return Err("Spotify session expired".into()); }
    let access=json["access_token"].as_str().ok_or("refresh failed")?.to_string();
    let mut a=read_spotify_auth(state); a.access_token=Some(access.clone()); a.expires_at=Some(now_unix()+json["expires_in"].as_i64().unwrap_or(3600)-30); if let Some(nr)=json["refresh_token"].as_str(){a.refresh_token=Some(nr.to_string());} write_spotify_auth(state,&a)?; Ok(access)
}

// ---- token resolution ----

async fn access_token(state:&AppState, playlist_id:Option<&str>)->Option<String>{
    let auth=read_spotify_auth(state);
    // OAuth (Mode 1) takes priority
    if auth.refresh_token.is_some() {
        if let (Some(t),Some(exp))=(auth.access_token.clone(),auth.expires_at){ if now_unix()<exp-30 && !t.is_empty(){ return Some(t); } }
        if let Ok(t)=refresh_oauth(state).await{ return Some(t); }
    }
    // sp_dc (Mode 2 strong)
    if let Some(sp_dc)=auth.sp_dc.clone().filter(|s|!s.trim().is_empty()){
        if let (Some(t),Some(exp))=(auth.web_access_token.clone(),auth.expires_at){ if now_unix()<exp-30 && !t.is_empty(){ return Some(t); } }
        if let Ok(t)=web_player_token_with_sp_dc(state,&sp_dc).await{ return Some(t); }
    }
    // anonymous fallback
    if let Ok(t)=anonymous_token(state,playlist_id).await{ return Some(t); }
    None
}

async fn anonymous_token(state:&AppState,_playlist_id:Option<&str>)->Result<String,String>{
    let res=state.http.get(SPOTIFY_ANON_TOKEN_ENDPOINT).header("User-Agent",BROWSER_UA).header("Accept","application/json").header("Referer","https://open.spotify.com/").send().await.map_err(|e|e.to_string())?;
    let json:Value=res.json().await.map_err(|e|e.to_string())?;
    json["accessToken"].as_str().or_else(||json["access_token"].as_str()).map(|s|s.to_string()).ok_or("anon token not found".into())
}

async fn web_player_token_with_sp_dc(state:&AppState,sp_dc:&str)->Result<String,String>{
    let html=state.http.get("https://open.spotify.com/").header("Cookie",format!("sp_dc={sp_dc}")).header("User-Agent",BROWSER_UA).header("Accept","text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8").send().await.map_err(|e|e.to_string())?.text().await.map_err(|e|e.to_string())?;
    let token=extract_access_token(&html).ok_or("accessToken not found")?;
    let expires=extract_expiry_ms(&html).map(|ms|ms/1000).unwrap_or_else(||now_unix()+1800);
    let client_id=extract_session_client_id(&html).or_else(|| extract_client_id(&html)).unwrap_or_else(|| "d8a5ed97cb154abfbc7c4e7dd3d33dd5".to_string());
    let client_token=fetch_client_token(state,&client_id).await.ok();
    let mut a=read_spotify_auth(state);
    a.web_access_token=Some(token.clone()); a.expires_at=Some(expires); a.is_anonymous=Some(false);
    if client_token.is_some() { a.client_token=client_token; }
    if a.client_id.is_none() { a.client_id=Some(client_id.clone()); }
    let _=write_spotify_auth(state,&a); Ok(token)
}

fn extract_session_client_id(html:&str)->Option<String>{
    if let Some(start)=html.find("id=\"session\""){
        let rest=&html[start..];
        if let Some(o)=rest.find('>'){
            let rest=&rest[o+1..];
            if let Some(e)=rest.find("</script>"){
                if let Ok(j)=serde_json::from_str::<Value>(rest[..e].trim()){
                    if let Some(c)=j["clientId"].as_str(){ if !c.is_empty(){ return Some(c.to_string()); } }
                }
            }
        }
    }
    None
}

fn extract_client_id(html:&str)->Option<String>{
    let marker="\"clientId\"";
    let pos=html.find(marker)?;
    let rest=&html[pos+marker.len()..];
    let colon=rest.find(':')?;
    let rest=rest[colon+1..].trim_start();
    let s=rest.strip_prefix('"')?;
    let e=s.find('"')?;
    Some(s[..e].to_string())
}

async fn fetch_client_token(state:&AppState,client_id:&str)->Result<String,String>{
    let body=serde_json::json!({"client_data":{"client_version":"1.2.52.442.g0185086a","client_id":client_id,"js_sdk_data":{"device_brand":"unknown","device_model":"unknown","os":"windows","os_version":"NT 10.0","device_id":"aurora-desktop"}}});
    let res=state.http.post("https://clienttoken.spotify.com/v1/clienttoken").header("Accept","application/json").header("Content-Type","application/json").header("User-Agent",BROWSER_UA).json(&body).send().await.map_err(|e|e.to_string())?;
    let json:Value=res.json().await.map_err(|e|e.to_string())?;
    json["granted_token"]["token"].as_str().or_else(||json["token"].as_str()).map(|s|s.to_string()).ok_or("no client_token".into())
}

fn extract_access_token(html:&str)->Option<String>{
    if let Some(start)=html.find("id=\"session\""){ let rest=&html[start..]; if let Some(o)=rest.find('>'){ let rest=&rest[o+1..]; if let Some(e)=rest.find("</script>"){ if let Ok(j)=serde_json::from_str::<Value>(rest[..e].trim()){ if let Some(t)=j["accessToken"].as_str(){ if !t.is_empty(){ return Some(t.to_string()); } } } } } }
    let marker="\"accessToken\""; let pos=html.find(marker)?; let rest=&html[pos+marker.len()..]; let colon=rest.find(':')?; let rest=rest[colon+1..].trim_start(); let s=rest.strip_prefix('"')?; let e=s.find('"')?; Some(s[..e].to_string())
}
fn extract_expiry_ms(html:&str)->Option<i64>{ let marker="\"accessTokenExpirationTimestampMs\""; let pos=html.find(marker)?; let rest=&html[pos+marker.len()..]; let colon=rest.find(':')?; let num:String=rest[colon+1..].trim_start().chars().take_while(|c|c.is_ascii_digit()).collect(); num.parse().ok() }

async fn spotify_get_auth(state:&AppState,url:&str,token:Option<&str>)->Result<Value,String>{
    let mut req=state.http.get(url).header("User-Agent",BROWSER_UA).header("Accept","application/json").header("app-platform","WebPlayer").header("spotify-app-version","1.2.52.442.g0185086a").header("Origin","https://open.spotify.com").header("Referer","https://open.spotify.com/"); if let Some(t)=token{ req=req.bearer_auth(t); }
    if let Some(ct)=read_spotify_auth(state).client_token{ req=req.header("client-token",ct); }
    let res=req.send().await.map_err(|e|e.to_string())?; let status=res.status(); let json:Value=res.json().await.map_err(|e|e.to_string())?;
    if !status.is_success(){ return Err(format!("Spotify {}: {}",status.as_u16(),json["error"]["message"].as_str().unwrap_or("ошибка"))); } Ok(json)
}

// ---- playlists ----

pub async fn playlists(state:&AppState)->Result<Vec<Playlist>,String>{
    let mut list=read_user_playlists(state);
    let token=access_token(state,None).await;
    if let Some(token)=token{
        let mut seen:std::collections::HashSet<String>=list.iter().map(|p|p.id.clone()).collect();
        if is_authenticated(state){
            // OAuth Mode 1: own playlists incl. private
            let mut url=format!("{SPOTIFY_API}/me/playlists?limit=50");
            loop { match spotify_get_auth(state,&url,Some(token.as_str())).await { Ok(json)=>{ if let Some(items)=json["items"].as_array(){ for item in items { let id=item["id"].as_str().unwrap_or_default().to_string(); if id.is_empty()||!seen.insert(id.clone()){continue;} let cover=item["images"].as_array().and_then(|a|a.first()).and_then(|i|i["url"].as_str()).unwrap_or_default().to_string(); list.push(Playlist{ id, title:item["name"].as_str().unwrap_or("Плейлист").to_string(), description:item["description"].as_str().unwrap_or_default().to_string(), cover, track_count:item["tracks"]["total"].as_u64().unwrap_or(0) as u32 }); } } match json["next"].as_str(){Some(n) if !n.is_empty()=>url=n.to_string(),_=>break} } Err(_)=>break } }
        } else if has_sp_dc(state){
            // Mode 2 + sp_dc: own playlists too
            let mut url=format!("{SPOTIFY_API}/me/playlists?limit=50");
            loop { match spotify_get_auth(state,&url,Some(token.as_str())).await { Ok(json)=>{ if let Some(items)=json["items"].as_array(){ for item in items { let id=item["id"].as_str().unwrap_or_default().to_string(); if id.is_empty()||!seen.insert(id.clone()){continue;} let cover=item["images"].as_array().and_then(|a|a.first()).and_then(|i|i["url"].as_str()).unwrap_or_default().to_string(); list.push(Playlist{ id, title:item["name"].as_str().unwrap_or("Плейлист").to_string(), description:item["description"].as_str().unwrap_or_default().to_string(), cover, track_count:item["tracks"]["total"].as_u64().unwrap_or(0) as u32 }); } } match json["next"].as_str(){Some(n) if !n.is_empty()=>url=n.to_string(),_=>break} } Err(_)=>break } }
        }
        // best-effort refresh linked metadata
        let mut refreshed=Vec::new(); let mut idx=0; for p in list.drain(..){ let mut p=p; if idx<200{ if let Ok(json)=spotify_get_auth(state,&format!("{SPOTIFY_API}/playlists/{}",p.id),Some(token.as_str())).await { p.title=json["name"].as_str().unwrap_or(&p.title).to_string(); p.track_count=json["tracks"]["total"].as_u64().or_else(||json["items"]["total"].as_u64()).unwrap_or(p.track_count as u64) as u32; } } refreshed.push(p); idx+=1; }
        return Ok(refreshed);
    }
    Ok(list)
}

pub async fn playlist_tracks(state:&AppState,playlist_id:&str,app:Option<&tauri::AppHandle>)->Result<Vec<Track>,String>{
    let id=parse_playlist_id(playlist_id).unwrap_or_else(||playlist_id.to_string());
    let cache=state.auth_path.with_file_name("playlist_cache").join(format!("spotify_{}.json",safe(&id)));
    let cached:Option<Vec<Track>>=std::fs::read_to_string(&cache).ok().and_then(|r|serde_json::from_str(&r).ok());
    match fetch_tracks(state,&id,app,playlist_id).await {
        Ok(tracks)=>{ let _=std::fs::create_dir_all(cache.parent().unwrap()); let _=std::fs::write(&cache,serde_json::to_string(&tracks).unwrap_or_default()); Ok(tracks) }
        Err(e)=>{ if e.contains("sp_dc") { Err(e) } else { cached.ok_or(e) } },
    }
}

async fn fetch_tracks(state:&AppState,id:&str,app:Option<&tauri::AppHandle>,orig:&str)->Result<Vec<Track>,String>{
    let token=access_token(state,Some(id)).await;
    let sp_dc=has_sp_dc(state);
    const SP_DC_STALE:&str="Cookie sp_dc устарела или недействительна — обновите её в настройках";

    // Primary: /items (new `item` + `track`), full pagination.
    match fetch_tracks_items(state,id,token.as_deref(),app,orig,"items").await {
        Ok(t) if !t.is_empty()=>return Ok(t),
        Ok(_)=>{}
        Err(e)=>{
            // 401/403 with sp_dc: NEVER silently truncate to 100 via embed.
            if is_auth_err(&e){ if sp_dc{ return Err(SP_DC_STALE.into()); } }
            // /items 404 -> /tracks fallback
            match fetch_tracks_items(state,id,token.as_deref(),app,orig,"tracks").await {
                Ok(t) if !t.is_empty()=>return Ok(t),
                Err(e2)=>{ if is_auth_err(&e2) && sp_dc { return Err(SP_DC_STALE.into()); } }
                _=>{}
            }
            return fetch_tracks_embed(state,id).await;
        }
    }

    // /items empty -> /tracks fallback
    match fetch_tracks_items(state,id,token.as_deref(),app,orig,"tracks").await {
        Ok(t) if !t.is_empty()=>return Ok(t),
        Err(e)=>{ if is_auth_err(&e) && sp_dc { return Err(SP_DC_STALE.into()); } }
        _=>{}
    }
    fetch_tracks_embed(state,id).await
}

fn is_auth_err(e:&str)->bool{ e.contains("Spotify 401")||e.contains("Spotify 403")||e.contains("401")||e.contains("403") }

async fn fetch_tracks_items(state:&AppState,id:&str,token:Option<&str>,app:Option<&tauri::AppHandle>,orig:&str,endpoint:&str)->Result<Vec<Track>,String>{
    let mut tracks:Vec<Track>=Vec::new(); let mut offset:usize=0; let mut total:Option<u64>=None; let mut has_more=true;
    while has_more {
        let url=format!("{SPOTIFY_API}/playlists/{id}/{endpoint}?offset={offset}&limit=100");
        let json=spotify_get_auth(state,&url,token).await?;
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
        // `track`==null (deleted/unavailable) safe; new `item` field + `track`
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

async fn fetch_tracks_embed(state:&AppState,id:&str)->Result<Vec<Track>,String>{
    let html=state.http.get(format!("https://open.spotify.com/embed/playlist/{id}")).header("User-Agent",BROWSER_UA).send().await.map_err(|e|e.to_string())?.text().await.map_err(|e|e.to_string())?;
    // reuse JSON scan
    let mut tracks=Vec::new();
    if let Some(json)=extract_embed_json(&html){ let cands=[json.pointer("/props/pageProps/state/data/entity/tracks/items"),json.pointer("/props/pageProps/state/data/entity/trackList"),json.pointer("/tracks/items"),json.pointer("/trackList")]; for c in cands.into_iter().flatten(){ if let Some(arr)=c.as_array(){ for item in arr { let title=item["title"].as_str().or_else(||item["name"].as_str()).unwrap_or_default().to_string(); if title.is_empty(){continue;} let artist=item["subtitle"].as_str().map(|s|s.to_string()).or_else(||item["artists"].as_array().map(|a|a.iter().filter_map(|x|x["name"].as_str()).collect::<Vec<_>>().join(", "))).unwrap_or_default(); tracks.push(Track{id:format!("spotify::{artist}::{title}"),title,artist,album:String::new(),cover:String::new(),duration:(item["duration"].as_u64().or_else(||item["duration_ms"].as_u64()).unwrap_or(0)/1000) as u32,..Default::default()}); } } if !tracks.is_empty(){break;} } }
    if tracks.is_empty(){Err("embed: no tracks".into())}else{Ok(tracks)}
}
fn extract_embed_json(html:&str)->Option<Value>{ if let Some(s)=html.find("id=\"__NEXT_DATA__\""){let rest=&html[s..];if let Some(o)=rest.find('>'){let open=o+1;let end=rest[open..].find("</script>")?+open;if let Ok(j)=serde_json::from_str::<Value>(rest[open..end].trim()){return Some(j);}}} None }

pub async fn snapshot_id(state:&AppState,playlist_id:&str)->Result<String,String>{
    let id=parse_playlist_id(playlist_id).unwrap_or_else(||playlist_id.to_string());
    let token=access_token(state,Some(&id)).await;
    if let Ok(json)=spotify_get_auth(state,&format!("{SPOTIFY_API}/playlists/{id}?fields=snapshot_id"),token.as_deref()).await { if let Some(s)=json["snapshot_id"].as_str(){ if !s.is_empty(){return Ok(s.to_string());}}}
    // fallback hash
    let tracks=fetch_tracks_embed(state,&id).await.unwrap_or_default(); let mut h:u64=0xcbf29ce484222325; for t in &tracks{ for b in format!("{}::{}",t.artist,t.title).bytes(){h^=b as u64;h=h.wrapping_mul(0x100000001b3);} } Ok(format!("hash:{h:016x}"))
}

pub fn parse_playlist_id(url:&str)->Option<String>{
    let url=url.trim(); if url.is_empty(){return None;}
    if let Some(rest)=url.strip_prefix("spotify:playlist:"){return Some(rest.split(|c|c=='?'||c=='&').next().unwrap_or(rest).to_string());}
    if let Some(idx)=url.find("/playlist/"){ let rest=&url[idx+"/playlist/".len()..]; let id=rest.split(|c|c=='/'||c=='?'||c=='&').next().unwrap_or("").to_string(); if !id.is_empty(){return Some(id);} }
    if url.chars().all(|c|c.is_alphanumeric())&&url.len()>=10{return Some(url.to_string());} None
}
fn safe(id:&str)->String{id.chars().map(|c|if c.is_alphanumeric()||c=='-'||c=='_'{c}else{'_'}).collect()}
