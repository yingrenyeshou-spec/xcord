// 「AIメンション(@Xcord)」機能: 投稿(ポスト)側のフック。
// 親投稿チェーンと補助コンテキストをまとめてLLMに渡し、AIユーザーとして返信投稿を自動生成する。

import { prisma } from "./prisma";
import { getAiUser, isAiMentioned, stripAiMention, AI_USERNAME } from "./aiBot";
import { generateAiReplyWithFallback, buildAiReplySteps, type ContextTurn } from "./aiReply";
import { safeAiCall } from "./ai";
import { getAiSettings, resolveAiProvider } from "./aiProviderRouter";
import { logger } from "./logger";
import { pushAiPost, pushNotification } from "./realtimeNotify";
import { shouldNotify } from "./notifyPrefs";
import { shapePoll } from "./pollTypes";
import { buildAiPostExtraContext } from "./aiRichContext";
import { startAiLearningScheduler } from "./aiLearning";

const MAX_THREAD_DEPTH = 6;

async function buildThreadTurns(postId: string, aiUserId: string): Promise<ContextTurn[]> {
  const turns: ContextTurn[] = [];
  let currentId: string | null = postId;
  let depth = 0;

  while (currentId && depth < MAX_THREAD_DEPTH) {
    const post:
      | {
          id: string;
          content: string;
          authorId: string;
          parentId: string | null;
          author: { id: string; username: string; displayName: string };
        }
      | null = await prisma.post.findUnique({
      where: { id: currentId },
      select: {
        id: true,
        content: true,
        authorId: true,
        parentId: true,
        author: { select: { id: true, username: true, displayName: true } },
      },
    });
    if (!post) break;
    turns.unshift({
      authorName: `${post.author.displayName} (@${post.author.username}) uid=${post.author.id}`,
      content: stripAiMention(post.content),
      isAi: post.authorId === aiUserId,
    });
    currentId = post.parentId;
    depth++;
  }
  return turns;
}

export async function maybeGenerateAiPostReply(post: {
  id: string;
  content: string;
  parentId: string | null;
  quotePostId?: string | null;
}) {
  startAiLearningScheduler();

  const aiUser = await safeAiCall("getAiUser", () => getAiUser());
  if (!aiUser) return;

  const mentioned = isAiMentioned(post.content);

  // メンションが無くても、AIの投稿への「普通のリプライ」または「引用」であれば反応する。
  let repliedToAi = false;
  let quotedAi = false;
  if (post.parentId) {
    const parent = await prisma.post.findUnique({ where: { id: post.parentId }, select: { authorId: true } });
    repliedToAi = parent?.authorId === aiUser.id;
  }
  if (post.quotePostId) {
    const quoted = await prisma.post.findUnique({ where: { id: post.quotePostId }, select: { authorId: true } });
    quotedAi = quoted?.authorId === aiUser.id;
  }
  if (!mentioned && !repliedToAi && !quotedAi) return;

  const target = await prisma.post.findUnique({ where: { id: post.id }, select: { visibility: true, authorId: true } });

  const turns = await buildThreadTurns(post.id, aiUser.id);
  const wantsAuxiliaryContext = /(要約|まとめ|画像|写真|スクショ|引用|リンク|URL|これ何|どう思う|感想)/i.test(post.content);
  const extraContext = wantsAuxiliaryContext
    ? await safeAiCall("buildAiPostExtraContext", () => buildAiPostExtraContext({ postId: post.id, requesterUserId: target?.authorId || null }))
    : "";

  let replyText: string | null = null;
  try {
    // ツイート返信(@Xcordメンション)は、管理画面のAI設定(既定プロバイダ/手動切替/使用量による
    // 自動フェイルオーバー)で決まったプロバイダを最優先で試す。それが失敗 or 拒否/説教っぽい
    // 返信だった場合は、残りの候補(別プロバイダ・別モデル)へ順にフォールバックする
    // (レート制限はモデル単位なので、直前と別モデルにすることで枠を分散させる)。
    const settings = await getAiSettings();
    const preferred = await resolveAiProvider(settings.defaultProvider);
    const steps = buildAiReplySteps(preferred);
    replyText = await generateAiReplyWithFallback(turns, steps, extraContext || "", "mention", target?.authorId ?? null);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error("AI call failed: generateAiReply(post)", { message });
    replyText = /\b429\b/.test(message)
      ? "今AI側が混み合ってて返信生成に失敗した。少し待ってもう一回メンションして。"
      : null;
  }
  if (!replyText) return;

  const created = await prisma.post.create({
    data: {
      content: replyText,
      authorId: aiUser.id,
      parentId: post.id,
      visibility: target?.visibility || "public",
    },
    include: {
      author: {
        select: { id: true, username: true, displayName: true, avatarUrl: true, isPrivate: true, isVerified: true, isAdmin: true },
      },
      _count: { select: { reposts: true, replies: true } },
      poll: { include: { options: true, votes: true } },
    },
  });

  pushAiPost({
    ...created,
    poll: (created as any).poll ? shapePoll((created as any).poll, aiUser.id) : null,
    reactions: [],
    liked: false,
    reposted: false,
    bookmarked: false,
  });

  // AIの返信も通常のリプライと同じく「コメント通知」を出す
  // (これまでpushAiPost/DB保存のみでnotificationが一切作られておらず、
  //  メンションされた側にリプライ通知が届かない不具合になっていた)
  const recipientId = target?.authorId;
  // 2026-11-21 B2 (daily #2): 通常の返信と同じブロック/ミュート除外を通す。
  // @Xcord をブロック/ミュートした相手には AI 返信の通知を送らない
  // (返信投稿自体はスレッドに残る。通知だけを止める)。
  let aiReplyExcluded = false;
  if (recipientId && recipientId !== aiUser.id) {
    const [blockedByRecipient, blockedByAi, mutedByRecipient] = await Promise.all([
      prisma.block.findFirst({ where: { blockerId: recipientId, blockedId: aiUser.id }, select: { id: true } }),
      prisma.block.findFirst({ where: { blockerId: aiUser.id, blockedId: recipientId }, select: { id: true } }),
      prisma.mute.findFirst({ where: { muterId: recipientId, mutedId: aiUser.id }, select: { id: true } }),
    ]);
    aiReplyExcluded = !!(blockedByRecipient || blockedByAi || mutedByRecipient);
  }
  // 2026-11-21 B2 (0741 #1): comment 行は一覧・集計で表示されない
  // デッド行のため作らない。返信通知は PostReplyNotifState に一本化する。
  if (!aiReplyExcluded && recipientId && recipientId !== aiUser.id && (await safeAiCall("shouldNotify(aiReply)", () => shouldNotify(recipientId, "comment")))) {
    await pushNotification({
      recipientId,
      type: "comment",
      actorId: aiUser.id,
      entityId: created.id,
      // 2026-12-10 連続スイープ 2341 #5: 親投稿IDも載せる（閲覧中判定用）。
      // post は返信先（親投稿）。
      parentId: post.id,
      preview: replyText ? replyText.slice(0, 140) : null,
    });
    await prisma.postReplyNotifState.upsert({
      where: { userId_postId: { userId: recipientId, postId: post.id } },
      create: {
        userId: recipientId,
        postId: post.id,
        count: 1,
        lastActorId: aiUser.id,
        lastActorName: aiUser.displayName,
        read: false,
        lastSeenAt: new Date(),
      },
      update: {
        count: { increment: 1 },
        lastActorId: aiUser.id,
        lastActorName: aiUser.displayName,
        read: false,
        lastSeenAt: new Date(),
      },
    });
  }
}

export { AI_USERNAME };
