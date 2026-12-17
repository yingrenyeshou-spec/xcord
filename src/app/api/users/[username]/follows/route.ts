import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { isRateLimited } from "@/lib/rateLimit";
import { getClientIp } from "@/lib/clientIp";
import { getExcludedAuthorIds } from "@/lib/postAccess";
import { escapeLikePattern } from "@/lib/likeEscape";

type FollowListType = "followers" | "following";

const userSelect = {
  id: true,
  username: true,
  displayName: true,
  bio: true,
  avatarUrl: true,
  isPrivate: true,
  isVerified: true,
  isAdmin: true,
  // 2026-11-21 B2 (0741 #5): 投稿数はゴミ箱 (deletedAt 付き) を除く。
  _count: { select: { followers: true, following: true, posts: { where: { deletedAt: null } } } },
};

// 2026-11-22 1541 #10: 50 件ずつ + 複合カーソル (createdAt, id) でページングする。
// 従来は全件無制限返却で、フォロワーの多いユーザーで巨大レスポンス＋全行描画だった。
const PAGE_SIZE = 50;

export async function GET(request: Request, context: { params: Promise<{ username: string }> }) {
  const params = await context.params;
  const url = new URL(request.url);
  const type = (url.searchParams.get("type") || "following") as FollowListType;
  const cursorParam = url.searchParams.get("cursor");
  const cursorIdParam = url.searchParams.get("cursorId") || "";
  // 2026-11-26 日次 Team C #22: サーバー側検索 (?q=)。ユーザー名・表示名で部分一致。
  // 2026-11-28 0741 #11: 先頭の @ は除去して検索する。
  const q = (url.searchParams.get("q") || "").trim().replace(/^@/, "").slice(0, 50);
  const cursorDate = cursorParam && !Number.isNaN(Date.parse(cursorParam)) ? new Date(cursorParam) : null;
  // 2026-11-29 連続スイープ 1541 #29: cursor 付きで解析不能なら 400 を返す。
  // 従来は黙って 1 ページ目から返し直していた。
  if (cursorParam && Number.isNaN(Date.parse(cursorParam))) {
    return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  }
  // 2026-11-29 連続スイープ 2341 #21: cursor なしで cursorId だけある
  // ときも 400 を返す。従来は cursorWhere が {} になり、孤立した
  // cursorId を送っても黙って 1 ページ目を返し直していた。
  if (!cursorParam && cursorIdParam) {
    return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  }
  const cursorWhere = cursorDate
    ? {
        OR: cursorIdParam
          ? [{ createdAt: { lt: cursorDate } }, { createdAt: cursorDate, id: { lt: cursorIdParam } }]
          : [{ createdAt: { lt: cursorDate } }],
      }
    : {};

  if (type !== "followers" && type !== "following") {
    return NextResponse.json({ error: "type が不正です" }, { status: 400 });
  }

  // 2026-12-17 日次 #11: セッション＋レート制限をユーザー検索の前に
  // 置く。従来は検索→404 判定の後で、存在しない名前は無制限に
  // DB 照会・列挙できた。
  const session = await getServerSession(authOptions);
  const viewerId = session?.user?.id || null;
  // 2026-11-23 設定班 2341 #4: 投稿検索・ユーザー検索と同じ 30回/分に制限する。
  // 従来は制限が無く、未ログインでも 50 件ずつカーソルで無制限に辿って
  // フォロー関係を全件スクレイピングできた。未ログイン時は IP 別バケット。
  if (isRateLimited(`user-follows:${viewerId ?? `ip:${getClientIp(request.headers)}`}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }

  const profileUser = await prisma.user.findUnique({
    where: { username: params.username.toLowerCase() },
    // 2026-12-10 連続スイープ 0741 #2: ヘッダー件数表示用に _count を返す。
    // 従来は無く、ProfileFollowListPage の followerCount/followingCount が常に 0 だった。
    select: { id: true, username: true, displayName: true, isPrivate: true, _count: { select: { followers: true, following: true } } },
  });

  if (!profileUser) {
    return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  }

  // 鍵アカウントのフォロワー/フォロー中一覧は、本人・フォロワー・管理者以外には見せない
  // (投稿と同じ canViewPrivateAccount 判定。フォロー申請中はフォロワーとして数えない)。
  if (profileUser.isPrivate && viewerId !== profileUser.id) {
    const [viewer, follow] = await Promise.all([
      viewerId
        ? prisma.user.findUnique({ where: { id: viewerId }, select: { isAdmin: true } })
        : null,
      viewerId
        ? prisma.follow.findUnique({
            where: { followerId_followingId: { followerId: viewerId, followingId: profileUser.id } },
            select: { id: true },
          })
        : null,
    ]);
    if (!viewer?.isAdmin && !follow) {
      return NextResponse.json({ error: "鍵アカウントのフォロワー一覧は見ることができません" }, { status: 403 });
    }
  }

  // 2026-11-26 日次 Team C #21: 対象ユーザーにブロックされている閲覧者は
  // フォロワー／フォロー中一覧も読めない (投稿と同じ扱い)。管理者は例外。
  // 2026-12-17 日次 #20: 自分がブロックした相手の一覧も見せない
  // (片方向ゲートの解消。投稿タブの除外と同じ双方向判定)。
  if (viewerId && viewerId !== profileUser.id) {
    const blockRow = await prisma.block.findFirst({
      where: {
        OR: [
          { blockerId: profileUser.id, blockedId: viewerId },
          { blockerId: viewerId, blockedId: profileUser.id },
        ],
      },
      select: { blockerId: true },
    });
    if (blockRow) {
      const viewer = await prisma.user.findUnique({ where: { id: viewerId }, select: { isAdmin: true } });
      if (!viewer?.isAdmin) {
        return NextResponse.json(
          {
            error:
              blockRow.blockerId === profileUser.id
                ? "このユーザーにブロックされているため、フォロー一覧を見ることができません"
                : "ブロック中のユーザーのフォロー一覧は見ることができません",
          },
          { status: 403 }
        );
      }
    }
  }

  // 2026-11-26 日次 Team C #20: 閲覧者がブロック／ミュートした相手と、
  // 閲覧者をブロックした相手を一覧から除外する (投稿・DM・グループと同じ
  // getExcludedAuthorIds)。DB 側の where で絞るためカーソルページングは
  // そのまま正しく動く (後から削ると hasMore／カーソルがずれるため)。
  const excludedIds = viewerId ? [...(await getExcludedAuthorIds(viewerId))] : [];
  // 2026-11-26 日次 Team C #22: 検索フィルタ (関連ユーザーに対する条件)。
  const searchFilter = (relation: "following" | "follower") =>
    q
      ? {
          [relation]: {
            OR: [
              { username: { contains: escapeLikePattern(q), mode: "insensitive" as const } },
              { displayName: { contains: escapeLikePattern(q), mode: "insensitive" as const } },
            ],
          },
        }
      : {};

  if (type === "following") {
    const rows = await prisma.follow.findMany({
      where: {
        followerId: profileUser.id,
        followingId: excludedIds.length ? { notIn: excludedIds } : undefined,
        ...searchFilter("following"),
        ...cursorWhere,
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: PAGE_SIZE + 1,
      select: {
        id: true,
        createdAt: true,
        following: { select: userSelect },
      },
    });
    const hasMore = rows.length > PAGE_SIZE;
    const pageRows = rows.slice(0, PAGE_SIZE);
    const last = pageRows[pageRows.length - 1];

    const items = pageRows.map((row) => ({ ...row.following, followedAt: row.createdAt, followId: row.id }));
    const followingIds = viewerId && items.length
      ? new Set((await prisma.follow.findMany({
          where: { followerId: viewerId, followingId: { in: items.map((item) => item.id) } },
          select: { followingId: true },
        })).map((row) => row.followingId))
      : new Set<string>();
    // 2026-11-29 連続スイープ 1541 #11: 一覧 API も申請中を返す（行の初期表示用）。
    const requestedIds = viewerId && items.length
      ? new Set((await prisma.followRequest.findMany({
          where: { requesterId: viewerId, targetId: { in: items.map((item) => item.id) }, status: "pending" },
          select: { targetId: true },
        })).map((row) => row.targetId))
      : new Set<string>();

    return NextResponse.json({
      user: profileUser,
      type,
      viewerId,
      items: items.map((item) => ({ ...item, isFollowing: followingIds.has(item.id), isRequested: requestedIds.has(item.id) })),
      hasMore,
      nextCursor: hasMore && last ? last.createdAt.toISOString() : null,
      nextCursorId: hasMore && last ? last.id : null,
    });
  }

  const rows = await prisma.follow.findMany({
    where: {
      followingId: profileUser.id,
      followerId: excludedIds.length ? { notIn: excludedIds } : undefined,
      ...searchFilter("follower"),
      ...cursorWhere,
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: PAGE_SIZE + 1,
    select: {
      id: true,
      createdAt: true,
      follower: { select: userSelect },
    },
  });
  const hasMore = rows.length > PAGE_SIZE;
  const pageRows = rows.slice(0, PAGE_SIZE);
  const last = pageRows[pageRows.length - 1];

  const items = pageRows.map((row) => ({ ...row.follower, followedAt: row.createdAt, followId: row.id }));
  const followingIds = viewerId && items.length
    ? new Set((await prisma.follow.findMany({
        where: { followerId: viewerId, followingId: { in: items.map((item) => item.id) } },
        select: { followingId: true },
      })).map((row) => row.followingId))
    : new Set<string>();
  // 2026-11-29 連続スイープ 1541 #11: 一覧 API も申請中を返す（行の初期表示用）。
  const requestedIds = viewerId && items.length
    ? new Set((await prisma.followRequest.findMany({
        where: { requesterId: viewerId, targetId: { in: items.map((item) => item.id) }, status: "pending" },
        select: { targetId: true },
      })).map((row) => row.targetId))
    : new Set<string>();

  return NextResponse.json({
    user: profileUser,
    type,
    viewerId,
    items: items.map((item) => ({ ...item, isFollowing: followingIds.has(item.id), isRequested: requestedIds.has(item.id) })),
    hasMore,
    nextCursor: hasMore && last ? last.createdAt.toISOString() : null,
    nextCursorId: hasMore && last ? last.id : null,
  });
}
