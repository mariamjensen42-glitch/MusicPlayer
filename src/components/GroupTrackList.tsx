import { useState } from "react";
import type { Track } from "../types";
import { IconBars, IconPlaySm, IconNote } from "./icons";
import { formatTime, hashHue } from "../lib/utils";
import { buildTrackMenu, TrackContextMenu, type TrackMenuState } from "./TrackContextMenu";

interface Props {
  tracks: Track[];
  currentId: string | null;
  onPlay: (id: string) => void;
  removeTrack: (id: string) => void;
  groupName: string;
  onBack: () => void;
  onAddToQueue: (key: string) => void;
  onPlayNext: (key: string) => void;
  onEditTags: (keys: string[]) => void;
  onShowInfo: (key: string) => void;
}

export function GroupTrackList({ tracks, currentId, onPlay, removeTrack, groupName, onBack, onAddToQueue, onPlayNext, onEditTags, onShowInfo }: Props) {
  const [menu, setMenu] = useState<TrackMenuState | null>(null);

  return (
    <div className="sp-table" style={{padding:0}}>
      <button className="sp-ghost-btn" onClick={onBack} style={{ marginBottom: 10 }}>
        ← 返回分类
      </button>
      <span className="sp-pl-name" style={{display:"block",marginBottom:6}}>{groupName}</span>
      <div className="sp-table-head">
        <span className="sp-col-idx">#</span>
        <span className="sp-col-title">标题</span>
        <span className="sp-col-artist" style={{color:"#7a7a7a",fontSize:12,fontWeight:500}}>艺术家</span>
        <span className="sp-col-album" style={{color:"#7a7a7a",fontSize:12,fontWeight:500}}>专辑</span>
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
                  onAddToQueue: () => onAddToQueue(t.key),
                  onShowInfo: () => onShowInfo(t.key),
                  onEditTags: () => onEditTags([t.key]),
                  onRemove: () => removeTrack(t.id),
                }),
              });
            }}
          >
            <span className="sp-col-idx">
              {t.id === currentId ? IconBars : <><span className="sp-track-num">{i + 1}</span><span className="sp-track-hover-play">{IconPlaySm}</span></>}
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
            <span className="sp-col-album" title={t.album || "未知专辑"}>{t.album || "未知专辑"}</span>
            <span className="sp-col-dur">{formatTime(t.duration)}</span>
            <span className="sp-col-del" />
          </div>
        ))}
      </div>
      <TrackContextMenu menu={menu} onClose={() => setMenu(null)} />
    </div>
  );
}
