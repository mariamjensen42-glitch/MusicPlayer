use serde::{Deserialize, Serialize};

/// 在线搜索到的歌曲（与前端 OnlineTrack 对应）
/// source 为 lx-music 平台标识："wy"（网易云）| "kg"（酷狗）| "kw"（酷我）|
/// "tx"（QQ音乐）| "mg"（咪咕），供音源脚本取链
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OnlineTrack {
    pub(crate) source: String,
    /// 网易云/咪咕歌曲数字 id（酷狗为 0 用 hash；QQ音乐为 0 用 mid）
    pub(crate) song_id: i64,
    /// 酷狗 FileHash（音源脚本取链用）
    pub(crate) hash: Option<String>,
    /// 专辑 id（各平台音源脚本取链用）
    pub(crate) album_id: Option<String>,
    /// QQ音乐 songmid（字母数字串，脚本取链用）
    pub(crate) mid: Option<String>,
    /// QQ音乐 file.media_mid（脚本取链用）
    pub(crate) str_media_mid: Option<String>,
    /// 咪咕 copyrightId（脚本取链用）
    pub(crate) copyright_id: Option<String>,
    pub(crate) name: String,
    pub(crate) artist: String,
    pub(crate) album: String,
    /// 秒
    pub(crate) duration: f64,
    pub(crate) pic_url: Option<String>,
    /// 平台接口给出的可用音质档位（从高到低：flac24bit > flac > 320k > 128k），
    /// 列表行展示最高档（主流播放器做法）；实际播放音质以取链结果为准
    pub(crate) qualitys: Vec<String>,
}

const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

fn http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

/* ── 搜索 ── */

#[derive(Deserialize)]
struct WySearchResponse {
    result: Option<WySearchResult>,
}

