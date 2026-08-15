use std::collections::HashMap;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::Manager;

/// 音源脚本（与前端 SourceScript 对应，持久化到 app_data_dir/sources.json）
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SourceScript {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) version: String,
    pub(crate) author: String,
    pub(crate) description: String,
    pub(crate) raw_script: String,
    pub(crate) enabled: bool,
    /// 脚本来源 URL（用于重新导入/更新）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) url: Option<String>,
    /// 脚本声明的平台能力（透传，仅存储）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) sources: Option<serde_json::Value>,
}

fn sources_path(app: &tauri::AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("sources.json")
}

/// 读取已持久化的音源脚本列表
#[tauri::command]
pub(crate) fn load_sources(app: tauri::AppHandle) -> Result<Vec<SourceScript>, String> {
    let p = sources_path(&app);
    if !p.exists() {
        return Ok(Vec::new());
    }
    let json = std::fs::read_to_string(&p).map_err(|e| format!("读取音源失败：{e}"))?;
    serde_json::from_str(&json).map_err(|e| format!("解析音源失败：{e}"))
}

/// 保存音源脚本列表（导入/启用/删除/排序后调用）
#[tauri::command]
pub(crate) fn save_sources(
    app: tauri::AppHandle,
    scripts: Vec<SourceScript>,
) -> Result<(), String> {
    let p = sources_path(&app);
    let json =
        serde_json::to_string_pretty(&scripts).map_err(|e| format!("序列化音源失败：{e}"))?;
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{e}"))?;
    }
    std::fs::write(&p, json).map_err(|e| format!("写入音源失败：{e}"))?;
    Ok(())
}

/// 音源脚本 HTTP 转发响应（与前端 LxHttpResponse 对应）
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LxHttpResponse {
    status: u16,
    status_text: String,
    headers: HashMap<String, String>,
    body: String,
}

/// 音源脚本 HTTP 转发（lx.request 的后端实现）：
/// 脚本发起的请求统一走 Rust reqwest，避免前端跨域限制并复用代理环境。
#[tauri::command]
pub(crate) async fn lx_http(
    url: String,
    method: Option<String>,
    headers: Option<HashMap<String, String>>,
    body: Option<String>,
    form: Option<HashMap<String, String>>,
    timeout_ms: Option<u64>,
) -> Result<LxHttpResponse, String> {
    // 超时语义与 lx-music 一致：0/缺省 = 15s，上限 60s
    let timeout_ms = timeout_ms
        .filter(|t| *t > 0)
        .map(|t| t.min(60_000))
        .unwrap_or(15_000);

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_millis(timeout_ms))
        .build()
        .map_err(|e| format!("HTTP 客户端初始化失败：{e}"))?;

    let method = method.unwrap_or_else(|| "GET".to_string()).to_uppercase();
    let method = reqwest::Method::from_bytes(method.as_bytes())
        .map_err(|_| format!("不支持的请求方法：{method}"))?;

    let mut req = client.request(method, &url);
    if let Some(hs) = headers {
        for (k, v) in hs {
            if !k.is_empty() && !v.is_empty() {
                req = req.header(&k, &v);
            }
        }
    }
    if let Some(b) = body {
        req = req.body(b);
    }
    if let Some(f) = form {
        let encoded: Vec<String> = f
            .into_iter()
            .map(|(k, v)| format!("{}={}", percent_encode(&k), percent_encode(&v)))
            .collect();
        req = req
            .header("Content-Type", "application/x-www-form-urlencoded")
            .body(encoded.join("&"));
    }

    let resp = req.send().await.map_err(|e| format!("请求失败：{e}"))?;
    let status = resp.status().as_u16();
    let status_text = resp.status().canonical_reason().unwrap_or("").to_string();
    let headers = resp
        .headers()
        .iter()
        .filter_map(|(k, v)| {
            v.to_str()
                .ok()
                .map(|s| (k.as_str().to_string(), s.to_string()))
        })
        .collect();
    // 脚本接口均为文本响应；非 UTF-8 时按替换字符处理，不阻断脚本
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("读取响应失败：{e}"))?;
    let body = String::from_utf8_lossy(&bytes).to_string();

    Ok(LxHttpResponse {
        status,
        status_text,
        headers,
        body,
    })
}

