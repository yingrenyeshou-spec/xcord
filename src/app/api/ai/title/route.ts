import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { callOpenRouter } from "@/lib/ai";
import { isRateLimited } from "@/lib/rateLimit";
import { checkAiUserCap, AiCapExceededError } from "@/lib/aiProviderRouter";
import { logger } from "@/lib/logger";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

export const runtime = "nodejs";

// Xcord AI Studio: 会話履歴サイドバーに表示する「会話タイトル」をAIに自動でつけてもらう。
// 会話そのものはDBに保存しない(クライアント側localStorageで管理)ため、
// このAPIは「最初のやり取り(ユーザー発言+AI応答)」を受け取ってタイトル文字列だけを返す。
const TITLE_SYSTEM_PROMPT =
  "会話内容を要約する短いタイトルを1つだけ作ってください。" +
  "条件: 日本語、記号や引用符・句読点なし、12文字以内、説明文や前置きは一切つけない。" +
  "出力はタイトルの文字列だけにしてください。";

const MAX_INPUT_LENGTH = 800;

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  if (isRateLimited(`ai-studio-title:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "リクエストが多すぎます" }, { status: 429 });
  }

  // P2-8: ユーザー単位の AI 利用上限。超過時は明確な 429 エラーを返す。
  const cap = await checkAiUserCap(session.user.id);
  if (!cap.allowed) {
    return NextResponse.json({ error: new AiCapExceededError(cap).message }, { status: 429 });
  }

  // 2026-12-11 連続スイープ 1741 #1: 生 req.json() ではボディ上限がなく、
  // /api/ai/ はミドルウェアの 2MB 上限からも除外されているため、巨大 JSON
  // 1発で OOM する。parseJsonBody (1MB 上限) に寄せる。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) {
      return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    }
    body = {};
  }
  const userText = typeof body.userText === "string" ? body.userText.trim().slice(0, MAX_INPUT_LENGTH) : "";
  const assistantText = typeof body.assistantText === "string" ? body.assistantText.trim().slice(0, MAX_INPUT_LENGTH) : "";

  if (!userText) {
    return NextResponse.json({ error: "userTextが必要です" }, { status: 400 });
  }

  try {
    const transcript = [
      `ユーザー: ${userText}`,
      assistantText ? `AI: ${assistantText}` : null,
    ]
      .filter(Boolean)
      .join("\n");

    const raw = await callOpenRouter(
      [
        { role: "system", content: TITLE_SYSTEM_PROMPT },
        { role: "user", content: transcript },
      ],
      30,
      undefined,
      "chat",
      session.user.id
    );

    // 念のため引用符・改行・末尾句読点を除去し、長すぎる場合は切り詰める
    let title = raw.trim().replace(/^["'「『]|["'」』]$/g, "").replace(/\n.*/s, "").trim();
    if (title.length > 20) title = title.slice(0, 20);
    if (!title) title = userText.slice(0, 20);

    return NextResponse.json({ title });
  } catch (err) {
    // P2-8: 上限超過だけは「タイトル無し」の黙ったフォールバックにせず、429 で返す。
    if (err instanceof AiCapExceededError) {
      return NextResponse.json({ error: err.message }, { status: 429 });
    }
    logger.error("AI Studio title generation failed", {
      message: err instanceof Error ? err.message : String(err),
    });
    // タイトル生成はあくまで補助機能なので、失敗してもエラー扱いにせず
    // クライアント側で暫定タイトルにフォールバックできるようにする
    return NextResponse.json({ title: null }, { status: 200 });
  }
}
