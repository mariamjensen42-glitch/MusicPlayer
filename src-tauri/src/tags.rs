use std::path::{Path, PathBuf};

use lofty::config::WriteOptions;
use lofty::file::{AudioFile, TaggedFileExt};
use lofty::picture::{MimeType, Picture, PictureType};
use lofty::read_from_path;
use lofty::tag::{Accessor, ItemKey, Tag};
use serde::{Deserialize, Serialize};

use crate::player::{PlayerCommand, PlayerState};

/// 标签字段(读取结果 / 文件名推断结果)
#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TagFields {
    pub(crate) title: Option<String>,
    pub(crate) artist: Option<String>,
    pub(crate) album: Option<String>,
    pub(crate) album_artist: Option<String>,
    pub(crate) genre: Option<String>,
    pub(crate) year: Option<u32>,
    pub(crate) track: Option<u32>,
    pub(crate) lyrics: Option<String>,
}

/// 标签编辑请求。语义:
/// - 文本字段 None = 不修改,Some("") = 清空,Some(值) = 写入
/// - cover_path Some(图片路径) = 替换/写入封面,remove_cover = 移除封面
/// - id3v23 = true 时以 ID3v2.3 写入(默认 ID3v2.4)
///
/// 前端可能省略未改动字段(批量模式尤其如此),所有字段须容忍缺失。
#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct TagEditRequest {
    pub(crate) title: Option<String>,
    pub(crate) artist: Option<String>,
    pub(crate) album: Option<String>,
    pub(crate) album_artist: Option<String>,
    pub(crate) genre: Option<String>,
    /// Some(值/空串) 写入/清空年份
    pub(crate) year: Option<String>,
    /// Some(值/空串) 写入/清空音轨号
    pub(crate) track: Option<String>,
    pub(crate) lyrics: Option<String>,
    pub(crate) cover_path: Option<String>,
    pub(crate) remove_cover: bool,
    pub(crate) id3v23: bool,
}

/// 读取单个文件的完整标签(前端编辑器用)
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReadTagResult {
    pub(crate) title: Option<String>,
    pub(crate) artist: Option<String>,
    pub(crate) album: Option<String>,
    pub(crate) album_artist: Option<String>,
    pub(crate) genre: Option<String>,
    pub(crate) year: Option<u32>,
    pub(crate) track: Option<u32>,
    pub(crate) lyrics: Option<String>,
    pub(crate) cover: Option<String>,
    /// 文件格式,如 "Mpeg" / "Flac" / "Mp4" / "Ogg"
    pub(crate) file_type: String,
}

/// 批量写入的单个文件结果
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TagWriteResult {
    pub(crate) path: String,
    pub(crate) ok: bool,
    pub(crate) message: Option<String>,
}

/// 歌曲详细信息(标签 + 音频属性 + 文件信息)
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrackInfo {
    // 标签
    pub(crate) title: Option<String>,
    pub(crate) artist: Option<String>,
    pub(crate) album: Option<String>,
    pub(crate) album_artist: Option<String>,
    pub(crate) genre: Option<String>,
    pub(crate) year: Option<u32>,
    pub(crate) track: Option<u32>,
    pub(crate) track_total: Option<u32>,
    pub(crate) lyrics: Option<String>,
    pub(crate) cover: Option<String>,
    // 音频属性
    pub(crate) duration: f64,
    pub(crate) overall_bitrate: Option<u32>,
    pub(crate) audio_bitrate: Option<u32>,
    pub(crate) sample_rate: Option<u32>,
    pub(crate) bit_depth: Option<u8>,
    pub(crate) channels: Option<u8>,
    // 文件
    pub(crate) file_type: String,
    pub(crate) size: u64,
    pub(crate) modified: Option<u64>,
    pub(crate) path: String,
    // 文件中的标签格式
    pub(crate) tag_types: Vec<String>,
}

// ── 读取 ────────────────────────────────────────────

