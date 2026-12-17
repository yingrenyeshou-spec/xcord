import { NextResponse } from "next/server";
import { requireAdminSession } from "@/lib/requireAdmin";
import { isRateLimited } from "@/lib/rateLimit";
import { callXaiResponses, ExternalAiError } from "@/lib/ai";
import { logAudit } from "@/lib/auditLog";

export const runtime = "nodejs";

export async function POST() {
  const session = await requireAdminSession();
  if (!session) return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  // 2026-12-17 日次 #20: UI 未接続の課金エンドポイントのため上限を
  // 3回/分から5回/時に締める (疎通確認には十分)。
  if (isRateLimited(`admin-xai-test:${session.user.id}`, 5, 60 * 60_000)) {
    return NextResponse.json({ error: "接続テストは1時間に5回までです" }, { status: 429 });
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
    // 2026-12-17 日次 #20: 課金が発生する実行を監査ログに残す
    // (応答本文・キー類は残さない)。
    await logAudit({
      actorId: session.user.id,
      action: "admin.ai.xai_test",
      targetType: "ai_provider",
      targetName: "xai",
      details: { ok: true, model: result.model },
    });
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
    await logAudit({
      actorId: session.user.id,
      action: "admin.ai.xai_test",
      targetType: "ai_provider",
      targetName: "xai",
      details: { ok: false, status },
    });
    return NextResponse.json({
      ok: false,
      error: error instanceof Error ? error.message : "xAI接続テストに失敗しました",
    }, { status, headers: { "Cache-Control": "no-store" } });
  }
}
