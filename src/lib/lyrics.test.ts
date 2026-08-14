import { describe, expect, it } from "vitest";
import type { LyricLine } from "../types";
import {
  applyKaraokeTiming,
  buildLyricLines,
  buildSaveText,
  hasWordTiming,
  yrcToLrcText,
} from "./lyrics";
import { parseLyrics } from "./utils";

const l = (time: number, text: string): LyricLine => ({ time, text });

describe("applyKaraokeTiming", () => {
  it("为无逐字标记的行估算时间轴（中文按字分词）", () => {
    const lines = [l(10, "你好世界"), l(14, "再见")];
    const timed = applyKaraokeTiming(lines, 20);
    expect(timed[0].words?.length).toBe(4);
    // 词按行时长均分：第一词从行时间开始，最后一词落在行时间附近结束
    expect(timed[0].words![0].time).toBeCloseTo(10);
    const last = timed[0].words![3];
    expect(last.time + last.duration).toBeLessThanOrEqual(14 + 1e-6);
  });

  it("英文按单词分词（行内空格归前一个词，保证可还原）", () => {
    const timed = applyKaraokeTiming([l(5, "Hello World"), l(9, "Bye")], 12);
    expect(timed[0].words?.length).toBe(2);
    expect(timed[0].words!.map((w) => w.text.trim())).toEqual(["Hello", "World"]);
  });

  it("保留原生逐字标记（校验通过时不做估算覆盖）", () => {
    const native: LyricLine = {
      time: 10,
      text: "你好",
      words: [
        { text: "你", time: 10, duration: 0.5 },
        { text: "好", time: 10.5, duration: 0.5 },
      ],
    };
    const timed = applyKaraokeTiming([native, l(14, "再见")], 20);
    expect(timed[0].words).toEqual(native.words);
  });

  it("行间隔不足时跳过估算", () => {
    const timed = applyKaraokeTiming([l(10, "你好"), l(10.2, "世界")], 12);
    expect(timed[0].words).toBeUndefined();
  });

  it("估算节奏贴合中文演唱（约 260ms/字，慢于旧公式的 160ms/字）", () => {
    // 行间隔足够大时，整行在 naturalDuration = 0.8 + 8×0.26 ≈ 2.88s 内唱完
    const timed = applyKaraokeTiming([l(10, "一二三四五六七八"), l(30, "下一句")], 40);
    const words = timed[0].words!;
    const total = words[words.length - 1].time + words[words.length - 1].duration - words[0].time;
    expect(total).toBeGreaterThan(2.4);
    expect(total).toBeLessThan(3.2);
  });

  it("未知歌曲时长时最后一行不估算", () => {
    const timed = applyKaraokeTiming([l(10, "你好"), l(14, "再见")], 0);
    expect(timed[0].words?.length).toBe(2);
    expect(timed[1].words).toBeUndefined();
  });
});

describe("hasWordTiming", () => {
  it("有合法时间轴的词序列返回 true", () => {
    expect(hasWordTiming(l(10, "你好"))).toBe(false);
    expect(
      hasWordTiming({
        time: 10,
        text: "你好",
        words: [{ text: "你", time: 10, duration: 0.5 }],
      }),
    ).toBe(true);
  });
});

