// 「AIチャンネル」機能: Discord風チャンネル側のフック。
// channels/[id]/messages/route.ts の POST から呼ばれる。
// サーバー設定(Server.aiEnabled / aiChannelId / aiAutoReplyAll)に応じて、
// 指定チャンネルでの全発言 or @Xcordメンション時にAIが自動返信する。

import { prisma } from "./prisma";
import { getAiUser, isAiMentioned, stripAiMention } from "./aiBot";
import { generateAiReply, type ContextTurn } from "./aiReply";
import { safeAiCall, type AiProvider } from "./ai";
import { pushAiChannelMessage } from "./realtimeNotify";

const MAX_HISTORY = 10;

export async function maybeGenerateAiChannelReply(params: {
  channelId: string;
  serverId: string;
  message: { id: string; content: string; userId: string };
}) {
  const server = await prisma.server.findUnique({
    where: { id: params.serverId },
    select: { aiEnabled: true, aiChannelId: true, aiAutoReplyAll: true, aiProvider: true, name: true },
  });
  if (!server?.aiEnabled || server.aiChannelId !== params.channelId) return;

  const mentioned = isAiMentioned(params.message.content);
  if (!server.aiAutoReplyAll && !mentioned) return;

  const aiUser = await safeAiCall("getAiUser", () => getAiUser());
  if (!aiUser) return;
  if (params.message.userId === aiUser.id) return; // AI自身の発言には反応しない

  const history = await prisma.channelMessage.findMany({
    where: { channelId: params.channelId },
    orderBy: { createdAt: "desc" },
    take: MAX_HISTORY,
    select: { content: true, userId: true, user: { select: { displayName: true } } },
  });
  const turns: ContextTurn[] = history
    .reverse()
    .map((m) => ({ authorName: m.user.displayName, content: stripAiMention(m.content), isAi: m.userId === aiUser.id }));

  const provider = (server.aiProvider as AiProvider) === "gemini" ? "gemini" : "openrouter";
  const replyText = await safeAiCall("generateAiReply(channel)", () => generateAiReply(turns, provider));
  if (!replyText) return;

  const created = await prisma.channelMessage.create({
    data: {
      content: replyText,
      channelId: params.channelId,
      userId: aiUser.id,
      replyToId: mentioned ? params.message.id : null,
    },
    include: {
      user: { select: { id: true, username: true, displayName: true, avatarUrl: true, avatarDecoration: true, badges: true, isAdmin: true, createdAt: true } },
    },
  });

  pushAiChannelMessage({ ...created, reactions: [] }, params.channelId);
}
