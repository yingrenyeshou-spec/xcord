import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";

// GET /api/me/lists/pinned — ホームに固定中のリスト（固定した順）。
// 削除済み・非公開化された・ブロック関係ができたリストは表示から外す。
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const meId = session.user.id;
  // 2026-11-28 日次 #20: ピン留めリスト一覧も他フィードと同じ 30回/分に制限する。
  if (isRateLimited(`list-pinned:${meId}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const me = await prisma.user.findUnique({ where: { id: meId }, select: { pinnedListIds: true } });
  const ids: string[] = me?.pinnedListIds || [];
  if (ids.length === 0) return NextResponse.json([]);
  const lists = await prisma.userList.findMany({
    where: { id: { in: ids } },
    select: { id: true, name: true, isPublic: true, ownerId: true },
  });
  const byId = new Map(lists.map((l) => [l.id, l]));
  const blockedOwners = new Set(
    (
      await prisma.block.findMany({
        where: { OR: [{ blockerId: meId }, { blockedId: meId }] },
        select: { blockerId: true, blockedId: true },
      })
    ).flatMap((b) => [b.blockerId, b.blockedId])
  );
  const visible = ids
    .map((id) => byId.get(id))
    .filter((l): l is NonNullable<typeof l> => {
      if (!l) return false;
      if (l.ownerId !== meId && !l.isPublic) return false;
      if (l.ownerId !== meId && blockedOwners.has(l.ownerId)) return false;
      return true;
    })
    .map((l) => ({ id: l.id, name: l.name, isPublic: l.isPublic }));
  return NextResponse.json(visible);
}
