mod audio_proxy;
mod auth;
mod spotify;
mod smart_playlists;
mod sync;
mod commands;
mod demo;
mod media;
mod models;
mod state;
mod tray;
mod updater;
mod wave_engine;
mod youtube;
mod ytdlp;

use std::{fs, ffi::c_void};

use tauri::{Manager, WindowEvent};

use state::AppState;

#[cfg(windows)]
fn window_handle_ptr(window: &tauri::WebviewWindow) -> *mut c_void {
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    if let Ok(handle) = window.window_handle() {
        if let RawWindowHandle::Win32(win32) = handle.as_raw() {
            return win32.hwnd.get() as *mut c_void;
        }
    }
    std::ptr::null_mut()
}

#[cfg(not(windows))]
fn window_handle_ptr(_window: &tauri::WebviewWindow) -> *mut c_void {
    std::ptr::null_mut()
}

pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let config_dir = app.path().app_config_dir()?;
            let data_dir = app.path().app_data_dir()?;
            fs::create_dir_all(&config_dir)?;
            fs::create_dir_all(&data_dir)?;

            // local CORS audio proxy for remote streams (Web Audio + CORS-safe playback)
            audio_proxy::start_audio_proxy();

            let yt_dlp = ytdlp::find_binary(app.handle());
            if yt_dlp.is_none() {
                eprintln!("[yt-dlp] бинарник не найден — воспроизведение будет недоступно");
            }

            let state = AppState::new(
                config_dir.join("config.json"),
                data_dir.join("audio"),
                yt_dlp,
            );
            app.manage(state);

            let window = app
                .get_webview_window("main")
                .ok_or_else(|| "Не найдено главное окно".to_string())?;

            #[cfg(target_os = "windows")]
            {
                if let Err(error) = window_vibrancy::apply_mica(&window, Some(true)) {
                    eprintln!("[vibrancy] mica недоступна ({error}), включаю acrylic");
                    let _ = window_vibrancy::apply_acrylic(&window, Some((12, 12, 18, 190)));
                }
            }

            let hwnd = window_handle_ptr(&window);
            if let Some(tx) = media::spawn(app.handle().clone(), hwnd) {
                app.state::<AppState>().set_media_sender(tx);
            }

            // Optimistic auth: silently refresh an expired access token in the
            // background (0ms UI blocking). Show login only if invalid_grant.
            {
                let app = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let st = app.state::<AppState>();
                    if st.status().authenticated {
                        let _ = auth::refresh(st.inner()).await;
                    }
                });
            }

            tray::init(app.handle())?;

            // self-updater: remove leftover aurora-music.exe.old from a previous update
            updater::startup_cleanup();

            // Spotify -> YouTube auto-sync worker: on startup + every 3 minutes.
            sync::start_worker(app.handle().clone());

            // Portable: auto-download yt-dlp.exe to %APPDATA%\com.aurora.music\bin if missing.
            {
                let app = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let st = app.state::<AppState>();
                    let _ = ytdlp::ensure_binary(st.inner(), Some(&app)).await;
                });
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                // Only the main window hides to tray; auxiliary windows (YouTube
                // sign-in) must close normally so the login poller can detect it.
                if window.label() == "main" {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_status,
            commands::save_credentials,
            commands::oauth_login,
            commands::logout,
            commands::set_cookies_path,
            commands::youtube_login,
            commands::import_cookies_text,
            commands::youtube_logout,
            commands::get_library,
            commands::get_playlist,
            commands::album_for_track,
            commands::search_tracks,
            commands::resolve_track,
            commands::clear_audio_cache,
            commands::invalidate_stream,
            commands::get_equalizer,
            commands::set_equalizer,
            commands::get_crossfade,
            commands::set_crossfade,
            commands::get_volume_state,
            commands::set_volume_state,
            commands::local_playlists,
            commands::local_create_playlist,
            commands::local_add_to_playlist,
            commands::local_remove_from_playlist,
            commands::local_replace_from_playlist,
            commands::check_track,
            commands::find_replacement,
            commands::record_listening,
            commands::listening_events,
            commands::listening_stats,
            smart_playlists::smart_playlists,
            smart_playlists::smart_create_playlist,
            smart_playlists::smart_playlist_tracks,
            commands::media_metadata,
            commands::media_playback,
            commands::media_progress,
            commands::media_stop,
            commands::quit_app,
            commands::open_external,
            commands::get_palette,
            commands::spotify_status,
            commands::spotify_redirect_uri,
            commands::spotify_login,
            commands::spotify_logout,
            commands::get_supabase_config,
            commands::set_supabase_config,
            commands::check_update,
            commands::install_update,
            commands::get_lyrics,
            commands::new_releases,
            commands::spotify_refresh_playlist,
            commands::spotify_library,
            commands::spotify_playlist,
            commands::sync_list,
            commands::sync_upsert,
            commands::sync_remove,
            commands::sync_now,
            commands::google_refresh_permissions,
            commands::create_playlist,
            commands::add_to_playlist,
            commands::remove_from_playlist,
            commands::find_youtube_video_id,
            wave_engine::wave_generate,
            wave_engine::wave_record,
            wave_engine::wave_profile,
            wave_engine::wave_reset,
            wave_engine::wave_set_filters,
        ])
        .run(tauri::generate_context!())
        .expect("Ошибка запуска Aurora Music");
}
