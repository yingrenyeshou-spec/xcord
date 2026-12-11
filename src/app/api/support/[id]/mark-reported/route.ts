import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { secretsEqual } from "@/lib/internalAuth";
import { isRateLimited } from "@/lib/rateLimit";

// メインチャットへの報告が終わったチケットに報告済みマーカーを付ける。
// 認証は GET /api/support/unreported と同じ SUPPORT_REPORT_KEY。
// reportedAt が NULL の行だけを更新するため、冪等 (二重報告にならない)。
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const key = process.env.SUPPORT_REPORT_KEY;
  if (!key || !secretsEqual(req.headers.get("x-support-report-key"), key)) {
    return NextResponse.json({ error: "権限なし" }, { status: 403 });
  }
  // 2026-12-11 連続スイープ 0941 #14: 防御の深さとして 30回/分まで (キー認証付きだが無制限だった)。
  if (isRateLimited("support-mark-reported", 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const params = await context.params;
  const res = await prisma.supportTicket.updateMany({
    where: { id: params.id, reportedAt: null },
    data: { reportedAt: new Date() },
  });
  if (res.count === 0) {
    const exists = await prisma.supportTicket.findUnique({ where: { id: params.id }, select: { id: true } });
    if (!exists) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
    return NextResponse.json({ ok: true, alreadyReported: true });
  }
  return NextResponse.json({ ok: true, alreadyReported: false });
}
