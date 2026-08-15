import { useCallback, useState, type WheelEvent } from "react";
import type { LyricLine, PlayMode, Track } from "../types";
import { formatTime } from "../lib/utils";
import { LyricsView } from "./LyricsView";
import { SeekSlider } from "./SeekSlider";
import { QualityBadge } from "./QualityBadge";
import { IconNote, IconPlay, IconPause, IconPrev, IconNext, IconShuffle, IconRepeat, IconRepeatOne } from "./icons";
import { Captions, Loader2, Save, ScanEye } from "lucide-react";

interface NowPlayingProps {
  current: Track;
  /** 当前在线曲目已解析的音质（如 "flac"），本地曲目无 */
  quality?: string;
  playing: boolean;
  mode: PlayMode;
  progress: number;
  duration: number;
  lyricSize: number;
  hue: number;
  /** 当前曲目的歌词行（嵌入或在线获取），null 表示暂无 */
  lyricLines: LyricLine[] | null;
  /** 正在获取在线歌词 */
  lyricsLoading: boolean;
  /** 歌词来源："embedded" | "netease" | "kugou"，null 表示无歌词 */
  lyricSource: string | null;
  onBack: () => void;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (v: number) => void;
  onToggleShuffle: () => void;
  onToggleRepeat: () => void;
  onLyricSizeChange: (size: number) => void;
  /** 手动获取在线歌词（强制覆盖当前显示） */
  onFetchLyric: () => void;
  /** 把当前在线歌词写回歌曲文件嵌入标签 */
  onSaveLyric: () => void;
}

/** 封面浮动动画时长（秒），与 CSS sp-cover-float 一致 */
const FLOAT_S = 6;

