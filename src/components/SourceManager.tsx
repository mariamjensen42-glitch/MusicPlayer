import { useState } from "react";
import type { SourceScript } from "../types";
import { fetchScriptText, importScript, persistSources } from "../lib/sources";
import { sourceRunner } from "../lib/sourceRunner";
import { IconTrash } from "./icons";

interface Props {
  scripts: SourceScript[];
  onScriptsChange: (scripts: SourceScript[]) => void;
  onToast: (msg: string) => void;
}

/** 平台标识 → 中文名（仅展示用） */
const PLATFORM_NAMES: Record<string, string> = {
  wy: "网易云",
  kg: "酷狗",
  kw: "酷我",
  tx: "QQ音乐",
  mg: "咪咕",
};

/**
 * 音源脚本管理（设置页）：
 * 导入（URL / 粘贴源码）→ 加载验证（init 失败拒绝导入）→ 启用/停用/删除。
 * 脚本为第三方代码（LX Music 协议），无沙箱执行，界面保留风险提示。
 */
export function SourceManager({ scripts, onScriptsChange, onToast }: Props) {
  const [importUrl, setImportUrl] = useState("");
  const [importing, setImporting] = useState(false);
  const [showPaste, setShowPaste] = useState(false);
  const [pasteCode, setPasteCode] = useState("");

  async function doImport(raw: string, url?: string) {
    setImporting(true);
    try {
      const script = await importScript(raw, url, scripts);
      // 新导入/更新都置于首位（取链时优先尝试）
      const next = [script, ...scripts.filter((s) => s.id !== script.id)];
      sourceRunner.setScripts(next);
      persistSources(next);
      onScriptsChange(next);
      onToast(`已导入音源「${script.name}」`);
      setImportUrl("");
      setPasteCode("");
      setShowPaste(false);
    } catch (e: any) {
      onToast(e?.toString?.() ?? "导入失败");
    } finally {
      setImporting(false);
    }
  }

  async function handleImportFromUrl() {
    const url = importUrl.trim();
    if (!url) return;
    try {
      const raw = await fetchScriptText(url);
      await doImport(raw, url);
    } catch (e: any) {
      onToast(e?.toString?.() ?? "下载失败");
    }
  }

  async function handleToggle(s: SourceScript) {
    const willEnable = !s.enabled;
    // 先落状态再加载；加载失败回退并提示
    const next = scripts.map((x) => (x.id === s.id ? { ...x, enabled: willEnable } : x));
    sourceRunner.setScripts(next);
    persistSources(next);
    onScriptsChange(next);

    if (!willEnable) {
      sourceRunner.unloadScript(s.id);
      onToast(`已停用「${s.name}」`);
      return;
    }
    try {
      const sources = await sourceRunner.loadScript(s);
      const withSources = next.map((x) => (x.id === s.id ? { ...x, sources: (sources ?? x.sources) as SourceScript["sources"] | undefined } : x));
      onScriptsChange(withSources);
      onToast(`已启用「${s.name}」`);
    } catch (e: any) {
      const revert = scripts.map((x) => (x.id === s.id ? { ...x, enabled: false } : x));
      sourceRunner.unloadScript(s.id);
      sourceRunner.setScripts(revert);
      persistSources(revert);
      onScriptsChange(revert);
      onToast(`「${s.name}」启用失败：${e?.toString?.() ?? "加载失败"}`);
    }
  }

  function handleRemove(s: SourceScript) {
    sourceRunner.unloadScript(s.id);
    const next = scripts.filter((x) => x.id !== s.id);
    sourceRunner.setScripts(next);
    persistSources(next);
    onScriptsChange(next);
    onToast(`已删除音源「${s.name}」`);
  }

  const platformNames = (s: SourceScript): string[] =>
    s.sources ? Object.keys(s.sources).map((p) => PLATFORM_NAMES[p] ?? p) : [];

  return (
    <div className="stg-section">
      <div className="stg-h-row">
        <h3 className="stg-h">音源脚本</h3>
        <button className="stg-add-btn" disabled={importing} onClick={() => setShowPaste((v) => !v)}>{showPaste ? "收起粘贴" : "粘贴导入"}</button>
      </div>
      <p className="stg-desc">
        导入社区音源脚本（LX Music 协议）后，在线歌曲的播放链接与歌词将优先从脚本获取，不再受单一平台限制。
        脚本为第三方代码（无沙箱执行），请从可信来源导入。
      </p>
      <div className="stg-row">
        <input
          className="stg-input"
          placeholder="音源脚本 URL（如 https://example.com/source.js）"
          value={importUrl}
          onChange={(e) => setImportUrl(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") void handleImportFromUrl(); }}
        />
        <button className="stg-add-btn" disabled={importing || !importUrl.trim()} onClick={() => void handleImportFromUrl()}>
          {importing ? "导入中..." : "导入"}
        </button>
      </div>
      {showPaste && (
        <div className="stg-row stg-paste-row">
          <textarea
            className="stg-input stg-textarea"
            placeholder="粘贴音源脚本源码（脚本头部需包含 /* @name 音源名 */ 注释）"
            rows={5}
            value={pasteCode}
            onChange={(e) => setPasteCode(e.target.value)}
          />
          <button className="stg-add-btn" disabled={importing || !pasteCode.trim()} onClick={() => void doImport(pasteCode.trim())}>
            {importing ? "导入中..." : "导入"}
          </button>
        </div>
      )}
      {scripts.length === 0 ? (
        <p className="stg-empty">暂未导入音源脚本</p>
      ) : (
        scripts.map((s) => {
          const platforms = platformNames(s);
          return (
            <div key={s.id} className={"stg-item" + (s.enabled ? "" : " off")} title={s.description || s.name}>
              <span className={"stg-dot" + (s.enabled ? " on" : "")} />
              <span className="stg-path">
                {s.name}
                <span className="stg-source-meta"> v{s.version}{s.author ? ` · ${s.author}` : ""}</span>
                {platforms.length > 0 && (
                  <span className="stg-source-chips">{platforms.map((p) => <span key={p} className="stg-chip">{p}</span>)}</span>
                )}
              </span>
              <button
                className={"stg-toggle" + (s.enabled ? " on" : "")}
                onClick={() => void handleToggle(s)}
                title={s.enabled ? "停用" : "启用"}
              >
                <span className="stg-toggle-knob" />
              </button>
              <button className="stg-del" onClick={() => handleRemove(s)} title="删除">{IconTrash}</button>
            </div>
          );
        })
      )}
    </div>
  );
}
