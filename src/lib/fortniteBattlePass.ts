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
//   （{ xp, claimedTiers, xpVersion, starsSpent, claimedBonus }）。
// SSR 安全（localStorage が無い環境では読み書きを何もしない）。
//
// 0902 #6 バトルスター（2026-11-26 Team B）：本家はレベルアップで
// バトルスターをもらい、解放済みページ内の報酬を好きな順番で受け取る
// （Epic公式 Chapter 2 Season 7 Battle Pass／Treasure Hunters）。
// xcord は 1レベル＝1スター。スター総獲得数＝現在のレベル
// （レベル1到達時点で1スター所持）。メイン報酬1個＝1スター。
// 残高は「総獲得数 − 消費数」で導出し、保存するのは消費数だけなので
// 既存プレイヤーも到達レベル分のスターを遡って持っている扱いになる。
// 0902 #7 ボーナス報酬：メイン20個をすべて受け取るとボーナスページが
// 開く。ボーナス報酬1個＝2スター（prospective-gg）。
// 0902 #8 XPスケール：1ティア＝80,000 XP（本家 1レベル＝80,000 XP）。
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
  unlockGlider,
  unlockPickaxe,
  unlockSkin,
  unlockSpray,
} from "./fortniteCosmetics";
import { addVCoins } from "./fortniteCurrency";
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
/** 保存データのスキーマ版。2＝80,000 XP スケール＋スター制。 */
export const BP_SAVE_VERSION = 2;
/** メイン報酬1個あたりのバトルスター（0902 #6：本家現行の目安）。 */
export const MAIN_REWARD_STAR_COST = 1;
/** ボーナス報酬1個あたりのバトルスター（0902 #7：2スター）。 */
export const BONUS_REWARD_STAR_COST = 2;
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

