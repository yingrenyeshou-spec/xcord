import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// 自分が投稿通知を購読しているユーザーの一覧(設定画面での管理用)
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const subs = await prisma.postNotifySubscription.findMany({
    where: { subscriberId: session.user.id },
    orderBy: { createdAt: "desc" },
    include: {
      target: {
        select: { id: true, username: true, displayName: true, avatarUrl: true, isVerified: true, isAdmin: true },
      },
    },
  });

  return NextResponse.json(subs.map((s) => s.target));
}
