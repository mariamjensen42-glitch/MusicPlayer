use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use log::{error, info};
use notify::{Config, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager};

use crate::scan::{is_audio_path, parse_audio, scan_folder_sync, AudioTrack};

/// 一个被监控的文件夹配置
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WatchFolder {
    pub(crate) path: String,
    pub(crate) enabled: bool,
}

/// 单个文件入库失败的错误信息
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct IngestError {
    pub(crate) path: String,
    pub(crate) message: String,
}

/// 推送给前端的入库结果事件
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WatchIngestEvent {
    /// 成功入库的曲目
    pub(crate) tracks: Vec<AudioTrack>,
    /// 入库失败的文件
    pub(crate) errors: Vec<IngestError>,
    /// 触发入库的文件夹（初始扫描时有值）
    pub(crate) folder: Option<String>,
    /// 是否为初始扫描（添加监控文件夹时的全量扫描）
    pub(crate) initial: bool,
}

/// 全局监控状态，由 Tauri 托管
pub(crate) struct WatchState {
    /// notify 文件监听器，重建时替换
    pub(crate) watcher: Mutex<Option<RecommendedWatcher>>,
    /// 已配置的监控文件夹列表
    pub(crate) folders: Mutex<Vec<WatchFolder>>,
    /// 监听器 → worker 线程的通道：新文件路径
    pub(crate) notify_tx: mpsc::Sender<PathBuf>,
}

/// watch_folders.json 持久化路径
fn watch_folders_file(app: &tauri::AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("watch_folders.json")
}

/// 从磁盘加载监控文件夹配置
pub(crate) fn load_watch_folders(app: &tauri::AppHandle) -> Vec<WatchFolder> {
    let p = watch_folders_file(app);
    if !p.exists() {
        return Vec::new();
    }
    std::fs::read_to_string(&p)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

/// 保存监控文件夹配置到磁盘
fn save_watch_folders(app: &tauri::AppHandle, folders: &[WatchFolder]) -> Result<(), String> {
    let p = watch_folders_file(app);
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{e}"))?;
    }
    let json = serde_json::to_string_pretty(folders).map_err(|e| format!("序列化失败：{e}"))?;
    std::fs::write(&p, json).map_err(|e| format!("写入失败：{e}"))?;
    Ok(())
}

/// 重建文件监听器：丢弃旧的，按当前已启用的文件夹列表创建新的
pub(crate) fn rebuild_watcher(state: &Arc<WatchState>) {
    // 取出已启用的文件夹路径
    let enabled_paths: Vec<String> = {
        let folders = state.folders.lock().unwrap();
        folders
            .iter()
            .filter(|f| f.enabled)
            .map(|f| f.path.clone())
            .collect()
    };

    // 丢弃旧监听器（drop 时停止监听）
    {
        let mut guard = state.watcher.lock().unwrap();
        *guard = None;
    }

    // 创建新监听器
    let tx = state.notify_tx.clone();
    let mut watcher = match RecommendedWatcher::new(
        move |res: Result<notify::Event, notify::Error>| {
            // 只关注文件创建事件
            if let Ok(event) = res {
                if matches!(event.kind, EventKind::Create(_)) {
                    for path in &event.paths {
                        if is_audio_path(path) {
                            // 将新文件路径发送给 worker 线程处理
                            let _ = tx.send(path.clone());
                        }
                    }
                }
            }
        },
        Config::default(),
    ) {
        Ok(w) => w,
        Err(e) => {
            error!("[watch] 创建文件监听器失败：{e}");
            return;
        }
    };

    // 逐个添加监听路径（递归监听子目录）
    for path in &enabled_paths {
        if let Err(e) = watcher.watch(Path::new(path), RecursiveMode::Recursive) {
            error!("[watch] 监听文件夹失败 {path}：{e}");
        }
    }

    if !enabled_paths.is_empty() {
        info!("[watch] 已开始监听 {} 个文件夹", enabled_paths.len());
    }

    // 存入状态
    let mut guard = state.watcher.lock().unwrap();
    *guard = Some(watcher);
}

