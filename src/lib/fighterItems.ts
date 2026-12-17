// ファイターのフィールドアイテム定義 (本家スマブラ: ルール「アイテム」の再現)。
// 純データのみ (エンジン・UI の両方から読む)。ダメージ等の数値は本家の
// おおよその体感に寄せた仮値で、本家フレームデータの厳密再現ではない。
//
// 使い方の種類 (use):
//   instant … 触れるだけで即時効果 (回復・無敵)
//   melee   … 持って攻撃ボタンで振る
//   shoot   … 持って攻撃ボタンで撃つ (残弾あり)
//   throw   … 持って攻撃ボタンで投げる

export type FieldItemKind =
  | "tomato"
  | "food"
  | "star"
  | "bat"
  | "beamsword"
  | "harisen"
  | "raygun"
  | "bobomb"
  | "shell"
  | "banana"
  | "crate";

export type FieldItemUse = "instant" | "melee" | "shoot" | "throw";

export type FieldItemDef = {
  id: FieldItemKind;
  name: string;
  emoji: string;
  use: FieldItemUse;
  /** 出現の重み (大きいほど出やすい) */
  weight: number;
  /** instant: 回復量 (%) */
  heal?: number;
  /** instant: 無敵秒数 */
  invulnSec?: number;
  /** melee: 振り始めから当たりまで / 全体 (秒) */
  windup?: number;
  total?: number;
  /** melee: 前方リーチ (px)・上下の幅 (半幅 px) */
  reach?: number;
  halfH?: number;
  /** melee / throw / shoot の攻撃値 */
  damage?: number;
  baseKb?: number;
  growthKb?: number;
  lift?: number;
  /** shoot: 残弾・連射間隔 (秒) */
  ammo?: number;
  cooldown?: number;
  /** throw: 爆発半径 (px。ボムへいのみ) */
  blast?: number;
};

export const FIELD_ITEM_DEFS: Record<FieldItemKind, FieldItemDef> = {
  tomato: { id: "tomato", name: "マキシムトマト", emoji: "🍅", use: "instant", weight: 4, heal: 100 },
  food: { id: "food", name: "フード", emoji: "🍙", use: "instant", weight: 8, heal: 20 },
  star: { id: "star", name: "スーパースター", emoji: "⭐", use: "instant", weight: 3, invulnSec: 8 },
  bat: {
    id: "bat", name: "ホームランバット", emoji: "🏏", use: "melee", weight: 5,
    windup: 0.28, total: 0.55, reach: 110, halfH: 70,
    damage: 22, baseKb: 640, growthKb: 4.6, lift: 210,
  },
  beamsword: {
    id: "beamsword", name: "ビームソード", emoji: "🗡️", use: "melee", weight: 9,
    windup: 0.1, total: 0.3, reach: 100, halfH: 60,
    damage: 11, baseKb: 340, growthKb: 2.6, lift: 120,
  },
  harisen: {
    id: "harisen", name: "ハリセン", emoji: "🪭", use: "melee", weight: 9,
    windup: 0.08, total: 0.24, reach: 92, halfH: 60,
    damage: 6, baseKb: 260, growthKb: 1.8, lift: 80,
  },
  raygun: {
    id: "raygun", name: "レイガン", emoji: "🔫", use: "shoot", weight: 7,
    ammo: 16, cooldown: 0.18,
    damage: 3, baseKb: 70, growthKb: 0.3, lift: 20,
  },
  bobomb: {
    id: "bobomb", name: "ボムへい", emoji: "💣", use: "throw", weight: 7,
    damage: 17, baseKb: 430, growthKb: 3.4, lift: 240, blast: 150,
  },
  shell: {
    id: "shell", name: "グリーンこうら", emoji: "🐢", use: "throw", weight: 6,
    damage: 10, baseKb: 300, growthKb: 2.4, lift: 100,
  },
  banana: {
    id: "banana", name: "バナナのかわ", emoji: "🍌", use: "throw", weight: 6,
    damage: 3, baseKb: 60, growthKb: 0, lift: 0,
  },
  crate: {
    id: "crate", name: "木箱", emoji: "📦", use: "throw", weight: 8,
    damage: 9, baseKb: 280, growthKb: 2.2, lift: 100,
  },
};

export const FIELD_ITEM_KINDS = Object.keys(FIELD_ITEM_DEFS) as FieldItemKind[];

/** 出現頻度 (本家: アイテムの出現頻度)。interval = 平均の出現間隔 (秒)。0 = 出ない。 */
export const ITEM_FREQ_LEVELS: { id: number; label: string; interval: number }[] = [
  { id: 0, label: "なし", interval: 0 },
  { id: 1, label: "少ない", interval: 18 },
  { id: 2, label: "ふつう", interval: 10 },
  { id: 3, label: "多い", interval: 6 },
  { id: 4, label: "とても多い", interval: 3.5 },
];

export function itemFreqInterval(level: number): number {
  return ITEM_FREQ_LEVELS.find((l) => l.id === level)?.interval ?? 0;
}

/** 有効なアイテムから重み付きで 1 つ選ぶ。r は 0 以上 1 未満の乱数。
    enabled が null のときは全種。有効なものがなければ null。 */
export function pickFieldItemKind(enabled: readonly FieldItemKind[] | null | undefined, r: number): FieldItemKind | null {
  const pool = (enabled ?? FIELD_ITEM_KINDS).filter((k) => k in FIELD_ITEM_DEFS);
  if (pool.length === 0) return null;
  const total = pool.reduce((s, k) => s + FIELD_ITEM_DEFS[k].weight, 0);
  let t = Math.min(0.999999, Math.max(0, r)) * total;
  for (const k of pool) {
    t -= FIELD_ITEM_DEFS[k].weight;
    if (t < 0) return k;
  }
  return pool[pool.length - 1];
}

/** 保存データなど外部由来の配列を、既知の種類だけに絞る。 */
export function sanitizeItemKinds(v: unknown): FieldItemKind[] | null {
  if (!Array.isArray(v)) return null;
  const out = v.filter((k): k is FieldItemKind => typeof k === "string" && k in FIELD_ITEM_DEFS);
  return Array.from(new Set(out));
}
