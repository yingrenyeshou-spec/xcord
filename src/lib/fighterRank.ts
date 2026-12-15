// 戦闘力 (Elo レート) → ランク表示のクライアント計算。
// サーバー応答に rank 等が載っていればそちらを優先し、無ければ
// rating からここで算出する (旧サーバーでも表示できるようにするため)。

export type FighterRankId =
  | "bronze" | "silver" | "gold" | "platinum"
  | "diamond" | "master" | "grandmaster" | "legend";

export type FighterRankTier = {
  id: FighterRankId;
  name: string;
  /** このランクに入る最低 rating (ブロンズは下限なし = -Infinity)。 */
  min: number;
  /** バッジ文字色・進捗バー色。 */
  color: string;
  /** バッジ背景 (半透明)。 */
  bg: string;
};

export const FIGHTER_RANKS: readonly FighterRankTier[] = [
  { id: "bronze", name: "ブロンズ", min: -Infinity, color: "#e0a370", bg: "rgba(205,127,50,0.22)" },
  { id: "silver", name: "シルバー", min: 1000, color: "#d7dee8", bg: "rgba(192,200,212,0.22)" },
  { id: "gold", name: "ゴールド", min: 1300, color: "#ffd60a", bg: "rgba(255,214,10,0.20)" },
  { id: "platinum", name: "プラチナ", min: 1500, color: "#5eead4", bg: "rgba(45,212,191,0.20)" },
  { id: "diamond", name: "ダイヤ", min: 1700, color: "#7dd3fc", bg: "rgba(56,189,248,0.22)" },
  { id: "master", name: "マスター", min: 1900, color: "#c084fc", bg: "rgba(168,85,247,0.24)" },
  { id: "grandmaster", name: "グランドマスター", min: 2100, color: "#fb7185", bg: "rgba(244,63,94,0.24)" },
  { id: "legend", name: "レジェンド", min: 2300, color: "#fde68a", bg: "rgba(245,158,11,0.30)" },
];

export type FighterRankInfo = {
  tier: FighterRankTier;
  /** 0=ブロンズ … 7=レジェンド。ランクアップ判定用。 */
  index: number;
  rating: number;
  /** 次のランク (最上位なら null)。 */
  next: FighterRankTier | null;
  /** 次ランクまでの残り rating (最上位なら 0)。 */
  remaining: number;
  /** 現ランク帯の中での進捗 0〜1 (最上位は 1)。 */
  progress: number;
  isMax: boolean;
};

/** rating からランクと次ランクまでの進捗を出す。非数値は null。 */
export function fighterRankOf(rating: number | null | undefined): FighterRankInfo | null {
  if (typeof rating !== "number" || !Number.isFinite(rating)) return null;
  let index = 0;
  for (let i = FIGHTER_RANKS.length - 1; i >= 0; i--) {
    if (rating >= FIGHTER_RANKS[i].min) { index = i; break; }
  }
  const tier = FIGHTER_RANKS[index];
  const next = index + 1 < FIGHTER_RANKS.length ? FIGHTER_RANKS[index + 1] : null;
  if (!next) return { tier, index, rating, next: null, remaining: 0, progress: 1, isMax: true };
  // ブロンズ帯の下限は表示用に 800 とみなす (進捗バーが常に 0 にならないため)。
  const floor = Number.isFinite(tier.min) ? tier.min : 800;
  const progress = Math.max(0, Math.min(1, (rating - floor) / (next.min - floor)));
  return { tier, index, rating, next, remaining: Math.max(0, Math.ceil(next.min - rating)), progress, isMax: false };
}

/** サーバーが送る rank 表記 (id / 日本語名 / 英語名) を段位に寄せる。 */
export function fighterRankTierByName(serverRank: unknown): FighterRankTier | null {
  if (typeof serverRank !== "string" || !serverRank) return null;
  const s = serverRank.trim().toLowerCase();
  return FIGHTER_RANKS.find((t) => t.id === s || t.name === serverRank.trim()) ?? null;
}

/**
 * 表示用ランク情報。サーバー応答の rank があれば段位はそれを優先し、
 * 進捗・残りは rating から計算する。rank が無い/未知なら rating のみで算出。
 */
export function resolveFighterRank(
  rating: number | null | undefined,
  serverRank?: unknown,
): FighterRankInfo | null {
  const byRating = fighterRankOf(rating);
  const serverTier = fighterRankTierByName(serverRank);
  if (!serverTier) return byRating;
  if (!byRating) {
    const index = FIGHTER_RANKS.indexOf(serverTier);
    const next = index + 1 < FIGHTER_RANKS.length ? FIGHTER_RANKS[index + 1] : null;
    return { tier: serverTier, index, rating: serverTier.min, next, remaining: 0, progress: 0, isMax: !next };
  }
  if (serverTier.id === byRating.tier.id) return byRating;
  // サーバー段位が rating 由来と食い違う場合はサーバーを正とし、
  // 進捗はその帯の中で rating 位置から出し直す。
  const index = FIGHTER_RANKS.indexOf(serverTier);
  const next = index + 1 < FIGHTER_RANKS.length ? FIGHTER_RANKS[index + 1] : null;
  if (!next) return { tier: serverTier, index, rating: byRating.rating, next: null, remaining: 0, progress: 1, isMax: true };
  const floor = Number.isFinite(serverTier.min) ? serverTier.min : 800;
  const progress = Math.max(0, Math.min(1, (byRating.rating - floor) / (next.min - floor)));
  return { tier: serverTier, index, rating: byRating.rating, next, remaining: Math.max(0, Math.ceil(next.min - byRating.rating)), progress, isMax: false };
}

/** 試合前後でランクが上がったか (サーバー rankBefore/rankAfter があれば優先)。 */
export function fighterRankUp(
  before: number | null | undefined,
  after: number | null | undefined,
  serverRankBefore?: unknown,
  serverRankAfter?: unknown,
): { from: FighterRankTier; to: FighterRankTier } | null {
  const a = resolveFighterRank(before, serverRankBefore);
  const b = resolveFighterRank(after, serverRankAfter);
  if (!a || !b || b.index <= a.index) return null;
  return { from: a.tier, to: b.tier };
}
