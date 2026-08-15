mod chat;
mod http_stream;
mod lyrics;
mod online;
mod player;
mod playlists;
mod scan;
mod sources;
mod storage;
mod tags;
mod watch;

use std::path::PathBuf;
use std::sync::mpsc;
use std::sync::{Arc, Mutex};

use tauri::Manager;
use tauri_plugin_log::{Target, TargetKind};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    dotenvy::dotenv().ok();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_log::Builder::new()
                .targets([
                    Target::new(TargetKind::Stdout),
                    Target::new(TargetKind::LogDir { file_name: None }),
                    Target::new(TargetKind::Webview),
                ])
                .build(),
        )
        .setup(|app| {
            let handle = app.handle();

            // 加载已持久化的监控文件夹
            let folders = watch::load_watch_folders(handle);

            // 创建通道：监听器回调 → worker 线程
            let (tx, rx) = mpsc::channel::<PathBuf>();

            let state = Arc::new(watch::WatchState {
                watcher: Mutex::new(None),
                folders: Mutex::new(folders),
                notify_tx: tx,
            });

            // 按已保存配置启动监听
            watch::rebuild_watcher(&state);

            // 启动后台 worker 线程
            let worker_handle = handle.clone();
            std::thread::spawn(move || {
                watch::watch_worker(rx, worker_handle);
            });

            app.manage(state);

            // ── 播放器:启动专用播放线程(持有音频输出设备) ──
            let (player_tx, player_rx) = mpsc::channel::<player::PlayerCommand>();
            let player_app = handle.clone();
            std::thread::spawn(move || {
                player::player_thread(player_rx, player_app);
            });
            app.manage(player::PlayerState { tx: player_tx });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            chat::chat_deepseek,
            chat::generate_description,
            lyrics::fetch_online_lyric,
            online::search_online,
            online::resolve_play_url,
            sources::load_sources,
            sources::save_sources,
            sources::lx_http,
            playlists::kg_hot_playlists,
            playlists::kg_playlist_tags,
            playlists::kg_playlist_detail,
            playlists::wy_hot_playlists,
            playlists::wy_playlist_tags,
            playlists::wy_playlist_detail,
            playlists::kw_hot_playlists,
            playlists::kw_playlist_tags,
            playlists::kw_playlist_detail,
            playlists::tx_hot_playlists,
            playlists::tx_playlist_tags,
            playlists::tx_playlist_detail,
            playlists::mg_hot_playlists,
            playlists::mg_playlist_tags,
            playlists::mg_playlist_detail,
            scan::scan_folder,
            storage::save_scan_folder,
            storage::get_scan_folders,
            storage::remove_scan_folder,
            watch::add_watch_folder,
            watch::remove_watch_folder,
            watch::get_watch_folders,
            watch::toggle_watch_folder,
            player::player_play,
            player::player_play_url,
            player::player_pause,
            player::player_resume,
            player::player_seek,
            player::player_set_volume,
            player::player_set_fade_config,
            player::player_stop,
            player::get_resume_state,
            tags::read_tag,
            tags::write_tag,
            tags::write_tags,
            tags::infer_tags,
            tags::format_filename,
            tags::rename_from_tags,
            tags::track_info,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        // 退出前把最后播放位置落盘(即使未到节流间隔)
        if let tauri::RunEvent::ExitRequested { .. } = event {
            if let Some(state) = app_handle.try_state::<player::PlayerState>() {
                let _ = state.send(player::PlayerCommand::SaveNow);
            }
        }
    });
}
