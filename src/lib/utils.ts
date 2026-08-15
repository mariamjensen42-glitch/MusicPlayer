import { convertFileSrc } from "@tauri-apps/api/core";
import type { LyricLine, LyricWord, OnlineTrack, PlayHistoryEntry, Playlist, PlayMode, RustAudioTrack, Track } from "../types";

/* ── 基础格式化 ── */

export function formatTime(sec: number): string {
  if (!isFinite(sec) || sec < 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function hashHue(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 360;
  return h;
}

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/* ── 歌词解析 ── */

/** 逐字时间标记：`<偏移ms,持续ms>`（网易云增强 LRC）或 `(偏移ms,持续ms)`（酷狗 krc 转 LRC），第三个参数忽略 */
const WORD_TIME_RX = /<(-?\d+),(-?\d+)(?:,-?\d+)?>|\((-?\d+),(-?\d+)(?:,-?\d+)?\)/g;

/** 网易云 LRC 头部元数据行（作词/作曲等），不是歌词正文 */
const METADATA_RX = /^(作词|作曲|编曲|制作人|录音|混音|母带|监制|和声|原唱|翻唱|演唱|词|曲|弦乐|弦编|吉他|贝斯|鼓|键盘|钢琴|OP|SP)\s*[:：]/;

/** 从带逐字标记的行体中提取单词列表（相对行时间换算为绝对时间） */
export function parseWordTimedBody(body: string, lineTime: number): { text: string; words: LyricWord[] } | null {
  const matches = [...body.matchAll(WORD_TIME_RX)];
  if (matches.length === 0) return null;

  const words: LyricWord[] = [];
  let text = "";
  let segmentStart = 0;
  let pending: { time: number; duration: number } | null = null;

  for (const match of matches) {
    const segment = body.slice(segmentStart, match.index);
    text += segment;
    if (pending && segment) words.push({ ...pending, text: segment });

    const offset = Number(match[1] ?? match[3]);
    const duration = Number(match[2] ?? match[4]);
    if (Number.isFinite(offset) && Number.isFinite(duration)) {
      pending = {
        time: lineTime + offset / 1000,
        duration: Math.max(0.001, duration / 1000),
      };
    } else {
      pending = null;
    }
    segmentStart = (match.index ?? 0) + match[0].length;
  }

  const tail = body.slice(segmentStart);
  text += tail;
  if (pending && tail) words.push({ ...pending, text: tail });

  // 单词拼接必须还原完整文本，否则视为无效标记（退回纯文本行）
  const normalize = (s: string) => s.replace(/\s+/g, " ").trim();
  if (
    words.length === 0 ||
    normalize(text) !== normalize(words.map((w) => w.text).join(""))
  ) {
    return null;
  }
  return { text, words };
}

export function parseLyrics(text: string): LyricLine[] {
  const lineRe = /\[(\d+):(\d+(?:\.\d+)?)\](.*)/;

  const lines = text
    .split("\n")
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return null;

      // 跳过 ID 标签 [ti:], [ar:], [al:], [by:], [offset:] 等
      if (/^\[[a-z]+:/.test(trimmed)) return null;

      const m = trimmed.match(lineRe);
      if (!m) {
        // 无时间戳的纯文本行
        return { time: -1, text: trimmed };
      }

      const lineTime = parseInt(m[1]) * 60 + parseFloat(m[2]);
      const body = m[3].trim();
      // 跳过网易云元数据行（作词/作曲等）
      if (!body || METADATA_RX.test(body) || body.includes("纯音乐")) return null;

      const timed = parseWordTimedBody(body, lineTime);
      const parsedLine: LyricLine = { time: lineTime, text: (timed?.text ?? body).trim() };
      if (timed?.words.length) parsedLine.words = timed.words;
      return parsedLine;
    })
    .filter((l): l is LyricLine => l !== null);

  // 合并同时间戳的翻译行
  return mergeTranslations(lines);
}

/** 合并同时间戳的翻译行：确保外语原文为主行、中文为翻译 */
function mergeTranslations(lines: LyricLine[]): LyricLine[] {
  const result: LyricLine[] = [];
  for (let i = 0; i < lines.length; i++) {
    const curr = lines[i];
    const next = lines[i + 1];
    if (next && Math.abs(curr.time - next.time) < 0.05) {
      const currIsCN = isChinese(curr.text);
      const nextIsCN = isChinese(next.text);
      if (currIsCN && !nextIsCN) {
        // 中文在前、外文在后 → 交换，外文做主行
        result.push({ ...next, translation: curr.text });
      } else {
        result.push({ ...curr, translation: next.text });
      }
      i++;
    } else {
      result.push(curr);
    }
  }
  return result;
}

function isChinese(text: string): boolean {
  const cjk = text.match(/[\u4e00-\u9fff]/g);
  if (!cjk) return false;
  const total = text.replace(/\s/g, "").length;
  return total > 0 && cjk.length / total > 0.4;
}

/* ── 音频文件识别与转换 ── */

const AUDIO_EXT = [
  ".mp3", ".wav", ".flac", ".ogg", ".oga", ".m4a", ".m4b", ".aac",
  ".alac", ".opus", ".wma", ".aiff", ".aif", ".ape", ".wv", ".dsf",
  ".dff", ".caf", ".ac3", ".tta", ".mpc", ".spx",
];

export function isAudioFile(f: File): boolean {
  if (f.type.startsWith("audio/")) return true;
  const lower = f.name.toLowerCase();
  return AUDIO_EXT.some((ext) => lower.endsWith(ext));
}

export function fileToTrack(file: File, relPath?: string): Track {
  return {
    id: crypto.randomUUID(),
    name: file.name.replace(/\.[^.]+$/, ""),
    url: URL.createObjectURL(file),
    duration: 0,
    size: file.size,
    relPath,
    key: file.name + "|" + file.size,
  };
}

/** 将 Rust 后端返回的 AudioTrack 转为前端 Track */
export function rustToTrack(t: RustAudioTrack): Track {
  return {
    id: crypto.randomUUID(),
    name: t.artist ? `${t.artist} - ${t.name}` : t.name,
    url: convertFileSrc(t.path),
    duration: t.duration,
    size: t.size,
    relPath: t.path,
    key: t.path,
    cover: t.cover ?? undefined,
    artist: t.artist ?? undefined,
    album: t.album ?? undefined,
    lyrics: t.lyrics ?? undefined,
  };
}

/**
 * 将在线搜索结果转为前端 Track。`url` 为播放链接（先经取链解析，
 * 未解析时为空串，播放前必须填充）。key 见 onlineKey（网易云 songId /
 * 酷狗 hash / QQ音乐 mid）。
 */
export function onlineToTrack(t: OnlineTrack, url = ""): Track {
  return {
    id: onlineKey(t),
    name: t.artist ? `${t.artist} - ${t.name}` : t.name,
    url,
    duration: t.duration,
    size: 0,
    key: onlineKey(t),
    cover: t.picUrl ?? undefined,
    artist: t.artist || undefined,
    album: t.album || undefined,
    online: true,
  };
}

/** 从在线搜索结果生成在线曲目的唯一 key（与 onlineToTrack 保持一致） */
export function onlineKey(t: OnlineTrack): string {
  if (t.mid) return `online:${t.source}:${t.mid}`;
  if (t.songId > 0) return `online:${t.songId}`;
  return `online:${t.source}:${t.hash ?? "unknown"}`;
}

/**
 * 从扫描结果中过滤已在曲库中的曲目（跨来源判重）：
 * - 磁盘路径（key === path）直接判重
 * - 浏览器拖入的曲目没有磁盘路径（key 为「文件名|大小」），
 *   用「文件名|大小」匹配，避免同一物理文件两种来源重复入库
 */
export function filterNewRustTracks(raw: RustAudioTrack[], existing: Track[]): RustAudioTrack[] {
  const existingPaths = new Set(existing.map((t) => t.key));
  const browserIds = new Set(existing.filter((t) => !t.relPath).map((t) => t.key));
  return raw.filter((r) => {
    if (existingPaths.has(r.path)) return false;
    if (r.size > 0) {
      const fileName = r.path.split(/[/\\]/).pop()?.replace(/\.[^.]+$/, "") ?? "";
      if (browserIds.has(`${fileName}|${r.size}`)) return false;
    }
    return true;
  });
}

/** 从完整路径中提取最后一级目录名，用于通知中显示 */
export function shortName(path: string | null): string {
  if (!path) return "文件夹";
  const parts = path.split(/[/\\]/).filter(Boolean);
  return parts[parts.length - 1] || path;
}

/* ── 播放列表持久化 ── */

const LS_KEY = "music_player_playlists";

export function loadPlaylists(): Playlist[] {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) return JSON.parse(raw);
  } catch { /* ignore */ }
  return [];
}

