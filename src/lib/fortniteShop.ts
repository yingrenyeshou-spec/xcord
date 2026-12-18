// フォートナイトのアイテムショップ（日替わり）。
// リアルマネーの課金はなし。購入は Vコイン（ゲーム内通貨）のみ。
// スキンカタログは B班の src/lib/fortniteCosmetics.ts が提供する
// （SKINS / getSkinById / unlockSkin / isSkinOwned）。
// SKINS が空（B班未完成・カタログ未登録）の場合は空の品揃えを返す。

import { mulberry32, type Rarity } from "./fortniteTypes";
import {
  DOOMSDAY_SALE_END_MS,
  WINTERFEST_2026_DEC20_SALE_END_MS,
  WINTERFEST_2026_DEC24_SALE_END_MS,
  ONE_PIECE_SIDEKICK_IDS,
  ONE_PIECE_SKIN_IDS,
  SKINS,
  getBackBlingById,
  getEquippedBackBlingId,
  getEquippedContrailId,
  getEquippedGliderId,
  getEquippedPickaxeId,
  getEquippedSidekickId,
  getEquippedSkinId,
  getEquippedSprayId,
  getSidekickById,
  getSkinById,
  isBackBlingOwned,
  isOnePieceSaleActive,
  isSidekickOwned,
  isSidekickPurchasable,
  isSkinOwned,
  isSkinPurchasable,
  removeBackBling,
  removeContrail,
  removeGlider,
  removePickaxe,
  removeSidekick,
  removeSkin,
  removeSpray,
  setEquippedBackBlingId,
  setEquippedContrail,
  setEquippedGlider,
  setEquippedPickaxe,
  setEquippedSidekickId,
  setEquippedSkin,
  setEquippedSpray,
  unlockBackBling,
  unlockSidekick,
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
import {
  LOBBY_BGM_TRACKS,
  getLobbyBgmShopPrice,
  getLobbyBgmTrackId,
  isLobbyBgmTrackOwned,
  removeLobbyBgmTrack,
  setLobbyBgmTrackId,
  unlockLobbyBgmTrack,
} from "./fortniteAudio";

export interface ShopItem {
  skinId: string;
  price: number;
}

/** 1日のショップに出す点数。 */
export const DAILY_SHOP_COUNT = 6;

/** コラボ販売中に注目枠へ必ず入れるワンピーススキンの点数（19巡 新-1）。 */
export const DAILY_ONEPIECE_COUNT = 3;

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
 * 注目枠（スキン6点）の seed（1902 B-4：本家の注目アイテムは 48時間滞在）。
 * UTC 日付をエポックからの日数に直して 2日単位に丸めるため、2日連続で
 * 同じ品揃えになり、その次の 2日で入れ替わる。日付 seed（YYYYMMDD）は
 * 線形な日数ではないため、そのまま 2 で割ってはいけない。
 * デイリーコスメ枠は 24時間のまま（dateSeed を使う）。
 */
function featuredSeed(date: Date): number {
  const days = Math.floor(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) /
      86400000,
  );
  return Math.floor(days / 2);
}

/**
 * 今日（date 指定時はその日）の注目枠の品揃え（1902 B-4：48時間滞在）。
 * 2日単位の seed にした決定的な疑似乱数で、デフォルト以外の
 * スキンから 6点選ぶ。同じ 2日間は同じ品揃え、次の 2日間は（高確率で）
 * 違う品揃え。price はスキンカタログの price をそのまま使う。
 * ショップ全体のリセットは毎日 00:00 UTC（＝09:00 JST）のまま
 * （getNextShopReset・SHOP_RESET_HOUR_JST 参照）。
 * 2026-11-28 19巡 新-1：ワンピースコラボ販売中はコラボスキンを
 * 3点まで必ず含める（残り3点は通常抽選）。パス専用スキンは対象外。
 * 期間終了した限定スキンは品揃えから外す。
 */
export function getDailyShop(date: Date = new Date()): ShopItem[] {
  if (!Array.isArray(SKINS) || SKINS.length === 0) return [];
  const purchasable = SKINS.filter(
    (s) => s.id !== DEFAULT_SKIN_ID && isSkinPurchasable(s.id, date),
  );
  if (purchasable.length === 0) return [];
  const rng = mulberry32(featuredSeed(date));
  // Fisher-Yates シャッフル（決定的）。
  const shuffled = [...purchasable];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = shuffled[i];
    shuffled[i] = shuffled[j];
    shuffled[j] = tmp;
  }
  // ワンピースコラボ販売中：コラボスキンを3点まで必ず含める。
  // （シャッフル済みの中からコラボ品を先に3点取り、残りを通常品で埋める。）
  if (isOnePieceSaleActive(date)) {
    const op = shuffled.filter((s) => ONE_PIECE_SKIN_IDS.includes(s.id));
    const rest = shuffled.filter((s) => !ONE_PIECE_SKIN_IDS.includes(s.id));
    const picked = [
      ...op.slice(0, DAILY_ONEPIECE_COUNT),
      ...rest.slice(0, DAILY_SHOP_COUNT - DAILY_ONEPIECE_COUNT),
    ];
    // コラボ品が3点に満たない日は通常品で埋める（将来の追加・削除に備える）。
    if (picked.length < DAILY_SHOP_COUNT) {
      const used = new Set(picked.map((s) => s.id));
      for (const s of rest) {
        if (picked.length >= DAILY_SHOP_COUNT) break;
        if (!used.has(s.id)) picked.push(s);
      }
    }
    return picked.slice(0, DAILY_SHOP_COUNT).map((s) => ({
      skinId: s.id,
      price: s.price,
    }));
  }
  return shuffled.slice(0, DAILY_SHOP_COUNT).map((s) => ({
    skinId: s.id,
    price: s.price,
  }));
}

// ---- デイリースキン枠（26巡 BP-17） ----
// 本家のアイテムショップは「注目（48時間）」と「デイリー（24時間）」の
// 2本立て。注目枠は高レア品 6点で 48時間滞在、デイリー枠は低〜中レア品
// 4〜6点で 24時間ごとに入れ替わる。xcord は注目枠（getDailyShop・48時間）
// しかなかったため、24時間 seed のデイリースキン枠を追加する。
// 品揃えの抽選ロジックは注目枠のものを流用する（決定的な Fisher-Yates
// シャッフル）。注目枠の当日分とは重複しない。
// ショップ画面の表示配線はコンポーネント側への申し送り（FortniteShop.tsx）。
// デイリーコスメ枠（コントレイル等 12点）は従来通り 24時間のまま。

/** デイリースキン枠の点数（本家は 4〜6点。xcord は 4点）。 */
export const DAILY_SKIN_FRAME_COUNT = 4;
/** デイリースキン枠の対象レアリティ（低〜中レア。本家通り）。 */
export const DAILY_SKIN_FRAME_RARITIES: readonly Rarity[] = [
  "common",
  "uncommon",
  "rare",
];

/**
 * 今日（date 指定時はその日）のデイリースキン枠の品揃え（24時間で入れ替わる）。
 * JST 9:00 切り替えの日付 seed（dateSeed）で決定的に抽選する。
 * 注目枠の当日分・デフォルトスキン・パス専用・販売終了品は除く。
 */
export function getDailySkinFrame(date: Date = new Date()): ShopItem[] {
  if (!Array.isArray(SKINS) || SKINS.length === 0) return [];
  const featuredIds = new Set(getDailyShop(date).map((i) => i.skinId));
  const pool = SKINS.filter(
    (s) =>
      s.id !== DEFAULT_SKIN_ID &&
      !featuredIds.has(s.id) &&
      DAILY_SKIN_FRAME_RARITIES.includes(s.rarity) &&
      isSkinPurchasable(s.id, date),
  );
  if (pool.length === 0) return [];
  const rng = mulberry32(dateSeed(date));
  const shuffled = [...pool];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = shuffled[i];
    shuffled[i] = shuffled[j];
    shuffled[j] = tmp;
  }
  return shuffled.slice(0, DAILY_SKIN_FRAME_COUNT).map((s) => ({
    skinId: s.id,
    price: s.price,
  }));
}

/**
 * スキン枠の購入（注目枠・デイリー枠の共通処理）。
 * 品揃えに無い・既に所持・残高不足の場合は ok:false と日本語の reason。
 */
function buySkinFromList(
  list: ShopItem[],
  skinId: string,
  nowMs: number,
): { ok: boolean; reason?: string; purchaseId?: string } {
  const item = list.find((i) => i.skinId === skinId);
  if (!item) return { ok: false, reason: "ショップにありません" };
  // 期間限定スキンの販売終了チェック（19巡 新-1。念のための二重ガード。
  // getDailyShop / getDailySkinFrame が期間終了品を品揃えから外すため
  // 通常はここに来ない）。
  if (!isSkinPurchasable(skinId)) {
    return { ok: false, reason: "販売が終了しています" };
  }
  if (isSkinOwned(skinId)) return { ok: false, reason: "すでに持っています" };
  const skin = getSkinById(skinId);
  const price = skin ? skin.price : item.price;
  if (getVCoinBalance() < price) return { ok: false, reason: "Vコインが足りません" };
  if (!spendVCoins(price)) return { ok: false, reason: "Vコインが足りません" };
  unlockSkin(skinId);
  const purchaseId = recordPurchase("skin", skinId, price, nowMs);
  return { ok: true, purchaseId };
}

// ---- ワンピースコラボ欄（BP-21・2026-11-29 31巡） ----
// 本家はワンピース全品が 2026-11-13〜12-05 までショップに常時並ぶ
// （バギー 1,600 V-Bucks も常時販売）。xcord は注目枠の48時間抽選で
// コラボ品を3点までしか出さず、バギーは当たった2日間しか買えなかった。
// コラボ販売期間中はスキン6人＋サイドキック1点（チョッパー。2026-12-04
// L-35 でスキンから移行）をこの欄に常時並べる。注目枠（getDailyShop）
// のワンピース3点はそのまま残す（19巡プローブの期待値を維持する）。
// 画面側はこの欄を独立セクションとして表示すること（申し送り）。
// バギーバンドル（本家は11/13に単品セットあり）までは含めない。

