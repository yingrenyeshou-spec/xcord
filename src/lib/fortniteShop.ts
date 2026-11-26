// フォートナイトのアイテムショップ（日替わり）。
// リアルマネーの課金はなし。購入は Vコイン（ゲーム内通貨）のみ。
// スキンカタログは B班の src/lib/fortniteCosmetics.ts が提供する
// （SKINS / getSkinById / unlockSkin / isSkinOwned）。
// SKINS が空（B班未完成・カタログ未登録）の場合は空の品揃えを返す。

import { mulberry32 } from "./fortniteTypes";
import {
  SKINS,
  getEquippedContrailId,
  getEquippedGliderId,
  getEquippedPickaxeId,
  getEquippedSkinId,
  getEquippedSprayId,
  getSkinById,
  isSkinOwned,
  removeContrail,
  removeGlider,
  removePickaxe,
  removeSkin,
  removeSpray,
  setEquippedContrail,
  setEquippedGlider,
  setEquippedPickaxe,
  setEquippedSkin,
  setEquippedSpray,
  unlockSkin,
} from "./fortniteCosmetics";
import {
  EMOTES,
  getEmoteById,
  getEquippedEmoteId,
  isEmoteOwned,
  removeEmote,
  setEquippedEmote,
  unlockEmote,
} from "./fortniteEmotes";
import { addVCoins, getVCoinBalance, spendVCoins } from "./fortniteCurrency";

export interface ShopItem {
  skinId: string;
  price: number;
}

/** 1日のショップに出す点数。 */
export const DAILY_SHOP_COUNT = 6;

/** デフォルトスキン（初期所持・非売品）は品揃えから除く。 */
const DEFAULT_SKIN_ID = "default";

/** ショップの日替わり品揃えの切り替え時刻。09:00 JST（＝00:00 UTC）。 */
export const SHOP_RESET_HOUR_JST = 9;

/**
 * ショップの日付 seed（2026-11-26 0902 #1）。
 * 本家は毎日 00:00 UTC＝09:00 JST に更新されるため、seed はローカル日付
 * ではなく「JST 9:00 切り替えの営業日」で決める。00:00 UTC が 09:00 JST
 * なので、営業日はそのまま UTC 日付になる。JST 0:00〜9:00 は前日の
 * 品揃えのまま（表示「9:00 に更新」と一致）。
 */
function dateSeed(date: Date): number {
  const y = date.getUTCFullYear();
  const m = date.getUTCMonth() + 1;
  const d = date.getUTCDate();
  return y * 10000 + m * 100 + d;
}

/** date が属するショップ営業日の YYYYMMDD（seed と同じ値。テスト用に公開）。 */
export function getShopDayKey(date: Date = new Date()): number {
  return dateSeed(date);
}

/**
 * 次のショップ更新時刻（JST 9:00 の Date）。
 * JST 9:00 未満なら今日 9:00、9:00 以降なら明日 9:00（JST）。
 */
export function getNextShopReset(date: Date = new Date()): Date {
  // JST 時刻＝UTC時刻＋9時間。その JST 日付の 9:00 が次の更新。
  const jst = new Date(date.getTime() + SHOP_RESET_HOUR_JST * 60 * 60 * 1000);
  const jstHour = jst.getUTCHours();
  const resetJstDay = new Date(
    Date.UTC(
      jst.getUTCFullYear(),
      jst.getUTCMonth(),
      jst.getUTCDate() + (jstHour >= SHOP_RESET_HOUR_JST ? 1 : 0),
      SHOP_RESET_HOUR_JST,
      0,
      0,
      0,
    ),
  );
  // JST 9:00 ＝ UTC 0:00。
  return new Date(resetJstDay.getTime() - SHOP_RESET_HOUR_JST * 60 * 60 * 1000);
}

/**
 * 今日（date 指定時はその日）の日替わり品揃え。
 * 日付（YYYYMMDD）を seed にした決定的な疑似乱数で、デフォルト以外の
 * スキンから 6点選ぶ。同じ日は同じ品揃え、違う日は（高確率で）違う品揃え。
 * price はスキンカタログの price をそのまま使う。
 */
