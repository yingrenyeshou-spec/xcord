// クリッカーのコンテンツデータ (施設・強化・転生ショップ・マイルストーン)。
// 数値バランスはすべてここで管理する。ClickerGame.tsx は表示と状態だけを担当する。

// ---- 施設 (自動生産) ----

export type Generator = {
  id: string;
  name: string;
  desc: string;
  baseCost: number;
  /** 1 個あたりの毎秒生産 */
  rate: number;
  /** コスト倍率 */
  growth: number;
  icon: string;
  /** 累計獲得がこの値以上で解放 */
  unlockAt: number;
};

export const GENERATORS: Generator[] = [
  { id: "cursor", name: "クリックアシスト", desc: "自動で連打してくれる指", baseCost: 15, rate: 0.1, growth: 1.15, icon: "👆", unlockAt: 0 },
  { id: "bot", name: "作業ロボ", desc: "休まずクリックする小型ロボ", baseCost: 100, rate: 1, growth: 1.15, icon: "🤖", unlockAt: 50 },
  { id: "factory", name: "生産ライン", desc: "クリックを量産する工場", baseCost: 1_100, rate: 8, growth: 1.14, icon: "🏭", unlockAt: 500 },
  { id: "lab", name: "研究所", desc: "効率を最適化する頭脳集団", baseCost: 12_000, rate: 47, growth: 1.13, icon: "🔬", unlockAt: 6_000 },
  { id: "reactor", name: "動力炉", desc: "桁違いのエネルギー", baseCost: 130_000, rate: 260, growth: 1.12, icon: "⚛️", unlockAt: 70_000 },
  { id: "satellite", name: "軌道衛星", desc: "宇宙からクリックを降らせる", baseCost: 1_400_000, rate: 1_400, growth: 1.11, icon: "🛰️", unlockAt: 800_000 },
  { id: "mine", name: "クリプト鉱山", desc: "コインを掘り出す深い鉱山", baseCost: 20_000_000, rate: 7_800, growth: 1.11, icon: "⛏️", unlockAt: 12_000_000 },
  { id: "timeMachine", name: "タイムマシン", desc: "未来のコインを先取りする", baseCost: 330_000_000, rate: 44_000, growth: 1.1, icon: "⏰", unlockAt: 200_000_000 },
  { id: "portal", name: "異次元ポータル", desc: "別次元からコインを呼び寄せる", baseCost: 5_100_000_000, rate: 260_000, growth: 1.1, icon: "🌀", unlockAt: 3_000_000_000 },
  { id: "blackHole", name: "ブラックホール", desc: "すべてを吸い込んでコインに変える", baseCost: 75_000_000_000, rate: 1_600_000, growth: 1.09, icon: "🌌", unlockAt: 50_000_000_000 },
  { id: "galaxy", name: "銀河工場", desc: "銀河まるごと生産ライン", baseCost: 1_000_000_000_000, rate: 10_000_000, growth: 1.09, icon: "🌠", unlockAt: 700_000_000_000 },
  { id: "dimension", name: "次元コア", desc: "次元そのものを動力源にする", baseCost: 14_000_000_000_000, rate: 65_000_000, growth: 1.08, icon: "💠", unlockAt: 10_000_000_000_000 },
];

// ---- クリック強化 (1 回あたりの威力を加算) ----

export type ClickUpgrade = {
  id: string;
  name: string;
  desc: string;
  baseCost: number;
  growth: number;
  /** 1 Lv あたりの威力加算 */
  effect: number;
};

export const CLICK_UPGRADES: ClickUpgrade[] = [
  { id: "glove", name: "強化グローブ", desc: "クリックの威力 +1", baseCost: 50, growth: 1.6, effect: 1 },
  { id: "mouse", name: "高精度マウス", desc: "クリックの威力 +5", baseCost: 2_500, growth: 1.7, effect: 5 },
  { id: "ai", name: "予測アシスト", desc: "クリックの威力 +25", baseCost: 80_000, growth: 1.8, effect: 25 },
  { id: "hammer", name: "パワーハンマー", desc: "クリックの威力 +100", baseCost: 1_500_000, growth: 1.9, effect: 100 },
  { id: "laser", name: "レーザーフィンガー", desc: "クリックの威力 +500", baseCost: 40_000_000, growth: 2.0, effect: 500 },
  { id: "quantum", name: "量子フィンガー", desc: "クリックの威力 +2,500", baseCost: 1_000_000_000, growth: 2.1, effect: 2_500 },
  { id: "godFinger", name: "神の指", desc: "クリックの威力 +15,000", baseCost: 30_000_000_000, growth: 2.2, effect: 15_000 },
];

