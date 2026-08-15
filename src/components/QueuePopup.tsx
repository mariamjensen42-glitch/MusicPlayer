import type { Track } from "../types";
import { formatTime } from "../lib/utils";
import { QualityBadge } from "./QualityBadge";
import { IconNote, IconTrash } from "./icons";

interface QueuePopupProps {
  queueKeys: string[];
  queueTracks: Track[];
  current: Track | null;
  playing: boolean;
  hue: number;
  /** 查询在线曲目已解析的音质（key 见 onlineKey；未解析返回 undefined） */
  qualityOf: (key: string) => string | undefined;
  onClose: () => void;
  onPlayFromQueue: (key: string) => void;
  onRemoveQueueItem: (idx: number) => void;
  onClearQueue: () => void;
}

export function QueuePopup(props: QueuePopupProps) {
  const { queueKeys, queueTracks, current, playing, hue, qualityOf, onClose, onPlayFromQueue, onRemoveQueueItem, onClearQueue } = props;

  return (
    <div className="sp-queue-pop">
      <div className="sp-queue-pop-head">
        <span className="sp-queue-pop-title">播放队列{queueKeys.length > 0 && <span className="sp-lib-section-badge">{queueKeys.length}</span>}</span>
        <button className="sp-queue-pop-close" title="关闭" onClick={onClose}>✕</button>
      </div>
      <div className="sp-queue-pop-body">
        {current && (
          <div className="sp-queue-now">
            <div className="sp-queue-now-cover" style={{ background: !current.cover ? `linear-gradient(135deg, hsl(${hue} 72% 55%), hsl(${hue + 45} 72% 40%))` : "#1f1f1f" }}>
              {current.cover ? <img className="sp-cover-img" src={current.cover} alt="" /> : IconNote}
            </div>
            <div className="sp-queue-now-info">
              <div className="sp-queue-now-label">{playing ? "正在播放" : "已暂停"}</div>
              <div className="sp-queue-now-name" title={current.name}>{current.name}</div>
              <div className="sp-queue-now-sub">{current.artist ?? "本地文件"}</div>
            </div>
          </div>
        )}
        <div className="sp-queue-pop-sub">队列</div>
        {queueTracks.length === 0 ? (
          <div className="sp-queue-empty">
            <p>队列为空</p>
            <span>在歌曲列表点击「+」将歌曲添加到待播队列</span>
          </div>
        ) : (
          <div className="sp-queue-pop-list">
            {queueTracks.map((t, i) => {
              const q = t.online ? qualityOf(t.key) : undefined;
              return (
                <div key={t.id} className={"sp-queue-pop-item" + (t.id === current?.id ? " active" : "")} onClick={() => onPlayFromQueue(t.key)} title={t.name}>
                  <span className="sp-queue-idx">{i + 1}</span>
                  <span className="sp-queue-name">{t.name}</span>
                  {q && <QualityBadge quality={q} />}
                  <span className="sp-col-dur">{formatTime(t.duration)}</span>
                  <button className="sp-del-btn" style={{ opacity: 1, width: 22, height: 22 }} title="移出队列" onClick={(e) => { e.stopPropagation(); onRemoveQueueItem(i); }}>{IconTrash}</button>
                </div>
              );
            })}
          </div>
        )}
        {queueTracks.length > 0 && (
          <button className="sp-queue-pop-clear" onClick={onClearQueue}>清空队列</button>
        )}
      </div>
    </div>
  );
}
