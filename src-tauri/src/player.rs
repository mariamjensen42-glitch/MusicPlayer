use std::fs::File;
use std::io::{BufReader, Read, Seek};
use std::path::PathBuf;
use std::sync::mpsc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use log::{error, info};
use rodio::source::Source;
use rodio::{Decoder, DeviceSinkBuilder, Player};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

/// 暂停/停止/恢复时使用的快速淡入淡出时长
const FADE_FAST_DURATION: Duration = Duration::from_millis(300);
/// 淡入/交叉淡化配置(毫秒);crossfade 为 0 时关闭交叉淡化(切歌立即切换)
#[derive(Clone, Copy)]
struct FadeConfig {
    fade_in_ms: u64,
    crossfade_ms: u64,
}

impl Default for FadeConfig {
    fn default() -> Self {
        Self {
            fade_in_ms: 1200,
            crossfade_ms: 1200,
        }
    }
}

/// 主循环节拍:决定淡入淡出的平滑度与命令响应延迟
const TICK_DURATION: Duration = Duration::from_millis(50);
/// 进度事件上报周期(每 N 拍上报一次,约 250ms)
const PROGRESS_EVERY_TICKS: u32 = 5;
/// 播放中恢复状态落盘的最小间隔(秒)
const RESUME_SAVE_INTERVAL: f64 = 5.0;

/// 播放命令(发送到专用播放线程)
pub(crate) enum PlayerCommand {
    /// 播放文件。若当前有曲目在播则与之交叉淡化;play=false 时仅载入不播放(恢复暂停态)
    Play {
        path: String,
        start: f64,
        play: bool,
    },
    /// 播放在线曲目(URL + 时长)。交叉淡化与本地一致;不写恢复状态(链接可能过期)
    PlayUrl {
        url: String,
        duration: f64,
        start: f64,
        play: bool,
    },
    /// 暂停(先快速淡出)
    Pause,
    /// 恢复播放(快速淡入)
    Resume,
    /// 跳转到指定秒
    Seek(f64),
    /// 设置音量(0.0 - 1.0)
    Volume(f32),
    /// 停止并清空
    Stop,
    /// 立即把当前播放位置写入恢复文件(退出前调用)
    SaveNow,
    /// 文件被重命名后同步播放器中的路径(标签编辑的"按标签重命名")
    UpdatePath { old_path: String, new_path: String },
    /// 更新淡入/交叉淡化时长(设置页调整;crossfade 0 = 关闭交叉淡化)
    SetFadeConfig { fade_in_ms: u64, crossfade_ms: u64 },
}

/// 播放器状态句柄(Tauri managed state)
pub(crate) struct PlayerState {
    pub(crate) tx: mpsc::Sender<PlayerCommand>,
}

impl PlayerState {
    pub(crate) fn send(&self, cmd: PlayerCommand) -> Result<(), String> {
        self.tx
            .send(cmd)
            .map_err(|_| "播放器线程不可用".to_string())
    }
}

/// 推送给前端的播放进度事件
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PlayerProgress {
    position: f64,
    duration: f64,
    playing: bool,
}

/// 上次播放位置(持久化到 app_data_dir/resume_state.json,启动时恢复)
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ResumeState {
    pub(crate) path: String,
    pub(crate) position: f64,
    pub(crate) playing: bool,
    pub(crate) updated_at: f64,
}

// ── 恢复状态持久化 ─────────────────────────────────

fn resume_file(app: &AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("resume_state.json")
}

pub(crate) fn save_resume(app: &AppHandle, state: &ResumeState) {
    let p = resume_file(app);
    if let Some(parent) = p.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let json = match serde_json::to_string_pretty(state) {
        Ok(j) => j,
        Err(e) => {
            error!("[player] 序列化恢复状态失败：{e}");
            return;
        }
    };
    if let Err(e) = std::fs::write(&p, json) {
        error!("[player] 写入恢复状态失败：{e}");
    }
}

