// クリッカーのコンテンツデータ (施設・強化・転生・覚醒・チャレンジ)。
// 数値バランスはすべてここで管理する。ClickerGame.tsx は表示と状態だけを担当する。
//
// ---- バランス目標 ----
// 序盤: 15クリックで最初の施設 (約30秒)。2分で作業ロボ、10分で生産ライン。
// 中盤: 30分で研究所、1〜2時間の活発プレイで初転生 (100K)。転生ごとに生産・クリック +25%。
// 終盤: 転生サイクル + 覚醒 (転生5回 & 今回の累計 1T) で成長。覚醒ごとに生産・クリック +100%。
// 金のボーナスは 60〜180 秒に 1 回 (強化で短縮)。1回の転生サイクルは 1〜3 時間を目安にする。
// 施設の価格/生産比はティアが上がるほど緩やかに悪化し、後半は転生・覚醒・相乗強化で伸ばす設計。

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
  { id: "quantumComputer", name: "量子コンピュータ", desc: "並列宇宙で同時計算する頭脳", baseCost: 200_000_000_000_000, rate: 400_000_000, growth: 1.08, icon: "🖥️", unlockAt: 150_000_000_000_000 },
  { id: "stellarEngine", name: "恒星エンジン", desc: "星そのものを動力にする", baseCost: 3_000_000_000_000_000, rate: 2_400_000_000, growth: 1.08, icon: "☀️", unlockAt: 2_000_000_000_000_000 },
  { id: "antimatter", name: "反物質工場", desc: "消滅エネルギーで稼ぐ", baseCost: 50_000_000_000_000_000, rate: 14_000_000_000, growth: 1.07, icon: "💥", unlockAt: 30_000_000_000_000_000 },
  { id: "planetMiner", name: "惑星採掘艦", desc: "惑星まるごと掘り尽くす", baseCost: 800_000_000_000_000_000, rate: 80_000_000_000, growth: 1.07, icon: "🚀", unlockAt: 500_000_000_000_000_000 },
  { id: "spaceStation", name: "宇宙ステーション", desc: "軌道上の巨大生産拠点", baseCost: 12_000_000_000_000_000_000, rate: 450_000_000_000, growth: 1.07, icon: "🛸", unlockAt: 8_000_000_000_000_000_000 },
  { id: "godRealm", name: "神の領域", desc: "神すら雇う究極の施設", baseCost: 200_000_000_000_000_000_000, rate: 2_500_000_000_000, growth: 1.06, icon: "👑", unlockAt: 100_000_000_000_000_000_000 },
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
  { id: "cosmic", name: "宇宙の指", desc: "クリックの威力 +100,000", baseCost: 5_000_000_000_000, growth: 2.3, effect: 100_000 },
  { id: "dimensional", name: "次元の指", desc: "クリックの威力 +600,000", baseCost: 1_000_000_000_000_000, growth: 2.4, effect: 600_000 },
  { id: "creation", name: "創造の指", desc: "クリックの威力 +5,000,000", baseCost: 300_000_000_000_000_000, growth: 2.5, effect: 5_000_000 },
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

// ---- 相乗強化 (ある施設の数に応じて別の施設が強くなる・1 回買い切り) ----

export type SynergyUpgrade = {
  id: string;
  /** 強化される施設 */
  genId: string;
  /** 数える施設 */
  sourceGenId: string;
  name: string;
  desc: string;
  cost: number;
  /** 対象施設の生産に source 1 個あたり加算される倍率 */
  perCount: number;
  /** 倍率の上限 */
  cap: number;
  /** source をこの個数以上所持で購入可 */
  minOwned: number;
};

