// チャンネルメッセージのメンション通知を、通常送信以外の経路
// (Bot / Webhook 送信、編集・削除時の差分) でも同じ扱いにするための共有ヘルパー。
// 通常送信 (POST /api/channels/[id]/messages) は従来のインライン実装のまま。
// 2026-11-23 設定班: 0741 #3 (編集・削除の反映) / 0741 #5 (Bot/Webhook の通知漏れ)。
import { prisma } from "./prisma";
import { extractMentions, MENTION_BOUNDARY_SOURCE } from "./mentions";
import { filterNotifiable, getNotifyExcludedRecipientIds } from "./notifyPrefs";
import { notifyNotificationsRemoved, pushNotification } from "./realtimeNotify";
import { getChannelNotifyLevels, canPushMention, canPushPlain } from "./channelNotify";
import { getChannelAudience, canUseSpecialMention } from "./channelAudience";

const MENTION_PREVIEW_LEN = 80;
// 2026-12-12 日次 #2 (通知班): 個別メンション・ロールメンション・
// 返信先の上限は 20 人のまま。@everyone/@here (権限チェック済みの
// 意図的な全体送信) だけ上限を外す。
const MAX_MENTION_TARGETS = 20;
// 2026-12-12 日次 #2 (通知班): @everyone/@here のファンアウトを
// チャンク化する際の 1 チャンクあたりの件数。
const MENTION_CHUNK_SIZE = 100;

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
  // 2026-12-13 連続スイープ 1541 #7: messageId 移行 (2026-12-06) 前に
  // 作られたメッセージかどうかの判定用。掃除の旧行フォールバックは
  // 移行前作成と確認できる場合だけに限定する。
  messageCreatedAt?: Date | string | null;
};

// 2026-12-15 連続スイープ 0741 #10: ロールメンションの照合。
// ロール名は空白・ハイフン等を含みうる (作成時は制御文字以外ほぼ自由)
// ため、トークン正規表現ではなく「@＋ロール名」のリテラル照合にする。
// - 直前境界: 個別メンションと同じ MENTION_BOUNDARY_SOURCE の文字か
//   文頭のときだけ (tanaka@admin のようなメール形で管理ロール全員へ
//   通知していた)。
// - 直後: 英数字・_・- が続く場合はより長い名前の一部とみなし不一致
//   (@admin2 で admin ロールを鳴らさない。@mod-team は mod ではなく
//   mod-team ロール)。
// - 同じ位置で複数ロール名が一致する場合は最長一致だけを採用する
//   (@mod team は "mod team" ロール優先、"mod" ロールは鳴らさない)。
// 戻り値は出現順 (index 昇順)。name は小文字化済みロール名。
export function findRoleMentionMatches(
  content: string,
  roleNames: Iterable<string>,
): { index: number; name: string }[] {
  const boundaryRe = new RegExp(`^${MENTION_BOUNDARY_SOURCE}$`);
  const lowerContent = content.toLowerCase();
  const names = Array.from(new Set(Array.from(roleNames, (n) => n.toLowerCase()))).filter(
    (n) => n.length > 0 && n !== "everyone" && n !== "here",
  );
  type Hit = { index: number; name: string; end: number };
  const hits: Hit[] = [];
  for (const name of names) {
    const needle = `@${name}`;
    let from = 0;
    for (;;) {
      const index = lowerContent.indexOf(needle, from);
      if (index === -1) break;
      from = index + 1;
      const prev = index > 0 ? content[index - 1] : "";
      if (prev && !boundaryRe.test(prev)) continue;
      const end = index + needle.length;
      const next = end < content.length ? content[end] : "";
      if (next && /[\p{L}\p{N}_-]/u.test(next)) continue;
      hits.push({ index, name, end });
    }
  }
  // 同位置は最長優先。採用済み区間と重なる一致は捨てる。
  hits.sort((a, b) => a.index - b.index || b.end - a.end);
  const accepted: { index: number; name: string }[] = [];
  let coveredUntil = -1;
  for (const hit of hits) {
    if (hit.index < coveredUntil) continue;
    accepted.push({ index: hit.index, name: hit.name });
    coveredUntil = hit.end;
  }
  return accepted;
}

