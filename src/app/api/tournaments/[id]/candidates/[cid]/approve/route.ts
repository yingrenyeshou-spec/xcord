// 候補の承認・却下 (2026-12-07 A班)。
// POST /api/tournaments/[id]/candidates/[cid]/approve (作成者のみ。受付中のみ)
// body: { status?: "approved" | "rejected" } (既定 approved)
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import { shapeCandidate } from "@/lib/tournamentServer";
import { isRateLimited } from "@/lib/rateLimit";

type Ctx = { params: Promise<{ id: string; cid: string }> };

export async function POST(req: Request, context: Ctx) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-11 連続スイープ 0141 #4: 候補の承認・却下は 30回/分まで (兄弟ルートと同じ)
  if (isRateLimited(`tournament-approve:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const t = await prisma.tournament.findUnique({ where: { id: params.id }, select: { id: true, status: true, creatorId: true } });
  if (!t) return NextResponse.json({ error: "トーナメントが見つかりません" }, { status: 404 });
  if (t.creatorId !== session.user.id) return NextResponse.json({ error: "作成者のみ承認できます" }, { status: 403 });
  if (t.status !== "collecting" && t.status !== "ready") {
    return NextResponse.json({ error: "候補の受付は終了しました" }, { status: 400 });
  }
  let body: any = {};
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  // status でも approved:boolean でも受け付ける（C班 UI は { approved } を送る）。
  const status = body.status === "rejected" || body.approved === false ? "rejected" : "approved";
  const candidate = await prisma.tournamentCandidate.findFirst({ where: { id: params.cid, tournamentId: t.id } });
  if (!candidate) return NextResponse.json({ error: "候補が見つかりません" }, { status: 404 });
  const updated = await prisma.tournamentCandidate.update({ where: { id: candidate.id }, data: { status } });
  // 2026-12-07 D班 (固定人数撤廃): 承認済みが2人以上で「開始待ち」にする
  // (ready)。却下で2人を割ったら collecting に戻す。
  if (t.status === "collecting" || t.status === "ready") {
    const approvedCount = await prisma.tournamentCandidate.count({ where: { tournamentId: t.id, status: "approved" } });
    const nextStatus = approvedCount >= 2 ? "ready" : "collecting";
    if (nextStatus !== t.status) {
      await prisma.tournament.update({ where: { id: t.id }, data: { status: nextStatus } });
    }
  }
  return NextResponse.json(shapeCandidate(updated));
}
