// フォートナイトのバトルパス（シーズン1・全20ティア）。
// D班（バトルパス／クエスト／試合報酬）が管理する。
// スキン報酬は B班の SKINS（fortniteCosmetics.ts）の id を使い、
// Vコインは C班の fortniteCurrency.ts 経由で付与する。
// emote 報酬は作っていない（skin と vcoins のみ）。
// ただし報酬型には emote / glider / pickaxe / contrail / spray を追加済みで、
// claimTierReward もそれらを付与できる。将来のシーズンでティア報酬に加えるときは
// 下の SKIN_TIERS と同じ形のマップ（例：EMOTE_TIERS）を足し、
// getBattlePassRewards の分岐に1行追加するだけでよい。
// 保存先: localStorage "xcord:fortnite:battlepass"
//   （{ xp, claimedTiers, xpVersion, claimsSpent, claimedBonus, autoClaim }）。
// SSR 安全（localStorage が無い環境では読み書きを何もしない）。
//
// 1902 B-1 バトルスター廃止（2026-11-27 Team B）：本家は Chapter 6
// Season 1（2024-12-01）でバトルスターを廃止し、レベルアップごとに
// 解放済みページ内の報酬を1個ずつ好きな順番で受け取れる方式に変更
// （Epic公式 Chapter 6 Season 1 Battle Pass ブログ／Fortnite Wiki）。
// xcord は 1レベル＝1クレーム。クレーム総獲得数＝現在のレベル
// （レベル1到達時点で1クレーム所持）。メイン報酬1個＝1クレーム。
// 残高は「総獲得数 − 消費数」で導出し、保存するのは消費数だけなので
// 既存プレイヤーも到達レベル分のクレームを遡って持っている扱いになる。
// 旧スター制セーブ（xpVersion 2・starsSpent）は読込時に移行する
// （starsSpent は 1:1 で claimsSpent に引き継ぐ。消費単価が同じ
// 1／2 のため移行前後の残高は完全に一致する）。
// 1902 B-1 ボーナス報酬：メイン20個をすべて受け取るとボーナスページが
// 開く。ボーナス報酬1個＝2クレーム（本家は2レベルごとに1個）。
// 1902 #8 XPスケール：1ティア＝80,000 XP（本家 1レベル＝80,000 XP）。
// 旧セーブ（1ティア＝100 XP）は読込時に ×800 して移行する
// （比例換算のため移行前後のティア・進捗率は完全に維持される）。

import {
  getContrailById,
  getGliderById,
  getPickaxeById,
  getSkinById,
  getSprayById,
  setEquippedContrail,
  setEquippedGlider,
  setEquippedPickaxe,
  setEquippedSkin,
  setEquippedSpray,
  unlockContrail,
  unlockEmoticon,
  unlockGlider,
  unlockPickaxe,
  unlockSkin,
  unlockSpray,
} from "./fortniteCosmetics";
import { addVCoins, getVCoinBalance, spendVCoins } from "./fortniteCurrency";
import { getEmoteById, setEquippedEmote, unlockEmote } from "./fortniteEmotes";
import {
  LOBBY_BGM_TRACKS,
  setLobbyBgmTrackId,
  unlockLobbyBgmTrack,
} from "./fortniteAudio";

/** バトルパスのティア総数。 */
export const BP_TIERS = 20;
/**
 * 1ティア進むのに必要な XP（0902 #8：本家 1レベル＝80,000 XP。
 * 旧値 100 からの移行は loadSave が ×800 で行う）。
 */
export const XP_PER_TIER = 80000;
/** 旧 XP スケール（1ティア＝100 XP）。移行時の換算率の分母。 */
export const XP_PER_TIER_LEGACY = 100;
/**
 * スーパーチャージXPの倍率（BP-19・2026-11-29 31巡：本家は約4倍
 * （3.75倍）。thegamer／1v9／Epic ヘルプセンター経由）。
 * 逃したデイリー／ウィークリークエスト分の不足XPプールが残っている間、
 * 試合XP（アコレード合計）にこの倍率が掛かる。クエスト達成ボーナス
 * （20,000 XP等）には適用しない。プールは付与したボーナス分だけ減る。
 */
export const SUPERCHARGE_MULT = 3.75;
/** 保存データのスキーマ版。3＝80,000 XP スケール＋クレーム制（バトルスター廃止）。 */
export const BP_SAVE_VERSION = 3;
/** メイン報酬1個あたりのクレーム（1902 B-1：本家はレベルアップごとに1個受け取れる）。 */
export const CLAIM_COST_MAIN = 1;
/** ボーナス報酬1個あたりのクレーム（1902 B-1：本家は2レベルごとに1個）。 */
export const CLAIM_COST_BONUS = 2;
/**
 * @deprecated バトルスターは本家 Chapter 6 Season 1（2024-12-01）で廃止済み。
 * CLAIM_COST_MAIN を使うこと。値は同じ（1）。
 */
export const MAIN_REWARD_STAR_COST = CLAIM_COST_MAIN;
/**
 * @deprecated バトルスターは本家 Chapter 6 Season 1（2024-12-01）で廃止済み。
 * CLAIM_COST_BONUS を使うこと。値は同じ（2）。
 */
export const BONUS_REWARD_STAR_COST = CLAIM_COST_BONUS;
/** シーズン名。 */
export const BP_SEASON_NAME = "シーズン1";
/** 1ページあたりのティア数（2302 #1：20ティアを4ページに分ける）。 */
export const BP_TIERS_PER_PAGE = 5;

const BP_KEY = "xcord:fortnite:battlepass";

/** バトルパス報酬の種類。シーズン1のティア表は skin / vcoins のみを使うが、将来のシーズンで emote / glider / pickaxe / contrail / spray 報酬を置ける形にしてある。music（ロビーBGM）は1902 #2でボーナス報酬に使う。 */
export type BattlePassRewardType = "skin" | "vcoins" | "emote" | "glider" | "pickaxe" | "contrail" | "spray" | "music";

export interface BattlePassReward {
  tier: number;
  type: BattlePassRewardType;
  skinId?: string;
  emoteId?: string;
  gliderId?: string;
  pickaxeId?: string;
  contrailId?: string;
  sprayId?: string;
  /** ロビーBGMトラック id（type === "music" のとき）。 */
  bgmTrackId?: string;
  amount?: number;
  label: string;
  /** 所属ページ（2302 #1：1〜4）。 */
  page: number;
  /**
   * ページの特別報酬か（2302 #1：各ページのスキン。ページ内の他の
   * 報酬をすべて受け取らないと受け取れない）。
   */
  isSpecial?: boolean;
}

/**
 * バトルパスのページ定義（2302 #1：本家は報酬がページ単位で並び、
 * ページは「○個の報酬を受け取る OR ○ティアに到達」で解放される）。
 * ページ1は最初から解放。ページ2以降はどちらかの条件を満たすと解放。
 * 特別報酬は各ページのスキン（ティア 5 / 10 / 15 / 20）。
 */
export interface BattlePassPageDef {
  page: number;
  firstTier: number;
  lastTier: number;
  /** 解放条件：この個数以上の報酬を受け取る（ページ1は 0＝常に解放）。 */
  unlockClaimed: number;
  /** 解放条件：このティアに到達する（ページ1は 1＝常に解放）。 */
  unlockTier: number;
  /** ページの特別報酬ティア。 */
  specialTier: number;
}

export const BP_PAGES: BattlePassPageDef[] = [
  { page: 1, firstTier: 1, lastTier: 5, unlockClaimed: 0, unlockTier: 1, specialTier: 5 },
  // 1902 B-1：本家 Chapter 6 のページ解放しきい値（thegamer Ch6 S2／S4 ガイド、
  // thedailyjuice Ch6 S1 一覧で一致）。ページ2＝3個 OR レベル5、ページ3＝6個 OR
  // レベル10、ページ4＝10個 OR レベル16。xcord はティア＝レベル（20まで）のため
  // unlockTier にはそのままレベル数を入れる。
  { page: 2, firstTier: 6, lastTier: 10, unlockClaimed: 3, unlockTier: 5, specialTier: 10 },
  { page: 3, firstTier: 11, lastTier: 15, unlockClaimed: 6, unlockTier: 10, specialTier: 15 },
  { page: 4, firstTier: 16, lastTier: 20, unlockClaimed: 10, unlockTier: 16, specialTier: 20 },
];

