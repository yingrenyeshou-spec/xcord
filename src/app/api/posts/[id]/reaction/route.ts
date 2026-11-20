import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { shouldNotify } from "@/lib/notifyPrefs";
import { pushNotification } from "@/lib/realtimeNotify";
import { isRateLimited } from "@/lib/rateLimit";
import { canInteractWithPost } from "@/lib/postAccess";
import { hasActiveTimeout } from "@/lib/timeout";
import { isValidReactionEmoji } from "@/lib/validation";

// 2026-11-20 11:41 #10: いいね/リポスト件数のライブ更新。
// realtimeNotify.ts は本ラウンドの編集対象外のため、pushNotification と
// 同じ配信経路（global._io → timeline ルーム）へ直接 emit する。
// 別班がホーム／詳細ページ側で `post:counts`（{ postId, likes, reposts }）
// を購読する。共通化は realtimeNotify.ts へ pushPostCounts として移すのが筋。
function pushPostCounts(postId: string, likes: number, reposts: number) {
  try {
    const io = (global as any)._io;
    if (!io) return;
    io.to("timeline").emit("post:counts", { postId, likes, reposts });
  } catch (err) {
    console.error("[pushPostCounts] failed", err);
  }
}

// 件数は既存の _count と同じ数え方：いいねは ❤️ の PostReaction 行数、
// リポストは Repost 行数。
async function getPostCounts(postId: string) {
  const [likes, reposts] = await Promise.all([
    prisma.postReaction.count({ where: { postId, emoji: "\u2764\ufe0f" } }),
    prisma.repost.count({ where: { postId } }),
  ]);
  return { likes, reposts };
}


export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (isRateLimited(`post-reaction:${session.user.id}`, 50, 30_000)) {
    return NextResponse.json({ error: "リアクションが多すぎます。少し待ってください" }, { status: 429 });
  }
  const body = await req.json().catch(() => ({}));
  const emoji = String(body.emoji || "").trim().slice(0, 16);
  if (!emoji) return NextResponse.json({ error: "emoji必須" }, { status: 400 });
  // 17:41 11-15 #3: 任意の16文字テキストはリアクションにできない。絵文字1文字か :name: 形式だけ。
  if (!isValidReactionEmoji(emoji)) return NextResponse.json({ error: "絵文字が不正です" }, { status: 400 });

  const userId = session.user.id;
  const postId = params.id;
  const post = await prisma.post.findUnique({
    where: { id: postId },
    include: { author: { select: { isPrivate: true } } },
  });
  if (!post) return NextResponse.json({ error: "投稿が見つかりません" }, { status: 404 });
  const existing = await prisma.postReaction.findUnique({ where: { userId_postId_emoji: { userId, postId, emoji } } });

  let reacted: boolean;
  if (existing) {
    // 解除は自分の既存データを消すだけで情報を漏らさないため、ゲートなしで許可する
    await prisma.postReaction.delete({ where: { id: existing.id } });
    reacted = false;
    // リアクションを取り消したら、それによって届いていた通知(いいね/リアクション)も消す
    await prisma.notification.deleteMany({
      where: {
        type: emoji === "❤️" ? "like" : "reaction",
        recipientId: post.authorId,
        actorId: userId,
        entityId: postId,
      },
    });
  } else {
    // F3: タイムアウト中はリアクションできない (解除は自分の既存データの
    // 削除なのでゲートなしで許可する。上記の if (existing) 分岐を参照)。
    if (await hasActiveTimeout(userId)) {
      return NextResponse.json({ error: "タイムアウト中はリアクションできません" }, { status: 403 });
    }
    // P0-2: 作成前に可視性（鍵アカ/visibility/ブロック/ミュート）を確認する。
    // 従来は存在確認だけで、見られない投稿にリアクションでき、通知の
    // preview で内容が漏れていた。
    const allowed = await canInteractWithPost({
      meId: userId,
      isAdmin: !!session.user.isAdmin,
      authorId: post.authorId,
      visibility: post.visibility,
      authorPrivate: post.author?.isPrivate,
    });
    if (!allowed) return NextResponse.json({ error: "この投稿は表示できません" }, { status: 403 });
    try {
      await prisma.postReaction.create({ data: { userId, postId, emoji } });
    } catch (e: any) {
      // 19:41 #3: 並行 POST で片方が先に作った場合 (P2002) は、
      // 既にリアクション済みとして現状を返す (500 にしない)。
      // 先に成功した側が通知を作っているため、こちらは通知を作らない。
      if (e?.code === "P2002") return NextResponse.json({ emoji, reacted: true, userId });
      throw e;
    }
    reacted = true;
    const notifType = emoji === "❤️" ? "like" : "reaction";
    if (post.authorId !== userId && (await shouldNotify(post.authorId, notifType))) {
      // 2026-11-20 11:41 #18: 同じ actor・投稿・type の未読通知が既にある
      // 場合は新規作成もプッシュも抑制する（連打スパム防止。DB 行の重複は
      // 解除時の deleteMany で消えるが、ライブで届いたプッシュは残るため）。
      // 解除で未読行が消えるので、解除→再度のいいねは正規に再通知される。
      const existingNotif = await prisma.notification.findFirst({
        where: { type: notifType, recipientId: post.authorId, actorId: userId, entityId: postId, read: false },
        select: { id: true },
      });
      if (!existingNotif) {
        await prisma.notification.create({
          data: {
            type: notifType,
            recipientId: post.authorId,
            actorId: userId,
            entityId: postId,
            preview: post.content ? post.content.slice(0, 140) : null,
          },
        });
        await pushNotification({
          recipientId: post.authorId,
          type: notifType,
          actorId: userId,
          entityId: postId,
          preview: post.content ? post.content.slice(0, 140) : null,
        });
      }
    }
  }
  // 2026-11-20 11:41 #10: いいね／解除の両方で最新の件数を配信する。
  const counts = await getPostCounts(postId);
  pushPostCounts(postId, counts.likes, counts.reposts);
  return NextResponse.json({ emoji, reacted, userId });
}