// 2026-12-13 連続スイープ 2341 #20: 候補の並びを決定的にする。
// 返信先を最優先にし、個別メンションとロールメンションは本文での
// 出現順 (同じトークンでは個別→ロール、ロール内は username 順) に
// 並べる。従来は orderBy なし照会の順序で 20 人上限が切られ、
// 無関係な編集でも旧・新の 20 人が食い違って通知の付け外しが起きた。
// 通常送信 (channels/[id]/messages) のインライン実装と共有する。
export function orderMentionCandidateIds(args: {
  content: string;
  userIdByUsername: Map<string, string>;
  roleMembersByName: Map<string, { id: string; username: string }[]>;
  replyToUserId?: string | null;
}): string[] {
  const ordered: string[] = [];
  const seen = new Set<string>();
  const add = (id: string | null | undefined) => {
    if (id && !seen.has(id)) {
      seen.add(id);
      ordered.push(id);
    }
  };
  add(args.replyToUserId);
  type Ev = { index: number; kind: number; ids: string[] };
  const events: Ev[] = [];
  // 個別メンションは extractMentions と同じ直前境界で位置を取る。
  const boundaryRe = new RegExp(`^${MENTION_BOUNDARY_SOURCE}$`);
  const userRe = /@([a-zA-Z0-9_]{3,20})(?![a-zA-Z0-9_])/g;
  let m: RegExpExecArray | null;
  while ((m = userRe.exec(args.content))) {
    const prev = m.index > 0 ? args.content[m.index - 1] : "";
    if (prev && !boundaryRe.test(prev)) continue;
    const id = args.userIdByUsername.get(m[1].toLowerCase());
    if (id) events.push({ index: m.index, kind: 0, ids: [id] });
  }
  // 2026-12-15 連続スイープ 0741 #10: ロールは境界判定＋空白・
  // ハイフン入り名前対応のリテラル照合で位置を取る。
  for (const hit of findRoleMentionMatches(args.content, args.roleMembersByName.keys())) {
    const members = args.roleMembersByName.get(hit.name);
    if (!members || members.length === 0) continue;
    const ids = [...members]
      .sort((a, b) => a.username.localeCompare(b.username) || a.id.localeCompare(b.id))
      .map((x) => x.id);
    events.push({ index: hit.index, kind: 1, ids });
  }
  events.sort((a, b) => a.index - b.index || a.kind - b.kind);
  for (const ev of events) for (const id of ev.ids) add(id);
  return ordered;
}

// 本文から通知候補の受信者 ID を求める (通常送信と同じ判定)。
// ユーザー名メンション + ロールメンション + @everyone/@here (権限持ちのみ) + 返信先。
// チャンネルを見られない人・ブロック/ミュート関係・通知 OFF・
// チャンネルミュート/通知レベル「なし」の人は除外する。最大20人。
// uncapped 指定時は 20 人上限を外す (編集差分を上限前集合で取るため)。
export async function resolveChannelMentionRecipientIds(
  ctx: MentionCtx,
  opts?: { uncapped?: boolean }
): Promise<string[]> {
  return (await resolveChannelMentionTargets(ctx, opts)).map((t) => t.id);
}