/// 后台 worker 线程：接收新文件路径，等待文件写入完成后解析并推送入库事件
///
/// 性能策略：
/// - 文件创建后不立即解析，而是轮询文件大小，连续两次相同视为写入完成
/// - 批量新增时，同一轮次内完成的文件合并为单个事件推送，减少前端渲染压力
/// - 所有解析在后台线程进行，不阻塞主线程 / UI
pub(crate) fn watch_worker(rx: mpsc::Receiver<PathBuf>, app_handle: tauri::AppHandle) {
    /// 等待入库的文件
    struct Pending {
        last_size: Option<u64>,
        first_seen: Instant,
    }

    let mut pending: HashMap<PathBuf, Pending> = HashMap::new();
    // 轮询间隔：兼顾响应速度与 CPU 开销
    let poll_interval = Duration::from_millis(500);
    // 文件写入完成判定：大小连续两次相同即可入库（实际需 1 轮 = ~500ms 稳定）
    // 单文件最长等待时间：超过则判定超时失败
    let max_wait = Duration::from_secs(120);

    loop {
        // 1. 接收新文件路径（阻塞等待最多 poll_interval）
        match rx.recv_timeout(poll_interval) {
            Ok(path) => {
                pending.entry(path).or_insert_with(|| Pending {
                    last_size: None,
                    first_seen: Instant::now(),
                });
                // 尽量排空通道，收集本批次所有新路径（应对批量复制场景）
                while let Ok(p) = rx.try_recv() {
                    pending.entry(p).or_insert_with(|| Pending {
                        last_size: None,
                        first_seen: Instant::now(),
                    });
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                // 无新文件，仅处理 pending
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                info!("[watch] 通道已断开，worker 线程退出");
                break;
            }
        }

        if pending.is_empty() {
            continue;
        }

        let now = Instant::now();
        let mut ready: Vec<PathBuf> = Vec::new();
        let mut timed_out: Vec<PathBuf> = Vec::new();

        // 2. 检查每个 pending 文件的写入状态
        for (path, p) in pending.iter_mut() {
            match std::fs::metadata(path) {
                Ok(meta) => {
                    let size = meta.len();
                    if size > 0 && p.last_size == Some(size) {
                        // 大小稳定 → 写入完成，可入库
                        ready.push(path.clone());
                    } else {
                        p.last_size = Some(size);
                        if now.duration_since(p.first_seen) > max_wait {
                            timed_out.push(path.clone());
                        }
                    }
                }
                Err(_) => {
                    // 文件暂时不可读（可能仍在创建），继续等待
                    if now.duration_since(p.first_seen) > max_wait {
                        timed_out.push(path.clone());
                    }
                }
            }
        }

        // 从 pending 移除已处理项
        for p in &ready {
            pending.remove(p);
        }
        for p in &timed_out {
            pending.remove(p);
        }

        if ready.is_empty() && timed_out.is_empty() {
            continue;
        }

        // 3. 解析已就绪文件（在 worker 线程内同步执行，不阻塞 UI）
        let mut tracks: Vec<AudioTrack> = Vec::new();
        let mut errors: Vec<IngestError> = Vec::new();

        for path in &ready {
            match parse_audio(path) {
                Ok((duration, cover, artist, album, lyrics)) => {
                    let name = path
                        .file_stem()
                        .and_then(|s| s.to_str())
                        .unwrap_or("Unknown")
                        .to_string();
                    tracks.push(AudioTrack {
                        name,
                        path: path.to_string_lossy().to_string(),
                        duration,
                        size: std::fs::metadata(path).map(|m| m.len()).unwrap_or(0),
                        cover,
                        artist,
                        album,
                        lyrics,
                    });
                }
                Err(e) => {
                    errors.push(IngestError {
                        path: path.to_string_lossy().to_string(),
                        message: e,
                    });
                }
            }
        }

        for path in &timed_out {
            errors.push(IngestError {
                path: path.to_string_lossy().to_string(),
                message: "入库超时（文件可能仍在写入或被占用）".to_string(),
            });
        }

        // 4. 批量推送给前端（单次事件包含本轮所有结果）
        if !tracks.is_empty() || !errors.is_empty() {
            let payload = WatchIngestEvent {
                tracks,
                errors,
                folder: None,
                initial: false,
            };
            if let Err(e) = app_handle.emit("watch-ingest", payload) {
                error!("[watch] 推送入库事件失败：{e}");
            }
        }
    }
}

// ── 监控文件夹命令 ─────────────────────────────────────

/// 添加监控文件夹：保存配置 + 启动监听 + 初始全量扫描入库
#[tauri::command]
pub(crate) async fn add_watch_folder(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<WatchState>>,
    path: String,
) -> Result<(), String> {
    let p = Path::new(&path);
    if !p.exists() || !p.is_dir() {
        return Err("文件夹不存在或不是有效目录".to_string());
    }

    // 写入配置
    {
        let mut folders = state.folders.lock().unwrap();
        if let Some(f) = folders.iter_mut().find(|f| f.path == path) {
            f.enabled = true;
        } else {
            folders.push(WatchFolder {
                path: path.clone(),
                enabled: true,
            });
        }
        save_watch_folders(&app, &folders)?;
    }

    // 重建监听器（纳入新文件夹）
    rebuild_watcher(state.inner());

    // 后台初始扫描：将文件夹内已有音频全部入库
    let app_clone = app.clone();
    let folder = path.clone();
    let _handle = tauri::async_runtime::spawn_blocking(move || {
        match scan_folder_sync(&folder) {
            Ok(tracks) => {
                let _ = app_clone.emit(
                    "watch-ingest",
                    WatchIngestEvent {
                        tracks,
                        errors: vec![],
                        folder: Some(folder),
                        initial: true,
                    },
                );
            }
            Err(_) => {
                // 文件夹内暂无音频文件，不影响监听
            }
        }
    });

    Ok(())
}

/// 移除监控文件夹
#[tauri::command]
pub(crate) fn remove_watch_folder(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<WatchState>>,
    path: String,
) -> Result<(), String> {
    {
        let mut folders = state.folders.lock().unwrap();
        folders.retain(|f| f.path != path);
        save_watch_folders(&app, &folders)?;
    }
    rebuild_watcher(state.inner());
    Ok(())
}

/// 获取所有监控文件夹配置
#[tauri::command]
pub(crate) fn get_watch_folders(
    state: tauri::State<'_, Arc<WatchState>>,
) -> Result<Vec<WatchFolder>, String> {
    let folders = state.folders.lock().unwrap();
    Ok(folders.clone())
}

/// 启用 / 停用某个监控文件夹
#[tauri::command]
pub(crate) fn toggle_watch_folder(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<WatchState>>,
    path: String,
    enabled: bool,
) -> Result<WatchFolder, String> {
    {
        let mut folders = state.folders.lock().unwrap();
        for f in folders.iter_mut() {
            if f.path == path {
                f.enabled = enabled;
            }
        }
        save_watch_folders(&app, &folders)?;
    }
    rebuild_watcher(state.inner());

    let folders = state.folders.lock().unwrap();
    folders
        .iter()
        .find(|f| f.path == path)
        .cloned()
        .ok_or_else(|| "文件夹不存在".to_string())
}
