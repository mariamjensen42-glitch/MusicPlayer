use serde::Deserialize;
use serde::Serialize;

/// 在线歌单摘要（与前端 PlaylistSummary 对应）
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PlaylistSummary {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) img: Option<String>,
    /// 播放量展示串（如 "1.2万"），由平台原始数值格式化
    pub(crate) play_count: Option<String>,
    pub(crate) author: Option<String>,
    pub(crate) source: String,
}

/// 歌单分类标签（与前端 PlaylistTag 对应）
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PlaylistTag {
    pub(crate) id: String,
    pub(crate) name: String,
}

/// 歌单详情信息（与前端 PlaylistDetailInfo 对应）
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PlaylistDetailInfo {
    pub(crate) name: String,
    pub(crate) img: Option<String>,
    pub(crate) author: Option<String>,
}

/// 歌单详情：信息 + 曲目列表（曲目为 OnlineTrack，取链走音源脚本）
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PlaylistDetail {
    pub(crate) info: PlaylistDetailInfo,
    pub(crate) list: Vec<crate::online::OnlineTrack>,
}

const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

fn http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

/// GET + 解析 JSON（带 UA/Referer 头），错误统一转中文消息
async fn kg_get_json<T: serde::de::DeserializeOwned>(
    url: &str,
    referer: &str,
    label: &str,
) -> Result<T, String> {
    let mut hdrs = reqwest::header::HeaderMap::new();
    hdrs.insert(
        reqwest::header::USER_AGENT,
        reqwest::header::HeaderValue::from_static(UA),
    );
    hdrs.insert(
        reqwest::header::REFERER,
        reqwest::header::HeaderValue::from_str(referer).map_err(|e| format!("请求头无效：{e}"))?,
    );
    let resp = http_client()
        .get(url)
        .headers(hdrs)
        .send()
        .await
        .map_err(|e| format!("{label}请求失败：{e}"))?;
    if !resp.status().is_success() {
        return Err(format!("{label}接口返回 {}", resp.status()));
    }
    resp.json()
        .await
        .map_err(|e| format!("解析{label}失败：{e}"))
}

/// 播放量格式化（与 lx-music 一致：>1亿 → x.x亿，>1万 → x.x万）
fn format_play_count(num: i64) -> String {
    if num > 100_000_000 {
        format!("{}亿", (num / 10_000_000) as f64 / 10.0)
    } else if num > 10_000 {
        format!("{}万", (num / 1_000) as f64 / 10.0)
    } else {
        num.to_string()
    }
}

/* ── 酷狗热门歌单 ── */

#[derive(Deserialize)]
struct KgSpecialResponse {
    status: Option<i64>,
    special_db: Option<Vec<KgSpecialRaw>>,
}

#[derive(Deserialize)]
struct KgSpecialRaw {
    specialid: Option<serde_json::Value>,
    specialname: Option<String>,
    imgurl: Option<String>,
    img: Option<String>,
    play_count: Option<i64>,
    total_play_count: Option<String>,
    nickname: Option<String>,
    author: Option<String>,
}

