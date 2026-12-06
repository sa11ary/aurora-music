use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub cover: String,
    pub duration: u32,
    /// YouTube playlistItem id (`item.id`), required to DELETE from a playlist.
    #[serde(default)]
    pub playlist_item_id: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Playlist {
    pub id: String,
    pub title: String,
    pub description: String,
    pub cover: String,
    pub track_count: u32,
}

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Library {
    #[serde(default = "default_demo")]
    pub demo: bool,
    pub playlists: Vec<Playlist>,
    pub liked: Vec<Track>,
    pub channel_title: Option<String>,
    pub auth_error: Option<String>,
}

pub fn cover_for(id: &str) -> String {
    format!("https://i.ytimg.com/vi/{id}/maxresdefault.jpg")
}

fn default_demo() -> bool { true }