/** ティアが属するページ定義。範囲外は null。 */
export function getPageDefOfTier(tier: number): BattlePassPageDef | null {
  return BP_PAGES.find((p) => tier >= p.firstTier && tier <= p.lastTier) ?? null;
}

/** ページの解放条件の表示文（UI用）。ページ1は空文字。ティア＝レベルのため「レベル」と表記する。 */
export function getPageUnlockLabel(pageDef: BattlePassPageDef): string {
  if (pageDef.page <= 1) return "";
  return `報酬を${pageDef.unlockClaimed}個受け取るか、レベル${pageDef.unlockTier}に到達で解放`;
}

/** スキン報酬のあるティア（B班カタログの id を使う）。 */
const SKIN_TIERS: Record<number, string> = {
  5: "ranger",
  10: "striker",
  15: "snow",
  20: "legend",
};

/**
 * スキン・Vコイン以外の種別のティア（BP-8・2026-11-28 21巡）。
 * 本家のメイントラックは 6スキン・9スタイル・6グライダー・9ツルハシ・
 * 7バックブリング・5エモート・800Vコインと多様だが、xcord に
 * バックブリング／ラップ／バナー／ローディング画面の種別は存在しないため
 * 対象外。既存種別（emote／glider／pickaxe／contrail／spray／music）
 * だけを混ぜる。品目はボーナス報酬と被らないものを使う。
 * （music の "treasure-anthem" は BP-8 用に fortniteAudio.ts へ新規追加）。
 */
const MISC_TIERS: Record<number, { type: BattlePassRewardType; itemId: string }> = {
  2: { type: "emote", itemId: "dance" },
  3: { type: "contrail", itemId: "contrail-ember" },
  7: { type: "glider", itemId: "glider-cloud" },
  12: { type: "pickaxe", itemId: "pickaxe-candy" },
  13: { type: "spray", itemId: "spray-star" },
  17: { type: "music", itemId: "treasure-anthem" },
};

/**
 * Vコイン報酬のあるティアの額（50〜200）。合計は 1,750 のまま
 * （BP-5 と連動するため変えない。BP-5 は今回対象外）。
 * BP-8 で 6ティア（2・3・7・12・13・17）が他種別になった分、
 * 残り10ティアの額を上げて合計を維持した（旧合計 1,750＝新合計 1,750）。
 */
const VCOIN_TIERS: Record<number, number> = {
  1: 100,
  4: 150,
  6: 150,
  8: 150,
  9: 200,
  11: 200,
  14: 200,
  16: 200,
  18: 200,
  19: 200,
};

/** 20ティア分の報酬表。ティア順に並ぶ（page / isSpecial 付き）。 */
export function getBattlePassRewards(): BattlePassReward[] {
  const rewards: BattlePassReward[] = [];
  for (let tier = 1; tier <= BP_TIERS; tier++) {
    const pageDef = getPageDefOfTier(tier);
    const skinId = SKIN_TIERS[tier];
    const misc = MISC_TIERS[tier];
    if (skinId) {
      const skin = getSkinById(skinId);
      rewards.push({
        tier,
        type: "skin",
        skinId,
        label: skin ? skin.name : skinId,
        page: pageDef ? pageDef.page : 1,
        isSpecial: pageDef ? tier === pageDef.specialTier : false,
      });
    } else if (misc) {
      // BP-8：スキン・Vコイン以外の種別（emote／glider／pickaxe／
      // contrail／spray／music）。特別報酬ではない（isSpecial は false）。
      const reward: BattlePassReward = {
        tier,
        type: misc.type,
        label: bonusLabel(misc.type, misc.itemId),
        page: pageDef ? pageDef.page : 1,
        isSpecial: false,
      };
      if (misc.type === "emote") reward.emoteId = misc.itemId;
      if (misc.type === "glider") reward.gliderId = misc.itemId;
      if (misc.type === "pickaxe") reward.pickaxeId = misc.itemId;
      if (misc.type === "contrail") reward.contrailId = misc.itemId;
      if (misc.type === "spray") reward.sprayId = misc.itemId;
      if (misc.type === "music") reward.bgmTrackId = misc.itemId;
      rewards.push(reward);
    } else {
      const amount = VCOIN_TIERS[tier] ?? 100;
      rewards.push({
        tier,
        type: "vcoins",
        amount,
        label: `${amount} Vコイン`,
        page: pageDef ? pageDef.page : 1,
        isSpecial: false,
      });
    }
  }
  return rewards;
}

/** ボーナス報酬（1902 B-1）。メイン20個をすべて受け取ると開く。 */
export interface BattlePassBonusReward {
  id: string;
  type: BattlePassRewardType;
  skinId?: string;
  emoteId?: string;
  gliderId?: string;
  pickaxeId?: string;
  contrailId?: string;
  sprayId?: string;
  /** ロビーBGMトラック id（type === "music" のとき）。 */
  bgmTrackId?: string;
  label: string;
  /** 受け取りに必要なクレーム（2）。 */
  claimCost: number;
  /**
   * @deprecated バトルスターは廃止済み。claimCost を使うこと。値は同じ（2）。
   */
  starCost: number;
}

function bonusLabel(
  type: BattlePassRewardType,
  id: string,
): string {
  switch (type) {
    case "music": {
      const track = LOBBY_BGM_TRACKS.find((t) => t.id === id);
      return track ? `♪ ${track.name}（ロビー音楽）` : id;
    }
    case "skin":
      return getSkinById(id)?.name ?? id;
    case "emote":
      return getEmoteById(id)?.name ?? id;
    case "glider":
      return getGliderById(id)?.name ?? id;
    case "pickaxe":
      return getPickaxeById(id)?.name ?? id;
    case "contrail":
      return getContrailById(id)?.name ?? id;
    case "spray":
      return getSprayById(id)?.name ?? id;
    default:
      return id;
  }
}

/**
 * ボーナス報酬表（0902 #7：追加スタイル等 8個。メイン報酬と被らない
 * カタログ品を使う。スキン2・グライダー1・ツルハシ1・エモート2・
 * コントレイル1・スプレー1）。
 * 1902 #2：ロビーBGM 2曲（bonus-9・bonus-10）を追加。計10個。
 * 2026-11-28 19巡 新-1：ワンピースコラボのパス報酬スキン2人
 * （bonus-11 エース・bonus-12 ニコ・ロビン）を追加。計12個。
 */
export function getBonusRewards(): BattlePassBonusReward[] {
  const defs: { id: string; type: BattlePassRewardType; itemId: string }[] = [
    { id: "bonus-1", type: "skin", itemId: "shadow" },
    { id: "bonus-2", type: "skin", itemId: "midnight" },
    { id: "bonus-3", type: "glider", itemId: "glider-galaxy" },
    { id: "bonus-4", type: "pickaxe", itemId: "pickaxe-golden" },
    { id: "bonus-5", type: "emote", itemId: "floss" },
    { id: "bonus-6", type: "emote", itemId: "robot" },
    { id: "bonus-7", type: "contrail", itemId: "contrail-rainbow" },
    { id: "bonus-8", type: "spray", itemId: "spray-crown" },
    { id: "bonus-9", type: "music", itemId: "victory-march" },
    { id: "bonus-10", type: "music", itemId: "starlight-waltz" },
    { id: "bonus-11", type: "skin", itemId: "ace" },
    { id: "bonus-12", type: "skin", itemId: "robin" },
  ];
  return defs.map((d) => {
    const reward: BattlePassBonusReward = {
      id: d.id,
      type: d.type,
      label: bonusLabel(d.type, d.itemId),
      claimCost: CLAIM_COST_BONUS,
      starCost: BONUS_REWARD_STAR_COST,
    };
    if (d.type === "skin") reward.skinId = d.itemId;
    if (d.type === "emote") reward.emoteId = d.itemId;
    if (d.type === "glider") reward.gliderId = d.itemId;
    if (d.type === "pickaxe") reward.pickaxeId = d.itemId;
    if (d.type === "contrail") reward.contrailId = d.itemId;
    if (d.type === "spray") reward.sprayId = d.itemId;
    if (d.type === "music") reward.bgmTrackId = d.itemId;
    return reward;
  });
}

