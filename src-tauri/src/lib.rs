use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::sync::mpsc;
use std::collections::HashMap;
use std::time::{Duration, Instant};
use lofty::prelude::*;
use tauri::{Manager, Emitter};
use notify::{Watcher, RecommendedWatcher, RecursiveMode, Config, EventKind};

// ── AI 聊天相关(保留) ──────────────────────────────────

#[derive(Deserialize, Serialize)]
struct ChatMessage {
    role: String,
    content: String,
}

#[derive(Deserialize)]
struct DeepSeekChoice {
    message: ChatMessageOut,
}

#[derive(Deserialize)]
struct ChatMessageOut {
    content: String,
}

#[derive(Deserialize)]
struct DeepSeekResponse {
    choices: Vec<DeepSeekChoice>,
}

#[tauri::command]
async fn chat_deepseek(messages: Vec<ChatMessage>) -> Result<String, String> {
    let api_key = std::env::var("DEEPSEEK_API_KEY").map_err(|_| {
        "未配置 DEEPSEEK_API_KEY。请在项目根目录的 .env 文件（参考 .env.example）或环境变量中设置。".to_string()
    })?;

    if messages.is_empty() {
        return Err("messages 不能为空".to_string());
    }

    let model = std::env::var("DEEPSEEK_MODEL").unwrap_or_else(|_| "deepseek-chat".to_string());

    let client = reqwest::Client::new();
    let resp = client
        .post("https://api.deepseek.com/chat/completions")
        .bearer_auth(api_key)
        .header("Content-Type", "application/json")
        .json(&serde_json::json!({
            "model": model,
            "messages": messages,
            "temperature": 0.7,
        }))
        .send()
        .await
        .map_err(|e| format!("请求 DeepSeek 失败：{e}"))?;

    let status = resp.status();
    if !status.is_success() {
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("DeepSeek API 返回错误 {status}：{body}"));
    }

    let data: DeepSeekResponse = resp
        .json()
        .await
        .map_err(|e| format!("解析 DeepSeek 响应失败：{e}"))?;

    data.choices
        .into_iter()
        .next()
        .map(|c| c.message.content)
        .ok_or_else(|| "DeepSeek 未返回任何内容".to_string())
}

// ── AI 生成专辑/艺术家描述 ─────────────────────────────

#[derive(Deserialize)]
struct GenerateDescRequest {
    entity_type: String, // "artist" or "album"
    name: String,
    artist: Option<String>, // album 时提供艺术家名
    tracks: Vec<String>,     // 示例曲目名列表
}

#[derive(Serialize)]
struct GenerateDescResult {
    content: String,
}

#[tauri::command]
async fn generate_description(req: GenerateDescRequest) -> Result<GenerateDescResult, String> {
    let api_key = std::env::var("DEEPSEEK_API_KEY").map_err(|_| {
        "未配置 DEEPSEEK_API_KEY。请在项目根目录的 .env 文件（参考 .env.example）或环境变量中设置。".to_string()
    })?;

    let model = std::env::var("DEEPSEEK_MODEL").unwrap_or_else(|_| "deepseek-chat".to_string());

    let prompt = match req.entity_type.as_str() {
        "album" => {
            let artist_info = req.artist.as_deref().unwrap_or("未知艺术家");
            let track_list = if req.tracks.is_empty() {
                String::new()
            } else {
                format!("\n曲目列表：{}", req.tracks.join("、"))
            };
            format!(
                "你是一个音乐鉴赏专家。请用简洁优美的中文（50-80字）介绍专辑「{}」（艺术家：{}）。{}",
                req.name, artist_info, track_list
            )
        }
        _ => {
            let track_list = if req.tracks.is_empty() {
                String::new()
            } else {
                format!("\n代表曲目：{}", req.tracks.join("、"))
            };
            format!(
                "你是一个音乐鉴赏专家。请用简洁优美的中文（50-80字）介绍艺术家「{}」。{}",
                req.name, track_list
            )
        }
    };

    let client = reqwest::Client::new();
    let resp = client
        .post("https://api.deepseek.com/chat/completions")
        .bearer_auth(api_key)
        .header("Content-Type", "application/json")
        .json(&serde_json::json!({
            "model": model,
            "messages": [
                { "role": "system", "content": "你是一个专业的音乐评论家，擅长用精炼优美的文字介绍音乐作品。" },
                { "role": "user", "content": prompt }
            ],
            "temperature": 0.8,
            "max_tokens": 200,
        }))
        .send()
        .await
        .map_err(|e| format!("请求 DeepSeek 失败：{e}"))?;

    let status = resp.status();
    if !status.is_success() {
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("DeepSeek API 返回错误 {status}：{body}"));
    }

    let data: DeepSeekResponse = resp
        .json()
        .await
        .map_err(|e| format!("解析 DeepSeek 响应失败：{e}"))?;

    let content = data.choices
        .into_iter()
        .next()
        .map(|c| c.message.content)
        .ok_or_else(|| "DeepSeek 未返回任何内容".to_string())?;

    Ok(GenerateDescResult { content })
}

