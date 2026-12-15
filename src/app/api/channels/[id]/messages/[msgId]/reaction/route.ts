import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { pushChannelReaction } from "@/lib/realtimeNotify";
import { canViewChannel } from "@/lib/permissions";
import { isRateLimited } from "@/lib/rateLimit";
import { isValidReactionEmoji } from "@/lib/validation";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { baseEmoji, isSuperEmoji, SUPER_DAILY_LIMIT } from "@/lib/superReaction";
import { checkSuperDailyLimit, lockSuperReactionUser, recordSuperReactionUsage } from "@/lib/superReactionServer";

// 2026-12-15 日次スイープ低優先: 1メッセージあたりのリアクション
// 種類数の上限 (グループ版・DM版・Discord と同じ 20 種類)。従来は
// チャンネル版だけ上限が無く、存在しないカスタム絵文字も付けられた。
const MAX_REACTION_KINDS = 20;

export async function POST(req: Request, context: { params: Promise<{ id: string; msgId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (isRateLimited(`channel-reaction:${session.user.id}`, 40, 30_000)) {
    return NextResponse.json({ error: "リアクションが多すぎます。少し待ってください" }, { status: 429 });
  }
  // 2026-12-08 日次 #26: 巨大ボディをそのまま読まない（1MB 上限・413）。
  let rawBody: unknown = null;
  try {
    rawBody = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const body = (rawBody && typeof rawBody === "object" && !Array.isArray(rawBody) ? rawBody : {}) as Record<string, unknown>;
  // 2026-12-15 日次スイープ低優先: 16字で切り捨てない (グループ版・
  // DM版と同じ。カスタム絵文字名は2-20字許可のため :name: が17字以上
  // だと末尾コロンが切れて400になっていた)。32字超だけ拒否する。
  const emoji = String(body.emoji || "").trim();
  if (emoji.length > 32) return NextResponse.json({ error: "絵文字が不正です" }, { status: 400 });
  if (!emoji) return NextResponse.json({ error: "emoji必須" }, { status: 400 });
  // 17:41 11-15 #3: 任意の16文字テキストはリアクションにできない。絵文字1文字か :name: 形式だけ。
  if (!isValidReactionEmoji(emoji)) return NextResponse.json({ error: "絵文字が不正です" }, { status: 400 });

  const userId = session.user.id;
  const messageId = params.msgId;
  const message = await prisma.channelMessage.findUnique({
    where: { id: messageId },
    select: { channelId: true, channel: { select: { serverId: true, isPrivate: true, archivedAt: true, allowedRoles: true, allowedMembers: true, server: { select: { ownerId: true } } } } },
  });
  if (!message || message.channelId !== params.id) return NextResponse.json({ error: "メッセージが見つかりません" }, { status: 404 });
  // 2026-11-24 日次 #5: アーカイブ済みスレッドは読み取り専用。リアクションの
  // 付け外しもできない（編集・ピン留め・削除と同じ禁止）。
  if (message.channel.archivedAt) {
    return NextResponse.json({ error: "このスレッドはアーカイブされています" }, { status: 403 });
  }
  const member = await prisma.serverMember.findUnique({ where: { userId_serverId: { userId, serverId: message.channel.serverId } }, include: { roles: { include: { role: true } } } });
  if (!member) return NextResponse.json({ error: "アクセス権がありません" }, { status: 403 });
  const roles = member.roles.map((r) => r.role);
  if (!canViewChannel(message.channel, { isOwner: message.channel.server.ownerId === userId, roles, serverMemberId: member.id })) {
    return NextResponse.json({ error: "アクセス権がありません" }, { status: 403 });
  }
  // 2026-12-06 日次 #17: タイムアウト中のメンバーはリアクションの付け外しも
  // できない（メッセージ送信ルートと同じゲート。付け・外し両方を塞ぐため
  // existing の確認より前に置く）。
  if (member.timeoutUntil && new Date(member.timeoutUntil) > new Date()) {
    return NextResponse.json({ error: "タイムアウト中はリアクションできません" }, { status: 403 });
  }
  const existing = await prisma.channelReaction.findUnique({ where: { userId_messageId_emoji: { userId, messageId, emoji } } });

  let reacted: boolean;
  if (existing) {
    try {
      await prisma.channelReaction.delete({ where: { id: existing.id } });
    } catch (e: any) {
      // 並走した解除リクエストが先に消していた場合は現状 (解除済み) を返す。
      if (e?.code !== "P2025") throw e;
    }
    reacted = false;
  } else {
    // スーパーリアクションは1日5回まで（superReaction.ts）。
    // 2026-12-13 連続スイープ 1941 #17: 判定と作成を advisory lock 内で
    // 直列化する (投稿リアクションと同じキー。従来は非原子で並行送信が
    // 全て判定を通過できた)。
    // 2026-12-15 日次スイープ低優先: 種類数上限 (20) とカスタム絵文字の
    // 実在確認も同じ Tx 内で行う (DM版 0541 #4 と同型)。実在確認は
    // ピッカーの範囲 = 自分が参加しているサーバーの ServerEmoji。
    // 存在しない :name: は付けられない (解除は従来通り)。
    const customMatch = /^:([A-Za-z0-9_]+):$/.exec(baseEmoji(emoji));
    let created = false;
    for (let attempt = 0; attempt < 3 && !created; attempt++) {
      try {
        await prisma.$transaction(async (tx) => {
          if (isSuperEmoji(emoji)) await lockSuperReactionUser(tx, userId);
          const already = await tx.channelReaction.findUnique({
            where: { userId_messageId_emoji: { userId, messageId, emoji } },
            select: { id: true },
          });
          if (already) return;
          if (customMatch) {
            const memberships = await tx.serverMember.findMany({
              where: { userId },
              select: { serverId: true },
            });
            const found = memberships.length
              ? await tx.serverEmoji.findFirst({
                  where: { name: customMatch[1], serverId: { in: memberships.map((m) => m.serverId) } },
                  select: { id: true },
                })
              : null;
            if (!found) throw new Error("CUSTOM_EMOJI_NOT_FOUND");
          }
          const kinds = await tx.channelReaction.groupBy({ by: ["emoji"], where: { messageId } });
          if (!kinds.some((k) => k.emoji === emoji) && kinds.length >= MAX_REACTION_KINDS) {
            throw new Error("REACTION_KIND_LIMIT");
          }
          if (isSuperEmoji(emoji) && !(await checkSuperDailyLimit(userId, tx))) {
            throw new Error("SUPER_DAILY_LIMIT");
          }
          await tx.channelReaction.create({ data: { userId, messageId, emoji } });
          if (isSuperEmoji(emoji)) await recordSuperReactionUsage(tx, userId, "channel", messageId);
        }, { isolationLevel: "Serializable" });
        created = true;
      } catch (e: any) {
        if (e?.message === "SUPER_DAILY_LIMIT") {
          return NextResponse.json({ error: `スーパーリアクションは1日${SUPER_DAILY_LIMIT}回までです` }, { status: 429 });
        }
        if (e?.message === "CUSTOM_EMOJI_NOT_FOUND") {
          return NextResponse.json({ error: "絵文字が見つかりません" }, { status: 400 });
        }
        if (e?.message === "REACTION_KIND_LIMIT") {
          return NextResponse.json({ error: `リアクションは1メッセージにつき${MAX_REACTION_KINDS}種類までです` }, { status: 400 });
        }
        // 並走したリアクションが先に付けられていた場合は現状 (付与済み) を返す。
        if (e?.code === "P2002") { created = true; break; }
        // 確認と挿入の間にメッセージが削除された場合の FK 違反も 404 にする。
        if (e?.code === "P2003") return NextResponse.json({ error: "メッセージが見つかりません" }, { status: 404 });
        if (e?.code === "P2034" && attempt < 2) continue;
        throw e;
      }
    }
    reacted = true;
  }
  pushChannelReaction(params.id, { messageId, emoji, reacted, userId });
  return NextResponse.json({ messageId, emoji, reacted, userId });
}
