import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";

// 将后端日志(TargetKind::Webview)桥接到浏览器控制台；非 Tauri 环境静默跳过
try {
  if ("__TAURI_INTERNALS__" in window) {
    const { attachConsole } = await import("@tauri-apps/plugin-log");
    await attachConsole();
  }
} catch { /* 日志桥接失败不影响应用启动 */ }

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
