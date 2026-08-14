use std::path::Path;

use lofty::prelude::*;
use serde::Serialize;

pub(crate) const AUDIO_EXT: &[&str] = &[
    "mp3", "wav", "flac", "ogg", "oga", "m4a", "m4b", "aac", "alac", "opus", "wma", "aiff", "aif",
    "ape", "wv", "dsf", "dff", "caf", "ac3", "tta", "mpc", "spx",
];

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AudioTrack {
    pub(crate) name: String,
    pub(crate) path: String,
    pub(crate) duration: f64,
    pub(crate) size: u64,
    pub(crate) cover: Option<String>,
    pub(crate) artist: Option<String>,
    pub(crate) album: Option<String>,
    pub(crate) lyrics: Option<String>,
}

/// 判断路径是否为受支持的音频文件
pub(crate) fn is_audio_path(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|s| AUDIO_EXT.contains(&s.to_lowercase().as_str()))
        .unwrap_or(false)
}

pub(crate) fn scan_folder_sync(dir: &str) -> Result<Vec<AudioTrack>, String> {
    let mut tracks = Vec::new();

    for entry in walkdir::WalkDir::new(dir)
        .follow_links(true)
        .sort_by_file_name()
        .into_iter()
        .filter_map(|e| e.ok())
    {
        let p = entry.path();
        if !p.is_file() {
            continue;
        }
        let ext = p
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_lowercase());
        if let Some(ref ext) = ext {
            if !AUDIO_EXT.contains(&ext.as_str()) {
                continue;
            }
        } else {
            continue;
        }

        // 解析元数据
        let (duration, cover, artist, album, lyrics) = match parse_audio(p) {
            Ok(m) => (m.0, m.1, m.2, m.3, m.4),
            Err(_) => (0.0, None, None, None, None),
        };

        let name = p
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("Unknown")
            .to_string();

        let path = p.to_string_lossy().to_string();
        // 文件大小：用于前端跨来源（浏览器拖入/磁盘扫描）判重
        let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);

        tracks.push(AudioTrack {
            name,
            path,
            duration,
            size,
            cover,
            artist,
            album,
            lyrics,
        });
    }

    if tracks.is_empty() {
        return Err("该文件夹中没有找到音频文件".to_string());
    }

    Ok(tracks)
}

pub(crate) type AudioMeta = (
    f64,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
);

pub(crate) fn parse_audio(path: &Path) -> Result<AudioMeta, String> {
    use base64::Engine;
    let tagged = lofty::read_from_path(path).map_err(|e| format!("无法读取音频：{e}"))?;

    let duration = tagged.properties().duration().as_secs_f64();

    let tag = tagged.primary_tag().or_else(|| tagged.first_tag());

    let mut cover: Option<String> = None;
    let mut artist: Option<String> = None;
    let mut album: Option<String> = None;

    if let Some(t) = tag {
        // 封面
        if let Some(pic) = t.pictures().first() {
            let mime = pic.mime_type();
            if let Some(ty) = mime {
                let b64 = base64::engine::general_purpose::STANDARD.encode(pic.data());
                cover = Some(format!("data:{ty};base64,{b64}"));
            }
        }

        // 艺术家
        artist = t.artist().map(|a| a.to_string());

        // 专辑
        album = t.album().map(|a| a.to_string());
    }

    // 歌词:优先读同目录 .lrc 文件,其次读内嵌标签
    let lyrics = if let Some(l) = read_lrc_file(path) {
        Some(l)
    } else {
        tag.and_then(|t| {
            for item in t.items() {
                let k = format!("{:?}", item.key()).to_lowercase();
                if k.contains("lyric") {
                    let text = match item.value() {
                        lofty::tag::ItemValue::Text(s) | lofty::tag::ItemValue::Locator(s) => {
                            s.clone()
                        }
                        _ => continue,
                    };
                    return Some(text);
                }
            }
            None
        })
    };

    Ok((duration, cover, artist, album, lyrics))
}

fn read_lrc_file(audio_path: &Path) -> Option<String> {
    let lrc = audio_path.with_extension("lrc");
    if lrc.exists() {
        std::fs::read_to_string(&lrc).ok()
    } else {
        None
    }
}

#[tauri::command]
pub(crate) async fn scan_folder(path: String) -> Result<Vec<AudioTrack>, String> {
    let result = tauri::async_runtime::spawn_blocking(move || scan_folder_sync(&path))
        .await
        .map_err(|e| format!("扫描任务失败：{e}"))?;
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn is_audio_path_accepts_supported_extensions() {
        for ext in ["mp3", "MP3", "flac", "wav", "m4a", "opus"] {
            assert!(
                is_audio_path(Path::new(&format!("song.{ext}"))),
                "{ext} 应被识别为音频"
            );
        }
    }

    #[test]
    fn is_audio_path_rejects_unsupported_extensions() {
        for ext in ["txt", "jpg", "lrc", "exe", ""] {
            assert!(
                !is_audio_path(Path::new(&format!("song.{ext}"))),
                "{ext} 不应被识别为音频"
            );
        }
    }

    #[test]
    fn is_audio_path_rejects_extensionless() {
        assert!(!is_audio_path(Path::new("no_extension")));
    }

    #[test]
    fn parse_audio_returns_error_for_invalid_file() {
        // 不存在的文件 / 非音频文件应返回 Err 而非 panic
        assert!(parse_audio(Path::new("nonexistent_audio_file.mp3")).is_err());
        assert!(parse_audio(Path::new("src/lib.rs")).is_err());
    }

    #[test]
    fn scan_folder_sync_errors_on_empty_dir() {
        // 临时空目录扫描应报"没有找到音频文件"
        let tmp = std::env::temp_dir().join(format!("testapp_empty_scan_{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        let result = scan_folder_sync(tmp.to_str().unwrap());
        std::fs::remove_dir_all(&tmp).unwrap();
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("没有找到音频文件"));
    }
}
