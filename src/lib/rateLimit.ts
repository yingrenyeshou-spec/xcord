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
// 2026-12-13 連続スイープ 0141 #4: 認証系バケットは上限到達時の
// 追い出し対象から外す。ダミーキーを大量に作って上限に到達させると、
// 挿入順の古い login / password-change 等の制限まで無差別に消えて
// リセットできていた。
const PROTECTED_KEY_PREFIXES = ["login:", "password-change:", "account-delete:", "verification:"];

// キー長の上限。未検証パラメータ直結のキーが長大化してもメモリを
// 圧迫しないよう、長いキーは先頭＋ハッシュに畳む (衝突しても制限が
// 共有されるだけで、制限回避にはならない)。
function boundKey(key: string): string {
  if (key.length <= 256) return key;
  let h = 5381;
  for (let i = 0; i < key.length; i++) h = ((h << 5) + h + key.charCodeAt(i)) >>> 0;
  return `${key.slice(0, 128)}#${h.toString(36)}`;
}

// 2026-12-13 日次 #7: 「チェックのみ」と「記録」を分ける。
// ログイン制限は失敗時だけ数えたい (成功まで数えると学校の共有 IP や
// 被害者ロックアウトで正規ログインを弾く) ため、isRateLimited
// (チェック＋記録) に加えて下の 3 つを用意する。既存呼び出しは不変。
function ensureBucketCapacity(key: string): void {
  if (buckets.size >= MAX_BUCKETS && !buckets.has(key)) {
    let toDrop = Math.ceil(MAX_BUCKETS * 0.1);
    for (const k of buckets.keys()) {
      if (PROTECTED_KEY_PREFIXES.some((p) => k.startsWith(p))) continue;
      buckets.delete(k);
      if (--toDrop <= 0) break;
    }
    // 認証系だけで上限を超えている場合は、メモリ上限を守るため
    // 古い順に捨てる (通常は到達しない)。
    if (toDrop > 0) {
      for (const k of buckets.keys()) {
        buckets.delete(k);
        if (--toDrop <= 0) break;
      }
    }
  }
}

/** チェックのみ (カウントしない)。制限に達している場合 true。 */
export function checkRateLimited(rawKey: string, limit: number, windowMs: number): boolean {
  const key = boundKey(rawKey);
  const now = Date.now();
  const timestamps = (buckets.get(key) || []).filter((t) => now - t < windowMs);
  if (timestamps.length === 0) buckets.delete(key);
  else buckets.set(key, timestamps);
  return timestamps.length >= limit;
}

/** 1 回分を記録する (チェックはしない)。 */
export function recordRateLimitHit(rawKey: string): void {
  const key = boundKey(rawKey);
  ensureBucketCapacity(key);
  const timestamps = buckets.get(key) || [];
  timestamps.push(Date.now());
  buckets.set(key, timestamps);
}

/** バケットを消す (ログイン成功時に失敗カウントを戻す用)。 */
export function resetRateLimit(rawKey: string): void {
  buckets.delete(boundKey(rawKey));
}

export function isRateLimited(rawKey: string, limit: number, windowMs: number): boolean {
  const key = boundKey(rawKey);
  const now = Date.now();
  ensureBucketCapacity(key);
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
