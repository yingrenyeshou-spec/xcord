import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { pushGroupMemberRemoved, pushGroupUpdated, pushNotification } from "@/lib/realtimeNotify";

// グループの管理人まわりの権限:
// - オーナー(GroupConversation.creatorId) は常に全権限を持つ。isAdmin フラグとは別枠で扱い、
//   誰にも降格・キックされない。
// - isAdmin=true の副管理人は、一般メンバーのキックはできるが、他の管理人やオーナーはキックできない。
// - 管理人の任命/解任(isAdmin の切り替え)はオーナーのみ行える。
async function loadContext(conversationId: string, requesterId: string, targetUserId: string) {
  const conversation = await prisma.groupConversation.findUnique({
    where: { id: conversationId },
    select: { id: true, creatorId: true, name: true },
  });
  if (!conversation) return { conversation: null, requester: null, target: null };

  const [requester, target] = await Promise.all([
    prisma.groupMember.findUnique({ where: { conversationId_userId: { conversationId, userId: requesterId } } }),
    prisma.groupMember.findUnique({ where: { conversationId_userId: { conversationId, userId: targetUserId } } }),
  ]);
  return { conversation, requester, target };
}

// 管理人の任命 / 解任(オーナーのみ)
export async function PATCH(req: Request, context: { params: Promise<{ id: string; userId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const { conversation, target } = await loadContext(params.id, session.user.id, params.userId);
  if (!conversation) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (!target) return NextResponse.json({ error: "このユーザーはグループのメンバーではありません" }, { status: 404 });

  if (conversation.creatorId !== session.user.id) {
    return NextResponse.json({ error: "管理人の任命・解任はオーナーのみ行えます" }, { status: 403 });
  }
  if (params.userId === conversation.creatorId) {
    return NextResponse.json({ error: "オーナーの権限は変更できません" }, { status: 400 });
  }

  const body = await req.json().catch(() => ({}));
  if (typeof body.isAdmin !== "boolean") {
    return NextResponse.json({ error: "isAdminが必要です" }, { status: 400 });
  }

  const updated = await prisma.groupMember.update({
    where: { conversationId_userId: { conversationId: params.id, userId: params.userId } },
    data: { isAdmin: body.isAdmin },
  });
  // 2026-11-21 21:41 #6: 管理人の任命／解任をグループ部屋の全員へ即時反映し、
  // 対象者へ通知を送る (任命／解任で文言・type を分ける)。
  // 招待経路 (members/route.ts) と同じく pushNotification はソケット配信のみで、
  // 失敗しても任命自体は成功しているためレスポンスは待たない。
  pushGroupUpdated(params.id);
  // 2026-11-22 2341 #11: 任命／解任も DB の通知行に残す (招待と同じ理由)。
  prisma.notification.create({
    data: {
      type: body.isAdmin ? "group_admin_promoted" : "group_admin_demoted",
      recipientId: params.userId,
      actorId: session.user.id,
      entityId: params.id,
      contextLabel: conversation.name || "グループ",
      preview: body.isAdmin ? "管理人に任命されました" : "管理人を解任されました",
    },
  }).catch(() => {});
  pushNotification({
    recipientId: params.userId,
    type: body.isAdmin ? "group_admin_promoted" : "group_admin_demoted",
    actorId: session.user.id,
    entityId: params.id,
    contextLabel: conversation.name || "グループ",
    preview: body.isAdmin ? "管理人に任命されました" : "管理人を解任されました",
  }).catch(() => {});
  return NextResponse.json(updated);
}

// メンバーをグループから削除(キック)
export async function DELETE(_: Request, context: { params: Promise<{ id: string; userId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (session.user.id === params.userId) {
    return NextResponse.json({ error: "自分自身をキックすることはできません(退出機能を使ってください)" }, { status: 400 });
  }

  const { conversation, requester, target } = await loadContext(params.id, session.user.id, params.userId);
  if (!conversation) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (!requester) return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
  if (!target) return NextResponse.json({ error: "対象のユーザーはメンバーではありません" }, { status: 404 });

  const requesterIsOwner = conversation.creatorId === session.user.id;
  const requesterIsAdmin = requesterIsOwner || requester.isAdmin;
  if (!requesterIsAdmin) {
    return NextResponse.json({ error: "メンバーのキックには管理人権限が必要です" }, { status: 403 });
  }
  if (params.userId === conversation.creatorId) {
    return NextResponse.json({ error: "オーナーをキックすることはできません" }, { status: 403 });
  }
  // 副管理人同士はキック不可。オーナーだけが管理人をキックできる。
  if (target.isAdmin && !requesterIsOwner) {
    return NextResponse.json({ error: "他の管理人をキックできるのはオーナーのみです" }, { status: 403 });
  }

  await prisma.groupMember.delete({
    where: { conversationId_userId: { conversationId: params.id, userId: params.userId } },
  });
  // キックされたメンバーのソケットを group 部屋から外す。外さないと
  // 開いたままの画面へ新着メッセージが復号済みで送られ続ける。
  // (内部で失敗してもキック自体は成功しているため、レスポンスは待たない)
  pushGroupMemberRemoved(params.id, params.userId);
  return NextResponse.json({ ok: true });
}
