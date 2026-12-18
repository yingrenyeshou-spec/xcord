// 戦闘力の「波」共通定義 (2026-12-15)。
// テトリス (server.js tetrisComputeDeltas) とスマブラオンライン
// (server.js fighterUpdateRatings) の両方で同じ数式を使う。
// サーバーは JS のためここを import できないので、数値を変えるときは
// server.js 側の同名定数・式と必ず揃えること。ここは表示用の内訳計算と
// 数値例の正本。
//
// 波の設計 (今の Elo の良さは壊さず、上下に物語を付ける):
// - 格上撃破ボーナス: 格上 (差>0) に勝つと差の1% (K=32換算で最大+2)。
//   2026-12-15 ユーザー指摘「43は上がりすぎ」で弱めた (旧: 差の4%・最大+14)。
//   例 K=32・初戦: 同格+16 / 100差+21 / 200差+26 / 400差+31。
// - 格上相手の敗北保護: 格上に負けた減少を差の1% (最大2) 軽くする。
//   ただし KO 負けは最低でも K=32換算で -5 下がる (旧: 400差格上に
//   負けて -1 で「下がらな過ぎ」と指摘されたため下限を入れた)。
//   例: 100差格上に負け -11 / 200差 -6 / 400差 -5。
//   逆に格下に負けると Elo 期待値どおり大きく下がる (200差格下に負け -26（格上撃破分の上乗せ込み）)。
// - 連勝ボーナス: 3連勝目から +2 ずつ最大+8。連戦減衰を掛ける
//   (O-NEW219。同じ相手から毎試合稼ぎ続けられないように)。
// - 連敗の緩和: 3連敗目から減少を 2/4/6 ずつ軽くする (最大6、最低-1は残る)。
//   連敗が続くほど「次は下がりにくい」ので挑戦を続けやすい。
// - 復活ボーナス: 3連敗以上からの勝利に +4 (連敗の谷からの跳ね返り)。
// - 復帰ボーナス: 歴代最高から150以上落ちた状態での勝利に +3
//   (久しぶりの復帰戦・スランプ明けで元の帯へ戻りやすくする)。
//   復活+復帰の合計は最大+6 (稼ぎ防止)。
// - 認定戦: 最初の10戦は K=24 (通常 K=20、2100以上 K=16)。
//   tetrisRatingMath.js / tetrisRank.ts の tetrisUpsetBonusPreview と
//   同じ K を使う。結果画面に「認定戦あとN戦」を出して、大きく動く理由を見せる。
// - 連敗数は streak 列に負数で保存する (スキーマ変更なし)。
//   streak>=2 が連勝、streak<=-2 が連敗。表示側は符号で判定すること。

export const RATING_UPSET_RATE = 0.01;
export const RATING_UPSET_MAX = 2;
export const RATING_PROTECTION_RATE = 0.01;
export const RATING_PROTECTION_MAX = 2;
/** KO 負けの最低減少 (K=32換算。K と連戦減衰で比例させる)。 */
export const RATING_LOSS_FLOOR = 5;
export const RATING_STREAK_BONUS_MAX = 8;
export const RATING_LOSS_CUSHION_MAX = 6;
export const RATING_COMEBACK_BONUS = 4;
export const RATING_RETURN_BONUS = 3;
export const RATING_RETURN_PEAK_GAP = 150;
export const RATING_WAVE_BONUS_MAX = 6;
export const RATING_PROVISIONAL_GAMES = 10;

/** 格上撃破ボーナス (diff = 相手 - 自分 > 0 のとき)。 */
export function ratingUpsetBonus(diff: number, k: number, mult = 1): number {
  if (diff <= 0) return 0;
  return Math.round(Math.min(RATING_UPSET_MAX, diff * RATING_UPSET_RATE) * (k / 32) * mult);
}

/** 格上相手の敗北保護 (diff = 相手 - 自分 > 0 のとき、減少を軽くする分)。 */
export function ratingProtection(diff: number, k: number, mult = 1): number {
  if (diff <= 0) return 0;
  return Math.round(Math.min(RATING_PROTECTION_MAX, diff * RATING_PROTECTION_RATE) * (k / 32) * mult);
}

/** 連勝ボーナス (streakAfter = この勝利で何連勝目か)。 */
export function ratingStreakBonus(streakAfter: number, mult = 1): number {
  if (streakAfter < 3) return 0;
  return Math.round(Math.min(RATING_STREAK_BONUS_MAX, (streakAfter - 2) * 2) * mult);
}