describe("yrcToLrcText", () => {
  it("把绝对毫秒标记转为相对行时间的内联标记", () => {
    const yrc = "[10000,2000]作(10000,500)词(10500,500)了(11000,500)";
    const lrc = yrcToLrcText(yrc);
    expect(lrc).toBe(
      "[00:10.000]<0,500>作<500,500>词<1000,500>了",
    );
  });

  it("跳过非 `[ms,ms]` 格式的行", () => {
    const yrc = "[10000,2000]作(10000,500)词(10500,500)\n[by:网易云音乐]";
    const lrc = yrcToLrcText(yrc);
    expect(lrc).toBe("[00:10.000]<0,500>作<500,500>词");
  });

  it("标记前有正文时正文归其后的标记计时", () => {
    const yrc = "[10000,2000]副(10000,500)歌(10500,500)";
    expect(yrcToLrcText(yrc)).toBe("[00:10.000]<0,500>副<500,500>歌");
  });

  it("真实网易云 YRC（标记在字前、三参数、含 JSON 元数据行）解析出原生时间轴", () => {
    const realYrc = [
      `{"t":0,"c":[{"tx":"作曲: "},{"tx":"陈百强"}]}`,
      "[510,7140](510,70,0)在(580,120,0)这(700,90,0)个(790,160,0)时(950,140,0)刻",
      "[26810,3820](26810,2630,0)等 (29440,270,0)寂(29710,230,0)寞",
    ].join("\n");
    const lrc = yrcToLrcText(realYrc);
    // JSON 元数据行被跳过
    expect(lrc).not.toContain('"t"');
    const lines = parseLyrics(lrc);
    expect(lines).toHaveLength(2);
    // 第一行：行开始 510ms，第一个字 "在" = 510ms 起、70ms 长
    expect(lines[0].words?.[0]?.text).toBe("在");
    expect(lines[0].words?.[0]?.time).toBeCloseTo(0.51, 6);
    expect(lines[0].words?.[0]?.duration).toBeCloseTo(0.07, 6);
    expect(lines[0].words?.[1]?.text).toBe("这");
    expect(lines[0].words?.[1]?.time).toBeCloseTo(0.58, 6);
    // 第二行：行开始 26810ms，"等 " 由第一个标记计时
    expect(lines[1].words?.[0].time).toBeCloseTo(26.81, 3);
    // applyKaraokeTiming 保留原生时间轴，不估算
    const timed = applyKaraokeTiming(lines, 300);
    expect(timed[0].words).toEqual(lines[0].words);
  });
});

describe("buildLyricLines", () => {
  it("合并翻译行并按时间戳配对", () => {
    const lines = buildLyricLines(
      {
        lyric: "[00:10.00]Hello world\n[00:14.00]Goodbye",
        tlyric: "[00:10.00]你好世界\n[00:14.00]再见",
        yrc: "",
        source: "netease",
      },
      20,
    );
    expect(lines?.[0].text).toBe("Hello world");
    expect(lines?.[0].translation).toBe("你好世界");
  });

  it("优先使用逐字 YRC 作为主歌词", () => {
    const lines = buildLyricLines(
      {
        lyric: "[00:10.00]普通歌词",
        tlyric: "",
        yrc: "[10000,2000]逐(10000,500)字(10500,500)",
        source: "netease",
      },
      20,
    );
    expect(lines?.[0].text).toBe("逐字");
    expect(lines?.[0].words?.length).toBe(2);
  });

  it("无有效歌词时返回 null", () => {
    expect(buildLyricLines({ lyric: "", tlyric: "", yrc: "", source: "netease" }, 20)).toBeNull();
    expect(
      buildLyricLines({ lyric: "[00:00.00] 纯音乐，请欣赏", tlyric: "", yrc: "", source: "netease" }, 20),
    ).toBeNull();
  });
});

describe("buildSaveText", () => {
  it("主歌词 + 翻译按时间戳交错插入，播放解析时能配对", () => {
    const raw = buildSaveText({
      lyric: "[00:10.00]Hello world\n[00:14.00]Goodbye",
      tlyric: "[00:10.00]你好世界\n[00:14.00]再见",
      yrc: "",
      source: "netease",
    });
    expect(raw).toBe("[00:10.00]Hello world\n[00:10.00]你好世界\n[00:14.00]Goodbye\n[00:14.00]再见");
    // 保存的文本经 parseLyrics 后翻译行合并为主行的 translation
    const lines = parseLyrics(raw);
    expect(lines[0].text).toBe("Hello world");
    expect(lines[0].translation).toBe("你好世界");
    expect(lines[1].text).toBe("Goodbye");
    expect(lines[1].translation).toBe("再见");
  });

  it("优先保存逐字版主歌词（保留内联标记）", () => {
    const raw = buildSaveText({
      lyric: "[00:10.00]普通歌词",
      tlyric: "",
      yrc: "[10000,2000]逐(10000,500)字(10500,500)",
      source: "netease",
    });
    expect(raw).toContain("<0,500>");
  });

  it("无翻译时直接返回主歌词", () => {
    const raw = buildSaveText({
      lyric: "[00:10.00]只有主歌词",
      tlyric: "",
      yrc: "",
      source: "kugou",
    });
    expect(raw).toBe("[00:10.00]只有主歌词");
  });
});
