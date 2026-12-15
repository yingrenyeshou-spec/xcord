// ラウンド日程の変更 (2026-12-15 日程スキップ)。
// POST /api/tournaments/[id]/schedule (作成者のみ)
// body: { kind?: "main"|"third-place", round: number,
//         shiftDays?: number }                      … 1日スキップ(+1)・前倒し(-1)
//       { kind?, round, opensAt: string|null,
//         deadlineAt: string|null }                … 日時を直接指定
// 投票中のラウンドでも票は消えない (deadlineAt と settings.roundSchedule
// だけを更新する)。開始を未来へずらすとその時刻まで投票は止まる。
// 休日自動スキップ ON のとき、ずらした先が土日・祝日なら平日へ寄せる。
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import { emitTournament, settingsOf, shapeTournamentDetail } from "@/lib/tournamentServer";
import {
  MAX_TOURNAMENT_ROUNDS,
  formatScheduleDateTime,
  roundLabelForTotalRounds,
  roundScheduleKey,
  shiftRoundWindow,
} from "@/lib/tournamentTypes";
import type { MatchKind } from "@/lib/tournamentTypes";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: Request, context: Ctx) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (isRateLimited(`tournament-schedule:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const t = await prisma.tournament.findUnique({
    where: { id: params.id },
    include: { creator: { select: { id: true, username: true, displayName: true, avatarUrl: true, isVerified: true } } },
  });
  if (!t) return NextResponse.json({ error: "トーナメントが見つかりません" }, { status: 404 });
  if (t.creatorId !== session.user.id) return NextResponse.json({ error: "作成者のみ日程を変更できます" }, { status: 403 });
  if (t.status === "finished") return NextResponse.json({ error: "終了したトーナメントの日程は変更できません" }, { status: 400 });

  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const kind: MatchKind = body.kind === "third-place" ? "third-place" : "main";
  const round = kind === "third-place" ? 0 : body.round;
  if (kind === "main" && (!Number.isInteger(round) || round < 1 || round > MAX_TOURNAMENT_ROUNDS)) {
    return NextResponse.json({ error: "ラウンドが正しくありません" }, { status: 400 });
  }

  const matches = await prisma.tournamentMatch.findMany({
    where: { tournamentId: t.id, kind, round },
    orderBy: { position: "asc" },
  });
  const allMatches = await prisma.tournamentMatch.findMany({
    where: { tournamentId: t.id, kind: "main" },
    select: { round: true },
  });
  const totalRounds = Math.max(round, ...allMatches.map((m) => m.round));
  if (matches.length > 0 && matches.every((m) => m.status === "decided" || m.status === "closed")) {
    return NextResponse.json({ error: "このラウンドはすでに終了しています" }, { status: 400 });
  }

  const settings = settingsOf(t as any);
  const key = roundScheduleKey(kind, round);
  const prev = settings.roundSchedule[key];
  const now = new Date();
  const durationMinutes =
    settings.roundDeadlineMinutes[kind === "third-place" ? totalRounds : round] ?? null;

  let opensAtMs: number;
  let deadlineAtMs: number | null;
  let shiftDays = 0;
  if (body.shiftDays !== undefined) {
    if (!Number.isInteger(body.shiftDays) || body.shiftDays === 0 || Math.abs(body.shiftDays) > 7) {
      return NextResponse.json({ error: "ずらす日数は-7〜7日（0以外）で指定してください" }, { status: 400 });
    }
    shiftDays = body.shiftDays;
    const currentDeadlineMs =
      Math.max(0, ...matches.map((m) => m.deadlineAt?.getTime() ?? 0)) ||
      (prev?.deadlineAt ? Date.parse(prev.deadlineAt) : null);
    const currentOpensMs = prev?.opensAt ? Date.parse(prev.opensAt) : null;
    const win = shiftRoundWindow({
      opensAtMs: currentOpensMs,
      deadlineAtMs: currentDeadlineMs,
      shiftDays,
      skipHolidays: settings.skipHolidays,
      nowMs: now.getTime(),
      durationMinutes,
    });
    opensAtMs = win.opensAtMs;
    deadlineAtMs = win.deadlineAtMs;
  } else if (body.opensAt !== undefined || body.deadlineAt !== undefined) {
    const parse = (v: unknown): number | null | undefined => {
      if (v === null || v === "") return null;
      if (typeof v !== "string") return undefined;
      const ms = Date.parse(v);
      return Number.isNaN(ms) ? undefined : ms;
    };
    const opens = parse(body.opensAt);
    const deadline = parse(body.deadlineAt);
    if (opens === undefined || deadline === undefined) {
      return NextResponse.json({ error: "日時の形式が正しくありません" }, { status: 400 });
    }
    opensAtMs = opens ?? now.getTime();
    deadlineAtMs =
      deadline ?? (durationMinutes && durationMinutes > 0 ? opensAtMs + durationMinutes * 60_000 : null);
  } else {
    return NextResponse.json({ error: "ずらす日数か日時を指定してください" }, { status: 400 });
  }

  if (deadlineAtMs !== null && deadlineAtMs <= opensAtMs) {
    return NextResponse.json({ error: "締切は投票開始より後にしてください" }, { status: 400 });
  }
  if (deadlineAtMs !== null && deadlineAtMs <= now.getTime()) {
    return NextResponse.json({ error: "締切が過去になってしまいます。前倒ししすぎです" }, { status: 400 });
  }

  const label = roundLabelForTotalRounds(totalRounds, round, kind);
  const opensAt = new Date(opensAtMs).toISOString();
  const deadlineAt = deadlineAtMs !== null ? new Date(deadlineAtMs).toISOString() : null;
  const noticeText =
    shiftDays > 0
      ? `${label}を${shiftDays}日スキップしました（${formatScheduleDateTime(opensAt)}から投票開始${deadlineAt ? `・${formatScheduleDateTime(deadlineAt)}締切` : ""}）`
      : shiftDays < 0
        ? `${label}を${-shiftDays}日前倒ししました（${formatScheduleDateTime(opensAt)}から投票開始${deadlineAt ? `・${formatScheduleDateTime(deadlineAt)}締切` : ""}）`
        : `${label}の日程を変更しました（${formatScheduleDateTime(opensAt)}から投票開始${deadlineAt ? `・${formatScheduleDateTime(deadlineAt)}締切` : ""}）`;

  settings.roundSchedule[key] = {
    opensAt,
    deadlineAt,
    shiftedDays: (prev?.shiftedDays ?? 0) + shiftDays,
    updatedAt: now.toISOString(),
  };
  settings.scheduleNotice = { text: noticeText, at: now.toISOString() };

  // 票には触らない。対戦の締切だけ新しい日程に合わせる。
  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.tournament.update({
      where: { id: t.id },
      data: { settings: settings as any },
      include: { creator: { select: { id: true, username: true, displayName: true, avatarUrl: true, isVerified: true } } },
    });
    for (const m of matches) {
      if (m.status === "decided" || m.status === "closed") continue;
      await tx.tournamentMatch.update({
        where: { id: m.id },
        data: { deadlineAt: deadlineAtMs !== null ? new Date(deadlineAtMs) : null },
      });
    }
    return row;
  });
  emitTournament(t.id, "tournament:update", { reason: "schedule", round, kind });
  const detail: any = await shapeTournamentDetail(updated as any, session.user.id);
  detail.canCreate = true;
  return NextResponse.json(detail);
}