fn read_fields_from_tag(tag: &Tag) -> TagFields {
    TagFields {
        title: tag.title().map(|s| s.to_string()),
        artist: tag.artist().map(|s| s.to_string()),
        album: tag.album().map(|s| s.to_string()),
        album_artist: tag.get_string(&ItemKey::AlbumArtist).map(|s| s.to_string()),
        genre: tag.genre().map(|s| s.to_string()),
        year: tag.year(),
        track: tag.track(),
        lyrics: lyrics_from_tag(tag),
    }
}

/// 内嵌歌词:优先标准 Lyrics 键,其次按包含 "lyric" 的键兜底
fn lyrics_from_tag(tag: &Tag) -> Option<String> {
    if let Some(s) = tag.get_string(&ItemKey::Lyrics) {
        return Some(s.to_string());
    }
    for item in tag.items() {
        let k = format!("{:?}", item.key()).to_lowercase();
        if k.contains("lyric") {
            if let lofty::tag::ItemValue::Text(s) | lofty::tag::ItemValue::Locator(s) = item.value()
            {
                return Some(s.clone());
            }
        }
    }
    None
}

fn cover_data_url(tag: &Tag) -> Option<String> {
    use base64::Engine;
    let pic = tag.pictures().first()?;
    let mime = pic.mime_type()?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(pic.data());
    Some(format!("data:{};base64,{b64}", mime.as_str()))
}

fn read_fields_sync(path: &str) -> Result<TagFields, String> {
    let tagged = read_from_path(path).map_err(|e| format!("无法读取音频：{e}"))?;
    let tag = tagged.primary_tag().or_else(|| tagged.first_tag());
    Ok(tag.map(read_fields_from_tag).unwrap_or_default())
}

fn read_tag_sync(path: &str) -> Result<ReadTagResult, String> {
    let tagged = read_from_path(path).map_err(|e| format!("无法读取音频：{e}"))?;
    let tag = tagged.primary_tag().or_else(|| tagged.first_tag());
    let fields = tag.map(read_fields_from_tag).unwrap_or_default();
    let cover = tag.and_then(cover_data_url);
    Ok(ReadTagResult {
        title: fields.title,
        artist: fields.artist,
        album: fields.album,
        album_artist: fields.album_artist,
        genre: fields.genre,
        year: fields.year,
        track: fields.track,
        lyrics: fields.lyrics,
        cover,
        file_type: format!("{:?}", tagged.file_type()),
    })
}

#[tauri::command]
pub(crate) async fn read_tag(path: String) -> Result<ReadTagResult, String> {
    tauri::async_runtime::spawn_blocking(move || read_tag_sync(&path))
        .await
        .map_err(|e| format!("读取标签任务失败：{e}"))?
}

// ── 写入 ────────────────────────────────────────────

fn apply_request(tag: &mut Tag, req: &TagEditRequest) -> Result<(), String> {
    if let Some(v) = &req.title {
        if v.is_empty() {
            tag.remove_title();
        } else {
            tag.set_title(v.clone());
        }
    }
    if let Some(v) = &req.artist {
        if v.is_empty() {
            tag.remove_artist();
        } else {
            tag.set_artist(v.clone());
        }
    }
    if let Some(v) = &req.album {
        if v.is_empty() {
            tag.remove_album();
        } else {
            tag.set_album(v.clone());
        }
    }
    if let Some(v) = &req.album_artist {
        if v.is_empty() {
            tag.remove_key(&ItemKey::AlbumArtist);
        } else {
            tag.insert_text(ItemKey::AlbumArtist, v.clone());
        }
    }
    if let Some(v) = &req.genre {
        if v.is_empty() {
            tag.remove_genre();
        } else {
            tag.set_genre(v.clone());
        }
    }
    if let Some(v) = &req.year {
        let v = v.trim();
        if v.is_empty() {
            tag.remove_year();
        } else {
            let y = v
                .parse::<u32>()
                .map_err(|_| format!("年份「{v}」不是有效数字"))?;
            tag.set_year(y);
        }
    }
    if let Some(v) = &req.track {
        let v = v.trim();
        if v.is_empty() {
            tag.remove_track();
        } else {
            let t = v
                .parse::<u32>()
                .map_err(|_| format!("音轨号「{v}」不是有效数字"))?;
            tag.set_track(t);
        }
    }
    if let Some(v) = &req.lyrics {
        if v.is_empty() {
            tag.remove_key(&ItemKey::Lyrics);
        } else {
            tag.insert_text(ItemKey::Lyrics, v.clone());
        }
    }
    Ok(())
}

