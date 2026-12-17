import { prisma } from "./prisma";
import { shouldNotify, getNotifyExcludedRecipientIds } from "./notifyPrefs";
import { emitLiveDockFollow } from "./liveDockRealtime";

// 2026-12-15 ユーザー要望「配信中にふぉろーされたらわかるようにして」。
// フォローが新しく成立した瞬間に、フォローされた側がLIVE中なら
// 配信者本人（user:<id>）とその配信を見ている人（live:<streamId>）へ
// リアルタイムで知らせる。開始前（starting）・終了後は出さない。
// 解除→再フォローの連打で通知スパムにならないよう、同じ
// フォロワー→配信者ペアは60秒に1回まで間引く。
export const LIVE_FOLLOW_THROTTLE_MS = 60_000;

const globalForLiveFollow = global as any;
const lastNotifiedAt: Map<string, number> =
  globalForLiveFollow._liveFollowLastNotifiedAt ??
  (globalForLiveFollow._liveFollowLastNotifiedAt = new Map<string, number>());

export function shouldSendLiveFollowNotice(
  lastAt: number | undefined,
  now: number,
  throttleMs: number = LIVE_FOLLOW_THROTTLE_MS
): boolean {
  return lastAt === undefined || now - lastAt >= throttleMs;
}

export async function notifyLiveFollow(params: {
  followerId: string;
  followingId: string;
  // 鍵解除の一括承認など、複数フォローを1回に集約するときの件数。
  bulkCount?: number;
}): Promise<boolean> {
  const { followerId, followingId, bulkCount } = params;
  if (!followerId || !followingId || followerId === followingId) return false;
  try {
    const stream = await prisma.liveStream.findFirst({
      where: { creatorId: followingId, status: "live" },
      orderBy: [{ startedAt: "desc" }, { createdAt: "desc" }],
      select: { id: true, creatorId: true, status: true },
    });
    if (!stream) return false;

    const now = Date.now();
    const key = `${followerId}:${followingId}`;
    if (!shouldSendLiveFollowNotice(lastNotifiedAt.get(key), now)) return false;
    // 先に記録して、並行リクエストでも二重に飛ばないようにする。
    lastNotifiedAt.set(key, now);
    if (lastNotifiedAt.size > 5000) {
      for (const [k, at] of lastNotifiedAt) {
        if (now - at >= LIVE_FOLLOW_THROTTLE_MS) lastNotifiedAt.delete(k);
      }
    }

    const [follower, followerCount] = await Promise.all([
      prisma.user.findUnique({
        where: { id: followerId },
        select: { id: true, username: true, displayName: true, avatarUrl: true, isVerified: true, isPrivate: true },
      }),
      prisma.follow.count({ where: { followingId } }),
    ]);
    if (!follower) return false;

    const io = (global as any)._io;
    if (!io) return false;
    // 2026-12-16 連続スイープ 0741 #9: 配信者宛てはフォロー通知設定と
    // ミュート/ブロック除外を尊重する。視聴者向けは鍵アカウントの
    // 身元 (表示名・username・アバター) を放送せず匿名化する。
    const [hostWantsNotify, excluded] = await Promise.all([
      shouldNotify(followingId, "follow"),
      getNotifyExcludedRecipientIds(followerId, [followingId]),
    ]);
    const base = {
      id: `${stream.id}:${followerId}:${now}`,
      streamId: stream.id,
      hostId: followingId,
      followerCount,
      bulkCount: bulkCount && bulkCount > 1 ? bulkCount : undefined,
      createdAt: new Date(now).toISOString(),
    };
    const { isPrivate, ...publicFollower } = follower;
    if (hostWantsNotify && !excluded.has(followingId)) {
      io.to(`user:${followingId}`).emit("live:follow", { ...base, follower: publicFollower });
    }
    const viewerFollower = isPrivate
      ? { id: "private", username: "", displayName: "非公開ユーザー", avatarUrl: null, isVerified: false }
      : publicFollower;
    // 配信者本人は user: 部屋で受け取るため視聴者向けからは除く
    // (鍵アカ匿名版と実名版の二重表示を防ぐ)。
    io.to(`live:${stream.id}`).except(`user:${followingId}`).emit("live:follow", {
      ...base,
      follower: viewerFollower,
    });
    // OBSドックは配信者本人の画面なので実名で出す。ID/時刻はドックREST
    // (follow:<行ID>) と揃え、再同期時の二重表示を防ぐ。
    const followRow = await prisma.follow.findUnique({
      where: { followerId_followingId: { followerId, followingId } },
      select: { id: true, createdAt: true },
    }).catch(() => null);
    emitLiveDockFollow(stream.id, {
      ...base,
      ...(followRow
        ? { id: `follow:${followRow.id}`, createdAt: followRow.createdAt.toISOString() }
        : {}),
      follower: publicFollower,
    });
    return true;
  } catch (err) {
    // 通知の失敗でフォロー自体を失敗させない。
    console.error("[notifyLiveFollow] failed", err);
    return false;
  }
}
