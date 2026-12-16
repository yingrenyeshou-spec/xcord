import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/dmCrypto";
import { notExpiredWhere } from "@/lib/dmPrivacy";
import { declinedHiddenPartnerIds, dmHiddenBeforeAt, hasIncomingPendingDmRequest } from "@/lib/dmRequests";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { isRateLimited } from "@/lib/rateLimit";
import { forwardToDm, forwardToGroup, stripForwardControlChars } from "@/lib/messageForward";

// POST /api/dm/[userId]/messages/[msgId]/forward
// body: { userId } | { groupId }
// 1:1 DM のメッセージを別の DM・グループDMへ転送する（本文・添付を複写）。
// チャンネル宛てはチャンネル画面の転送経路を使うため、ここでは受け付けない。
// 2026-12-09 日次 #7。
export async function POST(req: Request, context: { params: Promise<{ userId: string; msgId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  const other = params.userId;

  // 2026-12-14 連続スイープ 0941 #6: 試行用 RL を認証直後・ボディ解析
  // 前に消費する。従来は DB 照会の後にしか制限が無く、不存在 ID 等への
  // 失敗試行が枠を消費せず無制限に DB を叩けた (転送3経路共通)。
  if (isRateLimited(`forward-attempt:${me}`, 30, 60_000)) {
    return NextResponse.json({ error: "転送回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }

  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const targetUserId = typeof body.userId === "string" ? body.userId : "";
  const targetGroupId = typeof body.groupId === "string" ? body.groupId : "";
  if (body.channelId) return NextResponse.json({ error: "チャンネルへの転送はチャンネル画面から行ってください" }, { status: 400 });
  if ((targetUserId ? 1 : 0) + (targetGroupId ? 1 : 0) !== 1) {
    return NextResponse.json({ error: "転送先が必要です" }, { status: 400 });
  }

  const source = await prisma.directMessage.findFirst({
    where: {
      id: params.msgId,
      AND: [notExpiredWhere()],
      OR: [
        { senderId: me, receiverId: other },
        { senderId: other, receiverId: me },
      ],
    },
  });
  if (!source) return NextResponse.json({ error: "メッセージが見つかりません" }, { status: 404 });
  // 送信元がブロック関係・却下済みの会話なら転送できない（送信・リアクションと同じゲート）。
  const block = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: me, blockedId: other },
        { blockerId: other, blockedId: me },
      ],
    },
    select: { id: true },
  });
  if (block) return NextResponse.json({ error: "ブロック関係のため転送できません" }, { status: 403 });
  // 2026-12-14 連続スイープ 2141 #16: 承認前 (相手→自分 pending・
  // 未フォロー) の会話は転送も止める。履歴・既読・リアクションは
  // 止まるのに転送だけ素通りし、承認前本文を第三者へ複写できた。
  if (await hasIncomingPendingDmRequest(me, other)) {
    return NextResponse.json({ error: "メッセージ申請の承認が必要です" }, { status: 403 });
  }
  // 2026-12-12 連続スイープ 2141 DM #11: 履歴・既読・リアクション・
  // 編集・削除と同じく、自分が相手をフォロー中なら申請不要のため除外
  // する（読める会話なのに転送だけ 404 になっていた）。
  const [declinedHidden, followsSender] = await Promise.all([
    declinedHiddenPartnerIds(me),
    prisma.follow.findUnique({
      where: { followerId_followingId: { followerId: me, followingId: other } },
      select: { followerId: true },
    }),
  ]);
  if (declinedHidden.includes(other) && !followsSender) return NextResponse.json({ error: "メッセージが見つかりません" }, { status: 404 });
  // 2026-12-13 1341 #3: 取消・却下前に相手が送った分は、再申請・承認後も
  // 受信者が転送して本文を復活させられない (自分の送信分は対象外)。
  if (source.senderId === other) {
    const hiddenBefore = await dmHiddenBeforeAt(other, me);
    if (hiddenBefore && source.createdAt <= hiddenBefore) {
      return NextResponse.json({ error: "メッセージが見つかりません" }, { status: 404 });
    }
  }

  // 2026-12-16 連続スイープ 2141 #20: スクショ防止 ON (自分・相手
  // どちらか) の会話は転送できない。従来は未確認で、防止 ON の
  // 会話でも第三者へ平文コピーを送れた (自分の送信分も含め一律)。
  const screenshotRow = await prisma.dMNotifySetting.findFirst({
    where: {
      screenshotProtection: true,
      OR: [
        { userId: me, partnerId: other },
        { userId: other, partnerId: me },
      ],
    },
    select: { userId: true },
  });
  if (screenshotRow) {
    return NextResponse.json({ error: "スクリーンショット防止が有効な会話のメッセージは転送できません" }, { status: 403 });
  }

  const decrypted = decrypt(source.content ?? "");
  // 2026-12-11 連続スイープ 0541 DM #2: 復号できない暗号文は転送しない。
  // decrypt は復号失敗時に暗号文をそのまま返すため、そのまま転送すると
  // 暗号文文字列が転送先の平文として再暗号化され画面に表示される
  // （1341 #5 のプレースホルダ修正の迂回）。dm1:/dm2: のままなら 400。
  if (decrypted.startsWith("dm1:") || decrypted.startsWith("dm2:")) {
    return NextResponse.json({ error: "復号できないメッセージは転送できません" }, { status: 400 });
  }
  const content = stripForwardControlChars(decrypted);
  const images: string[] = Array.isArray(source.images) ? source.images : [];
  const result = targetUserId
    ? await forwardToDm(me, targetUserId, content, images, source.imageUrl, source.expiresAt)
    : await forwardToGroup(me, targetGroupId, content, images, source.imageUrl, source.expiresAt);
  if (result.ok === false) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(result.message);
}