fn mime_from_path(p: &Path) -> Option<MimeType> {
    let ext = p.extension()?.to_str()?.to_lowercase();
    Some(match ext.as_str() {
        "png" => MimeType::Png,
        "jpg" | "jpeg" => MimeType::Jpeg,
        "gif" => MimeType::Gif,
        "bmp" => MimeType::Bmp,
        "tif" | "tiff" => MimeType::Tiff,
        _ => MimeType::from_str("application/octet-stream"),
    })
}

fn write_tag_sync(path: &str, req: &TagEditRequest) -> Result<(), String> {
    let mut tagged = read_from_path(path).map_err(|e| format!("无法读取音频：{e}"))?;

    // 无任何标签时按文件类型创建主标签
    if !tagged.contains_tag() {
        let ty = tagged.primary_tag_type();
        tagged.insert_tag(Tag::new(ty));
    }
    let tag = tagged.primary_tag_mut().ok_or("无法获取标签")?;

    apply_request(tag, req)?;

    // 封面:移除 / 替换
    if req.remove_cover {
        tag.remove_picture_type(PictureType::CoverFront);
    }
    if let Some(cp) = &req.cover_path {
        let data = std::fs::read(cp).map_err(|e| format!("读取封面失败：{e}"))?;
        if data.is_empty() {
            return Err("封面文件为空".to_string());
        }
        let mime = mime_from_path(Path::new(cp));
        tag.remove_picture_type(PictureType::CoverFront);
        tag.push_picture(Picture::new_unchecked(
            PictureType::CoverFront,
            mime,
            None,
            data,
        ));
    }

    let mut opts = WriteOptions::new();
    opts.use_id3v23(req.id3v23);
    let mut file = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(path)
        .map_err(|e| format!("无法打开文件写入：{e}"))?;
    tagged
        .save_to(&mut file, opts)
        .map_err(|e| format!("写入标签失败：{e}"))?;
    Ok(())
}

#[tauri::command]
pub(crate) async fn write_tag(path: String, request: TagEditRequest) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || write_tag_sync(&path, &request))
        .await
        .map_err(|e| format!("写入标签任务失败：{e}"))?
}

/// 批量写入:逐文件执行,单个失败不影响其余文件
#[tauri::command]
pub(crate) async fn write_tags(paths: Vec<String>, request: TagEditRequest) -> Vec<TagWriteResult> {
    tauri::async_runtime::spawn_blocking(move || {
        paths
            .iter()
            .map(|p| match write_tag_sync(p, &request) {
                Ok(()) => TagWriteResult {
                    path: p.clone(),
                    ok: true,
                    message: None,
                },
                Err(e) => TagWriteResult {
                    path: p.clone(),
                    ok: false,
                    message: Some(e),
                },
            })
            .collect()
    })
    .await
    .unwrap_or_default()
}

// ── 歌曲详细信息 ───────────────────────────────────

