import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { areFriends } from "@/lib/friends";
import { pushDmCallUpdate, pushUnreadChanged } from "@/lib/realtimeNotify";
import { isRateLimited } from "@/lib/rateLimit";
import { isJsonBodyTooLargeError, parseJsonBody } from "@/lib/safeJson";
import { cancelledHiddenPartnerIds, declinedHiddenPartnerIds, dmHiddenBeforeAt } from "@/lib/dmRequests";

// 2026-12-14 連続スイープ 2141 #12: フォールバック通話 (DBログ無し) の
// 在籍は server.js の callRooms / pendingDmCallInvites (global 公開) で
// 見る。POST の二重発信ガードは DMCallLog しか見ず、フォールバック
// 通話中でも第三者への着信バナーを作れた。
// 戻り値: "other" = 別相手と通話中/呼び出し中、"same-answered" = 同じ相手と
// 応答済み通話中、null = 問題なし (同じ相手への呼び出し中は再送として通す)。
function dmCallBusyState(userId: string, peerId: string): "other" | "same-answered" | null {
  const callRooms = (globalThis as any)._callRooms as
    | Map<string, Map<string, string>>
    | undefined;
  if (callRooms) {
    for (const room of callRooms.values()) {
      const userIds = new Set(room.values());
      if (!userIds.has(userId)) continue;
      if ([...userIds].some((id) => id !== userId && id !== peerId)) return "other";
      if (userIds.has(peerId) && userIds.size >= 2) return "same-answered";
    }
  }
  const pending = (globalThis as any)._pendingDmCallInvites as
    | Map<string, { from: string; to: string; createdAt: number }>
    | undefined;
  if (pending) {
    for (const invite of pending.values()) {
      if (Date.now() - invite.createdAt > 90 * 1000) continue;
      const involvesMe = invite.from === userId || invite.to === userId;
      const otherParty = invite.from === userId ? invite.to : invite.from;
      if (involvesMe && otherParty !== peerId) return "other";
    }
  }
  return null;
}

