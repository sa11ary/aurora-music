use crate::models::{cover_for, Library, Playlist, Track};

fn track(id: &str, title: &str, artist: &str, album: &str, duration: u32) -> Track {
    Track {
        id: id.to_string(),
        title: title.to_string(),
        artist: artist.to_string(),
        album: album.to_string(),
        cover: cover_for(id),
        duration,
        ..Default::default()
    }
}

pub fn all_tracks() -> Vec<Track> {
    vec![
        track("4NRXx6U8ABQ", "Blinding Lights", "The Weeknd", "After Hours", 200),
        track("5NV6Rdv1a3I", "Get Lucky", "Daft Punk, Pharrell Williams", "Random Access Memories", 248),
        track("dX3k_QDnzHE", "Midnight City", "M83", "Hurry Up, We're Dreaming", 243),
        track("ApXoWvfEYVU", "Sunflower", "Post Malone, Swae Lee", "Spider-Man: Into the Spider-Verse", 158),
        track("34Na4j8AVgA", "Starboy", "The Weeknd, Daft Punk", "Starboy", 230),
        track("TUVcZfQe-Kw", "Levitating", "Dua Lipa", "Future Nostalgia", 203),
        track("XXYlFuWEuKI", "Save Your Tears", "The Weeknd", "After Hours", 215),
        track("H5v3kku4y6Q", "As It Was", "Harry Styles", "Harry's House", 167),
        track("mRD0-GxqHVo", "Heat Waves", "Glass Animals", "Dreamland", 238),
        track("FGBhQbmPwH8", "One More Time", "Daft Punk", "Discovery", 320),
        track("sBzrzS1Ag_g", "The Less I Know the Better", "Tame Impala", "Currents", 216),
        track("bpOSxM0rNPM", "Do I Wanna Know?", "Arctic Monkeys", "AM", 272),
        track("djV11Xbc914", "Take On Me", "a-ha", "Hunting High and Low", 225),
        track("ZbZSe6N_BXs", "Feel It Still", "Portugal. The Man", "Woodstock", 163),
    ]
}

fn pick(ids: &[&str]) -> Vec<Track> {
    let all = all_tracks();
    ids.iter()
        .filter_map(|id| all.iter().find(|t| t.id == *id).cloned())
        .collect()
}

pub struct DemoPlaylist {
    pub meta: Playlist,
    pub tracks: Vec<Track>,
}

pub fn playlists() -> Vec<DemoPlaylist> {
    let night = pick(&[
        "4NRXx6U8ABQ",
        "dX3k_QDnzHE",
        "34Na4j8AVgA",
        "FGBhQbmPwH8",
        "sBzrzS1Ag_g",
        "bpOSxM0rNPM",
    ]);
    let focus = pick(&[
        "dX3k_QDnzHE",
        "sBzrzS1Ag_g",
        "bpOSxM0rNPM",
        "mRD0-GxqHVo",
        "djV11Xbc914",
        "ZbZSe6N_BXs",
    ]);
    let evening = pick(&[
        "5NV6Rdv1a3I",
        "ApXoWvfEYVU",
        "TUVcZfQe-Kw",
        "XXYlFuWEuKI",
        "H5v3kku4y6Q",
        "ZbZSe6N_BXs",
    ]);

    let make = |id: &str, title: &str, description: &str, tracks: Vec<Track>| DemoPlaylist {
        meta: Playlist {
            id: id.to_string(),
            title: title.to_string(),
            description: description.to_string(),
            cover: tracks.first().map(|t| t.cover.clone()).unwrap_or_default(),
            track_count: tracks.len() as u32,
        },
        tracks,
    };

    vec![
        make(
            "demo-night",
            "Ночная поездка",
            "Неоновые огни, пустой город и синтезаторы до утра.",
            night,
        ),
        make(
            "demo-focus",
            "Глубокий фокус",
            "Ритм без слов, который помогает думать.",
            focus,
        ),
        make(
            "demo-evening",
            "Тёплый вечер",
            "Лёгкие мелодии для дома и хорошей компании.",
            evening,
        ),
    ]
}

pub fn library(auth_error: Option<String>) -> Library {
    Library {
        demo: true,
        playlists: playlists().into_iter().map(|p| p.meta).collect(),
        liked: all_tracks(),
        channel_title: None,
        auth_error,
    }
}

pub fn playlist_tracks(id: &str) -> Option<Vec<Track>> {
    playlists()
        .into_iter()
        .find(|p| p.meta.id == id)
        .map(|p| p.tracks)
}

pub fn search(query: &str) -> Vec<Track> {
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        return Vec::new();
    }
    all_tracks()
        .into_iter()
        .filter(|t| {
            t.title.to_lowercase().contains(&q)
                || t.artist.to_lowercase().contains(&q)
                || t.album.to_lowercase().contains(&q)
        })
        .collect()
}
