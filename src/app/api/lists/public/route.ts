import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// GET /api/lists/public — 公開リストの一覧（発見用）。
// ブロック関係にある所有者のリストは出さない。
// ?cursor= (ISO 時刻) &cursorId= (複合カーソル用 id) で 20 件ずつ読む。
export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  const { searchParams } = new URL(req.url);
  const cursorParam = searchParams.get("cursor");
  const cursorIdParam = searchParams.get("cursorId") || "";
  const cursorDate = cursorParam && !Number.isNaN(Date.parse(cursorParam)) ? new Date(cursorParam) : null;
  const blocks = await prisma.block.findMany({
    where: { OR: [{ blockerId: me }, { blockedId: me }] },
    select: { blockerId: true, blockedId: true },
  });
  const hiddenOwnerIds = new Set(blocks.flatMap((b) => [b.blockerId, b.blockedId]));
  const lists = await prisma.userList.findMany({
    where: {
      isPublic: true,
      ownerId: { notIn: [...hiddenOwnerIds] },
      // 2026-11-20 07:41 #20: 20 件で打ち切らず、複合カーソルで続きを読めるようにする。
      ...(cursorDate
        ? {
            OR: cursorIdParam
              ? [
                  { updatedAt: { lt: cursorDate } },
                  { updatedAt: cursorDate, id: { lt: cursorIdParam } },
                ]
              : [{ updatedAt: { lt: cursorDate } }],
          }
        : {}),
    },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    take: 20,
    include: {
      owner: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
      _count: { select: { members: true } },
    },
  });
  return NextResponse.json(lists);
}
