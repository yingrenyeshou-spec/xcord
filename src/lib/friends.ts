import { prisma } from "./prisma";

// 2 ユーザーの ID を正規化して <idA,idB> に揃える(フレンド関係を1行に正規化するため)
export function pairIds(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a];
}

// 2 ユーザーがフレンドかどうか(Friendship 1 行で確認)
export async function areFriends(a: string, b: string): Promise<boolean> {
  if (a === b) return false;
  const [userAId, userBId] = pairIds(a, b);
  const f = await prisma.friendship.findUnique({
    where: { userAId_userBId: { userAId, userBId } },
    select: { id: true, source: true },
  });
  if (f) {
    // 2026-11-24 0541 #1 (バックストップ): 自動成立の Friendship 行は
    // 相互フォローが前提。フォロー解除時に行を消すのが本筋だが、この修正
    // より前に陳腐化した行 (フォロー解除済みなのに残っている) が DB に
    // あると、ここだけで true になって通話が通ってしまう。相互フォローが
    // 切れていたら行を消して false を返す。手動のフレンド申請で成立した
    // 行 (source=manual) はフォローと独立のためそのまま true。
    if (f.source === "auto-mutual-follow") {
      const [fwd, rev] = await Promise.all([
        prisma.follow.findUnique({ where: { followerId_followingId: { followerId: a, followingId: b } }, select: { followerId: true } }),
        prisma.follow.findUnique({ where: { followerId_followingId: { followerId: b, followingId: a } }, select: { followerId: true } }),
      ]);
      if (!fwd || !rev) {
        await prisma.friendship.delete({ where: { id: f.id } }).catch(() => {});
        return false;
      }
    }
    return true;
  }
  const auto = await ensureMutualFollowFriendship(a, b);
  return !!auto;
}

// 相互フォロー(Follow が両方あるか)を判定して Friendship を自動作成
// 既に Friendship がある場合は何もしない
export async function ensureMutualFollowFriendship(userId: string, otherId: string) {
  if (userId === otherId) return null;
  const [a, b] = pairIds(userId, otherId);
  const existing = await prisma.friendship.findUnique({
    where: { userAId_userBId: { userAId: a, userBId: b } },
  });
  const [fwd, rev] = await Promise.all([
    prisma.follow.findUnique({ where: { followerId_followingId: { followerId: userId, followingId: otherId } } }),
    prisma.follow.findUnique({ where: { followerId_followingId: { followerId: otherId, followingId: userId } } }),
  ]);
  if (!fwd || !rev) return existing || null;
  const friendship = existing || await prisma.friendship.create({
    data: { userAId: a, userBId: b, source: "auto-mutual-follow" },
  });
  // 相互フォローなら Friendship の有無に関係なく、残っているフォロー申請
  // (FollowRequest) を「承認済み」に同期する。フォロー申請は requesterId /
  // targetId を使う。フレンド申請 (FriendRequest, senderId / receiverId) は
  // 受信者の手動承認が必須の別機能のため、ここで承認済みにしてはいけない
  // (旧コードは誤って FriendRequest を承認済みにしていた)。
  await prisma.followRequest.updateMany({
    where: {
      OR: [
        { requesterId: userId, targetId: otherId },
        { requesterId: otherId, targetId: userId },
      ],
      status: "pending",
    },
    data: { status: "accepted", resolvedAt: new Date() },
  });
  return friendship;
}

// 既存データのうち「相互フォローなのにまだ Friendship が無い相手」をまとめて自動フレンド化する。
// アプリ起動時/画面表示時に呼んでおくことで、過去に成立していた相互フォローも自動で同期される。
export async function syncMutualFollowFriendships(userId: string) {
  const follows = await prisma.follow.findMany({
    where: { followerId: userId },
    select: { followingId: true },
  });
  if (follows.length === 0) return 0;

  const mutualTargets = await prisma.follow.findMany({
    where: {
      followerId: { in: follows.map((f) => f.followingId) },
      followingId: userId,
    },
    select: { followerId: true },
  });

  let created = 0;
  for (const target of mutualTargets) {
    const friendship = await ensureMutualFollowFriendship(userId, target.followerId);
    if (friendship) created += 1;
  }
  return created;
}

// Friendship を削除。自動成立(auto-mutual-follow)かつ相互フォロー継続中は F5 で再生成されるのを防ぐため拒否する。
// マニュアル申請(source=manual)から成立したフレンド関係のみ、申請した側が削除可能。
export async function removeFriendshipIfAllowed(userId: string, otherId: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  const [a, b] = pairIds(userId, otherId);
  const f = await prisma.friendship.findUnique({ where: { userAId_userBId: { userAId: a, userBId: b } } });
  if (!f) return { ok: false, reason: "フレンドではありません" };
  if (f.source === "auto-mutual-follow") {
    // 相互フォロー継続中はフレンド解除不可。フォローを外してから再度お試しください。
    const stillMutual =
      !!(await prisma.follow.findUnique({ where: { followerId_followingId: { followerId: userId, followingId: otherId } } })) &&
      !!(await prisma.follow.findUnique({ where: { followerId_followingId: { followerId: otherId, followingId: userId } } }));
    if (stillMutual) {
      return { ok: false, reason: "相互フォロー中はフレンドを解除できません。先にフォローを外してください。" };
    }
  }
  await prisma.friendship.delete({ where: { id: f.id } });
  return { ok: true };
}
