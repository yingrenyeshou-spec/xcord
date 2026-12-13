import { prisma } from "./prisma";

// 2026-12-13 連続スイープ 0741 #28: 公開リストの所有者可視性を共通化する。
// プロフィール経由 (users/[username]/lists) は鍵アカウント所有者を
// フォロワー以外に 404 にしていたのに、発見 (lists/public)・詳細・
// タイムライン・ピンは isPublic とブロックだけを見ており、鍵アカウント
// 所有者の公開リスト名・説明・メンバー構成が非フォロワーにも漏れていた。
// 判定はプロフィールと同じ: 本人・管理者・フォロワーは可、それ以外は
// 所有者が鍵アカウントなら不可。

export async function canViewListOwner({
  meId,
  ownerId,
  ownerPrivate,
  isAdmin,
}: {
  meId: string;
  ownerId: string;
  ownerPrivate?: boolean | null;
  isAdmin?: boolean;
}): Promise<boolean> {
  if (ownerId === meId || isAdmin) return true;
  if (!ownerPrivate) return true;
  const following = await prisma.follow.findUnique({
    where: { followerId_followingId: { followerId: meId, followingId: ownerId } },
    select: { followerId: true },
  });
  return !!following;
}

// 発見一覧 (lists/public) の DB 条件。鍵アカウント所有者の公開リストは
// 本人とフォロワー (管理者は全件) にだけ出す。
export function publicListOwnerWhere({
  meId,
  followingIds,
  isAdmin,
}: {
  meId: string;
  followingIds: Set<string>;
  isAdmin?: boolean;
}): Record<string, unknown> {
  if (isAdmin) return {};
  return {
    OR: [
      { owner: { isPrivate: false } },
      { ownerId: meId },
      ...(followingIds.size > 0 ? [{ ownerId: { in: Array.from(followingIds) } }] : []),
    ],
  };
}
