import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canViewChannel } from "@/lib/permissions";
import { isRateLimited } from "@/lib/rateLimit";

// サーバーレール専用の軽量一覧。GET /api/servers はサーバー全体の構造
// （全チャンネル＋権限＋メンバー数）を丸ごと返すため、30秒ポーリングの
// レールには重すぎる。ここではレール表示に必要な分だけ返す。
// id / name / iconUrl / ownerId / folderId / position + チャンネルの id・name・type。
// プライベートチャンネルは /api/servers と同じ canViewChannel で絞り込む
// （名前の漏洩防止）。並び順も /api/servers と同じ（position 昇順、未設定は joinedAt 昇順）。
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-14 連続スイープ 0941 #14: 30秒ポーリング想定でも連打は
  // 30回/分で止める (ポーリング 2回/分には影響しない)。
  if (isRateLimited(`servers-rail:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得が多すぎます" }, { status: 429 });
  }
  const memberships = await prisma.serverMember.findMany({
    where: { userId: session.user.id },
    orderBy: [{ position: "asc" }, { joinedAt: "asc" }],
    select: {
      id: true,
      folderId: true,
      position: true,
      roles: { select: { role: true } },
      server: {
        select: {
          id: true,
          name: true,
          iconUrl: true,
          ownerId: true,
          channels: {
            select: {
              id: true,
              name: true,
              type: true,
              isPrivate: true,
              allowedRoles: { select: { roleId: true, canView: true } },
              allowedMembers: { select: { serverMemberId: true, canView: true } },
            },
          },
        },
      },
    },
  });
  return NextResponse.json(
    memberships.map((m) => {
      const isOwner = m.server.ownerId === session.user.id;
      const roles = m.roles.map((r) => r.role);
      const channels = m.server.channels
        .filter((c) => canViewChannel(c, { isOwner, roles, serverMemberId: m.id }))
        .map((c) => ({ id: c.id, name: c.name, type: c.type }));
      return {
        id: m.server.id,
        name: m.server.name,
        iconUrl: m.server.iconUrl,
        ownerId: m.server.ownerId,
        folderId: m.folderId,
        position: m.position,
        channels,
      };
    })
  );
}
