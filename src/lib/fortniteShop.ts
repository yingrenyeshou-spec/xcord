// フォートナイトのアイテムショップ（日替わり）。
// リアルマネーの課金はなし。購入は Vコイン（ゲーム内通貨）のみ。
// スキンカタログは B班の src/lib/fortniteCosmetics.ts が提供する
// （SKINS / getSkinById / unlockSkin / isSkinOwned）。
// SKINS が空（B班未完成・カタログ未登録）の場合は空の品揃えを返す。

import { mulberry32 } from "./fortniteTypes";
import {
  SKINS,
  getSkinById,
  isSkinOwned,
  unlockSkin,
} from "./fortniteCosmetics";
import { getVCoinBalance, spendVCoins } from "./fortniteCurrency";

export interface ShopItem {
  skinId: string;
  price: number;
}

/** 1日のショップに出す点数。 */
export const DAILY_SHOP_COUNT = 6;

/** デフォルトスキン（初期所持・非売品）は品揃えから除く。 */
const DEFAULT_SKIN_ID = "default";

function dateSeed(date: Date): number {
  const y = date.getFullYear();
  const m = date.getMonth() + 1;
  const d = date.getDate();
  return y * 10000 + m * 100 + d;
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
 * ショップでスキンを買う。成功時は Vコインを引いてスキンを解放する。
 * 品揃えに無い・既に所持・残高不足の場合は ok:false と日本語の reason。
 */
export function buyShopItem(skinId: string): { ok: boolean; reason?: string } {
  const shop = getDailyShop();
  const item = shop.find((i) => i.skinId === skinId);
  if (!item) return { ok: false, reason: "ショップにありません" };
  if (isSkinOwned(skinId)) return { ok: false, reason: "すでに持っています" };
  const skin = getSkinById(skinId);
  const price = skin ? skin.price : item.price;
  if (getVCoinBalance() < price) return { ok: false, reason: "Vコインが足りません" };
  if (!spendVCoins(price)) return { ok: false, reason: "Vコインが足りません" };
  unlockSkin(skinId);
  return { ok: true };
}

/** 「明日 9:00 に更新」的な表示用文字列（日付計算は簡易）。 */
export function getShopResetLabel(date: Date = new Date()): string {
  const tomorrow = new Date(date);
  tomorrow.setDate(tomorrow.getDate() + 1);
  return `${tomorrow.getMonth() + 1}月${tomorrow.getDate()}日 9:00 に更新`;
}

// ---- ウィッシュリスト（2302 #6：本家は気になるアイテムにハートを付け、
// ショップに再登場したときに通知が届く。xcord は保存＋一覧表示＋
// 今日のショップに並んだときの表示まで。プッシュ通知の仕組みはない） ----

const WISHLIST_KEY = "xcord:fortnite:shop:wishlist";

function loadWishlist(): string[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(WISHLIST_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    // カタログに無い id は捨てる（将来の削除・改名に備える）。
    return parsed.filter(
      (id): id is string =>
        typeof id === "string" && SKINS.some((s) => s.id === id),
    );
  } catch {
    return [];
  }
}

function saveWishlist(ids: string[]): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(WISHLIST_KEY, JSON.stringify(ids));
  } catch {
    // 保存失敗時は無視（ゲームは続行できる）。
  }
}

/** ウィッシュリストに入っているスキン id 一覧。 */
export function getWishlist(): string[] {
  return loadWishlist();
}

/** ウィッシュリストに入っているか。 */
export function isWishlisted(skinId: string): boolean {
  return loadWishlist().includes(skinId);
}

/**
 * ウィッシュリストの追加／解除を切り替える。
 * 返り値は切り替え後の状態（true = リスト入り）。存在しない id は false。
 */
export function toggleWishlist(skinId: string): boolean {
  if (!getSkinById(skinId)) return false;
  const list = loadWishlist();
  const idx = list.indexOf(skinId);
  if (idx >= 0) {
    list.splice(idx, 1);
    saveWishlist(list);
    return false;
  }
  list.push(skinId);
  saveWishlist(list);
  return true;
}

/** ウィッシュリストのうち、今日のショップに並んでいるスキン id 一覧。 */
export function getWishlistInShop(date: Date = new Date()): string[] {
  const today = new Set(getDailyShop(date).map((i) => i.skinId));
  return loadWishlist().filter((id) => today.has(id));
}
