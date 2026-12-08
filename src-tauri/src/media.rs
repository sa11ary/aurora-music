use std::{
    ffi::c_void,
    sync::mpsc::{channel, Sender},
};

use serde_json::json;
use souvlaki::{
    MediaControlEvent, MediaControls, MediaMetadata, MediaPlayback, MediaPosition, PlatformConfig,
    SeekDirection,
};
use tauri::{AppHandle, Emitter};

pub enum MediaCmd {
    Metadata {
        title: String,
        artist: String,
        album: String,
        cover: String,
        duration_ms: u64,
    },
    Playback {
        playing: bool,
        position_ms: u64,
    },
    Progress(u64),
    Stop,
}

pub fn spawn(app: AppHandle, hwnd: *mut c_void) -> Option<Sender<MediaCmd>> {
    let (tx, rx) = channel::<MediaCmd>();
    let hwnd_addr = hwnd as usize;

    std::thread::Builder::new()
        .name("aurora-smtc".into())
        .spawn(move || {
            let config = PlatformConfig {
                display_name: "Aurora Music",
                dbus_name: "aurora_music",
                hwnd: Some(hwnd_addr as *mut c_void),
            };

            let mut controls = match MediaControls::new(config) {
                Ok(controls) => controls,
                Err(error) => {
                    eprintln!("[smtc] не удалось создать системные медиа-контролы: {error}");
                    return;
                }
            };

            let event_app = app.clone();
            if let Err(error) = controls.attach(move |event: MediaControlEvent| {
                let payload = match event {
                    MediaControlEvent::Play => json!({ "type": "play" }),
                    MediaControlEvent::Pause => json!({ "type": "pause" }),
                    MediaControlEvent::Toggle => json!({ "type": "toggle" }),
                    MediaControlEvent::Next => json!({ "type": "next" }),
                    MediaControlEvent::Previous => json!({ "type": "previous" }),
                    MediaControlEvent::Stop => json!({ "type": "stop" }),
                    MediaControlEvent::Raise => json!({ "type": "raise" }),
                    MediaControlEvent::Quit => json!({ "type": "quit" }),
                    MediaControlEvent::SetPosition(MediaPosition(pos)) => {
                        json!({ "type": "seekTo", "positionMs": pos.as_millis() as u64 })
                    }
                    MediaControlEvent::Seek(direction) => json!({
                        "type": "seekBy",
                        "seconds": if direction == SeekDirection::Forward { 10 } else { -10 }
                    }),
                    MediaControlEvent::SeekBy(direction, duration) => json!({
                        "type": "seekBy",
                        "seconds": if direction == SeekDirection::Forward {
                            duration.as_secs() as i64
                        } else {
                            -(duration.as_secs() as i64)
                        }
                    }),
                    _ => return,
                };
                let _ = event_app.emit("media-control", payload);
            }) {
                eprintln!("[smtc] не удалось подписаться на события: {error}");
                return;
            }

            let mut playing = false;
            let mut position: u64 = 0;

            for command in rx {
                match command {
                    MediaCmd::Metadata {
                        title,
                        artist,
                        album,
                        cover,
                        duration_ms,
                    } => {
                        let result = controls.set_metadata(MediaMetadata {
                            title: Some(&title),
                            artist: Some(&artist),
                            album: if album.is_empty() { None } else { Some(&album) },
                            cover_url: if cover.is_empty() { None } else { Some(&cover) },
                            duration: Some(std::time::Duration::from_millis(duration_ms)),
                        });
                        if let Err(error) = result {
                            eprintln!("[smtc] metadata: {error}");
                        }
                    }
                    MediaCmd::Playback {
                        playing: next_playing,
                        position_ms,
                    } => {
                        playing = next_playing;
                        position = position_ms;
                        let playback = if playing {
                            MediaPlayback::Playing {
                                progress: Some(MediaPosition(std::time::Duration::from_millis(
                                    position,
                                ))),
                            }
                        } else {
                            MediaPlayback::Paused {
                                progress: Some(MediaPosition(std::time::Duration::from_millis(
                                    position,
                                ))),
                            }
                        };
                        let _ = controls.set_playback(playback);
                    }
                    MediaCmd::Progress(ms) => {
                        position = ms;
                        if playing {
                            let _ = controls.set_playback(MediaPlayback::Playing {
                                progress: Some(MediaPosition(std::time::Duration::from_millis(
                                    position,
                                ))),
                            });
                        }
                    }
                    MediaCmd::Stop => {
                        playing = false;
                        position = 0;
                        let _ = controls.set_playback(MediaPlayback::Stopped);
                    }
                }
            }
        })
        .ok()?;

    Some(tx)
}
