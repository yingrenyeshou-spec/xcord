import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { parseJsonBody } from "@/lib/safeJson";

// メンバー招待は既定で全員可能。onlyAdminsInvite が有効な場合はオーナー/管理人のみ。
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const [me, conversation] = await Promise.all([
    prisma.groupMember.findUnique({
      where: { conversationId_userId: { conversationId: params.id, userId: session.user.id } },
    }),
    prisma.groupConversation.findUnique({
      where: { id: params.id },
      select: { creatorId: true, onlyAdminsInvite: true },
    }),
  ]);
  if (!me || !conversation) return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });

  const isOwner = conversation.creatorId === session.user.id;
  const isAdmin = isOwner || me.isAdmin;
  if (conversation.onlyAdminsInvite && !isAdmin) {
    return NextResponse.json({ error: "このグループではメンバーの招待は管理人のみ行えます" }, { status: 403 });
  }

  const body = (await parseJsonBody(req)) as Record<string, any> | null;
  if (!body || typeof body !== "object") return NextResponse.json({ error: "JSONが不正です" }, { status: 400 });
  const userId = String(body.userId || "");
  if (!userId) return NextResponse.json({ error: "userIdが必要です" }, { status: 400 });
  // ブロック関係がある相手は招待できない (DM送信・リアクションと同じ双方向確認)。
  const block = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: session.user.id, blockedId: userId },
        { blockerId: userId, blockedId: session.user.id },
      ],
    },
    select: { id: true },
  });
  if (block) return NextResponse.json({ error: "ブロック関係のため招待できません" }, { status: 403 });

  // 存在しない userId の招待は upsert が FK 違反 (P2003) で 500 になるため、
  // 事前に存在確認して 404 を返す。
  const targetUser = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
  if (!targetUser) return NextResponse.json({ error: "ユーザーが見つかりません" }, { status: 404 });

  await prisma.groupMember.upsert({
    where: { conversationId_userId: { conversationId: params.id, userId } },
    update: {},
    create: { conversationId: params.id, userId },
  });
  return NextResponse.json({ ok: true });
}
