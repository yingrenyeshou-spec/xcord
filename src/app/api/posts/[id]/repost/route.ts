import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { shouldNotify, getNotifyExcludedRecipientIds } from "@/lib/notifyPrefs";
import { pushNotification, pushPost, pushPostCounts, pushPostRepostRemoved, pushPostToUsers } from "@/lib/realtimeNotify";
import { canInteractWithPost } from "@/lib/postAccess";
import { isRateLimited } from "@/lib/rateLimit";
import { hasActiveTimeout } from "@/lib/timeout";
import { requireAdminSession } from "@/lib/requireAdmin";
import { shapePoll } from "@/lib/pollTypes";

// 2026-11-20 11:41 #10: いいね/リポスト件数のライブ更新。
// pushPostCounts は realtimeNotify.ts に集約 (2026-11-20 バックエンド小修正)。
// 別班がホーム／詳細ページ側で `post:counts`（{ postId, likes, reposts }）を購読する。

// 件数は既存の _count と同じ数え方：いいねは ❤️ の PostReaction 行数、
// リポストは Repost 行数。
async function getPostCounts(postId: string) {
  const [likes, reposts] = await Promise.all([
    prisma.postReaction.count({ where: { postId, emoji: "\u2764\ufe0f" } }),
    prisma.repost.count({ where: { postId } }),
  ]);
  return { likes, reposts };
}

const authorSelect = {
  id: true,
  username: true,
  displayName: true,
  avatarUrl: true,
  isPrivate: true,
  isVerified: true,
  isAdmin: true,
} as const;

