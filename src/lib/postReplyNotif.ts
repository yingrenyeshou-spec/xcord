// 返信通知グループ (PostReplyNotifState) の削除時減算ヘルパー。
// 通常の投稿削除 (posts/[id]/route.ts DELETE) と通報対応の削除
// (admin/reports/[id]/resolve/route.ts) で共有する。
import { prisma } from "./prisma";
import { invalidateNotificationCountCache } from "./notificationCountCache";

// 2026-12-12 連続スイープ 2341 #27: 返信が削除されたとき、親投稿の
// 返信グループ件数を「その返信が未読集計に含まれていた場合だけ」
// 1 減らす。
//
// PostReplyNotifState.count は既読化で 0 に戻り、その後の返信で
// increment されるため、集計対象は「直近 count 件の生存返信」
// (親投稿者自身の返信は increment されないので除く)。削除された
// 返信より新しい生存返信が count 件以上あれば、その返信は既読
// リセット前の分であり、減算すると別の未読分まで消えてしまう
// (従来は無条件減算し、0 以下でグループ行ごと削除していた)。
// ブロック／ミュート／通知 OFF で increment されなかった返信は
// 判別できないため新しい側に数える。その場合は減算を見送り
// 件数が 1 多く残る方向に倒れる (未読が消えるより安全側)。
// 前提: 呼び出し時点で削除対象の返信はソフト削除済み
// (deletedAt 付き) であること。
export async function decrementPostReplyNotifOnReplyDelete(params: {
  parentPostId: string;
  parentAuthorId: string;
  deletedReplyId: string;
  deletedReplyAuthorId: string;
  deletedReplyCreatedAt: Date;
}): Promise<void> {
  const { parentPostId, parentAuthorId, deletedReplyId, deletedReplyAuthorId, deletedReplyCreatedAt } = params;
  // 親投稿者自身の返信は集計に入っていないため何もしない。
  if (deletedReplyAuthorId === parentAuthorId) return;
  try {
    const state = await prisma.postReplyNotifState.findUnique({
      where: { userId_postId: { userId: parentAuthorId, postId: parentPostId } },
      select: { count: true },
    });
    // 集計が無い／0 件 (既読済み) なら減算も行削除もしない
    // (既読グループの履歴行を残す)。
    if (!state || state.count <= 0) return;
    const newerCount = await prisma.post.count({
      where: {
        parentId: parentPostId,
        deletedAt: null,
        id: { not: deletedReplyId },
        authorId: { not: parentAuthorId },
        OR: [
          { createdAt: { gt: deletedReplyCreatedAt } },
          { createdAt: deletedReplyCreatedAt, id: { gt: deletedReplyId } },
        ],
      },
    });
    const countedInUnread = newerCount < state.count;
    if (countedInUnread) {
      await prisma.postReplyNotifState.updateMany({
        where: { userId: parentAuthorId, postId: parentPostId, count: { gt: 0 } },
        data: { count: { decrement: 1 } },
      });
      // 2026-12-13 日次 #21: 返信グループ件数はベル件数に合算される
      // ため、減算したら親投稿者のベル件数キャッシュも破棄する
      // (最大約60秒残っていた)。
      invalidateNotificationCountCache(parentAuthorId);
    }
    // 2026-12-12 連続スイープ 0741 #4: 最新の残存返信から lastActor を
    // 取り直す。削除した人の名前・アバターがグループ行に残り続けない
    // ようにする (減算の有無に関わらず行う)。残存返信が無ければ
    // null 化する (count<=0 の行は減算した場合のみ直後に消える)。
    const latest = await prisma.post.findFirst({
      where: { parentId: parentPostId, deletedAt: null, authorId: { not: parentAuthorId } },
      orderBy: { createdAt: "desc" },
      select: { authorId: true, author: { select: { displayName: true } } },
    });
    await prisma.postReplyNotifState.updateMany({
      where: { userId: parentAuthorId, postId: parentPostId, count: { gt: 0 } },
      data: latest
        ? { lastActorId: latest.authorId, lastActorName: latest.author.displayName }
        : { lastActorId: null, lastActorName: null },
    });
    // 減算して 0 になった場合だけグループ行を消す。既読リセット前の
    // 返信削除では、別の未読分を持つ行を消さない。
    if (countedInUnread) {
      await prisma.postReplyNotifState.deleteMany({
        where: { userId: parentAuthorId, postId: parentPostId, count: { lte: 0 } },
      });
    }
  } catch (err) {
    // 通知集計の掃除失敗で投稿削除自体を失敗させない。
    console.error("[decrementPostReplyNotifOnReplyDelete] failed", err);
  }
}
