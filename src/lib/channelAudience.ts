import { prisma } from "./prisma";
import { canViewChannel, hasServerPermission } from "./permissions";

/**
 * チャンネルを閲覧できるメンバー(= 新着メッセージの未読・通知の宛先)を返す。
 * 非公開チャンネルはロール/個別許可で絞り込む。
 */
export async function getChannelAudience(channelId: string): Promise<{
  serverId: string;
  ownerId: string;
  memberUserIds: string[];
} | null> {
  const channel = await prisma.channel.findUnique({
    where: { id: channelId },
    select: {
      serverId: true,
      isPrivate: true,
      allowedRoles: { select: { roleId: true, canView: true } },
      allowedMembers: { select: { serverMemberId: true, canView: true } },
      server: {
        select: {
          ownerId: true,
          members: {
            // 2026-12-12 日次 #2 (通知班): @everyone の上限解除に伴い
            // 参加順で決定的にする (orderBy 無しでは順序未規定のため、
            // 上限を外しても誰に届くかが不定になる)。
            orderBy: { joinedAt: "asc" },
            select: {
              id: true,
              userId: true,
              roles: { select: { role: { select: { id: true, permissions: true } } } },
            },
          },
        },
      },
    },
  });
  if (!channel) return null;
  const ownerId = channel.server.ownerId;
  const memberUserIds = channel.server.members
    .filter((m) =>
      canViewChannel(channel, {
        isOwner: m.userId === ownerId,
        roles: m.roles.map((r) => r.role),
        serverMemberId: m.id,
      })
    )
    .map((m) => m.userId);
  return { serverId: channel.serverId, ownerId, memberUserIds };
}

// @everyone / @here を使えるのは、オーナーまたはメッセージ/チャンネル/サーバー管理権限を持つメンバーのみ
export async function canUseSpecialMention(serverId: string, userId: string, ownerId: string): Promise<boolean> {
  if (userId === ownerId) return true;
  const member = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId, serverId } },
    select: { roles: { select: { role: { select: { permissions: true } } } } },
  });
  const roles = (member?.roles || []).map((r) => r.role);
  return (
    hasServerPermission("MANAGE_MESSAGES", { isOwner: false, roles }) ||
    hasServerPermission("MANAGE_CHANNELS", { isOwner: false, roles }) ||
    hasServerPermission("MANAGE_SERVER", { isOwner: false, roles })
  );
}
