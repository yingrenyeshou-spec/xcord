import { prisma } from "@/lib/prisma";
import { hasServerPermission, canViewChannel } from "@/lib/permissions";
import { getRaisedHands } from "@/lib/stageHands";

export type StageUser = {
  id: string;
  username: string | null;
  displayName: string | null;
  avatarUrl: string | null;
};

export type StageSpeakerUser = StageUser & {
  promotedById: string | null;
  createdAt: string | null;
  /** オーナー／MANAGE_CHANNELS 持ちは行が無くてもスピーカー。 */
  implicit: boolean;
  role: "owner" | "moderator" | "speaker";
};

const userSelect = { id: true, username: true, displayName: true, avatarUrl: true } as const;

/** ステージ用ルート共通の前提確認。サーバー＋チャンネル（stage 型のみ）
 * ＋メンバー＋閲覧権限を確認し、モデレーターかどうかも返す。 */
export async function getStageContext(serverId: string, channelId: string, userId: string) {
  const server = await prisma.server.findUnique({ where: { id: serverId } });
  if (!server) return { error: "見つかりません", status: 404 } as const;
  const channel = await prisma.channel.findUnique({
    where: { id: channelId },
    include: { allowedRoles: true, allowedMembers: true },
  });
  if (!channel || channel.serverId !== serverId) return { error: "見つかりません", status: 404 } as const;
  if (channel.type !== "stage") return { error: "ステージチャンネルではありません", status: 400 } as const;
  const isOwner = server.ownerId === userId;
  const member = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId, serverId } },
    include: { roles: { include: { role: true } } },
  });
  if (!member) return { error: "このサーバーのメンバーではありません", status: 403 } as const;
  const myRoles = member.roles.map((r) => r.role);
  if (!canViewChannel(channel, { isOwner, roles: myRoles, serverMemberId: member.id })) {
    return { error: "権限がありません", status: 403 } as const;
  }
  const isModerator = isOwner || hasServerPermission("MANAGE_CHANNELS", { isOwner, roles: myRoles });
  return { server, channel, member, myRoles, isOwner, isModerator } as const;
}

/** ステージのスピーカー全員。並び順はオーナー → モデレーター → 昇格した順。
 * StageSpeaker にはリレーションが無いため、ユーザー情報は別途まとめて取得する。 */
export async function getStageSpeakers(
  serverId: string,
  channelId: string,
  ownerId: string,
): Promise<StageSpeakerUser[]> {
  const [rows, members] = await Promise.all([
    prisma.stageSpeaker.findMany({ where: { channelId }, orderBy: { createdAt: "asc" } }),
    prisma.serverMember.findMany({
      where: { serverId },
      include: { roles: { include: { role: true } } },
    }),
  ]);
  const moderatorIds = new Set<string>();
  for (const m of members) {
    const roles = m.roles.map((r) => r.role);
    if (hasServerPermission("MANAGE_CHANNELS", { isOwner: false, roles })) moderatorIds.add(m.userId);
  }
  const ids = new Set<string>([ownerId, ...moderatorIds]);
  for (const r of rows) ids.add(r.userId);
  const users = await prisma.user.findMany({ where: { id: { in: [...ids] } }, select: userSelect });
  const byId = new Map(users.map((u) => [u.id, u]));
  const out: StageSpeakerUser[] = [];
  const pushUser = (
    id: string,
    promotedById: string | null,
    createdAt: Date | null,
    implicit: boolean,
    role: "owner" | "moderator" | "speaker",
  ) => {
    const u = byId.get(id);
    if (!u) return;
    out.push({
      id: u.id,
      username: u.username,
      displayName: u.displayName,
      avatarUrl: u.avatarUrl,
      promotedById,
      createdAt: createdAt ? createdAt.toISOString() : null,
      implicit,
      role,
    });
  };
  pushUser(ownerId, null, null, true, "owner");
  for (const id of [...moderatorIds].sort()) {
    if (id !== ownerId) pushUser(id, null, null, true, "moderator");
  }
  for (const r of rows) {
    if (r.userId === ownerId || moderatorIds.has(r.userId)) continue;
    pushUser(r.userId, r.promotedById, r.createdAt, false, "speaker");
  }
  return out;
}

/** GET / POST の共通レスポンス。スピーカー＋挙手＋自分の立場。 */
export async function buildStageState(
  serverId: string,
  channelId: string,
  ownerId: string,
  me: string,
  opts: { isOwner: boolean; isModerator: boolean },
) {
  const speakers = await getStageSpeakers(serverId, channelId, ownerId);
  const speakerIds = new Set(speakers.map((s) => s.id));
  const hands = getRaisedHands(channelId);
  const handUserIds = hands.map((h) => h.userId);
  const handUsers = handUserIds.length
    ? await prisma.user.findMany({ where: { id: { in: handUserIds } }, select: userSelect })
    : [];
  const handById = new Map(handUsers.map((u) => [u.id, u]));
  const raisedHands = hands
    .filter((h) => handById.has(h.userId) && !speakerIds.has(h.userId))
    .map((h) => {
      const u = handById.get(h.userId)!;
      return {
        id: u.id,
        username: u.username,
        displayName: u.displayName,
        avatarUrl: u.avatarUrl,
        raisedAt: new Date(h.raisedAt).toISOString(),
      };
    });
  return {
    channelId,
    speakers,
    raisedHands,
    isSpeaker: speakerIds.has(me),
    isModerator: opts.isModerator,
    isOwner: opts.isOwner,
    handRaised: hands.some((h) => h.userId === me),
  };
}

/** スピーカー変更を voice:<channelId> ルームへ送る。
 * pushGameState（src/lib/gameApi.ts）と同じ形。REST から呼ぶ。 */
export async function broadcastStageSpeakers(serverId: string, channelId: string, ownerId: string) {
  try {
    const io = (global as any)._io;
    if (!io) return;
    const speakers = await getStageSpeakers(serverId, channelId, ownerId);
    io.to(`voice:${channelId}`).emit("stage:speakers", {
      channelId,
      speakers: speakers.map((s) => s.id),
    });
  } catch (err) {
    console.error("[broadcastStageSpeakers] failed", err);
  }
}
