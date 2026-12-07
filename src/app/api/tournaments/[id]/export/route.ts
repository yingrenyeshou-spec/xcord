// エクスポート (2026-12-07 A班)。
// GET /api/tournaments/[id]/export (作成者のみ。トーナメント全体を JSON で返す)
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { buildExport, settingsOf } from "@/lib/tournamentServer";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, context: Ctx) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const t = await prisma.tournament.findUnique({ where: { id: params.id } });
  if (!t) return NextResponse.json({ error: "トーナメントが見つかりません" }, { status: 404 });
  if (t.creatorId !== session.user.id) return NextResponse.json({ error: "作成者のみエクスポートできます" }, { status: 403 });
  const [candidates, matches] = await Promise.all([
    prisma.tournamentCandidate.findMany({ where: { tournamentId: t.id }, orderBy: { createdAt: "asc" } }),
    prisma.tournamentMatch.findMany({ where: { tournamentId: t.id }, orderBy: [{ round: "asc" }, { position: "asc" }] }),
  ]);
  const votes = await prisma.tournamentVote.findMany({
    where: { match: { tournamentId: t.id } },
    select: { userId: true, candidateId: true, createdAt: true, matchId: true },
  });
  const votesByMatch = new Map<string, { userId: string; candidateId: string; createdAt: Date }[]>();
  for (const v of votes) {
    const arr = votesByMatch.get((v as any).matchId) ?? [];
    arr.push(v);
    votesByMatch.set((v as any).matchId, arr);
  }
  const exp = buildExport(
    t as any,
    candidates as any,
    matches.map((m) => ({ match: m as any, votes: votesByMatch.get(m.id) ?? [] })),
    settingsOf(t as any),
  );
  return NextResponse.json(exp);
}
