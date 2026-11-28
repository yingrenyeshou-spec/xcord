// 未ログイン AI 検索の IP 単位の利用上限 (2026-11-28 日次 #7)。
// ログイン済みは AiSetting の userDailyLimit 50/日・userMonthlyLimit 500/月
// を AiUsageEvent の成功行から数える (aiProviderRouter.ts)。未ログインは
// AiUsageEvent に IP を記録しないため、プロセス内 Map で数える
// (rateLimit.ts と同じ方式。再起動でリセットされる点も同じ制約)。
// 上限はログイン済み既定の 2 倍＝日次 100・月次 1000 とする。学校など
// 共有 NAT の複数人が 1 つの IP に集まるため、50/500 のままでは正規利用が
// 潰れる。100/日でも現状の無制限 (10回/分バケットのみ＝最大 14,400回/日)
// からは 2 桁小さくなる。10回/分の IP 別バケットは別途残す。
export const AI_ANON_DAILY_LIMIT = 100;
export const AI_ANON_MONTHLY_LIMIT = 1000;

export type AiAnonCapResult = { allowed: boolean; reason?: "daily" | "monthly" };

type AiAnonCounter = { day: string; dayCount: number; month: string; monthCount: number };
const counters = new Map<string, AiAnonCounter>();

function dayKey(now: Date): string {
  return now.toISOString().slice(0, 10);
}
function monthKey(now: Date): string {
  return now.toISOString().slice(0, 7);
}

function getCounter(ip: string, now: Date): AiAnonCounter {
  const day = dayKey(now);
  const month = monthKey(now);
  const cur = counters.get(ip);
  if (!cur) {
    const created: AiAnonCounter = { day, dayCount: 0, month, monthCount: 0 };
    counters.set(ip, created);
    return created;
  }
  if (cur.day !== day) {
    cur.day = day;
    cur.dayCount = 0;
  }
  if (cur.month !== month) {
    cur.month = month;
    cur.monthCount = 0;
  }
  return cur;
}

// LLM 呼び出し前に呼ぶ。数えない（記録は recordAiAnonUsage で成功時だけ）。
export function checkAiAnonCap(
  ip: string,
  limits: { daily: number; monthly: number } = { daily: AI_ANON_DAILY_LIMIT, monthly: AI_ANON_MONTHLY_LIMIT },
  now: Date = new Date()
): AiAnonCapResult {
  const c = getCounter(ip, now);
  if (c.dayCount >= limits.daily) return { allowed: false, reason: "daily" };
  if (c.monthCount >= limits.monthly) return { allowed: false, reason: "monthly" };
  return { allowed: true };
}

// LLM 呼び出しの成功時にだけ呼ぶ（可視投稿 0 件・エラー時は数えない。
// ログイン済み上限が AiUsageEvent の成功行だけを数えるのと同じ考え方）。
export function recordAiAnonUsage(ip: string, now: Date = new Date()): void {
  const c = getCounter(ip, now);
  c.dayCount += 1;
  c.monthCount += 1;
}
