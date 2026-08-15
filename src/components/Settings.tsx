import { invoke } from "@tauri-apps/api/core";
import type { WatchFolder, RustAudioTrack, PlayMode, SourceScript } from "../types";
import { IconFolder, IconPlus, IconTrash } from "./icons";
import { SourceManager } from "./SourceManager";
import "./Settings.css";

interface Props {
  watchFolders: WatchFolder[];
  historyFolders: string[];
  tracks: { key: string }[];
  lyricSize: number;
  mode: PlayMode;
  /** 淡入时长（毫秒，0 = 关闭） */
  fadeInMs: number;
  /** 交叉淡化时长（毫秒，0 = 关闭） */
  crossfadeMs: number;
  sourceScripts: SourceScript[];
  onSourceScriptsChange: (scripts: SourceScript[]) => void;
  onModeChange: (mode: PlayMode) => void;
  onFadeInChange: (ms: number) => void;
  onCrossfadeChange: (ms: number) => void;
  onClearHistory: () => void;
  onClearStats: () => void;
  onClearQueue: () => void;
  onWatchFoldersChange: (folders: WatchFolder[]) => void;
  onHistoryFoldersChange: (folders: string[]) => void;
  onTracksAdd: (tracks: RustAudioTrack[]) => void;
  onLyricSizeChange: (size: number) => void;
  onToast: (msg: string) => void;
}

const MODE_OPTIONS: { value: PlayMode; label: string }[] = [
  { value: "order", label: "顺序" },
  { value: "random", label: "随机" },
  { value: "loop", label: "单曲循环" },
];

