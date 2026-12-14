import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { shouldNotify, getNotifyExcludedRecipientIds } from "@/lib/notifyPrefs";
import { pushNotification, pushPost, pushPostCounts, pushPostRepostRemoved, pushPostToUsers, notifyNotificationsRemoved } from "@/lib/realtimeNotify";
import { canInteractWithPost } from "@/lib/postAccess";
import { isRateLimited } from "@/lib/rateLimit";
import { hasActiveTimeout } from "@/lib/timeout";
import { requireAdminSession } from "@/lib/requireAdmin";
import { shapePoll } from "@/lib/pollTypes";
import { applyReactionSummaries } from "@/lib/reactionSummary";

// 2026-11-20 11:41 #10: いいね/リポスト件数のライブ更新。
// pushPostCounts は realtimeNotify.ts に集約 (2026-11-20 バックエンド小修正)。
// 別班がホーム／詳細ページ側で `post:counts`（{ postId, likes, reposts }）を購読する。

// 2026-12-10 連続スイープ 1141 #5: リポスターを含むリストの「所有者」
// (リストタブの閲覧者) のうち、元投稿を見られる人だけを返す。
// リストTLの REST はリポスト行を userId in feedVisibleMemberIds +
// visibilityWhere (+鍵アカはフォロー) で返すため、それと同じ条件で絞る。
// 配信先はリストのメンバー全員ではなく所有者 (ホームのリストタブは所有者の
// もの。公開リストの所有者以外への閲覧は配信先が特定できないため対象外)。
// ミュート／ブロック／feedHide した所有者へは送らない (REST でも出ない)。
// 取得に失敗したときは [] を返し、漏らすより届かない方を選ぶ。
async function getListOwnerTargets(params: {
  reposterId: string;
  authorId: string;
  authorIsPrivate: boolean;
  visibility: string;
  postId: string;
}): Promise<string[]> {
  try {
    const { reposterId, authorId, authorIsPrivate, visibility, postId } = params;
    const lists = await prisma.userList
      .findMany({ where: { members: { some: { userId: reposterId } } }, select: { ownerId: true } })
      .catch(() => [] as { ownerId: string }[]);
    const ownerIds = [...new Set(lists.map((l) => l.ownerId))].filter((id) => id !== reposterId);
    if (ownerIds.length === 0) return [];
    // 元投稿の閲覧可否 (リストTLの visibilityWhere + 鍵アカ条件と同じ)。
    // followers: 所有者が作者をフォロー (または作者本人・管理者)。
    // close: 所有者が作者の親しい友達で、作者が鍵アカならフォローも必要
    // (または作者本人・管理者)。
    const admins = await prisma.user
      .findMany({ where: { id: { in: ownerIds }, isAdmin: true }, select: { id: true } })
      .catch(() => [] as { id: string }[]);
    const viewable = new Set<string>(admins.map((a) => a.id));
    if (ownerIds.includes(authorId)) viewable.add(authorId);
    if (visibility === "public") {
      // 2026-12-13 連続スイープ 1941 #3: 公開投稿でも作者が鍵アカなら
      // 作者フォロワー (・作者本人・管理者) だけが元投稿を見られる。
      // 作者が公開なら所有者全員が見られる (リストTLの repostPostAnd と同じ)。
      if (!authorIsPrivate) {
        for (const id of ownerIds) viewable.add(id);
      } else {
        const follows = await prisma.follow
          .findMany({ where: { followerId: { in: ownerIds }, followingId: authorId }, select: { followerId: true } })
          .catch(() => [] as { followerId: string }[]);
        for (const f of follows) viewable.add(f.followerId);
      }
    } else if (visibility === "followers") {
      const follows = await prisma.follow
        .findMany({ where: { followerId: { in: ownerIds }, followingId: authorId }, select: { followerId: true } })
        .catch(() => [] as { followerId: string }[]);
      for (const f of follows) viewable.add(f.followerId);
    } else if (visibility === "close") {
      const [closeFriends, follows] = await Promise.all([
        prisma.closeFriend
          .findMany({ where: { ownerId: authorId, targetId: { in: ownerIds } }, select: { targetId: true } })
          .catch(() => [] as { targetId: string }[]),
        authorIsPrivate
          ? prisma.follow
              .findMany({ where: { followerId: { in: ownerIds }, followingId: authorId }, select: { followerId: true } })
              .catch(() => [] as { followerId: string }[])
          : Promise.resolve([] as { followerId: string }[]),
      ]);
      const followerIds = new Set(follows.map((f) => f.followerId));
      for (const cf of closeFriends) {
        if (!authorIsPrivate || followerIds.has(cf.targetId)) viewable.add(cf.targetId);
      }
    } else {
      return [];
    }
    if (viewable.size === 0) return [];
    const viewableIds = [...viewable];
    // リストTLと同じ除外: 所有者がリポスター／作者をミュート・ブロック
    // (双方向) した、または「興味なし」にした場合は送らない。
    const [mutes, blocksOut, blocksIn, hides] = await Promise.all([
      prisma.mute
        .findMany({ where: { muterId: { in: viewableIds }, mutedId: { in: [reposterId, authorId] } }, select: { muterId: true } })
        .catch(() => [] as { muterId: string }[]),
      prisma.block
        .findMany({ where: { blockerId: { in: viewableIds }, blockedId: { in: [reposterId, authorId] } }, select: { blockerId: true } })
        .catch(() => [] as { blockerId: string }[]),
      prisma.block
        .findMany({ where: { blockerId: { in: [reposterId, authorId] }, blockedId: { in: viewableIds } }, select: { blockedId: true } })
        .catch(() => [] as { blockedId: string }[]),
      prisma.feedHide
        .findMany({
          where: { userId: { in: viewableIds }, OR: [{ authorId: { in: [reposterId, authorId] } }, { postId }] },
          select: { userId: true },
        })
        .catch(() => [] as { userId: string }[]),
    ]);
    const excluded = new Set<string>([
      ...mutes.map((m) => m.muterId),
      ...blocksOut.map((b) => b.blockerId),
      ...blocksIn.map((b) => b.blockedId),
      ...hides.map((h) => h.userId),
    ]);
    return viewableIds.filter((id) => !excluded.has(id));
  } catch {
    return [];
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
    // 2026-12-13 連続スイープ 0341 #18: 2タブ同時解除で片方が P2025 の
    // 500 になっていたため deleteMany にする (0件でも解除済みとして扱う)。
    // 後段の解除イベント・通知削除は冪等、件数は再集計するため整合する。
    await prisma.repost.deleteMany({ where: { id: existing.id } });
    // 2026-11-17 19:41 連続スイープ #2: 解除を他人のタイムラインへ即時反映する。
    // 作成時は post:new (repostedBy 付き) で配信しているため、解除は
    // repostId で該当行だけ外すイベントを送る。
    await pushPostRepostRemoved(existing.id);
    // リポストを取り消したら、それによって届いていた通知も消す
    const post = await prisma.post.findUnique({ where: { id: postId }, select: { authorId: true } });
    if (post) {
      const removedNotif = await prisma.notification.deleteMany({
        where: { type: "repost", recipientId: post.authorId, actorId: userId, entityId: postId },
      });
      // 2026-12-13 連続スイープ 0741 #23: 削除側のバッジ更新。
      if (removedNotif.count > 0) notifyNotificationsRemoved([post.authorId]);
    }
    // 2026-11-20 11:41 #10: リポスト解除でも最新の件数を配信する。
    const removedCounts = await getPostCounts(postId);
    void pushPostCounts(postId, removedCounts.likes, removedCounts.reposts, undefined, undefined, { actorId: userId });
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
      _count: { select: { reposts: true, replies: true, quotedBy: true } },
      // 03:41 #1: リポスト配信 (post:new + repostedBy) 用に投票も含める。
      poll: {
        include: {
          options: { include: { _count: { select: { votes: true } } } },
          votes: { where: { userId }, select: { optionId: true, userId: true } },
        },
      },
      // 2026-12-12 連続スイープ 1941 #2: 引用枠も含める (従来は include が
      // 無く、ライブで届いたリポスト行だけ引用ブロックが消えていた)。
      // deletedAt は guardTimelinePost の除去判定用 (#3)。
      quotePost: {
        select: {
          id: true,
          content: true,
          images: true,
          imageUrl: true,
          createdAt: true,
          authorId: true,
          isAnnouncement: true,
          visibility: true,
          isSensitive: true,
          deletedAt: true,
          author: { select: authorSelect },
          poll: {
            include: {
              options: { include: { _count: { select: { votes: true } } } },
              votes: { where: { userId }, select: { optionId: true, userId: true } },
            },
          },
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

  // 2026-12-12 連続スイープ 2341 #32: 並行 POST の両方が通知を
  // 作らないよう、upsert ではなく create で「作成できた側」を
  // 特定する。P2002 (並行側が先に作成) の場合は既存行を取り直し、
  // 通知は作らない (500 にはしない。17:41 11-16 #1 の趣旨は維持)。
  let repost: { id: string };
  let repostCreated = true;
  try {
    // 可視性チェック後に削除・限定化された投稿をリポストしないよう
    // 投稿行をロックして判定時の状態と一致するか確認してから作る。
    const created = await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ deletedAt: Date | null; visibility: string; authorId: string }[]>`
        SELECT "deletedAt", visibility, "authorId" FROM "Post" WHERE id = ${postId} FOR UPDATE
      `;
      if (locked.length === 0 || locked[0].deletedAt || locked[0].visibility !== post.visibility || locked[0].authorId !== post.authorId) {
        return null;
      }
      return tx.repost.create({ data: { userId, postId } });
    });
    if (!created) return NextResponse.json({ error: "この投稿は表示できません" }, { status: 403 });
    repost = created;
  } catch (e: any) {
    if (e?.code !== "P2002") throw e;
    repostCreated = false;
    const raced = await prisma.repost.findUnique({
      where: { userId_postId: { userId, postId } },
      select: { id: true },
    });
    if (!raced) throw e;
    repost = raced;
  }

  // 2026-12-14 連続スイープ 1941 #19: 競合で負けた側 (P2002) は
  // post:new の再配信も件数配信もしない。従来は通知だけ止めて配信は
  // 無条件だったため、間に解除が挟まると消えたリポスト行が他人の
  // タイムラインに復活した。現状 (まだ存在するか) だけを返す。
  if (!repostCreated) {
    const current = await prisma.repost.findUnique({
      where: { userId_postId: { userId, postId } },
      select: { id: true },
    });
    if (!current) return NextResponse.json({ reposted: false });
    const reposter = await prisma.user.findUnique({ where: { id: userId }, select: authorSelect });
    return NextResponse.json({ reposted: true, repostId: current.id, repostedBy: reposter });
  }

  // 2026-11-22 0741 #5: 受信者（投稿者）が行為者をミュートしている場合も
  // 通知を送らない（いいね／リアクションと同じ。ブロックは上の
  // canInteractWithPost で既に弾かれている）。
  const repostNotifyExcluded = await getNotifyExcludedRecipientIds(userId, [post.authorId]);
  // 2026-12-12 連続スイープ 2341 #32: 通知は作成できた側だけが送る。
  if (repostCreated && post.authorId !== userId && !repostNotifyExcluded.has(post.authorId) && (await shouldNotify(post.authorId, "repost"))) {
    // 2026-11-20 11:41 #18: いいね側と同じく、同じ actor・投稿・type の
    // 未読通知が既にある場合は新規作成もプッシュも抑制する（連打スパム防止）。
    // 解除で未読行が消えるので、解除→再度のリポストは正規に再通知される。
    const existingNotif = await prisma.notification.findFirst({
      where: { type: "repost", recipientId: post.authorId, actorId: userId, entityId: postId, read: false },
      select: { id: true },
    });
    // 2026-12-13 連続スイープ 1941 #31: 解除で通知行が消えるため、
    // 付ける→外すの連打で未読重複チェックを素通りして毎回プッシュが
    // 飛んでいた。(actor, recipient, type, entity) 単位で再通知を
    // 10分クールダウンする (rateLimit と同じプロセス内メモリ・単一
    // インスタンス前提。再起動でリセットされる点も同じ)。
    if (!existingNotif && !isRateLimited(`notify-cooldown:repost:${userId}:${post.authorId}:${postId}`, 1, 10 * 60_000)) {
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
  // 2026-12-12 連続スイープ 1941 #2: 配信ペイロードは閲覧者中立にする。
  // 従来は reposted: true・reactions: [] のまま全員へ届き、他人の画面でも
  // 「自分がリポスト済み」表示＋いいね件数 0 になっていた (押すとサーバーは
  // 新規作成し表示だけ反転する逆操作)。reposted/liked/bookmarked は false、
  // reactions は件数のみ (reacted は全員分 false)、投票 myVotes も空にする
  // (guardTimelinePost でも空化されるが、ここでも中立にしておく)。
  // 行為者本人はレスポンス (repostId/repostedBy) 経由のローカル挿入
  // (PostCard onPosted) が reposted: true の行を入れるため表示は壊れない。
  // 別タブの行為者本人・既存行置換時の liked/bookmarked 温存は受信側
  // (home prependPost) の正規化が別途必要 (残件)。
  const repostPayload: any = {
    ...post,
    quotePost: (post as any).quotePost
      ? { ...(post as any).quotePost, poll: (post as any).quotePost.poll ? shapePoll((post as any).quotePost.poll) : null }
      : null,
    quoteHidden: !!(post as any).quotePostId && !(post as any).quotePost,
    poll: post.poll ? shapePoll(post.poll) : null,
    reactions: [],
    liked: false,
    reposted: false,
    bookmarked: false,
    repostedBy: reposter,
    repostId: repost.id,
  };
  await applyReactionSummaries([repostPayload]);
  // 2026-12-13 連続スイープ 1941 #3: 公開投稿のリポスト配信は
  // 「届かない／漏れる」両方があった。作者が鍵アカだと pushPost は
  // guardTimelinePost が落として誰にも届かず、リポスターも鍵アカだと
  // リポスターフォロワー全員へ targeted 配信され、作者をフォローして
  // いない人へ本文が届いていた。作者・リポスターのどちらかが鍵アカなら
  // targeted 配信に切り替え、作者が鍵アカのときは送り先を
  // 「作者フォロワー ∩ リポスターフォロワー」(+作者がリポスターを
  // フォローしていれば作者本人、+行為者本人、+検証済みリスト所有者)
  // に絞る (REST のフィード／リストTLと同じ母集団)。
  // 2026-12-10 連続スイープ 1941 #7 の鍵アカ・リポスター配信はこの中に含む。
  if (post.visibility === "public") {
    const authorIsPrivate = !!post.author?.isPrivate;
    const reposterIsPrivate = !!(reposter as any)?.isPrivate;
    if (!authorIsPrivate && !reposterIsPrivate) {
      pushPost(repostPayload);
    } else {
      const reposterFollowers = await prisma.follow
        .findMany({ where: { followingId: userId }, select: { followerId: true } })
        .catch(() => [] as { followerId: string }[]);
      let targets = reposterFollowers.map((t) => t.followerId);
      if (authorIsPrivate) {
        const authorFollowers = await prisma.follow
          .findMany({ where: { followingId: post.authorId }, select: { followerId: true } })
          .catch(() => [] as { followerId: string }[]);
        const authorFollowerIds = new Set(authorFollowers.map((f) => f.followerId));
        targets = targets.filter((id) => authorFollowerIds.has(id) || id === post.authorId);
      }
      const listTargets = await getListOwnerTargets({
        reposterId: userId,
        authorId: post.authorId,
        authorIsPrivate,
        visibility: "public",
        postId,
      });
      pushPostToUsers(repostPayload, [...targets, userId, ...listTargets], { allowPrivateAuthor: true });
    }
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
    // 2026-12-10 連続スイープ 1141 #5: リポスターをフォローしていない
    // リスト所有者 (元投稿を見られる人) にもライブで届ける。送り先は
    // getListOwnerTargets で閲覧権限・除外まで検証済み。
    // 2026-12-10 連続スイープ 1141 #2: 送り先が検証済みのため、鍵アカの
    // 作者／リポスターでも落とさず送る。
    const listTargets = await getListOwnerTargets({
      reposterId: userId,
      authorId: post.authorId,
      authorIsPrivate: post.author?.isPrivate ?? false,
      visibility: "followers",
      postId,
    });
    pushPostToUsers(repostPayload, [...targets, userId, ...listTargets], { allowPrivateAuthor: true });
  }
  // 2026-12-06 日次 #3: close / self 限定のリポストにも配信経路を作る
  // (従来は無く、リロード時の REST 取得にしか出なかった)。
  // close は followers と同じ考え方で、リポストした人のフォロワーのうち
  // 元投稿も見られる人 (元投稿の作者の親しい友達) に絞る。行為者本人も含める。
  if (post.visibility === "close") {
    const [reposterFollowers, authorCloseFriends, authorFollowers] = await Promise.all([
      prisma.follow.findMany({ where: { followingId: userId }, select: { followerId: true } }).catch(() => [] as { followerId: string }[]),
      prisma.closeFriend.findMany({ where: { ownerId: post.authorId }, select: { targetId: true } }).catch(() => [] as { targetId: string }[]),
      // 2026-12-13 連続スイープ 1941 #3: 作者が鍵アカなら close 指定だけでは
      // 見られずフォローも必要 (getListOwnerTargets の close 判定と同じ)。
      // 従来はフォローしていない親しい友達へも本文が届いていた。
      post.author?.isPrivate
        ? prisma.follow.findMany({ where: { followingId: post.authorId }, select: { followerId: true } }).catch(() => [] as { followerId: string }[])
        : Promise.resolve([] as { followerId: string }[]),
    ]);
    const authorCloseFriendIds = new Set(authorCloseFriends.map((f) => f.targetId));
    const authorFollowerIds = new Set(authorFollowers.map((f) => f.followerId));
    const targets = reposterFollowers
      .filter((f) => authorCloseFriendIds.has(f.followerId) && (!post.author?.isPrivate || authorFollowerIds.has(f.followerId)))
      .map((f) => f.followerId);
    // 2026-12-10 連続スイープ 1141 #5: followers 分岐と同じく、リポスターを
    // フォローしていないリスト所有者 (元投稿を見られる人) にも届ける。
    const listTargets = await getListOwnerTargets({
      reposterId: userId,
      authorId: post.authorId,
      authorIsPrivate: post.author?.isPrivate ?? false,
      visibility: "close",
      postId,
    });
    pushPostToUsers(repostPayload, [...targets, userId, ...listTargets], { allowPrivateAuthor: true });
  }
  // self は行為者本人しか見られないため、本人だけに送る。
  if (post.visibility === "self") {
    pushPostToUsers(repostPayload, [userId], { allowPrivateAuthor: true });
  }
  // 2026-11-20 11:41 #10: リポスト作成でも最新の件数を配信する。
  const createdCounts = await getPostCounts(postId);
  void pushPostCounts(postId, createdCounts.likes, createdCounts.reposts, undefined, undefined, { actorId: userId });
  // 2026-12-06 日次 #3: クライアント側のローカル挿入 (onPosted) 用に
  // repostId と repostedBy を返す。
  return NextResponse.json({ reposted: true, repostId: repost.id, repostedBy: reposter });
}
