import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// GET /api/admin/reports → 対応中の通報一覧（管理者のみ）。対象の概要も付ける。
export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id || !session.user.isAdmin) return NextResponse.json({ error: "管理者のみ利用できます" }, { status: 403 });

  const { searchParams } = new URL(req.url);
  const status = searchParams.get("status") || "open";
  const where = status === "all" ? {} : { status };

  const reports = await prisma.report.findMany({
    where,
    orderBy: { createdAt: "asc" },
    include: { reporter: { select: { id: true, username: true, displayName: true, avatarUrl: true } } },
  });

  // 対象の概要をまとめて取得する。
  const postIds = reports.filter((r) => r.targetType === "post").map((r) => r.targetId);
  const userIds = reports.filter((r) => r.targetType === "user").map((r) => r.targetId);
  const messageIds = reports.filter((r) => r.targetType === "channel_message").map((r) => r.targetId);
  const [posts, users, messages] = await Promise.all([
    postIds.length ? prisma.post.findMany({ where: { id: { in: postIds } }, select: { id: true, content: true, author: { select: { username: true, displayName: true } } } }) : [],
    userIds.length ? prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, username: true, displayName: true } }) : [],
    messageIds.length ? prisma.channelMessage.findMany({ where: { id: { in: messageIds } }, select: { id: true, content: true, user: { select: { username: true, displayName: true } }, channel: { select: { name: true, server: { select: { name: true } } } } } }) : [],
  ]);
  const postById = new Map<string, { label: string; snippet: string }>(posts.map((p) => [p.id, { label: `@${p.author.username} の投稿`, snippet: p.content.slice(0, 120) }] as [string, { label: string; snippet: string }]));
  const userById = new Map<string, { label: string; snippet: string }>(users.map((u) => [u.id, { label: `@${u.username}`, snippet: u.displayName || "" }] as [string, { label: string; snippet: string }]));
  const messageById = new Map<string, { label: string; snippet: string }>(messages.map((m) => [m.id, { label: `${m.channel.server.name} #${m.channel.name} のメッセージ`, snippet: m.content.slice(0, 120) }] as [string, { label: string; snippet: string }]));

  return NextResponse.json({
    reports: reports.map((r) => ({
      id: r.id,
      targetType: r.targetType,
      targetId: r.targetId,
      reason: r.reason,
      details: r.details,
      status: r.status,
      createdAt: r.createdAt,
      reporter: r.reporter,
      target: r.targetType === "post" ? postById.get(r.targetId) || null : r.targetType === "user" ? userById.get(r.targetId) || null : messageById.get(r.targetId) || null,
    })),
  });
}
