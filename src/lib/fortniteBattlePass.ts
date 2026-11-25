// フォートナイトのバトルパス（シーズン1・全20ティア）。
// D班（バトルパス／クエスト／試合報酬）が管理する。
// スキン報酬は B班の SKINS（fortniteCosmetics.ts）の id を使い、
// Vコインは C班の fortniteCurrency.ts 経由で付与する。
// emote 報酬は作っていない（skin と vcoins のみ）。
// ただし報酬型には emote / glider / pickaxe を追加済みで、claimTierReward も
// それらを付与できる。将来のシーズンでティア報酬に加えるときは
// 下の SKIN_TIERS と同じ形のマップ（例：EMOTE_TIERS）を足し、
// getBattlePassRewards の分岐に1行追加するだけでよい。
// 保存先: localStorage "xcord:fortnite:battlepass"（{ xp, claimedTiers }）。
// SSR 安全（localStorage が無い環境では読み書きを何もしない）。

import { getSkinById, unlockGlider, unlockPickaxe, unlockSkin } from "./fortniteCosmetics";
import { addVCoins } from "./fortniteCurrency";
import { unlockEmote } from "./fortniteEmotes";

/** バトルパスのティア総数。 */
export const BP_TIERS = 20;
/** 1ティア進むのに必要な XP。 */
export const XP_PER_TIER = 100;
/** シーズン名。 */
export const BP_SEASON_NAME = "シーズン1";
/** 1ページあたりのティア数（2302 #1：20ティアを4ページに分ける）。 */
export const BP_TIERS_PER_PAGE = 5;

const BP_KEY = "xcord:fortnite:battlepass";

/** バトルパス報酬の種類。シーズン1のティア表は skin / vcoins のみを使うが、将来のシーズンで emote / glider / pickaxe 報酬を置ける形にしてある。 */
export type BattlePassRewardType = "skin" | "vcoins" | "emote" | "glider" | "pickaxe";

export interface BattlePassReward {
  tier: number;
  type: BattlePassRewardType;
  skinId?: string;
  emoteId?: string;
  gliderId?: string;
  pickaxeId?: string;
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
  { page: 2, firstTier: 6, lastTier: 10, unlockClaimed: 3, unlockTier: 6, specialTier: 10 },
  { page: 3, firstTier: 11, lastTier: 15, unlockClaimed: 8, unlockTier: 11, specialTier: 15 },
  { page: 4, firstTier: 16, lastTier: 20, unlockClaimed: 13, unlockTier: 16, specialTier: 20 },
];

/** ティアが属するページ定義。範囲外は null。 */
export function getPageDefOfTier(tier: number): BattlePassPageDef | null {
  return BP_PAGES.find((p) => tier >= p.firstTier && tier <= p.lastTier) ?? null;
}

/** ページの解放条件の表示文（UI用）。ページ1は空文字。 */
export function getPageUnlockLabel(pageDef: BattlePassPageDef): string {
  if (pageDef.page <= 1) return "";
  return `報酬を${pageDef.unlockClaimed}個受け取るか、ティア${pageDef.unlockTier}に到達で解放`;
}

/** スキン報酬のあるティア（B班カタログの id を使う）。 */
const SKIN_TIERS: Record<number, string> = {
  5: "ranger",
  10: "striker",
  15: "snow",
  20: "legend",
};

/** Vコイン報酬のあるティアの額（50〜200）。 */
const VCOIN_TIERS: Record<number, number> = {
  1: 50,
  2: 50,
  3: 100,
  4: 50,
  6: 100,
  7: 50,
  8: 100,
  9: 150,
  11: 100,
  12: 150,
  13: 100,
  14: 150,
  16: 150,
  17: 100,
  18: 150,
  19: 200,
};

