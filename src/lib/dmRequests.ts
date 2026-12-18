import { prisma } from "./prisma";
import { isRateLimited } from "./rateLimit";

// DM のメッセージ申請（フォロー外からの DM は承認制）。
// 受信者が送信者をフォローしている、または申請が承認済みなら申請は不要。
export async function dmRequestNeeded(fromUserId: string, toUserId: string, client: any = prisma): Promise<boolean> {
  const [follows, req] = await Promise.all([
    client.follow.findUnique({ where: { followerId_followingId: { followerId: toUserId, followingId: fromUserId } } }),
    client.dMRequest.findUnique({ where: { fromUserId_toUserId: { fromUserId, toUserId } } }),
  ]);
  // 2026-12-13 1341 #3: 取り消し済みの送信は、受信者が送信者を
  // フォロー中でも申請扱いにする。クールダウン中はライブ配信を止め、
  // クールダウン明けは ensureDMRequest が pending へ遷移させる
  // (フォロー例外で ensure を素通りすると、行が cancelled のまま
  // 履歴・一覧だけ 403／非表示で新着だけ届く不整合になる)。
  // 逆方向が承認済みの成立済み会話だけは例外にする。
  if (req?.status === "cancelled") {
    const reverse = await client.dMRequest.findUnique({
      where: { fromUserId_toUserId: { fromUserId: toUserId, toUserId: fromUserId } },
      select: { status: true },
    });
    if (reverse?.status !== "accepted") return true;
  }
  return !follows && req?.status !== "accepted";
}

// DM 送信時に呼ぶ。申請が必要なら pending の申請を作る（却下済みなら
// 24hクールダウン明けに再申請になる。期間内は declined のまま残す）。
// 逆方向の申請が既に承認済みの場合は、その会話は両者で成立しているため、
// 逆方向を pending では作らず accepted として記録する。
// これがないと、承認した側 (B) の返信が相手 (A) に「承認前の申請」扱いされ、
// A は返信を読む前に B からの申請を承認しなければならなくなる
// （GET の pending 判定で 403 になり、ライブ配信も dmRequestNeeded で止まる）。
// なお「逆申請を作らない」だけでは直らない：GET は pending 行の有無で判定するため
// 403 は消えるが、pushDmMessage 側の dmRequestNeeded は逆方向 accepted を見ない
// ためライブ配信が止まったままになる。accepted 行を作ることで両方が通る。
// 2026-12-06 日次スイープ #2: DM申請の却下後クールダウン（友達申請の
// 却下後24hと同じ）。却下された送信者がメッセージを送っても、この期間内は
// pending へ復活しない。却下した本人（= 却下行の toUserId）が逆方向から
// 送る場合は別行のため、ここには来ずクールダウンの対象外になる。
// 2026-12-16 日次 #7: 編集・リアクション保存前の申請制ゲート。
// 相手が自分をフォロー中 / どちら向きか承認済み / 自分→相手の申請が
// pending (承認まで相手に見えない) のときだけ許可する。フォロー中時代の
// 旧メッセージを、フォロー解除後に編集して新規本文を読ませる迂回を塞ぐ。
export async function dmInteractionAllowed(actorId: string, partnerId: string): Promise<boolean> {
  const [partnerFollowsActor, request] = await Promise.all([
    prisma.follow.findUnique({
      where: { followerId_followingId: { followerId: partnerId, followingId: actorId } },
      select: { followerId: true },
    }),
    prisma.dMRequest.findFirst({
      where: {
        OR: [
          { fromUserId: actorId, toUserId: partnerId, status: { in: ["accepted", "pending"] } },
          { fromUserId: partnerId, toUserId: actorId, status: "accepted" },
        ],
      },
      select: { id: true },
    }),
  ]);
  return !!partnerFollowsActor || !!request;
}

export const DM_DECLINE_COOLDOWN_MS = 24 * 60 * 60 * 1000;

