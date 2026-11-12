// 投稿へのアクセス判定（P0: B1/B2/B3 の可視性漏えい対策）。
// フィードは buildVisibilityWhere / canViewPost を使っているが、
// 投稿詳細・いいね/リポスト/リアクション等の単発 API は鍵アカウントしか
// 見ていなかったため、ここに単発判定を集約する。
// 判定は「鍵アカウント + visibility + ブロック/ミュート」の AND。
//
// ブロックは双方向（どちらかがブロックしていれば不可）、
// ミュートは「自分がミュートした相手」のみ対象（フィードの除外条件と同じ）。
// なお通知の preview は投稿者にしか送らないため、書き込み前のこの
// ゲートを通った interaction については preview を付けたままでよい。
// （ゲートを通れない相手には interaction 自体が作られず通知も飛ばない）
import { prisma } from "./prisma";
import { canViewPost, getCloseFriendOwnerIds, getFollowingIds } from "./visibility";

export type PostAccessTarget = {
  authorId: string;
  visibility: string | null | undefined;
  authorPrivate?: boolean | null;
};

// 自分が「見たくない/見せたくない」相手の authorId 集合。
// フィードの除外条件と同じ: 自分がミュートした相手 + 双方向のブロック。
export async function getExcludedAuthorIds(meId?: string): Promise<Set<string>> {
  if (!meId) return new Set<string>();
  const [mutes, blocks, blockedBy] = await Promise.all([
    prisma.mute.findMany({ where: { muterId: meId }, select: { mutedId: true } }),
    prisma.block.findMany({ where: { blockerId: meId }, select: { blockedId: true } }),
    prisma.block.findMany({ where: { blockedId: meId }, select: { blockerId: true } }),
  ]);
  return new Set<string>([
    ...mutes.map((m) => m.mutedId),
    ...blocks.map((b) => b.blockedId),
    ...blockedBy.map((b) => b.blockerId),
  ]);
}

// いいね/リポスト/ブックマーク/リアクション等の「書き込み前」ゲート。
// 投稿が存在することの確認は呼び出し側で行い、ここでは閲覧可否だけを判定する。
// （解除系の操作は自分の既存データを消すだけなので、呼び出し側で
// ゲートを外してよい。消す操作自体は情報を漏らさない）
export async function canInteractWithPost({
  meId,
  isAdmin,
  authorId,
  visibility,
  authorPrivate,
}: {
  meId?: string;
  isAdmin?: boolean;
} & PostAccessTarget): Promise<boolean> {
  if (isAdmin) return true;
  if (meId && meId === authorId) return true;
  // 鍵アカウント: フォロワーのみ
  if (authorPrivate) {
    if (!meId) return false;
    const follow = await prisma.follow.findUnique({
      where: { followerId_followingId: { followerId: meId, followingId: authorId } },
      select: { id: true },
    });
    if (!follow) return false;
  }
  // visibility: followers / close / self
  const [followingIds, closeFriendOwnerIds] = await Promise.all([
    getFollowingIds(meId),
    getCloseFriendOwnerIds(meId),
  ]);
  if (
    !canViewPost({
      meId,
      isAdmin,
      authorId,
      visibility,
      followingIds,
      closeFriendOwnerIds,
    })
  ) {
    return false;
  }
  // ブロック/ミュート
  if (meId) {
    const excluded = await getExcludedAuthorIds(meId);
    if (excluded.has(authorId)) return false;
  }
  return true;
}