fn clear_resume(app: &AppHandle) {
    let p = resume_file(app);
    if p.exists() {
        let _ = std::fs::remove_file(p);
    }
}

/// 读取上次播放位置(前端启动时调用;无记录或损坏返回 None)
#[tauri::command]
pub(crate) fn get_resume_state(app: tauri::AppHandle) -> Option<ResumeState> {
    let p = resume_file(&app);
    if !p.exists() {
        return None;
    }
    std::fs::read_to_string(&p)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
}

fn now_secs() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

// ── 淡入淡出 / 交叉淡化 ────────────────────────────

/// 音量渐变(用于淡入淡出与交叉淡化)
struct Ramp {
    player: usize,
    from: f32,
    to: f32,
    started: Instant,
    duration: Duration,
}

/// 渐变过程中的音量插值(0 <= t <= 1)
fn ramp_value(from: f32, to: f32, t: f32) -> f32 {
    from + (to - from) * t.clamp(0.0, 1.0)
}

/// 曲目剩余不足尾段时长时,返回需要淡出的剩余秒数
fn tail_fade_remaining(dur: f64, pos: f64, tail: f64) -> Option<f64> {
    let remaining = dur - pos;
    if remaining > 0.0 && remaining <= tail {
        Some(remaining)
    } else {
        None
    }
}

/// 所有渐变完成后的收尾动作
#[derive(Clone, Copy)]
enum FadeAction {
    /// 交叉淡化完成:清空已淡出的旧 player
    ClearFaded(usize),
    /// 淡出完成后暂停两个 player
    PauseAll,
    /// 淡出完成后清空两个 player(停止)
    StopAll,
}

/// 立即落地未完成的收尾动作并清空渐变,避免状态悬挂
fn cancel_fades(
    players: &[Player; 2],
    ramps: &mut Vec<Ramp>,
    fade_action: &mut Option<FadeAction>,
) {
    if let Some(action) = fade_action.take() {
        match action {
            FadeAction::ClearFaded(i) => players[i].clear(),
            FadeAction::PauseAll => players.iter().for_each(|p| p.pause()),
            FadeAction::StopAll => players.iter().for_each(|p| p.clear()),
        }
    }
    ramps.clear();
}

/// 推进音量渐变;全部完成后执行 fade_action 收尾
fn update_fades(
    players: &[Player; 2],
    ramps: &mut Vec<Ramp>,
    fade_action: &mut Option<FadeAction>,
    volumes: &mut [f32; 2],
    user_volume: f32,
) {
    if ramps.is_empty() {
        return;
    }
    let now = Instant::now();
    let mut remaining = Vec::with_capacity(ramps.len());
    for r in ramps.drain(..) {
        let t = (now.duration_since(r.started).as_secs_f64() / r.duration.as_secs_f64()) as f32;
        let v = ramp_value(r.from, r.to, t);
        players[r.player].set_volume(v);
        volumes[r.player] = v;
        if t < 1.0 {
            remaining.push(r);
        }
    }
    if !remaining.is_empty() {
        *ramps = remaining;
        return;
    }
    if let Some(action) = fade_action.take() {
        match action {
            FadeAction::ClearFaded(i) => {
                players[i].clear();
                volumes[i] = user_volume;
            }
            FadeAction::PauseAll => {
                players.iter().for_each(|p| p.pause());
                volumes[0] = 0.0;
                volumes[1] = 0.0;
            }
            FadeAction::StopAll => {
                players.iter().for_each(|p| p.clear());
            }
        }
    }
}

// ── 解码与播放 ─────────────────────────────────────

/// 可定位的解码来源：本地文件或在线流（见 crate::http_stream）
/// rodio 要求 `Read + Seek + Send + Sync`；多非自动 trait 不能直接作为
/// trait object，用包装 trait 表达。
trait AudioSource: Read + Seek + Send + Sync {}
impl<T: Read + Seek + Send + Sync> AudioSource for T {}
type DynReader = Box<dyn AudioSource>;

