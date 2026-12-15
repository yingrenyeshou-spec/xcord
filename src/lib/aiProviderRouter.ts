// AIプロバイダの「使用量トラッキング」と「自動/手動フェイルオーバー」の共通ロジック。
//
// できること:
//   - callXxx() の呼び出しごとに AiUsageEvent へ1行記録する(recordAiUsage。失敗しても本処理は止めない)
//   - 管理画面向けに、当日/今月の使用数・目安上限に対する使用率(%)を集計する(getAiUsageOverview)
//   - 「今どのプロバイダを使うべきか」を決定する(resolveAiProvider)。優先順位:
//       1. 管理者による手動切替(overrideProvider)が設定されていれば常にそれを使う
//       2. 自動フェイルオーバーが有効なら、希望プロバイダの当日使用率が閾値(%)を超えている場合、
//          使用率がまだ閾値未満の別プロバイダへ自動的に回す(候補順: gemini → groq → openrouter)
//       3. どのプロバイダも閾値を超えていれば、諦めて希望プロバイダのまま返す(呼び出し側の
//          既存フォールバック機構に任せる)
//
// 設定(AiSetting)・当日使用数は呼び出し頻度が高いため、短いTTLでプロセス内キャッシュする。

import { prisma } from "./prisma";
import { logger } from "./logger";
import type { AiProvider } from "./ai";

export const AI_PROVIDERS: AiProvider[] = ["gemini", "groq", "openrouter"];

export const AI_PROVIDER_LABELS: Record<AiProvider, string> = {
  gemini: "Gemini",
  groq: "Groq",
  openrouter: "OpenRouter",
  aihorde: "AI Horde（外部）",
  inferway: "Inferway（外部）",
  kitani: "Kitani（外部）",
  xai: "xAI / Grok",
};

// 管理画面の使用量表示に出す全プロバイダ。自動フェイルオーバーの候補は
// 従来通り AI_PROVIDERS (gemini/groq/openrouter) のみで、外部モデルは
// ユーザーがAI Studioで明示選択した場合だけ使う。
export const AI_USAGE_PROVIDERS: AiProvider[] = [...AI_PROVIDERS, "aihorde", "inferway", "kitani", "xai"];

export interface AiSettingData {
  id: string;
  defaultProvider: AiProvider;
  autoFailoverEnabled: boolean;
  failoverThresholdPct: number;
  overrideProvider: AiProvider | null;
  geminiDailyLimit: number;
  groqDailyLimit: number;
  openrouterDailyLimit: number;
  // P2-8: ユーザー単位の実際の上限。既定は 1日 50 回 / 1か月 500 回。
  userDailyLimit: number;
  userMonthlyLimit: number;
  autoPostEnabled: boolean;
  autoPostIntervalMinutes: number;
  autoPostLastAt: Date | null;
  updatedAt: Date;
}

const SETTINGS_ID = "global";
const SETTINGS_TTL_MS = 10_000;
const USAGE_TTL_MS = 10_000;

let settingsCache: { value: AiSettingData; expiresAt: number } | null = null;
let usageCache: { value: Record<AiProvider, number>; expiresAt: number } | null = null;

function normalizeProvider(v: unknown, fallback: AiProvider): AiProvider {
  return v === "gemini" || v === "groq" || v === "openrouter" ? v : fallback;
}

function toSettingData(row: any): AiSettingData {
  return {
    id: row.id,
    defaultProvider: normalizeProvider(row.defaultProvider, "gemini"),
    autoFailoverEnabled: !!row.autoFailoverEnabled,
    failoverThresholdPct: Math.min(100, Math.max(1, Number(row.failoverThresholdPct) || 50)),
    overrideProvider: row.overrideProvider ? normalizeProvider(row.overrideProvider, "gemini") : null,
    geminiDailyLimit: Math.max(0, Number(row.geminiDailyLimit) || 0),
    groqDailyLimit: Math.max(0, Number(row.groqDailyLimit) || 0),
    openrouterDailyLimit: Math.max(0, Number(row.openrouterDailyLimit) || 0),
    // P2-8: 0 は「ユーザーに AI を使わせない」という明示設定として扱う
    // (|| でのフォールバックだと 0 が既定値に化けてしまうため Number.isFinite で判定)。
    userDailyLimit: Number.isFinite(Number(row.userDailyLimit))
      ? Math.max(0, Math.round(Number(row.userDailyLimit)))
      : 50,
    userMonthlyLimit: Number.isFinite(Number(row.userMonthlyLimit))
      ? Math.max(0, Math.round(Number(row.userMonthlyLimit)))
      : 500,
    autoPostEnabled: !!row.autoPostEnabled,
    autoPostIntervalMinutes: Math.max(15, Number(row.autoPostIntervalMinutes) || 180),
    autoPostLastAt: row.autoPostLastAt ?? null,
    updatedAt: row.updatedAt,
  };
}