export const SYNERGY_UPGRADES: SynergyUpgrade[] = [
  { id: "syn_cursor_bot", genId: "cursor", sourceGenId: "bot", name: "指とロボの連携", desc: "作業ロボ 1 個につきクリックアシスト +5% (最大 3 倍)", cost: 50_000, perCount: 0.05, cap: 3, minOwned: 5 },
  { id: "syn_factory_lab", genId: "factory", sourceGenId: "lab", name: "研究所の量産支援", desc: "研究所 1 個につき生産ライン +2% (最大 4 倍)", cost: 5_000_000, perCount: 0.02, cap: 4, minOwned: 5 },
  { id: "syn_reactor_sat", genId: "reactor", sourceGenId: "satellite", name: "衛星送電", desc: "軌道衛星 1 個につき動力炉 +3% (最大 5 倍)", cost: 500_000_000, perCount: 0.03, cap: 5, minOwned: 5 },
  { id: "syn_mine_time", genId: "mine", sourceGenId: "timeMachine", name: "未来採掘", desc: "タイムマシン 1 個につきクリプト鉱山 +2% (最大 5 倍)", cost: 50_000_000_000, perCount: 0.02, cap: 5, minOwned: 5 },
  { id: "syn_portal_hole", genId: "portal", sourceGenId: "blackHole", name: "次元吸引", desc: "ブラックホール 1 個につき異次元ポータル +4% (最大 5 倍)", cost: 5_000_000_000_000, perCount: 0.04, cap: 5, minOwned: 5 },
  { id: "syn_galaxy_dim", genId: "galaxy", sourceGenId: "dimension", name: "次元融合", desc: "次元コア 1 個につき銀河工場 +3% (最大 6 倍)", cost: 500_000_000_000_000, perCount: 0.03, cap: 6, minOwned: 5 },
  { id: "syn_quantum_stellar", genId: "quantumComputer", sourceGenId: "stellarEngine", name: "恒星演算", desc: "恒星エンジン 1 個につき量子コンピュータ +2% (最大 5 倍)", cost: 50_000_000_000_000_000, perCount: 0.02, cap: 5, minOwned: 5 },
  { id: "syn_space_god", genId: "spaceStation", sourceGenId: "godRealm", name: "神の加護", desc: "神の領域 1 個につき宇宙ステーション +5% (最大 5 倍)", cost: 5_000_000_000_000_000_000, perCount: 0.05, cap: 5, minOwned: 1 },
];

// ---- 全体強化 (1 回買い切り) ----
// value の意味: click/prod/golden = 倍率、offline = 追加時間(時間)、combo = コンボ上限の加算、clickSync = クリック威力に加算する毎秒生産の割合

export type GlobalUpgradeKind = "click" | "prod" | "offline" | "golden" | "combo" | "clickSync";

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
  { id: "g_clickSync", name: "生産連動クリック", desc: "クリック威力に毎秒生産の 1% を加算する", cost: 1_000_000_000, kind: "clickSync", value: 0.01, icon: "🔗" },
  { id: "g_prod3", name: "生産革命・改", desc: "すべての施設の生産量がさらに 3 倍になる", cost: 5_000_000_000_000, kind: "prod", value: 3, icon: "🚀" },
  { id: "g_luck2", name: "金の雨", desc: "金のボーナスの出現率がさらに 2 倍になる", cost: 100_000_000_000, kind: "golden", value: 2, icon: "🌧️" },
  { id: "g_combo2", name: "コンボマスター", desc: "コンボ上限が +200 される", cost: 500_000_000_000, kind: "combo", value: 200, icon: "💥" },
  { id: "g_off48", name: "二日留守番", desc: "オフライン収入の上限がさらに +8 時間になる", cost: 1_000_000_000_000, kind: "offline", value: 8, requires: "g_off24", icon: "🌌" },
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
  { id: "m_1q", target: 1_000_000_000_000_000, title: "千兆の富豪", desc: "全生産 +100%", reward: { kind: "prod", value: 2 } },
  { id: "m_10q", target: 10_000_000_000_000_000, title: "十千兆の富豪", desc: "クリック威力 +100%", reward: { kind: "click", value: 2 } },
  { id: "m_100q", target: 100_000_000_000_000_000, title: "百千兆の富豪", desc: "オフライン収入の上限 +8時間", reward: { kind: "offline", value: 8 } },
  { id: "m_1qi", target: 1_000_000_000_000_000_000, title: "京の富豪", desc: "全生産 +100%", reward: { kind: "prod", value: 2 } },
  { id: "m_10qi", target: 10_000_000_000_000_000_000, title: "十京の富豪", desc: "コンボ上限 2 倍", reward: { kind: "combo", value: 2 } },
  { id: "m_100qi", target: 100_000_000_000_000_000_000, title: "百京の富豪", desc: "クリック威力 +200%", reward: { kind: "click", value: 3 } },
  { id: "m_1sx", target: 1_000_000_000_000_000_000_000, title: "垓の富豪", desc: "全生産 +200%", reward: { kind: "prod", value: 3 } },
  { id: "m_10sx", target: 10_000_000_000_000_000_000_000, title: "宇宙の帝王", desc: "全生産 +200%", reward: { kind: "prod", value: 3 } },
];

// ---- 転生 (プレステージ) ----

/** 転生に必要な「今回の転生での累計獲得」。 */
export const PRESTIGE_MIN_TOTAL = 100_000;

