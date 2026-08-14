import { invoke } from "@tauri-apps/api/core";
import type { LyricLine, LyricWord, OnlineLyric, Track } from "../types";
import { isTauri, parseLyrics, parseWordTimedBody } from "./utils";

/* ── 逐字时间轴（卡拉OK） ── */

/** 行内标记：本行文本拼接必须能还原完整行文本，否则视为无效标记 */
const ABSOLUTE_WORD_TIME_RX = /\((\d+),(\d+)(?:,\d+)?\)/g;

const CJK_RX = /[\u3400-\u4dbf\u4e00-\u9fff\u{20000}-\u{2ffff}]/u;
const WORD_RX = /[\p{L}\p{N}]/u;
const MARK_RX = /\p{M}/u;

/** 估算所需的最短行间隔与最大分词数（防止极端行拖慢渲染） */
const MIN_ESTIMATE_INTERVAL = 0.55;
const MAX_ESTIMATE_TOKENS = 96;
const MAX_NATIVE_WORD_DURATION = 20;

/** 判断该行是否有可用的逐字时间轴 */
export function hasWordTiming(line: LyricLine): boolean {
  const words = line.words;
  return Boolean(
    words?.length &&
      words.every(
        (w) =>
          w.text.length > 0 &&
          Number.isFinite(w.time) &&
          Number.isFinite(w.duration) &&
          w.duration > 0,
      ),
  );
}

function normalizeText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function isWhitespace(value: string): boolean {
  return /\s/u.test(value);
}

function isCjk(value: string): boolean {
  return CJK_RX.test(value);
}

function isWord(value: string): boolean {
  return WORD_RX.test(value);
}

function isMark(value: string): boolean {
  return MARK_RX.test(value);
}

function isConnector(value: string): boolean {
  return value === "'" || value === "’" || value === "-";
}

interface KaraokeToken {
  text: string;
  weight: number;
}

function tokenWeight(text: string): number {
  return Math.max(
    1,
    Array.from(text).filter((char) => !isWhitespace(char)).length,
  );
}

/** 分词：中文按字、英文按单词、标点归属前一个词（保证行内词序可还原） */
function tokenize(text: string): KaraokeToken[] {
  const chars = Array.from(text);
  const tokens: string[] = [];
  let prefix = "";
  let index = 0;

  while (index < chars.length) {
    const char = chars[index];
    if (isWhitespace(char)) {
      if (tokens.length) tokens[tokens.length - 1] += char;
      else prefix += char;
      index++;
      continue;
    }

    if (isMark(char) && tokens.length) {
      tokens[tokens.length - 1] += char;
      index++;
      continue;
    }

    if (isCjk(char)) {
      tokens.push(`${prefix}${char}`);
      prefix = "";
      index++;
      continue;
    }

    if (isWord(char)) {
      let token = `${prefix}${char}`;
      prefix = "";
      index++;
      while (index < chars.length) {
        const next = chars[index];
        if (isWord(next) || isMark(next)) {
          token += next;
          index++;
          continue;
        }
        if (
          isConnector(next) &&
          index + 1 < chars.length &&
          isWord(chars[index + 1])
        ) {
          token += next;
          index++;
          continue;
        }
        break;
      }
      tokens.push(token);
      continue;
    }

    if (tokens.length && !prefix) tokens[tokens.length - 1] += char;
    else {
      tokens.push(`${prefix}${char}`);
      prefix = "";
    }
    index++;
  }

  if (prefix) {
    if (tokens.length) tokens[tokens.length - 1] += prefix;
    else tokens.push(prefix);
  }

  return tokens
    .filter((token) => token.length > 0)
    .map((token) => ({ text: token, weight: tokenWeight(token) }));
}

