// クリッカーのコンテンツデータ (施設・強化・転生・覚醒・チャレンジ)。
// 数値バランスはすべてここで管理する。ClickerGame.tsx は表示と状態だけを担当する。
//
// ---- バランス目標 (2026-11-17 調整: 増えやすすぎたため成長を鈍化) ----
// 序盤: 15クリックで最初の施設 (約30秒)。2分で作業ロボ、10分で生産ライン。
// 中盤: 30分で研究所、3〜6時間の活発プレイで初転生 (1M)。転生ごとに生産・クリック +20%。
// 終盤: 転生サイクル + 覚醒 (転生5回 & 今回の累計 1T) で成長。覚醒ごとに生産・クリック +100%。
// 金のボーナスは 60〜180 秒に 1 回 (強化で短縮)。1回の転生サイクルは 1〜3 時間を目安にする。
// 施設のコスト倍率を上げ (序盤 1.17・中盤 1.14〜1.15・終盤 1.12)、まとめ買いが雪だるま式に
// 膨らみにくくした。施設レベルの 1 Lv あたりのボーナスも下げ (15/25/40/50% → 10/18/28/38%)、
// レベル上げ費用も 10 倍 → 15 倍にして、育成の伸びを緩やかにした。序盤の最初の 1 個の値段は変えていない。
// 2026-11-27 調整 (増えやすすぎたためさらに鈍化):
// - 全施設の生産レートを半減 (0.1 → 0.05 など全40施設)。
// - 序盤コスト倍率 1.17/1.16 → 1.25、産業 1.15/1.14 → 1.22、グローブ 1.6 → 1.9。
// - 挑戦 c_allLv10 は「所持している全施設」だと新しい施設を買うたびに 0 に戻り、
//   全40施設では総費用 4e49 コインで事実上クリア不可能だったため、
//   はじめの4施設 (はじめの一歩カテゴリ) に固定した (kind: allGenLevelEarly)。
// 序盤の施設・クリック強化の値段と 1 クリック = 1 の初期値は変えていない。
// - 初転生に必要な今回の累計 100K → 1M (10倍)。
// - 転生/覚醒ポイントは立方根 → 4乗根に (1T の稼ぎで転生 216pt → 32pt)。
// - 転生/覚醒ショップの価格は線形 → 三角数に (全MAX 615pt → 1,995pt / 595pt → 1,965pt)。
// 序盤の施設・クリック強化の値段と 1 クリック = 1 の初期値は変えていない。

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
  /** 施設の分類 (表示のグループ分け用) */
  category: string;
};

/** 施設の分類 (表示順)。 */
export const GEN_CATEGORIES: { id: string; name: string; desc: string }[] = [
  { id: "early", name: "はじめの一歩", desc: "最初の施設たち" },
  { id: "industry", name: "産業", desc: "工場とエネルギー" },
  { id: "space", name: "宇宙", desc: "宇宙規模の生産" },
  { id: "myth", name: "神話", desc: "神々の領域" },
  { id: "transcend", name: "超越", desc: "世界の理を超えた施設" },
  { id: "ultimate", name: "究極", desc: "すべての果ての施設" },
];

