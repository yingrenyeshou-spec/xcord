// テトリス・クイックマッチのランク／戦闘力 (2026-12-14)。
// サーバー (server.js の tetris:* ) が正本で、ここは表示用の定義だけ。
// 数値を変えるときは server.js 側の TETRIS_RANK_* と揃えること。
// シーズンは無い (戦闘力は積み上がり続ける)。

export const TETRIS_RATING_INITIAL = 1500;
export const TETRIS_PROVISIONAL_GAMES = 10;

export type TetrisRankBand = {
  /** この戦闘力以上でこのランク。 */
  min: number;
  name: string;
  title: string;
  /** チップ・文字色 (Tailwind の任意値で使う)。 */
  color: string;
  /** 背景グラデーション (CSS)。 */
  gradient: string;
  icon: string;
};

// 下から順。初期値 1500 はゴールド真ん中から始まる。
export const TETRIS_RANK_BANDS: TetrisRankBand[] = [
  { min: 0, name: "アイアン", title: "積み始め", color: "#9ca3af", gradient: "linear-gradient(135deg,#4b5563,#9ca3af)", icon: "⬛" },
  { min: 1100, name: "ブロンズ", title: "ライン職人", color: "#d08a4e", gradient: "linear-gradient(135deg,#7c4a21,#d08a4e)", icon: "🟫" },
  { min: 1300, name: "シルバー", title: "高速落下士", color: "#cbd5e1", gradient: "linear-gradient(135deg,#64748b,#e2e8f0)", icon: "⬜" },
  { min: 1500, name: "ゴールド", title: "テトリス使い", color: "#facc15", gradient: "linear-gradient(135deg,#a16207,#fde047)", icon: "🟨" },
  { min: 1700, name: "プラチナ", title: "Tスピン職人", color: "#5eead4", gradient: "linear-gradient(135deg,#0f766e,#5eead4)", icon: "🟩" },
  { min: 1800, name: "VIP", title: "VIPの門", color: "#67e8f9", gradient: "linear-gradient(135deg,#0369a1,#67e8f9)", icon: "🟦" },
  { min: 1900, name: "VIP入りたて", title: "VIP新入り", color: "#38bdf8", gradient: "linear-gradient(135deg,#075985,#38bdf8)", icon: "🔷" },
  { min: 2000, name: "VIP不安定層", title: "VIPの揺らぎ", color: "#818cf8", gradient: "linear-gradient(135deg,#3730a3,#818cf8)", icon: "🟣" },
  { min: 2100, name: "一人前VIP", title: "一人前のVIP", color: "#c084fc", gradient: "linear-gradient(135deg,#7e22ce,#c084fc)", icon: "🟪" },
  { min: 2200, name: "VIP街道爆進", title: "VIP街道を爆進中", color: "#e879f9", gradient: "linear-gradient(135deg,#a21caf,#e879f9)", icon: "💜" },
  { min: 2300, name: "魔境まであと2-3勝", title: "魔境の入口", color: "#fb7185", gradient: "linear-gradient(135deg,#9f1239,#fb7185)", icon: "🟥" },
  { min: 2400, name: "魔境Lv.1", title: "魔境の住人", color: "#f87171", gradient: "linear-gradient(135deg,#7f1d1d,#f87171)", icon: "🔴" },
  { min: 2500, name: "魔境Lv.2", title: "魔境の住人", color: "#ef4444", gradient: "linear-gradient(135deg,#7f1d1d,#ef4444)", icon: "🔺" },
  { min: 2600, name: "魔境Lv.3", title: "魔境の住人", color: "#dc2626", gradient: "linear-gradient(135deg,#450a0a,#dc2626)", icon: "🔻" },
  { min: 2700, name: "魔境Lv.4", title: "魔境の住人", color: "#f97316", gradient: "linear-gradient(135deg,#7c2d12,#f97316)", icon: "🟧" },
  { min: 2800, name: "魔境Lv.5", title: "魔境の深部", color: "#fb923c", gradient: "linear-gradient(135deg,#7c2d12,#fb923c)", icon: "🔶" },
  { min: 2900, name: "魔境卒業", title: "魔境を卒業", color: "#facc15", gradient: "linear-gradient(135deg,#713f12,#facc15)", icon: "🎓" },
  { min: 3000, name: "地元最強", title: "地元の頂点", color: "#fbbf24", gradient: "linear-gradient(135deg,#b45309,#fbbf24)", icon: "🏆" },
  { min: 3100, name: "宇宙最強", title: "宇宙の頂点", color: "#a5f3fc", gradient: "linear-gradient(135deg,#164e63,#a5f3fc)", icon: "🌌" },
  { min: 3200, name: "神(1)", title: "神の領域", color: "#fef08a", gradient: "linear-gradient(135deg,#854d0e,#fef08a)", icon: "✨" },
  { min: 3300, name: "神(2)", title: "神の領域", color: "#fde68a", gradient: "linear-gradient(135deg,#92400e,#fde68a)", icon: "🌟" },
  { min: 3400, name: "神(3)", title: "神の領域", color: "#fff7cc", gradient: "linear-gradient(135deg,#b45309,#fff7cc)", icon: "👑" },
  { min: 3500, name: "桜井", title: "作る側", color: "#ffffff", gradient: "linear-gradient(135deg,#111827,#f8fafc)", icon: "🌸" },
];

