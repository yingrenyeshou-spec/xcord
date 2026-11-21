import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { secretsEqual } from "@/lib/internalAuth";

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
  const tickets = await prisma.supportTicket.findMany({
    where: { status: "open", reportedAt: null },
    orderBy: { createdAt: "asc" },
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