export const GENERATORS: Generator[] = [
  { id: "cursor", name: "クリックアシスト", desc: "自動で連打してくれる指", baseCost: 15, rate: 0.05, growth: 1.25, icon: "👆", unlockAt: 0, category: "early" },
  { id: "bot", name: "作業ロボ", desc: "休まずクリックする小型ロボ", baseCost: 100, rate: 0.5, growth: 1.25, icon: "🤖", unlockAt: 50, category: "early" },
  { id: "factory", name: "生産ライン", desc: "クリックを量産する工場", baseCost: 1_100, rate: 4, growth: 1.25, icon: "🏭", unlockAt: 500, category: "early" },
  { id: "lab", name: "研究所", desc: "効率を最適化する頭脳集団", baseCost: 12_000, rate: 23.5, growth: 1.25, icon: "🔬", unlockAt: 6_000, category: "early" },
  { id: "reactor", name: "動力炉", desc: "桁違いのエネルギー", baseCost: 130_000, rate: 130, growth: 1.22, icon: "⚛️", unlockAt: 70_000, category: "industry" },
  { id: "satellite", name: "軌道衛星", desc: "宇宙からクリックを降らせる", baseCost: 1_400_000, rate: 700, growth: 1.22, icon: "🛰️", unlockAt: 800_000, category: "industry" },
  { id: "mine", name: "クリプト鉱山", desc: "コインを掘り出す深い鉱山", baseCost: 20_000_000, rate: 3_900, growth: 1.22, icon: "⛏️", unlockAt: 12_000_000, category: "industry" },
  { id: "timeMachine", name: "タイムマシン", desc: "未来のコインを先取りする", baseCost: 330_000_000, rate: 22_000, growth: 1.22, icon: "⏰", unlockAt: 200_000_000, category: "industry" },
  { id: "portal", name: "異次元ポータル", desc: "別次元からコインを呼び寄せる", baseCost: 5_100_000_000, rate: 130_000, growth: 1.14, icon: "🌀", unlockAt: 3_000_000_000, category: "space" },
  { id: "blackHole", name: "ブラックホール", desc: "すべてを吸い込んでコインに変える", baseCost: 75_000_000_000, rate: 800_000, growth: 1.13, icon: "🌌", unlockAt: 50_000_000_000, category: "space" },
  { id: "galaxy", name: "銀河工場", desc: "銀河まるごと生産ライン", baseCost: 1_000_000_000_000, rate: 5_000_000, growth: 1.13, icon: "🌠", unlockAt: 700_000_000_000, category: "space" },
  { id: "dimension", name: "次元コア", desc: "次元そのものを動力源にする", baseCost: 14_000_000_000_000, rate: 32_500_000, growth: 1.13, icon: "💠", unlockAt: 10_000_000_000_000, category: "space" },
  { id: "quantumComputer", name: "量子コンピュータ", desc: "並列宇宙で同時計算する頭脳", baseCost: 200_000_000_000_000, rate: 200_000_000, growth: 1.13, icon: "🖥️", unlockAt: 150_000_000_000_000, category: "space" },
  { id: "stellarEngine", name: "恒星エンジン", desc: "星そのものを動力にする", baseCost: 3_000_000_000_000_000, rate: 1_200_000_000, growth: 1.13, icon: "☀️", unlockAt: 2_000_000_000_000_000, category: "space" },
  { id: "antimatter", name: "反物質工場", desc: "消滅エネルギーで稼ぐ", baseCost: 50_000_000_000_000_000, rate: 7_000_000_000, growth: 1.12, icon: "💥", unlockAt: 30_000_000_000_000_000, category: "space" },
  { id: "planetMiner", name: "惑星採掘艦", desc: "惑星まるごと掘り尽くす", baseCost: 800_000_000_000_000_000, rate: 40_000_000_000, growth: 1.12, icon: "🚀", unlockAt: 500_000_000_000_000_000, category: "space" },
  { id: "spaceStation", name: "宇宙ステーション", desc: "軌道上の巨大生産拠点", baseCost: 12_000_000_000_000_000_000, rate: 225_000_000_000, growth: 1.12, icon: "🛸", unlockAt: 8_000_000_000_000_000_000, category: "space" },
  { id: "godRealm", name: "神の領域", desc: "神すら雇う究極の施設", baseCost: 200_000_000_000_000_000_000, rate: 1_250_000_000_000, growth: 1.12, icon: "👑", unlockAt: 100_000_000_000_000_000_000, category: "myth" },
  { id: "creationFurnace", name: "創造の炉", desc: "無からコインを生み出す炉", baseCost: 3_000_000_000_000_000_000_000, rate: 4_500_000_000_000, growth: 1.12, icon: "🔥", unlockAt: 1_500_000_000_000_000_000_000, category: "myth" },
  { id: "cosmicEgg", name: "宇宙卵", desc: "宇宙そのものが生まれる卵", baseCost: 50_000_000_000_000_000_000_000, rate: 25_000_000_000_000, growth: 1.12, icon: "🥚", unlockAt: 30_000_000_000_000_000_000_000, category: "myth" },
  { id: "timeCrystal", name: "時の結晶", desc: "時間そのものを結晶化した鉱石", baseCost: 800_000_000_000_000_000_000_000, rate: 150_000_000_000_000, growth: 1.12, icon: "🔮", unlockAt: 500_000_000_000_000_000_000_000, category: "myth" },
  { id: "fateWheel", name: "運命の糸車", desc: "運命を紡いでコインに変える", baseCost: 12_000_000_000_000_000_000_000_000, rate: 800_000_000_000_000, growth: 1.12, icon: "🎡", unlockAt: 8_000_000_000_000_000_000_000_000, category: "myth" },
  { id: "infiniteCorridor", name: "無限回廊", desc: "終わりのない回廊の先にある富", baseCost: 200_000_000_000_000_000_000_000_000, rate: 4_500_000_000_000_000, growth: 1.12, icon: "♾️", unlockAt: 120_000_000_000_000_000_000_000_000, category: "myth" },
  { id: "omniscientArchive", name: "全知の書庫", desc: "すべての知識がコインになる場所", baseCost: 3_000_000_000_000_000_000_000_000_000, rate: 25_000_000_000_000_000, growth: 1.12, icon: "📚", unlockAt: 2_000_000_000_000_000_000_000_000_000, category: "myth" },
  // 超終盤の施設 (v6・コストと生産の比はあえて悪化させて終盤を長持ちさせる)
  { id: "parallelWorkshop", name: "並列宇宙工房", desc: "無数の宇宙で同時生産する工房", baseCost: 50_000_000_000_000_000_000_000_000_000, rate: 350_000_000_000_000_000, growth: 1.12, icon: "🪐", unlockAt: 30_000_000_000_000_000_000_000_000_000, category: "transcend" },
  { id: "causalityEditor", name: "因果律編集室", desc: "原因と結果を書き換えて稼ぐ", baseCost: 800_000_000_000_000_000_000_000_000_000, rate: 2_000_000_000_000_000_000, growth: 1.12, icon: "🧬", unlockAt: 500_000_000_000_000_000_000_000_000_000, category: "transcend" },
  { id: "conceptForge", name: "概念鍛冶場", desc: "アイデアそのものを鍛えてコインにする", baseCost: 12_000_000_000_000_000_000_000_000_000_000, rate: 11_000_000_000_000_000_000, growth: 1.12, icon: "⚒️", unlockAt: 8_000_000_000_000_000_000_000_000_000_000, category: "transcend" },
  { id: "dreamFarm", name: "夢境農園", desc: "夢の中で育てた富を収穫する", baseCost: 200_000_000_000_000_000_000_000_000_000_000, rate: 60_000_000_000_000_000_000, growth: 1.12, icon: "🌙", unlockAt: 120_000_000_000_000_000_000_000_000_000_000, category: "transcend" },
  { id: "primordialCradle", name: "始原のゆりかご", desc: "すべての始まりを育てるゆりかご", baseCost: 3_000_000_000_000_000_000_000_000_000_000_000, rate: 325_000_000_000_000_000_000, growth: 1.12, icon: "🐣", unlockAt: 2_000_000_000_000_000_000_000_000_000_000_000, category: "transcend" },
  { id: "altarOfTruth", name: "真理の祭壇", desc: "真理そのものを捧げてコインを得る", baseCost: 50_000_000_000_000_000_000_000_000_000_000_000, rate: 1.8e21, growth: 1.12, icon: "⛩️", unlockAt: 30_000_000_000_000_000_000_000_000_000_000_000, category: "transcend" },
  // v7: さらに先の施設 (コスト ×16・生産 ×6.5 前後の v6 末尾の曲線を継続。比はあえて緩やかに悪化)
  { id: "starNursery", name: "星のゆりかご", desc: "生まれたての星を育てて稼ぐ", baseCost: 8e35, rate: 1.1e22, growth: 1.12, icon: "🌟", unlockAt: 5e35, category: "ultimate" },
  { id: "nebulaLoom", name: "星雲織機", desc: "星雲を織ってコインに変える", baseCost: 1.3e37, rate: 7e22, growth: 1.12, icon: "🎇", unlockAt: 8e36, category: "ultimate" },
  { id: "gravityWell", name: "重力井戸", desc: "重力で富を引き寄せる井戸", baseCost: 2e38, rate: 4.5e23, growth: 1.12, icon: "🕳️", unlockAt: 1.2e38, category: "ultimate" },
  { id: "echoChamber", name: "残響の間", desc: "富の残響がいつまでも響く部屋", baseCost: 3.2e39, rate: 2.9e24, growth: 1.12, icon: "🔊", unlockAt: 2e39, category: "ultimate" },
  { id: "mirrorWorld", name: "鏡の世界", desc: "鏡の向こうの自分も働く世界", baseCost: 5e40, rate: 1.8e25, growth: 1.12, icon: "🪞", unlockAt: 3e40, category: "ultimate" },
  { id: "songOfCreation", name: "創造の歌", desc: "歌うたびにコインが生まれる旋律", baseCost: 8e41, rate: 1.2e26, growth: 1.12, icon: "🎶", unlockAt: 5e41, category: "ultimate" },
  { id: "libraryOfFate", name: "運命図書館", desc: "すべての運命が記録された書庫", baseCost: 1.3e43, rate: 7.5e26, growth: 1.12, icon: "📖", unlockAt: 8e42, category: "ultimate" },
  { id: "eternalThrone", name: "永遠の玉座", desc: "永遠に君臨する富の玉座", baseCost: 2e44, rate: 4.7e27, growth: 1.12, icon: "⚜️", unlockAt: 1.2e44, category: "ultimate" },
  { id: "originSeed", name: "起源の種", desc: "すべての始まりを宿す種", baseCost: 3.2e45, rate: 3e28, growth: 1.12, icon: "🌰", unlockAt: 2e45, category: "ultimate" },
  { id: "oneAboveAll", name: "全ての上の者", desc: "すべての上に立つ究極の存在", baseCost: 5e46, rate: 1.9e29, growth: 1.12, icon: "💫", unlockAt: 3e46, category: "ultimate" },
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
  { id: "glove", name: "強化グローブ", desc: "クリックの威力 +1", baseCost: 50, growth: 1.9, effect: 1 },
  { id: "mouse", name: "高精度マウス", desc: "クリックの威力 +5", baseCost: 2_500, growth: 1.7, effect: 5 },
  { id: "ai", name: "予測アシスト", desc: "クリックの威力 +25", baseCost: 80_000, growth: 1.8, effect: 25 },
  { id: "hammer", name: "パワーハンマー", desc: "クリックの威力 +100", baseCost: 1_500_000, growth: 1.9, effect: 100 },
  { id: "laser", name: "レーザーフィンガー", desc: "クリックの威力 +500", baseCost: 40_000_000, growth: 2.0, effect: 500 },
  { id: "quantum", name: "量子フィンガー", desc: "クリックの威力 +2,500", baseCost: 1_000_000_000, growth: 2.1, effect: 2_500 },
  { id: "godFinger", name: "神の指", desc: "クリックの威力 +15,000", baseCost: 30_000_000_000, growth: 2.2, effect: 15_000 },
  { id: "cosmic", name: "宇宙の指", desc: "クリックの威力 +100,000", baseCost: 5_000_000_000_000, growth: 2.3, effect: 100_000 },
  { id: "dimensional", name: "次元の指", desc: "クリックの威力 +600,000", baseCost: 1_000_000_000_000_000, growth: 2.4, effect: 600_000 },
  { id: "creation", name: "創造の指", desc: "クリックの威力 +5,000,000", baseCost: 300_000_000_000_000_000, growth: 2.5, effect: 5_000_000 },
  { id: "infinite", name: "無限の指", desc: "クリックの威力 +30,000,000", baseCost: 1_000_000_000_000_000_000_000, growth: 2.6, effect: 30_000_000 },
  { id: "creationHand", name: "創造の手", desc: "クリックの威力 +200,000,000", baseCost: 100_000_000_000_000_000_000_000, growth: 2.7, effect: 200_000_000 },
  { id: "godHand", name: "神々の手", desc: "クリックの威力 +1,000,000,000", baseCost: 100_000_000_000_000_000_000_000_000, growth: 2.8, effect: 1_000_000_000 },
  { id: "bigBang", name: "ビッグバンの指", desc: "クリックの威力 +10,000,000,000", baseCost: 100_000_000_000_000_000_000_000_000_000, growth: 2.9, effect: 10_000_000_000 },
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
      cost: g.baseCost * 40,
      mult: 2,
      minOwned: 10,
    });
    list.push({
      id: `${g.id}_up2`,
      genId: g.id,
      name: `${g.name}の超効率化`,
      desc: `${g.name}の生産量がさらに 2 倍になる`,
      cost: g.baseCost * 500,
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
  { id: "syn_creation_egg", genId: "creationFurnace", sourceGenId: "cosmicEgg", name: "宇宙孵化", desc: "宇宙卵 1 個につき創造の炉 +5% (最大 5 倍)", cost: 1_000_000_000_000_000_000_000, perCount: 0.05, cap: 5, minOwned: 5 },
  { id: "syn_time_fate", genId: "timeCrystal", sourceGenId: "fateWheel", name: "運命の時", desc: "運命の糸車 1 個につき時の結晶 +3% (最大 6 倍)", cost: 300_000_000_000_000_000_000_000, perCount: 0.03, cap: 6, minOwned: 5 },
  { id: "syn_infinite_archive", genId: "infiniteCorridor", sourceGenId: "omniscientArchive", name: "全知の回廊", desc: "全知の書庫 1 個につき無限回廊 +4% (最大 6 倍)", cost: 70_000_000_000_000_000_000_000_000, perCount: 0.04, cap: 6, minOwned: 5 },
  // v6: 新施設同士の組み合わせ
  { id: "syn_parallel_concept", genId: "parallelWorkshop", sourceGenId: "conceptForge", name: "並列概念", desc: "概念鍛冶場 1 個につき並列宇宙工房 +3% (最大 5 倍)", cost: 5_000_000_000_000_000_000_000_000_000_000, perCount: 0.03, cap: 5, minOwned: 5 },
  { id: "syn_causality_primordial", genId: "causalityEditor", sourceGenId: "primordialCradle", name: "始原の因果", desc: "始原のゆりかご 1 個につき因果律編集室 +3% (最大 5 倍)", cost: 50_000_000_000_000_000_000_000_000_000_000, perCount: 0.03, cap: 5, minOwned: 5 },
  { id: "syn_dream_altar", genId: "dreamFarm", sourceGenId: "altarOfTruth", name: "夢の真理", desc: "真理の祭壇 1 個につき夢境農園 +4% (最大 5 倍)", cost: 5_000_000_000_000_000_000_000_000_000_000_000, perCount: 0.04, cap: 5, minOwned: 5 },
  // v7: 新施設同士の組み合わせ
  { id: "syn_star_nebula", genId: "starNursery", sourceGenId: "nebulaLoom", name: "星雲のゆりかご", desc: "星雲織機 1 個につき星のゆりかご +3% (最大 5 倍)", cost: 5e36, perCount: 0.03, cap: 5, minOwned: 5 },
  { id: "syn_gravity_echo", genId: "gravityWell", sourceGenId: "echoChamber", name: "重力の残響", desc: "残響の間 1 個につき重力井戸 +3% (最大 5 倍)", cost: 5e39, perCount: 0.03, cap: 5, minOwned: 5 },
  { id: "syn_mirror_song", genId: "mirrorWorld", sourceGenId: "songOfCreation", name: "鏡の歌声", desc: "創造の歌 1 個につき鏡の世界 +4% (最大 5 倍)", cost: 5e42, perCount: 0.04, cap: 5, minOwned: 5 },
  { id: "syn_library_throne", genId: "libraryOfFate", sourceGenId: "eternalThrone", name: "永遠の運命", desc: "永遠の玉座 1 個につき運命図書館 +3% (最大 6 倍)", cost: 5e45, perCount: 0.03, cap: 6, minOwned: 5 },
  { id: "syn_origin_one", genId: "originSeed", sourceGenId: "oneAboveAll", name: "起源の頂点", desc: "全ての上の者 1 個につき起源の種 +4% (最大 5 倍)", cost: 5e48, perCount: 0.04, cap: 5, minOwned: 5 },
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
  { id: "g_prod4", name: "生産革命・極", desc: "すべての施設の生産量がさらに 3 倍になる", cost: 1_000_000_000_000_000, kind: "prod", value: 3, requires: "g_prod3", icon: "💠" },
  { id: "g_click10", name: "神速クリック", desc: "クリック威力がさらに 10 倍になる", cost: 10_000_000_000_000_000, kind: "click", value: 10, icon: "🖐️" },
  { id: "g_off96", name: "四日留守番", desc: "オフライン収入の上限がさらに +16 時間になる", cost: 10_000_000_000_000_000, kind: "offline", value: 16, requires: "g_off48", icon: "🗓️" },
  { id: "g_clickSync2", name: "生産連動クリック・改", desc: "クリック威力に加算する毎秒生産の割合が +2% される", cost: 100_000_000_000_000_000, kind: "clickSync", value: 0.02, requires: "g_clickSync", icon: "⛓️" },
];

// ---- 転生ショップ (転生ポイントで買う永続ボーナス) ----
// valuePerLevel の意味: click/prod/golden/combo = 1 Lv あたりの加算率、offline = 1 Lv あたりの追加時間、start = 1 Lv あたりの初期コイン

export type PrestigeShopKind = "click" | "prod" | "golden" | "offline" | "combo" | "start" | "crit" | "critMult";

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
  { id: "p_click", name: "金の指", desc: "クリック威力 +50%/Lv", icon: "👆", maxLevel: 15, baseCost: 1, costStep: 1, kind: "click", valuePerLevel: 0.5 },
  { id: "p_prod", name: "黄金の歯車", desc: "全生産 +50%/Lv", icon: "⚙️", maxLevel: 15, baseCost: 1, costStep: 1, kind: "prod", valuePerLevel: 0.5 },
  { id: "p_golden", name: "幸運の星", desc: "金のボーナス出現率 +25%/Lv", icon: "⭐", maxLevel: 5, baseCost: 2, costStep: 1, kind: "golden", valuePerLevel: 0.25 },
  { id: "p_offline", name: "時の砂時計", desc: "オフライン収入の上限 +4時間/Lv", icon: "⏳", maxLevel: 5, baseCost: 2, costStep: 1, kind: "offline", valuePerLevel: 4 },
  { id: "p_combo", name: "連打の極意", desc: "コンボ上限 +50%/Lv", icon: "🥊", maxLevel: 5, baseCost: 1, costStep: 1, kind: "combo", valuePerLevel: 0.5 },
  { id: "p_start", name: "裕福な転生", desc: "転生後の初期コイン +10,000/Lv", icon: "💰", maxLevel: 5, baseCost: 1, costStep: 1, kind: "start", valuePerLevel: 10_000 },
  { id: "p_crit", name: "急所の極意", desc: "クリティカル率 +2%/Lv", icon: "🎯", maxLevel: 5, baseCost: 2, costStep: 1, kind: "crit", valuePerLevel: 0.02 },
  { id: "p_click2", name: "銀の指", desc: "クリック威力 +25%/Lv", icon: "🥈", maxLevel: 10, baseCost: 1, costStep: 1, kind: "click", valuePerLevel: 0.25 },
  { id: "p_prod2", name: "銀の歯車", desc: "全生産 +25%/Lv", icon: "⚙️", maxLevel: 10, baseCost: 1, costStep: 1, kind: "prod", valuePerLevel: 0.25 },
  { id: "p_critMult", name: "会心の一撃", desc: "クリティカル倍率 +2倍/Lv", icon: "💥", maxLevel: 5, baseCost: 2, costStep: 1, kind: "critMult", valuePerLevel: 2 },
  // v6
  { id: "p_offline2", name: "時の大砂時計", desc: "オフライン収入の上限 +8時間/Lv", icon: "⏳", maxLevel: 5, baseCost: 3, costStep: 1, kind: "offline", valuePerLevel: 8 },
  { id: "p_crit2", name: "銀の照準", desc: "クリティカル率 +1%/Lv", icon: "🎯", maxLevel: 10, baseCost: 1, costStep: 1, kind: "crit", valuePerLevel: 0.01 },
  { id: "p_start2", name: "富豪の転生", desc: "転生後の初期コイン +100,000/Lv", icon: "💰", maxLevel: 5, baseCost: 2, costStep: 1, kind: "start", valuePerLevel: 100_000 },
  // v7 (控えめな効果)
  { id: "p_golden2", name: "銀の星", desc: "金のボーナス出現率 +15%/Lv", icon: "⭐", maxLevel: 5, baseCost: 2, costStep: 1, kind: "golden", valuePerLevel: 0.15 },
  { id: "p_combo2", name: "連打の心得", desc: "コンボ上限 +25%/Lv", icon: "🥊", maxLevel: 5, baseCost: 1, costStep: 1, kind: "combo", valuePerLevel: 0.25 },
  { id: "p_offline3", name: "時の小砂時計", desc: "オフライン収入の上限 +2時間/Lv", icon: "⏳", maxLevel: 5, baseCost: 2, costStep: 1, kind: "offline", valuePerLevel: 2 },
];