/**
 * ワンピースコラボ欄の1件（種別付き。スキン枠の ShopItem とは別形）。
 * チョッパーは 2026-12-04 L-35 でスキンからサイドキックに移行したため
 * kind: "sidekick" で返す。画面側は kind で表示・購入を分けること。
 */
export interface OnePieceShopItem {
  kind: ShopPurchaseKind;
  id: string;
  price: number;
}

/**
 * 今日（date 指定時はその日）のワンピースコラボ欄の品揃え。
 * 販売期間中はワンピースのスキン6人＋サイドキック1点（チョッパー）、
 * 期間外は空。パス専用・販売終了品は含まない（isSkinPurchasable /
 * isSidekickPurchasable で判定する）。
 */
export function getOnePieceShop(date: Date = new Date()): OnePieceShopItem[] {
  if (!isOnePieceSaleActive(date)) return [];
  const skins = ONE_PIECE_SKIN_IDS.map((id) => getSkinById(id))
    .filter(
      (s): s is NonNullable<typeof s> =>
        !!s && isSkinPurchasable(s.id, date),
    )
    .map((s) => ({ kind: "skin" as const, id: s.id, price: s.price }));
  const sidekicks = ONE_PIECE_SIDEKICK_IDS.map((id) => getSidekickById(id))
    .filter(
      (s): s is NonNullable<typeof s> =>
        !!s && isSidekickPurchasable(s.id, date),
    )
    .map((s) => ({ kind: "sidekick" as const, id: s.id, price: s.price }));
  return [...skins, ...sidekicks];
}

/**
 * ワンピースコラボ欄で買う（種別付き。スキン／サイドキック共通）。
 * 品揃えに無い・既に所持・残高不足の場合は ok:false と日本語の reason。
 * nowMs はテスト用の購入時刻（省略時は Date.now()）。date はテスト用の
 * 営業日（省略時は今日）。サイドキックは unlockSidekick で付与し、
 * 購入履歴にも kind: "sidekick" で記録する（取り消し・返品も同じ種別）。
 */
export function buyOnePieceShopItem(
  kind: ShopPurchaseKind,
  id: string,
  nowMs: number = Date.now(),
  date: Date = new Date(),
): { ok: boolean; reason?: string; purchaseId?: string } {
  const list = getOnePieceShop(date);
  const item = list.find((i) => i.kind === kind && i.id === id);
  if (!item) return { ok: false, reason: "ショップにありません" };
  if (kind === "sidekick") {
    if (!isSidekickPurchasable(id, date)) {
      return { ok: false, reason: "販売が終了しています" };
    }
    if (isSidekickOwned(id)) return { ok: false, reason: "すでに持っています" };
    const def = getSidekickById(id);
    const price = def ? def.price : item.price;
    if (getVCoinBalance() < price) return { ok: false, reason: "Vコインが足りません" };
    if (!spendVCoins(price)) return { ok: false, reason: "Vコインが足りません" };
    if (!unlockSidekick(id)) {
      // 二重購入などで解放できなかった場合は返金する（スキン枠と同じ流儀）。
      addVCoins(price);
      return { ok: false, reason: "購入できませんでした（すでに持っています）" };
    }
    const purchaseId = recordPurchase("sidekick", id, price, nowMs);
    return { ok: true, purchaseId };
  }
  return buySkinFromList(
    list
      .filter((i) => i.kind === "skin")
      .map((i) => ({ skinId: i.id, price: i.price })),
    id,
    nowMs,
  );
}

// ---- Dune: Part Three コラボ Wave 2 欄（2026-12-17 L-50） ----
// Epic 公式ティーザー「Emperor. Atreides.」（2026-12-16）で
// エンペラー・アトレイデス（ポール）のスキンだけが公式確定している。
// 報道・リークではスキン2・バックブリング2・ツルハシ2・エモート1・
// ラップ1の計8点とされる。2026-12-18 L-57 で、2体目のスキンが
// Chani (Dune 3)、ツルハシ1点が Chani's Crysknife であることは
// Chani Cup の報酬として確定した（カタログ登録済み）。ただし各価格・
// 投入時刻は依然 Epic 公式未発表で、12月17日リセットのショップにも
// 無く投入は12月18日見込みに後ろ倒し（価格・バンドル・終了日未公表）。
// 推測で価格を埋めないため、
// 未確定の枠は name / price / catalogId を null にして「未発表」表示に
// し、購入もできない。公式確定後はこの表の null を差し替えるだけで
// 販売に切り替えられる（スキン／ツルハシ／エモートは既存カタログへ
// catalogId を入れる。バックブリング／ラップは xcord に種別自体が
// 無いため、種別追加までは購入不可のまま）。
// 購入は Vコイン（ゲーム内獲得のみ）。課金はなし。

/** Dune Wave 2 の枠の種別（バックブリング／ラップは xcord 未対応種別）。 */
export type DuneWave2Kind = "skin" | "backBling" | "pickaxe" | "emote" | "wrap";

/** Dune Wave 2 の種別の日本語名（表示用）。 */
export const DUNE_WAVE2_KIND_LABELS: Record<DuneWave2Kind, string> = {
  skin: "スキン",
  backBling: "バックブリング",
  pickaxe: "ツルハシ",
  emote: "エモート",
  wrap: "ラップ",
};

/** Dune Wave 2 ショップ枠の1件（未確定項目は null）。 */
export interface DuneWave2ShopItem {
  /** 枠の id（公式確定後も変えない安定キー）。 */
  slotId: string;
  kind: DuneWave2Kind;
  /** 公式確定した名前。未発表は null（推測で埋めない）。 */
  name: string | null;
  /** 公式確定した Vコイン価格。未発表は null。 */
  price: number | null;
  /** 既存カタログ（SKINS / PICKAXES / EMOTES）の id。未登録は null。 */
  catalogId: string | null;
}

/**
 * Dune Wave 2 の全8枠（報道構成：スキン2・バックブリング2・
 * ツルハシ2・エモート1・ラップ1）。
 * 名前が入っているのは公式ティーザーで確定した1点だけ。
 */
export const DUNE_WAVE2_SHOP_ITEMS: readonly DuneWave2ShopItem[] = [
  { slotId: "dune-emperor-atreides", kind: "skin", name: "エンペラー・アトレイデス", price: null, catalogId: null },
  { slotId: "dune-skin-2", kind: "skin", name: "Chani (Dune 3)", price: null, catalogId: "chani-dune3" },
  { slotId: "dune-back-bling-1", kind: "backBling", name: null, price: null, catalogId: null },
  { slotId: "dune-back-bling-2", kind: "backBling", name: null, price: null, catalogId: null },
  { slotId: "dune-pickaxe-1", kind: "pickaxe", name: "Chani's Crysknife", price: null, catalogId: "pickaxe-chanis-crysknife" },
  { slotId: "dune-pickaxe-2", kind: "pickaxe", name: null, price: null, catalogId: null },
  { slotId: "dune-emote-1", kind: "emote", name: null, price: null, catalogId: null },
  { slotId: "dune-wrap-1", kind: "wrap", name: null, price: null, catalogId: null },
];

/** Dune Wave 2 欄の品揃え（全8枠のコピー）。 */
export function getDuneWave2Shop(): DuneWave2ShopItem[] {
  return DUNE_WAVE2_SHOP_ITEMS.map((item) => ({ ...item }));
}

/**
 * その枠が今買えるか。名前・価格・カタログ登録が揃い、かつ
 * xcord に対応種別がある場合のみ true（現時点では全枠 false）。
 */
export function isDuneWave2Purchasable(item: DuneWave2ShopItem): boolean {
  return (
    item.name !== null &&
    item.price !== null &&
    item.catalogId !== null &&
    (item.kind === "skin" || item.kind === "pickaxe" || item.kind === "emote")
  );
}

/**
 * Dune Wave 2 欄で買う。未確定枠は購入できず理由を返す。
 * 公式確定後に表へ名前・価格・catalogId を入れれば、既存カタログ品
 * として Vコインで購入できる（購入履歴にも記録する）。
 * nowMs はテスト用の購入時刻（省略時は Date.now()）。
 */
export function buyDuneWave2ShopItem(
  slotId: string,
  nowMs: number = Date.now(),
): { ok: boolean; reason?: string; purchaseId?: string } {
  const item = DUNE_WAVE2_SHOP_ITEMS.find((i) => i.slotId === slotId);
  if (!item) return { ok: false, reason: "ショップにありません" };
  if (!isDuneWave2Purchasable(item) || item.price === null || item.catalogId === null) {
    return { ok: false, reason: "まだ販売されていません" };
  }
  const kind = item.kind as ShopPurchaseKind;
  if (isShopItemOwned(kind, item.catalogId)) {
    return { ok: false, reason: "すでに持っています" };
  }
  if (getVCoinBalance() < item.price) {
    return { ok: false, reason: "Vコインが足りません" };
  }
  if (!spendVCoins(item.price)) {
    return { ok: false, reason: "Vコインが足りません" };
  }
  if (!unlockShopItem(kind, item.catalogId)) {
    addVCoins(item.price);
    return { ok: false, reason: "購入できませんでした（すでに持っています）" };
  }
  const purchaseId = recordPurchase(kind, item.catalogId, item.price, nowMs);
  return { ok: true, purchaseId };
}