export function Settings({
  watchFolders, historyFolders, tracks, lyricSize, mode, fadeInMs, crossfadeMs,
  sourceScripts, onSourceScriptsChange,
  onModeChange, onFadeInChange, onCrossfadeChange,
  onClearHistory, onClearStats, onClearQueue,
  onWatchFoldersChange, onHistoryFoldersChange, onTracksAdd, onLyricSizeChange, onToast,
}: Props) {

  async function handleAddWatchFolder() {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const folder = await open({ directory: true, multiple: false, title: "选择要监控的文件夹" });
      if (!folder || typeof folder !== "string") return;
      await invoke("add_watch_folder", { path: folder });
      const updated = await invoke<WatchFolder[]>("get_watch_folders");
      onWatchFoldersChange(updated);
      const name = folder.split(/[/\\]/).filter(Boolean).pop() || folder;
      onToast(`已添加监控「${name}」`);
    } catch (e: any) {
      onToast(e?.toString?.() ?? "添加失败");
    }
  }

  async function handleRemoveWatchFolder(path: string) {
    try {
      await invoke("remove_watch_folder", { path });
      onWatchFoldersChange(watchFolders.filter((f) => f.path !== path));
      onToast("已移除监控");
    } catch (e: any) {
      onToast(e?.toString?.() ?? "移除失败");
    }
  }

  async function handleToggleWatchFolder(path: string, enabled: boolean) {
    try {
      await invoke("toggle_watch_folder", { path, enabled });
      onWatchFoldersChange(watchFolders.map((f) => (f.path === path ? { ...f, enabled } : f)));
      onToast(enabled ? "已开启监控" : "已暂停监控");
    } catch (e: any) {
      onToast(e?.toString?.() ?? "操作失败");
    }
  }

  async function handleRescan(path: string) {
    onToast("正在扫描...");
    try {
      const raw = await invoke<RustAudioTrack[]>("scan_folder", { path });
      const existing = new Set(tracks.map((t) => t.key));
      const fresh = raw.filter((t) => !existing.has(t.path));
      if (fresh.length === 0) { onToast("已在列表中"); return; }
      onTracksAdd(fresh);
      onToast(`已扫描 ${fresh.length} 首`);
    } catch (e: any) {
      onToast(e?.toString?.() ?? "扫描失败");
    }
  }

  async function handleForgetFolder(path: string) {
    try { await invoke("remove_scan_folder", { path }); } catch {}
    onHistoryFoldersChange(historyFolders.filter((f) => f !== path));
  }

  return (
    <div className="stg">
      <h2 className="stg-title">设置</h2>

      {/* ── 歌词 ── */}
      <div className="stg-section">
        <h3 className="stg-h">歌词</h3>
        <div className="stg-row">
          <span className="stg-label">默认字号</span>
          <div className="stg-stepper">
            <button disabled={lyricSize <= 12} onClick={() => onLyricSizeChange(Math.max(12, lyricSize - 2))}>-</button>
            <span>{lyricSize}px</span>
            <button disabled={lyricSize >= 32} onClick={() => onLyricSizeChange(Math.min(32, lyricSize + 2))}>+</button>
          </div>
        </div>
      </div>

      {/* ── 播放 ── */}
      <div className="stg-section">
        <h3 className="stg-h">播放</h3>
        <div className="stg-row">
          <span className="stg-label">播放模式</span>
          <div className="stg-mode-group">
            {MODE_OPTIONS.map(({ value, label }) => (
              <button
                key={value}
                className={"stg-mode-btn" + (mode === value ? " active" : "")}
                onClick={() => onModeChange(value)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <p className="stg-desc">播放模式会跨启动保留</p>

        <div className="stg-row">
          <span className="stg-label">交叉淡化</span>
          <input
            type="range"
            className="stg-range"
            min={0}
            max={3000}
            step={100}
            value={crossfadeMs}
            onChange={(e) => onCrossfadeChange(Number(e.target.value))}
          />
          <span className="stg-value">{crossfadeMs === 0 ? "关闭" : `${(crossfadeMs / 1000).toFixed(1)} 秒`}</span>
        </div>
        <div className="stg-row">
          <span className="stg-label">淡入时长</span>
          <input
            type="range"
            className="stg-range"
            min={0}
            max={3000}
            step={100}
            value={fadeInMs}
            onChange={(e) => onFadeInChange(Number(e.target.value))}
          />
          <span className="stg-value">{fadeInMs === 0 ? "关闭" : `${(fadeInMs / 1000).toFixed(1)} 秒`}</span>
        </div>
        <p className="stg-desc">交叉淡化 = 切歌时新旧曲目的重叠时长，设为关闭则立即切换；淡入 = 每首歌开始时的渐入时长</p>
      </div>

      {/* ── 文件夹监控 ── */}
      <div className="stg-section">
        <div className="stg-h-row">
          <h3 className="stg-h">文件夹监控</h3>
          <button className="stg-add-btn" onClick={handleAddWatchFolder}>{IconPlus} 添加</button>
        </div>
        <p className="stg-desc">添加文件夹后，新增的音频文件将自动入库</p>
        {watchFolders.length === 0 ? (
          <p className="stg-empty">暂未添加监控文件夹</p>
        ) : (
          watchFolders.map((f) => (
            <div key={f.path} className={"stg-item" + (f.enabled ? "" : " off")} title={f.path}>
              <span className="stg-item-ico">{IconFolder}</span>
              <span className={"stg-dot" + (f.enabled ? " on" : "")} />
              <span className="stg-path">{f.path}</span>
              <button
                className={"stg-toggle" + (f.enabled ? " on" : "")}
                onClick={() => handleToggleWatchFolder(f.path, !f.enabled)}
                title={f.enabled ? "暂停监控" : "开启监控"}
              >
                <span className="stg-toggle-knob" />
              </button>
              <button className="stg-del" onClick={() => handleRemoveWatchFolder(f.path)} title="移除">{IconTrash}</button>
            </div>
          ))
        )}
      </div>

      {/* ── 音源脚本 ── */}
      <SourceManager scripts={sourceScripts} onScriptsChange={onSourceScriptsChange} onToast={onToast} />

      {/* ── 扫描历史 ── */}
      {historyFolders.length > 0 && (
        <div className="stg-section">
          <h3 className="stg-h">扫描历史</h3>
          {historyFolders.map((p) => (
            <div key={p} className="stg-item" title={p}>
              <span className="stg-item-ico">{IconFolder}</span>
              <span className="stg-path">{p}</span>
              <button className="stg-rescan" onClick={() => handleRescan(p)}>重扫</button>
              <button className="stg-del" onClick={() => handleForgetFolder(p)} title="移除">{IconTrash}</button>
            </div>
          ))}
        </div>
      )}

      {/* ── 数据管理 ── */}
      <div className="stg-section">
        <h3 className="stg-h">数据管理</h3>
        <div className="stg-row">
          <span className="stg-label">清除播放历史</span>
          <button className="stg-danger-btn" onClick={onClearHistory}>清除</button>
        </div>
        <div className="stg-row">
          <span className="stg-label">清除播放统计</span>
          <button className="stg-danger-btn" onClick={onClearStats}>清除</button>
        </div>
        <div className="stg-row">
          <span className="stg-label">清空播放队列</span>
          <button className="stg-danger-btn" onClick={onClearQueue}>清空</button>
        </div>
        <p className="stg-desc">清除操作需要确认，播放历史与统计清除后不可恢复</p>
      </div>

      {/* ── 关于 ── */}
      <div className="stg-section">
        <h3 className="stg-h">关于</h3>
        <div className="stg-about">
          <p className="stg-about-name">Local Music Player</p>
          <p className="stg-about-ver">版本 0.1.0 · 基于 Tauri 2 + React 19 的本地音乐播放器</p>
          <p className="stg-about-ver">支持扫描本地音频、播放列表、歌词、DeepSeek AI 助手</p>
        </div>
      </div>
    </div>
  );
}