// ── 音频扫描 ───────────────────────────────────────────

const AUDIO_EXT: &[&str] = &[
    "mp3", "wav", "flac", "ogg", "oga", "m4a", "m4b", "aac", "alac",
    "opus", "wma", "aiff", "aif", "ape", "wv", "dsf", "dff",
    "caf", "ac3", "tta", "mpc", "spx",
];

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct AudioTrack {
    name: String,
    path: String,
    duration: f64,
    cover: Option<String>,
    artist: Option<String>,
    album: Option<String>,
    lyrics: Option<String>,
}

/// 判断路径是否为受支持的音频文件
fn is_audio_path(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|s| AUDIO_EXT.contains(&s.to_lowercase().as_str()))
        .unwrap_or(false)
}

fn scan_folder_sync(dir: &str) -> Result<Vec<AudioTrack>, String> {
    let mut tracks = Vec::new();

    for entry in walkdir::WalkDir::new(dir)
        .follow_links(true)
        .sort_by_file_name()
        .into_iter()
        .filter_map(|e| e.ok())
    {
        let p = entry.path();
        if !p.is_file() {
            continue;
        }
        let ext = p
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_lowercase());
        if let Some(ref ext) = ext {
            if !AUDIO_EXT.contains(&ext.as_str()) {
                continue;
            }
        } else {
            continue;
        }

        // 解析元数据
        let (duration, cover, artist, album, lyrics) = match parse_audio(p) {
            Ok(m) => (m.0, m.1, m.2, m.3, m.4),
            Err(_) => (0.0, None, None, None, None),
        };

        let name = p
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("Unknown")
            .to_string();

        let path = p.to_string_lossy().to_string();

        tracks.push(AudioTrack {
            name,
            path,
            duration,
            cover,
            artist,
            album,
            lyrics,
        });
    }

    if tracks.is_empty() {
        return Err("该文件夹中没有找到音频文件".to_string());
    }

    Ok(tracks)
}

type AudioMeta = (f64, Option<String>, Option<String>, Option<String>, Option<String>);

fn parse_audio(path: &Path) -> Result<AudioMeta, String> {
    use base64::Engine;
    let tagged = lofty::read_from_path(path)
        .map_err(|e| format!("无法读取音频：{e}"))?;

    let duration = tagged.properties().duration().as_secs_f64();

    let tag = tagged.primary_tag().or_else(|| tagged.first_tag());

    let mut cover: Option<String> = None;
    let mut artist: Option<String> = None;
    let mut album: Option<String> = None;

    if let Some(t) = tag {
        // 封面
        if let Some(pic) = t.pictures().first() {
            let mime = pic.mime_type();
            if let Some(ty) = mime {
                let b64 = base64::engine::general_purpose::STANDARD.encode(pic.data());
                cover = Some(format!("data:{ty};base64,{b64}"));
            }
        }

        // 艺术家
        artist = t.artist().map(|a| a.to_string());

        // 专辑
        album = t.album().map(|a| a.to_string());
    }

    // 歌词:优先读同目录 .lrc 文件,其次读内嵌标签
    let lyrics = if let Some(l) = read_lrc_file(path) {
        Some(l)
    } else {
        tag.and_then(|t| {
            for item in t.items() {
                let k = format!("{:?}", item.key()).to_lowercase();
                if k.contains("lyric") {
                    let text = match item.value() {
                        lofty::tag::ItemValue::Text(s)
                        | lofty::tag::ItemValue::Locator(s) => s.clone(),
                        _ => continue,
                    };
                    return Some(text);
                }
            }
            None
        })
    };

    Ok((duration, cover, artist, album, lyrics))
}

fn read_lrc_file(audio_path: &Path) -> Option<String> {
    let lrc = audio_path.with_extension("lrc");
    if lrc.exists() {
        std::fs::read_to_string(&lrc).ok()
    } else {
        None
    }
}

#[tauri::command]
async fn scan_folder(path: String) -> Result<Vec<AudioTrack>, String> {
    let result = tauri::async_runtime::spawn_blocking(move || scan_folder_sync(&path))
        .await
        .map_err(|e| format!("扫描任务失败：{e}"))?;
    result
}

// ── 文件夹持久化(扫描历史) ─────────────────────────────

fn folders_path(app: &tauri::AppHandle) -> std::path::PathBuf {
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| std::path::PathBuf::from("."))
        .join("scan_folders.json")
}

#[tauri::command]
fn save_scan_folder(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let p = folders_path(&app);
    let mut folders: Vec<String> = if p.exists() {
        let json =
            std::fs::read_to_string(&p).map_err(|e| format!("读取失败：{e}"))?;
        serde_json::from_str(&json).unwrap_or_default()
    } else {
        Vec::new()
    };
    folders.retain(|f| f != &path);
    folders.insert(0, path);
    if folders.len() > 20 {
        folders.truncate(20);
    }
    let json = serde_json::to_string_pretty(&folders)
        .map_err(|e| format!("序列化失败：{e}"))?;
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{e}"))?;
    }
    std::fs::write(&p, json).map_err(|e| format!("写入失败：{e}"))?;
    Ok(())
}