/// 打开并解码本地音频文件,返回解码器与时长(秒)
fn make_local_source(path: &str) -> Result<(rodio::Decoder<DynReader>, f64), String> {
    let file = File::open(path).map_err(|e| format!("无法打开文件：{e}"))?;
    let reader: DynReader = Box::new(BufReader::new(file));
    let source = Decoder::new(reader).map_err(|e| format!("无法解码：{e}"))?;
    let duration = source
        .total_duration()
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0);
    Ok((source, duration))
}

/// 打开并解码在线音频流（时长由前端搜索结果提供，不在此探测——那需要下载全曲）
fn make_online_source(url: &str) -> Result<rodio::Decoder<DynReader>, String> {
    let stream =
        crate::http_stream::HttpStream::open(url).map_err(|e| format!("无法打开在线音频：{e}"))?;
    let reader: DynReader = Box::new(BufReader::new(stream));
    Decoder::new(reader).map_err(|e| format!("无法解码在线音频：{e}"))
}

/// 当前曲目：key（本地路径或在线 URL）、时长、player 下标、是否在线。
/// 在线曲目不写入恢复状态（CDN 链接会过期，重启后无法续播）。
struct Current {
    key: String,
    duration: f64,
    idx: usize,
    online: bool,
}

/// 交叉淡化编排：清空/淡出旧曲目并起播新曲目，返回新的当前曲目。
/// 调用方必须先成功解码（解码失败时保持旧曲目继续播放）。
#[allow(clippy::too_many_arguments)]
fn begin_play(
    players: &[Player; 2],
    current: Option<&Current>,
    source: rodio::Decoder<DynReader>,
    key: String,
    duration: f64,
    start: f64,
    play: bool,
    online: bool,
    fade_config: FadeConfig,
    user_volume: f32,
    ramps: &mut Vec<Ramp>,
    fade_action: &mut Option<FadeAction>,
    volumes: &mut [f32; 2],
) -> Current {
    cancel_fades(players, ramps, fade_action);
    let old_idx = current.map(|c| c.idx);
    let new_idx = old_idx.map_or(0, |i| 1 - i);
    let fade_dur = if old_idx.is_some() {
        Duration::from_millis(fade_config.crossfade_ms)
    } else {
        Duration::from_millis(fade_config.fade_in_ms)
    };
    // 淡入时长为 0 时直接以目标音量起播,不做淡入
    let initial_vol = if play && fade_dur > Duration::ZERO {
        0.0
    } else {
        user_volume
    };

    start_on(&players[new_idx], source, start, play, initial_vol);
    volumes[new_idx] = initial_vol;

    if play && fade_dur > Duration::ZERO {
        // 新曲目从 0 淡入(与旧曲目重叠时为交叉淡化)
        ramps.push(Ramp {
            player: new_idx,
            from: 0.0,
            to: user_volume,
            started: Instant::now(),
            duration: fade_dur,
        });
    }
    if let Some(i) = old_idx {
        let crossfade = Duration::from_millis(fade_config.crossfade_ms);
        if players[i].is_paused() || players[i].empty() {
            // 旧曲目已暂停/已播完:无需淡出,直接清空
            players[i].clear();
        } else if crossfade.is_zero() {
            // 交叉淡化关闭:旧曲目立即清空(切歌即时切换)
            players[i].clear();
        } else {
            // 旧曲目淡出,完成后清空其队列
            ramps.push(Ramp {
                player: i,
                from: volumes[i],
                to: 0.0,
                started: Instant::now(),
                duration: crossfade,
            });
            *fade_action = Some(FadeAction::ClearFaded(i));
        }
    }

    Current {
        key,
        duration,
        idx: new_idx,
        online,
    }
}

