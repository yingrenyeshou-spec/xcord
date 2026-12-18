import { NextResponse } from "next/server";
import { secretsEqual } from "@/lib/internalAuth";
import { isRateLimited } from "@/lib/rateLimit";
import { reconcileLiveArchives } from "@/lib/liveArchive";
import { logger } from "@/lib/logger";

// ライブアーカイブの照合 (2026-12-18)。
// webhook (ingress_started / egress_ended / room_finished) の取りこぼし、
// Egress 起動失敗、サーバー再起動中の録画終了などを自動で回収する。
// server.js が 60 秒ごとに叩くほか、外部 cron から同じエンドポイントを
// 叩いてもよい (何度呼んでも同じ結果になる)。
export async function POST(req: Request) {
  const expected = process.env.INTERNAL_API_SECRET;
  const provided = req.headers.get("x-internal-secret");
  if (!secretsEqual(provided, expected)) {
    return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  }
  if (isRateLimited("internal:live-archives-reconcile", 120, 60_000)) {
    return NextResponse.json({ error: "リクエストが多すぎます" }, { status: 429 });
  }
  try {
    const summary = await reconcileLiveArchives();
    return NextResponse.json({ ok: true, ...summary }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    logger.error("internal/live-archives-reconcile failed", {
      message: error instanceof Error ? error.message : String(error),
    });
    return NextResponse.json({ error: "照合に失敗しました" }, { status: 500 });
  }
}
