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

import type { LyricLine } from "./types";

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
      return { time: lineTime, text: m[3].trim() };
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

import type { Track } from "./types";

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

import type { Playlist } from "./types";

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
