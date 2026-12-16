import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { decryptForDisplay } from "@/lib/dmCrypto";
import { notExpiredWhere } from "@/lib/dmPrivacy";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import { pushNotification } from "@/lib/realtimeNotify";
import { isRateLimited } from "@/lib/rateLimit";
import { lockBlockPair } from "@/lib/blockPairLock";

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

  // 2026-12-12 連続スイープ 0541 DM #6 [Low]: hasMore と可視件数は
  // ブロック送信者の除外「後」で決める。従来は take: 101 の生件数で
  // hasMore を取ってから除外していたため、最新 100 件が全てブロック送信者
  // だと可視 0 件・hasMore false になり、クライアントは申請セクション自体
  // を描かず (dm/page.tsx:493) 古い申請へ辿れなかった。除去後に 100 件に
  // 満たず、まだ生行が残っている間はカーソルを進めて次の窓を取り直す
  // (1窓あたり最大 10 窓・約1000行まで。ブロック済み送信者からの pending
  // がそれ以上溜まることは想定しない)。返すのは可視のみの先頭 100 件で、
  // カーソルは末尾の可視行の createdAt/id のためクライアントの
  // before/beforeId ページングはそのまま使える。
  const fetchWindow = (cursorDate: Date | null, cursorId: string | null) =>
    prisma.dMRequest.findMany({
      where: {
        toUserId: me,
        status: "pending",
        AND: [
          ...(cursorDate
            ? [
                cursorId
                  ? { OR: [{ createdAt: { lt: cursorDate } }, { createdAt: cursorDate, id: { lt: cursorId } }] }
                  : { createdAt: { lt: cursorDate } },
              ]
            : []),
        ],
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 101,
      include: { fromUser: { select: { id: true, username: true, displayName: true, avatarUrl: true } } },
    });
  const collectedReqs: Awaited<ReturnType<typeof fetchWindow>> = [];
  let windowCursorDate: Date | null = beforeDate;
  let windowCursorId: string | null = beforeIdParam;
  let exhausted = false;
  for (let page = 0; page < 10 && collectedReqs.length <= 100 && !exhausted; page++) {
    const rawReqs = await fetchWindow(windowCursorDate, windowCursorId);
    if (rawReqs.length < 101) exhausted = true;
    // 2026-11-21 21:41 #10: ブロック関係のある送信者の申請行は一覧から除外する
    // (申請一覧だけがブロックを無視して全文プレビューを返していた)。
    const blockedFromIds = new Set<string>();
    if (rawReqs.length > 0) {
      const fromIds = rawReqs.map((r) => r.fromUserId);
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
    for (const r of rawReqs) if (!blockedFromIds.has(r.fromUserId)) collectedReqs.push(r);
    if (collectedReqs.length > 100 || exhausted) break;
    const lastRaw = rawReqs[rawReqs.length - 1];
    windowCursorDate = lastRaw.createdAt;
    windowCursorId = lastRaw.id;
  }
  const hasMore = collectedReqs.length > 100;
  const visibleReqs = collectedReqs.slice(0, 100);
  // 2026-12-13 1341 #27: プレビューは今回の申請分だけにする。従来は
  // 会話全体の最古の1通で、却下／取消後の再申請でも古い本文が出た。
  // 境界は hiddenBeforeAt (却下・取消とクールダウン中の送信で進む)。
  // 申請行の createdAt は最初のメッセージ保存後に作られるため、
  // createdAt 以降に絞ると申請のきっかけの1通自体が落ちる。
  const previews = await Promise.all(
    visibleReqs.map((r) =>
      prisma.directMessage.findFirst({
        where: {
          senderId: r.fromUserId,
          receiverId: me,
          ...(r.hiddenBeforeAt ? { createdAt: { gt: r.hiddenBeforeAt } } : {}),
          AND: [notExpiredWhere()],
        },
        // 2026-12-16 日次 #20: フォロー中時代の旧メッセージではなく最新1通を出す。
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { content: true, createdAt: true, expiresAt: true },
      })
    )
  );
  // 2026-12-14 連続スイープ 1341 次点: スクショ防止 (どちらかON)
  // ・消えるメッセージは申請一覧プレビューでも本文を出さない。
  // 従来は最大100字がそのまま返り、秘匿を迂回していた。
  const screenshotRows = visibleReqs.length > 0
    ? await prisma.dMNotifySetting.findMany({
        where: {
          screenshotProtection: true,
          OR: [
            { userId: me, partnerId: { in: visibleReqs.map((r) => r.fromUserId) } },
            { userId: { in: visibleReqs.map((r) => r.fromUserId) }, partnerId: me },
          ],
        },
        select: { userId: true, partnerId: true },
      })
    : [];
  const screenshotPartnerIds = new Set(
    screenshotRows.map((r) => (r.userId === me ? r.partnerId : r.userId))
  );
  return NextResponse.json({
    // 2026-11-21 21:41 #10: プレビューは最初の1通の全文ではなく100文字に切り捨てる
    // (承認前の本文を一覧APIから全文漏らさない。CSSのtruncateは見た目だけのため)。
    // 2026-12-10 連続スイープ 0541 #12: id を返す（クライアントの「さらに表示」
    // が beforeId カーソルに使う。従来は id が無く続きが取れなかった）。
    requests: visibleReqs.map((r, i) => {
      const hidePreview = !!previews[i]?.expiresAt || screenshotPartnerIds.has(r.fromUserId);
      return {
        id: r.id,
        fromUser: r.fromUser,
        preview: hidePreview ? "メッセージ" : decryptForDisplay(previews[i]?.content || "").slice(0, 100),
        hidePreview,
        createdAt: r.createdAt,
      };
    }),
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
  // 却下済みの行は取り消せない。受信者へは dm_request_cancelled を
  // ソケットで送り、開いている DM 画面のバナーを即時消す。
  // 2026-12-13 日次 #1: 行は削除しない。従来の deleteMany だと
  // pending/declined 行が消え、閲覧ゲート (履歴 GET の pending・
  // declinedHidden、一覧の pending/declined 除外) が外れて申請中
  // メッセージが受信者に全公開されていた。
  // 2026-12-13 1341 #3: 却下と同一の declined にすると送信者本人まで
  // declined-hidden ゲートで締め出されるため、cancelled を別状態にする。
  // 受信者には隠し (declinedHiddenPartnerIds の方向判定)、送信者は
  // 閲覧可。declinedAt を取消時刻として24hクールダウンを共有し、
  // hiddenBeforeAt で取消前の本文が再申請後も相手へ出ないようにする。
  if (action === "cancel") {
    const toUserId = typeof body.toUserId === "string" ? body.toUserId : "";
    if (!toUserId) {
      return NextResponse.json({ error: "指定が不正です" }, { status: 400 });
    }
    const ownRequest = await prisma.dMRequest.findUnique({
      where: { fromUserId_toUserId: { fromUserId: me, toUserId } },
    });
    // 2026-12-11 連続スイープ 2141 #4: 取り消しを冪等にする。承認／却下
    // 経路が非 pending でも {ok: true, status} を返すのと同型。
    // 行なし＝既に取り消し済み（2回目・2タブ並走）として成功を返す。
    if (!ownRequest) return NextResponse.json({ ok: true, status: "cancelled" });
    if (ownRequest.status !== "pending") {
      return NextResponse.json({ ok: true, status: ownRequest.status });
    }
    // 2026-12-12 連続スイープ 0541 DM #5: pending 条件付き更新にする。
    // 確認後に承認／却下が並走した場合、無条件更新だと accepted／declined
    // 行まで上書きしてしまう。0件なら現在状態を返し、通知も送らない。
    // 2026-12-13 1341 #3: 削除ではなく cancelled 遷移 (上のコメント参照)。
    // 2回目の取り消しは status !== "pending" 分岐で現在状態を返す冪等のまま。
    const cancelledAt = new Date();
    // 2026-12-16 連続スイープ 0541 #18: 送信Txと同じ block-pair ロック
    // 内で状態遷移する。ロック外だと ensure後・作成前に取消され、
    // クールダウン中の本文が再承認後に漏れた。
    const cancelled = await prisma.$transaction(async (tx) => {
      await lockBlockPair(tx, me, toUserId);
      return tx.dMRequest.updateMany({
        where: { id: ownRequest.id, status: "pending" },
        data: { status: "cancelled", declinedAt: cancelledAt, hiddenBeforeAt: cancelledAt },
      });
    });
    if (cancelled.count === 0) {
      const current = await prisma.dMRequest.findUnique({
        where: { fromUserId_toUserId: { fromUserId: me, toUserId } },
        select: { status: true },
      });
      return NextResponse.json({ ok: true, status: current?.status ?? "cancelled" });
    }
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
  // 2026-12-12 連続スイープ 0541 DM #5: pending 条件付き更新にする。
  // 確認後に取り消し／承認／却下が並走した場合、無条件更新だと確定済み
  // 状態を上書きしてしまう。0件なら現在状態を返し、逆方向更新も通知も
  // 実行しない（行が消えていれば取り消し済みとして "cancelled"）。
  const updated = await prisma.$transaction(async (tx) => {
    // #18: 承認／却下も送信Txと同じロックで直列化する。
    await lockBlockPair(tx, me, fromUserId);
    const self = await tx.dMRequest.updateMany({
      where: { id: request.id, status: "pending" },
      // 2026-12-06 日次スイープ #2: 却下時刻を記録する（却下後24hの再申請
      // クールダウン用）。承認時は却下時刻を消す。
      // 2026-12-13 1341 #3: 却下でも hiddenBeforeAt を立て、却下前の
      // 本文が再申請・承認後に受信者へ復活しないようにする (取消と同型)。
      // 承認時は境界を消さない (取消・却下前の分は承認後も出さない)。
      data: {
        status: action === "accept" ? "accepted" : "declined",
        declinedAt: action === "accept" ? null : new Date(),
        ...(action === "accept" ? {} : { hiddenBeforeAt: new Date() }),
      },
    });
    if (self.count === 0) return null;
    if (action === "accept") {
      await tx.dMRequest.updateMany({
        where: { fromUserId: me, toUserId: fromUserId, status: "pending" },
        data: { status: "accepted", declinedAt: null },
      });
    }
    return { status: action === "accept" ? "accepted" : "declined" };
  });
  if (!updated) {
    const current = await prisma.dMRequest.findUnique({
      where: { fromUserId_toUserId: { fromUserId, toUserId: me } },
      select: { status: true },
    });
    return NextResponse.json({ ok: true, status: current?.status ?? "cancelled" });
  }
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
