import { prisma } from "./prisma";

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
}): Promise<boolean> {
  const { followerId, followingId } = params;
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
        select: { id: true, username: true, displayName: true, avatarUrl: true, isVerified: true },
      }),
      prisma.follow.count({ where: { followingId } }),
    ]);
    if (!follower) return false;

    const io = (global as any)._io;
    if (!io) return false;
    const payload = {
      id: `${stream.id}:${followerId}:${now}`,
      streamId: stream.id,
      hostId: followingId,
      follower,
      followerCount,
      createdAt: new Date(now).toISOString(),
    };
    // io.to(配列) は複数部屋に入っている同じソケットへ1回だけ届く。
    io.to([`user:${followingId}`, `live:${stream.id}`]).emit("live:follow", payload);
    return true;
  } catch (err) {
    // 通知の失敗でフォロー自体を失敗させない。
    console.error("[notifyLiveFollow] failed", err);
    return false;
  }
}
