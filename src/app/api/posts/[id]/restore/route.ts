import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { requireAdminSession } from "@/lib/requireAdmin";
import { pushPost, pushPostReply, pushPostToUsers } from "@/lib/realtimeNotify";
import { shapePoll } from "@/lib/pollTypes";
import { applyReactionSummaries } from "@/lib/reactionSummary";
import { isRateLimited } from "@/lib/rateLimit";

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

  // 2026-12-04 連続スイープ 1141 #4: 作成時と同じく poll・quotePost も含める。
  // 無いとライブで届いた復元行だけ投票・引用枠が消える (リロードすると出る)。
  const restored = await prisma.post.update({
    where: { id: params.id },
    data: { deletedAt: null },
    include: {
      author: { select: { id: true, username: true, displayName: true, avatarUrl: true, isPrivate: true, isVerified: true, isAdmin: true } },
      _count: { select: { reposts: true, replies: true } },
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
  // 作成時と同じ形に整形する (生の poll だと件数が NaN になるため shapePoll を通す)。
  const shaped = {
    ...restored,
    quotePost: (restored as any).quotePost
      ? { ...(restored as any).quotePost, poll: (restored as any).quotePost.poll ? shapePoll((restored as any).quotePost.poll, session.user.id) : null }
      : null,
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

  // 復元をタイムラインへ即時反映する。公開投稿のみ送る
  // (pushPost / pushPostReply は鍵アカしかガードせず、限定投稿を
  // そのまま送ると timeline ルーム全員に漏れるため、ここで絞る。
  // 限定投稿は次回の取得で見られる人だけに見える)。
  // 返信の復元は詳細ページの購読に合わせ post:reply を送る。
  if (restored.visibility === "public") {
    if (restored.parentId) {
      await pushPostReply(broadcast);
    } else {
      await pushPost(broadcast);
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
    await pushPostToUsers(broadcast, [...targets.map((t) => t.followerId), restored.authorId]);
  } else if (restored.visibility === "close" && !restored.parentId) {
    // 2026-12-07 blitz 1941 #2: close 限定の復元にも配信経路を作る
    // (従来は無く、親しい友達もリロード必須だった)。送り先は親しい友達
    // 対象＋作者本人 (リポストの close 分岐と同じ)。
    const targets = await prisma.closeFriend
      .findMany({ where: { ownerId: restored.authorId }, select: { targetId: true } })
      .catch(() => [] as { targetId: string }[]);
    await pushPostToUsers(broadcast, [...targets.map((t) => t.targetId), restored.authorId]);
  } else if (restored.visibility === "self" && !restored.parentId) {
    // 2026-12-07 blitz 1941 #2: self 限定の復元は作者本人だけに送る
    // (リポストの self 分岐と同じ)。
    await pushPostToUsers(broadcast, [restored.authorId]);
  }
  return NextResponse.json({ ok: true, post: shaped });
}
