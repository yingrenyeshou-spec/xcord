import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hasServerPermission, canViewChannel, canSendInChannel } from "@/lib/permissions";

// スレッド（B-49）。スレッドは Channel 行そのもの（threadOfId 付き）で、
// メッセージ基盤は通常チャンネルと共通。
async function getParent(serverId: string, channelId: string, userId: string) {
  const server = await prisma.server.findUnique({ where: { id: serverId } });
  if (!server) return { error: "見つかりません", status: 404 } as const;
  const channel = await prisma.channel.findUnique({
    where: { id: channelId },
    include: { allowedRoles: true, allowedMembers: true },
  });
  if (!channel || channel.serverId !== serverId) return { error: "見つかりません", status: 404 } as const;
  if (channel.threadOfId) return { error: "スレッドの中にスレッドは作れません" , status: 400 } as const;
  if (channel.type !== "text" && channel.type !== "forum") {
    return { error: "テキストチャンネルにのみ作成できます", status: 400 } as const;
  }
  const isOwner = server.ownerId === userId;
  const member = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId, serverId } },
    include: { roles: { include: { role: true } } },
  });
  if (!member) return { error: "このサーバーのメンバーではありません", status: 403 } as const;
  const myRoles = member.roles.map((r) => r.role);
  if (!canViewChannel(channel, { isOwner, roles: myRoles, serverMemberId: member.id })) {
    return { error: "権限がありません", status: 403 } as const;
  }
  return { server, channel, member, myRoles, isOwner } as const;
}

const rootMessageSelect = {
  id: true,
  content: true,
  createdAt: true,
  user: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
} as const;

export async function GET(_: Request, context: { params: Promise<{ id: string; channelId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const parent = await getParent(params.id, params.channelId, session.user.id);
  if ("error" in parent) return NextResponse.json({ error: parent.error }, { status: parent.status });
  const threads = await prisma.channel.findMany({
    where: { serverId: params.id, threadOfId: params.channelId },
    orderBy: [{ archivedAt: "asc" }, { createdAt: "desc" }],
    include: {
      rootMessage: { select: rootMessageSelect },
      _count: { select: { messages: true } },
      messages: { orderBy: { createdAt: "desc" }, take: 1, select: { createdAt: true } },
    },
  });
  return NextResponse.json(threads.map((t) => ({
    id: t.id,
    name: t.name,
    createdAt: t.createdAt,
    archivedAt: t.archivedAt,
    createdById: t.createdById,
    rootMessage: t.rootMessage,
    messageCount: t._count.messages,
    lastMessageAt: t.messages[0]?.createdAt || null,
  })));
}

export async function POST(req: Request, context: { params: Promise<{ id: string; channelId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const parent = await getParent(params.id, params.channelId, session.user.id);
  if ("error" in parent) return NextResponse.json({ error: parent.error }, { status: parent.status });
  const body = await req.json().catch(() => ({}));
  // B-51: フォーラムチャンネルではタイトル＋本文で新規投稿（スレッド）を作る。
  if (parent.channel.type === "forum") {
    // B-52: フォーラムへの投稿もメッセージ送信と同じ上書きに従う。
    if (!canSendInChannel(parent.channel, { isOwner: parent.isOwner, roles: parent.myRoles, serverMemberId: parent.member.id })) {
      return NextResponse.json({ error: "このチャンネルでは投稿できません" }, { status: 403 });
    }
    const title = String(body.title || "").trim().slice(0, 100);
    const postBody = String(body.body || "").trim().slice(0, 2000);
    if (!title) return NextResponse.json({ error: "タイトルを入力してください" }, { status: 400 });
    if (!postBody) return NextResponse.json({ error: "本文を入力してください" }, { status: 400 });
    const thread = await prisma.channel.create({
      data: {
        serverId: params.id,
        name: title,
        type: "text",
        categoryId: null,
        position: 0,
        threadOfId: params.channelId,
        createdById: session.user.id,
      },
    });
    const firstMessage = await prisma.channelMessage.create({
      data: { channelId: thread.id, userId: session.user.id, content: postBody },
      select: rootMessageSelect,
    });
    await prisma.channel.update({ where: { id: thread.id }, data: { rootMessageId: firstMessage.id } });
    return NextResponse.json({
      id: thread.id,
      name: thread.name,
      createdAt: thread.createdAt,
      archivedAt: null,
      createdById: thread.createdById,
      rootMessage: firstMessage,
      messageCount: 1,
      lastMessageAt: thread.createdAt,
    }, { status: 201 });
  }
  const messageId = String(body.messageId || "");
  const message = await prisma.channelMessage.findUnique({
    where: { id: messageId },
    select: { id: true, channelId: true, content: true, isSystem: true },
  });
  if (!message || message.channelId !== params.channelId) {
    return NextResponse.json({ error: "メッセージが見つかりません" }, { status: 404 });
  }
  if (message.isSystem) {
    return NextResponse.json({ error: "システムメッセージからは作成できません" }, { status: 400 });
  }
  const name = String(body.name || "").trim().slice(0, 100) ||
    (message.content.trim().slice(0, 40) || "スレッド");
  const thread = await prisma.channel.create({
    data: {
      serverId: params.id,
      name,
      type: "text",
      categoryId: null,
      position: 0,
      threadOfId: params.channelId,
      rootMessageId: message.id,
      createdById: session.user.id,
    },
  });
  // スレッド内と親チャンネルに作成の記録を残す（Discord と同じ）。
  await prisma.channelMessage.createMany({
    data: [
      { channelId: thread.id, userId: session.user.id, content: "スレッドを作成しました", isSystem: true },
      { channelId: params.channelId, userId: session.user.id, content: `スレッド「${name}」を作成しました`, isSystem: true },
    ],
  });
  const rootMessage = await prisma.channelMessage.findUnique({ where: { id: message.id }, select: rootMessageSelect });
  return NextResponse.json({
    id: thread.id,
    name: thread.name,
    createdAt: thread.createdAt,
    archivedAt: null,
    createdById: thread.createdById,
    rootMessage,
    messageCount: 1,
    lastMessageAt: thread.createdAt,
  }, { status: 201 });
}
