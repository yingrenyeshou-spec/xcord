import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { decryptMessages, notExpiredWhere } from "@/lib/dmPrivacy";

const userSelect = { id: true, username: true, displayName: true, avatarUrl: true } as const;

// 2026-12-11 連続スイープ 1341 #9: ピン留めされたグループメッセージの一覧
// (チャンネルの /api/channels/[id]/messages/pinned と同型)。
// メンバーであることだけ確認する (グループには非公開チャンネルのような
// 閲覧権限の階層が無いため)。本文は復号して返す。
// 期限切れ・ブロックした送信者のメッセージは一覧 GET と同じく出さない。
export async function GET(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const member = await prisma.groupMember.findUnique({
    where: { conversationId_userId: { conversationId: params.id, userId: session.user.id } },
  });
  if (!member) return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });

  const blocks = await prisma.block.findMany({ where: { blockerId: session.user.id }, select: { blockedId: true } });
  const blockedIds = blocks.map((b) => b.blockedId);
  const notBlockedSender = blockedIds.length > 0 ? { senderId: { notIn: blockedIds } } : {};

  const messages = await prisma.groupMessage.findMany({
    where: { conversationId: params.id, pinned: true, ...notBlockedSender, AND: [notExpiredWhere()] },
    orderBy: { createdAt: "desc" },
    include: {
      sender: { select: userSelect },
      replyTo: {
        where: notExpiredWhere(),
        select: {
          id: true,
          content: true,
          images: true,
          sender: { select: userSelect },
        },
      },
    },
  });
  return NextResponse.json(decryptMessages(messages));
}