/** 転生ショップの Lv に対する価格。
 * 2026-11-19: 線形 (base + step×Lv) → 三角数 (base + step×Lv(Lv+1)/2) に。
 * Lv が上がるほど次の 1 Lv が重くなる。p_click (最大15) は全MAXで 120pt → 575pt、
 * ショップ全体では 615pt → 1,995pt になる。 */
export function prestigeShopCost(item: PrestigeShopItem, level: number): number {
  return item.baseCost + item.costStep * ((level * (level + 1)) / 2);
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
  { id: "m_2_5k", target: 2_500, title: "コイン集め上手", desc: "全生産 +5%", reward: { kind: "prod", value: 1.05 } },
  { id: "m_10k", target: 10_000, title: "小金持ち", desc: "全生産 +10%", reward: { kind: "prod", value: 1.1 } },
  { id: "m_25k", target: 25_000, title: "貯金箱いっぱい", desc: "クリック威力 +10%", reward: { kind: "click", value: 1.1 } },
  { id: "m_100k", target: 100_000, title: "金の予感", desc: "金のボーナス出現率 +25%", reward: { kind: "golden", value: 1.25 } },
  { id: "m_250k", target: 250_000, title: "金ピカ見習い", desc: "全生産 +10%", reward: { kind: "prod", value: 1.1 } },
  { id: "m_1m", target: 1_000_000, title: "百万長者", desc: "クリック威力 +25%", reward: { kind: "click", value: 1.25 } },
  { id: "m_2_5m", target: 2_500_000, title: "百万長者の卵", desc: "金のボーナス出現率 +10%", reward: { kind: "golden", value: 1.1 } },
  { id: "m_10m", target: 10_000_000, title: "大富豪", desc: "全生産 +25%", reward: { kind: "prod", value: 1.25 } },
  { id: "m_25m", target: 25_000_000, title: "大富豪の片鱗", desc: "クリック威力 +15%", reward: { kind: "click", value: 1.15 } },
  { id: "m_100m", target: 100_000_000, title: "億万長者", desc: "オフライン収入の上限 +4時間", reward: { kind: "offline", value: 4 } },
  { id: "m_250m", target: 250_000_000, title: "億への一歩", desc: "全生産 +15%", reward: { kind: "prod", value: 1.15 } },
  { id: "m_1b", target: 1_000_000_000, title: "ビリオネア", desc: "クリック威力 +50%", reward: { kind: "click", value: 1.5 } },
  { id: "m_2_5b", target: 2_500_000_000, title: "ビリオネアの卵", desc: "金のボーナス出現率 +15%", reward: { kind: "golden", value: 1.15 } },
  { id: "m_10b", target: 10_000_000_000, title: "産業王", desc: "全生産 +50%", reward: { kind: "prod", value: 1.5 } },
  { id: "m_25b", target: 25_000_000_000, title: "産業王の片鱗", desc: "クリック威力 +25%", reward: { kind: "click", value: 1.25 } },
  { id: "m_100b", target: 100_000_000_000, title: "銀河の富豪", desc: "コンボ上限 2 倍", reward: { kind: "combo", value: 2 } },
  { id: "m_250b", target: 250_000_000_000, title: "銀河への切符", desc: "全生産 +15%", reward: { kind: "prod", value: 1.15 } },
  { id: "m_1t", target: 1_000_000_000_000, title: "兆の支配者", desc: "全生産 +100%", reward: { kind: "prod", value: 2 } },
  { id: "m_2_5t", target: 2_500_000_000_000, title: "兆への一歩", desc: "クリック威力 +25%", reward: { kind: "click", value: 1.25 } },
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
  { id: "m_100sx", target: 100_000_000_000_000_000_000_000, title: "百垓の富豪", desc: "全生産 +100%", reward: { kind: "prod", value: 2 } },
  { id: "m_1sp", target: 1_000_000_000_000_000_000_000_000, title: "秭の富豪", desc: "クリック威力 +200%", reward: { kind: "click", value: 3 } },
  { id: "m_10sp", target: 10_000_000_000_000_000_000_000_000, title: "十秭の富豪", desc: "全生産 +200%", reward: { kind: "prod", value: 3 } },
  { id: "m_100sp", target: 100_000_000_000_000_000_000_000_000, title: "百秭の富豪", desc: "オフライン収入の上限 +8時間", reward: { kind: "offline", value: 8 } },
  { id: "m_1oc", target: 1_000_000_000_000_000_000_000_000_000, title: "穣の富豪", desc: "クリック威力 +200%", reward: { kind: "click", value: 3 } },
  { id: "m_10oc", target: 10_000_000_000_000_000_000_000_000_000, title: "十穣の富豪", desc: "全生産 +200%", reward: { kind: "prod", value: 3 } },
  { id: "m_100oc", target: 100_000_000_000_000_000_000_000_000_000, title: "百穣の富豪", desc: "全生産 +200%", reward: { kind: "prod", value: 3 } },
  // v6: さらに先の富豪 (1e30〜1e36)
  { id: "m_1e30", target: 1_000_000_000_000_000_000_000_000_000_000, title: "千穣の富豪", desc: "全生産 +100%", reward: { kind: "prod", value: 2 } },
  { id: "m_1e32", target: 100_000_000_000_000_000_000_000_000_000_000, title: "溝の富豪", desc: "全生産 +200%", reward: { kind: "prod", value: 3 } },
  { id: "m_1e36", target: 1_000_000_000_000_000_000_000_000_000_000_000_000, title: "澗の富豪", desc: "クリック威力 +200%", reward: { kind: "click", value: 3 } },
  // v7: さらに先の富豪 (1e37〜1e60。報酬は既存と同じ 2〜3 倍の範囲で、種類を分散させて偏りを抑える)
  { id: "m_1e37", target: 1e37, title: "十澗の富豪", desc: "全生産 +100%", reward: { kind: "prod", value: 2 } },
  { id: "m_1e38", target: 1e38, title: "百澗の富豪", desc: "クリック威力 +200%", reward: { kind: "click", value: 3 } },
  { id: "m_1e39", target: 1e39, title: "千澗の富豪", desc: "全生産 +200%", reward: { kind: "prod", value: 3 } },
  { id: "m_1e40", target: 1e40, title: "正の富豪", desc: "オフライン収入の上限 +8時間", reward: { kind: "offline", value: 8 } },
  { id: "m_1e41", target: 1e41, title: "十正の富豪", desc: "コンボ上限 2 倍", reward: { kind: "combo", value: 2 } },
  { id: "m_1e42", target: 1e42, title: "百正の富豪", desc: "全生産 +100%", reward: { kind: "prod", value: 2 } },
  { id: "m_1e44", target: 1e44, title: "載の富豪", desc: "クリック威力 +100%", reward: { kind: "click", value: 2 } },
  { id: "m_1e46", target: 1e46, title: "十載の富豪", desc: "全生産 +200%", reward: { kind: "prod", value: 3 } },
  { id: "m_1e48", target: 1e48, title: "極の富豪", desc: "金のボーナス出現率 +50%", reward: { kind: "golden", value: 1.5 } },
  { id: "m_1e50", target: 1e50, title: "十極の富豪", desc: "オフライン収入の上限 +8時間", reward: { kind: "offline", value: 8 } },
  { id: "m_1e52", target: 1e52, title: "百極の富豪", desc: "全生産 +200%", reward: { kind: "prod", value: 3 } },
  { id: "m_1e54", target: 1e54, title: "千極の富豪", desc: "クリック威力 +200%", reward: { kind: "click", value: 3 } },
  { id: "m_1e56", target: 1e56, title: "恒河沙の富豪", desc: "全生産 +100%", reward: { kind: "prod", value: 2 } },
  { id: "m_1e58", target: 1e58, title: "十恒河沙の富豪", desc: "コンボ上限 2 倍", reward: { kind: "combo", value: 2 } },
  { id: "m_1e60", target: 1e60, title: "阿僧祇の富豪", desc: "全生産 +200%", reward: { kind: "prod", value: 3 } },
];