export function getDailyShop(date: Date = new Date()): ShopItem[] {
  if (!Array.isArray(SKINS) || SKINS.length === 0) return [];
  const pool = SKINS.filter((s) => s.id !== DEFAULT_SKIN_ID);
  if (pool.length === 0) return [];
  const rng = mulberry32(dateSeed(date));
  // Fisher-Yates シャッフル（決定的）。
  const shuffled = [...pool];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = shuffled[i];
    shuffled[i] = shuffled[j];
    shuffled[j] = tmp;
  }
  return shuffled.slice(0, DAILY_SHOP_COUNT).map((s) => ({
    skinId: s.id,
    price: s.price,
  }));
}

/**
 * ショップでスキンを買う。成功時は Vコインを引いてスキンを解放し、
 * 購入履歴に記録する（0902 #4）。
 * 品揃えに無い・既に所持・残高不足の場合は ok:false と日本語の reason。
 * nowMs はテスト用の購入時刻（省略時は Date.now()）。
 */
export function buyShopItem(
  skinId: string,
  nowMs: number = Date.now(),
): { ok: boolean; reason?: string; purchaseId?: string } {
  const shop = getDailyShop();
  const item = shop.find((i) => i.skinId === skinId);
  if (!item) return { ok: false, reason: "ショップにありません" };
  if (isSkinOwned(skinId)) return { ok: false, reason: "すでに持っています" };
  const skin = getSkinById(skinId);
  const price = skin ? skin.price : item.price;
  if (getVCoinBalance() < price) return { ok: false, reason: "Vコインが足りません" };
  if (!spendVCoins(price)) return { ok: false, reason: "Vコインが足りません" };
  unlockSkin(skinId);
  const purchaseId = recordPurchase("skin", skinId, price, nowMs);
  return { ok: true, purchaseId };
}

/** 「M月D日 9:00 に更新」的な表示用文字列（JST 9:00 切り替え。0902 #1）。 */
export function getShopResetLabel(date: Date = new Date()): string {
  const next = getNextShopReset(date);
  // 次の更新時刻を JST の月日で表示する（UTC＋9時間）。
  const jst = new Date(next.getTime() + SHOP_RESET_HOUR_JST * 60 * 60 * 1000);
  return `${jst.getUTCMonth() + 1}月${jst.getUTCDate()}日 9:00 に更新`;
}

// ---- 日替わりコスメ枠（2026-11-26 0502 #2/#3、0902 #2 で拡張） ----
// スキンの日替わり 6点とは別枠で、コントレイル 2点＋スプレー 2点＋
// グライダー 2点＋ツルハシ 2点＋エモート 2点の日替わり枠。
// 決定的な疑似乱数（JST 9:00 切り替えの日付 seed）で、同じ営業日は同じ品揃え。
// 購入は Vコインのみ。デフォルト品（初期所持・非売品）・隠しエモートは除く。

import {
  CONTRAILS,
  GLIDERS,
  PICKAXES,
  SPRAYS,
  getContrailById,
  getGliderById,
  getPickaxeById,
  getSprayById,
  isContrailOwned,
  isGliderOwned,
  isPickaxeOwned,
  isSprayOwned,
  unlockContrail,
  unlockGlider,
  unlockPickaxe,
  unlockSpray,
} from "./fortniteCosmetics";

/** ショップで買えるコスメの種別（スキンは別枠の ShopItem）。 */
export type CosmeticShopKind = "contrail" | "spray" | "glider" | "pickaxe" | "emote";

/** 購入履歴・ウィッシュリストで使う全種別（スキン含む）。 */
export type ShopPurchaseKind = "skin" | CosmeticShopKind;

export interface CosmeticShopItem {
  kind: CosmeticShopKind;
  id: string;
  price: number;
}

/** 1日のコスメ枠に出す点数（各2点×5種＝10点）。 */
export const DAILY_COSMETIC_SHOP_COUNT = 10;
/** コスメ枠のうちコントレイルの点数。 */
export const DAILY_COSMETIC_SHOP_CONTRAIL_COUNT = 2;
/** コスメ枠のうちスプレーの点数。 */
export const DAILY_COSMETIC_SHOP_SPRAY_COUNT = 2;
/** コスメ枠のうちグライダーの点数。 */
export const DAILY_COSMETIC_SHOP_GLIDER_COUNT = 2;
/** コスメ枠のうちツルハシの点数。 */
export const DAILY_COSMETIC_SHOP_PICKAXE_COUNT = 2;
/** コスメ枠のうちエモートの点数。 */
export const DAILY_COSMETIC_SHOP_EMOTE_COUNT = 2;

