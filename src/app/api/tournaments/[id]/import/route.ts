// インポート (2026-12-07 A班)。
// POST /api/tournaments/[id]/import (元のトーナメントの作成者のみ)
// body: エクスポート JSON。空なら [id] 自身を複製する。
// 常に新規トーナメントとして復元し、[id] への上書きはしない。
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import { isRateLimited } from "@/lib/rateLimit";
import { importTournamentFromExport } from "@/lib/tournamentImport";
import { buildExport, settingsOf } from "@/lib/tournamentServer";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: Request, context: Ctx) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const t = await prisma.tournament.findUnique({ where: { id: params.id } });
  if (!t) return NextResponse.json({ error: "トーナメントが見つかりません" }, { status: 404 });
  if (t.creatorId !== session.user.id) return NextResponse.json({ error: "作成者のみインポートできます" }, { status: 403 });
  // 2026-12-07 連続スイープ 1741 #3: インポートにも作成と同じ 10回/時。
  if (isRateLimited(`tournament-import:${session.user.id}`, 10, 60 * 60_000)) {
    return NextResponse.json({ error: "インポート回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  let body: any = null;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  let raw: unknown = body;
  if (!raw || (typeof raw === "object" && Object.keys(raw as object).length === 0)) {
    // 空ボディ: [id] 自身のエクスポートを元に複製する。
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
    raw = buildExport(
      t as any,
      candidates as any,
      matches.map((m) => ({ match: m as any, votes: votesByMatch.get(m.id) ?? [] })),
      settingsOf(t as any),
    );
  }
  const result = await importTournamentFromExport(raw, session.user.id);
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: 400 });
  return NextResponse.json({ ok: true, id: result.tournament.id, tournamentId: result.tournament.id }, { status: 201 });
}
