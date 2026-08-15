// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { SourceRunner } from "./sourceRunner";
import { parseScriptMeta } from "./lxApi";
import type { SourceScript } from "../types";

/* ── mock Tauri invoke：探针返回音频类响应 ── */

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    if (cmd === "lx_http" && args?.method === "HEAD") {
      return {
        status: 200,
        statusText: "OK",
        headers: { "content-type": "audio/mpeg", "content-length": "5000000" },
        body: "",
      };
    }
    throw new Error(`unexpected invoke: ${cmd}`);
  }),
}));

/** 构造一个最小可用的 LX 音源脚本（真实脚本的元信息为逐行注释） */
function makeScript(scriptId: string, name: string, urlFn: string, lyricBody = `'[00:01.00]${name}的歌词'`): SourceScript {
  return {
    id: scriptId,
    name,
    version: "1.0.0",
    author: "测试",
    description: "",
    rawScript: `/*\n * @name ${name}\n * @version 1.0.0\n * @author 测试\n */\n(function () {\n  lx.send('inited', { sources: { wy: { type: 'music', actions: ['musicUrl', 'lyric'], qualitys: ['128k', '320k'] } } });\n  lx.on('request', (payload) => {\n    if (payload.action === 'musicUrl') return Promise.resolve(${urlFn});\n    if (payload.action === 'lyric') return Promise.resolve({ lyric: ${lyricBody} });\n    return Promise.resolve('');\n  });\n})();`,
    enabled: true,
  };
}

const SCRIPT_A = makeScript("a", "音源A", "'https://cdn-a.example.com/song.mp3'");
const SCRIPT_BAD = makeScript("bad", "坏音源", "'not-a-url'", "''");
const SCRIPT_B = makeScript("b", "音源B", "'https://cdn-b.example.com/song.mp3'");

function makeRunner() {
  const runner = new SourceRunner();
  return runner;
}

describe("parseScriptMeta", () => {
  it("从 JSDoc 注释解析元信息", () => {
    const meta = parseScriptMeta(SCRIPT_A.rawScript);
    expect(meta.name).toBe("音源A");
    expect(meta.version).toBe("1.0.0");
    expect(meta.author).toBe("测试");
  });
});

describe("SourceRunner", () => {
  beforeEach(() => {
    // 清理全局 lx（loadScript 会覆盖）
    delete (globalThis as Record<string, unknown>).lx;
  });

  it("加载脚本并注册请求处理", async () => {
    const runner = makeRunner();
    runner.setScripts([SCRIPT_A]);
    const sources = await runner.loadScript(SCRIPT_A);
    expect(runner.isLoaded("a")).toBe(true);
    expect(sources).toEqual({
      wy: { type: "music", actions: ["musicUrl", "lyric"], qualitys: ["128k", "320k"] },
    });
  });

  it("getMusicUrl 返回通过探针的播放链接（字符串响应 = 请求音质）", async () => {
    const runner = makeRunner();
    runner.setScripts([SCRIPT_A]);
    await runner.loadScript(SCRIPT_A);
    const res = await runner.getMusicUrl({
      source: "wy",
      action: "musicUrl",
      info: { songmid: "101", _types: {} },
      type: "128k",
    });
    expect(res.url).toBe("https://cdn-a.example.com/song.mp3");
    expect(res.quality).toBe("128k");
  });

  it("{ url, quality } 对象响应：透传脚本标注的实际音质（降级场景）", async () => {
    const script = makeScript("obj", "降级音源", "Promise.resolve({ url: 'https://cdn-a.example.com/fallback.mp3', quality: '128k' })");
    const runner = makeRunner();
    runner.setScripts([script]);
    await runner.loadScript(script);
    const res = await runner.getMusicUrl({
      source: "wy",
      action: "musicUrl",
      info: { songmid: "107", _types: {}, interval: "04:00" },
      type: "flac",
    });
    // flac 请求实际只拿到 128k：探针按实际音质 128k 校验（4 分钟 ≥ 约 1.9MB），不应误拒
    expect(res.url).toBe("https://cdn-a.example.com/fallback.mp3");
    expect(res.quality).toBe("128k");
  });

  it("非 http 返回被拒绝，回退到下一个音源", async () => {
    const runner = makeRunner();
    runner.setScripts([SCRIPT_BAD, SCRIPT_B]);
    await runner.loadScript(SCRIPT_BAD);
    await runner.loadScript(SCRIPT_B);
    const res = await runner.getMusicUrl({
      source: "wy",
      action: "musicUrl",
      info: { songmid: "102", _types: {} },
      type: "128k",
    });
    expect(res.url).toBe("https://cdn-b.example.com/song.mp3");
    expect(res.quality).toBe("128k");
  });

  it("全部音源失败时抛出错误", async () => {
    const runner = makeRunner();
    runner.setScripts([SCRIPT_BAD]);
    await runner.loadScript(SCRIPT_BAD);
    await expect(
      runner.getMusicUrl({ source: "wy", action: "musicUrl", info: { songmid: "103", _types: {} }, type: "128k" }),
    ).rejects.toThrow();
  });

  it("无启用音源时抛出错误", async () => {
    const runner = makeRunner();
    runner.setScripts([]);
    await expect(
      runner.getMusicUrl({ source: "wy", action: "musicUrl", info: { songmid: "104", _types: {} }, type: "128k" }),
    ).rejects.toThrow("没有已启用的音源");
  });

  it("getLyric 按顺序返回首个有歌词的音源", async () => {
    const runner = makeRunner();
    runner.setScripts([SCRIPT_BAD, SCRIPT_A]);
    await runner.loadScript(SCRIPT_BAD);
    await runner.loadScript(SCRIPT_A);
    const res = await runner.getLyric({
      source: "wy",
      action: "lyric",
      info: { songmid: "105", _types: {} },
      type: "128k",
    });
    expect(res?.lyric).toBe("[00:01.00]音源A的歌词");
    expect(res?.sourceId).toBe("a");
  });

  it("卸载后不再参与取链", async () => {
    const runner = makeRunner();
    runner.setScripts([SCRIPT_A]);
    await runner.loadScript(SCRIPT_A);
    runner.unloadScript("a");
    expect(runner.isLoaded("a")).toBe(false);
    await expect(
      runner.getMusicUrl({ source: "wy", action: "musicUrl", info: { songmid: "106", _types: {} }, type: "128k" }),
    ).rejects.toThrow("没有已启用的音源");
  });
});
