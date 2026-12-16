import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { shouldNotify, getNotifyExcludedRecipientIds } from "@/lib/notifyPrefs";
import { pushNotification, pushPostCounts, notifyNotificationsRemoved } from "@/lib/realtimeNotify";
import { isRateLimited } from "@/lib/rateLimit";
import { canInteractWithPost } from "@/lib/postAccess";
import { hasActiveTimeout } from "@/lib/timeout";
import { requireAdminSession } from "@/lib/requireAdmin";
import { isValidReactionEmoji } from "@/lib/validation";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import { isSuperEmoji, SUPER_DAILY_LIMIT } from "@/lib/superReaction";
import { checkSuperDailyLimit, lockSuperReactionUser, recordSuperReactionUsage } from "@/lib/superReactionServer";

// 2026-11-20 11:41 #10: いいね/リポスト件数のライブ更新。
// pushPostCounts は realtimeNotify.ts に集約 (2026-11-20 バックエンド小修正)。
// 別班がホーム／詳細ページ側で `post:counts`（{ postId, likes, reposts }）を購読する。

// 件数は既存の _count と同じ数え方：いいねは ❤️ の PostReaction 行数、
// リポストは Repost 行数。スーパーいいねは `super:❤️` の行数
// (2026-12-04 連続スイープ 1141 #15: post:counts でも配信する)。
async function getPostCounts(postId: string) {
  const [likes, reposts, superLikes] = await Promise.all([
    prisma.postReaction.count({ where: { postId, emoji: "\u2764\ufe0f" } }),
    prisma.repost.count({ where: { postId } }),
    prisma.postReaction.count({ where: { postId, emoji: "super:\u2764\ufe0f" } }),
  ]);
  return { likes, reposts, superLikes };
}


