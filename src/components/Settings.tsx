import { invoke } from "@tauri-apps/api/core";
import type { WatchFolder, RustAudioTrack } from "./types";
import { IconFolder, IconPlus, IconTrash } from "./icons";
import "./Settings.css";

interface Props {
  watchFolders: WatchFolder[];
  historyFolders: string[];
  tracks: { key: string }[];
  lyricSize: number;
  onWatchFoldersChange: (folders: WatchFolder[]) => void;
  onHistoryFoldersChange: (folders: string[]) => void;
  onTracksAdd: (tracks: RustAudioTrack[]) => void;
  onLyricSizeChange: (size: number) => void;
  onToast: (msg: string) => void;
}

export function Settings({
  watchFolders, historyFolders, tracks, lyricSize,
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
    </div>
  );
}