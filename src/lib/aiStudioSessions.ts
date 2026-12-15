// Xcord AI Studio: 会話履歴をブラウザ(localStorage)に保存するための共通ヘルパー。
// サーバー側は引き続きステートレス(会話をDBに保存しない)なので、
// 「複数の会話を保存して見返せる」体験はクライアント側で完結させる。
// タイトルはAIが自動生成する(/api/ai/title)が、生成前は暫定的に先頭メッセージから作る。

export type StudioRole = "user" | "assistant";
export type StudioMsgKind = "text" | "image";

export interface StudioToolStep {
  tool: string;
  args: Record<string, unknown>;
  result: string;
}

export interface StudioTask {
  text: string;
  done: boolean;
}

export interface StudioQuestion {
  question: string;
  options: string[];
}

export type StudioAttachmentKind = "text" | "image";

export interface StudioAttachmentMeta {
  name: string;
  kind: StudioAttachmentKind;
  thumbnail?: string; // 画像添付時のみ。表示用の小さいdata URL
}

export interface StudioMessage {
  id: string;
  role: StudioRole;
  kind: StudioMsgKind;
  content: string;
  prompt?: string;
  error?: boolean;
  steps?: StudioToolStep[]; // ツール呼び出し履歴(assistantメッセージのみ)
  tasks?: StudioTask[]; // update_task_listで作られたチェックリスト(assistantメッセージのみ)
  questions?: StudioQuestion[]; // ask_clarifying_questionsで提示された選択式の質問(assistantメッセージのみ)
  answered?: boolean; // questionsのいずれかがタップ済みか(再タップ防止用)
  answerToken?: string; // AI Studio回答カード投稿用の出所トークン(assistantメッセージのみ。2026-11-17 11:41 #2)
  displayText?: string; // ユーザーが実際に入力したテキスト(添付ファイルの中身を含まない表示用)
  attachments?: StudioAttachmentMeta[]; // ユーザーが添付したファイルのメタ情報(表示用)
  model?: string; // 返信に使用した実モデル名
  usage?: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    sourceCount: number;
    serverToolCount: number;
    webSearchCalls?: number;
    xSearchCalls?: number;
    codeExecutionCalls?: number;
    reasoningTokens?: number;
    cachedInputTokens?: number;
  };
  responseId?: string;
  serviceTier?: string;
  sources?: { url: string; title?: string }[]; // Web検索で使った出典
}

export interface StudioSession {
  id: string;
  title: string;
  titleGenerated: boolean; // AIが生成したタイトルかどうか(falseなら暫定タイトル)
  model: string;
  messages: StudioMessage[];
  createdAt: string;
  updatedAt: string;
}

const STORAGE_KEY = "xcord:ai-studio-sessions";
const MAX_SESSIONS = 30;

export function fallbackTitle(firstUserText: string): string {
  const text = firstUserText.trim().replace(/\s+/g, " ");
  if (!text) return "新しい会話";
  return text.length > 20 ? text.slice(0, 20) + "…" : text;
}

export function readSessions(): StudioSession[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((s) => s && typeof s.id === "string" && Array.isArray(s.messages))
      .map((s) => ({
        id: String(s.id),
        title: typeof s.title === "string" && s.title ? s.title : "新しい会話",
        titleGenerated: Boolean(s.titleGenerated),
        model: typeof s.model === "string" ? s.model : "auto",
        messages: s.messages,
        createdAt: typeof s.createdAt === "string" ? s.createdAt : new Date().toISOString(),
        updatedAt: typeof s.updatedAt === "string" ? s.updatedAt : new Date().toISOString(),
      }))
      .sort((a, b) => +new Date(b.updatedAt) - +new Date(a.updatedAt));
  } catch {
    return [];
  }
}

export function writeSessions(sessions: StudioSession[]) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(sessions.slice(0, MAX_SESSIONS)));
  } catch {
    // 容量超過などは無視(履歴保存は補助機能のため)
  }
}

export function replaceSessions(sessions: StudioSession[]) {
  writeSessions(sessions);
}

export function upsertSession(session: StudioSession) {
  const all = readSessions();
  const idx = all.findIndex((s) => s.id === session.id);
  if (idx >= 0) all[idx] = session;
  else all.unshift(session);
  writeSessions(all);
}

export function deleteSession(id: string) {
  const all = readSessions().filter((s) => s.id !== id);
  writeSessions(all);
}
