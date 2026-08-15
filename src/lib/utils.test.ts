import { describe, expect, it, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { dedupeIdentity, filterNewRustTracks, formatTime, hashHue, isAudioFile, loadLyricSize, loadPlayMode, loadVolume, onlineKey, onlineToTrack, parseLyrics, saveLyricSize, savePlayMode, saveVolume, shortName } from "./utils";
import type { RustAudioTrack, Track } from "../types";

describe("formatTime", () => {
  it("格式化为 分:秒", () => {
    expect(formatTime(0)).toBe("0:00");
    expect(formatTime(65)).toBe("1:05");
    expect(formatTime(3661.9)).toBe("61:01");
  });

  it("非法输入返回 0:00", () => {
    expect(formatTime(-1)).toBe("0:00");
    expect(formatTime(Number.NaN)).toBe("0:00");
    expect(formatTime(Number.POSITIVE_INFINITY)).toBe("0:00");
  });
});

describe("hashHue", () => {
  it("输出稳定且在 0-359 范围内", () => {
    expect(hashHue("歌曲A")).toBe(hashHue("歌曲A"));
    for (const name of ["", "a", "中文歌曲", "song with spaces!"]) {
      const h = hashHue(name);
      expect(h).toBeGreaterThanOrEqual(0);
      expect(h).toBeLessThan(360);
    }
  });

  it("不同名称通常产生不同色相", () => {
    const a = hashHue("歌曲A");
    const b = hashHue("歌曲B");
    expect(a).not.toBe(b);
  });
});

describe("shortName", () => {
  it("提取最后一级路径", () => {
    expect(shortName("C:/Music/我的歌单")).toBe("我的歌单");
    expect(shortName("/home/user/music")).toBe("music");
    expect(shortName("C:\\Users\\me\\Music\\专辑")).toBe("专辑");
  });

  it("null 或空输入返回占位", () => {
    expect(shortName(null)).toBe("文件夹");
    expect(shortName("")).toBe("文件夹");
  });
});

describe("parseLyrics", () => {
  it("解析带时间戳的歌词行", () => {
    const lines = parseLyrics("[00:12.34]第一句\n[00:20.00]第二句");
    expect(lines).toEqual([
      { time: 12.34, text: "第一句" },
      { time: 20, text: "第二句" },
    ]);
  });

  it("合并同时间戳的翻译行（外文为主行、中文为翻译）", () => {
    const lines = parseLyrics("[00:10.00]Hello\n[00:10.00]你好");
    expect(lines).toEqual([{ time: 10, text: "Hello", translation: "你好" }]);
  });

  it("跳过 ID 标签与空行", () => {
    const lines = parseLyrics("[ti:测试歌曲]\n[ar:歌手]\n\n[00:05.00]歌词内容");
    expect(lines).toEqual([{ time: 5, text: "歌词内容" }]);
  });

  it("无时间戳的纯文本行保留为 time:-1", () => {
    const lines = parseLyrics("纯文本介绍行");
    expect(lines).toEqual([{ time: -1, text: "纯文本介绍行" }]);
  });

  it("解析增强歌词的逐字时间标记（<偏移,持续>）", () => {
    const lines = parseLyrics("[00:10.00]<0,500>你<500,800>好");
    expect(lines).toEqual([
      {
        time: 10,
        text: "你好",
        words: [
          { text: "你", time: 10, duration: 0.5 },
          { text: "好", time: 10.5, duration: 0.8 },
        ],
      },
    ]);
  });

  it("解析酷狗 krc 风格逐字标记（(偏移,持续)）", () => {
    const lines = parseLyrics("[00:10.00](0,500)Hello(500,800)World");
    expect(lines[0].text).toBe("HelloWorld");
    expect(lines[0].words).toEqual([
      { text: "Hello", time: 10, duration: 0.5 },
      { text: "World", time: 10.5, duration: 0.8 },
    ]);
  });

  it("单词拼接无法还原正文时退回原始文本（不解析标记）", () => {
    // 标记前有正文属于畸形增强 LRC：首个片段无计时，拼接校验失败 → 保留原始文本
    const lines = parseLyrics("[00:10.00]前置<0,500>标");
    expect(lines[0].text).toBe("前置<0,500>标");
    expect(lines[0].words).toBeUndefined();
  });

  it("跳过网易云元数据行（作词/作曲等）", () => {
    const lines = parseLyrics("[00:00.00] 作词 : 周杰伦\n[00:01.00] 编曲 : 林迈可\n[00:02.50]第一句歌词");
    expect(lines).toEqual([{ time: 2.5, text: "第一句歌词" }]);
  });

  it("跳过空正文的时间戳行", () => {
    const lines = parseLyrics("[00:05.00]\n[00:06.00]内容");
    expect(lines).toEqual([{ time: 6, text: "内容" }]);
  });
});

describe("isAudioFile", () => {
  it("按 MIME 类型识别", () => {
    const f = new File(["x"], "song", { type: "audio/mpeg" });
    expect(isAudioFile(f)).toBe(true);
  });

  it("按扩展名识别（含大小写）", () => {
    expect(isAudioFile(new File(["x"], "song.MP3"))).toBe(true);
    expect(isAudioFile(new File(["x"], "song.flac"))).toBe(true);
  });

  it("拒绝非音频文件", () => {
    expect(isAudioFile(new File(["x"], "notes.txt", { type: "text/plain" }))).toBe(false);
    expect(isAudioFile(new File(["x"], "cover.jpg"))).toBe(false);
  });
});

describe("dedupeIdentity", () => {
  it("忽略大小写与多余空白", () => {
    expect(dedupeIdentity({ name: "  Hello   World ", artist: "Artist" }))
      .toBe(dedupeIdentity({ name: "hello world", artist: "artist" }));
  });

  it("未知艺术家与缺失艺术家等价", () => {
    expect(dedupeIdentity({ name: "song", artist: undefined }))
      .toBe(dedupeIdentity({ name: "song", artist: "未知艺术家" }));
  });

  it("不同歌曲产生不同标识", () => {
    expect(dedupeIdentity({ name: "A", artist: "X" })).not.toBe(dedupeIdentity({ name: "A", artist: "Y" }));
    expect(dedupeIdentity({ name: "A", artist: "X" })).not.toBe(dedupeIdentity({ name: "B", artist: "X" }));
  });
});

describe("filterNewRustTracks", () => {
  const rust = (path: string, size = 100): RustAudioTrack => ({
    name: "Song", path, duration: 60, size, cover: null, artist: null, album: null, lyrics: null,
  });
  const diskTrack = (path: string): Track => ({
    id: "d1", name: "Song", url: "", duration: 60, size: 100, relPath: path, key: path,
  });
  // 浏览器拖入的曲目：无 relPath，key 为「文件名|大小」
  const browserTrack = (name: string, size = 100): Track => ({
    id: "b1", name, url: "", duration: 60, size, key: `${name}|${size}`,
  });

  it("过滤磁盘路径重复的曲目", () => {
    const raw = [rust("C:/music/A.mp3"), rust("C:/music/B.mp3")];
    const fresh = filterNewRustTracks(raw, [diskTrack("C:/music/A.mp3")]);
    expect(fresh.map((t) => t.path)).toEqual(["C:/music/B.mp3"]);
  });

  it("过滤与浏览器拖入曲目同文件（文件名|大小）的扫描结果", () => {
    const raw = [rust("C:/music/我的歌.mp3", 2048)];
    const fresh = filterNewRustTracks(raw, [browserTrack("我的歌", 2048)]);
    expect(fresh).toHaveLength(0);
  });

  it("同名不同大小的文件不判重（保留）", () => {
    const raw = [rust("C:/music/我的歌.mp3", 2048)];
    const fresh = filterNewRustTracks(raw, [browserTrack("我的歌", 1024)]);
    expect(fresh).toHaveLength(1);
  });

  it("全新曲目全部保留", () => {
    const raw = [rust("C:/music/A.mp3"), rust("C:/music/B.flac", 500)];
    const fresh = filterNewRustTracks(raw, []);
    expect(fresh).toHaveLength(2);
  });
});

describe("音量与歌词字号持久化", () => {
  const store = new Map<string, string>();
  beforeAll(() => {
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
      clear: () => store.clear(),
    });
  });
  afterAll(() => vi.unstubAllGlobals());
  beforeEach(() => store.clear());

  it("无记录时音量默认 0.8", () => {
    expect(loadVolume()).toBe(0.8);
  });

  it("保存后音量可读回", () => {
    saveVolume(0.35);
    expect(loadVolume()).toBe(0.35);
  });

  it("非法音量值回退默认 0.8", () => {
    store.set("music_player_volume", "1.5");
    expect(loadVolume()).toBe(0.8);
    store.set("music_player_volume", "-0.1");
    expect(loadVolume()).toBe(0.8);
    store.set("music_player_volume", "abc");
    expect(loadVolume()).toBe(0.8);
  });

  it("无记录时歌词字号默认 20", () => {
    expect(loadLyricSize()).toBe(20);
  });

  it("保存后歌词字号可读回", () => {
    saveLyricSize(26);
    expect(loadLyricSize()).toBe(26);
  });

  it("越界歌词字号回退默认 20", () => {
    store.set("music_player_lyric_size", "11");
    expect(loadLyricSize()).toBe(20);
    store.set("music_player_lyric_size", "99");
    expect(loadLyricSize()).toBe(20);
  });
});

