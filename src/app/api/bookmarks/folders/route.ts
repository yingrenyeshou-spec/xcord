import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canViewPost, getCloseFriendOwnerIds, getFollowingIds } from "@/lib/visibility";
import { getExcludedAuthorIds } from "@/lib/postAccess";
import { requireAdminSession } from "@/lib/requireAdmin";
import { isRateLimited } from "@/lib/rateLimit";

// P1-13: 自分のブックマークフォルダ一覧 ({ folder, count })。
// 空フォルダは存在しない (フォルダはブックマークが 1 件以上ある場合にだけ存在する)。
// 2026-11-29 日次 #20: 件数は一覧 (/api/posts?scope=bookmarks) と同じ
// 可視性フィルタを通して数える (ブロック/ミュート/公開範囲/ミュートワードで
// 弾かれる分は数えない。従来は groupBy で全件数えていたため、一覧の件数と食い違った)。
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const meId = session.user.id;
  // 2026-12-12 連続スイープ 2341 #36: 件数集計は全ブックマーク走査のため
  // 30回/分に制限する (他フィードと同じ)。従来は制限が無かった。
  if (isRateLimited(`bookmark-folders:${meId}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const isAdmin = session?.user?.isAdmin ? !!(await requireAdminSession()) : false;
  const [allowedAuthorIds, closeFriendOwnerIds, excludedAuthorIds, mutedWordRows, hides] = await Promise.all([
    getFollowingIds(meId),
    getCloseFriendOwnerIds(meId),
    getExcludedAuthorIds(meId),
    prisma.mutedWord.findMany({ where: { userId: meId }, select: { word: true } }).catch(() => [] as { word: string }[]),
    // 2026-12-12 連続スイープ 2341 #34: 一覧 (scope=bookmarks) の
    // 引用表示判定は「興味なし」作者も除外するため、件数側も揃える。
    prisma.feedHide.findMany({ where: { userId: meId }, select: { authorId: true, postId: true } }).catch(() => [] as { authorId: string | null; postId: string | null }[]),
  ]);
  const hiddenAuthorIds = new Set(hides.map((h) => h.authorId).filter((x): x is string => !!x));
  // 2026-12-13 連続スイープ 1541 #68: 投稿単位の「興味なし」も件数から
  // 除く (一覧 scope=bookmarks は作者・投稿の両単位で弾くため、件数だけ
  // 多く出ていた)。作者単位も引用判定だけでなく本体にも当てる。
  const hiddenPostIds = new Set(hides.map((h) => h.postId).filter((x): x is string => !!x));
  const mutedWords = mutedWordRows.map((w) => w.word.toLowerCase()).filter(Boolean);
  const canViewPrivateAccount = (authorId: string, authorPrivate?: boolean | null) => {
    if (isAdmin) return true;
    if (!authorPrivate) return true;
    if (meId === authorId) return true;
    return allowedAuthorIds.has(authorId);
  };

  // 2026-12-12 連続スイープ 2341 #34: 見られない引用先の本文を
  // ミュートワード判定に含めると存在オラクルになるため、引用文は
  // 一覧表示と同じ可視判定 (鍵アカ・公開範囲・除外・ゴミ箱) が
  // 真のときだけ判定する。
  const canViewQuote = (p: any): boolean => {
    const q = p.quotePost;
    if (!q || q.deletedAt || excludedAuthorIds.has(q.authorId) || hiddenAuthorIds.has(q.authorId)) return false;
    if (!canViewPrivateAccount(q.authorId, q.author?.isPrivate)) return false;
    return canViewPost({
      meId,
      isAdmin,
      authorId: q.authorId,
      visibility: q.visibility,
      followingIds: allowedAuthorIds,
      closeFriendOwnerIds,
    });
  };
  const isMutedPost = (p: any): boolean => {
    if (mutedWords.length === 0) return false;
    // 2026-12-16 連続スイープ 0741 #17: 自分の投稿は自分のミュートワードで
    // 隠さない (一覧 scope=bookmarks の isMutedPost と同じ例外。件数だけ
    // 少なく出ていた)。
    if (p.authorId === meId) return false;
    const pollText = p.poll
      ? `${p.poll.question || ""} ${(p.poll.options || []).map((o: any) => o.label || "").join(" ")}`
      : "";
    const quoteText = canViewQuote(p) ? p.quotePost?.content || "" : "";
    const text = `${p.content || ""} ${quoteText} ${pollText}`.toLowerCase();
    return mutedWords.some((w) => w && text.includes(w));
  };
  // 2026-12-12 連続スイープ 2341 #36: 全件を一度に取得せず、
  // id カーソルで 500 件ずつ走査して数える (メモリ上限を一定にする)。
  // ミュートワード・可視性で弾く分があるため DB 集計にはできず、
  // 件数の正確さは従来どおり JS 判定で保つ。総数は作成側で
  // 10,000 件に制限する (posts/[id]/bookmark)。
  const counts = new Map<string, number>();
  const CHUNK_SIZE = 500;
  let chunkCursorId: string | null = null;
  for (;;) {
    const bookmarks = await prisma.bookmark.findMany({
      where: { userId: meId },
      orderBy: { id: "asc" },
      take: CHUNK_SIZE,
      ...(chunkCursorId ? { cursor: { id: chunkCursorId }, skip: 1 } : {}),
      select: {
        id: true,
        folder: true,
        post: {
          select: {
            id: true,
            // 2026-12-12 連続スイープ 1541 #8: ゴミ箱投稿を件数から外すため。
            deletedAt: true,
            authorId: true,
            visibility: true,
            content: true,
            author: { select: { isPrivate: true } },
            // 2026-12-12 連続スイープ 2341 #34: 引用先の可視判定用。
            quotePost: {
              select: {
                content: true,
                authorId: true,
                visibility: true,
                deletedAt: true,
                author: { select: { isPrivate: true } },
              },
            },
            poll: { select: { question: true, options: { select: { label: true } } } },
          },
        },
      },
    });
    if (bookmarks.length === 0) break;
    chunkCursorId = bookmarks[bookmarks.length - 1].id;
    for (const bm of bookmarks) {
      const p: any = bm.post;
      if (!p) continue;
      // 2026-12-12 連続スイープ 1541 #8: 一覧 (scope=bookmarks) は
      // ゴミ箱投稿を弾くのに件数だけ数え続けていた。
      if (p.deletedAt) continue;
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
      if (hiddenAuthorIds.has(p.authorId) || hiddenPostIds.has(p.id)) continue;
      if (isMutedPost(p)) continue;
      counts.set(bm.folder, (counts.get(bm.folder) ?? 0) + 1);
    }
    if (bookmarks.length < CHUNK_SIZE) break;
  }
  return NextResponse.json(
    Array.from(counts.entries())
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
      .map(([folder, count]) => ({ folder, count }))
  );
}
