"use client";
import { useEffect, useRef, useState } from "react";
import { optimizedImageUrl, isAllowedAiSessionImageUrl } from "@/lib/imagekitUrl";
import { clearClientRequestId, resolveClientRequestId, type ClientRequestIdSlot } from "@/lib/clientRequestId";
import { safeHref } from "@/lib/safeHref";
import { AI_PERSONAS, type AiPersonaId } from "@/lib/aiPersona";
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
  RotateCcw,
  History,
  X,
  Eye,
  Bot,
  Search,
  Globe,
  Calculator,
  ChevronDown,
  Wrench,
  Share2,
  Paperclip,
  FileText,
  AlertCircle,
  Pencil,
} from "lucide-react";
import {
  type StudioSession,
  type StudioMessage,
  type StudioAttachmentKind,
  type StudioAttachmentMeta,
  type StudioTask,
  type StudioQuestion,
  readSessions,
  replaceSessions,
  upsertSession,
  deleteSession,
  fallbackTitle,
} from "@/lib/aiStudioSessions";
import VisibilityPicker, { type Visibility } from "./VisibilityPicker";
import { LogoMark } from "./Logo";
import { renderAiMarkdown, stripAiMarkdown } from "@/lib/aiMarkdown";

// サーバー側(src/lib/ai.ts の CHAT_MODEL_OPTIONS)と id を揃えること。
// 無料枠で実際に動作するモデルのみ(gpt-oss-20b / gemma-4-31b)+ Gemini。
const MODEL_OPTIONS = [
  { id: "grok", label: "Grok 4.7 (xAI)", hint: "Web検索対応・利用トークンと出典を表示", agent: false, external: false, requiresKey: true },
  { id: "auto", label: "おまかせ(自動フォールバック)", hint: "OpenRouter → Groqへ自動切替。失敗時も会話を継続", agent: true, external: false, requiresKey: false },
  { id: "gpt-oss-20b", label: "GPT-OSS 20B", hint: "軽量・高速・コード生成もOK", agent: true, external: false, requiresKey: false },
  { id: "gemma-4-31b", label: "Gemma 4 31B", hint: "やや高性能・コード生成もOK", agent: true, external: false, requiresKey: false },
  { id: "gemini", label: "Gemini", hint: "要約/翻訳と同じモデル", agent: false, external: false, requiresKey: false },
  // 検閲なし・上位モデルだけ (35B級)。弱い/未検証モデルは並べない。
  // requiresKey のモデルは、サーバーにキーが設定されている場合だけ表示する
  // (/api/ai/models が表示可能なidだけを返す。未設定なら選択肢に出さない)。
  { id: "ext-horde-qwen4-35b", label: "Qwen4 35B-A3B（検閲なし）", hint: "35B級・検閲なし。混雑時は遅くなることがあります", agent: false, external: true, requiresKey: false },
  { id: "ext-horde-qwen35-35b", label: "Qwen3.8 Flash Next（AI Horde）", hint: "長コンテキスト対応。混雑時は遅くなることがあります", agent: false, external: true, requiresKey: false },
  { id: "ext-inferway-qwen4-35b", label: "Qwen4 35B-A3B（検閲なし・Inferway）", hint: "35B級・検閲なし", agent: false, external: true, requiresKey: true },
  { id: "ext-kitani-qwen4-35b", label: "Qwen4 35B-A3B（検閲なし・Kitani）", hint: "35B級・検閲なし", agent: false, external: true, requiresKey: true },
];
const MODEL_PREF_KEY = "xcord-ai-studio-model";
const PERSONA_PREF_KEY = "xcord-ai-studio-persona";

const TOOL_META: Record<string, { label: string; icon: typeof Search }> = {
  web_search: { label: "Web検索", icon: Search },
  fetch_url: { label: "URLを取得", icon: Globe },
  calculator: { label: "計算", icon: Calculator },
  xcord_search_posts: { label: "Xcord内検索", icon: MessageSquare },
  xcord_recent_posts: { label: "Xcordの投稿を閲覧", icon: MessageSquare },
  delegate_subtask: { label: "別のAIに作業を分担", icon: Bot },
};

