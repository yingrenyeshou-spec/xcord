import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { secretsEqual } from "@/lib/internalAuth";
import { purgeTrashedPosts, TRASH_RETENTION_DAYS } from "@/lib/postTrash";

// 保持期間 (30日) を過ぎたゴミ箱投稿の完全削除 (2026-11-21)。
// 内部 API。INTERNAL_API_SECRET (x-internal-secret ヘッダ) が必要。
// 定期実行は server.js の内部 API 呼び出し・または Render の cron から
// このエンドポイントを叩く (server.js は現在ファイターのプッシュ待ちで
// 凍結中のため、このラウンドでは配線しない。フォローアップで配線する)。
export async function POST(req: Request) {
  const expected = process.env.INTERNAL_API_SECRET;
  const provided = req.headers.get("x-internal-secret");
  if (!secretsEqual(provided, expected)) {
    return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  }
  const purged = await purgeTrashedPosts(prisma);
  return NextResponse.json({ ok: true, purged, retentionDays: TRASH_RETENTION_DAYS });
}
