import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { pushUnreadChanged } from "@/lib/realtimeNotify";
import { notExpiredWhere } from "@/lib/dmPrivacy";

// POST /api/dm/[userId]/read → その相手とのDM(と不在着信)を既読にする。
// DM画面を開いたまま新着を受信した場合も、これを呼んで未読が残らないようにする。
export async function POST(_: Request, context: { params: Promise<{ userId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  // 承認前の会話は受信者に内容を見せないため、既読化もしない。
  // (見ていないのに既読にすると、送信者側に嘘の「既読」が表示されてしまう)
  const incomingPending = await prisma.dMRequest.findFirst({
    where: { fromUserId: params.userId, toUserId: me, status: "pending" },
    select: { id: true },
  });
  if (incomingPending) return NextResponse.json({ ok: true });
  await Promise.all([
    // 期限切れのメッセージは既読化しない (表示されないため)
    prisma.directMessage.updateMany({ where: { senderId: params.userId, receiverId: me, read: false, AND: [notExpiredWhere()] }, data: { read: true } }),
    prisma.dMCallLog.updateMany({ where: { fromId: params.userId, toId: me, calleeSeenAt: null }, data: { calleeSeenAt: new Date() } }),
  ]);
  pushUnreadChanged([me], { kind: "dm", partnerId: params.userId });
  return NextResponse.json({ ok: true });
}
