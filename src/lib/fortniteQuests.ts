// フォートナイトのクエスト（デイリー 3件・ウィークリー 3件）。
// D班（バトルパス／クエスト／試合報酬）が管理する。
// クエスト内容は日付・週で決定的にローテーションする（同じ日は同じクエスト）。
// mulberry32（fortniteTypes.ts）で日付・週を seed にしたシャッフルを行う。
// 3件のうち1件は段階連鎖（2302 #2：デイリー「ハンターの試練」・
// ウィークリー「レジェンドへの道」。3段階。段階をクリアすると次が解放）。
// 達成したクエストの報酬はその場で自動付与する（2302 #4：受け取り忘れで
// 消えない。手動受け取りは導入前の取りこぼし分の受け口として残す）。
// 保存先: localStorage "xcord:fortnite:quests"
//   （{ date, progress, claimed }。date は最終更新日の YYYY-MM-DD）。
// 日付が変わったらデイリーをリセット、週（月曜始まり）が変わったら
// ウィークリーもリセットする。SSR 安全。

import { mulberry32 } from "./fortniteTypes";
import { addBattlePassXP } from "./fortniteBattlePass";
import { addVCoins } from "./fortniteCurrency";
import { unlockEmote } from "./fortniteEmotes";

export type QuestKind =
  | "damage"
  | "kills"
  | "matches"
  | "placement"
  | "distance"
  | "survival";

export interface QuestDef {
  id: string;
  kind: QuestKind;
  target: number;
  xp: number;
  vcoins: number;
  label: string;
  period: "daily" | "weekly";
  /**
   * エモート報酬（任意）。設定されたクエストは受取時にそのエモートも解放する。
   * 現在のプールには設定されていない（将来のクエストで使うための受け口）。
   */
  emoteRewardId?: string;
  /**
   * 段階連鎖（2302 #2）の所属チェーン。単発クエストは未設定。
   * チェーンの各段階は id が `${chainId}-${stageIndex+1}` になる。
   */
  chainId?: string;
  /** チェーン内での段階番号（1始まり）。 */
  stageIndex?: number;
  /** チェーンの総段階数。 */
  stageTotal?: number;
  /** チェーンの名前（UIの表示用）。 */
  chainTitle?: string;
}

/**
 * クエストの段階連鎖（2302 #2：本家は1クエスト＝7段階の連鎖が多い。
 * xcord は既存プールの6種を活かし、3段階の連鎖をデイリー・ウィークリー
 * に1本ずつ置く。段階をクリアすると次の段階が解放される）。
 */
export interface QuestChainDef {
  chainId: string;
  period: "daily" | "weekly";
  title: string;
  stages: QuestStageDef[];
}

export interface QuestStageDef {
  label: string;
  kind: QuestKind;
  target: number;
  xp: number;
  vcoins: number;
}

export const QUEST_CHAINS: QuestChainDef[] = [
  {
    chainId: "daily-chain-hunter",
    period: "daily",
    title: "ハンターの試練",
    stages: [
      { label: "100ダメージ与える", kind: "damage", target: 100, xp: 20, vcoins: 5 },
      { label: "2キルする", kind: "kills", target: 2, xp: 30, vcoins: 10 },
      { label: "トップ10に入る", kind: "placement", target: 1, xp: 50, vcoins: 20 },
    ],
  },
  {
    chainId: "weekly-chain-legend",
    period: "weekly",
    title: "レジェンドへの道",
    stages: [
      { label: "1000ダメージ与える", kind: "damage", target: 1000, xp: 60, vcoins: 20 },
      { label: "5キルする", kind: "kills", target: 5, xp: 80, vcoins: 25 },
      { label: "トップ10に2回入る", kind: "placement", target: 2, xp: 120, vcoins: 40 },
    ],
  },
];

/** チェーンの段階クエストの id（`daily-chain-hunter-1` の形。日付・週のリセット判定は daily-/weekly- 接頭辞で動く）。 */
export function chainStageId(chainId: string, stageIndex: number): string {
  return `${chainId}-${stageIndex}`;
}