// ---- 施設専用強化 (対象施設の生産量を倍化・1 回買い切り) ----

export type FacilityUpgrade = {
  id: string;
  genId: string;
  name: string;
  desc: string;
  cost: number;
  /** 生産倍率 */
  mult: number;
  /** この個数以上所持で購入可 */
  minOwned: number;
};

function buildFacilityUpgrades(): FacilityUpgrade[] {
  const list: FacilityUpgrade[] = [];
  for (const g of GENERATORS) {
    list.push({
      id: `${g.id}_up1`,
      genId: g.id,
      name: `${g.name}の効率化`,
      desc: `${g.name}の生産量が 2 倍になる`,
      cost: g.baseCost * 25,
      mult: 2,
      minOwned: 10,
    });
    list.push({
      id: `${g.id}_up2`,
      genId: g.id,
      name: `${g.name}の超効率化`,
      desc: `${g.name}の生産量がさらに 2 倍になる`,
      cost: g.baseCost * 250,
      mult: 2,
      minOwned: 30,
    });
  }
  return list;
}

export const FACILITY_UPGRADES: FacilityUpgrade[] = buildFacilityUpgrades();

// ---- 全体強化 (1 回買い切り) ----
// value の意味: click/prod/golden = 倍率、offline = 追加時間(時間)、combo = コンボ上限の加算

export type GlobalUpgradeKind = "click" | "prod" | "offline" | "golden" | "combo";

export type GlobalUpgrade = {
  id: string;
  name: string;
  desc: string;
  cost: number;
  kind: GlobalUpgradeKind;
  value: number;
  /** 前提となる全体強化の id */
  requires?: string;
  icon: string;
};

export const GLOBAL_UPGRADES: GlobalUpgrade[] = [
  { id: "g_click2", name: "クリックマスター", desc: "クリック威力が 2 倍になる", cost: 500_000, kind: "click", value: 2, icon: "👆" },
  { id: "g_prod2", name: "生産革命", desc: "すべての施設の生産量が 2 倍になる", cost: 5_000_000, kind: "prod", value: 2, icon: "🏭" },
  { id: "g_click5", name: "神業クリック", desc: "クリック威力がさらに 5 倍になる", cost: 50_000_000, kind: "click", value: 5, icon: "⚡" },
  { id: "g_prod2b", name: "産業革命", desc: "すべての施設の生産量がさらに 2 倍になる", cost: 500_000_000, kind: "prod", value: 2, icon: "⚙️" },
  { id: "g_off12", name: "長時間留守番", desc: "オフライン収入の上限が +4 時間になる", cost: 1_000_000, kind: "offline", value: 4, icon: "⏳" },
  { id: "g_off24", name: "丸一日留守番", desc: "オフライン収入の上限がさらに +4 時間になる", cost: 100_000_000, kind: "offline", value: 4, requires: "g_off12", icon: "🌙" },
  { id: "g_luck", name: "金の予感", desc: "金のボーナスの出現率が 2 倍になる", cost: 10_000_000, kind: "golden", value: 2, icon: "🌟" },
  { id: "g_combo", name: "コンボの達人", desc: "コンボ上限が +100 される", cost: 20_000_000, kind: "combo", value: 100, icon: "🔥" },
];

// ---- 転生ショップ (転生ポイントで買う永続ボーナス) ----
// valuePerLevel の意味: click/prod/golden/combo = 1 Lv あたりの加算率、offline = 1 Lv あたりの追加時間、start = 1 Lv あたりの初期コイン

export type PrestigeShopKind = "click" | "prod" | "golden" | "offline" | "combo" | "start";

export type PrestigeShopItem = {
  id: string;
  name: string;
  desc: string;
  icon: string;
  maxLevel: number;
  baseCost: number;
  costStep: number;
  kind: PrestigeShopKind;
  valuePerLevel: number;
};

