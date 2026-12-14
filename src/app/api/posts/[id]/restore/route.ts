import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { requireAdminSession } from "@/lib/requireAdmin";
import { postAudienceUserIds, pushPost, pushPostReply, pushPostReplyCount, pushPostReplyToUsers, pushPostToUsers } from "@/lib/realtimeNotify";
import { buildVisibilityWhere, getCloseFriendOwnerIds, getFollowingIds } from "@/lib/visibility";
import { shapePoll } from "@/lib/pollTypes";
import { applyReactionSummaries } from "@/lib/reactionSummary";
import { isRateLimited } from "@/lib/rateLimit";
import { hasActiveTimeout } from "@/lib/timeout";
import { canInteractWithPost, getExcludedAuthorIds } from "@/lib/postAccess";

// ゴミ箱からの復元 (2026-11-21)。投稿者本人または管理者のみ。
// deletedAt を null に戻すだけなので、公開範囲・返信・引用・投票は
// 削除前のまま完全に戻る。通知は戻らない (ゴミ箱行きのときに消している)。
export async function POST(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-04 連続スイープ 1141 #19: 復元の連打防止 (リアクション／
  // ブックマークと同じ 50回/30秒)。
  if (isRateLimited(`post-restore:${session.user.id}`, 50, 30_000)) {
    return NextResponse.json({ error: "復元が多すぎます。少し待ってください" }, { status: 429 });
  }

  // ゴミ箱の投稿は通常の取得では見えないため、deletedAt を明示して探す
  // (src/lib/prisma.ts の拡張は deletedAt を明示したクエリは素通しする)。
  const post = await prisma.post.findFirst({
    where: { id: params.id, deletedAt: { not: null } },
    include: { author: { select: { id: true, username: true, displayName: true, avatarUrl: true, isPrivate: true, isVerified: true, isAdmin: true } } },
  });
  if (!post) return NextResponse.json({ error: "ゴミ箱にこの投稿がありません" }, { status: 404 });
  // 管理者かどうかは DB で再確認する (JWT クレームは降格後も最大 30 日残る)。
  if (post.authorId !== session.user.id && !(await requireAdminSession())) {
    return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  }
  // 2026-12-13 連続スイープ 1941 #9: 復元は再公開＋ライブ配信のため、
  // 投稿作成・編集と同じくタイムアウト中はできない (従来は素通りで
  // タイムアウト中に一斉再公開できた)。判定は編集 PATCH と同じく行為者。
  if (await hasActiveTimeout(session.user.id)) {
    return NextResponse.json({ error: "タイムアウト中は復元できません" }, { status: 403 });
  }

  // 2026-12-04 連続スイープ 1141 #4: 作成時と同じく poll・quotePost も含める。
  // 無いとライブで届いた復元行だけ投票・引用枠が消える (リロードすると出る)。
  // 2026-12-13 連続スイープ 1941 #19: ゴミ箱状態遷移の CAS。deletedAt が
  // 付いている行だけを復元し、勝った側だけが配信する (2タブ同時復元の
  // 二重配信・復元と完全削除の競合を防ぐ。完全削除側も同じ条件で消す)。
  // 取得まで同じトランザクション内で行い、復元直後の再ゴミ箱化と競合しても
  // 取得結果が消えないようにする (行ロックで直列化される)。
  const restored = await prisma.$transaction(async (tx) => {
    const claimed = await tx.post.updateMany({
      where: { id: params.id, deletedAt: { not: null } },
      data: { deletedAt: null },
    });
    if (claimed.count === 0) return null;
    return tx.post.findUnique({
    where: { id: params.id },
    include: {
      author: { select: { id: true, username: true, displayName: true, avatarUrl: true, isPrivate: true, isVerified: true, isAdmin: true } },
      // 2026-12-13 連続スイープ 0341 #17: quotedBy が無く、復元配信の
      // 引用件数が常に 0 になっていた (作成・リポスト配信と同じ形にする)。
      _count: { select: { reposts: true, replies: true, quotedBy: true } },
      poll: {
        include: {
          options: { include: { _count: { select: { votes: true } } } },
          votes: { where: { userId: session.user.id }, select: { optionId: true, userId: true } },
        },
      },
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
          // 2026-12-12 連続スイープ 1941 #3: guardTimelinePost の除去判定用。
          // 無いとゴミ箱の引用先本文が復元配信でそのまま漏れる。
          deletedAt: true,
          author: { select: { id: true, username: true, displayName: true, avatarUrl: true, isPrivate: true, isVerified: true, isAdmin: true } },
          poll: {
            include: {
              options: { include: { _count: { select: { votes: true } } } },
              votes: { where: { userId: session.user.id }, select: { optionId: true, userId: true } },
            },
          },
        },
      },
    },
    });
  });
  if (!restored) return NextResponse.json({ error: "ゴミ箱にこの投稿がありません" }, { status: 404 });
  // 作成時と同じ形に整形する (生の poll だと件数が NaN になるため shapePoll を通す)。
  // 引用先が削除・限定化・鍵アカ化・ブロックで見られなくなっている
  // 場合は復元応答にも引用本文を出さない (詳細 shape と同じ。配信は
  // guardTimelinePost が非公開引用を落とす)。
  const restorerIsAdmin = session.user.isAdmin ? !!(await requireAdminSession()) : false;
  const rawQuote = (restored as any).quotePost;
  const quoteVisibleToRestorer =
    !!rawQuote &&
    !rawQuote.deletedAt &&
    (await canInteractWithPost({
      meId: session.user.id,
      isAdmin: restorerIsAdmin,
      authorId: rawQuote.authorId,
      visibility: rawQuote.visibility,
      authorPrivate: rawQuote.author?.isPrivate,
    }));
  const shaped = {
    ...restored,
    quotePost: quoteVisibleToRestorer
      ? { ...rawQuote, poll: rawQuote.poll ? shapePoll(rawQuote.poll, session.user.id) : null }
      : null,
    quoteHidden: !!(restored as any).quotePostId && !quoteVisibleToRestorer,
    poll: (restored as any).poll ? shapePoll((restored as any).poll, session.user.id) : null,
  };

  // 2026-12-07 blitz 1941 #2: 復元のライブ配信が、リポストの日次#3修正に
  // 取り残されていた。shaped に集計済み reactions を含め (無いと復元行の
  // likeCount が 0 になる。1941 #1 と同型)、followers/close の targets に
  // 作者本人を含め、self 分岐を追加する (リポスト側と同じ形)。
  await applyReactionSummaries([shaped], session.user.id);
  // 2026-12-12 連続スイープ 1941 #2: 配信は閲覧者中立にする。shaped の
  // reactions は復元者本人の reacted を含むため、そのまま全員へ送ると
  // 他人の画面でも復元者が付けたリアクションが「自分の反応」表示になる。
  // レスポンス (復元者本人) は shaped のまま、配信だけ件数のみにする。
  const broadcast = {
    ...shaped,
    reactions: ((shaped as any).reactions || []).map((r: any) => ({ ...r, reacted: false })),
    liked: false,
    reposted: false,
    bookmarked: false,
  };

  // 復元をライブ配信する。timeline ルーム全体へ送れるのは public かつ
  // 非鍵アカのものだけで、それ以外は閲覧可の層へ targeted 配信する
  // (限定投稿をそのまま送ると timeline ルーム全員に漏れるため)。
  // 2026-12-14 連続スイープ 1941 #8: 返信の復元は公開範囲によらず
  // 詳細ページへライブ配信する。従来は public 返信だけ pushPostReply
  // (鍵アカ作者は guard で落ちる) で、限定返信 (followers/close/self) は
  // 下の分岐が !parentId 条件で返信を除外していたため、誰の画面にも
  // リロードまで出なかった。閲覧可の層へ targeted 配信し、親の返信
  // 件数も同じ層＋親作者へ送る (件数は親作者から見た可視件数で数え、
  // 見られない返信の存在・数を漏らさない。限定返信の作成時と同じ)。
  if (restored.parentId) {
    const parentId = restored.parentId;
    if (restored.visibility === "public" && !restored.author?.isPrivate) {
      await pushPostReply(broadcast);
    } else {
      let audience: string[];
      if (restored.visibility === "public") {
        // 鍵アカ作者の public 返信はフォロワー＋作者本人だけが見られる。
        const followers = await prisma.follow
          .findMany({ where: { followingId: restored.authorId }, select: { followerId: true } })
          .catch(() => [] as { followerId: string }[]);
        audience = [...followers.map((f) => f.followerId), restored.authorId];
      } else {
        audience = await postAudienceUserIds(restored.authorId, restored.visibility).catch(() => [restored.authorId]);
      }
      // 復元した管理者など、閲覧可の層の外の行為者本人の画面にも届ける。
      if (!audience.includes(session.user.id)) audience.push(session.user.id);
      await pushPostReplyToUsers(broadcast, audience);
      // 親の返信件数を同じ層＋親作者へ送る。
      try {
        const parent = await prisma.post
          .findUnique({
            where: { id: parentId },
            select: { authorId: true, author: { select: { isAdmin: true } } },
          })
          .catch(() => null);
        if (parent) {
          const [followingIds, closeFriendOwnerIds, excludedAuthorIds] = await Promise.all([
            getFollowingIds(parent.authorId),
            getCloseFriendOwnerIds(parent.authorId),
            getExcludedAuthorIds(parent.authorId),
          ]);
          const visibleReplies = await prisma.post.count({
            where: {
              parentId,
              ...(parent.author?.isAdmin
                ? {}
                : {
                    AND: [
                      {
                        OR: [
                          { author: { isPrivate: false } },
                          { authorId: parent.authorId },
                          ...(followingIds.size > 0 ? [{ authorId: { in: [...followingIds] } }] : []),
                        ],
                      },
                      buildVisibilityWhere({
                        meId: parent.authorId,
                        isAdmin: false,
                        followingIds,
                        closeFriendOwnerIds,
                      }),
                      ...(excludedAuthorIds.size > 0
                        ? [{ authorId: { notIn: [...excludedAuthorIds].filter((id) => id !== parent.authorId) } }]
                        : []),
                    ],
                  }),
            },
          });
          await pushPostReplyCount(parentId, visibleReplies, {
            targetUserIds: [...audience, parent.authorId],
          });
        }
      } catch (err) {
        console.error("[post.restore reply counts] failed", err);
      }
    }
  } else if (restored.visibility === "public") {
    await pushPost(broadcast);
      // 2026-12-13 連続スイープ 0341 #16: 鍵アカの公開投稿は pushPost では
      // guardTimelinePost が落とすため、作成時・予約ワーカーと同じく
      // フォロワー＋作者本人へ targeted 配信する。
      if (restored.author?.isPrivate) {
        const targets = await prisma.follow
          .findMany({ where: { followingId: restored.authorId }, select: { followerId: true } })
          .catch(() => [] as { followerId: string }[]);
        await pushPostToUsers(broadcast, [...targets.map((t) => t.followerId), restored.authorId], { allowPrivateAuthor: true });
      }
  } else if (restored.visibility === "followers" && !restored.parentId) {
    // 2026-12-04 連続スイープ 1141 #2: フォロワー限定の復元もフォロワーの
    // `user:<id>` ルームへ個別配信する (返信の復元はホーム配信の対象外のため
    // 作成時と同じく送らない)。
    // 2026-12-07 blitz 1941 #2: targets に作者本人を含める (従来は本人の
    // ホームにリロードまで行が出なかった。リポストの日次#3と同じ)。
    const targets = await prisma.follow
      .findMany({ where: { followingId: restored.authorId }, select: { followerId: true } })
      .catch(() => [] as { followerId: string }[]);
    // 2026-12-13 連続スイープ 0341 #16: 送り先は DB のフォロワーで検証済み
    // のため、鍵アカ作者でも落とさず送る (作成時の followers 分岐と同じ)。
    await pushPostToUsers(broadcast, [...targets.map((t) => t.followerId), restored.authorId], { allowPrivateAuthor: true });
  } else if (restored.visibility === "close" && !restored.parentId) {
    // 2026-12-07 blitz 1941 #2: close 限定の復元にも配信経路を作る
    // (従来は無く、親しい友達もリロード必須だった)。送り先は親しい友達
    // 対象＋作者本人 (リポストの close 分岐と同じ)。
    // 鍵アカ作者は親しい友達∩フォロワーのみ (作成時と同じ)。
    const targets = await postAudienceUserIds(restored.authorId, "close").catch(() => [restored.authorId]);
    // 2026-12-13 連続スイープ 0341 #16: 鍵アカ作者の close 復元も落とさず送る。
    await pushPostToUsers(broadcast, targets, { allowPrivateAuthor: true });
  } else if (restored.visibility === "self" && !restored.parentId) {
    // 2026-12-07 blitz 1941 #2: self 限定の復元は作者本人だけに送る
    // (リポストの self 分岐と同じ)。
    // 2026-12-13 連続スイープ 0341 #16: 鍵アカ作者の self 復元も落とさず送る。
    await pushPostToUsers(broadcast, [restored.authorId], { allowPrivateAuthor: true });
  }
  return NextResponse.json({ ok: true, post: shaped });
}
