import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// GET /api/lists/public — 公開リストの一覧（発見用）。
// ブロック関係にある所有者のリストは出さない。
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  const blocks = await prisma.block.findMany({
    where: { OR: [{ blockerId: me }, { blockedId: me }] },
    select: { blockerId: true, blockedId: true },
  });
  const hiddenOwnerIds = new Set(blocks.flatMap((b) => [b.blockerId, b.blockedId]));
  const lists = await prisma.userList.findMany({
    where: { isPublic: true, ownerId: { notIn: [...hiddenOwnerIds] } },
    orderBy: { updatedAt: "desc" },
    take: 20,
    include: {
      owner: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
      _count: { select: { members: true } },
    },
  });
  return NextResponse.json(lists);
}
