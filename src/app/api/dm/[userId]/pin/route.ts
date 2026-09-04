import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// DM欄でこの相手とのDMをピン留め/解除する
export async function POST(_: Request, context: { params: Promise<{ userId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const me = await prisma.user.findUnique({ where: { id: session.user.id }, select: { pinnedDmIds: true } });
  if (!me) return NextResponse.json({ error: "ユーザーが見つかりません" }, { status: 404 });

  const isPinned = me.pinnedDmIds.includes(params.userId);
  const pinnedDmIds = isPinned
    ? me.pinnedDmIds.filter((id) => id !== params.userId)
    : [...me.pinnedDmIds, params.userId];

  await prisma.user.update({ where: { id: session.user.id }, data: { pinnedDmIds } });

  return NextResponse.json({ pinned: !isPinned });
}
