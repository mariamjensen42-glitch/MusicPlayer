// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { act } from "react";
import { Profiler, type ProfilerOnRenderCallback } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { MusicPlayer } from "./MusicPlayer";

// 启用 React act 环境（消除 act() 警告）
(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

/* ── mock Tauri 运行时 ─────────────────────────────── */

const { listenMock, unlistenFns } = vi.hoisted(() => {
  const unlistenFns: ReturnType<typeof vi.fn>[] = [];
  return { listenMock: vi.fn(), unlistenFns };
});

vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, handler: (e: unknown) => void) => {
    listenMock(event, handler);
    const fn = vi.fn();
    unlistenFns.push(fn);
    return Promise.resolve(fn);
  },
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue([]),
  convertFileSrc: (p: string) => p,
}));

vi.mock("@tauri-apps/api/window", () => ({
  Window: class {
    isMaximized() { return Promise.resolve(false); }
    onResized() { return Promise.resolve(() => {}); }
    minimize() {}
    toggleMaximize() {}
    close() {}
    startDragging() {}
  },
}));

beforeEach(() => {
  // 模拟 Tauri 环境（isTauri() 判定依赖 __TAURI_INTERNALS__）
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  unlistenFns.length = 0;
  listenMock.mockClear();
  cleanup();
});

/** 取回已注册的指定事件处理器 */
function getHandler(event: string): ((e: { payload: unknown }) => void) | null {
  const call = listenMock.mock.calls.find(([ev]) => ev === event);
  return call ? call[1] : null;
}

const tick = async () => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
};

/* ── 测试 ───────────────────────────────────────────── */

describe("MusicPlayer 渲染性能与泄漏回归", () => {
  it("高频 player-progress 事件不会导致渲染爆炸（每事件 ≤1 次 commit）", async () => {
    const commits: number[] = [];
    const onRender: ProfilerOnRenderCallback = (_id, _phase, actual) => commits.push(actual);

    const { unmount } = render(
      <Profiler id="perf" onRender={onRender}>
        <MusicPlayer />
      </Profiler>,
    );
    await tick();

    const handler = getHandler("player-progress");
    if (!handler) throw new Error("player-progress 监听器未注册");
    expect(handler).toBeTruthy();

    const before = commits.length;
    for (let i = 0; i < 20; i++) {
      act(() => handler({ payload: { position: i, duration: 100, playing: true } }));
    }
    await tick();

    // React 自动批处理：单次事件应合并为 1 次 commit；
    // 下限 0.95 防止“事件注册了却不更新状态”的假通过，上限 1.05 防渲染爆炸
    const perEvent = (commits.length - before) / 20;
    expect(perEvent).toBeGreaterThanOrEqual(0.95);
    expect(perEvent).toBeLessThanOrEqual(1.05);
    unmount();
  });

  it("unmount 后所有已注册的事件监听器均被注销（防泄漏）", async () => {
    const { unmount } = render(<MusicPlayer />);
    await tick();

    const registered = unlistenFns.length;
    // player-progress / player-ended / player-error / watch-ingest
    expect(registered).toBeGreaterThanOrEqual(4);
    expect(unlistenFns.every((fn) => fn.mock.calls.length === 0)).toBe(true);

    unmount();
    await tick();

    // 每个监听器都在 unmount 时被 cleanup 调用
    expect(unlistenFns.every((fn) => fn.mock.calls.length >= 1)).toBe(true);
  });

  it("player-progress 的 duration 为 0 时不覆盖已有时长（避免进度闪烁）", async () => {
    const { unmount } = render(<MusicPlayer />);
    await tick();

    const handler = getHandler("player-progress");
    if (!handler) throw new Error("player-progress 监听器未注册");

    // 先播报 duration=200（显示 3:20）
    act(() => handler({ payload: { position: 5, duration: 200, playing: true } }));
    await tick();
    expect(screen.getByText("3:20")).toBeTruthy();

    // 再播报 duration=0：守卫应保留已有时长，时长文本仍为 3:20 而非 0:00
    act(() => handler({ payload: { position: 6, duration: 0, playing: true } }));
    await tick();
    expect(screen.getByText("3:20")).toBeTruthy();
    unmount();
  });

  it("非 Tauri 环境（浏览器预览）下 TitleBar 不崩溃且不渲染窗口控制按钮", async () => {
    // 移除 Tauri 标记，模拟纯浏览器环境
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    const { unmount, container } = render(<MusicPlayer />);
    await tick();
    // 无窗口 API 时不渲染最小化/最大化/关闭按钮
    expect(container.querySelectorAll(".tb-btn").length).toBe(0);
    // 标题栏容器本身仍保留（布局一致）
    expect(container.querySelector(".tb")).toBeTruthy();
    unmount();
  });
});
