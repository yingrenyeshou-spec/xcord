import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { pushDmRead, pushUnreadChanged } from "@/lib/realtimeNotify";
import { notExpiredWhere } from "@/lib/dmPrivacy";
import { declinedHiddenPartnerIds } from "@/lib/dmRequests";
import { isRateLimited } from "@/lib/rateLimit";

// POST /api/dm/[userId]/read → その相手とのDM(と不在着信)を既読にする。
// DM画面を開いたまま新着を受信した場合も、これを呼んで未読が残らないようにする。
export async function POST(_: Request, context: { params: Promise<{ userId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  // 2026-11-27 連続スイープ #17: 呼ぶたびに DB 書き込み＋相手への即時配信が
  // 走るため、相手ごとに 10回/分までに制限する。
  if (isRateLimited(`dm-read:${me}:${params.userId}`, 10, 60_000)) {
    return NextResponse.json({ error: "既読の更新が多すぎます。少し待ってください" }, { status: 429 });
  }
  // 承認前の会話は受信者に内容を見せないため、既読化もしない。
  // (見ていないのに既読にすると、送信者側に嘘の「既読」が表示されてしまう)
  // 2026-12-12 連続スイープ 0541 DM #4: 履歴 GET と同じく、受信者が
  // 送信者をフォロー中なら pending 行が残っていても申請不要のため
  // 既読化を止めない（従来は pending の有無だけで止めていた）。
  const [incomingPending, followsSender] = await Promise.all([
    prisma.dMRequest.findFirst({
      where: { fromUserId: params.userId, toUserId: me, status: "pending" },
      select: { id: true },
    }),
    prisma.follow.findUnique({
      where: { followerId_followingId: { followerId: me, followingId: params.userId } },
      select: { followerId: true },
    }),
  ]);
  if (incomingPending && !followsSender) return NextResponse.json({ ok: true });
  // ブロック関係では既読化もしない。履歴 GET と同じ双方向ブロック確認。
  // (見ていないのに既読にすると、送信者側に嘘の「既読」が表示されてしまう。
  // DM画面を開いただけで markRead が走るため、GET の 403 だけでは防げない)
  const block = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: me, blockedId: params.userId },
        { blockerId: params.userId, blockedId: me },
      ],
    },
    select: { id: true },
  });
  if (block) return NextResponse.json({ ok: true });
  // 2026-12-08 0541 #2: 却下済みの会話は既読化もしない (履歴 GET と同じ
  // declinedHidden＋followsSender 例外。承認待ち・ブロックは止まるのに
  // 却下だけ漏れていたため、再承認後に嘘の「既読」が付いていた)。
  const declinedHidden = await declinedHiddenPartnerIds(me);
  if (declinedHidden.includes(params.userId) && !followsSender) return NextResponse.json({ ok: true });
  await Promise.all([
    // 期限切れのメッセージは既読化しない (表示されないため)
    prisma.directMessage.updateMany({ where: { senderId: params.userId, receiverId: me, read: false, AND: [notExpiredWhere()] }, data: { read: true } }),
    // 2026-12-04 1341 #3: 不在着信 (missed) だけを既読化する。status
    // フィルタ無しだと呼び出し中 (ringing) のログにも calleeSeenAt が
    // 立ち、後で missed になっても未読集計 (missed かつ calleeSeenAt
    // null) から漏れてバッジが付かなくなる。
    prisma.dMCallLog.updateMany({ where: { fromId: params.userId, toId: me, status: "missed", calleeSeenAt: null }, data: { calleeSeenAt: new Date() } }),
  ]);
  pushUnreadChanged([me], { kind: "dm", partnerId: params.userId });
  // 2026-11-26 1341 #4: 送信者へ既読を即時プッシュする。従来は自分の
  // バッジ更新だけで、送信者側の「既読」は 30 秒ポーリングまで付かなかった。
  pushDmRead(me, params.userId);
  return NextResponse.json({ ok: true });
}
