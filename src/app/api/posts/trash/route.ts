import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { requireAdminSession } from "@/lib/requireAdmin";
import { isRateLimited } from "@/lib/rateLimit";

// 自分のゴミ箱一覧 (2026-11-21)。削除した投稿を新しい順に返す。
// 復元期限 (削除から30日後) までの残り日数も付ける。
// 管理者は ?userId=<id> で他人のゴミ箱も見られる (復元・完全削除の代行用)。
export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-09 連続スイープ 0741 #9: 兄弟ルートと同じユーザー単位
  // 30回/分のバケットを付ける (ゴミ箱タブを開くたびに走る軽量 GET)。
  if (isRateLimited(`posts-trash:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }

  const { searchParams } = new URL(req.url);
  const requestedUserId = (searchParams.get("userId") || "").trim();
  let ownerId = session.user.id;
  if (requestedUserId && requestedUserId !== session.user.id) {
    // 管理者かどうかは DB で再確認する (JWT クレームは降格後も最大 30 日残る)。
    if (!(await requireAdminSession())) {
      return NextResponse.json({ error: "権限がありません" }, { status: 403 });
    }
    ownerId = requestedUserId;
  }

  // 2026-12-09 連続スイープ 1541 #4: カーソルページングを付ける。
  // 従来は take: 100 固定で、101件目以降の削除投稿が見えず復元・完全削除
  // できなかった。deletedAt desc + id desc の複合カーソルで 100 件ずつ返す。
  const cursorParam = searchParams.get("cursor");
  const cursorIdParam = searchParams.get("cursorId") || "";
  const cursorDate = cursorParam && !Number.isNaN(Date.parse(cursorParam)) ? new Date(cursorParam) : null;
  if (cursorParam && Number.isNaN(Date.parse(cursorParam))) {
    return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  }
  const cursorWhere = cursorDate
    ? cursorIdParam
      ? { OR: [{ deletedAt: { lt: cursorDate } }, { deletedAt: cursorDate, id: { lt: cursorIdParam } }] }
      : { deletedAt: { lt: cursorDate } }
    : {};
  const trashed = await prisma.post.findMany({
    where: { authorId: ownerId, deletedAt: { not: null }, ...cursorWhere },
    orderBy: [{ deletedAt: "desc" }, { id: "desc" }],
    take: 101,
    select: {
      id: true,
      content: true,
      images: true,
      imageUrl: true,
      createdAt: true,
      deletedAt: true,
      visibility: true,
      parentId: true,
      quotePostId: true,
      author: { select: { id: true, username: true, displayName: true, avatarUrl: true, isPrivate: true, isVerified: true, isAdmin: true } },
      _count: { select: { reposts: true, replies: true } },
    },
  });

  const now = Date.now();
  const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
  const hasMore = trashed.length > 100;
  const page = trashed.slice(0, 100);
  const last = hasMore ? page[page.length - 1] : null;
  return NextResponse.json({
    items: page.map((p) => {
      const deletedAtMs = p.deletedAt ? new Date(p.deletedAt).getTime() : now;
      const daysLeft = Math.max(0, Math.ceil((deletedAtMs + RETENTION_MS - now) / (24 * 60 * 60 * 1000)));
      return { ...p, daysLeft };
    }),
    hasMore,
    nextCursor: hasMore && last?.deletedAt ? new Date(last.deletedAt).toISOString() : null,
    nextCursorId: hasMore ? last?.id ?? null : null,
  });
}
