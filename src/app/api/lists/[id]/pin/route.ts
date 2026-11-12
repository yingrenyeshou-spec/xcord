import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

// POST /api/lists/[id]/pin — リストをホームに固定する/外す（C-11 の残り）。
// 自分のリストも、見られる公開リストも固定できる。固定は最大5つまで。
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const meId = session.user.id;
  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  const pinned = body?.pinned;
  if (typeof pinned !== "boolean") {
    return NextResponse.json({ error: "pinned が必要です" }, { status: 400 });
  }

  const list = await prisma.userList.findUnique({ where: { id } });
  if (!list) return NextResponse.json({ error: "リストが見つかりません" }, { status: 404 });
  if (list.ownerId !== meId && !list.isPublic) {
    return NextResponse.json({ error: "リストが見つかりません" }, { status: 404 });
  }
  if (list.ownerId !== meId) {
    const blocked = await prisma.block.findFirst({
      where: {
        OR: [
          { blockerId: list.ownerId, blockedId: meId },
          { blockerId: meId, blockedId: list.ownerId },
        ],
      },
    });
    if (blocked) return NextResponse.json({ error: "リストが見つかりません" }, { status: 404 });
  }

  const me = await prisma.user.findUnique({ where: { id: meId }, select: { pinnedListIds: true } });
  const current: string[] = me?.pinnedListIds || [];
  if (pinned && !current.includes(id) && current.length >= 5) {
    return NextResponse.json({ error: "固定できるリストは5つまでです" }, { status: 400 });
  }
  const next = pinned
    ? [...current.filter((x) => x !== id), id]
    : current.filter((x) => x !== id);
  await prisma.user.update({ where: { id: meId }, data: { pinnedListIds: next } });
  return NextResponse.json({ pinned, listId: id });
}