// ---- 転生 (プレステージ) ----

/** 転生に必要な「今回の転生での累計獲得」。 */
export const PRESTIGE_MIN_TOTAL = 1_000_000;

/** 今回の転生での累計獲得から得られる転生ポイント。 */
export function prestigeGain(totalEarnedRun: number): number {
  if (totalEarnedRun < PRESTIGE_MIN_TOTAL) return 0;
  // 2026-11-19: 立方根 → 4乗根に鈍化。初回は 2pt (1 + 1) のまま。
  // 1T の稼ぎでも 32pt (旧 216pt) までしか出ない。
  return Math.floor(Math.pow(totalEarnedRun / PRESTIGE_MIN_TOTAL, 0.25)) + 1;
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

/** 今回の転生での累計獲得から得られる覚醒ポイント。1T → 2pt、1Qa → 6pt、1Qi → 32pt。 */
export function ascensionGain(totalEarnedRun: number): number {
  if (totalEarnedRun < ASCENSION_MIN_TOTAL) return 0;
  // 2026-11-19: 立方根 → 4乗根に鈍化 (転生ポイントと同じ理由)。
  return Math.floor(Math.pow(totalEarnedRun / ASCENSION_MIN_TOTAL, 0.25)) + 1;
}

// ---- 覚醒ショップ (覚醒ポイントで買う永続ボーナス) ----

export type AscensionShopKind = "click" | "prod" | "golden" | "offline" | "combo" | "start" | "crit" | "critMult";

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
  { id: "a_prod", name: "覚醒の歯車", desc: "全生産 +100%/Lv", icon: "⚙️", maxLevel: 15, baseCost: 1, costStep: 1, kind: "prod", valuePerLevel: 1 },
  { id: "a_click", name: "覚醒の指", desc: "クリック威力 +100%/Lv", icon: "👆", maxLevel: 15, baseCost: 1, costStep: 1, kind: "click", valuePerLevel: 1 },
  { id: "a_golden", name: "金の雨雲", desc: "金のボーナス出現率 +50%/Lv", icon: "🌧️", maxLevel: 5, baseCost: 2, costStep: 1, kind: "golden", valuePerLevel: 0.5 },
  { id: "a_offline", name: "時間の支配者", desc: "オフライン収入の上限 +8時間/Lv", icon: "⏳", maxLevel: 5, baseCost: 2, costStep: 1, kind: "offline", valuePerLevel: 8 },
  { id: "a_combo", name: "無限連打", desc: "コンボ上限 +100%/Lv", icon: "🥊", maxLevel: 5, baseCost: 1, costStep: 1, kind: "combo", valuePerLevel: 1 },
  { id: "a_start", name: "覚醒の富", desc: "覚醒後の初期コイン +1,000,000/Lv", icon: "💰", maxLevel: 5, baseCost: 1, costStep: 1, kind: "start", valuePerLevel: 1_000_000 },
  { id: "a_critMult", name: "覚醒の一撃", desc: "クリティカル倍率 +5倍/Lv", icon: "💥", maxLevel: 5, baseCost: 2, costStep: 1, kind: "critMult", valuePerLevel: 5 },
  { id: "a_click2", name: "覚醒の銀指", desc: "クリック威力 +50%/Lv", icon: "🥈", maxLevel: 10, baseCost: 1, costStep: 1, kind: "click", valuePerLevel: 0.5 },
  { id: "a_prod2", name: "覚醒の銀歯車", desc: "全生産 +50%/Lv", icon: "⚙️", maxLevel: 10, baseCost: 1, costStep: 1, kind: "prod", valuePerLevel: 0.5 },
  // v6
  { id: "a_offline2", name: "永遠の時計", desc: "オフライン収入の上限 +16時間/Lv", icon: "⏳", maxLevel: 5, baseCost: 3, costStep: 1, kind: "offline", valuePerLevel: 16 },
  { id: "a_crit", name: "覚醒の照準", desc: "クリティカル率 +2%/Lv", icon: "🎯", maxLevel: 5, baseCost: 2, costStep: 1, kind: "crit", valuePerLevel: 0.02 },
  { id: "a_start2", name: "覚醒の富豪", desc: "覚醒後の初期コイン +10,000,000/Lv", icon: "💰", maxLevel: 5, baseCost: 2, costStep: 1, kind: "start", valuePerLevel: 10_000_000 },
  // v7 (控えめな効果)
  { id: "a_golden2", name: "金の嵐", desc: "金のボーナス出現率 +25%/Lv", icon: "🌪️", maxLevel: 5, baseCost: 2, costStep: 1, kind: "golden", valuePerLevel: 0.25 },
  { id: "a_combo2", name: "覚醒連打", desc: "コンボ上限 +50%/Lv", icon: "🥊", maxLevel: 5, baseCost: 1, costStep: 1, kind: "combo", valuePerLevel: 0.5 },
  { id: "a_crit2", name: "覚醒の銀照準", desc: "クリティカル率 +1%/Lv", icon: "🎯", maxLevel: 10, baseCost: 1, costStep: 1, kind: "crit", valuePerLevel: 0.01 },
];

/** 覚醒ショップの Lv に対する価格。
 * 2026-11-19: 転生ショップと同じく三角数に。ショップ全体では 595pt → 1,965pt。 */
export function ascensionShopCost(item: AscensionShopItem, level: number): number {
  return item.baseCost + item.costStep * ((level * (level + 1)) / 2);
}

// ---- 挑戦 (チャレンジ: 条件達成で永続ボーナス) ----
// kind の意味: clicksInMinute = 60 秒以内のクリック数、totalClicks = 総クリック数、
// gens = 施設の合計所持数、golden = 金のボーナス獲得回数、combo = 最高コンボ、
// prestiges = 転生回数、perSecond = 最高毎秒生産、clickPower = 最高クリック威力、totalEarned = 累計獲得
// maxGenLevel = 施設の最高レベル、allGenLevel = 所持している全施設の最低レベル
// allGenLevelEarly = はじめの4施設 (はじめの一歩カテゴリ) の最低レベル (未所持は 0)

export type ChallengeKind =
  | "clicksInMinute"
  | "totalClicks"
  | "gens"
  | "golden"
  | "combo"
  | "prestiges"
  | "perSecond"
  | "clickPower"
  | "totalEarned"
  | "maxGenLevel"
  | "allGenLevel"
  | "allGenLevelEarly";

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
  { id: "c_lv10", title: "施設職人", desc: "どれか1つの施設を Lv.10 にする", icon: "🔧", kind: "maxGenLevel", target: 10, reward: { kind: "prod", value: 1.5 } },
  { id: "c_lv20", title: "ティアアップ！", desc: "どれか1つの施設を Lv.20 (シルバー) にする", icon: "🥈", kind: "maxGenLevel", target: 20, reward: { kind: "prod", value: 2 } },
  { id: "c_allLv10", title: "はじめの4施設Lv.10", desc: "はじめの4施設をすべて Lv.10 にする", icon: "🏆", kind: "allGenLevelEarly", target: 10, reward: { kind: "click", value: 2 } },
  { id: "c_lv30", title: "プラチナの境地", desc: "どれか1つの施設を Lv.30 (ゴールド) にする", icon: "🥇", kind: "maxGenLevel", target: 30, reward: { kind: "prod", value: 3 } },
  // v6
  { id: "c_gens500", title: "施設王", desc: "施設を合計500個買う", icon: "🏰", kind: "gens", target: 500, reward: { kind: "prod", value: 1.5 } },
  { id: "c_golden20", title: "金の達人", desc: "金のボーナスを20回獲得する", icon: "🪙", kind: "golden", target: 20, reward: { kind: "golden", value: 1.5 } },
  { id: "c_lv40", title: "ダイヤの境地", desc: "どれか1つの施設を Lv.40 (プラチナ) にする", icon: "🔱", kind: "maxGenLevel", target: 40, reward: { kind: "prod", value: 3 } },
  { id: "c_allLv20", title: "全施設Lv.20", desc: "所持している全施設を Lv.20 にする", icon: "🎖️", kind: "allGenLevel", target: 20, reward: { kind: "click", value: 3 } },
  // v7
  // 2026-11-27: 100,000回はきついとの報告で 25,000回に緩和。id は変えない
  // (既に達成済みの人の記録が残る)。千回・一万回と被らない数。
  { id: "c_clicks100k", title: "二万五千回クリック", desc: "総クリック数 25,000回", icon: "🖱️", kind: "totalClicks", target: 25_000, reward: { kind: "prod", value: 1.5 } },
  { id: "c_click200", title: "連打の神", desc: "1分間で200回クリックする", icon: "⚡", kind: "clicksInMinute", target: 200, reward: { kind: "click", value: 1.5 } },
  { id: "c_gens1000", title: "施設の皇帝", desc: "施設を合計1,000個買う", icon: "🏰", kind: "gens", target: 1_000, reward: { kind: "prod", value: 2 } },
  { id: "c_golden50", title: "金の帝王", desc: "金のボーナスを50回獲得する", icon: "🪙", kind: "golden", target: 50, reward: { kind: "golden", value: 2 } },
  { id: "c_combo100", title: "コンボ100", desc: "コンボ x100 を達成する", icon: "🔥", kind: "combo", target: 100, reward: { kind: "combo", value: 2 } },
  { id: "c_prestige10", title: "転生の帝王", desc: "転生を10回する", icon: "👑", kind: "prestiges", target: 10, reward: { kind: "prod", value: 2 } },
  { id: "c_ps1b", title: "秒速十億", desc: "毎秒生産 1,000,000,000 を達成する", icon: "🚀", kind: "perSecond", target: 1_000_000_000, reward: { kind: "prod", value: 2 } },
  { id: "c_clickpower1b", title: "神の拳・改", desc: "クリック威力 1,000,000,000 を達成する", icon: "🥊", kind: "clickPower", target: 1_000_000_000, reward: { kind: "click", value: 2 } },
  { id: "c_lv50", title: "施設の神", desc: "どれか1つの施設を Lv.50 にする", icon: "🔱", kind: "maxGenLevel", target: 50, reward: { kind: "prod", value: 3 } },
  { id: "c_allLv30", title: "全施設Lv.30", desc: "所持している全施設を Lv.30 にする", icon: "🏆", kind: "allGenLevel", target: 30, reward: { kind: "click", value: 3 } },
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

