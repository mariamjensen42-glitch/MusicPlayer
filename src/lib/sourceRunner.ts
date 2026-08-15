import { invoke } from "@tauri-apps/api/core";
import { createLxApi, parseScriptMeta } from "./lxApi";
import type { LxHttpResponse, LxRequestPayload, LxRequestResult, SourceScript } from "../types";

/**
 * 音源脚本运行时（移植自 Museek sourceRunner / lx-music 协议）：
 * - loadScript：执行脚本源码（new Function），等待 lx.send('inited')，注册请求 handler
 * - getMusicUrl：多音源并发竞速取播放链接（首个通过 URL 探针的胜出）
 * - getLyric：按启用顺序逐个尝试，首个返回歌词的胜出
 * 脚本只在 Tauri 环境加载（浏览器模式无 invoke 通道）。
 */

type LxHandler = (payload: unknown) => Promise<LxRequestResult>;

/** 每波并发取链的音源数 */
const MUSIC_URL_WAVE = 6;
/** 单个音源取链超时 */
const MUSIC_URL_ATTEMPT_MS = 5_000;
/** 脚本 init 超时 */
const INIT_TIMEOUT_MS = 10_000;

/** 取链结果：播放链接 + 实际音质（脚本可能降级返回） */
export interface MusicUrlResult {
  url: string;
  quality: string;
}

/** 简易 TTL 缓存：成功结果在有效期内复用；失败不缓存（允许重试） */
function createAsyncCache<T>(ttlMs: number, max = 60) {
  const map = new Map<string, { promise: Promise<T>; expires: number }>();
  return function cached(key: string, fn: () => Promise<T>): Promise<T> {
    const hit = map.get(key);
    if (hit && Date.now() < hit.expires) {
      map.delete(key);
      map.set(key, hit);
      return hit.promise;
    }
    const promise = fn().catch((err) => {
      if (map.get(key)?.promise === promise) map.delete(key);
      throw err;
    });
    map.set(key, { promise, expires: Date.now() + ttlMs });
    if (map.size > max) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined && oldest !== key) map.delete(oldest);
    }
    return promise;
  };
}