/// 清空目标 player 并播放新曲目。play=false 时保持暂停(用于恢复未播放的暂停态)。
fn start_on<S>(player: &Player, source: S, start: f64, play: bool, volume: f32)
where
    S: Source<Item = f32> + Send + 'static,
{
    player.clear();
    player.set_volume(volume);
    if !play {
        // 先暂停再 append,避免载入瞬间的爆音
        player.pause();
    }
    player.append(source);
    if start > 0.0 {
        // 从头 seek 到目标位置(向前,各格式均支持);失败不阻断播放
        let _ = player.try_seek(Duration::from_secs_f64(start));
    }
    if play {
        player.play();
    }
}

/// 判断是否需要重新解码:目标位置明显早于当前播放位置(>0.25s)时,
/// 解码流内回退不可靠,应重新解码文件。
fn needs_reddecode(pos: f64, cur: f64) -> bool {
    pos + 0.25 < cur
}

/// 播放线程:持有音频输出设备与两个叠加的 Player(交叉淡化用)
pub(crate) fn player_thread(rx: mpsc::Receiver<PlayerCommand>, app: AppHandle) {
    // 打开默认音频输出设备;失败则播放不可用,线程退出
    let mut sink = match DeviceSinkBuilder::open_default_sink() {
        Ok(s) => s,
        Err(e) => {
            error!("[player] 无法打开音频输出设备: {e}");
            return;
        }
    };
    sink.log_on_drop(false);
    let mixer = sink.mixer().clone();

    // 两个 Player 同时混入同一个 mixer:当前曲目 + 交叉淡化的重叠通道
    let players = [Player::connect_new(&mixer), Player::connect_new(&mixer)];

    let mut user_volume: f32 = 0.8;
    for p in &players {
        p.set_volume(user_volume);
    }
    let mut fade_config = FadeConfig::default();
    let mut volumes = [user_volume, user_volume];

    // 当前曲目(key：本地路径或在线 URL, duration, player 下标, 是否在线)
    let mut current: Option<Current> = None;
    let mut ramps: Vec<Ramp> = Vec::new();
    let mut fade_action: Option<FadeAction> = None;
    let mut tick: u32 = 0;
    // 恢复状态落盘节流
    let mut last_saved_at = Instant::now();

    loop {
        match rx.recv_timeout(TICK_DURATION) {
            Ok(cmd) => match cmd {
                PlayerCommand::Play { path, start, play } => {
                    // 先解码成功再交叉淡化:失败时保持旧曲目继续播放,不打断
                    match make_local_source(&path) {
                        Ok((source, duration)) => {
                            current = Some(begin_play(
                                &players,
                                current.as_ref(),
                                source,
                                path.clone(),
                                duration,
                                start,
                                play,
                                false,
                                fade_config,
                                user_volume,
                                &mut ramps,
                                &mut fade_action,
                                &mut volumes,
                            ));
                            last_saved_at = Instant::now();
                            save_resume(
                                &app,
                                &ResumeState {
                                    path,
                                    position: start,
                                    playing: play,
                                    updated_at: now_secs(),
                                },
                            );
                        }
                        Err(msg) => {
                            let _ = app.emit("player-error", format!("无法播放：{msg}"));
                        }
                    }
                }
                PlayerCommand::PlayUrl {
                    url,
                    duration,
                    start,
                    play,
                } => {
                    match make_online_source(&url) {
                        Ok(source) => {
                            current = Some(begin_play(
                                &players,
                                current.as_ref(),
                                source,
                                url,
                                duration,
                                start,
                                play,
                                true,
                                fade_config,
                                user_volume,
                                &mut ramps,
                                &mut fade_action,
                                &mut volumes,
                            ));
                            last_saved_at = Instant::now();
                            // 在线曲目不写恢复状态(链接可能过期)
                        }
                        Err(msg) => {
                            let _ = app.emit("player-error", format!("无法播放：{msg}"));
                        }
                    }
                }
                PlayerCommand::Pause => {
                    cancel_fades(&players, &mut ramps, &mut fade_action);
                    if let Some(c) = &current {
                        let pos = players[c.idx].get_pos().as_secs_f64();
                        ramps.push(Ramp {
                            player: c.idx,
                            from: volumes[c.idx],
                            to: 0.0,
                            started: Instant::now(),
                            duration: FADE_FAST_DURATION,
                        });
                        fade_action = Some(FadeAction::PauseAll);
                        if !c.online {
                            save_resume(
                                &app,
                                &ResumeState {
                                    path: c.key.clone(),
                                    position: pos,
                                    playing: false,
                                    updated_at: now_secs(),
                                },
                            );
                        }
                    } else {
                        for p in &players {
                            p.pause();
                        }
                    }
                }
                PlayerCommand::Resume => {
                    if let Some(c) = &current {
                        let pos = players[c.idx].get_pos().as_secs_f64();
                        if players[c.idx].is_paused() {
                            cancel_fades(&players, &mut ramps, &mut fade_action);
                            players[c.idx].play();
                            ramps.push(Ramp {
                                player: c.idx,
                                from: volumes[c.idx],
                                to: user_volume,
                                started: Instant::now(),
                                duration: FADE_FAST_DURATION,
                            });
                        }
                        if !c.online {
                            save_resume(
                                &app,
                                &ResumeState {
                                    path: c.key.clone(),
                                    position: pos,
                                    playing: true,
                                    updated_at: now_secs(),
                                },
                            );
                        }
                    }
                }
                PlayerCommand::Seek(pos) => {
                    cancel_fades(&players, &mut ramps, &mut fade_action);
                    for p in &players {
                        p.set_volume(user_volume);
                    }
                    volumes = [user_volume, user_volume];
                    if let Some(c) = &current {
                        let key = c.key.clone();
                        let i = c.idx;
                        let online = c.online;
                        let cur = players[i].get_pos().as_secs_f64();
                        if needs_reddecode(pos, cur) {
                            // 向后 seek:symphonia 对部分格式不支持在解码流内回退(ForwardOnly),
                            // 重新打开来源并从头 seek 到目标位置(向前,各格式均支持)
                            let was_paused = players[i].is_paused();
                            let result = if online {
                                make_online_source(&key)
                            } else {
                                make_local_source(&key).map(|(s, _)| s)
                            };
                            match result {
                                Ok(source) => {
                                    start_on(&players[i], source, pos, !was_paused, user_volume);
                                }
                                Err(msg) => {
                                    current = None;
                                    if was_paused {
                                        players[i].pause();
                                    }
                                    let _ = app.emit("player-error", format!("seek 失败：{msg}"));
                                }
                            }
                        } else {
                            // 向前 seek:直接在当前解码流内跳转
                            if let Err(e) = players[i].try_seek(Duration::from_secs_f64(pos)) {
                                error!("[player] seek 失败：{e:?}");
                            }
                        }
                        if !online {
                            let playing = !players[i].empty() && !players[i].is_paused();
                            save_resume(
                                &app,
                                &ResumeState {
                                    path: key,
                                    position: pos,
                                    playing,
                                    updated_at: now_secs(),
                                },
                            );
                        }
                    }
                }
                PlayerCommand::Volume(v) => {
                    user_volume = v.clamp(0.0, 1.0);
                    cancel_fades(&players, &mut ramps, &mut fade_action);
                    for p in &players {
                        p.set_volume(user_volume);
                    }
                    volumes = [user_volume, user_volume];
                }
                PlayerCommand::Stop => {
                    cancel_fades(&players, &mut ramps, &mut fade_action);
                    if let Some(c) = &current {
                        ramps.push(Ramp {
                            player: c.idx,
                            from: volumes[c.idx],
                            to: 0.0,
                            started: Instant::now(),
                            duration: FADE_FAST_DURATION,
                        });
                        fade_action = Some(FadeAction::StopAll);
                    } else {
                        for p in &players {
                            p.clear();
                        }
                    }
                    current = None;
                    clear_resume(&app);
                }
                PlayerCommand::SaveNow => {
                    if let Some(c) = &current {
                        if !c.online {
                            let pos = players[c.idx].get_pos().as_secs_f64();
                            let playing = !players[c.idx].empty() && !players[c.idx].is_paused();
                            save_resume(
                                &app,
                                &ResumeState {
                                    path: c.key.clone(),
                                    position: pos,
                                    playing,
                                    updated_at: now_secs(),
                                },
                            );
                        }
                    }
                }
                PlayerCommand::SetFadeConfig {
                    fade_in_ms,
                    crossfade_ms,
                } => {
                    fade_config = FadeConfig {
                        fade_in_ms,
                        crossfade_ms,
                    };
                }
                PlayerCommand::UpdatePath { old_path, new_path } => {
                    if let Some(c) = &mut current {
                        if !c.online && c.key == old_path {
                            c.key = new_path.clone();
                            let pos = players[c.idx].get_pos().as_secs_f64();
                            let playing = !players[c.idx].empty() && !players[c.idx].is_paused();
                            save_resume(
                                &app,
                                &ResumeState {
                                    path: new_path,
                                    position: pos,
                                    playing,
                                    updated_at: now_secs(),
                                },
                            );
                        }
                    }
                }
            },
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }

        // 推进音量渐变(淡入淡出/交叉淡化)
        update_fades(
            &players,
            &mut ramps,
            &mut fade_action,
            &mut volumes,
            user_volume,
        );

        // 曲目自然结束前的结尾淡出(剩余不足交叉淡化时长时平滑降到 0)
        if let Some(c) = &current {
            let tail = fade_config.crossfade_ms as f64 / 1000.0;
            if !players[c.idx].is_paused()
                && volumes[c.idx] > 0.001
                && !ramps.iter().any(|r| r.player == c.idx)
            {
                let pos = players[c.idx].get_pos().as_secs_f64();
                if let Some(remaining) = tail_fade_remaining(c.duration, pos, tail) {
                    ramps.push(Ramp {
                        player: c.idx,
                        from: volumes[c.idx],
                        to: 0.0,
                        started: Instant::now(),
                        duration: Duration::from_secs_f64(remaining.max(0.05)),
                    });
                }
            }
        }

        // 结束检测:当前曲目自然播放完毕
        let mut ended_idx: Option<usize> = None;
        if let Some(c) = &current {
            if players[c.idx].empty() && !players[c.idx].is_paused() {
                ended_idx = Some(c.idx);
            }
        }
        if let Some(i) = ended_idx {
            current = None;
            ramps.retain(|r| r.player != i);
            volumes[i] = user_volume;
            // 曲目已播完:清除恢复记录,避免重启后从结尾继续
            clear_resume(&app);
            info!("[player] 曲目播放完毕");
            if let Err(e) = app.emit("player-ended", ()) {
                error!("[player] 结束事件推送失败：{e}");
            }
            // 跳过本轮进度上报:前端 handleEnded 会立即 setProgress(0)/切歌,避免进度条闪跳到旧时长
            tick = tick.wrapping_add(1);
            continue;
        }

        // 进度上报(每 PROGRESS_EVERY_TICKS 拍一次,约 250ms)
        tick = tick.wrapping_add(1);
        if tick.is_multiple_of(PROGRESS_EVERY_TICKS) {
            let (position, playing) = match &current {
                Some(c) => {
                    let pos = players[c.idx].get_pos().as_secs_f64();
                    let playing = !players[c.idx].empty() && !players[c.idx].is_paused();
                    // 播放中节流保存恢复位置(约每 5 秒);在线曲目不保存
                    if !c.online
                        && playing
                        && last_saved_at.elapsed().as_secs_f64() >= RESUME_SAVE_INTERVAL
                    {
                        last_saved_at = Instant::now();
                        save_resume(
                            &app,
                            &ResumeState {
                                path: c.key.clone(),
                                position: pos,
                                playing: true,
                                updated_at: now_secs(),
                            },
                        );
                    }
                    (pos, playing)
                }
                None => (0.0, false),
            };
            let duration = current.as_ref().map(|c| c.duration).unwrap_or(0.0);
            if let Err(e) = app.emit(
                "player-progress",
                PlayerProgress {
                    position,
                    duration,
                    playing,
                },
            ) {
                error!("[player] 进度上报失败：{e}");
            }
        }
    }
}

