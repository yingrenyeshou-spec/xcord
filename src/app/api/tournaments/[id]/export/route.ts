// エクスポート (2026-12-07 A班)。
// GET /api/tournaments/[id]/export (作成者のみ。トーナメント全体を JSON で返す)
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { buildExport, settingsOf } from "@/lib/tournamentServer";
import { isRateLimited } from "@/lib/rateLimit";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, context: Ctx) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-15 連続スイープ 0941 A #4-3: エクスポート GET に RL が無く、
  // 候補・試合・投票 (投票は人数×試合数で無上限) の全件取得を
  // 連打できた。インポート (10回/時) と釣り合う 30回/時まで。
  // 切り詰めると復元が壊れるため take は付けず RL で抑える。
  if (isRateLimited(`tournament-export:${session.user.id}`, 30, 60 * 60_000)) {
    return NextResponse.json({ error: "エクスポート回数が多すぎます。少し待ってください" }, { status: 429 });
  }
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
