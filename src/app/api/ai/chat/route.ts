import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { callOpenRouter, callGemini, findChatModelOption, type ChatMessage } from "@/lib/ai";
import { isRateLimited } from "@/lib/rateLimit";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

// Xcord AI Studio: モデルを選んで会話できるチャット機能。
// 会話履歴はDBに保存せず、リクエストのたびにクライアントから渡してもらう(ステートレス)。
const SYSTEM_PROMPT =
  "あなたは「Xcord AI Studio」のチャットアシスタントです。日本語で、簡潔かつ丁寧に、分かりやすく回答してください。" +
  "分からないことは推測で断定せず、分からないと伝えてください。コードを書く場合は必要な部分だけを簡潔に示してください。";

const MAX_HISTORY_MESSAGES = 20;
const MAX_MESSAGE_LENGTH = 4000;

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  if (isRateLimited(`ai-studio-chat:${session.user.id}`, 20, 60_000)) {
    return NextResponse.json({ error: "送信回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }

  const body = await req.json().catch(() => ({}));
  const rawMessages = Array.isArray(body.messages) ? body.messages : [];
  const modelOption = findChatModelOption(typeof body.model === "string" ? body.model : undefined);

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
        `[system]\n${SYSTEM_PROMPT}`,
        ...history.map((m) => `[${m.role}]\n${m.content}`),
      ].join("\n\n");
      reply = await callGemini(transcript, 800);
    } else {
      const messages: ChatMessage[] = [{ role: "system", content: SYSTEM_PROMPT }, ...history];
      reply = await callOpenRouter(messages, 800, modelOption.openRouterModel ? [modelOption.openRouterModel] : undefined);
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
