// インポート (2026-12-07 A班。C班の tournamentImportUrl() と同じ URL)。
// POST /api/tournaments/import (認証マーク持ち限定。エクスポート JSON から新規作成)
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import { isRateLimited } from "@/lib/rateLimit";
import { importTournamentFromExport } from "@/lib/tournamentImport";

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = await prisma.user.findUnique({ where: { id: session.user.id }, select: { isVerified: true } });
  if (!me?.isVerified) return NextResponse.json({ error: "トーナメントを作成できるのは認証マークを持っているアカウントのみです" }, { status: 403 });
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
  if (!body || (typeof body === "object" && Object.keys(body).length === 0)) {
    return NextResponse.json({ error: "インポートする JSON がありません" }, { status: 400 });
  }
  const result = await importTournamentFromExport(body, session.user.id);
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: 400 });
  return NextResponse.json({ ok: true, id: result.tournament.id, tournamentId: result.tournament.id }, { status: 201 });
}