// ---- Family Guy／Winterfest オリジナル欄（2026-12-17 L-52） ----
// Epic 公式（2026-12-17）で、12月20日に Family Guy がショップ投入され、
// Classic Peter Griffin（Santa Peter スタイル付き）・Glenn Quagmire が
// スキン、Stewie Griffin・Brian Griffin（ホリデーセーター）が Sidekick、
// あわせて Masquerade Montague／Fawna／Elfina が Winterfest 期間中に
// 順次投入されることだけが確定している。価格・バンドル構成・
// オリジナル3種の投入日は公式未発表（未確認）。推測で価格を埋めず、
// price / catalogId は null の「価格未発表／近日登場」枠として出す。
// 公式確定後は表へ価格・catalogId を入れれば販売に切り替えられる。
// 購入は Vコイン（ゲーム内獲得のみ）。課金はなし。

/** L-52 欄の枠の種別。 */
export type WinterfestShopKind = "skin" | "sidekick";

/** L-52 欄の種別の日本語名（表示用）。 */
export const WINTERFEST_SHOP_KIND_LABELS: Record<WinterfestShopKind, string> = {
  skin: "スキン",
  sidekick: "サイドキック",
};

/** L-52 ショップ枠の1件（未確定項目は null）。 */
export interface WinterfestShopItem {
  slotId: string;
  kind: WinterfestShopKind;
  /** 公式確定した名前。 */
  name: string;
  /** スタイル等の公式確定した補足。なければ null。 */
  note: string | null;
  /** 投入日（JST 暦日）。未発表は null。 */
  releaseDate: string | null;
  /** 公式確定した Vコイン価格。未発表は null。 */
  price: number | null;
  /** 既存カタログの id。未登録は null。 */
  catalogId: string | null;
}

/** L-52 の全7枠（Family Guy 4点＋Winterfest オリジナル3点）。 */
export const WINTERFEST_SHOP_ITEMS: readonly WinterfestShopItem[] = [
  { slotId: "family-guy-classic-peter-griffin", kind: "skin", name: "Classic Peter Griffin", note: "Santa Peter スタイル付き", releaseDate: "2026-12-20", price: null, catalogId: null },
  { slotId: "family-guy-glenn-quagmire", kind: "skin", name: "Glenn Quagmire", note: null, releaseDate: "2026-12-20", price: null, catalogId: null },
  { slotId: "family-guy-stewie-griffin", kind: "sidekick", name: "Stewie Griffin", note: null, releaseDate: "2026-12-20", price: null, catalogId: null },
  { slotId: "family-guy-brian-griffin", kind: "sidekick", name: "Brian Griffin", note: "ホリデーセーター", releaseDate: "2026-12-20", price: null, catalogId: null },
  { slotId: "winterfest-masquerade-montague", kind: "skin", name: "Masquerade Montague", note: null, releaseDate: null, price: null, catalogId: null },
  { slotId: "winterfest-fawna", kind: "skin", name: "Fawna", note: null, releaseDate: null, price: null, catalogId: null },
  { slotId: "winterfest-elfina", kind: "skin", name: "Elfina", note: null, releaseDate: null, price: null, catalogId: null },
];

/** L-52 欄の品揃え（全7枠のコピー）。 */
export function getWinterfestShop(): WinterfestShopItem[] {
  return WINTERFEST_SHOP_ITEMS.map((item) => ({ ...item }));
}

/** その枠が今買えるか（価格・カタログ登録が揃うまで false）。 */
export function isWinterfestShopPurchasable(item: WinterfestShopItem): boolean {
  return item.price !== null && item.catalogId !== null;
}

// ---- Avengers: Doomsday 欄（2026-12-18 L-54、価格確定で販売開始） ----
// Doctor Doom／Cyclops 各 1,500 Vコイン（対応バックブリング付き）、
// バックブリング単品 各300、Latverian Magic（ツルハシ）800、
// Sliced Sentinel Arm（ツルハシ）500、Stormbreaker Block（エモート）300、
// Avengers: Doomsday Bundle 2,400（7点、単品合計4,600）。
// 販売は 2027-01-01 19:00 ET（＝01-02 00:00 UTC＝09:00 JST）まで。
// 出典：fortnite-gaps/2026-12-18-1102.md。購入は Vコインのみ。課金なし。

/** L-54 欄の枠の種別。 */
export type DoomsdayShopKind = "skin" | "backBling" | "pickaxe" | "emote";

/** L-54 欄の種別の日本語名（表示用）。 */
export const DOOMSDAY_SHOP_KIND_LABELS: Record<DoomsdayShopKind, string> = {
  skin: "スキン",
  backBling: "バックブリング",
  pickaxe: "ツルハシ",
  emote: "エモート",
};

/** L-54 ショップ枠の1件。 */
export interface DoomsdayShopItem {
  slotId: string;
  kind: DoomsdayShopKind;
  /** 公式確定した名前。 */
  name: string;
  /** 投入日（JST 暦日）。 */
  releaseDate: string;
  /** 公式確定した Vコイン価格。 */
  price: number;
  /** 既存カタログの id。 */
  catalogId: string;
  /** アウトフィット購入時に付属するバックブリングの catalogId。なければ null。 */
  includedBackBlingId: string | null;
}

/** L-54 の全7枠（スキン2・バックブリング2・ツルハシ2・エモート1）。 */
export const DOOMSDAY_SHOP_ITEMS: readonly DoomsdayShopItem[] = [
  { slotId: "doomsday-doctor-doom", kind: "skin", name: "Doctor Doom (Avengers: Doomsday)", releaseDate: "2026-12-18", price: 1500, catalogId: "doctor-doom-doomsday", includedBackBlingId: "backbling-doctor-dooms-book-of-spells" },
  { slotId: "doomsday-cyclops", kind: "skin", name: "Cyclops (Avengers: Doomsday)", releaseDate: "2026-12-18", price: 1500, catalogId: "cyclops-doomsday", includedBackBlingId: "backbling-scorched-sentinel-head" },
  { slotId: "doomsday-book-of-spells", kind: "backBling", name: "Doctor Doom's Book of Spells", releaseDate: "2026-12-18", price: 300, catalogId: "backbling-doctor-dooms-book-of-spells", includedBackBlingId: null },
  { slotId: "doomsday-scorched-sentinel-head", kind: "backBling", name: "Scorched Sentinel Head", releaseDate: "2026-12-18", price: 300, catalogId: "backbling-scorched-sentinel-head", includedBackBlingId: null },
  { slotId: "doomsday-latverian-magic", kind: "pickaxe", name: "Latverian Magic", releaseDate: "2026-12-18", price: 800, catalogId: "pickaxe-latverian-magic", includedBackBlingId: null },
  { slotId: "doomsday-sliced-sentinel-arm", kind: "pickaxe", name: "Sliced Sentinel Arm", releaseDate: "2026-12-18", price: 500, catalogId: "pickaxe-sliced-sentinel-arm", includedBackBlingId: null },
  { slotId: "doomsday-stormbreaker-block", kind: "emote", name: "Stormbreaker Block", releaseDate: "2026-12-18", price: 300, catalogId: "stormbreaker-block", includedBackBlingId: null },
];

/** Avengers: Doomsday Bundle（7点セット。単品合計4,600→2,400）。 */
export const DOOMSDAY_BUNDLE = {
  id: "avengers-doomsday-bundle",
  name: "Avengers: Doomsday Bundle",
  price: 2400,
  originalPrice: 4600,
  /** 販売終了時刻（epoch ms）。 */
  saleEndMs: DOOMSDAY_SALE_END_MS,
} as const;

/** L-54 欄の品揃え（全7枠のコピー）。 */
export function getDoomsdayShop(): DoomsdayShopItem[] {
  return DOOMSDAY_SHOP_ITEMS.map((item) => ({ ...item }));
}

/** Doomsday 欄の販売期間中か（終了時刻を含む）。 */
export function isDoomsdaySaleActive(date: Date = new Date()): boolean {
  return date.getTime() <= DOOMSDAY_SALE_END_MS;
}

/** その枠が今買えるか（販売期間内のみ。所持チェックは購入側）。 */
export function isDoomsdayShopPurchasable(
  item: DoomsdayShopItem,
  date: Date = new Date(),
): boolean {
  return isDoomsdaySaleActive(date) && item.price > 0 && item.catalogId.length > 0;
}

/**
 * Doomsday 欄で買う。アウトフィットは対応バックブリングも付属で解放する
 * （本家のアウトフィット offer と同じ。購入履歴はアウトフィット分に記録）。
 * nowMs はテスト用の購入時刻（省略時は Date.now()）。
 */
export function buyDoomsdayShopItem(
  slotId: string,
  nowMs: number = Date.now(),
): { ok: boolean; reason?: string; purchaseId?: string } {
  const item = DOOMSDAY_SHOP_ITEMS.find((i) => i.slotId === slotId);
  if (!item) return { ok: false, reason: "ショップにありません" };
  if (!isDoomsdaySaleActive(new Date(nowMs))) {
    return { ok: false, reason: "販売が終了しています" };
  }
  if (isShopItemOwned(item.kind, item.catalogId)) {
    return { ok: false, reason: "すでに持っています" };
  }
  if (getVCoinBalance() < item.price) {
    return { ok: false, reason: "Vコインが足りません" };
  }
  if (!spendVCoins(item.price)) {
    return { ok: false, reason: "Vコインが足りません" };
  }
  if (!unlockShopItem(item.kind, item.catalogId)) {
    addVCoins(item.price);
    return { ok: false, reason: "購入できませんでした（すでに持っています）" };
  }
  if (item.includedBackBlingId) {
    // 付属バックブリング（既に単品で持っていればそのまま）。
    unlockBackBling(item.includedBackBlingId);
  }
  const purchaseId = recordPurchase(item.kind, item.catalogId, item.price, nowMs);
  return { ok: true, purchaseId };
}

/** Doomsday バンドルの構成品をすべて所持しているか。 */
export function isDoomsdayBundleOwned(): boolean {
  return DOOMSDAY_SHOP_ITEMS.every((item) =>
    isShopItemOwned(item.kind, item.catalogId),
  );
}

