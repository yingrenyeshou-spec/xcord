import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdminSession } from "@/lib/requireAdmin";
import { isRateLimited } from "@/lib/rateLimit";

// GET /api/admin/reports → 対応中の通報一覧（管理者のみ）。対象の概要も付ける。
export async function GET(req: Request) {
  // C5: JWT クレームではなく DB の isAdmin を再確認する (降格したら即座に権限を失う)。
  const session = await requireAdminSession();
  if (!session) return NextResponse.json({ error: "管理者のみ利用できます" }, { status: 403 });

  // 2026-12-10 日次 #13: 兄弟の /api/support GET と同じく 30回/分にする。
  if (isRateLimited(`admin-reports:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }

  const { searchParams } = new URL(req.url);
  const status = searchParams.get("status") || "open";
  const where = status === "all" ? {} : { status };
  const cursor = searchParams.get("cursor") || undefined;

  // 2026-12-10 日次 #13: take なしの全件取得をやめ、更新ノートと同じ
  // カーソル式ページングにする (管理画面の「もっと見る」で辿る)。
  let reports;
  try {
    reports = await prisma.report.findMany({
      where,
      orderBy: { createdAt: "asc" },
      take: 50,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      include: { reporter: { select: { id: true, username: true, displayName: true, avatarUrl: true } } },
    });
  } catch (e: any) {
    if (e?.code === "P2025") return NextResponse.json({ error: "指定されたカーソルが見つかりません" }, { status: 400 });
    throw e;
  }
  const nextCursor = reports.length === 50 ? reports[reports.length - 1].id : null;
  const total = await prisma.report.count({ where });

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
    nextCursor,
    total,
  });
}
