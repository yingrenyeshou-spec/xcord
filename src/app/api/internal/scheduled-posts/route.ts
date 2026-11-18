import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { secretsEqual } from "@/lib/internalAuth";
import { logger } from "@/lib/logger";
import { extractMentions } from "@/lib/mentions";
import { filterNotifiable } from "@/lib/notifyPrefs";
import { pushNotification, pushPost } from "@/lib/realtimeNotify";

// server.js の定期チェック（60秒ごと）から叩かれる内部 API。
// 予約時刻を過ぎた予約投稿を最大20件まで公開する。
// /api/internal/autopost と同じ構成（server.js から内部 API を叩く）。
export async function POST(req: Request) {
  const expected = process.env.INTERNAL_API_SECRET;
  const provided = req.headers.get("x-internal-secret");
  if (!secretsEqual(provided, expected)) {
    return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  }

  try {
    const due = await prisma.scheduledPost.findMany({
      where: { scheduledAt: { lte: new Date() } },
      orderBy: { scheduledAt: "asc" },
      take: 20,
    });

    const publishedIds: string[] = [];
    for (const sp of due) {
      try {
        // 2026-11-19 03:41 連続スイープ D1: 予約時の引用・センシティブ指定を公開時に引き継ぐ。
        // 予約後に引用元が削除されていたら引用なしで公開する (外部キーなしのため dangling を残さない)。
        let publishQuotePostId: string | null = sp.quotePostId || null;
        if (publishQuotePostId) {
          const quoted = await prisma.post.findUnique({ where: { id: publishQuotePostId }, select: { id: true } });
          if (!quoted) publishQuotePostId = null;
        }
        const result = await prisma.$transaction(async (tx) => {
          const post = await tx.post.create({
            data: {
              content: sp.content,
              imageUrl: sp.images[0] || null,
              images: sp.images,
              attachmentMeta: Array.isArray(sp.attachmentMeta)
                ? (sp.attachmentMeta as any[]).filter((m: any) => sp.images.includes(m.url))
                : null,
              authorId: sp.authorId,
              visibility: sp.visibility,
              replyPolicy: sp.replyPolicy,
              quotePostId: publishQuotePostId,
              quoteMode: publishQuotePostId ? "normal" : "none",
              isSensitive: sp.isSensitive,
            },
            include: {
              author: { select: { id: true, username: true, displayName: true, avatarUrl: true, isPrivate: true, isVerified: true, isAdmin: true } },
              _count: { select: { reposts: true, replies: true } },
              quotePost: { select: { id: true, content: true, images: true, imageUrl: true, createdAt: true, authorId: true, isAnnouncement: true, visibility: true, isSensitive: true, author: { select: { id: true, username: true, displayName: true, avatarUrl: true, isPrivate: true, isVerified: true, isAdmin: true } } } },
            },
          });

          // メンション：PostMention 行 + 通知（通常投稿と同じ扱い）。
          const mentionedUsernames = extractMentions(sp.content, { specialMentionsEnabled: true });
          if (mentionedUsernames.length > 0) {
            const mentionedUsers = await tx.user.findMany({
              where: { username: { in: mentionedUsernames }, id: { not: sp.authorId } },
              select: { id: true },
            });
            if (mentionedUsers.length > 0) {
              await tx.postMention.createMany({
                data: mentionedUsers.map((u) => ({ postId: post.id, userId: u.id })),
                skipDuplicates: true,
              });
              const targets = await filterNotifiable(mentionedUsers.map((u) => u.id), "mention");
              if (targets.length > 0) {
                await tx.notification.createMany({
                  data: targets.map((id) => ({ type: "mention", recipientId: id, actorId: sp.authorId, entityId: post.id })),
                });
                targets.forEach((id) =>
                  pushNotification({ recipientId: id, type: "mention", actorId: sp.authorId, entityId: post.id, preview: sp.content.slice(0, 140) })
                );
              }
            }
          }

          await tx.scheduledPost.delete({ where: { id: sp.id } });
          return post;
        });

        if (sp.visibility === "public") {
          pushPost({ ...result, poll: null, reactions: [], liked: false, reposted: false, bookmarked: false });
          // 11:41 #1: 予約投稿の公開時も、通常投稿と同じく投稿通知の購読者へ通知する。
          // 予約投稿は常にトップレベルなので、条件は公開範囲だけで十分。
          const subs = await prisma.postNotifySubscription.findMany({
            where: { targetId: sp.authorId },
            select: { subscriberId: true },
          });
          if (subs.length > 0) {
            await prisma.notification.createMany({
              data: subs.map((s) => ({
                type: "post",
                recipientId: s.subscriberId,
                actorId: sp.authorId,
                entityId: result.id,
                preview: sp.content ? sp.content.slice(0, 140) : null,
              })),
            });
            await Promise.all(
              subs.map((s) =>
                pushNotification({
                  recipientId: s.subscriberId,
                  type: "post",
                  actorId: sp.authorId,
                  entityId: result.id,
                  preview: sp.content ? sp.content.slice(0, 140) : null,
                })
              )
            );
          }
        }
        publishedIds.push(result.id);
      } catch (err) {
        logger.error("scheduled-post publish failed", { scheduledPostId: sp.id, message: err instanceof Error ? err.message : String(err) });
      }
    }

    return NextResponse.json({ published: publishedIds.length, ids: publishedIds });
  } catch (err) {
    logger.error("internal/scheduled-posts failed", { message: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ error: "予約投稿の公開に失敗しました" }, { status: 500 });
  }
}
