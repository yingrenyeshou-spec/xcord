import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdminSession } from "@/lib/requireAdmin";

export async function GET(req: Request) {
  // C5: JWT クレームではなく DB の isAdmin を再確認する
  if (!(await requireAdminSession())) return NextResponse.json({ error: "権限なし" }, { status: 403 });

  const { searchParams } = new URL(req.url);
  const q = (searchParams.get("q") || "").trim();
  const cursor = searchParams.get("cursor") || undefined;

  // 2026-12-10 日次 #6: take: 50 の無言打ち切りをやめ、更新ノートと同じ
  // カーソル式ページングにする (管理画面の「もっと見る」で辿る)。
  // 注意: orderBy が isAdmin desc + createdAt desc の複合順のため、id カーソルは
  // 更新ノート (単一順) ほど厳密ではない。createdAt の同値がページ境目に来ると
  // 重複／欠落があり得るが、ユーザー検索の用途では許容する (更新ノートと同型の方式)。
  let users;
  try {
    users = await prisma.user.findMany({
      where: q
        ? {
            OR: [
              { username: { contains: q.toLowerCase() } },
              { displayName: { contains: q, mode: "insensitive" } },
            ],
          }
        : undefined,
      select: {
        id: true,
        username: true,
        displayName: true,
        avatarUrl: true,
        isAdmin: true,
        isVerified: true,
        isPrivate: true,
        createdAt: true,
        _count: { select: { posts: true, followers: true } },
      },
      orderBy: [{ isAdmin: "desc" }, { createdAt: "desc" }],
      take: 50,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
  } catch (e: any) {
    if (e?.code === "P2025") return NextResponse.json({ error: "指定されたカーソルが見つかりません" }, { status: 400 });
    throw e;
  }
  const nextCursor = users.length === 50 ? users[users.length - 1].id : null;
  return NextResponse.json({ users, nextCursor });
}