// シングルトン行を取得(無ければ作成)。管理画面の保存時は saveAiSettings 経由でキャッシュも更新する。
export async function getAiSettings(forceRefresh = false): Promise<AiSettingData> {
  if (!forceRefresh && settingsCache && settingsCache.expiresAt > Date.now()) {
    return settingsCache.value;
  }
  const row = await prisma.aiSetting.upsert({
    where: { id: SETTINGS_ID },
    update: {},
    create: { id: SETTINGS_ID },
  });
  const value = toSettingData(row);
  settingsCache = { value, expiresAt: Date.now() + SETTINGS_TTL_MS };
  return value;
}

export async function saveAiSettings(patch: Partial<{
  defaultProvider: AiProvider;
  autoFailoverEnabled: boolean;
  failoverThresholdPct: number;
  overrideProvider: AiProvider | null;
  geminiDailyLimit: number;
  groqDailyLimit: number;
  openrouterDailyLimit: number;
  userDailyLimit: number;
  userMonthlyLimit: number;
  autoPostEnabled: boolean;
  autoPostIntervalMinutes: number;
  autoPostLastAt: Date;
}>): Promise<AiSettingData> {
  const data: Record<string, unknown> = {};
  if (patch.defaultProvider) data.defaultProvider = patch.defaultProvider;
  if (typeof patch.autoFailoverEnabled === "boolean") data.autoFailoverEnabled = patch.autoFailoverEnabled;
  if (typeof patch.failoverThresholdPct === "number") data.failoverThresholdPct = Math.round(patch.failoverThresholdPct);
  if (patch.overrideProvider !== undefined) data.overrideProvider = patch.overrideProvider;
  if (typeof patch.geminiDailyLimit === "number") data.geminiDailyLimit = Math.round(patch.geminiDailyLimit);
  if (typeof patch.groqDailyLimit === "number") data.groqDailyLimit = Math.round(patch.groqDailyLimit);
  if (typeof patch.openrouterDailyLimit === "number") data.openrouterDailyLimit = Math.round(patch.openrouterDailyLimit);
  if (typeof patch.userDailyLimit === "number") data.userDailyLimit = Math.max(0, Math.round(patch.userDailyLimit));
  if (typeof patch.userMonthlyLimit === "number") data.userMonthlyLimit = Math.max(0, Math.round(patch.userMonthlyLimit));
  if (typeof patch.autoPostEnabled === "boolean") data.autoPostEnabled = patch.autoPostEnabled;
  if (typeof patch.autoPostIntervalMinutes === "number") data.autoPostIntervalMinutes = Math.max(15, Math.round(patch.autoPostIntervalMinutes));
  if (patch.autoPostLastAt !== undefined) data.autoPostLastAt = patch.autoPostLastAt;

  const row = await prisma.aiSetting.upsert({
    where: { id: SETTINGS_ID },
    update: data,
    create: { id: SETTINGS_ID, ...data },
  });
  const value = toSettingData(row);
  settingsCache = { value, expiresAt: Date.now() + SETTINGS_TTL_MS };
  usageCache = null; // 上限変更を即座にoverview反映させたいのでクリア
  return value;
}