/** ボーナス報酬の id が有効か。 */
export function isBonusRewardId(id: string): boolean {
  return getBonusRewards().some((r) => r.id === id);
}

/**
 * ボーナスページが開いているか（1902 B-1：メイン報酬20個をすべて
 * 受け取っていること。progress を渡さない場合は現在の保存データ）。
 * ずれ：本家はボーナス解放にレベル100＋パス全完了が必要だが、xcord は
 * 20ティア制のためレベル100を表現できない。20個受取のみを条件とする。
 */
export function isBonusPageUnlocked(progress?: {
  claimedTiers: number[];
}): boolean {
  const claimed =
    progress?.claimedTiers ?? getBattlePassProgress().claimedTiers;
  return getBattlePassRewards().every((r) => claimed.includes(r.tier));
}

/**
 * 進捗オブジェクトからクレーム残高を取り出す。claimCredits が無ければ
 * 旧名 battleStars を使う（FortniteBattlePass.tsx は旧名で渡す）。
 */
function creditsOf(progress?: {
  battleStars?: number;
  claimCredits?: number;
}): number {
  if (progress && typeof progress.claimCredits === "number") {
    return progress.claimCredits;
  }
  if (progress && typeof progress.battleStars === "number") {
    return progress.battleStars;
  }
  return getBattlePassProgress().claimCredits;
}

/** ボーナス報酬が今受け取れるか（ページ解放＋未受取＋クレーム2個以上）。 */
export function isBonusRewardClaimable(
  id: string,
  progress?: {
    claimedTiers: number[];
    claimedBonus: string[];
    battleStars?: number;
    claimCredits?: number;
  },
): boolean {
  const reward = getBonusRewards().find((r) => r.id === id);
  if (!reward) return false;
  const p = progress ?? getBattlePassProgress();
  if (!isBonusPageUnlocked(p)) return false;
  if (p.claimedBonus.includes(id)) return false;
  return creditsOf(p) >= reward.claimCost;
}

/** ボーナス報酬が受け取れない理由（受け取れる場合は null）。 */
export function getBonusClaimBlockReason(
  id: string,
  progress?: {
    claimedTiers: number[];
    claimedBonus: string[];
    battleStars?: number;
    claimCredits?: number;
  },
): string | null {
  const reward = getBonusRewards().find((r) => r.id === id);
  if (!reward) return "対象外のボーナス報酬です";
  const p = progress ?? getBattlePassProgress();
  if (!isBonusPageUnlocked(p)) {
    return "ボーナス報酬：メイン報酬をすべて受け取ると解放されます";
  }
  if (p.claimedBonus.includes(id)) return "受取済み";
  if (creditsOf(p) < reward.claimCost) {
    return `クレームが足りません（${reward.claimCost}クレーム必要・残り${creditsOf(p)}クレーム）`;
  }
  return null;
}

export interface BattlePassPageStatus {
  def: BattlePassPageDef;
  /** ページが解放されているか。 */
  unlocked: boolean;
  /** ページ内で受け取り済みの報酬数。 */
  claimedCount: number;
  /** ページ内の報酬総数。 */
  totalCount: number;
  /** ページの特別報酬が受け取れるか（他の報酬をすべて受取済み）。 */
  specialReady: boolean;
}

/**
 * ページが解放されているか（2302 #1）。
 * 条件は「報酬を unlockClaimed 個以上受け取る」OR「unlockTier に到達」。
 * progress を渡さない場合は現在の保存データから判定する。
 */
export function isPageUnlocked(
  page: number,
  progress?: { tier: number; claimedTiers: number[] },
): boolean {
  const def = BP_PAGES.find((p) => p.page === page);
  if (!def) return false;
  if (page <= 1) return true;
  const p = progress ?? getBattlePassProgress();
  return (
    p.claimedTiers.length >= def.unlockClaimed || p.tier >= def.unlockTier
  );
}

/** 全ページの状態（UIのページ表示用）。 */
export function getBattlePassPages(): BattlePassPageStatus[] {
  const progress = getBattlePassProgress();
  return BP_PAGES.map((def) => {
    const pageTiers = getBattlePassRewards().filter(
      (r) => r.page === def.page,
    );
    const claimedCount = pageTiers.filter((r) =>
      progress.claimedTiers.includes(r.tier),
    ).length;
    const othersClaimed = pageTiers
      .filter((r) => r.tier !== def.specialTier)
      .every((r) => progress.claimedTiers.includes(r.tier));
    return {
      def,
      unlocked: isPageUnlocked(def.page, progress),
      claimedCount,
      totalCount: pageTiers.length,
      specialReady: othersClaimed,
    };
  });
}

/**
 * 指定ティアの報酬が今受け取れるか（1902 B-1）。
 * 到達済み＋未受取＋所属ページが解放済み＋クレーム1個以上、の
 * 全てを満たす場合のみ true。解放済みページ内では好きな順番で
 * 受け取れる（特別報酬の「他の報酬を先に」条件は 0902 #6 で撤廃。
 * isSpecial は表示上の目印として残す）。
 */
export function isTierClaimable(
  tier: number,
  progress?: {
    tier: number;
    claimedTiers: number[];
    battleStars?: number;
    claimCredits?: number;
  },
): boolean {
  if (!Number.isInteger(tier) || tier < 1 || tier > BP_TIERS) return false;
  const p =
    progress &&
    (typeof progress.battleStars === "number" ||
      typeof progress.claimCredits === "number")
      ? progress
      : getBattlePassProgress();
  if (p.tier < tier) return false;
  if (p.claimedTiers.includes(tier)) return false;
  const def = getPageDefOfTier(tier);
  if (!def) return false;
  if (!isPageUnlocked(def.page, p)) return false;
  return creditsOf(p) >= CLAIM_COST_MAIN;
}

/**
 * ティアが受け取れない理由（UIの表示用。受け取れる場合は null）。
 * 順に：未到達／受取済み／ページ未解放／クレーム不足。
 */
export function getTierClaimBlockReason(
  tier: number,
  progress?: {
    tier: number;
    claimedTiers: number[];
    battleStars?: number;
    claimCredits?: number;
  },
): string | null {
  if (!Number.isInteger(tier) || tier < 1 || tier > BP_TIERS) return "対象外のティアです";
  const p =
    progress &&
    (typeof progress.battleStars === "number" ||
      typeof progress.claimCredits === "number")
      ? progress
      : getBattlePassProgress();
  if (p.tier < tier) return "未到達";
  if (p.claimedTiers.includes(tier)) return "受取済み";
  const def = getPageDefOfTier(tier);
  if (!def) return "対象外のティアです";
  if (!isPageUnlocked(def.page, p)) {
    return `ページ${def.page}はまだ解放されていません（${getPageUnlockLabel(def)}）`;
  }
  if (creditsOf(p) < CLAIM_COST_MAIN) {
    return `クレームが足りません（${CLAIM_COST_MAIN}クレーム必要・残り${creditsOf(p)}クレーム）`;
  }
  return null;
}

