import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { decrementMentionBadgesForActor } from "@/lib/mentionBadgeCleanup";
import { notifyNotificationsRemoved } from "@/lib/realtimeNotify";

export async function POST(req: Request, context: { params: Promise<{ username: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-11-29 連続スイープ 1541 #23: 対象の解決（404・自己チェック）をレート制限より先に行う。
  // 従来は存在しないユーザー名への試行でも枠を消費していた。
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
  // 2026-11-23 設定班 0741 #19: ミュート／解除の連打にレート制限を付ける
  // (フォロー・ブロックと同じ 20回/10分)。
  if (isRateLimited(`mute:${session.user.id}`, 20, 10 * 60_000)) {
    return NextResponse.json({ error: "ミュートの回数が多すぎます。少し待ってください" }, { status: 429 });
  }

  const existing = await prisma.mute.findUnique({
    where: { muterId_mutedId: { muterId: session.user.id, mutedId: target.id } },
  });
  if (action === "unmute") {
    if (existing) {
      try {
        await prisma.mute.delete({ where: { id: existing.id } });
      } catch (e: any) {
        if (e?.code !== "P2025") throw e;
      }
    }
    return NextResponse.json({ muted: false });
  }
  if (existing && action === "mute") {
    // desired-state: 既にミュート中なら解除に反転せず現状を返す。
    return NextResponse.json({ muted: true });
  }
  if (existing) {
    // 並走した解除リクエストが先に消していた場合は現状 (解除済み) を返す。
    try {
      await prisma.mute.delete({ where: { id: existing.id } });
    } catch (e: any) {
      if (e?.code !== "P2025") throw e;
    }
    return NextResponse.json({ muted: false });
  }
  try {
    await prisma.mute.create({ data: { muterId: session.user.id, mutedId: target.id } });
  } catch (e: any) {
    // 並走したミュートリクエストが先に作っていた場合は現状 (ミュート中) を返す。
    if (e?.code === "P2002") return NextResponse.json({ muted: true });
    throw e;
  }
  // 2026-12-11 連続スイープ 1541 #2: ミュートしても既存の通知行・返信
  // グループが残るのを防ぐ。ブロック時 (block/route.ts) と同じ掃除を
  // 自分宛ての相手 actor 行だけに行う (0741 N1 のミュート版双子)。
  // 新規通知は isNotifyExcluded で止まるが、既存分は対象外だった。
  // 掃除に失敗してもミュート自体は成功させる。
  try {
    await prisma.notification.deleteMany({
      where: {
        type: "follow_request",
        recipientId: session.user.id,
        actorId: target.id,
      },
    });
    await prisma.notification.deleteMany({
      where: { type: "announcement", recipientId: session.user.id, actorId: target.id, read: false },
    });
    await prisma.notification.deleteMany({
      where: { type: "post", recipientId: session.user.id, actorId: target.id, read: false },
    });
    // 2026-12-12 連続スイープ 2341 #26: mention 行を消す前に、未読
    // チャンネルメンション分だけ MentionReadState (赤バッジ) を減算する。
    await decrementMentionBadgesForActor(session.user.id, target.id);
    await prisma.notification.deleteMany({
      where: {
        recipientId: session.user.id,
        actorId: target.id,
        type: { in: ["like", "reaction", "repost", "mention", "follow", "game_hosted", "group_invite", "group_admin_promoted", "group_admin_demoted", "group_owner_transferred", "group_call_started", "group_call_ended", "friend_accepted"] },
      },
    });
    const myReplyGroups = await prisma.postReplyNotifState.findMany({
      where: { userId: session.user.id },
      select: { postId: true, count: true, lastActorId: true },
    });
    if (myReplyGroups.length > 0) {
      const groupPostIds = myReplyGroups.map((g) => g.postId);
      const mutedReplyCounts = await prisma.post
        .groupBy({
          by: ["parentId"],
          where: { parentId: { in: groupPostIds }, authorId: target.id, deletedAt: null },
          _count: { _all: true },
        })
        .catch(() => [] as { parentId: string | null; _count: { _all: number } }[]);
      const mutedByPost = new Map<string, number>();
      for (const r of mutedReplyCounts) {
        if (r.parentId) mutedByPost.set(r.parentId, r._count._all);
      }
      const groupsToFix = myReplyGroups.filter((g) => (mutedByPost.get(g.postId) ?? 0) > 0);
      if (groupsToFix.length > 0) {
        const [blockedByMe, blockedMe, mutedByMe] = await Promise.all([
          prisma.block.findMany({ where: { blockerId: session.user.id }, select: { blockedId: true } }),
          prisma.block.findMany({ where: { blockedId: session.user.id }, select: { blockerId: true } }),
          prisma.mute.findMany({ where: { muterId: session.user.id }, select: { mutedId: true } }),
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
            await prisma.postReplyNotifState.deleteMany({ where: { userId: session.user.id, postId: g.postId } });
            continue;
          }
          let lastActorPatch: { lastActorId?: string | null; lastActorName?: string | null } = {};
          if (g.lastActorId === target.id) {
            const latest = await prisma.post.findFirst({
              where: { parentId: g.postId, deletedAt: null, authorId: { notIn: Array.from(excludedAuthorIds) } },
              orderBy: { createdAt: "desc" },
              select: { authorId: true, author: { select: { displayName: true } } },
            });
            lastActorPatch = latest
              ? { lastActorId: latest.authorId, lastActorName: latest.author.displayName }
              : { lastActorId: null, lastActorName: null };
          }
          await prisma.postReplyNotifState.updateMany({
            where: { userId: session.user.id, postId: g.postId },
            data: { count: newCount, ...lastActorPatch },
          });
        }
      }
    }
  } catch (e) {
    console.error("[mute] notification cleanup failed", e);
  }
  // 2026-12-13 連続スイープ 0741 #23: 掃除で消えた分のバッジを
  // 即更新する (キャッシュ無効化＋他端末へ unread:changed)。
  notifyNotificationsRemoved([session.user.id]);
  return NextResponse.json({ muted: true });
}
