// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PlaylistsView } from "./PlaylistsView";
import type { OnlineTrack, PlaylistDetail, PlaylistSummary, PlaylistTag } from "../types";

// 启用 React act 环境（消除 act() 警告）
(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

/* ── mock Tauri invoke ── */

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
}));

const HOT_PLAYLISTS: PlaylistSummary[] = [
  { id: "100", name: "怀旧金曲", img: "http://img/cover.jpg", playCount: "1.2万", author: "小编", source: "kg" },
  { id: "101", name: "深夜电台", img: null, source: "kg" },
];

const TAGS: PlaylistTag[] = [
  { id: "1", name: "流行" },
  { id: "2", name: "DJ" },
];

const DETAIL: PlaylistDetail = {
  info: { name: "怀旧金曲", img: "http://img/cover.jpg", author: "小编" },
  list: [
    { source: "kg", songId: 0, hash: "H1", albumId: "7", name: "晴天", artist: "周杰伦", album: "叶惠美", duration: 269, picUrl: null, qualitys: ["flac", "320k", "128k"] } as OnlineTrack,
    { source: "kg", songId: 0, hash: "H2", albumId: "8", name: "七里香", artist: "周杰伦", album: "七里香", duration: 260, picUrl: null, qualitys: ["320k", "128k"] } as OnlineTrack,
  ],
};

beforeEach(() => {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  invokeMock.mockReset();
  // 按命令后缀匹配，与平台无关（默认平台现在是网易云）
  invokeMock.mockImplementation(async (cmd: string, _args?: Record<string, unknown>) => {
    if (cmd.endsWith("_hot_playlists")) return HOT_PLAYLISTS;
    if (cmd.endsWith("_playlist_tags")) return TAGS;
    if (cmd.endsWith("_playlist_detail")) return DETAIL;
    return null;
  });
  cleanup();
});

describe("PlaylistsView", () => {
  it("加载并渲染平台 tab、分类 chips 与歌单网格", async () => {
    render(<PlaylistsView currentId={null} onPlayOnline={vi.fn()} onPlayOnlineAll={vi.fn()} onAddOnlineToQueue={vi.fn()} onToast={vi.fn()} />);

    // 平台 tab + 分类 chips
    expect(screen.getByRole("button", { name: "酷狗" })).toBeTruthy();
    await waitFor(() => expect(screen.getByText("怀旧金曲")).toBeTruthy());
    expect(screen.getByText("流行")).toBeTruthy();
    expect(screen.getByText("1.2万 · 小编")).toBeTruthy();
  });

  it("点击歌单卡片进入详情，点击曲目触发 onPlayOnline", async () => {
    const onPlayOnline = vi.fn();
    render(<PlaylistsView currentId={null} onPlayOnline={onPlayOnline} onPlayOnlineAll={vi.fn()} onAddOnlineToQueue={vi.fn()} onToast={vi.fn()} />);

    await waitFor(() => expect(screen.getByText("怀旧金曲")).toBeTruthy());
    fireEvent.click(screen.getByText("怀旧金曲"));

    // 详情：歌单信息 + 曲目列表
    await waitFor(() => expect(screen.getByText("周杰伦 - 晴天")).toBeTruthy());
    expect(screen.getByText("小编 · 2 首歌曲")).toBeTruthy();

    // 可用音质徽标：晴天 FLAC、七里香 320K（平台接口标注的最高档）
    expect(screen.getByText("FLAC")).toBeTruthy();
    expect(screen.getByText("320K")).toBeTruthy();

    fireEvent.click(screen.getByText("周杰伦 - 晴天"));
    expect(onPlayOnline).toHaveBeenCalledWith(
      expect.objectContaining({ hash: "H1", name: "晴天", artist: "周杰伦" }),
    );
  });

  it("播放全部：回调整个曲目列表", async () => {
    const onPlayOnlineAll = vi.fn();
    render(<PlaylistsView currentId={null} onPlayOnline={vi.fn()} onPlayOnlineAll={onPlayOnlineAll} onAddOnlineToQueue={vi.fn()} onToast={vi.fn()} />);

    await waitFor(() => expect(screen.getByText("怀旧金曲")).toBeTruthy());
    fireEvent.click(screen.getByText("怀旧金曲"));
    await waitFor(() => expect(screen.getByText("周杰伦 - 晴天")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: /播放全部/ }));
    expect(onPlayOnlineAll).toHaveBeenCalledWith(DETAIL.list);
  });

  it("加载失败显示错误与重试", async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd.endsWith("_hot_playlists")) throw new Error("网络错误");
      if (cmd.endsWith("_playlist_tags")) return TAGS;
      return null;
    });
    render(<PlaylistsView currentId={null} onPlayOnline={vi.fn()} onPlayOnlineAll={vi.fn()} onAddOnlineToQueue={vi.fn()} onToast={vi.fn()} />);

    await waitFor(() => expect(screen.getByText("网络错误")).toBeTruthy());
    expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
  });
});
