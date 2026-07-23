"use client";
import { useEffect, useRef, useState } from "react";
import { Loader2, Send, Image as ImageIcon, Sparkles, Trash2, MessageSquare, Check, Download, FileArchive, Copy } from "lucide-react";

// サーバー側(src/lib/ai.ts の CHAT_MODEL_OPTIONS)と id を揃えること。
// 無料枠で実際に動作するモデルのみ(gpt-oss-20b / gemma-4-31b)+ Gemini。
const MODEL_OPTIONS = [
  { id: "auto", label: "おまかせ(自動選択)", hint: "gpt-oss-20b / gemma-4-31bから自動選択" },
  { id: "gpt-oss-20b", label: "GPT-OSS 20B", hint: "軽量・高速・コード生成もOK" },
  { id: "gemma-4-31b", label: "Gemma 4 31B", hint: "やや高性能・コード生成もOK" },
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

interface CodeFile {
  lang: string;
  filename: string | null;
  code: string;
}

const uid = () => Math.random().toString(36).slice(2) + Date.now().toString(36);

// ```lang:path/to/file.ext\n...\n``` 形式(pathは省略可)のコードブロックを抽出する。
// テキストと交互に並ぶ配列を返す。
function parseContent(content: string): ({ type: "text"; text: string } | { type: "code"; file: CodeFile })[] {
  const parts: ({ type: "text"; text: string } | { type: "code"; file: CodeFile })[] = [];
  const re = /```([a-zA-Z0-9_+-]*)(?::([^\n`]+))?\n([\s\S]*?)```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(content)) !== null) {
    if (match.index > lastIndex) {
      const text = content.slice(lastIndex, match.index);
      if (text.trim()) parts.push({ type: "text", text });
    }
    parts.push({
      type: "code",
      file: { lang: match[1] || "", filename: match[2]?.trim() || null, code: match[3].replace(/\n$/, "") },
    });
    lastIndex = re.lastIndex;
  }
  if (lastIndex < content.length) {
    const text = content.slice(lastIndex);
    if (text.trim()) parts.push({ type: "text", text });
  }
  if (parts.length === 0 && content.trim()) parts.push({ type: "text", text: content });
  return parts;
}

function extFromLang(lang: string): string {
  const map: Record<string, string> = {
    ts: "ts", tsx: "tsx", js: "js", jsx: "jsx", json: "json", py: "py", python: "py",
    html: "html", css: "css", sh: "sh", bash: "sh", yaml: "yaml", yml: "yaml", md: "md",
    java: "java", go: "go", rs: "rs", c: "c", cpp: "cpp", rb: "rb", php: "php", sql: "sql",
  };
  return map[lang.toLowerCase()] || "txt";
}

function downloadBlob(filename: string, content: string, mime = "text/plain") {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

async function downloadZip(files: CodeFile[]) {
  const JSZip = (await import("jszip")).default;
  const zip = new JSZip();
  files.forEach((f, i) => {
    const name = f.filename || `file${i + 1}.${extFromLang(f.lang)}`;
    zip.file(name, f.code);
  });
  const blob = await zip.generateAsync({ type: "blob" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "xcord-ai-code.zip";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function CodeBlock({ file }: { file: CodeFile }) {
  const [copied, setCopied] = useState(false);
  const name = file.filename || `無題.${extFromLang(file.lang)}`;
  return (
    <div className="rounded-lg overflow-hidden border border-app bg-primary/40 my-1.5">
      <div className="flex items-center justify-between px-2.5 py-1.5 bg-tertiary text-xs text-muted">
        <span className="truncate">{name}</span>
        <div className="flex items-center gap-1 shrink-0">
          <button
            className="p-1 rounded hover:text-primary"
            title="コピー"
            onClick={async () => {
              await navigator.clipboard.writeText(file.code);
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            }}
          >
            {copied ? <Check size={13} /> : <Copy size={13} />}
          </button>
          <button
            className="p-1 rounded hover:text-primary"
            title="ダウンロード"
            onClick={() => downloadBlob(file.filename || `file.${extFromLang(file.lang)}`, file.code)}
          >
            <Download size={13} />
          </button>
        </div>
      </div>
      <pre className="p-2.5 text-xs overflow-x-auto max-h-72"><code>{file.code}</code></pre>
    </div>
  );
}

function MessageContent({ content }: { content: string }) {
  const parts = parseContent(content);
  const files = parts.filter((p): p is { type: "code"; file: CodeFile } => p.type === "code").map((p) => p.file);
  return (
    <div>
      {parts.map((p, i) =>
        p.type === "text" ? (
          <div key={i} className="whitespace-pre-wrap break-words">
            {p.text.trim()}
          </div>
        ) : (
          <CodeBlock key={i} file={p.file} />
        )
      )}
      {files.length >= 2 && (
        <button
          onClick={() => downloadZip(files)}
          className="mt-1.5 text-xs px-2.5 py-1.5 rounded-full bg-secondary/60 hover:bg-secondary text-primary inline-flex items-center gap-1.5 transition-colors"
        >
          <FileArchive size={13} /> {files.length}ファイルをzipでダウンロード
        </button>
      )}
    </div>
  );
}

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

  const isCodingModel = model !== "gemini";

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
      {isCodingModel && (
        <div className="px-1 mt-1 text-xs text-muted">
          コード生成に対応。複数ファイルを頼むとファイルごとにダウンロード/まとめてzip化できます
        </div>
      )}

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
              className={`max-w-[85%] rounded-xl px-3 py-2 text-sm ${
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
              ) : m.role === "assistant" && !m.error ? (
                <MessageContent content={m.content} />
              ) : (
                <div className="whitespace-pre-wrap break-words">{m.content}</div>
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
            maxLength={imageMode ? 400 : 6000}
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
