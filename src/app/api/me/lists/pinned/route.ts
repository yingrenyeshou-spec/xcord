import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { getExcludedAuthorIds } from "@/lib/postAccess";
import { canViewListOwner } from "@/lib/listAccess";
import { requireAdminSession } from "@/lib/requireAdmin";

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
    select: { id: true, name: true, isPublic: true, ownerId: true, owner: { select: { isPrivate: true } } },
  });
  const byId = new Map(lists.map((l) => [l.id, l]));
  // 2026-12-13 連続スイープ 1541 #59: 詳細・TL・ピンPOSTと同じ可視判定を
  // ここにも当てる。従来は isPublic とブロックだけを見ていたため、所有者が
  // 鍵アカウント化／ミュート対象になってもリスト名が出続けていた。
  const excludedOwnerIds = await getExcludedAuthorIds(meId);
  const isAdmin = session.user.isAdmin ? !!(await requireAdminSession()) : false;
  const ownerViewable = new Map<string, boolean>();
  await Promise.all(
    [...new Map(lists.map((l) => [l.ownerId, l])).values()].map(async (l) => {
      ownerViewable.set(
        l.ownerId,
        l.ownerId === meId ||
          (!excludedOwnerIds.has(l.ownerId) &&
            (await canViewListOwner({ meId, ownerId: l.ownerId, ownerPrivate: l.owner?.isPrivate, isAdmin })))
      );
    })
  );
  const visible = ids
    .map((id) => byId.get(id))
    .filter((l): l is NonNullable<typeof l> => {
      if (!l) return false;
      if (l.ownerId !== meId && !l.isPublic) return false;
      if (!ownerViewable.get(l.ownerId)) return false;
      return true;
    })
    .map((l) => ({ id: l.id, name: l.name, isPublic: l.isPublic }));
  return NextResponse.json(visible);
}
