import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { secretsEqual } from "@/lib/internalAuth";
import { isRateLimited } from "@/lib/rateLimit";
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
  // 2026-12-12 連続スイープ 1741 #8: 全体RL (60回/分)。シークレット検証の
  // 後に置く: 検証前だと未認証者が枠を枯渇させて正規の server.js 呼び出しを
  // 止められてしまう。シークレット漏洩・server.js 側バグ時の増幅を頭打ちにする。
  if (isRateLimited("internal:trash-purge", 60, 60_000)) {
    return NextResponse.json({ error: "リクエストが多すぎます" }, { status: 429 });
  }
  const purged = await purgeTrashedPosts(prisma);
  return NextResponse.json({ ok: true, purged, retentionDays: TRASH_RETENTION_DAYS });
}
