import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { generateAvailableInviteCode } from "@/lib/server-invites";
import { canViewChannel } from "@/lib/permissions";
import { pushServerEvent, pushUserEvent } from "@/lib/realtimeNotify";

// 参加中のサーバー一覧
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const memberships = await prisma.serverMember.findMany({
    where: { userId: session.user.id },
    include: {
      roles: { include: { role: true } },
      server: {
        include: {
          channels: { include: { allowedRoles: true, allowedMembers: true } },
          _count: { select: { members: true } },
        },
      },
    },
  });
  return NextResponse.json(
    memberships.map((m) => {
      const isOwner = m.server.ownerId === session.user.id;
      const roles = m.roles.map((r) => r.role);
      const channels = m.server.channels.filter((c) => canViewChannel(c, { isOwner, roles, serverMemberId: m.id }));
      return { ...m.server, channels, role: m.role };
    })
  );
}

// サーバー作成 (テキストチャット1 + ボイスチャット1を自動生成)
export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const body = await req.json();
  const name = String(body.name || "").slice(0, 50).trim();
  if (!name) return NextResponse.json({ error: "名前は必須です" }, { status: 400 });

  const inviteCode = await generateAvailableInviteCode();
  const server = await prisma.server.create({
    data: {
      name,
      description: body.description || null,
      iconUrl: body.iconUrl || null,
      isPublic: body.isPublic !== false,
      inviteCode,
      ownerId: session.user.id,
      members: { create: { userId: session.user.id, role: "owner" } },
      channels: {
        create: [
          { name: "テキストチャット", type: "text" },
          { name: "ボイスチャット", type: "voice" },
        ],
      },
    },
    include: { channels: true },
  });
  pushServerEvent(server.id, "server:created", { server });
  pushUserEvent(session.user.id, "server:list-changed", { action: "created", server });
  return NextResponse.json(server);
}
