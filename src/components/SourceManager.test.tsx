// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { act } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SourceManager } from "./SourceManager";
import type { SourceScript } from "../types";

// 启用 React act 环境（消除 act() 警告）
(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const SCRIPT_TEXT = `/*\n * @name 测试音源\n * @version 1.0.0\n * @author 测试\n */\n(function () {\n  lx.send('inited', { sources: { wy: { type: 'music', actions: ['musicUrl', 'lyric'], qualitys: ['128k'] } } });\n  lx.on('request', () => Promise.resolve(''));\n})();`;

/* ── mock Tauri invoke ── */

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
}));

const holder: { scripts: SourceScript[] } = { scripts: [] };

function renderManager() {
  const onChange = vi.fn((next: SourceScript[]) => { holder.scripts = next; });
  const onToast = vi.fn();
  const utils = render(<SourceManager scripts={holder.scripts} onScriptsChange={onChange} onToast={onToast} />);
  // 测试挂具：父组件未用 React state 持有脚本列表，变更后需显式以新 props 重渲染
  const rerender = () => utils.rerender(<SourceManager scripts={holder.scripts} onScriptsChange={onChange} onToast={onToast} />);
  return { onChange, onToast, rerender };
}

beforeEach(() => {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  holder.scripts = [];
  invokeMock.mockReset();
  // 默认：下载脚本返回 SCRIPT_TEXT；探针返回音频响应
  invokeMock.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
    if (cmd === "lx_http" && args?.method === "GET") return { status: 200, statusText: "OK", headers: {}, body: SCRIPT_TEXT };
    if (cmd === "lx_http" && args?.method === "HEAD") {
      return { status: 200, statusText: "OK", headers: { "content-type": "audio/mpeg", "content-length": "5000000" }, body: "" };
    }
    return null;
  });
  cleanup();
});

describe("SourceManager", () => {
  it("空列表显示提示", () => {
    renderManager();
    expect(screen.getByText("暂未导入音源脚本")).toBeTruthy();
  });

  it("URL 导入：下载 → 执行验证 → 列表出现脚本", async () => {
    const { onChange, rerender } = renderManager();

    fireEvent.change(screen.getByPlaceholderText(/音源脚本 URL/), { target: { value: "https://example.com/source.js" } });
    fireEvent.click(screen.getByRole("button", { name: "导入" }));

    // 等待异步导入完成
    await act(async () => { await new Promise((r) => setTimeout(r, 100)); });
    rerender();

    expect(invokeMock).toHaveBeenCalledWith("lx_http", expect.objectContaining({ url: "https://example.com/source.js" }));
    expect(onChange).toHaveBeenCalled();
    expect(screen.getByText("测试音源")).toBeTruthy();
    // 平台徽章（脚本声明的 sources）
    expect(screen.getByText("网易云")).toBeTruthy();
  });

  it("粘贴导入：非脚本内容被拒绝并提示", async () => {
    const { onToast } = renderManager();

    fireEvent.click(screen.getByRole("button", { name: "粘贴导入" }));
    fireEvent.change(screen.getByPlaceholderText(/粘贴音源脚本源码/), { target: { value: "not a script at all" } });
    fireEvent.click(screen.getAllByRole("button", { name: "导入" })[1]);

    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });

    // "not a script at all" 在脚本执行阶段即语法错误
    expect(onToast).toHaveBeenCalledWith(expect.stringContaining("脚本执行失败"));
  });

  it("删除脚本后列表清空", async () => {
    const { onChange, rerender } = renderManager();

    fireEvent.change(screen.getByPlaceholderText(/音源脚本 URL/), { target: { value: "https://example.com/source.js" } });
    fireEvent.click(screen.getByRole("button", { name: "导入" }));
    await act(async () => { await new Promise((r) => setTimeout(r, 100)); });
    rerender();
    expect(screen.getByText("测试音源")).toBeTruthy();

    fireEvent.click(screen.getByTitle("删除"));
    rerender();
    expect(onChange).toHaveBeenCalledWith([]);
    expect(screen.getByText("暂未导入音源脚本")).toBeTruthy();
  });
});
