"use client";
import { useEffect, useRef, useState } from "react";
import { Loader2, Send, Image as ImageIcon, Sparkles, Trash2, MessageSquare, Check } from "lucide-react";

// サーバー側(src/lib/ai.ts の CHAT_MODEL_OPTIONS)と id を揃えること。
const MODEL_OPTIONS = [
  { id: "auto", label: "おまかせ(自動選択)", hint: "無料モデルから自動選択" },
  { id: "gpt-oss-20b", label: "GPT-OSS 20B", hint: "軽量・高速" },
  { id: "gpt-oss-120b", label: "GPT-OSS 120B", hint: "高性能・やや低速" },
  { id: "deepseek-v3", label: "DeepSeek V3.1", hint: "推論・長文が得意" },
  { id: "llama-3.3-70b", label: "Llama 3.3 70B", hint: "バランス型" },
  { id: "gemini", label: "Gemini", hint: "要約/翻訳と同じモデル" },
];

type Role = "user" | "assistant";
type MsgKind = "text" | "image";

interface ChatMsg {
  id: string;
  role: Role;
  kind: MsgKind;
  content: string; // text本文、または画像URL
  prompt?: string; // kind=image のとき元プロンプト
  error?: boolean;
}

const uid = () => Math.random().toString(36).slice(2) + Date.now().toString(36);

