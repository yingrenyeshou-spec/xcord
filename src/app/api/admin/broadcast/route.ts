import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { pushNotification } from "@/lib/realtimeNotify";
import { requireAdminSession } from "@/lib/requireAdmin";

export async function POST(req: Request) {
  // C5: JWT クレームではなく DB の isAdmin を再確認する
  const session = await requireAdminSession();
  if (!session?.user?.id) return NextResponse.json({ error: "権限なし" }, { status: 403 });

  const body = await req.json().catch(() => ({}));
  const content = String(body.content || "").trim().slice(0, 500);
  if (!content) return NextResponse.json({ error: "内容が空です" }, { status: 400 });

  const post = await prisma.post.create({
    data: {
      authorId: session.user.id,
      content,
      isAnnouncement: true,
    },
    include: {
      author: {
        select: {
          id: true,
          username: true,
          displayName: true,
          avatarUrl: true,
          isPrivate: true,
          isVerified: true,
          isAdmin: true,
        },
      },
      _count: { select: { reposts: true, replies: true } },
    },
  });

  // 2026-11-21 B2 (daily #1): 管理者とブロック関係にあるユーザーには送らない
  // (両方向。管理者をブロックした相手に全体通知が届くのはブロックの無効化)。
  // 2026-11-21 最終レビュー (notifyAnnouncement): 全体通知を OFF にしている
  // ユーザーにも送らない。pushNotification は設定を自前で見ないため、ここで
  // 配信対象から除外する (Notification 行の createMany とソケット配信の両方)。
  const blocks = await prisma.block.findMany({
    where: { OR: [{ blockerId: session.user.id }, { blockedId: session.user.id }] },
    select: { blockerId: true, blockedId: true },
  });
  const blockedUserIds = new Set(blocks.map((b) => (b.blockerId === session.user.id ? b.blockedId : b.blockerId)));
  const allRecipients = await prisma.user.findMany({
    where: { id: { not: session.user.id }, NOT: { notifyAnnouncement: false } },
    select: { id: true },
  });
  const recipients = allRecipients.filter((u) => !blockedUserIds.has(u.id));

  if (recipients.length > 0) {
    await prisma.notification.createMany({
      data: recipients.map((u) => ({
        type: "announcement",
        recipientId: u.id,
        actorId: session.user.id,
        entityId: post.id,
      })),
    });
    // 全ユーザー分を一括プッシュ。actor は post.author から使い回し、
    // 受信者ごとにDBへ問い合わせが発生しないようにしている(大量配信を想定)
    await Promise.all(
      recipients.map((u) =>
        pushNotification({
          recipientId: u.id,
          type: "announcement",
          actorId: session.user.id,
          entityId: post.id,
          preview: content,
          actor: {
            id: post.author.id,
            username: post.author.username,
            displayName: post.author.displayName,
            avatarUrl: post.author.avatarUrl,
          },
        })
      )
    );
  }

  return NextResponse.json({ ...post, reactions: [], liked: false, reposted: false });
}