interface BattlePassSave {
  xp: number;
  claimedTiers: number[];
  /** 保存スキーマ版（未設定＝旧 100 XP スケール）。 */
  xpVersion?: number;
  /** 消費したクレームの累計。残高＝レベル − claimsSpent。 */
  claimsSpent?: number;
  /** 受け取り済みボーナス報酬の id。 */
  claimedBonus?: string[];
  /**
   * パス報酬の自動受け取り（2026-11-28 19巡 新-2：本家は各パスを
   * 「次の報酬が解放されたら自動で受け取る」に設定できる）。true のとき
   * addBattlePassXP の末尾で受け取れる報酬を自動で受け取る。既定 false。
   */
  autoClaim?: boolean;
  /**
   * 分岐選択の記録（BP-6・2026-11-28 21巡）：分岐 id → 選んだスキン id。
   * 選択は1回だけ（選び直し不可）。未選択の分岐はキーが無い。
   */
  branchChoices?: Record<string, string>;
  /**
   * 分岐報酬の受取済みキー（BP-6・21巡）：`${branchId}:${skinId}`。
   */
  claimedBranch?: string[];
  /**
   * キャプテンXトラックの受取済みマイルストーン（BP-7・21巡）。
   * 達成件数は fortniteQuests.ts の getWeeklyCompletedCount で数える。
   */
  claimedCaptainX?: number[];
  /**
   * スーパーチャージXPの不足プール（BP-19・2026-11-29 31巡）。
   * 逃したデイリー／ウィークリークエストの XP の未回収分。試合XP
   * （アコレード合計）に 3.75倍を適用したとき、付与したボーナス分
   * だけ減る。0 になれば通常の等倍に戻る。未設定＝0。
   */
  superchargePool?: number;
}

function loadSave(): BattlePassSave {
  const fallback: BattlePassSave = {
    xp: 0,
    claimedTiers: [],
    xpVersion: BP_SAVE_VERSION,
    claimsSpent: 0,
    claimedBonus: [],
    superchargePool: 0,
  };
  if (typeof localStorage === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(BP_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<BattlePassSave> & {
      /** 旧スター制セーブの消費数（移行用に読むだけ。保存はしない）。 */
      starsSpent?: number;
    };
    const rawXp =
      typeof parsed.xp === "number" && Number.isFinite(parsed.xp)
        ? Math.max(0, Math.floor(parsed.xp))
        : 0;
    const claimedTiers = Array.isArray(parsed.claimedTiers)
      ? parsed.claimedTiers.filter(
          (t): t is number =>
            typeof t === "number" &&
            Number.isInteger(t) &&
            t >= 1 &&
            t <= BP_TIERS,
        )
      : [];
    const claimedBonus = Array.isArray(parsed.claimedBonus)
      ? parsed.claimedBonus.filter(
          (id): id is string =>
            typeof id === "string" && isBonusRewardId(id),
        )
      : [];
    const autoClaim = parsed.autoClaim === true;
    // BP-6：分岐選択は定義に無い分岐・選択肢を落とす（旧セーブ・壊れた値は無視）。
    const branchChoices: Record<string, string> = {};
    if (parsed.branchChoices && typeof parsed.branchChoices === "object") {
      for (const [k, v] of Object.entries(parsed.branchChoices)) {
        const def = getBranchChoiceDef(k);
        if (
          def &&
          typeof v === "string" &&
          def.options.some((o) => o.skinId === v)
        ) {
          branchChoices[k] = v;
        }
      }
    }
    const claimedBranch = Array.isArray(parsed.claimedBranch)
      ? parsed.claimedBranch.filter(
          (key): key is string =>
            typeof key === "string" &&
            /^branch-\d+:[a-z0-9-]+$/.test(key) &&
            (() => {
              const [branchId, skinId] = key.split(":");
              const def = getBranchChoiceDef(branchId);
              return !!def && def.options.some((o) => o.skinId === skinId);
            })(),
        )
      : [];
    // BP-7：キャプテンXの受取済みは定義されたマイルストーンだけを残す。
    const claimedCaptainX = Array.isArray(parsed.claimedCaptainX)
      ? parsed.claimedCaptainX.filter(
          (m): m is number =>
            typeof m === "number" && CAPTAIN_X_MILESTONES.includes(m),
        )
      : [];
    // 旧スター制セーブの starsSpent（v2）。消費単価がクレーム制と同じ
    // 1／2 のため、そのまま claimsSpent に引き継げる。
    const legacyStarsSpent =
      typeof parsed.starsSpent === "number" &&
      Number.isFinite(parsed.starsSpent)
        ? Math.max(0, Math.floor(parsed.starsSpent))
        : undefined;
    const save: BattlePassSave = {
      xp: rawXp,
      claimedTiers,
      xpVersion:
        typeof parsed.xpVersion === "number" &&
        Number.isInteger(parsed.xpVersion)
          ? parsed.xpVersion
          : undefined,
      claimsSpent:
        typeof parsed.claimsSpent === "number" &&
        Number.isFinite(parsed.claimsSpent)
          ? Math.max(0, Math.floor(parsed.claimsSpent))
          : undefined,
      claimedBonus,
      autoClaim,
      branchChoices,
      claimedBranch,
      claimedCaptainX,
      // BP-19：不足プール（未設定・壊れた値は 0）。
      superchargePool:
        typeof parsed.superchargePool === "number" &&
        Number.isFinite(parsed.superchargePool)
          ? Math.max(0, Math.floor(parsed.superchargePool))
          : 0,
    };
    // 移行（1902 B-1）：
    // ・xpVersion 未設定／1（旧 100 XP スケール）：XP を ×800 し、
    //   スター制導入前に受け取っていた報酬はクレームで支払ったものと
    //   みなして消費数に計上する（二重取りを防ぐ）。
    // ・xpVersion 2（スター制）：XP はそのまま。starsSpent を 1:1 で
    //   claimsSpent に引き継ぐ（消費単価が同じため残高は完全一致）。
    if (save.xpVersion !== BP_SAVE_VERSION) {
      if (save.xpVersion === undefined || save.xpVersion < 2) {
        save.xp = rawXp * (XP_PER_TIER / XP_PER_TIER_LEGACY);
        save.claimsSpent =
          claimedTiers.length * CLAIM_COST_MAIN +
          claimedBonus.length * CLAIM_COST_BONUS;
      } else {
        save.claimsSpent =
          legacyStarsSpent ??
          claimedTiers.length * CLAIM_COST_MAIN +
          claimedBonus.length * CLAIM_COST_BONUS;
      }
      save.xpVersion = BP_SAVE_VERSION;
      saveSave(save);
    }
    if (typeof save.claimsSpent !== "number") save.claimsSpent = 0;
    return save;
  } catch {
    return fallback;
  }
}

function saveSave(save: BattlePassSave): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(BP_KEY, JSON.stringify(save));
  } catch {
    // 保存失敗時は無視（ゲームは続行できる）。
  }
}

/**
 * レベル（ティア数の上限なし。1レベル＝80,000 XP）。
 * ティア20到達後も XP を稼ぐとレベルだけ上がり続け、クレームが増える
 * （1902 B-1：ティア20以降の使い道。ボーナス報酬の受け取りに使う）。
 */
function levelOf(xp: number): number {
  return Math.floor(xp / XP_PER_TIER) + 1;
}

function tierOf(xp: number): number {
  return Math.min(levelOf(xp), BP_TIERS);
}

/**
 * 現在のバトルパス進捗。tier は level の上限 20 版。claimCredits は残高。
 * battleStars／starsSpent は旧名の互換エイリアス（FortniteBattlePass.tsx
 * が旧名で表示するため同じ値を入れる。表示文の「バトルスター」自体は
 * 画面側のフォローアップで「クレーム」に置き換えること）。
 */
export function getBattlePassProgress(): {
  xp: number;
  tier: number;
  level: number;
  claimCredits: number;
  claimsSpent: number;
  /** @deprecated battleStars は廃止済み。claimCredits と同じ値。 */
  battleStars: number;
  /** @deprecated starsSpent は廃止済み。claimsSpent と同じ値。 */
  starsSpent: number;
  claimedTiers: number[];
  claimedBonus: string[];
} {
  const save = loadSave();
  const level = levelOf(save.xp);
  const claimsSpent = save.claimsSpent ?? 0;
  const claimCredits = Math.max(0, level - claimsSpent);
  return {
    xp: save.xp,
    tier: tierOf(save.xp),
    level,
    // 総獲得クレーム＝レベル（レベル1で1クレーム）。残高＝獲得 − 消費。
    claimCredits,
    claimsSpent,
    battleStars: claimCredits,
    starsSpent: claimsSpent,
    claimedTiers: [...save.claimedTiers],
    claimedBonus: [...(save.claimedBonus ?? [])],
  };
}

