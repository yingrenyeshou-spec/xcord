// ステージチャンネルの挙手（インメモリの一時状態）。
// スピーカーは StageSpeaker として DB にあるが、挙手は「今手を挙げている」
// だけの一時的な合図のため DB には持たない。Render 無料プランは
// 単一インスタンスのため、モジュール内の Map で十分（トレンドの 60 秒
// キャッシュと同じ方針）。挙手は 10 分で期限切れになる。
type HandEntry = { userId: string; raisedAt: number };

const HAND_TTL_MS = 10 * 60 * 1000;
const handsByChannel = new Map<string, Map<string, HandEntry>>();

function prune(channelId: string) {
  const hands = handsByChannel.get(channelId);
  if (!hands) return;
  const now = Date.now();
  for (const [userId, hand] of hands) {
    if (now - hand.raisedAt > HAND_TTL_MS) hands.delete(userId);
  }
  if (hands.size === 0) handsByChannel.delete(channelId);
}

export function raiseHand(channelId: string, userId: string): number {
  // 2026-11-24 1341 #15 プローブで発覚した既存バグの修正:
  // 従来は空の Map を作って handsByChannel に登録した直後に prune() を
  // 呼んでおり、prune 末尾の「空ならチャンネルごと削除」が作ったばかりの
  // Map を切り離していた。その後の set は誰からも見えない孤立 Map に入り、
  // getRaisedHands は常に [] を返していた (挙手が一切表示されない)。
  // prune を get-or-create の前に移し、期限切れ掃除だけを行わせる。
  prune(channelId);
  let hands = handsByChannel.get(channelId);
  if (!hands) {
    hands = new Map();
    handsByChannel.set(channelId, hands);
  }
  const existing = hands.get(userId);
  if (existing) return existing.raisedAt;
  const raisedAt = Date.now();
  hands.set(userId, { userId, raisedAt });
  return raisedAt;
}

export function lowerHand(channelId: string, userId: string): boolean {
  const hands = handsByChannel.get(channelId);
  if (!hands) return false;
  const removed = hands.delete(userId);
  if (hands.size === 0) handsByChannel.delete(channelId);
  return removed;
}

export function getRaisedHands(channelId: string): { userId: string; raisedAt: number }[] {
  prune(channelId);
  const hands = handsByChannel.get(channelId);
  if (!hands) return [];
  return [...hands.values()].sort((a, b) => a.raisedAt - b.raisedAt);
}

export function hasRaisedHand(channelId: string, userId: string): boolean {
  prune(channelId);
  return handsByChannel.get(channelId)?.has(userId) ?? false;
}

// 2026-12-08 日次 #2: チャンネル削除時に残った挙手をまとめて消す。
export function clearHands(channelId: string): void {
  handsByChannel.delete(channelId);
}
