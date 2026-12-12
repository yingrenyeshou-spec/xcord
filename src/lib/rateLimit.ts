// シンプルなレート制限(プロセス内メモリ、単一インスタンス運用を想定)。
// 短時間に大量投稿・大量メッセージを送るスパム行為を抑制する。
const buckets = new Map<string, number[]>();

// 一定時間ごとに古いバケットを掃除(メモリリーク防止)
// 2026-12-12 連続スイープ 2341 #2: 保持期間は最長ウィンドウに合わせる。
// 呼び出し側の最長は認証申請 3回/日 (24時間。me/verification-request)
// で、次点がパスワード変更・アカウント削除等の 5回/時。従来の 5分保持
// では 5分超のウィンドウが掃除のたびに実質リセットされ、5回/時が
// 約60回/時、3回/日が 1日数百回まで通っていた。
const RETENTION_MS = 24 * 60 * 60_000;
setInterval(() => {
  const now = Date.now();
  for (const [key, timestamps] of buckets.entries()) {
    const fresh = timestamps.filter((t) => now - t < RETENTION_MS);
    if (fresh.length === 0) buckets.delete(key);
    else buckets.set(key, fresh);
  }
}, 5 * 60 * 1000).unref?.();

// バケット総数の上限。IP などをキーにしているため、キーを毎回変えて大量に送られると
// 掃除までメモリが増え続ける。上限を超えたら古い順に捨てる (Map は挿入順)。
const MAX_BUCKETS = 50_000;

/**
 * @param key 制限単位のキー(例: `post:${userId}`)
 * @param limit windowMs内に許可する最大回数
 * @param windowMs 判定する時間幅(ミリ秒)
 * @returns 制限に達している場合 true
 */
export function isRateLimited(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  if (buckets.size >= MAX_BUCKETS && !buckets.has(key)) {
    let toDrop = Math.ceil(MAX_BUCKETS * 0.1);
    for (const k of buckets.keys()) {
      buckets.delete(k);
      if (--toDrop <= 0) break;
    }
  }
  const timestamps = (buckets.get(key) || []).filter((t) => now - t < windowMs);
  if (timestamps.length >= limit) {
    buckets.set(key, timestamps);
    return true;
  }
  timestamps.push(now);
  buckets.set(key, timestamps);
  return false;
}

// 投稿の連投ルール (2段構え)。旧ルールは「ユーザー 10 件/30 秒」で、
// スレッドを一気に投稿すると 11 件目で弾かれてしまっていた。
// バースト: 短時間にまとめて投稿できる (スレッドの一気投稿を想定)。
// 持続: 長い時間での総数を抑えてスパムの大量投稿は防ぐ。
// IP 枠は共有 IP での乱用防止用に別途設ける。
export const POST_RATE_LIMITS = {
  burst: { limit: 15, windowMs: 60_000 },
  sustained: { limit: 100, windowMs: 60 * 60_000 },
  ipBurst: { limit: 60, windowMs: 60_000 },
} as const;

/** 投稿のレート制限に引っかかる場合 true。返信・引用も同じ POST 経路のため対象。 */
export function isPostRateLimited(userId: string, ip: string): boolean {
  return (
    isRateLimited(`post:user:burst:${userId}`, POST_RATE_LIMITS.burst.limit, POST_RATE_LIMITS.burst.windowMs) ||
    isRateLimited(`post:user:sustained:${userId}`, POST_RATE_LIMITS.sustained.limit, POST_RATE_LIMITS.sustained.windowMs) ||
    isRateLimited(`post:ip:burst:${ip}`, POST_RATE_LIMITS.ipBurst.limit, POST_RATE_LIMITS.ipBurst.windowMs)
  );
}
