import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { lockBlockPair, isBlockedPair } from "@/lib/blockPairLock";
import { notifyNotificationsRemoved } from "@/lib/realtimeNotify";

// 「このユーザーが投稿したら通知してほしい」という購読のON/OFFを切り替える。
// 2026-12-13 連続スイープ 0741 #15: action: "subscribe" | "unsubscribe"
// の desired-state 指定を受け付ける。指定時は冪等で、古い画面から
// 「解除」を再送しても再購読にならない。指定なしは従来どおりトグル。
export async function POST(req: Request, context: { params: Promise<{ username: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-06 連続スイープ 0741 #11: フォロー／ブロック／ミュートのトグルと
  // 同じくトグル連打を抑える (兄弟ルートは 20回/10分だが、投稿通知トグルは
  // 読み取り系と同じ 30回/分にする — 設定画面のベル連打が対象のため)。
  if (isRateLimited(`notify-posts:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  let body: any = null;
  try {
    body = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  // 2026-12-13 連続スイープ 2341 #5: 非文字列 action を null
  // (トグル) 扱いせず 400 にする (follow/mute と同じ方式)。
  if (body?.action !== undefined && typeof body.action !== "string") {
    return NextResponse.json({ error: "action が不正です" }, { status: 400 });
  }
  const action = typeof body?.action === "string" ? body.action : null;
  if (action !== null && action !== "subscribe" && action !== "unsubscribe") {
    return NextResponse.json({ error: "action が不正です" }, { status: 400 });
  }

  const target = await prisma.user.findUnique({ where: { username: params.username.toLowerCase() } });
  if (!target) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (target.id === session.user.id) return NextResponse.json({ error: "自分は不可" }, { status: 400 });

  const existing = await prisma.postNotifySubscription.findUnique({
    where: { subscriberId_targetId: { subscriberId: session.user.id, targetId: target.id } },
  });

  if (action === "unsubscribe" && !existing) {
    // 既に解除済み。古い画面からの再送でも再購読しない (冪等)。
    return NextResponse.json({ subscribed: false });
  }
  if (existing && action !== "subscribe") {
    // 並走した解除リクエストが先に消していた場合は現状 (解除済み) を返す。
    try {
      await prisma.postNotifySubscription.delete({ where: { id: existing.id } });
    } catch (e: any) {
      if (e?.code !== "P2025") throw e;
    }
    // 2026-11-22 0741 #12: 購読解除後も、配信済みの未読の投稿通知が
    // 一覧とバッジに残るのを防ぐ。
    const removedPostNotifs = await prisma.notification.deleteMany({
      where: { type: "post", recipientId: session.user.id, actorId: target.id, read: false },
    });
    // 2026-12-13 連続スイープ 1541 #16: ベルキャッシュ・他端末も更新する。
    if (removedPostNotifs.count > 0) notifyNotificationsRemoved([session.user.id]);
    return NextResponse.json({ subscribed: false });
  }

  if (existing) {
    // action: "subscribe" で既に購読中ならそのまま購読中を返す (冪等)。
    return NextResponse.json({ subscribed: true });
  }

  // 2026-11-20 07:41 #2: 購読時にブロック関係・鍵アカウント+未フォローを拒否する。
  // 拒否しないと、ブロックした相手が購読して投稿の本文プレビューを受け取れる。
  const block = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: session.user.id, blockedId: target.id },
        { blockerId: target.id, blockedId: session.user.id },
      ],
    },
  });
  if (block) return NextResponse.json({ error: "ブロック関係のため購読できません" }, { status: 403 });
  if (target.isPrivate) {
    const isFollowing = await prisma.follow.findUnique({
      where: { followerId_followingId: { followerId: session.user.id, followingId: target.id } },
    });
    if (!isFollowing) return NextResponse.json({ error: "鍵アカウントの投稿通知はフォロワーのみ購読できます" }, { status: 403 });
  }

  // 2026-11-29 連続スイープ 1541 #27: ユーザー単位の上限 100 件（muted-words と同じ）。
  // アドバイザリロックで直列化してから件数を数え直す
  // (saved-searches と同じ方式)。上限超過は 400 で拒否する。
  try {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"notify-posts:" + session.user.id}))`;
      // 2026-12-13 連続スイープ 1541 #25: ブロック掃除と競合しないよう、
      // block-pair ロック内でブロック関係を再確認してから作る。
      await lockBlockPair(tx, session.user.id, target.id);
      if (await isBlockedPair(tx, session.user.id, target.id)) throw new Error("NOTIFY_POSTS_BLOCKED");
      // 2026-12-13 連続スイープ 2341 #9: 鍵状態・フォロー関係も
      // ロック内で再確認する。従来は Tx 外の確認だけで、鍵化／
      // フォロー解除と競合すると未フォロワーの購読が成立した。
      const freshTarget = await tx.user.findUnique({
        where: { id: target.id },
        select: { isPrivate: true },
      });
      if (!freshTarget) throw new Error("NOTIFY_POSTS_BLOCKED");
      if (freshTarget.isPrivate) {
        const freshFollow = await tx.follow.findUnique({
          where: { followerId_followingId: { followerId: session.user.id, followingId: target.id } },
          select: { followerId: true },
        });
        if (!freshFollow) throw new Error("NOTIFY_POSTS_PRIVATE");
      }
      const freshExisting = await tx.postNotifySubscription.findUnique({
        where: { subscriberId_targetId: { subscriberId: session.user.id, targetId: target.id } },
        select: { id: true },
      });
      if (freshExisting) return;
      const count = await tx.postNotifySubscription.count({ where: { subscriberId: session.user.id } });
      if (count >= 100) throw new Error("NOTIFY_POSTS_LIMIT");
      await tx.postNotifySubscription.create({
        data: { subscriberId: session.user.id, targetId: target.id },
      });
    });
  } catch (e: any) {
    if (e?.message === "NOTIFY_POSTS_BLOCKED") {
      return NextResponse.json({ error: "ブロック関係のため購読できません" }, { status: 403 });
    }
    if (e?.message === "NOTIFY_POSTS_PRIVATE") {
      return NextResponse.json({ error: "鍵アカウントの投稿通知はフォロワーのみ購読できます" }, { status: 403 });
    }
    if (e?.message === "NOTIFY_POSTS_LIMIT") {
      return NextResponse.json({ error: "投稿通知の購読は 100 件までです" }, { status: 400 });
    }
    // 並走した購読リクエストが先に作っていた場合は現状 (購読中) を返す。
    if (e?.code === "P2002") return NextResponse.json({ subscribed: true });
    throw e;
  }
  return NextResponse.json({ subscribed: true });
}
