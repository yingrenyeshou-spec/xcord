import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { canInteractWithPost, getExcludedAuthorIds } from "@/lib/postAccess";
import { getCloseFriendOwnerIds, getFollowingIds } from "@/lib/visibility";
import { requireAdminSession } from "@/lib/requireAdmin";
import { isRateLimited } from "@/lib/rateLimit";

const userSelect = { id: true, username: true, displayName: true, avatarUrl: true, isPrivate: true, isVerified: true, isAdmin: true } as const;

export async function GET(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-13: いいね・リポスト・引用の3系統取得＋件数集計のため
  // DB 照会前に 30回/分のレート制限を付ける。
  if (isRateLimited(`post-engagements:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const post = await prisma.post.findUnique({ where: { id: params.id }, include: { author: { select: { isPrivate: true } } } });
  if (!post) return NextResponse.json({ error: "投稿が見つかりません" }, { status: 404 });
  // 2026-11-20 19:41 #16: JWT の isAdmin クレームは降格後も最大 30 日残るため、
  // 管理者判定は DB で再確認する (詳細 GET と同じ)。
  const isAdmin = session.user.isAdmin ? !!(await requireAdminSession()) : false;
  // B3: 鍵アカウントだけでなく visibility/ブロック/ミュートも判定する。
  const allowed = await canInteractWithPost({
    meId: session.user.id,
    isAdmin,
    authorId: post.authorId,
    visibility: post.visibility,
    authorPrivate: post.author?.isPrivate,
  });
  if (!allowed) return NextResponse.json({ error: "この投稿は表示できません" }, { status: 403 });

  // 2026-12-13 日次 #22: 件数と一覧を可視分で一致させ、引用はユーザー
  // 単位に集約し、新しい順＋offset ページングにする。従来は counts が
  // 不可視 (鍵アカ・ブロック/ミュート) 込みの全件数で一覧と食い違い、
  // 引用は同一ユーザーが複数行に重複し、古い順100件で打ち切られていた。
  const offsetParam = Number(new URL(req.url).searchParams.get("offset"));
  const offset = Number.isFinite(offsetParam) ? Math.min(10_000, Math.max(0, Math.floor(offsetParam))) : 0;
  const [followingIds, closeFriendOwnerIds, excludedAuthorIds] = await Promise.all([
    getFollowingIds(session.user.id),
    getCloseFriendOwnerIds(session.user.id),
    getExcludedAuthorIds(session.user.id),
  ]);
  // likes/reposts の可視条件 (従来の visibleUser と同じ) を DB 条件に
  // 落とし、一覧と件数が同じ母集団になるようにする。管理者は全件。
  const visibleUserWhere = isAdmin
    ? {}
    : {
        user: {
          AND: [
            { OR: [{ isPrivate: false }, { id: { in: [session.user.id, ...followingIds] } }] },
            { id: { notIn: [...excludedAuthorIds].filter((id) => id !== session.user.id) } },
          ],
        },
      };
  // 2026-12-13 連続スイープ 1941 #28: 引用一覧の可視条件も DB where に
  // 落とし、ユーザー単位の集約 (最新引用時刻) とページングを DB 側で行う。
  // 従来は take 無しで引用全件＋author join を取り、メモリで可視判定・
  // 集約していた (引用数に比例する負荷)。可視条件は従来のメモリ判定と
  // 同じ: 自分／管理者は全件、鍵アカ作者はフォロー中のみ、visibility は
  // public 相当 (不正値も canViewPost の normalize と同じく public 扱い)・
  // followers はフォロー中作者・close は親しい友達オーナー、除外集合
  // (ブロック／ミュート) の作者は除く (自分は除かない)。
  const quoteWhere: any = isAdmin
    ? { quotePostId: params.id }
    : {
        quotePostId: params.id,
        AND: [
          {
            OR: [
              { authorId: session.user.id },
              {
                AND: [
                  {
                    OR: [
                      { author: { isPrivate: false } },
                      { authorId: { in: [...followingIds] } },
                    ],
                  },
                  {
                    OR: [
                      { visibility: { notIn: ["followers", "close", "self"] } },
                      ...(followingIds.size > 0
                        ? [{ visibility: "followers", authorId: { in: [...followingIds] } }]
                        : []),
                      ...(closeFriendOwnerIds.size > 0
                        ? [{ visibility: "close", authorId: { in: [...closeFriendOwnerIds] } }]
                        : []),
                    ],
                  },
                ],
              },
            ],
          },
          {
            authorId: {
              notIn: [...excludedAuthorIds].filter((id) => id !== session.user.id),
            },
          },
        ],
      };
  // 2026-12-16 連続スイープ 0341 #8: 引用人数は COUNT(DISTINCT) で数える。
  // 従来は人数のためだけに groupBy の全行 (引用者数千人なら数千行) を
  // 毎リクエスト取得していた。可視条件は quoteWhere と同じものを SQL に
  // 落とす (ゴミ箱入りは groupBy の Prisma 拡張と同じく除外)。
  const excludedIds = [...excludedAuthorIds].filter((id) => id !== session.user.id);
  const followingList = [...followingIds];
  const closeOwnerList = [...closeFriendOwnerIds];
  const quoteCountSql = isAdmin
    ? Prisma.sql`SELECT COUNT(DISTINCT p."authorId")::int AS count FROM "Post" p WHERE p."quotePostId" = ${params.id} AND p."deletedAt" IS NULL`
    : Prisma.sql`
        SELECT COUNT(DISTINCT p."authorId")::int AS count
        FROM "Post" p JOIN "User" u ON u.id = p."authorId"
        WHERE p."quotePostId" = ${params.id} AND p."deletedAt" IS NULL
          ${excludedIds.length > 0 ? Prisma.sql`AND p."authorId" NOT IN (${Prisma.join(excludedIds)})` : Prisma.empty}
          AND (
            p."authorId" = ${session.user.id}
            OR (
              (u."isPrivate" = false ${followingList.length > 0 ? Prisma.sql`OR p."authorId" IN (${Prisma.join(followingList)})` : Prisma.empty})
              AND (
                p.visibility NOT IN ('followers', 'close', 'self')
                ${followingList.length > 0 ? Prisma.sql`OR (p.visibility = 'followers' AND p."authorId" IN (${Prisma.join(followingList)}))` : Prisma.empty}
                ${closeOwnerList.length > 0 ? Prisma.sql`OR (p.visibility = 'close' AND p."authorId" IN (${Prisma.join(closeOwnerList)}))` : Prisma.empty}
              )
            )
          )`;
  const [likes, reposts, quoteGroups, quoteCountRows, likesCount, repostsCount] = await Promise.all([
    prisma.postReaction.findMany({ where: { postId: params.id, emoji: "❤️", ...visibleUserWhere }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: offset, take: 100, include: { user: { select: userSelect } } }),
    prisma.repost.findMany({ where: { postId: params.id, ...visibleUserWhere }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: offset, take: 100, include: { user: { select: userSelect } } }),
    // 同一ユーザーの複数引用は最新1件に集約し、新しい順＋ページング
    // (2026-12-13 日次 #22 の集約・順序・件数一致を DB 側で維持する)。
    prisma.post.groupBy({
      by: ["authorId"],
      where: quoteWhere,
      _max: { createdAt: true },
      orderBy: { _max: { createdAt: "desc" }, authorId: "desc" },
      skip: offset,
      take: 100,
    }),
    prisma.$queryRaw<{ count: number }[]>(quoteCountSql),
    prisma.postReaction.count({ where: { postId: params.id, emoji: "❤️", ...visibleUserWhere } }),
    prisma.repost.count({ where: { postId: params.id, ...visibleUserWhere } }),
  ]);
  const quotesCount = quoteCountRows[0]?.count ?? 0;
  const quoteAuthors = quoteGroups.length
    ? await prisma.user.findMany({
        where: { id: { in: quoteGroups.map((g) => g.authorId) } },
        select: userSelect,
      })
    : [];
  const quoteAuthorById = new Map(quoteAuthors.map((u) => [u.id, u]));
  const visibleQuotes = quoteGroups
    .map((g) => {
      const author = quoteAuthorById.get(g.authorId);
      return author ? { ...author, reactedAt: g._max.createdAt } : null;
    })
    .filter((r): r is NonNullable<typeof r> => !!r);

  const map = (rows: any[]) => rows.map((r) => ({ ...r.user, reactedAt: r.createdAt }));
  return NextResponse.json({ likes: map(likes), reposts: map(reposts), quotes: visibleQuotes, counts: { likes: likesCount, reposts: repostsCount, quotes: quotesCount }, offset });
}