/**
 * パス報酬の自動受け取りがオンか（2026-11-28 19巡 新-2）。既定 false。
 */
export function getAutoClaim(): boolean {
  return loadSave().autoClaim === true;
}

/** パス報酬の自動受け取りをオン／オフにする。 */
export function setAutoClaim(enabled: boolean): void {
  const save = loadSave();
  save.autoClaim = enabled === true;
  saveSave(save);
}

/**
 * 今受け取れる報酬をすべて自動で受け取る（2026-11-28 19巡 新-2）。
 * BP-10 の claimAllRewards と同じ処理（メイン報酬ティア順→ボーナス報酬の
 * 順にクレームが足りる限り受け取る）。自動受け取りオフのときや受け取れる
 * 報酬がないときは空を返す。
 */
export function autoClaimAvailableRewards(): {
  tiers: number[];
  bonus: string[];
} {
  const empty = { tiers: [] as number[], bonus: [] as string[] };
  if (!getAutoClaim()) return empty;
  return claimAllRewards();
}

// ---- BP-19（2026-11-29 31巡）：スーパーチャージXP ----
// 本家：デイリー／ウィークリークエストを逃すとスーパーチャージXPが
// 自動で発動し、XPがもらえる行動の獲得量が約4倍（3.75倍）になる。
// 逃した分のXPを取り戻すまで続き、XPバーが金色＋稲妻アイコン、通知が
// オレンジ色になる。クエスト達成ボーナス（20,000 XP等）には適用されない。
// xcord の実装：
// ・不足プール（superchargePool）は逃したクエストの XP の合計。
//   蓄積は fortniteQuests.ts のリセット時（デイリーの日替わり・
//   ウィークリーのシーズン切替）で行い、このファイルの
//   addSuperchargePool で加算する。
// ・倍率の適用は applySuperchargeToMatchXp で行い、試合XP（アコレード
//   合計）にだけ掛ける。クエスト達成ボーナスは fortniteQuests.ts の
//   grantQuestReward が addBattlePassXP を直接呼ぶため、ここを通らず
//   倍率は掛からない。クリエイティブの時間制XP・デュエルの勝利XPも
//   この関数を通らないため等倍のまま（フォローアップで判断すること）。
// ・プールは付与したボーナス分だけ減る。プールよりボーナスが大きい
//   ときはプール分だけ上乗せしてプールを 0 にする（部分倍率）。
// ・金色バー・通知色の表示は画面側のため、isSupercharged /
//   getSuperchargeStatus を画面側が読むこと（申し送り）。

/** スーパーチャージXPの不足プール（未回収の逃したクエストXP）。 */
export function getSuperchargePool(): number {
  const save = loadSave();
  return Math.max(0, Math.floor(save.superchargePool ?? 0));
}

/**
 * 不足プールへ逃したクエストの XP を加算する（fortniteQuests.ts の
 * リセット時に呼ぶ。0 以下・非数値は無視する）。
 */
export function addSuperchargePool(amount: number): void {
  if (!Number.isFinite(amount) || amount <= 0) return;
  const save = loadSave();
  save.superchargePool =
    Math.max(0, Math.floor(save.superchargePool ?? 0)) + Math.floor(amount);
  saveSave(save);
}

/** スーパーチャージXPが発動中か（プールが残っているか）。画面の金色バー・通知色の判定に使う。 */
export function isSupercharged(): boolean {
  return getSuperchargePool() > 0;
}

/** スーパーチャージXPの表示用状態（画面側が金色バー・通知色に使う）。 */
export function getSuperchargeStatus(): {
  active: boolean;
  pool: number;
  mult: number;
} {
  const pool = getSuperchargePool();
  return { active: pool > 0, pool, mult: SUPERCHARGE_MULT };
}

/**
 * 試合XP（アコレード合計）にスーパーチャージ倍率を適用する。
 * プールが無ければそのまま返す。プールがあるときは基本 XP に
 * (3.75 − 1) 倍のボーナスを上乗せし、プールはボーナス分だけ減る。
 * プールよりボーナスが大きいときはプール分だけ上乗せする。
 * 戻り値の xp が実際に付与すべき XP。プールの減少はここで保存する。
 */
export function applySuperchargeToMatchXp(baseXp: number): {
  xp: number;
  bonusXp: number;
  supercharged: boolean;
  poolLeft: number;
} {
  const base = Math.max(0, Math.floor(baseXp));
  const pool = getSuperchargePool();
  if (base <= 0 || pool <= 0) {
    return { xp: base, bonusXp: 0, supercharged: false, poolLeft: pool };
  }
  const bonus = Math.min(pool, Math.floor(base * (SUPERCHARGE_MULT - 1)));
  const save = loadSave();
  save.superchargePool = pool - bonus;
  saveSave(save);
  return {
    xp: base + bonus,
    bonusXp: bonus,
    supercharged: bonus > 0,
    poolLeft: pool - bonus,
  };
}

/**
 * バトルパス XP を加算する。
 * 到達した未受取ティアの報酬を newRewards として返す（受取自体は
 * claimTierReward で行うため、ここでは付与しない）。
 * 自動受け取りがオンのときは、到達で受け取れるようになった報酬を
 * その場で受け取り、autoClaimed に入れて返す（19巡 新-2）。
 */
export function addBattlePassXP(amount: number): {
  tier: number;
  level: number;
  claimCredits: number;
  /** @deprecated battleStars は廃止済み。claimCredits と同じ値。 */
  battleStars: number;
  leveledUp: boolean;
  newRewards: BattlePassReward[];
  /** 自動受け取りで受け取った報酬（オフのときは空）。 */
  autoClaimed: { tiers: number[]; bonus: string[] };
} {
  const save = loadSave();
  const oldTier = tierOf(save.xp);
  const oldLevel = levelOf(save.xp);
  if (!Number.isFinite(amount) || amount <= 0) {
    const p = getBattlePassProgress();
    return {
      tier: oldTier,
      level: oldLevel,
      claimCredits: p.claimCredits,
      battleStars: p.battleStars,
      leveledUp: false,
      newRewards: [],
      autoClaimed: { tiers: [], bonus: [] },
    };
  }
  save.xp += Math.floor(amount);
  saveSave(save);
  const newTier = tierOf(save.xp);
  const newLevel = levelOf(save.xp);
  const newRewards = getBattlePassRewards().filter(
    (r) =>
      r.tier > oldTier &&
      r.tier <= newTier &&
      !save.claimedTiers.includes(r.tier),
  );
  const autoClaimed = autoClaimAvailableRewards();
  const after = getBattlePassProgress();
  return {
    tier: newTier,
    level: newLevel,
    claimCredits: after.claimCredits,
    battleStars: after.battleStars,
    leveledUp: newLevel > oldLevel,
    newRewards,
    autoClaimed,
  };
}

/** 報酬アイテムを実際に付与する（claimTierReward / claimBonusReward 共通）。 */
function grantRewardItem(
  reward: BattlePassReward | BattlePassBonusReward,
): boolean {
  if (reward.type === "skin" && reward.skinId) {
    unlockSkin(reward.skinId);
  } else if (reward.type === "vcoins" && "amount" in reward && reward.amount) {
    addVCoins(reward.amount);
  } else if (reward.type === "emote" && reward.emoteId) {
    unlockEmote(reward.emoteId);
  } else if (reward.type === "glider" && reward.gliderId) {
    unlockGlider(reward.gliderId);
  } else if (reward.type === "pickaxe" && reward.pickaxeId) {
    unlockPickaxe(reward.pickaxeId);
  } else if (reward.type === "contrail" && reward.contrailId) {
    unlockContrail(reward.contrailId);
  } else if (reward.type === "spray" && reward.sprayId) {
    unlockSpray(reward.sprayId);
  } else if (reward.type === "music" && reward.bgmTrackId) {
    // ロビーBGM（1902 #2）：アンロック制のため unlock 経由で付与する。
    return unlockLobbyBgmTrack(reward.bgmTrackId);
  } else {
    return false;
  }
  return true;
}

