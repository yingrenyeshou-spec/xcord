// トーナメント詳細・編集・削除 (2026-12-07 A班)。
// GET   /api/tournaments/[id] (公開。読む前に締切を過ぎた対戦を進める)
// PATCH /api/tournaments/[id] (作成者のみ。受付中のみ編集可)
// DELETE /api/tournaments/[id] (作成者のみ)
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getClientIp } from "@/lib/clientIp";
import { isRateLimited } from "@/lib/rateLimit";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import {
  normalizeTournamentSettings,
  settleDueMatches,
  settingsOf,
  shapeTournamentDetail,
} from "@/lib/tournamentServer";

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
  if (t.status !== "collecting" && t.status !== "ready") {
    return NextResponse.json({ error: "開催中・終了したトーナメントは編集できません" }, { status: 400 });
  }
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
  // 2026-12-07 F班: voteStartAt の変更も settings 再生成のトリガーにする
  // (トップレベル・settings 入れ子の両方)。
  // settings の再生成は既存 settings を下敷きにして行う。PATCH は部分更新の
  // ため、送られていない項目を既定値で上書きしない (voteStartAt だけの
  // PATCH でシード順・締切などが初期値に戻るのを防ぐ。逆に、voteStartAt を
  // 送らない settings PATCH でも既存の voteStartAt は残る)。
  const nestedSettings = body.settings && typeof body.settings === "object" ? body.settings : undefined;
  if (
    body.settings !== undefined ||
    body.seedMode !== undefined ||
    body.seeding !== undefined ||
    body.roundDeadlineMinutes !== undefined ||
    body.voteStartAt !== undefined ||
    nestedSettings?.voteStartAt !== undefined
  ) {
    const { settings, errors: settingsErrors } = normalizeTournamentSettings({ ...settingsOf(t as any), ...body });
    errors.push(...settingsErrors);
    data.settings = settings as any;
  }
  if (errors.length > 0) return NextResponse.json({ error: errors.join(" / ") }, { status: 400 });
  if (Object.keys(data).length === 0) return NextResponse.json({ error: "変更内容がありません" }, { status: 400 });
  const updated = await prisma.tournament.update({ where: { id: t.id }, data: data as any, include: { creator: { select: { id: true, username: true, displayName: true, avatarUrl: true, isVerified: true } } } });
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