/** 播放链接短时缓存（CDN 链接会过期，TTL 取 4 分钟） */
const musicUrlCache = createAsyncCache<MusicUrlResult>(4 * 60_000, 80);

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} 超时（${ms}ms）`)), ms);
    p.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}

/* ── URL 探针：拒绝 HTML/JSON 错误页与过短的试听片段 ── */

const BITRATE_KBPS: Record<string, number> = { "128k": 128, "320k": 320, flac: 500, flac24bit: 900 };
const MIN_AUDIO_BYTES = 150 * 1024;

function parseSizeToBytes(s: string | null | undefined): number | null {
  if (!s) return null;
  const m = String(s).trim().match(/^([\d.]+)\s*([KMGT]?)i?B?$/i);
  if (!m) {
    const n = parseInt(String(s), 10);
    return isNaN(n) ? null : n;
  }
  const units: Record<string, number> = { "": 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 };
  return Math.round(parseFloat(m[1]) * (units[m[2].toUpperCase()] ?? 1));
}

function intervalToSeconds(interval: string): number {
  const parts = interval.split(":").map((p) => parseInt(p, 10));
  if (!parts.length || parts.some((n) => isNaN(n))) return 0;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}

function isRejectableContentType(ct: string | null): boolean {
  if (!ct) return false;
  const c = ct.toLowerCase();
  if (c.includes("audio/") || c.includes("mpegurl") || c.includes("octet-stream")) return false;
  return /json|html|javascript|\bxml\b|text\/plain/.test(c);
}

/** HEAD + Range 小探针：确认 URL 指向真实音频（而非错误页/试听片段） */
async function probeUrl(url: string, info: Record<string, unknown>, quality: string): Promise<boolean> {
  // HEAD 优先
  try {
    const head = await invoke<LxHttpResponse>("lx_http", { url, method: "HEAD", timeoutMs: 5_000 });
    if (head.status >= 200 && head.status < 400) {
      if (isRejectableContentType(head.headers["content-type"] ?? null)) return false;
      const len = parseInt(head.headers["content-length"] ?? "", 10);
      if (isFinite(len) && len > 0) return len >= expectedMinBytes(info, quality, len);
      return true;
    }
  } catch { /* 落到 Range 探针 */ }
  // Range 小请求：Content-Range 可给出总长度
  try {
    const ranged = await invoke<LxHttpResponse>("lx_http", {
      url,
      method: "GET",
      headers: { Range: "bytes=0-63" },
      timeoutMs: 5_000,
    });
    if (ranged.status >= 200 && ranged.status < 400) {
      if (isRejectableContentType(ranged.headers["content-type"] ?? null)) return false;
      const cr = ranged.headers["content-range"] ?? "";
      const total = parseInt(cr.split("/")[1] ?? "", 10);
      if (isFinite(total) && total > 0) return total >= expectedMinBytes(info, quality, total);
      const len = parseInt(ranged.headers["content-length"] ?? "", 10);
      if (isFinite(len) && len > 0 && len <= 512) return true; // 小响应只能看类型，已排除非音频
    }
  } catch { /* 探针失败不阻断（fail-open） */ }
  return true;
}

/** 期望的最小字节数：已知音质大小 > 按时长 × 码率估算 > 兜底 150KB */
function expectedMinBytes(info: Record<string, unknown>, quality: string, actualLen: number): number {
  const qualitys = info._types as Record<string, { size: string | null }> | undefined;
  const known = parseSizeToBytes(qualitys?.[quality]?.size);
  if (known && known > 0) return known * 0.5;
  const secs = intervalToSeconds(String(info.interval ?? ""));
  if (secs > 0) return BITRATE_KBPS[quality] * 125 * secs * 0.5;
  return Math.min(MIN_AUDIO_BYTES, actualLen); // 无时长信息时退化为仅排除明显错误页
}

/**
 * 归一化音源脚本的 musicUrl 返回值（lx-music 协议）：
 * - 字符串 = 按请求音质原样返回 → quality 即请求值
 * - { url, quality } = 实际音质与请求不同（脚本降级/升级）→ 取对象标注的音质
 * - 数组 = 多个候选，取首个合法的（同一音源的多种返回格式）
 */
function normalizeMusicUrlResult(result: LxRequestResult, requested: string): MusicUrlResult | null {
  const pick = (item: unknown): MusicUrlResult | null => {
    if (typeof item === "string" && item.startsWith("http")) return { url: item, quality: requested };
    if (item && typeof item === "object") {
      const o = item as { url?: unknown; quality?: unknown };
      if (typeof o.url === "string" && o.url.startsWith("http")) {
        return { url: o.url, quality: typeof o.quality === "string" && o.quality ? o.quality : requested };
      }
    }
    return null;
  };
  if (Array.isArray(result)) {
    for (const item of result) {
      const res = pick(item);
      if (res) return res;
    }
    return null;
  }
  return pick(result);
}

/* ── 运行时 ── */

export class SourceRunner {
  private scripts: SourceScript[] = [];
  private handlers = new Map<string, LxHandler>();

  setScripts(scripts: SourceScript[]): void {
    this.scripts = scripts;
  }

  getScripts(): SourceScript[] {
    return this.scripts;
  }

  /** 加载并初始化脚本，返回脚本声明的平台能力；init 失败抛出原因 */
  async loadScript(script: SourceScript): Promise<Record<string, unknown> | undefined> {
    this.handlers.delete(script.id);
    const meta = parseScriptMeta(script.rawScript);

    let initedResolved = false;
    let capturedHandler: LxHandler | null = null;
    let capturedSources: Record<string, unknown> | undefined;
    let resolveInited: () => void = () => {};
    const initedPromise = new Promise<void>((resolve) => {
      resolveInited = () => { initedResolved = true; resolve(); };
    });

    const lx = createLxApi({
      scriptInfo: { ...meta, rawScript: script.rawScript },
      onRequestRegister: (handler) => { capturedHandler = handler as LxHandler; },
      onInited: (data) => {
        if (data && typeof data === "object" && "sources" in data) {
          capturedSources = data.sources as Record<string, unknown>;
        }
        resolveInited();
      },
      onUpdateAlert: () => {},
    });

    // 脚本通过全局 lx 访问运行时 API（与 lx-music 一致）
    (globalThis as unknown as Record<string, unknown>).lx = lx;

    // 脚本 async init 内的 throw 会成为 unhandledrejection——捕获以显示真实原因
    let asyncInitError: Error | null = null;
    const onUnhandled = (ev: PromiseRejectionEvent) => {
      const reason = ev.reason;
      asyncInitError = reason instanceof Error ? reason : new Error(String(reason ?? "init failed"));
      ev.preventDefault?.();
    };
    if (typeof window !== "undefined") window.addEventListener("unhandledrejection", onUnhandled);

    try {
      // eslint-disable-next-line no-new-func
      const fn = new Function(script.rawScript);
      fn();
    } catch (err) {
      if (typeof window !== "undefined") window.removeEventListener("unhandledrejection", onUnhandled);
      throw new Error(`脚本执行失败：${(err as Error).message}`);
    }

    const timeout = new Promise<void>((_, reject) => {
      setTimeout(() => {
        if (!initedResolved) {
          reject(new Error(asyncInitError?.message || "脚本未在 10s 内调用 lx.send('inited')（初始化接口可能被限流）"));
        }
      }, INIT_TIMEOUT_MS);
    });

    try {
      await Promise.race([initedPromise, timeout]);
    } catch (err) {
      if (typeof window !== "undefined") window.removeEventListener("unhandledrejection", onUnhandled);
      if (asyncInitError) throw asyncInitError;
      throw err;
    }
    if (typeof window !== "undefined") window.removeEventListener("unhandledrejection", onUnhandled);

    if (!capturedHandler) throw new Error("脚本未注册请求处理（缺少 lx.on('request')）");
    this.handlers.set(script.id, capturedHandler);
    return capturedSources;
  }

  unloadScript(id: string): void {
    this.handlers.delete(id);
  }

  isLoaded(id: string): boolean {
    return this.handlers.has(id);
  }

  isReady(): boolean {
    return this.handlers.size > 0;
  }

  /** 已启用且加载成功的音源（按列表顺序） */
  private getOrderedIds(): string[] {
    return this.scripts
      .filter((s) => s.enabled && this.handlers.has(s.id))
      .map((s) => s.id);
  }

  private buildRequest(action: LxRequestPayload["action"], payload: LxRequestPayload) {
    return {
      source: payload.source,
      action,
      info: {
        type: payload.type ?? "128k",
        musicInfo: payload.info,
      },
    };
  }

  /** 竞速一波音源：首个返回"通过探针的 http URL"的音源胜出 */
  private raceMusicUrlWave(ids: string[], payload: LxRequestPayload, quality: string): Promise<MusicUrlResult> {
    const request = this.buildRequest("musicUrl", payload);
    return new Promise((resolve, reject) => {
      let settled = false;
      let remaining = ids.length;
      if (remaining === 0) { reject(new Error("没有可用的音源")); return; }

      const done = (ok: boolean, res?: MusicUrlResult) => {
        if (settled) return;
        if (ok) { settled = true; resolve(res!); return; }
        remaining -= 1;
        if (remaining === 0) { settled = true; reject(new Error("所有音源均无法获取播放链接")); }
      };

      for (const id of ids) {
        const handler = this.handlers.get(id);
        if (!handler) { done(false); continue; }
        void (async () => {
          try {
            const result = await withTimeout(
              handler(request) as Promise<LxRequestResult>,
              MUSIC_URL_ATTEMPT_MS,
              `musicUrl:${id}`,
            );
            const res = normalizeMusicUrlResult(result, quality);
            if (!res) { done(false); return; }
            // 探针按"实际返回的音质"校验：脚本降级（如 flac 请求 → 128k）时不误拒
            if (await probeUrl(res.url, payload.info, res.quality)) done(true, res);
            else done(false);
          } catch {
            done(false);
          }
        })();
      }
    });
  }

  /** 获取播放链接：按波竞速所有已启用音源，首个通过探针的 URL 胜出（短时缓存） */
  async getMusicUrl(payload: LxRequestPayload): Promise<MusicUrlResult> {
    const ids = this.getOrderedIds();
    if (ids.length === 0) throw new Error("没有已启用的音源");
    const quality = payload.type ?? "128k";
    const key = `${payload.source}:${String(payload.info.songmid)}:${quality}`;

    return musicUrlCache(key, async () => {
      let lastErr: unknown;
      for (let i = 0; i < ids.length; i += MUSIC_URL_WAVE) {
        const wave = ids.slice(i, i + MUSIC_URL_WAVE);
        try {
          return await this.raceMusicUrlWave(wave, payload, quality);
        } catch (err) {
          lastErr = err;
        }
      }
      throw lastErr instanceof Error ? lastErr : new Error("所有音源均无法获取播放链接");
    });
  }

  /** 获取歌词：按启用顺序逐个尝试，首个返回含 lyric 的胜出 */
  async getLyric(payload: LxRequestPayload): Promise<{ lyric: string; tlyric?: string; sourceId: string } | null> {
    const request = this.buildRequest("lyric", payload);
    for (const id of this.getOrderedIds()) {
      const handler = this.handlers.get(id);
      if (!handler) continue;
      try {
        const result = await withTimeout(
          handler(request) as Promise<LxRequestResult>,
          MUSIC_URL_ATTEMPT_MS,
          `lyric:${id}`,
        );
        if (result && typeof result === "object" && typeof (result as { lyric?: unknown }).lyric === "string") {
          const lyric = (result as { lyric: string; tlyric?: unknown }).lyric;
          if (lyric.trim()) {
            return {
              lyric,
              tlyric: typeof (result as { tlyric?: unknown }).tlyric === "string"
                ? (result as { tlyric: string }).tlyric
                : undefined,
              sourceId: id,
            };
          }
        }
      } catch {
        // 尝试下一个音源
      }
    }
    return null;
  }
}

export const sourceRunner = new SourceRunner();
