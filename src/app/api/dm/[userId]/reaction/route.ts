import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { pushDmReaction } from "@/lib/realtimeNotify";
import { notExpiredWhere } from "@/lib/dmPrivacy";
import { isRateLimited } from "@/lib/rateLimit";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import { isValidReactionEmoji } from "@/lib/validation";
import { baseEmoji, isSuperEmoji, SUPER_DAILY_LIMIT } from "@/lib/superReaction";

// 2026-12-15 連続スイープ 0541 DM #4: 1メッセージあたりの
// リアクション種類数の上限 (グループ版・Discord と同じ 20 種類)。
const MAX_REACTION_KINDS = 20;
import { checkSuperDailyLimit, lockSuperReactionUser, recordSuperReactionUsage } from "@/lib/superReactionServer";
import { hasActiveTimeout } from "@/lib/timeout";
import { cancelledHiddenPartnerIds, declinedHiddenPartnerIds, dmHiddenBeforeAt, dmInteractionAllowed } from "@/lib/dmRequests";

export async function POST(req: Request, context: { params: Promise<{ userId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-07 連続スイープ 0541 #1: タイムアウト中はリアクションもできない
  // (DM送信・グループリアクションと同じゲート。従来は送信だけブロックされ、
  // リアクションは素通りだった)。
  if (await hasActiveTimeout(session.user.id)) {
    return NextResponse.json({ error: "タイムアウト中はリアクションできません" }, { status: 403 });
  }
  if (isRateLimited(`dm-reaction:${session.user.id}`, 40, 30_000)) {
    return NextResponse.json({ error: "リアクションが多すぎます。少し待ってください" }, { status: 429 });
  }
  // 2026-12-09 日次 #12: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413)。
  // DM編集ルートと同じ方式。パース失敗時は {} 扱いで下のパラメータ不足 400 に流す。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  // 2026-12-14 連続スイープ 1341 #26 双子: DM側も16字切り捨てを
  // やめ、32字超だけ拒否する (カスタム絵文字名15-20字対応)。
  const emoji = String(body.emoji || "").trim();
  if (emoji.length > 32) return NextResponse.json({ error: "絵文字が不正です" }, { status: 400 });
  const messageId = String(body.messageId || "");
  if (!emoji || !messageId) return NextResponse.json({ error: "パラメータ不足" }, { status: 400 });
  // 17:41 11-15 #3: 任意の16文字テキストはリアクションにできない。絵文字1文字か :name: 形式だけ。
  if (!isValidReactionEmoji(emoji)) return NextResponse.json({ error: "絵文字が不正です" }, { status: 400 });

  const userId = session.user.id;
  // 2026-11-22 05:41 #3: 期限切れメッセージにリアクションを付けられないよう
  // lookup に notExpiredWhere() を付ける (PATCH #2 と同じ方式)。
  const message = await prisma.directMessage.findFirst({ where: { id: messageId, ...notExpiredWhere() }, select: { senderId: true, receiverId: true, createdAt: true } });
  if (!message) return NextResponse.json({ error: "メッセージが見つかりません" }, { status: 404 });
  if (message.senderId !== userId && message.receiverId !== userId) return NextResponse.json({ error: "アクセス権がありません" }, { status: 403 });
  const partnerId = message.senderId === userId ? message.receiverId : message.senderId;
  if (partnerId !== params.userId) return NextResponse.json({ error: "会話が一致しません" }, { status: 403 });
  // ブロック関係がある相手へのリアクションは送らない (DM送信と同じ確認)。
  const block = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: userId, blockedId: partnerId },
        { blockerId: partnerId, blockedId: userId },
      ],
    },
    select: { id: true },
  });
  if (block) return NextResponse.json({ error: "ブロック関係のためリアクションできません" }, { status: 403 });
  // 承認前の DM は受信者側のリアクションを送らない。受信者がリアクションすると
  // 申請者にやり取りの気配が伝わってしまうため (送信者本人のリアクションは
  // 履歴 GET と同じく許可する)。
  // 2026-12-12 連続スイープ 0541 DM #4: 履歴 GET と同じく、受信者が
  // 送信者をフォロー中なら pending 行が残っていても申請不要のため
  // リアクションを止めない（従来は pending の有無だけで止めていた）。
  const [incomingPending, followsSender] = await Promise.all([
    prisma.dMRequest.findFirst({
      where: { fromUserId: partnerId, toUserId: userId, status: "pending" },
      select: { id: true },
    }),
    prisma.follow.findUnique({
      where: { followerId_followingId: { followerId: userId, followingId: partnerId } },
      select: { followerId: true },
    }),
  ]);
  if (incomingPending && !followsSender) return NextResponse.json({ error: "メッセージ申請の承認が必要です" }, { status: 403 });
  // 2026-12-07 連続スイープ 0541 #3: 却下済み（declined-hidden）の会話では
  // リアクションできない。履歴 GET と同じく、閲覧者（自分）が相手を
  // フォロー中なら申請不要のため除外する（dm/[userId]/route.ts の
  // followsSender と同じ判定）。declinedHiddenPartnerIds は両方向の却下行
  // を見るため、自分が却下した相手・相手が自分を却下した場合の両方を扱う。
  // 却下状態が漏れないよう 404 で返す。
  // 2026-12-14 連続スイープ 1341 #29: 取消 (cancelled) は
  // フォロー例外なしで先に判定する。declinedHidden は取消も含むが
  // !followsSender 例外で素通りし、履歴403でも操作が成功していた。
  const cancelledHidden = await cancelledHiddenPartnerIds(userId);
  if (cancelledHidden.includes(partnerId)) {
    return NextResponse.json({ error: "メッセージが見つかりません" }, { status: 404 });
  }
  const declinedHidden = await declinedHiddenPartnerIds(userId);
  if (declinedHidden.includes(partnerId) && !followsSender) {
    return NextResponse.json({ error: "メッセージが見つかりません" }, { status: 404 });
  }
  // 2026-12-13 1341 #3: 取消・却下前に相手が送った分 (履歴に出ない分) へ
  // 受信者はリアクションできない。
  if (message.senderId === partnerId) {
    const hiddenBefore = await dmHiddenBeforeAt(partnerId, userId);
    if (hiddenBefore && message.createdAt <= hiddenBefore) {
      return NextResponse.json({ error: "メッセージが見つかりません" }, { status: 404 });
    }
  }

  const existing = await prisma.dMReaction.findUnique({ where: { userId_messageId_emoji: { userId, messageId, emoji } } });
  // 2026-12-16 日次 #7: 新規リアクションは申請制ゲートを通す (解除は許可)。
  if (!existing && !(await dmInteractionAllowed(userId, partnerId))) {
    return NextResponse.json({ error: "メッセージ申請の承認が必要です" }, { status: 403 });
  }

  let reacted: boolean;
  if (existing) {
    try {
      await prisma.dMReaction.delete({ where: { id: existing.id } });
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
    // 2026-12-15 連続スイープ 0541 DM #4: 種類数上限 (20) と
    // カスタム絵文字の実在確認も同じ Tx 内で行う (グループ版と同型)。
    // 実在確認はピッカーの範囲 = 自分が参加しているサーバーの
    // ServerEmoji。存在しない :name: は付けられない (解除は従来通り)。
    const customMatch = /^:([A-Za-z0-9_]+):$/.exec(baseEmoji(emoji));
    let created = false;
    for (let attempt = 0; attempt < 3 && !created; attempt++) {
      try {
        await prisma.$transaction(async (tx) => {
          if (isSuperEmoji(emoji)) await lockSuperReactionUser(tx, userId);
          const already = await tx.dMReaction.findUnique({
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
          const kinds = await tx.dMReaction.groupBy({ by: ["emoji"], where: { messageId } });
          if (!kinds.some((k) => k.emoji === emoji) && kinds.length >= MAX_REACTION_KINDS) {
            throw new Error("REACTION_KIND_LIMIT");
          }
          if (isSuperEmoji(emoji) && !(await checkSuperDailyLimit(userId, tx))) {
            throw new Error("SUPER_DAILY_LIMIT");
          }
          await tx.dMReaction.create({ data: { userId, messageId, emoji } });
          if (isSuperEmoji(emoji)) await recordSuperReactionUsage(tx, userId, "dm", messageId);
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
        if (e?.code === "P2003") return NextResponse.json({ error: "メッセージが見つかりません" }, { status: 404 });
        if (e?.code === "P2034" && attempt < 2) continue;
        throw e;
      }
    }
    reacted = true;
  }
  pushDmReaction(userId, params.userId, { messageId, emoji, reacted, userId });
  return NextResponse.json({ messageId, emoji, reacted, userId });
}
