import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canViewPost, getCloseFriendOwnerIds, getFollowingIds } from "@/lib/visibility";
import { getExcludedAuthorIds } from "@/lib/postAccess";
import { requireAdminSession } from "@/lib/requireAdmin";

// 投稿の編集履歴（B-46）。編集前の本文・画像を新しい順に返す。
// 見るにはその投稿自体が見られる必要がある（鍵アカウント・公開範囲・
// ブロック／ミュートの判定は投稿詳細と同じ）。
export async function GET(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  const meId = session?.user?.id;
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