// 通話ボタンが押された時の最終ゲート(プロフィール UI が Friend でない時のブロックをすり抜けても API 側で止める)
export async function POST(req: Request, context: { params: Promise<{ userId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-14 連続スイープ 1341 次点: 試行レート制限を DB 照会の
  // 前に置く。従来は対象解決・フレンド・ブロック・ミュート照会を
  // 全て終えてからで、無効な試行でも DB を叩き続けられた。
  if (isRateLimited(`dm-call-attempt:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "通話の開始が多すぎます。少し待ってください" }, { status: 429 });
  }

  const target = await prisma.user.findUnique({ where: { id: params.userId }, select: { id: true } });
  if (!target) return NextResponse.json({ error: "見つかりません" }, { status: 404 });
  if (target.id === session.user.id) return NextResponse.json({ error: "自分自身には通話できません" }, { status: 400 });

  if (!(await areFriends(session.user.id, target.id))) {
    return NextResponse.json({ error: "フレンド同士のみ通話できます" }, { status: 403 });
  }
  // ブロック関係では通話を開始できない。ブロック処理はフォロー行だけ削除し
  // Friendship 行は残すため areFriends はブロック後も true を返す。DM送信と
  // 同じ双方向ブロック確認をここでも行う（確認がないと、ブロックした相手が
  // 「呼び出し中…」の通話ログをブロック側の DM に繰り返し作れてしまう）。
  const block = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: session.user.id, blockedId: target.id },
        { blockerId: target.id, blockedId: session.user.id },
      ],
    },
    select: { id: true },
  });
  if (block) return NextResponse.json({ error: "ブロック関係のため通話できません" }, { status: 403 });
  // 2141 #12: フォールバック通話中 (別相手との通話・呼び出し、または
  // 同じ相手との応答済み通話) は新規発信を作らない。
  if (dmCallBusyState(session.user.id, target.id)) {
    return NextResponse.json({ error: "通話中です。現在の通話を終了してから発信してください" }, { status: 409 });
  }
  // 2026-11-29 連続スイープ 0741 #1 [Med-Low]: 受信者が発信者をミュートして
  // いる、または DM通知を「なし」にしているときは着信を鳴らさない。
  // DM メッセージの pushDmMessage と同じ判定（ミュート＋DMNotifySetting
  // level === "none"）を流用する。該当時は不在着信ログだけ残し、403 を
  // 返す。403 だと呼び出し元の startOutgoingCall / DMページの call() が
  // call:invite を出さずに止まるため、受信側は鳴らない。
  // エラーメッセージは汎用文言にし、ミュート／通知OFFの有無が発信者に
  // 漏れないようにする。server.js の call:invite 直叩き経路はこの
  // ルートでは塞げないため、残件として報告書に記録する。
  const [calleeMutedCaller, calleeNotifySetting] = await Promise.all([
    prisma.mute.findFirst({
      where: { muterId: target.id, mutedId: session.user.id },
      select: { id: true },
    }),
    prisma.dMNotifySetting.findUnique({
      where: { userId_partnerId: { userId: target.id, partnerId: session.user.id } },
      select: { level: true },
    }),
  ]);
  if (calleeMutedCaller || calleeNotifySetting?.level === "none") {
    // 2026-12-13 連続スイープ 0541 #30: ミュート相手への発信は通常の
    // 5回/分制限 (下のトランザクション内) の前に return していたため、
    // 相手を変えれば不在着信ログを制限なく作れた。同じバケットで制限する。
    if (isRateLimited(`dm-call:${session.user.id}`, 5, 60_000)) {
      return NextResponse.json({ error: "通話を開始できませんでした" }, { status: 403 });
    }
    // 同じペアの不在着信ログが 60 秒以内にあれば作り直さない
    // （403 の連打で不在着信ログが増え続けるのを防ぐ）。
    const recentMissed = await prisma.dMCallLog.findFirst({
      where: {
        fromId: session.user.id,
        toId: target.id,
        status: "missed",
        startedAt: { gt: new Date(Date.now() - 60 * 1000) },
      },
      select: { id: true },
    });
    if (!recentMissed) {
      const missedBody: any = await parseJsonBody(req).catch(() => ({}));
      await prisma.dMCallLog.create({
        data: {
          fromId: session.user.id,
          toId: target.id,
          video: !!missedBody?.video,
          status: "missed",
          endedAt: new Date(),
        },
      });
    }
    return NextResponse.json({ error: "通話を開始できませんでした" }, { status: 403 });
  }
  // 2026-11-19 13:41 #7: 同一ペアで呼び出し中 (ringing) のログがあれば
  // 新規作成せずそれを返す。2タブ・API直叩きでの重複ログを防ぐ。
  // 向きは問わない (A→B の呼び出し中に B→A が来ても同じ通話)。
  // 90 秒以上前の ringing は陳腐化 (E5 の掃除対象) のため再利用しない。
  // 重複チェックをレート制限より先に行うため、重複 POST は 5回/分の
  // 枠を消費しない。返した callId はクライアントがそのまま使い、
  // GlobalCallManager が同一 callId の着信を弾くため着信モーダルも
  // 二重にならない。
  // 2026-12-10 連続スイープ 0541 #3 [Low]: 2タブ同時発信の二重作成レース。
  // 従来は existingRinging の findFirst → create が read-then-create で、
  // 同時 POST が両方とも「無し」を見て ringing ログを 2 件作れた。
  // ペア単位＋発信者単位のアドバイザリロックで直列化し、重複チェック・
  // 通話中チェック・レート制限・作成を1トランザクションで行う
  // （close-friends の上限チェックと同型）。@@unique は付けない：
  // (fromId, toId, status) の一意制約では逆向きの発信を防げず、
  // completed 等の既存ログとも衝突するため。body はトランザクションの
  // 前に読む（parseJsonBody は1回しか読めない）。
  // 2026-11-27 連続スイープ #10: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413)。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const video = !!body.video;
  const ringingCutoff = new Date(Date.now() - 90 * 1000);
  const pairKey = [session.user.id, target.id].sort().join(":");
  const created = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"dm-call-pair:" + pairKey}))`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"dm-call-caller:" + session.user.id}))`;
    const existingRinging = await tx.dMCallLog.findFirst({
      where: {
        status: "ringing",
        startedAt: { gt: ringingCutoff },
        OR: [
          { fromId: session.user.id, toId: target.id },
          { fromId: target.id, toId: session.user.id },
        ],
      },
      orderBy: { startedAt: "desc" },
      select: { id: true, video: true, fromId: true, toId: true },
    });
    if (existingRinging) {
      // 2026-12-14 連続スイープ 1341 #8: 逆向き ringing (相手が
      // 先に発信中) を自分の発信として再利用しない。従来は両者が
      // 発信者として入室し、誰も answer せず missed 化していた。
      // incoming: true を返し、クライアントは発信せず着信として
      // 応答させる。
      return {
        kind: "existing" as const,
        video: existingRinging.video,
        callId: existingRinging.id,
        incoming: existingRinging.fromId !== session.user.id,
      };
    }
    // 2026-11-23 1341 #1 [Med]: 通話中の二重発信ガード (サーバー側)。
    // クライアント側のガードはタブ単位のため、別タブなら2通話に同時参加できた。
    // 発信者が別相手との通話中 (ringing 90秒以内／未終了の completed) なら 409。
    // 同じ相手との通話は上の重複チェックが先に通すため、ここでは別相手だけ見る。
    // completed＋endedAt 未設定がクラッシュ等で残ると永久に弾いてしまうため、
    // 応答から 24時間以内のものだけ見る。
    const activeCutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const otherActiveCall = await tx.dMCallLog.findFirst({
      where: {
        OR: [
          { fromId: session.user.id, toId: { not: target.id }, status: "ringing", startedAt: { gt: ringingCutoff } },
          { fromId: { not: target.id }, toId: session.user.id, status: "ringing", startedAt: { gt: ringingCutoff } },
          { fromId: session.user.id, toId: { not: target.id }, status: "completed", endedAt: null, answeredAt: { gt: activeCutoff } },
          { fromId: { not: target.id }, toId: session.user.id, status: "completed", endedAt: null, answeredAt: { gt: activeCutoff } },
        ],
      },
      select: { id: true },
    });
    if (otherActiveCall) {
      return { kind: "busy" as const };
    }
    // 通話開始の連打で相手の着信モーダルを埋めたり DMCallLog を増やしたり
    // できないよう、発信者ごとに 5 回/分に制限する。
    if (await isRateLimited(`dm-call:${session.user.id}`, 5, 60_000)) {
      return { kind: "rateLimited" as const };
    }
    // クライアント側の startOutgoingCall は callId を自前で生成して Socket.IO に乗せるため、
    // その callId を DB の DMCallLog.id として事前作成しておく。これにより後の PATCH (answer / end) で
    // 確実に対象レコードを upsert できる。start("ringing") で作り、answer/end で更新する二段構え。
    // 以前は start 時点で status "missed" にしており、呼び出し中に相手の DM へ即座に
    // 「不在着信」が表示されてしまっていた（本当の不在着信は end 時に決まる）。
    const log = await tx.dMCallLog.create({
      data: {
        fromId: session.user.id,
        toId: target.id,
        video,
        status: "ringing",
      },
      select: { id: true },
    });
    return { kind: "created" as const, callId: log.id };
  });
  if (created.kind === "existing") {
    return NextResponse.json({ ok: true, video: created.video, callId: created.callId, alreadyRinging: true, incoming: created.incoming });
  }
  if (created.kind === "busy") {
    return NextResponse.json({ error: "通話中です。現在の通話を終了してから発信してください" }, { status: 409 });
  }
  if (created.kind === "rateLimited") {
    return NextResponse.json({ error: "通話の開始が多すぎます。少し待ってください" }, { status: 429 });
  }
  const log = { id: created.callId };
  // DM一覧・DM画面に即座に反映(発信直後にも「呼び出し中」の履歴が両者の画面に出るように)
  // 2026-11-19: fromName も載せる。着信側は dm:call-log (start) を
  // call:incoming のフォールバック経路でバナー表示するため、名前が無いと
  // 「通話」だけの無名バナーになってしまう (PATCH 側は既に載せている)。
  // 2026-12-13 連続スイープ 2141 #38: 発信者がボイス参加中 (別タブ・
  // API 直叩き) のまま発信すると、socket 側 call:invite は在籍中発信を
  // 捨てるのに start プッシュだけ相手に届き、応答しても空部屋の
  // ゴースト着信になる。POST 時点でボイス在籍中なら start プッシュ
  // だけ抑止する (ログ作成・レスポンスは従来どおり。正規フローは
  // POST 後にボイスを抜けてから invite するため、着信は invite 経由で
  // 正常に鳴る)。在籍情報は server.js が global._voiceRooms に公開して
  // いる Map (channelId -> socketId -> { userId }) を全部屋走査する
  // (groups/active-calls・voiceRooms.ts と同じ経路)。global が無い環境
  // (next dev 単体) では判定できないため従来どおり送る。
  const voiceRooms = (globalThis as any)._voiceRooms as
    | Map<string, Map<string, { userId: string }>>
    | undefined;
  let callerInVoice = false;
  if (voiceRooms) {
    for (const room of voiceRooms.values()) {
      for (const participant of room.values()) {
        if (participant?.userId === session.user.id) {
          callerInVoice = true;
          break;
        }
      }
      if (callerInVoice) break;
    }
  }
  // 2026-12-14 連続スイープ 1341 #21: プッシュ前にブロックを
  // 再確認する (開始確認と作成の間にブロックされた場合に着信
  // プッシュだけ届くのを防ぐ)。
  const blockBeforePush = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: session.user.id, blockedId: target.id },
        { blockerId: target.id, blockedId: session.user.id },
      ],
    },
    select: { id: true },
  });
  // 2141 #12: プッシュ直前にもフォールバック通話の在籍を再確認する
  // (作成待ちの間に別通話へ入っていたら着信プッシュだけ抑止する)。
  const callerInOtherDmCall = dmCallBusyState(session.user.id, target.id) !== null;
  if (!callerInVoice && !callerInOtherDmCall && !blockBeforePush) {
    const callerForPush = await prisma.user.findUnique({ where: { id: session.user.id }, select: { displayName: true } });
    pushDmCallUpdate({ fromId: session.user.id, toId: target.id, callId: log.id, phase: "start", status: "ringing", video, fromName: callerForPush?.displayName ?? null });
  }
  return NextResponse.json({ ok: true, video, callId: log.id });
}

// 通話ログ一覧取得: DM 画面で通話履歴(不在着信 / 何分電話したか)を表示するために使う
// 2026-11-26 1341 #5: `before=<ISO時刻>&beforeId=<id>` の複合カーソル付き
// ページングを追加。メッセージ GET (/api/dm/[userId]) と同じ契約で、
// before より前の 30 件を新しい順に返す。カーソル無しなら最新 30 件。
export async function GET(req: Request, context: { params: Promise<{ userId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const me = session.user.id;
  const other = params.userId;
  // 2026-12-10 連続スイープ 1341 #13 [Low]: GET にも他ルートと同じ
  // 30回/分。無いと通話ログ一覧を API 直叩きで連打できた (POST は 5回/分)。
  if (isRateLimited(`dm-call-log:${me}`, 30, 60_000)) {
    return NextResponse.json({ error: "通話ログの取得が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }
  const { searchParams } = new URL(req.url);
  const beforeParam = searchParams.get("before");
  const beforeDate =
    beforeParam && !Number.isNaN(Date.parse(beforeParam)) ? new Date(beforeParam) : null;
  const beforeIdParam = searchParams.get("beforeId");
  // 2026-12-08 連続スイープ 0941 #1: 解析不能な before / before なしの孤立した
  // beforeId は 400 にする (従来は黙って 1 ページ目を返し直していた)。
  if (beforeParam && Number.isNaN(Date.parse(beforeParam))) {
    return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  }
  if (!beforeParam && beforeIdParam) {
    return NextResponse.json({ error: "カーソルが不正です" }, { status: 400 });
  }
  // 2026-12-14 連続スイープ 1341 #21: 通話ログ GET にも履歴 GET と
  // 同じゲート (ブロック・承認待ち・取消・却下) と hiddenBeforeAt
  // 境界を付ける。従来は pair 条件だけで、履歴403でも日時・video・
  // status・duration が読めた。
  const [partnerUser, blockRow, incomingPending, followsSender, cancelledHidden, declinedHidden, hiddenBefore] = await Promise.all([
    prisma.user.findUnique({ where: { id: other }, select: { id: true } }),
    prisma.block.findFirst({
      where: { OR: [{ blockerId: me, blockedId: other }, { blockerId: other, blockedId: me }] },
      select: { id: true },
    }),
    prisma.dMRequest.findFirst({ where: { fromUserId: other, toUserId: me, status: "pending" }, select: { id: true } }),
    prisma.follow.findUnique({
      where: { followerId_followingId: { followerId: me, followingId: other } },
      select: { followerId: true },
    }),
    cancelledHiddenPartnerIds(me),
    declinedHiddenPartnerIds(me),
    dmHiddenBeforeAt(other, me),
  ]);
  if (!partnerUser) return NextResponse.json({ error: "ユーザーが見つかりません" }, { status: 404 });
  if (blockRow) return NextResponse.json({ error: "ブロック関係のため表示できません" }, { status: 403 });
  if (cancelledHidden.includes(other)) {
    return NextResponse.json({ error: "メッセージ申請が取り消されたため表示できません" }, { status: 403 });
  }
  if (incomingPending && !followsSender) {
    return NextResponse.json({ error: "メッセージ申請の承認が必要です" }, { status: 403 });
  }
  if (declinedHidden.includes(other) && !followsSender) {
    return NextResponse.json({ error: "メッセージ申請が却下されたため表示できません" }, { status: 403 });
  }
  const logs = await prisma.dMCallLog.findMany({
    where: {
      AND: [
        { OR: [{ fromId: me, toId: other }, { fromId: other, toId: me }] },
        // 取消・却下前の相手からの通話は境界以前を出さない。
        ...(hiddenBefore ? [{ NOT: { fromId: other, toId: me, startedAt: { lte: hiddenBefore } } }] : []),
        // 複合カーソル (startedAt, id)。同一ミリ秒のログが複数あると
        // startedAt だけでは境界が欠落するため、beforeId があれば第2キーにする。
        ...(beforeDate
          ? [
              beforeIdParam
                ? { OR: [{ startedAt: { lt: beforeDate } }, { startedAt: beforeDate, id: { lt: beforeIdParam } }] }
                : { startedAt: { lt: beforeDate } },
            ]
          : []),
      ],
    },
    orderBy: [{ startedAt: "desc" }, { id: "desc" }],
    take: 30,
    select: {
      id: true, fromId: true, toId: true, video: true, status: true,
      startedAt: true, answeredAt: true, endedAt: true, durationSec: true,
    },
  });
  return NextResponse.json(logs);
}

// 通話状態の更新 (answer / end) を DB に記録して、両者の DM に「不在着信」「何分電話したか」を表示できるようにする。
// status: "answer" / "end"
export async function PATCH(req: Request, context: { params: Promise<{ userId: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  // 2026-12-10 連続スイープ 1341 #13 [Low]: PATCH (answer／end) にも
  // 他ルートと同じ 30回/分。end の 409 ゲートだけでは DB 往復を防げない。
  if (isRateLimited(`dm-call-update:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "通話状態の更新が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }

  // 2026-11-27 連続スイープ #10: 生 req.json() を parseJsonBody に寄せる (1MB 上限・413)。
  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const callId = String(body.callId || "");
  const action = String(body.action || "");
  const finalStatus = String(body.status || "completed");
  if (!callId || !action) return NextResponse.json({ error: "パラメータ不足" }, { status: 400 });
  // action は answer / end のみ。不正な値でも「応答済み」プッシュが
  // 両者に飛ばないよう、DB 更新もプッシュも行わず 400 にする。
  if (action !== "answer" && action !== "end") return NextResponse.json({ error: "actionが不正です" }, { status: 400 });
  // status も最終状態の allowlist のみ。終了済みの通話を "ringing" に
  // 書き換えて「呼び出し中…」と表示させる偽装を防ぐ。
  const ALLOWED_FINAL_STATUSES = ["completed", "cancelled", "declined", "missed", "failed"];
  if (!ALLOWED_FINAL_STATUSES.includes(finalStatus)) {
    return NextResponse.json({ error: "statusが不正です" }, { status: 400 });
  }

  // 自分宛の通話ログを「自分が受信側」として探す。発信者 (from) は callId に含まれるので
  // 反転パターンも探す。
  const meId = session.user.id;
  const otherId = params.userId;

  const record = await prisma.dMCallLog.findFirst({
    where: { id: callId, OR: [{ fromId: meId, toId: otherId }, { fromId: otherId, toId: meId }] },
  });
  if (!record) return NextResponse.json({ ok: false, notFound: true });
  // 2026-12-14 連続スイープ 1341 #21: PATCH 前にブロックを再確認
  // する。ブロック後の answer は受け付けず、end はログを閉じる
  // ためだけに通してプッシュ・未読合図は送らない。
  const blockRow = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: meId, blockedId: otherId },
        { blockerId: otherId, blockedId: meId },
      ],
    },
    select: { id: true },
  });
  if (blockRow && action === "answer") {
    return NextResponse.json({ error: "ブロック関係のため応答できません" }, { status: 403 });
  }

  let resolvedStatus = finalStatus;
  if (action === "answer") {
    // 応答できるのは着信側 (record.toId) のみ。発信者が自分の未応答の
    // 発信に answer を PATCH して不在着信を「応答済み」にできないようにする。
    if (meId !== record.toId) return NextResponse.json({ error: "応答できるのは着信側のみです" }, { status: 403 });
    // 2026-11-23 0541 #2: 呼び出し中 (ringing) の通話だけ応答できる。
    // 終了済み・missed／declined／failed／cancelled を後から「応答済み」
    // (completed) に書き換えられないようにする。
    if (record.status !== "ringing") return NextResponse.json({ error: "この通話はもう応答できません" }, { status: 409 });
    // 2026-12-13 連続スイープ 2141 #40: ringing の鮮度チェック。
    // 掃除 (90秒超・1分ごと) までの最大約150秒間、陳腐化 ringing への
    // API 直叩き answer で誰もいない completed 化ができ、未終了
    // completed が次回発信を最大24時間塞いでいた。POST 側の再利用条件
    // と同じ startedAt > now-90s を要求する。
    const ringingCutoff = new Date(Date.now() - 90 * 1000);
    if (record.startedAt <= ringingCutoff) return NextResponse.json({ error: "この通話はもう応答できません" }, { status: 409 });
    // 2026-12-12 連続スイープ 2141 DM #17: 確認と更新の間に end が
    // 並走すると、終了済みログを completed へ上書きできた。ringing
    // 条件付き更新にし、0件なら 409（プッシュも送らない）。
    const answered = await prisma.dMCallLog.updateMany({
      where: { id: record.id, status: "ringing", startedAt: { gt: ringingCutoff } },
      data: { answeredAt: new Date(), status: "completed" },
    });
    if (answered.count === 0) return NextResponse.json({ error: "この通話はもう応答できません" }, { status: 409 });
  } else if (action === "end") {
    // 2026-11-23 0541 #2: 終了済み (endedAt あり) や missed／declined／
    // failed／cancelled を後から書き換えられないようにする。end を受け付
    // けるのは ringing か、未終了の completed (通話中) のみ。両者がほぼ
    // 同時に end を送った場合、2通目は 409 になる (1通目で endedAt が立つ)。
    // 2026-12-12 連続スイープ 2141 DM #17: 確認と更新の間に相手の
    // answer／end が並走すると無条件 update で上書きできた。読んだ時点の
    // status／answeredAt／endedAt を条件にした updateMany (CAS) にする。
    // answer が先に勝った場合は読み直して通話中として終了し直し
    // （未応答扱いの missed で上書きしない）、end が先に勝った場合は
    // 読み直しても終了済みなので 409 にする。
    let current = record;
    let ended = false;
    for (let attempt = 0; attempt < 2 && !ended; attempt++) {
      const endable = current.status === "ringing" || (current.status === "completed" && !current.endedAt);
      if (!endable) return NextResponse.json({ error: "この通話は既に終了しています" }, { status: 409 });
      // 2026-12-13 連続スイープ 0541 #30: 最終ステータスはクライアント
      // 申告をそのまま信じず、応答有無と終了した側からサーバーで決める。
      // 従来は当事者が declined / missed / failed / completed を自由に
      // 偽装できた (通話後に「拒否」へ、未応答を「完了」へ等)。
      // - 応答済み: 常に completed
      // - 未応答で着信側が declined: declined (拒否は着信側だけが宣言できる)
      // - 未応答で発信側が failed: failed (マイク拒否等の開始失敗)
      // - それ以外の未応答終了: missed (不在着信。2026-11-22 1341 #4 の
      //   completed / cancelled → missed 変換を含む)
      if (current.answeredAt) {
        // 2026-12-15 連続スイープ 0541 #16: 応答直後 (90秒以内) に
        // マイク取得失敗等で failed 終了した場合は completed にしない
        // (接続できていないのに「通話完了」履歴になっていた)。
        // それ以外の応答済み終了は従来どおり completed。
        const answeredAgeMs = Date.now() - new Date(current.answeredAt).getTime();
        resolvedStatus =
          finalStatus === "failed" && answeredAgeMs >= 0 && answeredAgeMs < 90 * 1000
            ? "failed"
            : "completed";
      } else if (meId === current.toId && finalStatus === "declined") {
        resolvedStatus = "declined";
      } else if (meId === current.fromId && finalStatus === "failed") {
        resolvedStatus = "failed";
      } else {
        resolvedStatus = "missed";
      }
      // durationSec はクライアント申告を信用しない。サーバー側で answeredAt
      // からの実測値を算出し、24時間でクランプする。未応答 (不在着信) は
      // 通話時間 0 のまま。既に記録済みの値は上書きしない (遅れて届いた
      // もう一方の end PATCH で通話時間が伸びないように)。
      const endedAt = new Date();
      const updateData: { status: string; endedAt: Date; durationSec?: number } = {
        status: resolvedStatus,
        endedAt,
      };
      if (current.answeredAt && !current.durationSec) {
        const serverDurationSec = Math.min(
          86_400,
          Math.max(0, Math.floor((endedAt.getTime() - current.answeredAt.getTime()) / 1000))
        );
        if (serverDurationSec > 0) updateData.durationSec = serverDurationSec;
      }
      const updated = await prisma.dMCallLog.updateMany({
        where: { id: current.id, status: current.status, answeredAt: current.answeredAt, endedAt: current.endedAt },
        data: updateData,
      });
      if (updated.count > 0) {
        ended = true;
        break;
      }
      const fresh = await prisma.dMCallLog.findFirst({
        where: { id: callId, OR: [{ fromId: meId, toId: otherId }, { fromId: otherId, toId: meId }] },
      });
      if (!fresh) return NextResponse.json({ error: "この通話は既に終了しています" }, { status: 409 });
      current = fresh;
    }
    if (!ended) return NextResponse.json({ error: "この通話は既に終了しています" }, { status: 409 });
  }
  // 応答/終了のたびに両者へ即時プッシュ。「不在着信」がすぐDMに反映されない問題の対策。
  // 不在着信は着信側に通知トースト+赤バッジを出すため、発信者名と最終状態も一緒に送る。
  if (blockRow) return NextResponse.json({ ok: true });
  const caller = await prisma.user.findUnique({ where: { id: record.fromId }, select: { displayName: true } });
  pushDmCallUpdate({
    fromId: record.fromId,
    toId: record.toId,
    callId: record.id,
    phase: action === "end" ? "end" : "answer",
    status: action === "end" ? resolvedStatus : "completed",
    video: record.video,
    fromName: caller?.displayName ?? null,
  });
  // 着信側の未読バッジ(不在着信の件数)を更新させる
  pushUnreadChanged([record.toId], { kind: "dm", partnerId: record.fromId });
  return NextResponse.json({ ok: true });
}