/**
 * 受け取った報酬をその場で装備する（0902 #10 のバトルパス側）。
 * スキン／エモート／グライダー／ツルハシ／コントレイル／スプレーが対象。
 * Vコインは装備対象がないため false。
 */
export function equipBattlePassReward(
  reward: BattlePassReward | BattlePassBonusReward,
): boolean {
  if (reward.type === "skin" && reward.skinId) {
    return setEquippedSkin(reward.skinId);
  }
  if (reward.type === "emote" && reward.emoteId) {
    return setEquippedEmote(reward.emoteId);
  }
  if (reward.type === "glider" && reward.gliderId) {
    return setEquippedGlider(reward.gliderId);
  }
  if (reward.type === "pickaxe" && reward.pickaxeId) {
    return setEquippedPickaxe(reward.pickaxeId);
  }
  if (reward.type === "contrail" && reward.contrailId) {
    return setEquippedContrail(reward.contrailId);
  }
  if (reward.type === "spray" && reward.sprayId) {
    return setEquippedSpray(reward.sprayId);
  }
  if (reward.type === "music" && reward.bgmTrackId) {
    return setLobbyBgmTrackId(reward.bgmTrackId);
  }
  return false;
}

/**
 * 指定ティアの報酬を受け取る。到達済み・未受取・所属ページ解放済み・
 * クレーム1個以上（1902 B-1）のティアのみ true。
 * 受け取り時にクレームを1個消費する。解放済みページ内では
 * 好きな順番で受け取れる。
 * skin 報酬なら unlockSkin、vcoins 報酬なら addVCoins、
 * emote / glider / pickaxe 報酬なら対応する unlock を呼ぶ。
 */
export function claimTierReward(tier: number): boolean {
  if (!Number.isInteger(tier) || tier < 1 || tier > BP_TIERS) return false;
  if (!isTierClaimable(tier)) return false;
  const save = loadSave();
  const reward = getBattlePassRewards().find((r) => r.tier === tier);
  if (!reward) return false;
  if (!grantRewardItem(reward)) return false;
  save.claimedTiers.push(tier);
  save.claimsSpent = (save.claimsSpent ?? 0) + CLAIM_COST_MAIN;
  saveSave(save);
  return true;
}

/**
 * ボーナス報酬を受け取る（1902 B-1）。ボーナスページ解放済み・未受取・
 * クレーム2個以上の場合のみ true。受け取り時に2クレーム消費する。
 */
export function claimBonusReward(id: string): boolean {
  if (!isBonusRewardClaimable(id)) return false;
  const save = loadSave();
  const reward = getBonusRewards().find((r) => r.id === id);
  if (!reward) return false;
  if (!grantRewardItem(reward)) return false;
  save.claimedBonus = [...(save.claimedBonus ?? []), id];
  save.claimsSpent = (save.claimsSpent ?? 0) + CLAIM_COST_BONUS;
  saveSave(save);
  return true;
}

// ---- BP-6（2026-11-28 21巡）：パス分岐選択 ----
// 本家 Treasure Hunters パスの分岐選択。レベル10で2人のうち1人を選び、
// 選ばなかった方はレベル20で解放される。レベル35でも同じ仕組み
// （選ばなかった方はレベル45で解放）。
// 分岐報酬は選択式の追加報酬で、クレームは消費しない（本家のページ報酬が
// レベル到達で受け取れるのと同じ扱い）。選択は1回だけ（選び直し不可）。
// 選択UIは画面側のため申し送り（FortniteBattlePass.tsx）。
/** パス分岐選択の定義。 */
export interface BattlePassBranchChoiceDef {
  /** 分岐 id（"branch-1" / "branch-2"）。 */
  id: string;
  /** 選択が解放されるレベル。 */
  unlockLevel: number;
  /** 選ばなかった方が解放されるレベル。 */
  deferredLevel: number;
  /** 選択肢のスキン id（2人）。 */
  options: { skinId: string }[];
}

export const BP_BRANCH_CHOICES: BattlePassBranchChoiceDef[] = [
  {
    id: "branch-1",
    unlockLevel: 10,
    deferredLevel: 20,
    options: [{ skinId: "kawaii-leader" }, { skinId: "buccaneer-jones" }],
  },
  {
    id: "branch-2",
    unlockLevel: 35,
    deferredLevel: 45,
    options: [{ skinId: "charlotte-sensei" }, { skinId: "ace" }],
  },
];

/** 分岐の定義。無い分岐は undefined。 */
export function getBranchChoiceDef(
  branchId: string,
): BattlePassBranchChoiceDef | undefined {
  return BP_BRANCH_CHOICES.find((b) => b.id === branchId);
}

/** 分岐の選択状態。無い分岐は null。 */
export function getBranchChoiceState(branchId: string): {
  branchId: string;
  status: "locked" | "choose" | "chosen";
  chosenSkinId: string | null;
  unlockLevel: number;
  deferredLevel: number;
  options: string[];
} | null {
  const def = getBranchChoiceDef(branchId);
  if (!def) return null;
  const save = loadSave();
  const level = levelOf(save.xp);
  const chosen = save.branchChoices?.[branchId] ?? null;
  return {
    branchId,
    status:
      chosen !== null ? "chosen" : level >= def.unlockLevel ? "choose" : "locked",
    chosenSkinId: chosen,
    unlockLevel: def.unlockLevel,
    deferredLevel: def.deferredLevel,
    options: def.options.map((o) => o.skinId),
  };
}

/**
 * 分岐の選択をする。解放レベル到達済み・未選択・選択肢に含まれる場合のみ
 * true。選択は1回だけ（選び直し不可）。選択自体はクレームを消費しない。
 */
export function chooseBranchReward(branchId: string, skinId: string): boolean {
  const def = getBranchChoiceDef(branchId);
  if (!def) return false;
  if (!def.options.some((o) => o.skinId === skinId)) return false;
  const save = loadSave();
  if (save.branchChoices?.[branchId]) return false;
  if (levelOf(save.xp) < def.unlockLevel) return false;
  save.branchChoices = { ...(save.branchChoices ?? {}), [branchId]: skinId };
  saveSave(save);
  return true;
}

/**
 * 分岐報酬が今受け取れるか。選んだ方は解放レベル到達で、選ばなかった方は
 * 延期レベル到達で受け取れる。未選択の場合は受け取れない（先に選ぶこと）。
 * 受取済みは false。クレームは消費しないため残高は問わない。
 */
export function isBranchRewardClaimable(
  branchId: string,
  skinId: string,
): boolean {
  const def = getBranchChoiceDef(branchId);
  if (!def) return false;
  if (!def.options.some((o) => o.skinId === skinId)) return false;
  const save = loadSave();
  const key = `${branchId}:${skinId}`;
  if ((save.claimedBranch ?? []).includes(key)) return false;
  const chosen = save.branchChoices?.[branchId] ?? null;
  if (chosen === null) return false;
  const level = levelOf(save.xp);
  if (chosen === skinId) return level >= def.unlockLevel;
  return level >= def.deferredLevel;
}

/** 分岐報酬を受け取れない理由（受け取れる場合は null）。 */
export function getBranchClaimBlockReason(
  branchId: string,
  skinId: string,
): string | null {
  const def = getBranchChoiceDef(branchId);
  if (!def) return "対象外の分岐です";
  if (!def.options.some((o) => o.skinId === skinId)) return "対象外のスキンです";
  const save = loadSave();
  const key = `${branchId}:${skinId}`;
  if ((save.claimedBranch ?? []).includes(key)) return "受取済み";
  const chosen = save.branchChoices?.[branchId] ?? null;
  if (chosen === null) return "先に分岐を選択してください";
  const level = levelOf(save.xp);
  if (chosen === skinId) {
    return level >= def.unlockLevel
      ? null
      : `レベル${def.unlockLevel}に到達していません`;
  }
  return level >= def.deferredLevel
    ? null
    : `レベル${def.deferredLevel}に到達すると受け取れます`;
}