export function getDailyCosmeticShop(date: Date = new Date()): CosmeticShopItem[] {
  const rng = mulberry32(dateSeed(date));
  const pick = <T extends { id: string; price: number }>(
    pool: T[],
    count: number,
  ): T[] => {
    const shuffled = [...pool];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = shuffled[i];
      shuffled[i] = shuffled[j];
      shuffled[j] = tmp;
    }
    return shuffled.slice(0, count);
  };
  const contrails = pick(
    CONTRAILS.filter((c) => c.id !== "contrail-default"),
    DAILY_COSMETIC_SHOP_CONTRAIL_COUNT,
  ).map((c) => ({ kind: "contrail" as const, id: c.id, price: c.price }));
  const sprays = pick(
    SPRAYS.filter((s) => s.id !== "spray-gg"),
    DAILY_COSMETIC_SHOP_SPRAY_COUNT,
  ).map((s) => ({ kind: "spray" as const, id: s.id, price: s.price }));
  const gliders = pick(
    GLIDERS.filter((g) => g.id !== "glider-default"),
    DAILY_COSMETIC_SHOP_GLIDER_COUNT,
  ).map((g) => ({ kind: "glider" as const, id: g.id, price: g.price }));
  const pickaxes = pick(
    PICKAXES.filter((p) => p.id !== "pickaxe-default"),
    DAILY_COSMETIC_SHOP_PICKAXE_COUNT,
  ).map((p) => ({ kind: "pickaxe" as const, id: p.id, price: p.price }));
  const emotes = pick(
    EMOTES.filter((e) => e.id !== "wave" && !e.secret),
    DAILY_COSMETIC_SHOP_EMOTE_COUNT,
  ).map((e) => ({ kind: "emote" as const, id: e.id, price: e.price }));
  return [...contrails, ...sprays, ...gliders, ...pickaxes, ...emotes];
}

/** コスメ種別ごとのカタログ定義（名前・レアリティ・価格）。 */
export function getCosmeticDef(
  kind: ShopPurchaseKind,
  id: string,
): { name: string; rarity: string; price: number } | null {
  switch (kind) {
    case "skin": {
      const s = getSkinById(id);
      return s ? { name: s.name, rarity: s.rarity, price: s.price } : null;
    }
    case "contrail": {
      const d = getContrailById(id);
      return d ? { name: d.name, rarity: d.rarity, price: d.price } : null;
    }
    case "spray": {
      const d = getSprayById(id);
      return d ? { name: d.name, rarity: d.rarity, price: d.price } : null;
    }
    case "glider": {
      const d = getGliderById(id);
      return d ? { name: d.name, rarity: d.rarity, price: d.price } : null;
    }
    case "pickaxe": {
      const d = getPickaxeById(id);
      return d ? { name: d.name, rarity: d.rarity, price: d.price } : null;
    }
    case "emote": {
      const d = getEmoteById(id);
      return d ? { name: d.name, rarity: d.rarity, price: d.price } : null;
    }
    default:
      return null;
  }
}

/** コスメ種別の日本語名（購入履歴・ウィッシュリスト表示用）。 */
export const SHOP_KIND_LABELS: Record<ShopPurchaseKind, string> = {
  skin: "スキン",
  contrail: "コントレイル",
  spray: "スプレー",
  glider: "グライダー",
  pickaxe: "ツルハシ",
  emote: "エモート",
};

function isCosmeticOwned(kind: CosmeticShopKind, id: string): boolean {
  switch (kind) {
    case "contrail":
      return isContrailOwned(id);
    case "spray":
      return isSprayOwned(id);
    case "glider":
      return isGliderOwned(id);
    case "pickaxe":
      return isPickaxeOwned(id);
    case "emote":
      return isEmoteOwned(id);
    default:
      return false;
  }
}

function unlockCosmetic(kind: CosmeticShopKind, id: string): boolean {
  switch (kind) {
    case "contrail":
      return unlockContrail(id);
    case "spray":
      return unlockSpray(id);
    case "glider":
      return unlockGlider(id);
    case "pickaxe":
      return unlockPickaxe(id);
    case "emote":
      return unlockEmote(id);
    default:
      return false;
  }
}

