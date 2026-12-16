import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { getExcludedAuthorIds } from "@/lib/postAccess";
import { getFollowingIds } from "@/lib/visibility";
import { publicListOwnerWhere } from "@/lib/listAccess";
import { requireAdminSession } from "@/lib/requireAdmin";
import { escapeLikePattern } from "@/lib/likeEscape";

// GET /api/lists/public — 公開リストの一覧（発見用）。
// ブロック関係にある所有者のリストは出さない。
// ?cursor= (ISO 時刻) &cursorId= (複合カーソル用 id) で 20 件ずつ読む。
export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  // 2026-11-28 日次 #20: 公開リスト一覧も他フィードと同じ 30回/分に制限する。
  if (isRateLimited(`list-public:${me}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const { searchParams } = new URL(req.url);
  const cursorParam = searchParams.get("cursor");
  const cursorIdParam = searchParams.get("cursorId") || "";
  // 2026-12-12 日次 #11: 公開リストの名前・説明文の部分一致検索 (?q=)。
  // follows/route.ts:36 と同じく trim＋50 字で切り詰める。検索時も
  // カーソルページングはそのまま動く (q 変更時はクライアントが
  // カーソルをリセットする)。
  const rawQ = (searchParams.get("q") || "").trim();
  // 2026-12-16 連続スイープ 0741 #18: 50字超は無言切り捨てせず 400。
  if (rawQ.length > 50) {
    return NextResponse.json({ error: "検索キーワードは50文字までです" }, { status: 400 });
  }
  const q = rawQ;
  const cursorDate = cursorParam && !Number.isNaN(Date.parse(cursorParam)) ? new Date(cursorParam) : null;
  // 2026-11-29 連続スイープ 2341 S6: cursor 付きで解析不能なら 400 を返す。
  // 従来は黙って 1 ページ目を hasMore: true 付きで返し直していた
  // （フォロー一覧の 1541 #29 と同じ対応）。
  if (cursorParam && Number.isNaN(Date.parse(cursorParam))) {
    return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  }
  // 2026-12-15 連続スイープ 0741 #24: cursorId 単独指定は 400
  // (無言無視で先頭ページを返さない。通知一覧と同型)。
  if (!cursorParam && cursorIdParam) {
    return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  }
  const blocks = await prisma.block.findMany({
    where: { OR: [{ blockerId: me }, { blockedId: me }] },
    select: { blockerId: true, blockedId: true },
  });
  const hiddenOwnerIds = new Set(blocks.flatMap((b) => [b.blockerId, b.blockedId]));
  // 2026-12-07 連続スイープ 2341 #32: ミュートした所有者のリストも出さない
  // （タイムライン／詳細と同じ除外条件。getExcludedAuthorIds は
  // ミュート＋双方向ブロックを返す）。
  for (const id of await getExcludedAuthorIds(me)) hiddenOwnerIds.add(id);
  // 2026-11-22 1541b: ブロック関係には自分自身も含まれるため、me を弾かない
  // と誰か1人でもブロックした途端に自分の公開リストが一覧に出なくなる。
  hiddenOwnerIds.delete(me);
  // 2026-12-13 連続スイープ 0741 #28: 鍵アカウント所有者の公開リストは
  // 本人・フォロワー・管理者にだけ出す (プロフィール経由と同じ判定)。
  const isAdmin = session.user.isAdmin ? !!(await requireAdminSession()) : false;
  const followingIds = await getFollowingIds(me);
  const lists = await prisma.userList.findMany({
    where: {
      isPublic: true,
      ownerId: { notIn: [...hiddenOwnerIds] },
      AND: [
        publicListOwnerWhere({ meId: me, followingIds, isAdmin }),
        // 2026-12-12 日次 #11: q があれば名前・説明文の部分一致で絞る。
        // カーソル条件と両立させるため AND 配列に寄せる (従来の直下 OR
        //  spread では検索条件とカーソル条件の OR が衝突した)。
        ...(q
          ? [
              {
                OR: [
                  { name: { contains: escapeLikePattern(q), mode: "insensitive" as const } },
                  { description: { contains: escapeLikePattern(q), mode: "insensitive" as const } },
                ],
              },
            ]
          : []),
        ...(cursorDate
          ? [
              {
                OR: cursorIdParam
                  ? [
                      { createdAt: { lt: cursorDate } },
                      { createdAt: cursorDate, id: { lt: cursorIdParam } },
                    ]
                  : [{ createdAt: { lt: cursorDate } }],
              },
            ]
          : []),
      ],
      // 2026-11-20 07:41 #20: 20 件で打ち切らず、複合カーソルで続きを読めるようにする。
      // 2026-12-07 連続スイープ 2341 #32: 並び順を updatedAt から createdAt
      // に変える。PATCH が updatedAt を上げるため、ページング中に編集された
      // リストがカーソルの前に移動して丸ごとスキップされていた。
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    // 2026-11-22 1541 #18: 21 件取って hasMore を決める。ちょうど 20 件で
    // 「もっと見る」が空振りするのを防ぐ。
    take: 21,
    include: {
      owner: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
      _count: { select: { members: true } },
    },
  });
  const page = lists.slice(0, 20);
  // 2026-12-12 連続スイープ 0741 #8: 発見ページの「メンバー N人」も
  // 詳細 GET (2341 S2) と同じく閲覧者の除外集合で絞った件数 (memberCount)
  // にする。従来は未フィルタの _count を返し、詳細ページの件数と食い違った。
  // 所有者本人には従来通り全件数。hiddenOwnerIds は除外集合そのもの
  // （ブロック＋ミュート。me は除去済みのため自分のメンバー入りは数える）。
  const memberCounts = new Map<string, number>();
  // 2026-12-16 連続スイープ 0741 #18: メンバー数は groupBy で一括取得
  // (従来はリストごとの個別 count = N+1)。
  for (const l of page) {
    if (l.ownerId === me) memberCounts.set(l.id, l._count.members);
  }
  const needCountIds = page.filter((l) => l.ownerId !== me).map((l) => l.id);
  if (needCountIds.length > 0) {
    const grouped = await prisma.userListMember.groupBy({
      by: ["listId"],
      where: {
        listId: { in: needCountIds },
        ...(hiddenOwnerIds.size ? { userId: { notIn: [...hiddenOwnerIds] } } : {}),
      },
      _count: { _all: true },
    });
    for (const g of grouped) memberCounts.set(g.listId, g._count._all);
    for (const id of needCountIds) if (!memberCounts.has(id)) memberCounts.set(id, 0);
  }
  // 2026-12-12 連続スイープ 2341 #38: 生の _count.members との差分で
  // 除外相手のメンバー有無が分かるため、_count も memberCount と
  // 同値にする (所有者はもともと同値)。
  const items = page.map((l) => {
    const memberCount = memberCounts.get(l.id) ?? l._count.members;
    return { ...l, _count: { members: memberCount }, memberCount };
  });
  const last = page[page.length - 1];
  return NextResponse.json({
    items,
    hasMore: lists.length > 20,
    nextCursor: last ? new Date(last.createdAt).toISOString() : null,
    nextCursorId: last ? last.id : null,
  });
}
