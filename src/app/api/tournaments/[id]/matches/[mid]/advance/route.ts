// 対戦の手動確定 (2026-12-07 A班)。
// POST /api/tournaments/[id]/matches/[mid]/advance (作成者のみ)
// 締切前でも作成者が確定できる。勝敗はサーバー側の票数で決める。
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { decideMatchInTx, emitTournament, shapeMatch, settingsOf } from "@/lib/tournamentServer";
import { isRateLimited } from "@/lib/rateLimit";
import { formatScheduleDateTime, roundScheduleKey } from "@/lib/tournamentTypes";

type Ctx = { params: Promise<{ id: string; mid: string }> };

export async function POST(_req: Request, context: Ctx) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-11 連続スイープ 0141 #4: 対戦の手動確定は 30回/分まで (兄弟ルートと同じ)
  if (isRateLimited(`tournament-advance:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const t = await prisma.tournament.findUnique({ where: { id: params.id } });
  if (!t) return NextResponse.json({ error: "トーナメントが見つかりません" }, { status: 404 });
  if (t.creatorId !== session.user.id) return NextResponse.json({ error: "作成者のみ確定できます" }, { status: 403 });
  const m = await prisma.tournamentMatch.findFirst({ where: { id: params.mid, tournamentId: t.id } });
  if (!m) return NextResponse.json({ error: "対戦が見つかりません" }, { status: 404 });
  if (m.status === "decided") return NextResponse.json({ error: "この対戦はすでに確定しています" }, { status: 400 });
  if (m.status !== "open") return NextResponse.json({ error: "まだ対戦相手が決まっていません" }, { status: 400 });
  // 日程スキップで開始前へずらしたラウンドは、開始前に確定させない。
  const roundOpensAt =
    settingsOf(t as any).roundSchedule[
      roundScheduleKey(m.kind === "third-place" ? "third-place" : "main", m.round)
    ]?.opensAt ?? null;
  if (roundOpensAt && Date.parse(roundOpensAt) > Date.now()) {
    return NextResponse.json(
      { error: `投票開始は${formatScheduleDateTime(roundOpensAt)}です。先に日程を前倒ししてください` },
      { status: 400 },
    );
  }
  const now = new Date();
  const decided = await prisma.$transaction(async (tx) => {
    const fresh = await tx.tournamentMatch.findUnique({ where: { id: m.id } });
    if (!fresh || fresh.status !== "open") return null;
    return decideMatchInTx(tx, t as any, fresh as any, now);
  });
  if (!decided) return NextResponse.json({ error: "この対戦はすでに確定しています" }, { status: 400 });
  emitTournament(t.id, "tournament:update", { matchId: m.id, reason: "advance" });
  const settings = settingsOf(t as any);
  const votes = await prisma.tournamentVote.findMany({ where: { matchId: m.id } });
  return NextResponse.json(
    shapeMatch(decided as any, votes, {
      myUserId: session.user.id,
      showLiveCounts: settings.showLiveCounts,
      isCreator: true,
      firstToVotes: settings.winMode === "firstTo" ? settings.firstToVotes : null,
    }),
  );
}
