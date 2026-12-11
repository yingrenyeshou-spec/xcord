import { prisma } from "@/lib/prisma";
import { decryptForDisplay } from "@/lib/dmCrypto";

/** クライアントが提示する消去タイマーの選択肢 (秒)。0 = 消えない。 */
export const DISAPPEAR_SECONDS_OPTIONS = [0, 10, 60, 3600, 86400, 604800] as const;

/** 期限切れメッセージを除外する Prisma where フラグメント。 */
export function notExpiredWhere(now: Date = new Date()) {
  return { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] };
}

/** 1 件のメッセージ行をクライアント向けに復号する (content + 引用元 content)。 */
export function decryptMessage<T extends { content?: string | null; replyTo?: { content?: string | null } | null }>(
  message: T
): T {
  if (!message) return message;
  const replyTo =
    message.replyTo && typeof message.replyTo === "object"
      ? { ...message.replyTo, content: decryptForDisplay(message.replyTo.content ?? "") }
      : message.replyTo;
  return { ...message, content: decryptForDisplay(message.content ?? ""), replyTo };
}

/** メッセージ配列をまとめて復号する。 */
export function decryptMessages<T extends { content?: string | null; replyTo?: { content?: string | null } | null }>(
  messages: T[]
): T[] {
  return messages.map(decryptMessage);
}

/** 送信者の 1:1 DM 設定から、送るメッセージの expiresAt を計算する。 */
export async function getDmExpiresAt(senderId: string, partnerId: string): Promise<Date | null> {
  const setting = await prisma.dMNotifySetting.findUnique({
    where: { userId_partnerId: { userId: senderId, partnerId } },
    select: { disappearSeconds: true },
  });
  const seconds = setting?.disappearSeconds ?? 0;
  if (!seconds || seconds <= 0) return null;
  return new Date(Date.now() + seconds * 1000);
}

/** 送信者のグループ設定から、送るメッセージの expiresAt を計算する。 */
export async function getGroupExpiresAt(senderId: string, conversationId: string): Promise<Date | null> {
  const member = await prisma.groupMember.findUnique({
    where: { conversationId_userId: { conversationId, userId: senderId } },
    select: { disappearSeconds: true },
  });
  const seconds = member?.disappearSeconds ?? 0;
  if (!seconds || seconds <= 0) return null;
  return new Date(Date.now() + seconds * 1000);
}