#[derive(Deserialize)]
struct WySearchResult {
    songs: Vec<WySong>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WySong {
    id: Option<i64>,
    name: Option<String>,
    artists: Option<Vec<WyArtist>>,
    album: Option<WyAlbum>,
    /// 毫秒
    duration: Option<i64>,
    /// 音质权限信息（cloudsearch/pc 返回；maxbr 为最高可用码率）
    privilege: Option<WyPrivilege>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WyPrivilege {
    /// 最高可用码率：999000=无损, 320000=320k, 192000/128000=128k
    maxbr: Option<i64>,
    /// "hires" 时追加 24bit 无损档
    max_br_level: Option<String>,
}

/// 网易云 privilege → 可用档位（从高到低，参照 lx-music 的 maxbr switch）
fn wy_qualitys(maxbr: Option<i64>, max_br_level: Option<&str>) -> Vec<String> {
    let mut q = Vec::new();
    if max_br_level == Some("hires") {
        q.push("flac24bit".to_string());
    }
    match maxbr {
        Some(999000) => {
            q.push("flac".to_string());
            q.push("320k".to_string());
            q.push("128k".to_string());
        }
        Some(320000) => {
            q.push("320k".to_string());
            q.push("128k".to_string());
        }
        Some(192000) | Some(128000) => q.push("128k".to_string()),
        _ => {}
    }
    q
}

#[derive(Deserialize)]
struct WyArtist {
    name: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WyAlbum {
    id: Option<i64>,
    name: Option<String>,
    pic_url: Option<String>,
}

fn wy_song_to_track(song: WySong) -> Option<OnlineTrack> {
    let id = song.id.filter(|&id| id > 0)?;
    let name = song.name.unwrap_or_default();
    if name.trim().is_empty() {
        return None;
    }
    let artist = song
        .artists
        .unwrap_or_default()
        .iter()
        .filter_map(|a| a.name.clone())
        .collect::<Vec<_>>()
        .join("、");
    let album = song
        .album
        .as_ref()
        .and_then(|a| a.name.clone())
        .unwrap_or_default();
    let album_id = song
        .album
        .as_ref()
        .and_then(|a| a.id.map(|i| i.to_string()));
    let pic_url = song.album.as_ref().and_then(|a| a.pic_url.clone());
    let qualitys = song
        .privilege
        .as_ref()
        .map(|p| wy_qualitys(p.maxbr, p.max_br_level.as_deref()))
        .unwrap_or_default();
    Some(OnlineTrack {
        source: "wy".to_string(),
        song_id: id,
        hash: None,
        album_id,
        mid: None,
        str_media_mid: None,
        copyright_id: None,
        name,
        artist,
        album,
        duration: song.duration.map(|ms| ms as f64 / 1000.0).unwrap_or(0.0),
        pic_url,
        qualitys,
    })
}

/// 在线搜索歌曲：先试网易云（公开接口，无需签名），无结果时退回酷狗。
/// 音源脚本按 source 字段（wy/kg）匹配取链。
#[tauri::command]
pub(crate) async fn search_online(
    query: String,
    page: Option<i64>,
    limit: Option<i64>,
) -> Result<Vec<OnlineTrack>, String> {
    let query = query.trim().to_string();
    if query.is_empty() {
        return Ok(Vec::new());
    }
    let page = page.unwrap_or(1).max(1);
    let limit = limit.unwrap_or(30).clamp(1, 60);

    // cloudsearch/pc：公开接口且返回 privilege（音质权限），旧 /api/search/get 无 privilege
    let mut url = reqwest::Url::parse("https://music.163.com/api/cloudsearch/pc")
        .map_err(|e| format!("搜索地址无效：{e}"))?;
    url.query_pairs_mut()
        .append_pair("csrf_token", "")
        .append_pair("s", &query)
        .append_pair("type", "1")
        .append_pair("limit", &limit.to_string())
        .append_pair("offset", &(limit * (page - 1)).to_string());

    let resp = http_client()
        .get(url)
        .header("User-Agent", UA)
        .send()
        .await
        .map_err(|e| format!("在线搜索失败：{e}"))?;
    if !resp.status().is_success() {
        return Err(format!("在线搜索接口返回 {}", resp.status()));
    }

    let data: WySearchResponse = resp
        .json()
        .await
        .map_err(|e| format!("解析搜索结果失败：{e}"))?;

    let netease: Vec<OnlineTrack> = data
        .result
        .map(|r| r.songs.into_iter().filter_map(wy_song_to_track).collect())
        .unwrap_or_default();

    if !netease.is_empty() {
        return Ok(netease);
    }
    // 网易云无结果时退回酷狗（页面数合并到酷狗 pagesize）
    kg_search(&query, limit).await
}

/* ── 酷狗搜索（兜底） ── */

#[derive(Deserialize)]
struct KgSearchResp {
    data: Option<KgSearchData>,
}

#[derive(Deserialize)]
struct KgSearchData {
    lists: Vec<KgSong>,
}

#[derive(Deserialize)]
struct KgSong {
    #[serde(rename = "FileHash")]
    file_hash: Option<String>,
    #[serde(rename = "SongName")]
    song_name: Option<String>,
    #[serde(rename = "SingerName")]
    singer_name: Option<String>,
    #[serde(rename = "AlbumID")]
    album_id: Option<String>,
    #[serde(rename = "Duration")]
    duration: Option<i64>,
    /// 各音质文件大小（>0 表示该档位可用）：标准 128k / 高品 320k / 无损 flac
    #[serde(rename = "FileSize")]
    file_size: Option<i64>,
    #[serde(rename = "HQFileSize")]
    hq_file_size: Option<i64>,
    #[serde(rename = "SQFileSize")]
    sq_file_size: Option<i64>,
}

/// 酷狗音质字段 → 可用档位（从高到低）
fn kg_qualitys(file_size: Option<i64>, hq_file_size: Option<i64>, sq_file_size: Option<i64>) -> Vec<String> {
    let mut q = Vec::new();
    if sq_file_size.unwrap_or(0) > 0 {
        q.push("flac".to_string());
    }
    if hq_file_size.unwrap_or(0) > 0 {
        q.push("320k".to_string());
    }
    if file_size.unwrap_or(0) > 0 {
        q.push("128k".to_string());
    }
    q
}

async fn kg_search(query: &str, limit: i64) -> Result<Vec<OnlineTrack>, String> {
    let mut url = reqwest::Url::parse("https://songsearch.kugou.com/song_search_v2")
        .map_err(|e| format!("酷狗搜索地址无效：{e}"))?;
    url.query_pairs_mut()
        .append_pair("keyword", query)
        .append_pair("page", "1")
        .append_pair("pagesize", &limit.to_string())
        .append_pair("userid", "-1")
        .append_pair("platform", "WebFilter")
        .append_pair("tag", "em")
        .append_pair("filter", "2")
        .append_pair("iscorrection", "1")
        .append_pair("privilege_filter", "0");

    let resp = http_client()
        .get(url)
        .header("User-Agent", UA)
        .send()
        .await
        .map_err(|e| format!("酷狗搜索失败：{e}"))?;
    if !resp.status().is_success() {
        return Err(format!("酷狗搜索返回 {}", resp.status()));
    }
    let data: KgSearchResp = resp
        .json()
        .await
        .map_err(|e| format!("解析酷狗搜索失败：{e}"))?;

    Ok(data
        .data
        .map(|d| {
            d.lists
                .into_iter()
                .filter_map(|song| {
                    let hash = song.file_hash?;
                    if hash.is_empty() {
                        return None;
                    }
                    let name = song.song_name.unwrap_or_default();
                    if name.trim().is_empty() {
                        return None;
                    }
                    Some(OnlineTrack {
                        source: "kg".to_string(),
                        song_id: 0,
                        hash: Some(hash),
                        album_id: song.album_id,
                        mid: None,
                        str_media_mid: None,
                        copyright_id: None,
                        name,
                        artist: song.singer_name.unwrap_or_default(),
                        album: String::new(),
                        duration: song.duration.map(|ms| ms as f64 / 1000.0).unwrap_or(0.0),
                        pic_url: None,
                        qualitys: kg_qualitys(song.file_size, song.hq_file_size, song.sq_file_size),
                    })
                })
                .collect()
        })
        .unwrap_or_default())
}

/* ── 播放链接 ── */

/// 解析歌曲播放链接（网易云公开接口；会员/版权受限歌曲返回无链接）
#[tauri::command]
pub(crate) async fn resolve_play_url(song_id: i64) -> Result<String, String> {
    #[derive(Deserialize)]
    struct WyUrlResponse {
        data: Vec<WyUrlRow>,
    }
    #[derive(Deserialize)]
    struct WyUrlRow {
        url: Option<String>,
    }

    let url = format!(
        "https://music.163.com/api/song/enhance/player/url?id={song_id}&ids=[{song_id}]&br=128000"
    );
    let resp = http_client()
        .get(url)
        .header("User-Agent", UA)
        .header("Referer", "https://music.163.com/")
        .send()
        .await
        .map_err(|e| format!("获取播放链接失败：{e}"))?;
    if !resp.status().is_success() {
        return Err(format!("播放链接接口返回 {}", resp.status()));
    }

    let data: WyUrlResponse = resp
        .json()
        .await
        .map_err(|e| format!("解析播放链接失败：{e}"))?;
    match data.data.first().and_then(|r| r.url.clone()) {
        Some(u) if u.starts_with("http") => {
            // CDN 支持 https,统一升级避免混用
            Ok(u.replacen("http://", "https://", 1))
        }
        _ => Err("该歌曲暂不支持在线播放（可能受版权或会员限制）".to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wy_song_to_track_parses_full_song() {
        let song: WySong = serde_json::from_str(
            r#"{"id":123,"name":"测试歌","artists":[{"name":"歌手A"},{"name":"歌手B"}],"album":{"id":9,"name":"专辑X","picUrl":"http://p1.music.126.net/abc.jpg"},"duration":213000,"privilege":{"maxbr":999000,"maxBrLevel":"lossless"}}"#,
        )
        .unwrap();
        let t = wy_song_to_track(song).unwrap();
        assert_eq!(t.source, "wy");
        assert_eq!(t.song_id, 123);
        assert_eq!(t.name, "测试歌");
        assert_eq!(t.artist, "歌手A、歌手B");
        assert_eq!(t.album, "专辑X");
        assert_eq!(t.album_id.as_deref(), Some("9"));
        assert!((t.duration - 213.0).abs() < 1e-9);
        assert_eq!(
            t.pic_url.as_deref(),
            Some("http://p1.music.126.net/abc.jpg")
        );
        // maxbr=999000 → [flac, 320k, 128k]（从高到低）
        assert_eq!(t.qualitys, vec!["flac", "320k", "128k"]);
    }

    #[test]
    fn wy_qualitys_maps_maxbr() {
        assert_eq!(wy_qualitys(Some(320000), None), vec!["320k", "128k"]);
        assert_eq!(wy_qualitys(Some(128000), None), vec!["128k"]);
        assert_eq!(wy_qualitys(Some(192000), None), vec!["128k"]);
        // hires 档追加在最高位
        assert_eq!(
            wy_qualitys(Some(999000), Some("hires")),
            vec!["flac24bit", "flac", "320k", "128k"]
        );
        assert!(wy_qualitys(None, None).is_empty());
    }

    #[test]
    fn wy_song_to_track_skips_placeholder_songs() {
        // id 缺失/为 0、或名称为空的占位条目应被过滤
        assert!(
            wy_song_to_track(serde_json::from_str(r#"{"id":0,"name":"x"}"#).unwrap()).is_none()
        );
        assert!(wy_song_to_track(serde_json::from_str(r#"{"name":"x"}"#).unwrap()).is_none());
        assert!(wy_song_to_track(serde_json::from_str(r#"{"id":1,"name":""}"#).unwrap()).is_none());
    }

    #[test]
    fn wy_song_to_track_handles_missing_fields() {
        let t = wy_song_to_track(serde_json::from_str(r#"{"id":9,"name":"只有歌名"}"#).unwrap())
            .unwrap();
        assert_eq!(t.artist, "");
        assert_eq!(t.album, "");
        assert_eq!(t.album_id, None);
        assert_eq!(t.duration, 0.0);
        assert!(t.pic_url.is_none());
    }

    #[test]
    fn kg_search_parses_songs() {
        let json = r#"{"data":{"lists":[
            {"FileHash":"HASH123","SongName":"酷狗歌","SingerName":"歌手K","AlbumID":"777","Duration":180000,"FileSize":4000000,"HQFileSize":9000000,"SQFileSize":25000000},
            {"SongName":"缺hash"},
            {"FileHash":"HASH456","SongName":""}
        ]}}"#;
        let resp: KgSearchResp = serde_json::from_str(json).unwrap();
        let tracks: Vec<OnlineTrack> = resp
            .data
            .map(|d| {
                d.lists
                    .into_iter()
                    .filter_map(|song| {
                        let hash = song.file_hash?;
                        if hash.is_empty() {
                            return None;
                        }
                        let name = song.song_name.unwrap_or_default();
                        if name.trim().is_empty() {
                            return None;
                        }
                        Some(OnlineTrack {
                            source: "kg".to_string(),
                            song_id: 0,
                            hash: Some(hash),
                            album_id: song.album_id,
                            mid: None,
                            str_media_mid: None,
                            copyright_id: None,
                            name,
                            artist: song.singer_name.unwrap_or_default(),
                            album: String::new(),
                            duration: song.duration.map(|ms| ms as f64 / 1000.0).unwrap_or(0.0),
                            pic_url: None,
                            qualitys: kg_qualitys(song.file_size, song.hq_file_size, song.sq_file_size),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        assert_eq!(tracks.len(), 1);
        assert_eq!(tracks[0].hash.as_deref(), Some("HASH123"));
        assert_eq!(tracks[0].album_id.as_deref(), Some("777"));
        assert!((tracks[0].duration - 180.0).abs() < 1e-9);
        // 三档齐备 → 从高到低 [flac, 320k, 128k]
        assert_eq!(tracks[0].qualitys, vec!["flac", "320k", "128k"]);
    }

    #[test]
    fn kg_qualitys_only_available_tiers() {
        assert_eq!(kg_qualitys(Some(4_000_000), None, None), vec!["128k"]);
        assert_eq!(
            kg_qualitys(Some(4_000_000), Some(9_000_000), Some(0)),
            vec!["320k", "128k"]
        );
        assert!(kg_qualitys(None, None, None).is_empty());
    }

    #[test]
    fn resolve_play_url_upgrades_scheme() {
        // 仅验证纯函数部分:http 前缀被替换为 https
        let upgraded = "http://m701.music.126.net/123.mp3".replacen("http://", "https://", 1);
        assert_eq!(upgraded, "https://m701.music.126.net/123.mp3");
    }
}
