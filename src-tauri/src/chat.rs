use serde::{Deserialize, Serialize};

/// AI 聊天消息（与前端 ChatMessage 对应）
#[derive(Deserialize, Serialize)]
pub(crate) struct ChatMessage {
    role: String,
    content: String,
}

#[derive(Deserialize)]
struct DeepSeekChoice {
    message: ChatMessageOut,
}

#[derive(Deserialize)]
struct ChatMessageOut {
    content: String,
}

#[derive(Deserialize)]
struct DeepSeekResponse {
    choices: Vec<DeepSeekChoice>,
}

/// 获取 DeepSeek API 配置（密钥 + 模型名）
fn deepseek_config() -> Result<(String, String), String> {
    let api_key = std::env::var("DEEPSEEK_API_KEY").map_err(|_| {
        "未配置 DEEPSEEK_API_KEY。请在项目根目录的 .env 文件（参考 .env.example）或环境变量中设置。".to_string()
    })?;
    let model = std::env::var("DEEPSEEK_MODEL").unwrap_or_else(|_| "deepseek-chat".to_string());
    Ok((api_key, model))
}

/// 调用 DeepSeek 对话接口,返回首个回复内容
async fn call_deepseek(
    messages: &serde_json::Value,
    temperature: f64,
    max_tokens: Option<u32>,
) -> Result<String, String> {
    let (api_key, model) = deepseek_config()?;

    let mut body = serde_json::json!({
        "model": model,
        "messages": messages,
        "temperature": temperature,
    });
    if let Some(t) = max_tokens {
        body["max_tokens"] = serde_json::json!(t);
    }

    let client = reqwest::Client::new();
    let resp = client
        .post("https://api.deepseek.com/chat/completions")
        .bearer_auth(api_key)
        .header("Content-Type", "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("请求 DeepSeek 失败：{e}"))?;

    let status = resp.status();
    if !status.is_success() {
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("DeepSeek API 返回错误 {status}：{body}"));
    }

    let data: DeepSeekResponse = resp
        .json()
        .await
        .map_err(|e| format!("解析 DeepSeek 响应失败：{e}"))?;

    data.choices
        .into_iter()
        .next()
        .map(|c| c.message.content)
        .ok_or_else(|| "DeepSeek 未返回任何内容".to_string())
}

#[tauri::command]
pub(crate) async fn chat_deepseek(messages: Vec<ChatMessage>) -> Result<String, String> {
    if messages.is_empty() {
        return Err("messages 不能为空".to_string());
    }
    call_deepseek(
        &serde_json::to_value(messages).map_err(|e| format!("序列化失败：{e}"))?,
        0.7,
        None,
    )
    .await
}

/// 生成专辑/艺术家简介的请求
#[derive(Deserialize)]
pub(crate) struct GenerateDescRequest {
    entity_type: String, // "artist" or "album"
    name: String,
    artist: Option<String>, // album 时提供艺术家名
    tracks: Vec<String>,    // 示例曲目名列表
}

#[derive(Serialize)]
pub(crate) struct GenerateDescResult {
    content: String,
}

#[tauri::command]
pub(crate) async fn generate_description(
    req: GenerateDescRequest,
) -> Result<GenerateDescResult, String> {
    let prompt = match req.entity_type.as_str() {
        "album" => {
            let artist_info = req.artist.as_deref().unwrap_or("未知艺术家");
            let track_list = if req.tracks.is_empty() {
                String::new()
            } else {
                format!("\n曲目列表：{}", req.tracks.join("、"))
            };
            format!(
                "你是一个音乐鉴赏专家。请用简洁优美的中文（50-80字）介绍专辑「{}」（艺术家：{}）。{}",
                req.name, artist_info, track_list
            )
        }
        _ => {
            let track_list = if req.tracks.is_empty() {
                String::new()
            } else {
                format!("\n代表曲目：{}", req.tracks.join("、"))
            };
            format!(
                "你是一个音乐鉴赏专家。请用简洁优美的中文（50-80字）介绍艺术家「{}」。{}",
                req.name, track_list
            )
        }
    };

    let messages = serde_json::json!([
        { "role": "system", "content": "你是一个专业的音乐评论家，擅长用精炼优美的文字介绍音乐作品。" },
        { "role": "user", "content": prompt }
    ]);
    let content = call_deepseek(&messages, 0.8, Some(200)).await?;
    Ok(GenerateDescResult { content })
}
