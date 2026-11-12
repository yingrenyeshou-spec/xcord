// C6: レート制限の Redis 対応。REDIS_URL が設定されていれば Redis
// (ioredis、既存の依存関係。いままでは未使用) で INCR + 期限付きカウントを
// 行い、プロセスをまたいで有効にする。REDIS_URL 未設定・Redis 接続失敗時は
// 従来のプロセス内メモリ制限 (src/lib/rateLimit.ts) にフォールバックする
// (Render 無料プランの単一インスタンスでは従来通り機能する)。
// フォールバック時は二重カウントにならないよう、Redis 成功時はメモリ側に
// 触らない。
import Redis from "ioredis";
import { isRateLimited } from "./rateLimit";

let redis: Redis | null = null;
let redisFailed = false;

function getRedisClient(): Redis | null {
  if (redisFailed) return null;
  if (redis) return redis;
  const url = process.env.REDIS_URL;
  if (!url) return null;
  try {
    redis = new Redis(url, {
      maxRetriesPerRequest: 1,
      // 再試行を無限にしない。失敗したら即フォールバックする。
      retryStrategy: () => null,
      lazyConnect: true,
    });
    // 未処理の error イベントでプロセスが落ちないようにする
    redis.on("error", () => {});
  } catch {
    redisFailed = true;
    return null;
  }
  return redis;
}

/**
 * @returns 制限に達している場合 true (従来の isRateLimited と同じ意味)
 */
export async function checkRateLimited(key: string, limit: number, windowMs: number): Promise<boolean> {
  const client = getRedisClient();
  if (client) {
    try {
      const redisKey = `ratelimit:${key}`;
      const count = await client.incr(redisKey);
      if (count === 1) await client.pexpire(redisKey, windowMs);
      return count > limit;
    } catch {
      // Redis が死んだらその場でメモリ制限へフォールバックする
      redisFailed = true;
    }
  }
  return isRateLimited(key, limit, windowMs);
}