export async function POST(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const userId = session.user.id;
  const postId = params.id;
  // 19:41 #3: リポスト連打のレート制限 (リアクションと同じ 50回/30秒)。
  if (isRateLimited(`post-repost:${userId}`, 50, 30_000)) {
    return NextResponse.json({ error: "リポストが多すぎます。少し待ってください" }, { status: 429 });
  }
  const existing = await prisma.repost.findUnique({ where: { userId_postId: { userId, postId } } });
  if (existing) {
    // 解除は自分の既存データを消すだけで情報を漏らさないため、ゲートなしで許可する
    await prisma.repost.delete({ where: { id: existing.id } });
    // 2026-11-17 19:41 連続スイープ #2: 解除を他人のタイムラインへ即時反映する。
    // 作成時は post:new (repostedBy 付き) で配信しているため、解除は
    // repostId で該当行だけ外すイベントを送る。
    await pushPostRepostRemoved(existing.id);
    // リポストを取り消したら、それによって届いていた通知も消す
    const post = await prisma.post.findUnique({ where: { id: postId }, select: { authorId: true } });
    if (post) {
      await prisma.notification.deleteMany({
        where: { type: "repost", recipientId: post.authorId, actorId: userId, entityId: postId },
      });
    }
    // 2026-11-20 11:41 #10: リポスト解除でも最新の件数を配信する。
    const removedCounts = await getPostCounts(postId);
    pushPostCounts(postId, removedCounts.likes, removedCounts.reposts);
    return NextResponse.json({ reposted: false });
  }

  // 2026-11-20 19:41 #6: タイムアウト中はリポストできない (解除は自分の既存データの
  // 削除なのでゲートなしで許可する。上記の if (existing) 分岐を参照)。
  if (await hasActiveTimeout(userId)) {
    return NextResponse.json({ error: "タイムアウト中はリポストできません" }, { status: 403 });
  }

  // P0-2: 作成前に投稿の存在・可視性（鍵アカ/visibility/ブロック/ミュート）を確認する。
  // リポストは自分の公開プロフィールにも出るため、見られない投稿のリポストは塞ぐ。
  const post = await prisma.post.findUnique({
    where: { id: postId },
    include: {
      author: { select: authorSelect },
      _count: { select: { reposts: true, replies: true } },
      // 03:41 #1: リポスト配信 (post:new + repostedBy) 用に投票も含める。
      poll: {
        include: {
          options: { include: { _count: { select: { votes: true } } } },
          votes: { where: { userId }, select: { optionId: true, userId: true } },
        },
      },
    },
  });
  if (!post) return NextResponse.json({ error: "投稿が見つかりません" }, { status: 404 });
  // 2026-11-20 19:41 #16: JWT の isAdmin クレームは降格後も最大 30 日残るため、
  // 管理者判定は DB で再確認する (詳細 GET と同じ)。
  const isAdmin = session.user.isAdmin ? !!(await requireAdminSession()) : false;
  const allowed = await canInteractWithPost({
    meId: userId,
    isAdmin,
    authorId: post.authorId,
    visibility: post.visibility,
    authorPrivate: post.author?.isPrivate,
  });
  if (!allowed) return NextResponse.json({ error: "この投稿は表示できません" }, { status: 403 });

  // 17:41 11-16 #1: 並行 POST でも P2002 で 500 にならないよう upsert する。
  const repost = await prisma.repost.upsert({
    where: { userId_postId: { userId, postId } },
    update: {},
    create: { userId, postId },
  });

  // 2026-11-22 0741 #5: 受信者（投稿者）が行為者をミュートしている場合も
  // 通知を送らない（いいね／リアクションと同じ。ブロックは上の
  // canInteractWithPost で既に弾かれている）。
  const repostNotifyExcluded = await getNotifyExcludedRecipientIds(userId, [post.authorId]);
  if (post.authorId !== userId && !repostNotifyExcluded.has(post.authorId) && (await shouldNotify(post.authorId, "repost"))) {
    // 2026-11-20 11:41 #18: いいね側と同じく、同じ actor・投稿・type の
    // 未読通知が既にある場合は新規作成もプッシュも抑制する（連打スパム防止）。
    // 解除で未読行が消えるので、解除→再度のリポストは正規に再通知される。
    const existingNotif = await prisma.notification.findFirst({
      where: { type: "repost", recipientId: post.authorId, actorId: userId, entityId: postId, read: false },
      select: { id: true },
    });
    if (!existingNotif) {
      await prisma.notification.create({
        data: {
          type: "repost",
          recipientId: post.authorId,
          actorId: userId,
          entityId: postId,
          preview: post.content ? post.content.slice(0, 140) : null,
        },
      });
      await pushNotification({
        recipientId: post.authorId,
        type: "repost",
        actorId: userId,
        entityId: postId,
        preview: post.content ? post.content.slice(0, 140) : null,
      });
    }
  }

  // 03:41 #1: リポストもタイムラインへ即時配信する (repostedBy 付き)。
  // 2026-11-24 19:41 #2: 返信のリポストも送る。フィード側 fetchFeedReposts
  // は返信のリポスト行も取得対象のため、トップレベル投稿のリポストと同じく
  // post:new で送る (公開のみ。非公開のリポストは従来通りリロード時の
  // REST 取得に任せる)。素の返信は post:new の対象外のまま。
  // ホームの onNew / prependPost は repostedBy 付きなら parentId 付きでも
  // 受け入れるため、このままの形で届く。
  // 2026-12-06 日次 #3: reposter は全 visibility で使うため 1 回だけ取る
  // (従来は public / followers で別々に取っていた)。
  const reposter = await prisma.user.findUnique({ where: { id: userId }, select: authorSelect });
  const repostPayload = {
    ...post,
    poll: post.poll ? shapePoll(post.poll, userId) : null,
    reactions: [],
    liked: false,
    reposted: true,
    bookmarked: false,
    repostedBy: reposter,
    repostId: repost.id,
  };
  if (post.visibility === "public") {
    pushPost(repostPayload);
  }
  // 2026-12-04 連続スイープ 1141 #2: フォロワー限定のリポストもライブ配信する。
  // 送り先はリポストした人のフォロワーのうち、元投稿も見られる人
  // (元投稿の作者のフォロワー) だけに絞る。リポストした人のフォロワー全員へ
  // 送ると、元投稿を見られない人へ本文が漏れる (REST のフィードは元投稿の
  // 可視性で絞るため)。
  // 2026-12-06 日次 #3: 配信対象に行為者本人も含める (従来は対象外で、
  // クライアント側も行を挿入しなかったため自分のタイムラインに出なかった)。
  // クライアント側でも onPosted で行をローカル挿入するが、home の
  // prependPost が repostId で重複除去するため二重表示にはならない。
  if (post.visibility === "followers") {
    const [reposterFollowers, authorFollowers] = await Promise.all([
      prisma.follow.findMany({ where: { followingId: userId }, select: { followerId: true } }).catch(() => [] as { followerId: string }[]),
      prisma.follow.findMany({ where: { followingId: post.authorId }, select: { followerId: true } }).catch(() => [] as { followerId: string }[]),
    ]);
    const authorFollowerIds = new Set(authorFollowers.map((f) => f.followerId));
    const targets = reposterFollowers.filter((f) => authorFollowerIds.has(f.followerId)).map((f) => f.followerId);
    pushPostToUsers(repostPayload, [...targets, userId]);
  }
  // 2026-12-06 日次 #3: close / self 限定のリポストにも配信経路を作る
  // (従来は無く、リロード時の REST 取得にしか出なかった)。
  // close は followers と同じ考え方で、リポストした人のフォロワーのうち
  // 元投稿も見られる人 (元投稿の作者の親しい友達) に絞る。行為者本人も含める。
  if (post.visibility === "close") {
    const [reposterFollowers, authorCloseFriends] = await Promise.all([
      prisma.follow.findMany({ where: { followingId: userId }, select: { followerId: true } }).catch(() => [] as { followerId: string }[]),
      prisma.closeFriend.findMany({ where: { ownerId: post.authorId }, select: { targetId: true } }).catch(() => [] as { targetId: string }[]),
    ]);
    const authorCloseFriendIds = new Set(authorCloseFriends.map((f) => f.targetId));
    const targets = reposterFollowers.filter((f) => authorCloseFriendIds.has(f.followerId)).map((f) => f.followerId);
    pushPostToUsers(repostPayload, [...targets, userId]);
  }
  // self は行為者本人しか見られないため、本人だけに送る。
  if (post.visibility === "self") {
    pushPostToUsers(repostPayload, [userId]);
  }
  // 2026-11-20 11:41 #10: リポスト作成でも最新の件数を配信する。
  const createdCounts = await getPostCounts(postId);
  pushPostCounts(postId, createdCounts.likes, createdCounts.reposts);
  // 2026-12-06 日次 #3: クライアント側のローカル挿入 (onPosted) 用に
  // repostId と repostedBy を返す。
  return NextResponse.json({ reposted: true, repostId: repost.id, repostedBy: reposter });
}
