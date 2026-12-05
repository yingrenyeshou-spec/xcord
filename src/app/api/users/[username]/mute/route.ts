import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

export async function POST(req: Request, context: { params: Promise<{ username: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-11-29 連続スイープ 1541 #23: 対象の解決（404・自己チェック）をレート制限より先に行う。
  // 従来は存在しないユーザー名への試行でも枠を消費していた。
  // 2026-11-26 日次 #15: 解除専用の意図を受け付ける。action が
  // "unmute" のときは解除だけを行い、既に解除済みなら何も作らない
  // （冪等）。指定がなければ従来どおりトグル動作（他画面の互換用）。
  let body: any = null;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const action = typeof body?.action === "string" ? body.action : null;
  const target = await prisma.user.findUnique({ where: { username: params.username.toLowerCase() } });
  if (!target) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (target.id === session.user.id) return NextResponse.json({ error: "自分は不可" }, { status: 400 });
  // 2026-11-23 設定班 0741 #19: ミュート／解除の連打にレート制限を付ける
  // (フォロー・ブロックと同じ 20回/10分)。
  if (isRateLimited(`mute:${session.user.id}`, 20, 10 * 60_000)) {
    return NextResponse.json({ error: "ミュートの回数が多すぎます。少し待ってください" }, { status: 429 });
  }

  const existing = await prisma.mute.findUnique({
    where: { muterId_mutedId: { muterId: session.user.id, mutedId: target.id } },
  });
  if (action === "unmute") {
    if (existing) {
      try {
        await prisma.mute.delete({ where: { id: existing.id } });
      } catch (e: any) {
        if (e?.code !== "P2025") throw e;
      }
    }
    return NextResponse.json({ muted: false });
  }
  if (existing) {
    // 並走した解除リクエストが先に消していた場合は現状 (解除済み) を返す。
    try {
      await prisma.mute.delete({ where: { id: existing.id } });
    } catch (e: any) {
      if (e?.code !== "P2025") throw e;
    }
    return NextResponse.json({ muted: false });
  }
  try {
    await prisma.mute.create({ data: { muterId: session.user.id, mutedId: target.id } });
  } catch (e: any) {
    // 並走したミュートリクエストが先に作っていた場合は現状 (ミュート中) を返す。
    if (e?.code === "P2002") return NextResponse.json({ muted: true });
    throw e;
  }
  return NextResponse.json({ muted: true });
}
