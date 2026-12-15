// Winterfest 2026（L-48）と Reload「Doomsday Island」（L-49）の日付・報酬判定。
// 本家: Winterfest は 2026-12-17 開始・2027-01-08 終了、無料プレゼント14個を
// 1日1個ずつ開封でき、開封数でスキンが解放される。Doomsday Island は
// 2026-12-17 から Reload に登場し、アベンジャーズ側／ドゥーム側を選ぶ。
// 日付判定はすべて JST（UTC+9）の暦日で行う。純粋関数が中心で、
// localStorage への読み書きは末尾の薄いラッパだけ（プローブから直接呼べる）。

import { addVCoins } from "./fortniteCurrency";
import { unlockSkin } from "./fortniteCosmetics";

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

export interface WinterfestPresent {
  /** 1..14 */
  index: number;
  kind: "vcoins" | "skin";
  /** vcoins のときの付与量。 */
  amount?: number;
  /** skin のときのスキン id（fortniteCosmetics の SKINS）。 */
  skinId?: string;
  label: string;
}

/**
 * プレゼント14個の内訳。7個目と14個目がスキン（開封数で解放される
 * 本家の形）。それ以外は Vコイン（ゲーム内獲得のみ・実課金なし）。
 */
export const WINTERFEST_PRESENTS: WinterfestPresent[] = [
  { index: 1, kind: "vcoins", amount: 100, label: "Vコイン ×100" },
  { index: 2, kind: "vcoins", amount: 50, label: "Vコイン ×50" },
  { index: 3, kind: "vcoins", amount: 100, label: "Vコイン ×100" },
  { index: 4, kind: "vcoins", amount: 150, label: "Vコイン ×150" },
  { index: 5, kind: "vcoins", amount: 50, label: "Vコイン ×50" },
  { index: 6, kind: "vcoins", amount: 200, label: "Vコイン ×200" },
  { index: 7, kind: "skin", skinId: "snow", label: "ホワイトスノー" },
  { index: 8, kind: "vcoins", amount: 100, label: "Vコイン ×100" },
  { index: 9, kind: "vcoins", amount: 150, label: "Vコイン ×150" },
  { index: 10, kind: "vcoins", amount: 50, label: "Vコイン ×50" },
  { index: 11, kind: "vcoins", amount: 200, label: "Vコイン ×200" },
  { index: 12, kind: "vcoins", amount: 100, label: "Vコイン ×100" },
  { index: 13, kind: "vcoins", amount: 250, label: "Vコイン ×250" },
  { index: 14, kind: "skin", skinId: "frost-ranger", label: "フロストレンジャー" },
];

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
  return !opened.includes(index);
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
  if (present.kind === "vcoins" && present.amount) addVCoins(present.amount);
  if (present.kind === "skin" && present.skinId) unlockSkin(present.skinId);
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
