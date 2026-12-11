// チャンネルメッセージのメンション通知を、通常送信以外の経路
// (Bot / Webhook 送信、編集・削除時の差分) でも同じ扱いにするための共有ヘルパー。
// 通常送信 (POST /api/channels/[id]/messages) は従来のインライン実装のまま。
// 2026-11-23 設定班: 0741 #3 (編集・削除の反映) / 0741 #5 (Bot/Webhook の通知漏れ)。
import { prisma } from "./prisma";
import { extractMentions } from "./mentions";
import { filterNotifiable, getNotifyExcludedRecipientIds } from "./notifyPrefs";
import { pushNotification } from "./realtimeNotify";
import { getChannelNotifyLevels, canPushMention } from "./channelNotify";
import { getChannelAudience, canUseSpecialMention } from "./channelAudience";

const MENTION_PREVIEW_LEN = 80;
const MAX_MENTION_TARGETS = 20;

type MentionCtx = {
  channelId: string;
  serverId: string;
  actorId: string;
  content: string;
  // 2026-12-06 連続スイープ 0741 #3: 通知行とメッセージを結び付ける
  // (Notification.messageId)。渡さない場合は従来どおり messageId
  // なしで作る (Bot/Webhook など後から渡す経路は呼び出し側で付ける)。
  messageId?: string | null;
  // 返信先メッセージの投稿者 (返信時は内容に @ が無くても通知対象になる)。
  replyToUserId?: string | null;
};

// 本文から通知候補の受信者 ID を求める (通常送信と同じ判定)。
// ユーザー名メンション + ロールメンション + @everyone/@here (権限持ちのみ) + 返信先。
// チャンネルを見られない人・ブロック/ミュート関係・通知 OFF・
// チャンネルミュート/通知レベル「なし」の人は除外する。最大20人。
export async function resolveChannelMentionRecipientIds(ctx: MentionCtx): Promise<string[]> {
  const audience = await getChannelAudience(ctx.channelId);
  if (!audience) return [];
  const audienceIds = audience.memberUserIds.filter((id) => id !== ctx.actorId);
  const audienceSet = new Set(audienceIds);
  const candidateIds = new Set<string>();
  const mentionedRaw = extractMentions(ctx.content, { specialMentionsEnabled: true });
  if (mentionedRaw.length > 0) {
    const users = await prisma.user.findMany({ where: { username: { in: mentionedRaw } }, select: { id: true } });
    for (const u of users) candidateIds.add(u.id);
  }
  // @ロール名 (mentionable なロールのみ)。@everyone は下の特殊メンション経路で扱う。
  const tokens = Array.from(ctx.content.matchAll(/@([\p{L}\p{N}_]{1,30})/gu)).map((m) => m[1].toLowerCase());
  const uniqueTokens = Array.from(new Set(tokens)).filter((t) => t !== "everyone" && t !== "here");
  if (uniqueTokens.length > 0) {
    const mentionableRoles = await prisma.role.findMany({
      where: { serverId: ctx.serverId, mentionable: true, isEveryone: false },
      select: { id: true, name: true },
    });
    const matchedRoleIds = mentionableRoles
      .filter((r) => uniqueTokens.includes(r.name.toLowerCase()))
      .map((r) => r.id);
    if (matchedRoleIds.length > 0) {
      const roleMembers = await prisma.serverMemberRole.findMany({
        where: { roleId: { in: matchedRoleIds } },
        include: { member: { select: { userId: true } } },
      });
      for (const rm of roleMembers) candidateIds.add(rm.member.userId);
    }
  }
  if (ctx.replyToUserId) candidateIds.add(ctx.replyToUserId);
  const rawLower = ctx.content.toLowerCase();
  const usesEveryone = /(^|[^a-z0-9_])@everyone(?![a-z0-9_])/.test(rawLower);
  const usesHere = /(^|[^a-z0-9_])@here(?![a-z0-9_])/.test(rawLower);
  if ((usesEveryone || usesHere) && (await canUseSpecialMention(ctx.serverId, ctx.actorId, audience.ownerId))) {
    const isOnline = (id: string) => !!(global as any)._presenceControl?.isOnline?.(id);
    for (const id of audienceIds) if (usesEveryone || isOnline(id)) candidateIds.add(id);
  }
  const targetIds = Array.from(candidateIds).filter((id) => id !== ctx.actorId && audienceSet.has(id));
  const excludedIds = await getNotifyExcludedRecipientIds(ctx.actorId, targetIds);
  const unblockedIds = targetIds.filter((id) => !excludedIds.has(id));
  const notifiableIds = await filterNotifiable(unblockedIds, "mention");
  // 2026-11-28 0741 #1: サーバー全体のミュート / notifyLevel "none" の
  // 人にもメンションのプッシュを送らない (赤バッジ自体は残す)。
  // 判定は channelNotify の effectiveLevel で通常送信と共有。
  let mentionedTargets = notifiableIds;
  if (notifiableIds.length > 0) {
    const levels = await getChannelNotifyLevels(notifiableIds, ctx.channelId, ctx.serverId);
    mentionedTargets = notifiableIds.filter((id) => canPushMention(levels.get(id) ?? { muted: false, level: "all" }));
  }
  return mentionedTargets.slice(0, MAX_MENTION_TARGETS);
}

