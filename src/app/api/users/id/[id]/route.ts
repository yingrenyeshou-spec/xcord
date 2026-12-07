import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";

export async function GET(_: Request, context: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-07 blitz C1 (2341 #13): 兄弟ルートと同じユーザー単位
  // 30回/分のバケットを付ける (投稿・DM から取れる ID で誰でも叩ける軽量 GET)。
  if (isRateLimited(`user-by-id:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const { id } = await context.params;
  const user = await prisma.user.findUnique({ where: { id }, select: { id: true, username: true, displayName: true, avatarUrl: true, bio: true, isVerified: true } });
  if (!user) return NextResponse.json({ error: "ユーザーが見つかりません" }, { status: 404 });
  return NextResponse.json(user);
}