/**
 * Avengers: Doomsday Bundle を買う（2,400 Vコインで7点全部）。
 * 一部所持でも価格は 2,400 のまま（本家の部分所持時の割引は未確認）。
 * 全部所持・販売終了・残高不足は ok:false。購入履歴は未所持品に均等割り。
 */
export function buyDoomsdayBundle(
  nowMs: number = Date.now(),
): { ok: boolean; reason?: string; purchaseIds?: string[] } {
  if (!isDoomsdaySaleActive(new Date(nowMs))) {
    return { ok: false, reason: "販売が終了しています" };
  }
  const unowned = DOOMSDAY_SHOP_ITEMS.filter(
    (item) => !isShopItemOwned(item.kind, item.catalogId),
  );
  if (unowned.length === 0) return { ok: false, reason: "すでに持っています" };
  if (getVCoinBalance() < DOOMSDAY_BUNDLE.price) {
    return { ok: false, reason: "Vコインが足りません" };
  }
  if (!spendVCoins(DOOMSDAY_BUNDLE.price)) {
    return { ok: false, reason: "Vコインが足りません" };
  }
  const share = Math.floor(DOOMSDAY_BUNDLE.price / unowned.length);
  const purchaseIds: string[] = [];
  let failed = false;
  unowned.forEach((item, i) => {
    const price =
      i === unowned.length - 1
        ? DOOMSDAY_BUNDLE.price - share * (unowned.length - 1)
        : share;
    if (!unlockShopItem(item.kind, item.catalogId)) {
      failed = true;
      return;
    }
    purchaseIds.push(recordPurchase(item.kind, item.catalogId, price, nowMs));
  });
  if (failed) {
    addVCoins(DOOMSDAY_BUNDLE.price);
    return { ok: false, reason: "購入できませんでした（一部解放できませんでした）" };
  }
  return { ok: true, purchaseIds };
}

// ---- 車コスメ欄（2026-12-18 L-56） ----
// 12月18日リセットで Lightning McQueen バンドル 2,700 Vコイン
// （Team Lightning McQueen 車体＋デカール3種＋ホイール3種、各ホイール
// 単品400、12月31日19:00 ET＝2027-01-01 09:00 JST まで）と
// Ford Focus RS + hololive バンドル 2,200 Vコイン（12月27日まで）が
// ショップ投入された。xcord には車コスメの種別（ロッカー装備・試合中
// 反映）が無いため、価格・期間の枠だけ出して購入はできない
// （ジャムトラック N-44 と同じ「使えない品は売らない」関門）。
// 車種別を実装したら purchasable を開ける。購入は Vコインのみ予定。

/** L-56 車コスメ枠の1件。 */
export interface VehicleShopItem {
  slotId: string;
  name: string;
  /** 構成・補足（公式確定分）。 */
  note: string;
  /** 公式確定した Vコイン価格。 */
  price: number;
  /** 販売終了（JST 暦日表示用）。 */
  saleEndLabel: string;
  /** 販売終了時刻（epoch ms）。 */
  saleEndMs: number;
}

/** L-56 の全2枠（車バンドル2種）。 */
export const VEHICLE_SHOP_ITEMS: readonly VehicleShopItem[] = [
  {
    slotId: "vehicle-lightning-mcqueen-bundle",
    name: "Lightning McQueen バンドル",
    note: "Team Lightning McQueen 車体＋デカール3種（Rust-eze／Dinoco／Cruisin'）＋ホイール3種（各単品400）",
    price: 2700,
    saleEndLabel: "1月1日 9:00まで",
    // 2026-12-31 19:00 ET ＝ 2027-01-01 00:00 UTC ＝ 09:00 JST。
    saleEndMs: Date.UTC(2027, 0, 1, 0, 0, 0),
  },
  {
    slotId: "vehicle-ford-focus-rs-hololive-bundle",
    name: "Ford Focus RS + hololive バンドル",
    note: "Ford Focus RS 車体＋hololive デカール",
    price: 2200,
    saleEndLabel: "12月27日まで",
    // 終了時刻の詳細は未確認のため 12月27日 09:00 JST（ショップ更新）を仮置き。
    saleEndMs: Date.UTC(2026, 11, 27, 0, 0, 0),
  },
];

/** L-56 欄の品揃え（販売期間内の枠だけ）。 */
export function getVehicleShop(date: Date = new Date()): VehicleShopItem[] {
  return VEHICLE_SHOP_ITEMS.filter((item) => date.getTime() <= item.saleEndMs).map(
    (item) => ({ ...item }),
  );
}

/**
 * その車枠が今買えるか。xcord に車コスメ種別が無い間は常に false
 * （価格・期間は確定済み。種別実装後に開ける）。
 */
export function isVehicleShopPurchasable(_item: VehicleShopItem): boolean {
  return false;
}


// ---- Winterfest 2026 ショップ新規枠（2026-12-18 L-58） ----
// 12月18日リセットで Winterfest 欄に新規・復帰枠が投入された。
// 価格・終了日はショップ集計出典（ledgr.gg＝Fortnite-API 由来、
// cuentazone、clancamp.gg）で裏取りした確定分のみ入れる。
// - Tuff & Rudy Bundle 1,800（単品合計3,400、6点：スキン2・
//   バックブリング2・ラップ2）／Tuff 1,200（Sharpflake 付き）／
//   Rudy 1,200（Winterfest Cookie Tin 付き）／Sharpflake 300／
//   Winterfest Cookie Tin 300／Winterfest Cookie ラップ 500／
//   Flakey Night ラップ 500。いずれも12月24日まで
//   （12-24 19:00 ET＝12-25 09:00 JST）。
// - Flakey the Snowbird 1,200（Flakey's Snowbag 付き）／
//   Flakey Bundle 1,500（単品合計2,200、4点）／Snowbag 300／
//   Winter's Wand 500／Brisk Birdie ラップ 500。12月20日まで。
// - Guffmas Tree 1,200（Celebration Bell 付き）／Guffmas Tree
//   Bundle 1,600（単品合計2,500、4点）／Celebration Bell 300／
//   Present Pummeler 800／Guffy's Gift ラップ 500。12月20日まで。
// - Winterfest Bushranger 800（ショップ初販売）。12月20日まで。
// - Elf on the Shelf コンパニオン 1,200＋ELFCALIBUR ツルハシ 800。
//   12月24日まで。
// xcord にはラップ種別が無いため、ラップ単品とラップを含む
// バンドルは価格・期間の枠だけ出して購入はできない（車コスメ
// L-56 と同じ「使えない品は売らない」関門）。ラップ種別を
// 実装したら purchasable を開ける。購入は Vコインのみ。課金なし。

/** L-58 欄の枠の種別（wrap／bundle は xcord 未対応のため購入不可）。 */
export type Winterfest2026ShopKind =
  | "skin"
  | "backBling"
  | "pickaxe"
  | "sidekick"
  | "wrap"
  | "bundle";

/** L-58 欄の種別の日本語名（表示用）。 */
export const WINTERFEST_2026_SHOP_KIND_LABELS: Record<Winterfest2026ShopKind, string> = {
  skin: "スキン",
  backBling: "バックブリング",
  pickaxe: "ツルハシ",
  sidekick: "サイドキック",
  wrap: "ラップ",
  bundle: "バンドル",
};

/** L-58 ショップ枠の1件。 */
export interface Winterfest2026ShopItem {
  slotId: string;
  kind: Winterfest2026ShopKind;
  /** 公式確定した名前。 */
  name: string;
  /** 構成・補足（確定分）。なければ null。 */
  note: string | null;
  /** 公式確定した Vコイン価格。 */
  price: number;
  /** バンドルの単品合計価格。単品は null。 */
  originalPrice: number | null;
  /** 既存カタログの id。ラップ／バンドルは null。 */
  catalogId: string | null;
  /** アウトフィット購入時に付属するバックブリングの catalogId。なければ null。 */
  includedBackBlingId: string | null;
  /** 販売終了（JST 暦日表示用）。 */
  saleEndLabel: string;
  /** 販売終了時刻（epoch ms）。 */
  saleEndMs: number;
}

const WF24 = WINTERFEST_2026_DEC24_SALE_END_MS;
const WF20 = WINTERFEST_2026_DEC20_SALE_END_MS;

