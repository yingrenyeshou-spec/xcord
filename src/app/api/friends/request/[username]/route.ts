import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import { safeText } from "@/lib/validation";
import { pushNotification } from "@/lib/realtimeNotify";
import { lockBlockPair, isBlockedPair } from "@/lib/blockPairLock";

// POST /api/friends/request/[username] → 自分→相手へのフレンド申請を作成
// 既に Friendship がある場合は 200 + 既存状態を返す(冪等)
export async function POST(req: Request, context: { params: Promise<{ username: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  // 2026-12-13: DB 照会 (対象・ブロック・既存申請など最大6クエリ) の前に
  // 試行用レート制限を付ける。新規作成時の本制限 (10回/時) は従来通り
  // 作成直前でのみ消費し、冪等応答・404 では減らない。
  if (isRateLimited(`friend-request-attempt:${me}`, 30, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }

  // 2026-12-13 連続スイープ 0741 #14: レート制限は対象の存在・
  // 自己申請・ブロック・挨拶文の基本検証と、既存フレンド/申請の
  // 冪等応答の後に消費する。従来は検証前に枠を消費し、存在しない
  // 相手への試行や再送の冪等応答でも 10回/時の枠が減っていた。
  const target = await prisma.user.findUnique({
    where: { username: params.username.toLowerCase() },
    select: { id: true },
  });
  if (!target) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (target.id === me) return NextResponse.json({ error: "自分自身には申請できません" }, { status: 400 });

  // どちらか一方がブロックしている相手には申請できない。
  const blocked = await prisma.block.findFirst({
    where: { OR: [{ blockerId: me, blockedId: target.id }, { blockerId: target.id, blockedId: me }] },
  });
  if (blocked) return NextResponse.json({ error: "ブロック関係のため申請できません" }, { status: 403 });

  // 2026-11-27 0941 #6/#10: 生 req.json() を parseJsonBody (1MB 上限) に寄せる。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const message = body?.message;
  // 2026-11-27 0941 #6: 挨拶文は相手画面に表示されるため safeText(200) を適用する
  // (制御文字を弾く。200字超えは従来どおり切り捨て)。
  let greet = "";
  if (typeof message === "string" && message.trim() !== "") {
    const parsed = safeText(200).safeParse(message.slice(0, 200));
    if (!parsed.success) return NextResponse.json({ error: "挨拶文に制御文字は使用できません" }, { status: 400 });
    greet = parsed.data;
  }

  // 既にフレンド成立済みなら 200 を返す
  const [a, b] = me < target.id ? [me, target.id] : [target.id, me];
  const existing = await prisma.friendship.findUnique({ where: { userAId_userBId: { userAId: a, userBId: b } } });
  if (existing) return NextResponse.json({ ok: true, state: "friend" });

  // 既に保留中の申請があれば再利用
  const existingReq = await prisma.friendRequest.findFirst({
    where: { senderId: me, receiverId: target.id, status: "pending" },
  });
  if (existingReq) return NextResponse.json({ ok: true, state: "request-sent", requestId: existingReq.id });

  // 2026-12-07 連続スイープ 2341 #6: 逆方向の pending があれば新規作成
  // しない。相手からの申請を受け取っている状態を返す（profile 画面は
  // "request-received" を承認・拒否ボタン付きで表示する）。
  const reverseReq = await prisma.friendRequest.findFirst({
    where: { senderId: target.id, receiverId: me, status: "pending" },
  });
  if (reverseReq) return NextResponse.json({ ok: true, state: "request-received", requestId: reverseReq.id });

  // 拒否された直後の再送は 24 時間クールダウン (拒否時に resolvedAt が記録される)。
  const recentRejected = await prisma.friendRequest.findFirst({
    where: { senderId: me, receiverId: target.id, status: "rejected", resolvedAt: { gt: new Date(Date.now() - 24 * 60 * 60_000) } },
    orderBy: { resolvedAt: "desc" },
  });
  if (recentRejected) {
    return NextResponse.json({ error: "拒否されたばかりの相手には24時間経たないと再度申請できません" }, { status: 429 });
  }

  // フレンド申請のばらまき防止 (1時間に10件まで)。実際に新規作成する
  // 直前でのみ消費する (上の検証・冪等応答・クールダウンでは消費しない)。
  if (isRateLimited(`friend-request:${me}`, 10, 60 * 60_000)) {
    return NextResponse.json({ error: "申請の回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }

  // 2026-12-12 連続スイープ 2341 #1: 解決済み行 (accepted / rejected /
  // cancelled) を消してから作る。@@unique([senderId,receiverId,status])
  // のため、残したまま再申請→再承認/再却下/再取消すると P2002 で 500
  // になり pending のまま詰まった。却下クールダウン判定は上で済んでいる。
  // 2026-12-13 連続スイープ 1541 #25: ブロック掃除と競合しないよう、
  // block-pair ロック内でブロック関係を再確認してから作る。
  let created;
  try {
    created = await prisma.$transaction(async (tx) => {
      await lockBlockPair(tx, me, target.id);
      if (await isBlockedPair(tx, me, target.id)) throw new Error("FRIEND_REQUEST_BLOCKED");
      await tx.friendRequest.deleteMany({
        where: { senderId: me, receiverId: target.id, status: { not: "pending" } },
      });
      return tx.friendRequest.create({
        data: { senderId: me, receiverId: target.id, status: "pending", message: greet || null },
      });
    });
  } catch (e: any) {
    if (e?.message === "FRIEND_REQUEST_BLOCKED") {
      return NextResponse.json({ error: "ブロック関係のため申請できません" }, { status: 403 });
    }
    // 並走した申請が先に作っていた場合は既存の pending を返す。
    if (e?.code !== "P2002") throw e;
    const raced = await prisma.friendRequest.findFirst({
      where: { senderId: me, receiverId: target.id, status: "pending" },
      select: { id: true },
    });
    if (raced) return NextResponse.json({ ok: true, state: "request-sent", requestId: raced.id });
    throw e;
  }
  // 2026-12-06 連続スイープ 0741 #6: 申請の到着を受信者のフレンド画面へ
  // 即時反映する。従来は Notification 行もソケットプッシュも無く、
  // 受信側が購読しても届くものが無かった。DB 行は作らずソケット配信だけ
  // (dm_request_accepted と同じ内部トリガー種別。バナー・OS通知・
  // 効果音は RealtimeConnector の SILENT_INTERNAL_TYPES で抑止)。
  await pushNotification({ recipientId: target.id, type: "friend_request", actorId: me });
  return NextResponse.json({ ok: true, state: "request-sent", requestId: created.id });
}