// 2026-12-14 連続スイープ 2141 #19: client に Tx を渡せるようにする。
// 送信・転送は block-pair ロックを取った Tx 内でブロック再確認→
// ensure→メッセージ作成を直列化する (ロック外 ensure だとブロック
// 掃除の後に pending 行が後生えし、解除で古い申請が復活した)。
// deferNotify: Tx 内では新規 pending 通知をコミット後へ遅らせる
// (ロールバックした申請の通知を送らない)。登録された関数は
// 呼び出し側が Tx 成功後に実行する。
export async function ensureDMRequest(
  fromUserId: string,
  toUserId: string,
  opts?: { client?: any; deferNotify?: (fn: () => Promise<void>) => void }
) {
  const client = opts?.client ?? prisma;
  if (!(await dmRequestNeeded(fromUserId, toUserId, client))) return null;
  const where = { fromUserId_toUserId: { fromUserId, toUserId } };
  const [existing, reverse] = await Promise.all([
    client.dMRequest.findUnique({ where }),
    client.dMRequest.findUnique({
      where: { fromUserId_toUserId: { fromUserId: toUserId, toUserId: fromUserId } },
      select: { status: true },
    }),
  ]);
  // 2026-12-12 連続スイープ 2141 DM #2: 状態確認後の無条件 upsert をやめる。
  // 確認と書き込みの間に承認／却下が並走すると、accepted を pending へ
  // 戻したり、却下直後の行をクールダウン無視で pending へ復活させたり
  // できた。更新は読んだ時点の状態を条件にした updateMany (CAS) にし、
  // 0件なら現在状態を読み直してそのまま返す（上書きしない）。
  // 呼び出し側 (DM送信・転送) は戻り値を使わないが、競合時も
  // 承認済み／却下済みの現在状態を返す。
  const reread = () => client.dMRequest.findUnique({ where });
  // 読んだ時点の行を target へ遷移させる。declined / cancelled から
  // 遷移させる場合は declinedAt も条件に入れ、再却下・再取消 (新しい
  // declinedAt) を上書きしない。
  // 2026-12-13 1341 #3: hiddenBeforeAt は遷移後も消さない。旧行
  // (hiddenBeforeAt 無し) は却下・取消時刻を境界として補う。
  const transition = async (row: NonNullable<typeof existing>, target: string) => {
    const updated = await client.dMRequest.updateMany({
      where: {
        id: row.id,
        status: row.status,
        ...(row.status === "declined" || row.status === "cancelled" ? { declinedAt: row.declinedAt } : {}),
      },
      data: {
        status: target,
        declinedAt: null,
        ...((row.status === "declined" || row.status === "cancelled") && !row.hiddenBeforeAt
          ? { hiddenBeforeAt: row.declinedAt ?? row.createdAt }
          : {}),
      },
    });
    return { row: await reread(), changed: updated.count > 0 };
  };
  const create = async (status: string) => {
    // 2026-12-14 連続スイープ 2141 #19: createMany + skipDuplicates。
    // Tx 内で一意制約違反 (P2002) を catch しても Postgres の Tx は
    // abort 状態になり後続クエリが全て失敗するため、違反自体を
    // 起こさない形にする。同時送信で先に作られた場合は件数 0 で
    // 現在状態を尊重する (従来の P2002 catch と同じ意味)。
    const res = await client.dMRequest.createMany({
      data: [{ fromUserId, toUserId, status }],
      skipDuplicates: true,
    });
    return { row: await reread(), created: res.count > 0 };
  };
  // 2026-12-07 連続スイープ 2341 #1: 新規 pending 作成時に受信者へ
  // dm_request を送る（friend_request と同じ silent-internal 扱い。
  // DB 行なし・本文なし）。承認前の本文が漏れない。既存 pending の
  // 再送では送らない。realtimeNotify はこちらを import しているため
  // 静的 import すると循環になる。動的 import で遅らせる。
  const sendNewPending = async () => {
    try {
      const { pushNotification } = await import("./realtimeNotify");
      await pushNotification({ recipientId: toUserId, type: "dm_request", actorId: fromUserId, entityId: fromUserId });
    } catch (err) {
      console.error("[ensureDMRequest] dm_request push failed", err);
    }
  };
  const notifyNewPending = async () => {
    if (opts?.deferNotify) {
      opts.deferNotify(sendNewPending);
      return;
    }
    await sendNewPending();
  };

  if (reverse?.status === "accepted") {
    if (!existing) {
      const { row, created } = await create("accepted");
      // 競合で pending が先に作られた場合だけ accepted へ寄せる。
      // declined は却下直後として尊重し上書きしない。
      if (created || !row || row.status !== "pending") return row;
      return (await transition(row, "accepted")).row;
    }
    if (existing.status === "accepted") return existing;
    return (await transition(existing, "accepted")).row;
  }
  // 確認後に承認された行を pending へ戻さない。
  if (existing?.status === "accepted") return existing;
  // 却下済み・取消済み行: 却下／取消から24h以内は pending へ復活
  // させない（行はそのまま残し、ライブ配信も dmRequestNeeded が止める）。
  // declinedAt が無い旧行は作成時刻を却下時刻とみなす（作成から24h超なら
  // 復活を許す。却下は作成より後なので、作成から24h以内なら確実に期間内）。
  // 2026-12-13 1341 #3: クールダウン中の送信のたびに hiddenBeforeAt を
  // 今へ進める。進めないと、クールダウン中に送った分が再申請・承認後に
  // 相手へまとめて見えてしまう (今回の送信分も境界の内側に入る)。
  // 2026-12-16 連続スイープ 0541 #19: 新規 pending 化 (新規作成・
  // クールダウン明け再申請) はユーザー単位 10回/時まで。相手を変えた
  // 申請スパム (理論上3600件/時) を止める。既存 pending への再送・
  // 承認済み会話は対象外。
  const assertNewPendingAllowed = () => {
    if (isRateLimited(`dm-request-new:${fromUserId}`, 10, 60 * 60_000)) {
      throw new Error("DM_REQUEST_RATE_LIMITED");
    }
  };
  if (existing?.status === "declined" || existing?.status === "cancelled") {
    const declinedAt = existing.declinedAt ?? existing.createdAt;
    if (Date.now() - declinedAt.getTime() < DM_DECLINE_COOLDOWN_MS) {
      await client.dMRequest.updateMany({
        where: { id: existing.id, status: existing.status, declinedAt: existing.declinedAt },
        data: { hiddenBeforeAt: new Date() },
      });
      return reread();
    }
    assertNewPendingAllowed();
    const { row, changed } = await transition(existing, "pending");
    if (changed) await notifyNewPending();
    return row;
  }
  // 既存 pending は書き換え不要（無条件 upsert だと並走した承認／却下を
  // 上書きした）。現在状態を読み直して返す。再送で通知もしない。
  if (existing) return reread();
  assertNewPendingAllowed();
  const { row, created } = await create("pending");
  if (created) await notifyNewPending();
  return row;
}