/** ボーナス報酬（0902 #7）。メイン20個をすべて受け取ると開く。 */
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
  /** 受け取りに必要なバトルスター（2）。 */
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
  ];
  return defs.map((d) => {
    const reward: BattlePassBonusReward = {
      id: d.id,
      type: d.type,
      label: bonusLabel(d.type, d.itemId),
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
 * ボーナスページが開いているか（0902 #7：メイン報酬20個をすべて
 * 受け取っていること。progress を渡さない場合は現在の保存データ）。
 */
export function isBonusPageUnlocked(progress?: {
  claimedTiers: number[];
}): boolean {
  const claimed =
    progress?.claimedTiers ?? getBattlePassProgress().claimedTiers;
  return getBattlePassRewards().every((r) => claimed.includes(r.tier));
}

/** ボーナス報酬が今受け取れるか（ページ解放＋未受取＋スター2個以上）。 */
export function isBonusRewardClaimable(
  id: string,
  progress?: {
    claimedTiers: number[];
    claimedBonus: string[];
    battleStars: number;
  },
): boolean {
  const reward = getBonusRewards().find((r) => r.id === id);
  if (!reward) return false;
  const p = progress ?? getBattlePassProgress();
  if (!isBonusPageUnlocked(p)) return false;
  if (p.claimedBonus.includes(id)) return false;
  return p.battleStars >= reward.starCost;
}

/** ボーナス報酬が受け取れない理由（受け取れる場合は null）。 */
export function getBonusClaimBlockReason(
  id: string,
  progress?: {
    claimedTiers: number[];
    claimedBonus: string[];
    battleStars: number;
  },
): string | null {
  const reward = getBonusRewards().find((r) => r.id === id);
  if (!reward) return "対象外のボーナス報酬です";
  const p = progress ?? getBattlePassProgress();
  if (!isBonusPageUnlocked(p)) {
    return "ボーナス報酬：メイン報酬をすべて受け取ると解放されます";
  }
  if (p.claimedBonus.includes(id)) return "受取済み";
  if (p.battleStars < reward.starCost) {
    return `バトルスターが足りません（${reward.starCost}スター必要・残り${p.battleStars}スター）`;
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
 * 指定ティアの報酬が今受け取れるか（0902 #6）。
 * 到達済み＋未受取＋所属ページが解放済み＋バトルスター1個以上、の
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
  },
): boolean {
  if (!Number.isInteger(tier) || tier < 1 || tier > BP_TIERS) return false;
  const p =
    progress && typeof progress.battleStars === "number"
      ? progress
      : getBattlePassProgress();
  if (p.tier < tier) return false;
  if (p.claimedTiers.includes(tier)) return false;
  const def = getPageDefOfTier(tier);
  if (!def) return false;
  if (!isPageUnlocked(def.page, p)) return false;
  return p.battleStars >= MAIN_REWARD_STAR_COST;
}

/**
 * ティアが受け取れない理由（UIの表示用。受け取れる場合は null）。
 * 順に：未到達／受取済み／ページ未解放／スター不足。
 */
export function getTierClaimBlockReason(
  tier: number,
  progress?: {
    tier: number;
    claimedTiers: number[];
    battleStars?: number;
  },
): string | null {
  if (!Number.isInteger(tier) || tier < 1 || tier > BP_TIERS) return "対象外のティアです";
  const p =
    progress && typeof progress.battleStars === "number"
      ? progress
      : getBattlePassProgress();
  if (p.tier < tier) return "未到達";
  if (p.claimedTiers.includes(tier)) return "受取済み";
  const def = getPageDefOfTier(tier);
  if (!def) return "対象外のティアです";
  if (!isPageUnlocked(def.page, p)) {
    return `ページ${def.page}はまだ解放されていません（${getPageUnlockLabel(def)}）`;
  }
  if (p.battleStars < MAIN_REWARD_STAR_COST) {
    return `バトルスターが足りません（${MAIN_REWARD_STAR_COST}スター必要・残り${p.battleStars}スター）`;
  }
  return null;
}

interface BattlePassSave {
  xp: number;
  claimedTiers: number[];
  /** 保存スキーマ版（未設定＝旧 100 XP スケール）。 */
  xpVersion?: number;
  /** 消費したバトルスターの累計。残高＝レベル − starsSpent。 */
  starsSpent?: number;
  /** 受け取り済みボーナス報酬の id。 */
  claimedBonus?: string[];
}

function loadSave(): BattlePassSave {
  const fallback: BattlePassSave = {
    xp: 0,
    claimedTiers: [],
    xpVersion: BP_SAVE_VERSION,
    starsSpent: 0,
    claimedBonus: [],
  };
  if (typeof localStorage === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(BP_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<BattlePassSave>;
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
    const save: BattlePassSave = {
      xp: rawXp,
      claimedTiers,
      xpVersion:
        typeof parsed.xpVersion === "number" &&
        Number.isInteger(parsed.xpVersion)
          ? parsed.xpVersion
          : undefined,
      starsSpent:
        typeof parsed.starsSpent === "number" &&
        Number.isFinite(parsed.starsSpent)
          ? Math.max(0, Math.floor(parsed.starsSpent))
          : undefined,
      claimedBonus,
    };
    // 0902 #8 移行：旧スケール（1ティア＝100 XP）の保存は ×800 する。
    // 比例換算のため移行前後のティア（floor(xp/単価)+1）は完全に一致し、
    // ティア内の進捗率もそのまま維持される。
    if (save.xpVersion !== BP_SAVE_VERSION) {
      save.xp = rawXp * (XP_PER_TIER / XP_PER_TIER_LEGACY);
      // スター制導入前に受け取っていた報酬は、スターで支払ったものと
      // みなして消費数に計上する（二重取りを防ぐ）。
      save.starsSpent =
        claimedTiers.length * MAIN_REWARD_STAR_COST +
        claimedBonus.length * BONUS_REWARD_STAR_COST;
      save.xpVersion = BP_SAVE_VERSION;
      saveSave(save);
    }
    if (typeof save.starsSpent !== "number") save.starsSpent = 0;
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
 * ティア20到達後も XP を稼ぐとレベルだけ上がり続け、スターが増える
 * （0902 #7：ティア20以降の使い道）。
 */
function levelOf(xp: number): number {
  return Math.floor(xp / XP_PER_TIER) + 1;
}

function tierOf(xp: number): number {
  return Math.min(levelOf(xp), BP_TIERS);
}

/** 現在のバトルパス進捗。tier は level の上限 20 版。battleStars は残高。 */
export function getBattlePassProgress(): {
  xp: number;
  tier: number;
  level: number;
  battleStars: number;
  starsSpent: number;
  claimedTiers: number[];
  claimedBonus: string[];
} {
  const save = loadSave();
  const level = levelOf(save.xp);
  const starsSpent = save.starsSpent ?? 0;
  return {
    xp: save.xp,
    tier: tierOf(save.xp),
    level,
    // 総獲得スター＝レベル（レベル1で1スター）。残高＝獲得 − 消費。
    battleStars: Math.max(0, level - starsSpent),
    starsSpent,
    claimedTiers: [...save.claimedTiers],
    claimedBonus: [...(save.claimedBonus ?? [])],
  };
}

/**
 * バトルパス XP を加算する。
 * 到達した未受取ティアの報酬を newRewards として返す（受取自体は
 * claimTierReward で行うため、ここでは付与しない）。
 */
export function addBattlePassXP(amount: number): {
  tier: number;
  level: number;
  battleStars: number;
  leveledUp: boolean;
  newRewards: BattlePassReward[];
} {
  const save = loadSave();
  const oldTier = tierOf(save.xp);
  const oldLevel = levelOf(save.xp);
  if (!Number.isFinite(amount) || amount <= 0) {
    const p = getBattlePassProgress();
    return {
      tier: oldTier,
      level: oldLevel,
      battleStars: p.battleStars,
      leveledUp: false,
      newRewards: [],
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
  const after = getBattlePassProgress();
  return {
    tier: newTier,
    level: newLevel,
    battleStars: after.battleStars,
    leveledUp: newLevel > oldLevel,
    newRewards,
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
 * バトルスター1個以上（0902 #6）のティアのみ true。
 * 受け取り時にバトルスターを1個消費する。解放済みページ内では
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
  save.starsSpent = (save.starsSpent ?? 0) + MAIN_REWARD_STAR_COST;
  saveSave(save);
  return true;
}

/**
 * ボーナス報酬を受け取る（0902 #7）。ボーナスページ解放済み・未受取・
 * バトルスター2個以上の場合のみ true。受け取り時に2スター消費する。
 */
export function claimBonusReward(id: string): boolean {
  if (!isBonusRewardClaimable(id)) return false;
  const save = loadSave();
  const reward = getBonusRewards().find((r) => r.id === id);
  if (!reward) return false;
  if (!grantRewardItem(reward)) return false;
  save.claimedBonus = [...(save.claimedBonus ?? []), id];
  save.starsSpent = (save.starsSpent ?? 0) + BONUS_REWARD_STAR_COST;
  saveSave(save);
  return true;
}
