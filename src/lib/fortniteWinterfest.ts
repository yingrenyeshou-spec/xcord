// Winterfest 2026（L-48）と Reload「Doomsday Island」（L-49）の日付・報酬判定。
// 本家: Winterfest は 2026-12-17 開始・2027-01-08 終了、無料プレゼント14個を
// 1日1個ずつ開封でき、開封数でスキンが解放される。Doomsday Island は
// 2026-12-17 から Reload に登場し、アベンジャーズ側／ドゥーム側を選ぶ。
// 日付判定はすべて JST（UTC+9）の暦日で行う。純粋関数が中心で、
// localStorage への読み書きは末尾の薄いラッパだけ（プローブから直接呼べる）。

import {
  unlockBackBling,
  unlockContrail,
  unlockEmoticon,
  unlockGlider,
  unlockPickaxe,
  unlockSidekick,
  unlockSkin,
  unlockSpray,
} from "./fortniteCosmetics";

/** Winterfest 開始日（JST 暦日）。 */
export const WINTERFEST_START = { year: 2026, month: 12, day: 17 } as const;
/** Winterfest 終了日（JST 暦日。この日いっぱい開封できる）。 */
export const WINTERFEST_END = { year: 2027, month: 1, day: 8 } as const;
/** プレゼントの総数。 */
export const WINTERFEST_PRESENT_COUNT = 14;
/** Doomsday Island（Reload）開始日（JST 暦日）。終了日は公式未発表。 */
export const DOOMSDAY_START = { year: 2026, month: 12, day: 17 } as const;

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Date → JST 暦日の通し番号（エポック日数）。時刻・タイムゾーンに依存しない。 */
export function jstDayNumber(date: Date): number {
  return Math.floor((date.getTime() + JST_OFFSET_MS) / DAY_MS);
}

function dayNumberOf(d: { year: number; month: number; day: number }): number {
  // UTC 正午を基準にすれば JST 暦日と一致する（+9h でも同日）。
  return jstDayNumber(new Date(Date.UTC(d.year, d.month - 1, d.day, 3, 0, 0)));
}

export const WINTERFEST_START_DAY = dayNumberOf(WINTERFEST_START);
export const WINTERFEST_END_DAY = dayNumberOf(WINTERFEST_END);
export const DOOMSDAY_START_DAY = dayNumberOf(DOOMSDAY_START);

export type WinterfestPhase = "before" | "active" | "ended";

export function winterfestPhase(date: Date = new Date()): WinterfestPhase {
  const today = jstDayNumber(date);
  if (today < WINTERFEST_START_DAY) return "before";
  if (today > WINTERFEST_END_DAY) return "ended";
  return "active";
}

/** 開始までの残り日数（開始日当日は 0）。 */
export function daysUntilWinterfest(date: Date = new Date()): number {
  return Math.max(0, WINTERFEST_START_DAY - jstDayNumber(date));
}

/**
 * その日に開封できるプレゼントの上限個数（0..14）。
 * 開始日=1個、翌日=2個…と1日1個ずつ増え、14個で頭打ち。
 * 期間終了後も上限は14のまま（開け残しは開封不可。phase で判定する）。
 */
export function winterfestUnlockedCount(date: Date = new Date()): number {
  const elapsed = jstDayNumber(date) - WINTERFEST_START_DAY + 1;
  return Math.max(0, Math.min(WINTERFEST_PRESENT_COUNT, elapsed));
}

/** Doomsday Island が遊べるか（2026-12-17 JST 以降）。 */
export function isDoomsdayAvailable(date: Date = new Date()): boolean {
  return jstDayNumber(date) >= DOOMSDAY_START_DAY;
}

export type WinterfestPresentKind =
  | "skin"
  | "sidekick"
  | "backBling"
  | "pickaxe"
  | "glider"
  | "contrail"
  | "spray"
  | "emoticon"
  | "jamTrack"
  | "wrap";

export interface WinterfestPresent {
  /** 1..14 */
  index: number;
  kind: WinterfestPresentKind;
  /** 付与先コスメの id（fortniteCosmetics の各カタログ）。保留中は null。 */
  cosmeticId: string | null;
  label: string;
  /**
   * 開封に必要な開封済み個数（スキンのみ。Epic 公式：4個開封で Snaffle、
   * 8個開封で Tanker なので、それぞれ開封済み3個／7個以上で開けられる）。
   */
  requiresOpened?: number;
  /**
   * 保留中（開封不可）。jamTrack は公式名「Deck The Wall」確定だが
   * xcord に Jam Track 種別・実音源が無い（シンセで曲を捏造しない）。
   * wrap は14個目の中身が公式未発表（名称未確認）。
   */
  held?: boolean;
}

/**
 * プレゼント14個の内訳（2026-12-17 L-51、Epic 公式で確定）。
 * Snaffle（4個目）／Tanker（8個目）／Snowbud／Winter Kit Bag／
 * Snow Scanner／Snowy Ravers／Peppermint Thumper／Holiday Herald／
 * Wintry Roadfaller／Deck The Wall／Snaffle's Walkabout／Winter Flex／
 * Deerest Holidays の13種＋名称未確認の1個。
 * 各プレゼントと中身の対応順は公式未発表のため、スキンの位置（4・8）
 * 以外の並びは xcord の割り当て。旧仮内訳（Vコイン中心）は廃止。
 * ボーナス Gizmo（Infinite Anchor 等）の付く条件は未確認のため未実装。
 */
