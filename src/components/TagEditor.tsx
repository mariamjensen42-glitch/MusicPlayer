import { useCallback, useEffect, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import {
  FileOutput,
  FileText,
  ImageMinus,
  ImagePlus,
  Music4,
  Wand2,
  X,
} from "lucide-react";
import { hashHue, isTauri } from "../lib/utils";
import type { ReadTagResult, TagEditRequest, TagFields, TagWriteResult, Track } from "../types";
import "./TagEditor.css";

const PATTERN_KEY = "music_player_tag_pattern";
const DEFAULT_PATTERN = "%artist% - %title%";
const PLACEHOLDER_CHIPS = ["%artist%", "%title%", "%album%", "%track%", "%year%", "%genre%"];

function loadPattern(): string {
  try {
    return localStorage.getItem(PATTERN_KEY) || DEFAULT_PATTERN;
  } catch {
    return DEFAULT_PATTERN;
  }
}

function savePattern(p: string) {
  try {
    localStorage.setItem(PATTERN_KEY, p);
  } catch { /* ignore */ }
}

interface TagEditorProps {
  /** 要编辑的曲目 key(磁盘路径);多首 = 批量编辑 */
  keys: string[];
  tracks: Track[];
  onClose: () => void;
  /** 保存成功后需要刷新的曲目路径 */
  onSaved: (paths: string[]) => void;
  /** 文件按标签重命名后:旧路径 → 新路径 */
  onRenamed: (oldPath: string, newPath: string) => void;
  onToast: (msg: string) => void;
}

interface FieldState {
  title: string;
  artist: string;
  album: string;
  albumArtist: string;
  genre: string;
  year: string;
  track: string;
  lyrics: string;
}

const EMPTY_FIELDS: FieldState = {
  title: "", artist: "", album: "", albumArtist: "",
  genre: "", year: "", track: "", lyrics: "",
};

export function TagEditor(props: TagEditorProps) {
  const { keys: initialKeys, tracks, onClose, onSaved, onRenamed, onToast } = props;
  const batch = initialKeys.length > 1;
  const [keys, setKeys] = useState<string[]>(initialKeys);
  const [fields, setFields] = useState<FieldState>(EMPTY_FIELDS);
  const [cover, setCover] = useState<string | null>(null);
  const [newCoverPath, setNewCoverPath] = useState<string | null>(null);
  const [removeCover, setRemoveCover] = useState(false);
  const [fileType, setFileType] = useState("");
  const [pattern, setPattern] = useState(loadPattern);
  const [previewName, setPreviewName] = useState<string | null>(null);
  const [id3v23, setId3v23] = useState(false);
  const [busy, setBusy] = useState(false);

  const track = tracks.find((t) => t.key === keys[0]);

  const set = (k: keyof FieldState) => (v: string) => {
    setFields((prev) => ({ ...prev, [k]: v }));
    setPreviewName(null);
  };

  // 打开时读取单个文件的现有标签(批量模式仅展示第一首封面作参考)
  useEffect(() => {
    if (!isTauri()) return;
    if (keys.length === 1) {
      invoke<ReadTagResult>("read_tag", { path: keys[0] })
        .then((r) => {
          setFields({
            title: r.title ?? "",
            artist: r.artist ?? "",
            album: r.album ?? "",
            albumArtist: r.albumArtist ?? "",
            genre: r.genre ?? "",
            year: r.year != null ? String(r.year) : "",
            track: r.track != null ? String(r.track) : "",
            lyrics: r.lyrics ?? "",
          });
          setCover(r.cover);
          setFileType(r.fileType);
        })
        .catch((e) => onToast(e?.toString?.() ?? "读取标签失败"));
    } else {
      const first = tracks.find((t) => t.key === keys[0]);
      setCover(first?.cover ?? null);
    }
    // 仅在挂载时加载一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Esc 关闭
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // ── 横幅信息 ──
  const bannerTitle = batch
    ? "批量编辑标签"
    : fields.title || track?.name || "编辑标签";
  const bannerSub = batch
    ? `共 ${keys.length} 首歌曲`
    : [fields.artist, fields.album].filter(Boolean).join(" · ") || "标签编辑";
  const hue = hashHue(batch ? "library" : fields.title || track?.name || "music");
  const bannerCover = batch
    ? null
    : newCoverPath
      ? convertFileSrc(newCoverPath)
      : removeCover ? null : (cover ?? track?.cover ?? null);

  /** 字段 → 文件名预览用的 TagFields */
  const toTagFields = useCallback((): TagFields => ({
    title: fields.title || null,
    artist: fields.artist || null,
    album: fields.album || null,
    albumArtist: fields.albumArtist || null,
    genre: fields.genre || null,
    year: fields.year.trim() ? Number(fields.year) || null : null,
    track: fields.track.trim() ? Number(fields.track) || null : null,
    lyrics: fields.lyrics || null,
  }), [fields]);

  const buildRequest = useCallback((): TagEditRequest => {
    const req: TagEditRequest = {};
    if (batch) {
      // 批量:只提交用户填写的字段,空字段保持原样
      if (fields.title.trim()) req.title = fields.title;
      if (fields.artist.trim()) req.artist = fields.artist;
      if (fields.album.trim()) req.album = fields.album;
      if (fields.albumArtist.trim()) req.albumArtist = fields.albumArtist;
      if (fields.genre.trim()) req.genre = fields.genre;
      if (fields.year.trim()) req.year = fields.year;
      if (fields.track.trim()) req.track = fields.track;
    } else {
      // 单曲:空串 = 清空该字段
      req.title = fields.title;
      req.artist = fields.artist;
      req.album = fields.album;
      req.albumArtist = fields.albumArtist;
      req.genre = fields.genre;
      req.year = fields.year;
      req.track = fields.track;
      req.lyrics = fields.lyrics;
    }
    req.coverPath = newCoverPath ?? null;
    req.removeCover = removeCover;
    // 始终显式发送,避免后端反序列化缺字段
    req.id3v23 = id3v23;
    return req;
  }, [batch, fields, newCoverPath, removeCover, id3v23]);

  async function handleSave() {
    if (busy) return;
    setBusy(true);
    try {
      if (batch) {
        const results = await invoke<TagWriteResult[]>("write_tags", { paths: keys, request: buildRequest() });
        const failed = results.filter((r) => !r.ok);
        if (failed.length === 0) {
          onToast(`已更新 ${results.length} 首歌曲标签`);
          onSaved(keys);
        } else {
          onToast(`更新成功 ${results.length - failed.length} 首,失败 ${failed.length} 首`);
          onSaved(results.filter((r) => r.ok).map((r) => r.path));
        }
      } else {
        await invoke("write_tag", { path: keys[0], request: buildRequest() });
        onToast("标签已保存");
        onSaved([keys[0]]);
        // 刷新封面预览(封面可能刚被替换/移除)
        const r = await invoke<ReadTagResult>("read_tag", { path: keys[0] }).catch(() => null);
        if (r) setCover(r.cover);
      }
      setNewCoverPath(null);
      setRemoveCover(false);
      setPreviewName(null);
    } catch (e: any) {
      onToast(e?.toString?.() ?? "保存标签失败");
    } finally {
      setBusy(false);
    }
  }

  /** 从文件名推断标签(单曲) */
  async function handleInfer() {
    if (batch || keys.length !== 1) return;
    const filename = track?.relPath?.split(/[/\\]/).pop() ?? track?.name ?? "";
    try {
      const f = await invoke<TagFields>("infer_tags", { pattern, filename });
      setFields((prev) => ({
        ...prev,
        title: f.title ?? prev.title,
        artist: f.artist ?? prev.artist,
        album: f.album ?? prev.album,
        albumArtist: f.albumArtist ?? prev.albumArtist,
        genre: f.genre ?? prev.genre,
        year: f.year != null ? String(f.year) : prev.year,
        track: f.track != null ? String(f.track) : prev.track,
      }));
      setPreviewName(null);
      onToast("已从文件名推断标签");
    } catch (e: any) {
      onToast(e?.toString?.() ?? "从文件名推断失败");
    }
  }

  /** 预览按当前模式生成的文件名(单曲) */
  async function handlePreview() {
    if (batch || keys.length !== 1) return;
    try {
      const name = await invoke<string>("format_filename", { pattern, fields: toTagFields() });
      setPreviewName(name);
    } catch (e: any) {
      onToast(e?.toString?.() ?? "无法生成文件名");
    }
  }

  /** 保存标签后按标签重命名文件(单曲) */
  async function handleRename() {
    if (batch || keys.length !== 1 || busy) return;
    setBusy(true);
    try {
      // 先写入当前编辑的标签,再据此重命名
      await invoke("write_tag", { path: keys[0], request: buildRequest() });
      const newPath = await invoke<string>("rename_from_tags", { path: keys[0], pattern });
      if (newPath === keys[0]) {
        onToast("文件名无需更改");
      } else {
        onToast("已按标签重命名文件");
        onRenamed(keys[0], newPath);
        setKeys([newPath]);
        setPreviewName(null);
      }
    } catch (e: any) {
      onToast(e?.toString?.() ?? "重命名失败");
    } finally {
      setBusy(false);
    }
  }

  async function handlePickCover() {
    if (!isTauri()) { onToast("需要桌面应用环境"); return; }
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const file = await open({
        multiple: false,
        directory: false,
        filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "webp", "gif", "bmp"] }],
        title: "选择封面图片",
      });
      if (typeof file === "string") {
        setNewCoverPath(file);
        setRemoveCover(false);
      }
    } catch (e: any) {
      onToast(e?.toString?.() ?? "选择封面失败");
    }
  }

  function insertChip(chip: string) {
    setPattern((prev) => {
      const next = prev ? `${prev}${chip}` : chip;
      savePattern(next);
      return next;
    });
    setPreviewName(null);
  }

  // 封面预览:优先待替换的新封面,其次移除标记,最后当前封面
  const coverPreview = newCoverPath
    ? convertFileSrc(newCoverPath)
    : removeCover ? null : cover;
  const coverStatus = newCoverPath
    ? "保存时将替换为新封面"
    : removeCover ? "保存后将移除封面" : null;
  const fileExt = track?.relPath?.split(".").pop() ?? "";

  return (
    <div className="te-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="te-panel">
        <header className="te-banner" style={{ background: `linear-gradient(180deg, hsl(${hue} 45% 30%) 0%, hsl(${hue} 32% 16%) 100%)` }}>
          {bannerCover && <img className="te-banner-bg" src={bannerCover} alt="" />}
          <div className="te-banner-overlay" />
          <div className="te-banner-content">
            <div className="te-banner-cover">
              {bannerCover ? <img src={bannerCover} alt="封面" /> : <Music4 size={26} />}
            </div>
            <div className="te-banner-info">
              <div className="te-banner-title" title={bannerTitle}>{bannerTitle}</div>
              <div className="te-banner-sub">{bannerSub}</div>
              {!batch && fileType && <span className="te-badge">{fileType}</span>}
            </div>
          </div>
          <button className="te-close" title="关闭 (Esc)" onClick={onClose}><X size={18} /></button>
        </header>

        <div className="te-body">
          {!isTauri() && <div className="te-warn">标签编辑需要桌面应用环境(浏览器预览不可用)</div>}

          {/* ── 基本信息 ── */}
          <section className="te-section">
            <h3 className="te-section-title">基本信息</h3>
            <div className="te-grid">
              <label className="te-field te-field-full">标题
                <input autoFocus={!batch} value={fields.title} placeholder={batch ? "保持不变" : "标题"} onChange={(e) => set("title")(e.target.value)} />
              </label>
              <label className="te-field">艺术家
                <input value={fields.artist} placeholder={batch ? "保持不变" : "艺术家"} onChange={(e) => set("artist")(e.target.value)} />
              </label>
              <label className="te-field">专辑
                <input value={fields.album} placeholder={batch ? "保持不变" : "专辑"} onChange={(e) => set("album")(e.target.value)} />
              </label>
              <label className="te-field">专辑艺术家
                <input value={fields.albumArtist} placeholder={batch ? "保持不变" : "专辑艺术家"} onChange={(e) => set("albumArtist")(e.target.value)} />
              </label>
              <label className="te-field">流派
                <input value={fields.genre} placeholder={batch ? "保持不变" : "流派"} onChange={(e) => set("genre")(e.target.value)} />
              </label>
              <label className="te-field">年份
                <input value={fields.year} placeholder={batch ? "保持不变" : "如 2020"} onChange={(e) => set("year")(e.target.value)} />
              </label>
              <label className="te-field">音轨
                <input value={fields.track} placeholder={batch ? "保持不变" : "如 3"} onChange={(e) => set("track")(e.target.value)} />
              </label>
              {!batch && fileType === "Mpeg" && (
                <label className="te-field">ID3v2 版本
                  <select value={id3v23 ? "v23" : "v24"} onChange={(e) => setId3v23(e.target.value === "v23")}>
                    <option value="v24">v2.4(默认)</option>
                    <option value="v23">v2.3</option>
                  </select>
                </label>
              )}
            </div>
          </section>

          {/* ── 封面 ── */}
          <section className="te-section">
            <h3 className="te-section-title">封面</h3>
            <div className="te-cover">
              {coverPreview ? (
                <img className="te-cover-img" src={coverPreview} alt="封面" />
              ) : (
                <div className="te-cover-empty"><Music4 size={26} /></div>
              )}
              <div className="te-cover-info">
                <div className="te-cover-actions">
                  <button className="te-btn small" onClick={handlePickCover}><ImagePlus size={14} /> 替换封面</button>
                  <button className="te-btn small danger" onClick={() => { setRemoveCover(true); setNewCoverPath(null); }}><ImageMinus size={14} /> 移除封面</button>
                </div>
                {coverStatus && <div className="te-cover-status">{coverStatus}</div>}
                {batch && <div className="te-cover-hint">封面操作将应用到全部 {keys.length} 首</div>}
              </div>
            </div>
          </section>

          {/* ── 歌词(单曲) ── */}
          {!batch && (
            <section className="te-section">
              <h3 className="te-section-title">歌词</h3>
              <textarea
                className="te-lyrics"
                value={fields.lyrics}
                rows={5}
                placeholder="内嵌歌词(可选),留空并保存将清空"
                onChange={(e) => set("lyrics")(e.target.value)}
              />
            </section>
          )}

          {/* ── 文件名工具(单曲) ── */}
          {!batch && (
            <section className="te-section">
              <h3 className="te-section-title">文件名工具</h3>
              <div className="te-fn">
                <label className="te-field">命名模式
                  <input
                    value={pattern}
                    onChange={(e) => { setPattern(e.target.value); savePattern(e.target.value); }}
                    placeholder="%artist% - %title%"
                  />
                </label>
                <div className="te-chips">
                  {PLACEHOLDER_CHIPS.map((chip) => (
                    <button key={chip} className="te-chip" title="插入到模式" onClick={() => insertChip(chip)}>{chip}</button>
                  ))}
                </div>
                <div className="te-fn-row">
                  <button className="te-btn small" onClick={handlePreview}><FileText size={14} /> 预览文件名</button>
                  <button className="te-btn small" onClick={handleInfer}><Wand2 size={14} /> 从文件名推断标签</button>
                  <button className="te-btn small accent" onClick={handleRename} disabled={busy}><FileOutput size={14} /> 保存并重命名文件</button>
                </div>
                {previewName && (
                  <div className="te-fn-preview">新文件名：<strong>{previewName}{fileExt ? `.${fileExt}` : ""}</strong></div>
                )}
              </div>
            </section>
          )}
        </div>

        <footer className="te-foot">
          <button className="te-btn ghost" onClick={onClose}>取消</button>
          <button className="te-btn primary" onClick={handleSave} disabled={busy}>{busy ? "保存中…" : "保存"}</button>
        </footer>
      </div>
    </div>
  );
}
