import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { pushGroupReaction } from "@/lib/realtimeNotify";
import { isRateLimited } from "@/lib/rateLimit";
import { isValidReactionEmoji } from "@/lib/validation";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import { isSuperEmoji, SUPER_DAILY_LIMIT } from "@/lib/superReaction";
import { checkSuperDailyLimit, lockSuperReactionUser, recordSuperReactionUsage } from "@/lib/superReactionServer";
import { notExpiredWhere } from "@/lib/dmPrivacy";
import { hasActiveTimeout } from "@/lib/timeout";

// 2026-12-13 連続スイープ 0541 #29: 1メッセージあたりのリアクション
// 種類数の上限 (Discord と同じ 20 種類)。無いと 1 人が何百種類も付けて
// リアクションバーを肥大化させられた。
const MAX_REACTION_KINDS = 20;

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
  // 2026-12-14 連続スイープ 1341 #26: 16字で切り捨てない。
  // カスタム絵文字名は2-20字許可のため :name: が17字以上だと末尾
  // コロンが切れて400になっていた。32字超だけ拒否する。
  const emoji = String(body.emoji || "").trim();
  if (emoji.length > 32) return NextResponse.json({ error: "絵文字が不正です" }, { status: 400 });
  const messageId = String(body.messageId || "");
  if (!emoji || !messageId) return NextResponse.json({ error: "パラメータ不足" }, { status: 400 });
  // 17:41 11-15 #3: 任意の16文字テキストはリアクションにできない。絵文字1文字か :name: 形式だけ。
  if (!isValidReactionEmoji(emoji)) return NextResponse.json({ error: "絵文字が不正です" }, { status: 400 });

  const userId = session.user.id;
  const member = await prisma.groupMember.findUnique({ where: { conversationId_userId: { conversationId: params.id, userId } } });
  if (!member) return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
  // 2026-11-22 1341 #15: 期限切れメッセージにはリアクションできない。
  // findUnique は where に一意キーしか取れないため findFirst に変え、
  // notExpiredWhere() を付ける (DM 版のリアクションと同じ方式)。
  const message = await prisma.groupMessage.findFirst({ where: { id: messageId, ...notExpiredWhere() }, select: { conversationId: true, senderId: true, isSystem: true } });
  if (!message || message.conversationId !== params.id) return NextResponse.json({ error: "メッセージが見つかりません" }, { status: 404 });
  const existing = await prisma.groupMessageReaction.findUnique({ where: { userId_messageId_emoji: { userId, messageId, emoji } } });
  // 2026-12-14 連続スイープ 1341 #25: 自分のリアクションの取消は
  // ブロック後・タイムアウト中・システム行でもできるようにする。
  // 従来は判定が既存確認より前にあり、付けた本人が外せなかった。
  // 付与 (existing なし) のときだけ各ゲートを適用する。
  if (!existing) {
    // 2026-12-06 1341 #2: タイムアウト中はリアクションもできない (送信 POST
    // と同じゲート。従来は送信だけブロックされ、リアクションは素通りだった)。
    if (await hasActiveTimeout(session.user.id)) {
      return NextResponse.json({ error: "タイムアウト中はリアクションできません" }, { status: 403 });
    }
    // 2026-12-12 連続スイープ 0541 グループ #13: システムメッセージ
    // (加入・退出・キック等の履歴行) にはリアクションを付けられない。
    if (message.isSystem) return NextResponse.json({ error: "システムメッセージにはリアクションできません" }, { status: 403 });
    // 2026-11-22 05:41 #10: 1:1 DM のリアクションと同じく、リアクターと
    // メッセージ送信者の間にブロック関係があれば 403 にする。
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
  }

  let reacted: boolean;
  if (existing) {
    // 2026-12-13 連続スイープ 2141 #27: 解除も権限条件付き deleteMany
    // にする (現メンバーであること)。キック競合で権限喪失後の解除を
    // 単一文で弾く。並走解除で先に消えていた場合は現状を返す。
    const delRes = await prisma.groupMessageReaction.deleteMany({
      where: {
        id: existing.id,
        message: {
          conversationId: params.id,
          conversation: { members: { some: { userId } } },
        },
      },
    });
    if (delRes.count === 0) {
      const [stillThere, memberNow] = await Promise.all([
        prisma.groupMessageReaction.findUnique({ where: { id: existing.id }, select: { id: true } }),
        prisma.groupMember.findUnique({
          where: { conversationId_userId: { conversationId: params.id, userId } },
          select: { userId: true },
        }),
      ]);
      if (stillThere && !memberNow) {
        return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
      }
    }
    reacted = false;
  } else {
    // スーパーリアクションは1日5回まで（superReaction.ts）。判定は下の
    // 作成トランザクション内で advisory lock を取ってから行う
    // (2026-12-13 連続スイープ 1941 #17。従来は非原子で並行送信が
    // 全て判定を通過できた)。
    // 種類数チェックと挿入を Serializable で直列化する (ピン留め上限と
    // 同じ方式)。既にある種類への追加は上限の対象外。
    let created = false;
    for (let attempt = 0; attempt < 3 && !created; attempt++) {
      try {
        await prisma.$transaction(async (tx) => {
          // 2026-12-13 連続スイープ 2141 #27: メンバー・対象・
          // ブロック確認と作成が非原子で、キック競合で権限喪失後の
          // リアクションが成立した。キック・退出と同じ advisory lock
          // の Tx 内で再確認してから作る (ロック順は group → super で
          // 統一し、スーパー側ロックとの循環待ちを作らない)。
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"group-creator:" + params.id}))`;
          const memberNow = await tx.groupMember.findUnique({
            where: { conversationId_userId: { conversationId: params.id, userId } },
            select: { userId: true },
          });
          if (!memberNow) throw new Error("GROUP_REACTION_FORBIDDEN");
          const messageNow = await tx.groupMessage.findFirst({
            where: { id: messageId, conversationId: params.id, AND: [notExpiredWhere()] },
            select: { senderId: true, isSystem: true },
          });
          if (!messageNow) throw new Error("GROUP_REACTION_NOT_FOUND");
          if (messageNow.isSystem) throw new Error("GROUP_REACTION_SYSTEM");
          const blockNow = await tx.block.findFirst({
            where: {
              OR: [
                { blockerId: userId, blockedId: messageNow.senderId },
                { blockerId: messageNow.senderId, blockedId: userId },
              ],
            },
            select: { id: true },
          });
          if (blockNow) throw new Error("GROUP_REACTION_BLOCKED");
          if (isSuperEmoji(emoji)) {
            await lockSuperReactionUser(tx, userId);
            const already = await tx.groupMessageReaction.findUnique({
              where: { userId_messageId_emoji: { userId, messageId, emoji } },
              select: { id: true },
            });
            if (already) return;
            if (!(await checkSuperDailyLimit(userId, tx))) {
              throw new Error("SUPER_DAILY_LIMIT");
            }
          }
          const kinds = await tx.groupMessageReaction.groupBy({ by: ["emoji"], where: { messageId } });
          if (!kinds.some((k) => k.emoji === emoji) && kinds.length >= MAX_REACTION_KINDS) {
            throw new Error("REACTION_KIND_LIMIT");
          }
          await tx.groupMessageReaction.create({ data: { userId, messageId, emoji } });
          if (isSuperEmoji(emoji)) await recordSuperReactionUsage(tx, userId, "group", messageId);
        }, { isolationLevel: "Serializable" });
        created = true;
      } catch (e: any) {
        if (e?.message === "SUPER_DAILY_LIMIT") {
          return NextResponse.json({ error: `スーパーリアクションは1日${SUPER_DAILY_LIMIT}回までです` }, { status: 429 });
        }
        if (e?.message === "GROUP_REACTION_FORBIDDEN") {
          return NextResponse.json({ error: "このグループのメンバーではありません" }, { status: 403 });
        }
        if (e?.message === "GROUP_REACTION_NOT_FOUND") {
          return NextResponse.json({ error: "メッセージが見つかりません" }, { status: 404 });
        }
        if (e?.message === "GROUP_REACTION_SYSTEM") {
          return NextResponse.json({ error: "システムメッセージにはリアクションできません" }, { status: 403 });
        }
        if (e?.message === "GROUP_REACTION_BLOCKED") {
          return NextResponse.json({ error: "ブロック関係のためリアクションできません" }, { status: 403 });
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
  // 2026-11-26 0541 #9: group:reaction も pushGroupMessage と同じ
  // ユーザー別配信にする。リアクターとブロック関係のあるメンバーへは
  // 送らない (リアクターの名前・ID がブロックした相手の画面に漏れない
  // ように)。
  // 2026-12-13 連続スイープ 2141 #26: 配信先の決定に失敗したら
  // 部屋全体へフォールバックせず配信しない (fail-closed。従来は
  // 例外時に undefined のまま部屋全体へ漏れた)。除外基準は
  // 「リアクター ∪ メッセージ送信者」とのブロック関係にする
  // (送信者をブロック中で履歴非表示のメンバーへも届けない)。
  let audience: string[] = [];
  try {
    const members = await prisma.groupMember.findMany({ where: { conversationId: params.id }, select: { userId: true } });
    const memberIds = members.map((m) => m.userId);
    const anchors = [userId, message.senderId];
    const others = memberIds.filter((id) => !anchors.includes(id));
    const excluded = new Set<string>();
    if (others.length > 0) {
      const blocks = await prisma.block.findMany({
        where: {
          OR: [
            { blockerId: { in: anchors }, blockedId: { in: others } },
            { blockerId: { in: others }, blockedId: { in: anchors } },
          ],
        },
        select: { blockerId: true, blockedId: true },
      });
      for (const b of blocks) {
        excluded.add(anchors.includes(b.blockerId) ? b.blockedId : b.blockerId);
      }
    }
    audience = memberIds.filter((id) => !excluded.has(id));
  } catch (e) {
    console.error("[group reaction] audience lookup failed, skipping delivery", e);
    audience = [];
  }
  pushGroupReaction(params.id, { messageId, emoji, reacted, userId }, audience);
  return NextResponse.json({ messageId, emoji, reacted, userId });
}