// 2026-12-13 連続スイープ 0741 #17: 宛先に silent (ミュート・
// notifyLevel "none": 行と赤バッジは作るがバナー・Web Push は
// 出さない) を付けて返す内部版。通常送信・転送と同じ扱い。
async function resolveChannelMentionTargets(
  ctx: MentionCtx,
  opts?: { uncapped?: boolean }
): Promise<{ id: string; silent: boolean }[]> {
  const audience = await getChannelAudience(ctx.channelId);
  if (!audience) return [];
  const audienceIds = audience.memberUserIds.filter((id) => id !== ctx.actorId);
  const audienceSet = new Set(audienceIds);
  const mentionedRaw = extractMentions(ctx.content, { specialMentionsEnabled: true });
  const userIdByUsername = new Map<string, string>();
  if (mentionedRaw.length > 0) {
    const users = await prisma.user.findMany({
      where: { username: { in: mentionedRaw } },
      select: { id: true, username: true },
    });
    for (const u of users) userIdByUsername.set(u.username.toLowerCase(), u.id);
  }
  // @ロール名 (mentionable なロールのみ)。@everyone は下の特殊メンション経路で扱う。
  // 2026-12-15 連続スイープ 0741 #10: 空白・ハイフン入りロール名も
  // 照合できるよう、トークン抽出ではなくロール名リテラル照合にする。
  const roleMembersByName = new Map<string, { id: string; username: string }[]>();
  if (ctx.content.includes("@")) {
    const mentionableRoles = await prisma.role.findMany({
      where: { serverId: ctx.serverId, mentionable: true, isEveryone: false },
      select: { id: true, name: true },
    });
    const matchedNames = new Set(
      findRoleMentionMatches(ctx.content, mentionableRoles.map((r) => r.name)).map((h) => h.name),
    );
    const matchedRoles = mentionableRoles.filter((r) => matchedNames.has(r.name.toLowerCase()));
    if (matchedRoles.length > 0) {
      const roleMembers = await prisma.serverMemberRole.findMany({
        where: { roleId: { in: matchedRoles.map((r) => r.id) } },
        include: { member: { select: { userId: true, user: { select: { username: true } } } } },
      });
      const nameByRoleId = new Map(matchedRoles.map((r) => [r.id, r.name.toLowerCase()]));
      for (const rm of roleMembers) {
        const name = nameByRoleId.get(rm.roleId);
        if (!name) continue;
        const list = roleMembersByName.get(name) ?? [];
        list.push({ id: rm.member.userId, username: rm.member.user.username });
        roleMembersByName.set(name, list);
      }
    }
  }
  const candidateIds = new Set<string>(
    orderMentionCandidateIds({
      content: ctx.content,
      userIdByUsername,
      roleMembersByName,
      replyToUserId: ctx.replyToUserId,
    })
  );
  const rawLower = ctx.content.toLowerCase();
  const usesEveryone = /(^|[^a-z0-9_])@everyone(?![a-z0-9_])/.test(rawLower);
  const usesHere = /(^|[^a-z0-9_])@here(?![a-z0-9_])/.test(rawLower);
  // 2026-12-12 日次 #2 (通知班): @everyone/@here は権限チェック済みの
  // 意図的な全体送信のため、後段の 20 人上限を外す (isSpecialMention)。
  let isSpecialMention = false;
  if ((usesEveryone || usesHere) && (await canUseSpecialMention(ctx.serverId, ctx.actorId, audience.ownerId))) {
    isSpecialMention = true;
    const isOnline = (id: string) => !!(global as any)._presenceControl?.isOnline?.(id);
    for (const id of audienceIds) if (usesEveryone || isOnline(id)) candidateIds.add(id);
  }
  const targetIds = Array.from(candidateIds).filter((id) => id !== ctx.actorId && audienceSet.has(id));
  const excludedIds = await getNotifyExcludedRecipientIds(ctx.actorId, targetIds);
  const unblockedIds = targetIds.filter((id) => !excludedIds.has(id));
  const notifiableIds = await filterNotifiable(unblockedIds, "mention");
  // 2026-12-13 連続スイープ 0741 #17: ミュート・notifyLevel "none"
  // の人も宛先から外さず silent にする (行と赤バッジは作る)。
  let mentionedTargets = notifiableIds.map((id) => ({ id, silent: false }));
  if (notifiableIds.length > 0) {
    const levels = await getChannelNotifyLevels(notifiableIds, ctx.channelId, ctx.serverId);
    mentionedTargets = notifiableIds.map((id) => ({
      id,
      silent: !canPushMention(levels.get(id) ?? { muted: false, level: "all" }),
    }));
  }
  // @everyone/@here だけ上限なし (全員に Notification 行 +
  // MentionReadState を作る)。それ以外は従来どおり最大 20 人。
  return isSpecialMention || opts?.uncapped
    ? mentionedTargets
    : mentionedTargets.slice(0, MAX_MENTION_TARGETS);
}

