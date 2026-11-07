import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { pushUnreadChanged } from "@/lib/realtimeNotify";

// POST /api/groups/[id]/read → グループDMを既読にする(開いたまま新着を受信した時にも呼ばれる)
export async function POST(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const res = await prisma.groupMember.updateMany({
    where: { conversationId: params.id, userId: session.user.id },
    data: { lastReadAt: new Date() },
  });
  if (res.count === 0) return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
  pushUnreadChanged([session.user.id], { kind: "group", conversationId: params.id });
  return NextResponse.json({ ok: true });
}
