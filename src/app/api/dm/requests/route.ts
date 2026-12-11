import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { decryptForDisplay } from "@/lib/dmCrypto";
import { notExpiredWhere } from "@/lib/dmPrivacy";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import { pushNotification } from "@/lib/realtimeNotify";
import { isRateLimited } from "@/lib/rateLimit";

// GET /api/dm/requests → 自分宛てのメッセージ申請一覧（pending のみ）
export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  // 2026-12-08 0541 #7: 他の GET と同じ 30回/分。無いと申請スパムを受けた
  // ユーザーの一覧取得がポーリングと合わさって DB 負荷になる。
  if (isRateLimited(`dm-requests-list:${me}`, 30, 60_000)) {
    return NextResponse.json({ error: "申請一覧の取得が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }
  // 2026-12-10 連続スイープ 0541 #12 [Low]: `before=<ISO時刻>&beforeId=<id>`
  // の複合カーソル付きページング。従来は take: 100 で打ち切り、101 件目
  // 以降の申請は一覧から一切見られず承認・削除できなかった。DM履歴 GET
  // と同じ契約で、カーソル無しなら最新 100 件＋hasMore を返す。100 件
  // ちょうど判定のため 101 件取り、101 件目で hasMore を見る。
  const { searchParams } = new URL(req.url);
  const beforeParam = searchParams.get("before");
  const beforeDate =
    beforeParam && !Number.isNaN(Date.parse(beforeParam)) ? new Date(beforeParam) : null;
  const beforeIdParam = searchParams.get("beforeId");
  if (beforeParam && Number.isNaN(Date.parse(beforeParam))) {
    return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  }
  if (!beforeParam && beforeIdParam) {
    return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  }

  const rawReqs = await prisma.dMRequest.findMany({
    where: {
      toUserId: me,
      status: "pending",
      AND: [
        ...(beforeDate
          ? [
              beforeIdParam
                ? { OR: [{ createdAt: { lt: beforeDate } }, { createdAt: beforeDate, id: { lt: beforeIdParam } }] }
                : { createdAt: { lt: beforeDate } },
            ]
          : []),
      ],
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 101,
    include: { fromUser: { select: { id: true, username: true, displayName: true, avatarUrl: true } } },
  });
  const hasMore = rawReqs.length > 100;
  const reqs = rawReqs.slice(0, 100);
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
    // 2026-12-10 連続スイープ 0541 #12: id を返す（クライアントの「さらに表示」
    // が beforeId カーソルに使う。従来は id が無く続きが取れなかった）。
    requests: visibleReqs.map((r, i) => ({ id: r.id, fromUser: r.fromUser, preview: decryptForDisplay(previews[i]?.content || "").slice(0, 100), createdAt: r.createdAt })),
    hasMore,
  });
}

// POST /api/dm/requests  body: { fromUserId, action: "accept" | "decline" }
//   または { toUserId, action: "cancel" } (2026-12-10 連続スイープ 1341 #4:
//   送信者が自分の pending 申請を取り消す。受信者側の承認／却下とは別経路)
export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  // 2026-12-07 連続スイープ 0541 #6: 他の DM 設定系（ピン・通知・
  // プライバシー）と同じユーザー単位 10回/分。承認／却下は1回ごとに DB
  // 書き込みが走るため、連打で叩けないようにする。
  if (isRateLimited(`dm-requests:${me}`, 10, 60_000)) {
    return NextResponse.json({ error: "申請の承認／却下／取り消しが多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }
  // 2026-12-09 日次 #12: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413)。
  // DM編集ルートと同じ方式。パース失敗時は {} 扱いで下の指定不正 400 に流す。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const fromUserId = typeof body.fromUserId === "string" ? body.fromUserId : "";
  const action = body.action;
  // 2026-12-10 連続スイープ 1341 #4 [Low]: 送信者が自分の pending 申請を
  // 取り消す。取り消すのは自分が送った行 (fromUserId: me) だけ。承認済み・
  // 却下済みの行は取り消せない (409)。行そのものを削除するため、受信者の
  // 申請一覧・DM画面のバナーからも消える。再申請は改めてメッセージを送る
  // ことで作り直せる (却下後24hクールダウンの対象外。取り消しは送信者自身
  // の意思のため)。受信者へは dm_request_cancelled をソケットで送り、
  // 開いている DM 画面のバナーを即時消す。
  if (action === "cancel") {
    const toUserId = typeof body.toUserId === "string" ? body.toUserId : "";
    if (!toUserId) {
      return NextResponse.json({ error: "指定が不正です" }, { status: 400 });
    }
    const ownRequest = await prisma.dMRequest.findUnique({
      where: { fromUserId_toUserId: { fromUserId: me, toUserId } },
    });
    if (!ownRequest) return NextResponse.json({ error: "申請が見つかりません" }, { status: 404 });
    if (ownRequest.status !== "pending") {
      return NextResponse.json({ error: "この申請は既に処理済みのため取り消せません" }, { status: 409 });
    }
    await prisma.dMRequest.delete({ where: { id: ownRequest.id } });
    await pushNotification({ recipientId: toUserId, type: "dm_request_cancelled", actorId: me, entityId: me });
    return NextResponse.json({ ok: true, status: "cancelled" });
  }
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