/** 今回の転生での累計獲得から得られる転生ポイント。 */
export function prestigeGain(totalEarnedRun: number): number {
  if (totalEarnedRun < PRESTIGE_MIN_TOTAL) return 0;
  return Math.floor(Math.cbrt(totalEarnedRun / PRESTIGE_MIN_TOTAL));
}

// ---- 覚醒 (アセンション: 転生のさらに上のリセット) ----
// 解放条件: 転生 5 回以上 & 今回の転生での累計獲得 1T 以上。
// 覚醒するとコイン・施設・強化・転生回数・転生ポイントがリセットされるが、
// 覚醒回数と覚醒ポイント・転生ショップ・目標・挑戦は引き継がれる。
// 覚醒 1 回につき生産・クリックが永続で +100% される。

/** 覚醒に必要な転生回数。 */
export const ASCENSION_MIN_PRESTIGES = 5;

/** 覚醒に必要な「今回の転生での累計獲得」。 */
export const ASCENSION_MIN_TOTAL = 1_000_000_000_000;

/** 覚醒 1 回あたりの永続ボーナス (生産・クリック +100%/回)。 */
export const ASCENSION_BONUS_PER_COUNT = 1;

/** 今回の転生での累計獲得から得られる覚醒ポイント。1T → 1pt、1Qa → 10pt、1Qi → 100pt。 */
export function ascensionGain(totalEarnedRun: number): number {
  if (totalEarnedRun < ASCENSION_MIN_TOTAL) return 0;
  return Math.floor(Math.cbrt(totalEarnedRun / ASCENSION_MIN_TOTAL));
}

// ---- 覚醒ショップ (覚醒ポイントで買う永続ボーナス) ----

export type AscensionShopKind = "click" | "prod" | "golden" | "offline" | "combo" | "start";

export type AscensionShopItem = {
  id: string;
  name: string;
  desc: string;
  icon: string;
  maxLevel: number;
  baseCost: number;
  costStep: number;
  kind: AscensionShopKind;
  valuePerLevel: number;
};

export const ASCENSION_SHOP: AscensionShopItem[] = [
  { id: "a_prod", name: "覚醒の歯車", desc: "全生産 +100%/Lv", icon: "⚙️", maxLevel: 10, baseCost: 1, costStep: 1, kind: "prod", valuePerLevel: 1 },
  { id: "a_click", name: "覚醒の指", desc: "クリック威力 +100%/Lv", icon: "👆", maxLevel: 10, baseCost: 1, costStep: 1, kind: "click", valuePerLevel: 1 },
  { id: "a_golden", name: "金の雨雲", desc: "金のボーナス出現率 +50%/Lv", icon: "🌧️", maxLevel: 5, baseCost: 2, costStep: 1, kind: "golden", valuePerLevel: 0.5 },
  { id: "a_offline", name: "時間の支配者", desc: "オフライン収入の上限 +8時間/Lv", icon: "⏳", maxLevel: 5, baseCost: 2, costStep: 1, kind: "offline", valuePerLevel: 8 },
  { id: "a_combo", name: "無限連打", desc: "コンボ上限 +100%/Lv", icon: "🥊", maxLevel: 5, baseCost: 1, costStep: 1, kind: "combo", valuePerLevel: 1 },
  { id: "a_start", name: "覚醒の富", desc: "覚醒後の初期コイン +1,000,000/Lv", icon: "💰", maxLevel: 5, baseCost: 1, costStep: 1, kind: "start", valuePerLevel: 1_000_000 },
];

/** 覚醒ショップの Lv に対する価格。 */
export function ascensionShopCost(item: AscensionShopItem, level: number): number {
  return item.baseCost + item.costStep * level;
}

// ---- 挑戦 (チャレンジ: 条件達成で永続ボーナス) ----
// kind の意味: clicksInMinute = 60 秒以内のクリック数、totalClicks = 総クリック数、
// gens = 施設の合計所持数、golden = 金のボーナス獲得回数、combo = 最高コンボ、
// prestiges = 転生回数、perSecond = 最高毎秒生産、clickPower = 最高クリック威力、totalEarned = 累計獲得

export type ChallengeKind =
  | "clicksInMinute"
  | "totalClicks"
  | "gens"
  | "golden"
  | "combo"
  | "prestiges"
  | "perSecond"
  | "clickPower"
  | "totalEarned";

