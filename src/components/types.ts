export interface Track {
  id: string;
  name: string;
  url: string;
  duration: number;
  size: number;
  relPath?: string;
  key: string;
  cover?: string;
  artist?: string;
  album?: string;
  lyrics?: string;
}

export interface Playlist {
  id: string;
  name: string;
  trackKeys: string[];
  createdAt: number;
}

export interface RustAudioTrack {
  name: string;
  path: string;
  duration: number;
  cover: string | null;
  artist: string | null;
  album: string | null;
  lyrics: string | null;
}

export type PlayMode = "order" | "loop" | "random";

export interface LyricLine {
  time: number;   // 行级时间戳，-1 表示无时间标签
  text: string;   // 纯文本
  translation?: string; // 同时间戳的翻译行
}

export interface ArtistGroup {
  name: string;
  cover?: string;
  count: number;
}

/* ── 文件监控与自动入库 ── */

/** 监控文件夹配置（与 Rust WatchFolder 对应） */
export interface WatchFolder {
  path: string;
  enabled: boolean;
}

/** 单个文件入库失败信息 */
export interface IngestError {
  path: string;
  message: string;
}

/** Rust 推送的入库结果事件载荷 */
export interface WatchIngestEvent {
  /** 成功入库的曲目（与 RustAudioTrack 结构一致） */
  tracks: RustAudioTrack[];
  /** 入库失败的文件列表 */
  errors: IngestError[];
  /** 触发入库的文件夹路径（初始全量扫描时有值） */
  folder: string | null;
  /** 是否为初始全量扫描（添加监控文件夹时） */
  initial: boolean;
}

/* ── AI 描述生成 ── */

export interface GenerateDescRequest {
  entity_type: "artist" | "album";
  name: string;
  artist?: string;
  tracks: string[];
}

export interface GenerateDescResult {
  content: string;
}