/** チェーンの現在の段階（未達成の最初の段階。全部終わっていれば最終段階）。 */
export function getChainCurrentStage(
  chain: QuestChainDef,
  save: { progress: Record<string, number>; claimed: string[] },
): QuestDef {
  for (let i = 0; i < chain.stages.length; i++) {
    const stage = chain.stages[i];
    const id = chainStageId(chain.chainId, i + 1);
    const progress = save.progress[id] ?? 0;
    if (progress < stage.target || !save.claimed.includes(id)) {
      return {
        id,
        kind: stage.kind,
        target: stage.target,
        xp: stage.xp,
        vcoins: stage.vcoins,
        label: stage.label,
        period: chain.period,
        chainId: chain.chainId,
        stageIndex: i + 1,
        stageTotal: chain.stages.length,
        chainTitle: chain.title,
      };
    }
  }
  const last = chain.stages[chain.stages.length - 1];
  return {
    id: chainStageId(chain.chainId, chain.stages.length),
    kind: last.kind,
    target: last.target,
    xp: last.xp,
    vcoins: last.vcoins,
    label: last.label,
    period: chain.period,
    chainId: chain.chainId,
    stageIndex: chain.stages.length,
    stageTotal: chain.stages.length,
    chainTitle: chain.title,
  };
}

const QUESTS_KEY = "xcord:fortnite:quests";

/** 1日に出すデイリークエスト数。 */
export const DAILY_QUEST_COUNT = 3;
/** 1週に出すウィークリークエスト数。 */
export const WEEKLY_QUEST_COUNT = 3;

interface QuestTemplate {
  kind: QuestKind;
  target: number;
  xp: number;
  vcoins: number;
  label: string;
  /** エモート報酬（任意）。受取時に unlockEmote する。 */
  emoteRewardId?: string;
}

const DAILY_POOL: QuestTemplate[] = [
  { kind: "damage", target: 500, xp: 50, vcoins: 20, label: "500ダメージ与える" },
  { kind: "kills", target: 3, xp: 50, vcoins: 20, label: "3キルする" },
  { kind: "matches", target: 1, xp: 30, vcoins: 10, label: "1試合プレイする" },
  { kind: "placement", target: 1, xp: 50, vcoins: 20, label: "トップ10に入る" },
  { kind: "survival", target: 120, xp: 40, vcoins: 15, label: "120秒生き残る" },
  { kind: "distance", target: 500, xp: 40, vcoins: 15, label: "500m移動する" },
];

const WEEKLY_POOL: QuestTemplate[] = [
  { kind: "damage", target: 3000, xp: 150, vcoins: 60, label: "3000ダメージ与える" },
  { kind: "kills", target: 10, xp: 150, vcoins: 60, label: "10キルする" },
  { kind: "placement", target: 3, xp: 150, vcoins: 60, label: "トップ10に3回入る" },
  { kind: "matches", target: 5, xp: 120, vcoins: 50, label: "5試合プレイする" },
  { kind: "survival", target: 600, xp: 120, vcoins: 50, label: "合計600秒生き残る" },
  { kind: "distance", target: 3000, xp: 120, vcoins: 50, label: "合計3000m移動する" },
];

function dateStr(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function parseDateStr(s: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}

function dateSeed(date: Date): number {
  return date.getFullYear() * 10000 + (date.getMonth() + 1) * 100 + date.getDate();
}

/**
 * 月曜始まりの週キー（その週の月曜日の YYYYMMDD）。
 * 週の判定はこの簡易計算で行う。
 */
function weekKey(date: Date): number {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = (d.getDay() + 6) % 7; // 月曜=0 … 日曜=6
  d.setDate(d.getDate() - day);
  return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
}

function questId(period: "daily" | "weekly", t: QuestTemplate): string {
  return `${period}-${t.kind}-${t.target}`;
}

function pickQuests(
  pool: QuestTemplate[],
  count: number,
  seed: number,
  period: "daily" | "weekly",
): QuestDef[] {
  const rng = mulberry32(seed);
  const shuffled = [...pool];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = shuffled[i];
    shuffled[i] = shuffled[j];
    shuffled[j] = tmp;
  }
  return shuffled.slice(0, count).map((t) => ({
    id: questId(period, t),
    kind: t.kind,
    target: t.target,
    xp: t.xp,
    vcoins: t.vcoins,
    label: t.label,
    period,
    ...(t.emoteRewardId ? { emoteRewardId: t.emoteRewardId } : {}),
  }));
}

/** 指定日のデイリークエスト 3件（決定的ローテーション）。
 * 3件のうち1件は段階連鎖「ハンターの試練」の現在の段階（2302 #2）、
 * 残り2件はプールからのランダム抽選。 */
export function getDailyQuests(date: Date = new Date()): QuestDef[] {
  const save = loadSave(date);
  const chain = QUEST_CHAINS.find((c) => c.period === "daily");
  const chained = chain ? [getChainCurrentStage(chain, save)] : [];
  return [
    ...chained,
    ...pickQuests(DAILY_POOL, DAILY_QUEST_COUNT - chained.length, dateSeed(date), "daily"),
  ];
}

