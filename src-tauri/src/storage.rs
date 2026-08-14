use std::path::PathBuf;

use tauri::Manager;

/// 扫描历史文件夹列表的持久化路径
fn folders_path(app: &tauri::AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("scan_folders.json")
}

#[tauri::command]
pub(crate) fn save_scan_folder(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let p = folders_path(&app);
    let mut folders: Vec<String> = if p.exists() {
        let json = std::fs::read_to_string(&p).map_err(|e| format!("读取失败：{e}"))?;
        serde_json::from_str(&json).unwrap_or_default()
    } else {
        Vec::new()
    };
    folders.retain(|f| f != &path);
    folders.insert(0, path);
    if folders.len() > 20 {
        folders.truncate(20);
    }
    let json = serde_json::to_string_pretty(&folders).map_err(|e| format!("序列化失败：{e}"))?;
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{e}"))?;
    }
    std::fs::write(&p, json).map_err(|e| format!("写入失败：{e}"))?;
    Ok(())
}

#[tauri::command]
pub(crate) fn get_scan_folders(app: tauri::AppHandle) -> Result<Vec<String>, String> {
    let p = folders_path(&app);
    if !p.exists() {
        return Ok(Vec::new());
    }
    let json = std::fs::read_to_string(&p).map_err(|e| format!("读取失败：{e}"))?;
    serde_json::from_str(&json).map_err(|e| format!("解析失败：{e}"))
}

#[tauri::command]
pub(crate) fn remove_scan_folder(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let p = folders_path(&app);
    if !p.exists() {
        return Ok(());
    }
    let json = std::fs::read_to_string(&p).map_err(|e| format!("读取失败：{e}"))?;
    let mut folders: Vec<String> = serde_json::from_str(&json).unwrap_or_default();
    folders.retain(|f| f != &path);
    let json = serde_json::to_string_pretty(&folders).map_err(|e| format!("序列化失败：{e}"))?;
    std::fs::write(&p, json).map_err(|e| format!("写入失败：{e}"))?;
    Ok(())
}