export const WINTERFEST_PRESENTS: WinterfestPresent[] = [
  { index: 1, kind: "emoticon", cosmeticId: "emoticon-deerest-holidays", label: "Deerest Holidays" },
  { index: 2, kind: "spray", cosmeticId: "spray-winter-flex", label: "Winter Flex" },
  { index: 3, kind: "pickaxe", cosmeticId: "pickaxe-snowy-ravers", label: "Snowy Ravers" },
  { index: 4, kind: "skin", cosmeticId: "snaffle", label: "Snaffle", requiresOpened: 3 },
  { index: 5, kind: "backBling", cosmeticId: "backbling-winter-kit-bag", label: "Winter Kit Bag" },
  { index: 6, kind: "contrail", cosmeticId: "contrail-wintry-roadfaller", label: "Wintry Roadfaller" },
  { index: 7, kind: "glider", cosmeticId: "glider-holiday-herald", label: "Holiday Herald" },
  { index: 8, kind: "skin", cosmeticId: "tanker", label: "Tanker", requiresOpened: 7 },
  { index: 9, kind: "spray", cosmeticId: "spray-snaffles-walkabout", label: "Snaffle's Walkabout" },
  { index: 10, kind: "pickaxe", cosmeticId: "pickaxe-peppermint-thumper", label: "Peppermint Thumper" },
  { index: 11, kind: "backBling", cosmeticId: "backbling-snow-scanner", label: "Snow Scanner" },
  { index: 12, kind: "sidekick", cosmeticId: "snowbud", label: "Snowbud" },
  { index: 13, kind: "jamTrack", cosmeticId: null, label: "Deck The Wall", held: true },
  { index: 14, kind: "wrap", cosmeticId: null, label: "？？？", held: true },
];

/** プレゼント報酬コスメを付与する（保留中・id 無しは何もしない）。 */
function grantPresentReward(present: WinterfestPresent): void {
  if (present.held || !present.cosmeticId) return;
  const id = present.cosmeticId;
  switch (present.kind) {
    case "skin":
      unlockSkin(id);
      break;
    case "sidekick":
      unlockSidekick(id);
      break;
    case "backBling":
      unlockBackBling(id);
      break;
    case "pickaxe":
      unlockPickaxe(id);
      break;
    case "glider":
      unlockGlider(id);
      break;
    case "contrail":
      unlockContrail(id);
      break;
    case "spray":
      unlockSpray(id);
      break;
    case "emoticon":
      unlockEmoticon(id);
      break;
    default:
      break;
  }
}

/**
 * 開封済みプレゼントの報酬を再付与する（L-51 遡及）。
 * 旧仮内訳で開封済みのユーザーにも、新内訳の対応コスメを付与する
 * （旧 Vコインは回収しない）。unlock 系は冪等なので何度呼んでもよい。
 */
export function syncWinterfestRewards(): void {
  for (const index of loadOpenedPresents()) {
    const present = WINTERFEST_PRESENTS[index - 1];
    if (present) grantPresentReward(present);
  }
}

/**
 * プレゼント index（1..14）が開封可能か。
 * 期間中（active）で、解禁済み個数の範囲内、かつ未開封のときだけ true。
 * 解禁済みなら過去分もまとめて開けられる（本家と同じ追いつき開封）。
 */
export function canOpenPresent(
  index: number,
  opened: readonly number[],
  date: Date = new Date(),
): boolean {
  if (!Number.isInteger(index) || index < 1 || index > WINTERFEST_PRESENT_COUNT) return false;
  if (winterfestPhase(date) !== "active") return false;
  if (index > winterfestUnlockedCount(date)) return false;
  if (opened.includes(index)) return false;
  const present = WINTERFEST_PRESENTS[index - 1];
  if (!present || present.held) return false;
  if (present.requiresOpened !== undefined && opened.length < present.requiresOpened) {
    return false;
  }
  return true;
}

// ---- 保存（localStorage） ----

const OPENED_KEY = "xcord:fortnite:winterfest2026:opened";
const FACTION_KEY = "xcord:fortnite:doomsday:faction";

export function loadOpenedPresents(): number[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(OPENED_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (n): n is number =>
        typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= WINTERFEST_PRESENT_COUNT,
    );
  } catch {
    return [];
  }
}

function saveOpenedPresents(opened: number[]): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(OPENED_KEY, JSON.stringify(opened));
  } catch {
    // 保存失敗時は無視（報酬付与自体は済んでいる）。
  }
}

/**
 * プレゼントを開封して報酬を付与する。開封できたら報酬を、できなければ
 * null を返す。二重開封では報酬を二重に渡さない。
 */
export function openPresent(
  index: number,
  date: Date = new Date(),
): WinterfestPresent | null {
  const opened = loadOpenedPresents();
  if (!canOpenPresent(index, opened, date)) return null;
  const present = WINTERFEST_PRESENTS[index - 1];
  grantPresentReward(present);
  saveOpenedPresents([...opened, index].sort((a, b) => a - b));
  return present;
}

// ---- Doomsday Island の陣営 ----

export type DoomsdayFaction = "avengers" | "doom";

export function loadDoomsdayFaction(): DoomsdayFaction {
  try {
    if (typeof localStorage === "undefined") return "avengers";
    return localStorage.getItem(FACTION_KEY) === "doom" ? "doom" : "avengers";
  } catch {
    return "avengers";
  }
}

export function saveDoomsdayFaction(faction: DoomsdayFaction): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(FACTION_KEY, faction);
  } catch {
    // 保存失敗時は無視。
  }
}
