import React, { useEffect, useRef, useState } from "react";
import { hasWordTiming } from "../lib/lyrics";
import type { LyricLine, LyricWord } from "../types";

interface Props {
  lines: LyricLine[];
  /** 后端 player-progress 事件的粗粒度时间（250ms） */
  currentTime: number;
  playing: boolean;
  onSeek: (t: number) => void;
  fontSize: number;
}

/** 当前行逐字高亮状态：渲染期写入 words/elements，rAF 直接驱动 sung 层 clipPath */
interface KaraokeState {
  words: LyricWord[];
  elements: (HTMLSpanElement | null)[];
}

// ── 单行组件 ──

interface LineProps {
  line: LyricLine;
  isActive: boolean;
  isPast: boolean;
  onSeek: (t: number) => void;
  karaokeRef: React.MutableRefObject<KaraokeState>;
}

/** 卡拉OK逐字结构：底字常亮 + sung 层由 rAF 直接更新 clip-path（不经过 React 渲染） */
const KaraokeWords = React.memo(function KaraokeWords({
  words,
  karaokeRef,
}: {
  words: LyricWord[];
  karaokeRef: React.MutableRefObject<KaraokeState>;
}) {
  // 渲染期同步当前行词表与元素槽位（ref 读写不触发重渲染）
  karaokeRef.current.words = words;
  if (karaokeRef.current.elements.length !== words.length) {
    karaokeRef.current.elements = words.map(() => null);
  }
  return (
    <span className="sp-lyric-karaoke">
      {words.map((word, index) => (
        <span className="sp-lyric-karaoke-word" key={`${word.time}:${index}`}>
          <span className="sp-lyric-karaoke-word-text">{word.text}</span>
          <span
            ref={(el) => {
              karaokeRef.current.elements[index] = el;
            }}
            className="sp-lyric-karaoke-word-sung"
            aria-hidden="true"
            style={{ clipPath: "inset(0 100% 0 0)" }}
          >
            {word.text}
          </span>
        </span>
      ))}
    </span>
  );
});

const LineComp = React.memo(function LineComp({ line, isActive, isPast, onSeek, karaokeRef }: LineProps) {
  return (
    <div
      className={"sp-lyric-line" + (isActive ? " active" : "") + (!isActive && !isPast ? " future" : "")}
      onClick={() => line.time >= 0 && onSeek(line.time)}
    >
      <span>
        {isActive && hasWordTiming(line) && line.words ? (
          <KaraokeWords words={line.words} karaokeRef={karaokeRef} />
        ) : (
          line.text
        )}
      </span>
      {line.translation && <span className="sp-lyric-trans">{line.translation}</span>}
    </div>
  );
}, (prev, next) => {
  return prev.line === next.line
      && prev.isActive === next.isActive
      && prev.isPast === next.isPast
      && prev.onSeek === next.onSeek;
});

// ── 主组件 ──

function findActiveLine(lines: LyricLine[], t: number): number {
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].time >= 0 && lines[i].time <= t) return i;
  }
  return lines.findIndex((l) => l.time >= 0);
}

/**
 * 播放时钟 + 逐字高亮：
 * - 以 250ms 事件为锚点，rAF 按真实流逝时间推进（不经 React setState）；
 * - 卡拉OK sung 层 clip-path 由 rAF 直接写 DOM，60fps 丝滑推进；
 * - React 只在「当前行切换」时重渲染（低频），避免每帧全列表 diff 拖慢帧率。
 */
export function LyricsView({ lines, currentTime, playing, onSeek, fontSize }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const firstSync = useRef(true);
  const anchorRef = useRef({ time: currentTime, at: 0 });
  const karaokeRef = useRef<KaraokeState>({ words: [], elements: [] });
  const activeIdxRef = useRef(-1);
  const [activeLineIdx, setActiveLineIdx] = useState(() =>
    lines.findIndex((l) => l.time >= 0),
  );

  /** 直接更新当前行 sung 层 clip-path（纯 DOM 操作） */
  const updateKaraoke = (t: number) => {
    const { words, elements } = karaokeRef.current;
    for (let i = 0; i < words.length; i++) {
      const el = elements[i];
      if (!el) continue;
      const w = words[i];
      const p = Math.min(1, Math.max(0, (t - w.time) / w.duration));
      const reveal = (1 - p) * 100;
      el.style.clipPath = `inset(0 ${reveal}% 0 0)`;
    }
  };

  /** 当前行索引；仅在跨行时 setState（低频） */
  const syncActiveLine = (t: number) => {
    const idx = findActiveLine(lines, t);
    if (idx !== activeIdxRef.current) {
      activeIdxRef.current = idx;
      setActiveLineIdx(idx);
    }
  };

  // 事件/切歌/暂停变化：重置锚点；暂停或 seek 时同步高亮与当前行
  useEffect(() => {
    anchorRef.current = { time: currentTime, at: performance.now() };
    if (!playing) {
      updateKaraoke(currentTime);
      syncActiveLine(currentTime);
    }
  }, [currentTime, playing, lines]);

  // 播放中：每帧推进时间、直驱高亮 DOM、跨行检测
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      const a = anchorRef.current;
      const t = a.time + (performance.now() - a.at) / 1000;
      updateKaraoke(t);
      syncActiveLine(t);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, lines]);

  // 当前行变化时滚动居中（仅行切换触发）
  useEffect(() => {
    if (activeLineIdx < 0 || !containerRef.current) return;
    const el = containerRef.current.children[activeLineIdx] as HTMLElement | undefined;
    if (!el) return;
    const c = containerRef.current;
    const target = el.offsetTop - c.clientHeight / 2 + el.clientHeight / 2;
    c.scrollTo({ top: Math.max(0, target), behavior: firstSync.current ? "instant" as ScrollBehavior : "smooth" });
    firstSync.current = false;
  }, [activeLineIdx]);

  // 暂停/seek 下切换行后，渲染完成再把高亮补到当前时间（rAF 停着不会自动更新）
  useEffect(() => {
    if (!playing) updateKaraoke(currentTime);
  }, [activeLineIdx]);

  // 切歌时重置，下次进入播放页直接跳转不滚动
  useEffect(() => {
    firstSync.current = true;
    activeIdxRef.current = -1;
  }, [lines]);

  return (
    <div className="sp-lyric-list" ref={containerRef} style={{ fontSize }}>
      {lines.map((line, i) => (
        <LineComp
          key={i}
          line={line}
          isActive={i === activeLineIdx}
          isPast={i < activeLineIdx}
          onSeek={onSeek}
          karaokeRef={karaokeRef}
        />
      ))}
    </div>
  );
}
