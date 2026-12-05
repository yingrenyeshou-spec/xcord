// 投稿の公開範囲 (Post.visibility) を判定するユーティリティ。
// - public    : 誰でも閲覧可 (鍵アカの投稿でない場合)
// - followers : フォロワーのみ (自分/管理者はOK)
// - close     : 親しい友達のみ (投稿者本人と、投稿者から親しい友達に指定された相手のみ)
// - self      : 自分だけの下書き公開 / メモ用
//
// posts route から shapePost などで再利用しやすいよう、
// 「自分が閲覧可能な投稿の visibility 条件」を Prisma where にそのまま渡せる関数を提供する。
import { prisma } from "./prisma";

export type PostVisibility = "public" | "followers" | "close" | "self";
export const POST_VISIBILITIES: PostVisibility[] = ["public", "followers", "close", "self"];

export function normalizeVisibility(v: any): PostVisibility {
  return POST_VISIBILITIES.includes(v) ? v : "public";
}

// 書き込み側の厳密チェック用。normalizeVisibility は読み取り側でも使うため
// 丸めの挙動は変えず、作成・編集時に不正値を 400 にする判定はここで行う。
export function isValidVisibility(v: unknown): v is PostVisibility {
  return POST_VISIBILITIES.includes(v as PostVisibility);
}

// 自分を「親しい友達」に登録している人のID一覧 = close 投稿が見えるオーナーの集合
export async function getCloseFriendOwnerIds(meId?: string): Promise<Set<string>> {
  if (!meId) return new Set<string>();
  const rows = await prisma.closeFriend.findMany({
    where: { targetId: meId },
    select: { ownerId: true },
  });
  return new Set<string>(rows.map((r) => r.ownerId));
}

// 自分がフォローしている相手ID
export async function getFollowingIds(meId?: string): Promise<Set<string>> {
  if (!meId) return new Set<string>();
  const rows = await prisma.follow.findMany({
    where: { followerId: meId },
    select: { followingId: true },
  });
  return new Set<string>(rows.map((r) => r.followingId));
}

// 投稿1件について、閲覧者が中身を見て良いかを判定。
// (フィード用の Prisma where ではなく、単発の判定に使う)
export function canViewPost({
  meId,
  isAdmin,
  authorId,
  visibility,
  followingIds,
  closeFriendOwnerIds,
}: {
  meId?: string;
  isAdmin?: boolean;
  authorId: string;
  visibility: PostVisibility | string | null | undefined;
  followingIds: Set<string>;
  closeFriendOwnerIds: Set<string>;
}) {
  const v = normalizeVisibility(visibility);
  if (isAdmin) return true;
  if (meId && meId === authorId) return true;
  if (v === "self") return false;
  if (v === "public") return true;
  if (v === "followers") return meId ? followingIds.has(authorId) : false;
  if (v === "close") return meId ? closeFriendOwnerIds.has(authorId) : false;
  return false;
}

// フィード検索用の Prisma where 断片を返す。
// 「visibility="public" は全員OK」「followers は自分がフォローしている作者」など。
export function buildVisibilityWhere({
  meId,
  isAdmin,
  followingIds,
  closeFriendOwnerIds,
}: {
  meId?: string;
  isAdmin?: boolean;
  followingIds: Set<string>;
  closeFriendOwnerIds: Set<string>;
}) {
  if (isAdmin) return {}; // 管理者は全部見える
  const followingArr = Array.from(followingIds);
  const closeArr = Array.from(closeFriendOwnerIds);
  const OR: any[] = [
    { visibility: "public" },
  ];
  if (meId) {
    OR.push({ authorId: meId }); // 自分の投稿は self も含めて全部見える
    if (followingArr.length > 0) {
      OR.push({ visibility: "followers", authorId: { in: followingArr } });
    }
    if (closeArr.length > 0) {
      OR.push({ visibility: "close", authorId: { in: closeArr } });
    }
  }
  return { OR };
}
