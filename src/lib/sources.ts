import { invoke } from "@tauri-apps/api/core";
import { parseScriptMeta } from "./lxApi";
import { sourceRunner } from "./sourceRunner";
import { formatTime } from "./utils";
import type { LxHttpResponse, OnlineTrack, SourceScript } from "../types";

/**
 * 音源脚本的持久化与在线取链入口。
 * 脚本存储于 Rust app_data_dir/sources.json（load_sources / save_sources），
 * 脚本的 HTTP 请求经 Rust lx_http 转发（绕过浏览器跨域限制）。
 */

function generateId(): string {
  return `source_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
}

/** 读取已持久化的音源脚本 */
export async function loadSources(): Promise<SourceScript[]> {
  try {
    const scripts = await invoke<SourceScript[]>("load_sources");
    return Array.isArray(scripts) ? scripts : [];
  } catch {
    return [];
  }
}

/** 持久化音源脚本列表（异步落盘，失败静默——下次导入会再写） */
export function persistSources(scripts: SourceScript[]): void {
  void invoke("save_sources", { scripts }).catch(() => {});
}

/** 从 URL 下载脚本源码（经 Rust 转发）；非脚本内容（HTML 错误页等）报错 */
export async function fetchScriptText(url: string): Promise<string> {
  const res = await invoke<LxHttpResponse>("lx_http", { url, method: "GET", timeoutMs: 15_000 });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`下载失败：HTTP ${res.status}`);
  }
  const text = res.body;
  if (!text.trim() || /^\s*</.test(text)) {
    throw new Error("该地址返回的不是音源脚本（可能是错误页）");
  }
  return text;
}

/**
 * 导入音源脚本：解析元信息并加载验证（init 失败则拒绝导入）。
 * 相同 URL 或源码重复导入时复用原 id（原地更新），并置于列表首位。
 */
export async function importScript(
  rawScript: string,
  url: string | undefined,
  existing: SourceScript[],
): Promise<SourceScript> {
  const meta = parseScriptMeta(rawScript);
  const dup = existing.find((s) => (url && s.url === url) || s.rawScript === rawScript);
  const script: SourceScript = {
    id: dup?.id ?? generateId(),
    ...meta,
    rawScript,
    enabled: dup?.enabled ?? true,
    url,
  };
  // 加载验证：脚本必须在 10s 内完成 init 并注册请求处理，否则视为无效
  const sources = await sourceRunner.loadScript(script);
  if (sources) script.sources = sources as SourceScript["sources"];
  return script;
}

/** 把在线搜索结果转成音源脚本期望的 musicInfo 扁平结构（lx-music 协议字段） */
export function toLxMusicInfo(t: OnlineTrack): Record<string, unknown> {
  return {
    name: t.name,
    singer: t.artist,
    source: t.source,
    songmid: t.mid ?? (t.songId > 0 ? String(t.songId) : ""),
    albumId: t.albumId ?? "",
    albumName: t.album,
    interval: formatTime(t.duration),
    img: t.picUrl,
    hash: t.hash,
    strMediaMid: t.strMediaMid ?? "",
    copyrightId: t.copyrightId ?? "",
    types: [],
    _types: {},
  };
}

/**
 * 在线曲目取播放链接：
 * 1. 音源脚本优先——请求无损音质（flac），脚本不可用时自动降级并在返回中标注实际音质；
 *    所有已启用音源并发竞速，首个通过 URL 探针的胜出；
 * 2. 网易云内置公开接口兜底（无脚本或脚本全部失败时，固定 128k）。
 */
export async function resolveOnlineUrl(t: OnlineTrack): Promise<{ url: string; quality: string }> {
  const info = toLxMusicInfo(t);
  if (sourceRunner.isReady()) {
    try {
      return await sourceRunner.getMusicUrl({
        source: t.source,
        action: "musicUrl",
        info,
        type: "flac",
      });
    } catch {
      // 落入内置兜底
    }
  }
  if (t.source === "wy") {
    const url = await invoke<string>("resolve_play_url", { songId: t.songId });
    return { url, quality: "128k" };
  }
  throw new Error("没有可用音源：请先在设置中导入并启用音源脚本");
}

/** 音源脚本歌词：按启用顺序尝试，返回首个有歌词的（含来源脚本 id） */
export async function resolveOnlineLyric(
  t: OnlineTrack,
): Promise<{ lyric: string; tlyric?: string; sourceId: string } | null> {
  if (!sourceRunner.isReady()) return null;
  const info = toLxMusicInfo(t);
  const result = await sourceRunner.getLyric({
    source: t.source,
    action: "lyric",
    info,
    type: "128k",
  });
  return result ? { ...result, sourceId: result.sourceId } : null;
}