fn specialid_to_string(v: Option<serde_json::Value>) -> Option<String> {
    match v? {
        serde_json::Value::String(s) => Some(s),
        serde_json::Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn normalize_special(raw: KgSpecialRaw) -> Option<PlaylistSummary> {
    let id = specialid_to_string(raw.specialid)?;
    let name = raw.specialname?;
    if name.trim().is_empty() {
        return None;
    }
    let play_count = raw
        .total_play_count
        .filter(|s| !s.is_empty())
        .or_else(|| raw.play_count.map(format_play_count));
    let img = raw.img.or(raw.imgurl).map(|u| u.replace("{size}", "240"));
    Some(PlaylistSummary {
        id,
        name,
        img,
        play_count,
        author: raw.nickname.or(raw.author).filter(|s| !s.is_empty()),
        source: "kg".to_string(),
    })
}

/// 酷狗热门歌单（v9 getSpecial，t=5 推荐排序；c=分类 id）
#[tauri::command]
pub(crate) async fn kg_hot_playlists(
    page: Option<i64>,
    tag_id: Option<String>,
) -> Result<Vec<PlaylistSummary>, String> {
    let page = page.unwrap_or(1).max(1);
    let c = tag_id.unwrap_or_default().trim().to_string();
    let mut url = reqwest::Url::parse("http://www2.kugou.kugou.com/yueku/v9/special/getSpecial")
        .map_err(|e| format!("酷狗歌单地址无效：{e}"))?;
    url.query_pairs_mut()
        .append_pair("is_ajax", "1")
        .append_pair("cdn", "cdn")
        .append_pair("t", "5")
        .append_pair("c", &c)
        .append_pair("p", &page.to_string());

    let resp: KgSpecialResponse = kg_get_json(url.as_str(), "https://www.kugou.com/", "酷狗歌单")
        .await
        .map_err(|e| format!("获取酷狗歌单失败：{e}"))?;
    if resp.status != Some(1) {
        return Err("酷狗歌单接口返回异常".to_string());
    }
    Ok(resp
        .special_db
        .unwrap_or_default()
        .into_iter()
        .take(30)
        .filter_map(normalize_special)
        .collect())
}

/* ── 酷狗歌单分类标签 ── */

#[derive(Deserialize)]
struct KgTagsResponse {
    status: Option<i64>,
    data: Option<KgTagsData>,
}

#[derive(Deserialize)]
struct KgTagsData {
    #[serde(rename = "hotTag")]
    hot_tag: Option<KgHotTag>,
}

#[derive(Deserialize)]
struct KgHotTag {
    status: Option<i64>,
    data: Option<serde_json::Map<String, serde_json::Value>>,
}

#[derive(Deserialize)]
struct KgTagEntry {
    special_id: Option<serde_json::Value>,
    special_name: Option<String>,
}

/// 酷狗热门歌单分类标签（getSpecial?is_smarty=1 的 hotTag）
#[tauri::command]
pub(crate) async fn kg_playlist_tags() -> Result<Vec<PlaylistTag>, String> {
    let url = "http://www2.kugou.kugou.com/yueku/v9/special/getSpecial?is_smarty=1&cdn=cdn";
    let data: KgTagsResponse = kg_get_json(url, "https://www.kugou.com/", "酷狗歌单分类")
        .await
        .map_err(|e| format!("获取酷狗歌单分类失败：{e}"))?;
    let hot = data
        .data
        .and_then(|d| d.hot_tag)
        .filter(|h| data.status == Some(1) && h.status == Some(1))
        .ok_or_else(|| "酷狗歌单分类接口返回异常".to_string())?;

    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    if let Some(map) = hot.data {
        for value in map.values() {
            let Ok(entry) = serde_json::from_value::<KgTagEntry>(value.clone()) else {
                continue;
            };
            let Some(id) = specialid_to_string(entry.special_id) else {
                continue;
            };
            let Some(name) = entry.special_name else {
                continue;
            };
            if name.trim().is_empty() || !seen.insert(id.clone()) {
                continue;
            }
            out.push(PlaylistTag { id, name });
        }
    }
    Ok(out)
}

/* ── 酷狗歌单详情 ── */

#[derive(Deserialize)]
struct KgSpecialSongResponse {
    status: Option<i64>,
    errcode: Option<i64>,
    data: Option<KgSpecialSongData>,
}

#[derive(Deserialize)]
#[allow(dead_code)] // 接口字段保留（total 可用于分页/完整性判断）
struct KgSpecialSongData {
    total: Option<i64>,
    info: Option<Vec<KgSpecialSongRaw>>,
}

#[derive(Deserialize)]
#[allow(dead_code)] // album_audio_id/audio_id 为酷狗曲目 id 字段，当前按 hash 取链
struct KgSpecialSongRaw {
    hash: Option<String>,
    filename: Option<String>,
    album_id: Option<serde_json::Value>,
    album_audio_id: Option<serde_json::Value>,
    audio_id: Option<serde_json::Value>,
    duration: Option<i64>,
    remark: Option<String>,
    trans_param: Option<KgTransParam>,
    /// 各音质文件大小（>0 表示该档位可用）：标准 128k / 高品 320k / 无损 flac
    filesize: Option<i64>,
    #[serde(rename = "320filesize")]
    size_320: Option<i64>,
    sqfilesize: Option<i64>,
}

#[derive(Deserialize)]
struct KgTransParam {
    union_cover: Option<String>,
}

#[derive(Deserialize)]
struct KgSpecialInfoResponse {
    status: Option<i64>,
    errcode: Option<i64>,
    data: Option<KgSpecialInfoData>,
}

#[derive(Deserialize)]
struct KgSpecialInfoData {
    specialname: Option<String>,
    imgurl: Option<String>,
    nickname: Option<String>,
}

/// 归一化酷狗歌单曲目：filename 形如「歌手 - 歌名」，songId 取 album_audio_id。
/// 注意：special/song 接口的 duration 单位是**秒**（与 gateway 的 timelength 毫秒不同）。
fn normalize_special_song(raw: KgSpecialSongRaw) -> Option<crate::online::OnlineTrack> {
    let hash = raw.hash.filter(|h| !h.is_empty())?;
    let filename = raw.filename.unwrap_or_default();
    let (artist, name) = match filename.split_once(" - ") {
        Some((a, n)) if !n.trim().is_empty() => (a.trim().to_string(), n.trim().to_string()),
        _ => (String::new(), filename.trim().to_string()),
    };
    if name.is_empty() {
        return None;
    }
    let album_id = raw
        .album_id
        .and_then(|v| specialid_to_string(Some(v)))
        .filter(|s| !s.is_empty());
    let pic_url = raw
        .trans_param
        .and_then(|t| t.union_cover)
        .map(|u| u.replace("{size}", "240"));
    let mut qualitys = Vec::new();
    if raw.sqfilesize.unwrap_or(0) > 0 {
        qualitys.push("flac".to_string());
    }
    if raw.size_320.unwrap_or(0) > 0 {
        qualitys.push("320k".to_string());
    }
    if raw.filesize.unwrap_or(0) > 0 {
        qualitys.push("128k".to_string());
    }
    Some(crate::online::OnlineTrack {
        source: "kg".to_string(),
        song_id: 0,
        hash: Some(hash),
        album_id,
        mid: None,
        str_media_mid: None,
        copyright_id: None,
        name,
        artist,
        album: raw.remark.unwrap_or_default(),
        duration: raw.duration.map(|secs| secs as f64).unwrap_or(0.0),
        pic_url,
        qualitys,
    })
}

/// 酷狗歌单详情（mobilecdn 公开接口：special/song + special/info）
#[tauri::command]
pub(crate) async fn kg_playlist_detail(special_id: String) -> Result<PlaylistDetail, String> {
    let special_id = special_id.trim().to_string();
    if special_id.is_empty() {
        return Err("歌单 id 不能为空".to_string());
    }
    let songs_url = format!(
        "http://mobilecdn.kugou.com/api/v3/special/song?plat=0&specialid={special_id}&page=1&pagesize=-1&version=9108"
    );
    let info_url = format!(
        "http://mobilecdn.kugou.com/api/v3/special/info?specialid={special_id}&plat=0&version=9108"
    );

    let songs_res: Result<KgSpecialSongResponse, String> =
        kg_get_json(&songs_url, "https://m.kugou.com/", "酷狗歌单歌曲").await;
    let info_res: Result<KgSpecialInfoResponse, String> =
        kg_get_json(&info_url, "https://m.kugou.com/", "酷狗歌单信息").await;
    let songs = songs_res.map_err(|e| format!("获取酷狗歌单歌曲失败：{e}"))?;
    // 对齐 lx-music：仅当明确返回 errcode≠0 且 status≠1 时视为失败
    if songs.errcode.is_some() && songs.errcode != Some(0) && songs.status != Some(1) {
        return Err("酷狗歌单歌曲接口返回异常".to_string());
    }
    let raw_list = songs.data.and_then(|d| d.info).unwrap_or_default();
    if raw_list.is_empty() {
        return Err("该歌单暂无歌曲或已被下架".to_string());
    }

    let mut info = PlaylistDetailInfo {
        name: String::new(),
        img: None,
        author: None,
    };
    if let Ok(data) = info_res {
        if !(data.errcode.is_some() && data.errcode != Some(0) && data.status != Some(1)) {
            if let Some(d) = data.data {
                info = PlaylistDetailInfo {
                    name: d.specialname.unwrap_or_default(),
                    img: d.imgurl.map(|u| u.replace("{size}", "240")),
                    author: d.nickname.filter(|s| !s.is_empty()),
                };
            }
        }
    }

    // 去重（同一首歌可能重复出现在歌单里）
    let mut seen = std::collections::HashSet::new();
    let list: Vec<crate::online::OnlineTrack> = raw_list
        .into_iter()
        .filter_map(normalize_special_song)
        .filter(|t| seen.insert(t.hash.clone().unwrap_or_default()))
        .collect();
    if list.is_empty() {
        return Err("该歌单暂无歌曲或已被下架".to_string());
    }

    Ok(PlaylistDetail { info, list })
}

/* ── 网易云（eapi 网关，与 lyrics.rs 共用签名） ── */

/// eapi 网关 POST：`params` 为签名后的十六进制串
async fn wy_eapi_post(
    api_path: &str,
    payload: &serde_json::Value,
    label: &str,
) -> Result<serde_json::Value, String> {
    let params = crate::lyrics::eapi_params(api_path, payload);
    let body = format!("params={params}");
    let resp = http_client()
        .post("http://interface.music.163.com/eapi/batch")
        .header("Content-Type", "application/x-www-form-urlencoded")
        .header("User-Agent", UA)
        .header("Origin", "https://music.163.com")
        .body(body)
        .send()
        .await
        .map_err(|e| format!("{label}请求失败：{e}"))?;
    if !resp.status().is_success() {
        return Err(format!("{label}接口返回 {}", resp.status()));
    }
    resp.json()
        .await
        .map_err(|e| format!("解析{label}失败：{e}"))
}

#[derive(Deserialize)]
struct WyTagsResponse {
    code: Option<i64>,
    tags: Option<Vec<WyTagRaw>>,
}

#[derive(Deserialize)]
struct WyTagRaw {
    name: Option<String>,
}

/// 网易云歌单分类（hottags；分类 id 即分类名，作歌单列表的 cat 参数）
#[tauri::command]
pub(crate) async fn wy_playlist_tags() -> Result<Vec<PlaylistTag>, String> {
    let data = wy_eapi_post(
        "/api/playlist/hottags",
        &serde_json::json!({}),
        "网易云歌单分类",
    )
    .await
    .map_err(|e| format!("获取网易云歌单分类失败：{e}"))?;
    let resp: WyTagsResponse =
        serde_json::from_value(data).map_err(|e| format!("解析网易云歌单分类失败：{e}"))?;
    if resp.code != Some(200) {
        return Err("网易云歌单分类接口返回异常".to_string());
    }
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for t in resp.tags.unwrap_or_default() {
        let name = t.name.unwrap_or_default().trim().to_string();
        if name.is_empty() || !seen.insert(name.clone()) {
            continue;
        }
        out.push(PlaylistTag {
            id: name.clone(),
            name,
        });
    }
    Ok(out)
}

#[derive(Deserialize)]
struct WyListResponse {
    code: Option<i64>,
    playlists: Option<Vec<WyPlaylistRaw>>,
}

#[derive(Deserialize)]
struct WyPlaylistRaw {
    id: Option<serde_json::Value>,
    name: Option<String>,
    #[serde(rename = "coverImgUrl")]
    cover_img_url: Option<String>,
    #[serde(rename = "playCount")]
    play_count: Option<i64>,
    creator: Option<WyCreator>,
}

#[derive(Deserialize)]
struct WyCreator {
    nickname: Option<String>,
}

/// 网易云热门歌单（order=hot，cat=全部 或 指定分类名）
#[tauri::command]
pub(crate) async fn wy_hot_playlists(
    page: Option<i64>,
    tag_id: Option<String>,
) -> Result<Vec<PlaylistSummary>, String> {
    let page = page.unwrap_or(1).max(1);
    let cat = tag_id.unwrap_or_default().trim().to_string();
    let cat = if cat.is_empty() {
        "全部".to_string()
    } else {
        cat
    };
    let payload = serde_json::json!({
        "cat": cat,
        "order": "hot",
        "limit": 30,
        "offset": 30 * (page - 1),
        "total": true,
    });
    let data = wy_eapi_post("/api/playlist/list", &payload, "网易云歌单")
        .await
        .map_err(|e| format!("获取网易云歌单失败：{e}"))?;
    let resp: WyListResponse =
        serde_json::from_value(data).map_err(|e| format!("解析网易云歌单失败：{e}"))?;
    if resp.code != Some(200) {
        return Err("网易云歌单接口返回异常".to_string());
    }
    Ok(resp
        .playlists
        .unwrap_or_default()
        .into_iter()
        .filter_map(|raw| {
            let id = specialid_to_string(raw.id)?;
            let name = raw.name?;
            if name.trim().is_empty() {
                return None;
            }
            let play_count = raw.play_count.map(format_play_count);
            Some(PlaylistSummary {
                id,
                name,
                img: raw.cover_img_url,
                play_count,
                author: raw
                    .creator
                    .and_then(|c| c.nickname)
                    .filter(|s| !s.is_empty()),
                source: "wy".to_string(),
            })
        })
        .collect())
}

#[derive(Deserialize)]
struct WyDetailResponse {
    code: Option<i64>,
    playlist: Option<WyPlaylistDetailRaw>,
}

#[derive(Deserialize)]
struct WyPlaylistDetailRaw {
    name: Option<String>,
    #[serde(rename = "coverImgUrl")]
    cover_img_url: Option<String>,
    creator: Option<WyCreator>,
    tracks: Option<Vec<WyTrackRaw>>,
    #[serde(rename = "trackIds")]
    track_ids: Option<Vec<WyTrackId>>,
}

#[derive(Deserialize)]
struct WyTrackId {
    id: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct WyTrackRaw {
    id: Option<serde_json::Value>,
    name: Option<String>,
    /// 毫秒
    dt: Option<i64>,
    ar: Option<Vec<WySingerRaw>>,
    al: Option<WyAlbumRaw>,
    /// 各音质文件（song/detail 结构）：hr 24bit 无损 / sq 无损 / h 高品 / l 标准
    hr: Option<WySizeRaw>,
    sq: Option<WySizeRaw>,
    h: Option<WySizeRaw>,
    l: Option<WySizeRaw>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WySizeRaw {
    size: Option<i64>,
}

#[derive(Deserialize)]
struct WySingerRaw {
    name: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WyAlbumRaw {
    id: Option<i64>,
    name: Option<String>,
    pic_url: Option<String>,
}

fn wy_track_to_online(raw: WyTrackRaw) -> Option<crate::online::OnlineTrack> {
    let id = specialid_to_string(raw.id)?;
    let name = raw.name?;
    if name.trim().is_empty() {
        return None;
    }
    let artist = raw
        .ar
        .unwrap_or_default()
        .iter()
        .filter_map(|a| a.name.clone())
        .collect::<Vec<_>>()
        .join("、");
    let album = raw
        .al
        .as_ref()
        .and_then(|a| a.name.clone())
        .unwrap_or_default();
    let album_id = raw.al.as_ref().and_then(|a| a.id.map(|i| i.to_string()));
    let pic_url = raw.al.as_ref().and_then(|a| a.pic_url.clone());
    // song/detail 的音质文件对象存在即该档位可用（size>0）
    let mut qualitys = Vec::new();
    if raw.hr.as_ref().and_then(|f| f.size).unwrap_or(0) > 0 {
        qualitys.push("flac24bit".to_string());
    }
    if raw.sq.as_ref().and_then(|f| f.size).unwrap_or(0) > 0 {
        qualitys.push("flac".to_string());
    }
    if raw.h.as_ref().and_then(|f| f.size).unwrap_or(0) > 0 {
        qualitys.push("320k".to_string());
    }
    if raw.l.as_ref().and_then(|f| f.size).unwrap_or(0) > 0 {
        qualitys.push("128k".to_string());
    }
    Some(crate::online::OnlineTrack {
        source: "wy".to_string(),
        song_id: id.parse().unwrap_or(0),
        hash: None,
        album_id,
        mid: None,
        str_media_mid: None,
        copyright_id: None,
        name,
        artist,
        album,
        duration: raw.dt.map(|ms| ms as f64 / 1000.0).unwrap_or(0.0),
        pic_url,
        qualitys,
    })
}

#[derive(Deserialize)]
struct WySongDetailResponse {
    code: Option<i64>,
    songs: Option<Vec<WyTrackRaw>>,
}

/// 大歌单展开：playlist/detail 只内联前 ~10 首完整曲目，其余按 trackIds 分批补全
async fn wy_song_details(ids: &[String]) -> Result<Vec<crate::online::OnlineTrack>, String> {
    let mut out = Vec::new();
    for chunk in ids.chunks(500) {
        let c = serde_json::json!(chunk
            .iter()
            .map(|id| serde_json::json!({ "id": id }))
            .collect::<Vec<_>>())
        .to_string();
        let data = wy_eapi_post(
            "/api/v3/song/detail",
            &serde_json::json!({ "c": c }),
            "网易云歌曲详情",
        )
        .await?;
        let resp: WySongDetailResponse =
            serde_json::from_value(data).map_err(|e| format!("解析网易云歌曲详情失败：{e}"))?;
        if resp.code != Some(200) {
            continue;
        }
        for s in resp.songs.unwrap_or_default() {
            if let Some(t) = wy_track_to_online(s) {
                out.push(t);
            }
        }
    }
    Ok(out)
}

/// 网易云歌单详情（曲目截断时按 trackIds 展开，上限 1000 首）
#[tauri::command]
pub(crate) async fn wy_playlist_detail(id: String) -> Result<PlaylistDetail, String> {
    let payload = serde_json::json!({ "id": id, "n": 100000, "s": 0 });
    let data = wy_eapi_post("/api/v3/playlist/detail", &payload, "网易云歌单详情")
        .await
        .map_err(|e| format!("获取网易云歌单详情失败：{e}"))?;
    let resp: WyDetailResponse =
        serde_json::from_value(data).map_err(|e| format!("解析网易云歌单详情失败：{e}"))?;
    if resp.code != Some(200) {
        return Err("网易云歌单详情接口返回异常".to_string());
    }
    let Some(pl) = resp.playlist else {
        return Err("网易云歌单详情接口返回异常".to_string());
    };
    let info = PlaylistDetailInfo {
        name: pl.name.unwrap_or_default(),
        img: pl.cover_img_url,
        author: pl
            .creator
            .and_then(|c| c.nickname)
            .filter(|s| !s.is_empty()),
    };
    let tracks = pl.tracks.unwrap_or_default();
    let track_ids: Vec<String> = pl
        .track_ids
        .unwrap_or_default()
        .into_iter()
        .filter_map(|t| specialid_to_string(t.id))
        .collect();
    if track_ids.len() > tracks.len() {
        let ids: Vec<String> = track_ids.into_iter().take(1000).collect();
        if let Ok(songs) = wy_song_details(&ids).await {
            if !songs.is_empty() {
                // 按歌单自身顺序重排
                let by_id: std::collections::HashMap<_, _> = songs
                    .iter()
                    .map(|s| (s.song_id.to_string(), s.clone()))
                    .collect();
                let ordered: Vec<_> = ids.iter().filter_map(|i| by_id.get(i).cloned()).collect();
                if !ordered.is_empty() {
                    return Ok(PlaylistDetail {
                        info,
                        list: ordered,
                    });
                }
            }
        }
    }
    Ok(PlaylistDetail {
        info,
        list: tracks.into_iter().filter_map(wy_track_to_online).collect(),
    })
}

/* ── 酷我（无签名接口） ── */

const KW_REFERER: &str = "https://www.kuwo.cn/";

/// 百分号解码（酷我名称字段是 URL 编码的 UTF-8）
fn percent_decode(s: &str) -> String {
    fn hex_val(b: u8) -> Option<u8> {
        match b {
            b'0'..=b'9' => Some(b - b'0'),
            b'a'..=b'f' => Some(b - b'a' + 10),
            b'A'..=b'F' => Some(b - b'A' + 10),
            _ => None,
        }
    }
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push(h * 16 + l);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

#[derive(Deserialize)]
struct KwTagResponse {
    code: Option<serde_json::Value>,
    data: Option<Vec<KwTagGroup>>,
}

#[derive(Deserialize)]
struct KwTagGroup {
    data: Option<Vec<KwTagItem>>,
}

#[derive(Deserialize)]
struct KwTagItem {
    id: Option<serde_json::Value>,
    name: Option<String>,
    digest: Option<String>,
}

/// 酷我歌单分类（getRcmTagList，digest=10000 的为歌单分类）
#[tauri::command]
pub(crate) async fn kw_playlist_tags() -> Result<Vec<PlaylistTag>, String> {
    let url = "http://wapi.kuwo.cn/api/pc/classify/playlist/getRcmTagList?loginUid=0&loginSid=0&appUid=76039576";
    let data: KwTagResponse = kg_get_json(url, KW_REFERER, "酷我歌单分类")
        .await
        .map_err(|e| format!("获取酷我歌单分类失败：{e}"))?;
    if !data.code.as_ref().is_some_and(|c| c == "200") {
        return Err("酷我歌单分类接口返回异常".to_string());
    }
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for group in data.data.unwrap_or_default() {
        for item in group.data.unwrap_or_default() {
            if item.digest.as_deref() != Some("10000") {
                continue;
            }
            let Some(id) = specialid_to_string(item.id) else {
                continue;
            };
            let Some(name) = item.name else {
                continue;
            };
            if name.trim().is_empty() || !seen.insert(id.clone()) {
                continue;
            }
            out.push(PlaylistTag { id, name });
        }
    }
    Ok(out)
}

#[derive(Deserialize)]
struct KwRcmResponse {
    code: Option<serde_json::Value>,
    data: Option<KwRcmData>,
}

#[derive(Deserialize)]
struct KwRcmData {
    data: Option<Vec<KwRcmPlaylistRaw>>,
}

#[derive(Deserialize)]
struct KwRcmPlaylistRaw {
    id: Option<serde_json::Value>,
    name: Option<String>,
    img: Option<String>,
    listencnt: Option<i64>,
    uname: Option<String>,
}

/// 酷我热门歌单（getRcmPlayList；带分类时用 getTagPlayList）
#[tauri::command]
pub(crate) async fn kw_hot_playlists(
    page: Option<i64>,
    tag_id: Option<String>,
) -> Result<Vec<PlaylistSummary>, String> {
    let page = page.unwrap_or(1).max(1);
    let base = "http://wapi.kuwo.cn/api/pc/classify/playlist";
    let url = match tag_id.unwrap_or_default().trim().to_string() {
        tag if tag.is_empty() => format!(
            "{base}/getRcmPlayList?loginUid=0&loginSid=0&appUid=76039576&pn={page}&rn=36&order=hot"
        ),
        tag => format!(
            "{base}/getTagPlayList?loginUid=0&loginSid=0&appUid=76039576&pn={page}&rn=36&id={}&order=hot",
            crate::sources::percent_encode(&tag)
        ),
    };
    let data: KwRcmResponse = kg_get_json(&url, KW_REFERER, "酷我歌单")
        .await
        .map_err(|e| format!("获取酷我歌单失败：{e}"))?;
    if !data.code.as_ref().is_some_and(|c| c == "200") {
        return Err("酷我歌单接口返回异常".to_string());
    }
    Ok(data
        .data
        .and_then(|d| d.data)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|raw| {
            let id = specialid_to_string(raw.id)?;
            let name = raw.name?;
            if name.trim().is_empty() {
                return None;
            }
            let play_count = raw.listencnt.filter(|&n| n > 0).map(format_play_count);
            Some(PlaylistSummary {
                id,
                name,
                img: raw.img,
                play_count,
                author: raw.uname.filter(|s| !s.is_empty()),
                source: "kw".to_string(),
            })
        })
        .collect())
}

#[derive(Deserialize)]
struct KwListDetailResponse {
    result: Option<String>,
    musiclist: Option<Vec<KwListSongRaw>>,
    title: Option<String>,
    pic: Option<String>,
    uname: Option<String>,
}

#[derive(Deserialize)]
struct KwListSongRaw {
    id: Option<serde_json::Value>,
    name: Option<String>,
    artist: Option<String>,
    album: Option<String>,
    albumid: Option<serde_json::Value>,
    /// 秒
    duration: Option<i64>,
    /// 各音质信息串（分号分隔，段格式 level:xx,bitrate:4000,format:flac,size:xx）
    #[serde(rename = "N_MINFO")]
    n_minfo: Option<String>,
}

/// 酷我 N_MINFO → 可用档位（从高到低；与 lx-music 一致按 bitrate 判断：
/// 4000=24bit 无损 / 2000=无损 / 320=高品 / 128=标准）
fn kw_qualitys(n_minfo: Option<&str>) -> Vec<String> {
    let mut q = Vec::new();
    if let Some(s) = n_minfo {
        for seg in s.split(';') {
            let Some(bitrate) = seg
                .split(',')
                .find_map(|kv| kv.strip_prefix("bitrate:"))
            else {
                continue;
            };
            match bitrate {
                "4000" => q.push("flac24bit".to_string()),
                "2000" => q.push("flac".to_string()),
                "320" => q.push("320k".to_string()),
                "128" => q.push("128k".to_string()),
                _ => {}
            }
        }
    }
    q
}

/// 酷我歌单详情（pl.svc getlistinfo，一次返回整单）
#[tauri::command]
pub(crate) async fn kw_playlist_detail(id: String) -> Result<PlaylistDetail, String> {
    let url = format!(
        "http://nplserver.kuwo.cn/pl.svc?op=getlistinfo&pid={id}&pn=0&rn=1000&encode=utf8&keyset=pl2012&identity=kuwo&pcmp4=1&vipver=MUSIC_9.0.5.0_W1&newver=1"
    );
    let data: KwListDetailResponse = kg_get_json(&url, KW_REFERER, "酷我歌单详情")
        .await
        .map_err(|e| format!("获取酷我歌单详情失败：{e}"))?;
    if data.result.as_deref() != Some("ok") {
        return Err("酷我歌单详情接口返回异常".to_string());
    }
    let info = PlaylistDetailInfo {
        name: data.title.unwrap_or_default(),
        img: data.pic,
        author: data.uname.filter(|s| !s.is_empty()),
    };
    let list = data
        .musiclist
        .unwrap_or_default()
        .into_iter()
        .filter_map(|raw| {
            let id = specialid_to_string(raw.id)?;
            let name = percent_decode(raw.name.as_deref().unwrap_or(""));
            if name.trim().is_empty() {
                return None;
            }
            let artist = percent_decode(raw.artist.as_deref().unwrap_or("")).replace('&', "、");
            let album = percent_decode(raw.album.as_deref().unwrap_or(""));
            let album_id = raw
                .albumid
                .and_then(|v| specialid_to_string(Some(v)))
                .filter(|s| !s.is_empty());
            Some(crate::online::OnlineTrack {
                source: "kw".to_string(),
                song_id: id.parse().unwrap_or(0),
                hash: None,
                album_id,
                mid: None,
                str_media_mid: None,
                copyright_id: None,
                name,
                artist,
                album,
                duration: raw.duration.map(|secs| secs as f64).unwrap_or(0.0),
                pic_url: None,
                qualitys: kw_qualitys(raw.n_minfo.as_deref()),
            })
        })
        .collect();
    Ok(PlaylistDetail { info, list })
}

/* ── QQ音乐（musicu.fcg 网关） ── */

/// musicu.fcg 网关 URL（data 参数为 URL 编码的 JSON）
fn tx_musicu_url(data: &serde_json::Value) -> String {
    format!(
        "https://u.y.qq.com/cgi-bin/musicu.fcg?loginUin=0&hostUin=0&format=json&inCharset=utf-8&outCharset=utf-8&notice=0&platform=wk_v15.json&needNewCode=0&data={}",
        crate::sources::percent_encode(&data.to_string())
    )
}

#[derive(Deserialize)]
struct TxTagsResponse {
    code: Option<i64>,
    tags: Option<TxTagsData>,
}

#[derive(Deserialize)]
struct TxTagsData {
    code: Option<i64>,
    data: Option<TxTagsInner>,
}

#[derive(Deserialize)]
struct TxTagsInner {
    #[serde(rename = "v_group")]
    v_group: Option<Vec<TxTagGroup>>,
}

#[derive(Deserialize)]
struct TxTagGroup {
    #[serde(rename = "v_item")]
    v_item: Option<Vec<TxTagItem>>,
}

#[derive(Deserialize)]
struct TxTagItem {
    id: Option<serde_json::Value>,
    name: Option<String>,
}

/// QQ音乐歌单分类（get_all_categories，展平所有分组）
#[tauri::command]
pub(crate) async fn tx_playlist_tags() -> Result<Vec<PlaylistTag>, String> {
    let data = serde_json::json!({
        "tags": {
            "method": "get_all_categories",
            "param": { "qq": "" },
            "module": "playlist.PlaylistAllCategoriesServer",
        }
    });
    let url = tx_musicu_url(&data);
    let resp: TxTagsResponse = kg_get_json(&url, "https://y.qq.com/", "QQ音乐歌单分类")
        .await
        .map_err(|e| format!("获取QQ音乐歌单分类失败：{e}"))?;
    if resp.code != Some(0) || resp.tags.as_ref().is_none_or(|t| t.code != Some(0)) {
        return Err("QQ音乐歌单分类接口返回异常".to_string());
    }
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    if let Some(tags) = resp.tags {
        if let Some(inner) = tags.data {
            for group in inner.v_group.unwrap_or_default() {
                for item in group.v_item.unwrap_or_default() {
                    let Some(id) = specialid_to_string(item.id) else {
                        continue;
                    };
                    let Some(name) = item.name else {
                        continue;
                    };
                    if name.trim().is_empty() || !seen.insert(id.clone()) {
                        continue;
                    }
                    out.push(PlaylistTag { id, name });
                }
            }
        }
    }
    Ok(out)
}

#[derive(Deserialize)]
struct TxListResponse {
    code: Option<i64>,
    playlist: Option<TxPlaylistData>,
}

#[derive(Deserialize)]
struct TxPlaylistData {
    code: Option<i64>,
    data: Option<TxPlaylistInner>,
}

#[derive(Deserialize)]
struct TxPlaylistInner {
    #[serde(rename = "v_playlist")]
    v_playlist: Option<Vec<TxPlaylistRaw>>,
}

#[derive(Deserialize)]
struct TxPlaylistRaw {
    tid: Option<serde_json::Value>,
    title: Option<String>,
    #[serde(rename = "access_num")]
    access_num: Option<i64>,
    #[serde(rename = "cover_url_medium")]
    cover_url_medium: Option<String>,
    #[serde(rename = "creator_info")]
    creator_info: Option<TxCreator>,
}

#[derive(Deserialize)]
struct TxCreator {
    nick: Option<String>,
}

/// QQ音乐热门歌单（get_playlist_by_tag order=5 最热；带分类时 get_category_content）
#[tauri::command]
pub(crate) async fn tx_hot_playlists(
    page: Option<i64>,
    tag_id: Option<String>,
) -> Result<Vec<PlaylistSummary>, String> {
    let page = page.unwrap_or(1).max(1);
    let body = match tag_id.unwrap_or_default().trim().to_string() {
        tag if tag.is_empty() => serde_json::json!({
            "comm": { "cv": 1602, "ct": 20 },
            "playlist": {
                "method": "get_playlist_by_tag",
                "param": { "id": 10000000, "sin": 36 * (page - 1), "size": 36, "order": 5, "cur_page": page },
                "module": "playlist.PlayListPlazaServer",
            }
        }),
        tag => serde_json::json!({
            "comm": { "cv": 1602, "ct": 20 },
            "playlist": {
                "method": "get_category_content",
                "param": { "titleid": tag, "caller": "0", "category_id": tag, "size": 36, "page": page - 1, "use_page": 1 },
                "module": "playlist.PlayListCategoryServer",
            }
        }),
    };
    let url = tx_musicu_url(&body);
    let resp: TxListResponse = kg_get_json(&url, "https://y.qq.com/", "QQ音乐歌单")
        .await
        .map_err(|e| format!("获取QQ音乐歌单失败：{e}"))?;
    if resp.code != Some(0) || resp.playlist.as_ref().is_none_or(|p| p.code != Some(0)) {
        return Err("QQ音乐歌单接口返回异常".to_string());
    }
    let Some(pl) = resp.playlist else {
        return Ok(Vec::new());
    };
    let mut out = Vec::new();
    if let Some(inner) = pl.data {
        if let Some(list) = inner.v_playlist {
            for raw in list {
                let Some(id) = specialid_to_string(raw.tid) else {
                    continue;
                };
                let name = raw.title.unwrap_or_default();
                if name.trim().is_empty() {
                    continue;
                }
                let play_count = raw.access_num.filter(|&n| n > 0).map(format_play_count);
                out.push(PlaylistSummary {
                    id,
                    name,
                    img: raw.cover_url_medium,
                    play_count,
                    author: raw
                        .creator_info
                        .and_then(|c| c.nick)
                        .filter(|s| !s.is_empty()),
                    source: "tx".to_string(),
                });
            }
        }
    }
    Ok(out)
}

#[derive(Deserialize)]
struct TxListSongRaw {
    mid: Option<String>,
    title: Option<String>,
    /// 秒
    interval: Option<i64>,
    singer: Option<Vec<TxSingerRaw>>,
    album: Option<TxAlbumRaw>,
    file: Option<TxFileRaw>,
}

#[derive(Deserialize)]
#[allow(dead_code)] // 歌手 mid 可用于封面兜底构造
struct TxSingerRaw {
    name: Option<String>,
    mid: Option<String>,
}

#[derive(Deserialize)]
struct TxAlbumRaw {
    name: Option<String>,
    mid: Option<String>,
}

#[derive(Deserialize)]
struct TxFileRaw {
    #[serde(rename = "media_mid")]
    media_mid: Option<String>,
    /// 各音质文件大小（>0 表示该档位可用）
    #[serde(rename = "size_hires")]
    size_hires: Option<i64>,
    #[serde(rename = "size_flac")]
    size_flac: Option<i64>,
    #[serde(rename = "size_320mp3")]
    size_320mp3: Option<i64>,
    #[serde(rename = "size_128mp3")]
    size_128mp3: Option<i64>,
}

/// QQ 音乐 file 大小字段 → 可用档位（从高到低）
fn tx_qualitys(file: Option<&TxFileRaw>) -> Vec<String> {
    let mut q = Vec::new();
    let Some(f) = file else { return q };
    if f.size_hires.unwrap_or(0) > 0 {
        q.push("flac24bit".to_string());
    }
    if f.size_flac.unwrap_or(0) > 0 {
        q.push("flac".to_string());
    }
    if f.size_320mp3.unwrap_or(0) > 0 {
        q.push("320k".to_string());
    }
    if f.size_128mp3.unwrap_or(0) > 0 {
        q.push("128k".to_string());
    }
    q
}

/// QQ音乐歌单详情（fcg_ucc_getcdinfo_byids_cp，songmid 取 mid、专辑封面由 mid 构造）
#[tauri::command]
pub(crate) async fn tx_playlist_detail(id: String) -> Result<PlaylistDetail, String> {
    let url = format!(
        "https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?type=1&json=1&utf8=1&onlysong=0&new_format=1&disstid={id}&loginUin=0&hostUin=0&format=json&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0"
    );
    // 该接口偶发瞬时失败（限流/负载均衡），重试 3 次带退避
    let mut try_num = 0;
    let data: TxListDetailResponse = loop {
        match kg_get_json(
            &url,
            &format!("https://y.qq.com/n/yqq/playsquare/{id}.html"),
            "QQ音乐歌单详情",
        )
        .await
        {
            Ok(d) => break d,
            Err(_) if try_num < 2 => {
                try_num += 1;
                std::thread::sleep(std::time::Duration::from_millis(400 * try_num as u64 + 150));
                continue;
            }
            Err(e) => return Err(format!("获取QQ音乐歌单详情失败：{e}")),
        }
    };
    if data.code != Some(0) {
        return Err("QQ音乐歌单详情接口返回异常".to_string());
    }
    let Some(cd) = data.cdlist.and_then(|l| l.into_iter().next()) else {
        return Err("QQ音乐歌单详情接口返回异常".to_string());
    };
    let info = PlaylistDetailInfo {
        name: cd.dissname.unwrap_or_default(),
        img: cd.logo,
        author: cd.nickname.filter(|s| !s.is_empty()),
    };
    let list = cd
        .songlist
        .unwrap_or_default()
        .into_iter()
        .filter_map(|raw| {
            let mid = raw.mid.filter(|m| !m.is_empty())?;
            let media_mid = raw.file.as_ref().and_then(|f| f.media_mid.clone());
            if media_mid.as_deref().unwrap_or("").is_empty() {
                return None;
            }
            let name = raw.title?;
            if name.trim().is_empty() {
                return None;
            }
            let artist = raw
                .singer
                .unwrap_or_default()
                .iter()
                .filter_map(|s| s.name.clone())
                .collect::<Vec<_>>()
                .join("、");
            let album_name = raw
                .album
                .as_ref()
                .and_then(|a| a.name.clone())
                .unwrap_or_default();
            let album_id = raw
                .album
                .as_ref()
                .and_then(|a| a.mid.clone())
                .filter(|s| !s.is_empty());
            // 封面由专辑/歌手 mid 构造（y.qq.com 图片 CDN 约定）
            let pic_url = album_id
                .as_ref()
                .map(|mid| format!("https://y.gtimg.cn/music/photo_new/T002R500x500M000{mid}.jpg"));
            Some(crate::online::OnlineTrack {
                source: "tx".to_string(),
                song_id: 0,
                hash: None,
                album_id,
                mid: Some(mid),
                str_media_mid: media_mid,
                copyright_id: None,
                name,
                artist,
                album: album_name,
                duration: raw.interval.map(|secs| secs as f64).unwrap_or(0.0),
                pic_url,
                qualitys: tx_qualitys(raw.file.as_ref()),
            })
        })
        .collect();
    Ok(PlaylistDetail { info, list })
}

#[derive(Deserialize)]
struct TxListDetailResponse {
    code: Option<i64>,
    cdlist: Option<Vec<TxCdRaw>>,
}

#[derive(Deserialize)]
struct TxCdRaw {
    songlist: Option<Vec<TxListSongRaw>>,
    dissname: Option<String>,
    logo: Option<String>,
    nickname: Option<String>,
}

/* ── 咪咕 ── */

const MG_REFERER: &str = "https://m.music.migu.cn/";

/// 咪咕 GET（固定 UA/channel/Referer 头）
async fn mg_get_json<T: serde::de::DeserializeOwned>(url: &str, label: &str) -> Result<T, String> {
    let mut hdrs = reqwest::header::HeaderMap::new();
    hdrs.insert(
        reqwest::header::USER_AGENT,
        reqwest::header::HeaderValue::from_static(
            "Mozilla/5.0 (iPhone; CPU iPhone OS 13_2_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/13.0.3 Mobile/15E148 Safari/604.1",
        ),
    );
    hdrs.insert(
        reqwest::header::REFERER,
        reqwest::header::HeaderValue::from_static(MG_REFERER),
    );
    hdrs.insert(
        reqwest::header::HeaderName::from_static("channel"),
        reqwest::header::HeaderValue::from_static("0146921"),
    );
    let resp = http_client()
        .get(url)
        .headers(hdrs)
        .send()
        .await
        .map_err(|e| format!("{label}请求失败：{e}"))?;
    if !resp.status().is_success() {
        return Err(format!("{label}接口返回 {}", resp.status()));
    }
    resp.json()
        .await
        .map_err(|e| format!("解析{label}失败：{e}"))
}

#[derive(Deserialize)]
struct MgTagResponse {
    code: Option<String>,
    data: Option<Vec<MgTagBlock>>,
}

#[derive(Deserialize)]
struct MgTagBlock {
    content: Option<Vec<MgTagCell>>,
}

#[derive(Deserialize)]
struct MgTagCell {
    texts: Option<Vec<String>>,
}

/// 咪咕歌单分类（musiclistplaza-taglist，texts 形如 [名称, id, …]）
#[tauri::command]
pub(crate) async fn mg_playlist_tags() -> Result<Vec<PlaylistTag>, String> {
    let url = "https://app.c.nf.migu.cn/pc/v1.0/template/musiclistplaza-taglist/release";
    let data: MgTagResponse = mg_get_json(url, "咪咕歌单分类")
        .await
        .map_err(|e| format!("获取咪咕歌单分类失败：{e}"))?;
    if data.code.as_deref() != Some("000000") {
        return Err("咪咕歌单分类接口返回异常".to_string());
    }
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for block in data.data.unwrap_or_default() {
        for cell in block.content.unwrap_or_default() {
            let texts = cell.texts.unwrap_or_default();
            let (Some(name), Some(id)) = (texts.first().cloned(), texts.get(1).cloned()) else {
                continue;
            };
            if name.trim().is_empty() || !seen.insert(id.clone()) {
                continue;
            }
            out.push(PlaylistTag { id, name });
        }
    }
    Ok(out)
}

#[derive(Deserialize)]
struct MgListResponse {
    code: Option<String>,
    data: Option<MgListData>,
}

#[derive(Deserialize)]
struct MgListData {
    #[serde(rename = "contentItemList")]
    content_item_list: Option<Vec<MgItemBlock>>,
    contents: Option<Vec<MgContentNode>>,
}

#[derive(Deserialize)]
struct MgItemBlock {
    #[serde(rename = "itemList")]
    item_list: Option<Vec<MgItemRaw>>,
}

#[derive(Deserialize)]
struct MgItemRaw {
    title: Option<String>,
    #[serde(rename = "subTitle")]
    sub_title: Option<String>,
    #[serde(rename = "imageUrl")]
    image_url: Option<String>,
    #[serde(rename = "logEvent")]
    log_event: Option<MgLogEvent>,
    #[serde(rename = "actionUrl")]
    action_url: Option<String>,
}

#[derive(Deserialize)]
struct MgLogEvent {
    #[serde(rename = "contentId")]
    content_id: Option<serde_json::Value>,
}

/// 旧版 contents 树的歌单节点（resType 2021）
#[derive(Deserialize)]
struct MgContentNode {
    contents: Option<Vec<MgContentNode>>,
    #[serde(rename = "resType")]
    res_type: Option<String>,
    #[serde(rename = "resId")]
    res_id: Option<serde_json::Value>,
    txt: Option<String>,
    img: Option<String>,
}

fn mg_playlist_id(raw: &MgItemRaw) -> Option<String> {
    if let Some(id) = raw
        .log_event
        .as_ref()
        .and_then(|l| l.content_id.clone())
        .and_then(|v| specialid_to_string(Some(v)))
    {
        return Some(id);
    }
    let action = raw.action_url.as_deref()?;
    let pos = action.find("id=")?;
    let id: String = action[pos + 3..]
        .chars()
        .take_while(|c| c.is_ascii_digit())
        .collect();
    (!id.is_empty()).then_some(id)
}

fn collect_mg_nodes(
    nodes: Vec<MgContentNode>,
    out: &mut Vec<PlaylistSummary>,
    seen: &mut std::collections::HashSet<String>,
) {
    for node in nodes {
        if let Some(children) = node.contents {
            collect_mg_nodes(children, out, seen);
        } else if node.res_type.as_deref() == Some("2021") {
            let Some(id) = specialid_to_string(node.res_id) else {
                continue;
            };
            if !seen.insert(id.clone()) {
                continue;
            }
            out.push(PlaylistSummary {
                id,
                name: node.txt.unwrap_or_default(),
                img: node.img,
                play_count: None,
                author: None,
                source: "mg".to_string(),
            });
        }
    }
}

/// 咪咕热门歌单（getMusicData；带分类时 listbytag）
#[tauri::command]
pub(crate) async fn mg_hot_playlists(
    page: Option<i64>,
    tag_id: Option<String>,
) -> Result<Vec<PlaylistSummary>, String> {
    let page = page.unwrap_or(1).max(1);
    let url = match tag_id.unwrap_or_default().trim().to_string() {
        tag if tag.is_empty() => format!(
            "https://app.c.nf.migu.cn/MIGUM2.0/v2.0/content/getMusicData.do?count=30&start={page}&templateVersion=5&type=1"
        ),
        tag => format!(
            "https://app.c.nf.migu.cn/pc/v1.0/template/musiclistplaza-listbytag/release?pageNumber={page}&templateVersion=2&tagId={}",
            crate::sources::percent_encode(&tag)
        ),
    };
    let data: MgListResponse = mg_get_json(&url, "咪咕歌单")
        .await
        .map_err(|e| format!("获取咪咕歌单失败：{e}"))?;
    if data.code.as_deref() != Some("000000") {
        return Err("咪咕歌单接口返回异常".to_string());
    }
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    if let Some(d) = data.data {
        for block in d.content_item_list.unwrap_or_default() {
            for raw in block.item_list.unwrap_or_default() {
                let Some(id) = mg_playlist_id(&raw) else {
                    continue;
                };
                if !seen.insert(id.clone()) {
                    continue;
                }
                let name = raw.title.unwrap_or_default();
                if name.trim().is_empty() {
                    continue;
                }
                out.push(PlaylistSummary {
                    id,
                    name,
                    img: raw.image_url,
                    play_count: None,
                    author: raw.sub_title.filter(|s| !s.is_empty()),
                    source: "mg".to_string(),
                });
            }
        }
        if let Some(contents) = d.contents {
            collect_mg_nodes(contents, &mut out, &mut seen);
        }
    }
    Ok(out)
}

#[derive(Deserialize)]
struct MgDetailResponse {
    code: Option<String>,
    data: Option<MgDetailData>,
}

#[derive(Deserialize)]
struct MgDetailData {
    #[serde(rename = "songList")]
    song_list: Option<Vec<MgSongRaw>>,
}

#[derive(Deserialize)]
struct MgSongRaw {
    #[serde(rename = "songId")]
    song_id: Option<serde_json::Value>,
    #[serde(rename = "copyrightId")]
    copyright_id: Option<String>,
    #[serde(rename = "songName")]
    song_name: Option<String>,
    album: Option<String>,
    #[serde(rename = "albumId")]
    album_id: Option<String>,
    /// 秒
    duration: Option<i64>,
    #[serde(rename = "singerList")]
    singer_list: Option<Vec<MgSingerRaw>>,
    img1: Option<String>,
    img2: Option<String>,
    img3: Option<String>,
    /// 可用音质列表（formatType：SQ=无损 / HQ=高品 / PQ=标准 / ZQ24=24bit 无损）
    #[serde(rename = "audioFormats")]
    audio_formats: Option<Vec<MgFormatRaw>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MgFormatRaw {
    format_type: Option<String>,
}

/// 咪咕 audioFormats → 可用档位（从高到低）
fn mg_qualitys(formats: Option<&[MgFormatRaw]>) -> Vec<String> {
    let mut q = Vec::new();
    if let Some(list) = formats {
        for f in list {
            match f.format_type.as_deref() {
                Some("ZQ24") => q.push("flac24bit".to_string()),
                Some("SQ") => q.push("flac".to_string()),
                Some("HQ") => q.push("320k".to_string()),
                Some("PQ") => q.push("128k".to_string()),
                _ => {}
            }
        }
    }
    q
}

#[derive(Deserialize)]
struct MgSingerRaw {
    name: Option<String>,
}

/// 咪咕歌单详情（MIGUM3.0 playlist/song + playlist 信息，并行请求）
#[tauri::command]
pub(crate) async fn mg_playlist_detail(id: String) -> Result<PlaylistDetail, String> {
    let song_url = format!(
        "https://app.c.nf.migu.cn/MIGUM3.0/resource/playlist/song/v2.0?pageNo=1&pageSize=50&playlistId={id}"
    );
    let info_url =
        format!("https://c.musicapp.migu.cn/MIGUM3.0/resource/playlist/v2.0?playlistId={id}");

    let song_res: Result<MgDetailResponse, String> = mg_get_json(&song_url, "咪咕歌单歌曲").await;
    let info_res: Result<serde_json::Value, String> = mg_get_json(&info_url, "咪咕歌单信息").await;
    let data = song_res.map_err(|e| format!("获取咪咕歌单详情失败：{e}"))?;
    if data.code.as_deref() != Some("000000") {
        return Err("咪咕歌单详情接口返回异常".to_string());
    }

    let mut info = PlaylistDetailInfo {
        name: String::new(),
        img: None,
        author: None,
    };
    if let Ok(v) = info_res {
        if let Some(d) = v.get("data") {
            info = PlaylistDetailInfo {
                name: d
                    .get("title")
                    .and_then(|x| x.as_str())
                    .unwrap_or("")
                    .to_string(),
                img: d
                    .get("imgItem")
                    .and_then(|i| i.get("img"))
                    .and_then(|x| x.as_str())
                    .map(|s| s.to_string()),
                author: d
                    .get("ownerName")
                    .and_then(|x| x.as_str())
                    .map(|s| s.to_string())
                    .filter(|s| !s.is_empty()),
            };
        }
    }

    let mut seen = std::collections::HashSet::new();
    let list: Vec<crate::online::OnlineTrack> = data
        .data
        .and_then(|d| d.song_list)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|raw| {
            let song_id = specialid_to_string(raw.song_id)?;
            let song_id: i64 = song_id.parse().unwrap_or(0);
            if song_id <= 0 || !seen.insert(song_id) {
                return None;
            }
            let name = raw.song_name.unwrap_or_default();
            if name.trim().is_empty() {
                return None;
            }
            let artist = raw
                .singer_list
                .unwrap_or_default()
                .iter()
                .filter_map(|s| s.name.clone())
                .collect::<Vec<_>>()
                .join("、");
            let mut pic_url = raw.img3.or(raw.img2).or(raw.img1);
            if let Some(img) = pic_url.as_mut() {
                if !img.starts_with("http") {
                    *img = format!("http://d.musicapp.migu.cn{img}");
                }
            }
            Some(crate::online::OnlineTrack {
                source: "mg".to_string(),
                song_id,
                hash: None,
                album_id: raw.album_id.filter(|s| !s.is_empty()),
                mid: None,
                str_media_mid: None,
                copyright_id: raw.copyright_id,
                name,
                artist,
                album: raw.album.unwrap_or_default(),
                duration: raw.duration.map(|secs| secs as f64).unwrap_or(0.0),
                pic_url,
                qualitys: mg_qualitys(raw.audio_formats.as_deref()),
            })
        })
        .collect();
    Ok(PlaylistDetail { info, list })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn format_play_count_formats_units() {
        assert_eq!(format_play_count(9999), "9999");
        assert_eq!(format_play_count(12345), "1.2万");
        assert_eq!(format_play_count(123456789), "1.2亿");
    }

    #[test]
    fn normalize_special_parses_raw() {
        let raw: KgSpecialRaw = serde_json::from_str(
            r#"{"specialid":"123","specialname":"怀旧金曲","imgurl":"http://img/{size}.jpg","play_count":54321,"nickname":"小编"}"#,
        )
        .unwrap();
        let pl = normalize_special(raw).unwrap();
        assert_eq!(pl.id, "123");
        assert_eq!(pl.name, "怀旧金曲");
        assert_eq!(pl.img.as_deref(), Some("http://img/240.jpg"));
        assert_eq!(pl.play_count.as_deref(), Some("5.4万"));
        assert_eq!(pl.author.as_deref(), Some("小编"));
        assert_eq!(pl.source, "kg");
    }

    #[test]
    fn normalize_special_skips_placeholder() {
        assert!(
            normalize_special(serde_json::from_str(r#"{"specialname":""}"#).unwrap()).is_none()
        );
        assert!(normalize_special(
            serde_json::from_str(r#"{"specialid":"x","specialname":" "}"#).unwrap()
        )
        .is_none());
    }

    #[test]
    fn normalize_special_song_parses_filename() {
        let raw: KgSpecialSongRaw = serde_json::from_str(
            r#"{"hash":"HASH9","filename":"周杰伦 - 晴天","album_id":"77","album_audio_id":888,"duration":269,"trans_param":{"union_cover":"http://img/{size}.jpg"}}"#,
        )
        .unwrap();
        let t = normalize_special_song(raw).unwrap();
        assert_eq!(t.source, "kg");
        assert_eq!(t.hash.as_deref(), Some("HASH9"));
        assert_eq!(t.artist, "周杰伦");
        assert_eq!(t.name, "晴天");
        assert_eq!(t.album_id.as_deref(), Some("77"));
        // special/song 的 duration 单位是秒，不做毫秒换算
        assert!((t.duration - 269.0).abs() < 1e-9);
        assert_eq!(t.pic_url.as_deref(), Some("http://img/240.jpg"));
    }

    #[test]
    fn normalize_special_song_handles_missing_parts() {
        // 无 " - " 分隔：整串当歌名；缺 hash 丢弃
        let raw: KgSpecialSongRaw =
            serde_json::from_str(r#"{"hash":"H","filename":"纯音乐"}"#).unwrap();
        let t = normalize_special_song(raw).unwrap();
        assert_eq!(t.artist, "");
        assert_eq!(t.name, "纯音乐");
        assert!(
            normalize_special_song(serde_json::from_str(r#"{"filename":"无名"}"#).unwrap())
                .is_none()
        );
    }

    #[test]
    fn kg_tags_parses_hot_tag() {
        let json = r#"{"status":1,"data":{"hotTag":{"status":1,"data":{"a":{"special_id":"11","special_name":"流行"},"b":{"special_id":"22","special_name":"DJ"}}}}}"#;
        let data: KgTagsResponse = serde_json::from_str(json).unwrap();
        let hot = data.data.and_then(|d| d.hot_tag).unwrap();
        let mut out = Vec::new();
        for value in hot.data.unwrap().values() {
            let entry: KgTagEntry = serde_json::from_value(value.clone()).unwrap();
            out.push(PlaylistTag {
                id: specialid_to_string(entry.special_id).unwrap(),
                name: entry.special_name.unwrap(),
            });
        }
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].name, "流行");
    }
}

#[test]
fn wy_track_to_online_parses_dt_ms() {
    let raw: WyTrackRaw = serde_json::from_str(
            r#"{"id":123,"name":"晴天","dt":269000,"ar":[{"name":"周杰伦"}],"al":{"id":77,"name":"叶惠美","picUrl":"http://p1.music.126.net/a.jpg"}}"#,
        )
        .unwrap();
    let t = wy_track_to_online(raw).unwrap();
    assert_eq!(t.source, "wy");
    assert_eq!(t.song_id, 123);
    assert_eq!(t.artist, "周杰伦");
    assert_eq!(t.album_id.as_deref(), Some("77"));
    // 网易云 dt 为毫秒 → 秒
    assert!((t.duration - 269.0).abs() < 1e-9);
    assert_eq!(t.pic_url.as_deref(), Some("http://p1.music.126.net/a.jpg"));
}

#[test]
fn wy_playlist_detail_response_parses() {
    let json = r#"{"code":200,"playlist":{"name":"测试歌单","coverImgUrl":"http://img/x.jpg","creator":{"nickname":"小编"},"tracks":[{"id":1,"name":"歌1","dt":100000}],"trackIds":[{"id":1},{"id":2}]}}"#;
    let resp: WyDetailResponse = serde_json::from_str(json).unwrap();
    let pl = resp.playlist.unwrap();
    assert_eq!(pl.name.as_deref(), Some("测试歌单"));
    assert_eq!(pl.tracks.unwrap().len(), 1);
    assert_eq!(pl.track_ids.unwrap().len(), 2);
}

#[test]
fn percent_decode_decodes_utf8() {
    assert_eq!(percent_decode("hello"), "hello");
    assert_eq!(percent_decode("%E6%99%B4%E5%A4%A9"), "晴天");
    assert_eq!(percent_decode("a+b"), "a+b"); // + 不解码为空格（与 encodeURIComponent 一致）
    assert_eq!(percent_decode("%E4%B8%8D%E5%AE%8C%E6%95%B4%"), "不完整%");
}

#[test]
fn kw_playlist_detail_response_parses() {
    let json = r#"{"result":"ok","title":"酷我歌单","pic":"http://img/x.jpg","uname":"作者","musiclist":[{"id":555,"name":"%E6%99%B4%E5%A4%A9","artist":"%E5%91%A8%E6%9D%B0%E4%BC%A6","album":"%E5%8F%B6%E6%83%A0%E7%BE%8E","albumid":9,"duration":269}]}"#;
    let data: KwListDetailResponse = serde_json::from_str(json).unwrap();
    assert_eq!(data.result.as_deref(), Some("ok"));
    let raw = data.musiclist.unwrap().remove(0);
    // 名称 URL 解码 + duration 秒
    assert_eq!(percent_decode(raw.name.as_deref().unwrap()), "晴天");
    assert_eq!(percent_decode(raw.artist.as_deref().unwrap()), "周杰伦");
    assert_eq!(raw.duration, Some(269));
}

#[test]
fn tx_track_mid_and_media_mid_parsed() {
    let json = r#"{"code":0,"cdlist":[{"dissname":"QQ歌单","logo":"http://img/l.jpg","nickname":"作者","songlist":[{"mid":"0039MnYb0qxYhV","title":"晴天","interval":269,"singer":[{"name":"周杰伦"}],"album":{"name":"叶惠美","mid":"003OUlho4HjRHy"},"file":{"media_mid":"0039MnYb0qxYhV"}}]}]}"#;
    let data: TxListDetailResponse = serde_json::from_str(json).unwrap();
    let cd = data.cdlist.unwrap().remove(0);
    let raw = cd.songlist.unwrap().remove(0);
    assert_eq!(raw.mid.as_deref(), Some("0039MnYb0qxYhV"));
    assert_eq!(
        raw.file.as_ref().and_then(|f| f.media_mid.as_deref()),
        Some("0039MnYb0qxYhV")
    );
    assert_eq!(raw.interval, Some(269));
    // 专辑封面由 mid 构造
    let mid = raw.album.as_ref().and_then(|a| a.mid.as_deref()).unwrap();
    assert_eq!(
        format!("https://y.gtimg.cn/music/photo_new/T002R500x500M000{mid}.jpg"),
        "https://y.gtimg.cn/music/photo_new/T002R500x500M000003OUlho4HjRHy.jpg"
    );
}

#[test]
fn mg_playlist_song_parses() {
    let json = r#"{"code":"000000","data":{"songList":[{"songId":"12345","copyrightId":"60040110000001","songName":"晴天","album":"叶惠美","albumId":"100000","duration":269,"singerList":[{"name":"周杰伦"}],"img3":"/img/a.jpg"}]}}"#;
    let data: MgDetailResponse = serde_json::from_str(json).unwrap();
    let raw = data.data.unwrap().song_list.unwrap().remove(0);
    assert_eq!(raw.song_name.as_deref(), Some("晴天"));
    assert_eq!(raw.copyright_id.as_deref(), Some("60040110000001"));
    // 相对封面路径补前缀
    let img = raw.img3.unwrap();
    let full = if img.starts_with("http") {
        img
    } else {
        format!("http://d.musicapp.migu.cn{img}")
    };
    assert_eq!(full, "http://d.musicapp.migu.cn/img/a.jpg");
}

#[test]
fn mg_playlist_id_from_log_event() {
    let raw: MgItemRaw =
        serde_json::from_str(r#"{"title":"歌单","logEvent":{"contentId":"999"}}"#).unwrap();
    assert_eq!(mg_playlist_id(&raw).as_deref(), Some("999"));
    let raw2: MgItemRaw =
        serde_json::from_str(r#"{"title":"歌单","actionUrl":"https://x/?id=888&t=1"}"#).unwrap();
    assert_eq!(mg_playlist_id(&raw2).as_deref(), Some("888"));
    let raw3: MgItemRaw = serde_json::from_str(r#"{"title":"无id"}"#).unwrap();
    assert!(mg_playlist_id(&raw3).is_none());
}

/* ── 音质档位解析 ── */

#[test]
fn wy_track_qualitys_from_size_objects() {
    // hr/sq/h/l 对象存在即对应档位可用
    let raw: WyTrackRaw = serde_json::from_str(
        r#"{"id":123,"name":"晴天","dt":269000,"sq":{"size":27401646},"h":{"size":9550125},"l":{"size":3820077}}"#,
    )
    .unwrap();
    let t = wy_track_to_online(raw).unwrap();
    assert_eq!(t.qualitys, vec!["flac", "320k", "128k"]);

    let only_128: WyTrackRaw =
        serde_json::from_str(r#"{"id":124,"name":"只有标准","l":{"size":1000}}"#).unwrap();
    assert_eq!(wy_track_to_online(only_128).unwrap().qualitys, vec!["128k"]);

    // 无音质字段 → 空（前端不显示徽标）
    let none: WyTrackRaw = serde_json::from_str(r#"{"id":125,"name":"无音质"}"#).unwrap();
    assert!(wy_track_to_online(none).unwrap().qualitys.is_empty());
}

#[test]
fn kg_special_song_qualitys_parsed() {
    let raw: KgSpecialSongRaw = serde_json::from_str(
        r#"{"hash":"H1","filename":"周杰伦 - 晴天","duration":269,"filesize":3953602,"320filesize":9000000,"sqfilesize":28908383}"#,
    )
    .unwrap();
    let t = normalize_special_song(raw).unwrap();
    assert_eq!(t.qualitys, vec!["flac", "320k", "128k"]);

    let only_128: KgSpecialSongRaw =
        serde_json::from_str(r#"{"hash":"H2","filename":"只有标准","filesize":1000}"#).unwrap();
    assert_eq!(
        normalize_special_song(only_128).unwrap().qualitys,
        vec!["128k"]
    );
}

#[test]
fn kw_qualitys_parses_n_minfo() {
    // 传统档位串
    assert_eq!(
        kw_qualitys(Some("level:ff,bitrate:2000,format:flac,size:20.38Mb;level:p,bitrate:320,format:mp3,size:9.60Mb;level:h,bitrate:128,format:mp3,size:3.80Mb")),
        vec!["flac", "320k", "128k"]
    );
    // 24bit 无损档（hr/4000）与特殊格式（dtsx/zpga 等）共存时只取标准档位
    assert_eq!(
        kw_qualitys(Some("level:dtsx,bitrate:25000,format:mmp4,size:4.10Mb;level:hr,bitrate:4000,format:flac,size:50.00Mb;level:p,bitrate:320,format:mp3,size:9.60Mb")),
        vec!["flac24bit", "320k"]
    );
    assert!(kw_qualitys(None).is_empty());
    assert!(kw_qualitys(Some("")).is_empty());
}

#[test]
fn tx_qualitys_parses_file_sizes() {
    let f: TxFileRaw = serde_json::from_str(
        r#"{"media_mid":"m1","size_128mp3":3452540,"size_320mp3":8630704,"size_flac":44537284,"size_hires":0}"#,
    )
    .unwrap();
    assert_eq!(tx_qualitys(Some(&f)), vec!["flac", "320k", "128k"]);

    let hires: TxFileRaw = serde_json::from_str(
        r#"{"media_mid":"m2","size_128mp3":1,"size_hires":99999999}"#,
    )
    .unwrap();
    assert_eq!(tx_qualitys(Some(&hires)), vec!["flac24bit", "128k"]);

    assert!(tx_qualitys(None).is_empty());
}

#[test]
fn mg_qualitys_parses_audio_formats() {
    let raw: MgSongRaw = serde_json::from_str(
        r#"{"songId":"123","songName":"x","audioFormats":[{"formatType":"SQ"},{"formatType":"HQ"},{"formatType":"PQ"}]}"#,
    )
    .unwrap();
    assert_eq!(mg_qualitys(raw.audio_formats.as_deref()), vec!["flac", "320k", "128k"]);

    let zq24: MgSongRaw = serde_json::from_str(
        r#"{"songId":"124","songName":"y","audioFormats":[{"formatType":"ZQ24"},{"formatType":"PQ"}]}"#,
    )
    .unwrap();
    assert_eq!(mg_qualitys(zq24.audio_formats.as_deref()), vec!["flac24bit", "128k"]);

    let none: MgSongRaw = serde_json::from_str(r#"{"songId":"125","songName":"z"}"#).unwrap();
    assert!(mg_qualitys(none.audio_formats.as_deref()).is_empty());
}
