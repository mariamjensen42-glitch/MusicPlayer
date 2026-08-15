use cipher::block_padding::Pkcs7;
use cipher::{BlockEncrypt, KeyInit};
use reqwest::Url;
use serde::{Deserialize, Serialize};

/// 在线歌词候选结果（与前端 LyricCandidate 对应）
#[derive(Serialize)]
pub(crate) struct LyricCandidate {
    id: i64,
    name: String,
    artist: String,
    album: String,
}

/// 在线歌词原始文本（与前端 OnlineLyric 对应）
#[derive(Serialize)]
pub(crate) struct OnlineLyric {
    /// 主歌词（LRC 文本）
    lyric: String,
    /// 翻译歌词（LRC 文本，可能为空）
    tlyric: String,
    /// 逐字时间轴 YRC 文本（可能为空；行为 `[起始毫秒,持续毫秒]正文`）
    yrc: String,
    /// 来源："netease"（网易云）| "kugou"（酷狗）
    source: String,
}

const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

fn http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

/* ── 网易云 eapi 签名（移植自 lx-music-desktop wy/utils/crypto.js） ── */

const EAPI_KEY: &[u8] = b"e82ckenh8dichen8";

/// 生成 `/eapi/*` 网关的 `{ params }` 表单体：
/// MD5 拼接摘要 → `url-36cd479b6b5-json-36cd479b6b5-digest` → AES-128-ECB(PKCS7) → 大写十六进制
pub(crate) fn eapi_params(url: &str, object: &serde_json::Value) -> String {
    let text = object.to_string();
    let message = format!("nobody{url}use{text}md5forencrypt");
    let digest = format!("{:x}", md5::compute(message.as_bytes()));
    let data = format!("{url}-36cd479b6b5-{text}-36cd479b6b5-{digest}");

    let cipher = aes::Aes128::new_from_slice(EAPI_KEY).expect("AES-128 密钥必须为 16 字节");
    let encrypted = cipher.encrypt_padded_vec::<Pkcs7>(data.as_bytes());
    encrypted.iter().map(|b| format!("{b:02X}")).collect()
}

/* ── 搜索 ── */

#[derive(Deserialize)]
struct WySearchResponse {
    result: Option<WySearchResult>,
}

#[derive(Deserialize)]
struct WySearchResult {
    songs: Vec<WySearchSong>,
}

#[derive(Deserialize)]
struct WySearchSong {
    id: Option<i64>,
    name: Option<String>,
    artists: Option<Vec<WyArtist>>,
    album: Option<WyAlbum>,
}

#[derive(Deserialize)]
struct WyArtist {
    name: Option<String>,
}

#[derive(Deserialize)]
struct WyAlbum {
    name: Option<String>,
}

