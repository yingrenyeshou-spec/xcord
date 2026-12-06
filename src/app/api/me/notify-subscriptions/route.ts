import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";

// 自分が投稿通知を購読しているユーザーの一覧(設定画面での管理用)
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-06 連続スイープ 0741 #11: 他の読み取り系と同じユーザー単位
  // 30回/分のバケットを付ける。
  if (isRateLimited(`notify-subscriptions:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }

  // 2026-11-29 連続スイープ 1541 #27: take: 100 を付ける（購読上限 100 件と整合）。
  const subs = await prisma.postNotifySubscription.findMany({
    where: { subscriberId: session.user.id },
    orderBy: { createdAt: "desc" },
    take: 100,
    include: {
      target: {
        select: { id: true, username: true, displayName: true, avatarUrl: true, isVerified: true, isAdmin: true },
      },
    },
  });

  return NextResponse.json(subs.map((s) => s.target));
}
