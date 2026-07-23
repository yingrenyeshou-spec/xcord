"use client";
import { useEffect, useRef, useState } from "react";
import {
  Loader2,
  Send,
  Image as ImageIcon,
  Sparkles,
  Trash2,
  MessageSquare,
  Check,
  Download,
  FileArchive,
  Copy,
  Plus,
  History,
  X,
  Eye,
  Bot,
  Search,
  Globe,
  Calculator,
  ChevronDown,
  Wrench,
} from "lucide-react";
import {
  type StudioSession,
  type StudioMessage,
  readSessions,
  upsertSession,
  deleteSession,
  fallbackTitle,
} from "@/lib/aiStudioSessions";

// サーバー側(src/lib/ai.ts の CHAT_MODEL_OPTIONS)と id を揃えること。
// 無料枠で実際に動作するモデルのみ(gpt-oss-20b / gemma-4-31b)+ Gemini。
const MODEL_OPTIONS = [
  { id: "auto", label: "おまかせ(自動選択)", hint: "gpt-oss-20b / gemma-4-31bから自動選択", agent: true },
  { id: "gpt-oss-20b", label: "GPT-OSS 20B", hint: "軽量・高速・コード生成もOK", agent: true },
  { id: "gemma-4-31b", label: "Gemma 4 31B", hint: "やや高性能・コード生成もOK", agent: true },
  { id: "gemini", label: "Gemini", hint: "要約/翻訳と同じモデル", agent: false },
];

const AGENT_THINKING_PHRASES = ["考えています", "必要なツールを検討しています", "調べた内容を整理しています", "回答をまとめています"];

const TOOL_META: Record<string, { label: string; icon: typeof Search }> = {
  web_search: { label: "Web検索", icon: Search },
  fetch_url: { label: "URLを取得", icon: Globe },
  calculator: { label: "計算", icon: Calculator },
  xcord_search_posts: { label: "Xcord内検索", icon: MessageSquare },
};

