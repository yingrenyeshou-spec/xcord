// 2026-12-13 連続スイープ 1541 #25: ブロック掃除 (block ルート) と
// 関係作成 (フォロー・フレンド申請・親しい友達・投稿通知購読・
// フォロー申請承認) の競合対策。ブロック側はペア単位の
// アドバイザリロック "block-pair:<小さいID>:<大きいID>" を取って
// 掃除するため、作成側も同じロックを取った Tx 内でブロック関係を
// 再確認してから作ることで、「ブロック中なのにフォロー等が成立
// する」競合を塞ぐ。ロックキーの組み立てはここに一本化する
// (block ルート側の既存キーと完全一致させること)。

// Prisma のトランザクションクライアント (型は呼び出し側の tx をそのまま受ける)。
type TxLike = any;

/** ペア単位ロックを取る。必ずトランザクション内で呼ぶこと。 */
export async function lockBlockPair(tx: TxLike, a: string, b: string): Promise<void> {
  const key = "block-pair:" + [a, b].sort().join(":");
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
}

/**
 * 2026-12-14 連続スイープ 2141 #3: 自分と双方向どちらかでブロック関係に
 * ある相手 ID 一覧。グループ履歴・一覧・ピン・未読は従来「自分が
 * ブロックした送信者」だけ除外し、被ブロック側はブロックした側の
 * 本文を読めた (ライブ配信・検索は双方向除外済み)。除外集合を
 * 双方向に統一するための共通ヘルパー。client は prisma / tx のどちらでも可。
 */
export async function getBidirectionalBlockedIds(client: TxLike, me: string): Promise<string[]> {
  const blocks = await client.block.findMany({
    where: { OR: [{ blockerId: me }, { blockedId: me }] },
    select: { blockerId: true, blockedId: true },
  });
  return Array.from(new Set(blocks.map((b: any) => (b.blockerId === me ? b.blockedId : b.blockerId))));
}

/** 双方向のブロック関係があるか。ロック取得後の再確認に使う。 */
export async function isBlockedPair(client: TxLike, a: string, b: string): Promise<boolean> {
  const row = await client.block.findFirst({
    where: {
      OR: [
        { blockerId: a, blockedId: b },
        { blockerId: b, blockedId: a },
      ],
    },
    select: { id: true },
  });
  return !!row;
}
