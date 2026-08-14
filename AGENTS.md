# AGENTS.md

## Project

Desktop **local music player** built with **Tauri 2 + React 19 + TypeScript 5.8 + Vite 7** and a Rust backend. Spotify-style dark UI; UI text, comments, and Rust error strings are in Chinese — keep new user-facing strings in Chinese to match.

## Layout

- `src/` — React frontend. Components in `src/components/` (PascalCase files), shared helpers in `src/lib/utils.ts` (lyric parsing lives here), online-lyric fetching + karaoke word-timing in `src/lib/lyrics.ts`, shared types in `src/types.ts`. `src/App.tsx` renders `<MusicPlayer />`.
- `src-tauri/src/` — Rust backend, one module per concern, all commands registered in `lib.rs`:
  - `scan.rs` — folder scanning + metadata parsing via `lofty`/`walkdir`; defines `AudioTrack` (serde `camelCase`).
  - `player.rs` — rodio playback on a **dedicated OS thread** holding the audio output device. Two `Player`s share the sink's `Mixer` so tracks can overlap during crossfade. UI/commands never touch audio directly; they send `PlayerCommand` over an mpsc channel (`PlayerState { tx }` managed state). Fades are per-player volume ramps driven by the 50ms loop tick: fade-in and crossfade durations are **configurable** via `FadeConfig` (default 1.2s each, set by `player_set_fade_config` from the Settings page; crossfade 0 = switch instantly), pause/stop use a fixed 0.3s fast fade, and the end-of-track tail-fade follows the crossfade duration. `resume_state.json` in `app_data_dir()` persists the last track/position (saved on Play/Pause/Seek, every ~5s while playing, and on exit via `SaveNow`).
  - `watch.rs` — `notify` folder watcher → mpsc → worker thread that polls file-size stability (~500ms) before ingesting new audio; batches results into one `watch-ingest` event.
  - `storage.rs` / `watch.rs` — persistence as JSON in Tauri `app_data_dir()` (`scan_folders.json`, `watch_folders.json`).
  - `tags.rs` — tag editing via lofty: read/write per-file, batch `write_tags`, embedded cover replace/remove, filename↔tag inference (`%artist%`-style patterns + heuristic fallback), rename-from-tags (syncs the player's current path via `PlayerCommand::UpdatePath`), and `track_info` (tags + audio properties from lofty + file metadata, shown in the TrackInfoPopup dialog).
  - `chat.rs` — DeepSeek chat; reads `DEEPSEEK_API_KEY` / `DEEPSEEK_MODEL` from `.env` via `dotenvy` in Rust (not from Vite).
  - `lyrics.rs` — multi-platform online lyrics, single command `fetch_online_lyric(title, artist, duration)`. Tries **NetEase** first (`search` public API + eapi `/song/lyric/v1` with AES-ECB+MD5 signing for word-timed YRC, falling back to the public `/api/song/lyric` endpoint; rejects the JSON word-grid format some songs return via eapi, `{"c":[...]}`), then **KuGou** (song search → `lyrics.kugou.com` search/download → krc decode: base64 → drop 4-byte header → XOR 16-byte key → zlib inflate → word-timed LRC with embedded translation). The frontend parses/estimates word timing; Rust only fetches raw text.

## Commands

- `pnpm install` — pnpm v11; `esbuild` build approval is already set in `pnpm-workspace.yaml` (`allowBuilds`). CI uses `--no-frozen-lockfile`.
- `pnpm tauri dev` — full app (Vite strict port 1420 + Rust). `pnpm dev` runs Vite alone (browser-only; `isTauri()` in `src/lib/utils.ts` guards Tauri-only code).
- `pnpm build` — `tsc && vite build` (typecheck + frontend build; required before `tauri build`).
- `pnpm test` — vitest. Files `src/**/*.test.{ts,tsx}`; default environment is `node`, component tests opt into jsdom with a `// @vitest-environment jsdom` file header (see `MusicPlayer.perf.test.tsx`, which also shows the Tauri runtime mocking pattern).
- `cargo test`, `cargo fmt`, `cargo clippy` — run inside `src-tauri/`. Rust unit tests exist (e.g. `player.rs` seek-behavior tests).

## Architecture rules

- All Rust → frontend data flows through serde structs with `#[serde(rename_all = "camelCase")]` (the `AudioTrack` shape is shared with `src/types.ts`).
- Commands are plain sync `#[tauri::command]` fns (except `add_watch_folder`, `chat_deepseek`, and `fetch_online_lyric`, which are async) returning `Result<_, String>` with Chinese error messages; registered in the `invoke_handler!` in `lib.rs`.
- Rust → frontend events: `player-progress` (250ms), `player-ended`, `player-error`, `watch-ingest`. Frontend consumes them with `listen` from `@tauri-apps/api/core`.
- Window is undecorated (`decorations: false`) with a custom `TitleBar`; window controls require the capabilities listed in `src-tauri/capabilities/default.json` (drag/minimize/maximize/close). Asset protocol is enabled with scope `**` — covers are loaded via `convertFileSrc`.
- Never move the player/watcher to a command handler or the main thread; keep the thread + channel design.

## Gotchas

- `README.md` structure section is stale (references deleted `src/components/types.ts` / `utils.ts`); trust the code, not the README tree.
- Backward seeks (>0.25s) in `player.rs` re-decode the file because rodio/symphonia decoders are ForwardOnly — see `needs_reddecode`; don't "simplify" it back to `try_seek`.
- `player_play` takes a `play: bool` arg (false = load paused, used for restore); `get_resume_state` returns the persisted position and the frontend honors it before auto-playing the first track.
- Tag editing (`tags.rs`): edit requests use `Option` semantics — `None` = leave unchanged, `Some("")` = clear, `Some(value)` = write; the batch editor only sends fields the user typed. Writes go through `TaggedFileExt::save_to` on a read+write `File` handle; `WriteOptions::use_id3v23` switches MP3 to ID3v2.3 (default v2.4). Never rename a file behind the player without sending `PlayerCommand::UpdatePath`.
- The two players are an index-addressed pair (`current` stores the active index); crossfade appends the new track to the *other* player, ramps both volumes over 2s, then clears the faded-out player (`FadeAction::ClearFaded`). Keep both players alive (they yield silence when empty — the mixer relies on them never dropping).
- Watch worker treats a file as written only when size is identical across two consecutive polls; a `current = None`-style invariant in the player is load-bearing for `player-ended` detection — keep it.
- Vite `watch.ignored` excludes `src-tauri/**`; Rust changes need a `tauri dev` restart to take effect.
- Lyrics pipeline: `MusicPlayer` parses embedded tag lyrics via `parseLyrics` (in `src/lib/utils.ts`, also strips NetEase metadata lines like `作词 : …`); when a track has none, `fetchOnlineLyric` (`src/lib/lyrics.ts`) searches NetEase by artist+title and fetches, cached per track key for the session. Karaoke word timing comes from enhanced-LRC/YRC markers when present, otherwise `applyKaraokeTiming` estimates from line spacing (ported from Museek's `timing.ts`). Browser dev mode reaches NetEase through the `/netease` Vite proxy; Tauri mode goes through the Rust commands.
- `looks_like_lrc` / `lyric_usable` in `lyrics.rs`: the eapi endpoint returns a JSON word-grid (`{"c":[...]}`) for a minority of songs — treat those as not usable so `fetch_lyric` falls back to the public endpoint (which may return untimed plain text; that's accepted and rendered statically).
