// 「本日のアップデートのお知らせ」の自動投稿ロジック。
// 管理画面(/admin)で貯めた SiteUpdateNote(事実ベースの箇条書きメモ)のうち未投稿分をまとめ、
// AI(@Xcord)自身の言葉で1つの告知投稿にして公開する。
//
// 呼び出し元は server.js の日次スケジューラ(JST 24:00)から
// /api/internal/daily-digest 経由、または管理画面からの手動実行(将来的に追加する場合)を想定。
// server.js はカスタムサーバーで Next.js の外側にある素の Node プロセスのため、
// AI呼び出し(src/lib/ai.ts 等)を直接importできない。そのためAPI Route側でこの関数を呼ぶ形にしている。

import { prisma } from "./prisma";
import { getAiUser } from "./aiBot";
import { generateAnnouncementText } from "./aiAnnouncement";
import { pushAiPost, pushNotification } from "./realtimeNotify";
import { filterNotifiable, getNotifyExcludedRecipientIds } from "./notifyPrefs";
import { logger } from "./logger";

export interface PublishResult {
  posted: boolean;
  noteCount: number;
  postId?: string;
}

export async function publishPendingSiteUpdates(): Promise<PublishResult> {
  const pending = await prisma.siteUpdateNote.findMany({
    where: { postedAt: null },
    orderBy: { createdAt: "asc" },
    take: 30,
  });
  if (pending.length === 0) return { posted: false, noteCount: 0 };

  const aiUser = await getAiUser();

  const content = await generateAnnouncementText(pending.map((n) => n.content));
  if (!content) return { posted: false, noteCount: pending.length };

  const post = await prisma.post.create({
    data: { authorId: aiUser.id, content, isAnnouncement: true },
    include: {
      author: {
        select: { id: true, username: true, displayName: true, avatarUrl: true, isPrivate: true, isVerified: true, isAdmin: true },
      },
      _count: { select: { reposts: true, replies: true } },
    },
  });

  await prisma.siteUpdateNote.updateMany({
    where: { id: { in: pending.map((n) => n.id) } },
    data: { postedAt: new Date(), postId: post.id },
  });

  pushAiPost({ ...post, reactions: [], liked: false, reposted: false, bookmarked: false });

  // AI アカウントをブロックしたユーザーにはお知らせ通知を送らない
  // (ブロックの「見せない」が通知経路で無効化されるのを防ぐ)。
  const blockedBy = await prisma.block.findMany({
    where: { blockedId: aiUser.id },
    select: { blockerId: true },
  });
  const blockedIds = new Set(blockedBy.map((b) => b.blockerId));

  const recipients = (
    await prisma.user.findMany({
      where: { id: { not: aiUser.id } },
      select: { id: true },
    })
  ).filter((u) => !blockedIds.has(u.id));

  // 2026-11-22 2341 #8: 全体通知を OFF にしているユーザーにはダイジェスト
  // 通知を送らない。管理者全体通知 (broadcast) は既に同じ除外をしており、
  // 従来はダイジェストだけトグルを無視していた。投稿自体は公開される
  // (タイムラインで読める) が、DB 行＋バナー＋OS通知は送らない。
  const notifiableIds = await filterNotifiable(
    recipients.map((u) => u.id),
    "announcement"
  );
  const notifiableSet = new Set(notifiableIds);
  // 2026-11-22 0741 #19: AI アカウントをミュートしたユーザーにも
  // ダイジェスト通知が届いていた。ブロックと同様にミュートも除外する。
  const mutedExcluded = await getNotifyExcludedRecipientIds(
    aiUser.id,
    recipients.map((u) => u.id)
  );
  const finalRecipients = recipients.filter((u) => notifiableSet.has(u.id) && !mutedExcluded.has(u.id));

  if (finalRecipients.length > 0) {
    await prisma.notification.createMany({
      data: finalRecipients.map((u) => ({
        type: "announcement",
        recipientId: u.id,
        actorId: aiUser.id,
        entityId: post.id,
        // 2026-12-07 blitz 2341 #7: 全体通知行にプレビューが無く、通知一覧に
        // 本文が出なかった。pushNotification 側と同じ preview を保存する。
        preview: content.slice(0, 140),
      })),
    });

    const actor = {
      id: aiUser.id,
      username: aiUser.username,
      displayName: aiUser.displayName,
      avatarUrl: aiUser.avatarUrl,
      isVerified: aiUser.isVerified,
      isAdmin: aiUser.isAdmin,
    };
    await Promise.all(
      finalRecipients.map((u) =>
        pushNotification({
          recipientId: u.id,
          type: "announcement",
          actorId: aiUser.id,
          actor,
          entityId: post.id,
          preview: content.slice(0, 140),
        })
      )
    );
  }

  logger.info("siteUpdates: daily digest posted", { postId: post.id, noteCount: pending.length });
  return { posted: true, noteCount: pending.length, postId: post.id };
}
