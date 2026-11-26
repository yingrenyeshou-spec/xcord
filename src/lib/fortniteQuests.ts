// フォートナイトのクエスト（デイリー 3件・ウィークリー 3件）。
// D班（バトルパス／クエスト／試合報酬）が管理する。
// クエスト内容は日付・週で決定的にローテーションする（同じ日は同じクエスト）。
// mulberry32（fortniteTypes.ts）で日付・週を seed にしたシャッフルを行う。
// 3件のうち1件は段階連鎖（2302 #2：デイリー「ハンターの試練」・
// ウィークリー「レジェンドへの道」。3段階。段階をクリアすると次が解放）。
// 達成したクエストの報酬はその場で自動付与する（2302 #4：受け取り忘れで
// 消えない。手動受け取りは導入前の取りこぼし分の受け口として残す）。
// 保存先: localStorage "xcord:fortnite:quests"
//   （{ date, seasonStart, seasonIndex, progress, claimed, weeklyHistory }。
//    date は最終更新日の YYYY-MM-DD）。
// 日付が変わったらデイリーをリセットする。ウィークリーは 0902 #9：
// 本家は過去の週のウィークリークエストがシーズン終了まで残り、あとからでも
// 達成できるため、週が変わっても進捗・受取記録を削除しない。週ごとの
// クエストは weeklyHistory にスナップショットとして残し、シーズン中は
// 過去週分も一覧に出す。シーズン（12週間）が終わったら新しいシーズンとして
// ウィークリーをリセットする。xcord にはシーズンの区切りがないため、
// シーズン開始日（月曜）を保存し、12週間を1シーズンとして扱う。
// パーティアシスト（1902 #3）：クエスト画面でクエストを1件だけ指定でき、
// 指定したクエストにはデュオ／スクワッドの味方ボットのキル・ダメージも
// 進捗として数える。指定は保存データの partyAssistQuestId に保持する
// （ローカル保存・再訪時に維持）。注意：本家はフィル（マッチメイキングで
// 補充された味方）を対象外としているが、xcord の味方は全員ボット＝
// フィル相当のため、これは本家より緩い簡易版になる（フレンドとの
// パーティ機能がない現状の暫定対応）。本家通りにするならまずフレンドとの
// パーティが必要。
// SSR 安全。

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
      { label: "100ダメージ与える", kind: "damage", target: 100, xp: 1000, vcoins: 5 },
      { label: "2キルする", kind: "kills", target: 2, xp: 1500, vcoins: 10 },
      { label: "トップ10に入る", kind: "placement", target: 1, xp: 2500, vcoins: 20 },
    ],
  },
  {
    chainId: "weekly-chain-legend",
    period: "weekly",
    title: "レジェンドへの道",
    stages: [
      { label: "1000ダメージ与える", kind: "damage", target: 1000, xp: 10000, vcoins: 20 },
      { label: "5キルする", kind: "kills", target: 5, xp: 15000, vcoins: 25 },
      { label: "トップ10に2回入る", kind: "placement", target: 2, xp: 20000, vcoins: 40 },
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
/**
 * 1シーズンの長さ（0902 #9）。本家はウィークリークエストがシーズン終了まで
 * 残る。xcord にはシーズンの区切りがないため、シーズン開始日（月曜）を保存し
 * ここでは 12週間を1シーズンとして扱う。シーズン終了後は新しいシーズンとして
 * ウィークリーの進捗・受取記録・履歴をリセットする。
 */
export const QUEST_SEASON_WEEKS = 12;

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
  // 0902 #8：デイリークエスト1件＝1,000 XP（本家スケール）。
  { kind: "damage", target: 500, xp: 1000, vcoins: 20, label: "500ダメージ与える" },
  { kind: "kills", target: 3, xp: 1000, vcoins: 20, label: "3キルする" },
  { kind: "matches", target: 1, xp: 1000, vcoins: 10, label: "1試合プレイする" },
  { kind: "placement", target: 1, xp: 1000, vcoins: 20, label: "トップ10に入る" },
  { kind: "survival", target: 120, xp: 1000, vcoins: 15, label: "120秒生き残る" },
  { kind: "distance", target: 500, xp: 1000, vcoins: 15, label: "500m移動する" },
];

const WEEKLY_POOL: QuestTemplate[] = [
  // 0902 #8：ウィークリークエスト1件＝20,000 XP（＝1レベルの1/4。本家値）。
  { kind: "damage", target: 3000, xp: 20000, vcoins: 60, label: "3000ダメージ与える" },
  { kind: "kills", target: 10, xp: 20000, vcoins: 60, label: "10キルする" },
  { kind: "placement", target: 3, xp: 20000, vcoins: 60, label: "トップ10に3回入る" },
  { kind: "matches", target: 5, xp: 20000, vcoins: 50, label: "5試合プレイする" },
  { kind: "survival", target: 600, xp: 20000, vcoins: 50, label: "合計600秒生き残る" },
  { kind: "distance", target: 3000, xp: 20000, vcoins: 50, label: "合計3000m移動する" },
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

/** 週キー（月曜の YYYYMMDD）→ その月曜日の Date。 */
export function weekKeyToDate(key: number): Date {
  const y = Math.floor(key / 10000);
  const m = Math.floor((key % 10000) / 100);
  const d = key % 100;
  return new Date(y, m - 1, d);
}

/** 日付に n 日足した Date。 */
function addDays(date: Date, n: number): Date {
  const d = new Date(date.getTime());
  d.setDate(d.getDate() + n);
  return d;
}

/** 週の表示ラベル（「11月24日週」）。 */
export function weekLabel(key: number): string {
  const d = weekKeyToDate(key);
  return `${d.getMonth() + 1}月${d.getDate()}日週`;
}

function questId(period: "daily" | "weekly", t: QuestTemplate, seed?: number): string {
  // 0902 #9：ウィークリーのプールクエストは週ごとに id を分ける
  // （`weekly-<週キー>-<種別>-<目標>`）。週をまたいでも過去週の進捗と
  // 衝突せず、シーズン中は過去週分がそのまま残る。段階連鎖の id は
  // シーズンを通して1本の連鎖のため週スコープにしない（別途定義）。
  if (period === "weekly" && seed !== undefined) {
    return `weekly-${seed}-${t.kind}-${t.target}`;
  }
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
    id: questId(period, t, period === "weekly" ? seed : undefined),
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

/**
 * 指定した週キー（月曜の YYYYMMDD）のウィークリークエスト 3件。
 * 3件のうち1件は段階連鎖「レジェンドへの道」の現在の段階（2302 #2）、
 * 残り2件はプールからの決定的な抽選（0902 #9：週キーで seed）。
 * 今週分は毎回ライブに計算し直す（連鎖の段階が進むため）。過去週分は
 * weeklyHistory のスナップショットを優先し、なければ決定的に再計算する
 * （この機能の導入前に過ぎた週のフォールバック。連鎖の段階は当時のものが
 * 分からないため現在の段階になる）。
 */
export function getWeeklyQuestsForWeek(
  key: number,
  date: Date = new Date(),
): QuestDef[] {
  const save = loadSave(date);
  const history = save.weeklyHistory[String(key)];
  if (history && key !== weekKey(date)) return [...history];
  const chain = QUEST_CHAINS.find((c) => c.period === "weekly");
  const chained = chain ? [getChainCurrentStage(chain, save)] : [];
  const defs = [
    ...chained,
    ...pickQuests(WEEKLY_POOL, WEEKLY_QUEST_COUNT - chained.length, key, "weekly"),
  ];
  // 今週分のスナップショットを更新する（過去週として振り返るときに使う）。
  if (key === weekKey(date)) {
    const next: QuestSave = {
      ...save,
      weeklyHistory: { ...save.weeklyHistory, [String(key)]: defs },
    };
    saveSave(next);
  }
  return defs;
}

/** 指定日を含む週のウィークリークエスト 3件（決定的ローテーション）。
 * 3件のうち1件は段階連鎖「レジェンドへの道」の現在の段階（2302 #2）、
 * 残り2件はプールからのランダム抽選。 */
export function getWeeklyQuests(date: Date = new Date()): QuestDef[] {
  return getWeeklyQuestsForWeek(weekKey(date), date);
}

/**
 * シーズン開始週から今週までの全週のウィークリークエスト（0902 #9）。
 * 過去週分も含むため、週をまたいでもやりかけのクエストが一覧に出る。
 * 段階連鎖は週をまたいで同じ id で続くため、複数週に出る場合は
 * 最初に出た週のものだけを残す（重複表示しない）。
 */
export function getAllWeeklyQuests(date: Date = new Date()): {
  weekKey: number;
  weekLabel: string;
  isCurrentWeek: boolean;
  quests: QuestDef[];
}[] {
  const save = loadSave(date);
  const seasonStart = parseDateStr(save.seasonStart) ?? weekKeyToDate(weekKey(date));
  const startKey = weekKey(seasonStart);
  const currentKey = weekKey(date);
  const seen = new Set<string>();
  const weeks: {
    weekKey: number;
    weekLabel: string;
    isCurrentWeek: boolean;
    quests: QuestDef[];
  }[] = [];
  let key = startKey;
  // シーズン長を超えた週は来ないはず（loadSave で新シーズンに切り替わる）が、
  // 念のため QUEST_SEASON_WEEKS 週で打ち切る。
  for (let i = 0; i < QUEST_SEASON_WEEKS && key <= currentKey; i++) {
    const quests = getWeeklyQuestsForWeek(key, date).filter((q) => {
      if (seen.has(q.id)) return false;
      seen.add(q.id);
      return true;
    });
    weeks.push({
      weekKey: key,
      weekLabel: weekLabel(key),
      isCurrentWeek: key === currentKey,
      quests,
    });
    key = weekKey(addDays(weekKeyToDate(key), 7));
  }
  return weeks;
}

/** シーズンの情報（0902 #9）。シーズン終了日まで過去週のクエストが残る。 */
export function getSeasonInfo(date: Date = new Date()): {
  seasonIndex: number;
  seasonStart: Date;
  seasonEnd: Date;
  weeksLeft: number;
} {
  const save = loadSave(date);
  const seasonStart = parseDateStr(save.seasonStart) ?? weekKeyToDate(weekKey(date));
  const seasonEnd = addDays(seasonStart, QUEST_SEASON_WEEKS * 7);
  const weeksLeft = Math.max(
    0,
    Math.ceil((seasonEnd.getTime() - date.getTime()) / (7 * 24 * 60 * 60 * 1000)),
  );
  return { seasonIndex: save.seasonIndex, seasonStart, seasonEnd, weeksLeft };
}

/**
 * パーティアシストに指定中のクエストの id（1902 #3）。未指定は null。
 * 指定したクエストは1件だけで、デュオ／スクワッドの味方ボットの
 * キル・ダメージも進捗に数える（applyMatchToQuests・previewQuestProgress）。
 * 保存された id が現在有効なクエストでなくなっていたら（日替わり・
 * シーズン切替などで一覧から消えた場合）未指定扱いにする。
 * 注意：本家はフィル（マッチメイキングで補充された味方）を対象外として
 * いるが、xcord の味方は全員ボット＝フィル相当のため、これは本家より
 * 緩い簡易版になる（フレンドとのパーティ機能がない現状の暫定対応）。
 */
export function getPartyAssistQuestId(date: Date = new Date()): string | null {
  const save = loadSave(date);
  const id = save.partyAssistQuestId;
  if (!id) return null;
  const active = getActiveQuests(date);
  return active.some((q) => q.def.id === id) ? id : null;
}

/**
 * パーティアシストの指定・解除・切替（1902 #3）。
 * id を渡すとそのクエストをアシスト対象にする（既に別のクエストを指定
 * していても置き換える。指定できるのは1件だけ）。null を渡すと解除する。
 * 有効なクエスト（現在の一覧にあるもの）以外は指定できず false を返す。
 * 指定はローカルに保存し、再訪時に維持される。
 */
export function setPartyAssistQuestId(
  id: string | null,
  date: Date = new Date(),
): boolean {
  if (id !== null) {
    const active = getActiveQuests(date);
    if (!active.some((q) => q.def.id === id)) return false;
  }
  const save = loadSave(date);
  save.partyAssistQuestId = id;
  saveSave(save);
  return true;
}

interface QuestSave {
  date: string;
  /** シーズン開始日（月曜）の YYYY-MM-DD。 */
  seasonStart: string;
  /** シーズン番号（1始まり。シーズン終了で +1）。 */
  seasonIndex: number;
  progress: Record<string, number>;
  claimed: string[];
  /** 週ごとのウィークリークエストのスナップショット（週キー → def 配列）。 */
  weeklyHistory: Record<string, QuestDef[]>;
  /**
   * パーティアシストに指定したクエストの id（1902 #3）。1件だけ。
   * 未指定は null。指定はローカルに保存し、再訪時に維持される。
   */
  partyAssistQuestId: string | null;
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
 * 保存データを読み込む。日付が変わっていたらデイリーの進捗・受取をリセットする。
 * ウィークリーは 0902 #9：週が変わっても進捗・受取記録を削除しない
 * （シーズン終了まで残る）。シーズン（シーズン開始日から12週間）が
 * 終わっていたら新しいシーズンとしてウィークリーをリセットする。
 * 旧形式（シーズン情報なし・週スコープなしのウィークリー id）の保存データは
 * 移行する：旧ウィークリーの進捗・受取は保存日の週のものとして週スコープ
 * 付き id に付け替え、連鎖の進捗はそのまま残す。
 */
function loadSave(today: Date): QuestSave {
  const todayMonday = weekKeyToDate(weekKey(today));
  const fallback: QuestSave = {
    date: dateStr(today),
    seasonStart: dateStr(todayMonday),
    seasonIndex: 1,
    progress: {},
    claimed: [],
    weeklyHistory: {},
    partyAssistQuestId: null,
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
    let claimed = Array.isArray(parsed.claimed)
      ? parsed.claimed.filter((id): id is string => typeof id === "string")
      : [];
    const weeklyHistory: Record<string, QuestDef[]> = {};
    if (parsed.weeklyHistory && typeof parsed.weeklyHistory === "object") {
      for (const [k, v] of Object.entries(parsed.weeklyHistory)) {
        if (Array.isArray(v)) {
          weeklyHistory[k] = v.filter(
            (q): q is QuestDef =>
              !!q && typeof q === "object" && typeof (q as QuestDef).id === "string",
          );
        }
      }
    }
    // シーズン開始日：保存されていなければ保存日の週の月曜から始める。
    const savedDate = parseDateStr(typeof parsed.date === "string" ? parsed.date : "");
    let seasonStart = parseDateStr(
      typeof parsed.seasonStart === "string" ? parsed.seasonStart : "",
    );
    if (!seasonStart) {
      seasonStart = savedDate
        ? weekKeyToDate(weekKey(savedDate))
        : todayMonday;
    }
    let seasonIndex =
      typeof parsed.seasonIndex === "number" &&
      Number.isInteger(parsed.seasonIndex) &&
      parsed.seasonIndex >= 1
        ? parsed.seasonIndex
        : 1;
    const save: QuestSave = {
      date: typeof parsed.date === "string" ? parsed.date : "",
      seasonStart: dateStr(seasonStart),
      seasonIndex,
      progress,
      claimed,
      weeklyHistory,
      partyAssistQuestId:
        typeof parsed.partyAssistQuestId === "string"
          ? parsed.partyAssistQuestId
          : null,
    };
    // 旧形式の移行：週スコープなしのウィークリー id（`weekly-<種別>-<目標>`）
    // は保存日の週のものとして週スコープ付き id に付け替える。連鎖の id
    // （`weekly-chain-legend-N`）はシーズン通しの連鎖のため付け替えない。
    const savedWeekKey = savedDate ? weekKey(savedDate) : weekKey(today);
    const migrateId = (id: string): string => {
      if (!id.startsWith("weekly-")) return id;
      if (id.startsWith("weekly-chain-")) return id;
      if (/^weekly-\d{8}-/.test(id)) return id;
      return id.replace(/^weekly-/, `weekly-${savedWeekKey}-`);
    };
    let migrated = false;
    for (const id of Object.keys(save.progress)) {
      const next = migrateId(id);
      if (next !== id) {
        save.progress[next] = save.progress[id];
        delete save.progress[id];
        migrated = true;
      }
    }
    const nextClaimed = save.claimed.map(migrateId);
    if (nextClaimed.some((id, i) => id !== save.claimed[i])) {
      save.claimed = nextClaimed;
      migrated = true;
    }
    // 履歴スナップショット内の旧 id も同じ付け替えをする。
    for (const [k, defs] of Object.entries(save.weeklyHistory)) {
      for (const def of defs) {
        const next = migrateId(def.id);
        if (next !== def.id) {
          def.id = next;
          migrated = true;
        }
      }
    }
    // シーズン終了判定：シーズン開始日から12週間が過ぎていたら新シーズン。
    // ウィークリーの進捗・受取記録・履歴をリセットし、シーズン番号を進める。
    const seasonEnd = addDays(seasonStart, QUEST_SEASON_WEEKS * 7);
    let seasonReset = false;
    if (today.getTime() >= seasonEnd.getTime()) {
      for (const id of Object.keys(save.progress)) {
        if (id.startsWith("weekly-")) delete save.progress[id];
      }
      save.claimed = save.claimed.filter((id) => !id.startsWith("weekly-"));
      save.weeklyHistory = {};
      seasonStart = todayMonday;
      save.seasonStart = dateStr(seasonStart);
      seasonIndex += 1;
      save.seasonIndex = seasonIndex;
      seasonReset = true;
    }
    const todayStr = dateStr(today);
    if (save.date !== todayStr) {
      // デイリーは毎日リセット。
      for (const id of Object.keys(save.progress)) {
        if (id.startsWith("daily-")) delete save.progress[id];
      }
      save.claimed = save.claimed.filter((id) => !id.startsWith("daily-"));
      save.date = todayStr;
      saveSave(save);
    } else if (migrated || seasonReset) {
      saveSave(save);
    }
    return save;
  } catch {
    return fallback;
  }
}

/** 現在有効なクエスト（デイリー 3件＋ウィークリー：今週 3件＋過去週分）と進捗・達成・受取状態。
 * 0902 #9：過去週のウィークリーもシーズン終了まで有効なため、シーズン開始週
 * から今週までの全週分を出す（段階連鎖は週をまたいで同じ id で続くので重複を除く）。
 * 試合の進捗は今週分と過去週分の両方に加算される（遅れての達成が可能）。 */
export function getActiveQuests(date: Date = new Date()): {
  def: QuestDef;
  progress: number;
  done: boolean;
  claimed: boolean;
}[] {
  const weeklyDefs = getAllWeeklyQuests(date).flatMap((w) => w.quests);
  const defs = [...getDailyQuests(date), ...weeklyDefs];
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
  /**
   * パーティアシスト（1902 #3）：デュオ／スクワッドの味方ボットの
   * キル数・与ダメージの合計。指定したクエスト（アシスト対象）にだけ
   * 自分の数値に加算して進捗を数える。未指定は 0 扱い。
   * 注意：本家はフィル（マッチメイキングで補充された味方）を対象外と
   * しているが、xcord の味方は全員ボット＝フィル相当のため、これは
   * 本家より緩い簡易版になる（フレンドとのパーティ機能がない現状の
   * 暫定対応）。
   */
  teammateKills?: number;
  /** パーティアシスト用の味方ボットの与ダメージ合計（上記と同じ扱い）。 */
  teammateDamageDealt?: number;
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
 * パーティアシスト対象のクエスト用の実効戦績（1902 #3）。
 * アシスト対象のクエストだけ、自分のキル・ダメージに味方ボットの
 * キル・ダメージを加算する。順位・生存時間・移動距離・試合数は
 * 味方の分を数えない（本家もキル・ダメージ系が対象の中心で、
 * 順位などは自分の戦績で決まるため）。
 */
function effectiveStatsFor(
  questId: string,
  assistId: string | null,
  stats: QuestMatchStats,
): QuestMatchStats {
  if (questId !== assistId) return stats;
  return {
    ...stats,
    kills:
      stats.kills + Math.max(0, Math.floor(stats.teammateKills ?? 0)),
    damageDealt:
      stats.damageDealt + Math.max(0, stats.teammateDamageDealt ?? 0),
  };
}

/**
 * 1試合分の戦績をクエスト進捗に加算する。
 * 新たに達成したクエストの def を返す。
 * 達成したクエストの報酬はその場で自動付与する（2302 #4：本家は
 * 達成と同時に付与され、受け取り忘れで消えることはない）。
 * 段階連鎖のクエストは現在の段階だけが進み、達成すると次の段階が
 * 次の getActiveQuests から現れる（2302 #2）。
 * パーティアシスト（1902 #3）：指定したクエストには味方ボットの
 * キル・ダメージも加算する。
 */
export function applyMatchToQuests(
  stats: QuestMatchStats,
  date: Date = new Date(),
): QuestDef[] {
  const active = getActiveQuests(date);
  const save = loadSave(date);
  const assistId = getPartyAssistQuestId(date);
  const newlyDone: QuestDef[] = [];
  let changed = false;
  for (const q of active) {
    if (q.claimed || q.done) continue;
    const delta = deltaFor(
      q.def.kind,
      effectiveStatsFor(q.def.id, assistId, stats),
    );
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
 * 試合中のクエスト進捗プレビュー（1502 #7・方式(a)）。
 * 現在の戦績 stats から各クエストの「この試合の進捗を加えた場合の進捗・
 * 達成可否」を計算するだけの純粋関数。保存・XP付与は一切しない
 * （付与は従来通り試合終了時の applyMatchToQuests が1回だけ行う）。
 * そのため試合中にこの関数を毎フレーム呼んでも二重付与は起きない。
 * 注意：
 * - "matches" は試合が終わるまで加算されない（試合開始直後に達成扱いに
 *   なるのを防ぐため、プレビューでは delta 0 とする）。
 * - "placement" は呼び出し側が渡す stats.placement に依存する。試合中は
 *   生存者数（＝現在の順位の上限）を渡すと、トップ10確定の瞬間に達成扱い
 *   になる（生存者10人なら最悪でも10位のため正しい）。
 * - 既に達成済み（done）・受取済み（claimed）のクエストは newlyDone に
 *   ならない。呼び出し側は newlyDone の id を通知済み集合で管理し、
 *   達成の瞬間に1回だけトースト＋達成音を出すこと。
 */
export function previewQuestProgress(
  stats: QuestMatchStats,
  date: Date = new Date(),
): {
  def: QuestDef;
  progress: number;
  previewProgress: number;
  done: boolean;
  previewDone: boolean;
  newlyDone: boolean;
}[] {
  const active = getActiveQuests(date);
  // パーティアシスト（1902 #3）：プレビューでも指定クエストには味方ボット
  // のキル・ダメージを加算する（試合終了時の applyMatchToQuests と同じ扱い）。
  const assistId = getPartyAssistQuestId(date);
  return active.map((q) => {
    // matches は試合終了時にしか確定しないためプレビューでは進めない。
    const delta =
      q.def.kind === "matches"
        ? 0
        : deltaFor(
            q.def.kind,
            effectiveStatsFor(q.def.id, assistId, stats),
          );
    const previewProgress = Math.min(
      q.progress + Math.max(0, delta),
      q.def.target,
    );
    const previewDone = previewProgress >= q.def.target;
    return {
      def: q.def,
      progress: q.progress,
      previewProgress,
      done: q.done,
      previewDone,
      newlyDone: !q.done && !q.claimed && previewDone,
    };
  });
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
 * 新しいクエストが追加される。0902 #9：ウィークリーは追加されるだけで、
 * 過去週分はシーズン終了まで消えない。戻り値は各追加時刻と残りミリ秒。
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
