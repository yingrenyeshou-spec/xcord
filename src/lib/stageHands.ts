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
  let hands = handsByChannel.get(channelId);
  if (!hands) {
    hands = new Map();
    handsByChannel.set(channelId, hands);
  }
  prune(channelId);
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
