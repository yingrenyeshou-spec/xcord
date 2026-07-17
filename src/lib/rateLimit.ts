// シンプルなレート制限(プロセス内メモリ、単一インスタンス運用を想定)。
// 短時間に大量投稿・大量メッセージを送るスパム行為を抑制する。
const buckets = new Map<string, number[]>();

// 一定時間ごとに古いバケットを掃除(メモリリーク防止)
setInterval(() => {
  const now = Date.now();
  for (const [key, timestamps] of buckets.entries()) {
    const fresh = timestamps.filter((t) => now - t < 5 * 60 * 1000);
    if (fresh.length === 0) buckets.delete(key);
    else buckets.set(key, fresh);
  }
}, 5 * 60 * 1000).unref?.();

/**
 * @param key 制限単位のキー(例: `post:${userId}`)
 * @param limit windowMs内に許可する最大回数
 * @param windowMs 判定する時間幅(ミリ秒)
 * @returns 制限に達している場合 true
 */
export function isRateLimited(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  const timestamps = (buckets.get(key) || []).filter((t) => now - t < windowMs);
  if (timestamps.length >= limit) {
    buckets.set(key, timestamps);
    return true;
  }
  timestamps.push(now);
  buckets.set(key, timestamps);
  return false;
}
