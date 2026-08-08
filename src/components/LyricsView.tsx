import React, { useEffect, useMemo, useRef } from "react";
import { parseLyrics } from "./utils";
import type { LyricLine } from "./types";

interface Props {
  text: string;
  currentTime: number;
  onSeek: (t: number) => void;
  fontSize: number;
}

// ── 单行组件 ──

interface LineProps {
  line: LyricLine;
  isActive: boolean;
  isPast: boolean;
  onSeek: (t: number) => void;
}

const LineComp = React.memo(function LineComp({ line, isActive, isPast, onSeek }: LineProps) {
  return (
    <div
      className={"sp-lyric-line" + (isActive ? " active" : "") + (!isActive && !isPast ? " future" : "")}
      onClick={() => line.time >= 0 && onSeek(line.time)}
    >
      <span>{line.text}</span>
      {line.translation && <span className="sp-lyric-trans">{line.translation}</span>}
    </div>
  );
}, (prev, next) => {
  return prev.line === next.line
      && prev.isActive === next.isActive
      && prev.isPast === next.isPast;
});

// ── 主组件 ──

export function LyricsView({ text, currentTime, onSeek, fontSize }: Props) {
  const lines = useMemo(() => parseLyrics(text), [text]);
  const containerRef = useRef<HTMLDivElement>(null);
  const firstSync = useRef(true);

  const activeLineIdx = useMemo(() => {
    const t = currentTime;
    for (let i = lines.length - 1; i >= 0; i--) {
      if (lines[i].time >= 0 && lines[i].time <= t) return i;
    }
    return lines.findIndex((l) => l.time >= 0);
  }, [lines, currentTime]);

  useEffect(() => {
    if (activeLineIdx < 0 || !containerRef.current) return;
    const el = containerRef.current.children[activeLineIdx] as HTMLElement | undefined;
    if (!el) return;
    const c = containerRef.current;
    const target = el.offsetTop - c.clientHeight / 2 + el.clientHeight / 2;
    c.scrollTo({ top: Math.max(0, target), behavior: firstSync.current ? "instant" as ScrollBehavior : "smooth" });
    firstSync.current = false;
  }, [activeLineIdx]);

  // 切歌时重置，下次进入播放页直接跳转不滚动
  useEffect(() => { firstSync.current = true; }, [text]);

  return (
    <div className="sp-lyric-list" ref={containerRef} style={{ fontSize }}>
      {lines.map((line, i) => (
        <LineComp
          key={i}
          line={line}
          isActive={i === activeLineIdx}
          isPast={i < activeLineIdx}
          onSeek={onSeek}
        />
      ))}
    </div>
  );
}
