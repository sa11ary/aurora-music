mod audio_proxy;
mod auth;
mod commands;
mod demo;
mod media;
mod models;
mod new_releases;
mod smart_playlists;
mod spotify;
mod state;
mod sync;
mod tray;
mod updater;
mod wave_engine;
mod youtube;
mod youtube_quota;
mod ytdlp;

use std::{ffi::c_void, fs};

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

#[cfg(windows)]
fn install_webview2_process_failed(
    window: &tauri::WebviewWindow,
    app: &tauri::AppHandle,
    crash_log: std::path::PathBuf,
) {
    let app = app.clone();
    let _ = window.with_webview(move |platform| {
        let controller = platform.controller();
        let Ok(core) = (unsafe { controller.CoreWebView2() }) else {
            return;
        };
        let mut token: i64 = 0;
        let recover_app = app.clone();
        let recover_core = core.clone();
        let recover_log = crash_log.clone();
        let handler =
            webview2_com::ProcessFailedEventHandler::create(Box::new(move |sender, args| {
                let mut kind =
                    webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_PROCESS_FAILED_KIND(
                        0,
                    );
                if let Some(args) = args {
                    let _ = unsafe { args.ProcessFailedKind(&mut kind) };
                }
                let message = format!(
                    "time={}\nWebView2 ProcessFailed kind={} sender={} app={}\n---",
                    chrono_free_now(),
                    kind.0,
                    sender.is_some(),
                    recover_app.package_info().name,
                );
                let _ = commands::append_crash_log_line(&recover_log, &message);

                // Renderer / frame / GPU recovery: reload the webview and restore window.
                let core = sender.unwrap_or_else(|| recover_core.clone());
                let _ = unsafe { core.Reload() };
                if let Some(window) = recover_app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
                Ok(())
            }));
        let _ = unsafe { core.add_ProcessFailed(&handler, &mut token) };
    });
}

#[cfg(windows)]
fn chrono_free_now() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("unix:{secs}")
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
            wave_engine::reset_stale_wave_cache_once(app.state::<AppState>().inner());

            let window = app
                .get_webview_window("main")
                .ok_or_else(|| "Не найдено главное окно".to_string())?;

            #[cfg(windows)]
            install_webview2_process_failed(&window, app.handle(), config_dir.join("crash.log"));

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
            commands::append_crash_log,
            commands::get_status,
            commands::save_credentials,
            commands::set_youtube_data_api_key,
            commands::get_youtube_quota,
            commands::oauth_login,
            commands::logout,
            commands::set_cookies_path,
            commands::youtube_login,
            commands::import_cookies_text,
            commands::youtube_logout,
            commands::get_library,
            commands::get_playlist,
            commands::album_for_track,
            commands::track_metadata,
            commands::track_cover,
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
            wave_engine::wave_local_seed,
            wave_engine::wave_record,
            wave_engine::wave_profile,
            wave_engine::wave_reset,
            wave_engine::wave_set_filters,
        ])
        .run(tauri::generate_context!())
        .expect("Ошибка запуска Aurora Music");
}
