import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { decryptMessages, notExpiredWhere } from "@/lib/dmPrivacy";
import { isRateLimited } from "@/lib/rateLimit";
import { getBidirectionalBlockedIds } from "@/lib/blockPairLock";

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
  // 2026-12-12 連続スイープ 0541 グループ #12: 兄弟 GET (グループ一覧・
  // 履歴・検索) と同じくユーザー単位 30回/分。従来は無制限だった。
  if (isRateLimited(`group-pinned-list:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }

  const member = await prisma.groupMember.findUnique({
    where: { conversationId_userId: { conversationId: params.id, userId: session.user.id } },
  });
  if (!member) return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });

  // 2026-12-14 連続スイープ 2141 #3: 履歴・一覧と同じく双方向除外
  // (従来は自分がブロックした送信者だけ除外していた)。
  const blockedIds = await getBidirectionalBlockedIds(prisma, session.user.id);
  const notBlockedSender = blockedIds.length > 0 ? { senderId: { notIn: blockedIds } } : {};

  const messages = await prisma.groupMessage.findMany({
    where: { conversationId: params.id, pinned: true, ...notBlockedSender, AND: [notExpiredWhere()] },
    orderBy: { createdAt: "desc" },
    include: {
      sender: { select: userSelect },
      // 2026-12-14 連続スイープ 1341 #5: 引用元もブロック除外
      // (履歴 GET の replyInclude と同じ)。expiresAt も返す。
      replyTo: {
        where: {
          AND: [
            notExpiredWhere(),
            ...(blockedIds.length > 0 ? [{ senderId: { notIn: blockedIds } }] : []),
          ],
        },
        select: {
          id: true,
          content: true,
          images: true,
          expiresAt: true,
          senderId: true,
          sender: { select: userSelect },
        },
      },
    },
  });
  // 引用が除外された行には墓石を付ける (履歴 GET と同じ表示)。
  const view = decryptMessages(messages).map((m: any) =>
    m.replyToId && !m.replyTo ? { ...m, replyTo: { id: m.replyToId, deleted: true } } : m
  );
  return NextResponse.json(view);
}