function ToolSteps({ steps }: { steps: NonNullable<StudioMessage["steps"]> }) {
  const [open, setOpen] = useState(false);
  if (!steps || steps.length === 0) return null;
  return (
    <div className="mb-2 rounded-xl border border-app/70 bg-primary/30 shadow-[0_16px_40px_rgba(0,0,0,.16)] backdrop-blur-sm overflow-hidden">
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
              <div key={i} className="text-xs bg-tertiary/70 rounded-xl p-2.5 space-y-1 border border-app/60">
                <div className="flex items-center gap-1.5 font-medium text-primary/90">
                  <Icon size={12} className="shrink-0 text-accent" />
                  <span>{meta.label}</span>
                  {typeof argSummary === "string" && argSummary && (
                    <span className="text-muted truncate">「{argSummary}」</span>
                  )}
                </div>
                <div className="text-muted whitespace-pre-wrap break-words line-clamp-4">{stripAiMarkdown(s.result)}</div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function TaskChecklist({ tasks }: { tasks: StudioTask[] }) {
  if (!tasks || tasks.length === 0) return null;
  const doneCount = tasks.filter((t) => t.done).length;
  return (
    <div className="mb-2 rounded-xl border border-app/70 bg-primary/30 shadow-[0_16px_40px_rgba(0,0,0,.16)] backdrop-blur-sm overflow-hidden">
      <div className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-muted border-b border-app/50">
        <Check size={12} className="shrink-0" />
        <span>
          タスク進行状況({doneCount}/{tasks.length})
        </span>
      </div>
      <div className="px-2.5 py-2 space-y-1">
        {tasks.map((t, i) => (
          <div key={i} className="flex items-start gap-1.5 text-xs">
            <span
              className={`shrink-0 mt-0.5 w-3.5 h-3.5 rounded-sm border flex items-center justify-center ${
                t.done ? "accent-bg border-transparent text-white" : "border-muted"
              }`}
            >
              {t.done && <Check size={10} />}
            </span>
            <span className={t.done ? "text-muted line-through" : "text-primary/90"}>{t.text}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function QuestionPrompt({
  questions,
  answered,
  onAnswer,
}: {
  questions: StudioQuestion[];
  answered?: boolean;
  onAnswer: (question: string, option: string) => void;
}) {
  if (!questions || questions.length === 0) return null;
  return (
    <div className="mt-2 space-y-2.5">
      {questions.map((q, i) => (
        <div key={i} className="space-y-1.5">
          <div className="text-xs font-medium text-primary/90">{q.question}</div>
          <div className="flex flex-wrap gap-1.5">
            {q.options.map((opt, j) => (
              <button
                key={j}
                disabled={answered}
                onClick={() => onAnswer(q.question, opt)}
                className="text-xs px-2.5 py-1.5 rounded-full bg-secondary/70 hover:bg-secondary text-primary border border-app/60 transition-colors disabled:opacity-40 disabled:hover:bg-secondary/60"
              >
                {opt}
              </button>
            ))}
          </div>
        </div>
      ))}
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

// 回答の直後に表示するフォローアップ提案チップ。タップするとそのまま次の質問として送る。
const FOLLOW_UP_CHIPS = ["もっと詳しく", "具体例を挙げて", "簡単にまとめて", "表にまとめて"];

// ---- ファイル添付(テキスト/画像) ----
// サーバー側(src/app/api/ai/chat/route.ts)の上限と揃えること。
const MAX_ATTACHMENTS = 3;
const MAX_TEXT_FILE_BYTES = 300 * 1024; // 300KB
const MAX_TEXT_ATTACHMENT_CHARS = 4000;
const MAX_IMAGE_FILE_BYTES = 15 * 1024 * 1024; // 15MB(圧縮前の元ファイル)

// 中身をそのまま読み込んで渡せるテキスト/コード系の拡張子。
const TEXT_ATTACHMENT_EXTENSIONS = new Set([
  "txt", "md", "markdown", "csv", "log", "json", "yaml", "yml", "xml", "toml", "ini", "env",
  "js", "mjs", "cjs", "jsx", "ts", "tsx", "py", "rb", "php", "go", "rs", "java", "kt", "c", "cpp",
  "h", "hpp", "cs", "sql", "sh", "bash", "html", "htm", "css", "scss", "vue", "svelte",
]);

interface PendingAttachment {
  id: string;
  kind: StudioAttachmentKind;
  name: string;
  content?: string; // kind: "text"
  mimeType?: string; // kind: "image"
  dataBase64?: string; // kind: "image"
  thumbnail?: string; // kind: "image" (表示用の小さいdata URL)
}

function extOf(name: string): string {
  const idx = name.lastIndexOf(".");
  return idx >= 0 ? name.slice(idx + 1).toLowerCase() : "";
}

function isTextAttachmentFile(file: File): boolean {
  if (file.type.startsWith("text/")) return true;
  if (file.type === "application/json") return true;
  return TEXT_ATTACHMENT_EXTENSIONS.has(extOf(file.name));
}

function readFileAsText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("読み込みに失敗しました"));
    reader.readAsText(file);
  });
}

// 画像を指定サイズ以下にリサイズしてJPEGのdata URLにする(送信用・サムネイル用で共用)。
function resizeImageToDataUrl(file: File, maxSize: number, quality: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        let { width, height } = img;
        if (width > maxSize || height > maxSize) {
          if (width >= height) { height = Math.round((height * maxSize) / width); width = maxSize; }
          else { width = Math.round((width * maxSize) / height); height = maxSize; }
        }
        const canvas = document.createElement("canvas");
        canvas.width = width; canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) return reject(new Error("canvas unsupported"));
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.onerror = () => reject(new Error("画像の読み込みに失敗しました"));
      img.src = reader.result as string;
    };
    reader.onerror = () => reject(new Error("画像の読み込みに失敗しました"));
    reader.readAsDataURL(file);
  });
}

function dataUrlToBase64(dataUrl: string): string {
  const idx = dataUrl.indexOf(",");
  return idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl;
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

// C3: 以前は Blob URL を window.open していたが、Blob URL は作成元の
// オリジンを継承するため、AI 出力中の <script> が xcord オリジンで実行され
// Cookie / localStorage に触れた。HtmlSnippetCard と同じく、
// sandbox="allow-scripts" (allow-same-origin なし) の iframe
// に srcDoc で流し込む方式に限定する。新しいタブは開かない。
async function downloadZip(files: CodeFile[]) {
  const JSZip = (await import("jszip")).default;
  const zip = new JSZip();
  const usedNames = new Set<string>();
  files.forEach((f, i) => {
    // 2026-12-16 連続スイープ 0941 #16: AI 出力の filename をそのまま
    // zip エントリにすると "../../" が入るため basename 化し、重複名も避ける。
    const raw = f.filename || `file${i + 1}.${extFromLang(f.lang)}`;
    let name = raw.split(/[\/]/).filter(Boolean).pop() || `file${i + 1}.${extFromLang(f.lang)}`;
    if (name === "." || name === "..") name = `file${i + 1}.${extFromLang(f.lang)}`;
    if (usedNames.has(name)) {
      const dot = name.lastIndexOf(".");
      const stem = dot > 0 ? name.slice(0, dot) : name;
      const ext = dot > 0 ? name.slice(dot) : "";
      let n = 2;
      while (usedNames.has(`${stem}-${n}${ext}`)) n += 1;
      name = `${stem}-${n}${ext}`;
    }
    usedNames.add(name);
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
  const [previewOpen, setPreviewOpen] = useState(false);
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
              title={previewOpen ? "プレビューを閉じる" : "プレビューを開く"}
              onClick={() => setPreviewOpen((v) => !v)}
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
      {html && previewOpen && (
        <iframe
          title="HTMLプレビュー"
          sandbox="allow-scripts"
          srcDoc={file.code}
          className="w-full h-72 bg-white border-t border-app"
        />
      )}
      {html && (
        <div className="px-2.5 py-1.5 border-t border-app">
          <button
            onClick={() => setPreviewOpen((v) => !v)}
            className="text-xs px-2.5 py-1 rounded-full bg-secondary/60 hover:bg-secondary text-primary inline-flex items-center gap-1.5 transition-colors"
          >
            <Eye size={12} /> {previewOpen ? "プレビューを閉じる" : "サイトをプレビュー"}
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
          <div key={i} className="break-words">
            {renderAiMarkdown(p.text)}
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

const AI_ANSWER_TITLE_MAX = 120;
const AI_ANSWER_MAX = 8000;

function makeAiAnswerTitle(answer: string): string {
  const firstLine = answer
    .split("\n")
    .map((line) => line.replace(/^#{1,6}\s*/, "").trim())
    .find(Boolean);
  return (firstLine || "AI Studio の回答").slice(0, AI_ANSWER_TITLE_MAX);
}

function PostToXcordModal({ answer, token, onClose }: { answer: string; token?: string | null; onClose: () => void }) {
  const [title, setTitle] = useState(() => makeAiAnswerTitle(answer));
  const [visibility, setVisibility] = useState<Visibility>("public");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [posted, setPosted] = useState<{ id: string } | null>(null);
  // 2026-12-15 連続スイープ 0341 #4: 作成の冪等キー保持。
  const requestIdRef = useRef<ClientRequestIdSlot>(null);
  const answerForPost = answer.trim().slice(0, AI_ANSWER_MAX);

  const submit = async () => {
    const header = title.trim() || "AI Studio の回答";
    if (!answerForPost || loading) return;
    setLoading(true);
    setError(null);
    try {
      const payload = { content: header, aiAnswer: answerForPost, aiAnswerToken: token || undefined, visibility };
      const signature = JSON.stringify(payload);
      const res = await fetch("/api/posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // 2026-11-17 11:41 #2: aiAnswerToken はサーバー発行の出所証明。
        // 無い・不一致だと /api/posts 側で 400 になる (偽装防止)。
        body: JSON.stringify({ ...payload, clientRequestId: resolveClientRequestId(requestIdRef, signature) }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "投稿に失敗しました");
      clearClientRequestId(requestIdRef, signature);
      setPosted({ id: data.id });
    } catch (err) {
      setError(err instanceof Error ? err.message : "投稿に失敗しました");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <div className="relative w-full max-w-md max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain bg-secondary rounded-xl border border-app modal-panel p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="font-bold text-sm flex items-center gap-1.5">
            <Sparkles size={15} className="text-accent" /> AI Studio の回答を投稿
          </div>
          <button onClick={onClose} className="p-1 rounded text-muted hover:text-primary">
            <X size={16} />
          </button>
        </div>

        {posted ? (
          <div className="text-sm space-y-3">
            <div className="text-primary inline-flex items-center gap-1.5">
              <Check size={14} className="text-green-400" /> 回答カードを投稿しました
            </div>
            <div className="flex gap-2">
              <a href={`/post/${posted.id}`} className="btn text-xs px-3 py-1.5">
                投稿を見る
              </a>
              <button onClick={onClose} className="btn-ghost border border-app text-xs px-3 py-1.5">
                閉じる
              </button>
            </div>
          </div>
        ) : (
          <>
            <p className="text-xs leading-5 text-muted">
              タイムラインにはヘッダーだけを表示し、回答全文は投稿を開くと読めるカードとして保存されます。
            </p>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-muted">投稿ヘッダー</span>
              <input
                className="input h-10 text-sm"
                value={title}
                onChange={(e) => setTitle(e.target.value.slice(0, AI_ANSWER_TITLE_MAX))}
                maxLength={AI_ANSWER_TITLE_MAX}
                autoFocus
              />
            </label>
            <div className="rounded-xl border border-app bg-primary/35 p-3">
              <div className="flex items-center justify-between gap-2 text-xs text-muted">
                <span className="inline-flex items-center gap-1"><Sparkles size={12} /> 回答全文のプレビュー</span>
                <span>{answerForPost.length}/{AI_ANSWER_MAX}</span>
              </div>
              <div className="mt-2 max-h-44 overflow-y-auto break-words text-sm leading-6 text-primary/90">
                {renderAiMarkdown(answerForPost)}
              </div>
            </div>
            <div className="flex items-center justify-between">
              <VisibilityPicker value={visibility} onChange={setVisibility} compact />
              <span className={`text-xs ${title.length > AI_ANSWER_TITLE_MAX - 15 ? "text-red-400" : "text-muted"}`}>
                {title.length}/{AI_ANSWER_TITLE_MAX}
              </span>
            </div>
            {error && <div className="text-xs text-red-400">{error}</div>}
            <div className="flex justify-end gap-2 pt-1">
              <button onClick={onClose} className="btn-ghost border border-app text-xs px-3 py-1.5">
                キャンセル
              </button>
              <button
                onClick={submit}
                disabled={loading || !answerForPost}
                className="btn text-xs px-3 py-1.5 inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                {loading ? <Loader2 size={13} className="animate-spin" /> : <Share2 size={13} />}
                回答カードを投稿
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

const IMAGE_EDIT_INTENT_RE = /(編集|加工|修正|変えて|変換|消して|追加して|入れて|書き換えて|背景を|色味を|明るく|暗く|ぼかして|切り抜いて|透過|レタッチ|すかし|透かし|watermark|remove|replace|change|edit)/i;

function isImageEditRequest(text: string): boolean {
  const normalized = text.trim();
  if (!normalized) return false;
  if (IMAGE_EDIT_INTENT_RE.test(normalized)) return true;
  // 「さっきの写真なに？」のような単なる画像質問まで編集扱いにしない。
  const referencesPreviousImage = /この画像|この写真|さっきの画像|さっきの写真|前の画像|前の写真|添付画像|このイラスト/i.test(normalized);
  return referencesPreviousImage && /(編集|加工|修正|変えて|変換|消して|追加して|入れて|書き換えて|背景を|色味を|明るく|暗く|ぼかして|切り抜いて|透過|レタッチ|すかし|透かし|watermark|remove|replace|change|edit)/i.test(normalized);
}

const LAST_IMAGE_PREFIX = "xcord:ai-last-image:";
function lastImageStorageKey(sessionId: string) {
  return `${LAST_IMAGE_PREFIX}${sessionId}`;
}
function readLastImage(sessionId: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    const value = window.sessionStorage.getItem(lastImageStorageKey(sessionId));
    return value || null;
  } catch {
    return null;
  }
}
function writeLastImage(sessionId: string, source: string) {
  if (typeof window === "undefined" || !source) return;
  // data URLは大きくなりやすいので、保存できる範囲だけ保持。生成画像のURLは常に保存。
  try {
    if (source.startsWith("data:") && source.length > 5_500_000) return;
    window.sessionStorage.setItem(lastImageStorageKey(sessionId), source);
  } catch {
    // 容量超過やprivate modeでは、同一ページ内のReact stateだけで継続する。
  }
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

function mergeSessions(localSessions: StudioSession[], remoteSessions: StudioSession[]): StudioSession[] {
  const map = new Map<string, StudioSession>();
  for (const session of [...localSessions, ...remoteSessions]) {
    const existing = map.get(session.id);
    if (!existing || +new Date(session.updatedAt) >= +new Date(existing.updatedAt)) {
      map.set(session.id, session);
    }
  }
  return Array.from(map.values()).sort((a, b) => +new Date(b.updatedAt) - +new Date(a.updatedAt));
}

async function saveSessionRemote(session: StudioSession) {
  await fetch("/api/ai/sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ session }),
  });
}

async function deleteSessionRemote(id: string) {
  await fetch(`/api/ai/sessions/${id}`, { method: "DELETE" });
}

export default function AiStudioChat() {
  const [sessions, setSessions] = useState<StudioSession[]>([]);
  const [current, setCurrent] = useState<StudioSession>(() => newSession("auto"));
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [hydrated, setHydrated] = useState(false);

  const [imageMode, setImageMode] = useState(false);
  const [imageEditMode, setImageEditMode] = useState(false);
  const [template, setTemplate] = useState<Template>("icon");
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadingPrompt, setLoadingPrompt] = useState("");
  const [imgProgress, setImgProgress] = useState(0);
  const [dots, setDots] = useState("");
  const [applyMsg, setApplyMsg] = useState<{ id: string; text: string } | null>(null);
  const [postModalAnswer, setPostModalAnswer] = useState<{ answer: string; token?: string | null } | null>(null);
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachment[]>([]);
  const [lastImageForEdit, setLastImageForEdit] = useState<string | null>(null);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [attaching, setAttaching] = useState(false);
  const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null);
  const [historyQuery, setHistoryQuery] = useState("");
  // サーバーが表示可能と返したモデルid。null=未取得(キー必須モデルは出さない)。
  const [availableModelIds, setAvailableModelIds] = useState<string[] | null>(null);
  const [grokTools, setGrokTools] = useState({ webSearch: false });
  // AIの性格（話し方）プリセット。会話ごとではなく端末の設定として保持する。
  const [persona, setPersona] = useState<AiPersonaId>("default");
  // 会話タイトルのインライン変更中セッション(編集中はサイドバー行が入力欄になる)。
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // 初回マウント時にlocalStorageを先に読み込み、その後サーバー保存分とマージする
  useEffect(() => {
    const saved = readSessions();
    setSessions(saved);
    try {
      const preferred = window.localStorage.getItem(MODEL_PREF_KEY);
      if (preferred && MODEL_OPTIONS.some((m) => m.id === preferred)) {
        setCurrent((c) => (c.messages.length === 0 ? { ...c, model: preferred } : c));
      }
    } catch {}
    setHydrated(true);
    (async () => {
      try {
        const res = await fetch("/api/ai/sessions", { cache: "no-store" });
        if (!res.ok) return;
        const remote = await res.json();
        if (!Array.isArray(remote)) return;
        const resolved = remote.length > 0 ? remote : mergeSessions(saved, remote);
        replaceSessions(resolved);
        setSessions(resolved);
      } catch {
        // オフライン/未ログイン時はローカル履歴のみで継続
      }
    })();
  }, []);

  // キー必須モデルはサーバーにキーが設定されている場合だけ表示する。
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/ai/models", { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled && Array.isArray(data?.modelIds)) {
          setAvailableModelIds(data.modelIds.filter((id: unknown) => typeof id === "string"));
        }
      } catch {
        // 取得できない場合はキー必須モデルを表示しないままにする
      }
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    try {
      const savedPersona = window.localStorage.getItem(PERSONA_PREF_KEY);
      if (savedPersona && AI_PERSONAS.some((p) => p.id === savedPersona)) setPersona(savedPersona as AiPersonaId);
    } catch {}
  }, []);

  // 選択済みモデルが表示不可(キー未設定など)なら既定モデルへ戻す。
  useEffect(() => {
    if (!availableModelIds) return;
    const opt = MODEL_OPTIONS.find((m) => m.id === current.model);
    if (opt?.requiresKey && !availableModelIds.includes(opt.id)) {
      try { window.localStorage.setItem(MODEL_PREF_KEY, "auto"); } catch {}
      setCurrent((c) => (c.model === opt.id ? { ...c, model: "auto" } : c));
    }
  }, [availableModelIds, current.model]);

  useEffect(() => {
    setLastImageForEdit(readLastImage(current.id));
  }, [current.id]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [current.messages, loading]);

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
    void saveSessionRemote(session);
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
    setApplyMsg(null);
    setSidebarOpen(false);
    setPendingAttachments([]);
    setAttachError(null);
    setInput("");
    setLastImageForEdit(null);
  };

  const selectSession = (id: string) => {
    setEditingSessionId(null);
    const s = sessions.find((x) => x.id === id);
    if (!s) return;
    setCurrent(s);
    setApplyMsg(null);
    setSidebarOpen(false);
    setPendingAttachments([]);
    setAttachError(null);
  };

  const removeSession = (id: string) => {
    deleteSession(id);
    setSessions((prev) => prev.filter((s) => s.id !== id));
    void deleteSessionRemote(id);
    if (current.id === id) startNewChat();
  };

  // 会話タイトルを変更する。空文字・変更なしは無視。titleGenerated: true にして
  // AIの自動タイトル付けが上書きしないようにする。保存は既存の persist 経路
  // (localStorage + POST /api/ai/sessions) に載せる。
  const commitRename = (id: string) => {
    const title = editingTitle.trim().slice(0, 120);
    setEditingSessionId(null);
    if (!title) return;
    const target = sessions.find((s) => s.id === id) ?? (current.id === id ? current : null);
    if (!target || target.title === title) return;
    const renamed: StudioSession = {
      ...target,
      title,
      titleGenerated: true,
      updatedAt: new Date().toISOString(),
    };
    if (current.id === id) setCurrent(renamed);
    persist(renamed);
  };

  const send = async (overrideText?: string) => {
    const text = (overrideText ?? input).trim();
    const attachmentsForSend = overrideText !== undefined ? [] : pendingAttachments;
    if ((!text && attachmentsForSend.length === 0) || loading) return;
    setInput("");
    setApplyMsg(null);
    setPendingAttachments([]);
    setAttachError(null);

    const editAttachment = attachmentsForSend.find((a) => a.kind === "image" && a.dataBase64);
    const currentAttachmentImage = editAttachment?.dataBase64
      ? `data:${editAttachment.mimeType || "image/jpeg"};base64,${editAttachment.dataBase64}`
      : null;
    const imageEditSource = currentAttachmentImage || lastImageForEdit;
    const autoEdit = !imageMode && isImageEditRequest(text) && !!imageEditSource;
    if (currentAttachmentImage) {
      setLastImageForEdit(currentAttachmentImage);
      writeLastImage(current.id, currentAttachmentImage);
    }

    const isFirstMessage = current.messages.length === 0;
    const attachmentMeta: StudioAttachmentMeta[] = attachmentsForSend.map((a) => ({
      name: a.name,
      kind: a.kind,
      thumbnail: a.thumbnail,
    }));
    const userMsg: StudioMessage = {
      id: uid(),
      role: "user",
      kind: "text",
      content: text || "(添付ファイルを送信しました)",
      displayText: text,
      attachments: attachmentMeta.length > 0 ? attachmentMeta : undefined,
    };
    const withUser: StudioSession = {
      ...current,
      messages: [...current.messages, userMsg],
      title: isFirstMessage && !current.titleGenerated ? fallbackTitle(text || "添付ファイル") : current.title,
      updatedAt: new Date().toISOString(),
    };
    setCurrent(withUser);
    persist(withUser);
    setLoading(true);
    // ストリーミングの進行イベントは無いため、実際に開始した処理だけを表示する。
    setLoadingPrompt(
      imageMode || autoEdit
        ? autoEdit
          ? "画像を編集しています"
          : text || "画像"
        : attachmentsForSend.length > 0
        ? "添付ファイルを解析し、回答を生成中"
        : "AIが回答を生成中"
    );

    // タイトルはAIに自動でつけてもらう(会話の最初のメッセージ送信と同時に裏で実行)
    if (isFirstMessage) generateTitle(withUser.id, text || "添付ファイル");

    if (imageMode || autoEdit) {
      try {
        const editSource = autoEdit
          ? imageEditSource
          : imageEditMode
          ? (editAttachment?.dataBase64
              ? `data:${editAttachment.mimeType || "image/jpeg"};base64,${editAttachment.dataBase64}`
              : lastImageForEdit || undefined)
          : undefined;
        if ((autoEdit || imageEditMode) && !editSource) {
          throw new Error("編集する画像が見つかりません。画像を添付してから、もう一度試してください。");
        }
        const res = await fetch("/api/ai/image", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            prompt: text,
            template,
            editImage: editSource && editSource.startsWith("data:") ? editSource : undefined,
            editImageUrl: editSource && !editSource.startsWith("data:") ? editSource : undefined,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "画像の生成に失敗しました");
        setImgProgress(100);
        if (typeof data.url === "string" && data.url) {
          setLastImageForEdit(data.url);
          writeLastImage(withUser.id, data.url);
        }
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
              content: err instanceof Error ? err.message : "画像を処理できませんでした。少し待ってから、もう一度試してください。",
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

    await runChatTurn(withUser, userMsg, attachmentsForSend);
  };

  // テキスト会話の1ターンを実行する。send()の通常送信と、再生成の両方から使う。
  // baseSession には「ユーザーメッセージまで含んだ」会話を渡す。
  const runChatTurn = async (
    baseSession: StudioSession,
    userMsg: StudioMessage,
    attachmentsForSend: PendingAttachment[]
  ) => {
    setLoading(true);
    try {
      const res = await fetch("/api/ai/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: baseSession.model,
          persona,
          messages: baseSession.messages
            .filter((m) => m.kind === "text")
            .map((m) => ({ role: m.role, content: m.content })),
          attachments: attachmentsForSend.map((a) =>
            a.kind === "text"
              ? { kind: "text", name: a.name, content: a.content }
              : { kind: "image", name: a.name, mimeType: a.mimeType, dataBase64: a.dataBase64 }
          ),
          grokTools: baseSession.model === "grok" ? grokTools : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "応答の生成に失敗しました");

      // 添付ファイルの解析結果(画像の説明文/テキスト本文)を、次のターン以降も
      // 文脈として使えるようユーザーメッセージのcontentに埋め込んで保存する
      // (displayTextは変えないので、吹き出しの表示は変わらない)。
      const attachmentNotes: { name: string; kind: StudioAttachmentKind; note: string }[] = Array.isArray(
        data.attachmentNotes
      )
        ? data.attachmentNotes
        : [];
      const augmentedContent =
        userMsg.content +
        attachmentNotes
          .map((n) => `\n\n--- ${n.kind === "image" ? "添付画像" : "添付ファイル"}: ${n.name} ---\n${n.note}\n--- ここまで ---`)
          .join("");

      const withReply: StudioSession = {
        ...baseSession,
        messages: [
          ...baseSession.messages.map((m) => (m.id === userMsg.id ? { ...m, content: augmentedContent } : m)),
          {
            id: uid(),
            role: "assistant",
            kind: "text",
            content: data.reply,
            // 2026-11-17 11:41 #2: 回答カード投稿用の出所トークン
            // (サーバー発行。投稿時に /api/posts 側で検証する)。
            answerToken: typeof data.answerToken === "string" ? data.answerToken : undefined,
            model: typeof data.model === "string" ? data.model : undefined,
            responseId: typeof data.responseId === "string" ? data.responseId : undefined,
            serviceTier: typeof data.serviceTier === "string" ? data.serviceTier : undefined,
            usage: data.usage && typeof data.usage === "object" ? data.usage : undefined,
            sources: Array.isArray(data.sources) ? data.sources : undefined,
            steps: data.steps,
            tasks: Array.isArray(data.tasks) ? data.tasks : undefined,
            questions: Array.isArray(data.questions) && data.questions.length > 0 ? data.questions : undefined,
          },
        ],
        updatedAt: new Date().toISOString(),
      };
      setCurrent((c) => (c.id === withReply.id ? withReply : c));
      persist(withReply);
    } catch (err) {
      const withReply: StudioSession = {
        ...baseSession,
        messages: [
          ...baseSession.messages,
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

  // 直前の回答を生成し直す。その回答以降のメッセージを切り捨て、直前の
  // ユーザーメッセージでもう一度チャットを呼ぶ(ユーザーメッセージは増やさない)。
  const regenerateAssistant = (msgId: string) => {
    if (loading) return;
    const idx = current.messages.findIndex((m) => m.id === msgId);
    if (idx < 0) return;
    const before = current.messages.slice(0, idx);
    let lastUserIdx = -1;
    for (let i = before.length - 1; i >= 0; i--) {
      if (before[i].role === "user" && before[i].kind === "text") {
        lastUserIdx = i;
        break;
      }
    }
    if (lastUserIdx < 0) return;
    const truncated: StudioSession = {
      ...current,
      messages: before.slice(0, lastUserIdx + 1),
      updatedAt: new Date().toISOString(),
    };
    setCurrent(truncated);
    persist(truncated);
    setLoadingPrompt("回答を生成し直しています");
    void runChatTurn(truncated, before[lastUserIdx], []);
  };

  // ask_clarifying_questionsで提示された選択肢がタップされたときの処理。
  // そのメッセージを再タップ不可にしつつ、回答をユーザー発言として送信する。
  const answerQuestion = (msgId: string, question: string, option: string) => {
    if (loading) return;
    setCurrent((c) => ({
      ...c,
      messages: c.messages.map((m) => (m.id === msgId ? { ...m, answered: true } : m)),
    }));
    persist({
      ...current,
      messages: current.messages.map((m) => (m.id === msgId ? { ...m, answered: true } : m)),
    });
    send(`「${question}」への回答: ${option}`);
  };

  const handleFilesSelected = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setAttachError(null);
    const arr = Array.from(files);
    if (pendingAttachments.length + arr.length > MAX_ATTACHMENTS) {
      setAttachError(`添付は最大${MAX_ATTACHMENTS}件までです`);
      return;
    }
    setAttaching(true);
    try {
      for (const file of arr) {
        if (file.type.startsWith("image/")) {
          if (file.size > MAX_IMAGE_FILE_BYTES) {
            setAttachError(`「${file.name}」は画像サイズが大きすぎます`);
            continue;
          }
          try {
            const dataUrl = await resizeImageToDataUrl(file, 1280, 0.8);
            const thumbnail = await resizeImageToDataUrl(file, 160, 0.6);
            setPendingAttachments((prev) => [
              ...prev,
              {
                id: uid(),
                kind: "image",
                name: file.name || "image.jpg",
                mimeType: "image/jpeg",
                dataBase64: dataUrlToBase64(dataUrl),
                thumbnail,
              },
            ]);
          } catch {
            setAttachError(`「${file.name}」の読み込みに失敗しました`);
          }
        } else if (isTextAttachmentFile(file)) {
          if (file.size > MAX_TEXT_FILE_BYTES) {
            setAttachError(`「${file.name}」はファイルサイズが大きすぎます(300KB以下)`);
            continue;
          }
          try {
            const raw = await readFileAsText(file);
            const content =
              raw.length > MAX_TEXT_ATTACHMENT_CHARS ? raw.slice(0, MAX_TEXT_ATTACHMENT_CHARS) + "\n…(以下省略)" : raw;
            setPendingAttachments((prev) => [
              ...prev,
              { id: uid(), kind: "text", name: file.name || "file.txt", content },
            ]);
          } catch {
            setAttachError(`「${file.name}」の読み込みに失敗しました`);
          }
        } else {
          setAttachError(`「${file.name}」は対応していない形式です(画像 / テキスト・コードファイルのみ)`);
        }
      }
    } finally {
      setAttaching(false);
    }
  };

  const removeAttachment = (id: string) => {
    setPendingAttachments((prev) => prev.filter((a) => a.id !== id));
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

  const visibleModelOptions = MODEL_OPTIONS.filter(
    (m) => !m.requiresKey || (availableModelIds?.includes(m.id) ?? false)
  );

  const setModel = (model: string) => {
    if (!visibleModelOptions.some((m) => m.id === model)) model = "auto";
    try { window.localStorage.setItem(MODEL_PREF_KEY, model); } catch {}
    const updated = { ...current, model };
    setCurrent(updated);
    if (updated.messages.length > 0) persist(updated);
  };

  const selectedModel = visibleModelOptions.find((m) => m.id === current.model) || visibleModelOptions[0];
  const isExternalModel = !!selectedModel?.external;
  const isAgentModel = !!selectedModel?.agent;
  const messages = current.messages;
  const lastMessage = messages[messages.length - 1];
  const showFollowUps =
    !loading &&
    !!lastMessage &&
    lastMessage.role === "assistant" &&
    lastMessage.kind === "text" &&
    !lastMessage.error;
  const filteredSessions = (() => {
    const q = historyQuery.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        s.messages.some((m) => m.kind === "text" && m.content.toLowerCase().includes(q))
    );
  })();

  const copyAnswer = async (messageId: string, content: string) => {
    try {
      await navigator.clipboard.writeText(content);
      setCopiedMessageId(messageId);
      window.setTimeout(() => setCopiedMessageId((id) => (id === messageId ? null : id)), 1400);
    } catch {
      setCopiedMessageId(null);
    }
  };

  // 現在の会話をMarkdownファイルとして保存する。
  const exportConversation = () => {
    const lines: string[] = [`# ${current.title}`, ""];
    for (const m of current.messages) {
      if (m.kind === "image") {
        lines.push("## Xcord AI", "", `![生成画像](${m.content})`, "");
        continue;
      }
      lines.push(m.role === "user" ? "## あなた" : "## Xcord AI", "", m.content, "");
    }
    const safeName = current.title.replace(/[\\/:*?"<>|]/g, "_").slice(0, 40) || "ai-chat";
    downloadBlob(`${safeName}.md`, lines.join("\n"), "text/markdown");
  };

  const useQuickStart = (kind: string) => {
    if (kind === "web") {
      setImageMode(false); setImageEditMode(false); setInput("調べたいことを教えて。必要ならWebで最新情報を確認して、重要なポイントと出典をわかりやすく整理して。");
    } else if (kind === "write") {
      setImageMode(false); setImageEditMode(false); setInput("この内容を、読みやすく自然な文章に整えて。必要なら見出しや箇条書きも使って。\n\n");
    } else if (kind === "code") {
      setImageMode(false); setImageEditMode(false); setInput("作りたいもの・使いたい技術・必要な機能を書いて。実装に必要なファイル構成まで考えて作って。\n\n");
    } else if (kind === "image") {
      setImageMode(true); setImageEditMode(false); setInput("");
    } else if (kind === "edit") {
      setImageMode(true); setImageEditMode(true); setInput("");
    } else if (kind === "file") {
      setImageMode(false); setImageEditMode(false); fileInputRef.current?.click();
    } else if (kind === "post") {
      setImageMode(false); setImageEditMode(false); setInput("Xcordに投稿したい内容をラフに書いて。短くてもいいので、自然で読みやすい投稿文に整えて。\n\n");
    }
  };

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
      <div className="p-2 border-b border-app">
        <div className="flex items-center gap-1.5 bg-tertiary/60 border border-app rounded-lg px-2.5 py-1.5">
          <Search size={13} className="text-muted shrink-0" />
          <input
            value={historyQuery}
            onChange={(e) => setHistoryQuery(e.target.value)}
            placeholder="会話を検索"
            className="bg-transparent outline-none text-xs flex-1 min-w-0 placeholder:text-muted"
          />
          {historyQuery && (
            <button
              onClick={() => setHistoryQuery("")}
              className="text-muted hover:text-primary shrink-0"
              title="検索をクリア"
            >
              <X size={12} />
            </button>
          )}
        </div>
      </div>
      <div className="flex-1 overflow-y-auto p-1.5 space-y-1.5">
        {hydrated && sessions.length === 0 && (
          <div className="text-xs text-muted text-center py-8 px-3">
            まだ会話履歴がありません。
            <br />
            メッセージを送ると、AIが自動でタイトルをつけてここに保存されます。
          </div>
        )}
        {hydrated && sessions.length > 0 && filteredSessions.length === 0 && (
          <div className="text-xs text-muted text-center py-8 px-3">
            「{historyQuery.trim()}」に一致する会話がありません。
          </div>
        )}
        {filteredSessions.map((s) => (
          <div
            key={s.id}
            onClick={() => selectSession(s.id)}
            className={`group flex items-center gap-2 rounded-xl px-3 py-2.5 text-sm cursor-pointer transition-all border border-transparent ${
              s.id === current.id
                ? "bg-tertiary/90 text-primary border-app shadow-[0_12px_30px_rgba(0,0,0,.18)]"
                : "text-muted hover:bg-tertiary/60 hover:text-primary hover:border-app/60"
            }`}
          >
            <MessageSquare size={13} className="shrink-0 opacity-60" />
            {editingSessionId === s.id ? (
              <input
                autoFocus
                value={editingTitle}
                maxLength={120}
                onChange={(e) => setEditingTitle(e.target.value)}
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                  if (e.key === "Enter") commitRename(s.id);
                  if (e.key === "Escape") setEditingSessionId(null);
                }}
                onBlur={() => commitRename(s.id)}
                aria-label="会話タイトルを変更"
                className="flex-1 min-w-0 bg-primary/70 border border-accent/50 rounded px-1.5 py-0.5 text-sm outline-none"
              />
            ) : (
              <>
                <span className="flex-1 truncate">{s.title}</span>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    setEditingSessionId(s.id);
                    setEditingTitle(s.title);
                  }}
                  title="タイトルを変更"
                  className="opacity-0 group-hover:opacity-100 p-1 rounded hover:text-primary shrink-0"
                >
                  <Pencil size={12} />
                </button>
              </>
            )}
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
    <div className="ai-studio-shell flex h-full min-h-0">
      {/* モバイル用オーバーレイ */}
      {sidebarOpen && (
        <div className="fixed inset-0 z-40 md:hidden">
          <div className="absolute inset-0 bg-black/50" onClick={() => setSidebarOpen(false)} />
          <div className="absolute left-0 top-0 bottom-0 w-72 bg-secondary/90 border-r border-app modal-panel backdrop-blur-xl">
            {sidebarContent}
          </div>
        </div>
      )}
      {/* デスクトップ用サイドバー */}
      <aside className="hidden md:flex md:flex-col w-64 shrink-0 border-r border-app bg-secondary/45 backdrop-blur-xl">
        {sidebarContent}
      </aside>

      <div className="flex-1 flex flex-col min-w-0">
        <header className="border-b border-app px-4 py-2.5 space-y-2.5 bg-secondary/60 backdrop-blur-xl">
          <div className="flex items-center gap-3">
            <button
              onClick={() => setSidebarOpen(true)}
              className="md:hidden p-1.5 rounded-md text-muted hover:text-primary shrink-0"
              title="会話履歴"
            >
              <History size={18} />
            </button>
            <div className="min-w-0 flex items-center gap-3 truncate">
              <LogoMark size={34} rounded="rounded-2xl" className="shadow-[0_10px_26px_rgba(76,90,255,.26)]" />
              <div className="min-w-0">
                <div className="font-bold text-lg flex items-center gap-1.5 truncate tracking-tight">
                  <Sparkles size={16} className="text-accent shrink-0" />
                  <span className="truncate">Xcord AI Studio</span>
                </div>
                <div className="text-[11px] text-muted truncate">{current.title}</div>
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <select
              value={visibleModelOptions.some((m) => m.id === current.model) ? current.model : "auto"}
              onChange={(e) => setModel(e.target.value)}
              className="input w-auto max-w-full text-sm py-1.5 pr-7"
              aria-label="モデル選択"
            >
              <optgroup label="標準モデル">
                {visibleModelOptions.filter((m) => !m.external).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </optgroup>
              {visibleModelOptions.some((m) => m.external) && (
                <optgroup label="検閲なし・上位モデル">
                  {visibleModelOptions.filter((m) => m.external).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
            <select
              value={persona}
              onChange={(e) => {
                const next = e.target.value as AiPersonaId;
                setPersona(next);
                try { window.localStorage.setItem(PERSONA_PREF_KEY, next); } catch {}
              }}
              className="input w-auto max-w-full text-sm py-1.5 pr-7"
              aria-label="AIの性格"
              title={AI_PERSONAS.find((p) => p.id === persona)?.hint || ""}
            >
              {AI_PERSONAS.map((p) => (
                <option key={p.id} value={p.id}>
                  AIの性格: {p.label}
                </option>
              ))}
            </select>
            {isExternalModel && (
              <span className="text-xs text-amber-600 dark:text-amber-400">
                検閲なしモデル: 入力は外部へ送られます。個人情報や秘密は送らないでください。{selectedModel?.hint}
              </span>
            )}
            {current.model === "grok" && !imageMode && (
              <div className="flex w-full flex-wrap items-center gap-2 rounded-xl border border-app bg-secondary/60 px-3 py-2">
                <span className="text-xs font-extrabold text-primary">Grokの機能</span>
                <button type="button" aria-pressed={grokTools.webSearch}
                  onClick={() => setGrokTools((value) => ({ ...value, webSearch: !value.webSearch }))}
                  className={`min-h-10 rounded-lg border px-3 py-2 text-xs font-bold transition ${grokTools.webSearch ? "border-accent bg-accent/15 text-primary" : "border-app bg-secondary text-muted"}`}>
                  <Search size={13} className="mr-1 inline" />Web検索 {grokTools.webSearch ? "ON" : "OFF"}
                </button>
                <span className="text-[11px] text-muted">
                  OFFなら通常応答。ONにするとxAIのWeb検索を利用し、外部送信と追加利用量が発生する場合があります。
                </span>
              </div>
            )}
            {messages.length === 0 && (
              <span className="text-xs text-muted hidden lg:inline">
                {imageMode
                  ? "画像生成モード"
                  : isAgentModel
                  ? "必要なときだけWeb・計算・Xcord内検索を使用"
                  : selectedModel?.hint}
              </span>
            )}
            {isAgentModel && !imageMode && (
              <span title="必要なときだけツールを使用します" className="shrink-0 text-xs px-2.5 py-1.5 rounded-md inline-flex items-center gap-1.5 bg-tertiary/70 border border-app text-muted">
                <Bot size={14} /> 自動
              </span>
            )}
            <button
              onClick={exportConversation}
              disabled={messages.length === 0}
              className="btn-ghost border border-app text-xs inline-flex items-center gap-1 px-2.5 py-1.5 disabled:opacity-40"
              title="会話をMarkdownファイルで保存"
            >
              <Download size={13} /> 保存
            </button>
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
          {isAgentModel && !imageMode && messages.length === 0 && (
            <div className="text-xs text-muted flex flex-wrap items-center gap-1.5">
              <Search size={11} className="shrink-0" /> Web検索
              <Globe size={11} className="shrink-0 ml-1" /> URL取得
              <Calculator size={11} className="shrink-0 ml-1" /> 計算
              <MessageSquare size={11} className="shrink-0 ml-1" /> Xcord内検索
              <span className="ml-1">必要な依頼のときだけ自動実行します</span>
            </div>
          )}
          {imageMode && (
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              {TEMPLATES.map((t) => (
                <button
                  key={t.id}
                  onClick={() => setTemplate(t.id)}
                  className={`text-xs px-2.5 py-1 rounded-md transition-colors ${
                    template === t.id ? "accent-bg text-white" : "bg-tertiary text-muted hover:text-primary"
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          )}
        </header>

        <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-5 space-y-4 min-h-0">
          {messages.length === 0 && (
            <div className="xc-ai-start">
              <div className="xc-ai-start-intro">
                <LogoMark size={42} rounded="rounded-[10px]" />
                <div>
                  <div className="xc-ai-start-title">何をしますか？</div>
                  <div className="xc-ai-start-copy">調べる・作る・分析する・画像を扱う。目的から選べば、入力の形までAI Studioが整えます。</div>
                </div>
              </div>
              <div className="xc-ai-start-grid">
                <button type="button" className="xc-ai-start-card" onClick={() => useQuickStart("web")}><span className="xc-ai-start-icon"><Search size={17} /></span><span className="xc-ai-start-card-title">Webで調べる</span><span className="xc-ai-start-card-copy">最新情報を確認して要点と出典を整理</span></button>
                <button type="button" className="xc-ai-start-card" onClick={() => useQuickStart("write")}><span className="xc-ai-start-icon"><Sparkles size={17} /></span><span className="xc-ai-start-card-title">文章を作る</span><span className="xc-ai-start-card-copy">文章・要約・メール・投稿を自然に整える</span></button>
                <button type="button" className="xc-ai-start-card" onClick={() => useQuickStart("code")}><span className="xc-ai-start-icon"><Bot size={17} /></span><span className="xc-ai-start-card-title">コードを作る</span><span className="xc-ai-start-card-copy">要件整理からファイル構成・実装まで</span></button>
                <button type="button" className="xc-ai-start-card" onClick={() => useQuickStart("image")}><span className="xc-ai-start-icon"><ImageIcon size={17} /></span><span className="xc-ai-start-card-title">画像を生成</span><span className="xc-ai-start-card-copy">説明するだけで画像生成モードへ</span></button>
                <button type="button" className="xc-ai-start-card" onClick={() => useQuickStart("edit")}><span className="xc-ai-start-icon"><Eye size={17} /></span><span className="xc-ai-start-card-title">画像を編集</span><span className="xc-ai-start-card-copy">画像と変更内容をまとめて指定</span></button>
                <button type="button" className="xc-ai-start-card" onClick={() => useQuickStart("file")}><span className="xc-ai-start-icon"><Paperclip size={17} /></span><span className="xc-ai-start-card-title">ファイルを分析</span><span className="xc-ai-start-card-copy">資料やコードを添付して一緒に読む</span></button>
                <button type="button" className="xc-ai-start-card" onClick={() => useQuickStart("post")}><span className="xc-ai-start-icon"><Share2 size={17} /></span><span className="xc-ai-start-card-title">投稿文を作る</span><span className="xc-ai-start-card-copy">メモからXcord向けの投稿へ整える</span></button>
              </div>
            </div>
          )}
          {messages.map((m) => (
            <div key={m.id} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"} animate-fade-up`}>
              <div
                className={
                  m.role === "assistant" && !m.error
                    ? "xc-ai-block"
                    : `ai-studio-message max-w-[85%] px-3.5 py-3 text-sm ${
                        m.role === "user"
                          ? "xc-ai-user"
                          : m.error
                          ? "bg-tertiary/90 text-red-400 border border-app/60"
                          : "bg-tertiary/80 text-primary border border-app/60"
                      }`
                }
              >
                {m.kind === "image" ? (
                  // 2026-12-17 連続スイープ 1741 #10: 保存済みの細工セッションでも
                  // 任意ホストへ GET しないよう、許可画像URL以外は描画しない。
                  isAllowedAiSessionImageUrl(m.content) ? (
                  <div className="space-y-2">
                    <img loading="lazy" src={optimizedImageUrl(m.content, 800)} alt={m.prompt || "生成画像"} className="rounded-lg max-w-full max-h-72 object-cover" />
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
                        href={safeHref(m.content) ?? undefined}
                        target="_blank"
                        rel="noreferrer noopener"
                        className="text-xs px-2 py-1 rounded-full bg-secondary/60 hover:bg-secondary text-primary transition-colors"
                      >
                        開く
                      </a>
                      <button
                        className="text-xs px-2 py-1 rounded-full bg-secondary/60 hover:bg-secondary text-primary transition-colors"
                        onClick={() => {
                          setLastImageForEdit(m.content);
                          writeLastImage(current.id, m.content);
                          setImageMode(true);
                          setImageEditMode(true);
                          setInput("");
                        }}
                      >
                        この画像を編集
                      </button>
                    </div>
                    {applyMsg?.id === m.id && (
                      <div className="text-xs text-muted inline-flex items-center gap-1">
                        <Check size={11} /> {applyMsg.text}
                      </div>
                    )}
                  </div>
                  ) : (
                    <div className="text-xs text-muted">画像を表示できません</div>
                  )
                ) : m.role === "assistant" && !m.error ? (
                  <>
                    <div className="xc-ai-block-head">
                      <span className="xc-ai-block-head-icon"><Sparkles size={14} /></span>
                      <span>{m.model?.startsWith("grok") ? "Grok" : "Xcord AI"}</span>
                      <span className="xc-ai-block-head-meta">回答</span>
                    </div>
                    <div className="xc-ai-block-body">
                      {m.steps && m.steps.length > 0 && <ToolSteps steps={m.steps} />}
                      {m.tasks && m.tasks.length > 0 && <TaskChecklist tasks={m.tasks} />}
                      <MessageContent content={m.content} />
                      {m.usage && (
                        <div className="mt-3 flex flex-wrap gap-x-3 gap-y-1 rounded-lg border border-app/70 bg-secondary/50 px-3 py-2 text-[11px] text-muted" aria-label="AI API使用量">
                          <span>入力 {Number(m.usage.inputTokens || 0).toLocaleString()}</span>
                          <span>出力 {Number(m.usage.outputTokens || 0).toLocaleString()}</span>
                          <span className="font-bold text-primary">合計 {Number(m.usage.totalTokens || 0).toLocaleString()} tokens</span>
                          {Number(m.usage.reasoningTokens || 0) > 0 && <span>推論 {Number(m.usage.reasoningTokens).toLocaleString()}</span>}
                          {Number(m.usage.cachedInputTokens || 0) > 0 && <span>キャッシュ入力 {Number(m.usage.cachedInputTokens).toLocaleString()}</span>}
                          {Number(m.usage.sourceCount || 0) > 0 && <span>出典 {Number(m.usage.sourceCount).toLocaleString()}件</span>}
                          {Number(m.usage.serverToolCount || 0) > 0 && <span>ツール {Number(m.usage.serverToolCount).toLocaleString()}回</span>}
                          {Number(m.usage.webSearchCalls || 0) > 0 && <span>Web検索 {Number(m.usage.webSearchCalls).toLocaleString()}回</span>}
                        </div>
                      )}
                      {(m.responseId || m.serviceTier) && (
                        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 px-1 text-[10px] text-muted/80" aria-label="APIレスポンス情報">
                          {m.serviceTier && <span>API tier: {m.serviceTier}</span>}
                          {m.responseId && <span className="break-all font-mono">Response ID: {m.responseId}</span>}
                        </div>
                      )}
                      {m.sources && m.sources.length > 0 && (
                        <div className="mt-3 rounded-lg border border-app/70 bg-secondary/40 p-3">
                          <div className="mb-2 text-xs font-extrabold text-primary">参照したWeb出典</div>
                          <ul className="space-y-1.5">
                            {m.sources.map((source, index) => (
                              <li key={source.url + index} className="min-w-0 text-xs">
                                <a href={safeHref(source.url) ?? undefined} target="_blank" rel="noreferrer noopener" className="break-all text-accent underline underline-offset-2">
                                  {source.title || source.url}
                                </a>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {m.questions && m.questions.length > 0 && (
                        <QuestionPrompt
                          questions={m.questions}
                          answered={m.answered}
                          onAnswer={(q, opt) => answerQuestion(m.id, q, opt)}
                        />
                      )}
                    </div>
                    {m.content.trim() && (!m.questions || m.questions.length === 0) && (
                      <div className="xc-ai-block-actions">
                        <button onClick={() => copyAnswer(m.id, m.content)} className="xc-ai-action" title="回答をコピー">
                          <Copy size={13} /> {copiedMessageId === m.id ? "コピーしました" : "コピー"}
                        </button>
                        <button onClick={() => regenerateAssistant(m.id)} className="xc-ai-action" title="回答を生成し直す">
                          <RotateCcw size={13} /> 再生成
                        </button>
                        <button onClick={() => setInput(m.content.slice(0, 6000))} className="xc-ai-action" title="回答を入力欄へコピー">
                          <MessageSquare size={13} /> 編集して使う
                        </button>
                        <button onClick={() => setPostModalAnswer({ answer: m.content, token: m.answerToken })} className="xc-ai-action" title="Xcordに投稿">
                          <Share2 size={13} /> Xcordに投稿
                        </button>
                      </div>
                    )}
                  </>
                ) : m.role === "user" ? (
                  <div>
                    {m.attachments && m.attachments.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 mb-1.5">
                        {m.attachments.map((a, i) => (
                          <div
                            key={i}
                            className="flex items-center gap-1.5 bg-white/15 rounded-full pl-1.5 pr-2 py-1 text-xs max-w-[160px]"
                          >
                            {a.kind === "image" && a.thumbnail && isAllowedAiSessionImageUrl(a.thumbnail) ? (
                              <img loading="lazy" src={optimizedImageUrl(a.thumbnail, 48)} alt={a.name} className="w-5 h-5 rounded-full object-cover shrink-0" />
                            ) : (
                              <FileText size={13} className="shrink-0" />
                            )}
                            <span className="truncate">{a.name}</span>
                          </div>
                        ))}
                      </div>
                    )}
                    {(m.displayText ?? m.content).trim() && (
                      <div className="whitespace-pre-wrap break-words">{m.displayText ?? m.content}</div>
                    )}
                  </div>
                ) : (
                  <div className="whitespace-pre-wrap break-words">{m.content}</div>
                )}
              </div>
            </div>
          ))}
          {showFollowUps && (
            <div className="flex flex-wrap gap-1.5">
              {FOLLOW_UP_CHIPS.map((chip) => (
                <button
                  key={chip}
                  onClick={() => send(chip)}
                  className="text-xs px-3 py-1.5 rounded-full bg-tertiary/70 hover:bg-tertiary text-primary border border-app/60 transition-colors"
                >
                  {chip}
                </button>
              ))}
            </div>
          )}
          {loading && (
            <div className="flex justify-start">
              <div className="bg-tertiary/85 rounded-[20px] px-3.5 py-3 max-w-[85%] text-sm text-muted space-y-1.5 border border-app/60 shadow-[0_18px_44px_rgba(0,0,0,.16)] backdrop-blur-sm">
                <div className="inline-flex items-center gap-2">
                  <Loader2 size={14} className="animate-spin shrink-0" />
                  <span>
                    {imageMode
                      ? `「${loadingPrompt}」を生成中`
                      : loadingPrompt || "AIが回答を生成中"}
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

        <div className="border-t border-app p-4 space-y-3 glass-panel rounded-t-3xl ai-studio-composer">
          {imageMode && imageEditMode && pendingAttachments.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {pendingAttachments.filter((a) => a.kind === "image").map((a) => (
                <div key={a.id} className="relative rounded-2xl overflow-hidden border border-app bg-tertiary">
                  {a.thumbnail && isAllowedAiSessionImageUrl(a.thumbnail) && <img loading="lazy" src={optimizedImageUrl(a.thumbnail, 192)} alt={a.name} className="w-24 h-24 object-cover" />}
                  <button onClick={() => removeAttachment(a.id)} className="absolute top-1 right-1 w-6 h-6 rounded-full bg-black/65 text-white flex items-center justify-center" title="削除"><X size={12} /></button>
                </div>
              ))}
            </div>
          )}
          {imageMode && (
            <div className="flex flex-wrap gap-1.5 items-center">
              <button
                onClick={() => { setImageEditMode(false); setPendingAttachments([]); }}
                className={`text-xs px-2.5 py-1 rounded-full ${!imageEditMode ? "accent-bg text-white" : "bg-tertiary text-muted hover:text-primary"}`}
              >
                生成
              </button>
              <button
                onClick={() => setImageEditMode(true)}
                className={`text-xs px-2.5 py-1 rounded-full ${imageEditMode ? "accent-bg text-white" : "bg-tertiary text-muted hover:text-primary"}`}
              >
                AI編集
              </button>
              {imageEditMode && (
                <span className="text-[11px] text-muted">画像を1枚添付 → 「背景を夜に」「色味を暖色に」などと指示</span>
              )}
              {!imageEditMode && TEMPLATE_SUGGESTIONS[template].map((s) => (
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
          {!imageMode && lastImageForEdit && pendingAttachments.length === 0 && (
            <div className="flex items-center gap-2 rounded-xl border border-app/70 bg-tertiary/55 px-3 py-2 text-xs text-muted">
              <ImageIcon size={13} className="shrink-0 text-accent" />
              <span className="truncate">前回の画像を保持中。
                画像の変更内容をそのまま文章で指示できます。
              </span>
            </div>
          )}
          {!imageMode && pendingAttachments.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {pendingAttachments.map((a) => (
                <div
                  key={a.id}
                  className="flex items-center gap-1.5 bg-tertiary rounded-full pl-1.5 pr-2 py-1 text-xs text-primary max-w-[180px]"
                >
                  {a.kind === "image" && a.thumbnail && isAllowedAiSessionImageUrl(a.thumbnail) ? (
                    <img loading="lazy" src={optimizedImageUrl(a.thumbnail, 48)} alt={a.name} className="w-5 h-5 rounded-full object-cover shrink-0" />
                  ) : (
                    <FileText size={13} className="shrink-0 text-muted" />
                  )}
                  <span className="truncate">{a.name}</span>
                  <button
                    onClick={() => removeAttachment(a.id)}
                    className="shrink-0 text-muted hover:text-primary"
                    title="削除"
                  >
                    <X size={12} />
                  </button>
                </div>
              ))}
            </div>
          )}
          {!imageMode && attachError && (
            <div className="text-xs text-red-400 inline-flex items-center gap-1">
              <AlertCircle size={12} className="shrink-0" /> {attachError}
            </div>
          )}
          <div className="flex items-end gap-2.5">
            <textarea
              className="input min-h-[52px] max-h-32 resize-none rounded-[18px]"
              placeholder={imageMode ? (imageEditMode ? "画像をどう編集するか指示してください" : "生成したい画像を説明してください") : "メッセージを入力(Shift+Enterで改行)"}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={onKeyDown}
              maxLength={imageMode ? 400 : 6000}
            />
            {(imageMode && imageEditMode || !imageMode) && (
              <>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    handleFilesSelected(e.target.files);
                    e.target.value = "";
                  }}
                />
                <button
                  onClick={() => fileInputRef.current?.click()}
                  disabled={attaching || pendingAttachments.length >= MAX_ATTACHMENTS}
                  title={imageMode && imageEditMode ? "編集する画像を選択" : "ファイルを添付(画像 / テキスト・コード)"}
                  className="shrink-0 p-3 rounded-2xl bg-tertiary/90 border border-app text-muted hover:text-primary transition-colors disabled:opacity-40 shadow-[0_10px_28px_rgba(0,0,0,.14)]"
                >
                  {attaching ? <Loader2 size={17} className="animate-spin" /> : <Paperclip size={17} />}
                </button>
              </>
            )}
            <button
              onClick={() => {
                setImageMode((v) => !v);
                if (!imageMode) {
                  setPendingAttachments([]);
                  setAttachError(null);
                  setImageEditMode(false);
                }
              }}
              title="画像生成モード"
              className={`shrink-0 p-3 rounded-2xl border transition-colors shadow-[0_10px_28px_rgba(0,0,0,.14)] ${
                imageMode ? "accent-bg text-white border-transparent" : "bg-tertiary/90 text-muted hover:text-primary border-app"
              }`}
            >
              <ImageIcon size={17} />
            </button>
            <button
              onClick={() => send()}
              disabled={loading || (!input.trim() && pendingAttachments.length === 0)}
              className="btn shrink-0 inline-flex items-center gap-1.5 px-3.5"
            >
              {loading ? <Loader2 size={15} className="animate-spin" /> : imageMode ? <Sparkles size={15} /> : <Send size={15} />}
            </button>
          </div>
        </div>
      </div>
      {postModalAnswer !== null && (
        <PostToXcordModal answer={postModalAnswer.answer} token={postModalAnswer.token ?? null} onClose={() => setPostModalAnswer(null)} />
      )}
    </div>
  );
}