// メンション通知を作る (DB 行 + MentionReadState + リアルタイム push)。
// recipientIds を渡すとその宛先だけに送る (編集時の追加分など)。
export async function notifyChannelMentions(
  ctx: MentionCtx & {
    recipientIds?: string[];
    // 2026-12-13 連続スイープ 2341 #23: Webhook 投稿のメンション通知も
    // 平文 (notifyPlainChannelMessage) と同じく Webhook の表示名・
    // アバターで出す (従来は作成者本人の名前で届いていた)。
    actorOverride?: { displayName?: string | null; avatarUrl?: string | null } | null;
  }
): Promise<string[]> {
  // recipientIds 指定時 (編集の追加分) もミュート判定で silent を付ける。
  let targetObjs: { id: string; silent: boolean }[];
  if (ctx.recipientIds) {
    targetObjs = ctx.recipientIds.map((id) => ({ id, silent: false }));
    if (targetObjs.length > 0) {
      const levels = await getChannelNotifyLevels(ctx.recipientIds, ctx.channelId, ctx.serverId);
      targetObjs = ctx.recipientIds.map((id) => ({
        id,
        silent: !canPushMention(levels.get(id) ?? { muted: false, level: "all" }),
      }));
    }
  } else {
    targetObjs = await resolveChannelMentionTargets(ctx);
  }
  const targets = targetObjs.map((t) => t.id);
  const silentIds = new Set(targetObjs.filter((t) => t.silent).map((t) => t.id));
  if (targets.length === 0) return [];
  const [channel, actorRow] = await Promise.all([
    prisma.channel.findUnique({
      where: { id: ctx.channelId },
      select: { name: true, server: { select: { name: true } } },
    }),
    prisma.user.findUnique({
      where: { id: ctx.actorId },
      select: { id: true, username: true, displayName: true, avatarUrl: true, isAdmin: true },
    }),
  ]);
  if (!channel || !actorRow) return [];
  const actor = {
    ...actorRow,
    displayName: ctx.actorOverride?.displayName || actorRow.displayName,
    avatarUrl: ctx.actorOverride?.avatarUrl || actorRow.avatarUrl,
  };
  const contextLabel = `${channel.server.name} ・ #${channel.name}`;
  const preview = ctx.content.slice(0, MENTION_PREVIEW_LEN);
  // 2026-12-13 連続スイープ 1541 #9: 並行編集で同じ宛先へ二重に通知行・
  // MentionReadState 加算・バナーが出ていた。messageId がある場合は
  // メッセージ単位の advisory lock 内で既存行を確認し、新規宛先だけ作る。
  let newTargets = targets;
  if (ctx.messageId) {
    const messageId = ctx.messageId;
    newTargets = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"channel-mention:" + messageId}))`;
      const existing = await tx.notification.findMany({
        where: {
          type: "mention",
          entityId: ctx.channelId,
          serverId: ctx.serverId,
          messageId,
          actorId: ctx.actorId,
          recipientId: { in: targets },
        },
        select: { recipientId: true },
      });
      const existingIds = new Set(existing.map((r) => r.recipientId));
      const fresh = targets.filter((id) => !existingIds.has(id));
      if (fresh.length > 0) {
        await tx.notification.createMany({
          data: fresh.map((id) => ({
            type: "mention",
            recipientId: id,
            actorId: ctx.actorId,
            entityId: ctx.channelId,
            serverId: ctx.serverId,
            messageId,
            contextLabel,
            preview,
          })),
        });
      }
      return fresh;
    });
  } else {
    await prisma.notification.createMany({
      data: targets.map((id) => ({
        type: "mention",
        recipientId: id,
        actorId: ctx.actorId,
        entityId: ctx.channelId,
        serverId: ctx.serverId,
        messageId: null,
        contextLabel,
        preview,
      })),
    });
  }
  // 2026-12-12 日次 #2 (通知班): 500 人サーバーの @everyone で 500 件の
  // upsert / emit を一斉発行すると DB・ソケットへの瞬間負荷が大きいため、
  // 100 件ずつチャンク化して順に処理する (createMany は 1 クエリのためそのまま)。
  for (let i = 0; i < newTargets.length; i += MENTION_CHUNK_SIZE) {
    const chunk = newTargets.slice(i, i + MENTION_CHUNK_SIZE);
    await Promise.all(
      chunk.map((id) =>
        prisma.mentionReadState.upsert({
          where: { userId_channelId: { userId: id, channelId: ctx.channelId } },
          update: { count: { increment: 1 }, read: false, lastSeenAt: new Date(), serverId: ctx.serverId },
          create: { userId: id, channelId: ctx.channelId, serverId: ctx.serverId, count: 1, read: false, lastSeenAt: new Date() },
        })
      )
    );
  }
  for (let i = 0; i < newTargets.length; i += MENTION_CHUNK_SIZE) {
    const chunk = newTargets.slice(i, i + MENTION_CHUNK_SIZE);
    await Promise.all(
      chunk.map((id) =>
        pushNotification({
          recipientId: id,
          type: "mention",
          actorId: ctx.actorId,
          actor,
          entityId: ctx.channelId,
          serverId: ctx.serverId,
          messageId: ctx.messageId ?? null,
          contextLabel,
          preview,
          silent: silentIds.has(id),
        })
      )
    );
  }
  return newTargets;
}


// 2026-12-13 連続スイープ 1541 #8: 平文チャンネルメッセージのバナー通知。
// 通常送信 (channels/[id]/messages) の平文ファンアウトと同じ判定
// (閲覧可能メンバー − メンション済み − ブロック/ミュート − 無音/メンションのみ)
// を、Bot/Webhook/フォーラム初投稿/AI返信でも使えるよう共有する。
export async function notifyPlainChannelMessage(
  ctx: MentionCtx & {
    excludeIds?: string[];
    actorOverride?: { displayName?: string | null; avatarUrl?: string | null } | null;
  }
): Promise<string[]> {
  const audience = await getChannelAudience(ctx.channelId);
  if (!audience) return [];
  const exclude = new Set([ctx.actorId, ...(ctx.excludeIds ?? [])]);
  const candidateIds = audience.memberUserIds.filter((id) => !exclude.has(id));
  if (candidateIds.length === 0) return [];
  const excludedIds = await getNotifyExcludedRecipientIds(ctx.actorId, candidateIds);
  let targets = candidateIds.filter((id) => !excludedIds.has(id));
  if (targets.length > 0) {
    const levels = await getChannelNotifyLevels(targets, ctx.channelId, ctx.serverId);
    targets = targets.filter((id) => canPushPlain(levels.get(id) ?? { muted: false, level: "all" }));
  }
  if (targets.length === 0) return [];
  const [channel, actorRow] = await Promise.all([
    prisma.channel.findUnique({
      where: { id: ctx.channelId },
      select: { name: true, server: { select: { name: true } } },
    }),
    prisma.user.findUnique({
      where: { id: ctx.actorId },
      select: { id: true, username: true, displayName: true, avatarUrl: true, isAdmin: true },
    }),
  ]);
  if (!channel || !actorRow) return [];
  const actor = {
    ...actorRow,
    displayName: ctx.actorOverride?.displayName || actorRow.displayName,
    avatarUrl: ctx.actorOverride?.avatarUrl || actorRow.avatarUrl,
  };
  const contextLabel = `${channel.server.name} ・ #${channel.name}`;
  const preview = ctx.content.slice(0, MENTION_PREVIEW_LEN);
  for (let i = 0; i < targets.length; i += MENTION_CHUNK_SIZE) {
    const chunk = targets.slice(i, i + MENTION_CHUNK_SIZE);
    await Promise.all(
      chunk.map((id) =>
        pushNotification({
          recipientId: id,
          type: "channel_message",
          actorId: ctx.actorId,
          actor,
          entityId: ctx.channelId,
          serverId: ctx.serverId,
          messageId: ctx.messageId ?? null,
          contextLabel,
          preview,
        })
      )
    );
  }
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
// 2026-12-13 連続スイープ 1541 #7/#11:
// - messageId 指定で 0 件でも無条件に messageId:null の最新行へ
//   フォールバックし、無関係な旧通知を消し込んでいた。フォールバックは
//   messageId 移行 (2026-12-06) 前に作られたメッセージと確認できる
//   場合 (messageCreatedAt が移行前) だけに限定する。
// - 宛先ごとの直列クエリ (500人で約1,500件) を groupBy＋一括
//   deleteMany＋100件チャンクの減算に置き換える。
const NOTIFICATION_MESSAGE_ID_MIGRATION_AT = new Date("2026-12-07T00:00:00+09:00");
export async function removeChannelMessageMentions(ctx: MentionCtx & { recipientIds?: string[] }): Promise<string[]> {
  // 2026-12-13 連続スイープ 2341 #18/#20: 削除時は上限前集合で宛先を
  // 求める (20 人上限の外にいた受信者の行も掃除対象にする)。
  const targets = ctx.recipientIds ?? (await resolveChannelMentionRecipientIds(ctx, { uncapped: true }));
  // recipientIds 無し (削除) で messageId がある場合は、本文から求めた
  // 宛先に居なくてもそのメッセージのメンション行を全て消す。フォーラム
  // 初投稿はタイトル中のメンションでも通知が作られるため、本文だけでは
  // 宛先に現れず、削除後もタイトル＋旧本文プレビューと未読が残っていた。
  if (targets.length === 0 && (ctx.recipientIds || !ctx.messageId)) return [];
  const unreadByRecipient = new Map<string, number>();
  const deletedRecipients = new Set<string>();

  if (ctx.messageId) {
    const where = {
      type: "mention",
      ...(ctx.recipientIds ? { recipientId: { in: targets } } : {}),
      actorId: ctx.actorId,
      entityId: ctx.channelId,
      serverId: ctx.serverId,
      messageId: ctx.messageId,
    };
    const grouped = await prisma.notification
      .groupBy({ by: ["recipientId", "read"], where, _count: { _all: true } })
      .catch(() => [] as { recipientId: string; read: boolean; _count: { _all: number } }[]);
    const res = await prisma.notification.deleteMany({ where }).catch(() => null);
    if (res && res.count > 0) {
      for (const g of grouped) {
        deletedRecipients.add(g.recipientId);
        if (!g.read) unreadByRecipient.set(g.recipientId, (unreadByRecipient.get(g.recipientId) ?? 0) + g._count._all);
      }
    }
  }

  const createdAt = ctx.messageCreatedAt ? new Date(ctx.messageCreatedAt) : null;
  const isPreMigrationMessage = !!createdAt && !Number.isNaN(createdAt.getTime()) && createdAt < NOTIFICATION_MESSAGE_ID_MIGRATION_AT;
  const legacyTargets = ctx.messageId
    ? isPreMigrationMessage
      ? targets.filter((id) => !deletedRecipients.has(id))
      : []
    : targets;
  if (legacyTargets.length > 0) {
    // 移行前の旧行: messageId が NULL の最新行の preview を null 化する
    // (messageId 付きの生きている行を誤って消さないよう NULL 行に限定)。
    const legacyRows = await prisma.notification.findMany({
      where: {
        type: "mention",
        recipientId: { in: legacyTargets },
        actorId: ctx.actorId,
        entityId: ctx.channelId,
        serverId: ctx.serverId,
        messageId: null,
      },
      orderBy: { createdAt: "desc" },
      select: { id: true, recipientId: true, read: true },
    }).catch(() => [] as { id: string; recipientId: string; read: boolean }[]);
    const latestByRecipient = new Map<string, { id: string; read: boolean }>();
    for (const row of legacyRows) {
      if (!latestByRecipient.has(row.recipientId)) latestByRecipient.set(row.recipientId, row);
    }
    if (latestByRecipient.size > 0) {
      const ids = Array.from(latestByRecipient.values()).map((r) => r.id);
      const res = await prisma.notification
        .updateMany({ where: { id: { in: ids } }, data: { preview: null } })
        .catch(() => null);
      if (res && res.count > 0) {
        for (const [recipientId, row] of latestByRecipient) {
          deletedRecipients.add(recipientId);
          if (!row.read) unreadByRecipient.set(recipientId, (unreadByRecipient.get(recipientId) ?? 0) + 1);
        }
      }
    }
  }

  // MentionReadState.count は未読分だけの集計のため、減算は消した
  // 未読行の件数だけにする (100件チャンクで並行)。
  // 2026-12-14 連続スイープ 2341 #12: 減算と 0 クランプを条件付きの
  // 単一 UPDATE にする。従来の2段 (decrement → count<0 を 0 に戻す) は
  // 間に並行 increment が入ると新メンション分まで消し込み (1件過少)、
  // count=0 でも read が立たず赤バッジ行が残っていた。単一文なら
  // count/read は同じ行状態から決まり、後続 increment は upsert 側で
  // count+1・read=false に戻る。read=true の行は count が残っていても
  // false に戻さない (CASE)。
  const decrementEntries = Array.from(unreadByRecipient.entries()).filter(([, n]) => n > 0);
  for (let i = 0; i < decrementEntries.length; i += MENTION_CHUNK_SIZE) {
    const chunk = decrementEntries.slice(i, i + MENTION_CHUNK_SIZE);
    await Promise.all(
      chunk.map(([id, n]) =>
        prisma.$executeRaw`
          UPDATE "MentionReadState"
          SET "count" = GREATEST("count" - ${n}, 0),
              "read" = CASE WHEN "count" - ${n} <= 0 THEN true ELSE "read" END
          WHERE "userId" = ${id} AND "channelId" = ${ctx.channelId}
        `.catch(() => null)
      )
    );
  }
  if (deletedRecipients.size > 0) {
    // ベル件数キャッシュ破棄＋他端末への unread:changed。
    notifyNotificationsRemoved(Array.from(deletedRecipients));
  }
  return targets;
}
