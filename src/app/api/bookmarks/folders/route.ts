import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canViewPost, getCloseFriendOwnerIds, getFollowingIds } from "@/lib/visibility";
import { getExcludedAuthorIds } from "@/lib/postAccess";
import { requireAdminSession } from "@/lib/requireAdmin";

// P1-13: 自分のブックマークフォルダ一覧 ({ folder, count })。
// 空フォルダは存在しない (フォルダはブックマークが 1 件以上ある場合にだけ存在する)。
// 2026-11-29 日次 #20: 件数は一覧 (/api/posts?scope=bookmarks) と同じ
// 可視性フィルタを通して数える (ブロック/ミュート/公開範囲/ミュートワードで
// 弾かれる分は数えない。従来は groupBy で全件数えていたため、一覧の件数と食い違った)。
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const meId = session.user.id;
  const isAdmin = session?.user?.isAdmin ? !!(await requireAdminSession()) : false;
  const [allowedAuthorIds, closeFriendOwnerIds, excludedAuthorIds, mutedWordRows] = await Promise.all([
    getFollowingIds(meId),
    getCloseFriendOwnerIds(meId),
    getExcludedAuthorIds(meId),
    prisma.mutedWord.findMany({ where: { userId: meId }, select: { word: true } }).catch(() => [] as { word: string }[]),
  ]);
  const mutedWords = mutedWordRows.map((w) => w.word.toLowerCase()).filter(Boolean);
  const isMutedPost = (p: any): boolean => {
    if (mutedWords.length === 0) return false;
    const pollText = p.poll
      ? `${p.poll.question || ""} ${(p.poll.options || []).map((o: any) => o.label || "").join(" ")}`
      : "";
    const text = `${p.content || ""} ${p.quotePost?.content || ""} ${pollText}`.toLowerCase();
    return mutedWords.some((w) => w && text.includes(w));
  };
  const canViewPrivateAccount = (authorId: string, authorPrivate?: boolean | null) => {
    if (isAdmin) return true;
    if (!authorPrivate) return true;
    if (meId === authorId) return true;
    return allowedAuthorIds.has(authorId);
  };

  const bookmarks = await prisma.bookmark.findMany({
    where: { userId: meId },
    select: {
      folder: true,
      post: {
        select: {
          id: true,
          authorId: true,
          visibility: true,
          content: true,
          author: { select: { isPrivate: true } },
          quotePost: { select: { content: true } },
          poll: { select: { question: true, options: { select: { label: true } } } },
        },
      },
    },
  });
  const counts = new Map<string, number>();
  for (const bm of bookmarks) {
    const p: any = bm.post;
    if (!p) continue;
    if (!canViewPrivateAccount(p.authorId, p.author?.isPrivate)) continue;
    if (
      !canViewPost({
        meId,
        isAdmin,
        authorId: p.authorId,
        visibility: p.visibility,
        followingIds: allowedAuthorIds,
        closeFriendOwnerIds,
      })
    ) {
      continue;
    }
    if (excludedAuthorIds.has(p.authorId)) continue;
    if (isMutedPost(p)) continue;
    counts.set(bm.folder, (counts.get(bm.folder) ?? 0) + 1);
  }
  return NextResponse.json(
    Array.from(counts.entries())
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
      .map(([folder, count]) => ({ folder, count }))
  );
}
