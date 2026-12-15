// 投票 (2026-12-07 A班)。
// POST   /api/tournaments/[id]/matches/[mid]/vote { candidateId }
//        1人1対戦1票 (DB のユニーク制約で保証)。変更は設定の allowVoteChange に従う。
//        締切後は 400。同じ候補への再投票はそのまま 200 (変更なし)。
//        投票開始時刻 (settings.voteStartAt) の前は 400「投票はまだ始まっていません」
//        (2026-12-07 F班。DELETE には開始前チェックを入れない。開始前に票は
//        存在しないため DELETE は「投票していません」404 になる)。
// DELETE /api/tournaments/[id]/matches/[mid]/vote
//        取り消し。allowVoteChange=false のときは 400。
// 勝敗は常にサーバー側で票数を数えて決める。firstTo 到達時は即確定する。
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import { formatScheduleDateTime, isVotingOpen, roundScheduleKey } from "@/lib/tournamentTypes";
import {
  emitTournament,
  maybeDecideByFirstTo,
  settleDueMatches,
  settingsOf,
  shapeMatch,
} from "@/lib/tournamentServer";

type Ctx = { params: Promise<{ id: string; mid: string }> };

async function loadMatch(params: { id: string; mid: string }) {
  const t = await prisma.tournament.findUnique({ where: { id: params.id } });
  if (!t) return { error: "トーナメントが見つかりません", status: 404 } as const;
  const m = await prisma.tournamentMatch.findFirst({ where: { id: params.mid, tournamentId: t.id } });
  if (!m) return { error: "対戦が見つかりません", status: 404 } as const;
  return { t, m };
}

async function matchResponse(t: any, m: any, meId: string) {
  const settings = settingsOf(t);
  const votes = await prisma.tournamentVote.findMany({ where: { matchId: m.id } });
  const fresh = await prisma.tournamentMatch.findUnique({ where: { id: m.id } });
  return shapeMatch(fresh ?? m, votes, {
    myUserId: meId,
    showLiveCounts: settings.showLiveCounts,
    isCreator: t.creatorId === meId,
    firstToVotes: settings.winMode === "firstTo" ? settings.firstToVotes : null,
  });
}

export async function POST(req: Request, context: Ctx) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const loaded = await loadMatch(params);
  if ("error" in loaded) return NextResponse.json({ error: loaded.error }, { status: loaded.status });
  const { t, m } = loaded;
  // 遅延判定: この対戦の締切が過ぎていれば先に進める。
  await settleDueMatches(t.id);
  const fresh = await prisma.tournamentMatch.findUnique({ where: { id: m.id } });
  if (!fresh) return NextResponse.json({ error: "対戦が見つかりません" }, { status: 404 });
  // 2026-12-07 F班: 投票開始時刻の前は投票できない。レート制限より前に
  // 判定する (開始前の連打で制限枠を消費し、開始直後に投票できなくなるのを防ぐ)。
  if (!isVotingOpen(settingsOf(t as any).voteStartAt)) {
    return NextResponse.json({ error: "投票はまだ始まっていません" }, { status: 400 });
  }
  if (isRateLimited(`tournament-vote:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "投票が多すぎます。少し待ってください" }, { status: 429 });
  }
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const candidateId = body.candidateId;
  if (typeof candidateId !== "string" || (candidateId !== fresh.candidateAId && candidateId !== fresh.candidateBId)) {
    return NextResponse.json({ error: "この対戦の候補ではありません" }, { status: 400 });
  }
  if (fresh.status !== "open") {
    return NextResponse.json({ error: fresh.status === "decided" ? "この対戦は終了しました" : "まだ投票できません" }, { status: 400 });
  }
  // 2026-12-15 日程スキップ: ラウンド開始が未来へずらされていたら投票不可。
  // 既に入っている票はそのまま残る (消さない)。
  const roundOpensAt =
    settingsOf(t as any).roundSchedule[
      roundScheduleKey(fresh.kind === "third-place" ? "third-place" : "main", fresh.round)
    ]?.opensAt ?? null;
  if (roundOpensAt && Date.parse(roundOpensAt) > Date.now()) {
    return NextResponse.json(
      { error: `${formatScheduleDateTime(roundOpensAt)}から投票できます（日程変更）` },
      { status: 400 },
    );
  }
  if (fresh.deadlineAt && fresh.deadlineAt.getTime() <= Date.now()) {
    return NextResponse.json({ error: "投票は締め切られました" }, { status: 400 });
  }
  const settings = settingsOf(t as any);
  const existing = await prisma.tournamentVote.findUnique({
    where: { userId_matchId: { userId: session.user.id, matchId: fresh.id } },
  });
  if (existing) {
    if (existing.candidateId === candidateId) {
      return NextResponse.json(await matchResponse(t, fresh, session.user.id));
    }
    if (!settings.allowVoteChange) {
      return NextResponse.json({ error: "投票は変更できません" }, { status: 400 });
    }
  }
  // 既存票の削除→新規作成を1トランザクションで。ユニーク制約が同時書き込みの二重投票を弾く。
  try {
    await prisma.$transaction(async (tx) => {
      if (existing) await tx.tournamentVote.delete({ where: { id: existing.id } });
      await tx.tournamentVote.create({ data: { matchId: fresh.id, userId: session.user.id, candidateId } });
    });
  } catch (err: any) {
    if (err?.code === "P2002") return NextResponse.json({ error: "すでに投票しています" }, { status: 409 });
    throw err;
  }
  const shaped = await matchResponse(t, fresh, session.user.id);
  emitTournament(t.id, "tournament:vote", { matchId: fresh.id, votesA: shaped.votesA, votesB: shaped.votesB });
  await maybeDecideByFirstTo(t as any, fresh.id);
  return NextResponse.json(await matchResponse(t, fresh, session.user.id));
}

export async function DELETE(_req: Request, context: Ctx) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-11 連続スイープ 0941 #12: POST と同じ 30回/分のバケット (投票・取り消しの往復をまとめて制限)。
  if (isRateLimited(`tournament-vote:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const loaded = await loadMatch(params);
  if ("error" in loaded) return NextResponse.json({ error: loaded.error }, { status: loaded.status });
  const { t, m } = loaded;
  const settings = settingsOf(t as any);
  if (!settings.allowVoteChange) {
    return NextResponse.json({ error: "このトーナメントでは投票の取り消しはできません" }, { status: 400 });
  }
  if (m.status !== "open") {
    return NextResponse.json({ error: m.status === "decided" ? "この対戦は終了しました" : "まだ投票できません" }, { status: 400 });
  }
  const existing = await prisma.tournamentVote.findUnique({
    where: { userId_matchId: { userId: session.user.id, matchId: m.id } },
  });
  if (!existing) return NextResponse.json({ error: "投票していません" }, { status: 404 });
  await prisma.tournamentVote.delete({ where: { id: existing.id } });
  const shaped = await matchResponse(t, m, session.user.id);
  emitTournament(t.id, "tournament:vote", { matchId: m.id, votesA: shaped.votesA, votesB: shaped.votesB });
  return NextResponse.json(shaped);
}