export const PRESTIGE_SHOP: PrestigeShopItem[] = [
  { id: "p_click", name: "金の指", desc: "クリック威力 +50%/Lv", icon: "👆", maxLevel: 10, baseCost: 1, costStep: 1, kind: "click", valuePerLevel: 0.5 },
  { id: "p_prod", name: "黄金の歯車", desc: "全生産 +50%/Lv", icon: "⚙️", maxLevel: 10, baseCost: 1, costStep: 1, kind: "prod", valuePerLevel: 0.5 },
  { id: "p_golden", name: "幸運の星", desc: "金のボーナス出現率 +25%/Lv", icon: "⭐", maxLevel: 5, baseCost: 2, costStep: 1, kind: "golden", valuePerLevel: 0.25 },
  { id: "p_offline", name: "時の砂時計", desc: "オフライン収入の上限 +4時間/Lv", icon: "⏳", maxLevel: 5, baseCost: 2, costStep: 1, kind: "offline", valuePerLevel: 4 },
  { id: "p_combo", name: "連打の極意", desc: "コンボ上限 +50%/Lv", icon: "🥊", maxLevel: 5, baseCost: 1, costStep: 1, kind: "combo", valuePerLevel: 0.5 },
  { id: "p_start", name: "裕福な転生", desc: "転生後の初期コイン +10,000/Lv", icon: "💰", maxLevel: 5, baseCost: 1, costStep: 1, kind: "start", valuePerLevel: 10_000 },
];

/** 転生ショップの Lv に対する価格。 */
export function prestigeShopCost(item: PrestigeShopItem, level: number): number {
  return item.baseCost + item.costStep * level;
}

// ---- マイルストーン (累計獲得で自動達成・永続ボーナス) ----
// reward.value の意味: click/prod/golden/combo = 倍率、offline = 追加時間(時間)

export type MilestoneRewardKind = "click" | "prod" | "offline" | "combo" | "golden";

export type Milestone = {
  id: string;
  /** 累計獲得がこの値以上で達成 */
  target: number;
  title: string;
  desc: string;
  reward: { kind: MilestoneRewardKind; value: number };
};

export const MILESTONES: Milestone[] = [
  { id: "m_1k", target: 1_000, title: "はじめの一歩", desc: "クリック威力 +10%", reward: { kind: "click", value: 1.1 } },
  { id: "m_10k", target: 10_000, title: "小金持ち", desc: "全生産 +10%", reward: { kind: "prod", value: 1.1 } },
  { id: "m_100k", target: 100_000, title: "金の予感", desc: "金のボーナス出現率 +25%", reward: { kind: "golden", value: 1.25 } },
  { id: "m_1m", target: 1_000_000, title: "百万長者", desc: "クリック威力 +25%", reward: { kind: "click", value: 1.25 } },
  { id: "m_10m", target: 10_000_000, title: "大富豪", desc: "全生産 +25%", reward: { kind: "prod", value: 1.25 } },
  { id: "m_100m", target: 100_000_000, title: "億万長者", desc: "オフライン収入の上限 +4時間", reward: { kind: "offline", value: 4 } },
  { id: "m_1b", target: 1_000_000_000, title: "ビリオネア", desc: "クリック威力 +50%", reward: { kind: "click", value: 1.5 } },
  { id: "m_10b", target: 10_000_000_000, title: "産業王", desc: "全生産 +50%", reward: { kind: "prod", value: 1.5 } },
  { id: "m_100b", target: 100_000_000_000, title: "銀河の富豪", desc: "コンボ上限 2 倍", reward: { kind: "combo", value: 2 } },
  { id: "m_1t", target: 1_000_000_000_000, title: "兆の支配者", desc: "全生産 +100%", reward: { kind: "prod", value: 2 } },
  { id: "m_10t", target: 10_000_000_000_000, title: "次元の富豪", desc: "クリック威力 +100%", reward: { kind: "click", value: 2 } },
  { id: "m_100t", target: 100_000_000_000_000, title: "伝説の富豪", desc: "全生産 +200%", reward: { kind: "prod", value: 3 } },
];

// ---- 転生 (プレステージ) ----

/** 転生に必要な「今回の転生での累計獲得」。 */
export const PRESTIGE_MIN_TOTAL = 100_000;

/** 今回の転生での累計獲得から得られる転生ポイント。 */
export function prestigeGain(totalEarnedRun: number): number {
  if (totalEarnedRun < PRESTIGE_MIN_TOTAL) return 0;
  return Math.floor(Math.cbrt(totalEarnedRun / PRESTIGE_MIN_TOTAL));
}
