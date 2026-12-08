import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { areFriends } from "@/lib/friends";

// あるユーザーが通話可能か(Friendship 有無)を返す
// DM音声/ビデオ通話、ボイスチャンネル参加の前にクライアント/サーバーが確認する
export async function GET(_: Request, context: { params: Promise<{ username: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  // 2026-12-07 連続スイープ 1541 #10: 兄弟と同じ 30回/分に制限する。
  if (isRateLimited(`friends-check:${me}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const target = await prisma.user.findUnique({ where: { username: params.username.toLowerCase() }, select: { id: true } });
  if (!target) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  const ok = await areFriends(me, target.id);
  return NextResponse.json({ friend: ok });
}