/** 校验原生逐字标记：文本可还原、时间单调且在行时间附近、时长有限 */
function hasValidNativeWords(line: LyricLine): boolean {
  if (!line.words?.length) return false;
  if (
    normalizeText(line.text) !==
    normalizeText(line.words.map((word) => word.text).join(""))
  ) {
    return false;
  }

  let previousTime = line.time - 0.5;
  for (const word of line.words) {
    if (
      !word.text ||
      !Number.isFinite(word.time) ||
      !Number.isFinite(word.duration) ||
      word.time < line.time - 0.5 ||
      word.time + 0.001 < previousTime ||
      word.duration <= 0 ||
      word.duration > MAX_NATIVE_WORD_DURATION
    ) {
      return false;
    }
    previousTime = word.time;
  }
  return true;
}

/** 按行时长把行文本按权重均分到各词，模拟逐字时间轴 */
function estimateWords(
  line: LyricLine,
  nextLine: LyricLine | undefined,
  songDuration: number,
): LyricWord[] | null {
  const tokens = tokenize(line.text);
  if (!tokens.length || tokens.length > MAX_ESTIMATE_TOKENS) return null;

  const lineEnd = nextLine?.time ?? songDuration;
  const interval = lineEnd - line.time;
  if (!Number.isFinite(interval) || interval < MIN_ESTIMATE_INTERVAL)
    return null;

  const totalWeight = tokens.reduce((sum, token) => sum + token.weight, 0);
  // 每字约 260ms + 基础 0.8s：中文演唱节奏（~400ms/字）的合理近似。
  // 原 Museek 系数 0.16/字 偏快，慢歌整行会被压缩着唱完。
  const naturalDuration = Math.min(
    6.5,
    Math.max(0.8, 0.8 + totalWeight * 0.26),
  );
  const duration = Math.min(interval, naturalDuration);
  if (duration < 0.45) return null;

  let elapsed = 0;
  return tokens.map((token) => {
    const wordDuration = (duration * token.weight) / totalWeight;
    const word = {
      time: line.time + elapsed,
      duration: Math.max(0.01, wordDuration),
      text: token.text,
    };
    elapsed += wordDuration;
    return word;
  });
}

/**
 * 为歌词补全逐字时间轴：原生标记优先，缺失的行按行时长估算。
 * songDuration 未知(0)时最后一行不估算。
 */
export function applyKaraokeTiming(
  lines: LyricLine[],
  songDuration: number,
): LyricLine[] {
  return lines.map((line, index) => {
    if (hasValidNativeWords(line)) return line;
    const estimated = estimateWords(line, lines[index + 1], songDuration);
    if (estimated) return { ...line, words: estimated };
    const copy: LyricLine = { ...line };
    delete copy.words;
    return copy;
  });
}

/* ── YRC 逐字歌词 → 内联标记 LRC ── */

function formatLrcTimestamp(milliseconds: number): string {
  const time = Math.max(0, Math.trunc(milliseconds));
  const minutes = Math.floor(time / 60000);
  const seconds = Math.floor(time / 1000) % 60;
  const millis = String(time % 1000).padStart(3, "0");
  return `[${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${millis}]`;
}

