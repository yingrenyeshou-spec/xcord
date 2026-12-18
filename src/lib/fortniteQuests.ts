// フォートナイトのクエスト（デイリー 3件・ウィークリー 週ごと・シーズン限定クエスト）。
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
import { addBattlePassXP, addSuperchargePool } from "./fortniteBattlePass";
import { addVCoins } from "./fortniteCurrency";
import { unlockEmote } from "./fortniteEmotes";
import { GADGETS, unlockGadget, unlockSpray } from "./fortniteCosmetics";

export type QuestKind =
  | "damage"
  | "kills"
  | "matches"
  | "placement"
  | "distance"
  | "survival"
  /**
   * イベント駆動の進捗種別（26巡 BP-14・BP-16）。試合終了時の
   * applyMatchToQuests では進まない（deltaFor は 0 を返す）。
   * エンジン側が recordQuestEvent / recordPoiVisit で都度記録する。
   * - legendaryPickup：レジェンダリー武器の拾得（BP-14）。
   * - longRangeHit：50m超からのヒット（BP-14）。
   * - poiVisit：ネームドロケーションの発見（BP-14）。
   * - mapShard：キャプテンのマップの欠片の拾得（BP-16a）。
   * - chestOpened：宝箱の開封（BP-16b）。
   */
  | "legendaryPickup"
  | "longRangeHit"
  | "poiVisit"
  | "mapShard"
  | "chestOpened";