/** 連敗の緩和 (lossStreakAfter = この敗北で何連敗目か、正の数)。 */
export function ratingLossCushion(lossStreakAfter: number): number {
  if (lossStreakAfter < 3) return 0;
  return Math.min(RATING_LOSS_CUSHION_MAX, (lossStreakAfter - 2) * 2);
}

/**
 * 復活+復帰ボーナス。streakBefore は符号付き (負 = 連敗中)。
 * 合計は RATING_WAVE_BONUS_MAX で頭打ち。mult は連戦減衰。
 */
export function ratingWaveBonus(
  streakBefore: number,
  ratingBefore: number,
  peakBefore: number,
  mult = 1,
): { comebackBonus: number; returnBonus: number } {
  let comebackBonus = streakBefore <= -3 ? RATING_COMEBACK_BONUS : 0;
  let returnBonus = peakBefore - ratingBefore >= RATING_RETURN_PEAK_GAP ? RATING_RETURN_BONUS : 0;
  const total = comebackBonus + returnBonus;
  if (total > RATING_WAVE_BONUS_MAX) {
    // 超過分は復帰側から削る (復活の物語を優先)。
    returnBonus = Math.max(0, returnBonus - (total - RATING_WAVE_BONUS_MAX));
  }
  return {
    comebackBonus: Math.round(comebackBonus * mult),
    returnBonus: Math.round(returnBonus * mult),
  };
}

export type RatingBreakdownPart = { label: string; value: number };

export type RatingBreakdownInput = {
  delta: number;
  streakBonus?: number;
  upsetBonus?: number;
  comebackBonus?: number;
  returnBonus?: number;
  /** 減少を軽くした分 (正の数で渡す)。 */
  protection?: number;
  lossCushion?: number;
  /** 切断ペナルティ (正の数で渡す)。 */
  disconnectPenalty?: number;
  /** 相手の反復切断で勝者に付いたボーナス (正の数)。 */
  disconnectBonus?: number;
};

/**
 * 結果画面の内訳。「基本」は残差で出すため、上下限クランプが効いた
 * 試合でも合計が delta と必ず一致する。0 の項目は出さない。
 */
export function ratingBreakdown(input: RatingBreakdownInput): RatingBreakdownPart[] {
  const streak = input.streakBonus ?? 0;
  const upset = input.upsetBonus ?? 0;
  const comeback = input.comebackBonus ?? 0;
  const ret = input.returnBonus ?? 0;
  const protection = input.protection ?? 0;
  const cushion = input.lossCushion ?? 0;
  const penalty = input.disconnectPenalty ?? 0;
  const disconnectBonus = input.disconnectBonus ?? 0;
  // delta = 基本 + ボーナス類 + 切断相手ボーナス + 保護 + 緩和 - 切断ペナルティ。
  const base = input.delta - streak - upset - comeback - ret - protection - cushion + penalty - disconnectBonus;
  const parts: RatingBreakdownPart[] = [{ label: "基本", value: base }];
  if (upset > 0) parts.push({ label: "格上撃破", value: upset });
  if (streak > 0) parts.push({ label: "連勝", value: streak });
  if (comeback > 0) parts.push({ label: "復活", value: comeback });
  if (ret > 0) parts.push({ label: "復帰", value: ret });
  if (protection > 0) parts.push({ label: "格上保護", value: protection });
  if (cushion > 0) parts.push({ label: "連敗緩和", value: cushion });
  if (disconnectBonus > 0) parts.push({ label: "切断相手", value: disconnectBonus });
  if (penalty > 0) parts.push({ label: "切断", value: -penalty });
  return parts;
}

/** 内訳を「基本+16 ・ 格上撃破+8」の1行にする。基本だけなら空文字。 */
export function ratingBreakdownText(input: RatingBreakdownInput): string {
  const parts = ratingBreakdown(input);
  if (parts.length <= 1) return "";
  return parts
    .map((p) => `${p.label}${p.value >= 0 ? "+" : ""}${p.value}`)
    .join(" ・ ");
}

/** 配置戦の残り試合数 (0 なら配置戦終了)。 */
export function ratingProvisionalLeft(gamesAfter: number): number {
  return Math.max(0, RATING_PROVISIONAL_GAMES - gamesAfter);
}
