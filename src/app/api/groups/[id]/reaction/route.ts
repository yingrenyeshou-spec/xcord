import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { pushGroupReaction } from "@/lib/realtimeNotify";
import { isRateLimited } from "@/lib/rateLimit";
import { isValidReactionEmoji } from "@/lib/validation";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import { isSuperEmoji, SUPER_DAILY_LIMIT } from "@/lib/superReaction";
import { checkSuperDailyLimit } from "@/lib/superReactionServer";
import { notExpiredWhere } from "@/lib/dmPrivacy";
import { hasActiveTimeout } from "@/lib/timeout";

// POST /api/groups/[id]/reaction  body: { messageId, emoji }
// 1:1 DM の /api/dm/[userId]/reaction と同じく、既存なら外し、無ければ付けるトグル。
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (isRateLimited(`group-reaction:${session.user.id}`, 40, 30_000)) {
    return NextResponse.json({ error: "リアクションが多すぎます。少し待ってください" }, { status: 429 });
  }
  // 2026-11-27 連続スイープ #10: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413)。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const emoji = String(body.emoji || "").trim().slice(0, 16);
  const messageId = String(body.messageId || "");
  if (!emoji || !messageId) return NextResponse.json({ error: "パラメータ不足" }, { status: 400 });
  // 17:41 11-15 #3: 任意の16文字テキストはリアクションにできない。絵文字1文字か :name: 形式だけ。
  if (!isValidReactionEmoji(emoji)) return NextResponse.json({ error: "絵文字が不正です" }, { status: 400 });

  const userId = session.user.id;
  const member = await prisma.groupMember.findUnique({ where: { conversationId_userId: { conversationId: params.id, userId } } });
  if (!member) return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
  // 2026-12-06 1341 #2: タイムアウト中はリアクションもできない (送信 POST
  // と同じゲート。従来は送信だけブロックされ、リアクションは素通りだった)。
  if (await hasActiveTimeout(session.user.id)) {
    return NextResponse.json({ error: "タイムアウト中はリアクションできません" }, { status: 403 });
  }
  // 2026-11-22 1341 #15: 期限切れメッセージにはリアクションできない。
  // findUnique は where に一意キーしか取れないため findFirst に変え、
  // notExpiredWhere() を付ける（DM 版のリアクションと同じ方式）。
  const message = await prisma.groupMessage.findFirst({ where: { id: messageId, ...notExpiredWhere() }, select: { conversationId: true, senderId: true, isSystem: true } });
  if (!message || message.conversationId !== params.id) return NextResponse.json({ error: "メッセージが見つかりません" }, { status: 404 });
  // 2026-12-12 連続スイープ 0541 グループ #13: システムメッセージ
  // (加入・退出・キック等の履歴行) にはリアクションを付けられない。
  // 画面側はボタンを出さないが、API 直叩きで付けられないよう止める
  // (編集・削除の isSystem ゲートと同じ)。
  if (message.isSystem) return NextResponse.json({ error: "システムメッセージにはリアクションできません" }, { status: 403 });
  // 2026-11-22 05:41 #10: 1:1 DM のリアクションと同じく、リアクターと
  // メッセージ送信者の間にブロック関係があれば 403 にする。無いとブロック
  // した相手がブロックした側のメッセージにリアクションを付けて部屋全体へ
  // pushGroupReaction で配信できてしまう (グループ送信はブロック相手への
  // 通知・未読を抑制しているがリアクションは素通りだった)。
  const block = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: userId, blockedId: message.senderId },
        { blockerId: message.senderId, blockedId: userId },
      ],
    },
    select: { id: true },
  });
  if (block) return NextResponse.json({ error: "ブロック関係のためリアクションできません" }, { status: 403 });
  const existing = await prisma.groupMessageReaction.findUnique({ where: { userId_messageId_emoji: { userId, messageId, emoji } } });

  let reacted: boolean;
  if (existing) {
    try {
      await prisma.groupMessageReaction.delete({ where: { id: existing.id } });
    } catch (e: any) {
      // 並走した解除リクエストが先に消していた場合は現状 (解除済み) を返す。
      if (e?.code !== "P2025") throw e;
    }
    reacted = false;
  } else {
    // スーパーリアクションは1日5回まで（superReaction.ts）。
    if (isSuperEmoji(emoji) && !(await checkSuperDailyLimit(userId))) {
      return NextResponse.json({ error: `スーパーリアクションは1日${SUPER_DAILY_LIMIT}回までです` }, { status: 429 });
    }
    try {
      await prisma.groupMessageReaction.create({ data: { userId, messageId, emoji } });
    } catch (e: any) {
      // 並走したリアクションが先に付けられていた場合は現状 (付与済み) を返す。
      if (e?.code !== "P2002") throw e;
    }
    reacted = true;
  }
  // 2026-11-26 0541 #9: group:reaction も pushGroupMessage と同じ
  // ユーザー別配信にする。リアクターとブロック関係のあるメンバーへは
  // 送らない (リアクターの名前・ID がブロックした相手の画面に漏れない
  // ように)。配信先の決定に失敗したときだけ従来の部屋全体配信に
  // フォールバックする (リアクション自体は成功させる)。
  // 上のリアクター↔メッセージ送信者のブロック確認 (403) はそのまま残す。
  let audience: string[] | undefined;
  try {
    const members = await prisma.groupMember.findMany({ where: { conversationId: params.id }, select: { userId: true } });
    const memberIds = members.map((m) => m.userId);
    const excluded = new Set<string>();
    if (memberIds.length > 0) {
      const blocks = await prisma.block.findMany({
        where: {
          OR: [
            { blockerId: userId, blockedId: { in: memberIds } },
            { blockerId: { in: memberIds }, blockedId: userId },
          ],
        },
        select: { blockerId: true, blockedId: true },
      });
      for (const b of blocks) {
        excluded.add(b.blockerId === userId ? b.blockedId : b.blockerId);
      }
    }
    audience = memberIds.filter((id) => !excluded.has(id));
  } catch (e) {
    console.error("[group reaction] audience lookup failed, falling back to room broadcast", e);
    audience = undefined;
  }
  pushGroupReaction(params.id, { messageId, emoji, reacted, userId }, audience);
  return NextResponse.json({ messageId, emoji, reacted, userId });
}