describe("播放模式持久化", () => {
  const store = new Map<string, string>();
  beforeAll(() => {
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
      clear: () => store.clear(),
    });
  });
  afterAll(() => vi.unstubAllGlobals());
  beforeEach(() => store.clear());

  it("无记录时默认顺序播放", () => {
    expect(loadPlayMode()).toBe("order");
  });

  it("保存后播放模式可读回", () => {
    savePlayMode("random");
    expect(loadPlayMode()).toBe("random");
    savePlayMode("loop");
    expect(loadPlayMode()).toBe("loop");
  });

  it("非法值回退默认顺序", () => {
    store.set("music_player_play_mode", "shuffle");
    expect(loadPlayMode()).toBe("order");
  });
});

describe("onlineToTrack", () => {
  it("转换完整在线搜索结果", () => {
    const t = onlineToTrack({ source: "wy", songId: 123, name: "测试歌", artist: "歌手A、歌手B", album: "专辑X", duration: 213, picUrl: "http://p1.music.126.net/abc.jpg" });
    expect(t.id).toBe("online:123");
    expect(t.key).toBe("online:123");
    expect(t.name).toBe("歌手A、歌手B - 测试歌");
    expect(t.artist).toBe("歌手A、歌手B");
    expect(t.album).toBe("专辑X");
    expect(t.duration).toBe(213);
    expect(t.cover).toBe("http://p1.music.126.net/abc.jpg");
    expect(t.online).toBe(true);
    expect(t.url).toBe("");
  });

  it("填充播放链接", () => {
    const t = onlineToTrack({ source: "wy", songId: 7, name: "歌", artist: "", album: "", duration: 0, picUrl: null }, "https://m701.music.126.net/a.mp3");
    expect(t.url).toBe("https://m701.music.126.net/a.mp3");
    // 无艺术家时直接用歌名
    expect(t.name).toBe("歌");
  });

  it("onlineKey 与 key 一致", () => {
    const t = { songId: 42, name: "x", artist: "", album: "", duration: 0, picUrl: null, source: "wy" };
    expect(onlineKey(t)).toBe("online:42");
    expect(onlineToTrack(t).key).toBe(onlineKey(t));
  });

  it("酷狗曲目（songId=0）用 hash 生成唯一 key", () => {
    const a = { songId: 0, hash: "HASH1", name: "a", artist: "", album: "", duration: 0, picUrl: null, source: "kg" };
    const b = { songId: 0, hash: "HASH2", name: "b", artist: "", album: "", duration: 0, picUrl: null, source: "kg" };
    expect(onlineKey(a)).toBe("online:kg:HASH1");
    expect(onlineKey(b)).toBe("online:kg:HASH2");
    expect(onlineKey(a)).not.toBe(onlineKey(b));
  });

  it("QQ音乐曲目用 mid 生成 key", () => {
    const t = { source: "tx", songId: 0, mid: "0039MnYb0qxYhV", name: "x", artist: "", album: "", duration: 0, picUrl: null };
    expect(onlineKey(t)).toBe("online:tx:0039MnYb0qxYhV");
    expect(onlineToTrack(t).key).toBe(onlineKey(t));
  });
});