/** 把 YRC 行体的绝对时间标记 `(毫秒,持续)` 转为相对行时间的 `<偏移,持续>` 内联标记 */
function yrcBodyToInline(body: string, lineTime: number): string | null {
  const matches = [...body.matchAll(ABSOLUTE_WORD_TIME_RX)];
  if (matches.length === 0) return null;
  const firstMarkerIndex = matches[0].index ?? 0;

  if (firstMarkerIndex > 0) {
    // 标记前有正文：正文片段归其后的标记计时
    let text = "";
    let inline = "";
    let segmentStart = 0;
    for (const match of matches) {
      const segment = body.slice(segmentStart, match.index);
      text += segment;
      const absoluteTime = Number(match[1]);
      const duration = Number(match[2]);
      if (
        segment &&
        Number.isFinite(absoluteTime) &&
        Number.isFinite(duration)
      ) {
        inline += `<${Math.max(0, absoluteTime - lineTime)},${Math.max(1, duration)}>${segment}`;
      } else {
        inline += segment;
      }
      segmentStart = (match.index ?? 0) + match[0].length;
    }
    const tail = body.slice(segmentStart);
    text += tail;
    inline += tail;
    return validateInline(text, inline, lineTime);
  }

  // 标记在行首：以「上一个标记」为下一段正文计时
  let text = "";
  let inline = "";
  let segmentStart = 0;
  let pending: { time: number; duration: number } | null = null;
  for (const match of matches) {
    const segment = body.slice(segmentStart, match.index);
    text += segment;
    if (pending && segment) {
      inline += `<${Math.max(0, pending.time - lineTime)},${pending.duration}>${segment}`;
    } else {
      inline += segment;
    }

    const absoluteTime = Number(match[1]);
    const duration = Number(match[2]);
    pending =
      Number.isFinite(absoluteTime) && Number.isFinite(duration)
        ? { time: absoluteTime, duration: Math.max(1, duration) }
        : null;
    segmentStart = (match.index ?? 0) + match[0].length;
  }

  const tail = body.slice(segmentStart);
  text += tail;
  if (pending && tail) {
    inline += `<${Math.max(0, pending.time - lineTime)},${pending.duration}>${tail}`;
  } else {
    inline += tail;
  }
  return validateInline(text, inline, lineTime);
}

/** 内联标记解析后必须能还原正文，否则视为无效（退回纯文本行） */
function validateInline(text: string, inline: string, lineTime: number): string | null {
  const plainText = text.trim();
  if (!plainText) return null;
  const parsed = parseWordTimedBody(inline, lineTime);
  if (parsed && normalizeText(parsed.text) === normalizeText(plainText)) {
    return inline;
  }
  return null;
}

/** YRC（网易云逐字歌词）转成内联标记 LRC 文本，供 parseLyrics 解析 */
export function yrcToLrcText(yrc: string): string {
  const out: string[] = [];
  for (const rawLine of yrc.split(/\r?\n/)) {
    const line = rawLine.trim();
    const match = /^\[(\d+),\d+\](.*)$/.exec(line);
    if (!match) continue;
    const lineTime = Number(match[1]);
    const body = match[2];
    const inline = yrcBodyToInline(body, lineTime);
    out.push(`${formatLrcTimestamp(lineTime)}${inline ?? body}`);
  }
  return out.join("\n");
}

/* ── 在线歌词获取（网易云） ── */

/** 在线歌词获取结果：解析后的歌词行 + 来源 + 可保存的完整 LRC 文本 */
export interface OnlineLyricResult {
  lines: LyricLine[];
  /** "netease" | "kugou" */
  source: string;
  /** 主歌词 + 翻译交错合并的 LRC 文本，可写回音频文件嵌入标签 */
  raw: string;
}

/** 会话内歌词缓存（切回已取过的曲目不再请求） */
const lyricCache = new Map<string, OnlineLyricResult>();

/** 曲目标题：优先剥离 "歌手 - " 前缀（rustToTrack 拼接格式） */
function trackTitle(track: Track): string {
  const artist = track.artist?.trim();
  if (artist) {
    const prefix = `${artist} - `;
    return track.name.startsWith(prefix)
      ? track.name.slice(prefix.length)
      : track.name;
  }
  return track.name;
}

