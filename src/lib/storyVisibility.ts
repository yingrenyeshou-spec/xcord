// P2-3: ストーリー 1 件の閲覧可否 (ハイライト用)。
// GET /api/stories の一覧条件 (buildStoryVisibilityWhere + 鍵アカウント判定 +
// ミュート/ブロック除外) と同じルールを、単発のストーリーに対して判定する。
// ハイライトは「期限切れのストーリーを残す」ものだが、可視性ルールは
// ストーリー本体と同一: followers/close 限定のストーリーは、条件を満たす
// 人にだけハイライト経由でも見える。ミュート/ブロックした相手のハイライトは出ない。
export function canViewStoryItem({
  viewerId,
  isAdmin,
  story,
  followingIds,
  closeFriendOwnerIds,
  excludedAuthorIds,
}: {
  viewerId?: string;
  isAdmin?: boolean;
  story: { authorId: string; visibility: string; author?: { isPrivate?: boolean | null } | null };
  followingIds: Set<string>;
  closeFriendOwnerIds: Set<string>;
  excludedAuthorIds?: Set<string>;
}): boolean {
  if (excludedAuthorIds?.has(story.authorId)) return false;
  if (isAdmin) return true;
  if (viewerId && viewerId === story.authorId) return true;
  // 鍵アカウントのストーリーは承認済みフォロワーだけに見せる。
  if (story.author?.isPrivate && !(viewerId && followingIds.has(story.authorId))) return false;
  if (story.visibility === "public") return true;
  if (story.visibility === "followers") return !!viewerId && followingIds.has(story.authorId);
  if (story.visibility === "close") return !!viewerId && closeFriendOwnerIds.has(story.authorId);
  return false;
}
