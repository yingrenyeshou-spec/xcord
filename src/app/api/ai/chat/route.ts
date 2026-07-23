import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { callOpenRouter, callGemini, findChatModelOption, type ChatMessage } from "@/lib/ai";
import { isRateLimited } from "@/lib/rateLimit";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

// Xcord AI Studio: モデルを選んで会話できるチャット機能。
// 会話履歴はDBに保存せず、リクエストのたびにクライアントから渡してもらう(ステートレス)。
const BASE_SYSTEM_PROMPT =
  "あなたは「Xcord AI Studio」のチャットアシスタントです。日本語で、簡潔かつ丁寧に、分かりやすく回答してください。" +
  "分からないことは推測で断定せず、分からないと伝えてください。";

// gpt-oss-20b / gemma-4-31b はコーディング用途にも使う想定なので、
// 複数ファイル(プロジェクト一式)を求められたときに frontend が解析しやすい
// 「```言語:ファイルパス」形式でコードブロックを出すよう指示する。
// frontend(AiStudioChat.tsx)はこの形式のコードブロックをファイルとして抽出し、
// 個別ダウンロード/まとめてzipダウンロードのボタンを表示する。
const CODING_SYSTEM_PROMPT =
  BASE_SYSTEM_PROMPT +
  "\nコードを書くときのルール:\n" +
  "- 1ファイルだけなら通常のコードブロックでよい\n" +
  "- 複数ファイル(プロジェクト一式)を求められた場合は、ファイルごとに独立したコードブロックにし、" +
  "コードブロックの開始行を ```言語:相対パス/ファイル名.拡張子 の形式にする(例: ```ts:src/index.ts)\n" +
  "- 冗長な前置き・後書きは避け、必要なファイルを過不足なく出す\n" +
  "- 動作に必要な設定ファイル(package.json等)が要る場合は省略せずに含める";

const MAX_HISTORY_MESSAGES = 20;
const MAX_MESSAGE_LENGTH = 6000;
const MAX_REPLY_TOKENS = 2000;

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  if (isRateLimited(`ai-studio-chat:${session.user.id}`, 20, 60_000)) {
    return NextResponse.json({ error: "送信回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }

  const body = await req.json().catch(() => ({}));
  const rawMessages = Array.isArray(body.messages) ? body.messages : [];
  const modelOption = findChatModelOption(typeof body.model === "string" ? body.model : undefined);
  const systemPrompt = modelOption.coding ? CODING_SYSTEM_PROMPT : BASE_SYSTEM_PROMPT;

  const history: ChatMessage[] = rawMessages
    .filter((m: any) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
    .slice(-MAX_HISTORY_MESSAGES)
    .map((m: any) => ({ role: m.role, content: String(m.content).trim().slice(0, MAX_MESSAGE_LENGTH) }))
    .filter((m: ChatMessage) => m.content.length > 0);

  if (history.length === 0) {
    return NextResponse.json({ error: "メッセージを入力してください" }, { status: 400 });
  }
  if (history[history.length - 1].role !== "user") {
    return NextResponse.json({ error: "不正なメッセージ形式です" }, { status: 400 });
  }

  try {
    let reply: string;
    if (modelOption.provider === "gemini") {
      const transcript = [
        `[system]\n${systemPrompt}`,
        ...history.map((m) => `[${m.role}]\n${m.content}`),
      ].join("\n\n");
      reply = await callGemini(transcript, MAX_REPLY_TOKENS);
    } else {
      const messages: ChatMessage[] = [{ role: "system", content: systemPrompt }, ...history];
      reply = await callOpenRouter(
        messages,
        MAX_REPLY_TOKENS,
        modelOption.openRouterModel ? [modelOption.openRouterModel] : undefined
      );
    }
    return NextResponse.json({ reply, model: modelOption.id });
  } catch (err) {
    logger.error("AI Studio chat failed", {
      message: err instanceof Error ? err.message : String(err),
      model: modelOption.id,
    });
    return NextResponse.json({ error: "応答の生成に失敗しました。モデルを変えて試してみてください" }, { status: 502 });
  }
}
