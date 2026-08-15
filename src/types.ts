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
  /** 在线曲目（来源网络，播放走 player_play_url；不写播放历史/统计） */
  online?: boolean;
}

/** 在线搜索到的歌曲（与 Rust OnlineTrack 对应） */
export interface OnlineTrack {
  /** 平台标识（lx-music 约定）："wy" 网易云 | "kg" 酷狗 | "kw" 酷我 | "tx" QQ音乐 | "mg" 咪咕 */
  source: string;
  /** 网易云/咪咕歌曲数字 id（酷狗为 0 用 hash；QQ音乐为 0 用 mid） */
  songId: number;
  /** 酷狗 FileHash（音源脚本取链用） */
  hash?: string;
  /** 专辑 id（音源脚本取链用） */
  albumId?: string;
  /** QQ音乐 songmid（字母数字串，脚本取链用） */
  mid?: string;
  /** QQ音乐 file.media_mid（脚本取链用） */
  strMediaMid?: string;
  /** 咪咕 copyrightId（脚本取链用） */
  copyrightId?: string;
  name: string;
  artist: string;
  album: string;
  /** 秒 */
  duration: number;
  picUrl: string | null;
  /** 平台接口给出的可用音质档位（从高到低：flac24bit > flac > 320k > 128k），列表行展示最高档 */
  qualitys?: string[];
}

/* ── 音源脚本（LX Music 协议） ── */

/** 音源脚本声明的平台能力（脚本内 `lx.send('inited', { sources })` 声明） */
export interface SourceInfo {
  type: "music";
  actions: Array<"musicUrl" | "lyric" | "pic">;
  qualitys: string[];
}

/** 音源脚本（与 Rust SourceScript 对应，持久化于 sources.json） */
export interface SourceScript {
  id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  /** 脚本 JS 源码（JSDoc 头部含 @name/@version/@author 元信息） */
  rawScript: string;
  enabled: boolean;
  /** 脚本来源 URL（重新导入/更新用） */
  url?: string;
  /** 脚本声明的平台能力 */
  sources?: Record<string, SourceInfo>;
}

/** 发送给音源脚本的请求载荷（lx.on('request') 的入参） */
export interface LxRequestPayload {
  source: string;
  action: "musicUrl" | "lyric" | "pic";
  info: Record<string, unknown>;
  type?: string;
}

/** 音源脚本请求的返回值：播放 URL 字符串，或 { lyric, tlyric, ... } 歌词对象 */
export type LxRequestResult = string | { lyric?: string; tlyric?: string; [key: string]: unknown };

/** Rust lx_http 转发命令的响应 */
export interface LxHttpResponse {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: string;
}

/* ── 在线歌单 ── */

/** 歌单摘要（与 Rust PlaylistSummary 对应） */
export interface PlaylistSummary {
  id: string;
  name: string;
  img: string | null;
  /** 播放量展示串（如 "1.2万"） */
  playCount?: string;
  author?: string;
  /** 平台标识（lx-music 约定："kg" 酷狗等） */
  source: string;
}

/** 歌单分类标签（与 Rust PlaylistTag 对应） */
export interface PlaylistTag {
  id: string;
  name: string;
}

/** 歌单详情信息（与 Rust PlaylistDetailInfo 对应） */
export interface PlaylistDetailInfo {
  name: string;
  img: string | null;
  author?: string;
}

/** 歌单详情：信息 + 曲目列表（曲目取链走音源脚本） */
export interface PlaylistDetail {
  info: PlaylistDetailInfo;
  list: OnlineTrack[];
}

export interface Playlist {
  id: string;
  name: string;
  trackKeys: string[];
  createdAt: number;
}

/** 播放历史条目：记录曲目 key 与播放时间（名称/艺术家从 tracks 解析） */
export interface PlayHistoryEntry {
  key: string;
  playedAt: number;
}

export interface RustAudioTrack {
  name: string;
  path: string;
  duration: number;
  size: number;
  cover: string | null;
  artist: string | null;
  album: string | null;
  lyrics: string | null;
}

export type PlayMode = "order" | "loop" | "random";

/** Rust 后端(rodio)推送的播放进度事件 */
export interface PlayerProgressEvent {
  position: number;
  duration: number;
  playing: boolean;
}

/** Rust 持久化的上次播放位置(启动时恢复) */
export interface ResumeState {
  path: string;
  position: number;
  playing: boolean;
  updatedAt: number;
}

/** 逐字歌词：卡拉OK高亮的单词级时间轴（相对歌曲起点，秒） */
export interface LyricWord {
  text: string;
  time: number;
  duration: number;
}

export interface LyricLine {
  time: number;   // 行级时间戳，-1 表示无时间标签
  text: string;   // 纯文本
  translation?: string; // 同时间戳的翻译行
  words?: LyricWord[]; // 逐字时间轴（来自增强歌词或按行时长估算）
}

/** 在线歌词原始文本（与 Rust OnlineLyric 对应） */
export interface OnlineLyric {
  lyric: string;
  tlyric: string;
  yrc: string;
  /** 来源："netease"（网易云）| "kugou"（酷狗） */
  source: string;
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

/* ── 标签编辑 ── */

/** 标签字段(与 Rust TagFields 对应,None 表示未设置) */
export interface TagFields {
  title: string | null;
  artist: string | null;
  album: string | null;
  albumArtist: string | null;
  genre: string | null;
  year: number | null;
  track: number | null;
  lyrics: string | null;
}

/** 读取单个文件的完整标签结果 */
export interface ReadTagResult {
  title: string | null;
  artist: string | null;
  album: string | null;
  albumArtist: string | null;
  genre: string | null;
  year: number | null;
  track: number | null;
  lyrics: string | null;
  cover: string | null;
  /** 文件格式,如 "Mpeg" / "Flac" / "Mp4" / "Ogg" */
  fileType: string;
}

/**
 * 标签编辑请求。语义:
 * - 文本字段 undefined = 不修改,空串 = 清空,非空 = 写入
 * - coverPath = 用该图片文件替换封面;removeCover = 移除封面
 */
export interface TagEditRequest {
  title?: string;
  artist?: string;
  album?: string;
  albumArtist?: string;
  genre?: string;
  year?: string;
  track?: string;
  lyrics?: string;
  coverPath?: string | null;
  removeCover?: boolean;
  /** true 时以 ID3v2.3 写入(默认 ID3v2.4) */
  id3v23?: boolean;
}

/** 批量写入的单个文件结果 */
export interface TagWriteResult {
  path: string;
  ok: boolean;
  message: string | null;
}

/** 歌曲详细信息(标签 + 音频属性 + 文件信息) */
export interface TrackInfo {
  title: string | null;
  artist: string | null;
  album: string | null;
  albumArtist: string | null;
  genre: string | null;
  year: number | null;
  track: number | null;
  trackTotal: number | null;
  lyrics: string | null;
  cover: string | null;
  duration: number;
  overallBitrate: number | null;
  audioBitrate: number | null;
  sampleRate: number | null;
  bitDepth: number | null;
  channels: number | null;
  fileType: string;
  size: number;
  modified: number | null;
  path: string;
  tagTypes: string[];
}