#[tauri::command]
fn get_scan_folders(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    let p = folders_path(&app);
    if !p.exists() {
        return Ok(Vec::new());
    }
    let json = std::fs::read_to_string(&p).map_err(|e| format!("读取失败：{e}"))?;
    serde_json::from_str(&json).map_err(|e| format!("解析失败：{e}"))
}

#[tauri::command]
fn remove_scan_folder(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let p = folders_path(&app);
    if !p.exists() {
        return Ok(());
    }
    let json = std::fs::read_to_string(&p).map_err(|e| format!("读取失败：{e}"))?;
    let mut folders: Vec<String> = serde_json::from_str(&json).unwrap_or_default();
    folders.retain(|f| f != &path);
    let json = serde_json::to_string_pretty(&folders).map_err(|e| format!("序列化失败：{e}"))?;
    std::fs::write(&p, json).map_err(|e| format!("写入失败：{e}"))?;
    Ok(())
}

// ════════════════════════════════════════════════════════════
//  多路径文件监控与自动入库
// ════════════════════════════════════════════════════════════

/// 一个被监控的文件夹配置
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct WatchFolder {
    pub path: String,
    pub enabled: bool,
}

/// 单个文件入库失败的错误信息
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct IngestError {
    pub path: String,
    pub message: String,
}

/// 推送给前端的入库结果事件
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct WatchIngestEvent {
    /// 成功入库的曲目
    pub tracks: Vec<AudioTrack>,
    /// 入库失败的文件
    pub errors: Vec<IngestError>,
    /// 触发入库的文件夹（初始扫描时有值）
    pub folder: Option<String>,
    /// 是否为初始扫描（添加监控文件夹时的全量扫描）
    pub initial: bool,
}

/// 全局监控状态，由 Tauri 托管
pub struct WatchState {
    /// notify 文件监听器，重建时替换
    watcher: Mutex<Option<RecommendedWatcher>>,
    /// 已配置的监控文件夹列表
    folders: Mutex<Vec<WatchFolder>>,
    /// 监听器 → worker 线程的通道：新文件路径
    notify_tx: mpsc::Sender<PathBuf>,
}

/// watch_folders.json 持久化路径
fn watch_folders_file(app: &tauri::AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("watch_folders.json")
}

/// 从磁盘加载监控文件夹配置
fn load_watch_folders(app: &tauri::AppHandle) -> Vec<WatchFolder> {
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
fn rebuild_watcher(state: &Arc<WatchState>) {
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
            eprintln!("[watch] 创建文件监听器失败：{e}");
            return;
        }
    };

    // 逐个添加监听路径（递归监听子目录）
    for path in &enabled_paths {
        if let Err(e) = watcher.watch(Path::new(path), RecursiveMode::Recursive) {
            eprintln!("[watch] 监听文件夹失败 {path}：{e}");
        }
    }

    if !enabled_paths.is_empty() {
        eprintln!("[watch] 已开始监听 {} 个文件夹", enabled_paths.len());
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
fn watch_worker(rx: mpsc::Receiver<PathBuf>, app_handle: tauri::AppHandle) {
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
                eprintln!("[watch] 通道已断开，worker 线程退出");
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
                eprintln!("[watch] 推送入库事件失败：{e}");
            }
        }
    }
}

// ── 监控文件夹命令 ─────────────────────────────────────

/// 添加监控文件夹：保存配置 + 启动监听 + 初始全量扫描入库
#[tauri::command]
async fn add_watch_folder(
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
fn remove_watch_folder(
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
fn get_watch_folders(state: tauri::State<'_, Arc<WatchState>>) -> Result<Vec<WatchFolder>, String> {
    let folders = state.folders.lock().unwrap();
    Ok(folders.clone())
}

/// 启用 / 停用某个监控文件夹
#[tauri::command]
fn toggle_watch_folder(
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    dotenvy::dotenv().ok();

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let handle = app.handle();

            // 加载已持久化的监控文件夹
            let folders = load_watch_folders(handle);

            // 创建通道：监听器回调 → worker 线程
            let (tx, rx) = mpsc::channel::<PathBuf>();

            let state = Arc::new(WatchState {
                watcher: Mutex::new(None),
                folders: Mutex::new(folders),
                notify_tx: tx,
            });

            // 按已保存配置启动监听
            rebuild_watcher(&state);

            // 启动后台 worker 线程
            let worker_handle = handle.clone();
            std::thread::spawn(move || {
                watch_worker(rx, worker_handle);
            });

            app.manage(state);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            chat_deepseek,
            generate_description,
            scan_folder,
            save_scan_folder,
            get_scan_folders,
            remove_scan_folder,
            add_watch_folder,
            remove_watch_folder,
            get_watch_folders,
            toggle_watch_folder,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