export type Challenge = {
  id: string;
  title: string;
  desc: string;
  icon: string;
  kind: ChallengeKind;
  target: number;
  reward: { kind: MilestoneRewardKind; value: number };
};

export const CHALLENGES: Challenge[] = [
  { id: "c_click50", title: "連打入門", desc: "1分間で50回クリックする", icon: "👆", kind: "clicksInMinute", target: 50, reward: { kind: "click", value: 1.1 } },
  { id: "c_click100", title: "連打マスター", desc: "1分間で100回クリックする", icon: "⚡", kind: "clicksInMinute", target: 100, reward: { kind: "click", value: 1.25 } },
  { id: "c_clicks1k", title: "千回クリック", desc: "総クリック数 1,000回", icon: "🖱️", kind: "totalClicks", target: 1_000, reward: { kind: "prod", value: 1.1 } },
  { id: "c_clicks10k", title: "万回クリック", desc: "総クリック数 10,000回", icon: "💪", kind: "totalClicks", target: 10_000, reward: { kind: "prod", value: 1.25 } },
  { id: "c_gens50", title: "工場長", desc: "施設を合計50個買う", icon: "🏭", kind: "gens", target: 50, reward: { kind: "prod", value: 1.1 } },
  { id: "c_gens200", title: "産業王", desc: "施設を合計200個買う", icon: "🏗️", kind: "gens", target: 200, reward: { kind: "prod", value: 1.25 } },
  { id: "c_golden5", title: "金のハンター", desc: "金のボーナスを5回獲得する", icon: "🌟", kind: "golden", target: 5, reward: { kind: "golden", value: 1.25 } },
  { id: "c_combo50", title: "コンボ50", desc: "コンボ x50 を達成する", icon: "🔥", kind: "combo", target: 50, reward: { kind: "combo", value: 1.5 } },
  { id: "c_prestige1", title: "転生者", desc: "初めて転生する", icon: "🔄", kind: "prestiges", target: 1, reward: { kind: "click", value: 1.25 } },
  { id: "c_prestige5", title: "転生の達人", desc: "転生を5回する", icon: "👑", kind: "prestiges", target: 5, reward: { kind: "prod", value: 1.5 } },
  { id: "c_ps100k", title: "秒速十万", desc: "毎秒生産 100,000 を達成する", icon: "🚀", kind: "perSecond", target: 100_000, reward: { kind: "prod", value: 1.25 } },
  { id: "c_clickpower1m", title: "神の拳", desc: "クリック威力 1,000,000 を達成する", icon: "🥊", kind: "clickPower", target: 1_000_000, reward: { kind: "click", value: 1.5 } },
];

// ---- デイリーボーナス ----

/** デイリーボーナスの最低額 (コイン)。 */
export const DAILY_BASE_MIN = 1_000;

/**
 * デイリーボーナス。1時間ぶんの生産 (最低 1,000) × 連続日数ボーナス。
 * 7日連続 (14日・21日…) の日は転生ポイント +1 も付く。
 * streak には受け取り後の新しい連続日数を渡すこと。
 */
export function dailyReward(perSecond: number, streak: number): { coins: number; prestigeBonus: number } {
  const coins = Math.max(perSecond * 3600, DAILY_BASE_MIN) * (1 + 0.1 * Math.min(streak, 10));
  return { coins, prestigeBonus: streak > 0 && streak % 7 === 0 ? 1 : 0 };
}

// ---- 施設レベル (v4) ----
// 施設ごとに Lv.1〜10 まで強化でき、1 Lv あたりその施設の生産 +15%。
// レベルアップ費用は基本価格の 10 倍 × (次のレベル)。
// 例: クリックアシスト (基本 15) は Lv.1 が 150、Lv.10 が 1,500。

/** 施設レベルの上限。 */
export const GEN_LEVEL_MAX = 10;

/** 施設レベル 1 あたりのその施設の生産ボーナス (+15%/Lv)。 */
export const GEN_LEVEL_BONUS = 0.15;

/** 施設を level → level+1 に上げる費用。 */
export function genLevelCost(g: Generator, level: number): number {
  return g.baseCost * 10 * (level + 1);
}

// ---- コインスキン (v4, 見た目のみ・生産には影響しない) ----
// 解放条件は累計獲得。解放状態は累計獲得から計算し、選んだスキンだけをセーブする。

export type CoinSkin = {
  id: string;
  name: string;
  desc: string;
  emoji: string;
  /** 累計獲得がこの値以上で解放 */
  unlockAt: number;
  /** コイン本体のグラデーション (Tailwind クラス) */
  gradient: string;
  ring: string;
  ringDashed: string;
  text: string;
  subText: string;
};