/** 候选打分：标题完全匹配 > 标题包含 > 歌手匹配，取最优 */
/** 原始歌词文本：Tauri 走 Rust 多平台命令（网易云→酷狗），浏览器走 Vite dev 代理 */
async function fetchOnlineRaw(track: Track): Promise<OnlineLyric | null> {
  const title = trackTitle(track);
  const artist =
    track.artist && track.artist.trim() !== "未知艺术家"
      ? track.artist.trim()
      : "";
  try {
    if (isTauri()) {
      return await invoke<OnlineLyric>("fetch_online_lyric", {
        title,
        artist: artist || null,
        duration: track.duration,
      });
    }
    if (typeof fetch !== "function") return null;
    const q = [artist, title].filter(Boolean).join(" ").trim();
    const searchUrl = `/netease/api/search/get/web?csrf_token=&s=${encodeURIComponent(q)}&type=1&limit=5`;
    const searchRes = await fetch(searchUrl);
    const searchData = await searchRes.json();
    const song = searchData?.result?.songs?.[0];
    if (!song?.id) return null;
    const lyricUrl = `/netease/api/song/lyric?os=pc&id=${song.id}&lv=-1&kv=-1&tv=-1`;
    const lyricRes = await fetch(lyricUrl);
    const lyricData = await lyricRes.json();
    return {
      lyric: lyricData?.lrc?.lyric ?? "",
      tlyric: lyricData?.tlyric?.lyric ?? "",
      yrc: "",
      source: "netease",
    };
  } catch {
    return null;
  }
}

/** 原始歌词 → 解析 + 翻译合并 + 逐字时间轴补全 */
export function buildLyricLines(
  info: OnlineLyric,
  duration: number,
): LyricLine[] | null {
  // 优先使用逐字 YRC（转为内联标记 LRC），否则使用普通 LRC
  const primary = info.yrc?.trim() ? yrcToLrcText(info.yrc) : info.lyric;
  if (!primary?.trim()) return null;
  let lines = parseLyrics(primary);
  if (info.tlyric?.trim()) {
    const tLines = parseLyrics(info.tlyric);
    for (const t of tLines) {
      const match = lines.find((l) => Math.abs(l.time - t.time) < 0.1);
      if (match && !match.translation) match.translation = t.text;
    }
  }
  const timed = applyKaraokeTiming(lines, duration);
  return timed.length ? timed : null;
}

/** 提取 LRC 行的时间戳键（`[mm:ss.xx]`），用于翻译交错配对 */
function lrcTimeKey(line: string): string | null {
  const m = /^\[(\d{1,2}):(\d{2}(?:\.\d+)?)\]/.exec(line);
  return m ? `${m[1]}:${m[2]}` : null;
}

/**
 * 生成可写回标签的完整 LRC 文本：主歌词（优先逐字版）+ 翻译按时间戳交错插入。
 * 交错插入保证以后播放时 parseLyrics 能把同时间戳的翻译行合并成 translation。
 */
export function buildSaveText(info: OnlineLyric): string {
  const primary = info.yrc?.trim() ? yrcToLrcText(info.yrc) : info.lyric;
  if (!primary?.trim()) return "";
  if (!info.tlyric?.trim()) return primary;
  const mainLines = primary.split("\n").filter((l) => l.trim().length > 0);
  const transByKey = new Map<string, string[]>();
  for (const line of info.tlyric.split("\n")) {
    const key = lrcTimeKey(line);
    if (key) {
      const arr = transByKey.get(key) ?? [];
      arr.push(line);
      transByKey.set(key, arr);
    }
  }
  const out: string[] = [];
  for (const line of mainLines) {
    out.push(line);
    const key = lrcTimeKey(line);
    if (key) {
      for (const t of transByKey.get(key) ?? []) out.push(t);
    }
  }
  return out.join("\n");
}

/** 获取曲目在线歌词（带会话缓存），失败/无歌词返回 null。force=true 时绕过缓存强制重新请求 */
export async function fetchOnlineLyric(
  track: Track,
  force = false,
): Promise<OnlineLyricResult | null> {
  if (!force) {
    const cached = lyricCache.get(track.key);
    if (cached) return cached;
  }
  const raw = await fetchOnlineRaw(track);
  if (!raw) return null;
  const lines = buildLyricLines(raw, track.duration);
  if (!lines?.length) return null;
  const result: OnlineLyricResult = {
    lines,
    source: raw.source,
    raw: buildSaveText(raw),
  };
  lyricCache.set(track.key, result);
  return result;
}
