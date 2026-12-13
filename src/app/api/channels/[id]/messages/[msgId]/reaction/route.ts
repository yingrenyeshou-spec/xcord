import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { pushChannelReaction } from "@/lib/realtimeNotify";
import { canViewChannel } from "@/lib/permissions";
import { isRateLimited } from "@/lib/rateLimit";
import { isValidReactionEmoji } from "@/lib/validation";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { isSuperEmoji, SUPER_DAILY_LIMIT } from "@/lib/superReaction";
import { checkSuperDailyLimit, lockSuperReactionUser, recordSuperReactionUsage } from "@/lib/superReactionServer";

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
  const emoji = String(body.emoji || "").trim().slice(0, 16);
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
    try {
      if (isSuperEmoji(emoji)) {
        const outcome = await prisma.$transaction(async (tx) => {
          await lockSuperReactionUser(tx, userId);
          const already = await tx.channelReaction.findUnique({
            where: { userId_messageId_emoji: { userId, messageId, emoji } },
            select: { id: true },
          });
          if (already) return "exists" as const;
          if (!(await checkSuperDailyLimit(userId, tx))) return "limit" as const;
          await tx.channelReaction.create({ data: { userId, messageId, emoji } });
          await recordSuperReactionUsage(tx, userId, "channel", messageId);
          return "created" as const;
        });
        if (outcome === "limit") {
          return NextResponse.json({ error: `スーパーリアクションは1日${SUPER_DAILY_LIMIT}回までです` }, { status: 429 });
        }
      } else {
        await prisma.channelReaction.create({ data: { userId, messageId, emoji } });
      }
    } catch (e: any) {
      // 並走したリアクションが先に付けられていた場合は現状 (付与済み) を返す。
      if (e?.code !== "P2002") throw e;
    }
    reacted = true;
  }
  pushChannelReaction(params.id, { messageId, emoji, reacted, userId });
  return NextResponse.json({ messageId, emoji, reacted, userId });
}