/// 网易云公开搜索接口（无需签名）：按 歌曲名(+歌手) 返回前 5 个候选
async fn wy_search(query: &str) -> Result<Vec<LyricCandidate>, String> {
    let mut url = Url::parse("https://music.163.com/api/search/get/web")
        .map_err(|e| format!("搜索地址无效：{e}"))?;
    url.query_pairs_mut()
        .append_pair("csrf_token", "")
        .append_pair("s", query)
        .append_pair("type", "1")
        .append_pair("limit", "5")
        .append_pair("offset", "0");

    let resp = http_client()
        .get(url)
        .header("User-Agent", UA)
        .send()
        .await
        .map_err(|e| format!("搜索歌词失败：{e}"))?;
    if !resp.status().is_success() {
        return Err(format!("搜索接口返回 {}", resp.status()));
    }

    let data: WySearchResponse = resp
        .json()
        .await
        .map_err(|e| format!("解析搜索结果失败：{e}"))?;

    let mut out = Vec::new();
    if let Some(result) = data.result {
        for song in result.songs {
            // 过滤无 id 的占位条目（新版接口偶发 id: 0）
            let Some(id) = song.id.filter(|&id| id > 0) else {
                continue;
            };
            let name = song.name.unwrap_or_default();
            if name.trim().is_empty() {
                continue;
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
            out.push(LyricCandidate {
                id,
                name,
                artist,
                album,
            });
        }
    }
    Ok(out)
}

/* ── 歌词获取 ── */

#[derive(Deserialize)]
struct WyLyricPayload {
    code: Option<i64>,
    lrc: Option<WyLyricText>,
    tlyric: Option<WyLyricText>,
    yrc: Option<WyLyricText>,
}

#[derive(Deserialize)]
struct WyLyricText {
    lyric: Option<String>,
}

fn payload_to_lyric(payload: &WyLyricPayload) -> OnlineLyric {
    OnlineLyric {
        lyric: payload
            .lrc
            .as_ref()
            .and_then(|l| l.lyric.clone())
            .unwrap_or_default(),
        tlyric: payload
            .tlyric
            .as_ref()
            .and_then(|l| l.lyric.clone())
            .unwrap_or_default(),
        yrc: payload
            .yrc
            .as_ref()
            .and_then(|l| l.lyric.clone())
            .unwrap_or_default(),
        source: "netease".to_string(),
    }
}

/// 判断文本是否含 LRC 时间戳行（`[mm:ss` 或 `[ms,ms`），用于确认逐字 YRC 可用
fn looks_like_lrc(text: &str) -> bool {
    text.lines()
        .any(|line| match line.trim_start().strip_prefix('[') {
            None => false,
            Some(after) => {
                let mut digits = 0;
                for c in after.chars() {
                    if c.is_ascii_digit() {
                        digits += 1;
                    } else {
                        return (c == ':' || c == ',') && digits >= 1;
                    }
                }
                false
            }
        })
}

/// eapi 歌词是否可用：拒绝新版接口的 JSON 词格（`{"c":[...]}`），
/// 接受标准 LRC、无时间戳纯文本与逐字 YRC
fn lyric_usable(lyric: &OnlineLyric) -> bool {
    if looks_like_lrc(&lyric.yrc) {
        return true;
    }
    let text = lyric.lyric.trim();
    !text.is_empty() && !text.starts_with('{')
}

/// eapi 歌词接口（POST + 签名）：优先返回含逐字时间轴（yrc）的增强歌词
async fn wy_lyric_eapi(song_id: i64) -> Result<OnlineLyric, String> {
    let api_path = "/api/song/lyric/v1";
    let payload = serde_json::json!({
        "id": song_id,
        "cp": false,
        "tv": 0, "lv": 0, "rv": 0, "kv": 0,
        "yv": 0, "ytv": 0, "yrv": 0,
    });
    let params = eapi_params(api_path, &payload);

    let resp = http_client()
        .post("https://interface3.music.163.com/eapi/song/lyric/v1")
        .header("User-Agent", UA)
        .header("Origin", "https://music.163.com")
        .header("Content-Type", "application/x-www-form-urlencoded")
        .form(&[("params", params.as_str())])
        .send()
        .await
        .map_err(|e| format!("请求网易云歌词失败：{e}"))?;
    if !resp.status().is_success() {
        return Err(format!("歌词接口返回 {}", resp.status()));
    }

    let data: WyLyricPayload = resp
        .json()
        .await
        .map_err(|e| format!("解析歌词响应失败：{e}"))?;
    if data.code != Some(200) {
        return Err(format!("歌词接口返回错误码 {:?}", data.code));
    }
    let lyric = payload_to_lyric(&data);
    if lyric.lyric.trim().is_empty() && lyric.yrc.trim().is_empty() {
        return Err("该歌曲暂无歌词".to_string());
    }
    if !lyric_usable(&lyric) {
        return Err("歌词为不可解析格式，退回公开接口".to_string());
    }
    Ok(lyric)
}

/// 公开歌词接口（GET，无需签名）：返回标准 LRC + 翻译
async fn wy_lyric_classic(song_id: i64) -> Result<OnlineLyric, String> {
    let mut url = Url::parse("https://music.163.com/api/song/lyric")
        .map_err(|e| format!("歌词地址无效：{e}"))?;
    url.query_pairs_mut()
        .append_pair("os", "pc")
        .append_pair("id", &song_id.to_string())
        .append_pair("lv", "-1")
        .append_pair("kv", "-1")
        .append_pair("tv", "-1");

    let resp = http_client()
        .get(url)
        .header("User-Agent", UA)
        .send()
        .await
        .map_err(|e| format!("请求网易云歌词失败：{e}"))?;
    if !resp.status().is_success() {
        return Err(format!("歌词接口返回 {}", resp.status()));
    }

    let data: WyLyricPayload = resp
        .json()
        .await
        .map_err(|e| format!("解析歌词响应失败：{e}"))?;
    let lyric = payload_to_lyric(&data);
    if lyric.lyric.trim().is_empty() {
        return Err("该歌曲暂无歌词".to_string());
    }
    Ok(lyric)
}

/* ── 酷狗（krc 逐字歌词 + 内嵌翻译） ── */

const KG_HEADERS: [(&str, &str); 3] = [
    ("KG-RC", "1"),
    ("KG-THash", "expand_search_manager.cpp:852736169:451"),
    ("User-Agent", "KuGou2012-9020-ExpandSearchManager"),
];

fn kg_header_map() -> reqwest::header::HeaderMap {
    use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
    let mut map = HeaderMap::new();
    for (k, v) in KG_HEADERS {
        if let (Ok(k), Ok(v)) = (
            HeaderName::from_bytes(k.as_bytes()),
            HeaderValue::from_str(v),
        ) {
            map.insert(k, v);
        }
    }
    map
}

/// krc 解密滚动 key（移植自 lx-music common/utils/lyricUtils/kg.ts）
const KG_KRC_KEY: [u8; 16] = [
    0x40, 0x47, 0x61, 0x77, 0x5e, 0x32, 0x74, 0x47, 0x51, 0x36, 0x31, 0x2d, 0xce, 0xd2, 0x6e, 0x69,
];

#[derive(Deserialize)]
struct KgSongSearchResp {
    data: Option<KgSongSearchData>,
}

#[derive(Deserialize)]
struct KgSongSearchData {
    lists: Vec<KgSong>,
}

#[derive(Deserialize)]
struct KgSong {
    #[serde(rename = "FileHash")]
    file_hash: Option<String>,
    #[serde(rename = "SongName")]
    song_name: Option<String>,
    #[serde(rename = "SingerName")]
    #[allow(dead_code)] // 仅在联网 e2e 测试中用于打印
    singer_name: Option<String>,
    #[serde(rename = "Duration")]
    duration: Option<i64>,
}

#[derive(Deserialize)]
struct KgLyricSearchResp {
    candidates: Option<Vec<KgLyricCandidate>>,
}

#[derive(Deserialize)]
struct KgLyricCandidate {
    /// 酷狗返回字符串数字 id
    id: Option<String>,
    accesskey: Option<String>,
    krctype: Option<i64>,
    contenttype: Option<i64>,
}

#[derive(Deserialize)]
struct KgDownloadResp {
    fmt: Option<String>,
    content: Option<String>,
}

/// 去掉搜索结果里的 `<em>` 高亮标签
fn strip_em(s: &str) -> String {
    s.replace("<em>", "").replace("</em>", "")
}

/// 毫秒 → `[mm:ss.mmm]` LRC 时间戳
fn format_lrc_ms(ms: i64) -> String {
    let ms = ms.max(0);
    let m = ms / 60000;
    let s = (ms / 1000) % 60;
    let ms_part = ms % 1000;
    format!("[{m:02}:{s:02}.{ms_part:03}]")
}

/// krc 解密：base64 → 去 4 字节头 → XOR 滚动 key → zlib 解压。
/// 行 `[起始ms,持续ms]<偏移ms,时长ms,0>字...` 转成标准 LRC 时间戳并保留内联逐字标记；
/// `[language:base64json]` 里 type===1 的块是翻译，逐行配对生成 tlyric。
fn kg_decode_krc(content: &str) -> Result<(String, Option<String>), String> {
    use base64::Engine;
    let raw = base64::engine::general_purpose::STANDARD
        .decode(content)
        .map_err(|e| format!("krc base64 解码失败：{e}"))?;
    if raw.len() <= 4 {
        return Err("krc 内容过短".to_string());
    }
    let mut body = raw[4..].to_vec();
    for (i, b) in body.iter_mut().enumerate() {
        *b ^= KG_KRC_KEY[i % 16];
    }

    let mut decoder = flate2::read::ZlibDecoder::new(body.as_slice());
    let mut text = String::new();
    std::io::Read::read_to_string(&mut decoder, &mut text)
        .map_err(|e| format!("krc 解压失败：{e}"))?;
    text = text.replace('\r', "");

    // 去掉 `[id:$xxx]` 头部（含之前的所有标签行）
    if let Some(pos) = text.find("[id:$") {
        if let Some(rest) = text[pos..].split_once('\n') {
            text = rest.1.to_string();
        }
    }

    // 翻译块：`[language:base64json]` → content[].type===1 的 lyricContent 行
    let mut tlyric_lines: Option<Vec<String>> = None;
    if let Some(start) = text.find("[language:") {
        if let Some(end) = text[start..].find("]\n") {
            let b64 = text[start + "[language:".len()..start + end].to_string();
            text.replace_range(start..start + end + 2, "");
            let json_bytes = base64::engine::general_purpose::STANDARD
                .decode(b64.as_str())
                .unwrap_or_default();
            if let Ok(value) =
                serde_json::from_str::<serde_json::Value>(&String::from_utf8_lossy(&json_bytes))
            {
                let mut lines = Vec::new();
                if let Some(content) = value.get("content").and_then(|c| c.as_array()) {
                    for item in content {
                        if item.get("type").and_then(|t| t.as_i64()) != Some(1) {
                            continue;
                        }
                        if let Some(lyric) = item.get("lyricContent").and_then(|l| l.as_array()) {
                            lines = lyric
                                .iter()
                                .map(|g| {
                                    g.as_array()
                                        .map(|arr| {
                                            arr.iter()
                                                .filter_map(|x| x.as_str())
                                                .collect::<String>()
                                        })
                                        .unwrap_or_default()
                                })
                                .collect();
                        }
                    }
                }
                tlyric_lines = Some(lines);
            }
        }
    }

    let mut lrc_lines: Vec<String> = Vec::new();
    let mut tlrc_lines: Vec<String> = Vec::new();
    let mut idx = 0usize;
    for line in text.lines() {
        let Some(rest) = line.strip_prefix('[') else {
            continue;
        };
        let Some(comma) = rest.find(',') else {
            continue;
        };
        let Ok(start_ms) = rest[..comma].parse::<i64>() else {
            continue;
        };
        let Some(close) = line.find(']') else {
            continue;
        };
        let body = &line[close + 1..];
        if body.is_empty() {
            continue;
        }
        let tag = format_lrc_ms(start_ms);
        lrc_lines.push(format!("{tag}{body}"));
        if let Some(tl) = &tlyric_lines {
            tlrc_lines.push(format!("{tag}{}", tl.get(idx).cloned().unwrap_or_default()));
        }
        idx += 1;
    }

    let lyric = lrc_lines.join("\n");
    if lyric.trim().is_empty() {
        return Err("该歌曲暂无歌词".to_string());
    }
    let tlyric = if tlrc_lines.is_empty() {
        None
    } else {
        Some(tlrc_lines.join("\n"))
    };
    Ok((lyric, tlyric))
}

/// 酷狗歌曲搜索（song_search_v2）：返回候选的 FileHash，供歌词搜索精确定位
async fn kg_song_search(keyword: &str) -> Result<Vec<KgSong>, String> {
    let mut url = Url::parse("https://songsearch.kugou.com/song_search_v2")
        .map_err(|e| format!("酷狗搜索地址无效：{e}"))?;
    url.query_pairs_mut()
        .append_pair("keyword", keyword)
        .append_pair("page", "1")
        .append_pair("pagesize", "5")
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
    let data: KgSongSearchResp = resp
        .json()
        .await
        .map_err(|e| format!("解析酷狗搜索失败：{e}"))?;
    Ok(data.data.map(|d| d.lists).unwrap_or_default())
}

/// 酷狗歌词搜索：按 歌名+hash+时长 找歌词候选
async fn kg_search_lyric(
    name: &str,
    hash: &str,
    duration_ms: i64,
) -> Result<Option<(i64, String, String)>, String> {
    let mut url = Url::parse("https://lyrics.kugou.com/search")
        .map_err(|e| format!("酷狗歌词地址无效：{e}"))?;
    url.query_pairs_mut()
        .append_pair("ver", "1")
        .append_pair("man", "yes")
        .append_pair("client", "pc")
        .append_pair("keyword", name)
        .append_pair("hash", hash)
        .append_pair("timelength", &duration_ms.to_string())
        .append_pair("lrctxt", "1");

    let resp = http_client()
        .get(url)
        .headers(kg_header_map())
        .send()
        .await
        .map_err(|e| format!("酷狗歌词搜索失败：{e}"))?;
    if !resp.status().is_success() {
        return Err(format!("酷狗歌词搜索返回 {}", resp.status()));
    }
    let data: KgLyricSearchResp = resp
        .json()
        .await
        .map_err(|e| format!("解析酷狗歌词搜索失败：{e}"))?;
    let Some(cand) = data.candidates.and_then(|c| c.into_iter().next()) else {
        return Ok(None);
    };
    let Some(id) = cand.id.as_deref().and_then(|s| s.parse::<i64>().ok()) else {
        return Ok(None);
    };
    if id <= 0 {
        return Ok(None);
    }
    // krctype=1 且非纯音乐(contenttype!=1) 时用 krc（逐字），否则用 lrc
    let fmt = if cand.krctype == Some(1) && cand.contenttype != Some(1) {
        "krc"
    } else {
        "lrc"
    };
    Ok(Some((
        id,
        cand.accesskey.unwrap_or_default(),
        fmt.to_string(),
    )))
}

/// 酷狗歌词下载并解密
async fn kg_download_lyric(id: i64, accesskey: &str, fmt: &str) -> Result<OnlineLyric, String> {
    let mut url = Url::parse("https://lyrics.kugou.com/download")
        .map_err(|e| format!("酷狗下载地址无效：{e}"))?;
    url.query_pairs_mut()
        .append_pair("ver", "1")
        .append_pair("client", "pc")
        .append_pair("id", &id.to_string())
        .append_pair("accesskey", accesskey)
        .append_pair("fmt", fmt)
        .append_pair("charset", "utf8");

    let resp = http_client()
        .get(url)
        .headers(kg_header_map())
        .send()
        .await
        .map_err(|e| format!("酷狗歌词下载失败：{e}"))?;
    if !resp.status().is_success() {
        return Err(format!("酷狗歌词下载返回 {}", resp.status()));
    }
    let data: KgDownloadResp = resp
        .json()
        .await
        .map_err(|e| format!("解析酷狗歌词下载失败：{e}"))?;
    let content = data.content.ok_or("该歌曲暂无歌词")?;

    if data.fmt.as_deref() == Some("krc") {
        let (lyric, tlyric) = kg_decode_krc(&content)?;
        return Ok(OnlineLyric {
            lyric,
            tlyric: tlyric.unwrap_or_default(),
            yrc: String::new(),
            source: "kugou".to_string(),
        });
    }

    use base64::Engine;
    let lyric = String::from_utf8_lossy(
        &base64::engine::general_purpose::STANDARD
            .decode(&content)
            .map_err(|e| format!("lrc base64 解码失败：{e}"))?,
    )
    .into_owned();
    if lyric.trim().is_empty() {
        return Err("该歌曲暂无歌词".to_string());
    }
    Ok(OnlineLyric {
        lyric,
        tlyric: String::new(),
        yrc: String::new(),
        source: "kugou".to_string(),
    })
}

/* ── 命令 ── */

/// 按网易云歌曲 id 获取歌词：先 eapi（含逐字 YRC），失败/不可解析再退回公开接口
async fn wy_lyric_for_id(song_id: i64) -> Result<OnlineLyric, String> {
    if let Ok(lyric) = wy_lyric_eapi(song_id).await {
        if lyric_usable(&lyric) {
            return Ok(lyric);
        }
    }
    let lyric = wy_lyric_classic(song_id).await?;
    if !lyric_usable(&lyric) {
        return Err("该歌曲暂无歌词".to_string());
    }
    Ok(lyric)
}

/// 候选打分：标题完全匹配 > 标题包含 > 歌手精确 > 歌手包含（与旧前端 pickCandidate 一致）
fn pick_wy_candidate<'a>(
    list: &'a [LyricCandidate],
    title: &str,
    artist: &str,
) -> Option<&'a LyricCandidate> {
    let norm = |s: &str| {
        s.trim()
            .to_lowercase()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
    };
    let t = norm(title);
    let a = norm(artist);
    let score = |c: &LyricCandidate| {
        let name = norm(&c.name);
        let ar = norm(&c.artist);
        (if name == t {
            2
        } else if name.contains(&t) {
            1
        } else {
            0
        }) + (if !a.is_empty() && ar == a {
            2
        } else if !a.is_empty() && ar.contains(&a) {
            1
        } else {
            0
        })
    };
    list.iter().max_by_key(|c| score(c))
}

