import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { pairIds } from "@/lib/friends";
import { shouldNotify, getNotifyExcludedRecipientIds } from "@/lib/notifyPrefs";
import { pushNotification } from "@/lib/realtimeNotify";
import { isRateLimited } from "@/lib/rateLimit";
import { lockBlockPair, isBlockedPair } from "@/lib/blockPairLock";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

// POST /api/friends/request/by-id/[id] → 自分→相手 (id は相手 userId) への
// フレンド申請を作成 (O-NEW132: 過去の対戦相手一覧から。username 版
// request/[username] と同じ検証・レート制限・通知。挨拶文は受けない)。
// PATCH の id は申請 id、POST の id は相手 userId と意味が違う点に注意。
export async function POST(_req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  if (isRateLimited(`friend-request-attempt:${me}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }
  const target = await prisma.user.findUnique({ where: { id: params.id }, select: { id: true } });
  if (!target) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (target.id === me) return NextResponse.json({ error: "自分自身には申請できません" }, { status: 400 });
  const blocked = await prisma.block.findFirst({
    where: { OR: [{ blockerId: me, blockedId: target.id }, { blockerId: target.id, blockedId: me }] },
    select: { id: true },
  });
  if (blocked) return NextResponse.json({ error: "ブロック関係のため申請できません" }, { status: 403 });
  const [a, b] = pairIds(me, target.id);
  const existing = await prisma.friendship.findUnique({ where: { userAId_userBId: { userAId: a, userBId: b } } });
  if (existing) return NextResponse.json({ ok: true, state: "friend" });
  const existingReq = await prisma.friendRequest.findFirst({
    where: { senderId: me, receiverId: target.id, status: "pending" },
  });
  if (existingReq) return NextResponse.json({ ok: true, state: "request-sent", requestId: existingReq.id });
  const reverseReq = await prisma.friendRequest.findFirst({
    where: { senderId: target.id, receiverId: me, status: "pending" },
  });
  if (reverseReq) return NextResponse.json({ ok: true, state: "request-received", requestId: reverseReq.id });
  const recentRejected = await prisma.friendRequest.findFirst({
    where: { senderId: me, receiverId: target.id, status: "rejected", resolvedAt: { gt: new Date(Date.now() - 24 * 60 * 60_000) } },
    orderBy: { resolvedAt: "desc" },
  });
  if (recentRejected) {
    return NextResponse.json({ error: "拒否されたばかりの相手には24時間経たないと再度申請できません" }, { status: 429 });
  }
  if (isRateLimited(`friend-request:${me}`, 10, 60 * 60_000)) {
    return NextResponse.json({ error: "申請の回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }
  let created;
  try {
    created = await prisma.$transaction(async (tx) => {
      await lockBlockPair(tx, me, target.id);
      if (await isBlockedPair(tx, me, target.id)) throw new Error("FRIEND_REQUEST_BLOCKED");
      await tx.friendRequest.deleteMany({
        where: { senderId: me, receiverId: target.id, status: { not: "pending" } },
      });
      return tx.friendRequest.create({
        data: { senderId: me, receiverId: target.id, status: "pending", message: null },
      });
    });
  } catch (e: any) {
    if (e?.message === "FRIEND_REQUEST_BLOCKED") {
      return NextResponse.json({ error: "ブロック関係のため申請できません" }, { status: 403 });
    }
    if (e?.code !== "P2002") throw e;
    const raced = await prisma.friendRequest.findFirst({
      where: { senderId: me, receiverId: target.id, status: "pending" },
      select: { id: true },
    });
    if (raced) return NextResponse.json({ ok: true, state: "request-sent", requestId: raced.id });
    throw e;
  }
  await pushNotification({ recipientId: target.id, type: "friend_request", actorId: me });
  return NextResponse.json({ ok: true, state: "request-sent", requestId: created.id });
}

// PATCH /api/friends/request/by-id/[id] → 申請に対する承認/却下
// body.action = "accept" | "reject" | "cancel"
export async function PATCH(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  // 2026-12-11 連続スイープ 0141 #6: フレンド申請の承認・却下・取消は 30回/分まで (申請送信側と同じ)
  if (isRateLimited(`friend-request-resolve:${me}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }

  // 2026-12-12 連続スイープ 2341 #14: 生 req.json() を parseJsonBody
  // (1MB 上限・413 定型) に寄せる。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const action = String(body.action || "");
  const fr = await prisma.friendRequest.findUnique({ where: { id: params.id } });
  if (!fr || fr.status !== "pending") return NextResponse.json({ error: "申請が見つかりません" }, { status: 404 });

  if (action === "cancel") {
    if (fr.senderId !== me) return NextResponse.json({ error: "申請者のみキャンセル可能" }, { status: 403 });
    // 2026-12-07 連続スイープ 1541 #3: 自己キャンセルは "cancelled" にする。
    // 従来は "rejected" にしていたため、送信側の 24 時間クールダウン
    // (request/[username]/route.ts) に引っかかり、自分で取り消しただけ
    // なのに 24 時間再送できなかった。status は素の String のため
    // スキーマ変更は不要。
    // 2026-12-12 連続スイープ 2341 #7: pending 条件付き更新で確定させる。
    // 確認後に承認/却下が並走していたら 0件になり、確定済み状態を
    // 上書きしない。#1: 旧データの同ペア cancelled 行は先に消す
    // (@@unique 違反で取消できないため)。
    await prisma.friendRequest.deleteMany({
      where: { senderId: fr.senderId, receiverId: fr.receiverId, status: "cancelled", id: { not: fr.id } },
    });
    const cancelled = await prisma.friendRequest.updateMany({
      where: { id: fr.id, status: "pending" },
      data: { status: "cancelled", resolvedAt: new Date() },
    });
    if (cancelled.count === 0) return NextResponse.json({ error: "申請が見つかりません" }, { status: 404 });
    return NextResponse.json({ ok: true });
  }
  if (action === "reject") {
    if (fr.receiverId !== me) return NextResponse.json({ error: "受信者のみ拒否可能" }, { status: 403 });
    // 2026-12-12 連続スイープ 2341 #7: pending 条件付き更新で確定させる
    // (取消と並走したら 0件で現在状態を尊重する)。#1: 旧データの
    // 同ペア rejected 行は先に消す。
    await prisma.friendRequest.deleteMany({
      where: { senderId: fr.senderId, receiverId: fr.receiverId, status: "rejected", id: { not: fr.id } },
    });
    const rejected = await prisma.friendRequest.updateMany({
      where: { id: fr.id, status: "pending" },
      data: { status: "rejected", resolvedAt: new Date() },
    });
    if (rejected.count === 0) return NextResponse.json({ error: "申請が見つかりません" }, { status: 404 });
    return NextResponse.json({ ok: true });
  }
  if (action === "accept") {
    if (fr.receiverId !== me) return NextResponse.json({ error: "受信者のみ承認可能" }, { status: 403 });
    // 2026-12-06 連続スイープ 0741 #1: 承認時にブロック関係があれば 403
    // にする。フォロー申請の承認 (follow-requests/[id]/route.ts) と同形。
    // ブロック中に承認すると、ブロックが消したはずの Friendship が復活する。
    const blockedRelation = await prisma.block.findFirst({
      where: {
        OR: [
          { blockerId: me, blockedId: fr.senderId },
          { blockerId: fr.senderId, blockedId: me },
        ],
      },
      select: { id: true },
    });
    if (blockedRelation) {
      return NextResponse.json({ error: "ブロック関係のため承認できません" }, { status: 403 });
    }
    const [userAId, userBId] = pairIds(fr.senderId, fr.receiverId);
    // 2026-12-12 連続スイープ 2341 #7: pending 条件付き更新を先に確定
    // させてから副作用 (Friendship・DM解錠・通知) を行う。従来は
    // id のみの無条件 update を含む一括 Tx で、取消と承認が並走すると
    // 取消済みでも Friendship + DM解錠が成立した。確定できなかった
    // 側は副作用も通知もしない (#32 フレンド側の通知重複もこれで防ぐ)。
    // #1: 旧データの同ペア accepted 行は先に消す (@@unique 違反回避)。
    const claimed = await prisma.$transaction(async (tx) => {
      await tx.friendRequest.deleteMany({
        where: { senderId: fr.senderId, receiverId: fr.receiverId, status: "accepted", id: { not: fr.id } },
      });
      const updated = await tx.friendRequest.updateMany({
        where: { id: fr.id, status: "pending" },
        data: { status: "accepted", resolvedAt: new Date() },
      });
      if (updated.count === 0) return false;
      await tx.friendship.upsert({
        where: { userAId_userBId: { userAId, userBId } },
        // 2026-12-13 連続スイープ 0741 #5: 相互フォロー由来の auto 行が
        // 既にある場合も手動承認で manual へ昇格させる。従来は update: {}
        // のため auto のままで、後でフォローを外すとフレンド関係ごと消えた。
        update: { source: "manual" },
        create: { userAId, userBId, source: "manual" },
      });
      // 2026-12-07 連続スイープ 2341 #6: 逆方向の pending が残っている
      // と承認後も受信一覧に幽霊申請が残るため、承認時に一緒に消す。
      await tx.friendRequest.deleteMany({
        where: { senderId: me, receiverId: fr.senderId, status: "pending" },
      });
      // 2026-12-06 日次スイープ #16: 友達承認で DM を解錠する。DM 可否は
      // フォロー基準のため、Friendship だけでは DM 承認バナーが出続けた。
      // 両方向 accepted を立てる（片方向だけだと逆方向の初回送信が
      // ensureDMRequest の逆 accepted 判定に依存する）。直接 upsert のため
      // #2 の却下クールダウン（ensureDMRequest 内だけ）と衝突しない。
      // 却下済み行があっても承認で上書きし、declinedAt を消す。
      await tx.dMRequest.upsert({
        where: { fromUserId_toUserId: { fromUserId: fr.senderId, toUserId: fr.receiverId } },
        create: { fromUserId: fr.senderId, toUserId: fr.receiverId, status: "accepted" },
        update: { status: "accepted", declinedAt: null },
      });
      await tx.dMRequest.upsert({
        where: { fromUserId_toUserId: { fromUserId: fr.receiverId, toUserId: fr.senderId } },
        create: { fromUserId: fr.receiverId, toUserId: fr.senderId, status: "accepted" },
        update: { status: "accepted", declinedAt: null },
      });
      return true;
    });
    if (!claimed) return NextResponse.json({ error: "申請が見つかりません" }, { status: 404 });
    // 2026-12-07 blitz C1 (2341 #6): 承認を申請者へ通知する。従来は
    // 通知行もプッシュも無く、申請者は承認されたことを知る手段が無かった。
    // フォロー申請の承認 (follow-requests/[id]) と同形: ミュート・
    // ブロック除外＋通知設定を見て、DB 行＋ソケットプッシュを送る。
    // 種別は新規 "friend_accepted" (Notification.type は素の String のため
    // スキーマ変更不要。通知設定は notifyFollows に紐付ける)。
    // 表示側 (一覧の文言・アイコン・行き先、バナー・OS通知の文言) は
    // RealtimeConnector・通知一覧が種別ごとに持つため、C2班の対応が
    // 必要。未対応の間は一覧行の文言が空・アイコン無し・行き先 /home、
    // バナー無し・OS通知は「新しい通知」になる (バッジ・未読数には出る)。
    const acceptExcluded = await getNotifyExcludedRecipientIds(me, [fr.senderId]);
    if (!acceptExcluded.has(fr.senderId) && (await shouldNotify(fr.senderId, "friend_accepted"))) {
      await prisma.notification.create({
        data: { type: "friend_accepted", recipientId: fr.senderId, actorId: me },
      });
      await pushNotification({ recipientId: fr.senderId, type: "friend_accepted", actorId: me });
    }
    return NextResponse.json({ ok: true });
  }
  return NextResponse.json({ error: "action は accept | reject | cancel" }, { status: 400 });
}
