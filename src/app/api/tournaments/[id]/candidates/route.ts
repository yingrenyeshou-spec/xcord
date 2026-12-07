// 候補の推薦・一覧 (2026-12-07 A班)。
// POST /api/tournaments/[id]/candidates (ログイン中なら誰でも推薦可。受付中のみ)
// GET  /api/tournaments/[id]/candidates?class=&grade=&status= (公開)
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import { validateCandidateInput } from "@/lib/tournamentTypes";
import { shapeCandidate } from "@/lib/tournamentServer";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, context: Ctx) {
  const params = await context.params;
  const t = await prisma.tournament.findUnique({ where: { id: params.id }, select: { id: true } });
  if (!t) return NextResponse.json({ error: "トーナメントが見つかりません" }, { status: 404 });
  const url = new URL(req.url);
  const className = url.searchParams.get("class") || url.searchParams.get("className") || undefined;
  const grade = url.searchParams.get("grade") || undefined;
  const status = url.searchParams.get("status") || undefined;
  const where: Record<string, unknown> = { tournamentId: t.id };
  if (className) where.className = className;
  if (grade) where.grade = grade;
  if (status && ["pending", "approved", "rejected"].includes(status)) where.status = status;
  const candidates = await prisma.tournamentCandidate.findMany({ where, orderBy: { createdAt: "asc" } });
  const nominatorIds = [...new Set(candidates.map((c) => c.nominatorId).filter((x): x is string => !!x))];
  const nominators = new Map<string, { id: string; username: string; displayName: string }>();
  if (nominatorIds.length > 0) {
    const users = await prisma.user.findMany({ where: { id: { in: nominatorIds } }, select: { id: true, username: true, displayName: true } });
    for (const u of users) nominators.set(u.id, u);
  }
  return NextResponse.json({
    candidates: candidates.map((c) => shapeCandidate(c, c.nominatorId ? nominators.get(c.nominatorId) ?? null : null)),
  });
}

export async function POST(req: Request, context: Ctx) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const t = await prisma.tournament.findUnique({ where: { id: params.id }, select: { id: true, status: true, size: true, creatorId: true } });
  if (!t) return NextResponse.json({ error: "トーナメントが見つかりません" }, { status: 404 });
  if (t.status !== "collecting") return NextResponse.json({ error: "候補の受付は終了しました" }, { status: 400 });
  if (isRateLimited(`tournament-nominate:${session.user.id}`, 20, 60_000)) {
    return NextResponse.json({ error: "推薦回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  // task 指定の memo は C班の note の別名。
  const input = validateCandidateInput({
    name: body.name,
    className: body.className,
    grade: body.grade,
    note: body.note ?? body.memo,
    imageUrl: body.imageUrl,
  });
  if (!input.ok || !input.value) return NextResponse.json({ error: input.errors.join(" / ") }, { status: 400 });
  // 作成者の直接追加は自動で承認済みにする（推薦は承認待ち）。
  const isCreatorAdd = session.user.id === t.creatorId;
  const created = await prisma.tournamentCandidate.create({
    data: {
      tournamentId: t.id,
      name: input.value.name,
      className: input.value.className,
      grade: input.value.grade,
      note: input.value.note ?? null,
      imageUrl: input.value.imageUrl ?? null,
      status: isCreatorAdd ? "approved" : "pending",
      nominatorId: session.user.id,
    },
  });
  if (isCreatorAdd) {
    const approvedCount = await prisma.tournamentCandidate.count({ where: { tournamentId: t.id, status: "approved" } });
    if (approvedCount >= t.size && t.status === "collecting") {
      await prisma.tournament.update({ where: { id: t.id }, data: { status: "ready" } });
    }
  }
  return NextResponse.json(shapeCandidate(created), { status: 201 });
}
