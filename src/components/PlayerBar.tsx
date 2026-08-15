import type { PlayMode, Track } from "../types";
import { formatTime } from "../lib/utils";
import { SeekSlider } from "./SeekSlider";
import { QualityBadge } from "./QualityBadge";
import { IconNote, IconPlay, IconPause, IconPrev, IconNext, IconShuffle, IconRepeat, IconRepeatOne, IconVolume, IconQueue } from "./icons";

interface PlayerBarProps {
  current: Track | null;
  /** 当前在线曲目已解析的音质（如 "flac"），本地曲目无 */
  quality?: string;
  playing: boolean;
  mode: PlayMode;
  progress: number;
  duration: number;
  volume: number;
  hue: number;
  queueOpen: boolean;
  onOpenPlayer: () => void;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (v: number) => void;
  onVolume: (v: number) => void;
  onToggleShuffle: () => void;
  onToggleRepeat: () => void;
  onToggleQueue: () => void;
}

export function PlayerBar(props: PlayerBarProps) {
  const {
    current, quality, playing, mode, progress, duration, volume, hue, queueOpen,
    onOpenPlayer, onTogglePlay, onPrev, onNext, onSeek, onVolume,
    onToggleShuffle, onToggleRepeat, onToggleQueue,
  } = props;

  const volPct = Math.round(volume * 100);

  return (
    <footer className="sp-playerbar">
      <div className="sp-now" onClick={onOpenPlayer} title={current ? "点击展开全屏播放" : ""}>
        <div className="sp-now-cover" style={{ background: !current?.cover ? current ? `linear-gradient(135deg, hsl(${hue} 72% 55%), hsl(${hue + 45} 72% 40%))` : "linear-gradient(135deg, #3a3f52, #232636)" : "#1f1f1f" }}>{current?.cover ? <img className="sp-cover-img" src={current.cover} alt="" /> : IconNote}</div>
        <div className="sp-now-info">
          <div className="sp-now-title">
            <div className="sp-now-name" title={current?.name ?? ""}>{current?.name ?? "未选择歌曲"}</div>
            {quality && <QualityBadge quality={quality} />}
          </div>
          <div className="sp-now-sub">{current ? (playing ? "正在播放" : "已暂停") : "本地文件"}</div>
        </div>
      </div>
      <div className="sp-ctrl">
        <div className="sp-ctrl-btns">
          <button className={"sp-icon-btn" + (mode === "random" ? " on" : "")} title="随机播放" onClick={onToggleShuffle}>{IconShuffle}</button>
          <button className="sp-icon-btn" title="上一首" disabled={!current} onClick={onPrev}>{IconPrev}</button>
          <button className="sp-main-play" title={playing ? "暂停" : "播放"} disabled={!current} onClick={onTogglePlay}>{playing ? IconPause : IconPlay}</button>
          <button className="sp-icon-btn" title="下一首" disabled={!current} onClick={onNext}>{IconNext}</button>
          <button className={"sp-icon-btn" + (mode === "loop" ? " on" : "")} title={mode === "loop" ? "单曲循环" : "顺序播放"} onClick={onToggleRepeat}>{mode === "loop" ? IconRepeatOne : IconRepeat}</button>
        </div>
        <div className="sp-progress"><span className="sp-time">{formatTime(progress)}</span><SeekSlider value={progress} max={duration} disabled={!current} onSeek={onSeek} /><span className="sp-time">{formatTime(duration)}</span></div>
      </div>
      <div className="sp-right">
        <button className={"sp-icon-btn sp-queue-btn" + (queueOpen ? " on" : "")} title="播放队列" onClick={onToggleQueue}>{IconQueue}</button>
        <div className="sp-volume">{IconVolume}<input type="range" className="sp-slider" min={0} max={1} step={0.01} value={volume} style={{ background: `linear-gradient(90deg, #1DB954 ${volPct}%, #4d4d4d ${volPct}%)` }} onChange={(e) => onVolume(Number(e.target.value))} /></div>
      </div>
    </footer>
  );
}