// ── Tauri 命令 ─────────────────────────────────────

#[tauri::command]
pub(crate) fn player_play(
    state: tauri::State<'_, PlayerState>,
    path: String,
    start: f64,
    play: bool,
) -> Result<(), String> {
    state.send(PlayerCommand::Play { path, start, play })
}

#[tauri::command]
pub(crate) fn player_play_url(
    state: tauri::State<'_, PlayerState>,
    url: String,
    duration: f64,
    start: f64,
    play: bool,
) -> Result<(), String> {
    state.send(PlayerCommand::PlayUrl {
        url,
        duration,
        start,
        play,
    })
}

#[tauri::command]
pub(crate) fn player_pause(state: tauri::State<'_, PlayerState>) -> Result<(), String> {
    state.send(PlayerCommand::Pause)
}

#[tauri::command]
pub(crate) fn player_resume(state: tauri::State<'_, PlayerState>) -> Result<(), String> {
    state.send(PlayerCommand::Resume)
}

#[tauri::command]
pub(crate) fn player_seek(state: tauri::State<'_, PlayerState>, pos: f64) -> Result<(), String> {
    state.send(PlayerCommand::Seek(pos))
}

#[tauri::command]
pub(crate) fn player_set_volume(
    state: tauri::State<'_, PlayerState>,
    volume: f32,
) -> Result<(), String> {
    state.send(PlayerCommand::Volume(volume))
}

