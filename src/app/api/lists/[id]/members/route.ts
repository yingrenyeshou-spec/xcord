import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { prismaErrorResponse } from "@/lib/apiErrors";

// P2-3: リストへのメンバー追加・削除。すべて所有者のみ。
// POST { username } — username で指定して追加 (自分自身も追加できる)。
// DELETE ?userId= — メンバーを外す。
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const { id } = await params;
  let body: any = null;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  }
  const username = String(body?.username || "").trim().replace(/^@/, "");
  if (!username) return NextResponse.json({ error: "ユーザー名が必要です" }, { status: 400 });
  const list = await prisma.userList.findUnique({
    where: { id },
    include: { _count: { select: { members: true } } },
  });
  if (!list || list.ownerId !== session.user.id) {
    return NextResponse.json({ error: "リストが見つかりません" }, { status: 404 });
  }
  if (list._count.members >= 500) {
    return NextResponse.json({ error: "リストのメンバーは 500 人までです" }, { status: 400 });
  }
  const target = await prisma.user.findUnique({
    where: { username },
    select: { id: true, username: true, displayName: true, avatarUrl: true },
  });
  if (!target) return NextResponse.json({ error: "ユーザーが見つかりません" }, { status: 404 });
  // ブロック関係がある相手はリストに追加できない (フォロー POST と同じ双方向確認)。
  const blocked = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: session.user.id, blockedId: target.id },
        { blockerId: target.id, blockedId: session.user.id },
      ],
    },
    select: { id: true },
  });
  if (blocked) return NextResponse.json({ error: "ブロック関係のため追加できません" }, { status: 403 });
  try {
    await prisma.userListMember.upsert({
      where: { listId_userId: { listId: id, userId: target.id } },
      create: { listId: id, userId: target.id },
      update: {},
    });
  } catch (err) {
    return prismaErrorResponse(err, "POST /api/lists/[id]/members");
  }
  return NextResponse.json({ ok: true, user: target }, { status: 201 });
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const { id } = await params;
  const { searchParams } = new URL(req.url);
  const userId = (searchParams.get("userId") || "").trim();
  if (!userId) return NextResponse.json({ error: "userId が必要です" }, { status: 400 });
  const list = await prisma.userList.findUnique({ where: { id }, select: { ownerId: true } });
  if (!list || list.ownerId !== session.user.id) {
    return NextResponse.json({ error: "リストが見つかりません" }, { status: 404 });
  }
  await prisma.userListMember.deleteMany({ where: { listId: id, userId } });
  return NextResponse.json({ ok: true });
}
