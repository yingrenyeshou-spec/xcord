// 「AIチャンネル」機能: Discord風チャンネル側のフック。
// 指定チャンネルでの全発言 or @Xcordメンション時にAIが自動返信する。

import { prisma } from "./prisma";
import { getAiUser, isAiMentioned, stripAiMention } from "./aiBot";
import { generateAiReplyWithFallback, buildAiReplySteps, type ContextTurn } from "./aiReply";
import { safeAiCall, type AiProvider } from "./ai";
import { resolveAiProvider } from "./aiProviderRouter";
import { pushAiChannelMessage, pushUnreadChanged } from "./realtimeNotify";
import { notifyChannelMentions, notifyPlainChannelMessage } from "./channelMentions";
import { getChannelAudience } from "./channelAudience";
import { startAiLearningScheduler } from "./aiLearning";

const MAX_HISTORY = 3;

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

  // 返信AIは明示的に呼ばれた時だけ動かす。過去の「全投稿に返信」設定がDBに残っていても、
  // 会話を勝手に横取りしないよう安全側を既定にする。
  if (!mentioned && !repliedToAi) return;

  const shouldThreadReply = true;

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
  const preferred = await resolveAiProvider(configuredProvider);
  // 以前は選択中の1プロバイダ(例: Gemini)だけを単発で呼び、それが失敗する(APIキー未設定・
  // クォータ超過・一時的なエラーなど)と無反応のまま終わっていた。@メンション側と同じ
  // 5段フォールバック(希望プロバイダ→他プロバイダ→最終的に定型文)を使い、常に何かしら返信する。
  const steps = buildAiReplySteps(preferred);
  const replyText = await safeAiCall("generateAiReplyWithFallback(channel)", () =>
    generateAiReplyWithFallback(turns, steps, undefined, "channel", params.message.userId)
  );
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
  // 2026-12-13 連続スイープ 1541 #8: AI返信も通常送信と同じ通知を送る。
  // 返信先 (呼んだ人) はメンション扱い、それ以外は平文バナー＋未読更新。
  try {
    const mentionedIds = await notifyChannelMentions({
      channelId: params.channelId,
      serverId: params.serverId,
      actorId: aiUser.id,
      content: replyText,
      messageId: created.id,
      replyToUserId: params.message.userId,
    }).catch(() => [] as string[]);
    await notifyPlainChannelMessage({
      channelId: params.channelId,
      serverId: params.serverId,
      actorId: aiUser.id,
      content: replyText,
      messageId: created.id,
      excludeIds: mentionedIds,
    }).catch(() => null);
    const audience = await getChannelAudience(params.channelId).catch(() => null);
    if (audience) {
      pushUnreadChanged(audience.memberUserIds.filter((id) => id !== aiUser.id), {
        kind: "channel", channelId: params.channelId, serverId: params.serverId,
      });
    }
  } catch {
    // 通知の失敗で返信自体を失敗させない。
  }
}