// 2026-12-15 連続スイープ 0541 DM #1: クールダウン中の送信は
// ensureDMRequest が送信前に hiddenBeforeAt=now へ進めるが、メッセージ
// 作成はその後なので作成時刻が境界より後になり、再承認後に本文が
// 境界外へ漏れた。呼び出し側は同一 Tx 内で作成後にこの関数を呼び、
// 境界を作成時刻まで進める (境界判定は <= のため作成分も隠れる)。
// declined / cancelled (クールダウン中) の行以外では何もしない。
export async function advanceCooldownHiddenBefore(
  client: any,
  requestRow: { id: string; status: string } | null | undefined,
  createdAt: Date
): Promise<void> {
  if (!requestRow) return;
  if (requestRow.status !== "declined" && requestRow.status !== "cancelled") return;
  await client.dMRequest.updateMany({
    where: { id: requestRow.id, status: requestRow.status },
    data: { hiddenBeforeAt: createdAt },
  });
}

// 2026-12-14 連続スイープ 2141 #16: 相手→自分方向の承認前 (pending)
// 申請があり、自分が相手をフォローしていないか。履歴 GET・既読・
// リアクションと同じ判定で、返信引用・転送のゲートに使う
// (フォロー中は申請不要のため pending 行が残っていても止めない)。
// client は prisma / tx のどちらでも可 (送信 Tx 内の再確認用)。
export async function hasIncomingPendingDmRequest(me: string, other: string, client: any = prisma): Promise<boolean> {
  const [incomingPending, followsSender] = await Promise.all([
    client.dMRequest.findFirst({
      where: { fromUserId: other, toUserId: me, status: "pending" },
      select: { id: true },
    }),
    client.follow.findUnique({
      where: { followerId_followingId: { followerId: me, followingId: other } },
      select: { followerId: true },
    }),
  ]);
  return !!incomingPending && !followsSender;
}

