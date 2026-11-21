import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { secretsEqual } from "@/lib/internalAuth";

// メインチャットへの報告が終わったチケットに報告済みマーカーを付ける。
// 認証は GET /api/support/unreported と同じ SUPPORT_REPORT_KEY。
// reportedAt が NULL の行だけを更新するため、冪等 (二重報告にならない)。
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const key = process.env.SUPPORT_REPORT_KEY;
  if (!key || !secretsEqual(req.headers.get("x-support-report-key"), key)) {
    return NextResponse.json({ error: "権限なし" }, { status: 403 });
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