export function tetrisRankOf(rating: number): TetrisRankBand {
  let band = TETRIS_RANK_BANDS[0];
  for (const b of TETRIS_RANK_BANDS) if (rating >= b.min) band = b;
  return band;
}

/** 次のランクまでの残り。最上位なら null。 */
export function tetrisNextRank(rating: number): { band: TetrisRankBand; remain: number; progress: number } | null {
  const cur = tetrisRankOf(rating);
  const idx = TETRIS_RANK_BANDS.indexOf(cur);
  const next = TETRIS_RANK_BANDS[idx + 1];
  if (!next) return null;
  const span = next.min - cur.min;
  return {
    band: next,
    remain: next.min - rating,
    progress: span > 0 ? Math.min(1, Math.max(0, (rating - cur.min) / span)) : 1,
  };
}

/** Elo 期待勝率 (表示用。サーバーの計算と同式)。 */
export function tetrisExpectedWin(myRating: number, oppRating: number): number {
  return 1 / (1 + Math.pow(10, (oppRating - myRating) / 400));
}

/**
 * 格上撃破ボーナスの目安 (表示用。サーバー tetrisComputeDeltas と同式)。
 * KOで格上に勝ったとき、戦闘力差の1% (K=32換算で最大+2) が上乗せされる。
 * リマッチ連戦では減衰するため、これは初戦での最大値。
 */
export function tetrisUpsetBonusPreview(
  myRating: number,
  oppRating: number,
  myGames: number,
): number {
  const diff = oppRating - myRating;
  if (diff <= 0) return 0;
  const k = myGames < TETRIS_PROVISIONAL_GAMES ? 24 : myRating >= 2100 ? 16 : 20;
  return Math.round(Math.min(2, diff * 0.01) * (k / 32));
}

export type TetrisRatingInfo = {
  /** ゲストの永続戦闘力か (2026-12-15)。 */
  isGuest?: boolean;
  displayName?: string;
  rating: number;
  wins: number;
  losses: number;
  peak: number;
  streak: number;
  bestStreak: number;
};

export const TETRIS_RATING_DEFAULT: TetrisRatingInfo = {
  rating: TETRIS_RATING_INITIAL,
  wins: 0,
  losses: 0,
  peak: TETRIS_RATING_INITIAL,
  streak: 0,
  bestStreak: 0,
};

export type TetrisRatingDelta = {
  matchId: string;
  ranked: boolean;
  before: number;
  after: number;
  delta: number;
  /** 連勝ボーナス分 (delta の内数)。 */
  streakBonus: number;
  /** 格上撃破ボーナス分 (delta の内数。旧サーバーでは未送信)。 */
  upsetBonus?: number;
  /** 格上相手の敗北保護で軽くなった分 (旧サーバーでは未送信)。 */
  protection?: number;
  /** 無効試合の理由 (short=短すぎる / idle=操作が極端に少ない)。 */
  voidReason?: string;
  /** 復活ボーナス (3連敗以上からの勝利。旧サーバーでは未送信)。 */
  comebackBonus?: number;
  /** 復帰ボーナス (最高から150以上低下中の勝利。旧サーバーでは未送信)。 */
  returnBonus?: number;
  /** 連敗緩和で軽くなった分 (旧サーバーでは未送信)。 */
  lossCushion?: number;
  /** 直近15試合で2回目以降の切断に対する追加減点。 */
  disconnectPenalty?: number;
  /** 反復切断者の相手に加算されたボーナス。 */
  disconnectBonus?: number;
  /** 認定戦の残り試合数 (0=終了。旧サーバーでは未送信)。 */
  provisionalLeft?: number;
  /** ゲストが絡む試合か / 自分がゲストか (2026-12-15)。 */
  guestMatch?: boolean;
  isGuest?: boolean;
  /** 新規ゲスト・同一IP対策で勝者ゲインに掛かった倍率 (1=通常)。 */
  gainMultiplier?: number;
  /** 相手側の増減 (結果画面で双方分を出す)。 */
  opponentName?: string;
  opponentIsGuest?: boolean;
  opponentBefore?: number;
  opponentAfter?: number;
  opponentDelta?: number;
  wins: number;
  losses: number;
  streak: number;
  /** ランクが変わったときだけ入る。 */
  rankUp: string | null;
  rankDown: string | null;
};
