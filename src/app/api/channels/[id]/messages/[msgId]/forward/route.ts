import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { canSendInChannel, canViewChannel, hasServerPermission } from "@/lib/permissions";
import { pushChannelMessage, pushNotification, pushUnreadChanged } from "@/lib/realtimeNotify";
import { getChannelAudience, canUseSpecialMention } from "@/lib/channelAudience";
import { extractMentions } from "@/lib/mentions";
import { filterNotifiable, getNotifyExcludedRecipientIds } from "@/lib/notifyPrefs";
import { getChannelNotifyLevels, canPushMention, canPushPlain } from "@/lib/channelNotify";
import { checkVerificationLevel, findBlockedWord } from "@/lib/serverSafety";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { forwardToDm, forwardToGroup } from "@/lib/messageForward";
import { findRoleMentionMatches } from "@/lib/channelMentions";
import { createWithSlowmode, lastOwnMessageAt, slowmodeRemainSeconds } from "@/lib/channelSlowmode";

// POST /api/channels/[id]/messages/[msgId]/forward  body: { channelId } | { userId } | { groupId }
// メッセージを同じサーバー内の別チャンネルへ転送する（本文・添付を複写し、
// 転送元へのリンクを forwardedFromId に残す）。転送先のチャンネルでも
// 認証レベル・ブロックワード・送信間隔の制限がかかる（通常の送信と同じ）。
// 2026-12-09 日次 #7: DM・グループDM宛ても受け付ける（DM／グループ宛ては
// messageForward.ts の共通処理で通常送信と同じゲートを通す）。
export async function POST(req: Request, context: { params: Promise<{ id: string; msgId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;

  // 2026-12-14 連続スイープ 0941 #6: 試行用 RL を認証直後・ボディ解析
  // 前に消費する。従来は DB 照会の後にしか制限が無く、不存在 ID 等への
  // 失敗試行が枠を消費せず無制限に DB を叩けた (転送3経路共通)。
  if (isRateLimited(`forward-attempt:${me}`, 30, 60_000)) {
    return NextResponse.json({ error: "転送回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }

  // 2026-12-09 日次 #7: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413)。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const targetChannelId = typeof body.channelId === "string" ? body.channelId : "";
  const targetUserId = typeof body.userId === "string" ? body.userId : "";
  const targetGroupId = typeof body.groupId === "string" ? body.groupId : "";
  if ((targetChannelId ? 1 : 0) + (targetUserId ? 1 : 0) + (targetGroupId ? 1 : 0) !== 1) {
    return NextResponse.json({ error: "転送先が必要です" }, { status: 400 });
  }

  const source = await prisma.channelMessage.findUnique({
    where: { id: params.msgId },
    include: { channel: { select: { id: true, serverId: true } } },
  });
  if (!source || source.channelId !== params.id) return NextResponse.json({ error: "メッセージが見つかりません" }, { status: 404 });
  if (source.isSystem) return NextResponse.json({ error: "システムメッセージは転送できません" }, { status: 400 });

  // 2026-12-09 日次 #7: DM・グループDM宛ての転送。チャンネル宛ての
  // 転送先チェックの前に処理し、送信元チャンネルの閲覧確認だけここで行う
  // （チャンネル宛てと同じ canViewChannel の確認）。
  if (targetUserId || targetGroupId) {
    const srcChannel = await prisma.channel.findUnique({
      where: { id: params.id },
      select: { isPrivate: true, allowedRoles: true, allowedMembers: true, serverId: true },
    });
    const srcMember = await prisma.serverMember.findUnique({
      where: { userId_serverId: { userId: me, serverId: source.channel.serverId } },
      include: { roles: { include: { role: true } } },
    });
    const srcServer = await prisma.server.findUnique({
      where: { id: source.channel.serverId },
      select: { ownerId: true },
    });
    const srcRoles = (srcMember?.roles || []).map((r) => r.role);
    if (
      !srcChannel ||
      !srcMember ||
      !srcServer ||
      !canViewChannel(srcChannel, { isOwner: srcServer.ownerId === me, roles: srcRoles, serverMemberId: srcMember.id })
    ) {
      return NextResponse.json({ error: "このチャンネルへのアクセス権がありません" }, { status: 403 });
    }
    const content = source.content.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
    const result = targetUserId
      ? await forwardToDm(me, targetUserId, content, source.images, source.imageUrl)
      : await forwardToGroup(me, targetGroupId, content, source.images, source.imageUrl);
    if (result.ok === false) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json(result.message);
  }

  const target = await prisma.channel.findUnique({
    where: { id: targetChannelId },
    include: {
      server: { select: { id: true, name: true, ownerId: true, verificationLevel: true, blockedWords: true } },
      allowedRoles: true,
      allowedMembers: true,
    },
  });
  if (!target || target.serverId !== source.channel.serverId) {
    return NextResponse.json({ error: "転送先が見つかりません" }, { status: 404 });
  }

  // 送信元・転送先の両チャンネルを閲覧できること。
  for (const channelId of [params.id, targetChannelId]) {
    const channel = await prisma.channel.findUnique({
      where: { id: channelId },
      select: { isPrivate: true, allowedRoles: true, allowedMembers: true, serverId: true },
    });
    const member = await prisma.serverMember.findUnique({
      where: { userId_serverId: { userId: me, serverId: target.serverId } },
      include: { roles: { include: { role: true } } },
    });
    if (!channel || !member) return NextResponse.json({ error: "このチャンネルへのアクセス権がありません" }, { status: 403 });
    const roles = member.roles.map((r) => r.role);
    if (!canViewChannel(channel, { isOwner: target.server.ownerId === me, roles, serverMemberId: member.id })) {
      return NextResponse.json({ error: "このチャンネルへのアクセス権がありません" }, { status: 403 });
    }
  }

  // 日次 11-17 #22: 転送前に制御文字を除去する。原文は Webhook 迂回などで
  // 制御文字入りになりうるため、そのまま複写しない (validation.ts の
  // forbiddenControlChars と同じ文字種)。
  const content = source.content.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");

  const member = await prisma.serverMember.findUnique({
    where: { userId_serverId: { userId: me, serverId: target.serverId } },
    include: { roles: { include: { role: true } } },
  });
  const account = await prisma.user.findUnique({ where: { id: me }, select: { createdAt: true, isAdmin: true } });
  if (!member || !account) return NextResponse.json({ error: "このサーバーのメンバーではありません" }, { status: 403 });
  const isOwner = target.server.ownerId === me;
  if (!isOwner && !account.isAdmin) {
    const check = checkVerificationLevel(target.server.verificationLevel, account.createdAt, member.joinedAt);
    if (!check.ok) return NextResponse.json({ error: check.reason }, { status: 403 });
  }
  const roles = member.roles.map((r) => r.role);
  // 日次 11-17 #5: 転送先についても通常送信と同じゲートを通す。
  // 従来は閲覧権限しか見ず、送信拒否・タイムアウト・スローモード・
  // アーカイブ済みスレッドをすべて迂回できていた。
  // B-49: アーカイブ済みスレッドには投稿できない（読むだけ）。
  if (target.archivedAt) {
    return NextResponse.json({ error: "このスレッドはアーカイブされています" }, { status: 403 });
  }
  // 2026-12-13 日次 #8: 通常送信 (messages/route.ts) と同じく、フォーラム
  // 親チャンネルへの直投稿と、お知らせチャンネルへの権限なし投稿を転送でも
  // 禁止する (従来は転送で両方迂回できた)。
  if (target.type === "forum") {
    return NextResponse.json({ error: "フォーラムチャンネルには直接投稿できません" }, { status: 400 });
  }
  if (target.isAnnouncement && !hasServerPermission("MANAGE_MESSAGES", { isOwner, roles })) {
    return NextResponse.json({ error: "お知らせチャンネルには管理者のみ投稿できます" }, { status: 403 });
  }
  // B-52: チャンネルごとの送信上書き（拒否されると投稿できない）。
  if (!canSendInChannel(
    { allowedRoles: target.allowedRoles, allowedMembers: target.allowedMembers },
    { isOwner, roles, serverMemberId: member.id }
  )) {
    return NextResponse.json({ error: "このチャンネルではメッセージを送信できません" }, { status: 403 });
  }
  if (member.timeoutUntil && new Date(member.timeoutUntil) > new Date()) {
    return NextResponse.json({ error: "タイムアウト中はメッセージを送信できません" }, { status: 403 });
  }
  if (!isOwner && !hasServerPermission("MANAGE_MESSAGES", { isOwner: false, roles }) && findBlockedWord(content, target.server.blockedWords)) {
    return NextResponse.json({ error: "このサーバーでは使用できない言葉が含まれています" }, { status: 403 });
  }
  if (isRateLimited(`channel-msg:${me}`, 8, 10_000)) {
    return NextResponse.json({ error: "メッセージの送信間隔が短すぎます" }, { status: 429 });
  }
  // スローモード：通常送信と同じ制限（サーバーオーナー・メッセージ管理権限は対象外）。
  // 2026-12-15 日次スイープ低優先: ここは fast-path。作成直前に
  // advisory lock 内で再判定し、通常送信と混ぜた並行送信も直列化する
  // (channelSlowmode.createWithSlowmode、ロックキーは通常送信と共通)。
  const slowmodeBypass = isOwner || hasServerPermission("MANAGE_MESSAGES", { isOwner: false, roles });
  if (target.slowmodeSeconds > 0 && !slowmodeBypass) {
    const lastAt = await lastOwnMessageAt(prisma, targetChannelId, me);
    if (lastAt) {
      const remain = slowmodeRemainSeconds(target.slowmodeSeconds, lastAt);
      if (remain > 0) return NextResponse.json({ error: `スローモード中です。あと${remain}秒待ってください` }, { status: 429 });
    }
  }

  // 2026-12-12 日次 #2 (通知班): @everyone/@here の転送も通常送信と
  // 同じレート制限 (サーバー・送信者ごとに 10 分に 5 回まで)。
  // 転送メッセージ作成前に弾く。
  {
    const rlLower = content.toLowerCase();
    const rlUsesSpecial =
      /(^|[^a-z0-9_])@everyone(?![a-z0-9_])/.test(rlLower) || /(^|[^a-z0-9_])@here(?![a-z0-9_])/.test(rlLower);
    if (
      rlUsesSpecial &&
      (await canUseSpecialMention(target.serverId, me, target.server.ownerId)) &&
      isRateLimited(`special-mention:${target.serverId}:${me}`, 5, 10 * 60_000)
    ) {
      return NextResponse.json({ error: "全体メンションは10分に5回までです。少し待ってください" }, { status: 429 });
    }
  }

  const createMsg = (client: any) =>
    client.channelMessage.create({
      data: {
        content,
        imageUrl: source.imageUrl,
        images: source.images,
        channelId: targetChannelId,
        userId: me,
        forwardedFromId: source.id,
      },
      include: {
        user: { select: { id: true, username: true, displayName: true, avatarUrl: true, avatarDecoration: true, badges: true, isAdmin: true, createdAt: true, bannerUrl: true, customStatus: true, accentColor: true, bio: true } },
        forwardedFrom: {
          select: {
            id: true, content: true, channelId: true,
            user: { select: { id: true, username: true, displayName: true, avatarUrl: true } },
            channel: { select: { id: true, name: true } },
          },
        },
      },
    });
  let msg: Awaited<ReturnType<typeof createMsg>>;
  if (target.slowmodeSeconds > 0 && !slowmodeBypass) {
    const outcome = await createWithSlowmode({
      channelId: targetChannelId,
      userId: me,
      slowmodeSeconds: target.slowmodeSeconds,
      findLastAt: (tx) => lastOwnMessageAt(tx, targetChannelId, me),
      create: createMsg,
    });
    if (outcome.ok === false) {
      return NextResponse.json({ error: `スローモード中です。あと${outcome.remain}秒待ってください` }, { status: 429 });
    }
    msg = outcome.value;
  } else {
    msg = await createMsg(prisma);
  }

  const audience = await getChannelAudience(targetChannelId);
  const audienceIds = (audience?.memberUserIds ?? []).filter((id) => id !== me);
  const audienceSet = new Set(audienceIds);

  // 日次 11-17 #22: 転送文中のメンションも通常送信と同じ通知処理を通す。
  // 転送メッセージに返信先はないため、返信相手への通知だけ通常送信と異なる。
  const contextLabel = `${target.server.name} ・ #${target.name}`;
  const preview = content.slice(0, 80);
  const mentionedRaw = extractMentions(content, { specialMentionsEnabled: true });
  const rawLower = content.toLowerCase();
  const usesEveryone = /(^|[^a-z0-9_])@everyone(?![a-z0-9_])/.test(rawLower);
  const usesHere = /(^|[^a-z0-9_])@here(?![a-z0-9_])/.test(rawLower);
  const candidateIds = new Set<string>();
  if (mentionedRaw.length > 0) {
    const users = await prisma.user.findMany({ where: { username: { in: mentionedRaw } }, select: { id: true } });
    for (const u of users) candidateIds.add(u.id);
  }
  // B-50: @ロール名のメンション（mentionable なロールのみ）。
  // 2026-12-15 連続スイープ 0741 #10: 通常送信と同じ直前境界判定＋
  // 空白・ハイフン入りロール名対応のリテラル照合。
  {
    if (content.includes("@")) {
      const mentionableRoles = await prisma.role.findMany({
        where: { serverId: target.serverId, mentionable: true, isEveryone: false },
        select: { id: true, name: true },
      });
      const matchedNames = new Set(
        findRoleMentionMatches(content, mentionableRoles.map((r) => r.name)).map((h) => h.name),
      );
      const matchedRoleIds = mentionableRoles
        .filter((r) => matchedNames.has(r.name.toLowerCase()))
        .map((r) => r.id);
      if (matchedRoleIds.length > 0) {
        const roleMembers = await prisma.serverMemberRole.findMany({
          where: { roleId: { in: matchedRoleIds } },
          include: { member: { select: { userId: true } } },
        });
        for (const rm of roleMembers) candidateIds.add(rm.member.userId);
      }
    }
  }
  // @everyone / @here は権限のある人のみ。@here はオンライン中のメンバーだけが対象
  // 2026-12-12 日次 #2 (通知班): 権限チェック済みの全体送信は後段の
  // 20 人上限を外す (isSpecialMention)。ロール・個別メンションは 20 人のまま。
  let isSpecialMention = false;
  if ((usesEveryone || usesHere) && audience && (await canUseSpecialMention(target.serverId, me, audience.ownerId))) {
    isSpecialMention = true;
    const isOnline = (id: string) => !!(global as any)._presenceControl?.isOnline?.(id);
    for (const id of audienceIds) if (usesEveryone || isOnline(id)) candidateIds.add(id);
  }
  // サーバーに参加していない人・このチャンネルを見られない人には通知しない(情報漏えい防止)
  const targetIds = Array.from(candidateIds).filter((id) => id !== me && audienceSet.has(id));
  // 2026-11-22 2341 #7: 通常送信と同じく、送信者とブロック関係
  // (双方向)・ミュート関係にある人にはメンション通知を送らない。
  const excludedIds = await getNotifyExcludedRecipientIds(me, targetIds);
  const unblockedIds = targetIds.filter((id) => !excludedIds.has(id));
  const notifiableIds = await filterNotifiable(unblockedIds, "mention");
  // 2026-11-22 2341 #9: 通常送信と同じく、チャンネルをミュート中／
  // 通知レベル「なし」のメンバーにはメンション通知を送らない。
  // 従来は notifiableIds をそのまま使い、ミュートを無視していた。
  // 2026-11-28 0741 #1: サーバー全体のミュート / notifyLevel も同じく
  // 弾く (判定は channelNotify の effectiveLevel で通常送信と共有)。
  // 2026-12-13 連続スイープ 0741 #17: 通常送信と同じく、ミュート・
  // notifyLevel "none" の人も行と赤バッジは作りバナー・Web Push
  // だけ silent で止める。
  let mentionedTargets = notifiableIds.map((id) => ({ id, silent: false }));
  if (notifiableIds.length > 0) {
    const levels = await getChannelNotifyLevels(notifiableIds, targetChannelId, target.serverId);
    mentionedTargets = notifiableIds.map((id) => ({
      id,
      silent: !canPushMention(levels.get(id) ?? { muted: false, level: "all" }),
    }));
  }
  const actor = {
    id: msg.user.id,
    username: msg.user.username,
    displayName: msg.user.displayName,
    avatarUrl: msg.user.avatarUrl,
    isAdmin: msg.user.isAdmin,
  };
  if (mentionedTargets.length > 0) {
    // 2026-11-22 0741 #13: 1件の転送のメンション通知は最大20人まで
    // （通常送信・投稿と同じ）。
    // 2026-12-12 日次 #2 (通知班): @everyone/@here だけ上限を外す。
    if (!isSpecialMention) mentionedTargets = mentionedTargets.slice(0, 20);
    await prisma.notification.createMany({
      data: mentionedTargets.map((u) => ({
        type: "mention",
        recipientId: u.id,
        actorId: me,
        entityId: targetChannelId,
        serverId: target.serverId,
        messageId: msg.id,
        contextLabel,
        preview,
      })),
    });
    // 2026-12-12 日次 #2 (通知班): @everyone の 500 件ファンアウトを
    // 100 件ずつチャンク化 (一斉発行の瞬間負荷を抑える)。
    for (let ci = 0; ci < mentionedTargets.length; ci += 100) {
      const chunk = mentionedTargets.slice(ci, ci + 100);
      await Promise.all(
        chunk.map((u) =>
          prisma.mentionReadState.upsert({
            where: { userId_channelId: { userId: u.id, channelId: targetChannelId } },
            update: { count: { increment: 1 }, read: false, lastSeenAt: new Date(), serverId: target.serverId },
            create: { userId: u.id, channelId: targetChannelId, serverId: target.serverId, count: 1, read: false, lastSeenAt: new Date() },
          })
        )
      );
    }
    // 2026-12-12 日次 #2 (通知班): 100 件ずつチャンク化。
    for (let ci = 0; ci < mentionedTargets.length; ci += 100) {
      const chunk = mentionedTargets.slice(ci, ci + 100);
      await Promise.all(
        chunk.map((u) =>
          pushNotification({
            recipientId: u.id,
            type: "mention",
            actorId: me,
            actor,
            entityId: targetChannelId,
            serverId: target.serverId,
            // 2026-12-09 連続スイープ 1541 #2: バナー／OS通知タップでも
            // 該当メッセージへ直行できるよう、DB 行と同じ messageId を
            // ペイロードに載せる（通常送信の 0741 #1 と同じ形）。
            messageId: msg.id,
            contextLabel,
            preview,
            silent: u.silent,
          })
        )
      );
    }
  }
  // 2026-11-28 0741 #8: 転送にも平文のバナー通知を送る (通常送信と同じ)。
  // メンション対象者は除外し、ブロック/ミュート・チャンネル/サーバーの
  // 無音・「メンションのみ」の人も通常送信と同じ判定で除外する。
  const mentionedIdSet = new Set(mentionedTargets.map((u) => u.id));
  const plainCandidateIds = audienceIds.filter((id) => id !== me && audienceSet.has(id) && !mentionedIdSet.has(id));
  const plainExcludedIds = await getNotifyExcludedRecipientIds(me, plainCandidateIds);
  let plainTargets = plainCandidateIds.filter((id) => !plainExcludedIds.has(id));
  if (plainTargets.length > 0) {
    const levels = await getChannelNotifyLevels(plainTargets, targetChannelId, target.serverId);
    plainTargets = plainTargets.filter((id) => canPushPlain(levels.get(id) ?? { muted: false, level: "all" }));
  }
  // 2026-12-13 連続スイープ 1541 #17: 平文ファンアウトも100件チャンク化する。
  for (let ci = 0; ci < plainTargets.length; ci += 100) {
    const chunk = plainTargets.slice(ci, ci + 100);
    await Promise.all(
      chunk.map((id) =>
        pushNotification({
          recipientId: id,
          type: "channel_message",
          actorId: me,
          actor,
          entityId: targetChannelId,
          serverId: target.serverId,
          // 2026-12-09 連続スイープ 1541 #1: 通常送信と同じく
          // messageId を載せ、バナー／OS通知タップで該当メッセージへ直行させる。
          messageId: msg.id,
          contextLabel,
          preview,
        })
      )
    );
  }

  pushUnreadChanged(audienceIds, { kind: "channel", channelId: targetChannelId, serverId: target.serverId });
  const { channel, ...msgOut } = msg as any;
  pushChannelMessage({ ...msgOut, reactions: [] }, targetChannelId);
  return NextResponse.json({ ...msgOut, reactions: [] });
}