export const COIN_SKINS: CoinSkin[] = [
  { id: "copper", name: "銅のコイン", desc: "はじめから使える素朴なコイン", emoji: "🥉", unlockAt: 0, gradient: "from-amber-400 via-orange-600 to-amber-800", ring: "border-white/60", ringDashed: "border-white/40", text: "text-orange-900", subText: "text-orange-800/80" },
  { id: "silver", name: "銀のコイン", desc: "累計 10,000 コインで解放", emoji: "🥈", unlockAt: 10_000, gradient: "from-slate-100 via-slate-300 to-slate-500", ring: "border-white/60", ringDashed: "border-white/40", text: "text-slate-800", subText: "text-slate-700/80" },
  { id: "gold", name: "金のコイン", desc: "累計 1,000,000 コインで解放", emoji: "🥇", unlockAt: 1_000_000, gradient: "from-yellow-200 via-amber-400 to-yellow-600", ring: "border-white/60", ringDashed: "border-white/40", text: "text-amber-900", subText: "text-amber-800/80" },
  { id: "platinum", name: "プラチナのコイン", desc: "累計 100,000,000 コインで解放", emoji: "💠", unlockAt: 100_000_000, gradient: "from-cyan-100 via-cyan-300 to-blue-500", ring: "border-white/60", ringDashed: "border-white/40", text: "text-cyan-900", subText: "text-cyan-800/80" },
  { id: "diamond", name: "ダイヤのコイン", desc: "累計 10,000,000,000 コインで解放", emoji: "💎", unlockAt: 10_000_000_000, gradient: "from-sky-100 via-sky-300 to-indigo-500", ring: "border-white/60", ringDashed: "border-white/40", text: "text-indigo-900", subText: "text-indigo-800/80" },
  { id: "rainbow", name: "虹のコイン", desc: "累計 1,000,000,000,000 コインで解放", emoji: "🌈", unlockAt: 1_000_000_000_000, gradient: "from-pink-400 via-amber-300 to-sky-400", ring: "border-white/60", ringDashed: "border-white/40", text: "text-slate-900", subText: "text-slate-800/80" },
];

// ---- 称号 (v4, 実績から計算・セーブ不要) ----
// 配列は弱い順に並べる。現在の称号は、条件を満たすもののうち一番強いもの。

export type TitleKind = "totalEarned" | "prestiges" | "ascensions";

export type Title = {
  id: string;
  name: string;
  desc: string;
  kind: TitleKind;
  target: number;
};

export const TITLES: Title[] = [
  { id: "t_apprentice", name: "見習い", desc: "はじめたばかりの証", kind: "totalEarned", target: 0 },
  { id: "t_collector", name: "コイン集め", desc: "累計 10,000 コインを稼いだ証", kind: "totalEarned", target: 10_000 },
  { id: "t_craftsman", name: "職人", desc: "累計 1,000,000 コインを稼いだ証", kind: "totalEarned", target: 1_000_000 },
  { id: "t_reborn", name: "転生者", desc: "初めて転生した証", kind: "prestiges", target: 1 },
  { id: "t_millionaire", name: "億万長者", desc: "累計 100,000,000 コインを稼いだ証", kind: "totalEarned", target: 100_000_000 },
  { id: "t_rebirth_master", name: "転生の達人", desc: "転生を 5 回した証", kind: "prestiges", target: 5 },
  { id: "t_legend", name: "伝説の富豪", desc: "累計 10,000,000,000 コインを稼いだ証", kind: "totalEarned", target: 10_000_000_000 },
  { id: "t_awakened", name: "覚醒者", desc: "初めて覚醒した証", kind: "ascensions", target: 1 },
  { id: "t_god", name: "神", desc: "覚醒を 3 回した証", kind: "ascensions", target: 3 },
];

/** 称号の解放条件を満たしているか。 */
export function titleUnlocked(t: Title, totalEarned: number, prestiges: number, ascensions: number): boolean {
  const v = t.kind === "totalEarned" ? totalEarned : t.kind === "prestiges" ? prestiges : ascensions;
  return v >= t.target;
}

/** 現在の称号 (条件を満たすもののうち一番強いもの)。 */
export function currentTitle(totalEarned: number, prestiges: number, ascensions: number): Title {
  let cur = TITLES[0];
  for (const t of TITLES) if (titleUnlocked(t, totalEarned, prestiges, ascensions)) cur = t;
  return cur;
}
