// ビクトリークラウン（2102 #1・2026-11-26）。
// 本家（Fortnite Wiki「Victory Crown」、fortnite.com Chapter 3 Season 1）:
//   ビクトリーロイヤルを取ると次の試合にクラウンを持ち越す。クラウン付きで
//   勝つと「クラウンド・ビクトリーロイヤル」になり、シーズン中の回数が
//   クラウニング・アチーブメント・エモートに表示される。クラウン所持中は
//   キル・生存でボーナスXP。倒されたクラウン保持者からクラウンを拾え、
//   地面に落ちたクラウンは1分で消える。クラウンはインベントリの枠を取らない。
// 永続化は localStorage のみ（API・Prisma には触れない。アカウント同期班が
// 編集中のため）。localStorage が使えない環境ではメモリ上の値で動く
// （gameStats.ts と同じ方針）。
// 注意：既存の「クラウン」スプレー絵柄（fortniteCosmetics.ts）とは別物。

/** localStorage キー。 */
export const VICTORY_CROWN_STORAGE_KEY = "xcord.fortnite.victoryCrown.v1";

/** 地面に落ちたクラウンが消えるまでの時間（秒。本家は1分）。 */
export const CROWN_EXPIRE_SECONDS = 60;

/** クラウンの拾得半径（m。リブートカードと同じ 2.5m）。 */
export const CROWN_PICKUP_RADIUS = 2.5;

/**
 * クラウン所持中のキルボーナス XP（1キルあたり）。
 * 仮置き：本家の数値出典が見つかっていないため控えめな値にした。
 * 本家の基本キル XP は 2,000（fortniteProgress.ts）のため +250 は約 1/8。
 */
export const CROWN_KILL_BONUS_XP = 250;

/**
 * クラウン所持中の試合ボーナス XP（試合終了時にクラウンを持っていた場合）。
 * 仮置き：本家の数値出典が見つかっていないため控えめな値にした。
 */
export const CROWN_MATCH_BONUS_XP = 500;

/** クラウンの永続状態。 */
export interface CrownState {
  /** 次の試合に持ち越すクラウンを持っているか。 */
  hasCrown: boolean;
  /** クラウン付き勝利（クラウンド・ビクトリーロイヤル）の通算回数。 */
  crownedWins: number;
}

const FALLBACK: CrownState = { hasCrown: false, crownedWins: 0 };

/** localStorage が使えない環境用のメモリ上の退避先。 */
let memoryCrown: CrownState = { ...FALLBACK };

export function loadCrownState(): CrownState {
  try {
    if (typeof localStorage === "undefined") return { ...memoryCrown };
    const raw = localStorage.getItem(VICTORY_CROWN_STORAGE_KEY);
    if (!raw) return { ...FALLBACK };
    const parsed = JSON.parse(raw) as Partial<CrownState>;
    return {
      hasCrown: parsed.hasCrown === true,
      crownedWins: Math.max(0, Math.floor(parsed.crownedWins ?? 0)),
    };
  } catch {
    return { ...memoryCrown };
  }
}

export function saveCrownState(state: CrownState): CrownState {
  const next: CrownState = {
    hasCrown: state.hasCrown === true,
    crownedWins: Math.max(0, Math.floor(state.crownedWins)),
  };
  memoryCrown = { ...next };
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(VICTORY_CROWN_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // SSR / ストレージ不可のときはメモリ上の値だけで動く。
  }
  return { ...next };
}

/**
 * 試合終了時のクラウン持ち越しを記録する。BR / ゼロビルドのみ。
 * 1v1・クリエでは呼ばないこと（呼んでも何もしない）。
 * - 勝利＋クラウン所持：クラウンド勝利 +1、クラウン維持。
 * - 勝利＋クラウンなし：クラウンを新規獲得（次試合へ持ち越し）。
 * - 敗北：クラウンを失う（死亡時に地面へ落とした扱い。拾い直しは
 *   その試合の中だけ。敗北後の次試合には持ち越さない）。
 */
export function recordCrownMatchEnd(
  won: boolean,
  hadCrown: boolean,
  mode: string,
): CrownState {
  if (mode !== "br" && mode !== "zeroBuild") return loadCrownState();
  const cur = loadCrownState();
  if (won) {
    return saveCrownState({
      hasCrown: true,
      crownedWins: cur.crownedWins + (hadCrown ? 1 : 0),
    });
  }
  return saveCrownState({ hasCrown: false, crownedWins: cur.crownedWins });
}

/** クラウン所持中のボーナス XP（キル分＋試合分）。仮置きの数値（上記参照）。 */
export function calcCrownBonusXP(crownKills: number, hadCrown: boolean): number {
  const kills = Math.max(0, Math.floor(crownKills));
  return kills * CROWN_KILL_BONUS_XP + (hadCrown ? CROWN_MATCH_BONUS_XP : 0);
}
