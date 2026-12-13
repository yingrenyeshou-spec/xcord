import { prisma } from "./prisma";

// 2 ユーザーの ID を正規化して <idA,idB> に揃える(フレンド関係を1行に正規化するため)
export function pairIds(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a];
}

// 2026-11-29 連続スイープ 2341 #1: 読み取り専用の相互フォロー判定。
// Friendship 行の有無と相互フォローを読むだけで、行の作成・削除・
// フォロー申請の承認は一切しない。プロフィール GET 等の読み取り経路は
// こちらを使う（areFriends もこちらに委譲し、GET から書き込みが
// 走らないようにする）。
export async function isMutualFollow(a: string, b: string): Promise<boolean> {
  if (a === b) return false;
  // 2026-12-06 連続スイープ 0741 #1: ブロック中はフレンドではない。
  // ブロック時は Friendship 行も消されるが、競合で残った行や承認経路の
  // 抜けで残った手動フレンド行があっても、ブロック中は true を返さない
  // （二重の防壁。呼び出し側: プロフィールの isFriend 表示・通話ゲート・
  // フレンド確認はいずれもブロック中に false であることが正しい）。
  const blocked = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: a, blockedId: b },
        { blockerId: b, blockedId: a },
      ],
    },
    select: { id: true },
  });
  if (blocked) return false;
  const [userAId, userBId] = pairIds(a, b);
  const f = await prisma.friendship.findUnique({
    where: { userAId_userBId: { userAId, userBId } },
    select: { id: true, source: true },
  });
  // 手動フレンドはフォローと独立のため行があれば true。
  if (f && f.source === "manual") return true;
  const [fwd, rev] = await Promise.all([
    prisma.follow.findUnique({ where: { followerId_followingId: { followerId: a, followingId: b } }, select: { followerId: true } }),
    prisma.follow.findUnique({ where: { followerId_followingId: { followerId: b, followingId: a } }, select: { followerId: true } }),
  ]);
  // 自動成立行は相互フォローが切れていれば stale として false
  // （行の削除は書き込み経路に任せ、ここでは消さない）。
  // 行が無い場合も、相互フォローそのものがフレンド成立の条件。
  return !!fwd && !!rev;
}

// 2 ユーザーがフレンドかどうか(Friendship 1 行で確認)
// 2026-11-29 連続スイープ 2341 #1: 読み取り専用にした。従来は行が無い
// ときに ensureMutualFollowFriendship を呼んで Friendship 行を作り、
// 両方向の pending フォロー申請まで accepted にしていたため、
// プロフィール GET だけでフレンド成立・申請承認が起きていた。
// 行の作成・申請の承認はフォロー／解除アクション
// （ensureMutualFollowFriendship の呼び出し元）だけが行う。
export async function areFriends(a: string, b: string): Promise<boolean> {
  return isMutualFollow(a, b);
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
  // 2026-12-13 連続スイープ 1541 #37: 相互フォローが同時に成立すると
  // 両方向の呼び出しが既存なしと判定して create が P2002 になり、
  // フォロー自体は成立したのに 500 になっていた。upsert にして
  // 並走時は既存行をそのまま返す (冪等)。
  const friendship =
    existing ||
    (await prisma.friendship.upsert({
      where: { userAId_userBId: { userAId: a, userBId: b } },
      create: { userAId: a, userBId: b, source: "auto-mutual-follow" },
      update: {},
    }));
  // 相互フォローなら Friendship の有無に関係なく、残っているフォロー申請
  // (FollowRequest) を「承認済み」に同期する。フォロー申請は requesterId /
  // targetId を使う。フレンド申請 (FriendRequest, senderId / receiverId) は
  // 受信者の手動承認が必須の別機能のため、ここで承認済みにしてはいけない
  // (旧コードは誤って FriendRequest を承認済みにしていた)。
  // 2026-12-12 連続スイープ 2341 #1: 同ペアの解決済み行が残っていると
  // pending→accepted の更新が @@unique([requesterId,targetId,status])
  // 違反 (P2002) になるため、pending 以外を先に消す。
  await prisma.followRequest.deleteMany({
    where: {
      OR: [
        { requesterId: userId, targetId: otherId },
        { requesterId: otherId, targetId: userId },
      ],
      status: { not: "pending" },
    },
  });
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
  if (mutualTargets.length === 0) return 0;
  const mutualIds = mutualTargets.map((t) => t.followerId);

  // 2026-12-13 連続スイープ 0741 #11: 差分だけ処理する。従来は GET の
  // たびに相互フォロー全件へ ensureMutualFollowFriendship を逐次実行し
  // (1件あたり Friendship 照会＋Follow 2照会＋FollowRequest 削除/更新)、
  // フレンドが多いほど一覧取得が重くなっていた。既に Friendship が
  // ある相手は、pending フォロー申請の同期が残っている場合だけ対象に
  // する。それ以外は読み取り2クエリで終わる。
  const [existingFriendships, pendingFollowRequests] = await Promise.all([
    prisma.friendship.findMany({
      where: { OR: [{ userAId: userId }, { userBId: userId }] },
      select: { userAId: true, userBId: true },
    }),
    prisma.followRequest.findMany({
      where: {
        status: "pending",
        OR: [
          { requesterId: userId, targetId: { in: mutualIds } },
          { requesterId: { in: mutualIds }, targetId: userId },
        ],
      },
      select: { requesterId: true, targetId: true },
    }),
  ]);
  const existingIds = new Set(
    existingFriendships.map((f) => (f.userAId === userId ? f.userBId : f.userAId))
  );
  const pendingIds = new Set(
    pendingFollowRequests.map((r) => (r.requesterId === userId ? r.targetId : r.requesterId))
  );
  const targets = mutualIds.filter((id) => !existingIds.has(id) || pendingIds.has(id));

  let created = 0;
  for (const targetId of targets) {
    const friendship = await ensureMutualFollowFriendship(userId, targetId);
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
  // 2026-12-12 連続スイープ 2341 #8: フレンド解除時は両方向の DM申請
  // accepted も消す。残すとフォロー関係が無くても DM が解錠されたまま
  // になり、フレンド解除の意味が半減する (ブロック時と同じ掃除)。
  // ただし相手をフォローしている方向はフォロー基準で DM 可のため、
  // 消しても通常の DM 可否は変わらない。
  await prisma.dMRequest.deleteMany({
    where: {
      status: "accepted",
      OR: [
        { fromUserId: userId, toUserId: otherId },
        { fromUserId: otherId, toUserId: userId },
      ],
    },
  }).catch(() => {});
  return { ok: true };
}