/** 20ティア分の報酬表。ティア順に並ぶ（page / isSpecial 付き）。 */
export function getBattlePassRewards(): BattlePassReward[] {
  const rewards: BattlePassReward[] = [];
  for (let tier = 1; tier <= BP_TIERS; tier++) {
    const pageDef = getPageDefOfTier(tier);
    const skinId = SKIN_TIERS[tier];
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
 * 指定ティアの報酬が今受け取れるか（2302 #1）。
 * 到達済み＋未受取＋所属ページが解放済み＋特別報酬ならページ内の
 * 他の報酬をすべて受取済み、の全てを満たす場合のみ true。
 */
export function isTierClaimable(
  tier: number,
  progress?: { tier: number; claimedTiers: number[] },
): boolean {
  if (!Number.isInteger(tier) || tier < 1 || tier > BP_TIERS) return false;
  const p = progress ?? getBattlePassProgress();
  if (p.tier < tier) return false;
  if (p.claimedTiers.includes(tier)) return false;
  const def = getPageDefOfTier(tier);
  if (!def) return false;
  if (!isPageUnlocked(def.page, p)) return false;
  if (tier === def.specialTier) {
    // 特別報酬：ページ内の他の報酬をすべて受け取っていること。
    for (let t = def.firstTier; t <= def.lastTier; t++) {
      if (t === tier) continue;
      if (!p.claimedTiers.includes(t)) return false;
    }
  }
  return true;
}

/**
 * ティアが受け取れない理由（UIの表示用。受け取れる場合は null）。
 * 順に：未到達／受取済み／ページ未解放／特別報酬の条件未達。
 */
export function getTierClaimBlockReason(
  tier: number,
  progress?: { tier: number; claimedTiers: number[] },
): string | null {
  if (!Number.isInteger(tier) || tier < 1 || tier > BP_TIERS) return "対象外のティアです";
  const p = progress ?? getBattlePassProgress();
  if (p.tier < tier) return "未到達";
  if (p.claimedTiers.includes(tier)) return "受取済み";
  const def = getPageDefOfTier(tier);
  if (!def) return "対象外のティアです";
  if (!isPageUnlocked(def.page, p)) {
    return `ページ${def.page}はまだ解放されていません（${getPageUnlockLabel(def)}）`;
  }
  if (tier === def.specialTier) {
    return "特別報酬：このページの他の報酬をすべて受け取ると解放されます";
  }
  return null;
}

interface BattlePassSave {
  xp: number;
  claimedTiers: number[];
}

function loadSave(): BattlePassSave {
  const fallback: BattlePassSave = { xp: 0, claimedTiers: [] };
  if (typeof localStorage === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(BP_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<BattlePassSave>;
    const xp =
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
    return { xp, claimedTiers };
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

function tierOf(xp: number): number {
  return Math.min(Math.floor(xp / XP_PER_TIER) + 1, BP_TIERS);
}

/** 現在のバトルパス進捗。tier は floor(xp / XP_PER_TIER) + 1（上限 BP_TIERS）。 */
export function getBattlePassProgress(): {
  xp: number;
  tier: number;
  claimedTiers: number[];
} {
  const save = loadSave();
  return {
    xp: save.xp,
    tier: tierOf(save.xp),
    claimedTiers: [...save.claimedTiers],
  };
}

/**
 * バトルパス XP を加算する。
 * 到達した未受取ティアの報酬を newRewards として返す（受取自体は
 * claimTierReward で行うため、ここでは付与しない）。
 */
export function addBattlePassXP(amount: number): {
  tier: number;
  leveledUp: boolean;
  newRewards: BattlePassReward[];
} {
  const save = loadSave();
  const oldTier = tierOf(save.xp);
  if (!Number.isFinite(amount) || amount <= 0) {
    return { tier: oldTier, leveledUp: false, newRewards: [] };
  }
  save.xp += Math.floor(amount);
  saveSave(save);
  const newTier = tierOf(save.xp);
  const newRewards = getBattlePassRewards().filter(
    (r) =>
      r.tier > oldTier &&
      r.tier <= newTier &&
      !save.claimedTiers.includes(r.tier),
  );
  return { tier: newTier, leveledUp: newTier > oldTier, newRewards };
}

/**
 * 指定ティアの報酬を受け取る。到達済み・未受取・所属ページ解放済み・
 * 特別報酬の条件を満たすティアのみ true（2302 #1）。
 * skin 報酬なら unlockSkin、vcoins 報酬なら addVCoins、
 * emote / glider / pickaxe 報酬なら対応する unlock を呼ぶ。
 */
export function claimTierReward(tier: number): boolean {
  if (!Number.isInteger(tier) || tier < 1 || tier > BP_TIERS) return false;
  if (!isTierClaimable(tier)) return false;
  const save = loadSave();
  const reward = getBattlePassRewards().find((r) => r.tier === tier);
  if (!reward) return false;
  if (reward.type === "skin" && reward.skinId) {
    unlockSkin(reward.skinId);
  } else if (reward.type === "vcoins" && reward.amount) {
    addVCoins(reward.amount);
  } else if (reward.type === "emote" && reward.emoteId) {
    unlockEmote(reward.emoteId);
  } else if (reward.type === "glider" && reward.gliderId) {
    unlockGlider(reward.gliderId);
  } else if (reward.type === "pickaxe" && reward.pickaxeId) {
    unlockPickaxe(reward.pickaxeId);
  } else {
    return false;
  }
  save.claimedTiers.push(tier);
  saveSave(save);
  return true;
}