#[tauri::command]
pub(crate) fn player_set_fade_config(
    state: tauri::State<'_, PlayerState>,
    fade_in_ms: u64,
    crossfade_ms: u64,
) -> Result<(), String> {
    state.send(PlayerCommand::SetFadeConfig {
        fade_in_ms,
        crossfade_ms,
    })
}

#[tauri::command]
pub(crate) fn player_stop(state: tauri::State<'_, PlayerState>) -> Result<(), String> {
    state.send(PlayerCommand::Stop)
}

// ── 单元测试 ───────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use rodio::source::Source;

    #[test]
    fn needs_reddecode_detects_backward_seek() {
        // 明显回退(>0.25s)→ 需要重新解码
        assert!(needs_reddecode(0.5, 2.0));
        assert!(needs_reddecode(1.7, 2.0));
        // 前进或微小回退(<=0.25s)→ 流内 seek 即可
        assert!(!needs_reddecode(2.5, 2.0));
        assert!(!needs_reddecode(2.0, 2.0));
        assert!(!needs_reddecode(1.9, 2.0));
    }

    #[test]
    fn ramp_value_interpolates_and_clamps() {
        assert_eq!(ramp_value(0.0, 1.0, 0.5), 0.5);
        assert_eq!(ramp_value(1.0, 0.0, 0.25), 0.75);
        // 越界时间被钳制到 [0,1]
        assert_eq!(ramp_value(0.0, 1.0, 2.0), 1.0);
        assert_eq!(ramp_value(0.0, 1.0, -1.0), 0.0);
    }

    #[test]
    fn tail_fade_triggers_only_near_end() {
        assert_eq!(tail_fade_remaining(300.0, 298.5, 2.0), Some(1.5));
        // 浮点差值可能带尾数误差,使用近似比较
        let near_end = tail_fade_remaining(300.0, 299.9, 2.0);
        assert!(
            matches!(near_end, Some(r) if (r - 0.1).abs() < 1e-6),
            "got {near_end:?}"
        );
        // 剩余超过尾段时长 → 不淡出
        assert_eq!(tail_fade_remaining(300.0, 295.0, 2.0), None);
        // 已播完/超时 → 不淡出
        assert_eq!(tail_fade_remaining(300.0, 300.0, 2.0), None);
    }

    #[test]
    fn resume_state_serializes_camel_case() {
        let s = ResumeState {
            path: "a.mp3".into(),
            position: 12.5,
            playing: true,
            updated_at: 1.0,
        };
        let json = serde_json::to_value(&s).unwrap();
        assert_eq!(json["path"], "a.mp3");
        assert_eq!(json["position"], 12.5);
        assert_eq!(json["playing"], true);
        assert_eq!(json["updatedAt"], 1.0);
        // 反序列化保持字段一致
        let back: ResumeState = serde_json::from_value(json).unwrap();
        assert_eq!(back.path, "a.mp3");
        assert_eq!(back.position, 12.5);
        assert!(back.playing);
        assert_eq!(back.updated_at, 1.0);
    }

    /// 生成 16-bit 单声道正弦波 WAV，用于验证 seek 行为
    fn make_wav(path: &std::path::Path, seconds: f64) {
        let sample_rate = 44100u32;
        let n = (seconds * sample_rate as f64) as u32;
        let data_len = n * 2;
        let mut bytes = Vec::new();
        bytes.extend_from_slice(b"RIFF");
        bytes.extend_from_slice(&(36 + data_len).to_le_bytes());
        bytes.extend_from_slice(b"WAVE");
        bytes.extend_from_slice(b"fmt ");
        bytes.extend_from_slice(&16u32.to_le_bytes());
        bytes.extend_from_slice(&1u16.to_le_bytes()); // PCM
        bytes.extend_from_slice(&1u16.to_le_bytes()); // mono
        bytes.extend_from_slice(&sample_rate.to_le_bytes());
        bytes.extend_from_slice(&(sample_rate * 2).to_le_bytes()); // byte rate
        bytes.extend_from_slice(&2u16.to_le_bytes()); // block align
        bytes.extend_from_slice(&16u16.to_le_bytes()); // bits
        bytes.extend_from_slice(b"data");
        bytes.extend_from_slice(&data_len.to_le_bytes());
        for i in 0..n {
            let v = ((i as f64 / sample_rate as f64 * 440.0 * 2.0 * std::f64::consts::PI).sin()
                * 0.3
                * 32767.0) as i16;
            bytes.extend_from_slice(&v.to_le_bytes());
        }
        std::fs::write(path, bytes).unwrap();
    }

    /// 验证 rodio/symphonia 的 seek 方向行为：向前 seek 必须成功；
    /// 向后 seek 记录实际结果（部分格式返回 ForwardOnly），
    /// 无论结果如何，重新解码路径都能保证回退可用。
    #[test]
    fn symphonia_seek_direction_behavior() {
        let path = std::env::temp_dir().join("rodio_seek_test.wav");
        make_wav(&path, 3.0);

        let file = File::open(&path).unwrap();
        let mut source = Decoder::try_from(BufReader::new(file)).unwrap();
        assert_eq!(source.total_duration().unwrap().as_secs(), 3);

        // 先消费约 1 秒的样本
        for _ in 0..44100 {
            let _ = source.next();
        }

        // 向前 seek 必须成功
        let fwd = source.try_seek(Duration::from_secs_f64(2.0));
        assert!(fwd.is_ok(), "forward seek failed: {fwd:?}");

        // 向后 seek：记录行为（不同 symphonia 版本可能不同），但修复路径不依赖它
        let bwd = source.try_seek(Duration::from_secs_f64(0.5));
        eprintln!("[test] backward seek result: {bwd:?}");

        // 无论向后 seek 是否受支持，"从头 seek"(如 start_on 的 start>0 路径) 必须成功
        let file = File::open(&path).unwrap();
        let mut source2 = Decoder::try_from(BufReader::new(file)).unwrap();
        let fresh = source2.try_seek(Duration::from_secs_f64(0.5));
        assert!(fresh.is_ok(), "fresh seek (从头 seek) failed: {fresh:?}");
    }
}