/**
 * コスメ枠で買う。成功時は Vコインを引いて解放し、購入履歴に記録する
 * （0902 #4）。品揃えに無い・既に所持・残高不足の場合は ok:false と
 * 日本語の reason。nowMs はテスト用の購入時刻（省略時は Date.now()）。
 */
export function buyCosmeticShopItem(
  kind: CosmeticShopKind,
  id: string,
  nowMs: number = Date.now(),
): { ok: boolean; reason?: string; purchaseId?: string } {
  const shop = getDailyCosmeticShop();
  const item = shop.find((i) => i.kind === kind && i.id === id);
  if (!item) return { ok: false, reason: "ショップにありません" };
  if (isCosmeticOwned(kind, id)) return { ok: false, reason: "すでに持っています" };
  const def = getCosmeticDef(kind, id);
  const price = def ? def.price : item.price;
  if (getVCoinBalance() < price) return { ok: false, reason: "Vコインが足りません" };
  if (!spendVCoins(price)) return { ok: false, reason: "Vコインが足りません" };
  const ok = unlockCosmetic(kind, id);
  if (!ok) {
    // 二重購入などで解放できなかった場合は返金する（スキン枠と同じ流儀）。
    addVCoins(price);
    return { ok: false, reason: "購入できませんでした（すでに持っています）" };
  }
  const purchaseId = recordPurchase(kind, id, price, nowMs);
  return { ok: true, purchaseId };
}

/**
 * ショップで買ったアイテムをその場で装備する（0902 #10・ショップ購入側）。
 * 未所持・存在しない id は false。バトルパス受け取り側は Team B 担当。
 */
export function equipShopItem(kind: ShopPurchaseKind, id: string): boolean {
  switch (kind) {
    case "skin":
      return setEquippedSkin(id);
    case "contrail":
      return setEquippedContrail(id);
    case "spray":
      return setEquippedSpray(id);
    case "glider":
      return setEquippedGlider(id);
    case "pickaxe":
      return setEquippedPickaxe(id);
    case "emote":
      return setEquippedEmote(id);
    default:
      return false;
  }
}

// ---- ウィッシュリスト（2302 #6、0902 #3 で全種別に拡張） ----
// 本家は気になるアイテム全般にハートを付け、ショップに再登場したときに
// 通知が届く。xcord は保存＋一覧表示＋今日のショップに並んだときの
// バナー表示まで。プッシュ通知の仕組みはないため、ショップを開いたときの
// バナーが再登場の通知にあたる。
// 保存形式：スキンは従来どおり素の id（"ranger"）、それ以外は
// "種別:id"（"glider:glider-cloud"）。旧セーブ（スキン id のみ）も読める。

const WISHLIST_KEY = "xcord:fortnite:shop:wishlist";

/** ウィッシュリストの1件（種別＋id）。 */
export interface WishlistEntry {
  kind: ShopPurchaseKind;
  id: string;
}

const SHOP_KINDS: ShopPurchaseKind[] = [
  "skin",
  "contrail",
  "spray",
  "glider",
  "pickaxe",
  "emote",
];

function wishlistEntryKey(entry: WishlistEntry): string {
  return entry.kind === "skin" ? entry.id : `${entry.kind}:${entry.id}`;
}

function wishlistEntryExists(kind: ShopPurchaseKind, id: string): boolean {
  return getCosmeticDef(kind, id) !== null;
}

function parseWishlistEntry(raw: string): WishlistEntry | null {
  const colon = raw.indexOf(":");
  if (colon > 0) {
    const kind = raw.slice(0, colon) as ShopPurchaseKind;
    const id = raw.slice(colon + 1);
    if (!SHOP_KINDS.includes(kind) || !id) return null;
    if (!wishlistEntryExists(kind, id)) return null;
    return { kind, id };
  }
  // 素の id はスキン（旧セーブとの互換）。
  if (!wishlistEntryExists("skin", raw)) return null;
  return { kind: "skin", id: raw };
}