// ---- 施設レベル (v4 で追加・v5 でティア制に) ----
// 施設レベルに上限はない。10 Lv ごとにティアが上がり、1 Lv あたりの生産ボーナスが増える。
//   ティア0 (Lv.1〜10・ブロンズ): +10%/Lv
//   ティア1 (Lv.11〜20・シルバー): +18%/Lv
//   ティア2 (Lv.21〜30・ゴールド): +28%/Lv
//   ティア3 (Lv.31〜・プラチナ): +38%/Lv
// レベルアップ費用は基本価格の 15 倍 × (次のレベル) × 10^ティア。
// 例: クリックアシスト (基本 15) は Lv.1 が 225、Lv.11 が 24,750、Lv.21 が 472,500。
// 安い施設は深く育てやすく、高い施設はティア上げが高くつく設計。

/** 1 ティアあたりのレベル数。 */
export const GEN_LEVEL_TIER_SIZE = 10;

/** ティアごとの 1 Lv あたりの生産ボーナス (割合)。 */
export const GEN_LEVEL_TIER_RATES = [0.1, 0.18, 0.28, 0.38];

/** ティアの名前 (表示用)。 */
export const GEN_LEVEL_TIER_NAMES = ["ブロンズ", "シルバー", "ゴールド", "プラチナ"];

/** セーブ検証用のあり得る上限 (異常値ガード)。ティア制に上限はないが 999 で止める。 */
export const GEN_LEVEL_MAX = 999;

/** 施設レベル 1 あたりのその施設の生産ボーナス (ティア0 の値・互換用)。 */
export const GEN_LEVEL_BONUS = 0.1;

/** レベルが属するティア (0〜3)。 */
export function genLevelTier(level: number): number {
  return Math.min(GEN_LEVEL_TIER_RATES.length - 1, Math.floor(level / GEN_LEVEL_TIER_SIZE));
}

/** レベル L までの累計生産ボーナス (割合)。例: Lv.12 = 10×0.10 + 2×0.18 = 1.36 (+136%)。 */
export function genLevelBonus(level: number): number {
  let bonus = 0;
  let remaining = level;
  for (let t = 0; t < GEN_LEVEL_TIER_RATES.length && remaining > 0; t++) {
    const n = Math.min(remaining, GEN_LEVEL_TIER_SIZE);
    bonus += n * GEN_LEVEL_TIER_RATES[t];
    remaining -= n;
  }
  return bonus;
}

/** 施設を level → level+1 に上げる費用。 */
export function genLevelCost(g: Generator, level: number): number {
  return g.baseCost * 15 * (level + 1) * Math.pow(10, genLevelTier(level));
}

// ---- コインスキン (v4, 見た目のみ・生産には影響しない) ----
// 解放条件は累計獲得。解放状態は累計獲得から計算し、選んだスキンだけをセーブする。

export type CoinSkin = {
  id: string;
  name: string;
  desc: string;
  emoji: string;
  /** 累計獲得がこの値以上で解放 (省略可) */
  unlockAt?: number;
  /** 施設レベルがこの値以上で解放 (省略可・unlockAt とどちらか一方) */
  unlockLevel?: number;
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
  { id: "void", name: "虚空のコイン", desc: "累計 1,000,000,000,000,000,000,000 コインで解放", emoji: "🕳️", unlockAt: 1_000_000_000_000_000_000_000, gradient: "from-slate-800 via-purple-900 to-slate-950", ring: "border-white/60", ringDashed: "border-white/40", text: "text-white", subText: "text-white/80" },
  { id: "mythic", name: "神話のコイン", desc: "累計 1,000,000,000,000,000,000,000,000 コインで解放", emoji: "✨", unlockAt: 1_000_000_000_000_000_000_000_000, gradient: "from-amber-200 via-rose-300 to-violet-400", ring: "border-white/60", ringDashed: "border-white/40", text: "text-slate-900", subText: "text-slate-800/80" },
  { id: "craftsman", name: "匠のコイン", desc: "施設レベル 20 で解放", emoji: "🛠️", unlockLevel: 20, gradient: "from-orange-300 via-amber-400 to-yellow-600", ring: "border-white/60", ringDashed: "border-white/40", text: "text-slate-900", subText: "text-slate-800/80" },
  { id: "moon", name: "月のコイン", desc: "累計 1,000,000,000,000,000,000,000,000,000 コインで解放", emoji: "🌙", unlockAt: 1_000_000_000_000_000_000_000_000_000, gradient: "from-slate-200 via-indigo-300 to-slate-500", ring: "border-white/60", ringDashed: "border-white/40", text: "text-slate-900", subText: "text-slate-800/80" },
  // v6
  { id: "aurora", name: "オーロラのコイン", desc: "累計 1,000,000,000,000,000,000,000,000,000,000 コインで解放", emoji: "🎆", unlockAt: 1_000_000_000_000_000_000_000_000_000_000, gradient: "from-emerald-200 via-teal-300 to-violet-500", ring: "border-white/60", ringDashed: "border-white/40", text: "text-teal-900", subText: "text-teal-800/80" },
  { id: "primordial", name: "始原のコイン", desc: "累計 1,000,000,000,000,000,000,000,000,000,000,000 コインで解放", emoji: "🌋", unlockAt: 1_000_000_000_000_000_000_000_000_000_000_000, gradient: "from-red-300 via-orange-400 to-amber-600", ring: "border-white/60", ringDashed: "border-white/40", text: "text-red-900", subText: "text-red-800/80" },
  // v7
  { id: "star", name: "星のコイン", desc: "累計 1,000,000,000,000,000,000,000,000,000,000,000,000 コインで解放", emoji: "⭐", unlockAt: 1e39, gradient: "from-amber-100 via-yellow-300 to-orange-500", ring: "border-white/60", ringDashed: "border-white/40", text: "text-amber-900", subText: "text-amber-800/80" },
  { id: "nebula", name: "星雲のコイン", desc: "累計 1,000,000,000,000,000,000,000,000,000,000,000,000,000 コインで解放", emoji: "🌌", unlockAt: 1e42, gradient: "from-fuchsia-300 via-purple-400 to-indigo-600", ring: "border-white/60", ringDashed: "border-white/40", text: "text-purple-900", subText: "text-purple-800/80" },
  { id: "eternal", name: "永遠のコイン", desc: "累計 1,000,000,000,000,000,000,000,000,000,000,000,000,000,000 コインで解放", emoji: "♾️", unlockAt: 1e45, gradient: "from-white via-cyan-200 to-blue-400", ring: "border-white/60", ringDashed: "border-white/40", text: "text-cyan-900", subText: "text-cyan-800/80" },
  { id: "origin", name: "起源のコイン", desc: "累計 1,000,000,000,000,000,000,000,000,000,000,000,000,000,000,000 コインで解放", emoji: "🌱", unlockAt: 1e48, gradient: "from-lime-200 via-emerald-300 to-teal-500", ring: "border-white/60", ringDashed: "border-white/40", text: "text-emerald-900", subText: "text-emerald-800/80" },
  { id: "emperor", name: "皇帝のコイン", desc: "施設レベル 60 で解放", emoji: "👑", unlockLevel: 60, gradient: "from-yellow-300 via-amber-500 to-red-600", ring: "border-white/60", ringDashed: "border-white/40", text: "text-amber-900", subText: "text-amber-800/80" },
  { id: "dream", name: "夢のコイン", desc: "累計 1,000,000,000,000,000,000,000,000,000,000,000,000,000,000,000,000 コインで解放", emoji: "💭", unlockAt: 1e51, gradient: "from-violet-300 via-pink-400 to-rose-500", ring: "border-white/60", ringDashed: "border-white/40", text: "text-pink-900", subText: "text-pink-800/80" },
];

// ---- 称号 (v4, 実績から計算・セーブ不要) ----
// 配列は弱い順に並べる。現在の称号は、条件を満たすもののうち一番強いもの。

export type TitleKind = "totalEarned" | "prestiges" | "ascensions" | "maxGenLevel";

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
  { id: "t_galaxy_emperor", name: "銀河の皇帝", desc: "累計 1,000,000,000,000,000,000,000,000 コインを稼いだ証", kind: "totalEarned", target: 1_000_000_000_000_000_000_000_000 },
  { id: "t_transcendent", name: "覚醒の超越者", desc: "覚醒を 5 回した証", kind: "ascensions", target: 5 },
  { id: "t_silver", name: "シルバーの職人", desc: "施設レベル 20 に到達した証", kind: "maxGenLevel", target: 20 },
  { id: "t_creator", name: "創造主", desc: "累計 1,000,000,000,000,000,000,000,000,000 コインを稼いだ証", kind: "totalEarned", target: 1_000_000_000_000_000_000_000_000_000 },
  { id: "t_gold", name: "ゴールドの職人", desc: "施設レベル 30 に到達した証", kind: "maxGenLevel", target: 30 },
  { id: "t_eternal", name: "永遠の神", desc: "覚醒を 10 回した証", kind: "ascensions", target: 10 },
  // v6
  { id: "t_platinum", name: "プラチナの職人", desc: "施設レベル 40 に到達した証", kind: "maxGenLevel", target: 40 },
  { id: "t_emperor", name: "覚醒の帝王", desc: "覚醒を 15 回した証", kind: "ascensions", target: 15 },
  { id: "t_universe", name: "宇宙の創造主", desc: "累計 1,000,000,000,000,000,000,000,000,000,000,000 コインを稼いだ証", kind: "totalEarned", target: 1_000_000_000_000_000_000_000_000_000_000_000 },
  // v7
  { id: "t_diamond", name: "ダイヤの職人", desc: "施設レベル 50 に到達した証", kind: "maxGenLevel", target: 50 },
  { id: "t_1e40", name: "正の創造主", desc: "累計 1,000,000,000,000,000,000,000,000,000,000,000,000 コインを稼いだ証", kind: "totalEarned", target: 1e40 },
  { id: "t_asc20", name: "覚醒の神", desc: "覚醒を 20 回した証", kind: "ascensions", target: 20 },
  { id: "t_lv60", name: "施設の神", desc: "施設レベル 60 に到達した証", kind: "maxGenLevel", target: 60 },
  { id: "t_prestige20", name: "転生の神", desc: "転生を 20 回した証", kind: "prestiges", target: 20 },
  { id: "t_1e48", name: "極の創造主", desc: "累計 1,000,000,000,000,000,000,000,000,000,000,000,000,000,000,000 コインを稼いだ証", kind: "totalEarned", target: 1e48 },
  { id: "t_asc30", name: "永遠の帝王", desc: "覚醒を 30 回した証", kind: "ascensions", target: 30 },
  { id: "t_lv80", name: "施設の創造主", desc: "施設レベル 80 に到達した証", kind: "maxGenLevel", target: 80 },
  { id: "t_1e60", name: "阿僧祇の創造主", desc: "累計 1,000,000,000,000,000,000,000,000,000,000,000,000,000,000,000,000,000,000 コインを稼いだ証", kind: "totalEarned", target: 1e60 },
];

/** 称号の解放条件を満たしているか。 */
export function titleUnlocked(t: Title, totalEarned: number, prestiges: number, ascensions: number, maxGenLevel = 0): boolean {
  const v =
    t.kind === "totalEarned" ? totalEarned : t.kind === "prestiges" ? prestiges : t.kind === "ascensions" ? ascensions : maxGenLevel;
  return v >= t.target;
}

