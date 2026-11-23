import { createHash } from "crypto";

// 2026-11-24 0541 #8: グループのメンバー集合ハッシュ。
// GroupConversation.memberHash (一意制約) の算出に使う。ID をソートして
// 結合するため、メンバーの並び順が違っても同じ集合は同じハッシュになる。
// 空文字区切りではなく "," 区切り (ID に "," は含まれないため衝突しない)。
export function computeGroupMemberHash(userIds: string[]): string {
  const sorted = [...new Set(userIds)].sort();
  return createHash("sha256").update(sorted.join(",")).digest("hex");
}
