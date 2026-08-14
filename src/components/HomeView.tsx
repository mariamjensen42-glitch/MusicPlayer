import type { Track } from "../types";
import { hashHue, type PlayStats } from "../lib/utils";
import { IconNote, IconPlaySm, IconPauseSm, IconLibrary, IconPrev, IconNext } from "./icons";

interface HomeViewProps {
  tracks: Track[];
  current: Track | null;
  playing: boolean;
  hue: number;
  topPlayed: Track[];
  stats: PlayStats;
  onPlay: (id: string) => void;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onGoLibrary: () => void;
}

/** 单张封面卡片（最近添加 / 最常播放共用） */
function CoverCard(props: { t: Track; currentId: string | null; playing: boolean; meta: string; onPlay: (id: string) => void }) {
  const { t, currentId, playing, meta, onPlay } = props;
  return (
    <div key={t.id} className="sp-card" onClick={() => onPlay(t.id)}>
      <div className="sp-card-cover" style={{ background: t.cover ? "#1f1f1f" : `linear-gradient(135deg, hsl(${hashHue(t.name)} 70% 50%), hsl(${hashHue(t.name) + 45} 70% 36%))` }}>
        {t.cover ? <img className="sp-cover-img" src={t.cover} alt="" /> : IconNote}
        <span className="sp-card-play">{t.id === currentId && playing ? IconPauseSm : IconPlaySm}</span>
      </div>
      <div className="sp-card-name" title={t.relPath || t.name}>{t.name}</div>
      <div className="sp-card-meta">{meta}</div>
    </div>
  );
}

export function HomeView(props: HomeViewProps) {
  const { tracks, current, playing, hue, topPlayed, stats, onPlay, onTogglePlay, onPrev, onNext, onGoLibrary } = props;

  return (<>
    <section className="sp-hero">
      <div className={"sp-hero-cover" + (current && playing ? " pulse" : "")} style={{ background: !current?.cover ? current ? `linear-gradient(135deg, hsl(${hue} 72% 55%), hsl(${hue + 45} 72% 40%))` : "linear-gradient(135deg, #3a3f52, #232636)" : "#1f1f1f" }}>
        {current?.cover ? <img className="sp-cover-img" src={current.cover} alt="" /> : IconNote}
      </div>
      <div className="sp-hero-info">
        <span className="sp-hero-eyebrow">{current ? (playing ? "正在播放" : "已暂停") : "本地播放列表"}</span>
        <h1 className="sp-hero-title" title={current?.name ?? ""}>{current?.name ?? "开始聆听"}</h1>
        <p className="sp-hero-meta">{current ? `本地文件 · ${tracks.length} 首歌曲` : `已导入 ${tracks.length} 首歌曲`}</p>
        <div className="sp-hero-actions">
          <button className="sp-hero-nav-btn" disabled={!current} onClick={onPrev} title="上一首">{IconPrev}</button>
          <button className="sp-play-btn" disabled={!current} onClick={onTogglePlay} title={playing ? "暂停" : "播放"}>{playing ? IconPauseSm : IconPlaySm}</button>
          <button className="sp-hero-nav-btn" disabled={!current} onClick={onNext} title="下一首">{IconNext}</button>
        </div>
      </div>
    </section>
    {tracks.length > 0 && (<>
      <h2 className="sp-section-title">最近添加</h2>
      <div className="sp-grid">
        {tracks.slice(-8).reverse().map((t) => (
          <CoverCard key={t.id} t={t} currentId={current?.id ?? null} playing={playing} meta={t.artist ?? "本地文件"} onPlay={onPlay} />
        ))}
      </div>
    </>)}
    {topPlayed.length > 0 && (<>
      <h2 className="sp-section-title">最常播放</h2>
      <div className="sp-grid">
        {topPlayed.map((t) => (
          <CoverCard key={t.id} t={t} currentId={current?.id ?? null} playing={playing} meta={`${stats[t.key]?.count ?? 0} 次播放`} onPlay={onPlay} />
        ))}
      </div>
    </>)}
    {tracks.length === 0 && (
      <div className="sp-page-empty">
        <div className="sp-empty-icon">{IconNote}</div>
        <p style={{ color: "#fff", margin: "14px 0 6px", fontSize: 16, fontWeight: 700 }}>还没有歌曲</p>
        <span style={{ color: "#b3b3b3", fontSize: 13 }}>前往「你的音乐」页面导入本地音频文件</span>
        <button className="sp-empty-btn" style={{ marginTop: 16 }} onClick={onGoLibrary}>{IconLibrary} 去导入音乐</button>
      </div>
    )}
  </>);
}