function loadWishlistEntries(): WishlistEntry[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(WISHLIST_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: WishlistEntry[] = [];
    for (const item of parsed) {
      if (typeof item !== "string") continue;
      const entry = parseWishlistEntry(item);
      if (entry && !out.some((e) => e.kind === entry.kind && e.id === entry.id)) {
        out.push(entry);
      }
    }
    return out;
  } catch {
    return [];
  }
}

function saveWishlistEntries(entries: WishlistEntry[]): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(
      WISHLIST_KEY,
      JSON.stringify(entries.map(wishlistEntryKey)),
    );
  } catch {
    // 保存失敗時は無視（ゲームは続行できる）。
  }
}

/** ウィッシュリストの全件（種別付き）。 */
export function getWishlistEntries(): WishlistEntry[] {
  return loadWishlistEntries();
}

/** ウィッシュリストに入っているスキン id 一覧（旧 API・互換用）。 */
export function getWishlist(): string[] {
  return loadWishlistEntries()
    .filter((e) => e.kind === "skin")
    .map((e) => e.id);
}

/** ウィッシュリストに入っているか（kind 省略時はスキン）。 */
export function isWishlisted(id: string, kind: ShopPurchaseKind = "skin"): boolean {
  return loadWishlistEntries().some((e) => e.kind === kind && e.id === id);
}

/**
 * ウィッシュリストの追加／解除を切り替える。
 * 返り値は切り替え後の状態（true = リスト入り）。存在しない id は false。
 */
export function toggleWishlist(
  id: string,
  kind: ShopPurchaseKind = "skin",
): boolean {
  if (!wishlistEntryExists(kind, id)) return false;
  const list = loadWishlistEntries();
  const idx = list.findIndex((e) => e.kind === kind && e.id === id);
  if (idx >= 0) {
    list.splice(idx, 1);
    saveWishlistEntries(list);
    return false;
  }
  list.push({ kind, id });
  saveWishlistEntries(list);
  return true;
}

/** ウィッシュリストのうち、今日のショップに並んでいるスキン id 一覧（旧 API・互換用）。 */
export function getWishlistInShop(date: Date = new Date()): string[] {
  const today = new Set(getDailyShop(date).map((i) => i.skinId));
  return loadWishlistEntries()
    .filter((e) => e.kind === "skin" && today.has(e.id))
    .map((e) => e.id);
}

/** ウィッシュリストのうち、今日のショップに並んでいる全種別の項目一覧。 */
export function getWishlistEntriesInShop(date: Date = new Date()): WishlistEntry[] {
  const todaySkins = new Set(getDailyShop(date).map((i) => i.skinId));
  const todayCosmetics = new Set(
    getDailyCosmeticShop(date).map((i) => `${i.kind}:${i.id}`),
  );
  return loadWishlistEntries().filter(
    (e) =>
      (e.kind === "skin" && todaySkins.has(e.id)) ||
      (e.kind !== "skin" && todayCosmetics.has(`${e.kind}:${e.id}`)),
  );
}

// ---- 購入履歴・取り消し・返品（2026-11-26 0902 #4） ----
// 本家（Epic 公式 fortnite.com「Cancel Purchase」）の2つの取り消し手段を
// 再現する。(1) Cancel Purchase＝購入から24時間以内・未使用なら取り消して
// Vコイン返金（アイテム画面＝購入履歴から直接）。(2) Return Ticket＝
// 30日以内の対象購入を返品。最初3枚、365日に1枚補充、上限3枚。
// 「未使用」は「現在装備していないこと」で判定する（装備中なら
// ロッカーで別アイテムに着替えてから取り消せる）。返金チケットは
// 使用済み（装備中）でも返品できるのが取り消しとの違い。
// 課金はなし。返すのはゲーム内通貨 Vコインのみ。

export interface ShopPurchaseRecord {
  /** 購入履歴内の一意な id（"pur-"＋時刻＋乱数）。 */
  id: string;
  kind: ShopPurchaseKind;
  itemId: string;
  price: number;
  /** 購入時刻（ms since epoch）。 */
  purchasedAt: number;
  /** "cancelled"＝取り消し済み、"returned"＝返品チケットで返品済み。 */
  status: "active" | "cancelled" | "returned";
}

