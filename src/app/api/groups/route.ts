import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { decryptMessage, notExpiredWhere } from "@/lib/dmPrivacy";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { groupNameSchema } from "@/lib/validation";
import { isRateLimited } from "@/lib/rateLimit";
import { countGroupUnread } from "@/lib/unreadCounts";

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
  // P0-2 (2026-11-19 軽量化): 従来はグループごとに count を 1 回ずつ発行する
  // N+1 だった。/api/unread と同じ countGroupUnread（しきい値一覧を unnest
  // して JOIN する生 SQL 1 回）に集計化し、グループ数に依存しなくする。
  const unreadByGroup = await countGroupUnread(
    session.user.id,
    memberships.map((m) => ({ conversationId: m.conversationId, since: m.lastReadAt }))
  );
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
  // 2026-11-22 05:41 #8 (作成側): グループ作成はユーザー単位で 5回/時間に制限する。
  // 制限なしだと認証済みユーザーがグループを量産できる (兄弟エンドポイントは
  // 制限あり: メッセージ 10/10秒、リアクション 40/30秒)。
  // 招待側 (members/route.ts) は 07:41班が担当するためここでは触らない。
  if (isRateLimited(`group-create:${session.user.id}`, 5, 60 * 60 * 1000)) {
    return NextResponse.json({ error: "グループの作成が多すぎます。しばらく待ってください" }, { status: 429 });
  }

  let body;
  try {
    body = (await parseJsonBody(req)) as Record<string, any> | null;
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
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
  // 2026-11-22 05:41 #9: 作成時のメンバー数上限（自分含め100人まで）。
  // 招待側 (members/route.ts) の上限と同じ値。
  if (memberIds.length > 99) {
    return NextResponse.json({ error: "グループは100人までです" }, { status: 400 });
  }

  const allIds = Array.from(new Set([session.user.id, ...memberIds]));
  // 2026-11-22 1341 #12: 作成時も招待と同じ双方向ブロック確認を入れる。
  // 無いと招待経路では 403 になるブロック相手を、作成時に直接メンバーに入れられた。
  const blocks = await prisma.block.findMany({
    where: {
      OR: [
        { blockerId: session.user.id, blockedId: { in: memberIds } },
        { blockerId: { in: memberIds }, blockedId: session.user.id },
      ],
    },
    select: { id: true },
  });
  if (blocks.length > 0) {
    return NextResponse.json({ error: "ブロック関係のためグループを作成できません" }, { status: 403 });
  }
  // 2026-11-22 1341 #13: 存在しない memberId は nested create が FK 違反
  // (P2003) で 500 になるため、事前に存在確認して 404 を返す（招待側と同じ方式）。
  const existingUsers = await prisma.user.findMany({ where: { id: { in: memberIds } }, select: { id: true } });
  if (existingUsers.length !== memberIds.length) {
    return NextResponse.json({ error: "存在しないユーザーが含まれています" }, { status: 404 });
  }
  // 2026-11-23 2141 #9: メンバー集合が完全一致するグループが既にあれば、
  // 新規作成せず既存のものを返す。無いと同じ人たちで区別の付かない同一
  // グループが 2 つ並ぶ (Discord は既存のグループ DM を再利用する)。
  // 名前は一致条件に入れない (名前違いの再作成も既存グループを開く)。
  const myMemberships = await prisma.groupMember.findMany({
    where: { userId: session.user.id },
    select: { conversationId: true },
  });
  if (myMemberships.length > 0) {
    const memberRows = await prisma.groupMember.findMany({
      where: { conversationId: { in: myMemberships.map((m) => m.conversationId) } },
      select: { conversationId: true, userId: true },
    });
    const membersByConv = new Map<string, Set<string>>();
    for (const row of memberRows) {
      const set = membersByConv.get(row.conversationId) ?? new Set<string>();
      set.add(row.userId);
      membersByConv.set(row.conversationId, set);
    }
    const targetSet = new Set(allIds);
    const existingId = Array.from(membersByConv.entries()).find(
      ([, set]) => set.size === targetSet.size && Array.from(targetSet).every((id) => set.has(id))
    )?.[0];
    if (existingId) {
      const existingGroup = await prisma.groupConversation.findUnique({
        where: { id: existingId },
        include: { members: { include: { user: { select: userSelect } } } },
      });
      if (existingGroup) return NextResponse.json({ ...existingGroup, existing: true });
    }
  }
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