export interface QuestDef {
  id: string;
  kind: QuestKind;
  target: number;
  xp: number;
  vcoins: number;
  label: string;
  /** 期間。"season"＝シーズン限定クエスト（BP-14・BP-16。固定シーズン中だけ有効）。 */
  period: "daily" | "weekly" | "season";
  /**
   * エモート報酬（任意）。設定されたクエストは受取時にそのエモートも解放する。
   * 現在のプールには設定されていない（将来のクエストで使うための受け口）。
   */
  emoteRewardId?: string;
  /**
   * スプレー報酬（任意）。設定されたクエストは受取時にそのスプレーも解放する。
   * BP-14・BP-16 のシーズン限定クエストで使う。
   */
  sprayRewardId?: string;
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
/**
 * 1週に出すウィークリークエスト数。
 * BP-13（26巡）：3→6 に増やした。週3件ではシーズン通算で最大13件に
 * しかならず、キャプテンX（24件）に届かない。本家は1バッチ5〜7件。
 * BP-49（2026-12-08 C班・Infinite S1）：6→8 に増やした。本家は週8件。
 * 週8件なら 5週×7件（連鎖を除く週スコープ分）＋連鎖3件＝38件で24件に届く。
 * 増やす前の週のスナップショットは getWeeklyQuestsForWeek が補う。
 * BP-52（2026-12-11 181巡）：Infinite S1 は週ごとに件数が違う。
 * Week 1＝8件、Week 2＝5件（本家）。Week 2 は getWeeklyQuestCount が 5 を
 * 返す。WEEKLY_QUEST_COUNT は Week 1・Week 3 以降の既定値（8件）。
 */
export const WEEKLY_QUEST_COUNT = 8;
/**
 * BP-49（2026-12-08 C班・Infinite S1）：ウィークリークエスト1件＝10,000 XP。
 * Treasure Hunters 時代は 20,000 XP だったが、Infinite S1 で半減した。
 * 週合計は Week 1：8件×10,000 XP＋ボーナスゴール 20,000 XP×2＝120,000 XP（＝1.5レベル）。
 * Week 2：5件×10,000 XP＋ボーナス 40,000 XP＝90,000 XP（getWeeklyPoolXpTotal 参照）。
 */
export const WEEKLY_QUEST_XP = 10000;
/** BP-49：ウィークリー・ボーナスゴールの XP（Week 1 の 1・3件目完了で各＋20,000 XP）。 */
export const WEEKLY_BONUS_GOAL_XP = 20000;
/**
 * BP-49：ウィークリー・ボーナスゴールの XP 付与しきい値（その週の完了件数）。
 * Week 1（既定値）の 1・3件目。Week 2 は [1, 2] になる
 * （getWeeklyBonusMilestones・BP-51 参照）。
 */
export const WEEKLY_BONUS_GOAL_XP_MILESTONES: readonly number[] = [1, 3];
/**
 * BP-49：ウィークリー・ボーナスゴールのアイテム付与しきい値（その週の完了件数）。
 * Week 1（既定値）の 5件目。Week 2 は 3件目になる
 * （getWeeklyBonusMilestones・BP-51 参照）。
 */
export const WEEKLY_BONUS_GOAL_ITEM_MILESTONE = 5;
/**
 * BP-52（2026-12-11 181巡）：Infinite S1 のシーズン開始週（2026-12-07）
 * からの経過週数。Infinite S1 のシーズンでなければ null を返す。
 * BP-51 の getWeeklyBonusMilestones から週判定を切り出した共通ヘルパー
 * （判定ロジックは BP-51 と同一）。
 */
function infiniteS1WeeksSinceStart(
  key: number,
  date: Date = new Date(),
): number | null {
  const save = loadSave(date);
  const seasonStart =
    parseDateStr(save.seasonStart) ?? weekKeyToDate(weekKey(date));
  if (dateStr(seasonStart) !== POST_FIXED_SEASON_START_ISO) return null;
  const startKey = weekKey(firstMondayOnOrAfter(seasonStart));
  return Math.round(
    (weekKeyToDate(key).getTime() - weekKeyToDate(startKey).getTime()) /
      (7 * 24 * 60 * 60 * 1000),
  );
}

/**
 * BP-51（2026-12-11 178巡）：週ごとのウィークリー・ボーナスゴールの
 * しきい値（その週の完了件数）。
 * 本家 Infinite S1：Week 1 は 1件目・3件目で各 ＋20,000 XP、5件目で
 * Portable Extractor（1・3・5件目説）。Week 2 は 1件目・2件目で各
 * ＋20,000 XP、3件目で Portable Extractor（1・2・3件目説。
 * fninfinite.com 2026-12-11「Week 2 lowers the Portable Extractor
 * threshold from 5 quests (Week 1) to 3 quests」）。
 * Week 3 以降は未発表のため Week 1 と同じ 1・3・5件目を既定値とする（暫定）。
 * 週の判定は Infinite S1 のシーズン開始週（2026-12-07）からの経過週数で行う。
 */
export function getWeeklyBonusMilestones(
  key: number,
  date: Date = new Date(),
): { xp: readonly number[]; item: number } {
  // Infinite S1（2026-12-07 開始）の Week 2（20261214 週）だけ 1・2・3件目。
  if (infiniteS1WeeksSinceStart(key, date) === 1) {
    return { xp: [1, 2], item: 3 };
  }
  return { xp: WEEKLY_BONUS_GOAL_XP_MILESTONES, item: WEEKLY_BONUS_GOAL_ITEM_MILESTONE };
}

/**
 * BP-52（2026-12-11 181巡）：その週に出すウィークリークエスト数。
 * 本家 Infinite S1：Week 1＝8件（dexerto・games.gg・theclick.gg の3媒体一致）、
 * Week 2＝5件（fninfinite.com「five 10,000 XP challenges」）。
 * Week 3 以降は未発表のため Week 1 と同じ 8件を既定値とする（暫定。
 * BP-51 のボーナスゴール既定値と同じ方針。出典が得られたら別ラウンドで対応）。
 * Week 1＝8件がシーズン初週のフルセット、Week 2＝5件が減った週という
 * 本家の週ごとの仕様に合わせる。既定値を 8件にする理由：BP-51 と同じく
 * Week 1 を基準にすること、シーズン通算のキャプテンX（24件）到達計算が
 * 週8件前提で組まれていること（BP-49 の 5週×7件＋連鎖3件＝38件）。
 */
export function getWeeklyQuestCount(
  key: number,
  date: Date = new Date(),
): number {
  // Infinite S1（2026-12-07 開始）の Week 2（20261214 週）だけ 5件。
  if (infiniteS1WeeksSinceStart(key, date) === 1) {
    return 5;
  }
  return WEEKLY_QUEST_COUNT;
}
/**
 * BP-50（2026-12-10 171巡）：週のボーナスゴールでもらえるギズモ。本家は
 * Portable Extractor（games.gg・dexerto・gamesnews.gg で確定）。
 * BP-49 実装時は中身が未特定で既存スプレー「ゴールデンスター」で
 * 代用していたが、本巡で確定したため付け替える。
 * BP-51：付与されるのは Week 1 は 5件目完了、Week 2 は 3件目完了。
 */
export const WEEKLY_BONUS_GOAL_ITEM_GADGET_ID = "gadget-portable-extractor";
/**
 * BP-43（2026-12-08 C班・Infinite S1）：その日の初回デイリー完了で ＋20,000 XP。
 * Treasure Hunters 時代の「25,000 XP×3段階」とは構造が違う。
 * Infinite S1 では初回1回だけのボーナスになる。
 */
export const DAILY_FIRST_BONUS_XP = 20000;
/**
 * 1シーズンの長さ（0902 #9）。本家はウィークリークエストがシーズン終了まで
 * 残る。xcord にはシーズンの区切りがないため、シーズン開始日（月曜）を保存し
 * ここでは 12週間を1シーズンとして扱う。シーズン終了後は新しいシーズンとして
 * ウィークリーの進捗・受取記録・履歴をリセットする。
 */
export const QUEST_SEASON_WEEKS = 12;

// ---- BP-11（2026-11-28 21巡）：本家 Treasure Hunters の固定シーズン ----
// 従来は初回プレイ時の月曜から12週間の rolling シーズンだったが、本家は
// 固定シーズン（2026-11-01〜12-05、パス報酬期限 12-04）のため寄せる。
// シーズン番号は xcord 独自の番号で、固定シーズンを 3 とする。
// 固定シーズン終了後の最初のシーズンは 2026-12-07（月曜）開始・番号 4。
/** 固定シーズン Treasure Hunters の開始日（2026-11-01・日曜）。 */
export const FIXED_SEASON_START_ISO = "2026-11-01";
/** 固定シーズン Treasure Hunters の終了日（2026-12-05・土曜）。 */
export const FIXED_SEASON_END_ISO = "2026-12-05";
/** 固定シーズンのバトルパス報酬期限（2026-12-04）。 */
export const FIXED_SEASON_PASS_DEADLINE_ISO = "2026-12-04";
/** 固定シーズンのシーズン番号（xcord 独自の番号）。 */
export const FIXED_SEASON_INDEX = 3;
/** 固定シーズン終了後の最初のシーズン開始日（2026-12-07・月曜）。 */
export const POST_FIXED_SEASON_START_ISO = "2026-12-07";

/** 指定日以降の最初の月曜日（指定日が月曜ならその日）。 */
export function firstMondayOnOrAfter(date: Date): Date {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = (d.getDay() + 6) % 7; // 月曜=0 … 日曜=6
  if (day !== 0) d.setDate(d.getDate() + (7 - day));
  return d;
}

/**
 * 指定日の「今日のシーズン」（開始日・番号）を返す（BP-11・21巡）。
 * - 固定シーズン期間中（2026-11-01〜12-05）：開始 11/1・番号 3。
 * - 固定シーズン終了後：2026-12-07 開始の12週間を番号 4 とし、
 *   以降は12週間ごとに番号を進める。
 * - 固定シーズン開始前：今日の週の月曜・番号 1（rolling 時代の
 *   新規プレイヤーと同じ扱い。保存された rolling シーズンがある
 *   場合は呼び出し側が保存値を優先する）。
 */
export function fixedSeasonFor(today: Date): { start: Date; index: number } {
  const fixedStart = parseDateStr(FIXED_SEASON_START_ISO) as Date;
  const fixedEnd = parseDateStr(FIXED_SEASON_END_ISO) as Date;
  const dayAfterEnd = addDays(fixedEnd, 1);
  if (today.getTime() >= fixedStart.getTime() && today.getTime() < dayAfterEnd.getTime()) {
    return { start: fixedStart, index: FIXED_SEASON_INDEX };
  }
  if (today.getTime() >= dayAfterEnd.getTime()) {
    const anchor = parseDateStr(POST_FIXED_SEASON_START_ISO) as Date;
    const seasonMs = QUEST_SEASON_WEEKS * 7 * 24 * 60 * 60 * 1000;
    const blocks = Math.max(
      0,
      Math.floor((today.getTime() - anchor.getTime()) / seasonMs),
    );
    return {
      start: addDays(anchor, blocks * QUEST_SEASON_WEEKS * 7),
      index: FIXED_SEASON_INDEX + 1 + blocks,
    };
  }
  return { start: weekKeyToDate(weekKey(today)), index: 1 };
}

/** 指定日が固定シーズン期間中（2026-11-01〜12-05）かどうか。 */
export function isInFixedSeason(date: Date): boolean {
  const fixedStart = parseDateStr(FIXED_SEASON_START_ISO) as Date;
  const fixedEnd = parseDateStr(FIXED_SEASON_END_ISO) as Date;
  return (
    date.getTime() >= fixedStart.getTime() &&
    date.getTime() < addDays(fixedEnd, 1).getTime()
  );
}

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
  // BP-49（2026-12-08 C班・Infinite S1）：ウィークリークエスト1件＝10,000 XP。
  // Treasure Hunters 時代は 20,000 XP だったが、Infinite S1 で半減した。
  { kind: "damage", target: 3000, xp: 10000, vcoins: 60, label: "3000ダメージ与える" },
  { kind: "kills", target: 10, xp: 10000, vcoins: 60, label: "10キルする" },
  { kind: "placement", target: 3, xp: 10000, vcoins: 60, label: "トップ10に3回入る" },
  { kind: "matches", target: 5, xp: 10000, vcoins: 50, label: "5試合プレイする" },
  { kind: "survival", target: 600, xp: 10000, vcoins: 50, label: "合計600秒生き残る" },
  { kind: "distance", target: 3000, xp: 10000, vcoins: 50, label: "合計3000m移動する" },
  // BP-13（26巡）：週6件化にあわせてプールを6種→12種に拡充する。
  // BP-49（2026-12-08 C班）：週8件化でも 1週の抽選は 7件のため 12種で足りる。
  // （kind, target）の組み合わせはすべて一意にすること（同じ組み合わせが
  // 2つあると週スコープ付き id が衝突し、重複除去で週の件数が減る）。
  { kind: "damage", target: 1500, xp: 10000, vcoins: 50, label: "1500ダメージ与える" },
  { kind: "kills", target: 5, xp: 10000, vcoins: 50, label: "5キルする" },
  { kind: "placement", target: 1, xp: 10000, vcoins: 60, label: "トップ10に1回入る" },
  { kind: "matches", target: 3, xp: 10000, vcoins: 50, label: "3試合プレイする" },
  { kind: "survival", target: 300, xp: 10000, vcoins: 50, label: "合計300秒生き残る" },
  { kind: "distance", target: 1500, xp: 10000, vcoins: 50, label: "合計1500m移動する" },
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
  /**
   * 週スコープ付き id に使う seed（省略時は seed と同じ）。過去週の
   * スナップショット補完（BP-13）ではシャッフル seed と週キーを
   * 分けるため、id には週キーを渡す。
   */
  idSeed?: number,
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
    id: questId(period, t, period === "weekly" ? (idSeed ?? seed) : undefined),
    kind: t.kind,
    target: t.target,
    xp: t.xp,
    vcoins: t.vcoins,
    label: t.label,
    period,
    ...(t.emoteRewardId ? { emoteRewardId: t.emoteRewardId } : {}),
  }));
}

