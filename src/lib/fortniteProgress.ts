// フォートナイトの試合終了時の報酬集約。
// D班（バトルパス／クエスト／試合報酬）が管理する。
// applyMatchResult は試合終了時に 1回だけ呼ぶこと（FortniteGame.tsx の
// endToResult 内、resultSavedRef ガードの内側）。この関数内で
// addBattlePassXP・applyMatchToQuests・addVCoins を呼び、二重付与を防ぐ。
// 宝箱の報酬（XP 750・Vコイン +5/個）も stats.chestsOpened からここで
// まとめて付与する（2302 #8）。戻り値の breakdown は結果画面の XP 内訳用。
//
// 1902 B-3 XP アコレード制（2026-11-27 Team B）：本家は試合 XP を
// 行動ごとのアコレード（小額 XP）の積み上げで与える（Chapter 6 強化後、
// HYPEX／esports.net 2024-12-06：キル 750、宝箱 750、レア宝箱 1,000、
// 弾薬箱 500、ボス撃破 1,000、ストームサークル生存 2,000）。
// 好成績でも 1試合 9,000 XP 超程度（トップ10＋8キルで 9,000 超）。
// 旧固定式（基本 4,000＋キル×2,000＋順位 12,000／6,000／3,000＋生存
// 最大 3,000＝約 4,000〜29,000／試合）は本家の約 2〜3倍だったため廃止。
// ウィークリークエスト1件＝20,000 XP（＝1/4 レベル。本家値）。
//
// 順位アコレードは仮定値：1位 1,500／10位以内 1,000／25位以内 500。
// 出典の例（トップ10＋8キルで 9,000 超：8×750＋ストーム 2,000＝8,000
// に順位分を足して 9,000 超）と整合する値にしている。
// ストーム生存は本来「生き延びたサークル数×2,000」だが、現行の試合統計
// にはサークル数が無いため、渡された場合は stormPhasesSurvived を使い、
// 無い場合は生存時間からの概算（120秒以上で1回分、300秒以上で2回分）
// で代用する。エンジン側でサークル数を渡せるようになれば概算は不要
// （フォローアップ）。弾薬箱・ボス・レア宝箱のアコレードも統計に数が
// 無いため未実装（同フォローアップ）。

import {
addBattlePassXP,
applySuperchargeToMatchXp,
getBattlePassProgress,
getBattlePassRewards,
type BattlePassReward,
} from "./fortniteBattlePass";
import { applyMatchToQuests, getSeasonInfo, type QuestDef } from "./fortniteQuests";
import { addVCoins } from "./fortniteCurrency";
import { unlockGlider } from "./fortniteCosmetics";
// 1902 B-3：宝箱 XP はアコレード値 750 をこのファイルで持つ。
// fortniteEngine.ts の CHEST_XP（1,000）は旧値のままのため、XP 計算には
// 使わない（Vコインだけ CHEST_VCOINS を使う。エンジン班へのフォローアップ）。
import { CHEST_VCOINS } from "./fortniteEngine";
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
/**
 * 生き延びたストームサークルの数（1902 B-3：本家のアコレードは
 * 1サークル生存あたり 2,000 XP）。エンジン側から渡せるようになる
 * までの間は未指定で、calcMatchXPBreakdown が生存時間から概算する。
 */
stormPhasesSurvived?: number;
}

/** XP アコレード1件（結果画面の内訳表示用）。 */
export interface XpAccolade {
  id: string;
  label: string;
  xp: number;
}

/** アコレード XP（1902 B-3：本家 Chapter 6 強化後の値。HYPEX／esports.net）。 */
export const ACCOLADE_ELIMINATION_XP = 750;
export const ACCOLADE_CHEST_XP = 750;
export const ACCOLADE_RARE_CHEST_XP = 1000;
export const ACCOLADE_AMMO_BOX_XP = 500;
export const ACCOLADE_BOSS_XP = 1000;
export const ACCOLADE_STORM_CIRCLE_XP = 2000;
/** 順位アコレード（仮定値。出典の例と整合する値。ファイル先頭コメント参照）。 */
export const ACCOLADE_PLACEMENT_WIN_XP = 1500;
export const ACCOLADE_PLACEMENT_TOP10_XP = 1000;
export const ACCOLADE_PLACEMENT_TOP25_XP = 500;