export function NowPlaying(props: NowPlayingProps) {
  const {
    current, quality, playing, mode, progress, duration, lyricSize, hue,
    lyricLines, lyricsLoading, lyricSource,
    onBack, onTogglePlay, onPrev, onNext, onSeek,
    onToggleShuffle, onToggleRepeat, onLyricSizeChange, onFetchLyric, onSaveLyric,
  } = props;

  const lines = lyricLines ?? [];
  const hasLyrics = lines.length > 0;
  // 歌词 Solo 模式：隐藏封面列，只看歌词
  const [lyricsOnly, setLyricsOnly] = useState(false);

  // Ctrl/⌘ + 滚轮缩放歌词字号（与 Museek 一致）
  const handleLyricWheel = useCallback((event: WheelEvent<HTMLDivElement>) => {
    if (!event.ctrlKey && !event.metaKey) return;
    if (event.deltaY === 0) return;
    event.preventDefault();
    const direction = event.deltaY < 0 ? 1 : -1;
    const steps = Math.max(1, Math.min(3, Math.round(Math.abs(event.deltaY) / 100)));
    const next = lyricSize + direction * 2 * steps;
    onLyricSizeChange(Math.max(12, Math.min(32, next)));
  }, [lyricSize, onLyricSizeChange]);

  return (
    <div className="sp-now-playing">
      <div data-tauri-drag-region className="tb sp-now-drag" />
      {current.cover && (
        <div className="sp-now-bg">
          <img src={current.cover} alt="" />
        </div>
      )}
      <div className="sp-now-overlay" />
      <div className="sp-now-vignette" />
      <button className="sp-now-back" onClick={onBack} title="收起">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>

      {/* 右上角工具栏：获取在线歌词 + Solo 只看歌词 + 字号调节 */}
      <div className="sp-lyric-controls">
        {lyricSource === "netease" || lyricSource === "kugou" ? (
          <button
            className="sp-lyric-tool-btn"
            onClick={onSaveLyric}
            title="保存到歌曲标签（写回嵌入歌词）"
          >
            <Save size={15} />
          </button>
        ) : null}
        <button
          className="sp-lyric-tool-btn"
          onClick={onFetchLyric}
          disabled={lyricsLoading}
          title={lyricsLoading ? "正在获取歌词…" : "获取在线歌词（网易云 / 酷狗）"}
        >
          {lyricsLoading ? <Loader2 size={15} className="sp-spin" /> : <Captions size={15} />}
        </button>
        <button
          className={"sp-lyric-tool-btn" + (lyricsOnly ? " on" : "")}
          onClick={() => setLyricsOnly((v) => !v)}
          title={lyricsOnly ? "退出歌词专注" : "歌词专注（只看歌词）"}
        >
          <ScanEye size={15} />
        </button>
        {hasLyrics && (
          <>
            <button className="sp-lyric-size-btn" disabled={lyricSize <= 12} onClick={() => onLyricSizeChange(Math.max(12, lyricSize - 2))}>
              <svg width="12" height="12" viewBox="0 0 12 12"><text x="6" y="10" text-anchor="middle" fill="currentColor" font-size="10" font-weight="600" font-family="inherit">A</text></svg>
              <span style={{ fontSize: 8, lineHeight: 1 }}>-</span>
            </button>
            <span className="sp-lyric-size-label">{lyricSize}</span>
            <button className="sp-lyric-size-btn" disabled={lyricSize >= 32} onClick={() => onLyricSizeChange(Math.min(32, lyricSize + 2))}>
              <svg width="12" height="12" viewBox="0 0 12 12"><text x="6" y="10" text-anchor="middle" fill="currentColor" font-size="7" font-weight="600" font-family="inherit">A</text></svg>
              <span style={{ fontSize: 8, lineHeight: 1 }}>+</span>
            </button>
          </>
        )}
      </div>

      <div className={"sp-now-stage" + (lyricsOnly ? " sp-now-stage--hidden" : "")}>
        <div
          className="sp-now-cover-lg sp-now-cover-float"
          style={{
            animationDuration: `${FLOAT_S}s`,
            animationPlayState: playing ? "running" : "paused",
            background: current.cover ? "#1f1f1f" : `linear-gradient(135deg, hsl(${hue} 72% 55%), hsl(${hue + 45} 72% 40%))`,
          }}
        >
          {current.cover ? <img className="sp-cover-img" src={current.cover} alt="" /> : IconNote}
        </div>
        <div className="sp-now-details">
          <div className="sp-now-title-row">
            <h2 className="sp-now-title-lg" title={current.name}>{current.name}</h2>
            {quality && <QualityBadge quality={quality} />}
          </div>
          <p className="sp-now-artist-lg" title={current.album}>{current.artist ?? "本地文件"}{current.album ? ` · ${current.album}` : ""}</p>
        </div>
        <div className="sp-now-progress">
          <span className="sp-time">{formatTime(progress)}</span>
          <SeekSlider value={progress} max={duration} onSeek={onSeek} />
          <span className="sp-time">{formatTime(duration)}</span>
        </div>
        <div className="sp-now-ctrls">
          <button className={"sp-icon-btn" + (mode === "random" ? " on" : "")} onClick={onToggleShuffle} title="随机播放">{IconShuffle}</button>
          <button className="sp-icon-btn" onClick={onPrev} title="上一首">{IconPrev}</button>
          <button className="sp-main-play" onClick={onTogglePlay}>{playing ? IconPause : IconPlay}</button>
          <button className="sp-icon-btn" onClick={onNext} title="下一首">{IconNext}</button>
          <button className={"sp-icon-btn" + (mode === "loop" ? " on" : "")} onClick={onToggleRepeat} title={mode === "loop" ? "单曲循环" : "列表循环"}>{mode === "loop" ? IconRepeatOne : IconRepeat}</button>
        </div>
      </div>

      <div className="sp-now-lyrics" key={current.id} onWheel={handleLyricWheel}>
        {hasLyrics ? (
          <LyricsView lines={lines} currentTime={progress} playing={playing} onSeek={onSeek} fontSize={lyricSize} />
        ) : lyricsLoading ? (
          <div className="sp-now-no-lyrics"><p>正在获取歌词…</p><span>从网易云匹配中</span></div>
        ) : (
          <div className="sp-now-no-lyrics">
            <p>暂无歌词</p>
            <span>内嵌歌词缺失时自动获取，也可手动重试</span>
            <button className="sp-lyric-fetch-btn" onClick={onFetchLyric} disabled={lyricsLoading}>
              {lyricsLoading ? "正在获取…" : "获取在线歌词"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
