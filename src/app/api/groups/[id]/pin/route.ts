import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// DM欄でこのグループDMをピン留め/解除する
export async function POST(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const membership = await prisma.groupMember.findFirst({
    where: { conversationId: params.id, userId: session.user.id },
  });
  if (!membership) return NextResponse.json({ error: "このグループの参加者ではありません" }, { status: 403 });

  const me = await prisma.user.findUnique({ where: { id: session.user.id }, select: { pinnedGroupIds: true } });
  if (!me) return NextResponse.json({ error: "ユーザーが見つかりません" }, { status: 404 });

  const isPinned = me.pinnedGroupIds.includes(params.id);
  const pinnedGroupIds = isPinned
    ? me.pinnedGroupIds.filter((id) => id !== params.id)
    : [...me.pinnedGroupIds, params.id];

  await prisma.user.update({ where: { id: session.user.id }, data: { pinnedGroupIds } });

  return NextResponse.json({ pinned: !isPinned });
}