/// 多平台在线歌词（逐字优先）：网易云逐字 YRC → 酷狗 krc 逐字 → 网易云普通 LRC 兜底。
/// 网易云只有普通 LRC（无逐字时间轴）时不直接采用，先试酷狗（krc 一定含逐字标记）。
#[tauri::command]
pub(crate) async fn fetch_online_lyric(
    title: String,
    artist: Option<String>,
    duration: f64,
) -> Result<OnlineLyric, String> {
    let title = title.trim();
    let artist = artist
        .map(|a| a.trim().to_string())
        .filter(|a| !a.is_empty() && !a.eq_ignore_ascii_case("未知艺术家"))
        .unwrap_or_default();

    // 网易云：仅当拿到逐字 YRC 时直接用；普通 LRC 暂存为兜底
    let mut netease_fallback: Option<OnlineLyric> = None;
    let query = if artist.is_empty() {
        title.to_string()
    } else {
        format!("{artist} {title}")
    };
    if !query.is_empty() {
        if let Ok(candidates) = wy_search(&query).await {
            if let Some(hit) = pick_wy_candidate(&candidates, title, &artist) {
                if let Ok(lyric) = wy_lyric_for_id(hit.id).await {
                    if !lyric.yrc.trim().is_empty() {
                        return Ok(lyric);
                    }
                    netease_fallback = Some(lyric);
                }
            }
        }
    }

    // 酷狗（krc 逐字 + 翻译）；搜索失败不中断，走网易云兜底
    let duration_ms = (duration * 1000.0).max(0.0) as i64;
    let songs = kg_song_search(title).await.unwrap_or_default();
    let mut last_err = String::from("未找到在线歌词");
    for song in songs {
        let Some(hash) = song.file_hash else { continue };
        let name = strip_em(song.song_name.as_deref().unwrap_or(title));
        let dur = song.duration.unwrap_or(duration_ms);
        match kg_search_lyric(&name, &hash, dur).await {
            Ok(Some((id, accesskey, fmt))) => match kg_download_lyric(id, &accesskey, &fmt).await {
                Ok(lyric) => return Ok(lyric),
                Err(e) => last_err = e,
            },
            Ok(None) => {}
            Err(e) => last_err = e,
        }
    }

    // 兜底：网易云普通 LRC（无逐字时间轴，前端按行时长估算高亮）
    if let Some(lyric) = netease_fallback {
        return Ok(lyric);
    }
    Err(last_err)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// eapi 签名结果与参考实现（Node crypto）逐字节一致
    #[test]
    fn eapi_params_matches_reference() {
        let payload = serde_json::json!({
            "id": 186016, "cp": false,
            "tv": 0, "lv": 0, "rv": 0, "kv": 0,
            "yv": 0, "ytv": 0, "yrv": 0,
        });
        let got = eapi_params("/api/song/lyric/v1", &payload);
        // 参考值由 Node crypto 以相同的 JSON 序列化（serde_json 字母序键）生成
        let expected = "04AE33D34A93FE3EC22DA8FA305D290AB337D0FE5F36D211DE0D338CC6AA89D0051440F7C4E136215826A1A346D6EF766EE9C0338603695313B5AF81CC30C31FA03DBEF32EFDC210E010C5F34B84C9AFB433C4B56A25BB3EED7E1BBC0C0CFEAF89C861333FEC29089A6C9FA66FB500F001EFB1E075B30E6E6ACE592BC8F0D8C5A1945C859844CF65166A67516A1807E6EE734A2CD1BC2AA2FB9D496EFB299FAE";
        assert_eq!(got, expected);
    }

    /// 端到端联网验证（默认跳过）：搜索「周杰伦 稻香」并取歌词
    #[test]
    #[ignore]
    fn e2e_fetch_lyric_online() {
        tauri::async_runtime::block_on(async {
            // 多平台组合命令：网易云优先，酷狗退回
            let lyric = fetch_online_lyric("稻香".to_string(), Some("周杰伦".to_string()), 223.0)
                .await
                .expect("获取歌词失败");
            assert!(!lyric.lyric.trim().is_empty());
            let preview = lyric.lyric.chars().take(120).collect::<String>();
            println!("主歌词前 120 字: {}", preview);
            if !lyric.yrc.trim().is_empty() {
                let yrc_preview = lyric.yrc.chars().take(80).collect::<String>();
                println!("含网易云逐字 YRC: {}", yrc_preview);
            }

            // 酷狗链路单独验证：搜索 → 歌词 → krc 解密出逐字标记
            let songs = kg_song_search("稻香").await.expect("酷狗搜索失败");
            assert!(!songs.is_empty(), "酷狗未找到歌曲");
            let song = &songs[0];
            let hash = song.file_hash.as_ref().expect("缺少 FileHash");
            println!(
                "酷狗命中: {} - {} (hash={})",
                strip_em(song.singer_name.as_deref().unwrap_or("")),
                strip_em(song.song_name.as_deref().unwrap_or("")),
                &hash[..hash.len().min(8)]
            );
            let dur = song.duration.unwrap_or(223_000);
            let cand = kg_search_lyric("稻香", hash, dur)
                .await
                .expect("酷狗歌词搜索失败")
                .expect("无歌词候选");
            let kg_lyric = kg_download_lyric(cand.0, &cand.1, &cand.2)
                .await
                .expect("酷狗歌词下载失败");
            assert!(!kg_lyric.lyric.trim().is_empty());
            // krc 行应含内联逐字标记 `<偏移,时长>`
            assert!(
                kg_lyric.lyric.contains("<"),
                "krc 应含逐字标记：{}",
                kg_lyric.lyric.chars().take(100).collect::<String>()
            );
            println!(
                "酷狗歌词前 120 字: {}",
                kg_lyric.lyric.chars().take(120).collect::<String>()
            );
            if !kg_lyric.tlyric.trim().is_empty() {
                println!("含酷狗翻译");
            }
        });
    }
}
