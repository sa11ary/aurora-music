//! Smart Playlists — dynamic local auto-playlists + user rules (`smart_playlists.json`).
use serde::{Deserialize, Serialize};
use tauri::State;
use crate::models::{Playlist, Track};
use crate::state::AppState;

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all="camelCase",default)]
pub struct SmartPlaylist {
    pub id:String, pub name:String, pub days:i32, pub min_plays:i32, pub only_liked:bool, pub artist_filter:String, pub limit:usize, pub sort:String, #[serde(default)] pub builtin:bool,
}

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all="camelCase",default)]
struct ListeningRec { at:i64, artist:String, title:String, track_id:String, kind:String, wave:bool }

fn key(artist:&str,title:&str)->String{ format!("{}::{}",artist.trim().to_lowercase(),title.trim().to_lowercase()) }
fn path(state:&AppState)->std::path::PathBuf{ state.auth_path.with_file_name("smart_playlists.json") }
fn read_custom(state:&AppState)->Vec<SmartPlaylist>{ std::fs::read_to_string(path(state)).ok().and_then(|r|serde_json::from_str(&r).ok()).unwrap_or_default() }
fn write_custom(state:&AppState,v:&[SmartPlaylist])->Result<(),String>{ let p=path(state); if let Some(parent)=p.parent(){let _=std::fs::create_dir_all(parent);} std::fs::write(p,serde_json::to_string_pretty(v).map_err(|e|e.to_string())?).map_err(|e|e.to_string()) }

fn listening(state:&AppState)->Vec<ListeningRec>{ let p=state.auth_path.with_file_name("listening_stats.json"); std::fs::read_to_string(p).ok().and_then(|r|serde_json::from_str(&r).ok()).unwrap_or_default() }
fn wave_liked(state:&AppState)->Vec<(String,String)>{ let p=state.auth_path.with_file_name("wave_profile.json"); let j:serde_json::Value=std::fs::read_to_string(p).ok().and_then(|r|serde_json::from_str(&r).ok()).unwrap_or_default(); j["likedTracks"].as_array().cloned().unwrap_or_default().into_iter().map(|x|(x["artist"].as_str().unwrap_or_default().to_string(),x["title"].as_str().unwrap_or_default().to_string())).collect() }

fn builtins()->Vec<SmartPlaylist>{
    vec![
        SmartPlaylist{id:"smart-weekly".into(),name:"Заезженные за неделю".into(),days:7,min_plays:1,only_liked:false,artist_filter:String::new(),limit:50,sort:"count".into(),builtin:true},
        SmartPlaylist{id:"smart-fresh-likes".into(),name:"Свежие лайки".into(),days:0,min_plays:0,only_liked:true,artist_filter:String::new(),limit:50,sort:"recent".into(),builtin:true},
        SmartPlaylist{id:"smart-forgotten".into(),name:"Забытые хиты".into(),days:30,min_plays:3,only_liked:false,artist_filter:String::new(),limit:50,sort:"recent".into(),builtin:true},
        SmartPlaylist{id:"smart-drive".into(),name:"Драйв и энергия".into(),days:90,min_plays:1,only_liked:false,artist_filter:String::new(),limit:50,sort:"count".into(),builtin:true},
    ]
}

fn mk_track(artist:&str,title:&str,id:&str)->Track{ Track{ id: if !id.is_empty(){id.to_string()}else{format!("spotify::{artist}::{title}")}, title:title.to_string(), artist:artist.to_string(), album:String::new(), cover:String::new(), duration:0, playlist_item_id:None } }

fn energy(t:&(String,String,i32,i64,bool,bool))->bool{ let s=format!("{} {}",t.0,t.1).to_lowercase(); let kw=["drive","energy","dance","rock","pop","electronic","hip-hop","fast","party","fire","power","remix","club","rave","running","workout","бодр","драйв","энерг","танц","рок","поп","клуб","вечеринка","трениров","быстр","энергия","музыка"]; kw.iter().any(|k|s.contains(k)) || t.2>=3 || t.4 || t.5 }