/** L-58 の全20枠（12月18日リセット投入分）。 */
export const WINTERFEST_2026_SHOP_ITEMS: readonly Winterfest2026ShopItem[] = [
  { slotId: "wf2026-tuff-rudy-bundle", kind: "bundle", name: "Tuff & Rudy Bundle", note: "全6点（スキン2・バックブリング2・ラップ2）", price: 1800, originalPrice: 3400, catalogId: null, includedBackBlingId: null, saleEndLabel: "12月25日9:00まで", saleEndMs: WF24 },
  { slotId: "wf2026-tuff", kind: "skin", name: "Tuff", note: "Sharpflake バックブリング付き", price: 1200, originalPrice: null, catalogId: "tuff", includedBackBlingId: "backbling-sharpflake", saleEndLabel: "12月25日9:00まで", saleEndMs: WF24 },
  { slotId: "wf2026-rudy", kind: "skin", name: "Rudy", note: "Winterfest Cookie Tin バックブリング付き", price: 1200, originalPrice: null, catalogId: "rudy", includedBackBlingId: "backbling-winterfest-cookie-tin", saleEndLabel: "12月25日9:00まで", saleEndMs: WF24 },
  { slotId: "wf2026-sharpflake", kind: "backBling", name: "Sharpflake", note: null, price: 300, originalPrice: null, catalogId: "backbling-sharpflake", includedBackBlingId: null, saleEndLabel: "12月25日9:00まで", saleEndMs: WF24 },
  { slotId: "wf2026-winterfest-cookie-tin", kind: "backBling", name: "Winterfest Cookie Tin", note: null, price: 300, originalPrice: null, catalogId: "backbling-winterfest-cookie-tin", includedBackBlingId: null, saleEndLabel: "12月25日9:00まで", saleEndMs: WF24 },
  { slotId: "wf2026-winterfest-cookie-wrap", kind: "wrap", name: "Winterfest Cookie", note: null, price: 500, originalPrice: null, catalogId: null, includedBackBlingId: null, saleEndLabel: "12月25日9:00まで", saleEndMs: WF24 },
  { slotId: "wf2026-flakey-night-wrap", kind: "wrap", name: "Flakey Night", note: null, price: 500, originalPrice: null, catalogId: null, includedBackBlingId: null, saleEndLabel: "12月25日9:00まで", saleEndMs: WF24 },
  { slotId: "wf2026-flakey-bundle", kind: "bundle", name: "Flakey the Snowbird Bundle", note: "全4点（スキン・バックブリング・ツルハシ・ラップ）", price: 1500, originalPrice: 2200, catalogId: null, includedBackBlingId: null, saleEndLabel: "12月21日9:00まで", saleEndMs: WF20 },
  { slotId: "wf2026-flakey-the-snowbird", kind: "skin", name: "Flakey the Snowbird", note: "Flakey's Snowbag バックブリング付き", price: 1200, originalPrice: null, catalogId: "flakey-the-snowbird", includedBackBlingId: "backbling-flakeys-snowbag", saleEndLabel: "12月21日9:00まで", saleEndMs: WF20 },
  { slotId: "wf2026-flakeys-snowbag", kind: "backBling", name: "Flakey's Snowbag", note: null, price: 300, originalPrice: null, catalogId: "backbling-flakeys-snowbag", includedBackBlingId: null, saleEndLabel: "12月21日9:00まで", saleEndMs: WF20 },
  { slotId: "wf2026-winters-wand", kind: "pickaxe", name: "Winter's Wand", note: null, price: 500, originalPrice: null, catalogId: "pickaxe-winters-wand", includedBackBlingId: null, saleEndLabel: "12月21日9:00まで", saleEndMs: WF20 },
  { slotId: "wf2026-brisk-birdie-wrap", kind: "wrap", name: "Brisk Birdie", note: null, price: 500, originalPrice: null, catalogId: null, includedBackBlingId: null, saleEndLabel: "12月21日9:00まで", saleEndMs: WF20 },
  { slotId: "wf2026-guffmas-tree-bundle", kind: "bundle", name: "Guffmas Tree Bundle", note: "全4点（スキン・バックブリング・ツルハシ・ラップ）", price: 1600, originalPrice: 2500, catalogId: null, includedBackBlingId: null, saleEndLabel: "12月21日9:00まで", saleEndMs: WF20 },
  { slotId: "wf2026-guffmas-tree", kind: "skin", name: "Guffmas Tree", note: "Celebration Bell バックブリング付き", price: 1200, originalPrice: null, catalogId: "guffmas-tree", includedBackBlingId: "backbling-celebration-bell", saleEndLabel: "12月21日9:00まで", saleEndMs: WF20 },
  { slotId: "wf2026-celebration-bell", kind: "backBling", name: "Celebration Bell", note: null, price: 300, originalPrice: null, catalogId: "backbling-celebration-bell", includedBackBlingId: null, saleEndLabel: "12月21日9:00まで", saleEndMs: WF20 },
  { slotId: "wf2026-present-pummeler", kind: "pickaxe", name: "Present Pummeler", note: null, price: 800, originalPrice: null, catalogId: "pickaxe-present-pummeler", includedBackBlingId: null, saleEndLabel: "12月21日9:00まで", saleEndMs: WF20 },
  { slotId: "wf2026-guffys-gift-wrap", kind: "wrap", name: "Guffy's Gift", note: null, price: 500, originalPrice: null, catalogId: null, includedBackBlingId: null, saleEndLabel: "12月21日9:00まで", saleEndMs: WF20 },
  { slotId: "wf2026-winterfest-bushranger", kind: "skin", name: "Winterfest Bushranger", note: "ショップ初販売", price: 800, originalPrice: null, catalogId: "winterfest-bushranger", includedBackBlingId: null, saleEndLabel: "12月21日9:00まで", saleEndMs: WF20 },
  { slotId: "wf2026-elf-on-the-shelf", kind: "sidekick", name: "Elf on the Shelf", note: "コンパニオン", price: 1200, originalPrice: null, catalogId: "elf-on-the-shelf", includedBackBlingId: null, saleEndLabel: "12月25日9:00まで", saleEndMs: WF24 },
  { slotId: "wf2026-elfcalibur", kind: "pickaxe", name: "ELFCALIBUR", note: null, price: 800, originalPrice: null, catalogId: "pickaxe-elfcalibur", includedBackBlingId: null, saleEndLabel: "12月25日9:00まで", saleEndMs: WF24 },
];

/** L-58 欄の販売開始時刻（2026-12-18 00:00 UTC＝09:00 JST リセット）。 */
export const WINTERFEST_2026_SALE_START_MS = Date.UTC(2026, 11, 18, 0, 0, 0);

/** L-58 欄の品揃え（販売期間内の枠だけ。開始前は空）。 */
export function getWinterfest2026Shop(date: Date = new Date()): Winterfest2026ShopItem[] {
  if (date.getTime() < WINTERFEST_2026_SALE_START_MS) return [];
  return WINTERFEST_2026_SHOP_ITEMS.filter(
    (item) => date.getTime() <= item.saleEndMs,
  ).map((item) => ({ ...item }));
}

/**
 * その枠が今買えるか。ラップ単品とラップを含むバンドルは
 * xcord にラップ種別が無い間は買えない（枠だけ表示）。
 */
export function isWinterfest2026ShopPurchasable(
  item: Winterfest2026ShopItem,
  date: Date = new Date(),
): boolean {
  return (
    date.getTime() >= WINTERFEST_2026_SALE_START_MS &&
    date.getTime() <= item.saleEndMs &&
    item.catalogId !== null &&
    item.kind !== "wrap" &&
    item.kind !== "bundle"
  );
}

/**
 * L-58 欄で買う。アウトフィットは対応バックブリングも付属で解放する。
 * nowMs はテスト用の購入時刻（省略時は Date.now()）。
 */
export function buyWinterfest2026ShopItem(
  slotId: string,
  nowMs: number = Date.now(),
): { ok: boolean; reason?: string; purchaseId?: string } {
  const item = WINTERFEST_2026_SHOP_ITEMS.find((i) => i.slotId === slotId);
  if (!item) return { ok: false, reason: "ショップにありません" };
  if (!isWinterfest2026ShopPurchasable(item, new Date(nowMs)) || item.catalogId === null) {
    return {
      ok: false,
      reason:
        item.kind === "wrap" || item.kind === "bundle"
          ? "ラップ対応後に買えるようになります"
          : "販売が終了しています",
    };
  }
  const kind = item.kind as ShopPurchaseKind;
  if (isShopItemOwned(kind, item.catalogId)) {
    return { ok: false, reason: "すでに持っています" };
  }
  if (getVCoinBalance() < item.price) {
    return { ok: false, reason: "Vコインが足りません" };
  }
  if (!spendVCoins(item.price)) {
    return { ok: false, reason: "Vコインが足りません" };
  }
  if (!unlockShopItem(kind, item.catalogId)) {
    addVCoins(item.price);
    return { ok: false, reason: "購入できませんでした（すでに持っています）" };
  }
  if (item.includedBackBlingId) {
    unlockBackBling(item.includedBackBlingId);
  }
  const purchaseId = recordPurchase(kind, item.catalogId, item.price, nowMs);
  return { ok: true, purchaseId };
}

/**
 * ショップでスキンを買う。成功時は Vコインを引いてスキンを解放し、
 * 購入履歴に記録する（0902 #4）。
 * 品揃えに無い・既に所持・残高不足の場合は ok:false と日本語の reason。
 * nowMs はテスト用の購入時刻（省略時は Date.now()）。
 * BP-21：注目枠に加えてワンピースコラボ欄の品も買える。date は
 * テスト用の営業日（省略時は今日）。
 * 2026-12-04 L-35：id がワンピース欄のサイドキック（チョッパー）の
 * ときはサイドキック購入に振り分ける（画面側は buyOnePieceShopItem
 * に kind を付けて呼ぶのが正式。こちらは旧呼び出しとの互換用）。
 */
export function buyShopItem(
  skinId: string,
  nowMs: number = Date.now(),
  date: Date = new Date(),
): { ok: boolean; reason?: string; purchaseId?: string } {
  const op = getOnePieceShop(date);
  if (op.some((i) => i.kind === "sidekick" && i.id === skinId)) {
    return buyOnePieceShopItem("sidekick", skinId, nowMs, date);
  }
  return buySkinFromList(
    [
      ...getDailyShop(date),
      ...op
        .filter((i) => i.kind === "skin")
        .map((i) => ({ skinId: i.id, price: i.price })),
    ],
    skinId,
    nowMs,
  );
}

/**
 * デイリースキン枠で買う（26巡 BP-17）。注目枠と同じ購入フロー。
 * 品揃えに無い・既に所持・残高不足の場合は ok:false と日本語の reason。
 * nowMs はテスト用の購入時刻（省略時は Date.now()）。
 */
