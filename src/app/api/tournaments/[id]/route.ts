// トーナメント詳細・編集・削除 (2026-12-07 A班)。
// GET   /api/tournaments/[id] (公開。読む前に締切を過ぎた対戦を進める)
// PATCH /api/tournaments/[id] (作成者のみ。全 status で編集可。ただし
//        lockedTournamentSettings のロック対象は現在値と異なる値だと 400)
// DELETE /api/tournaments/[id] (作成者のみ)
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getClientIp } from "@/lib/clientIp";
import { isRateLimited } from "@/lib/rateLimit";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import {
  applyHolidaySkipInTx,
  emitTournament,
  normalizeTournamentSettings,
  settleDueMatches,
  settingsOf,
  shapeTournamentDetail,
} from "@/lib/tournamentServer";
import { MAX_TOURNAMENT_ROUNDS, lockedTournamentSettings } from "@/lib/tournamentTypes";
import type { TournamentStatus } from "@/lib/tournamentTypes";

type Ctx = { params: Promise<{ id: string }> };

async function loadTournament(id: string) {
  return prisma.tournament.findUnique({
    where: { id },
    include: { creator: { select: { id: true, username: true, displayName: true, avatarUrl: true, isVerified: true } } },
  });
}

export async function GET(req: Request, context: Ctx) {
  const params = await context.params;
  // 2026-12-07 連続スイープ 1741 #2: 公開 GET に 30回/分 (ログイン中は
  // ユーザー単位、未ログインは IP 単位)。締切判定の書き込みは 60秒ごとの
  // 内部 cron (internal/tournament-deadlines) が主経路で、ここの
  // settleDueMatches はその補完として残す (即時反映のため)。
  const preSession = await getServerSession(authOptions);
  const rlKey = preSession?.user?.id
    ? `tournament-detail:${preSession.user.id}`
    : `tournament-detail-guest:${getClientIp(req.headers)}`;
  if (isRateLimited(rlKey, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const t = await loadTournament(params.id);
  if (!t) return NextResponse.json({ error: "トーナメントが見つかりません" }, { status: 404 });
  // 遅延判定: 締切を過ぎた対戦があればここで進める (定期処理の補完)。
  await settleDueMatches(t.id);
  const session = preSession;
  const detail: any = await shapeTournamentDetail(t as any, session?.user?.id ?? null);
  if (session?.user?.id) {
    const me = await prisma.user.findUnique({ where: { id: session.user.id }, select: { isVerified: true } });
    detail.canCreate = !!me?.isVerified;
  } else {
    detail.canCreate = false;
  }
  return NextResponse.json(detail);
}

export async function PATCH(req: Request, context: Ctx) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-10 連続スイープ 0941 #3: PATCH に 30回/分のレート制限を付ける
  // (lists/[id] と同じ。GET には既にあるが PATCH には無かった)。
  if (isRateLimited(`tournament-patch:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const t = await loadTournament(params.id);
  if (!t) return NextResponse.json({ error: "トーナメントが見つかりません" }, { status: 404 });
  if (t.creatorId !== session.user.id) return NextResponse.json({ error: "作成者のみ編集できます" }, { status: 403 });
  // 2026-12-14 設定の後変更: 全 status で編集可。変えられない項目は
  // lockedTournamentSettings で判定し、現在値と異なる値が来たら 400 にする
  // (同じ値ならフォーム全送信でも通す)。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const data: Record<string, unknown> = {};
  const errors: string[] = [];
  if (body.title !== undefined) {
    const title = typeof body.title === "string" ? body.title.trim() : "";
    if (!title) errors.push("タイトルを入力してください");
    else if (title.length > 100) errors.push("タイトルは100文字以内にしてください");
    else data.title = title;
  }
  if (body.description !== undefined) {
    const description = typeof body.description === "string" ? body.description.trim() : "";
    if (description.length > 1000) errors.push("説明は1000文字以内にしてください");
    else data.description = description || null;
  }
  // 2026-12-07 D班: 参加人数 (size) の変更は廃止。body.size が来ても無視する。
  // settings の再生成は既存 settings を下敷きにして行う。PATCH は部分更新の
  // ため、送られていない項目を既定値で上書きしない (voteStartAt だけの
  // PATCH でシード順・締切などが初期値に戻るのを防ぐ。逆に、voteStartAt を
  // 送らない settings PATCH でも既存の voteStartAt は残る)。
  // 2026-12-14: トリガーは全設定キー (トップレベル・settings 入れ子の両方)。
  // 以前は allowVoteChange 等の単独 PATCH がトリガーに無く効かなかった。
  const nestedSettings = body.settings && typeof body.settings === "object" ? body.settings : undefined;
  const SETTINGS_KEYS = [
    "seedMode",
    "seeding",
    "roundDeadlineMinutes",
    "voteStartAt",
    "allowVoteChange",
    "showLiveCounts",
    "winMode",
    "firstToVotes",
    "thirdPlace",
    "losersBracket",
    "skipHolidays",
  ] as const;
  const hasSettingsInput =
    body.settings !== undefined ||
    SETTINGS_KEYS.some((k) => body[k] !== undefined || nestedSettings?.[k] !== undefined);
  // running 中に締切が変わったラウンド (延長反映用)。ラウンド単位で比較する。
  const changedDeadlineRounds = new Map<number, number | null>();
  let holidaySkipJustEnabled = false;
  if (hasSettingsInput) {
    const current = settingsOf(t as any);
    // roundDeadlineMinutes の部分送信 (例: {2: 60}) で他ラウンドが既定値
    // 1440 に戻らないよう、既存値を下敷きにラウンド単位で重ねる
    // (入れ子がトップレベルより優先。normalize の pick と同じ優先順)。
    const flatDeadlines =
      body.roundDeadlineMinutes && typeof body.roundDeadlineMinutes === "object" ? body.roundDeadlineMinutes : {};
    const nestedDeadlines =
      nestedSettings?.roundDeadlineMinutes && typeof nestedSettings.roundDeadlineMinutes === "object"
        ? nestedSettings.roundDeadlineMinutes
        : {};
    const mergedDeadlines: Record<string, unknown> = {
      ...current.roundDeadlineMinutes,
      ...flatDeadlines,
      ...nestedDeadlines,
    };
    // voteStartAt: 既存値が過去で変更なし (フォーム全送信・未送信) の場合は
    // エラーにしないため、いったん allowPastVoteStartAt で正規化し、
    // 「現在値と異なる過去時刻」だけを後段で弾く。
    const { settings, errors: settingsErrors } = normalizeTournamentSettings(
      {
        ...current,
        ...body,
        roundDeadlineMinutes: mergedDeadlines,
        // normalize は入れ子を優先するため、入れ子側の締切もマージ済みに差し替える。
        ...(nestedSettings
          ? { settings: { ...nestedSettings, roundDeadlineMinutes: mergedDeadlines } }
          : {}),
      },
      { allowPastVoteStartAt: true },
    );
    errors.push(...settingsErrors);
    // 投票が始まっているか: running かつ (voteStartAt が過去/なし、または票あり)。
    let votingStarted = false;
    if (t.status === "running") {
      const startAt = current.voteStartAt ? Date.parse(current.voteStartAt) : null;
      if (startAt === null || startAt <= Date.now()) {
        votingStarted = true;
      } else {
        const voteCount = await prisma.tournamentVote.count({ where: { match: { tournamentId: t.id } } });
        votingStarted = voteCount > 0;
      }
    }
    const locked = lockedTournamentSettings(t.status as TournamentStatus, votingStarted);
    const FIELD_LABEL: Record<string, string> = {
      seedMode: "シード順",
      winMode: "勝敗の決め方",
      firstToVotes: "先に取る票数",
      thirdPlace: "3位決定戦",
      losersBracket: "敗者復活戦",
      voteStartAt: "投票開始時刻",
      allowVoteChange: "投票の変更",
    };
    for (const [field, reason] of Object.entries(locked)) {
      const next = (settings as unknown as Record<string, unknown>)[field];
      const prev = (current as unknown as Record<string, unknown>)[field];
      // 同じ値なら無視して通す (フォーム全送信対応)。
      if (next !== prev) errors.push(`${FIELD_LABEL[field] ?? field}: ${reason}`);
    }
    // voteStartAt を過去時刻へ「変更」するのは従来通り 400 (変更なしは通す)。
    // ロック中 (投票開始後) の変更は上のロック理由で足りるため重ねない。
    if (
      settings.voteStartAt !== current.voteStartAt &&
      settings.voteStartAt !== null &&
      Date.parse(settings.voteStartAt) < Date.now() &&
      !locked.voteStartAt
    ) {
      errors.push("投票開始時刻は今より後の時刻にしてください");
    }
    holidaySkipJustEnabled = !current.skipHolidays && settings.skipHolidays;
    for (let r = 1; r <= MAX_TOURNAMENT_ROUNDS; r++) {
      if (settings.roundDeadlineMinutes[r] !== current.roundDeadlineMinutes[r]) {
        changedDeadlineRounds.set(r, settings.roundDeadlineMinutes[r]);
      }
    }
    data.settings = settings as any;
  }
  if (errors.length > 0) return NextResponse.json({ error: errors.join(" / ") }, { status: 400 });
  if (Object.keys(data).length === 0) return NextResponse.json({ error: "変更内容がありません" }, { status: 400 });
  // 2026-12-14: running 中に roundDeadlineMinutes が変わったら、open 中の
  // 対戦の deadlineAt に延長方向だけ反映する (短縮はしない)。
  // 将来ラウンドは開くときに settings から読まれるため何もしない。
  // deadlineAt=null (締切なし) の対戦は無期限なので締切を付けない。
  const deadlineUpdates: { id: string; deadlineAt: Date }[] = [];
  if (t.status === "running" && changedDeadlineRounds.size > 0) {
    const now = Date.now();
    const openMatches = await prisma.tournamentMatch.findMany({
      where: { tournamentId: t.id, status: "open" },
      select: { id: true, kind: true, round: true, deadlineAt: true },
    });
    // 3位決定戦 (round=0) の締切は決勝ラウンドの設定で付く (decideMatchInTx)。
    let finalRound: number | null = null;
    if (openMatches.some((m) => m.kind === "third-place")) {
      const last = await prisma.tournamentMatch.findFirst({
        where: { tournamentId: t.id, kind: "main" },
        orderBy: { round: "desc" },
        select: { round: true },
      });
      finalRound = last?.round ?? null;
    }
    for (const m of openMatches) {
      const roundKey = m.kind === "third-place" ? finalRound : m.round;
      if (roundKey === null || !changedDeadlineRounds.has(roundKey)) continue;
      const newMins = changedDeadlineRounds.get(roundKey);
      if (newMins === null || newMins === undefined || newMins <= 0) continue;
      if (!m.deadlineAt) continue;
      const candidate = new Date(now + newMins * 60_000);
      if (candidate.getTime() > m.deadlineAt.getTime()) {
        deadlineUpdates.push({ id: m.id, deadlineAt: candidate });
      }
    }
  }
  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.tournament.update({
      where: { id: t.id },
      data: data as any,
      include: { creator: { select: { id: true, username: true, displayName: true, avatarUrl: true, isVerified: true } } },
    });
    for (const u of deadlineUpdates) {
      await tx.tournamentMatch.update({ where: { id: u.id }, data: { deadlineAt: u.deadlineAt } });
    }
    // 休日自動スキップを ON にしたら、進行中ラウンドの日程へ即反映する。
    if (holidaySkipJustEnabled && t.status === "running") {
      await applyHolidaySkipInTx(tx as any, t.id, new Date());
      const fresh = await tx.tournament.findUnique({
        where: { id: t.id },
        include: { creator: { select: { id: true, username: true, displayName: true, avatarUrl: true, isVerified: true } } },
      });
      return fresh ?? row;
    }
    return row;
  });
  emitTournament(t.id, "tournament:update", { reason: "settings" });
  const detail: any = await shapeTournamentDetail(updated as any, session.user.id);
  detail.canCreate = true;
  return NextResponse.json(detail);
}

export async function DELETE(_req: Request, context: Ctx) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-10 連続スイープ 0941 #3: DELETE に 10回/分のレート制限を付ける
  // (lists/[id] DELETE と同じ。GET には既にあるが DELETE には無かった)。
  if (isRateLimited(`tournament-delete:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const t = await prisma.tournament.findUnique({ where: { id: params.id }, select: { id: true, creatorId: true } });
  if (!t) return NextResponse.json({ error: "トーナメントが見つかりません" }, { status: 404 });
  if (t.creatorId !== session.user.id) return NextResponse.json({ error: "作成者のみ削除できます" }, { status: 403 });
  await prisma.tournament.delete({ where: { id: t.id } });
  return NextResponse.json({ ok: true });
}
