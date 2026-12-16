// 候補の編集・削除 (2026-12-14 設定の後変更)。
// PATCH  /api/tournaments/[id]/candidates/[cid] (作成者のみ。全 status で可
//        ＝開始後の誤字修正もできる。重複は 409)
// DELETE /api/tournaments/[id]/candidates/[cid] (作成者のみ。collecting /
//        ready のみ。running / finished は 400)
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import { canDeleteCandidate, validateCandidateInput } from "@/lib/tournamentTypes";
import type { TournamentStatus } from "@/lib/tournamentTypes";
import { emitTournament, shapeCandidate } from "@/lib/tournamentServer";
import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";

type Ctx = { params: Promise<{ id: string; cid: string }> };

/** 重複判定用の正規化 (candidates/route.ts と同じ: 全角→半角・連続空白→1つ・前後空白除去)。 */
function normalizeCandidateKeyPart(v: string): string {
  return v.normalize("NFKC").replace(/\s+/g, " ").trim();
}

async function loadOwnedCandidate(tournamentId: string, candidateId: string, userId: string, verb: string) {
  const t = await prisma.tournament.findUnique({
    where: { id: tournamentId },
    select: { id: true, status: true, creatorId: true },
  });
  if (!t) return { error: NextResponse.json({ error: "トーナメントが見つかりません" }, { status: 404 }) };
  if (t.creatorId !== userId) {
    return { error: NextResponse.json({ error: `作成者のみ${verb}できます` }, { status: 403 }) };
  }
  const candidate = await prisma.tournamentCandidate.findFirst({
    where: { id: candidateId, tournamentId: t.id },
  });
  if (!candidate) return { error: NextResponse.json({ error: "候補が見つかりません" }, { status: 404 }) };
  return { t, candidate };
}

export async function PATCH(req: Request, context: Ctx) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (isRateLimited(`tournament-candidate-edit:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const loaded = await loadOwnedCandidate(params.id, params.cid, session.user.id, "編集");
  if (loaded.error) return loaded.error;
  const { t, candidate } = loaded;
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const input = validateCandidateInput({
    name: body.name,
    className: body.className,
    grade: body.grade,
    note: body.note ?? body.memo,
    imageUrl: body.imageUrl,
  });
  if (!input.ok || !input.value) return NextResponse.json({ error: input.errors.join(" / ") }, { status: 400 });
  // 新規#3: 候補画像は公開判定のみ。既存値のままなら旧 URL でも
  // 名前等の編集は妨げない (描画側 CandidateList で表示は弾かれる)。
  if (
    input.value.imageUrl &&
    input.value.imageUrl !== candidate.imageUrl &&
    (input.value.imageUrl.length > 2048 || !isAllowedPostImageUrl(input.value.imageUrl, { requireImageExtension: true }))
  ) {
    return NextResponse.json({ error: "画像のURLが正しくありません" }, { status: 400 });
  }
  // 重複チェック: 正規化した name + className + grade が一致する
  // pending / approved の「自分以外」の候補があれば 409 (推薦時と同じ判定)。
  const normName = normalizeCandidateKeyPart(input.value.name);
  const normClass = normalizeCandidateKeyPart(input.value.className);
  const normGrade = normalizeCandidateKeyPart(input.value.grade);
  const existing = await prisma.tournamentCandidate.findMany({
    where: { tournamentId: t.id, status: { in: ["pending", "approved"] }, id: { not: candidate.id } },
    select: { name: true, className: true, grade: true },
  });
  const isDuplicate = existing.some(
    (c) =>
      normalizeCandidateKeyPart(c.name) === normName &&
      normalizeCandidateKeyPart(c.className) === normClass &&
      normalizeCandidateKeyPart(c.grade) === normGrade,
  );
  if (isDuplicate) return NextResponse.json({ error: "すでに推薦されています" }, { status: 409 });
  const updated = await prisma.tournamentCandidate.update({
    where: { id: candidate.id },
    data: {
      name: input.value.name,
      className: input.value.className,
      grade: input.value.grade,
      note: input.value.note ?? null,
      imageUrl: input.value.imageUrl ?? null,
    },
  });
  emitTournament(t.id, "tournament:update", { reason: "candidate" });
  const nominator = updated.nominatorId
    ? await prisma.user.findUnique({
        where: { id: updated.nominatorId },
        select: { id: true, username: true, displayName: true },
      })
    : null;
  return NextResponse.json(shapeCandidate(updated, nominator));
}

export async function DELETE(_req: Request, context: Ctx) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (isRateLimited(`tournament-candidate-edit:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const loaded = await loadOwnedCandidate(params.id, params.cid, session.user.id, "削除");
  if (loaded.error) return loaded.error;
  const { t, candidate } = loaded;
  if (!canDeleteCandidate(t.status as TournamentStatus)) {
    return NextResponse.json({ error: "開始後は候補を削除できません" }, { status: 400 });
  }
  await prisma.tournamentCandidate.delete({ where: { id: candidate.id } });
  // 承認済み数で ready / collecting を再判定する (承認・却下時と同じ)。
  const approvedCount = await prisma.tournamentCandidate.count({
    where: { tournamentId: t.id, status: "approved" },
  });
  const nextStatus = approvedCount >= 2 ? "ready" : "collecting";
  if (nextStatus !== t.status) {
    await prisma.tournament.update({ where: { id: t.id }, data: { status: nextStatus } });
  }
  emitTournament(t.id, "tournament:update", { reason: "candidate" });
  return NextResponse.json({ ok: true, status: nextStatus });
}