const PURCHASE_HISTORY_KEY = "xcord:fortnite:shop:purchases";
/** 購入履歴の保存上限（超えたら古いものから捨てる）。 */
export const PURCHASE_HISTORY_MAX = 200;
/** Cancel Purchase の期限（購入から24時間以内）。 */
export const CANCEL_PURCHASE_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Return Ticket の対象期間（購入から30日以内）。 */
export const RETURN_TICKET_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
/** Return Ticket の初期枚数・上限。 */
export const RETURN_TICKET_INITIAL = 3;
export const RETURN_TICKET_MAX = 3;
/** Return Ticket の補充間隔（365日に1枚）。 */
export const RETURN_TICKET_REFILL_MS = 365 * 24 * 60 * 60 * 1000;

const RETURN_TICKET_KEY = "xcord:fortnite:shop:returnTickets";

function loadPurchaseHistory(): ShopPurchaseRecord[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(PURCHASE_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (r): r is ShopPurchaseRecord =>
        typeof r === "object" &&
        r !== null &&
        typeof (r as ShopPurchaseRecord).id === "string" &&
        typeof (r as ShopPurchaseRecord).itemId === "string" &&
        typeof (r as ShopPurchaseRecord).price === "number" &&
        typeof (r as ShopPurchaseRecord).purchasedAt === "number" &&
        SHOP_KINDS.includes((r as ShopPurchaseRecord).kind) &&
        ((r as ShopPurchaseRecord).status === "active" ||
          (r as ShopPurchaseRecord).status === "cancelled" ||
          (r as ShopPurchaseRecord).status === "returned"),
    );
  } catch {
    return [];
  }
}

function savePurchaseHistory(records: ShopPurchaseRecord[]): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(
      PURCHASE_HISTORY_KEY,
      JSON.stringify(records.slice(-PURCHASE_HISTORY_MAX)),
    );
  } catch {
    // 保存失敗時は無視（ゲームは続行できる）。
  }
}

function recordPurchase(
  kind: ShopPurchaseKind,
  itemId: string,
  price: number,
  nowMs: number,
): string {
  const id = `pur-${nowMs.toString(36)}-${Math.floor(Math.random() * 0xffffff).toString(36)}`;
  const records = loadPurchaseHistory();
  records.push({ id, kind, itemId, price, purchasedAt: nowMs, status: "active" });
  savePurchaseHistory(records);
  return id;
}

/** 購入履歴（新しい順）。 */
export function getPurchaseHistory(): ShopPurchaseRecord[] {
  return [...loadPurchaseHistory()].sort((a, b) => b.purchasedAt - a.purchasedAt);
}

/** アイテムが「使用済み」か（現在装備中なら使用済みとみなす）。 */
export function isShopItemUsed(kind: ShopPurchaseKind, id: string): boolean {
  switch (kind) {
    case "skin":
      return getEquippedSkinId() === id;
    case "contrail":
      return getEquippedContrailId() === id;
    case "spray":
      return getEquippedSprayId() === id;
    case "glider":
      return getEquippedGliderId() === id;
    case "pickaxe":
      return getEquippedPickaxeId() === id;
    case "emote":
      return getEquippedEmoteId() === id;
    default:
      return false;
  }
}

function removeShopItem(kind: ShopPurchaseKind, id: string): boolean {
  switch (kind) {
    case "skin":
      return removeSkin(id);
    case "contrail":
      return removeContrail(id);
    case "spray":
      return removeSpray(id);
    case "glider":
      return removeGlider(id);
    case "pickaxe":
      return removePickaxe(id);
    case "emote":
      return removeEmote(id);
    default:
      return false;
  }
}

/**
 * Cancel Purchase：購入から24時間以内・未使用（未装備）なら取り消して
 * Vコインを返金する。nowMs はテスト用の現在時刻（省略時は Date.now()）。
 */
export function cancelPurchase(
  purchaseId: string,
  nowMs: number = Date.now(),
): { ok: boolean; reason?: string } {
  const records = loadPurchaseHistory();
  const record = records.find((r) => r.id === purchaseId);
  if (!record) return { ok: false, reason: "購入履歴が見つかりません" };
  if (record.status !== "active") {
    return { ok: false, reason: "すでに取り消し・返品済みです" };
  }
  if (nowMs - record.purchasedAt > CANCEL_PURCHASE_WINDOW_MS) {
    return { ok: false, reason: "購入から24時間を超えているため取り消しできません" };
  }
  if (isShopItemUsed(record.kind, record.itemId)) {
    return {
      ok: false,
      reason: "装備中（使用済み）のため取り消しできません。ロッカーで別のアイテムに着替えてください",
    };
  }
  removeShopItem(record.kind, record.itemId);
  addVCoins(record.price);
  record.status = "cancelled";
  savePurchaseHistory(records);
  return { ok: true };
}

