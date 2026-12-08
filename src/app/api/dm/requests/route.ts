import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/dmCrypto";
import { notExpiredWhere } from "@/lib/dmPrivacy";
import { pushNotification } from "@/lib/realtimeNotify";
import { isRateLimited } from "@/lib/rateLimit";

// GET /api/dm/requests → 自分宛てのメッセージ申請一覧（pending のみ）
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  // 2026-12-08 0541 #7: 他の GET と同じ 30回/分。無いと申請スパムを受けた
  // ユーザーの一覧取得がポーリングと合わさって DB 負荷になる。
  if (isRateLimited(`dm-requests-list:${me}`, 30, 60_000)) {
    return NextResponse.json({ error: "申請一覧の取得が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }

  const reqs = await prisma.dMRequest.findMany({
    where: { toUserId: me, status: "pending" },
    orderBy: { createdAt: "desc" },
    take: 100,
    include: { fromUser: { select: { id: true, username: true, displayName: true, avatarUrl: true } } },
  });
  // 2026-11-21 21:41 #10: ブロック関係のある送信者の申請行は一覧から除外する
  // (申請一覧だけがブロックを無視して全文プレビューを返していた)。
  const blockedFromIds = new Set<string>();
  if (reqs.length > 0) {
    const fromIds = reqs.map((r) => r.fromUserId);
    const blocks = await prisma.block.findMany({
      where: {
        OR: [
          { blockerId: me, blockedId: { in: fromIds } },
          { blockerId: { in: fromIds }, blockedId: me },
        ],
      },
      select: { blockerId: true, blockedId: true },
    });
    for (const b of blocks) blockedFromIds.add(b.blockerId === me ? b.blockedId : b.blockerId);
  }
  const visibleReqs = reqs.filter((r) => !blockedFromIds.has(r.fromUserId));
  const previews = await Promise.all(
    visibleReqs.map((r) =>
      prisma.directMessage.findFirst({
        where: { senderId: r.fromUserId, receiverId: me, AND: [notExpiredWhere()] },
        orderBy: { createdAt: "asc" },
        select: { content: true, createdAt: true },
      })
    )
  );
  return NextResponse.json({
    // 2026-11-21 21:41 #10: プレビューは最初の1通の全文ではなく100文字に切り捨てる
    // (承認前の本文を一覧APIから全文漏らさない。CSSのtruncateは見た目だけのため)。
    requests: visibleReqs.map((r, i) => ({ fromUser: r.fromUser, preview: decrypt(previews[i]?.content || "").slice(0, 100), createdAt: r.createdAt })),
  });
}

// POST /api/dm/requests  body: { fromUserId, action: "accept" | "decline" }
export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  // 2026-12-07 連続スイープ 0541 #6: 他の DM 設定系（ピン・通知・
  // プライバシー）と同じユーザー単位 10回/分。承認／却下は1回ごとに DB
  // 書き込みが走るため、連打で叩けないようにする。
  if (isRateLimited(`dm-requests:${me}`, 10, 60_000)) {
    return NextResponse.json({ error: "申請の承認／却下が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }
  const body = await req.json().catch(() => ({}));
  const fromUserId = typeof body.fromUserId === "string" ? body.fromUserId : "";
  const action = body.action;
  if (!fromUserId || (action !== "accept" && action !== "decline")) {
    return NextResponse.json({ error: "指定が不正です" }, { status: 400 });
  }
  const request = await prisma.dMRequest.findUnique({ where: { fromUserId_toUserId: { fromUserId, toUserId: me } } });
  if (!request) return NextResponse.json({ error: "申請が見つかりません" }, { status: 404 });
  if (request.status !== "pending") return NextResponse.json({ ok: true, status: request.status });

  // 2026-11-21 21:41 #7: 承認前に双方向ブロック確認を入れる
  // (グループ招待経路 src/app/api/groups/[id]/members/route.ts と同じ確認)。
  // ブロック中に承認できると accepted 行が残り、解除後に申請なしでDMが送れる。
  // 却下はブロック中でも無害なため承認のみ 403 にする。
  if (action === "accept") {
    const block = await prisma.block.findFirst({
      where: {
        OR: [
          { blockerId: me, blockedId: fromUserId },
          { blockerId: fromUserId, blockedId: me },
        ],
      },
      select: { id: true },
    });
    if (block) return NextResponse.json({ error: "ブロック関係のため承認できません" }, { status: 403 });
  }

  // 2026-12-07 連続スイープ 2141 #1: 承認時は逆方向の pending 行も同じ
  // トランザクションで accepted にする (フォロー承認時の両方向 accepted 化と
  // 同型)。片方だけだと、逆方向の pending が残って相手の履歴 GET が 403 の
  // ままになり、会話が片方向だけ開いた半開き状態になる。
  const updated = await prisma.$transaction(async (tx) => {
    const self = await tx.dMRequest.update({
      where: { id: request.id },
      // 2026-12-06 日次スイープ #2: 却下時刻を記録する（却下後24hの再申請
      // クールダウン用）。承認時は却下時刻を消す。
      data: {
        status: action === "accept" ? "accepted" : "declined",
        declinedAt: action === "accept" ? null : new Date(),
      },
      select: { status: true },
    });
    if (action === "accept") {
      await tx.dMRequest.updateMany({
        where: { fromUserId: me, toUserId: fromUserId, status: "pending" },
        data: { status: "accepted", declinedAt: null },
      });
    }
    return self;
  });
  // 2026-11-24 1341 #3: 承認を送信者へソケットで即時通知する。送信者側の
  // DM画面は dmRequest 用 SWR に refreshInterval が無く、通知が無いと
  // フォーカス再検証まで「承認待ちです」バナーが残る。pushNotification は
  // notification:new を送信者の user:<id> 部屋へ送り、RealtimeConnector が
  // app:notification として転送するため、DM画面側は type が
  // "dm_request_accepted" の通知を受けて dmRequest を再取得できる。
  // 却下は送信者側のバナー表示に影響しないため送らない。
  // 通知の失敗は pushNotification 内で握りつぶされ、承認自体は成功する。
  if (action === "accept") {
    await pushNotification({ recipientId: fromUserId, type: "dm_request_accepted", actorId: me, entityId: me });
  }
  return NextResponse.json({ ok: true, status: updated.status });
}
