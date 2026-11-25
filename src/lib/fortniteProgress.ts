// フォートナイトの試合終了時の報酬集約。
// D班（バトルパス／クエスト／試合報酬）が管理する。
// applyMatchResult は試合終了時に 1回だけ呼ぶこと（FortniteGame.tsx の
// endToResult 内、resultSavedRef ガードの内側）。この関数内で
// addBattlePassXP・applyMatchToQuests・addVCoins を呼び、二重付与を防ぐ。
// 宝箱の報酬（XP +10・Vコイン +5/個）も stats.chestsOpened からここで
// まとめて付与する（2302 #8）。戻り値の breakdown は結果画面の XP 内訳用。
//
//
// 基本 20 ＋ キル数 × 10
// ＋ 順位ボーナス（1位 50／10位以内 25／25位以内 10）
// ＋ 生存ボーナス floor(min(survivalTime, 180) / 60) × 5
//
// 基本 10 ＋ キル数 × 2 ＋（勝利なら 40／10位以内なら 20）
// 勝利時は順位ボーナス・Vコインボーナスとも勝利側が優先される。

import {
addBattlePassXP,
getBattlePassProgress,
getBattlePassRewards,
type BattlePassReward,
} from "./fortniteBattlePass";
import { applyMatchToQuests, type QuestDef} from "./fortniteQuests";
import { addVCoins} from "./fortniteCurrency";
import { CHEST_VCOINS, CHEST_XP } from "./fortniteEngine";

export interface MatchStats {
won: boolean;
kills: number;
placement: number;
damageDealt: number;
survivalTime: number;
distanceTraveled: number;
/** 開封した宝箱の数（報酬計算用。未指定は 0）。 */
chestsOpened?: number;
}

/** XP の内訳（2302 #8：本家の MATCH RECAP は獲得 XP を発生源別に分けて表示する）。 */
export interface XpBreakdown {
/** 試合：基本 20 ＋ 順位ボーナス。 */
match: number;
/** 戦闘：キル数 × 10。 */
combat: number;
/** 生存：floor(min(生存時間, 180) / 60) × 5。 */
survival: number;
/** 宝箱：開封 1個あたり CHEST_XP。 */
chests: number;
/** クエスト：この試合で達成したクエストの報酬 XP 合計。 */
quests: number;
/** 合計（match + combat + survival + chests + quests）。 */
total: number;
}

export interface MatchRewards {
xp: number;
vcoins: number;
tierUps: number;
newRewards: BattlePassReward[];
completedQuests: QuestDef[];
/** XP の内訳（2302 #8）。 */
breakdown: XpBreakdown;
}

/** 順位ボーナス（1位 50／10位以内 25／25位以内 10／それ以外 0）。 */
export function calcPlacementBonus(placement: number): number {
if (placement <= 0) return 0;
if (placement === 1) return 50;
if (placement <= 10) return 25;
if (placement <= 25) return 10;
return 0;
}

/** 試合 XP（固定式）。 */
export function calcMatchXP(stats: MatchStats): number {
const bd = calcMatchXPBreakdown(stats);
return bd.total;
}

/** 試合 XP の内訳（2302 #8：基本・順位・キル・生存を分ける）。 */
export function calcMatchXPBreakdown(stats: MatchStats): {
  match: number;
  combat: number;
  survival: number;
  total: number;
} {
const kills = Math.max(0, Math.floor(stats.kills));
const survival = Math.max(0, stats.survivalTime);
const survivalBonus = Math.floor(Math.min(survival, 180) / 60) * 5;
const match = 20 + calcPlacementBonus(stats.placement);
const combat = kills * 10;
return { match, combat, survival: survivalBonus, total: match + combat + survivalBonus };
}

/** 試合 Vコイン（固定式）。 */
export function calcMatchVCoins(stats: MatchStats): number {
const kills = Math.max(0, Math.floor(stats.kills));
const bonus = stats.won? 40: stats.placement > 0 && stats.placement <= 10? 20: 0;
return 10 + kills * 2 + bonus;
}

/**
* 試合終了時の報酬をまとめて付与する。試合終了時に 1回だけ呼ぶこと。
* XP→バトルパス、クエスト進捗、Vコインをこの中で一度だけ加算する。
* 宝箱の報酬（XP +10・Vコイン +5/個）もここでまとめて付与する
* （stats.chestsOpened。従来は FortniteGame.tsx 側で別途加算していた
* が、二重計上を防ぐためここに集約した。2302 #8）。
* クエスト報酬の XP は applyMatchToQuests 内の自動付与で加算される
* ため、ここでは breakdown の quests 欄に計上するだけ。
*/
export function applyMatchResult(stats: MatchStats): MatchRewards {
const bd = calcMatchXPBreakdown(stats);
const chestsOpened = Math.max(0, Math.floor(stats.chestsOpened ?? 0));
const chestXp = chestsOpened * CHEST_XP;
const chestVcoins = chestsOpened * CHEST_VCOINS;
const vcoins = calcMatchVCoins(stats) + chestVcoins;
const beforeTier = getBattlePassProgress().tier;
const completedQuests = applyMatchToQuests({
kills: stats.kills,
damageDealt: stats.damageDealt,
placement: stats.placement,
survivalTime: stats.survivalTime,
distanceTraveled: stats.distanceTraveled,
});
const questXp = completedQuests.reduce((n, q) => n + q.xp, 0);
const xp = bd.total + chestXp + questXp;
// クエスト XP は applyMatchToQuests の中で既に付与済みのため、
// ここで加算するのは試合 XP＋宝箱 XP だけ。
const bp = addBattlePassXP(bd.total + chestXp);
addVCoins(vcoins);
// 新報酬は beforeTier→最終ティアの範囲で拾う（クエスト XP だけで
// ティアが上がった分も漏らさない。addBattlePassXP の戻り値は
// 今回の加算分しか見ないため使わない）。
const afterProgress = getBattlePassProgress();
const newRewards = getBattlePassRewards().filter(
  (r) =>
    r.tier > beforeTier &&
    r.tier <= afterProgress.tier &&
    !afterProgress.claimedTiers.includes(r.tier),
);
const breakdown: XpBreakdown = {
match: bd.match,
combat: bd.combat,
survival: bd.survival,
chests: chestXp,
quests: questXp,
total: xp,
};
return {
xp,
vcoins,
tierUps: Math.max(0, bp.tier - beforeTier),
newRewards,
completedQuests,
breakdown,
};
}
