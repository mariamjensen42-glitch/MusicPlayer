// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { render, screen } from "@testing-library/react";
import { NowPlaying } from "./NowPlaying";
import type { LyricLine, Track } from "../types";

// jsdom 未实现 Element.scrollTo（LyricsView 滚动定位用到）
beforeEach(() => {
  if (typeof Element.prototype.scrollTo !== "function") {
    (Element.prototype as unknown as Record<string, unknown>).scrollTo = () => {};
  }
});

const track: Track = {
  id: "1",
  name: "测试歌曲",
  url: "",
  duration: 120,
  size: 1,
  key: "k",
  lyrics: undefined,
};

const lines: LyricLine[] = [
  { time: 0, text: "第一句歌词" },
  { time: 5, text: "第二句歌词" },
];

const base = {
  current: track,
  playing: false,
  mode: "order" as const,
  progress: 0,
  duration: 120,
  lyricSize: 20,
  hue: 210,
  lyricLines: lines,
  lyricsLoading: false,
  lyricSource: null,
  onBack: () => {},
  onTogglePlay: () => {},
  onPrev: () => {},
  onNext: () => {},
  onSeek: () => {},
  onToggleShuffle: () => {},
  onToggleRepeat: () => {},
  onLyricSizeChange: () => {},
  onFetchLyric: () => {},
  onSaveLyric: () => {},
};

describe("NowPlaying 渲染状态", () => {
  it("有歌词时渲染歌词与封面", () => {
    const { container } = render(<NowPlaying {...base} />);
    expect(screen.getByText("第一句歌词")).toBeTruthy();
    expect(container.querySelector(".sp-now-stage")).toBeTruthy();
    expect(container.querySelector(".sp-lyric-list")).toBeTruthy();
  });

  it("在线来源时显示保存到标签按钮，嵌入来源时不显示", () => {
    const { container: online } = render(<NowPlaying {...base} lyricSource="kugou" />);
    expect(online.querySelector('[title*="保存到歌曲标签"]')).toBeTruthy();
    const { container: embedded } = render(<NowPlaying {...base} lyricSource="embedded" />);
    expect(embedded.querySelector('[title*="保存到歌曲标签"]')).toBeNull();
  });

  it("无歌词时显示空态", () => {
    render(<NowPlaying {...base} lyricLines={null} />);
    expect(screen.getByText("暂无歌词")).toBeTruthy();
  });

  it("加载中显示获取提示", () => {
    render(<NowPlaying {...base} lyricLines={null} lyricsLoading />);
    expect(screen.getByText("正在获取歌词…")).toBeTruthy();
  });

  it("Solo 模式隐藏封面列", () => {
    const { container } = render(<NowPlaying {...base} />);
    // 工具栏第二个按钮是 Solo（第一个是获取在线歌词）
    const btns = container.querySelectorAll(".sp-lyric-tool-btn");
    const soloBtn = btns[1] as HTMLButtonElement;
    act(() => soloBtn.click());
    expect(container.querySelector(".sp-now-stage--hidden")).toBeTruthy();
  });
});
