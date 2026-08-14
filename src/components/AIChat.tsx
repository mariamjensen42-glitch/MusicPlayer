import { useState, useRef, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import "./AIChat.css";

export interface ChatMessage {
  role: "user" | "assistant" | "system";
  content: string;
}

// System prompt defines the assistant's persona. It is prepended to every
// request but is NOT part of the visible conversation.
const SYSTEM_PROMPT = "你是一个友好、简洁、准确的中文助手，回答要有帮助。";

const GREETING: ChatMessage = {
  role: "assistant",
  content: "你好！我是接入 DeepSeek 的小助手，可以结合上下文连续聊天，有什么可以帮你的？",
};

export function AIChat() {
  // `messages` holds the real conversation (user/assistant turns). The greeting
  // above is shown separately and never sent to the API.
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  // 并发锁：防止快速双击/连按 Enter 时两次请求并发（丢消息/重复回复）
  const loadingRef = useRef(false);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [messages, loading]);

  async function send() {
    const text = input.trim();
    if (!text || loadingRef.current) return;
    loadingRef.current = true;

    setError(null);
    // Append the new user turn to the full conversation history.
    const nextMessages: ChatMessage[] = [
      ...messages,
      { role: "user", content: text },
    ];
    setMessages(nextMessages);
    setInput("");
    setLoading(true);

    try {
      // Always send the full history (system + every past turn) so the model
      // keeps context across multiple exchanges.
      const payload = [
        { role: "system", content: SYSTEM_PROMPT },
        ...nextMessages.map((m) => ({ role: m.role, content: m.content })),
      ];
      const reply = await invoke<string>("chat_deepseek", { messages: payload });
      setMessages((prev) => [...prev, { role: "assistant", content: reply }]);
    } catch (e) {
      setError(typeof e === "string" ? e : String(e));
    } finally {
      loadingRef.current = false;
      setLoading(false);
    }
  }

  function clear() {
    setMessages([]);
    setError(null);
    setInput("");
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  }

  return (
    <div className="chat">
      <div className="chat-header">
        <span className="chat-title">AI 聊天 · 多轮对话</span>
        <button className="chat-clear" onClick={clear} disabled={loading || messages.length === 0}>
          清空对话
        </button>
      </div>

      <div className="chat-messages" ref={scrollRef}>
        <div className="bubble-row assistant">
          <div className="bubble assistant">{GREETING.content}</div>
        </div>
        {messages.map((m, i) => (
          <div key={i} className={`bubble-row ${m.role}`}>
            <div className={`bubble ${m.role}`}>{m.content}</div>
          </div>
        ))}
        {loading && (
          <div className="bubble-row assistant">
            <div className="bubble assistant typing">思考中…</div>
          </div>
        )}
      </div>

      {error && <div className="chat-error">⚠️ {error}</div>}

      <div className="chat-input">
        <textarea
          value={input}
          onChange={(e) => setInput(e.currentTarget.value)}
          onKeyDown={onKeyDown}
          placeholder="输入消息，Enter 发送，Shift + Enter 换行"
          rows={2}
        />
        <button onClick={send} disabled={loading || !input.trim()}>
          {loading ? "发送中" : "发送"}
        </button>
      </div>
    </div>
  );
}