/**
 * 分岐報酬を受け取る。受け取れる場合のみ true。スキンを解放し、
 * 受取済みキー `${branchId}:${skinId}` を記録する。クレームは消費しない。
 */
export function claimBranchReward(branchId: string, skinId: string): boolean {
  if (!isBranchRewardClaimable(branchId, skinId)) return false;
  const save = loadSave();
  unlockSkin(skinId);
  save.claimedBranch = [...(save.claimedBranch ?? []), `${branchId}:${skinId}`];
  saveSave(save);
  return true;
}

// ---- BP-7（2026-11-28 21巡・26巡で正式な中身に差し替え）：キャプテンXトラック ----
// 本家 Treasure Hunters パスのウィークリークエスト達成数トラック。
// ウィークリークエストの通算達成数が 4・8・12・14・18・20・24件に
// 達するたびに段階報酬が受け取れる。最終報酬（24件）はキャプテンXの
// アウトフィット。パスを後から買っても既達成分がさかのぼって解放される
// （達成数はクエスト側の受取記録から数えるため、後からでも全段階が
// 受け取れる）。達成数の取得は fortniteQuests.ts の
// getWeeklyCompletedCount（画面側はそちらと組み合わせて呼ぶこと）。
// 段階報酬の正式な中身（26巡で確認。出典：games.gg・Dexerto・Beebom・
// showgamer・GameRant。18・20件は Beebom のみで確度：中）：
//   4件＝ローディング画面「The Treasure Hunt Begins」
//   8件＝バナーアイコン
//   12件＝スプレー「He Who Sees All Treasure」
//   14件＝バックブリング「Rogue Wave and Tidecutter」
//   18件＝ツルハシ「High Tide」
//   20件＝コントレイル「Captain X's」
//   24件＝キャプテンX（アウトフィット）
// ローディング画面・バナーアイコン・バックブリングは xcord に種別がない
// ため、同等の既存種別に置き換えてある（4件→スプレー、8件→エモーティコン、
// 14件→グライダー。名称は本家のまま）。置き換えである旨は各コスメの
// カタログコメントにも明記してある。21巡の仮置き（XP／Vコイン）は廃止。
// 注意：キャプテンXは本家ではパス所持が条件だが、BP-5（パス購入）が
// 親判断待ちのため、xcord では現状トラック自体が無料扱いになる。
// BP-49（2026-12-08 C班）：週8件化によりシーズン通算の最大は
// 5週×7件＋連鎖3件＝38件（固定シーズン換算。週6件時代は28件）になり、
// 24件到達は従来より余裕がある。マイルストーン自体は変更なし。
/** キャプテンXトラックのマイルストーン（ウィークリー達成件数）。 */
export const CAPTAIN_X_MILESTONES: readonly number[] = [4, 8, 12, 14, 18, 20, 24];

/** キャプテンXトラックの段階報酬。 */
export interface CaptainXReward {
  milestone: number;
  type:
    | "xp"
    | "vcoins"
    | "skin"
    | "spray"
    | "pickaxe"
    | "contrail"
    | "emoticon"
    | "glider";
  amount?: number;
  skinId?: string;
  /** spray / pickaxe / contrail / emoticon / glider のコスメ id。 */
  cosmeticId?: string;
  label: string;
}

/** キャプテンXトラックの報酬表（7段階）。最終報酬はキャプテンXのスキン。 */
export function getCaptainXRewards(): CaptainXReward[] {
  return [
    // 4件：本家はローディング画面「The Treasure Hunt Begins」。
    // xcord に種別がないためスプレー「トレジャーハント開始」に置き換え。
    {
      milestone: 4,
      type: "spray",
      cosmeticId: "spray-treasure-begins",
      label: "スプレー「トレジャーハント開始」",
    },
    // 8件：本家はバナーアイコン。xcord に種別がないため
    // エモーティコン「トレジャーハント」に置き換え。
    {
      milestone: 8,
      type: "emoticon",
      cosmeticId: "emoticon-treasure-hunt",
      label: "エモーティコン「トレジャーハント」",
    },
    // 12件：本家通りスプレー「He Who Sees All Treasure」。
    {
      milestone: 12,
      type: "spray",
      cosmeticId: "spray-all-treasure",
      label: "スプレー「He Who Sees All Treasure」",
    },
    // 14件：本家はバックブリング「Rogue Wave and Tidecutter」。
    // xcord に種別がないためグライダーに置き換え（名称は本家のまま）。
    {
      milestone: 14,
      type: "glider",
      cosmeticId: "glider-rogue-wave",
      label: "グライダー「Rogue Wave and Tidecutter」",
    },
    // 18件：本家通りツルハシ「High Tide」（Beebom のみ。確度：中）。
    {
      milestone: 18,
      type: "pickaxe",
      cosmeticId: "pickaxe-high-tide",
      label: "ツルハシ「High Tide」",
    },
    // 20件：本家通りコントレイル「Captain X's」（Beebom のみ。確度：中）。
    {
      milestone: 20,
      type: "contrail",
      cosmeticId: "contrail-captain-x",
      label: "コントレイル「Captain X's」",
    },
    { milestone: 24, type: "skin", skinId: "captain-x", label: "キャプテンX" },
  ];
}

/** キャプテンXトラックの進捗（達成件数・受取済み・受取可・次の段階）。 */
export function getCaptainXProgress(weeklyCompleted: number): {
  completed: number;
  claimed: number[];
  claimable: number[];
  nextMilestone: number | null;
} {
  const save = loadSave();
  const claimed = [...(save.claimedCaptainX ?? [])];
  const claimable = CAPTAIN_X_MILESTONES.filter(
    (m) => weeklyCompleted >= m && !claimed.includes(m),
  );
  const next = CAPTAIN_X_MILESTONES.find((m) => weeklyCompleted < m) ?? null;
  return { completed: weeklyCompleted, claimed, claimable, nextMilestone: next };
}

/** キャプテンXの段階報酬が今受け取れるか。 */
export function isCaptainXRewardClaimable(
  milestone: number,
  weeklyCompleted: number,
): boolean {
  if (!CAPTAIN_X_MILESTONES.includes(milestone)) return false;
  if (weeklyCompleted < milestone) return false;
  const save = loadSave();
  return !(save.claimedCaptainX ?? []).includes(milestone);
}

/**
 * キャプテンXの段階報酬を受け取る。受け取れる場合のみ true。
 * XP はバトルパス XP に直接加算する（addBattlePassXP は呼ばないため
 * 自動受け取りは走らない）。Vコインは addVCoins、スキン・スプレー・
 * ツルハシ・コントレイル・エモーティコン・グライダーは各 unlock 関数で解放する。
 */
export function claimCaptainXReward(
  milestone: number,
  weeklyCompleted: number,
): boolean {
  if (!isCaptainXRewardClaimable(milestone, weeklyCompleted)) return false;
  const reward = getCaptainXRewards().find((r) => r.milestone === milestone);
  if (!reward) return false;
  const save = loadSave();
  if (reward.type === "xp" && reward.amount) {
    save.xp += reward.amount;
  } else if (reward.type === "vcoins" && reward.amount) {
    addVCoins(reward.amount);
  } else if (reward.type === "skin" && reward.skinId) {
    unlockSkin(reward.skinId);
  } else if (reward.type === "spray" && reward.cosmeticId) {
    unlockSpray(reward.cosmeticId);
  } else if (reward.type === "pickaxe" && reward.cosmeticId) {
    unlockPickaxe(reward.cosmeticId);
  } else if (reward.type === "contrail" && reward.cosmeticId) {
    unlockContrail(reward.cosmeticId);
  } else if (reward.type === "emoticon" && reward.cosmeticId) {
    unlockEmoticon(reward.cosmeticId);
  } else if (reward.type === "glider" && reward.cosmeticId) {
    unlockGlider(reward.cosmeticId);
  } else {
    return false;
  }
  save.claimedCaptainX = [...(save.claimedCaptainX ?? []), milestone];
  saveSave(save);
  return true;
}

