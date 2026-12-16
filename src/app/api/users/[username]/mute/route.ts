import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { notifyNotificationsRemoved } from "@/lib/realtimeNotify";

export async function POST(req: Request, context: { params: Promise<{ username: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-15 連続スイープ 0141 #11: RL を認証直後へ前倒し (従来は認可DB・
  // ボディ解析の後で、連打が重処理を無制限に叩けた。失敗試行も数える)。
  // 2026-11-23 設定班 0741 #19: ミュート／解除の連打にレート制限を付ける
  // (フォロー・ブロックと同じ 20回/10分)。
  if (isRateLimited(`mute:${session.user.id}`, 20, 10 * 60_000)) {
    return NextResponse.json({ error: "ミュートの回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  // 2026-11-26 日次 #15: 解除専用の意図を受け付ける。action が
  // "unmute" のときは解除だけを行い、既に解除済みなら何も作らない
  // （冪等）。指定がなければ従来どおりトグル動作（他画面の互換用）。
  let body: any = null;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  // 2026-12-13 連続スイープ 1541 #40: "mute" も desired-state として
  // 受け付け、不正な action は解除に倒さず 400 にする。指定なしは
  // 従来どおりトグル (既存クライアント互換)。
  if (body?.action !== undefined && typeof body.action !== "string") {
    return NextResponse.json({ error: "action が不正です" }, { status: 400 });
  }
  const action = typeof body?.action === "string" ? body.action : null;
  if (action !== null && action !== "mute" && action !== "unmute") {
    return NextResponse.json({ error: "action が不正です" }, { status: 400 });
  }
  const target = await prisma.user.findUnique({ where: { username: params.username.toLowerCase() } });
  if (!target) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (target.id === session.user.id) return NextResponse.json({ error: "自分は不可" }, { status: 400 });
  // 2026-12-13 連続スイープ 2341 #16: ミュート／解除と通知掃除を
  // ペア単位ロック内の単一 Tx で行う。従来は掃除が逐次・非原子的で、
  // 解除と競合すると解除後の通知まで消え、掃除失敗時の再送
  // (desired-state) では既ミュートとして即返却され掃除が再実行
  // されなかった。Tx 化により掃除失敗時はミュート自体も
  // ロールバックされ、再送で掃除ごと再実行される。既ミュートへの
  // desired-state 再送では冪等な通知削除だけを再実行する
  // (返信グループ減算は冪等でないため、新規ミュート時の
  // Tx 内で一度だけ行う)。
  const result = await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"mute-pair:" + session.user.id + ":" + target.id}))`;
      const existing = await tx.mute.findUnique({
        where: { muterId_mutedId: { muterId: session.user.id, mutedId: target.id } },
      });
      if (action === "unmute" || (existing && action === null)) {
        if (existing) {
          await tx.mute.deleteMany({ where: { id: existing.id } });
        }
        return { muted: false, cleaned: false, limit: false };
      }
      let newlyCreated = false;
      if (!existing) {
        // 2026-12-16 連続スイープ 0741 #6: ミュート作成件数に上限を付ける
        // (返却上限 take:10000 と同じ値。解除・既存ミュートへの再送は
        // 対象外)。作成者単位のロックで並走作成でも超えないようにする。
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"mute-create:" + session.user.id}))`;
        const muteCount = await tx.mute.count({ where: { muterId: session.user.id } });
        if (muteCount >= 10000) return { muted: false, cleaned: false, limit: true };
        await tx.mute.create({ data: { muterId: session.user.id, mutedId: target.id } });
        newlyCreated = true;
      }
      // 掃除前にミュート行の存続を再確認する (ロック内なので
      // 解除は割り込めないが、意図を明示する)。
      const stillMuted = await tx.mute.findUnique({
        where: { muterId_mutedId: { muterId: session.user.id, mutedId: target.id } },
        select: { id: true },
      });
      if (!stillMuted) return { muted: false, cleaned: false, limit: false };
      // 2026-12-11 連続スイープ 1541 #2: ミュートしても既存の通知行・
      // 返信グループが残るのを防ぐ (ブロック時と同じ掃除を自分宛ての
      // 相手 actor 行だけに行う)。
      await tx.notification.deleteMany({
        where: { type: "follow_request", recipientId: session.user.id, actorId: target.id },
      });
      await tx.notification.deleteMany({
        where: { type: "announcement", recipientId: session.user.id, actorId: target.id, read: false },
      });
      await tx.notification.deleteMany({
        where: { type: "post", recipientId: session.user.id, actorId: target.id, read: false },
      });
      // 2026-12-12 連続スイープ 2341 #26: mention 行を消す前に、未読
      // チャンネルメンション分だけ MentionReadState を減算する
      // (decrementMentionBadgesForActor の Tx 内版)。
      const mentionGroups = await tx.notification.groupBy({
        by: ["entityId"],
        where: {
          recipientId: session.user.id,
          actorId: target.id,
          type: "mention",
          read: false,
          serverId: { not: null },
          entityId: { not: null },
        },
        _count: { _all: true },
      });
      for (const g of mentionGroups) {
        if (!g.entityId || g._count._all <= 0) continue;
        await tx.mentionReadState.updateMany({
          where: { userId: session.user.id, channelId: g.entityId },
          data: { count: { decrement: g._count._all } },
        });
        await tx.mentionReadState.updateMany({
          where: { userId: session.user.id, channelId: g.entityId, count: { lte: 0 } },
          data: { count: 0, read: true },
        });
      }
      await tx.notification.deleteMany({
        where: {
          recipientId: session.user.id,
          actorId: target.id,
          type: { in: ["like", "reaction", "repost", "mention", "follow", "game_hosted", "group_invite", "group_admin_promoted", "group_admin_demoted", "group_owner_transferred", "group_call_started", "group_call_ended", "friend_accepted", "bdr_post"] },
        },
      });
      if (newlyCreated) {
        const myReplyGroups = await tx.postReplyNotifState.findMany({
          where: { userId: session.user.id },
          select: { postId: true, count: true, lastActorId: true },
        });
        if (myReplyGroups.length > 0) {
          const groupPostIds = myReplyGroups.map((g) => g.postId);
          const mutedReplyCounts = await tx.post.groupBy({
            by: ["parentId"],
            where: { parentId: { in: groupPostIds }, authorId: target.id, deletedAt: null },
            _count: { _all: true },
          });
          const mutedByPost = new Map<string, number>();
          for (const r of mutedReplyCounts) {
            if (r.parentId) mutedByPost.set(r.parentId, r._count._all);
          }
          const groupsToFix = myReplyGroups.filter((g) => (mutedByPost.get(g.postId) ?? 0) > 0);
          if (groupsToFix.length > 0) {
            const [blockedByMe, blockedMe, mutedByMe] = await Promise.all([
              tx.block.findMany({ where: { blockerId: session.user.id }, select: { blockedId: true } }),
              tx.block.findMany({ where: { blockedId: session.user.id }, select: { blockerId: true } }),
              tx.mute.findMany({ where: { muterId: session.user.id }, select: { mutedId: true } }),
            ]);
            const excludedAuthorIds = new Set([
              ...blockedByMe.map((b) => b.blockedId),
              ...blockedMe.map((b) => b.blockerId),
              ...mutedByMe.map((m) => m.mutedId),
            ]);
            for (const g of groupsToFix) {
              const dec = Math.min(mutedByPost.get(g.postId) ?? 0, g.count);
              const newCount = g.count - dec;
              if (newCount <= 0) {
                await tx.postReplyNotifState.deleteMany({ where: { userId: session.user.id, postId: g.postId } });
                continue;
              }
              let lastActorPatch: { lastActorId?: string | null; lastActorName?: string | null } = {};
              if (g.lastActorId === target.id) {
                const latest = await tx.post.findFirst({
                  where: { parentId: g.postId, deletedAt: null, authorId: { notIn: Array.from(excludedAuthorIds) } },
                  orderBy: { createdAt: "desc" },
                  select: { authorId: true, author: { select: { displayName: true } } },
                });
                lastActorPatch = latest
                  ? { lastActorId: latest.authorId, lastActorName: latest.author.displayName }
                  : { lastActorId: null, lastActorName: null };
              }
              await tx.postReplyNotifState.updateMany({
                where: { userId: session.user.id, postId: g.postId },
                data: { count: newCount, ...lastActorPatch },
              });
            }
          }
        }
      }
      return { muted: true, cleaned: true, limit: false };
    },
    { maxWait: 10_000, timeout: 60_000 },
  );
  // 2026-12-13 連続スイープ 0741 #23: 掃除で消えた分のバッジを
  // 即更新する (Tx コミット後)。
  if (result.cleaned) notifyNotificationsRemoved([session.user.id]);
  // 0741 #6: 上限到達は成功に見せず 400 で知らせる。
  if (result.limit) {
    return NextResponse.json(
      { error: "ミュートできる人数の上限（10000人）に達しています。不要なミュートを解除してください" },
      { status: 400 }
    );
  }
  return NextResponse.json({ muted: result.muted });
}
