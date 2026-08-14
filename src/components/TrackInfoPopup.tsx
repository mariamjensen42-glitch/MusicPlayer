import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { FileAudio, Music4, X } from "lucide-react";
import { formatTime, hashHue, isTauri } from "../lib/utils";
import type { Track, TrackInfo } from "../types";
import "./TrackInfoPopup.css";

interface TrackInfoPopupProps {
  track: Track;
  /** 播放统计:该曲目 { count, lastPlayed } */
  stats?: { count: number; lastPlayed: number };
  onClose: () => void;
  onToast: (msg: string) => void;
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function formatDate(unixSec: number | null): string {
  if (!unixSec) return "—";
  const d = new Date(unixSec * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function channelLabel(ch: number | null): string {
  if (ch == null) return "—";
  if (ch === 1) return "单声道";
  if (ch === 2) return "立体声";
  return `${ch} 声道`;
}

/** 信息行:label + value,value 为空时整行隐藏 */
function Row({ label, value }: { label: string; value: React.ReactNode }) {
  if (value === null || value === undefined || value === "" || value === "—") return null;
  return (
    <div className="ti-row">
      <span className="ti-row-label">{label}</span>
      <span className="ti-row-value">{value}</span>
    </div>
  );
}

const TAG_TYPE_LABELS: Record<string, string> = {
  Id3v2: "ID3v2",
  Id3v1: "ID3v1",
  Ape: "APEv2",
  VorbisComments: "Vorbis Comments",
  Mp4Ilst: "MP4/iTunes",
  RiffInfo: "RIFF INFO",
};

export function TrackInfoPopup(props: TrackInfoPopupProps) {
  const { track, stats, onClose, onToast } = props;
  const [info, setInfo] = useState<TrackInfo | null>(null);

  useEffect(() => {
    if (!isTauri()) return;
    invoke<TrackInfo>("track_info", { path: track.key })
      .then(setInfo)
      .catch((e) => onToast(e?.toString?.() ?? "读取歌曲信息失败"));
    // 仅在挂载时读取一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const hue = hashHue(info?.title || track.name);
  const cover = info?.cover ?? track.cover;
  const fileName = (info?.path ?? track.relPath ?? track.name).split(/[/\\]/).pop();
  const bitrate = info?.audioBitrate ?? info?.overallBitrate ?? null;
  const playCount = stats?.count ?? 0;

  return (
    <div className="ti-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="ti-panel">
        <header className="ti-banner" style={{ background: `linear-gradient(180deg, hsl(${hue} 45% 30%) 0%, hsl(${hue} 32% 16%) 100%)` }}>
          {cover && <img className="ti-banner-bg" src={cover} alt="" />}
          <div className="ti-banner-overlay" />
          <div className="ti-banner-cover">
            {cover ? <img src={cover} alt="封面" /> : <Music4 size={30} />}
          </div>
          <div className="ti-banner-info">
            <div className="ti-banner-title" title={info?.title || track.name}>{info?.title || track.name}</div>
            <div className="ti-banner-sub">
              {info?.artist || track.artist || "本地文件"}
              {(info?.album || track.album) ? ` · ${info?.album || track.album}` : ""}
            </div>
            <div className="ti-banner-badges">
              {info?.fileType && <span className="ti-badge">{info.fileType}</span>}
              {info?.tagTypes.map((t) => (
                <span key={t} className="ti-badge">{TAG_TYPE_LABELS[t] ?? t}</span>
              ))}
            </div>
          </div>
          <button className="ti-close" title="关闭 (Esc)" onClick={onClose}><X size={18} /></button>
        </header>

        <div className="ti-body">
          <section className="ti-section">
            <h3 className="ti-section-title">歌曲信息</h3>
            <div className="ti-grid">
              <Row label="标题" value={info?.title} />
              <Row label="艺术家" value={info?.artist} />
              <Row label="专辑" value={info?.album} />
              <Row label="专辑艺术家" value={info?.albumArtist} />
              <Row label="流派" value={info?.genre} />
              <Row label="年份" value={info?.year} />
              <Row label="音轨" value={info?.track ? (info.trackTotal ? `${info.track} / ${info.trackTotal}` : info.track) : null} />
            </div>
          </section>

          <section className="ti-section">
            <h3 className="ti-section-title">音频属性</h3>
            <div className="ti-grid">
              <Row label="格式" value={<span className="ti-file"><FileAudio size={13} /> {info?.fileType} · {fileName}</span>} />
              <Row label="时长" value={info ? formatTime(info.duration) : null} />
              <Row label="码率" value={bitrate ? `${bitrate} kbps` : null} />
              <Row label="采样率" value={info?.sampleRate ? `${(info.sampleRate / 1000).toFixed(1)} kHz` : null} />
              <Row label="位深" value={info?.bitDepth != null ? `${info.bitDepth} bit` : null} />
              <Row label="声道" value={channelLabel(info?.channels ?? null)} />
            </div>
          </section>

          <section className="ti-section">
            <h3 className="ti-section-title">文件信息</h3>
            <div className="ti-grid">
              <Row label="路径" value={<span className="ti-path" title={info?.path}>{info?.path}</span>} />
              <Row label="大小" value={info ? formatSize(info.size) : null} />
              <Row label="修改时间" value={formatDate(info?.modified ?? null)} />
              <Row label="播放次数" value={playCount > 0 ? `${playCount} 次` : "尚未播放"} />
              {stats?.lastPlayed ? (
                <Row label="上次播放" value={formatDate(Math.floor(stats.lastPlayed / 1000))} />
              ) : null}
            </div>
          </section>

          {info?.lyrics && (
            <section className="ti-section">
              <h3 className="ti-section-title">内嵌歌词</h3>
              <pre className="ti-lyrics">{info.lyrics}</pre>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
