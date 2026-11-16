import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { decryptMessage, notExpiredWhere } from "@/lib/dmPrivacy";
import { parseJsonBody } from "@/lib/safeJson";
import { groupNameSchema } from "@/lib/validation";

const userSelect = { id: true, username: true, displayName: true, avatarUrl: true } as const;

// 自分が参加しているグループDMの一覧
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const [memberships, me] = await Promise.all([
    prisma.groupMember.findMany({
      where: { userId: session.user.id },
      include: {
        conversation: {
          include: {
            members: { include: { user: { select: userSelect } } },
            // 消えるメッセージ: 期限切れのものは最新メッセージとして表示しない
            messages: { where: notExpiredWhere(), orderBy: { createdAt: "desc" }, take: 1, include: { sender: { select: userSelect } } },
          },
        },
      },
    }),
    prisma.user.findUnique({ where: { id: session.user.id }, select: { pinnedGroupIds: true } }),
  ]);
  const pinnedGroupIds = me?.pinnedGroupIds || [];

  // グループごとの未読数(自分の発言は除く)。DM一覧の赤バッジ用。
  // 期限切れのメッセージは未読に数えない。
  const unreadCounts = await Promise.all(
    memberships.map((m) =>
      prisma.groupMessage.count({
        where: { conversationId: m.conversationId, createdAt: { gt: m.lastReadAt }, senderId: { not: session.user.id }, AND: [notExpiredWhere()] },
      })
    )
  );
  const unreadByGroup = new Map(memberships.map((m, i) => [m.conversationId, unreadCounts[i]]));
  const notifyByGroup = new Map(memberships.map((m) => [m.conversationId, m.notifyLevel]));

  const groups = memberships
    .map((m) => ({
      ...m.conversation,
      // 最新メッセージの本文は復号して返す (暗号文をクライアントに返さない)
      messages: m.conversation.messages.map((msg: any) => decryptMessage(msg)),
      isPinned: pinnedGroupIds.includes(m.conversation.id),
      unreadCount: unreadByGroup.get(m.conversation.id) || 0,
      notifyLevel: notifyByGroup.get(m.conversation.id) || "all",
    }))
    .sort((a, b) => {
      const at = a.messages[0]?.createdAt ?? a.createdAt;
      const bt = b.messages[0]?.createdAt ?? b.createdAt;
      return new Date(bt).getTime() - new Date(at).getTime();
    });

  return NextResponse.json(groups);
}

// グループDMを作成(自分 + 指定したユーザーたちで開始)
export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const body = (await parseJsonBody(req)) as Record<string, any> | null;
  if (!body || typeof body !== "object") return NextResponse.json({ error: "JSONが不正です" }, { status: 400 });
  const nameRaw = typeof body.name === "string" ? body.name.slice(0, 50).trim() : "";
  if (nameRaw && !groupNameSchema.safeParse(nameRaw).success) {
    return NextResponse.json({ error: "グループ名に制御文字は使用できません" }, { status: 400 });
  }
  const name = nameRaw || null;
  const memberIds: string[] = Array.isArray(body.memberIds)
    ? Array.from(new Set(body.memberIds as string[])).filter((id): id is string => typeof id === "string" && id.length > 0)
    : [];
  if (memberIds.length < 2) {
    return NextResponse.json({ error: "グループDMには自分以外に2人以上必要です" }, { status: 400 });
  }

  const allIds = Array.from(new Set([session.user.id, ...memberIds]));
  const group = await prisma.groupConversation.create({
    data: {
      name,
      creatorId: session.user.id,
      members: { create: allIds.map((userId) => ({ userId, isAdmin: userId === session.user.id })) },
    },
    include: { members: { include: { user: { select: userSelect } } } },
  });
  return NextResponse.json(group);
}