export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (isRateLimited(`post-reaction:${session.user.id}`, 50, 30_000)) {
    return NextResponse.json({ error: "リアクションが多すぎます。少し待ってください" }, { status: 429 });
  }
  // 2026-12-04 連続スイープ 1141 #20: 生 req.json() を parseJsonBody に寄せる
  // (1MB 上限・413)。不正 JSON は従来通り {} 扱い (emoji必須の 400 になる)。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  // 2026-12-16 連続スイープ 0341 #3: 16文字で切り捨てない
  // (名前15〜20文字のカスタム絵文字・長いZWJ絵文字が閉じコロンごと
  // 切れて400になっていた)。上限は isValidReactionEmoji の64文字に任せる。
  const emoji = String(body.emoji || "").trim();
  if (!emoji) return NextResponse.json({ error: "emoji必須" }, { status: 400 });
  // 17:41 11-15 #3: 任意の16文字テキストはリアクションにできない。絵文字1文字か :name: 形式だけ。
  if (!isValidReactionEmoji(emoji)) return NextResponse.json({ error: "絵文字が不正です" }, { status: 400 });

  const userId = session.user.id;
  const postId = params.id;
  const existing = await prisma.postReaction.findUnique({ where: { userId_postId_emoji: { userId, postId, emoji } } });
  const post = await prisma.post.findUnique({
    where: { id: postId },
    include: { author: { select: { isPrivate: true } } },
  });
  // 解除は投稿がゴミ箱入り・不可視になっていても自分の行を消せる
  // (repost/bookmark の解除と同じ。従来は削除済みだと 404 で外せず、
  // 復元時にリアクションが残っていた)。新規作成だけ投稿必須。
  if (!post && !existing) return NextResponse.json({ error: "投稿が見つかりません" }, { status: 404 });

  let reacted: boolean;
  if (existing) {
    // 解除は自分の既存データを消すだけで情報を漏らさないため、ゲートなしで許可する
    // 2026-12-13 連続スイープ 0341 #18: 2タブ同時解除で片方が P2025 の
    // 500 になっていたため deleteMany にする (0件でも解除済みとして扱う)。
    // 後段の通知削除は deleteMany で冪等、件数は再集計するため整合する。
    await prisma.postReaction.deleteMany({ where: { id: existing.id } });
    reacted = false;
    // リアクションを取り消したら、それによって届いていた通知(いいね/リアクション)も消す。
    // 2026-12-12 連続スイープ 2341 #31: 通知は種別単位 (like /
    // reaction) で 1 件に集約されているため、同じ種別の他絵文字が
    // 残っている間は消さない (従来は 1 種類外しただけで、残りの
    // 絵文字分まで通知が消えていた)。like は ❤️ のみ、reaction は
    // ❤️ 以外すべて (super:❤️ を含む) が同種別。
    const remainingSameType = await prisma.postReaction.count({
      where: {
        userId,
        postId,
        emoji: emoji === "❤️" ? "❤️" : { not: "❤️" },
      },
    });
    if (remainingSameType === 0 && post) {
      const removedNotif = await prisma.notification.deleteMany({
        where: {
          type: emoji === "❤️" ? "like" : "reaction",
          recipientId: post.authorId,
          actorId: userId,
          entityId: postId,
        },
      });
      // 2026-12-13 連続スイープ 0741 #23: 削除側もバッジキャッシュ
      // 無効化＋他端末へ unread:changed を送る。
      if (removedNotif.count > 0) notifyNotificationsRemoved([post.authorId]);
    }
  } else if (!post) {
    return NextResponse.json({ error: "投稿が見つかりません" }, { status: 404 });
  } else {
    // F3: タイムアウト中はリアクションできない (解除は自分の既存データの
    // 削除なのでゲートなしで許可する。上記の if (existing) 分岐を参照)。
    if (await hasActiveTimeout(userId)) {
      return NextResponse.json({ error: "タイムアウト中はリアクションできません" }, { status: 403 });
    }
    // P0-2: 作成前に可視性（鍵アカ/visibility/ブロック/ミュート）を確認する。
    // 従来は存在確認だけで、見られない投稿にリアクションでき、通知の
    // preview で内容が漏れていた。
    // 2026-11-20 19:41 #16: JWT の isAdmin クレームは降格後も最大 30 日残るため、
    // 管理者判定は DB で再確認する (詳細 GET と同じ)。
    const isAdmin = session.user.isAdmin ? !!(await requireAdminSession()) : false;
    const allowed = await canInteractWithPost({
      meId: userId,
      isAdmin,
      authorId: post.authorId,
      visibility: post.visibility,
      authorPrivate: post.author?.isPrivate,
    });
    if (!allowed) return NextResponse.json({ error: "この投稿は表示できません" }, { status: 403 });
    // スーパーリアクションは1日5回まで（superReaction.ts）。
    // 2026-12-13 連続スイープ 1941 #17: 判定と作成を advisory lock 内で
    // 直列化する (従来は非原子で並行送信が全て判定を通過できた)。
    // ロック内で既存行も見直し、並走した同一リアクションは作成済みとして
    // 返す (通知は作成できた側だけが送る)。
    try {
      if (isSuperEmoji(emoji)) {
        const outcome = await prisma.$transaction(async (tx) => {
          await lockSuperReactionUser(tx, userId);
          // 可視性チェック後に投稿が削除・限定化された競合を塞ぐ:
          // 投稿行をロックして状態が判定時と同じか確認してから作る。
          const locked = await tx.$queryRaw<{ deletedAt: Date | null; visibility: string; authorId: string }[]>`
            SELECT "deletedAt", visibility, "authorId" FROM "Post" WHERE id = ${postId} FOR UPDATE
          `;
          if (locked.length === 0 || locked[0].deletedAt || locked[0].visibility !== post.visibility || locked[0].authorId !== post.authorId) {
            return "gone" as const;
          }
          const already = await tx.postReaction.findUnique({
            where: { userId_postId_emoji: { userId, postId, emoji } },
            select: { id: true },
          });
          if (already) return "exists" as const;
          if (!(await checkSuperDailyLimit(userId, tx))) return "limit" as const;
          await tx.postReaction.create({ data: { userId, postId, emoji } });
          await recordSuperReactionUsage(tx, userId, "post", postId);
          return "created" as const;
        });
        if (outcome === "limit") {
          return NextResponse.json({ error: `スーパーリアクションは1日${SUPER_DAILY_LIMIT}回までです` }, { status: 429 });
        }
        if (outcome === "exists") return NextResponse.json({ emoji, reacted: true, userId });
        if (outcome === "gone") return NextResponse.json({ error: "この投稿は表示できません" }, { status: 403 });
      } else {
        const created = await prisma.$transaction(async (tx) => {
          const locked = await tx.$queryRaw<{ deletedAt: Date | null; visibility: string; authorId: string }[]>`
            SELECT "deletedAt", visibility, "authorId" FROM "Post" WHERE id = ${postId} FOR UPDATE
          `;
          if (locked.length === 0 || locked[0].deletedAt || locked[0].visibility !== post.visibility || locked[0].authorId !== post.authorId) {
            return false;
          }
          await tx.postReaction.create({ data: { userId, postId, emoji } });
          return true;
        });
        if (!created) return NextResponse.json({ error: "この投稿は表示できません" }, { status: 403 });
      }
    } catch (e: any) {
      // 19:41 #3: 並行 POST で片方が先に作った場合 (P2002) は、
      // 既にリアクション済みとして現状を返す (500 にしない)。
      // 先に成功した側が通知を作っているため、こちらは通知を作らない。
      if (e?.code === "P2002") return NextResponse.json({ emoji, reacted: true, userId });
      throw e;
    }
    reacted = true;
    const notifType = emoji === "❤️" ? "like" : "reaction";
    // 2026-11-22 0741 #5: 受信者（投稿者）が行為者をミュートしている場合も
    // 通知を送らない。canInteractWithPost は「行為者がミュートした相手」
    // しか見ないため、ここで受信者側のミュートを別途確認する。
    const notifyExcluded = await getNotifyExcludedRecipientIds(userId, [post.authorId]);
    if (post.authorId !== userId && !notifyExcluded.has(post.authorId) && (await shouldNotify(post.authorId, notifType))) {
      // 2026-11-20 11:41 #18: 同じ actor・投稿・type の未読通知が既にある
      // 場合は新規作成もプッシュも抑制する（連打スパム防止。DB 行の重複は
      // 解除時の deleteMany で消えるが、ライブで届いたプッシュは残るため）。
      // 解除で未読行が消えるので、解除→再度のいいねは正規に再通知される。
      const existingNotif = await prisma.notification.findFirst({
        where: { type: notifType, recipientId: post.authorId, actorId: userId, entityId: postId, read: false },
        select: { id: true },
      });
      // 2026-12-13 連続スイープ 1941 #31: 解除で通知行が消えるため、
      // 付ける→外すの連打で未読重複チェックを素通りして毎回プッシュが
      // 飛んでいた。(actor, recipient, type, entity) 単位で再通知を
      // 10分クールダウンする (リポスト側と同じ。rateLimit と同じ
      // プロセス内メモリ・単一インスタンス前提)。
      if (!existingNotif && !isRateLimited(`notify-cooldown:${notifType}:${userId}:${post.authorId}:${postId}`, 1, 10 * 60_000)) {
        await prisma.notification.create({
          data: {
            type: notifType,
            recipientId: post.authorId,
            actorId: userId,
            entityId: postId,
            preview: post.content ? post.content.slice(0, 140) : null,
          },
        });
        await pushNotification({
          recipientId: post.authorId,
          type: notifType,
          actorId: userId,
          entityId: postId,
          preview: post.content ? post.content.slice(0, 140) : null,
        });
      }
    }
  }
  // 2026-11-20 11:41 #10: いいね／解除の両方で最新の件数を配信する。
  if (post) {
    const counts = await getPostCounts(postId);
    void pushPostCounts(postId, counts.likes, counts.reposts, undefined, counts.superLikes, { actorId: userId });
  }
  return NextResponse.json({ emoji, reacted, userId });
}