/** 現在の称号 (条件を満たすもののうち一番強いもの)。 */
export function currentTitle(totalEarned: number, prestiges: number, ascensions: number, maxGenLevel = 0): Title {
  let cur = TITLES[0];
  for (const t of TITLES) if (titleUnlocked(t, totalEarned, prestiges, ascensions, maxGenLevel)) cur = t;
  return cur;
}

// ---- 研究ツリー (v5) ----
// コインで買う永続強化。転生・覚醒をしても消えない(全体強化と同じ扱い)。
// 3つの系統があり、各系統は前の研究が前提条件になる。
// 効果は computeMults (ClickerGame.tsx) で倍率に折り込まれる。

export type ResearchKind = "click" | "prod" | "golden" | "combo" | "critChance" | "synergy" | "offline";

export type ResearchGroup = "click" | "prod" | "special" | "synergy" | "idle";

export type ResearchItem = {
  id: string;
  name: string;
  desc: string;
  icon: string;
  cost: number;
  kind: ResearchKind;
  value: number;
  group: ResearchGroup;
  requires?: string;
  unlockAt: number;
  unlockPrestiges?: number;
  unlockAscensions?: number;
};

export const RESEARCH: ResearchItem[] = [
  // クリックの系統
  { id: "r_click1", name: "指の科学", desc: "クリック威力 2 倍", icon: "🔬", cost: 1_000_000, kind: "click", value: 2, group: "click", unlockAt: 1_000_000 },
  { id: "r_click2", name: "神経加速", desc: "クリック威力 2 倍", icon: "⚡", cost: 1_000_000_000, kind: "click", value: 2, group: "click", requires: "r_click1", unlockAt: 1_000_000_000 },
  { id: "r_click3", name: "思考直結", desc: "クリック威力 3 倍", icon: "🧠", cost: 1_000_000_000_000, kind: "click", value: 3, group: "click", requires: "r_click2", unlockAt: 1_000_000_000_000 },
  { id: "r_click4", name: "概念クリック", desc: "クリック威力 5 倍", icon: "🌀", cost: 1_000_000_000_000_000_000, kind: "click", value: 5, group: "click", requires: "r_click3", unlockAt: 1_000_000_000_000_000_000, unlockPrestiges: 3 },
  // 生産の系統
  { id: "r_prod1", name: "効率工学", desc: "全生産 2 倍", icon: "📐", cost: 10_000_000, kind: "prod", value: 2, group: "prod", unlockAt: 10_000_000 },
  { id: "r_prod2", name: "量子生産", desc: "全生産 2 倍", icon: "⚛️", cost: 10_000_000_000, kind: "prod", value: 2, group: "prod", requires: "r_prod1", unlockAt: 10_000_000_000 },
  { id: "r_prod3", name: "因果律生産", desc: "全生産 3 倍", icon: "🕸️", cost: 1_000_000_000_000_000, kind: "prod", value: 3, group: "prod", requires: "r_prod2", unlockAt: 1_000_000_000_000_000 },
  { id: "r_prod4", name: "無限生産", desc: "全生産 5 倍", icon: "♾️", cost: 1_000_000_000_000_000_000_000, kind: "prod", value: 5, group: "prod", requires: "r_prod3", unlockAt: 1_000_000_000_000_000_000_000, unlockAscensions: 1 },
  // 黄金・クリティカル・コンボの系統
  { id: "r_gold1", name: "金探知", desc: "金の発生率 2 倍", icon: "🔍", cost: 100_000_000, kind: "golden", value: 2, group: "special", unlockAt: 100_000_000 },
  { id: "r_crit1", name: "急所解析", desc: "クリティカル率 +5%", icon: "🎯", cost: 100_000_000_000, kind: "critChance", value: 0.05, group: "special", requires: "r_gold1", unlockAt: 100_000_000_000 },
  { id: "r_combo1", name: "連打理論", desc: "コンボ上限 2 倍", icon: "🔁", cost: 10_000_000_000_000, kind: "combo", value: 2, group: "special", requires: "r_crit1", unlockAt: 10_000_000_000_000 },
  { id: "r_gold2", name: "金の大雨", desc: "金の発生率 2 倍", icon: "🌧️", cost: 10_000_000_000_000_000, kind: "golden", value: 2, group: "special", requires: "r_combo1", unlockAt: 10_000_000_000_000_000, unlockPrestiges: 5 },
  // 既存の系統の続き (v6)
  { id: "r_click5", name: "神経共鳴", desc: "クリック威力 5 倍", icon: "🧬", cost: 1_000_000_000_000_000_000_000, kind: "click", value: 5, group: "click", requires: "r_click4", unlockAt: 1_000_000_000_000_000_000_000, unlockPrestiges: 5 },
  { id: "r_prod5", name: "存在生産", desc: "全生産 5 倍", icon: "🌌", cost: 1_000_000_000_000_000_000_000_000, kind: "prod", value: 5, group: "prod", requires: "r_prod4", unlockAt: 1_000_000_000_000_000_000_000_000, unlockAscensions: 3 },
  { id: "r_gold3", name: "金の嵐", desc: "金の発生率 2 倍", icon: "🌪️", cost: 100_000_000_000_000_000_000, kind: "golden", value: 2, group: "special", requires: "r_gold2", unlockAt: 100_000_000_000_000_000_000, unlockPrestiges: 7 },
  { id: "r_crit2", name: "会心解析", desc: "クリティカル率 +5%", icon: "🔎", cost: 10_000_000_000_000_000_000_000, kind: "critChance", value: 0.05, group: "special", requires: "r_gold2", unlockAt: 10_000_000_000_000_000_000_000, unlockAscensions: 2 },
  // 共鳴の系統 (v6 新設・施設同士のつながりを強める)
  { id: "r_syn1", name: "施設共鳴", desc: "全生産 2 倍", icon: "🔗", cost: 1_000_000_000_000_000, kind: "synergy", value: 2, group: "synergy", unlockAt: 1_000_000_000_000_000, unlockPrestiges: 2 },
  { id: "r_syn2", name: "共鳴増幅", desc: "全生産 2 倍", icon: "📡", cost: 1_000_000_000_000_000_000, kind: "synergy", value: 2, group: "synergy", requires: "r_syn1", unlockAt: 1_000_000_000_000_000_000, unlockPrestiges: 4 },
  { id: "r_syn3", name: "施設交響曲", desc: "全生産 3 倍", icon: "🎼", cost: 1_000_000_000_000_000_000_000, kind: "synergy", value: 3, group: "synergy", requires: "r_syn2", unlockAt: 1_000_000_000_000_000_000_000, unlockAscensions: 1 },
  { id: "r_syn4", name: "全施設調和", desc: "全生産 5 倍", icon: "🎵", cost: 1_000_000_000_000_000_000_000_000, kind: "synergy", value: 5, group: "synergy", requires: "r_syn3", unlockAt: 1_000_000_000_000_000_000_000_000, unlockAscensions: 3 },
  // 放置の系統 (v7 新設・「長所を伸ばす」: 放置に特化する代わり、クリック・生産の系統は伸びない。オフライン上限を時間で伸ばす)
  { id: "r_idle1", name: "留守番術", desc: "オフライン収入の上限 +4時間", icon: "🏠", cost: 500_000_000, kind: "offline", value: 4, group: "idle", unlockAt: 500_000_000 },
  { id: "r_idle2", name: "自動経営", desc: "オフライン収入の上限 +8時間", icon: "🏢", cost: 500_000_000_000, kind: "offline", value: 8, group: "idle", requires: "r_idle1", unlockAt: 500_000_000_000, unlockPrestiges: 1 },
  { id: "r_idle3", name: "時間の貯金", desc: "オフライン収入の上限 +12時間", icon: "🏦", cost: 500_000_000_000_000, kind: "offline", value: 12, group: "idle", requires: "r_idle2", unlockAt: 500_000_000_000_000, unlockPrestiges: 3 },
  { id: "r_idle4", name: "永遠の留守番", desc: "オフライン収入の上限 +24時間", icon: "🕰️", cost: 5_000_000_000_000_000_000, kind: "offline", value: 24, group: "idle", requires: "r_idle3", unlockAt: 5_000_000_000_000_000_000, unlockAscensions: 1 },
  // 既存の系統の続き (v7)
  { id: "r_click6", name: "神経の宇宙", desc: "クリック威力 5 倍", icon: "🌌", cost: 1_000_000_000_000_000_000_000_000, kind: "click", value: 5, group: "click", requires: "r_click5", unlockAt: 1_000_000_000_000_000_000_000_000, unlockPrestiges: 7 },
  { id: "r_prod6", name: "存在の彼方", desc: "全生産 5 倍", icon: "🌠", cost: 1_000_000_000_000_000_000_000_000_000, kind: "prod", value: 5, group: "prod", requires: "r_prod5", unlockAt: 1_000_000_000_000_000_000_000_000_000, unlockAscensions: 5 },
  { id: "r_gold4", name: "金の泉", desc: "金の発生率 2 倍", icon: "⛲", cost: 1_000_000_000_000_000_000_000_000, kind: "golden", value: 2, group: "special", requires: "r_gold3", unlockAt: 1_000_000_000_000_000_000_000_000, unlockPrestiges: 10 },
  { id: "r_crit3", name: "会心の極意", desc: "クリティカル率 +5%", icon: "🎯", cost: 1e25, kind: "critChance", value: 0.05, group: "special", requires: "r_crit2", unlockAt: 1e25, unlockAscensions: 3 },
];

export const RESEARCH_GROUPS: { id: ResearchGroup; name: string; desc: string }[] = [
  { id: "click", name: "クリックの研究", desc: "クリック威力を上げる系統" },
  { id: "prod", name: "生産の研究", desc: "施設の生産量を上げる系統" },
  { id: "special", name: "黄金の研究", desc: "金・クリティカル・コンボを上げる系統" },
  { id: "synergy", name: "共鳴の研究", desc: "施設同士のつながりを強めて生産を上げる系統" },
  { id: "idle", name: "放置の研究", desc: "オフライン収入の上限を伸ばす系統" },
];

// ---- コレクション (施設図鑑・v5) ----
// 施設を指定数そろえると自動で永続ボーナスがつく(セーブ項目は不要・computeMults で判定)。
// 弱い序盤の施設も終盤で買う意味が生まれる。

export type CollectionSet = {
  id: string;
  name: string;
  desc: string;
  icon: string;
  reqs: { genId: string; count: number }[];
  rewards: { kind: MilestoneRewardKind; value: number }[];
};

