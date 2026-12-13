// 通知の個別既読・個別削除 (2026-12-12 日次 #3 通知班)。
// 従来は「すべて既読」PATCH しかなく、行を開いても未読のままだった。
// PATCH: その行だけ既読化する。DELETE: その行だけ削除する。
// 返信グループ (PostReplyNotifState) は id が無いため
// `/api/notifications/reply:<postId>` で指定する。
// いいね/リアクションは一覧で行に束ねられているため、同じ
// (type, entityId) の行をまとめて既読化/削除する。
// チャンネルメンションは MentionReadState の count も 1 減らす
// (赤バッジ側と整合させる)。自分の行のみ対象 (他人は 404)。
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { pushUnreadChanged } from "@/lib/realtimeNotify";
import { invalidateNotificationCountCache } from "@/lib/notificationCountCache";

function isReplyGroupId(id: string): string | null {
  return id.startsWith("reply:") ? id.slice("reply:".length) : null;
}

async function decrementMentionState(me: string, channelId: string, by: number) {
  if (by <= 0) return;
  await prisma.mentionReadState
    .updateMany({
      where: { userId: me, channelId },
      data: { count: { decrement: by } },
    })
    .catch(() => null);
  // 0 まで減ったら既読にし、負の数は 0 に戻す。
  await prisma.mentionReadState
    .updateMany({
      where: { userId: me, channelId, count: { lte: 0 } },
      data: { count: 0, read: true },
    })
    .catch(() => null);
}

export async function PATCH(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  if (isRateLimited(`notifications-single:${me}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const { id } = await params;
  const replyPostId = isReplyGroupId(id);
  if (replyPostId) {
    const res = await prisma.postReplyNotifState.updateMany({
      where: { userId: me, postId: replyPostId, read: false },
      data: { read: true, count: 0 },
    });
    if (res.count === 0) {
      const exists = await prisma.postReplyNotifState.findUnique({
        where: { userId_postId: { userId: me, postId: replyPostId } },
        select: { id: true },
      });
      if (!exists) return NextResponse.json({ error: "通知が見つかりません" }, { status: 404 });
    }
    invalidateNotificationCountCache(me);
    pushUnreadChanged([me], { kind: "notifications" });
    return NextResponse.json({ ok: true, kind: "reply-group" });
  }
  const row = await prisma.notification.findUnique({
    where: { id },
    select: { id: true, recipientId: true, type: true, entityId: true, serverId: true, read: true },
  });
  if (!row || row.recipientId !== me) {
    return NextResponse.json({ error: "通知が見つかりません" }, { status: 404 });
  }
  // 2026-12-13 連続スイープ 1541 #10: read:false 条件付き updateMany の
  // 件数で「今回既読化したか」を判定する。並走する既読化・削除で
  // 二重減算 (バッジ過少) や P2025 の 500 になっていた。
  let transitioned = 0;
  if (row.type === "like" || row.type === "reaction") {
    const res = await prisma.notification.updateMany({
      where: { recipientId: me, type: row.type, entityId: row.entityId, read: false },
      data: { read: true },
    });
    transitioned = res.count;
  } else {
    const res = await prisma.notification.updateMany({
      where: { id: row.id, recipientId: me, read: false },
      data: { read: true },
    });
    transitioned = res.count;
    if (transitioned === 0) {
      // 並走削除で消えていたら 404、既読済みなら冪等に成功。
      const exists = await prisma.notification.findUnique({ where: { id: row.id }, select: { id: true } });
      if (!exists) return NextResponse.json({ error: "通知が見つかりません" }, { status: 404 });
    }
  }
  // チャンネルメンションは赤バッジ側 (MentionReadState) も減らす。
  if (row.type === "mention" && row.serverId && row.entityId && transitioned > 0) {
    await decrementMentionState(me, row.entityId, transitioned);
  }
  invalidateNotificationCountCache(me);
  pushUnreadChanged([me], { kind: "notifications" });
  return NextResponse.json({ ok: true });
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  if (isRateLimited(`notifications-single:${me}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const { id } = await params;
  const replyPostId = isReplyGroupId(id);
  if (replyPostId) {
    const res = await prisma.postReplyNotifState.deleteMany({
      where: { userId: me, postId: replyPostId },
    });
    if (res.count === 0) return NextResponse.json({ error: "通知が見つかりません" }, { status: 404 });
    invalidateNotificationCountCache(me);
    pushUnreadChanged([me], { kind: "notifications" });
    return NextResponse.json({ ok: true, kind: "reply-group" });
  }
  const row = await prisma.notification.findUnique({
    where: { id },
    // 2026-12-12 連続スイープ 1541 #11: 既読済みメンションの削除で
    // MentionReadState を減算しないよう read も取る (PATCH 側と同形)。
    select: { id: true, recipientId: true, type: true, entityId: true, serverId: true, read: true },
  });
  if (!row || row.recipientId !== me) {
    return NextResponse.json({ error: "通知が見つかりません" }, { status: 404 });
  }
  // 2026-12-13 連続スイープ 1541 #10: 未読分を先に条件付きで消し、
  // その件数だけ減算する。並走する既読化・削除で二重減算や
  // P2025 の 500 になっていた。
  const baseWhere =
    row.type === "like" || row.type === "reaction"
      ? { recipientId: me, type: row.type, entityId: row.entityId }
      : { id: row.id, recipientId: me };
  const unreadRes = await prisma.notification.deleteMany({ where: { ...baseWhere, read: false } });
  const restRes = await prisma.notification.deleteMany({ where: baseWhere });
  const deleted = unreadRes.count + restRes.count;
  if (deleted === 0) return NextResponse.json({ error: "通知が見つかりません" }, { status: 404 });
  if (row.type === "mention" && row.serverId && row.entityId && unreadRes.count > 0) {
    await decrementMentionState(me, row.entityId, unreadRes.count);
  }
  invalidateNotificationCountCache(me);
  pushUnreadChanged([me], { kind: "notifications" });
  return NextResponse.json({ ok: true });
}