/** 指定日を含む週のウィークリークエスト 3件（決定的ローテーション）。
 * 3件のうち1件は段階連鎖「レジェンドへの道」の現在の段階（2302 #2）、
 * 残り2件はプールからのランダム抽選。 */
export function getWeeklyQuests(date: Date = new Date()): QuestDef[] {
  const save = loadSave(date);
  const chain = QUEST_CHAINS.find((c) => c.period === "weekly");
  const chained = chain ? [getChainCurrentStage(chain, save)] : [];
  return [
    ...chained,
    ...pickQuests(WEEKLY_POOL, WEEKLY_QUEST_COUNT - chained.length, weekKey(date), "weekly"),
  ];
}

interface QuestSave {
  date: string;
  progress: Record<string, number>;
  claimed: string[];
}

function saveSave(save: QuestSave): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(QUESTS_KEY, JSON.stringify(save));
  } catch {
    // 保存失敗時は無視（ゲームは続行できる）。
  }
}

/**
 * 保存データを読み込む。日付が変わっていたらデイリーの進捗・受取をリセットし、
 * 週が変わっていたらウィークリーの進捗・受取もリセットする。
 */
function loadSave(today: Date): QuestSave {
  const fallback: QuestSave = {
    date: dateStr(today),
    progress: {},
    claimed: [],
  };
  if (typeof localStorage === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(QUESTS_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<QuestSave>;
    const progress: Record<string, number> = {};
    if (parsed.progress && typeof parsed.progress === "object") {
      for (const [k, v] of Object.entries(parsed.progress)) {
        if (typeof v === "number" && Number.isFinite(v) && v > 0) {
          progress[k] = Math.floor(v);
        }
      }
    }
    const claimed = Array.isArray(parsed.claimed)
      ? parsed.claimed.filter((id): id is string => typeof id === "string")
      : [];
    const save: QuestSave = {
      date: typeof parsed.date === "string" ? parsed.date : "",
      progress,
      claimed,
    };
    const todayStr = dateStr(today);
    if (save.date !== todayStr) {
      const savedDate = parseDateStr(save.date);
      const weekChanged =
        !savedDate || weekKey(savedDate) !== weekKey(today);
      // デイリーは毎日リセット。
      for (const id of Object.keys(save.progress)) {
        if (id.startsWith("daily-")) delete save.progress[id];
      }
      save.claimed = save.claimed.filter((id) => !id.startsWith("daily-"));
      // ウィークリーは週が変わったときだけリセット。
      if (weekChanged) {
        for (const id of Object.keys(save.progress)) {
          if (id.startsWith("weekly-")) delete save.progress[id];
        }
        save.claimed = save.claimed.filter(
          (id) => !id.startsWith("weekly-"),
        );
      }
      save.date = todayStr;
      saveSave(save);
    }
    return save;
  } catch {
    return fallback;
  }
}

/** 現在有効なクエスト（デイリー 3件＋ウィークリー 3件）と進捗・達成・受取状態。 */
export function getActiveQuests(date: Date = new Date()): {
  def: QuestDef;
  progress: number;
  done: boolean;
  claimed: boolean;
}[] {
  const defs = [...getDailyQuests(date), ...getWeeklyQuests(date)];
  const save = loadSave(date);
  return defs.map((def) => {
    const progress = save.progress[def.id] ?? 0;
    return {
      def,
      progress,
      done: progress >= def.target,
      claimed: save.claimed.includes(def.id),
    };
  });
}

export interface QuestMatchStats {
  kills: number;
  damageDealt: number;
  placement: number;
  survivalTime: number;
  distanceTraveled: number;
}

/** クエスト種別ごとの 1試合分の進捗量。placement はトップ10入賞回数。 */
function deltaFor(kind: QuestKind, stats: QuestMatchStats): number {
  switch (kind) {
    case "damage":
      return Math.max(0, Math.floor(stats.damageDealt));
    case "kills":
      return Math.max(0, Math.floor(stats.kills));
    case "matches":
      return 1;
    case "placement":
      return stats.placement > 0 && stats.placement <= 10 ? 1 : 0;
    case "survival":
      return Math.max(0, Math.floor(stats.survivalTime));
    case "distance":
      return Math.max(0, Math.floor(stats.distanceTraveled));
  }
}

/**
 * クエスト報酬を付与する（内部用。XP はバトルパスへ、Vコインは通貨へ）。
 * emoteRewardId があるクエストはエモートも解放する。
 * 付与したら save.claimed に入れる（呼び出し側で saveSave すること）。
 */
function grantQuestReward(def: QuestDef, save: QuestSave): void {
  if (save.claimed.includes(def.id)) return;
  addBattlePassXP(def.xp);
  addVCoins(def.vcoins);
  if (def.emoteRewardId) unlockEmote(def.emoteRewardId);
  save.claimed.push(def.id);
}

/**
 * 1試合分の戦績をクエスト進捗に加算する。
 * 新たに達成したクエストの def を返す。
 * 達成したクエストの報酬はその場で自動付与する（2302 #4：本家は
 * 達成と同時に付与され、受け取り忘れで消えることはない）。
 * 段階連鎖のクエストは現在の段階だけが進み、達成すると次の段階が
 * 次の getActiveQuests から現れる（2302 #2）。
 */
export function applyMatchToQuests(
  stats: QuestMatchStats,
  date: Date = new Date(),
): QuestDef[] {
  const active = getActiveQuests(date);
  const save = loadSave(date);
  const newlyDone: QuestDef[] = [];
  let changed = false;
  for (const q of active) {
    if (q.claimed || q.done) continue;
    const delta = deltaFor(q.def.kind, stats);
    if (delta <= 0) continue;
    const next = Math.min(q.progress + delta, q.def.target);
    if (next !== q.progress) {
      save.progress[q.def.id] = next;
      changed = true;
      if (next >= q.def.target) newlyDone.push(q.def);
    }
  }
  // 達成したクエストは報酬を自動付与する（受け取り忘れで消えない）。
  for (const def of newlyDone) {
    grantQuestReward(def, save);
    changed = true;
  }
  if (changed) saveSave(save);
  return newlyDone;
}

/**
 * クリエのセッション終了時のクエスト進捗（2302 #3）。
 * クリエにはキル・ダメージ・順位がないため、プレイ時間（生存）と
 * 試合数だけを進捗に加算する。デイリー「120秒生き残る」や
 * 「1試合プレイする」、チェーンの段階がクリエでも進む。
 */
export function applyCreativeSessionToQuests(
  playSeconds: number,
  date: Date = new Date(),
): QuestDef[] {
  return applyMatchToQuests(
    {
      kills: 0,
      damageDealt: 0,
      placement: 0,
      survivalTime: Math.max(0, Math.floor(playSeconds)),
      distanceTraveled: 0,
    },
    date,
  );
}

/**
 * クエスト報酬を受け取る。達成済み・未受取のみ true。
 * 達成時の自動付与（2302 #4）が入ったため、通常はこのボタンを使う
 * 機会はない。自動付与の導入前に達成したクエストや、保存データの
 * 取りこぼし分を受け取るための受け口として残す。
 * XP はバトルパスへ、Vコインは通貨へ加算する。
 * emoteRewardId があるクエストはエモートも解放する。
 */
export function claimQuestReward(id: string, date: Date = new Date()): boolean {
  const active = getActiveQuests(date);
  const q = active.find((a) => a.def.id === id);
  if (!q || !q.done || q.claimed) return false;
  const save = loadSave(date);
  if (save.claimed.includes(id)) return false;
  grantQuestReward(q.def, save);
  saveSave(save);
  return true;
}

/**
 * クエストのリセットまでの情報（2302 #5）。
 * デイリーは翌日 0:00（ローカル時刻）に、ウィークリーは次の月曜 0:00 に
 * 更新される。戻り値は各リセット時刻と残りミリ秒。
 */
export function getQuestResetInfo(date: Date = new Date()): {
  dailyResetAt: Date;
  dailyMsLeft: number;
  weeklyResetAt: Date;
  weeklyMsLeft: number;
} {
  const dailyResetAt = new Date(date);
  dailyResetAt.setDate(dailyResetAt.getDate() + 1);
  dailyResetAt.setHours(0, 0, 0, 0);
  const weeklyResetAt = new Date(date);
  const day = (weeklyResetAt.getDay() + 6) % 7; // 月曜=0 … 日曜=6
  weeklyResetAt.setDate(weeklyResetAt.getDate() + (7 - day));
  weeklyResetAt.setHours(0, 0, 0, 0);
  return {
    dailyResetAt,
    dailyMsLeft: Math.max(0, dailyResetAt.getTime() - date.getTime()),
    weeklyResetAt,
    weeklyMsLeft: Math.max(0, weeklyResetAt.getTime() - date.getTime()),
  };
}

/** リセットまでの残り時間の表示文（「あと5時間23分」「あと2日3時間」）。 */
export function formatResetCountdown(ms: number): string {
  const totalMinutes = Math.max(0, Math.floor(ms / 60000));
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `あと${days}日${hours}時間`;
  if (hours > 0) return `あと${hours}時間${minutes}分`;
  return `あと${minutes}分`;
}
