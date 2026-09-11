import { prisma } from "./prisma";

const DEFAULT_TEMPLATE = "🎉 {user} さんが参加しました。ようこそ!";
const messageUserSelect = {
  id: true,
  username: true,
  displayName: true,
  avatarUrl: true,
  avatarDecoration: true,
  badges: true,
  isAdmin: true,
  createdAt: true,
} as const;

export async function sendWelcomeMessage(serverId: string, userId: string) {
  try {
    const server = await prisma.server.findUnique({
      where: { id: serverId },
      select: { welcomeEnabled: true, welcomeChannelId: true, welcomeMessage: true },
    });
    if (!server?.welcomeEnabled || !server.welcomeChannelId) return;

    const user = await prisma.user.findUnique({ where: { id: userId }, select: { username: true } });
    if (!user) return;

    const template = server.welcomeMessage?.trim() || DEFAULT_TEMPLATE;
    const content = template.replaceAll("{user}", `@${user.username}`).slice(0, 2000);

    const msg = await prisma.channelMessage.create({
      data: { content, channelId: server.welcomeChannelId, userId, isSystem: true },
      include: { user: { select: messageUserSelect } },
    });

    const io = (global as any)._io;
    io?.to(`channel:${server.welcomeChannelId}`).emit("channel:new", { ...msg, reactions: [] });
  } catch (err) {
    console.error("[sendWelcomeMessage] failed", err);
  }
}
