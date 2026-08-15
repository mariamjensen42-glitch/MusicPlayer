import { invoke } from "@tauri-apps/api/core";
import type { PlaylistDetail, PlaylistSummary, PlaylistTag } from "../types";

/**
 * 在线歌单数据源（按平台分发）。歌单浏览不依赖音源脚本；
 * 歌单内曲目取链仍走音源脚本（OnlineTrack）。
 */

/** 支持歌单浏览的平台（固定显示顺序；新增平台只需在此追加 + 补命令分发） */
export const PLAYLIST_PLATFORMS: { id: string; name: string }[] = [
  { id: "wy", name: "网易云" },
  { id: "kw", name: "酷我" },
  { id: "kg", name: "酷狗" },
  { id: "tx", name: "QQ音乐" },
  { id: "mg", name: "咪咕" },
];

/** 热门歌单（分页 + 可选分类 id） */
export function fetchHotPlaylists(
  source: string,
  page: number,
  tagId: string | null,
): Promise<PlaylistSummary[]> {
  switch (source) {
    case "kg":
      return invoke("kg_hot_playlists", { page, tagId });
    case "wy":
      return invoke("wy_hot_playlists", { page, tagId });
    case "kw":
      return invoke("kw_hot_playlists", { page, tagId });
    case "tx":
      return invoke("tx_hot_playlists", { page, tagId });
    case "mg":
      return invoke("mg_hot_playlists", { page, tagId });
    default:
      return Promise.resolve([]);
  }
}

/** 歌单分类标签 */
export function fetchPlaylistTags(source: string): Promise<PlaylistTag[]> {
  switch (source) {
    case "kg":
      return invoke("kg_playlist_tags");
    case "wy":
      return invoke("wy_playlist_tags");
    case "kw":
      return invoke("kw_playlist_tags");
    case "tx":
      return invoke("tx_playlist_tags");
    case "mg":
      return invoke("mg_playlist_tags");
    default:
      return Promise.resolve([]);
  }
}

/** 歌单详情（信息 + 曲目列表） */
export function fetchPlaylistDetail(source: string, id: string): Promise<PlaylistDetail> {
  switch (source) {
    case "kg":
      return invoke("kg_playlist_detail", { specialId: id });
    case "wy":
      return invoke("wy_playlist_detail", { id });
    case "kw":
      return invoke("kw_playlist_detail", { id });
    case "tx":
      return invoke("tx_playlist_detail", { id });
    case "mg":
      return invoke("mg_playlist_detail", { id });
    default:
      return Promise.resolve({ info: { name: "", img: null }, list: [] });
  }
}