export function buyDailySkinItem(
  skinId: string,
  nowMs: number = Date.now(),
): { ok: boolean; reason?: string; purchaseId?: string } {
  return buySkinFromList(getDailySkinFrame(), skinId, nowMs);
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

/** ショップで買えるコスメの種別（スキンは別枠の ShopItem）。music は
 * ロビーBGM（1902 #2：ショップ経路のトラックをここで売る）。sidekick は
 * サイドキック（2026-12-04 L-35：チョッパー。ワンピース欄・バンドルで扱う。
 * 日替わりコスメ枠には出ない）。 */
export type CosmeticShopKind = "contrail" | "spray" | "glider" | "pickaxe" | "emote" | "music" | "sidekick" | "backBling";

/** 購入履歴・ウィッシュリストで使う全種別（スキン含む）。 */
export type ShopPurchaseKind = "skin" | CosmeticShopKind;

export interface CosmeticShopItem {
  kind: CosmeticShopKind;
  id: string;
  price: number;
}

/** 1日のコスメ枠に出す点数（各2点×6種＝12点。1902 #2 でロビー音楽2点を追加）。 */
export const DAILY_COSMETIC_SHOP_COUNT = 12;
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
/** コスメ枠のうちロビー音楽の点数（1902 #2：ショップ経路のトラックから2曲）。 */
export const DAILY_COSMETIC_SHOP_MUSIC_COUNT = 2;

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
    // 26巡：パス・クエスト専用（passOnly）のコントレイルは出さない。
    CONTRAILS.filter((c) => c.id !== "contrail-default" && !c.passOnly),
    DAILY_COSMETIC_SHOP_CONTRAIL_COUNT,
  ).map((c) => ({ kind: "contrail" as const, id: c.id, price: c.price }));
  const sprays = pick(
    // 26巡：パス・クエスト専用（passOnly）のスプレーは出さない。
    SPRAYS.filter((s) => s.id !== "spray-gg" && !s.passOnly),
    DAILY_COSMETIC_SHOP_SPRAY_COUNT,
  ).map((s) => ({ kind: "spray" as const, id: s.id, price: s.price }));
  const gliders = pick(
    // BP-9（21巡）：パス専用グライダー（Crow's Nest Cascade 等）は
    // 日替わりショップに出さない（buyCosmeticShopItem は当日分しか
    // 売らないため、ここで弾けば買えない）。
    GLIDERS.filter((g) => g.id !== "glider-default" && !g.passOnly),
    DAILY_COSMETIC_SHOP_GLIDER_COUNT,
  ).map((g) => ({ kind: "glider" as const, id: g.id, price: g.price }));
  const pickaxes = pick(
    // 26巡：パス・クエスト専用（passOnly）のツルハシは出さない。
    PICKAXES.filter(
      (p) =>
        p.id !== "pickaxe-default" &&
        !p.passOnly &&
        (typeof p.limitedUntil !== "number" || date.getTime() <= p.limitedUntil),
    ),
    DAILY_COSMETIC_SHOP_PICKAXE_COUNT,
  ).map((p) => ({ kind: "pickaxe" as const, id: p.id, price: p.price }));
  const emotes = pick(
    EMOTES.filter(
      (e) =>
        e.id !== "wave" &&
        !e.secret &&
        !e.eventOnly &&
        (typeof e.limitedUntil !== "number" || date.getTime() <= e.limitedUntil),
    ),
    DAILY_COSMETIC_SHOP_EMOTE_COUNT,
  ).map((e) => ({ kind: "emote" as const, id: e.id, price: e.price }));
  // ロビー音楽（1902 #2）：ショップ経路のトラックから2曲。価格は
  // トラックの source.price。バトルパス・クエスト経路の曲は売らない。
  const music = pick(
    LOBBY_BGM_TRACKS.filter((t) => t.source.kind === "shop").map((t) => ({
      id: t.id,
      price: getLobbyBgmShopPrice(t.id) ?? 0,
    })),
    DAILY_COSMETIC_SHOP_MUSIC_COUNT,
  ).map((t) => ({
    kind: "music" as const,
    id: t.id,
    price: t.price,
  }));
  return [...contrails, ...sprays, ...gliders, ...pickaxes, ...emotes, ...music];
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
    case "sidekick": {
      const d = getSidekickById(id);
      return d ? { name: d.name, rarity: d.rarity, price: d.price } : null;
    }
    case "backBling": {
      const d = getBackBlingById(id);
      return d ? { name: d.name, rarity: d.rarity, price: d.price } : null;
    }
    case "music": {
      const t = LOBBY_BGM_TRACKS.find((x) => x.id === id);
      if (!t) return null;
      const price = getLobbyBgmShopPrice(id);
      if (price === null) return null;
      return {
        name: `♪ ${t.name}`,
        rarity: price >= 800 ? "epic" : "rare",
        price,
      };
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
  music: "ロビー音楽",
  sidekick: "サイドキック",
  backBling: "バックブリング",
};

// ---- ショップの種類フィルター（2026-11-27 0902 #2） ----
// 本家はショップのフィルターで表示するコスメの種類を一時的に絞れる
// （Fortnite Wiki「Lobby」Shop節）。セクション分けとは別軸の絞り込みで、
// フィルターで選んだ種類だけを各セクションから表示する。
// "bundle"＝期間限定バンドル枠のみ、"free"＝スペシャルオファー・無料枠のみ。

/** ショップの種類フィルター（"all"＝すべて表示）。 */
export type ShopKindFilter = "all" | ShopPurchaseKind | "bundle" | "free";

/** フィルターの選択肢（表示順）。 */
export const SHOP_KIND_FILTERS: { id: ShopKindFilter; label: string }[] = [
  { id: "all", label: "すべて" },
  { id: "skin", label: "スキン" },
  { id: "sidekick", label: "サイドキック" },
  { id: "backBling", label: "バックブリング" },
  { id: "emote", label: "エモート" },
  { id: "glider", label: "グライダー" },
  { id: "pickaxe", label: "ツルハシ" },
  { id: "contrail", label: "コントレイル" },
  { id: "spray", label: "スプレー" },
  { id: "music", label: "ロビー音楽" },
  { id: "bundle", label: "バンドル" },
  { id: "free", label: "無料" },
];

/**
 * ある offer（種別）がフィルターで表示されるか（純粋関数）。
 * kind は ShopPurchaseKind または "bundle"／"free"（枠の種別）。
 * バンドルは混成のため種類フィルターでは出さず、"bundle" のときだけ出す。
 */
export function shopKindMatchesFilter(
  kind: ShopPurchaseKind | "bundle" | "free",
  filter: ShopKindFilter,
): boolean {
  if (filter === "all") return true;
  return kind === filter;
}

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
    case "music":
      return isLobbyBgmTrackOwned(id);
    case "sidekick":
      return isSidekickOwned(id);
    case "backBling":
      return isBackBlingOwned(id);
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
    case "music":
      return unlockLobbyBgmTrack(id);
    case "sidekick":
      return unlockSidekick(id);
    case "backBling":
      return unlockBackBling(id);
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
    case "music":
      return setLobbyBgmTrackId(id);
    case "sidekick":
      return setEquippedSidekickId(id);
    case "backBling":
      return setEquippedBackBlingId(id);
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
  "music",
  "sidekick",
  "backBling",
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
    case "music":
      return getLobbyBgmTrackId() === id;
    case "sidekick":
      return getEquippedSidekickId() === id;
    case "backBling":
      return getEquippedBackBlingId() === id;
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
    case "music":
      return removeLobbyBgmTrack(id);
    case "sidekick":
      return removeSidekick(id);
    case "backBling":
      return removeBackBling(id);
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

// ---- バンドル（セット販売）・長期滞在枠・無料枠・セクション分け
// （2026-11-26 1902 #4/#5） ----
// 本家は313アイテム／35セクションで、注目・デイリー・期間限定・
// スペシャルオファーに分かれ、長期滞在する商品と24時間で入れ替わる
// 商品がある。xcord は日替わり16点（スキン6＋コスメ10）の2つの平坦な
// 並びだけだったため、既存カタログの流用・色違い・セット販売で増やす。
// 新規アセットの大量取得はしない。課金はなし（Vコインはゲーム内獲得のみ）。
// 1日の offers 数：注目スキン6＋デイリーコスメ12＋期間限定バンドル3＋
// 長期滞在4＋無料2＝27 offers（変更前16点→27 offers）。

/** 全種別共通の所持判定（スキン＋コスメ＋ロビー音楽）。 */
export function isShopItemOwned(kind: ShopPurchaseKind, id: string): boolean {
  if (kind === "skin") return isSkinOwned(id);
  return isCosmeticOwned(kind as CosmeticShopKind, id);
}

/** 全種別共通の解放（スキン＋コスメ＋ロビー音楽）。存在しない id は false。 */
export function unlockShopItem(kind: ShopPurchaseKind, id: string): boolean {
  if (kind === "skin") {
    if (!getSkinById(id)) return false;
    unlockSkin(id);
    return isSkinOwned(id);
  }
  return unlockCosmetic(kind as CosmeticShopKind, id);
}

// ---- バンドル（セット販売） ----

/** バンドルの構成アイテム（種別＋id）。 */
export interface ShopBundleItem {
  kind: ShopPurchaseKind;
  id: string;
}

/** バンドル（セット販売）。割引率はバンドルごとに持つ（19巡 新-4）。 */
export interface ShopBundle {
  id: string;
  name: string;
  description: string;
  items: ShopBundleItem[];
  /** セット価格（単品合計 × (1 - discountRate)。未指定は 0.2＝2割引）。 */
  price: number;
  /** 単品合計価格（割引前の表示用）。 */
  originalPrice: number;
  /**
   * 割引率（0〜1。未指定は 0.2＝2割引）。本家のコラボバンドルは深い割引
   * （ワンピースバンドル約51%引き・麦わらバンドル約35%引き）のため、
   * バンドルごとに持たせる。既存6セットは 0.2 のまま。
   */
  discountRate?: number;
}

/**
 * バンドルの割引率（未指定は 0.2＝2割引）。price / originalPrice からは
 * 計算しない（端数丸めで表示がブレるため、設定値を正とする）。
 */
export function bundleDiscountRate(bundle: ShopBundle): number {
  if (
    typeof bundle.discountRate === "number" &&
    Number.isFinite(bundle.discountRate) &&
    bundle.discountRate >= 0 &&
    bundle.discountRate < 1
  ) {
    return bundle.discountRate;
  }
  return 0.2;
}

/** バンドルの割引表示（例：「2割引」「51%引き」）。 */
export function bundleDiscountLabel(bundle: ShopBundle): string {
  const rate = bundleDiscountRate(bundle);
  if (Math.abs(rate - 0.2) < 1e-9) return "2割引";
  return `${Math.round(rate * 100)}%引き`;
}