export function savePlaylists(pls: Playlist[]) {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(pls));
  } catch { /* ignore */ }
}

/* ── 音量持久化 ── */

const VOLUME_KEY = "music_player_volume";

export function loadVolume(): number {
  try {
    const raw = localStorage.getItem(VOLUME_KEY);
    if (raw !== null) {
      const v = Number(raw);
      if (isFinite(v) && v >= 0 && v <= 1) return v;
    }
  } catch { /* ignore */ }
  return 0.8;
}

export function saveVolume(v: number) {
  try { localStorage.setItem(VOLUME_KEY, String(v)); } catch { /* ignore */ }
}

/* ── 歌词字号持久化 ── */

const LYRIC_SIZE_KEY = "music_player_lyric_size";

export function loadLyricSize(): number {
  try {
    const raw = localStorage.getItem(LYRIC_SIZE_KEY);
    if (raw !== null) {
      const v = Number(raw);
      if (isFinite(v) && v >= 12 && v <= 32) return v;
    }
  } catch { /* ignore */ }
  return 20;
}

export function saveLyricSize(v: number) {
  try { localStorage.setItem(LYRIC_SIZE_KEY, String(v)); } catch { /* ignore */ }
}

/* ── 播放模式持久化 ── */

const MODE_KEY = "music_player_play_mode";

