// 候補の推薦・一覧 (2026-12-07 A班)。
// POST /api/tournaments/[id]/candidates (ログインなしのゲスト推薦可。collecting / ready の間は受付)
//   - ログイン中: 従来どおり nominatorId を入れ、作成者なら自動承認。20回/分。
//   - ゲスト: nominatorId null・status "pending" (承認待ち)。IP 単位 10回/10分。
//   - ready (承認済み2人以上) でも開始までは受付を続ける (2026-12-07 H班)。
//     running / finished のみ「受付は終了しました」で 400。
// GET  /api/tournaments/[id]/candidates?class=&grade=&status= (公開)
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getClientIp } from "@/lib/clientIp";
import { isRateLimited } from "@/lib/rateLimit";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import { validateCandidateInput } from "@/lib/tournamentTypes";
import { shapeCandidate } from "@/lib/tournamentServer";
import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";

type Ctx = { params: Promise<{ id: string }> };

/** 重複判定用の正規化: 全角→半角・連続空白→1つ・前後空白除去 (「１組」/「1組」等を同一視)。 */
function normalizeCandidateKeyPart(v: string): string {
  return v.normalize("NFKC").replace(/\s+/g, " ").trim();
}

export async function GET(req: Request, context: Ctx) {
  const params = await context.params;
  // 2026-12-07 連続スイープ 1741 #1: 公開 GET の全件取得に 30回/分と take:200。
  // ログイン中はユーザー単位、未ログインは IP 単位。
  const session = await getServerSession(authOptions);
  const rlKey = session?.user?.id
    ? `tournament-candidates:${session.user.id}`
    : `tournament-candidates-guest:${getClientIp(req.headers)}`;
  if (isRateLimited(rlKey, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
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
  const candidates = await prisma.tournamentCandidate.findMany({ where, orderBy: { createdAt: "asc" }, take: 200 });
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
  // ゲスト推薦可: セッションが無くても 401 にしない。userId は null のまま進む。
  const session = await getServerSession(authOptions);
  const userId = session?.user?.id ?? null;
  const t = await prisma.tournament.findUnique({ where: { id: params.id }, select: { id: true, status: true, creatorId: true } });
  if (!t) return NextResponse.json({ error: "トーナメントが見つかりません" }, { status: 404 });
  if (t.status !== "collecting" && t.status !== "ready") return NextResponse.json({ error: "候補の受付は終了しました" }, { status: 400 });
  if (userId) {
    // ログイン中は従来どおりユーザー単位 20回/分。
    if (isRateLimited(`tournament-nominate:${userId}`, 20, 60_000)) {
      return NextResponse.json({ error: "推薦回数が多すぎます。少し待ってください" }, { status: 429 });
    }
  } else {
    // ゲストは IP 単位 10回/10分。getClientIp は TRUSTED_PROXY_HOPS に従い
    // 右側の信頼できる値を取る (偽装された左側の X-Forwarded-For は無視)。
    const ip = getClientIp(req.headers);
    if (isRateLimited(`tournament-nominate-guest:${ip}`, 10, 10 * 60_000)) {
      return NextResponse.json({ error: "推薦回数が多すぎます。少し待ってください" }, { status: 429 });
    }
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
  // 2026-12-15 連続スイープ 0941 B班 新規#3: 候補画像は公開判定
  // (自アカウント ImageKit + Giphy、dm//logs/ 除外) のみ。従来は
  // validateCandidateInput が任意 http(s)・相対パス・長さ無制限を許し、
  // ゲスト推薦でも外部 URL を保存・公開 GET・export できた。
  if (input.value.imageUrl && (input.value.imageUrl.length > 2048 || !isAllowedPostImageUrl(input.value.imageUrl, { requireImageExtension: true }))) {
    return NextResponse.json({ error: "画像のURLが正しくありません" }, { status: 400 });
  }
  // 同一人物の重複推薦を防ぐ: 正規化した name + className + grade が一致し
  // status が pending / approved の候補が既にあれば 409。rejected は再推薦可。
  const normName = normalizeCandidateKeyPart(input.value.name);
  const normClass = normalizeCandidateKeyPart(input.value.className);
  const normGrade = normalizeCandidateKeyPart(input.value.grade);
  const existing = await prisma.tournamentCandidate.findMany({
    where: { tournamentId: t.id, status: { in: ["pending", "approved"] } },
    select: { name: true, className: true, grade: true },
  });
  const isDuplicate = existing.some(
    (c) =>
      normalizeCandidateKeyPart(c.name) === normName &&
      normalizeCandidateKeyPart(c.className) === normClass &&
      normalizeCandidateKeyPart(c.grade) === normGrade,
  );
  if (isDuplicate) return NextResponse.json({ error: "すでに推薦されています" }, { status: 409 });
  // 作成者の直接追加は自動で承認済みにする（推薦は承認待ち）。
  // ゲストは nominatorId null・status "pending"。
  const isCreatorAdd = userId !== null && userId === t.creatorId;
  const created = await prisma.tournamentCandidate.create({
    data: {
      tournamentId: t.id,
      name: input.value.name,
      className: input.value.className,
      grade: input.value.grade,
      note: input.value.note ?? null,
      imageUrl: input.value.imageUrl ?? null,
      status: isCreatorAdd ? "approved" : "pending",
      nominatorId: userId,
    },
  });
  if (isCreatorAdd) {
    // 2026-12-07 D班 (固定人数撤廃): 承認済みが2人以上で ready にする。
    // (A班のゲスト対応: IP制限・重複409・作成者自動承認はそのまま)
    const approvedCount = await prisma.tournamentCandidate.count({ where: { tournamentId: t.id, status: "approved" } });
    if (approvedCount >= 2 && t.status === "collecting") {
      await prisma.tournament.update({ where: { id: t.id }, data: { status: "ready" } });
    }
  }
  return NextResponse.json(shapeCandidate(created), { status: 201 });
}
