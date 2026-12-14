import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canInteractWithPost, getExcludedAuthorIds } from "@/lib/postAccess";
import { buildVisibilityWhere, getCloseFriendOwnerIds, getFollowingIds } from "@/lib/visibility";
import { isRateLimited } from "@/lib/rateLimit";
import { getClientIp } from "@/lib/clientIp";
import { requireAdminSession } from "@/lib/requireAdmin";

// DM・サーバーのチャンネルに貼られた投稿リンクを埋め込みカードとして表示するための軽量エンドポイント。
// /api/posts/[id] (スレッド全体+返信) より大幅に軽く、埋め込みカードに必要な情報だけを返す。
const authorSelect = {
  id: true,
  username: true,
  displayName: true,
  avatarUrl: true,
  isPrivate: true,
  isVerified: true,
  isAdmin: true,
} as const;

export async function GET(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  const meId = session?.user?.id;
  if (isRateLimited(`post-preview:${meId ?? `ip:${getClientIp(req.headers)}`}`, 60, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  // 2026-11-23 19:41 #5: JWT の isAdmin クレームは降格後も最大 30 日残る
  // ため、他ルートと同じく DB で再確認する (従来は生のクレームを信用し、
  // 降格済み元管理者に限定投稿の全文・aiAnswer が見られていた)。
  const isAdmin = session?.user?.isAdmin ? !!(await requireAdminSession()) : false;

  const post = await prisma.post.findUnique({
    where: { id: params.id },
    select: {
      id: true,
      content: true,
      aiAnswer: true,
      images: true,
      imageUrl: true,
      createdAt: true,
      isAnnouncement: true,
      // 2026-12-13 連続スイープ 1941 #8: 埋め込み側でセンシティブ表示設定
      // (blur/hide) を適用できるよう isSensitive も返す。
      isSensitive: true,
      visibility: true,
      authorId: true,
      author: { select: authorSelect },
      // 2026-12-12 連続スイープ 1941 #24: いいね件数は _count で数える
      // (従来は ❤️ の全リアクション行を取得して length を数えていた)。
      _count: { select: { replies: true, reposts: true, reactions: { where: { emoji: "❤️" } } } },
    },
  });
  if (!post) return NextResponse.json({ error: "見つかりません" }, { status: 404 });

  // B3: 鍵アカウントだけでなく visibility/ブロック/ミュートも判定する。
  // 従来はフォロワー限定投稿の全文 + aiAnswer が埋め込み用に返っていた。
  // 未ログイン（meId なし）の埋め込みは public 投稿のみ可。
  const allowed = await canInteractWithPost({
    meId,
    isAdmin,
    authorId: post.authorId,
    visibility: post.visibility,
    authorPrivate: post.author?.isPrivate,
  });
  if (!allowed) return NextResponse.json({ error: "この投稿は表示できません" }, { status: 403 });

  // _count.replies は削除済み・不可視 (鍵アカ/限定/ブロック・ミュート)
  // の返信まで数えるため、詳細・フィードと同じ可視件数に置き換える。
  // 埋め込みカードの件数から見えない返信の存在・数が漏れていた。
  const [followingIds, closeFriendOwnerIds, excludedAuthorIds] = await Promise.all([
    getFollowingIds(meId),
    getCloseFriendOwnerIds(meId),
    getExcludedAuthorIds(meId),
  ]);
  const visibleReplies = await prisma.post.count({
    where: {
      parentId: post.id,
      ...(isAdmin
        ? {}
        : {
            AND: [
              {
                OR: [
                  { author: { isPrivate: false } },
                  ...(meId ? [{ authorId: meId }] : []),
                  ...(followingIds.size > 0 ? [{ authorId: { in: [...followingIds] } }] : []),
                ],
              },
              buildVisibilityWhere({ meId, isAdmin, followingIds, closeFriendOwnerIds }),
              ...(excludedAuthorIds.size > 0
                ? [{ authorId: { notIn: [...excludedAuthorIds].filter((id) => id !== meId) } }]
                : []),
            ],
          }),
    },
  });
  const { _count, ...rest } = post;
  return NextResponse.json({
    ...rest,
    counts: { replies: visibleReplies, reposts: _count.reposts, likes: _count.reactions },
  });
}
