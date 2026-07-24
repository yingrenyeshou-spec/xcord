// 「AIチャンネル」機能: Discord風チャンネル側のフック。
// 指定チャンネルでの全発言 or @Xcordメンション時にAIが自動返信する。

import { prisma } from "./prisma";
import { getAiUser, isAiMentioned, stripAiMention } from "./aiBot";
import { generateAiReply, type ContextTurn } from "./aiReply";
import { safeAiCall, type AiProvider } from "./ai";
import { resolveAiProvider } from "./aiProviderRouter";
import { pushAiChannelMessage } from "./realtimeNotify";
import { buildAiChannelExtraContext } from "./aiRichContext";
import { startAiLearningScheduler } from "./aiLearning";

const MAX_HISTORY = 10;

export async function maybeGenerateAiChannelReply(params: {
  channelId: string;
  serverId: string;
  message: { id: string; content: string; userId: string; replyToId?: string | null };
}) {
  startAiLearningScheduler();
  const server = await prisma.server.findUnique({
    where: { id: params.serverId },
    select: { aiEnabled: true, aiChannelId: true, aiAutoReplyAll: true, aiProvider: true, name: true },
  });
  if (!server?.aiEnabled || server.aiChannelId !== params.channelId) return;

  const aiUser = await safeAiCall("getAiUser", () => getAiUser());
  if (!aiUser) return;
  if (params.message.userId === aiUser.id) return;

  const mentioned = isAiMentioned(params.message.content);

  // メンションが無くても、AIの発言への「普通の返信」であれば反応する。
  let repliedToAi = false;
  if (params.message.replyToId) {
    const replyTarget = await prisma.channelMessage.findUnique({
      where: { id: params.message.replyToId },
      select: { userId: true },
    });
    repliedToAi = replyTarget?.userId === aiUser.id;
  }

  if (!server.aiAutoReplyAll && !mentioned && !repliedToAi) return;

  const shouldThreadReply = mentioned || repliedToAi;

  const history = await prisma.channelMessage.findMany({
    where: { channelId: params.channelId },
    orderBy: { createdAt: "desc" },
    take: MAX_HISTORY,
    select: {
      content: true,
      userId: true,
      user: { select: { id: true, username: true, displayName: true } },
    },
  });
  const turns: ContextTurn[] = history.reverse().map((m) => ({
    authorName: `${m.user.displayName} (@${m.user.username}) uid=${m.user.id}`,
    content: stripAiMention(m.content),
    isAi: m.userId === aiUser.id,
  }));

  const rawProvider = server.aiProvider as AiProvider;
  const configuredProvider: AiProvider = rawProvider === "gemini" || rawProvider === "groq" || rawProvider === "openrouter" ? rawProvider : "gemini";
  // 管理画面のAI設定(手動切替 / 使用量に応じた自動フェイルオーバー)を反映した、実際に使うプロバイダ
  const provider = await resolveAiProvider(configuredProvider);
  const extraContext = (await safeAiCall("buildAiChannelExtraContext", () =>
    buildAiChannelExtraContext({
      serverId: params.serverId,
      channelId: params.channelId,
      messageId: params.message.id,
      requesterUserId: params.message.userId,
    })
  )) || "";

  const replyText = await safeAiCall("generateAiReply(channel)", () => generateAiReply(turns, provider, extraContext));
  if (!replyText) return;

  const created = await prisma.channelMessage.create({
    data: {
      content: replyText,
      channelId: params.channelId,
      userId: aiUser.id,
      replyToId: shouldThreadReply ? params.message.id : null,
    },
    include: {
      user: { select: { id: true, username: true, displayName: true, avatarUrl: true, avatarDecoration: true, badges: true, isAdmin: true, createdAt: true } },
    },
  });

  pushAiChannelMessage({ ...created, reactions: [] }, params.channelId);
}