/** バンドルカタログ（全8セット。既存カタログ品の組み合わせのみ。ワンピース2セットは期間限定）。 */
export const SHOP_BUNDLES: ShopBundle[] = [
  {
    id: "bundle-forest",
    name: "フォレストセット",
    description: "森のレンジャー一式。スキン＋グライダー＋スプレー。",
    items: [
      { kind: "skin", id: "ranger" },
      { kind: "glider", id: "glider-cloud" },
      { kind: "spray", id: "spray-star" },
    ],
    price: 720,
    originalPrice: 900,
  },
  {
    id: "bundle-crimson",
    name: "クリムゾンセット",
    description: "赤のストライカー一式。スキン＋ツルハシ＋コントレイル。",
    items: [
      { kind: "skin", id: "striker" },
      { kind: "pickaxe", id: "pickaxe-candy" },
      { kind: "contrail", id: "contrail-rainbow" },
    ],
    price: 1200,
    originalPrice: 1500,
  },
  {
    id: "bundle-snow",
    name: "スノーセット",
    description: "雪原の一式。スキン＋グライダー＋スプレー。",
    items: [
      { kind: "skin", id: "snow" },
      { kind: "glider", id: "glider-ember" },
      { kind: "spray", id: "spray-heart" },
    ],
    price: 2000,
    originalPrice: 2500,
  },
  {
    id: "bundle-galaxy",
    name: "ギャラクシーセット",
    description: "銀河のレジェンド一式。スキン＋グライダー＋ツルハシ。",
    items: [
      { kind: "skin", id: "galaxy" },
      { kind: "glider", id: "glider-galaxy" },
      { kind: "pickaxe", id: "pickaxe-golden" },
    ],
    price: 4000,
    originalPrice: 5000,
  },
  {
    id: "bundle-pop",
    name: "ポップセット",
    description: "ポップで踊れる一式。スキン＋ツルハシ＋エモート。",
    items: [
      { kind: "skin", id: "pop" },
      { kind: "pickaxe", id: "pickaxe-candy" },
      { kind: "emote", id: "dance" },
    ],
    price: 1280,
    originalPrice: 1600,
  },
  {
    id: "bundle-sunset",
    name: "サンセットセット",
    description: "夕日の一式。スキン＋グライダー＋スプレー。",
    items: [
      { kind: "skin", id: "sunset" },
      { kind: "glider", id: "glider-sunset" },
      { kind: "spray", id: "spray-flame" },
    ],
    price: 960,
    originalPrice: 1200,
  },
  // ---- ワンピースコラボバンドル（19巡 新-1・新-4。販売は 2026-12-05 まで） ----
  // 価格と単品合計は出典（gamingroute）の本家値。構成品は 21巡 BP-12 で
  // 公式内訳に差し替えた（gamingroute の Wave 1／Wave 2 区分による）。
  // One Pieceバンドル：Wave 1 のルフィ1800＋ナミ1600＋ウソップ1600の
  // 3セット（サンジ・バギーは Wave 2 のため外す）。3セット合計は 5000
  // で、単品合計 8200 との差 3200 はゴーイングメリー号グライダー・
  // 肉骨ツルハシ・バックブリング・エモート等の付属品分だが、xcord には
  // これらの品目が存在しないため中身の差し替えだけとし、付属品は未実装
  // （不足分としてレポートに明記）。価格 4000・割引率 0.512 は維持。
  // 麦わらの一味バンドル：ゾロ1800＋サンジ1600＋チョッパー1500＝4900
  // → 3200（約35%引き）。内容合計＝単品合計が一致する。
  // 2026-12-04 L-35：チョッパーはサイドキック（kind: "sidekick"）で入る。
  {
    id: "bundle-one-piece",
    name: "ワンピースバンドル",
    description: "Wave 1 の3人セット。ルフィ＋ナミ＋ウソップ。12月5日までの期間限定。",
    items: [
      { kind: "skin", id: "luffy" },
      { kind: "skin", id: "nami" },
      { kind: "skin", id: "usopp" },
    ],
    price: 4000,
    originalPrice: 8200,
    discountRate: 0.512,
  },
  {
    id: "bundle-straw-hats",
    name: "麦わらの一味バンドル",
    description: "ゾロ＋サンジ＋サイドキックのチョッパーのセット。12月5日までの期間限定。",
    items: [
      { kind: "skin", id: "zoro" },
      { kind: "skin", id: "sanji" },
      { kind: "sidekick", id: "chopper" },
    ],
    price: 3200,
    originalPrice: 4900,
    discountRate: 0.347,
  },
];

/** 1日に出すバンドル数（6セットから日替わりで3セット）。 */
export const DAILY_BUNDLE_COUNT = 3;

/** バンドルを id で探す。無い場合は null。 */
export function getBundleById(id: string): ShopBundle | null {
  return SHOP_BUNDLES.find((b) => b.id === id) ?? null;
}

/** ワンピースコラボバンドルの id（期間限定。販売は 2026-12-05 まで）。 */
export const ONE_PIECE_BUNDLE_IDS: readonly string[] = [
  "bundle-one-piece",
  "bundle-straw-hats",
];

/** 今日（date 指定時はその日）の期間限定バンドル（日替わり3セット）。
 * 2026-11-28 19巡 新-1：ワンピースコラボ販売中はコラボバンドル2点を
 * 必ず含め、残り1枠を既存6セットから日替わりで選ぶ。販売終了後は
 * 従来通り 8セットから日替わり3セット（コラボ品は選ばれない）。
 */
export function getDailyBundles(date: Date = new Date()): ShopBundle[] {
  const rng = mulberry32(dateSeed(date) + 7919);
  const shuffled = [...SHOP_BUNDLES];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = shuffled[i];
    shuffled[i] = shuffled[j];
    shuffled[j] = tmp;
  }
  if (isOnePieceSaleActive(date)) {
    const op = SHOP_BUNDLES.filter((b) => ONE_PIECE_BUNDLE_IDS.includes(b.id));
    const rest = shuffled.filter((b) => !ONE_PIECE_BUNDLE_IDS.includes(b.id));
    return [...op, ...rest.slice(0, Math.max(0, DAILY_BUNDLE_COUNT - op.length))].slice(
      0,
      DAILY_BUNDLE_COUNT,
    );
  }
  return shuffled
    .filter((b) => !ONE_PIECE_BUNDLE_IDS.includes(b.id))
    .slice(0, DAILY_BUNDLE_COUNT);
}

/** バンドルの構成品をすべて所持しているか。 */
export function isBundleOwned(bundle: ShopBundle): boolean {
  return bundle.items.every((item) => isShopItemOwned(item.kind, item.id));
}

/**
 * バンドルを買う。Vコインを1回だけ引き、未所持の構成品をすべて解放する。
 * 価格は未所持品に均等割りして購入履歴に記録する（合計＝セット価格。
 * 取り消し・返品は構成品ごとに行い、その分の Vコインが戻る）。
 * 全部所持・残高不足の場合は ok:false と日本語の reason。
 * nowMs はテスト用の購入時刻（省略時は Date.now()）。
 */
export function buyShopBundle(
  bundleId: string,
  nowMs: number = Date.now(),
): { ok: boolean; reason?: string; purchaseIds?: string[] } {
  const bundle = getBundleById(bundleId);
  if (!bundle) return { ok: false, reason: "ショップにありません" };
  const today = getDailyBundles();
  if (!today.some((b) => b.id === bundleId)) {
    return { ok: false, reason: "今日のショップにありません" };
  }
  const unowned = bundle.items.filter(
    (item) => !isShopItemOwned(item.kind, item.id),
  );
  if (unowned.length === 0) return { ok: false, reason: "すでに持っています" };
  if (getVCoinBalance() < bundle.price) {
    return { ok: false, reason: "Vコインが足りません" };
  }
  if (!spendVCoins(bundle.price)) {
    return { ok: false, reason: "Vコインが足りません" };
  }
  // 価格を未所持品に均等割りする（端数は最後の1品に寄せる）。
  const share = Math.floor(bundle.price / unowned.length);
  const purchaseIds: string[] = [];
  let failed = false;
  unowned.forEach((item, i) => {
    const price = i === unowned.length - 1
      ? bundle.price - share * (unowned.length - 1)
      : share;
    if (!unlockShopItem(item.kind, item.id)) {
      failed = true;
      return;
    }
    purchaseIds.push(recordPurchase(item.kind, item.id, price, nowMs));
  });
  if (failed) {
    // 所持チェック済みのため通常は起きないが、万一解放できなかった品が
    // あれば代金を返金する（解放済みの品はそのまま所持扱い）。
    addVCoins(bundle.price);
    return { ok: false, reason: "購入できませんでした（一部解放できませんでした）" };
  }
  return { ok: true, purchaseIds };
}

// ---- 長期滞在枠（毎日入れ替わらない商品） ----

/** 長期滞在枠の商品（固定4点。日替わり抽選には入らない）。 */
export const LONG_STAY_SHOP_ITEMS: ShopBundleItem[] = [
  { kind: "skin", id: "surfer" },
  { kind: "glider", id: "glider-ember" },
  { kind: "pickaxe", id: "pickaxe-frost" },
  { kind: "spray", id: "spray-heart" },
];

/** 長期滞在枠の品揃え（価格付き。毎日同じ）。 */
export function getLongStayShop(): (ShopBundleItem & { price: number })[] {
  return LONG_STAY_SHOP_ITEMS.map((item) => {
    const def = getCosmeticDef(item.kind, item.id);
    return { ...item, price: def ? def.price : 0 };
  });
}

/**
 * 長期滞在枠で買う。日替わり枠と同じく Vコインのみ。
 * 枠に無い・既に所持・残高不足の場合は ok:false と日本語の reason。
 * nowMs はテスト用の購入時刻（省略時は Date.now()）。
 */
