import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { generateAvailableInviteCode } from "@/lib/server-invites";
import { checkRateLimited } from "@/lib/rateLimitRedis";
import { canViewChannel } from "@/lib/permissions";
import { pushServerEvent, pushUserEvent } from "@/lib/realtimeNotify";
import { nextServerPosition } from "@/lib/serverPosition";
import { parseJsonBody } from "@/lib/safeJson";
import { safeText } from "@/lib/validation";

// 参加中のサーバー一覧
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const memberships = await prisma.serverMember.findMany({
    where: { userId: session.user.id },
    // P2-4: ユーザーの並び替え順 (position 昇順、未設定は joinedAt 昇順)。
    orderBy: [{ position: "asc" }, { joinedAt: "asc" }],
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
      // P2-4: レールの並び替え・フォルダ表示用に membership の情報も返す。
      return { ...m.server, channels, role: m.role, folderId: m.folderId, position: m.position };
    })
  );
}

// サーバー作成 (テキストチャット1 + ボイスチャット1を自動生成)
export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // C6: サーバー作成に制限がなかった。ユーザー単位 5 件/時 + IP 単位 20 件/時。
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  if (
    (await checkRateLimited(`server:create:user:${session.user.id}`, 5, 60 * 60_000)) ||
    (await checkRateLimited(`server:create:ip:${ip}`, 20, 60 * 60_000))
  ) {
    return NextResponse.json({ error: "サーバーの作成回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }
  const body: any = await parseJsonBody(req);
  if (!body) return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  const name = String(body.name || "").slice(0, 50).trim();
  if (!name) return NextResponse.json({ error: "名前は必須です" }, { status: 400 });
  if (!safeText(50).safeParse(name).success) {
    return NextResponse.json({ error: "サーバー名に制御文字は使用できません" }, { status: 400 });
  }

  const inviteCode = await generateAvailableInviteCode();
  // 作成したサーバーは未分類の末尾に追加する (既定値 0 だと
  // 並び替え済みのレールで先頭に割り込んでしまう)。
  const position = await nextServerPosition(session.user.id, null);
  const server = await prisma.server.create({
    data: {
      name,
      description: body.description || null,
      iconUrl: body.iconUrl || null,
      isPublic: body.isPublic !== false,
      inviteCode,
      ownerId: session.user.id,
      members: { create: { userId: session.user.id, role: "owner", position } },
      // B-50: サーバー作成時に @everyone ロールを作る（全員の基本ロール）。
      roles: { create: { name: "@everyone", position: 0, isEveryone: true } },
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
