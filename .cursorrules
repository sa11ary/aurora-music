# AGENTS.md — Aurora Music project rules for AI agents

## Style / architecture
- Keep everything in Apple Liquid Glass (`.liquid-glass` / `.liquid-glass-inner`).
- Do NOT break existing functionality: virtualized lists (`VirtualizedTracks`),
  Fisher–Yates shuffle, disk cache, Spotify→YouTube sync, SMTC, system tray,
  optimistic Google `auth.json`, Aurora Jam, portable yt-dlp.
- No `tauri-plugin-updater` signing keys; the app self-updates from GitHub Releases.

## Release rule (AUTOMATIC — when the user asks to release / push an update)
When the user asks to **release**, **выпустить обновление**, **залить обнову на GitHub**,
**bump version**, or publish a new version, the agent MUST do it itself end-to-end:

1. Increase the **patch** version by 1 in ALL THREE files (keep them identical):
   - `package.json` (`"version"`)
   - `src-tauri/Cargo.toml` (`version`)
   - `src-tauri/tauri.conf.json` (`"version"`)
2. Verify build is clean: `npm run build` and `cargo check` (in `src-tauri`).
3. Git operations (no extra questions if a repo + remote `origin` exist):
   - `git add -A`
   - `git commit -m "release vX.Y.Z"`
   - `git tag vX.Y.Z`
   - `git push origin main --tags`
4. The tag `vX.Y.Z` triggers `.github/workflows/release.yml`, which builds
   `aurora-music.exe` on `windows-latest` and attaches it to the GitHub Release.
   No signing secrets are required.

## Self-updater integration
- Replace `OWNER` / `REPO` in `src-tauri/src/updater.rs`
  (`GITHUB_OWNER`, `GITHUB_REPO`, `GITHUB_LATEST_API`) with your repo, e.g.
  `https://github.com/YOU/AuroraMusic/releases/latest/download/...` base
  `https://api.github.com/repos/YOU/AuroraMusic/releases/latest`.
- The app reads `aurora-music.exe` asset `browser_download_url`, downloads it,
  renames running exe to `aurora-music.exe.old`, swaps in `aurora-music.exe.new`,
  relaunches, and removes `.old` on next start. No keys.

## Data
- All user data lives in `%APPDATA%\com.aurora.music\` (`auth.json`,
  `spotify_auth.json`, `config.json`, `sync_links.json`, `synced_tracks.json`,
  `playlist_cache`, `spotify_playlists.json`, `bin\yt-dlp.exe`); updating the
  `.exe` never resets auth/settings.