fn eval_rule(rule:&SmartPlaylist, recs:&[ListeningRec], liked:&[(String,String)], id:&str)->Vec<Track>{
    let now=crate::state::now_unix(); let days=match id { "smart-weekly"=>7, "smart-forgotten"=>30, "smart-drive"=>90, _=>rule.days }.max(0); let since=if days>0{now-(days as i64)*86400}else{0};
    let mut map:std::collections::HashMap<String,(String,String,i32,i64,bool,bool,String)>=std::collections::HashMap::new();
    for r in recs { if r.artist.trim().is_empty()||r.title.trim().is_empty(){continue;} let k=key(&r.artist,&r.title); let e=map.entry(k).or_insert((r.artist.clone(),r.title.clone(),0,0,false,false,r.track_id.clone())); let counted=matches!(r.kind.as_str(),"listening"|"completed"|"like"); if counted{e.2+=1;} e.3=e.3.max(r.at); e.4|=r.kind=="like"; e.5|=r.kind=="completed"; if e.6.is_empty(){e.6=r.track_id.clone();} }
    for (a,t) in liked { let k=key(a,t); let e=map.entry(k).or_insert((a.clone(),t.clone(),0,0,false,false,format!("spotify::{a}::{t}"))); e.4=true; if e.3==0{e.3=now;} }

    let mut rows:Vec<(String,String,i32,i64,bool,bool)>=Vec::new();
    let mut track_ids:std::collections::HashMap<String,String>=std::collections::HashMap::new();
    for (k,x) in map { track_ids.insert(k,x.6.clone()); rows.push((x.0,x.1,x.2,x.3,x.4,x.5)); }
    let min_plays=match id {"smart-forgotten"=>3,_=>rule.min_plays}.max(0); let only_liked=if id=="smart-fresh-likes"{true}else{rule.only_liked}; let artist_filter=rule.artist_filter.trim().to_lowercase(); let limit=match id {"smart-fresh-likes"=>50,_=> if rule.limit==0{50}else{rule.limit}};
    rows.retain(|r| if id=="smart-weekly" { r.3>=now-7*86400 } else if id=="smart-forgotten" { r.2>=3 && r.3>0 && r.3<now-30*86400 } else if id=="smart-drive" { r.3==0 || r.3>=now-90*86400 } else { true });
    if id=="smart-drive" { rows.retain(energy); }
    if since>0 && id!="smart-forgotten" { rows.retain(|r|r.3==0 || r.3>=since); }
    if min_plays>0 { rows.retain(|r|r.2>=min_plays); }
    if only_liked { rows.retain(|r|r.4); }
    if !artist_filter.is_empty(){ rows.retain(|r|r.0.to_lowercase().contains(&artist_filter)); }

    match id { "smart-fresh-likes"=>rows.sort_by(|a,b|b.3.cmp(&a.3)), _ if rule.sort=="recent"=>rows.sort_by(|a,b|b.3.cmp(&a.3)), _ if rule.sort=="alphabetical"=>rows.sort_by(|a,b|a.1.cmp(&b.1).then(a.0.cmp(&b.0))), _=>rows.sort_by(|a,b|b.2.cmp(&a.2).then(b.3.cmp(&a.3))) }
    rows.into_iter().take(limit).map(|r| { let track_id=track_ids.get(&key(&r.0,&r.1)).cloned().unwrap_or_default(); mk_track(&r.0,&r.1,&track_id) }).collect()
}

#[tauri::command]
pub fn smart_playlists(state:State<'_,AppState>)->Vec<Playlist>{ let mut all=builtins(); all.extend(read_custom(&state)); all.into_iter().map(|p|Playlist{id:p.id,title:p.name,description:if p.builtin{"Авто-плейлист".into()}else{"Умный плейлист".into()},cover:String::new(),track_count:0}).collect() }

#[tauri::command]
pub fn smart_create_playlist(state:State<'_,AppState>, name:String, days:i32, min_plays:i32, only_liked:bool, artist_filter:String, limit:usize, sort:String)->Result<Playlist,String>{
    let mut all=read_custom(&state); let id=format!("smart-custom-{}",crate::state::now_unix()); let p=SmartPlaylist{id:id.clone(),name:if name.trim().is_empty(){"Умный плейлист".into()}else{name.trim().to_string()},days,min_plays,only_liked,artist_filter,limit:if limit==0{50}else{limit.min(500)},sort,builtin:false}; let out=Playlist{id,title:p.name.clone(),description:String::new(),cover:String::new(),track_count:0}; all.push(p); write_custom(&state,&all)?; Ok(out)
}

#[tauri::command]
pub fn smart_playlist_tracks(state:State<'_,AppState>, id:String)->Vec<Track>{
    let recs=listening(&state); let liked=wave_liked(&state); let rule = if let Some(b)=builtins().into_iter().find(|p|p.id==id){b}else{ read_custom(&state).into_iter().find(|p|p.id==id).unwrap_or_default() }; eval_rule(&rule,&recs,&liked,&id)
}