export const COLLECTION_SETS: CollectionSet[] = [
  {
    id: "col_early",
    name: "序盤コンプリート",
    desc: "最初の4施設を25個ずつ所持",
    icon: "🌱",
    reqs: [
      { genId: "cursor", count: 25 },
      { genId: "bot", count: 25 },
      { genId: "factory", count: 25 },
      { genId: "lab", count: 25 },
    ],
    rewards: [{ kind: "prod", value: 1.5 }],
  },
  {
    id: "col_mid",
    name: "中盤コンプリート",
    desc: "中盤の4施設を25個ずつ所持",
    icon: "🌿",
    reqs: [
      { genId: "reactor", count: 25 },
      { genId: "satellite", count: 25 },
      { genId: "mine", count: 25 },
      { genId: "timeMachine", count: 25 },
    ],
    rewards: [{ kind: "prod", value: 2 }],
  },
  {
    id: "col_late",
    name: "終盤コンプリート",
    desc: "終盤の4施設を25個ずつ所持",
    icon: "🌳",
    reqs: [
      { genId: "portal", count: 25 },
      { genId: "blackHole", count: 25 },
      { genId: "galaxy", count: 25 },
      { genId: "dimension", count: 25 },
    ],
    rewards: [{ kind: "prod", value: 2.5 }],
  },
  {
    id: "col_all",
    name: "全施設コンプリート",
    desc: "全30施設を10個ずつ所持",
    icon: "🏆",
    reqs: [
      { genId: "cursor", count: 10 },
      { genId: "bot", count: 10 },
      { genId: "factory", count: 10 },
      { genId: "lab", count: 10 },
      { genId: "reactor", count: 10 },
      { genId: "satellite", count: 10 },
      { genId: "mine", count: 10 },
      { genId: "timeMachine", count: 10 },
      { genId: "portal", count: 10 },
      { genId: "blackHole", count: 10 },
      { genId: "galaxy", count: 10 },
      { genId: "dimension", count: 10 },
      { genId: "quantumComputer", count: 10 },
      { genId: "stellarEngine", count: 10 },
      { genId: "antimatter", count: 10 },
      { genId: "planetMiner", count: 10 },
      { genId: "spaceStation", count: 10 },
      { genId: "godRealm", count: 10 },
      { genId: "creationFurnace", count: 10 },
      { genId: "cosmicEgg", count: 10 },
      { genId: "timeCrystal", count: 10 },
      { genId: "fateWheel", count: 10 },
      { genId: "infiniteCorridor", count: 10 },
      { genId: "omniscientArchive", count: 10 },
      { genId: "parallelWorkshop", count: 10 },
      { genId: "causalityEditor", count: 10 },
      { genId: "conceptForge", count: 10 },
      { genId: "dreamFarm", count: 10 },
      { genId: "primordialCradle", count: 10 },
      { genId: "altarOfTruth", count: 10 },
    ],
    rewards: [
      { kind: "prod", value: 3 },
      { kind: "click", value: 3 },
    ],
  },
  {
    id: "col_new",
    name: "超終盤コンプリート",
    desc: "新しい6施設を25個ずつ所持",
    icon: "🌌",
    reqs: [
      { genId: "parallelWorkshop", count: 25 },
      { genId: "causalityEditor", count: 25 },
      { genId: "conceptForge", count: 25 },
      { genId: "dreamFarm", count: 25 },
      { genId: "primordialCradle", count: 25 },
      { genId: "altarOfTruth", count: 25 },
    ],
    rewards: [{ kind: "prod", value: 2.5 }],
  },
  {
    id: "col_new2",
    name: "最果てコンプリート",
    desc: "v7の10施設を25個ずつ所持",
    icon: "💫",
    reqs: [
      { genId: "starNursery", count: 25 },
      { genId: "nebulaLoom", count: 25 },
      { genId: "gravityWell", count: 25 },
      { genId: "echoChamber", count: 25 },
      { genId: "mirrorWorld", count: 25 },
      { genId: "songOfCreation", count: 25 },
      { genId: "libraryOfFate", count: 25 },
      { genId: "eternalThrone", count: 25 },
      { genId: "originSeed", count: 25 },
      { genId: "oneAboveAll", count: 25 },
    ],
    rewards: [{ kind: "prod", value: 3 }],
  },
  {
    id: "col_all40",
    name: "真・全施設コンプリート",
    desc: "全40施設を10個ずつ所持",
    icon: "👑",
    reqs: [
      { genId: "cursor", count: 10 },
      { genId: "bot", count: 10 },
      { genId: "factory", count: 10 },
      { genId: "lab", count: 10 },
      { genId: "reactor", count: 10 },
      { genId: "satellite", count: 10 },
      { genId: "mine", count: 10 },
      { genId: "timeMachine", count: 10 },
      { genId: "portal", count: 10 },
      { genId: "blackHole", count: 10 },
      { genId: "galaxy", count: 10 },
      { genId: "dimension", count: 10 },
      { genId: "quantumComputer", count: 10 },
      { genId: "stellarEngine", count: 10 },
      { genId: "antimatter", count: 10 },
      { genId: "planetMiner", count: 10 },
      { genId: "spaceStation", count: 10 },
      { genId: "godRealm", count: 10 },
      { genId: "creationFurnace", count: 10 },
      { genId: "cosmicEgg", count: 10 },
      { genId: "timeCrystal", count: 10 },
      { genId: "fateWheel", count: 10 },
      { genId: "infiniteCorridor", count: 10 },
      { genId: "omniscientArchive", count: 10 },
      { genId: "parallelWorkshop", count: 10 },
      { genId: "causalityEditor", count: 10 },
      { genId: "conceptForge", count: 10 },
      { genId: "dreamFarm", count: 10 },
      { genId: "primordialCradle", count: 10 },
      { genId: "altarOfTruth", count: 10 },
      { genId: "starNursery", count: 10 },
      { genId: "nebulaLoom", count: 10 },
      { genId: "gravityWell", count: 10 },
      { genId: "echoChamber", count: 10 },
      { genId: "mirrorWorld", count: 10 },
      { genId: "songOfCreation", count: 10 },
      { genId: "libraryOfFate", count: 10 },
      { genId: "eternalThrone", count: 10 },
      { genId: "originSeed", count: 10 },
      { genId: "oneAboveAll", count: 10 },
    ],
    rewards: [
      { kind: "prod", value: 3 },
      { kind: "click", value: 3 },
    ],
  },
  {
    id: "col_spread",
    name: "時代を越えて",
    desc: "各時代の施設を50個ずつ所持",
    icon: "🌉",
    reqs: [
      { genId: "cursor", count: 50 },
      { genId: "bot", count: 50 },
      { genId: "factory", count: 50 },
      { genId: "reactor", count: 50 },
      { genId: "portal", count: 50 },
      { genId: "galaxy", count: 50 },
      { genId: "quantumComputer", count: 50 },
      { genId: "altarOfTruth", count: 50 },
    ],
    rewards: [
      { kind: "click", value: 2 },
      { kind: "prod", value: 2 },
    ],
  },
];

/** コレクションの達成状況を返す(達成済みか、進み具合 0〜1)。 */
export function collectionProgress(set: CollectionSet, gens: Record<string, number>): { done: boolean; progress: number } {
  let min = 1;
  for (const req of set.reqs) {
    const owned = gens[req.genId] ?? 0;
    min = Math.min(min, owned / req.count);
  }
  return { done: min >= 1, progress: min };
}

// ---- 日替わりセール (v5・期間限定っぽいもの) ----
// 毎日 3 つの施設が半額になる。日付から決まる決定的な抽選なので、セーブ項目は不要。
// セールは「今日だけ安い」という到達感と、毎日開く理由になる。

/** 日付から決まるシード (YYYY-MM-DD)。 */
export function dailyDealSeed(date: Date): number {
  const y = date.getFullYear();
  const m = date.getMonth() + 1;
  const d = date.getDate();
  let h = (y * 372 + m * 31 + d) >>> 0;
  h = (h ^ (h >>> 13)) * 0x5bd1e995;
  return (h ^ (h >>> 15)) >>> 0;
}

/** その日のセール対象 3 施設 (半額)。 */
export function dailyDeals(date: Date): { genId: string; discount: number }[] {
  let seed = dailyDealSeed(date);
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const pool = [...GENERATORS];
  const out: { genId: string; discount: number }[] = [];
  for (let i = 0; i < 3 && pool.length > 0; i++) {
    const idx = Math.floor(rand() * pool.length);
    out.push({ genId: pool[idx].id, discount: 0.5 });
    pool.splice(idx, 1);
  }
  return out;
}

/** その施設の今日の割引率 (1 = 通常、0.5 = 半額)。 */
export function dailyDealDiscount(genId: string, date: Date): number {
  return dailyDeals(date).find((d) => d.genId === genId)?.discount ?? 1;
}

// ---- 庭園 (ガーデン: 種を植えて育てる・v6) ----
// 区画は転生・覚醒でリセットされるが、力の種の永続ボーナス・クエスト・研究は残る。

/** 庭園の区画数。 */
export const GARDEN_PLOTS = 6;

/** 力の種の永続ボーナスの上限 (+50%)。 */
export const GARDEN_PROD_CAP = 0.5;

export type GardenSeed = {
  id: string;
  name: string;
  desc: string;
  icon: string;
  /** 植えるのに必要なコイン */
  cost: number;
  /** 育つまでの時間 (ミリ秒) */
  growMs: number;
  /** 収穫効果の種類 */
  effect: "coins" | "golden" | "prod" | "prestige";
  /** coins: 生産の何分ぶん / prod: 永続生産ボーナスの加算 / prestige: 転生ポイント */
  value: number;
  /** 累計獲得がこの額以上で解放 */
  unlockAt: number;
};

export const GARDEN_SEEDS: GardenSeed[] = [
  { id: "seed_coin", name: "コインの種", desc: "収穫で 10 分ぶんの生産を即獲得", icon: "🌱", cost: 1_000, growMs: 60_000, effect: "coins", value: 10, unlockAt: 0 },
  { id: "seed_golden", name: "金の種", desc: "収穫ですぐに金のボーナスが出現", icon: "🌟", cost: 100_000, growMs: 5 * 60_000, effect: "golden", value: 1, unlockAt: 100_000 },
  { id: "seed_power", name: "力の種", desc: "収穫で全生産が永続 +1% (最大 +50%)", icon: "💪", cost: 10_000_000, growMs: 30 * 60_000, effect: "prod", value: 0.01, unlockAt: 10_000_000 },
  { id: "seed_rainbow", name: "虹の種", desc: "収穫で転生ポイント +1", icon: "🌈", cost: 1_000_000_000_000, growMs: 2 * 60 * 60_000, effect: "prestige", value: 1, unlockAt: 1_000_000_000_000 },
  // v7: 力の種の永続 +50% 上限とは別系統 (収穫時の即効ボーナス・転生ポイント)。"prod" 効果の種は増やさない。
  { id: "seed_lucky", name: "幸運の種", desc: "収穫ですぐに金のボーナスが出現", icon: "🍀", cost: 1_000_000, growMs: 15 * 60_000, effect: "golden", value: 1, unlockAt: 1_000_000 },
  { id: "seed_harvest", name: "豊穣の種", desc: "収穫で 60 分ぶんの生産を即獲得", icon: "🌾", cost: 50_000_000, growMs: 2 * 60 * 60_000, effect: "coins", value: 60, unlockAt: 50_000_000 },
  { id: "seed_bounty", name: "大豊作の種", desc: "収穫で 600 分ぶんの生産を即獲得", icon: "🎃", cost: 1e13, growMs: 12 * 60 * 60_000, effect: "coins", value: 600, unlockAt: 1e13 },
  { id: "seed_rebirth", name: "転生の実", desc: "収穫で転生ポイント +3", icon: "🍎", cost: 1e15, growMs: 6 * 60 * 60_000, effect: "prestige", value: 3, unlockAt: 1e15 },
];