interface ReturnTicketSave {
  tickets: number;
  /** 最後に補充判定をした時刻（ms）。 */
  lastRefillAt: number;
}

function loadReturnTicketSave(nowMs: number): ReturnTicketSave {
  const fallback: ReturnTicketSave = {
    tickets: RETURN_TICKET_INITIAL,
    lastRefillAt: nowMs,
  };
  if (typeof localStorage === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(RETURN_TICKET_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<ReturnTicketSave>;
    const tickets =
      typeof parsed.tickets === "number" && Number.isFinite(parsed.tickets)
        ? Math.max(0, Math.min(RETURN_TICKET_MAX, Math.floor(parsed.tickets)))
        : RETURN_TICKET_INITIAL;
    const lastRefillAt =
      typeof parsed.lastRefillAt === "number" && Number.isFinite(parsed.lastRefillAt)
        ? parsed.lastRefillAt
        : nowMs;
    return { tickets, lastRefillAt };
  } catch {
    return fallback;
  }
}

function saveReturnTicketSave(save: ReturnTicketSave): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(RETURN_TICKET_KEY, JSON.stringify(save));
  } catch {
    // 保存失敗時は無視。
  }
}

/**
 * Return Ticket の残り枚数。365日ごとに1枚補充（上限3枚）。
 * nowMs はテスト用の現在時刻（省略時は Date.now()）。
 */
export function getReturnTickets(nowMs: number = Date.now()): number {
  const save = loadReturnTicketSave(nowMs);
  if (nowMs <= save.lastRefillAt) return save.tickets;
  const refills = Math.floor((nowMs - save.lastRefillAt) / RETURN_TICKET_REFILL_MS);
  if (refills <= 0) return save.tickets;
  const next: ReturnTicketSave = {
    tickets: Math.min(RETURN_TICKET_MAX, save.tickets + refills),
    lastRefillAt: save.lastRefillAt + refills * RETURN_TICKET_REFILL_MS,
  };
  saveReturnTicketSave(next);
  return next.tickets;
}

/**
 * Return Ticket で返品する：30日以内の対象購入を返品し、Vコインを返金して
 * チケットを1枚消費する。装備中でも返品できる（取り消しとの違い）。
 * nowMs はテスト用の現在時刻（省略時は Date.now()）。
 */
export function returnPurchaseWithTicket(
  purchaseId: string,
  nowMs: number = Date.now(),
): { ok: boolean; reason?: string } {
  const records = loadPurchaseHistory();
  const record = records.find((r) => r.id === purchaseId);
  if (!record) return { ok: false, reason: "購入履歴が見つかりません" };
  if (record.status !== "active") {
    return { ok: false, reason: "すでに取り消し・返品済みです" };
  }
  if (nowMs - record.purchasedAt > RETURN_TICKET_WINDOW_MS) {
    return { ok: false, reason: "購入から30日を超えているため返品できません" };
  }
  if (getReturnTickets(nowMs) <= 0) {
    return { ok: false, reason: "返品チケットがありません" };
  }
  removeShopItem(record.kind, record.itemId);
  addVCoins(record.price);
  const save = loadReturnTicketSave(nowMs);
  saveReturnTicketSave({ tickets: save.tickets - 1, lastRefillAt: save.lastRefillAt });
  record.status = "returned";
  savePurchaseHistory(records);
  return { ok: true };
}

// ---- 長押し購入（2026-11-26 0902 #5） ----
// 本家は購入ボタンを長押しして確定する。xcord の購入ボタンも長押し確定に
// する。FortniteShop.tsx の HoldToBuyButton がこの時間だけ押し続けて
// 初めて購入を実行する。キーボード操作でも同じ（Enter/Space を押し続ける）。
/** 購入確定までにボタンを押し続ける時間（ms）。 */
export const HOLD_TO_BUY_MS = 800;