export function buyLongStayShopItem(
  kind: ShopPurchaseKind,
  id: string,
  nowMs: number = Date.now(),
): { ok: boolean; reason?: string; purchaseId?: string } {
  const item = LONG_STAY_SHOP_ITEMS.find((i) => i.kind === kind && i.id === id);
  if (!item) return { ok: false, reason: "ショップにありません" };
  if (isShopItemOwned(kind, id)) return { ok: false, reason: "すでに持っています" };
  const def = getCosmeticDef(kind, id);
  const price = def ? def.price : 0;
  if (getVCoinBalance() < price) return { ok: false, reason: "Vコインが足りません" };
  if (!spendVCoins(price)) return { ok: false, reason: "Vコインが足りません" };
  if (!unlockShopItem(kind, id)) {
    addVCoins(price);
    return { ok: false, reason: "購入できませんでした（すでに持っています）" };
  }
  const purchaseId = recordPurchase(kind, id, price, nowMs);
  return { ok: true, purchaseId };
}

// ---- 無料アイテム枠（1902 #5） ----
// 本家のスペシャルオファー枠には Vコイン不要で受け取れる無料アイテムが
// 並ぶことがある。xcord もデイリー無料1点＋週替わり無料1点を用意する。
// 受け取りは 0 Vコイン。受け取り済みは期間キー（日／週）ごとに記録し、
// 同じ期間の二重受け取りを防ぐ。購入履歴にも価格 0 で記録する。

/** 無料アイテム枠の1件。 */
export interface FreeShopItem {
  kind: ShopPurchaseKind;
  id: string;
  /** "daily"＝毎日入れ替わり、"weekly"＝週替わり。 */
  period: "daily" | "weekly";
}

/** 1日のデイリー無料枠の点数。 */
export const DAILY_FREE_SHOP_COUNT = 1;
/** 1週の週替わり無料枠の点数。 */
export const WEEKLY_FREE_SHOP_COUNT = 1;

/** デイリー無料の候補プール（日替わりで1点）。 */
const FREE_DAILY_POOL: FreeShopItem[] = [
  { kind: "spray", id: "spray-star", period: "daily" },
  { kind: "spray", id: "spray-bolt", period: "daily" },
  { kind: "contrail", id: "contrail-mint", period: "daily" },
  { kind: "emote", id: "cheer", period: "daily" },
];

/** 週替わり無料の候補プール（週替わりで1点）。 */
const FREE_WEEKLY_POOL: FreeShopItem[] = [
  { kind: "glider", id: "glider-sunset", period: "weekly" },
  { kind: "skin", id: "surfer", period: "weekly" },
  { kind: "pickaxe", id: "pickaxe-mint", period: "weekly" },
  { kind: "contrail", id: "contrail-frost", period: "weekly" },
];

/** 週の seed（UTC の週番号。月曜始まりに寄せない簡易版で十分）。 */
function weekSeed(date: Date): number {
  return Math.floor(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) /
      (7 * 24 * 60 * 60 * 1000),
  );
}

/** 無料枠の期間キー（受け取り済みの管理用）。 */
export function getFreeShopPeriodKey(
  period: "daily" | "weekly",
  date: Date = new Date(),
): string {
  if (period === "daily") return `daily:${dateSeed(date)}`;
  return `weekly:${weekSeed(date)}`;
}

/** 今日（date 指定時はその日）の無料枠（デイリー1点＋週替わり1点）。 */
export function getFreeShopItems(date: Date = new Date()): FreeShopItem[] {
  const dailyRng = mulberry32(dateSeed(date) + 104729);
  const daily = FREE_DAILY_POOL[Math.floor(dailyRng() * FREE_DAILY_POOL.length)];
  const weeklyRng = mulberry32(weekSeed(date) + 104729);
  let weekly = FREE_WEEKLY_POOL[Math.floor(weeklyRng() * FREE_WEEKLY_POOL.length)];
  // デイリー無料と週替わり無料が同じ品になったら、週替わり側を次の候補にする。
  if (weekly.kind === daily.kind && weekly.id === daily.id) {
    const idx = FREE_WEEKLY_POOL.findIndex(
      (p) => p.kind === weekly.kind && p.id === weekly.id,
    );
    weekly = FREE_WEEKLY_POOL[(idx + 1) % FREE_WEEKLY_POOL.length];
  }
  return [daily, weekly];
}

const FREE_CLAIMED_KEY = "xcord:fortnite:shop:free-claimed";

function loadFreeClaimed(): Record<string, string[]> {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(FREE_CLAIMED_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return {};
    }
    const out: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (Array.isArray(v)) {
        out[k] = v.filter((x): x is string => typeof x === "string");
      }
    }
    return out;
  } catch {
    return {};
  }
}

function saveFreeClaimed(claimed: Record<string, string[]>): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(FREE_CLAIMED_KEY, JSON.stringify(claimed));
  } catch {
    // 保存失敗時は無視（ゲームは続行できる）。
  }
}

function freeClaimKey(kind: ShopPurchaseKind, id: string): string {
  return `${kind}:${id}`;
}

/** 無料アイテムを受け取り済みか（期間ごとに判定）。 */
export function isFreeShopItemClaimed(
  kind: ShopPurchaseKind,
  id: string,
  date: Date = new Date(),
): boolean {
  const item = getFreeShopItems(date).find(
    (f) => f.kind === kind && f.id === id,
  );
  if (!item) return false;
  const claimed = loadFreeClaimed();
  const list = claimed[getFreeShopPeriodKey(item.period, date)] ?? [];
  return list.includes(freeClaimKey(kind, id));
}

/**
 * 無料アイテムを受け取る（0 Vコイン）。
 * 無料枠に無い・受け取り済み・既に所持の場合は ok:false と日本語の reason。
 * nowMs はテスト用の受け取り時刻（省略時は Date.now()）。
 */
export function claimFreeShopItem(
  kind: ShopPurchaseKind,
  id: string,
  date: Date = new Date(),
  nowMs: number = Date.now(),
): { ok: boolean; reason?: string } {
  const item = getFreeShopItems(date).find(
    (f) => f.kind === kind && f.id === id,
  );
  if (!item) return { ok: false, reason: "無料枠にありません" };
  if (isFreeShopItemClaimed(kind, id, date)) {
    return { ok: false, reason: "すでに受け取っています" };
  }
  if (isShopItemOwned(kind, id)) return { ok: false, reason: "すでに持っています" };
  if (!unlockShopItem(kind, id)) {
    return { ok: false, reason: "受け取れませんでした" };
  }
  const claimed = loadFreeClaimed();
  const key = getFreeShopPeriodKey(item.period, date);
  const list = claimed[key] ?? [];
  list.push(freeClaimKey(kind, id));
  claimed[key] = list;
  saveFreeClaimed(claimed);
  // 購入履歴にも価格 0 で記録する（取り消し・返品の対象にするため）。
  recordPurchase(kind, id, 0, nowMs);
  return { ok: true };
}

// ---- セクション分け（1902 #4） ----

/** ショップのセクション id。 */
export type ShopSectionId =
  | "doomsday"
  | "vehicle"
  | "winterfest"
  | "dune"
  | "featured"
  | "daily"
  | "bundles"
  | "longstay"
  | "free";

/** ショップのセクション定義（表示名＋説明＋その日の offers 数）。 */
export interface ShopSectionSummary {
  id: ShopSectionId;
  label: string;
  description: string;
  /** その日の offers 数。 */
  count: number;
}

/** セクションの表示定義（順番＝表示順）。 */
export const SHOP_SECTION_DEFS: {
  id: ShopSectionId;
  label: string;
  description: string;
}[] = [
  { id: "doomsday", label: "Avengers: Doomsday", description: "12月18日投入・1月2日9:00まで（バンドル2,400）" },
  { id: "vehicle", label: "車コスメ", description: "Lightning McQueen／Ford Focus RS + hololive（近日登場）" },
  { id: "winterfest", label: "Family Guy／Winterfest", description: "Winterfest新規枠販売中・Family Guyは12月20日投入予定" },
  { id: "dune", label: "Dune: Part Three", description: "コラボ Wave 2（公式発表済みの枠。価格未発表の品は近日登場）" },
  { id: "featured", label: "注目アイテム", description: "48時間滞在の目玉スキン（2日ごとに入れ替わり）" },
  { id: "daily", label: "デイリーコスメ", description: "コントレイル・スプレー・グライダー・ツルハシ・エモート・ロビー音楽（日替わり）" },
  { id: "bundles", label: "期間限定バンドル", description: "セット割引（日替わり3セット。割引率はセットごとに違う）" },
  { id: "longstay", label: "長期滞在", description: "毎日入れ替わらない定番商品" },
  { id: "free", label: "スペシャルオファー・無料", description: "Vコイン不要で受け取れる無料アイテム（デイリー1点＋週替わり1点）" },
];

/** その日のショップのセクション一覧（offers 数付き）。 */
export function getShopSections(date: Date = new Date()): ShopSectionSummary[] {
  const counts: Record<ShopSectionId, number> = {
    doomsday: DOOMSDAY_SHOP_ITEMS.length + 1,
    vehicle: getVehicleShop(date).length,
    winterfest: WINTERFEST_SHOP_ITEMS.length + getWinterfest2026Shop(date).length,
    dune: DUNE_WAVE2_SHOP_ITEMS.length,
    featured: getDailyShop(date).length,
    daily: getDailyCosmeticShop(date).length,
    bundles: getDailyBundles(date).length,
    longstay: LONG_STAY_SHOP_ITEMS.length,
    free: getFreeShopItems(date).length,
  };
  return SHOP_SECTION_DEFS.map((def) => ({
    ...def,
    count: counts[def.id],
  }));
}

/** その日のショップの offers 総数（5セクションの合計）。 */
export function getShopTotalOffers(date: Date = new Date()): number {
  return getShopSections(date).reduce((sum, s) => sum + s.count, 0);
}