export default function AiStudioChat() {
  const [model, setModel] = useState("auto");
  const [imageMode, setImageMode] = useState(false);
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [loading, setLoading] = useState(false);
  const [applyMsg, setApplyMsg] = useState<{ id: string; text: string } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, loading]);

  const send = async () => {
    const text = input.trim();
    if (!text || loading) return;
    setInput("");
    setApplyMsg(null);

    const userMsg: ChatMsg = { id: uid(), role: "user", kind: "text", content: text };
    setLoading(true);

    if (imageMode) {
      setMessages((prev) => [...prev, userMsg]);
      try {
        const res = await fetch("/api/ai/image", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ prompt: text, template: "background" }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "画像の生成に失敗しました");
        setMessages((prev) => [
          ...prev,
          { id: uid(), role: "assistant", kind: "image", content: data.url, prompt: text },
        ]);
      } catch (err) {
        setMessages((prev) => [
          ...prev,
          {
            id: uid(),
            role: "assistant",
            kind: "text",
            content: err instanceof Error ? err.message : "画像の生成に失敗しました",
            error: true,
          },
        ]);
      } finally {
        setLoading(false);
      }
      return;
    }

    const nextMessages = [...messages, userMsg];
    setMessages(nextMessages);
    try {
      const res = await fetch("/api/ai/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          messages: nextMessages
            .filter((m) => m.kind === "text")
            .map((m) => ({ role: m.role, content: m.content })),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "応答の生成に失敗しました");
      setMessages((prev) => [...prev, { id: uid(), role: "assistant", kind: "text", content: data.reply }]);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: uid(),
          role: "assistant",
          kind: "text",
          content: err instanceof Error ? err.message : "応答の生成に失敗しました",
          error: true,
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send();
    }
  };

  const applyToProfile = async (msgId: string, url: string, field: "avatarUrl" | "bannerUrl") => {
    try {
      const res = await fetch("/api/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [field]: url }),
      });
      if (!res.ok) throw new Error();
      setApplyMsg({ id: msgId, text: field === "avatarUrl" ? "アイコンに設定しました" : "バナーに設定しました" });
    } catch {
      setApplyMsg({ id: msgId, text: "設定に失敗しました" });
    }
  };

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center gap-2 flex-wrap px-1">
        <select
          value={model}
          onChange={(e) => setModel(e.target.value)}
          className="input w-auto text-sm py-1.5 pr-7"
        >
          {MODEL_OPTIONS.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
        <span className="text-xs text-muted">{MODEL_OPTIONS.find((m) => m.id === model)?.hint}</span>
        <button
          onClick={() => setMessages([])}
          disabled={messages.length === 0}
          className="ml-auto btn-ghost border border-app text-xs inline-flex items-center gap-1 px-2.5 py-1.5 disabled:opacity-40"
        >
          <Trash2 size={13} /> 会話をクリア
        </button>
      </div>

      <div ref={scrollRef} className="flex-1 overflow-y-auto py-4 space-y-3 min-h-[280px] max-h-[55vh]">
        {messages.length === 0 && (
          <div className="h-full flex flex-col items-center justify-center text-center text-muted gap-2 py-10">
            <MessageSquare size={28} className="opacity-50" />
            <div className="text-sm">モデルを選んでメッセージを送ってみましょう</div>
            <div className="text-xs">画像アイコンをオンにすると、送った内容から画像を生成します</div>
          </div>
        )}
        {messages.map((m) => (
          <div key={m.id} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
            <div
              className={`max-w-[85%] rounded-xl px-3 py-2 text-sm whitespace-pre-wrap break-words ${
                m.role === "user"
                  ? "accent-bg text-white"
                  : m.error
                  ? "bg-tertiary text-red-400"
                  : "bg-tertiary text-primary"
              }`}
            >
              {m.kind === "image" ? (
                <div className="space-y-2">
                  <img src={m.content} alt={m.prompt || "生成画像"} className="rounded-lg max-w-full max-h-72 object-cover" />
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      className="text-xs px-2 py-1 rounded-full bg-secondary/60 hover:bg-secondary text-primary transition-colors"
                      onClick={() => applyToProfile(m.id, m.content, "avatarUrl")}
                    >
                      アイコンに設定
                    </button>
                    <button
                      className="text-xs px-2 py-1 rounded-full bg-secondary/60 hover:bg-secondary text-primary transition-colors"
                      onClick={() => applyToProfile(m.id, m.content, "bannerUrl")}
                    >
                      バナーに設定
                    </button>
                    <a
                      href={m.content}
                      target="_blank"
                      rel="noreferrer"
                      className="text-xs px-2 py-1 rounded-full bg-secondary/60 hover:bg-secondary text-primary transition-colors"
                    >
                      開く
                    </a>
                  </div>
                  {applyMsg?.id === m.id && (
                    <div className="text-xs text-muted inline-flex items-center gap-1">
                      <Check size={11} /> {applyMsg.text}
                    </div>
                  )}
                </div>
              ) : (
                m.content
              )}
            </div>
          </div>
        ))}
        {loading && (
          <div className="flex justify-start">
            <div className="bg-tertiary rounded-xl px-3 py-2 inline-flex items-center gap-2 text-sm text-muted">
              <Loader2 size={14} className="animate-spin" />
              {imageMode ? "画像を生成中..." : "考え中..."}
            </div>
          </div>
        )}
      </div>

      <div className="card modal-panel space-y-2 mt-1">
        <div className="flex items-end gap-2">
          <textarea
            className="input min-h-[44px] max-h-32 resize-none"
            placeholder={imageMode ? "生成したい画像を説明してください" : "メッセージを入力(Shift+Enterで改行)"}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={onKeyDown}
            maxLength={imageMode ? 400 : 4000}
          />
          <button
            onClick={() => setImageMode((v) => !v)}
            title="画像生成モード"
            className={`shrink-0 p-2.5 rounded-md transition-colors ${
              imageMode ? "accent-bg text-white" : "bg-tertiary text-muted hover:text-primary"
            }`}
          >
            <ImageIcon size={17} />
          </button>
          <button
            onClick={send}
            disabled={loading || !input.trim()}
            className="btn shrink-0 inline-flex items-center gap-1.5 px-3.5"
          >
            {loading ? <Loader2 size={15} className="animate-spin" /> : imageMode ? <Sparkles size={15} /> : <Send size={15} />}
          </button>
        </div>
        <div className="text-xs text-muted">
          {imageMode ? "画像生成モード中(Pollinations AI)" : "テキストチャットモード"}
        </div>
      </div>
    </div>
  );
}