// メンション通知を作る (DB 行 + MentionReadState + リアルタイム push)。
// recipientIds を渡すとその宛先だけに送る (編集時の追加分など)。
export async function notifyChannelMentions(ctx: MentionCtx & { recipientIds?: string[] }): Promise<string[]> {
  const targets = ctx.recipientIds ?? (await resolveChannelMentionRecipientIds(ctx));
  if (targets.length === 0) return [];
  const [channel, actor] = await Promise.all([
    prisma.channel.findUnique({
      where: { id: ctx.channelId },
      select: { name: true, server: { select: { name: true } } },
    }),
    prisma.user.findUnique({
      where: { id: ctx.actorId },
      select: { id: true, username: true, displayName: true, avatarUrl: true, isAdmin: true },
    }),
  ]);
  if (!channel || !actor) return [];
  const contextLabel = `${channel.server.name} ・ #${channel.name}`;
  const preview = ctx.content.slice(0, MENTION_PREVIEW_LEN);
  await prisma.notification.createMany({
    data: targets.map((id) => ({
      type: "mention",
      recipientId: id,
      actorId: ctx.actorId,
      entityId: ctx.channelId,
      serverId: ctx.serverId,
      messageId: ctx.messageId ?? null,
      contextLabel,
      preview,
    })),
  });
  await Promise.all(
    targets.map((id) =>
      prisma.mentionReadState.upsert({
        where: { userId_channelId: { userId: id, channelId: ctx.channelId } },
        update: { count: { increment: 1 }, read: false, lastSeenAt: new Date(), serverId: ctx.serverId },
        create: { userId: id, channelId: ctx.channelId, serverId: ctx.serverId, count: 1, read: false, lastSeenAt: new Date() },
      })
    )
  );
  await Promise.all(
    targets.map((id) =>
      pushNotification({
        recipientId: id,
        type: "mention",
        actorId: ctx.actorId,
        actor,
        entityId: ctx.channelId,
        serverId: ctx.serverId,
        // 2026-12-09 連続スイープ 1541 #2: バナー／OS通知タップでも
        // 該当メッセージへ直行できるよう、DB 行と同じ messageId を
        // ペイロードに載せる（通常送信の 0741 #1 と同じ形）。ctx に
        // messageId が無い古い呼び出しは従来どおり null。
        messageId: ctx.messageId ?? null,
        contextLabel,
        preview,
      })
    )
  );
  return targets;
}

// 2026-12-10 連続スイープ 1541 #9: 編集でメンション宛先が変わらない受信者
// の既存行の preview を新しい文面に書き換える (作成時と同じ
// MENTION_PREVIEW_LEN=80 切り詰め)。preview が null の行は触らない。
// messageId が無い古い呼び出しでは何もしない。
export async function updateChannelMessageMentionPreviews(ctx: MentionCtx & { recipientIds?: string[] }): Promise<void> {
  if (!ctx.messageId) return;
  const preview = ctx.content.slice(0, MENTION_PREVIEW_LEN);
  await prisma.notification
    .updateMany({
      where: {
        type: "mention",
        entityId: ctx.channelId,
        serverId: ctx.serverId,
        messageId: ctx.messageId,
        preview: { not: null },
        ...(ctx.recipientIds ? { recipientId: { in: ctx.recipientIds } } : {}),
      },
      data: { preview: preview || null },
    })
    .catch(() => null);
}

// メッセージ削除・編集でメンションが無くなった受信者の通知を掃除する。
// recipientIds を渡すとその宛先だけを掃除する (編集時の差分用)。
// 渡さない場合は旧本文から宛先を求める (削除時用)。
// 2026-12-06 連続スイープ 0741 #3: ctx.messageId があれば、その
// メッセージ由来の通知行だけを messageId で特定して行ごと削除する
// (削除された本文が通知一覧・未読バッジに残らない)。MentionReadState
// は実際に消した行数だけ減算する。
// messageId が無い場合 (マイグレーション前に作られた行) だけ、従来の
// 近似フォールバックを使う: messageId が NULL の最新行の preview を
// null 化する (messageId 付きの生きている行を誤って消さないよう、
// NULL 行に限定する)。
export async function removeChannelMessageMentions(ctx: MentionCtx & { recipientIds?: string[] }): Promise<string[]> {
  const targets = ctx.recipientIds ?? (await resolveChannelMentionRecipientIds(ctx));
  if (targets.length === 0) return [];
  for (const id of targets) {
    let removed = 0;
    if (ctx.messageId) {
      const res = await prisma.notification
        .deleteMany({
          where: {
            type: "mention",
            recipientId: id,
            actorId: ctx.actorId,
            entityId: ctx.channelId,
            serverId: ctx.serverId,
            messageId: ctx.messageId,
          },
        })
        .catch(() => null);
      removed = res?.count ?? 0;
    }
    if (removed === 0) {
      const legacy = await prisma.notification.findFirst({
        where: {
          type: "mention",
          recipientId: id,
          actorId: ctx.actorId,
          entityId: ctx.channelId,
          serverId: ctx.serverId,
          messageId: null,
        },
        orderBy: { createdAt: "desc" },
        select: { id: true },
      });
      if (legacy) {
        await prisma.notification.update({ where: { id: legacy.id }, data: { preview: null } }).catch(() => null);
        removed = 1;
      }
    }
    if (removed > 0) {
      await prisma.mentionReadState
        .updateMany({ where: { userId: id, channelId: ctx.channelId }, data: { count: { decrement: removed } } })
        .catch(() => null);
    }
  }
  // 減算で 0 を下回った分を 0 に戻す。
  await prisma.mentionReadState
    .updateMany({ where: { userId: { in: targets }, channelId: ctx.channelId, count: { lt: 0 } }, data: { count: 0 } })
    .catch(() => null);
  return targets;
}
