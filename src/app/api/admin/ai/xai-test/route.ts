import { NextResponse } from "next/server";
import { requireAdminSession } from "@/lib/requireAdmin";
import { isRateLimited } from "@/lib/rateLimit";
import { callXaiResponses, ExternalAiError } from "@/lib/ai";

export const runtime = "nodejs";

export async function POST() {
  const session = await requireAdminSession();
  if (!session) return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  if (isRateLimited(`admin-xai-test:${session.user.id}`, 3, 60_000)) {
    return NextResponse.json({ error: "接続テストは1分に3回までです" }, { status: 429 });
  }

  try {
    // APIキーそのものは返さず、低トークンの短い実リクエストで疎通だけ確認する。
    // Toolsはすべて無効にして、検索/コード実行の追加利用料を発生させない。
    const result = await callXaiResponses(
      [
        { role: "system", content: "Reply with exactly: OK" },
        { role: "user", content: "Xcord API connection check" },
      ],
      { maxOutputTokens: 16, feature: "admin-xai-connection-test" },
    );
    return NextResponse.json({
      ok: true,
      model: result.model,
      responseId: result.responseId,
      serviceTier: result.serviceTier,
      usage: result.usage,
      preview: result.reply.slice(0, 32),
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const status = error instanceof ExternalAiError ? error.status : 502;
    return NextResponse.json({
      ok: false,
      error: error instanceof Error ? error.message : "xAI接続テストに失敗しました",
    }, { status, headers: { "Cache-Control": "no-store" } });
  }
}
