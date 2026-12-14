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
// 2026-12-13 連続スイープ 2341 #39: Map に件数上限を付ける。従来は
// チェックだけでも IP ごとにエントリが増え続け、掃除も上限も無かった
// (IP を変えながらの連打でメモリを圧迫できる)。上限到達時は、まず
// 前月以前の古いエントリを掃除し、それでも足りなければ古い順に
// 追い出す (追い出された IP のカウンタはリセットされるが、無制限に
// 増えるよりは上限が緩む方がましという割り切り)。
const MAX_COUNTER_ENTRIES = 10_000;

function dayKey(now: Date): string {
  return now.toISOString().slice(0, 10);
}
function monthKey(now: Date): string {
  return now.toISOString().slice(0, 7);
}

function pruneCounters(now: Date): void {
  if (counters.size < MAX_COUNTER_ENTRIES) return;
  const month = monthKey(now);
  for (const [ip, c] of counters) {
    if (c.month !== month) counters.delete(ip);
  }
  // Map の反復順は挿入順。アクセス時に末尾へ移すため、先頭が最古。
  for (const ip of counters.keys()) {
    if (counters.size < MAX_COUNTER_ENTRIES) break;
    counters.delete(ip);
  }
}

function getCounter(ip: string, now: Date, create: boolean): AiAnonCounter | null {
  const day = dayKey(now);
  const month = monthKey(now);
  const cur = counters.get(ip);
  if (!cur) {
    if (!create) return null;
    pruneCounters(now);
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
  // LRU: 最近使った IP を末尾へ移し、追い出し対象を古い順にする。
  counters.delete(ip);
  counters.set(ip, cur);
  return cur;
}

// LLM 呼び出し前の事前チェック。数えないし、エントリも作らない
// (2026-12-13 連続スイープ 2341 #39: チェックだけで Map が増えない)。
export function checkAiAnonCap(
  ip: string,
  limits: { daily: number; monthly: number } = { daily: AI_ANON_DAILY_LIMIT, monthly: AI_ANON_MONTHLY_LIMIT },
  now: Date = new Date()
): AiAnonCapResult {
  const c = getCounter(ip, now, false);
  if (!c) return { allowed: true };
  if (c.dayCount >= limits.daily) return { allowed: false, reason: "daily" };
  if (c.monthCount >= limits.monthly) return { allowed: false, reason: "monthly" };
  return { allowed: true };
}

// LLM 呼び出しの成功時にだけ呼ぶ（可視投稿 0 件・エラー時は数えない。
// ログイン済み上限が AiUsageEvent の成功行だけを数えるのと同じ考え方）。
export function recordAiAnonUsage(ip: string, now: Date = new Date()): void {
  const c = getCounter(ip, now, true);
  if (!c) return;
  c.dayCount += 1;
  c.monthCount += 1;
}

// 2026-12-13 連続スイープ 2341 #33: LLM 呼び出し前に予約として数える。
// 従来はチェックと記録 (成功後) が離れていたため、上限直前で並列送信
// すると全てチェックを通って上限を突破できた。予約は同期的に
// チェック＋加算するため並列でも突破できない。失敗時は release() で
// 戻し、成功時はそのまま確定する (recordAiAnonUsage は呼ばない)。
export function reserveAiAnonUsage(
  ip: string,
  limits: { daily: number; monthly: number } = { daily: AI_ANON_DAILY_LIMIT, monthly: AI_ANON_MONTHLY_LIMIT },
  now: Date = new Date()
): AiAnonCapResult & { release?: () => void } {
  const c = getCounter(ip, now, true);
  if (!c) return { allowed: true };
  if (c.dayCount >= limits.daily) return { allowed: false, reason: "daily" };
  if (c.monthCount >= limits.monthly) return { allowed: false, reason: "monthly" };
  c.dayCount += 1;
  c.monthCount += 1;
  const reservedDay = c.day;
  const reservedMonth = c.month;
  let released = false;
  return {
    allowed: true,
    release: () => {
      if (released) return;
      released = true;
      // 日付・月が切り替わっていたら、新しい期間のカウンタを減らさない。
      if (c.day === reservedDay) c.dayCount = Math.max(0, c.dayCount - 1);
      if (c.month === reservedMonth) c.monthCount = Math.max(0, c.monthCount - 1);
    },
  };
}