/**
 * BP-19（2026-11-29 31巡）：逃したデイリークエストの XP を合計する
 * （スーパーチャージプールへの加算用。loadSave の日替わりリセットで、
 * 消える前に呼ぶこと）。
 * 最終プレイ日（fromDate）から今日の前日まで、1日ずつその日の
 * デイリー3件（連鎖1件＋プール2件）の XP を合計する。受取済みのものは
 * 最終プレイ日分だけ除く（受取記録があるのは最終プレイ日の分だけ。
 * 遊んでいない日の分は全件が逃した扱い。デイリーの id は日付に依存
 * しないため、日をまたいで同じ id のクエストが出ても、最終プレイ日
 * 以外の日では受取済みとみなさない）。
 * 連鎖クエストはその時点の現在の段階を使う。遊んでいない日には段階が
 * 進まないため、最終プレイ日時点の段階をそのまま全日に適用する
 * （設計値）。連鎖を全段階終えている場合は、遊んでいない日には連鎖
 * クエストは出ない扱いにする（最終プレイ日分は受取済みチェックで除く）。
 * 365日を超える隔たりは直近365日分だけ数える（壊れた保存日の暴走防止）。
 */
function missedDailyXpForSupercharge(
  save: QuestSave,
  fromDate: Date,
  toDate: Date,
): number {
  const chain = QUEST_CHAINS.find((c) => c.period === "daily");
  const chainStage = chain ? getChainCurrentStage(chain, save) : null;
  const chainComplete = chain
    ? chain.stages.every((st, i) => {
        const id = chainStageId(chain.chainId, i + 1);
        return (save.progress[id] ?? 0) >= st.target && save.claimed.includes(id);
      })
    : true;
  const start = new Date(fromDate.getFullYear(), fromDate.getMonth(), fromDate.getDate());
  const end = new Date(toDate.getFullYear(), toDate.getMonth(), toDate.getDate());
  let total = 0;
  let day = start;
  let guard = 0;
  while (day.getTime() < end.getTime() && guard < 365) {
    guard += 1;
    const isLastPlayedDay = day.getTime() === start.getTime();
    const stage = isLastPlayedDay ? chainStage : chainComplete ? null : chainStage;
    const defs = [
      ...(stage ? [stage] : []),
      ...pickQuests(
        DAILY_POOL,
        DAILY_QUEST_COUNT - (stage ? 1 : 0),
        dateSeed(day),
        "daily",
      ),
    ];
    for (const def of defs) {
      if (isLastPlayedDay && save.claimed.includes(def.id)) continue;
      total += def.xp;
    }
    day = addDays(day, 1);
  }
  return total;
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
 * 指定した週キー（月曜の YYYYMMDD）のウィークリークエスト（週ごとの件数。
 * BP-52：Week 1＝8件、Week 2＝5件、Week 3 以降は既定値 8件）。
 * そのうち1件は段階連鎖「レジェンドへの道」の現在の段階（2302 #2）、
 * 残りはプールからの決定的な抽選（0902 #9：週キーで seed）。
 * 今週分は毎回ライブに計算し直す（連鎖の段階が進むため）。過去週分は
 * weeklyHistory のスナップショットを優先し、なければ決定的に再計算する
 * （この機能の導入前に過ぎた週のフォールバック。連鎖の段階は当時のものが
 * 分からないため現在の段階になる）。
 * BP-13（26巡）：週クエスト数を 3→6 に増やしたため、増やす前の
 * スナップショット（3件）には不足分をプールから決定的に補う。既存の
 * 2件＋連鎖はそのまま残し、未使用の（種別・目標）だけを足す。補った
 * スナップショットは保存し直す。これがないと既存プレイヤーは過去週が
 * 2件のままで、シーズン通算が 19件止まりになりキャプテンX（24件）に
 * 届かない（補完あり：5週×5件＋連鎖3件＝28件）。
 * BP-49（2026-12-08 C班）：週8件化にあわせて補完の上限も 8件になる。
 * 6件時代のスナップショットは不足分を同じ要領で 8件まで補う。
 * 補完ありのシーズン通算は 5週×7件＋連鎖3件＝38件で、キャプテンX
 * （24件）には補完なし（6件スナップショットのまま：5週×5件＋連鎖3件
 * ＝28件）でも届く。マイルストーン自体は変更なし。
 * BP-52（2026-12-11 181巡）：件数は週ごとに変わる（Week 2＝5件）。
 * 修正前に生成された Week 2 のスナップショットが 8件ある場合は先頭 5件に
 * 絞る（付与済みの XP・ボーナスは取り消さない）。
 */
export function getWeeklyQuestsForWeek(
  key: number,
  date: Date = new Date(),
): QuestDef[] {
  const save = loadSave(date);
  const count = getWeeklyQuestCount(key, date);
  const history = save.weeklyHistory[String(key)];
  if (history && key !== weekKey(date)) {
    if (history.length >= count) return [...history].slice(0, count);
    const used = new Set(history.map((q) => `${q.kind}-${q.target}`));
    const extra = pickQuests(
      WEEKLY_POOL.filter((t) => !used.has(`${t.kind}-${t.target}`)),
      count - history.length,
      key + 7919,
      "weekly",
      key,
    );
    const defs = [...history, ...extra];
    const next: QuestSave = {
      ...save,
      weeklyHistory: { ...save.weeklyHistory, [String(key)]: defs },
    };
    saveSave(next);
    return defs;
  }
  const chain = QUEST_CHAINS.find((c) => c.period === "weekly");
  const chained = chain ? [getChainCurrentStage(chain, save)] : [];
  const defs = [
    ...chained,
    ...pickQuests(WEEKLY_POOL, count - chained.length, key, "weekly"),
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

/** 指定日を含む週のウィークリークエスト（週ごとの件数。BP-52：Week 1＝8件・
 * Week 2＝5件。決定的ローテーション）。
 * そのうち1件は段階連鎖「レジェンドへの道」の現在の段階（2302 #2）、
 * 残りはプールからのランダム抽選。 */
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
  // シーズン開始週は「開始日以降の最初の月曜」の週。開始日が月曜なら
  // その週、固定シーズンの開始日（11/1・日曜）なら翌月曜（11/2）の週から。
  const startKey = weekKey(firstMondayOnOrAfter(seasonStart));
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
  /** バトルパスの報酬期限（固定シーズンのみ。無いときは null）。 */
  passDeadline: Date | null;
} {
  const save = loadSave(date);
  const seasonStart = parseDateStr(save.seasonStart) ?? weekKeyToDate(weekKey(date));
  // BP-11（2026-11-28 21巡）：固定シーズンの終了日は 2026-12-05
  // （開始＋84日＝2026-01-24 ではない）。パス報酬期限は 2026-12-04。
  const isFixed = dateStr(seasonStart) === FIXED_SEASON_START_ISO;
  const seasonEnd = isFixed
    ? (parseDateStr(FIXED_SEASON_END_ISO) as Date)
    : addDays(seasonStart, QUEST_SEASON_WEEKS * 7);
  const weeksLeft = Math.max(
    0,
    Math.ceil((seasonEnd.getTime() - date.getTime()) / (7 * 24 * 60 * 60 * 1000)),
  );
  return {
    seasonIndex: save.seasonIndex,
    seasonStart,
    seasonEnd,
    weeksLeft,
    passDeadline: isFixed ? parseDateStr(FIXED_SEASON_PASS_DEADLINE_ISO) : null,
  };
}

/**
 * ウィークリークエストの通算達成数（BP-7・21巡。キャプテンXトラック用）。
 * 今シーズンの受取済みウィークリークエスト（週スコープ付き id と
 * 段階連鎖 `weekly-chain-legend-N`）の件数を数える。デイリーは数えない。
 * シーズンが切り替わると loadSave が受取記録をリセットするため、
 * 常に今シーズン分の件数になる。
 */
export function getWeeklyCompletedCount(date: Date = new Date()): number {
  const save = loadSave(date);
  return save.claimed.filter((id) => id.startsWith("weekly-")).length;
}

/**
 * 今週のウィークリーボーナス進捗用キー（週の月曜日 YYYYMMDD）。
 * Doom Drop の週次配布判定と同じ週境界を使う。
 */
export function getCurrentWeekKey(date: Date = new Date()): number {
  return weekKey(date);
}

/**
 * 今週のウィークリークエスト完了数。
 * シーズン通算の getWeeklyCompletedCount とは異なり、
 * weeklyBonus に保存されている「その週」のカウントを返す。
 */
export function getCurrentWeekCompletedCount(date: Date = new Date()): number {
  return getWeeklyBonusGoals(weekKey(date), date).completedCount;
}

/**
 * BP-43（2026-12-08 C班・Infinite S1）：その日の初回デイリー完了
 * ボーナスの状態（画面表示用）。基礎 XP は 1件 1,000 XP のまま。
 */
export function getDailyFirstBonus(date: Date = new Date()): {
  xp: number;
  grantedToday: boolean;
} {
  const save = loadSave(date);
  return {
    xp: DAILY_FIRST_BONUS_XP,
    grantedToday: save.dailyFirstBonusDate === dateStr(date),
  };
}

/** ウィークリー・ボーナスゴールの1件分（BP-49。画面表示用）。 */
export interface WeeklyBonusGoalState {
  /** その週の完了件数のしきい値（週により 1・3・5 または 1・2・3。BP-51）。 */
  milestone: number;
  kind: "xp" | "item";
  /** kind が "xp" のときの XP 量。 */
  xp: number;
  label: string;
  reached: boolean;
}

/**
 * BP-49（2026-12-08 C班・Infinite S1）：指定した週のウィークリー・
 * ボーナスゴールの状態（画面表示用）。
 * Week 1 は 1件目・3件目完了で各 ＋20,000 XP、5件目完了でギズモ
 * 「ポータブルエクストラクター」（BP-50）。
 * BP-51：Week 2 は 1件目・2件目完了で各 ＋20,000 XP、3件目完了で
 * ギズモ「ポータブルエクストラクター」。
 */
export function getWeeklyBonusGoals(
  key: number,
  date: Date = new Date(),
): { completedCount: number; goals: WeeklyBonusGoalState[] } {
  const save = loadSave(date);
  const entry = save.weeklyBonus[String(key)];
  const count = entry?.count ?? 0;
  const milestones = getWeeklyBonusMilestones(key, date);
  const gadgetName =
    GADGETS.find((g) => g.id === WEEKLY_BONUS_GOAL_ITEM_GADGET_ID)?.name ??
    "ギズモ";
  return {
    completedCount: count,
    goals: [
      ...milestones.xp.map((m) => ({
        milestone: m,
        kind: "xp" as const,
        xp: WEEKLY_BONUS_GOAL_XP,
        label: `${m}件完了：＋${WEEKLY_BONUS_GOAL_XP.toLocaleString()} XP`,
        reached: count >= m,
      })),
      {
        milestone: milestones.item,
        kind: "item" as const,
        xp: 0,
        label: `${milestones.item}件完了：ギズモ「${gadgetName}」`,
        reached: count >= milestones.item,
      },
    ],
  };
}

/**
 * BP-49：その週のウィークリークエスト＋ボーナスゴールの合計 XP
 * （連鎖ステージを除くプール分（件数−1）×10,000 XP＋ボーナス 20,000 XP×2）。
 * 連鎖ステージ「レジェンドへの道」の XP（段階により 10,000／15,000／
 * 20,000 XP）は xcord 独自の段階制のため別枠。段階1なら週合計は
 * Week 1：110,000＋10,000＝120,000 XP、Week 2：80,000＋10,000＝90,000 XP
 * で本家と一致する（BP-52）。
 * 引数なしの呼び出しは今週の値（従来の既定動作と同じ）。
 */
export function getWeeklyPoolXpTotal(
  key: number = weekKey(new Date()),
  date: Date = new Date(),
): number {
  const milestones = getWeeklyBonusMilestones(key, date);
  return (
    (getWeeklyQuestCount(key, date) - 1) * WEEKLY_QUEST_XP +
    milestones.xp.length * WEEKLY_BONUS_GOAL_XP
  );
}

// ---- シーズン限定クエスト（26巡 BP-14・BP-16） ----
// Treasure Hunters 固定シーズン（2026-11-01〜12-05）だけ有効な
// クエストライン。id は "season-" 接頭辞で、シーズン切替時に
// loadSave が進捗・受取記録をリセットする（ウィークリーと同じ扱い）。
// 進捗の計測は2系統ある：
// (a) 試合終了時の applyMatchToQuests（汎用種別：placement のみ）。
// (b) 試合中の recordQuestEvent / recordPoiVisit（イベント駆動種別）。
// 報酬の XP は各問 10,000 XP（本家値）。Vコインは付かない。

/** ワンピースのエピソードクエスト（BP-14）。各問 10,000 XP。 */
export const EPISODE_QUESTS: QuestDef[] = [
  {
    id: "season-ep-legendary",
    kind: "legendaryPickup",
    target: 3,
    xp: 10000,
    vcoins: 0,
    label: "レジェンダリー以上の武器を3個集める",
    period: "season",
  },
  {
    id: "season-ep-longrange",
    kind: "longRangeHit",
    target: 10,
    xp: 10000,
    vcoins: 0,
    label: "50m以上離れた敵に10回ヒットする",
    period: "season",
  },
  {
    id: "season-ep-poi",
    kind: "poiVisit",
    target: 4,
    xp: 10000,
    vcoins: 0,
    label: "ネームドロケーションを4か所発見する",
    period: "season",
  },
  {
    id: "season-ep-top10",
    kind: "placement",
    target: 1,
    xp: 10000,
    vcoins: 0,
    label: "トップ10に1回入る",
    period: "season",
  },
];

/**
 * BP-14 で実装しなかった4問（コラボ固有トリガーがエンジン側にないため
 * クエスト自体を入れていない。詳細はラウンドのレポート参照）：
 * - ゾロの三刀流で700ダメージ（ゾロの刀という武器が存在しない）
 * - ゴムゴムロケットで250m移動（ゴムゴムの実の移動手段が存在しない）
 * - ナミのみかん16個集める（みかんアイテムが存在しない）
 * - 麦わらの一味のNPCと2人話す（NPC会話の仕組みが存在しない）
 * これらが実装できればエピソードクエストは8問になり、マイルストーンの
 * 5・7件（サンジ＆チョッパー／バギーのスプレー）も到達可能になる。
 */

/** マップの欠片の総数（BP-16a。本家は6枚）。 */
export const MAP_SHARD_TOTAL = 6;

/**
 * マップの欠片の解放スケジュール（BP-16a。設計値）。
 * 本家は「毎週新しい欠片が出現し、6枚集める」が、シーズンの月曜は
 * 11/2・11/9・11/16・11/23・11/30 の5週しかないため、6枚目は最終週の
 * 12/1（火曜）に出現するものとした。シーズン終了は 12/5。
 */
export const MAP_SHARD_UNLOCK_DATES: readonly string[] = [
  "2026-11-02",
  "2026-11-09",
  "2026-11-16",
  "2026-11-23",
  "2026-11-30",
  "2026-12-01",
];

/** トレジャーハントクエスト（BP-16）。 */
export const TREASURE_QUESTS: QuestDef[] = [
  {
    id: "season-treasure-shard",
    kind: "mapShard",
    target: MAP_SHARD_TOTAL,
    xp: 10000,
    vcoins: 0,
    label: `キャプテンのマップの欠片を${MAP_SHARD_TOTAL}枚集める`,
    period: "season",
    // 本家の報酬はローディング画面だが xcord に種別がないため、
    // 同等の既存種別（スプレー）に置き換えた（BP-16a）。
    sprayRewardId: "spray-treasure-map",
  },
  {
    id: "season-chest-25",
    kind: "chestOpened",
    target: 25,
    xp: 5000,
    vcoins: 0,
    label: "宝箱を25個開ける",
    period: "season",
  },
  {
    id: "season-chest-50",
    kind: "chestOpened",
    target: 50,
    xp: 10000,
    vcoins: 0,
    label: "宝箱を50個開ける",
    period: "season",
  },
  {
    id: "season-chest-100",
    kind: "chestOpened",
    target: 100,
    xp: 20000,
    vcoins: 0,
    label: "宝箱を100個開ける",
    period: "season",
  },
  {
    id: "season-chest-250",
    kind: "chestOpened",
    target: 250,
    xp: 30000,
    vcoins: 0,
    label: "宝箱を250個開ける",
    period: "season",
  },
  {
    id: "season-chest-500",
    kind: "chestOpened",
    target: 500,
    xp: 40000,
    vcoins: 0,
    label: "宝箱を500個開ける",
    period: "season",
  },
  {
    id: "season-chest-1000",
    kind: "chestOpened",
    target: 1000,
    xp: 50000,
    vcoins: 0,
    label: "宝箱を1000個開ける",
    period: "season",
  },
];

/**
 * エピソードクエストの達成数マイルストーン（BP-14。本家は 1・3・5・7件で
 * 無料スプレー4種）。実装済みクエストが4問のため、到達可能な 1・3件だけを
 * 付ける。5・7件（サンジ＆チョッパー／バギー）は実装不可のクエストが
 * あるため到達できず、このラウンドでは付けない。
 */
export const EPISODE_MILESTONES: readonly {
  count: number;
  sprayId: string;
  label: string;
}[] = [
  { count: 1, sprayId: "spray-luffy-zoro", label: "スプレー「ルフィ＆ゾロ」" },
  { count: 3, sprayId: "spray-nami-usopp", label: "スプレー「ナミ＆ウソップ」" },
];

/** 指定日までに解放されたマップの欠片の枚数（固定シーズン外は 0）。 */
export function getMapShardUnlockedCount(date: Date = new Date()): number {
  if (!isInFixedSeason(date)) return 0;
  let count = 0;
  for (const iso of MAP_SHARD_UNLOCK_DATES) {
    const d = parseDateStr(iso);
    if (d !== null && date.getTime() >= d.getTime()) count++;
  }
  return count;
}

/** マップの欠片の解放・収集状況（エンジンの配置判定用）。 */
export function getTreasureShardProgress(date: Date = new Date()): {
  unlocked: number;
  collected: number;
} {
  const save = loadSave(date);
  return {
    unlocked: getMapShardUnlockedCount(date),
    collected: Math.min(
      MAP_SHARD_TOTAL,
      save.progress["season-treasure-shard"] ?? 0,
    ),
  };
}

/** 指定日のシーズン限定クエスト（固定シーズン中だけ。シーズン外は空）。 */
export function getSeasonQuests(date: Date = new Date()): QuestDef[] {
  if (!isInFixedSeason(date)) return [];
  return [...EPISODE_QUESTS, ...TREASURE_QUESTS];
}

/** エピソードクエストの達成数（受取済みの件数。マイルストーン判定用）。 */
export function getEpisodeCompletedCount(date: Date = new Date()): number {
  const save = loadSave(date);
  return EPISODE_QUESTS.filter((q) => save.claimed.includes(q.id)).length;
}

/** エピソードクエストのマイルストーン一覧（達成数・受取状態付き。画面表示用）。 */
export function getEpisodeMilestones(date: Date = new Date()): {
  count: number;
  sprayId: string;
  label: string;
  reached: boolean;
  claimed: boolean;
}[] {
  const completed = getEpisodeCompletedCount(date);
  const save = loadSave(date);
  const claimedMilestones = save.claimedEpisodeMilestones ?? [];
  return EPISODE_MILESTONES.map((m) => ({
    count: m.count,
    sprayId: m.sprayId,
    label: m.label,
    reached: completed >= m.count,
    claimed: claimedMilestones.includes(m.count),
  }));
}

/**
 * エピソードクエストのマイルストーン報酬を付与する（内部用）。
 * 達成数に達していて未受取のマイルストーンのスプレーを解放し、
 * save.claimedEpisodeMilestones に記録する（呼び出し側で saveSave すること）。
 */
function grantEpisodeMilestones(save: QuestSave): void {
  const completed = EPISODE_QUESTS.filter((q) =>
    save.claimed.includes(q.id),
  ).length;
  for (const m of EPISODE_MILESTONES) {
    if (completed < m.count) continue;
    if ((save.claimedEpisodeMilestones ?? []).includes(m.count)) continue;
    unlockSpray(m.sprayId);
    save.claimedEpisodeMilestones = [
      ...(save.claimedEpisodeMilestones ?? []),
      m.count,
    ];
  }
}

/**
 * 試合中のイベント駆動クエストの進捗を記録する（26巡 BP-14・BP-16）。
 * エンジン側が呼ぶ（レジェンダリー拾得・50m超ヒット・欠片拾得・宝箱開封）。
 * 対象のクエストが有効なものだけ進み、達成時は報酬をその場で自動付与する。
 * 新たに達成したクエストの def を返す（無ければ空配列）。
 * 試合終了時の applyMatchToQuests とは別経路のため二重加算は起きない
 * （deltaFor はこれらの種別で 0 を返す）。
 */
export function recordQuestEvent(
  kind: QuestKind,
  amount = 1,
  date: Date = new Date(),
): QuestDef[] {
  if (!Number.isFinite(amount) || amount <= 0) return [];
  const active = getActiveQuests(date);
  const save = loadSave(date);
  const newlyDone: QuestDef[] = [];
  let changed = false;
  for (const q of active) {
    if (q.claimed || q.done) continue;
    if (q.def.kind !== kind) continue;
    const next = Math.min(q.progress + amount, q.def.target);
    if (next === q.progress) continue;
    save.progress[q.def.id] = next;
    changed = true;
    if (next >= q.def.target) newlyDone.push(q.def);
  }
  for (const def of newlyDone) {
    grantQuestReward(def, save, date);
    changed = true;
  }
  if (newlyDone.length > 0) grantEpisodeMilestones(save);
  if (changed) saveSave(save);
  return newlyDone;
}

/**
 * ネームドロケーションの発見を記録する（26巡 BP-14）。
 * シーズン中に発見した POI 名を保存し、同じ POI の再訪は数えない。
 * 進捗は発見した POI の数。達成時はエピソードクエストの報酬を自動付与する。
 * 固定シーズン外は記録しない。既に発見済みの POI なら false を返す。
 */
export function recordPoiVisit(poiName: string, date: Date = new Date()): boolean {
  if (!isInFixedSeason(date)) return false;
  const quest = EPISODE_QUESTS.find((q) => q.id === "season-ep-poi");
  if (!quest) return false;
  const save = loadSave(date);
  const visited = [...(save.poiVisited ?? [])];
  if (visited.includes(poiName)) return false;
  visited.push(poiName);
  save.poiVisited = visited;
  save.progress[quest.id] = Math.min(visited.length, quest.target);
  if (
    save.progress[quest.id] >= quest.target &&
    !save.claimed.includes(quest.id)
  ) {
    grantQuestReward(quest, save, date);
    grantEpisodeMilestones(save);
  }
  saveSave(save);
  return true;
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
  /**
   * BP-14（26巡）：シーズン中に発見したネームドロケーション名。
   * エピソードクエスト「ネームドロケーションを4か所発見する」の
   * 重複除去用。シーズン切替時にリセットする。
   */
  poiVisited: string[];
  /**
   * BP-14（26巡）：受取済みのエピソードマイルストーンの達成数
   * （例：[1, 3]）。シーズン切替時にリセットする。
   */
  claimedEpisodeMilestones: number[];
  /**
   * BP-43（2026-12-08 C班・Infinite S1）：その日の初回デイリー完了
   * ボーナスを付与した日（YYYY-MM-DD）。未付与は null。日付で判定する
   * ため日替わりリセットは不要（翌日は別日として再び付与される）。
   */
  dailyFirstBonusDate: string | null;
  /**
   * BP-49（2026-12-08 C班・Infinite S1）：週ごとのウィークリー・
   * ボーナスゴールの進捗（週キー → その週の完了件数と各ゴールの付与済み）。
   * Week 1 は 1件目・3件目完了で ＋20,000 XP、5件目完了でアイテム。
   * BP-51：Week 2 は 1件目・2件目完了で ＋20,000 XP、3件目完了でアイテム。
   * シーズン切替時にリセットする。
   * `item5` の名前は 5件目時代の名残（Week 2 では 3件目での付与を表す）。
   * 旧保存データとの互換のため名前は変えない。
   */
  weeklyBonus: Record<
    string,
    { count: number; xp1: boolean; xp2?: boolean; xp3: boolean; item5: boolean }
  >;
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
  // BP-11（2026-11-28 21巡）：新規プレイヤーのシーズンは固定シーズン
  // 期間中なら Treasure Hunters（11/1開始・番号3）、終了後なら
  // 2026-12-07 開始のシーズン（番号4）になる。
  const todaySeason = fixedSeasonFor(today);
  const fallback: QuestSave = {
    date: dateStr(today),
    seasonStart: dateStr(todaySeason.start),
    seasonIndex: todaySeason.index,
    progress: {},
    claimed: [],
    weeklyHistory: {},
    partyAssistQuestId: null,
    poiVisited: [],
    claimedEpisodeMilestones: [],
    dailyFirstBonusDate: null,
    weeklyBonus: {},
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
      poiVisited: Array.isArray(parsed.poiVisited)
        ? parsed.poiVisited.filter((n): n is string => typeof n === "string")
        : [],
      claimedEpisodeMilestones: Array.isArray(parsed.claimedEpisodeMilestones)
        ? parsed.claimedEpisodeMilestones.filter(
            (n): n is number => typeof n === "number" && Number.isFinite(n),
          )
        : [],
      dailyFirstBonusDate:
        typeof parsed.dailyFirstBonusDate === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(parsed.dailyFirstBonusDate)
          ? parsed.dailyFirstBonusDate
          : null,
      weeklyBonus:
        parsed.weeklyBonus && typeof parsed.weeklyBonus === "object"
          ? Object.fromEntries(
              Object.entries(parsed.weeklyBonus)
                .filter(([, v]) => {
                  const o = v as { count?: unknown } | null;
                  return !!o && typeof o === "object" && typeof o.count === "number";
                })
                .map(([k, v]) => {
                  const o = v as {
                    count: number;
                    xp1?: unknown;
                    xp2?: unknown;
                    xp3?: unknown;
                    item5?: unknown;
                  };
                  return [
                    k,
                    {
                      count: Math.max(0, Math.floor(o.count)),
                      xp1: !!o.xp1,
                      xp2: !!o.xp2,
                      xp3: !!o.xp3,
                      item5: !!o.item5,
                    },
                  ];
                }),
            )
          : {},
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
    // シーズン区切り（BP-11・2026-11-28 21巡）：固定シーズンへの移行。
    // セーブ移行の方針：保存済みのシーズン開始日が「今日のシーズン」と
    // 違う場合は新シーズンとして扱い、ウィークリーの進捗・受取記録・
    // 履歴をリセットして開始日・番号を今日のシーズンに寄せる。
    // 固定シーズン期間中（11/1〜12/5）は今日のシーズン＝11/1開始・番号3
    // のため、rolling シーズン時代の保存データもここで固定シーズンへ移行する。
    // 固定シーズン開始前は従来通り、保存されたシーズンの12週間が過ぎて
    // いたら新シーズン（今日の週の月曜開始・番号＋1）にする。
    const fixedStart = parseDateStr(FIXED_SEASON_START_ISO) as Date;
    let seasonReset = false;
    const resetWeeklyForNewSeason = (): void => {
      // BP-19：シーズン終了で失効するウィークリークエストの XP を
      // スーパーチャージプールへ加算する（消える前に計算すること）。
      // 週スナップショットにある分だけが対象（開いたことのない週の分は
      // 数えない。連鎖の段階は全週で同じ id のため重複除去する）。
      // シーズン限定クエスト（BP-14・BP-16）は対象外。
      const seenWeekly = new Set<string>();
      let missedWeeklyXp = 0;
      for (const defs of Object.values(save.weeklyHistory)) {
        for (const def of defs) {
          if (seenWeekly.has(def.id)) continue;
          seenWeekly.add(def.id);
          if (!save.claimed.includes(def.id)) missedWeeklyXp += def.xp;
        }
      }
      if (missedWeeklyXp > 0) addSuperchargePool(missedWeeklyXp);
      for (const id of Object.keys(save.progress)) {
        if (id.startsWith("weekly-") || id.startsWith("season-")) {
          delete save.progress[id];
        }
      }
      save.claimed = save.claimed.filter(
        (id) => !id.startsWith("weekly-") && !id.startsWith("season-"),
      );
      save.weeklyHistory = {};
      save.poiVisited = [];
      save.claimedEpisodeMilestones = [];
      save.weeklyBonus = {};
    };
    if (today.getTime() >= fixedStart.getTime()) {
      const current = fixedSeasonFor(today);
      if (
        dateStr(seasonStart) !== dateStr(current.start) ||
        seasonIndex !== current.index
      ) {
        resetWeeklyForNewSeason();
        seasonStart = current.start;
        save.seasonStart = dateStr(seasonStart);
        seasonIndex = current.index;
        save.seasonIndex = seasonIndex;
        seasonReset = true;
      }
    } else {
      const seasonEnd = addDays(seasonStart, QUEST_SEASON_WEEKS * 7);
      if (today.getTime() >= seasonEnd.getTime()) {
        resetWeeklyForNewSeason();
        seasonStart = todayMonday;
        save.seasonStart = dateStr(seasonStart);
        seasonIndex += 1;
        save.seasonIndex = seasonIndex;
        seasonReset = true;
      }
    }
    const todayStr = dateStr(today);
    if (save.date !== todayStr) {
      // BP-19：消える前に、逃したデイリークエストの XP を
      // スーパーチャージプールへ加算する。
      if (savedDate) {
        const missed = missedDailyXpForSupercharge(save, savedDate, today);
        if (missed > 0) addSuperchargePool(missed);
      }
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

/** 現在有効なクエスト（デイリー 3件＋ウィークリー：今週 8件＋過去週分＋シーズン限定）と進捗・達成・受取状態。
 * 0902 #9：過去週のウィークリーもシーズン終了まで有効なため、シーズン開始週
 * から今週までの全週分を出す（段階連鎖は週をまたいで同じ id で続くので重複を除く）。
 * 試合の進捗は今週分と過去週分の両方に加算される（遅れての達成が可能）。
 * シーズン限定クエスト（BP-14・BP-16）は固定シーズン中だけ含める。 */
export function getActiveQuests(date: Date = new Date()): {
  def: QuestDef;
  progress: number;
  done: boolean;
  claimed: boolean;
}[] {
  const weeklyDefs = getAllWeeklyQuests(date).flatMap((w) => w.quests);
  const defs = [...getDailyQuests(date), ...weeklyDefs, ...getSeasonQuests(date)];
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

/** クエスト種別ごとの 1試合分の進捗量。placement はトップ10入賞回数。
 * イベント駆動種別（legendaryPickup・longRangeHit・poiVisit・mapShard・
 * chestOpened）は試合終了時には進まない（recordQuestEvent / recordPoiVisit
 * が都度記録するため）。ここで 0 を返さないと二重加算になる。 */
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
    case "legendaryPickup":
    case "longRangeHit":
    case "poiVisit":
    case "mapShard":
    case "chestOpened":
      return 0;
  }
}

/**
 * クエスト報酬を付与する（内部用。XP はバトルパスへ、Vコインは通貨へ）。
 * emoteRewardId があるクエストはエモートも、sprayRewardId がある
 * クエストはスプレーも解放する。
 * 付与したら save.claimed に入れる（呼び出し側で saveSave すること）。
 * ボーナスゴール（BP-43・BP-49）もここでまとめて付与する：
 * - デイリー：その日初めてデイリークエストを完了したとき ＋20,000 XP。
 * - ウィークリー：Week 1 はその週の 1件目・3件目完了で各 ＋20,000 XP、
 *   5件目完了でアイテムを付与する。BP-51：Week 2 は 1件目・2件目完了で
 *   各 ＋20,000 XP、3件目完了でアイテムを付与する。週はクエスト id の
 *   週キーで判定し、連鎖ステージ（週スコープなし id）は完了した週に数える。
 */
function grantQuestReward(
  def: QuestDef,
  save: QuestSave,
  date: Date = new Date(),
): void {
  if (save.claimed.includes(def.id)) return;
  addBattlePassXP(def.xp);
  addVCoins(def.vcoins);
  if (def.emoteRewardId) unlockEmote(def.emoteRewardId);
  if (def.sprayRewardId) unlockSpray(def.sprayRewardId);
  save.claimed.push(def.id);
  if (def.period === "daily") {
    // BP-43（Infinite S1）：その日の初回デイリー完了で ＋20,000 XP。
    // 日付で判定するため、翌日は別日として再び付与される。
    const todayStr = dateStr(date);
    if (save.dailyFirstBonusDate !== todayStr) {
      addBattlePassXP(DAILY_FIRST_BONUS_XP);
      save.dailyFirstBonusDate = todayStr;
    }
  } else if (def.period === "weekly") {
    // BP-49（Infinite S1）：週ごとのボーナスゴール。BP-51：しきい値は
    // 週ごとに違う（Week 1 は 1・3件目で XP・5件目でアイテム、
    // Week 2 は 1・2件目で XP・3件目でアイテム）。
    const weekMatch = /^weekly-(\d{8})-/.exec(def.id);
    const key = weekMatch ? Number(weekMatch[1]) : weekKey(date);
    const milestones = getWeeklyBonusMilestones(key, date);
    const entry = save.weeklyBonus[String(key)] ?? {
      count: 0,
      xp1: false,
      xp2: false,
      xp3: false,
      item5: false,
    };
    entry.count += 1;
    if (milestones.xp.includes(1) && entry.count === 1 && !entry.xp1) {
      addBattlePassXP(WEEKLY_BONUS_GOAL_XP);
      entry.xp1 = true;
    }
    if (milestones.xp.includes(2) && entry.count === 2 && !entry.xp2) {
      addBattlePassXP(WEEKLY_BONUS_GOAL_XP);
      entry.xp2 = true;
    }
    if (milestones.xp.includes(3) && entry.count === 3 && !entry.xp3) {
      addBattlePassXP(WEEKLY_BONUS_GOAL_XP);
      entry.xp3 = true;
    }
    // アイテムは >= で判定する。BP-51 適用前に Week 2 で 3件を超えて
    // 進んでいた場合も、次の完了で取りこぼさず付与するため。
    // item5 フラグが二重付与を防ぐ。
    if (entry.count >= milestones.item && !entry.item5) {
      unlockGadget(WEEKLY_BONUS_GOAL_ITEM_GADGET_ID);
      entry.item5 = true;
    }
    save.weeklyBonus[String(key)] = entry;
  }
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
    grantQuestReward(def, save, date);
    changed = true;
  }
  // エピソードクエストが達成されたらマイルストーン報酬も付与する（BP-14）。
  if (newlyDone.length > 0) grantEpisodeMilestones(save);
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
  grantQuestReward(q.def, save, date);
  // エピソードクエストの受け取りでもマイルストーン報酬を付与する（BP-14）。
  grantEpisodeMilestones(save);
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