fn track_info_sync(path: &str) -> Result<TrackInfo, String> {
    use std::time::UNIX_EPOCH;
    let tagged = read_from_path(path).map_err(|e| format!("无法读取音频：{e}"))?;
    let tag = tagged.primary_tag().or_else(|| tagged.first_tag());
    let fields = tag.map(read_fields_from_tag).unwrap_or_default();
    let cover = tag.and_then(cover_data_url);
    let props = tagged.properties();
    let tag_types = tagged
        .tags()
        .iter()
        .map(|t| format!("{:?}", t.tag_type()))
        .collect();
    let meta = std::fs::metadata(path).ok();
    let modified = meta
        .as_ref()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs());
    Ok(TrackInfo {
        title: fields.title,
        artist: fields.artist,
        album: fields.album,
        album_artist: fields.album_artist,
        genre: fields.genre,
        year: fields.year,
        track: fields.track,
        track_total: tag.and_then(|t| t.track_total()),
        lyrics: fields.lyrics,
        cover,
        duration: props.duration().as_secs_f64(),
        overall_bitrate: props.overall_bitrate(),
        audio_bitrate: props.audio_bitrate(),
        sample_rate: props.sample_rate(),
        bit_depth: props.bit_depth(),
        channels: props.channels(),
        file_type: format!("{:?}", tagged.file_type()),
        size: meta.as_ref().map(|m| m.len()).unwrap_or(0),
        modified,
        path: path.to_string(),
        tag_types,
    })
}

#[tauri::command]
pub(crate) async fn track_info(path: String) -> Result<TrackInfo, String> {
    tauri::async_runtime::spawn_blocking(move || track_info_sync(&path))
        .await
        .map_err(|e| format!("读取歌曲信息任务失败：{e}"))?
}

// ── 文件名 ↔ 标签 ──────────────────────────────────

const PLACEHOLDERS: [&str; 6] = [
    "%artist%", "%title%", "%album%", "%track%", "%year%", "%genre%",
];

