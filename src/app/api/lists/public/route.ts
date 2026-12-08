import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { getExcludedAuthorIds } from "@/lib/postAccess";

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
  const cursorDate = cursorParam && !Number.isNaN(Date.parse(cursorParam)) ? new Date(cursorParam) : null;
  // 2026-11-29 連続スイープ 2341 S6: cursor 付きで解析不能なら 400 を返す。
  // 従来は黙って 1 ページ目を hasMore: true 付きで返し直していた
  // （フォロー一覧の 1541 #29 と同じ対応）。
  if (cursorParam && Number.isNaN(Date.parse(cursorParam))) {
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
  const lists = await prisma.userList.findMany({
    where: {
      isPublic: true,
      ownerId: { notIn: [...hiddenOwnerIds] },
      // 2026-11-20 07:41 #20: 20 件で打ち切らず、複合カーソルで続きを読めるようにする。
      // 2026-12-07 連続スイープ 2341 #32: 並び順を updatedAt から createdAt
      // に変える。PATCH が updatedAt を上げるため、ページング中に編集された
      // リストがカーソルの前に移動して丸ごとスキップされていた。
      ...(cursorDate
        ? {
            OR: cursorIdParam
              ? [
                  { createdAt: { lt: cursorDate } },
                  { createdAt: cursorDate, id: { lt: cursorIdParam } },
                ]
              : [{ createdAt: { lt: cursorDate } }],
          }
        : {}),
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
  const last = page[page.length - 1];
  return NextResponse.json({
    items: page,
    hasMore: lists.length > 20,
    nextCursor: last ? new Date(last.createdAt).toISOString() : null,
    nextCursorId: last ? last.id : null,
  });
}
