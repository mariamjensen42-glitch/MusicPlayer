import { useEffect, useMemo, useState, useCallback } from "react";
import type { Track, GenerateDescResult } from "../types";
import { IconBars, IconPlaySm, IconNote, IconShuffle } from "./icons";
import { formatTime, hashHue } from "../lib/utils";
import { invoke } from "@tauri-apps/api/core";
import { buildTrackMenu, TrackContextMenu, type TrackMenuState } from "./TrackContextMenu";

interface Props {
  albumName: string;
  tracks: Track[];
  currentId: string | null;
  onPlay: (id: string) => void;
  removeTrack: (id: string) => void;
  addToQueue: (key: string) => void;
  onShuffle: () => void;
  onPlayNext: (key: string) => void;
  onEditTags: (keys: string[]) => void;
  onShowInfo: (key: string) => void;
}

export function AlbumDetail({ albumName, tracks, currentId, onPlay, removeTrack, addToQueue, onShuffle, onPlayNext, onEditTags, onShowInfo }: Props) {
  const cover = useMemo(() => tracks.find((t) => t.cover)?.cover, [tracks]);
  const artist = useMemo(() => {
    const a = tracks.find((t) => t.artist)?.artist;
    return a || "未知艺术家";
  }, [tracks]);
  const [desc, setDesc] = useState<string | null>(null);
  const [descLoading, setDescLoading] = useState(false);
  const [menu, setMenu] = useState<TrackMenuState | null>(null);

  // 切换专辑时重置 AI 描述，避免上一张专辑的描述残留
  useEffect(() => { setDesc(null); setDescLoading(false); }, [albumName]);

  const duration = useMemo(() => tracks.reduce((sum, t) => sum + t.duration, 0), [tracks]);
  const hours = Math.floor(duration / 3600);
  const mins = Math.floor((duration % 3600) / 60);

  const handleGenerateDesc = useCallback(async () => {
    setDescLoading(true);
    try {
      const result = await invoke<GenerateDescResult>("generate_description", {
        req: {
          entity_type: "album",
          name: albumName,
          artist,
          tracks: tracks.slice(0, 8).map((t) => t.name),
        },
      });
      setDesc(result.content);
    } catch (e: any) {
      console.error(e);
      setDesc("生成失败：" + (e?.toString?.() ?? "未知错误"));
    } finally {
      setDescLoading(false);
    }
  }, [albumName, artist, tracks]);

  return (
    <div className="sp-detail">
      {/* 头部 */}
      <div className="sp-detail-header">
        <div
          className="sp-detail-album-cover"
          style={{
            background: cover
              ? "#1f1f1f"
              : `linear-gradient(135deg, hsl(${hashHue(albumName)} 70% 50%), hsl(${hashHue(albumName) + 45} 70% 36%))`,
          }}
        >
          {cover ? (
            <img className="sp-cover-img" src={cover} alt="" />
          ) : (
            <span style={{ fontSize: 30, color: "#fff", opacity: 0.5 }}>{IconNote}</span>
          )}
        </div>
        <div className="sp-detail-info">
          <span className="sp-detail-label">专辑</span>
          <h1 className="sp-detail-title">{albumName}</h1>
          <span className="sp-detail-meta">{artist} · {tracks.length} 首歌曲{hours > 0 ? ` · ${hours} 小时 ${mins} 分钟` : mins > 0 ? ` · ${mins} 分钟` : ""}</span>
        </div>
      </div>

      {/* AI 描述 */}
      <div className="sp-detail-desc">
        {desc ? (
          <p className="sp-detail-desc-text">{desc}</p>
        ) : (
          <button
            className="sp-detail-btn"
            onClick={handleGenerateDesc}
            disabled={descLoading}
            style={{ fontSize: 12, padding: "6px 16px" }}
          >
            {descLoading ? "AI 生成中..." : "✨ AI 生成介绍"}
          </button>
        )}
      </div>

      {/* 操作栏 */}
      <div className="sp-detail-actions">
        <button className="sp-detail-btn prime" onClick={() => { if (tracks.length > 0) onPlay(tracks[0].id); }}>
          {IconPlaySm} 播放
        </button>
        <button className="sp-detail-btn" onClick={onShuffle}>
          {IconShuffle} 随机播放
        </button>
      </div>

      {/* 歌曲列表 */}
      <div className="sp-detail-section">
        <div className="sp-table">
          <div className="sp-table-head">
            <span className="sp-col-idx">#</span>
            <span className="sp-col-title">标题</span>
            <span className="sp-col-artist">艺术家</span>
            <span className="sp-col-dur">时长</span>
            <span className="sp-col-del" />
          </div>
          <div className="sp-tracklist">
            {tracks.map((t, i) => (
              <div
                key={t.id}
                className={"sp-track" + (t.id === currentId ? " active" : "")}
                onClick={() => onPlay(t.id)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenu({
                    x: e.clientX,
                    y: e.clientY,
                    items: buildTrackMenu({
                      track: t,
                      onPlay: () => onPlay(t.id),
                      onPlayNext: () => onPlayNext(t.key),
                      onAddToQueue: () => addToQueue(t.key),
                      onShowInfo: () => onShowInfo(t.key),
                      onEditTags: () => onEditTags([t.key]),
                      onRemove: () => removeTrack(t.id),
                    }),
                  });
                }}
              >
                <span className="sp-col-idx">
                  {t.id === currentId ? IconBars : (
                    <><span className="sp-track-num">{i + 1}</span><span className="sp-track-hover-play">{IconPlaySm}</span></>
                  )}
                </span>
                <span className="sp-col-title">
                  <span
                    className="sp-track-art"
                    style={{ background: t.cover ? "#1f1f1f" : `linear-gradient(135deg, hsl(${hashHue(t.name)} 70% 50%), hsl(${hashHue(t.name) + 45} 70% 36%))` }}
                  >
                    {t.cover ? <img className="sp-cover-img" src={t.cover} alt="" /> : IconNote}
                  </span>
                  <span className="sp-track-name" title={t.relPath || t.name}>{t.name}</span>
                </span>
                <span className="sp-col-artist" title={t.artist || "未知艺术家"}>{t.artist || "未知艺术家"}</span>
                <span className="sp-col-dur">{formatTime(t.duration)}</span>
                <span className="sp-col-del" />
              </div>
            ))}
          </div>
        </div>
      </div>
      <TrackContextMenu menu={menu} onClose={() => setMenu(null)} />
    </div>
  );
}
