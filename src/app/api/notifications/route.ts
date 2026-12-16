import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import {
  countUnreadNotificationsCached,
  getCachedNotificationCount,
  invalidateNotificationCountCache,
} from "@/lib/notificationCountCache";
import { pushUnreadChanged } from "@/lib/realtimeNotify";
import { canViewPost, getFollowingIds, getCloseFriendOwnerIds } from "@/lib/visibility";
import { canViewChannel } from "@/lib/permissions";

// 未読バッジ用の軽量カウント。GET の一覧と同じ数え方にするため、
// 2026-11-22 1541 #4: 対象は未読の最新 200 件に限る。従来は最新 200 件
// の窓しか見ず、最新 200 件が全て既読だと古い未読があっても 0 と数えた。
// (2026-12-07 1541 #6: 窓が満杯のときは count() で窓外分を補うため、
// 合計は 200 を超えうる。)
// 陳腐化した通知（削除された投稿への
// いいね/リアクション/リポスト、取り消されたいいね等）を除外し、
// いいね/リアクションは (type, entityId) ごとに1グループとして数え、
// 返信グループは件数合計を加える。アクター情報や投稿本文などの
// 重い include は一切取得しない（純粋な読み取り。陳腐化した通知の
// 削除は PATCH（すべて既読）側で行われる）。
async function countUnreadNotifications(me: string): Promise<number> {
  const recent = await prisma.notification.findMany({
    // 2026-11-21 B2 (0741 #1): comment 行は作られなくなったが、
    // 既存のデッド行が 200 件枠を食わないよう取得から除外する。
    where: { recipientId: me, type: { not: "comment" }, read: false },
    // 2026-12-13 連続スイープ 2341 #26: 窓の境界を (createdAt, id) で
    // 決定的にし、窓外集計の起点に使う。
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 200,
    select: { id: true, type: true, entityId: true, actorId: true, read: true, serverId: true, createdAt: true },
  });
  const unread = recent.filter((n) => !n.read);
  // 2026-11-22 2341 #10: サーバー削除後に残ったチャンネルメンションを
  // カウントから弾く (一覧側と同じメンバーシップ＋チャンネル存在確認)。
  // サーバー削除時に行自体も消すが、過去に削除された分や競合で残った
  // 行の幽霊カウントを防ぐ。
  const channelMentions = unread.filter((n) => n.type === "mention" && n.serverId && n.entityId);
  let ghostMentionIds = new Set<string>();
  if (channelMentions.length > 0) {
    const mentionServerIds = Array.from(new Set(channelMentions.map((n) => n.serverId as string)));
    const mentionChannelIds = Array.from(new Set(channelMentions.map((n) => n.entityId as string)));
    // 2026-12-13 連続スイープ 1541 #4: メンバー＋存在だけでなく
    // canViewChannel (非公開チャンネルのロール/個別許可) でも判定する。
    // ロール剥奪・非公開化で見られなくなった行のプレビュー・件数を残さない。
    const [myMemberships, existingChannels] = await Promise.all([
      prisma.serverMember.findMany({
        where: { userId: me, serverId: { in: mentionServerIds } },
        select: { id: true, serverId: true, server: { select: { ownerId: true } }, roles: { select: { role: { select: { id: true, permissions: true } } } } },
      }),
      prisma.channel.findMany({
        where: { id: { in: mentionChannelIds } },
        select: { id: true, serverId: true, isPrivate: true, allowedRoles: { select: { roleId: true, canView: true } }, allowedMembers: { select: { serverMemberId: true, canView: true } } },
      }),
    ]);
    const memberByServerId = new Map(myMemberships.map((m) => [m.serverId, m]));
    const channelById = new Map(existingChannels.map((c) => [c.id, c]));
    ghostMentionIds = new Set(
      channelMentions
        .filter((n) => {
          const ch = channelById.get(n.entityId as string);
          const m = ch ? memberByServerId.get(ch.serverId) : undefined;
          if (!ch || !m) return true;
          return !canViewChannel(ch, { isOwner: m.server.ownerId === me, roles: m.roles.map((r) => r.role), serverMemberId: m.id });
        })
        .map((n) => n.id)
    );
  }
  // 2026-12-13 連続スイープ 1541 #3: announcement も投稿紐付けにする
  // (entityId=投稿ID。削除・公開範囲縮小で見られなくなった行を弾く)。
  const POST_LINKED_TYPES = new Set(["like", "reaction", "repost", "mention", "post", "announcement"]);
  // チャンネル@メンション (serverId 付き) は entityId がチャンネルIDのため
  // 投稿存在チェックの対象外。対象にすると存在しない投稿として数え落とされる。
  const isPostLinked = (n: { type: string; entityId: string | null; serverId?: string | null }) =>
    POST_LINKED_TYPES.has(n.type) && !!n.entityId && !(n.type === "mention" && n.serverId);
  const postLinked = unread.filter(isPostLinked);
  const entityIds = Array.from(new Set(postLinked.map((n) => n.entityId as string)));
  const existingPosts = entityIds.length
    ? await prisma.post.findMany({
        where: { id: { in: entityIds } },
        select: { id: true, authorId: true, quotePostId: true, visibility: true, author: { select: { isPrivate: true } } },
      })
    : [];
  const postById = new Map(existingPosts.map((p) => [p.id, p]));
  // 2026-11-22 0741 #16: 鍵アカ化＋フォロー解除で見られなくなった投稿への
  // メンション行は数えない。投稿者の isPrivate と自分のフォロー状態を見る。
  // 2026-11-23 設定班 0741 #1: 同じ行が post 型 (購読通知) にも残るため
  // 対象を post 型にも広げる。post 行の entityId は購読対象者の新投稿で、
  // 投稿者＝actor のため同じ判定が使える。
  const mentionPosts = postLinked.filter((n) => (n.type === "mention" || n.type === "post" || n.type === "repost" || n.type === "announcement") && !n.serverId);
  const privateMentionAuthorIds = Array.from(
    new Set(
      mentionPosts
        .map((n) => postById.get(n.entityId as string))
        .filter((p) => p?.author?.isPrivate && p.authorId !== me)
        .map((p) => (p as any).authorId as string)
    )
  );
  const followedMentionAuthors = new Set<string>();
  if (privateMentionAuthorIds.length > 0) {
    const follows = await prisma.follow.findMany({
      where: { followerId: me, followingId: { in: privateMentionAuthorIds } },
      select: { followingId: true },
    });
    for (const f of follows) followedMentionAuthors.add(f.followingId);
  }

  // 2026-11-28 0741 #9: 公開→フォロワー限定への編集で見られなくなった
  // 投稿への mention/post 行は数えない (一覧側と同じ canViewPost 判定)。
  // visibility が public の投稿は判定不要のため、非 public の行がある
  // ときだけフォロー関係を取得する。
  let unviewablePostIds = new Set<string>();
  {
    const needVisibilityCheck = mentionPosts.some((n) => {
      const p = postById.get(n.entityId as string);
      return !!p && (p as any).visibility && (p as any).visibility !== "public";
    });
    if (needVisibilityCheck) {
      const [followingIds, closeFriendOwnerIds, meRow] = await Promise.all([
        getFollowingIds(me),
        getCloseFriendOwnerIds(me),
        prisma.user.findUnique({ where: { id: me }, select: { isAdmin: true } }),
      ]);
      for (const n of mentionPosts) {
        const p = postById.get(n.entityId as string);
        if (!p) continue;
        if (!canViewPost({ meId: me, isAdmin: !!meRow?.isAdmin, authorId: p.authorId, visibility: (p as any).visibility, followingIds, closeFriendOwnerIds })) {
          unviewablePostIds.add(n.entityId as string);
        }
      }
    }
  }
  // 2026-11-22 0741 #8: 終了・キャンセル・削除済みのゲームの game_hosted 行は
  // 一覧を開くまでバッジに残るため、カウント側でも一覧と同じ存在／
  // ステータス確認をする（finishGame は server.js 側で削除しないため）。
  const hostedUnread = unread.filter((n) => n.type === "game_hosted" && n.entityId);
  let ghostGameIds = new Set<string>();
  if (hostedUnread.length > 0) {
    const hostedGames = await prisma.game.findMany({
      where: { id: { in: Array.from(new Set(hostedUnread.map((n) => n.entityId as string))) } },
      select: { id: true, status: true },
    });
    const hostedById = new Map(hostedGames.map((g) => [g.id, g]));
    ghostGameIds = new Set(
      hostedUnread
        .filter((n) => {
          const g = hostedById.get(n.entityId as string);
          return !g || g.status === "finished" || g.status === "cancelled";
        })
        .map((n) => n.id)
    );
  }
  // 2026-11-22 0741 #9: 削除済みグループへの招待／任命／解任行は
  // 一覧・カウントの両方から弾く（削除・キック・退出時の掃除に加え、
  // 過去に残った行の幽霊カウントも防ぐ）。
  const groupUnread = unread.filter(
    (n) => (n.type === "group_invite" || n.type === "group_admin_promoted" || n.type === "group_admin_demoted" || n.type === "group_owner_transferred") && n.entityId
  );
  let ghostGroupIds = new Set<string>();
  if (groupUnread.length > 0) {
    const existingGroups = await prisma.groupConversation.findMany({
      where: { id: { in: Array.from(new Set(groupUnread.map((n) => n.entityId as string))) } },
      select: { id: true },
    });
    const existingGroupIds = new Set(existingGroups.map((g) => g.id));
    ghostGroupIds = new Set(
      groupUnread.filter((n) => !existingGroupIds.has(n.entityId as string)).map((n) => n.id)
    );
  }
  const likeReactionNotifs = postLinked.filter((n) => (n.type === "like" || n.type === "reaction") && n.actorId);
  const reactionRows = likeReactionNotifs.length
    ? await prisma.postReaction.findMany({
        where: {
          postId: { in: Array.from(new Set(likeReactionNotifs.map((n) => n.entityId as string))) },
          userId: { in: Array.from(new Set(likeReactionNotifs.map((n) => n.actorId as string))) },
        },
        select: { userId: true, postId: true, emoji: true },
      })
    : [];
  const heartSet = new Set(reactionRows.filter((r) => r.emoji === "❤️").map((r) => `${r.userId}:${r.postId}`));
  const otherReactionSet = new Set(reactionRows.filter((r) => r.emoji !== "❤️").map((r) => `${r.userId}:${r.postId}`));
  const repostNotifs = postLinked.filter((n) => n.type === "repost" && n.actorId);
  const repostRows = repostNotifs.length
    ? await prisma.repost.findMany({
        where: {
          postId: { in: Array.from(new Set(repostNotifs.map((n) => n.entityId as string))) },
          userId: { in: Array.from(new Set(repostNotifs.map((n) => n.actorId as string))) },
        },
        select: { userId: true, postId: true },
      })
    : [];
  const repostSet = new Set(repostRows.map((r) => `${r.userId}:${r.postId}`));
  const seen = new Set<string>();
  let count = 0;
  for (const n of unread) {
    if (n.type === "comment") continue;
    if (ghostMentionIds.has(n.id)) continue;
    // 2026-11-22 0741 #8/#9: 終了済みゲーム・削除済みグループの幽霊行は数えない。
    if (ghostGameIds.has(n.id) || ghostGroupIds.has(n.id)) continue;
    if (isPostLinked(n)) {
      const post = postById.get(n.entityId as string);
      if (!post) continue;
      // 2026-11-22 0741 #16: 鍵アカ化＋フォロー解除で見られなくなった
      // 投稿へのメンション行は数えない。
      // 2026-11-23 設定班 0741 #1: post 型 (購読通知) にも同じチェックを広げる。
      if (
        (n.type === "mention" || n.type === "post" || n.type === "repost" || n.type === "announcement") &&
        !n.serverId &&
        (post as any).author?.isPrivate &&
        post.authorId !== me &&
        !followedMentionAuthors.has(post.authorId)
      ) {
        continue;
      }
      // 2026-11-28 0741 #9: 公開→フォロワー限定への編集で見られなく
      // なった投稿への mention/post 行は数えない。
      if ((n.type === "mention" || n.type === "post" || n.type === "repost" || n.type === "announcement") && !n.serverId && unviewablePostIds.has(n.entityId as string)) {
        continue;
      }
      if (n.type === "like" && n.actorId && !heartSet.has(`${n.actorId}:${n.entityId}`)) continue;
      if (n.type === "reaction" && n.actorId && !otherReactionSet.has(`${n.actorId}:${n.entityId}`)) continue;
      if (n.type === "repost" && n.actorId) {
        const isQuotePost = post.authorId === n.actorId && !!post.quotePostId;
        if (!repostSet.has(`${n.actorId}:${n.entityId}`) && !isQuotePost) continue;
      }
    }
    if (n.type === "like" || n.type === "reaction") {
      const key = `${n.type}:${n.entityId}`;
      if (seen.has(key)) continue;
      seen.add(key);
    }
    count += 1;
  }
  // 2026-12-07 連続スイープ 1541 #6: 窓 (最新 200 件) が満杯のとき、
  // それより古い未読行は数えられずバッジが 200 で頭打ちになっていた
  // (一覧は「もっと見る」で 200 件超も読める)。窓外分を補い、バッジと
  // 一覧の件数を一致させる。
  // 2026-12-13 連続スイープ 2341 #26: 窓外分を生行数で加算すると
  // いいね/リアクションのグループ化が崩れ、同じ投稿への未読いいね
  // 300 件でバッジが約 101 になっていた。窓外も (type, entityId) の
  // グループ単位で集計し、窓内で数えたグループは二重に数えない。
  // 窓外の行は陳腐化チェックを通していないため、幽霊行が混ざれば
  // 数件の過大評価になりうるが、グループ単位では水増ししない。
  if (recent.length >= 200) {
    const boundary = recent[recent.length - 1];
    const beyondGroups = await prisma.notification.groupBy({
      by: ["type", "entityId"],
      where: {
        recipientId: me,
        type: { not: "comment" },
        read: false,
        OR: [
          { createdAt: { lt: boundary.createdAt } },
          { createdAt: boundary.createdAt, id: { lt: boundary.id } },
        ],
      },
      _count: { _all: true },
    });
    for (const g of beyondGroups) {
      if (g.type === "like" || g.type === "reaction") {
        const key = `${g.type}:${g.entityId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        count += 1;
      } else {
        count += g._count._all;
      }
    }
  }
  // 2026-11-23 設定班 2341 #7: (旧) 返信グループは一覧に先頭 50 件しか出ない
  // のにバッジは全件数えていたため、51 件目以降は見られないのに数だけ増える
  // 不整合があった。一覧と同じ先頭 50 グループ (lastSeenAt 降順) だけを合算していた。
  // 2026-12-10 連続スイープ 0741 #14: 一覧が返信グループ専用カーソルで
  // 全件ページングできるようになったため、バッジも未読の全グループを合算する。
  const replySum = await prisma.postReplyNotifState.aggregate({
    where: { userId: me, read: false },
    _sum: { count: true },
  });
  count += replySum._sum.count ?? 0;
  return count;
}

// P1-2 (2026-11-19 軽量化): バッジ用カウントの 30 秒インメモリキャッシュは
// src/lib/notificationCountCache.ts に分離した (Route は任意の export を
// 許可しないため。2026-12-12 日次 #3)。
// 2026-12-10 連続スイープ 0941 #1: 陳腐化した通知行の掃除 (PATCH 専用)。
// 判定は GET 一覧の stale 判定のうち DB 存在確認だけを抜き出したもの
// (取り消されたいいね/リアクション/リポスト・削除された投稿・終了した
// ゲーム・削除されたグループ)。鍵アカ化・可視性の判定は一覧側の表示
// フィルタに任せ、ここでは消さない。最新 500 件の窓だけを見る。
async function cleanupStaleNotifications(me: string): Promise<void> {
  const recent = await prisma.notification.findMany({
    where: { recipientId: me, type: { not: "comment" } },
    orderBy: { createdAt: "desc" },
    take: 500,
    select: { id: true, type: true, entityId: true, actorId: true, serverId: true, messageId: true },
  });
  if (recent.length === 0) return;
  const POST_LINKED = new Set(["like", "reaction", "repost", "mention", "post", "announcement"]);
  // 2026-12-16 連続スイープ 2141 #9: group_message (メンション通知行) も
  // 掃除対象にする。従来は対象外で、メッセージ削除・キック・退出後も
  // 本文プレビューと死リンクが残った。
  const GROUP_TYPES = new Set(["group_invite", "group_admin_promoted", "group_admin_demoted", "group_owner_transferred", "group_message"]);
  const isPostLinked = (n: { type: string; entityId: string | null; serverId: string | null }) =>
    POST_LINKED.has(n.type) && !!n.entityId && !(n.type === "mention" && n.serverId);
  const postIds = Array.from(new Set(recent.filter(isPostLinked).map((n) => n.entityId as string)));
  const gameIds = Array.from(new Set(recent.filter((n) => n.type === "game_hosted" && n.entityId).map((n) => n.entityId as string)));
  const groupIds = Array.from(new Set(recent.filter((n) => GROUP_TYPES.has(n.type) && n.entityId).map((n) => n.entityId as string)));
  const likeReactionNotifs = recent.filter((n) => (n.type === "like" || n.type === "reaction") && n.actorId && n.entityId);
  const repostNotifs = recent.filter((n) => n.type === "repost" && n.actorId && n.entityId);
  const groupMessageIds = Array.from(
    new Set(recent.filter((n) => n.type === "group_message" && n.messageId).map((n) => n.messageId as string))
  );
  const [posts, games, groups, groupMemberships, groupMessages, reactionRows, repostRows] = await Promise.all([
    postIds.length
      ? prisma.post.findMany({ where: { id: { in: postIds } }, select: { id: true, authorId: true, quotePostId: true } })
      : [],
    gameIds.length
      ? prisma.game.findMany({ where: { id: { in: gameIds } }, select: { id: true, status: true } })
      : [],
    groupIds.length
      ? prisma.groupConversation.findMany({ where: { id: { in: groupIds } }, select: { id: true } })
      : [],
    // #9: グループが残っていても、本人がもうメンバーでなければ開けない
    // (キック/退出の掃除と通知作成が競合した場合の取りこぼし回収)。
    groupIds.length
      ? prisma.groupMember.findMany({
          where: { userId: me, conversationId: { in: groupIds } },
          select: { conversationId: true },
        })
      : [],
    // #9: メンション先メッセージ自体が消えていれば死リンクなので消す。
    groupMessageIds.length
      ? prisma.groupMessage.findMany({ where: { id: { in: groupMessageIds } }, select: { id: true } })
      : [],
    likeReactionNotifs.length
      ? prisma.postReaction.findMany({
          where: {
            postId: { in: Array.from(new Set(likeReactionNotifs.map((n) => n.entityId as string))) },
            userId: { in: Array.from(new Set(likeReactionNotifs.map((n) => n.actorId as string))) },
          },
          select: { userId: true, postId: true, emoji: true },
        })
      : [],
    repostNotifs.length
      ? prisma.repost.findMany({
          where: {
            postId: { in: Array.from(new Set(repostNotifs.map((n) => n.entityId as string))) },
            userId: { in: Array.from(new Set(repostNotifs.map((n) => n.actorId as string))) },
          },
          select: { userId: true, postId: true },
        })
      : [],
  ]);
  const postById = new Map(posts.map((p) => [p.id, p] as [string, typeof p]));
  const gameById = new Map(games.map((g) => [g.id, g] as [string, typeof g]));
  const groupIdSet = new Set(groups.map((g) => g.id));
  const myGroupIdSet = new Set(groupMemberships.map((m) => m.conversationId));
  const groupMessageIdSet = new Set(groupMessages.map((m) => m.id));
  const heartSet = new Set(reactionRows.filter((r) => r.emoji === "❤️").map((r) => `${r.userId}:${r.postId}`));
  const otherReactionSet = new Set(reactionRows.filter((r) => r.emoji !== "❤️").map((r) => `${r.userId}:${r.postId}`));
  const repostSet = new Set(repostRows.map((r) => `${r.userId}:${r.postId}`));
  const staleIds = recent
    .filter((n) => {
      if (GROUP_TYPES.has(n.type) && n.entityId) {
        if (!groupIdSet.has(n.entityId) || !myGroupIdSet.has(n.entityId)) return true;
        if (n.type === "group_message" && n.messageId && !groupMessageIdSet.has(n.messageId)) return true;
        return false;
      }
      if (n.type === "game_hosted" && n.entityId) {
        const g = gameById.get(n.entityId);
        return !g || g.status === "finished" || g.status === "cancelled";
      }
      if (!isPostLinked(n)) return false;
      const post = postById.get(n.entityId as string);
      if (!post) return true;
      if (n.type === "like" && n.actorId && !heartSet.has(`${n.actorId}:${n.entityId}`)) return true;
      if (n.type === "reaction" && n.actorId && !otherReactionSet.has(`${n.actorId}:${n.entityId}`)) return true;
      if (n.type === "repost" && n.actorId) {
        const isQuotePost = post.authorId === n.actorId && !!post.quotePostId;
        if (!repostSet.has(`${n.actorId}:${n.entityId}`) && !isQuotePost) return true;
      }
      return false;
    })
    .map((n) => n.id);
  if (staleIds.length > 0) {
    await prisma.notification.deleteMany({ where: { id: { in: staleIds } } }).catch(() => {});
  }
}

export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  const { searchParams } = new URL(req.url);
  // 2026-12-07 連続スイープ 1541 #1: バッジ用 ?count=1 は一覧と別バケット
  // (notifications-count: 60回/分) にする。従来は一覧と同じ 30回/分
  // バケットを共有し、レート制限チェックが 30 秒キャッシュの参照より先に
  // 走ったため、キャッシュヒットでも枠を消費し、通知バースト時にバッジが
  // 固まって一覧まで 429 になっていた。キャッシュヒット時は制限チェック
  // 自体を素通りし、枠を消費しない。
  // 軽量カウント: バッジ表示のためだけに未読件数を返す (?count=1)。
  // 一覧の全文取得（50件＋アクター include＋追加4クエリ）を使わない。
  // 30 秒キャッシュ済み (countUnreadNotificationsCached)。
  if (searchParams.get("count") === "1") {
    const cached = getCachedNotificationCount(me);
    if (cached !== null) {
      return NextResponse.json({ count: cached });
    }
    if (isRateLimited(`notifications-count:${me}`, 60, 60_000)) {
      return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
    }
    const count = await countUnreadNotificationsCached(me, () => countUnreadNotifications(me));
    return NextResponse.json({ count });
  }
  // INPUT #11: 一覧は最大 50 件＋追加クエリのため 30回/分 (2026-12-07
  // 軽量化C班: 既定 200→50 件)。
  if (isRateLimited(`notifications:${me}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  // 絞り込み: ?type=mention,like のようにカンマ区切りで種類を指定、
  // ?unread=1 で未読のみ。グループ化・並び替えの後に適用する。
  const typeParam = searchParams.get("type");
  const unreadOnly = searchParams.get("unread") === "1";
  const types = typeParam
    ? new Set(typeParam.split(",").map((t) => t.trim()).filter(Boolean))
    : null;

  // 2026-11-21 B2 (0741 #3): 複合カーソル (createdAt, id) でページングする。
  // cursor が無ければ先頭ページ。comment 行は取得から除外する (#1)。
  // 2026-11-29 連続スイープ 0741 #13: ?limit= を読んで取得件数に反映する。
  // 従来は limit を黙って無視し、常に 200 件窓で取っていた（?limit=5 で
  // 43 件返ることがライブで確認された）。
  // 2026-12-07 軽量化C班: 既定の窓を 200→50 件にする。通知一覧は
  // カーソルページング＋「もっと見る」で続きが読めるため、初回は 50 件で
  // 十分。従来は初回から 200 行を描画し、ペイロードと DOM が重かった。
  // 1〜50 にクランプする。返信グループの take も同じ窓に合わせる
  // （指定が無ければ従来どおり 50 件）。
  const rawLimit = Number(searchParams.get("limit"));
  const pageSize = Number.isFinite(rawLimit) && searchParams.get("limit") !== null
    ? Math.max(1, Math.min(Math.floor(rawLimit) || 5, 50))
    : 50;
  const cursorParam = searchParams.get("cursor");
  const cursorIdParam = searchParams.get("cursorId") || "";
  const cursorDate = cursorParam && !Number.isNaN(Date.parse(cursorParam)) ? new Date(cursorParam) : null;
  // 2026-11-29 連続スイープ 2341 N3: cursor 付きで解析不能なら 400 を返す。
  // 従来は黙って 1 ページ目から返し直していた（1541 #29 と同じ対応）。
  if (cursorParam && Number.isNaN(Date.parse(cursorParam))) {
    return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  }
  // 2026-12-14 連続スイープ 2341 #13: cursorId だけの指定 (cursor 無し・
  // 空文字含む) は replyCursorId 単独と同じく 400。従来は無言で無視され
  // 先頭ページが返っていた。
  if (!cursorParam && cursorIdParam) {
    return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  }
  // 2026-12-10 連続スイープ 0741 #14: 返信グループ専用カーソル
  // (?replyCursor=ISO日時・?replyCursorId=postId)。通知行のカーソルとは
  // 独立に進む。空文字で送られた場合はクライアントがその側を読み切った
  // 合図。cursor と同じく解析不能な日時や replyCursorId だけの指定は 400。
  const replyCursorParam = searchParams.get("replyCursor");
  const replyCursorIdParam = searchParams.get("replyCursorId") || "";
  const hasReplyCursorParam = searchParams.has("replyCursor");
  const replyCursorDate =
    replyCursorParam && !Number.isNaN(Date.parse(replyCursorParam)) ? new Date(replyCursorParam) : null;
  if (replyCursorParam && Number.isNaN(Date.parse(replyCursorParam))) {
    return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  }
  if (!replyCursorParam && replyCursorIdParam) {
    return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  }
  // 通知行のカーソルが空文字で送られた場合は、クライアントが通知行を
  // 読み切った合図のため通知行は返さない (返信グループだけ進める)。
  // ?cursor= なし (先頭ページ) とは別扱い。
  const rowsCursorExhausted = searchParams.has("cursor") && !cursorParam;
  // 返信グループのカーソルが空文字で送られた場合は、クライアントが
  // 返信グループを読み切った合図のため返信グループは返さない。
  const replyCursorExhausted = hasReplyCursorParam && !replyCursorParam;
  // 2026-11-22 1541 #9: 種別タブ (?type=) は DB 側で絞る。従来は 200 件窓を
  // 取ってから JS で絞っていたため、窓外にしか該当行がないと「まだありません」
  // と誤表示された。返信グループは別テーブルから付けるため、type=comment
  // でも返信グループはそのまま付く (JS 側のフィルタは安全網として残す)。
  // 2026-12-09 連続スイープ 0741 #1: この findMany は select が無く
  // include: { actor } のみのため、messageId を含む全スカラー列が返る。
  // linkFor が ?message= を付けるのに使う。select を付ける場合は
  // messageId を必ず含めること (countUnreadNotifications 側の select
  // だけでは一覧に出ない)。
  // 2026-12-12 連続スイープ 0741 #3: 1窓分の取得＋陳腐化フィルタ＋
  // グループ組み立てをヘルパーに切り出し、窓が陳腐化行だけで埋まった
  // ときは次窓も取って out が埋まるまで進める (下のループ・最大5窓)。
  // カーソルは最後に調べた生の行から作る (フィルタ後の末尾行をカーソル
  // にすると、全行陳腐化の窓で続きが読めなくなるため)。
  // 返信グループのカーソル条件 (replyCursorWhere) は元の cursorDate の
  // ままにし、リトライで返信グループが飛ばないようにする。
  // rowsCursorExhausted (cursor 空文字＝読み切り合図) は初回呼び出し
  // だけに適用する (&& !cDate)。
  async function loadPage(cDate: Date | null, cId: string) {
    const notifs = await prisma.notification.findMany({
      where: {
        recipientId: me,
        // 2026-12-10 0741 #14: 通知行を読み切った合図 (cursor 空文字) の
        // ときは通知行を返さない (返信グループだけ進める)。
        ...(rowsCursorExhausted && !cDate ? { id: { in: [] } } : {}),
        type: types ? { in: Array.from(types) } : { not: "comment" },
        // 2026-11-28 日次 #2: unread=1 のとき DB 側で read:false を絞る。
        // 従来は 200 件取ってから JS で絞っていたため、窓の外にしか未読が
        // 無いと「未読の通知はありません」と誤表示された（JS 側の
        // フィルタは安全網として残す）。
        ...(unreadOnly ? { read: false } : {}),
        ...(cDate
          ? {
              OR: [
                { createdAt: { lt: cDate } },
                ...(cId ? [{ createdAt: cDate, id: { lt: cId } }] : []),
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: pageSize,
      include: {
        actor: {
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
      },
    });
    // 2026-12-10 連続スイープ 0941 #1: デッド comment 行の掃除は GET から
    // 削除した (状態変更 GET は CSRF に晒される。middleware の Origin
    // チェックは GET を除外するため、他サイトの <img> 読み込みでも
    // 自分の通知行が消えてしまう)。掃除は PATCH (すべて既読) 側で行う。

    // 投稿系の通知は、元ツイート削除 or いいね/リポスト取り消し済みなら除外する
    // (チャンネル@メンションは entityId がチャンネルIDのため対象外)。
    // 2026-12-13 連続スイープ 1541 #3: announcement も投稿紐付けにする
  // (entityId=投稿ID。削除・公開範囲縮小で見られなくなった行を弾く)。
  const POST_LINKED_TYPES = new Set(["like", "reaction", "repost", "mention", "post", "announcement"]);
    const isPostLinked = (n: { type: string; entityId: string | null; serverId?: string | null }) =>
      POST_LINKED_TYPES.has(n.type) && !!n.entityId && !(n.type === "mention" && n.serverId);
    const postLinked = notifs.filter(isPostLinked);
    const entityIds = Array.from(new Set(postLinked.map((n) => n.entityId as string)));

    type NotificationPost = { id: string; authorId: string; quotePostId: string | null; visibility: string; author?: { isPrivate: boolean } | null };
    const existingPosts: NotificationPost[] = entityIds.length
      ? await prisma.post.findMany({
          where: { id: { in: entityIds } },
          select: { id: true, authorId: true, quotePostId: true, visibility: true, author: { select: { isPrivate: true } } },
        })
      : [];
    const postById = new Map<string, NotificationPost>(existingPosts.map((p) => [p.id, p]));

    // 2026-11-22 0741 #9: 削除済みグループへの招待／任命／解任行は一覧で
    // 陳腐化として消す（削除・キック・退出時の掃除で残った分も拾う）。
    const groupNotifs = notifs.filter(
      (n) => (n.type === "group_invite" || n.type === "group_admin_promoted" || n.type === "group_admin_demoted" || n.type === "group_owner_transferred") && n.entityId
    );
    const groupIds = Array.from(new Set(groupNotifs.map((n) => n.entityId as string)));
    const existingGroups = groupIds.length
      ? await prisma.groupConversation.findMany({ where: { id: { in: groupIds } }, select: { id: true } })
      : [];
    const existingGroupIds = new Set(existingGroups.map((g) => g.id));

    // 2026-11-22 0741 #16: 鍵アカ化＋フォロー解除で見られなくなった投稿への
    // メンション行は一覧で陳腐化として消す。
    // 2026-11-23 設定班 0741 #1: post 型 (購読通知) にも同じチェックを広げる。
    const mentionPostNotifs = postLinked.filter((n) => (n.type === "mention" || n.type === "post" || n.type === "repost" || n.type === "announcement") && !n.serverId);
    const privateMentionAuthorIds = Array.from(
      new Set(
        mentionPostNotifs
          .map((n) => postById.get(n.entityId as string))
          .filter((p) => p?.author?.isPrivate && p.authorId !== me)
          .map((p) => p!.authorId)
      )
    );
    const followedMentionAuthors = new Set<string>();
    if (privateMentionAuthorIds.length > 0) {
      const follows = await prisma.follow.findMany({
        where: { followerId: me, followingId: { in: privateMentionAuthorIds } },
        select: { followingId: true },
      });
      for (const f of follows) followedMentionAuthors.add(f.followingId);
    }

    // 2026-11-28 0741 #9: 公開→フォロワー限定への編集で見られなくなった
    // 投稿への mention/post 行は陳腐化として消す (カウント側と同じ判定)。
    // visibility が public の投稿は判定不要のため、非 public の行がある
    // ときだけフォロー関係を取得する。
    let unviewablePostIds = new Set<string>();
    {
      const needVisibilityCheck = mentionPostNotifs.some((n) => {
        const p = postById.get(n.entityId as string);
        return !!p && p.visibility && p.visibility !== "public";
      });
      if (needVisibilityCheck) {
        const [followingIds, closeFriendOwnerIds, meRow] = await Promise.all([
          getFollowingIds(me),
          getCloseFriendOwnerIds(me),
          prisma.user.findUnique({ where: { id: me }, select: { isAdmin: true } }),
        ]);
        for (const n of mentionPostNotifs) {
          const p = postById.get(n.entityId as string);
          if (!p) continue;
          if (!canViewPost({ meId: me, isAdmin: !!meRow?.isAdmin, authorId: p.authorId, visibility: p.visibility, followingIds, closeFriendOwnerIds })) {
            unviewablePostIds.add(n.entityId as string);
          }
        }
      }
    }

    const likeReactionNotifs = postLinked.filter((n) => (n.type === "like" || n.type === "reaction") && n.actorId);
    const reactionRows = likeReactionNotifs.length
      ? await prisma.postReaction.findMany({
          where: {
            postId: { in: Array.from(new Set(likeReactionNotifs.map((n) => n.entityId as string))) },
            userId: { in: Array.from(new Set(likeReactionNotifs.map((n) => n.actorId as string))) },
          },
          select: { userId: true, postId: true, emoji: true },
        })
      : [];
    const heartSet = new Set(reactionRows.filter((r) => r.emoji === "❤️").map((r) => `${r.userId}:${r.postId}`));
    const otherReactionSet = new Set(reactionRows.filter((r) => r.emoji !== "❤️").map((r) => `${r.userId}:${r.postId}`));

    const repostNotifs = postLinked.filter((n) => n.type === "repost" && n.actorId);
    const repostRows = repostNotifs.length
      ? await prisma.repost.findMany({
          where: {
            postId: { in: Array.from(new Set(repostNotifs.map((n) => n.entityId as string))) },
            userId: { in: Array.from(new Set(repostNotifs.map((n) => n.actorId as string))) },
          },
          select: { userId: true, postId: true },
        })
      : [];
    const repostSet = new Set(repostRows.map((r) => `${r.userId}:${r.postId}`));

    // 伝言ゲームの開催通知 (game_hosted): DB 行には channelId が無いため、
    // 遷移先 (?game= 付きチャンネル URL) のために Game から一括で補完する。
    const hostedNotifs = notifs.filter((n) => n.type === "game_hosted" && n.entityId);
    const hostedGameIds = Array.from(new Set(hostedNotifs.map((n) => n.entityId as string)));
    const hostedGames = hostedGameIds.length
      ? await prisma.game.findMany({
          where: { id: { in: hostedGameIds } },
          select: { id: true, channelId: true, status: true },
        })
      : [];
    const hostedChannelByGameId = new Map(hostedGames.map((g) => [g.id, g.channelId]));
    const hostedGameById = new Map(hostedGames.map((g) => [g.id, g]));

    // 2026-11-21 B2 (daily #5): サーバー退出/キック/チャンネル削除後も残る
    // チャンネルメンション通知を弾く (メンバーシップ＋チャンネル存在を確認)。
    const channelMentionNotifs = notifs.filter((n) => n.type === "mention" && n.serverId && n.entityId);
    const mentionServerIds = Array.from(new Set(channelMentionNotifs.map((n) => n.serverId as string)));
    const mentionChannelIds = Array.from(new Set(channelMentionNotifs.map((n) => n.entityId as string)));
    // 2026-12-13 連続スイープ 1541 #4: 集計側と同じく canViewChannel でも
    // 判定する (非公開チャンネルの閲覧権限を失った行を一覧に残さない)。
    const [myMemberships, existingChannels] = await Promise.all([
      mentionServerIds.length
        ? prisma.serverMember.findMany({
            where: { userId: me, serverId: { in: mentionServerIds } },
            select: { id: true, serverId: true, server: { select: { ownerId: true } }, roles: { select: { role: { select: { id: true, permissions: true } } } } },
          })
        : [],
      mentionChannelIds.length
        ? prisma.channel.findMany({
            where: { id: { in: mentionChannelIds } },
            select: { id: true, serverId: true, isPrivate: true, allowedRoles: { select: { roleId: true, canView: true } }, allowedMembers: { select: { serverMemberId: true, canView: true } } },
          })
        : [],
    ]);
    const memberByServerId = new Map<string, any>(myMemberships.map((m: any) => [m.serverId, m] as [string, any]));
    const channelById = new Map<string, any>(existingChannels.map((c: any) => [c.id, c] as [string, any]));
    const canViewMentionChannel = (channelId: string) => {
      const ch: any = channelById.get(channelId);
      const m: any = ch ? memberByServerId.get(ch.serverId) : undefined;
      if (!ch || !m) return false;
      return canViewChannel(ch, { isOwner: m.server.ownerId === me, roles: m.roles.map((r: any) => r.role), serverMemberId: m.id });
    };

    // 2026-12-13 連続スイープ 2341 #23: Webhook メッセージ由来の
    // メンション行は、一覧でも作成者本人ではなく Webhook の表示名・
    // アバターで出す (バナー側の actorOverride と揃える。通知行自体は
    // actorId=作成者のままなので messageId から引く)。
    {
      const webhookMsgIds = Array.from(
        new Set(notifs.map((n) => n.messageId).filter((id): id is string => !!id))
      );
      if (webhookMsgIds.length > 0) {
        const webhookMsgs = await prisma.channelMessage.findMany({
          where: { id: { in: webhookMsgIds }, webhookName: { not: null } },
          select: { id: true, webhookName: true, webhookAvatarUrl: true },
        });
        const webhookByMsgId = new Map(webhookMsgs.map((m) => [m.id, m]));
        for (const n of notifs) {
          const wm = n.messageId ? webhookByMsgId.get(n.messageId) : undefined;
          if (wm && n.actor) {
            n.actor = {
              ...n.actor,
              displayName: wm.webhookName as string,
              avatarUrl: wm.webhookAvatarUrl ?? n.actor.avatarUrl,
            };
          }
        }
      }
    }

    const staleIds: string[] = [];
    const liveNotifs = notifs.filter((n) => {
      // 2026-11-22 0741 #9: 削除済みグループへの招待／任命／解任行は陳腐化として消す。
      if (
        (n.type === "group_invite" || n.type === "group_admin_promoted" || n.type === "group_admin_demoted" || n.type === "group_owner_transferred") &&
        n.entityId &&
        !existingGroupIds.has(n.entityId)
      ) {
        staleIds.push(n.id);
        return false;
      }
      // 2026-11-21 B2 (daily #4): 終了・キャンセル済み (または削除済み) の
      // ゲームの開催通知は陳腐化として消す.
      if (n.type === "game_hosted" && n.entityId) {
        const g = hostedGameById.get(n.entityId);
        if (!g || g.status === "finished" || g.status === "cancelled") {
          staleIds.push(n.id);
          return false;
        }
      }
      if (!POST_LINKED_TYPES.has(n.type) || !n.entityId) return true;
      // チャンネル@メンション (serverId 付き) は entityId がチャンネルIDのため
      // 投稿存在チェックの対象外。対象にすると一覧を開いた瞬間に DB から消える。
      if (n.type === "mention" && n.serverId) {
        // メンバーでなくなったサーバー・削除されたチャンネルへの
        // メンションは陳腐化として消す (daily #5)。
        if (n.entityId && !canViewMentionChannel(n.entityId)) {
          staleIds.push(n.id);
          return false;
        }
        return true;
      }
      const post = postById.get(n.entityId);
      if (!post) {
        staleIds.push(n.id); // ツイートが削除されている
        return false;
      }
      // 2026-11-22 0741 #16: 投稿者が鍵アカ化し、受信者がフォロー解除した
      // 投稿へのメンション行は開けないため陳腐化として消す。
      // 2026-11-23 設定班 0741 #1: post 型 (購読通知) も同じく消す。
      if (
        (n.type === "mention" || n.type === "post" || n.type === "repost" || n.type === "announcement") &&
        !n.serverId &&
        post.author?.isPrivate &&
        post.authorId !== me &&
        !followedMentionAuthors.has(post.authorId)
      ) {
        staleIds.push(n.id);
        return false;
      }
      // 2026-11-28 0741 #9: 公開→フォロワー限定への編集で見られなく
      // なった投稿への mention/post 行は陳腐化として消す。
      if ((n.type === "mention" || n.type === "post" || n.type === "repost" || n.type === "announcement") && !n.serverId && unviewablePostIds.has(n.entityId as string)) {
        staleIds.push(n.id);
        return false;
      }
      if (n.type === "like" && n.actorId && !heartSet.has(`${n.actorId}:${n.entityId}`)) {
        staleIds.push(n.id); // いいねが取り消されている
        return false;
      }
      if (n.type === "reaction" && n.actorId && !otherReactionSet.has(`${n.actorId}:${n.entityId}`)) {
        staleIds.push(n.id); // リアクションが取り消されている
        return false;
      }
      if (n.type === "repost" && n.actorId) {
        const reposted = repostSet.has(`${n.actorId}:${n.entityId}`);
        const isQuotePost = post.authorId === n.actorId && !!post.quotePostId; // 引用リポストは投稿自体が生きていればOK
        if (!reposted && !isQuotePost) {
          staleIds.push(n.id); // リポストが取り消されている
          return false;
        }
      }
      return true;
    });

    // 2026-12-10 連続スイープ 0941 #1: 陳腐化した行の削除は GET から削除した
    // (状態変更 GET は CSRF に晒される)。一覧では表示から弾くだけにし、
    // 実際の削除は PATCH (すべて既読) 側の掃除で行う。

    // 2026-11-21 B2 (0741 #3): 返信グループは別テーブルでカーソルを持てないため
    // 先頭ページにだけ載せていたが、2026-12-07 2341 #10 で2ページ目以降も
    // lastSeenAt カーソルで返すようにした（下の where の cursorDate 条件）。
    // 2026-11-22 1541 #16: 返信グループも 50 件で打ち切る。従来は無制限で、
    // 返信の多いユーザーの初回ページが重かった。
    // 2026-12-07 連続スイープ 2341 #10: 2ページ目以降も返信グループを返す。
    // カーソル（通知行と同じ cursor 日時）より古い lastSeenAt の行だけを
    // 取る。type=comment 絞り込み時は通知行が死にコードのため nextCursor
    // も返信グループ側から作る（下の lastRow フォールバック）。
    // 2026-12-10 連続スイープ 0741 #14: 返信グループ専用の複合カーソル
    // (lastSeenAt, postId) でページングし、通知行のカーソルと分離する。
    // 従来は通知行と同じ cursor 日時で lastSeenAt < cursorDate だけを見て
    // いたため、通知行の窓が満杯のときに 51 件目以降の返信グループが
    // 1ページ目 (take 50 の打ち切り) にも 2ページ目以降 (< cursorDate)
    // にも入らず到達不能になっていた。replyCursor 空文字はクライアントが
    // 返信グループを読み切った合図のため空を返す。replyCursor 未指定＋
    // cursor 付きは旧クライアント互換 (通知行カーソルでの lastSeenAt <
    // cursorDate)。同ミリ秒の境界は postId の tiebreak で拾う
    // (orderBy にも postId desc を足す)。
    const replyTake = Math.min(50, pageSize);
    const replyCursorWhere: any = replyCursorExhausted
      ? { id: { in: [] } }
      : hasReplyCursorParam && replyCursorDate
        ? replyCursorIdParam
          ? { OR: [{ lastSeenAt: { lt: replyCursorDate } }, { lastSeenAt: replyCursorDate, postId: { lt: replyCursorIdParam } }] }
          : { lastSeenAt: { lt: replyCursorDate } }
        : !hasReplyCursorParam && cursorDate
          ? { lastSeenAt: { lt: cursorDate } }
          : {};
    // 2026-12-11 連続スイープ 0741 #6: 種類フィルターで comment を含まない
    // ときは返信グループを取得しない。従来は out から落とすのに
    // nextReplyCursor だけ返し続け、「もっと見る」を押しても何も増えない
    // 空ページが続いた。取得しないことで lastReply/lastReplyGroup も
    // null になり、nextCursor の返信グループ由来のフォールバックも消える。
    const includeReplyGroups = !types || types.has("comment");
    const replyGroups = includeReplyGroups
      ? await prisma.postReplyNotifState.findMany({
      // 2026-11-28 日次 #2: unread=1 のとき返信グループも DB 側で未読だけにする.
      where: { userId: me, ...(unreadOnly ? { read: false } : {}), ...replyCursorWhere },
      orderBy: [{ lastSeenAt: "desc" }, { postId: "desc" }],
      take: replyTake,
      include: {
        post: {
          select: {
            id: true,
            content: true,
            createdAt: true,
            // 2026-11-21: ゴミ箱の投稿への返信グループを弾くため。
            deletedAt: true,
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
          },
        },
      },
    })
      : [];

    // postReplyNotifState は lastActorName (文字列)しか持っておらず、これまで
    // 通知一覧では最後にリプライしたユーザーのアイコン・認証マークが表示できていなかった
    // (Xcordアカウントの返信通知でアイコン・認証マークが出ない不具合の原因)。
    // lastActorId から実際のユーザー情報をまとめて引いて補完する。
    const replyActorIds = Array.from(
      new Set(replyGroups.map((r) => r.lastActorId).filter((id): id is string => !!id))
    );
    const replyActors = replyActorIds.length
      ? await prisma.user.findMany({
          where: { id: { in: replyActorIds } },
          select: {
            id: true,
            username: true,
            displayName: true,
            avatarUrl: true,
            isPrivate: true,
            isVerified: true,
            isAdmin: true,
          },
        })
      : [];
    const replyActorById = new Map(replyActors.map((a) => [a.id, a]));

    // 2026-12-06 日次 #6: 返信グループのプレビューは返信先の自分の投稿文ではなく
    // 最新の返信文にする。各グループの最新返信（parentId = 対象投稿）を
    // createdAt desc で取り、グループごとに最初の 1 本だけ使う。
    // 2026-12-10 連続スイープ 2341 #4: プレビューはグループ作成・加算と
    // 同じブロック/ミュート除外を通す。従来は最新返信を作者フィルタなしで
    // 取っていたため、ミュートした相手が再返信すると通知は増えないのに
    // 一覧のプレビューだけその相手の文面に差し替わっていた。削除済み返信も
    // 弾く（無ければ親投稿文へのフォールバックが走る）。除外対象ばかりで
    // 500 件に収まらないグループは親投稿文にフォールバックする。
    const latestReplyByPost = new Map<string, string>();
    // 2026-12-13 連続スイープ 1541 #2: プレビュー・actor は閲覧可能な
    // 最新返信から取る。限定返信 (self/対象外close/鍵アカ) の本文・
    // 投稿者が親投稿者へ漏れていた。
    const latestViewableReplyByPost = new Map<string, { content: string; author: any }>();
    const postsWithAnyReply = new Set<string>();
    if (replyGroups.length) {
      const postIds = replyGroups.map((r) => r.postId);
      const [blockedByMe, blockedMe, mutedByMe, followingIds, closeFriendOwnerIds, meRow] = await Promise.all([
        prisma.block.findMany({ where: { blockerId: me }, select: { blockedId: true } }),
        prisma.block.findMany({ where: { blockedId: me }, select: { blockerId: true } }),
        prisma.mute.findMany({ where: { muterId: me }, select: { mutedId: true } }),
        getFollowingIds(me),
        getCloseFriendOwnerIds(me),
        prisma.user.findUnique({ where: { id: me }, select: { isAdmin: true } }),
      ]);
      const excludedReplyAuthorIds = new Set([
        ...blockedByMe.map((b) => b.blockedId),
        ...blockedMe.map((b) => b.blockerId),
        ...mutedByMe.map((m) => m.mutedId),
      ]);
      const replies = await prisma.post.findMany({
        where: {
          parentId: { in: postIds },
          deletedAt: null,
          authorId: { notIn: Array.from(excludedReplyAuthorIds) },
        },
        select: {
          parentId: true, content: true, createdAt: true, authorId: true, visibility: true,
          author: { select: { id: true, username: true, displayName: true, avatarUrl: true, isPrivate: true, isVerified: true, isAdmin: true } },
        },
        orderBy: { createdAt: "desc" },
        take: 500,
      });
      for (const r of replies) {
        if (!r.parentId) continue;
        postsWithAnyReply.add(r.parentId);
        if (latestViewableReplyByPost.has(r.parentId)) continue;
        const viewable =
          canViewPost({ meId: me, isAdmin: !!meRow?.isAdmin, authorId: r.authorId, visibility: r.visibility, followingIds, closeFriendOwnerIds }) &&
          (!r.author?.isPrivate || r.authorId === me || !!meRow?.isAdmin || followingIds.has(r.authorId));
        if (!viewable) continue;
        if (r.content) latestReplyByPost.set(r.parentId, r.content);
        latestViewableReplyByPost.set(r.parentId, { content: r.content, author: r.author });
      }
    }

    const groups: any[] = [];
    const groupIndex = new Map<string, number>();

    for (const n of liveNotifs) {
      const groupable = n.type === "like" || n.type === "reaction";
      if (n.type === "comment") continue;
      const key = groupable ? `${n.type}:${n.entityId}` : null;
      if (key && groupIndex.has(key)) {
        const g = groups[groupIndex.get(key)!];
        g.actors.push(n.actor);
        g.count += 1;
        if (!n.read) g.read = false;
        continue;
      }
      const g = {
        ...n,
        // game_hosted のみ Game から補完した channelId を付ける (遷移先用)。
        ...(n.type === "game_hosted" ? { channelId: hostedChannelByGameId.get(n.entityId as string) ?? null } : {}),
        // 2026-11-22 0741 #15: 引用の repost 行は「引用しました」と表示する
        // ため、引用かどうかをクライアントへ渡す（引用元＝自分の投稿を
        // actor 自身が quotePostId 付きで投稿した場合）。
        ...(n.type === "repost" && n.entityId
          ? {
              isQuote: (() => {
                const p = postById.get(n.entityId as string);
                return !!p && p.authorId === n.actorId && !!p.quotePostId;
              })(),
            }
          : {}),
        actors: [n.actor],
        count: 1,
        _kind: n.type === "mention" ? "mention" : n.type,
      };
      groups.push(g);
      if (key) groupIndex.set(key, groups.length - 1);
    }

    for (const r of replyGroups) {
      // 2026-11-21: ゴミ箱の投稿への返信グループは表示しない
      // (投稿本文のプレビューが通知一覧に漏れるため)。
      if (!r.post || (r.post as any).deletedAt) continue;
      // 閲覧可能な返信がある場合はその投稿者を actor にする。返信はあるが
      // どれも閲覧不可なら actor も出さない (限定返信の投稿者を漏らさない)。
      // 返信が1件も残っていない場合だけ従来の lastActor にフォールバックする。
      const viewableReply = latestViewableReplyByPost.get(r.postId);
      const fullActor = r.lastActorId ? replyActorById.get(r.lastActorId) : null;
      const actor = viewableReply
        ? viewableReply.author
        : postsWithAnyReply.has(r.postId)
          ? null
          : fullActor || (r.lastActorName ? { displayName: r.lastActorName } : null);
      groups.push({
        _kind: "reply-group",
        type: "comment",
        recipientId: me,
        entityId: r.postId,
        post: r.post,
        // 2026-12-06 日次 #6: プレビューは最新の返信文。返信が残っていない
        // （削除済み等）ときだけ従来どおり自分の投稿文にフォールバックする。
        preview: latestReplyByPost.get(r.postId)?.slice(0, 140) ?? (r.post?.content ? r.post.content.slice(0, 140) : null),
        actors: actor ? [actor] : [],
        count: r.count,
        lastSeenAt: r.lastSeenAt,
        read: r.read,
        createdAt: r.lastSeenAt,
      });
    }

    groups.sort((a, b) => {
      const ta = new Date(a.lastSeenAt || a.createdAt).getTime();
      const tb = new Date(b.lastSeenAt || b.createdAt).getTime();
      return tb - ta;
    });

    let out = groups;
    if (types) out = out.filter((g: any) => types.has(g.type));
    if (unreadOnly) out = out.filter((g: any) => !g.read);
    // 2026-11-21 B2 (0741 #3): 窓が満杯なら続きがある。
    // 次ページのカーソルは窓の最後の行にする (返したグループはすべて
    // 窓内に収まるため、途中で切って取りこぼす心配がない)。
    // 2026-11-29 0741 #13: 窓の大きさは pageSize（?limit= 指定時はその値）。
    const lastRow = notifs.length >= pageSize ? notifs[notifs.length - 1] : null;
    // 2026-12-07 連続スイープ 2341 #10: 通知行の窓が埋まらなかった（特に
    // type=comment 絞り込み時は comment 行が死にコードで out が返信グループ
    // だけになる）場合、返信グループ側の末尾からも nextCursor を作る。
    // 返信グループが take 分埋まっているときだけ続きがあるとみなす。
    const lastReply = !lastRow && replyGroups.length >= replyTake ? replyGroups[replyGroups.length - 1] : null;
    // 2026-12-10 連続スイープ 0741 #14: 返信グループ専用カーソル
    // (nextReplyCursor=lastSeenAt・nextReplyCursorId=postId)。通知行の
    // nextCursor とは独立に進む。返信グループの窓が埋まっているときだけ
    // 次ページあり。lastReply フォールバック (nextCursorId に postId) は
    // 旧クライアント互換のため残す (新クライアントは nextReplyCursor を使う)。
    const lastReplyGroup = replyGroups.length >= replyTake ? replyGroups[replyGroups.length - 1] : null;
    return {
      out,
      lastRow,
      lastReply,
      lastReplyGroup,
      windowFull: notifs.length >= pageSize,
    };
  }

  // 2026-12-12 連続スイープ 0741 #3: 窓が陳腐化行だけで埋まったら
  // 次窓も取って out が埋まるまで進める (最大5窓)。
  let out: any[] = [];
  let lastRow: any = null;
  let lastReply: any = null;
  let lastReplyGroup: any = null;
  let cDate: Date | null = cursorDate;
  let cId = cursorIdParam;
  for (let attempt = 0; attempt < 5; attempt++) {
    const page = await loadPage(cDate, cId);
    out = page.out;
    lastRow = page.lastRow;
    lastReply = page.lastReply;
    lastReplyGroup = page.lastReplyGroup;
    if (out.length > 0 || !page.windowFull) break;
    if (!page.lastRow) break;
    cDate = new Date(page.lastRow.createdAt);
    cId = page.lastRow.id;
  }
  return NextResponse.json({
    items: out,
    nextCursor: lastRow ? lastRow.createdAt.toISOString() : lastReply ? lastReply.lastSeenAt.toISOString() : null,
    nextCursorId: lastRow ? lastRow.id : lastReply ? lastReply.postId : null,
    nextReplyCursor: lastReplyGroup ? lastReplyGroup.lastSeenAt.toISOString() : null,
    nextReplyCursorId: lastReplyGroup ? lastReplyGroup.postId : null,
  });
}

export async function PATCH() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-11-28 0741 #10: 「すべて既読」も GET と同じ 30回/分に制限する。
  // 従来は制限が無く、連打で毎回 updateMany＋全端末への unread:changed が走った。
  if (isRateLimited(`notifications-patch:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  // 2026-12-13 連続スイープ 1541 #12: キャッシュ破棄は更新の後に行う。
  // 先に破棄すると、更新前に走った ?count=1 が旧件数を30秒キャッシュし
  // バッジが復活していた (世代ガードは破棄後の書込しか止められない)。
  await prisma.notification.updateMany({
    where: { recipientId: session.user.id, read: false },
    data: { read: true },
  });
  await prisma.postReplyNotifState.updateMany({
    where: { userId: session.user.id, read: false },
    // 2026-11-29 連続スイープ 2341 N1: read と一緒に count も 0 にする。
    // 従来は read だけ立て、count が残ったまま次の返信で increment され、
    // 既読済み分まで水増し表示された（1541 #38 の MentionReadState 側と同じ形）。
    data: { read: true, count: 0 },
  });
  // 2026-11-28 日次 #1: 「すべて既読」はチャンネルメンションの既読も進める。
  // 従来は Notification 行＋PostReplyNotifState だけで、MentionReadState が
  // 残り、サーバーレールの赤バッジが消えなかった。
  // 2026-11-29 連続スイープ 1541 #38: read と一緒に count も 0 にする。
  // 従来は read だけ立て、count が残ったまま次のメンションで increment
  // され、既読済み分まで水増し表示された。
  await prisma.mentionReadState.updateMany({
    where: { userId: session.user.id, read: false },
    data: { read: true, count: 0 },
  });
  // 2026-11-29 連続スイープ 0741 #11: 「すべて既読」は不在着信バッジも
  // 消す。従来は DMCallLog に触れず、該当 DM を1件ずつ開かないと
  // calleeSeenAt が立たずバッジが残り続けた。
  // 2026-12-04 1341 #3: missed だけを既読化する (read ルートと同じ)。
  // ringing に calleeSeenAt を立てると、後で missed になっても未読集計
  // (missed かつ calleeSeenAt null) から漏れてバッジが付かなくなる。
  await prisma.dMCallLog.updateMany({
    where: { toId: session.user.id, status: "missed", calleeSeenAt: null },
    data: { calleeSeenAt: new Date() },
  });
  // 2026-12-10 連続スイープ 0941 #1: GET から移した掃除。GET 内の
  // deleteMany は他サイトの <img> 読み込みでも自分の通知行を消せて
  // しまう (middleware の CSRF チェックは GET を除外するため)。
  // PATCH はユーザー操作かつ Origin チェック対象のため、ここで掃除する。
  // (a) 作成されなくなったデッド comment 行 (2026-11-21 B2 以降は作られない)。
  // 既読化が済んだのでバッジキャッシュを破棄し、全端末へ即時反映させる。
  invalidateNotificationCountCache(session.user.id);
  pushUnreadChanged([session.user.id], { kind: "notifications" });
  // 掃除はベストエフォート。失敗しても既読化済みの応答を 500 にしない
  // (2026-12-13 連続スイープ 1541 #12)。
  await prisma.notification.deleteMany({ where: { recipientId: session.user.id, type: "comment" } }).catch(() => {});
  // (b) 陳腐化した行 (最新 500 件の窓で判定。一覧・バッジ側は表示から
  // 弾いているため、ここで消えなくても見た目は変わらない)。
  await cleanupStaleNotifications(session.user.id).catch(() => {});
  return NextResponse.json({ ok: true });
}