pub(crate) fn percent_encode(s: &str) -> String {
    s.bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
                (b as char).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    #[test]
    fn source_script_serializes_camel_case() {
        let s = SourceScript {
            id: "s1".into(),
            name: "测试音源".into(),
            version: "1.0.0".into(),
            author: "作者".into(),
            description: "描述".into(),
            raw_script: "/* @name 测试 */\n".into(),
            enabled: true,
            url: Some("https://example.com/s.js".into()),
            sources: None,
        };
        let v = serde_json::to_value(&s).unwrap();
        assert_eq!(v["rawScript"], "/* @name 测试 */\n");
        assert_eq!(v["url"], "https://example.com/s.js");
        assert!(v.get("sources").is_none());
        // 反序列化往返一致
        let back: SourceScript = serde_json::from_value(v).unwrap();
        assert_eq!(back.id, "s1");
        assert_eq!(back.raw_script, "/* @name 测试 */\n");
        assert_eq!(back.url.as_deref(), Some("https://example.com/s.js"));
    }

    #[test]
    fn source_script_optional_fields_default_to_none() {
        let json = r#"{"id":"a","name":"n","version":"1","author":"","description":"","rawScript":"x","enabled":false}"#;
        let s: SourceScript = serde_json::from_str(json).unwrap();
        assert!(s.url.is_none());
        assert!(s.sources.is_none());
    }

    #[test]
    fn percent_encode_encodes_special_chars() {
        assert_eq!(percent_encode("abc-_.~"), "abc-_.~");
        assert_eq!(percent_encode("歌 曲"), "%E6%AD%8C%20%E6%9B%B2");
        assert_eq!(percent_encode("a&b=c"), "a%26b%3Dc");
    }

    /// 启动一个返回固定 JSON 的本地服务器（验证 lx_http 转发 + form 编码）
    fn start_json_server() -> String {
        use std::io::Write;
        use std::net::TcpListener;
        use std::thread;
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                thread::spawn(move || {
                    let mut buf = [0u8; 4096];
                    let n = stream.read(&mut buf).unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let body = if req.contains("keyword=%E6%B5%8B%E8%AF%95") {
                        r#"{"code":200,"data":"ok"}"#
                    } else {
                        r#"{"code":400}"#
                    };
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = stream.write_all(resp.as_bytes());
                    let _ = stream.shutdown(std::net::Shutdown::Both);
                });
            }
        });
        format!("http://{addr}/api")
    }

    #[test]
    fn lx_http_forwards_get_and_returns_body() {
        let url = start_json_server();
        let resp = tauri::async_runtime::block_on(lx_http(
            url,
            Some("GET".into()),
            None,
            None,
            None,
            Some(5000),
        ))
        .expect("lx_http 应成功");
        assert_eq!(resp.status, 200);
        // GET 无 keyword 参数：服务端返回默认 400 载荷，验证响应体透传
        assert_eq!(resp.body, r#"{"code":400}"#);
        assert!(resp.headers.contains_key("content-type"));
    }

    #[test]
    fn lx_http_encodes_form_body() {
        let url = start_json_server();
        let mut form = HashMap::new();
        form.insert("keyword".to_string(), "测试".to_string());
        let resp = tauri::async_runtime::block_on(lx_http(
            url,
            Some("POST".into()),
            None,
            None,
            Some(form),
            Some(5000),
        ))
        .expect("lx_http 应成功");
        assert_eq!(resp.body, r#"{"code":200,"data":"ok"}"#);
    }
}