export function loadPlayMode(): PlayMode {
  try {
    const raw = localStorage.getItem(MODE_KEY);
    if (raw === "order" || raw === "loop" || raw === "random") return raw;
  } catch { /* ignore */ }
  return "order";
}

export function savePlayMode(m: PlayMode) {
  try { localStorage.setItem(MODE_KEY, m); } catch { /* ignore */ }
}

/* ── 淡入淡出/交叉淡化持久化（毫秒，0 = 关闭） ── */

const FADE_IN_KEY = "music_player_fade_in_ms";
const CROSSFADE_KEY = "music_player_crossfade_ms";
const FADE_RANGE: [number, number] = [0, 3000];

function loadMs(key: string, fallback: number): number {
  try {
    const raw = localStorage.getItem(key);
    if (raw !== null) {
      const v = Number(raw);
      if (isFinite(v) && v >= FADE_RANGE[0] && v <= FADE_RANGE[1]) return v;
    }
  } catch { /* ignore */ }
  return fallback;
}

export function loadFadeInMs(): number {
  return loadMs(FADE_IN_KEY, 1200);
}

export function saveFadeInMs(v: number) {
  try { localStorage.setItem(FADE_IN_KEY, String(v)); } catch { /* ignore */ }
}

export function loadCrossfadeMs(): number {
  return loadMs(CROSSFADE_KEY, 1200);
}

export function saveCrossfadeMs(v: number) {
  try { localStorage.setItem(CROSSFADE_KEY, String(v)); } catch { /* ignore */ }
}

/* ── 播放统计 ── */

const STATS_KEY = "music_player_stats";

export interface PlayStats {
  [trackKey: string]: { count: number; lastPlayed: number };
}

export function loadStats(): PlayStats {
  try {
    const raw = localStorage.getItem(STATS_KEY);
    if (raw) return JSON.parse(raw);
  } catch { /* ignore */ }
  return {};
}

export function saveStats(s: PlayStats) {
  try { localStorage.setItem(STATS_KEY, JSON.stringify(s)); } catch { /* ignore */ }
}

/* ── 队列持久化 ── */

const QUEUE_KEY = "music_player_queue_keys";

export function loadQueueKeys(): string[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    if (raw) return JSON.parse(raw);
  } catch { /* ignore */ }
  return [];
}

export function saveQueueKeys(keys: string[]) {
  try { localStorage.setItem(QUEUE_KEY, JSON.stringify(keys)); } catch { /* ignore */ }
}

/* ── 播放历史持久化 ── */

const HISTORY_KEY = "music_player_play_history";

export function loadPlayHistory(): PlayHistoryEntry[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch { /* ignore */ }
  return [];
}

export function savePlayHistory(h: PlayHistoryEntry[]) {
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(h)); } catch { /* ignore */ }
}

/* ── 重复检测辅助 ── */

/** 曲目去重标识：艺术家+标题，忽略大小写与多余空白（"未知艺术家"统一为空） */
export function dedupeIdentity(t: Pick<Track, "name" | "artist">): string {
  const norm = (s?: string) =>
    (s === undefined || s === "未知艺术家" ? "" : s).trim().toLowerCase().replace(/\s+/g, " ");
  return `${norm(t.artist)}|${norm(t.name)}`;
}