/** XP の内訳（2302 #8：本家の MATCH RECAP は獲得 XP を発生源別に分けて表示する）。 */
export interface XpBreakdown {
/** 試合：順位アコレード（1位 1,500／10位以内 1,000／25位以内 500）。 */
match: number;
/** 戦闘：キル数 × 750。 */
combat: number;
/** 生存：ストームサークル生存 1回あたり 2,000。 */
survival: number;
/** 宝箱：開封 1個あたり 750。 */
chests: number;
/** クラウン：所持中のキル × 250 ＋ 所持ボーナス 500（2102 #1。仮置きの数値）。 */
crown: number;
/** クエスト：この試合で達成したクエストの報酬 XP 合計。 */
quests: number;
/**
 * スーパーチャージ：試合XPへの上乗せ分（BP-19・2026-11-29 31巡）。
 * 倍率が掛からなかったときは 0。結果画面の内訳表示用。デュエル側の
 * breakdown（FortniteGame.tsx）は作らないため任意項目にする。
 */
superchargedXp?: number;
/** 合計（match + combat + survival + chests + crown + quests + superchargedXp）。 */
total: number;
/** アコレード別の内訳（1902 B-3：結果画面の表示用。0 の項目は含まない）。 */
accolades?: XpAccolade[];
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
/**
 * シーズン初勝利グライダーをこの試合で付与したか（BP-9・21巡）。
 * 結果画面で「初勝利グライダー獲得」の表示に使う（画面側への申し送り）。
 */
firstWinGliderGranted?: boolean;
/**
 * この試合でスーパーチャージXPが発動したか（BP-19・2026-11-29 31巡）。
 * 結果画面の金色表示・通知色の判定に使う（画面側への申し送り）。
 */
supercharged?: boolean;
}

/** 順位アコレード（1902 B-3：仮定値。1位 1,500／10位以内 1,000／25位以内 500／それ以外 0）。 */
export function calcPlacementAccolade(placement: number): number {
if (placement <= 0) return 0;
if (placement === 1) return ACCOLADE_PLACEMENT_WIN_XP;
if (placement <= 10) return ACCOLADE_PLACEMENT_TOP10_XP;
if (placement <= 25) return ACCOLADE_PLACEMENT_TOP25_XP;
return 0;
}

/**
 * @deprecated 旧固定式の順位ボーナス（1位 12,000／10位以内 6,000／
 * 25位以内 3,000）は 1902 B-3 で廃止。calcPlacementAccolade を使うこと。
 */
export function calcPlacementBonus(placement: number): number {
return calcPlacementAccolade(placement);
}

/**
 * ストーム生存アコレード。stormPhasesSurvived が渡されていれば
 * 1サークル 2,000 XP × サークル数。未指定の場合は生存時間からの概算
 * （仮定値：120秒以上で1回分、300秒以上で2回分。上限2回）。
 * エンジン側でサークル数を渡せるようになれば概算は不要。
 */
export function calcStormSurvivalXP(stats: MatchStats): number {
const phases = stats.stormPhasesSurvived;
if (typeof phases === "number" && Number.isFinite(phases)) {
return Math.max(0, Math.floor(phases)) * ACCOLADE_STORM_CIRCLE_XP;
}
const survival = Math.max(0, stats.survivalTime);
if (survival >= 300) return 2 * ACCOLADE_STORM_CIRCLE_XP;
if (survival >= 120) return ACCOLADE_STORM_CIRCLE_XP;
return 0;
}

/** 試合 XP（アコレード積み上げ式）。 */
export function calcMatchXP(stats: MatchStats): number {
const bd = calcMatchXPBreakdown(stats);
return bd.total;
}

