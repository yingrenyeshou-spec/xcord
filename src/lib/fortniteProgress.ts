// フォートナイトの試合終了時の報酬集約。
// D班（バトルパス／クエスト／試合報酬）が管理する。
// applyMatchResult は試合終了時に 1回だけ呼ぶこと（FortniteGame.tsx の
// endToResult 内、resultSavedRef ガードの内側）。この関数内で
// addBattlePassXP・applyMatchToQuests・addVCoins を呼び、二重付与を防ぐ。
// 宝箱の報酬（XP 1,000・Vコイン +5/個）も stats.chestsOpened からここで
// まとめて付与する（2302 #8）。戻り値の breakdown は結果画面の XP 内訳用。
//
// 0902 #8 XPスケール（本家 1レベル＝80,000 XP に近づけた配分）。
// 基本 4,000 ＋ キル数 × 2,000
// ＋ 順位ボーナス（1位 12,000／10位以内 6,000／25位以内 3,000）
// ＋ 生存ボーナス floor(min(survivalTime, 180) / 60) × 1,000
// 1試合あたり約 4,000〜29,000 XP（＝約 1/20〜1/3 レベル）。
// ウィークリークエスト1件＝20,000 XP（＝1/4 レベル。本家値）。

import {
addBattlePassXP,
getBattlePassProgress,
getBattlePassRewards,
type BattlePassReward,
} from "./fortniteBattlePass";
import { applyMatchToQuests, type QuestDef} from "./fortniteQuests";
import { addVCoins} from "./fortniteCurrency";
import { CHEST_VCOINS, CHEST_XP } from "./fortniteEngine";
/** 裏技 F2（Team C）：隠し宝箱の Vコイン報酬額。 */
import { SECRET_CHEST_VCOINS } from "./fortniteSecrets";
/** ビクトリークラウンのボーナス XP（2102 #1。数値は仮置き。fortniteCrown.ts 参照）。 */
import { calcCrownBonusXP } from "./fortniteCrown";

export interface MatchStats {
won: boolean;
kills: number;
placement: number;
damageDealt: number;
survivalTime: number;
distanceTraveled: number;
/** 開封した宝箱の数（報酬計算用。未指定は 0）。 */
chestsOpened?: number;
/** 開封した隠し宝箱の数（裏技 F2。未指定は 0。1試合1個まで）。 */
secretChestsOpened?: number;
/**
 * パーティアシスト（1902 #3）：デュオ／スクワッドの味方ボットの
 * キル数・与ダメージの合計。クエスト側（applyMatchToQuests）で
 * アシスト対象のクエストにだけ加算する。未指定は 0 扱い。
 */
teammateKills?: number;
/** パーティアシスト用の味方ボットの与ダメージ合計（上記と同じ扱い）。 */
teammateDamageDealt?: number;
/**
 * クラウン所持中に取ったキル数（2102 #1。stats.crownKills から渡す。
 * 未指定は 0）。クラウンを持っていない試合では 0 のまま。
 */
crownKills?: number;
/** この試合で一度でもクラウンを持ったか（2102 #1。未指定は false）。 */
hadCrown?: boolean;
}

/** XP の内訳（2302 #8：本家の MATCH RECAP は獲得 XP を発生源別に分けて表示する）。 */
export interface XpBreakdown {
/** 試合：基本 4,000 ＋ 順位ボーナス。 */
match: number;
/** 戦闘：キル数 × 2,000。 */
combat: number;
/** 生存：floor(min(生存時間, 180) / 60) × 1,000。 */
survival: number;
/** 宝箱：開封 1個あたり CHEST_XP。 */
chests: number;
/** クラウン：所持中のキル × 250 ＋ 所持ボーナス 500（2102 #1。仮置きの数値）。 */
crown: number;
/** クエスト：この試合で達成したクエストの報酬 XP 合計。 */
quests: number;
/** 合計（match + combat + survival + chests + crown + quests）。 */
total: number;
}

export interface MatchRewards {
xp: number;
vcoins: number;
tierUps: number;
newRewards: BattlePassReward[];
completedQuests: QuestDef[];
/** 隠し宝箱を見つけたか（裏技 F2。結果画面で表示する）。 */
secretChestFound?: boolean;
/** XP の内訳（2302 #8）。 */
breakdown: XpBreakdown;
}

/** 順位ボーナス（0902 #8：1位 12,000／10位以内 6,000／25位以内 3,000／それ以外 0）。 */
export function calcPlacementBonus(placement: number): number {
if (placement <= 0) return 0;
if (placement === 1) return 12000;
if (placement <= 10) return 6000;
if (placement <= 25) return 3000;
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
  crown: number;
  total: number;
} {
const kills = Math.max(0, Math.floor(stats.kills));
const survival = Math.max(0, stats.survivalTime);
const survivalBonus = Math.floor(Math.min(survival, 180) / 60) * 1000;
const match = 4000 + calcPlacementBonus(stats.placement);
const combat = kills * 2000;
// クラウン所持中のボーナス（2102 #1。キル分＋試合分。仮置きの数値）。
const crown = calcCrownBonusXP(stats.crownKills ?? 0, stats.hadCrown ?? false);
return { match, combat, survival: survivalBonus, crown, total: match + combat + survivalBonus + crown };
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
* 宝箱の報酬（XP 1,000・Vコイン +5/個）もここでまとめて付与する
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
// 裏技 F2：隠し宝箱は1個あたり Vコイン+100（1試合1個まで）。
const secretOpened = Math.max(0, Math.floor(stats.secretChestsOpened ?? 0));
const secretVcoins = secretOpened * SECRET_CHEST_VCOINS;
const vcoins = calcMatchVCoins(stats) + chestVcoins + secretVcoins;
const beforeTier = getBattlePassProgress().tier;
const completedQuests = applyMatchToQuests({
kills: stats.kills,
damageDealt: stats.damageDealt,
placement: stats.placement,
survivalTime: stats.survivalTime,
distanceTraveled: stats.distanceTraveled,
// パーティアシスト（1902 #3）：味方ボットのキル・ダメージは
// アシスト対象のクエストにだけ加算される（fortniteQuests.ts）。
teammateKills: stats.teammateKills ?? 0,
teammateDamageDealt: stats.teammateDamageDealt ?? 0,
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
crown: bd.crown,
quests: questXp,
total: xp,
};
return {
xp,
vcoins,
tierUps: Math.max(0, bp.tier - beforeTier),
newRewards,
completedQuests,
secretChestFound: secretOpened > 0,
breakdown,
};
}