// 自分宛ての pending 申請を送ってきたユーザー ID 一覧（DM 一覧・未読バッジから隠すため）。
export async function pendingRequestSenderIds(toUserId: string): Promise<string[]> {
  const reqs = await prisma.dMRequest.findMany({ where: { toUserId, status: "pending" }, select: { fromUserId: true } });
  return reqs.map((r) => r.fromUserId);
}

// 2026-12-06 日次スイープ #2: 却下済みで隠すべき会話の相手 ID 一覧
// （DM 一覧・未読バッジ・履歴 GET から隠すため）。
// 却下行がどちら向きかにあっても、どちら向きかに pending / accepted が
// あれば隠さない（再申請・承認済み・却下した側からの再開を優先する）。
// 友達承認 (#16) は両方向 accepted を立てるため、承認後はここから外れる。
// 2026-12-13 1341 #3: 取り消し (cancelled) は方向で分ける。受信者
// (toUser) からは隠すが、取り消した送信者本人は自分の送信分を読める。
async function hiddenPartnerSets(userId: string): Promise<{ declined: Set<string>; cancelledIncoming: Set<string> }> {
  const reqs = await prisma.dMRequest.findMany({
    where: { OR: [{ fromUserId: userId }, { toUserId: userId }] },
    select: { fromUserId: true, toUserId: true, status: true },
  });
  const open = new Set<string>();
  const declined = new Set<string>();
  const cancelledIncoming = new Set<string>();
  for (const r of reqs) {
    const partner = r.fromUserId === userId ? r.toUserId : r.fromUserId;
    if (r.status === "accepted" || r.status === "pending") open.add(partner);
    else if (r.status === "declined") declined.add(partner);
    else if (r.status === "cancelled" && r.toUserId === userId) cancelledIncoming.add(partner);
  }
  for (const id of open) {
    declined.delete(id);
    cancelledIncoming.delete(id);
  }
  return { declined, cancelledIncoming };
}

/**
 * DM一覧用: 却下・取消で隠す相手の集合を1回のDB読取から返す。
 * 既存の declinedHiddenPartnerIds / cancelledHiddenPartnerIds と同じ判定を共有し、
 * 一覧APIで同一の DMRequest を2回読む重複を避ける。
 */
export async function hiddenDmPartnerIdSets(userId: string): Promise<{
  declinedHidden: string[];
  cancelledHidden: string[];
}> {
  const { declined, cancelledIncoming } = await hiddenPartnerSets(userId);
  return {
    declinedHidden: [...new Set([...declined, ...cancelledIncoming])],
    cancelledHidden: [...cancelledIncoming],
  };
}

export async function declinedHiddenPartnerIds(userId: string): Promise<string[]> {
  const { declined, cancelledIncoming } = await hiddenPartnerSets(userId);
  return [...new Set([...declined, ...cancelledIncoming])];
}

// 2026-12-13 1341 #3: 取り消された側 (受信者) として隠すべき相手。
// 却下と違い、受信者が送信者をフォロー中でも隠す判定に使う
// (フォロー例外で取消済み会話が一覧・履歴へ戻らないようにする)。
export async function cancelledHiddenPartnerIds(userId: string): Promise<string[]> {
  const { cancelledIncoming } = await hiddenPartnerSets(userId);
  return [...cancelledIncoming];
}

// 2026-12-13 1341 #3: senderId → recipientId 方向の hiddenBeforeAt。
// この時刻以前に senderId が送った分は recipientId へ出さない。
export async function dmHiddenBeforeAt(senderId: string, recipientId: string): Promise<Date | null> {
  const row = await prisma.dMRequest.findUnique({
    where: { fromUserId_toUserId: { fromUserId: senderId, toUserId: recipientId } },
    select: { hiddenBeforeAt: true },
  });
  return row?.hiddenBeforeAt ?? null;
}

// 2026-12-13 1341 #3: 自分宛て方向の hiddenBeforeAt を相手ごとに返す
// (DM一覧のプレビュー・未読数から取消前／却下前の分を除くため)。
export async function incomingDmHiddenBefore(userId: string): Promise<Map<string, Date>> {
  const rows = await prisma.dMRequest.findMany({
    where: { toUserId: userId, hiddenBeforeAt: { not: null } },
    select: { fromUserId: true, hiddenBeforeAt: true },
  });
  const map = new Map<string, Date>();
  for (const r of rows) if (r.hiddenBeforeAt) map.set(r.fromUserId, r.hiddenBeforeAt);
  return map;
}