function startOfTodayUTC(): Date {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

function startOfMonthUTC(): Date {
  const d = new Date();
  d.setUTCDate(1);
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

async function getTodayUsageCounts(forceRefresh = false): Promise<Record<AiProvider, number>> {
  if (!forceRefresh && usageCache && usageCache.expiresAt > Date.now()) {
    return usageCache.value;
  }
  const grouped = await prisma.aiUsageEvent.groupBy({
    by: ["provider"],
    where: { createdAt: { gte: startOfTodayUTC() } },
    _count: { _all: true },
  });
  const counts: Record<AiProvider, number> = { gemini: 0, groq: 0, openrouter: 0, aihorde: 0, inferway: 0, kitani: 0, xai: 0 };
  for (const g of grouped) {
    if (AI_USAGE_PROVIDERS.includes(g.provider as AiProvider)) {
      counts[g.provider] = g._count._all;
    }
  }
  usageCache = { value: counts, expiresAt: Date.now() + USAGE_TTL_MS };
  return counts;
}

function limitForProvider(settings: AiSettingData, provider: AiProvider): number {
  if (provider === "gemini") return settings.geminiDailyLimit;
  if (provider === "groq") return settings.groqDailyLimit;
  if (provider === "openrouter") return settings.openrouterDailyLimit;
  return 0; // 外部モデルは目安上限なし（ユーザー単位上限のみ適用）
}

function pctUsed(count: number, limit: number): number {
  if (limit <= 0) return 0;
  return Math.min(999, Math.round((count / limit) * 1000) / 10);
}

// 「今このプロバイダを新規に使ってよいか(=閾値未満か)」の判定
async function isUnderThreshold(provider: AiProvider): Promise<boolean> {
  const [settings, counts] = await Promise.all([getAiSettings(), getTodayUsageCounts()]);
  const limit = limitForProvider(settings, provider);
  return pctUsed(counts[provider] || 0, limit) < settings.failoverThresholdPct;
}

// 呼び出し側(@メンション返信 / AIチャンネル)が「本来使いたいプロバイダ」を渡すと、
// 手動切替 or 自動フェイルオーバーの結果として実際に使うべきプロバイダを返す。
export async function resolveAiProvider(preferred: AiProvider): Promise<AiProvider> {
  try {
    const settings = await getAiSettings();
    if (settings.overrideProvider) return settings.overrideProvider;
    if (!settings.autoFailoverEnabled) return preferred;

    const counts = await getTodayUsageCounts();
    const preferredLimit = limitForProvider(settings, preferred);
    if (pctUsed(counts[preferred] || 0, preferredLimit) < settings.failoverThresholdPct) {
      return preferred;
    }
    // 希望プロバイダが閾値超え → gemini→groq→openrouterの順に、まだ余裕がある候補を探す
    const cascade: AiProvider[] = ["gemini", "groq", "openrouter"];
    for (const candidate of cascade) {
      if (candidate === preferred) continue;
      const limit = limitForProvider(settings, candidate);
      if (pctUsed(counts[candidate] || 0, limit) < settings.failoverThresholdPct) {
        logger.warn("AI auto-failover: switching provider due to usage threshold", {
          from: preferred,
          to: candidate,
          thresholdPct: settings.failoverThresholdPct,
        });
        return candidate;
      }
    }
    // 全プロバイダが閾値超え。これ以上は回避できないので希望のまま返す
    // (呼び出し側の既存の複数モデル・複数キーのフォールバックに委ねる)
    return preferred;
  } catch (err) {
    logger.error("resolveAiProvider failed, falling back to preferred provider", {
      message: err instanceof Error ? err.message : String(err),
    });
    return preferred;
  }
}

// P2-8: ユーザー単位の上限超過エラー。AI 呼び出し側はこれを 429 として返す。
// メッセージはそのままユーザーに表示できる文言にする。
export class AiCapExceededError extends Error {
  readonly dailyUsed: number;
  readonly dailyLimit: number;
  readonly monthlyUsed: number;
  readonly monthlyLimit: number;
  readonly period: "daily" | "monthly";
  constructor(status: AiUserCapStatus) {
    super(
      status.period === "monthly"
        ? `AI の今月の利用上限 (${status.monthlyLimit} 回) に達しました。来月になるとまた使えます。`
        : `AI の今日の利用上限 (${status.dailyLimit} 回) に達しました。明日になるとまた使えます。`
    );
    this.name = "AiCapExceededError";
    this.dailyUsed = status.dailyUsed;
    this.dailyLimit = status.dailyLimit;
    this.monthlyUsed = status.monthlyUsed;
    this.monthlyLimit = status.monthlyLimit;
    this.period = status.period ?? "daily";
  }
}

export interface AiUserCapStatus {
  allowed: boolean;
  dailyUsed: number;
  dailyLimit: number;
  monthlyUsed: number;
  monthlyLimit: number;
  period?: "daily" | "monthly";
}

// P2-8: ユーザー単位の利用上限チェック。
// 集計は AiUsageEvent の userId 別・成功分 (success=true) だけを見る。
// 失敗・上限で弾いた分 (success=false) は回数に含めない (弾かれた試行が
// さらに回数を食って永久に回復しなくなるのを防ぐため)。
// 上限は AiSetting の userDailyLimit / userMonthlyLimit。未設定 (旧行) の
// 場合は既定の 1日 50 回 / 1か月 500 回。旧 AiUsageEvent 行 (userId=NULL) は
// どのユーザーの回数にも入らない (バックフィル不可のため、導入直後の数日は
// 実質ゆるめの判定になる)。
// 管理者は上限の対象外にしない (管理者も同じ上限。運用で上限を上げる場合は
// AiSetting の値を変更する)。
export async function checkAiUserCap(userId: string): Promise<AiUserCapStatus> {
  const settings = await getAiSettings();
  const [dailyUsed, monthlyUsed] = await Promise.all([
    prisma.aiUsageEvent.count({
      where: { userId, success: true, createdAt: { gte: startOfTodayUTC() } },
    }),
    prisma.aiUsageEvent.count({
      where: { userId, success: true, createdAt: { gte: startOfMonthUTC() } },
    }),
  ]);
  if (dailyUsed >= settings.userDailyLimit) {
    return { allowed: false, dailyUsed, dailyLimit: settings.userDailyLimit, monthlyUsed, monthlyLimit: settings.userMonthlyLimit, period: "daily" };
  }
  if (monthlyUsed >= settings.userMonthlyLimit) {
    return { allowed: false, dailyUsed, dailyLimit: settings.userDailyLimit, monthlyUsed, monthlyLimit: settings.userMonthlyLimit, period: "monthly" };
  }
  return { allowed: true, dailyUsed, dailyLimit: settings.userDailyLimit, monthlyUsed, monthlyLimit: settings.userMonthlyLimit };
}

// 2026-12-13 連続スイープ 2341 #33: 飛行中の AI 呼び出しを予約として
// 数える。従来はチェック (checkAiUserCap) と記録 (成功後の
// AiUsageEvent) が離れていたため、上限直前で並列送信すると全て
// チェックを通って上限を突破できた。予約は DB 照会の前に同期的に
// 加算し、判定では「記録済み＋他の飛行中予約」を上限と比べる。
// 呼び出し側は成否によらず release() すること (成功時は記録が
// DB に入ってから release すれば二重にも漏れにもならない)。
const aiUserInFlight = new Map<string, number>();

export async function reserveAiUserCap(
  userId: string
): Promise<{ status: AiUserCapStatus; release: () => void }> {
  const inFlight = (aiUserInFlight.get(userId) ?? 0) + 1;
  aiUserInFlight.set(userId, inFlight);
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    const next = (aiUserInFlight.get(userId) ?? 1) - 1;
    if (next <= 0) aiUserInFlight.delete(userId);
    else aiUserInFlight.set(userId, next);
  };
  try {
    const base = await checkAiUserCap(userId);
    // 自分以外の飛行中予約分も使用済みとして数える。
    const others = inFlight - 1;
    const dailyUsed = base.dailyUsed + others;
    const monthlyUsed = base.monthlyUsed + others;
    if (dailyUsed >= base.dailyLimit) {
      release();
      return {
        status: { ...base, allowed: false, dailyUsed, monthlyUsed, period: "daily" },
        release,
      };
    }
    if (monthlyUsed >= base.monthlyLimit) {
      release();
      return {
        status: { ...base, allowed: false, dailyUsed, monthlyUsed, period: "monthly" },
        release,
      };
    }
    return { status: { ...base, allowed: true, dailyUsed, monthlyUsed }, release };
  } catch (err) {
    release();
    throw err;
  }
}

// AI呼び出しの成否をログする。管理画面の集計用なので、失敗しても本処理には影響させない。
// 2026-12-13 連続スイープ 2341 #33: 予約の release 前に記録の完了を
// 待てるよう Promise を返す (待たない呼び出し側は従来どおり
// fire-and-forget。失敗は内部で握るため reject しない)。
export function recordAiUsage(params: {
  provider: AiProvider;
  model?: string | null;
  feature: string;
  success: boolean;
  rateLimited?: boolean;
  // P2-8: 呼び出し元のユーザー。システム経路 (自動投稿・学習など) は未指定のまま。
  userId?: string | null;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  sourceCount?: number;
  serverToolCount?: number;
}): Promise<void> {
  return prisma.aiUsageEvent
    .create({
      data: {
        provider: params.provider,
        model: params.model || null,
        feature: params.feature,
        success: params.success,
        rateLimited: !!params.rateLimited,
        userId: params.userId ?? null,
        inputTokens: Number.isFinite(params.inputTokens) ? Math.max(0, Math.floor(params.inputTokens!)) : null,
        outputTokens: Number.isFinite(params.outputTokens) ? Math.max(0, Math.floor(params.outputTokens!)) : null,
        totalTokens: Number.isFinite(params.totalTokens) ? Math.max(0, Math.floor(params.totalTokens!)) : null,
        sourceCount: Number.isFinite(params.sourceCount) ? Math.max(0, Math.floor(params.sourceCount!)) : null,
        serverToolCount: Number.isFinite(params.serverToolCount) ? Math.max(0, Math.floor(params.serverToolCount!)) : null,
      },
    })
    .then(() => undefined)
    .catch((err) => {
      logger.error("recordAiUsage failed", { message: err instanceof Error ? err.message : String(err) });
    });
}

export interface AiProviderOverviewItem {
  provider: AiProvider;
  label: string;
  todayCount: number;
  monthCount: number;
  dailyLimit: number;
  usedPct: number;
  rateLimitedToday: number;
  overThreshold: boolean;
  monthInputTokens: number;
  monthOutputTokens: number;
  monthTotalTokens: number;
}

export interface AiUsageOverview {
  settings: AiSettingData;
  effectiveProvider: AiProvider;
  effectiveReason: "manual-override" | "auto-failover-disabled" | "within-threshold" | "all-over-threshold";
  providers: AiProviderOverviewItem[];
}

// 管理画面のAI設定/アナリティクス画面向けに、設定・使用率・現在の実効プロバイダをまとめて返す。
export async function getAiUsageOverview(): Promise<AiUsageOverview> {
  const settings = await getAiSettings(true);
  const [monthGrouped, todayGrouped, rateLimitedGrouped] = await Promise.all([
    prisma.aiUsageEvent.groupBy({
      by: ["provider"],
      where: { createdAt: { gte: startOfMonthUTC() } },
      _count: { _all: true },
      _sum: { inputTokens: true, outputTokens: true, totalTokens: true },
    }),
    prisma.aiUsageEvent.groupBy({ by: ["provider"], where: { createdAt: { gte: startOfTodayUTC() } }, _count: { _all: true } }),
    prisma.aiUsageEvent.groupBy({
      by: ["provider"],
      where: { createdAt: { gte: startOfTodayUTC() }, rateLimited: true },
      _count: { _all: true },
    }),
  ]);

  const monthCounts: Record<string, number> = {};
  for (const g of monthGrouped) monthCounts[g.provider] = g._count._all;
  const todayCounts: Record<string, number> = {};
  for (const g of todayGrouped) todayCounts[g.provider] = g._count._all;
  const rateLimitedCounts: Record<string, number> = {};
  for (const g of rateLimitedGrouped) rateLimitedCounts[g.provider] = g._count._all;

  const providers: AiProviderOverviewItem[] = AI_USAGE_PROVIDERS.map((provider) => {
    const dailyLimit = limitForProvider(settings, provider);
    const todayCount = todayCounts[provider] || 0;
    const usedPct = pctUsed(todayCount, dailyLimit);
    return {
      provider,
      label: AI_PROVIDER_LABELS[provider],
      todayCount,
      monthCount: monthCounts[provider] || 0,
      dailyLimit,
      usedPct,
      rateLimitedToday: rateLimitedCounts[provider] || 0,
      overThreshold: usedPct >= settings.failoverThresholdPct,
      monthInputTokens: monthGrouped.find((g) => g.provider === provider)?._sum.inputTokens ?? 0,
      monthOutputTokens: monthGrouped.find((g) => g.provider === provider)?._sum.outputTokens ?? 0,
      monthTotalTokens: monthGrouped.find((g) => g.provider === provider)?._sum.totalTokens ?? 0,
    };
  });

  let effectiveProvider: AiProvider = settings.defaultProvider;
  let effectiveReason: AiUsageOverview["effectiveReason"] = "within-threshold";
  if (settings.overrideProvider) {
    effectiveProvider = settings.overrideProvider;
    effectiveReason = "manual-override";
  } else if (!settings.autoFailoverEnabled) {
    effectiveProvider = settings.defaultProvider;
    effectiveReason = "auto-failover-disabled";
  } else {
    const defaultItem = providers.find((p) => p.provider === settings.defaultProvider);
    if (!defaultItem || !defaultItem.overThreshold) {
      effectiveProvider = settings.defaultProvider;
      effectiveReason = "within-threshold";
    } else {
      const nextOk = ["gemini", "groq", "openrouter"]
        .map((p) => providers.find((x) => x.provider === p)!)
        .find((p) => p.provider !== settings.defaultProvider && !p.overThreshold);
      if (nextOk) {
        effectiveProvider = nextOk.provider;
        effectiveReason = "within-threshold";
      } else {
        effectiveProvider = settings.defaultProvider;
        effectiveReason = "all-over-threshold";
      }
    }
  }

  return { settings, effectiveProvider, effectiveReason, providers };
}
