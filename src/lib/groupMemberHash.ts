import { createHash } from "crypto";

// 2026-11-24 0541 #8: グループのメンバー集合ハッシュ。
// GroupConversation.memberHash (一意制約) の算出に使う。ID をソートして
// 結合するため、メンバーの並び順が違っても同じ集合は同じハッシュになる。
// 空文字区切りではなく "," 区切り (ID に "," は含まれないため衝突しない)。
export function computeGroupMemberHash(userIds: string[]): string {
  const sorted = [...new Set(userIds)].sort();
  return createHash("sha256").update(sorted.join(",")).digest("hex");
}

// 2026-12-10 連続スイープ 1341 #2 [Med-Low]: 集合が他のグループと衝突
// したときのソルト付きフォールバック。memberHash は一意制約のため、
// {A,B,C} から A が退出して残り {B,C} が既存グループと一致すると、
// 素のハッシュへの更新が P2002 で 500 になり退出・キック・招待ができなく
// なる。groupId をソルトに混ぜることで自グループだけ一意なハッシュにし、
// 衝突を回避する。作成時の重複排除は実メンバー比較
// (src/app/api/groups/route.ts の findExistingGroup) のため、フォール
// バック後も引き続き機能する。
export function computeSaltedGroupMemberHash(userIds: string[], conversationId: string): string {
  const sorted = [...new Set(userIds)].sort();
  return createHash("sha256").update(sorted.join(",") + ":" + conversationId).digest("hex");
}

// 2026-12-10 連続スイープ 0541 #2: 招待・キック・退出と同じトランザクション
// 内で memberHash を現メンバー集合から再計算する。作成時にだけ設定して
// いたため、キック後に元のメンバー集合での新規作成が P2002 → 409「同じ
// メンバーのグループが既に作成されています」で作れなくなっていた。
// updateMany にするのは、並走するグループ削除で update が P2025 → 500
// になるのを避けるため (行が無ければ何もしない)。
// tx は Prisma.TransactionClient ではなく構造型で受ける (prisma クライアント
// は拡張されており、TransactionClient 型への代入が tsc で弾かれるため)。
type MemberHashTx = {
  $executeRaw: (query: TemplateStringsArray, ...values: any[]) => Promise<unknown>;
  groupMember: { findMany: (args: any) => Promise<Array<{ userId: string }>> };
  groupConversation: {
    findFirst: (args: any) => Promise<{ id: string } | null>;
    updateMany: (args: any) => Promise<unknown>;
  };
};
export async function refreshGroupMemberHash(tx: MemberHashTx, conversationId: string): Promise<void> {
  const members = await tx.groupMember.findMany({ where: { conversationId }, select: { userId: true } });
  const userIds = members.map((m) => m.userId);
  const plainHash = computeGroupMemberHash(userIds);
  // 2026-12-10 連続スイープ 1341 #2: 書き込む前に他グループとの衝突を
  // 確認し、衝突していたら素のハッシュではなくソルト付きハッシュを書く。
  // 事前確認なしに素のハッシュを書くと P2002 でトランザクション全体が
  // ロールバックして退出・キック・招待が 500 になる。PostgreSQL では
  // 失敗した文の時点でトランザクションがアボートするため、P2002 を捕捉
  // して同一トランザクション内で書き直すだけでは不十分で、事前確認が
  // 本質的な対策になる (下の catch は並走レース時の保険)。
  // 衝突が解消されれば (相手グループの構成が変われば) 次回リフレッシュ
  // で素のハッシュに戻る。
  const clash = await tx.groupConversation.findFirst({
    where: { memberHash: plainHash, id: { not: conversationId } },
    select: { id: true },
  });
  const hashToWrite = clash ? computeSaltedGroupMemberHash(userIds, conversationId) : plainHash;
  // 2026-12-16 連続スイープ 0541 #8: P2002 で abort した Tx 内では
  // そのまま書き直せないため、書き込み前に SAVEPOINT を張り、競合時は
  // そこまで戻してからソルト付きハッシュを書く。戻せなければ P2002 を
  // 外へ伝播させ、呼び出し側の Tx リトライ (招待) に委ねる。
  await tx.$executeRaw`SAVEPOINT group_member_hash`;
  try {
    await tx.groupConversation.updateMany({
      where: { id: conversationId },
      data: { memberHash: hashToWrite },
    });
    await tx.$executeRaw`RELEASE SAVEPOINT group_member_hash`;
  } catch (e: any) {
    if (e?.code !== "P2002") throw e;
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT group_member_hash`;
    await tx.groupConversation.updateMany({
      where: { id: conversationId },
      data: { memberHash: computeSaltedGroupMemberHash(userIds, conversationId) },
    });
    await tx.$executeRaw`RELEASE SAVEPOINT group_member_hash`;
  }
}
