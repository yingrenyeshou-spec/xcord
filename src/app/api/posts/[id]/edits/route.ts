import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canViewPost, getCloseFriendOwnerIds, getFollowingIds } from "@/lib/visibility";
import { getExcludedAuthorIds } from "@/lib/postAccess";
import { requireAdminSession } from "@/lib/requireAdmin";
import { isRateLimited } from "@/lib/rateLimit";
import { getClientIp } from "@/lib/clientIp";

// 投稿の編集履歴（B-46）。編集前の本文・画像を新しい順に返す。
// 見るにはその投稿自体が見られる必要がある（鍵アカウント・公開範囲・
// ブロック／ミュートの判定は投稿詳細と同じ）。
export async function GET(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  const meId = session?.user?.id;
  // 2026-12-07 blitz 1741 #2: 編集履歴は件数上限も回数制限も無かった。
  // 他一覧と同じ 30回/分に制限する (未ログイン時は IP 別のバケットにする。
  // 全員共有の "anon" だと 1 人の連打で全員 429 になる)。
  if (isRateLimited(`post-edits:${meId ?? `ip:${getClientIp(_.headers)}`}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const post = await prisma.post.findUnique({
    where: { id: params.id },
    select: { id: true, authorId: true, visibility: true, author: { select: { isPrivate: true } } },
  });
  if (!post) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  const [followingIds, closeFriendOwnerIds, excludedAuthorIds] = await Promise.all([
    getFollowingIds(meId),
    getCloseFriendOwnerIds(meId),
    getExcludedAuthorIds(meId),
  ]);
  // JWT の isAdmin クレームは降格後も最大 30 日残るため、管理者判定は DB で再確認する。
  const isAdmin = (session?.user as any)?.isAdmin ? !!(await requireAdminSession()) : false;
  // 詳細ページの canViewPrivateContent と同じ条件（鍵アカウントはフォロー中のみ）。
  const canViewPrivate = isAdmin || !post.author.isPrivate || (meId && meId === post.authorId) || followingIds.has(post.authorId);
  const canView = canViewPrivate && !excludedAuthorIds.has(post.authorId) && canViewPost({
    meId,
    isAdmin,
    authorId: post.authorId,
    visibility: post.visibility,
    followingIds,
    closeFriendOwnerIds,
  });
  if (!canView) return NextResponse.json({ error: "この投稿は表示できません" }, { status: 403 });
  const edits = await prisma.postEdit.findMany({
    where: { postId: params.id },
    orderBy: { editedAt: "desc" },
    // 2026-12-07 blitz 1741 #2: 上限なしで全件返していた。50件までにする。
    take: 50,
    include: { editor: { select: { id: true, username: true, displayName: true } } },
  });
  return NextResponse.json(edits.map((e) => ({
    id: e.id,
    content: e.content,
    images: e.images,
    editedAt: e.editedAt,
    editor: e.editor,
  })));
}