/** 試合 XP の内訳（1902 B-3：アコレード別に分ける）。 */
export function calcMatchXPBreakdown(stats: MatchStats): {
  match: number;
  combat: number;
  survival: number;
  chests: number;
  crown: number;
  total: number;
  accolades: XpAccolade[];
} {
const kills = Math.max(0, Math.floor(stats.kills));
const chestsOpened = Math.max(0, Math.floor(stats.chestsOpened ?? 0));
const match = calcPlacementAccolade(stats.placement);
const combat = kills * ACCOLADE_ELIMINATION_XP;
const survival = calcStormSurvivalXP(stats);
const chests = chestsOpened * ACCOLADE_CHEST_XP;
// クラウン所持中のボーナス（2102 #1。キル分＋試合分。仮置きの数値）。
const crown = calcCrownBonusXP(stats.crownKills ?? 0, stats.hadCrown ?? false);
const accolades: XpAccolade[] = [];
if (combat > 0) accolades.push({ id: "elimination", label: `撃破 ×${kills}`, xp: combat });
if (match > 0) accolades.push({ id: "placement", label: stats.placement === 1 ? "ビクトリーロイヤル" : `順位 ${stats.placement}位`, xp: match });
if (survival > 0) accolades.push({ id: "storm", label: `ストームサークル生存 ×${survival / ACCOLADE_STORM_CIRCLE_XP}`, xp: survival });
if (chests > 0) accolades.push({ id: "chest", label: `宝箱を開けた ×${chestsOpened}`, xp: chests });
if (crown > 0) accolades.push({ id: "crown", label: "ビクトリークラウン", xp: crown });
return { match, combat, survival, chests, crown, total: match + combat + survival + chests + crown, accolades };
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
* 宝箱の報酬（XP 750・アコレード／個、Vコイン +5/個）もここでまとめて
* 付与する（stats.chestsOpened。従来は FortniteGame.tsx 側で別途加算
* していたが、二重計上を防ぐためここに集約した。2302 #8）。
* クエスト報酬の XP は applyMatchToQuests 内の自動付与で加算される
* ため、ここでは breakdown の quests 欄に計上するだけ。
*/

// ---- BP-9（2026-11-28 21巡）：シーズン初勝利グライダー ----
// 本家 Treasure Hunters のシーズン初勝利報酬「Crow's Nest Cascade」
// グライダー。シーズンごとの初勝利で1回だけ付与する。
// 付与記録は localStorage `xcord:fortnite:first-win` にシーズン開始日を
// 保存し、シーズンまたぎ（保存された開始日が今シーズンと違う）で
// リセットされる。結果画面の表示は画面側のため申し送り。
/** シーズン初勝利グライダーの id。 */
export const FIRST_WIN_GLIDER_ID = "glider-crows-nest";
const FIRST_WIN_KEY = "xcord:fortnite:first-win";

function loadFirstWinSeasonStart(): string | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(FIRST_WIN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null) return null;
    const s = (parsed as { seasonStart?: unknown }).seasonStart;
    return typeof s === "string" ? s : null;
  } catch {
    return null;
  }
}

function saveFirstWinSeasonStart(seasonStart: string): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(FIRST_WIN_KEY, JSON.stringify({ seasonStart }));
  } catch {
    // 保存できなくても試合自体は続行できる。
  }
}

/**
 * シーズン初勝利グライダーの付与。今シーズンの初勝利ならグライダーを
 * 解放して true を返す。勝利でない試合・今シーズン2勝目以降は false。
 * グライダーを既に所持していても（前シーズンに獲得済みでも）、
 * 今シーズンの初勝利であれば付与済みとして true を返す。
 */
export function grantFirstWinGlider(won: boolean): boolean {
  if (!won) return false;
  const info = getSeasonInfo();
  const y = info.seasonStart.getFullYear();
  const m = String(info.seasonStart.getMonth() + 1).padStart(2, "0");
  const d = String(info.seasonStart.getDate()).padStart(2, "0");
  const currentStart = `${y}-${m}-${d}`;
  if (loadFirstWinSeasonStart() === currentStart) return false;
  unlockGlider(FIRST_WIN_GLIDER_ID);
  saveFirstWinSeasonStart(currentStart);
  return true;
}

export function applyMatchResult(stats: MatchStats): MatchRewards {
const bd = calcMatchXPBreakdown(stats);
const chestsOpened = Math.max(0, Math.floor(stats.chestsOpened ?? 0));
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
// BP-19：試合XP（アコレード合計）にだけスーパーチャージ倍率を適用する。
// クエスト達成ボーナス（questXp）は applyMatchToQuests の中で既に
// 付与済みのため、ここでは加算するだけで倍率は掛けない。
const sc = applySuperchargeToMatchXp(bd.total);
const xp = sc.xp + questXp;
// クエスト XP は applyMatchToQuests の中で既に付与済みのため、
// ここで加算するのは試合 XP（アコレード合計・スーパーチャージ込み）だけ。
const bp = addBattlePassXP(sc.xp);
addVCoins(vcoins);
// BP-9：シーズン初勝利なら Crow's Nest Cascade グライダーを付与する。
const firstWinGliderGranted = grantFirstWinGlider(stats.won);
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
chests: bd.chests,
crown: bd.crown,
quests: questXp,
superchargedXp: sc.bonusXp,
total: xp,
accolades: [
  ...(bd.accolades ?? []),
  // BP-19：スーパーチャージの上乗せ分もアコレードとして内訳に出す。
  ...(sc.bonusXp > 0
    ? [{ id: "supercharged", label: "スーパーチャージXP", xp: sc.bonusXp }]
    : []),
],
};
return {
xp,
vcoins,
tierUps: Math.max(0, bp.tier - beforeTier),
newRewards,
completedQuests,
secretChestFound: secretOpened > 0,
breakdown,
firstWinGliderGranted,
supercharged: sc.supercharged,
};
}
