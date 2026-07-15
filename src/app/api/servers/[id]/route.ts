import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export async function GET(_: Request, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const server = await prisma.server.findUnique({
    where: { id: params.id },
    include: {
      channels: { orderBy: { createdAt: "asc" } },
      members: {
        include: { user: { select: { id: true, username: true, displayName: true, avatarUrl: true } } },
      },
    },
  });
  if (!server) return NextResponse.json({ error: "見つかりません" }, { status: 404 });

  const isMember = server.members.some((m) => m.userId === session.user.id);
  if (!isMember) return NextResponse.json({ error: "このサーバーのメンバーではありません" }, { status: 403 });

  return NextResponse.json(server);
}

// 公開・非公開設定の変更(オーナーのみ)
export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  const server = await prisma.server.findUnique({ where: { id: params.id } });
  if (!server) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (server.ownerId !== session.user.id) {
    return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  }

  const body = await req.json();
  if (typeof body.isPublic !== "boolean") {
    return NextResponse.json({ error: "isPublicには真偽値を指定してください" }, { status: 400 });
  }

  const updated = await prisma.server.update({
    where: { id: params.id },
    data: { isPublic: body.isPublic },
    select: { id: true, isPublic: true },
  });
  return NextResponse.json(updated);
}

// サーバー削除(オーナーのみ)
export async function DELETE(_: Request, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const server = await prisma.server.findUnique({ where: { id: params.id } });
  if (!server) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (server.ownerId !== session.user.id) return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  await prisma.server.delete({ where: { id: params.id } });
  return NextResponse.json({ ok: true });
}