// ---- クエスト ( chained goals・v6) ----
// 順番に1つずつ進む。報酬は請求したときに支払われる。転生・覚醒しても引き継がれる。

export type QuestReward = { kind: "coins" | "prestige"; value: number };

export type Quest = {
  id: string;
  title: string;
  desc: string;
  icon: string;
  kind: "totalClicks" | "gens" | "golden" | "prestiges" | "totalEarned" | "perSecond" | "maxGenLevel";
  target: number;
  reward: QuestReward;
};

export const QUESTS: Quest[] = [
  { id: "q1", title: "はじめてのクリック", desc: "コインを 10 回クリックする", icon: "👆", kind: "totalClicks", target: 10, reward: { kind: "coins", value: 100 } },
  { id: "q2", title: "施設オーナー", desc: "施設を合計 5 個買う", icon: "🏭", kind: "gens", target: 5, reward: { kind: "coins", value: 500 } },
  { id: "q3", title: "金の輝き", desc: "金のボーナスを 1 回獲得する", icon: "🌟", kind: "golden", target: 1, reward: { kind: "coins", value: 2_000 } },
  { id: "q4", title: "量産のはじまり", desc: "毎秒生産 100 を達成する", icon: "🚀", kind: "perSecond", target: 100, reward: { kind: "coins", value: 10_000 } },
  { id: "q5", title: "百連打", desc: "総クリック数 500 回", icon: "🥊", kind: "totalClicks", target: 500, reward: { kind: "coins", value: 50_000 } },
  { id: "q6", title: "産業の拡大", desc: "施設を合計 100 個買う", icon: "🏗️", kind: "gens", target: 100, reward: { kind: "coins", value: 200_000 } },
  { id: "q7", title: "転生への道", desc: "累計 100,000 コイン稼ぐ", icon: "🔄", kind: "totalEarned", target: 100_000, reward: { kind: "prestige", value: 1 } },
  { id: "q8", title: "秒速の富", desc: "毎秒生産 100,000 を達成する", icon: "💰", kind: "perSecond", target: 100_000, reward: { kind: "coins", value: 1_000_000 } },
  { id: "q9", title: "転生者への挑戦", desc: "転生を 2 回する", icon: "👑", kind: "prestiges", target: 2, reward: { kind: "prestige", value: 3 } },
  { id: "q10", title: "伝説のはじまり", desc: "累計 1,000,000,000 コイン稼ぐ", icon: "✨", kind: "totalEarned", target: 1_000_000_000, reward: { kind: "prestige", value: 5 } },
  // v7: 連鎖の続き (難易度は順に上がる。報酬は序盤コイン→終盤は転生ポイント中心)
  { id: "q11", title: "施設の巨匠", desc: "施設を合計 300 個買う", icon: "🏭", kind: "gens", target: 300, reward: { kind: "coins", value: 10_000_000 } },
  { id: "q12", title: "金の運命", desc: "金のボーナスを 10 回獲得する", icon: "🌟", kind: "golden", target: 10, reward: { kind: "coins", value: 100_000_000 } },
  { id: "q13", title: "秒速の王者", desc: "毎秒生産 10,000,000 を達成する", icon: "🚀", kind: "perSecond", target: 10_000_000, reward: { kind: "coins", value: 1_000_000_000 } },
  { id: "q14", title: "五千連打", desc: "総クリック数 5,000 回", icon: "🥊", kind: "totalClicks", target: 5_000, reward: { kind: "coins", value: 10_000_000_000 } },
  { id: "q15", title: "施設の皇帝", desc: "施設を合計 1,000 個買う", icon: "🏰", kind: "gens", target: 1_000, reward: { kind: "prestige", value: 5 } },
  { id: "q16", title: "覚醒への挑戦", desc: "転生を 5 回する", icon: "👑", kind: "prestiges", target: 5, reward: { kind: "prestige", value: 10 } },
  { id: "q17", title: "兆の富", desc: "累計 1,000,000,000,000 コイン稼ぐ", icon: "💰", kind: "totalEarned", target: 1_000_000_000_000, reward: { kind: "prestige", value: 10 } },
  { id: "q18", title: "施設の神", desc: "どれか1つの施設を Lv.40 にする", icon: "🔱", kind: "maxGenLevel", target: 40, reward: { kind: "prestige", value: 15 } },
  { id: "q19", title: "金の守護者", desc: "金のボーナスを 50 回獲得する", icon: "🪙", kind: "golden", target: 50, reward: { kind: "prestige", value: 20 } },
  { id: "q20", title: "無限の富", desc: "累計 1,000,000,000,000,000,000 コイン稼ぐ", icon: "♾️", kind: "totalEarned", target: 1_000_000_000_000_000_000, reward: { kind: "prestige", value: 30 } },
];

/** クエストの進み具合 (現在値) を返す。 */
export function questProgress(
  q: Quest,
  s: { totalClicks: number; gens: Record<string, number>; goldenClicked: number; prestiges: number; totalEarned: number; bestPerSecond: number; genLevels: Record<string, number> },
): number {
  switch (q.kind) {
    case "totalClicks":
      return s.totalClicks;
    case "gens":
      return Object.values(s.gens).reduce((a, n) => a + n, 0);
    case "golden":
      return s.goldenClicked;
    case "prestiges":
      return s.prestiges;
    case "totalEarned":
      return s.totalEarned;
    case "perSecond":
      return s.bestPerSecond;
    case "maxGenLevel":
      return Math.max(0, ...Object.values(s.genLevels));
  }
}

// ---- 超越 (トランセンド: 全コンプリートの先にある「次のレベル」) ----
// ゴール: 転生ショップ全MAX・覚醒ショップ全MAX・研究全取得・マイルストーン全達成・
// 挑戦全達成・クエスト全達成・コレクション全達成の 7 分野をすべて満たすと、
// 「次のレベル」(ティア +1) へ進める。超越するとコイン・施設・施設レベル・
// クリック強化・施設専用強化・相乗強化・全体強化・研究・転生/覚醒ショップ・
// 転生/覚醒回数とポイント・クエスト・庭園 (永続ボーナス含む)・総クリック・
// 最高記録がリセットされるが、累計獲得・目標・挑戦・コインスキン・型・
// デイリー連続は引き継がれる (目標・挑戦は累計ベースのため、リセットしても
// すぐ再達成されるだけなので残す)。
// ティアごとにクリック・全生産が永続で 2 倍になる (ティア1 = ×2、ティア2 = ×4…)。
// コインの値段は変わらない。新しい世界ではショップ・研究・クエスト・
// コレクションの再コンプリートが次の壁になる。
// ティアの上限は 9 (第10の世界まで)。

/** 超越できる最大ティア (ティア 0 = 第一の世界。ティア 9 = 第10の世界)。 */
export const TRANSCEND_MAX_TIER = 9;

/** ティア 1 あたりのクリック・全生産の永続倍率。 */
export const TRANSCEND_TIER_MULT = 2;

/** ティアのクリック・全生産倍率 (ティア 0 = 1 倍)。 */
export function tierMult(tier: number): number {
  const t = Math.min(Math.max(0, Math.floor(tier)), TRANSCEND_MAX_TIER);
  return Math.pow(TRANSCEND_TIER_MULT, t);
}

/** ティアの名前。 */
export function tierName(tier: number): string {
  const t = Math.min(Math.max(0, Math.floor(tier)), TRANSCEND_MAX_TIER);
  return t === 0 ? "第一の世界" : `第${t + 1}の世界`;
}

/** 全コンプリート判定に必要なセーブの抜粋。 */
export type ClickerCompletionState = {
  prestigeShop: Record<string, number>;
  ascensionShop: Record<string, number>;
  research: Record<string, number>;
  milestones: string[];
  challenges: string[];
  quests: string[];
  gens: Record<string, number>;
};

export type CompletionCategory = {
  id: string;
  label: string;
  done: boolean;
  /** 0〜1 の進み具合 */
  progress: number;
  detail: string;
};

/** 7 分野の全コンプリート状況を返す。 */
export function clickerCompletion(s: ClickerCompletionState): { done: boolean; categories: CompletionCategory[] } {
  const shopProgress = (shop: { id: string; maxLevel: number }[], owned: Record<string, number>) => {
    let have = 0;
    let total = 0;
    for (const it of shop) {
      have += Math.min(owned[it.id] ?? 0, it.maxLevel);
      total += it.maxLevel;
    }
    return { have, total };
  };
  const pShop = shopProgress(PRESTIGE_SHOP, s.prestigeShop);
  const aShop = shopProgress(ASCENSION_SHOP, s.ascensionShop);
  const researchHave = RESEARCH.filter((r) => s.research[r.id]).length;
  const doneCollections = COLLECTION_SETS.filter((set) => collectionProgress(set, s.gens).done).length;
  const categories: CompletionCategory[] = [
    { id: "prestigeShop", label: "転生ショップ全MAX", done: pShop.have >= pShop.total, progress: pShop.have / pShop.total, detail: `${pShop.have} / ${pShop.total} Lv` },
    { id: "ascensionShop", label: "覚醒ショップ全MAX", done: aShop.have >= aShop.total, progress: aShop.have / aShop.total, detail: `${aShop.have} / ${aShop.total} Lv` },
    { id: "research", label: "研究全取得", done: researchHave >= RESEARCH.length, progress: researchHave / RESEARCH.length, detail: `${researchHave} / ${RESEARCH.length} 件` },
    { id: "milestones", label: "目標全達成", done: s.milestones.length >= MILESTONES.length, progress: s.milestones.length / MILESTONES.length, detail: `${s.milestones.length} / ${MILESTONES.length} 件` },
    { id: "challenges", label: "挑戦全達成", done: s.challenges.length >= CHALLENGES.length, progress: s.challenges.length / CHALLENGES.length, detail: `${s.challenges.length} / ${CHALLENGES.length} 件` },
    { id: "quests", label: "クエスト全達成", done: s.quests.length >= QUESTS.length, progress: s.quests.length / QUESTS.length, detail: `${s.quests.length} / ${QUESTS.length} 件` },
    { id: "collections", label: "コレクション全達成", done: doneCollections >= COLLECTION_SETS.length, progress: doneCollections / COLLECTION_SETS.length, detail: `${doneCollections} / ${COLLECTION_SETS.length} セット` },
  ];
  return { done: categories.every((c) => c.done), categories };
}

/** 今の状態で超越 (次のレベルへ) できるか。 */
export function canTranscend(s: ClickerCompletionState, tier: number): boolean {
  return tier < TRANSCEND_MAX_TIER && clickerCompletion(s).done;
}