function ToolSteps({ steps }: { steps: NonNullable<StudioMessage["steps"]> }) {
  const [open, setOpen] = useState(false);
  if (!steps || steps.length === 0) return null;
  return (
    <div className="mb-2 rounded-lg border border-app/70 bg-primary/30 overflow-hidden">
      <button
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-muted hover:text-primary transition-colors"
      >
        <Wrench size={12} className="shrink-0" />
        <span>{steps.length}回ツールを使用しました</span>
        <ChevronDown size={13} className={`ml-auto shrink-0 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div className="px-2.5 pb-2 space-y-1.5">
          {steps.map((s, i) => {
            const meta = TOOL_META[s.tool] || { label: s.tool, icon: Wrench };
            const Icon = meta.icon;
            const argSummary = Object.values(s.args || {})[0];
            return (
              <div key={i} className="text-xs bg-tertiary/60 rounded-md p-2 space-y-1">
                <div className="flex items-center gap-1.5 font-medium text-primary/90">
                  <Icon size={12} className="shrink-0 text-accent" />
                  <span>{meta.label}</span>
                  {typeof argSummary === "string" && argSummary && (
                    <span className="text-muted truncate">「{argSummary}」</span>
                  )}
                </div>
                <div className="text-muted whitespace-pre-wrap break-words line-clamp-4">{s.result}</div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

type Template = "icon" | "banner" | "background";

const TEMPLATES: { id: Template; label: string }[] = [
  { id: "icon", label: "アイコン" },
  { id: "banner", label: "バナー" },
  { id: "background", label: "背景" },
];

const TEMPLATE_SUGGESTIONS: Record<Template, string[]> = {
  icon: ["宇宙をイメージしたネオンの狐", "水彩画タッチの猫の横顔", "サイバーパンクなロボット"],
  banner: ["夕焼けの都市の空撮", "パステルカラーの抽象グラデーション", "星空と山のシルエット"],
  background: ["幾何学模様のグラデーション背景", "淡い雲と光のグラデーション", "和柄をモダンにした模様"],
};

const THINKING_PHRASES = ["考えています", "内容を整理しています", "もう少しで完成します", "回答をまとめています"];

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

function mimeFromExt(ext: string): string {
  const map: Record<string, string> = {
    html: "text/html", css: "text/css", js: "text/javascript", jsx: "text/javascript",
    ts: "text/plain", tsx: "text/plain", json: "application/json", md: "text/markdown",
    svg: "image/svg+xml", xml: "application/xml",
  };
  return map[ext.toLowerCase()] || "text/plain";
}

function isHtmlFile(file: CodeFile): boolean {
  if (file.lang.toLowerCase() === "html") return true;
  return !!file.filename && /\.html?$/i.test(file.filename);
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

function previewHtml(content: string) {
  const blob = new Blob([content], { type: "text/html" });
  const url = URL.createObjectURL(blob);
  window.open(url, "_blank", "noopener,noreferrer");
  // タブを開くまで少し猶予を持たせてからURLを解放する
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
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
  const ext = extFromLang(file.lang);
  const name = file.filename || `無題.${ext}`;
  const html = isHtmlFile(file);
  return (
    <div className="rounded-lg overflow-hidden border border-app bg-primary/40 my-1.5">
      <div className="flex items-center justify-between px-2.5 py-1.5 bg-tertiary text-xs text-muted">
        <span className="truncate">{name}</span>
        <div className="flex items-center gap-1 shrink-0">
          {html && (
            <button
              className="p-1 rounded hover:text-primary"
              title="プレビューを開く"
              onClick={() => previewHtml(file.code)}
            >
              <Eye size={13} />
            </button>
          )}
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
            onClick={() => downloadBlob(name, file.code, mimeFromExt(ext))}
          >
            <Download size={13} />
          </button>
        </div>
      </div>
      <pre className="p-2.5 text-xs overflow-x-auto max-h-72"><code>{file.code}</code></pre>
      {html && (
        <div className="px-2.5 py-1.5 border-t border-app">
          <button
            onClick={() => previewHtml(file.code)}
            className="text-xs px-2.5 py-1 rounded-full bg-secondary/60 hover:bg-secondary text-primary inline-flex items-center gap-1.5 transition-colors"
          >
            <Eye size={12} /> サイトをプレビュー
          </button>
        </div>
      )}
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

function newSession(model: string): StudioSession {
  const now = new Date().toISOString();
  return {
    id: uid(),
    title: "新しい会話",
    titleGenerated: false,
    model,
    messages: [],
    createdAt: now,
    updatedAt: now,
  };
}

export default function AiStudioChat() {
  const [sessions, setSessions] = useState<StudioSession[]>([]);
  const [current, setCurrent] = useState<StudioSession>(() => newSession("auto"));
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [hydrated, setHydrated] = useState(false);

  const [imageMode, setImageMode] = useState(false);
  const [agentMode, setAgentMode] = useState(false);
  const [template, setTemplate] = useState<Template>("icon");
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadingPrompt, setLoadingPrompt] = useState("");
  const [imgProgress, setImgProgress] = useState(0);
  const [phraseIdx, setPhraseIdx] = useState(0);
  const [dots, setDots] = useState("");
  const [applyMsg, setApplyMsg] = useState<{ id: string; text: string } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  // 初回マウント時にlocalStorageから会話履歴を読み込む
  useEffect(() => {
    const saved = readSessions();
    setSessions(saved);
    setHydrated(true);
  }, []);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [current.messages, loading]);

  // 「考え中」の表示をゆっくり切り替えて、生成中でも何か動いている感じを出す
  useEffect(() => {
    if (!loading || imageMode) return;
    setPhraseIdx(0);
    const phrases = agentMode ? AGENT_THINKING_PHRASES : THINKING_PHRASES;
    const t = setInterval(() => setPhraseIdx((i) => (i + 1) % phrases.length), 1800);
    return () => clearInterval(t);
  }, [loading, imageMode, agentMode]);

  // 生成中であることが視覚的に伝わるよう「...」を点滅させる
  useEffect(() => {
    if (!loading) {
      setDots("");
      return;
    }
    const t = setInterval(() => setDots((d) => (d.length >= 3 ? "" : d + ".")), 450);
    return () => clearInterval(t);
  }, [loading]);

  // 画像生成中は疑似プログレスバーを進めて、待ち時間を退屈にしない
  useEffect(() => {
    if (!loading || !imageMode) {
      return;
    }
    setImgProgress(6);
    const t = setInterval(() => {
      setImgProgress((p) => (p >= 92 ? p : p + Math.max(1, (92 - p) / 12)));
    }, 350);
    return () => clearInterval(t);
  }, [loading, imageMode]);

  const persist = (session: StudioSession) => {
    upsertSession(session);
    setSessions((prev) => {
      const others = prev.filter((s) => s.id !== session.id);
      return [session, ...others].sort((a, b) => +new Date(b.updatedAt) - +new Date(a.updatedAt));
    });
  };

  const generateTitle = async (sessionId: string, userText: string) => {
    try {
      const res = await fetch("/api/ai/title", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userText }),
      });
      const data = await res.json();
      const title = typeof data?.title === "string" && data.title.trim() ? data.title.trim() : null;
      if (!title) return;
      // このタイミングでは並行してチャット/画像応答が保存済みかもしれないので、
      // 保存済みの最新データを読み直し、タイトルだけを上書きして書き戻す(メッセージを消さないため)
      const latestStored = readSessions().find((s) => s.id === sessionId);
      const merged: StudioSession = latestStored
        ? { ...latestStored, title, titleGenerated: true }
        : { ...current, title, titleGenerated: true };
      persist(merged);
      setCurrent((c) => (c.id === sessionId ? { ...c, title, titleGenerated: true } : c));
    } catch {
      // タイトル生成の失敗は致命的ではないので黙って諦める(暫定タイトルのまま)
    }
  };

  const startNewChat = () => {
    setCurrent(newSession(current.model));
    setImageMode(false);
    setAgentMode(false);
    setApplyMsg(null);
    setSidebarOpen(false);
  };

  const selectSession = (id: string) => {
    const s = sessions.find((x) => x.id === id);
    if (!s) return;
    setCurrent(s);
    setApplyMsg(null);
    setSidebarOpen(false);
  };

  const removeSession = (id: string) => {
    deleteSession(id);
    setSessions((prev) => prev.filter((s) => s.id !== id));
    if (current.id === id) startNewChat();
  };

  const send = async () => {
    const text = input.trim();
    if (!text || loading) return;
    setInput("");
    setApplyMsg(null);

    const isFirstMessage = current.messages.length === 0;
    const userMsg: StudioMessage = { id: uid(), role: "user", kind: "text", content: text };
    const withUser: StudioSession = {
      ...current,
      messages: [...current.messages, userMsg],
      title: isFirstMessage && !current.titleGenerated ? fallbackTitle(text) : current.title,
      updatedAt: new Date().toISOString(),
    };
    setCurrent(withUser);
    persist(withUser);
    setLoading(true);
    setLoadingPrompt(text);

    // タイトルはAIに自動でつけてもらう(会話の最初のメッセージ送信と同時に裏で実行)
    if (isFirstMessage) generateTitle(withUser.id, text);

    if (imageMode) {
      try {
        const res = await fetch("/api/ai/image", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ prompt: text, template }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "画像の生成に失敗しました");
        setImgProgress(100);
        const withReply: StudioSession = {
          ...withUser,
          messages: [...withUser.messages, { id: uid(), role: "assistant", kind: "image", content: data.url, prompt: text }],
          updatedAt: new Date().toISOString(),
        };
        setCurrent((c) => (c.id === withReply.id ? withReply : c));
        persist(withReply);
      } catch (err) {
        const withReply: StudioSession = {
          ...withUser,
          messages: [
            ...withUser.messages,
            {
              id: uid(),
              role: "assistant",
              kind: "text",
              content: err instanceof Error ? err.message : "画像の生成に失敗しました",
              error: true,
            },
          ],
          updatedAt: new Date().toISOString(),
        };
        setCurrent((c) => (c.id === withReply.id ? withReply : c));
        persist(withReply);
      } finally {
        setLoading(false);
        setTimeout(() => setImgProgress(0), 500);
      }
      return;
    }

    try {
      const res = await fetch("/api/ai/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: current.model,
          agentMode: agentMode && isCodingModel,
          messages: withUser.messages
            .filter((m) => m.kind === "text")
            .map((m) => ({ role: m.role, content: m.content })),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "応答の生成に失敗しました");
      const withReply: StudioSession = {
        ...withUser,
        messages: [
          ...withUser.messages,
          { id: uid(), role: "assistant", kind: "text", content: data.reply, steps: data.steps },
        ],
        updatedAt: new Date().toISOString(),
      };
      setCurrent((c) => (c.id === withReply.id ? withReply : c));
      persist(withReply);
    } catch (err) {
      const withReply: StudioSession = {
        ...withUser,
        messages: [
          ...withUser.messages,
          {
            id: uid(),
            role: "assistant",
            kind: "text",
            content: err instanceof Error ? err.message : "応答の生成に失敗しました",
            error: true,
          },
        ],
        updatedAt: new Date().toISOString(),
      };
      setCurrent((c) => (c.id === withReply.id ? withReply : c));
      persist(withReply);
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

  const setModel = (model: string) => {
    const updated = { ...current, model };
    setCurrent(updated);
    if (updated.messages.length > 0) persist(updated);
  };

  const isCodingModel = current.model !== "gemini";
  const messages = current.messages;

  const sidebarContent = (
    <div className="flex flex-col h-full">
      <div className="p-2.5 border-b border-app flex items-center gap-2">
        <button
          onClick={startNewChat}
          className="btn flex-1 text-sm inline-flex items-center justify-center gap-1.5 py-1.5"
        >
          <Plus size={14} /> 新しい会話
        </button>
        <button
          onClick={() => setSidebarOpen(false)}
          className="md:hidden p-1.5 rounded-md text-muted hover:text-primary"
        >
          <X size={16} />
        </button>
      </div>
      <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
        {hydrated && sessions.length === 0 && (
          <div className="text-xs text-muted text-center py-8 px-3">
            まだ会話履歴がありません。
            <br />
            メッセージを送ると、AIが自動でタイトルをつけてここに保存されます。
          </div>
        )}
        {sessions.map((s) => (
          <div
            key={s.id}
            onClick={() => selectSession(s.id)}
            className={`group flex items-center gap-1.5 rounded-md px-2.5 py-2 text-sm cursor-pointer transition-colors ${
              s.id === current.id ? "bg-tertiary text-primary" : "text-muted hover:bg-tertiary/60 hover:text-primary"
            }`}
          >
            <MessageSquare size={13} className="shrink-0 opacity-60" />
            <span className="flex-1 truncate">{s.title}</span>
            <button
              onClick={(e) => {
                e.stopPropagation();
                removeSession(s.id);
              }}
              title="削除"
              className="opacity-0 group-hover:opacity-100 p-1 rounded hover:text-red-400 shrink-0"
            >
              <Trash2 size={12} />
            </button>
          </div>
        ))}
      </div>
    </div>
  );

  return (
    <div className="flex h-full min-h-0">
      {/* モバイル用オーバーレイ */}
      {sidebarOpen && (
        <div className="fixed inset-0 z-40 md:hidden">
          <div className="absolute inset-0 bg-black/50" onClick={() => setSidebarOpen(false)} />
          <div className="absolute left-0 top-0 bottom-0 w-72 bg-secondary border-r border-app modal-panel">
            {sidebarContent}
          </div>
        </div>
      )}
      {/* デスクトップ用サイドバー */}
      <aside className="hidden md:flex md:flex-col w-60 shrink-0 border-r border-app bg-secondary/40">
        {sidebarContent}
      </aside>

      <div className="flex-1 flex flex-col min-w-0">
        <header className="border-b border-app px-3 py-2.5 space-y-2">
          <div className="flex items-center gap-2">
            <button
              onClick={() => setSidebarOpen(true)}
              className="md:hidden p-1.5 rounded-md text-muted hover:text-primary shrink-0"
              title="会話履歴"
            >
              <History size={18} />
            </button>
            <div className="font-bold text-lg flex items-center gap-1.5 truncate">
              <Sparkles size={17} className="text-accent shrink-0" />
              <span className="truncate">{current.title}</span>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <select
              value={current.model}
              onChange={(e) => setModel(e.target.value)}
              className="input w-auto text-sm py-1.5 pr-7"
            >
              {MODEL_OPTIONS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
            <span className="text-xs text-muted hidden sm:inline">
              {imageMode
                ? "画像生成モード(Pollinations AI)"
                : agentMode
                ? "エージェントモード:Web検索・URL取得・計算・Xcord内検索を自律的に使用"
                : MODEL_OPTIONS.find((m) => m.id === current.model)?.hint}
            </span>
            {isCodingModel && (
              <button
                onClick={() => {
                  setAgentMode((v) => !v);
                  if (!agentMode) setImageMode(false);
                }}
                title="エージェントモード(ツールを使って自律的に調べる)"
                className={`shrink-0 text-xs px-2.5 py-1.5 rounded-md inline-flex items-center gap-1.5 transition-colors ${
                  agentMode ? "accent-bg text-white" : "bg-tertiary text-muted hover:text-primary"
                }`}
              >
                <Bot size={14} /> エージェント
              </button>
            )}
            <button
              onClick={() => {
                const cleared = { ...current, messages: [], updatedAt: new Date().toISOString() };
                setCurrent(cleared);
                persist(cleared);
              }}
              disabled={messages.length === 0}
              className="ml-auto btn-ghost border border-app text-xs inline-flex items-center gap-1 px-2.5 py-1.5 disabled:opacity-40"
            >
              <Trash2 size={13} /> クリア
            </button>
          </div>
          {isCodingModel && !imageMode && !agentMode && (
            <div className="text-xs text-muted">
              コード生成/サイト作成に対応。「サイトを作って」のように頼むとHTMLファイルとしてプレビュー・ダウンロードできます
            </div>
          )}
          {agentMode && !imageMode && (
            <div className="text-xs text-muted flex flex-wrap items-center gap-1">
              <Search size={11} className="shrink-0" /> Web検索
              <Globe size={11} className="shrink-0 ml-1.5" /> URL取得
              <Calculator size={11} className="shrink-0 ml-1.5" /> 計算
              <MessageSquare size={11} className="shrink-0 ml-1.5" /> Xcord内検索
              <span className="ml-1">のツールを必要に応じて自動で使います</span>
            </div>
          )}
          {imageMode && (
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              {TEMPLATES.map((t) => (
                <button
                  key={t.id}
                  onClick={() => setTemplate(t.id)}
                  className={`text-xs px-2.5 py-1 rounded-full transition-colors ${
                    template === t.id ? "accent-bg text-white" : "bg-tertiary text-muted hover:text-primary"
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          )}
        </header>

        <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-3 min-h-0">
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
                  <div>
                    {m.steps && m.steps.length > 0 && <ToolSteps steps={m.steps} />}
                    <MessageContent content={m.content} />
                  </div>
                ) : (
                  <div className="whitespace-pre-wrap break-words">{m.content}</div>
                )}
              </div>
            </div>
          ))}
          {loading && (
            <div className="flex justify-start">
              <div className="bg-tertiary rounded-xl px-3 py-2 max-w-[85%] text-sm text-muted space-y-1.5">
                <div className="inline-flex items-center gap-2">
                  <Loader2 size={14} className="animate-spin shrink-0" />
                  <span>
                    {imageMode
                      ? `「${loadingPrompt}」を生成中`
                      : (agentMode ? AGENT_THINKING_PHRASES : THINKING_PHRASES)[phraseIdx]}
                    {dots}
                  </span>
                </div>
                {imageMode && (
                  <div className="w-48 h-1 rounded-full bg-primary/40 overflow-hidden">
                    <div
                      className="h-full accent-bg rounded-full transition-[width] duration-300 ease-out"
                      style={{ width: `${imgProgress}%` }}
                    />
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="border-t border-app p-3 space-y-2">
          {imageMode && (
            <div className="flex flex-wrap gap-1.5">
              {TEMPLATE_SUGGESTIONS[template].map((s) => (
                <button
                  key={s}
                  onClick={() => setInput(s)}
                  className="text-xs px-2.5 py-1 rounded-full bg-tertiary text-muted hover:text-primary transition-colors"
                >
                  {s}
                </button>
              ))}
            </div>
          )}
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
              onClick={() => {
                setImageMode((v) => !v);
                if (!imageMode) setAgentMode(false);
              }}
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
        </div>
      </div>
    </div>
  );
}
