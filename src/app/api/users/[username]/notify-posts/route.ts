import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// 「このユーザーが投稿したら通知してほしい」という購読のON/OFFを切り替える
export async function POST(_: Request, context: { params: Promise<{ username: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const target = await prisma.user.findUnique({ where: { username: params.username.toLowerCase() } });
  if (!target) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (target.id === session.user.id) return NextResponse.json({ error: "自分は不可" }, { status: 400 });

  const existing = await prisma.postNotifySubscription.findUnique({
    where: { subscriberId_targetId: { subscriberId: session.user.id, targetId: target.id } },
  });

  if (existing) {
    await prisma.postNotifySubscription.delete({ where: { id: existing.id } });
    return NextResponse.json({ subscribed: false });
  }

  await prisma.postNotifySubscription.create({
    data: { subscriberId: session.user.id, targetId: target.id },
  });
  return NextResponse.json({ subscribed: true });
}
