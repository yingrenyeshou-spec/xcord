import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { secretsEqual } from "@/lib/internalAuth";
import { isRateLimited } from "@/lib/rateLimit";

// メインチャットへの報告用: 未報告チケットの一覧。
// 認証はユーザーセッションではなく、Render の環境変数 SUPPORT_REPORT_KEY
// (ヘッダー x-support-report-key)。cron が定期的に叩き、新規チケットを
// メインチャットへ日本語で報告する。キーが未設定の場合は常に 403。
// パスワード類は SupportTicket には存在しないため、返却されることもない。
export async function GET(req: Request) {
  const key = process.env.SUPPORT_REPORT_KEY;
  if (!key || !secretsEqual(req.headers.get("x-support-report-key"), key)) {
    return NextResponse.json({ error: "権限なし" }, { status: 403 });
  }
  // 2026-12-11 連続スイープ 0141 #8: 未報告チケットが増えるほど応答が
  // 肥大する (contactInfo を含む PII 行)。take: 100 で上限を付け、
  // 30回/分のレート制限も付ける (呼び手は 15分ごとの転送ボットのみ)。
  if (isRateLimited("support-unreported", 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const tickets = await prisma.supportTicket.findMany({
    where: { status: "open", reportedAt: null },
    orderBy: { createdAt: "asc" },
    take: 100,
    select: {
      id: true,
      kind: true,
      title: true,
      username: true,
      contactInfo: true,
      reason: true,
      steps: true,
      createdAt: true,
    },
  });
  return NextResponse.json({ tickets });
}
