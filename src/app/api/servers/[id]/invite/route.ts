import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { generateAvailableInviteCode } from "@/lib/server-invites";

export async function GET(_: Request, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: "未認証" }, { status: 401 });
  }

  const server = await prisma.server.findUnique({
    where: { id: params.id },
    select: {
      ownerId: true,
      inviteCode: true,
      isPublic: true,
      members: {
        where: { userId: session.user.id },
        select: { id: true },
      },
    },
  });

  if (!server) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (server.members.length === 0) {
    return NextResponse.json({ error: "このサーバーのメンバーではありません" }, { status: 403 });
  }

  return NextResponse.json({
    code: server.inviteCode,
    isPublic: server.isPublic,
    isOwner: server.ownerId === session.user.id,
  });
}

export async function POST(_: Request, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: "未認証" }, { status: 401 });
  }

  const server = await prisma.server.findUnique({
    where: { id: params.id },
    select: { ownerId: true },
  });
  if (!server) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (server.ownerId !== session.user.id) {
    return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  }

  const inviteCode = await generateAvailableInviteCode();
  await prisma.server.update({
    where: { id: params.id },
    data: { inviteCode },
  });

  return NextResponse.json({ code: inviteCode });
}
