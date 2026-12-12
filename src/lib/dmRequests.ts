import { prisma } from "./prisma";

// DM のメッセージ申請（フォロー外からの DM は承認制）。
// 受信者が送信者をフォローしている、または申請が承認済みなら申請は不要。
export async function dmRequestNeeded(fromUserId: string, toUserId: string): Promise<boolean> {
  const [follows, req] = await Promise.all([
    prisma.follow.findUnique({ where: { followerId_followingId: { followerId: toUserId, followingId: fromUserId } } }),
    prisma.dMRequest.findUnique({ where: { fromUserId_toUserId: { fromUserId, toUserId } } }),
  ]);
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
export const DM_DECLINE_COOLDOWN_MS = 24 * 60 * 60 * 1000;

export async function ensureDMRequest(fromUserId: string, toUserId: string) {
  if (!(await dmRequestNeeded(fromUserId, toUserId))) return null;
  const where = { fromUserId_toUserId: { fromUserId, toUserId } };
  const [existing, reverse] = await Promise.all([
    prisma.dMRequest.findUnique({ where }),
    prisma.dMRequest.findUnique({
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
  const reread = () => prisma.dMRequest.findUnique({ where });
  // 読んだ時点の行を target へ遷移させる。declined から遷移させる場合は
  // declinedAt も条件に入れ、再却下 (新しい declinedAt) を上書きしない。
  const transition = async (row: NonNullable<typeof existing>, target: string) => {
    const updated = await prisma.dMRequest.updateMany({
      where: {
        id: row.id,
        status: row.status,
        ...(row.status === "declined" ? { declinedAt: row.declinedAt } : {}),
      },
      data: { status: target, declinedAt: null },
    });
    return { row: await reread(), changed: updated.count > 0 };
  };
  const create = async (status: string) => {
    try {
      return { row: await prisma.dMRequest.create({ data: { fromUserId, toUserId, status } }), created: true };
    } catch (e: any) {
      // 同時送信で先に作られた場合は現在状態を尊重する。
      if (e?.code !== "P2002") throw e;
      return { row: await reread(), created: false };
    }
  };
  // 2026-12-07 連続スイープ 2341 #1: 新規 pending 作成時に受信者へ
  // dm_request を送る（friend_request と同じ silent-internal 扱い。
  // DB 行なし・本文なし）。承認前の本文が漏れない。既存 pending の
  // 再送では送らない。realtimeNotify はこちらを import しているため
  // 静的 import すると循環になる。動的 import で遅らせる。
  const notifyNewPending = async () => {
    try {
      const { pushNotification } = await import("./realtimeNotify");
      await pushNotification({ recipientId: toUserId, type: "dm_request", actorId: fromUserId, entityId: fromUserId });
    } catch (err) {
      console.error("[ensureDMRequest] dm_request push failed", err);
    }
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
  // 却下済み行: 却下から24h以内は pending へ復活させない（行は declined
  // のまま残し、送信者へのライブ配信も dmRequestNeeded が止める）。
  // declinedAt が無い旧行は作成時刻を却下時刻とみなす（作成から24h超なら
  // 復活を許す。却下は作成より後なので、作成から24h以内なら確実に期間内）。
  if (existing?.status === "declined") {
    const declinedAt = existing.declinedAt ?? existing.createdAt;
    if (Date.now() - declinedAt.getTime() < DM_DECLINE_COOLDOWN_MS) {
      return reread();
    }
    const { row, changed } = await transition(existing, "pending");
    if (changed) await notifyNewPending();
    return row;
  }
  // 既存 pending は書き換え不要（無条件 upsert だと並走した承認／却下を
  // 上書きした）。現在状態を読み直して返す。再送で通知もしない。
  if (existing) return reread();
  const { row, created } = await create("pending");
  if (created) await notifyNewPending();
  return row;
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
export async function declinedHiddenPartnerIds(userId: string): Promise<string[]> {
  const reqs = await prisma.dMRequest.findMany({
    where: { OR: [{ fromUserId: userId }, { toUserId: userId }] },
    select: { fromUserId: true, toUserId: true, status: true },
  });
  const open = new Set<string>();
  const declined = new Set<string>();
  for (const r of reqs) {
    const partner = r.fromUserId === userId ? r.toUserId : r.fromUserId;
    if (r.status === "accepted" || r.status === "pending") open.add(partner);
    else if (r.status === "declined") declined.add(partner);
  }
  return [...declined].filter((id) => !open.has(id));
}
