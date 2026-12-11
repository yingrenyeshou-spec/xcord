// ブラケット生成 (2026-12-07 A班。2026-12-07 D班で固定人数を撤廃)。
// POST /api/tournaments/[id]/start (作成者のみ)
// body: { manualOrder?: string[] } (seedMode=manual のときの候補 id の順番)
// 承認済みが2人以上なら開始可 (奇数でも可。不戦勝で吸収する)。
// 敗者復活 (losersBracket) は未対応のため 400。
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import { createBracketInTx, emitTournament, settingsOf } from "@/lib/tournamentServer";
import { isRateLimited } from "@/lib/rateLimit";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: Request, context: Ctx) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-11 連続スイープ 0141 #4: トーナメントの開始は 30回/分まで (兄弟ルートと同じ)
  if (isRateLimited(`tournament-start:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const t = await prisma.tournament.findUnique({ where: { id: params.id } });
  if (!t) return NextResponse.json({ error: "トーナメントが見つかりません" }, { status: 404 });
  if (t.creatorId !== session.user.id) return NextResponse.json({ error: "作成者のみ開始できます" }, { status: 403 });
  if (t.status !== "collecting" && t.status !== "ready") {
    return NextResponse.json({ error: "このトーナメントはすでに開始しています" }, { status: 400 });
  }
  const settings = settingsOf(t as any);
  if (settings.losersBracket) {
    return NextResponse.json({ error: "敗者復活トーナメントはまだ対応していません" }, { status: 400 });
  }
  let body: any = {};
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const manualOrder = (Array.isArray(body.manualOrder) ? body.manualOrder : Array.isArray(body.seedOrder) ? body.seedOrder : undefined)?.filter((x: unknown) => typeof x === "string");
  const approved = await prisma.tournamentCandidate.findMany({
    where: { tournamentId: t.id, status: "approved" },
    orderBy: { createdAt: "asc" },
  });
  if (approved.length < 2) {
    return NextResponse.json({ error: `承認済みの候補が足りません（${approved.length}人。2人以上必要です）` }, { status: 400 });
  }
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    await createBracketInTx(tx, t as any, approved as any, manualOrder, now);
  });
  emitTournament(t.id, "tournament:update", { reason: "start" });
  return NextResponse.json({ ok: true, status: "running" });
}
