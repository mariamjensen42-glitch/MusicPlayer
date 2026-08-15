// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SourceRunner } from "./sourceRunner";
import { parseScriptMeta } from "./lxApi";
import type { SourceScript } from "../types";

/* ── 真实社区音源脚本回归测试 ──────────────────────────
 * fixture：HYWmusic_beta_公益测试（https://github.com/Macrohard0001/HYWmusic_source，MIT）
 * 协议要点：globalThis.lx 解构、on(EVENT_NAMES.request) 纯 Promise handler、
 * send(EVENT_NAMES.inited, { status, sources })、request 三参 callback。
 * 若社区脚本协议升级导致此处失败，说明 lxApi/sourceRunner 需要跟进。
 */

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock,
}));

const rawScript = readFileSync(join(__dirname, "fixtures", "hywmusic.js"), "utf-8");

function makeScript(): SourceScript {
  return {
    id: "hyw_real",
    name: "HYWmusic_beta_公益测试",
    version: "v0.74.0",
    author: "Ryn",
    description: "",
    rawScript,
    enabled: true,
  };
}

/** 模拟音源服务端响应：code 200 + 播放链接 */
function mockServerSuccess(url: string) {
  invokeMock.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
    if (cmd === "lx_http") {
      // 探针（HEAD）返回音频类响应；脚本自身请求返回 JSON
      if (args?.method === "HEAD") {
        return { status: 200, statusText: "OK", headers: { "content-type": "audio/mpeg", "content-length": "5000000" }, body: "" };
      }
      return { status: 200, statusText: "OK", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: 200, url }) };
    }
    return null;
  });
}

describe("真实音源脚本（HYWmusic）", () => {
  beforeEach(() => {
    delete (globalThis as Record<string, unknown>).lx;
    invokeMock.mockReset();
  });

  it("元信息解析（@name/@version/@author/@description 首行）", () => {
    const meta = parseScriptMeta(rawScript);
    expect(meta.name).toBe("HYWmusic_beta_公益测试");
    expect(meta.version).toBe("v0.74.0");
    expect(meta.author).toBe("Ryn");
  });

  it("加载成功并声明 5 个平台", async () => {
    const runner = new SourceRunner();
    runner.setScripts([makeScript()]);
    const sources = await runner.loadScript(makeScript());
    expect(runner.isLoaded("hyw_real")).toBe(true);
    const declared = sources as Record<string, { actions: string[]; qualitys: string[] }>;
    // 脚本声明 kw/kg/tx/wy/mg 五个平台
    expect(Object.keys(declared)).toEqual(["kw", "kg", "tx", "wy", "mg"]);
    // 音质包含 master/atmos 等扩展档位
    expect(declared.wy.qualitys).toContain("flac24bit");
    expect(declared.wy.actions).toEqual(["musicUrl", "lyric", "pic"]);
  });

  it("musicUrl：向脚本服务端转发 songmid 并返回探针通过的链接", async () => {
    mockServerSuccess("https://cdn.example.com/hyw/song.mp3");
    const runner = new SourceRunner();
    runner.setScripts([makeScript()]);
    await runner.loadScript(makeScript());

    const res = await runner.getMusicUrl({
      source: "wy",
      action: "musicUrl",
      info: { songmid: "1901371647", name: "测试歌", singer: "歌手", albumId: "123", albumName: "专辑" },
      type: "128k",
    });
    expect(res.url).toBe("https://cdn.example.com/hyw/song.mp3");
    // 字符串响应 = 按请求音质原样返回
    expect(res.quality).toBe("128k");

    // 脚本请求带上了 songmid/quality/source 参数（验证 collectMusicInfoParams 读取我们的扁平结构）
    const scriptReq = invokeMock.mock.calls.find(
      (c) => c[0] === "lx_http" && c[1]?.method !== "HEAD",
    );
    expect(scriptReq).toBeTruthy();
    expect(String(scriptReq![1].url)).toContain("songmid=1901371647");
    expect(String(scriptReq![1].url)).toContain("quality=128k");
    expect(String(scriptReq![1].url)).toContain("source=wy");
    // 请求头带上了脚本声明的 X-Card-Key 与 lx UA
    expect(scriptReq![1].headers["X-Card-Key"]).toBeTruthy();
    expect(scriptReq![1].headers["User-Agent"]).toContain("lx-music-desktop");
  });

  it("musicUrl：服务端 401 时脚本抛错，取链失败", async () => {
    invokeMock.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "lx_http" && args?.method === "HEAD") {
        return { status: 200, statusText: "OK", headers: { "content-type": "audio/mpeg", "content-length": "5000000" }, body: "" };
      }
      return { status: 200, statusText: "OK", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: 401, message: "鉴权失败" }) };
    });
    const runner = new SourceRunner();
    runner.setScripts([makeScript()]);
    await runner.loadScript(makeScript());
    await expect(
      runner.getMusicUrl({ source: "wy", action: "musicUrl", info: { songmid: "1" }, type: "128k" }),
    ).rejects.toThrow();
  });

  it("lyric：脚本返回 { lyric, tlyric } 歌词对象", async () => {
    invokeMock.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "lx_http" && args?.method === "HEAD") {
        return { status: 200, statusText: "OK", headers: { "content-type": "audio/mpeg", "content-length": "5000000" }, body: "" };
      }
      return { status: 200, statusText: "OK", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: 200, data: { lyric: "[00:01.00]测试歌词", tlyric: "[00:01.00]Test lyric" } }) };
    });
    const runner = new SourceRunner();
    runner.setScripts([makeScript()]);
    await runner.loadScript(makeScript());
    const res = await runner.getLyric({
      source: "wy",
      action: "lyric",
      info: { songmid: "1901371647", name: "测试歌", singer: "歌手" },
      type: "128k",
    });
    expect(res?.lyric).toBe("[00:01.00]测试歌词");
    expect(res?.tlyric).toBe("[00:01.00]Test lyric");
    expect(res?.sourceId).toBe("hyw_real");
  });
});