// ---- BP-10（2026-11-28 21巡）：Claim All ----
// 受け取り可能な報酬を順に claim する一括受け取り。
// 仕様：メイン報酬（ティア1→20の順）→ボーナス報酬の順に、クレームが
// 足りる限り受け取る。受け取れない報酬は飛ばして次へ進む（クレームが
// 尽きたら止まる）。自動受け取り（19巡 新-2）はこの関数と同じ処理を
// 使う。ボタンUIは画面側のため申し送り（FortniteBattlePass.tsx）。
/**
 * 受け取れる報酬をすべて受け取る。受け取ったティア・ボーナス報酬の id を返す。
 */
export function claimAllRewards(): {
  tiers: number[];
  bonus: string[];
} {
  const claimedTiers: number[] = [];
  const claimedBonus: string[] = [];
  // メイン報酬：ティア順に受け取れるだけ受け取る。クレームが尽きたら止まる。
  for (let tier = 1; tier <= BP_TIERS; tier++) {
    if (!isTierClaimable(tier)) continue;
    if (!claimTierReward(tier)) break;
    claimedTiers.push(tier);
  }
  // ボーナス報酬：ボーナスページ解放済みなら受け取れるだけ受け取る。
  for (const reward of getBonusRewards()) {
    if (!isBonusRewardClaimable(reward.id)) continue;
    if (!claimBonusReward(reward.id)) break;
    claimedBonus.push(reward.id);
  }
  return { tiers: claimedTiers, bonus: claimedBonus };
}

/**
 * 指定ページの受け取れる報酬をすべて受け取る。受け取ったティアを返す。
 * ページ番号が無い場合は空を返す。
 */
export function claimPageRewards(page: number): { tiers: number[] } {
  const def = BP_PAGES.find((p) => p.page === page);
  if (!def) return { tiers: [] };
  const claimedTiers: number[] = [];
  for (let tier = def.firstTier; tier <= def.lastTier; tier++) {
    if (!isTierClaimable(tier)) continue;
    if (!claimTierReward(tier)) break;
    claimedTiers.push(tier);
  }
  return { tiers: claimedTiers };
}

// ---- 1902 B-2：パス報酬の直接購入 ----
// 本家 Chapter 6 では、ティア到達を待たずに欲しい報酬だけ直接購入できる
// （Epic 公式ブログ "Progress Your Fortnite Passes at the Same Time"）。
// 価格ルールは仮定値：本家のティア購入は 1レベル＝150 V-Bucks
// （Fortnite Wiki「Battle Pass」／digitaltrends Ch6 S2 ガイド）。
// メイン報酬1個＝1レベル分＝150 Vコイン、ボーナス報酬1個＝2レベル分＝
// 300 Vコインとする。直接購入はクレームを消費せず、ページ解放条件も
// 問わない（購入済み報酬は claimedTiers／claimedBonus に入るため、
// ページ解放の「○個受け取る」カウントには自動で加算される）。
// 本家にも直接購入の回数上限があるが上限値は未確認のため、xcord では
// 上限を設けていない（フォローアップで出典確認すること）。

/** 直接購入 1レベルあたりの Vコイン（本家：ティア購入 150 V-Bucks／レベル）。 */
export const DIRECT_PURCHASE_VCOINS_PER_LEVEL = 150;

/** メイン報酬1個の直接購入価格（Vコイン）。対象外ティアは 0。 */
export function getDirectPurchasePrice(tier: number): number {
  if (!Number.isInteger(tier) || tier < 1 || tier > BP_TIERS) return 0;
  return DIRECT_PURCHASE_VCOINS_PER_LEVEL;
}

/** ボーナス報酬1個の直接購入価格（Vコイン。2レベル分＝300）。 */
export function getBonusDirectPurchasePrice(): number {
  return DIRECT_PURCHASE_VCOINS_PER_LEVEL * CLAIM_COST_BONUS;
}

/** メイン報酬が直接購入できない理由（購入できる場合は null）。 */
export function getDirectPurchaseBlockReason(tier: number): string | null {
  if (!Number.isInteger(tier) || tier < 1 || tier > BP_TIERS) {
    return "対象外のティアです";
  }
  const p = getBattlePassProgress();
  if (p.claimedTiers.includes(tier)) return "受取済み";
  const price = getDirectPurchasePrice(tier);
  if (getVCoinBalance() < price) {
    return `Vコインが足りません（${price} Vコイン必要・残り${getVCoinBalance()} Vコイン）`;
  }
  return null;
}

/** ボーナス報酬が直接購入できない理由（購入できる場合は null）。 */
export function getBonusDirectPurchaseBlockReason(id: string): string | null {
  const reward = getBonusRewards().find((r) => r.id === id);
  if (!reward) return "対象外のボーナス報酬です";
  const p = getBattlePassProgress();
  if (!isBonusPageUnlocked(p)) {
    return "ボーナス報酬：メイン報酬をすべて受け取ると解放されます";
  }
  if (p.claimedBonus.includes(id)) return "受取済み";
  const price = getBonusDirectPurchasePrice();
  if (getVCoinBalance() < price) {
    return `Vコインが足りません（${price} Vコイン必要・残り${getVCoinBalance()} Vコイン）`;
  }
  return null;
}

/** メイン報酬が今直接購入できるか（ティア到達・ページ解放は問わない）。 */
export function isTierDirectPurchaseAvailable(tier: number): boolean {
  return getDirectPurchaseBlockReason(tier) === null;
}

/** ボーナス報酬が今直接購入できるか。 */
export function isBonusDirectPurchaseAvailable(id: string): boolean {
  return getBonusDirectPurchaseBlockReason(id) === null;
}

/**
 * メイン報酬を Vコインで直接購入する。ティア到達・ページ解放を問わず、
 * 未受取で残高が足りれば購入できる。クレームは消費しない。
 * 付与に失敗した場合は Vコインを返金する。
 */
export function buyTierRewardDirectly(tier: number): {
  ok: boolean;
  reason?: string;
} {
  const block = getDirectPurchaseBlockReason(tier);
  if (block) return { ok: false, reason: block };
  const price = getDirectPurchasePrice(tier);
  if (!spendVCoins(price)) {
    return { ok: false, reason: "Vコインが足りません" };
  }
  const save = loadSave();
  const reward = getBattlePassRewards().find((r) => r.tier === tier);
  if (!reward || !grantRewardItem(reward)) {
    addVCoins(price);
    return { ok: false, reason: "報酬の付与に失敗しました" };
  }
  save.claimedTiers.push(tier);
  saveSave(save);
  return { ok: true };
}

/**
 * ボーナス報酬を Vコインで直接購入する（300 Vコイン）。
 * ボーナスページ解放（メイン20個受取済み）は必要だが、クレームは不要。
 * 付与に失敗した場合は Vコインを返金する。
 */
export function buyBonusRewardDirectly(id: string): {
  ok: boolean;
  reason?: string;
} {
  const block = getBonusDirectPurchaseBlockReason(id);
  if (block) return { ok: false, reason: block };
  const price = getBonusDirectPurchasePrice();
  if (!spendVCoins(price)) {
    return { ok: false, reason: "Vコインが足りません" };
  }
  const save = loadSave();
  const reward = getBonusRewards().find((r) => r.id === id);
  if (!reward || !grantRewardItem(reward)) {
    addVCoins(price);
    return { ok: false, reason: "報酬の付与に失敗しました" };
  }
  save.claimedBonus = [...(save.claimedBonus ?? []), id];
  saveSave(save);
  return { ok: true };
}