enum Seg {
    Ph(&'static str),
    Lit(String),
}

/// 把模式切分为占位符与字面量交替的段,如 "%artist% - %title%" → [Ph(artist), Lit(" - "), Ph(title)]
fn tokenize_pattern(pattern: &str) -> Vec<Seg> {
    let mut segs = Vec::new();
    let mut cursor = 0usize;
    let mut lit_start = 0usize;
    while cursor < pattern.len() {
        let mut matched: Option<&'static str> = None;
        for ph in PLACEHOLDERS {
            if pattern[cursor..].starts_with(ph) {
                matched = Some(ph);
                break;
            }
        }
        if let Some(ph) = matched {
            if cursor > lit_start {
                segs.push(Seg::Lit(pattern[lit_start..cursor].to_string()));
            }
            segs.push(Seg::Ph(ph));
            cursor += ph.len();
            lit_start = cursor;
        } else {
            // 按字符推进,避免在多字节字符中间切片
            cursor += pattern[cursor..]
                .chars()
                .next()
                .map(|c| c.len_utf8())
                .unwrap_or(1);
        }
    }
    if lit_start < pattern.len() {
        segs.push(Seg::Lit(pattern[lit_start..].to_string()));
    }
    segs
}

/// 按模式从文件名(stem)推断标签;模式无法匹配时返回 None
fn infer_from_pattern(pattern: &str, stem: &str) -> Option<TagFields> {
    let segs = tokenize_pattern(pattern);
    let mut values: Vec<(&'static str, String)> = Vec::new();
    let mut rest = stem;
    let mut pending: Option<&'static str> = None;
    for seg in &segs {
        match seg {
            Seg::Ph(p) => {
                if pending.is_some() {
                    return None; // 连续占位符无法确定边界
                }
                pending = Some(p);
            }
            Seg::Lit(l) => {
                if l.is_empty() {
                    continue;
                }
                if let Some(p) = pending.take() {
                    let pos = rest.find(l.as_str())?;
                    values.push((p, rest[..pos].trim().to_string()));
                    rest = &rest[pos + l.len()..];
                } else {
                    rest = rest.strip_prefix(l.as_str())?;
                }
            }
        }
    }
    if let Some(p) = pending {
        values.push((p, rest.trim().to_string()));
    } else if !rest.trim().is_empty() {
        return None;
    }

    let mut fields = TagFields::default();
    for (p, v) in values {
        if v.is_empty() {
            continue;
        }
        match p {
            "%title%" => fields.title = Some(v),
            "%artist%" => fields.artist = Some(v),
            "%album%" => fields.album = Some(v),
            "%genre%" => fields.genre = Some(v),
            "%track%" => fields.track = v.parse::<u32>().ok(),
            "%year%" => fields.year = v.parse::<u32>().ok(),
            _ => {}
        }
    }
    let any = fields.title.is_some()
        || fields.artist.is_some()
        || fields.album.is_some()
        || fields.genre.is_some()
        || fields.track.is_some()
        || fields.year.is_some();
    if any {
        Some(fields)
    } else {
        None
    }
}

/// 无模式匹配时的启发式推断:"03. Artist - Title" 之类常见命名
fn infer_smart(stem: &str) -> TagFields {
    let mut fields = TagFields::default();
    let mut title = stem.trim();

    // 前导音轨号(1-3 位数字 + 分隔符)
    let mut num_len = 0;
    for c in title.chars() {
        if c.is_ascii_digit() {
            num_len += 1;
        } else {
            break;
        }
    }
    if num_len > 0 && num_len <= 3 {
        let rest = title[num_len..].trim_start_matches(['.', '-', '_', ' ', '（', '(']);
        let rest = rest.trim_start_matches([')', '）']);
        if !rest.is_empty() {
            if let Ok(t) = title[..num_len].parse::<u32>() {
                fields.track = Some(t);
                title = rest.trim();
            }
        }
    }

    // "Artist - Title"
    if let Some((artist, rest)) = title.split_once(" - ") {
        fields.artist = Some(artist.trim().to_string());
        title = rest.trim();
    }
    if !title.is_empty() {
        fields.title = Some(title.to_string());
    }
    fields
}

/// 从文件名(可带扩展名)去除扩展名
fn file_stem(name: &str) -> String {
    name.rsplit_once('.')
        .map(|(s, _)| s)
        .unwrap_or(name)
        .to_string()
}

/// 根据模式与标签生成文件名(stem,不含扩展名)
fn format_stem(pattern: &str, fields: &TagFields) -> String {
    let title = fields.title.as_deref().unwrap_or("Unknown");
    let mut out = pattern.to_string();
    out = out.replace("%title%", title);
    out = out.replace("%artist%", fields.artist.as_deref().unwrap_or(""));
    out = out.replace("%album%", fields.album.as_deref().unwrap_or(""));
    out = out.replace("%genre%", fields.genre.as_deref().unwrap_or(""));
    out = out.replace(
        "%year%",
        &fields.year.map(|y| y.to_string()).unwrap_or_default(),
    );
    out = out.replace(
        "%track%",
        &fields.track.map(|t| format!("{t:02}")).unwrap_or_default(),
    );
    sanitize_filename(&out)
}

/// 清理 Windows 文件名非法字符、多余空白与结尾点
fn sanitize_filename(name: &str) -> String {
    let name = name.replace(['<', '>', ':', '"', '/', '\\', '|', '?', '*'], "_");
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    name.trim().trim_end_matches(['.', ' ']).to_string()
}

#[tauri::command]
pub(crate) fn infer_tags(pattern: String, filename: String) -> TagFields {
    let stem = file_stem(&filename);
    infer_from_pattern(&pattern, &stem).unwrap_or_else(|| infer_smart(&stem))
}

#[tauri::command]
pub(crate) fn format_filename(pattern: String, fields: TagFields) -> Result<String, String> {
    let name = format_stem(&pattern, &fields);
    if name.is_empty() {
        return Err("生成的文件名为空,请检查模式与标签".to_string());
    }
    Ok(name)
}

/// 计算不发生冲突的目标路径(已存在则追加 " (2)" 等)
fn next_available_path(dir: &Path, stem: &str, ext: &str) -> PathBuf {
    let candidate = |s: &str| {
        if ext.is_empty() {
            dir.join(s)
        } else {
            dir.join(format!("{s}.{ext}"))
        }
    };
    let mut np = candidate(stem);
    let mut i = 2;
    while np.exists() {
        np = candidate(&format!("{stem} ({i})"));
        i += 1;
    }
    np
}

/// 按标签生成文件名并重命名磁盘文件,返回新路径
#[tauri::command]
pub(crate) async fn rename_from_tags(
    state: tauri::State<'_, PlayerState>,
    path: String,
    pattern: String,
) -> Result<String, String> {
    let result = tauri::async_runtime::spawn_blocking(move || {
        let fields = read_fields_sync(&path)?;
        let stem = format_stem(&pattern, &fields);
        if stem.is_empty() {
            return Err("生成的文件名为空,请检查模式与标签".to_string());
        }
        let p = Path::new(&path);
        let dir = p.parent().unwrap_or(Path::new("."));
        let ext = p
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_string();
        let new_path = next_available_path(dir, &stem, &ext);
        if new_path != p {
            std::fs::rename(p, &new_path).map_err(|e| format!("重命名失败：{e}"))?;
            // 同步重命名同名 .lrc 歌词文件
            let old_lrc = p.with_extension("lrc");
            if old_lrc.exists() {
                let _ = std::fs::rename(&old_lrc, new_path.with_extension("lrc"));
            }
        }
        Ok((path, new_path.to_string_lossy().to_string()))
    })
    .await
    .map_err(|e| format!("重命名任务失败：{e}"))??;

    // 若重命名的是当前播放曲目,同步播放器与恢复记录中的路径
    let _ = state.send(PlayerCommand::UpdatePath {
        old_path: result.0,
        new_path: result.1.clone(),
    });
    Ok(result.1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokenize_pattern_basic() {
        let segs = tokenize_pattern("%artist% - %title%");
        assert_eq!(segs.len(), 3);
        assert!(matches!(&segs[0], Seg::Ph("%artist%")));
        assert!(matches!(&segs[1], Seg::Lit(l) if l == " - "));
        assert!(matches!(&segs[2], Seg::Ph("%title%")));
    }

    #[test]
    fn infer_artist_title() {
        let f = infer_from_pattern("%artist% - %title%", "The Band - Hello World").unwrap();
        assert_eq!(f.artist.as_deref(), Some("The Band"));
        assert_eq!(f.title.as_deref(), Some("Hello World"));
        assert_eq!(f.track, None);
    }

    #[test]
    fn infer_track_and_title() {
        let f = infer_from_pattern("%track% - %title%", "03 - Song").unwrap();
        assert_eq!(f.track, Some(3));
        assert_eq!(f.title.as_deref(), Some("Song"));
    }

    #[test]
    fn infer_with_trailing_literal() {
        let f = infer_from_pattern("%title% [%year%]", "Song [1999]").unwrap();
        assert_eq!(f.title.as_deref(), Some("Song"));
        assert_eq!(f.year, Some(1999));
    }

    #[test]
    fn infer_smart_fallback_parses_common_patterns() {
        let f = infer_smart("03. Artist - Title");
        assert_eq!(f.track, Some(3));
        assert_eq!(f.artist.as_deref(), Some("Artist"));
        assert_eq!(f.title.as_deref(), Some("Title"));

        let f = infer_smart("Artist - Title");
        assert_eq!(f.artist.as_deref(), Some("Artist"));
        assert_eq!(f.title.as_deref(), Some("Title"));
    }

    #[test]
    fn format_stem_uses_tags_and_sanitizes() {
        let fields = TagFields {
            artist: Some("A:B".into()),
            title: Some("T?itle".into()),
            album: None,
            album_artist: None,
            genre: None,
            year: Some(2020),
            track: Some(3),
            lyrics: None,
        };
        assert_eq!(
            format_stem("%track% - %artist% - %title% (%year%)", &fields),
            "03 - A_B - T_itle (2020)"
        );
        // 无标签时回退为 Unknown
        assert_eq!(format_stem("%title%", &TagFields::default()), "Unknown");
        // 非法字符、多余空白、结尾点/空格清理
        assert_eq!(
            sanitize_filename("a<b>c:d\"e/f\\g|h?i*j. "),
            "a_b_c_d_e_f_g_h_i_j"
        );
        assert_eq!(sanitize_filename("Artist   -   Title."), "Artist - Title");
    }

    #[test]
    fn infer_tags_command_falls_back_to_smart() {
        // 模式匹配时按模式解析,不触发启发式
        let f = infer_tags("%artist% - %title%".into(), "Solo - Piece.mp3".into());
        assert_eq!(f.artist.as_deref(), Some("Solo"));
        assert_eq!(f.title.as_deref(), Some("Piece"));

        // 模式无法匹配(文件名中没有 " - ")时回退启发式
        let f2 = infer_tags("%artist% - %title%".into(), "03. Band Song.flac".into());
        assert_eq!(f2.track, Some(3));
        assert_eq!(f2.artist, None);
        assert_eq!(f2.title.as_deref(), Some("Band Song"));
    }

    #[test]
    fn file_stem_strips_extension() {
        assert_eq!(file_stem("03. Band - Song.flac"), "03. Band - Song");
        assert_eq!(file_stem("no_ext"), "no_ext");
        assert_eq!(file_stem("a.b.mp3"), "a.b");
    }

    /// 验证 track_info 能读出音频属性与文件信息
    #[test]
    fn track_info_reports_properties_and_file_meta() {
        let dir = std::env::temp_dir().join(format!("testapp_trackinfo_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("info.wav");
        make_silent_wav(&path);

        let req = TagEditRequest {
            title: Some("信息测试".into()),
            artist: Some("歌手".into()),
            track: Some("2".into()),
            ..Default::default()
        };
        write_tag_sync(path.to_str().unwrap(), &req).unwrap();

        let info = track_info_sync(path.to_str().unwrap()).unwrap();
        assert_eq!(info.title.as_deref(), Some("信息测试"));
        assert_eq!(info.artist.as_deref(), Some("歌手"));
        assert_eq!(info.track, Some(2));
        assert_eq!(info.file_type, "Wav");
        assert_eq!(info.sample_rate, Some(44100));
        assert_eq!(info.channels, Some(1));
        assert_eq!(info.bit_depth, Some(16));
        assert!(
            (info.duration - 0.1).abs() < 0.01,
            "duration={}",
            info.duration
        );
        assert!(info.size > 0);
        assert!(info.modified.is_some());
        assert_eq!(info.path, path.to_str().unwrap());
        assert!(!info.tag_types.is_empty());

        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// 生成 0.1 秒静音单声道 WAV,用于验证 lofty 标签写入/读取
    fn make_silent_wav(path: &std::path::Path) {
        let sample_rate = 44100u32;
        let n = (0.1 * sample_rate as f64) as u32;
        let data_len = n * 2;
        let mut bytes = Vec::new();
        bytes.extend_from_slice(b"RIFF");
        bytes.extend_from_slice(&(36 + data_len).to_le_bytes());
        bytes.extend_from_slice(b"WAVE");
        bytes.extend_from_slice(b"fmt ");
        bytes.extend_from_slice(&16u32.to_le_bytes());
        bytes.extend_from_slice(&1u16.to_le_bytes()); // PCM
        bytes.extend_from_slice(&1u16.to_le_bytes()); // mono
        bytes.extend_from_slice(&sample_rate.to_le_bytes());
        bytes.extend_from_slice(&(sample_rate * 2).to_le_bytes());
        bytes.extend_from_slice(&2u16.to_le_bytes());
        bytes.extend_from_slice(&16u16.to_le_bytes());
        bytes.extend_from_slice(b"data");
        bytes.extend_from_slice(&data_len.to_le_bytes());
        bytes.extend_from_slice(&vec![0u8; data_len as usize]);
        std::fs::write(path, &bytes).unwrap();
    }

    /// 前端可能省略未改动的字段(如批量模式不发送 id3v23),反序列化必须容忍缺失
    #[test]
    fn edit_request_tolerates_missing_optional_fields() {
        let json = r#"{"title":"x"}"#;
        let req: TagEditRequest = serde_json::from_str(json).unwrap();
        assert_eq!(req.title.as_deref(), Some("x"));
        assert_eq!(req.artist, None);
        assert_eq!(req.year, None);
        assert_eq!(req.cover_path, None);
        assert!(!req.remove_cover);
        assert!(!req.id3v23);

        // 空对象也应合法(全部字段不修改)
        let empty: TagEditRequest = serde_json::from_str("{}").unwrap();
        assert_eq!(empty.title, None);
        assert!(!empty.id3v23);
    }

    /// 集成验证:通过 lofty 写标签 → 读回 → 清空字段,覆盖真实写盘路径
    #[test]
    fn write_and_read_tags_roundtrip_on_wav() {
        let dir = std::env::temp_dir().join(format!("testapp_tags_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("sample.wav");
        make_silent_wav(&path);
        let path_str = path.to_str().unwrap().to_string();

        // 写入完整标签
        let req = TagEditRequest {
            title: Some("测试标题".into()),
            artist: Some("测试歌手".into()),
            album: Some("测试专辑".into()),
            album_artist: None,
            genre: Some("Rock".into()),
            year: Some("2020".into()),
            track: Some("3".into()),
            lyrics: Some("line1\nline2".into()),
            cover_path: None,
            remove_cover: false,
            id3v23: false,
        };
        write_tag_sync(&path_str, &req).unwrap();

        // 读回验证
        let r = read_tag_sync(&path_str).unwrap();
        assert_eq!(r.title.as_deref(), Some("测试标题"));
        assert_eq!(r.artist.as_deref(), Some("测试歌手"));
        assert_eq!(r.album.as_deref(), Some("测试专辑"));
        assert_eq!(r.genre.as_deref(), Some("Rock"));
        assert_eq!(r.year, Some(2020));
        assert_eq!(r.track, Some(3));
        assert_eq!(r.lyrics.as_deref(), Some("line1\nline2"));
        assert!(!r.file_type.is_empty());

        // 清空标题再写,其余字段保持
        let clear_title = TagEditRequest {
            title: Some("".into()),
            ..Default::default()
        };
        write_tag_sync(&path_str, &clear_title).unwrap();
        let r2 = read_tag_sync(&path_str).unwrap();
        assert_eq!(r2.title, None);
        assert_eq!(r2.artist.as_deref(), Some("测试歌手"));

        // 批量写入:同请求应用到两个文件
        let path2 = dir.join("sample2.wav");
        make_silent_wav(&path2);
        let results = {
            let paths = vec![path_str.clone(), path2.to_str().unwrap().to_string()];
            let req2 = TagEditRequest {
                album: Some("批量专辑".into()),
                ..Default::default()
            };
            paths
                .iter()
                .map(|p| write_tag_sync(p, &req2).map(|_| ()))
                .collect::<Vec<Result<(), String>>>()
        };
        assert!(results.iter().all(|r| r.is_ok()));
        assert_eq!(
            read_tag_sync(&path_str).unwrap().album.as_deref(),
            Some("批量专辑")
        );
        assert_eq!(
            read_tag_sync(path2.to_str().unwrap())
                .unwrap()
                .album
                .as_deref(),
            Some("批量专辑")
        );

        std::fs::remove_dir_all(&dir).unwrap();
    }
}
