// マリオ協力プレイ専用ステージ (coop-1〜coop-6)。
// 2人協力プレイ専用。LevelSpec (src/lib/marioLevels.ts) に coop 仕掛けを付けた定義。
// エンジン班が LevelSpec に追加する coop フィールドの形に合わせている:
//   coop?: { switches: {x,y,gateId}[]; gates: {id,x,y,w,h}[]; teamBlocks: {x,y,content}[] }
// BlockKind への "team" | "gate" 追加 (BLOCK_CHAR team→"T"、gate→"G") もエンジン側。
// このファイルは LevelSpec & { coop: CoopSpec } として定義するため、
// エンジン側の LevelSpec 拡張の前後どちらでも型が通る。
//
// 仕掛けの意味 (エンジン側の仕様):
// - スイッチ (プレート): 踏むと対応するゲートが 6 秒開く。ゲートは開いている間だけ通れる壁。
// - チームブロック: 2人が1秒以内に両方下から突くと壊れて中身が出る。ソロでは壊れない。
// - プレイヤー同士は相手の頭の上に立てる (エンジン側)。高所コインはその連携で取る。
// - ゲートは h=5 (地上から5マス) + 真上に hard のキャップを置き、
//   ジャンプでの飛び越え・ゲート上への着地を封じてある。開けないと先へ進めない。
// - 旗ゴールは両者到着でボーナス (エンジン側)。城 (coop-5) は斧ゴール。
//
// marioLevels.ts の非 export ヘルパー (stairBlocks / coinArc / coinRow / cloudDeck /
// mulberry32) は使えないため、必要なものだけこのファイル内に小さく再実装してある。
// 座標はすべてタイル単位。行 0 が最上段、行 14 が最下段。地面の上面は行 13
// (立つのは行 12)。穴は最大 4 マス (立ちジャンプで越えられる上限)。
// 雲の足場は y=9/6/3 の 3 段 (段差 3 マス以内) にすること。

import {
  GROUND_ROW,
  LEVEL_ROWS,
  type BlockSpec,
  type CoinSpec,
  type CoopGateSpec,
  type CoopSpec,
  type CoopSwitchSpec,
  type CoopTeamBlockSpec,
  type LevelSpec,
} from "./marioLevels";

/** 協力プレイの仕掛けの型は marioLevels.ts が所有 (エンジン班が追加)。
 *  ここからは re-export するだけ (二重定義の乖離を防ぐ)。 */
export type {
  CoopGateSpec,
  CoopSpec,
  CoopSwitchSpec,
  CoopTeamBlockSpec,
} from "./marioLevels";

/** チームブロックの中身。 */
export type CoopTeamContent = "1up" | "star" | "coins" | "mushroom";

/** 協力プレイ専用ステージ。LevelSpec + 必須の coop 仕掛け。 */
export type CoopLevelSpec = LevelSpec & { coop: CoopSpec };

// ---- 小さな再実装ヘルパー (marioLevels.ts の非 export 関数と同等) ----

/** 階段ブロックを生成する。up=true なら上り、false なら下り。 */
function stairBlocks(x: number, up: boolean, maxH: number): BlockSpec[] {
  const out: BlockSpec[] = [];
  for (let i = 0; i < maxH; i++) {
    const h = up ? i + 1 : maxH - i;
    for (let j = 0; j < h; j++) {
      out.push({ x: x + i, y: GROUND_ROW - 1 - j, kind: "hard" });
    }
  }
  return out;
}

/** 弧を描くコイン列 (穴の上など)。 */
function coinArc(x: number, y: number, n: number): CoinSpec[] {
  const out: CoinSpec[] = [];
  for (let i = 0; i < n; i++) {
    const t = n === 1 ? 0.5 : i / (n - 1);
    out.push({ x: x + i, y: y - Math.round(Math.sin(Math.PI * t) * 1) });
  }
  return out;
}

/** 横一列のコイン。 */
function coinRow(x: number, y: number, n: number): CoinSpec[] {
  const out: CoinSpec[] = [];
  for (let i = 0; i < n; i++) out.push({ x: x + i, y });
  return out;
}

/** 雲の上の足場 (コイン天国の一区画)。雲ブロックの足場 + その上のコイン列。
 *  足場は y=9 (地上から立ちジャンプで届く上限 4 マス) か y=6 (y=9 の足場から 3 マス上)
 *  か y=3 (y=6 の足場から 3 マス上)。雲の真下は地面が続く区間にすること。 */
function cloudDeck(x: number, y: number, w: number): { blocks: BlockSpec[]; coins: CoinSpec[] } {
  const blocks: BlockSpec[] = [];
  const coins: CoinSpec[] = [];
  for (let i = 0; i < w; i++) {
    blocks.push({ x: x + i, y, kind: "cloud" });
    coins.push({ x: x + i, y: y - 1 });
  }
  return { blocks, coins };
}

// ---- 協力プレイ専用ステージ 6 つ ----

export const COOP_LEVELS: CoopLevelSpec[] = [
  {
    id: "coop-1",
    name: "はじめての協力",
    theme: "day",
    timeLimit: 400,
    width: 160,
    ground: [
      [0, 38],
      [42, 75],
      [79, 110],
      [114, 159],
    ],
    blocks: [
      // 序盤のはてな・レンガ (本家 1-1 風)
      { x: 6, y: 9, kind: "question" },
      { x: 7, y: 9, kind: "brick" },
      { x: 8, y: 5, kind: "mushroom" },
      { x: 8, y: 9, kind: "question" },
      { x: 9, y: 9, kind: "brick" },
      { x: 20, y: 9, kind: "multicoin" },
      { x: 21, y: 9, kind: "brick" },
      { x: 22, y: 9, kind: "question" },
      { x: 23, y: 9, kind: "brick" },
      // ゲート g1 のキャップ (飛び越え封じ)
      { x: 36, y: 7, kind: "hard" },
      { x: 60, y: 9, kind: "question" },
      { x: 61, y: 9, kind: "brick" },
      { x: 62, y: 9, kind: "question" },
      { x: 63, y: 9, kind: "brick" },
      { x: 82, y: 9, kind: "question" },
      { x: 83, y: 9, kind: "brick" },
      { x: 84, y: 5, kind: "star" },
      { x: 84, y: 9, kind: "question" },
      { x: 85, y: 9, kind: "brick" },
      { x: 88, y: 9, kind: "hidden1up" }, // 隠し 1UP (スター列の裏)
      { x: 118, y: 9, kind: "multicoin" },
      { x: 119, y: 9, kind: "brick" },
      { x: 120, y: 9, kind: "question" },
      { x: 121, y: 9, kind: "brick" },
      // 終盤の階段
      ...stairBlocks(140, true, 4),
      ...stairBlocks(144, false, 4),
    ],
    pipes: [
      { x: 48, h: 2 },
      { x: 100, h: 3 },
    ],
    coins: [
      ...coinRow(14, 9, 4),
      ...coinArc(38, 9, 5), // 穴 [39-41] の上
      ...coinRow(64, 5, 5), // 相手の頭に乗らないと取れない高所コイン
      ...coinArc(75, 9, 5), // 穴 [76-78] の上
      ...coinArc(110, 9, 5), // 穴 [111-113] の上
      ...coinRow(126, 9, 4),
    ],
    enemies: [
      { kind: "goomba", x: 10, y: 12 },
      { kind: "goomba", x: 14, y: 12 },
      { kind: "turtle", x: 18, y: 12 },
      { kind: "goomba", x: 46, y: 12 },
      { kind: "goomba", x: 50, y: 12 },
      { kind: "turtle", x: 58, y: 12 },
      { kind: "goomba", x: 84, y: 12 },
      { kind: "goomba", x: 88, y: 12 },
      { kind: "goomba", x: 92, y: 12 },
      { kind: "turtle", x: 96, y: 12 },
      { kind: "goomba", x: 120, y: 12 },
      { kind: "goomba", x: 124, y: 12 },
      { kind: "turtle", x: 130, y: 12 },
      { kind: "goomba", x: 134, y: 12 },
    ],
    flagX: 148,
    checkpointX: 80,
    coop: {
      // スイッチを踏むとゲートが 6 秒開く。ゲートの先が唯一の先行ルート。
      switches: [{ x: 30, y: 12, gateId: "g1" }],
      gates: [{ id: "g1", x: 36, y: 8, w: 1, h: 5 }],
      // 2人で同時に突くとキノコが出る。ソロでは壊れない。
      teamBlocks: [{ x: 55, y: 9, content: "mushroom" }],
    },
  },
  {
    id: "coop-2",
    name: "スイッチの丘",
    theme: "day",
    timeLimit: 400,
    width: 180,
    ground: [
      [0, 40],
      [44, 86],
      [90, 118],
      [124, 179],
    ],
    blocks: [
      { x: 6, y: 9, kind: "question" },
      { x: 7, y: 9, kind: "brick" },
      { x: 8, y: 5, kind: "mushroom" },
      { x: 8, y: 9, kind: "question" },
      { x: 9, y: 9, kind: "brick" },
      { x: 20, y: 9, kind: "multicoin" },
      { x: 21, y: 9, kind: "brick" },
      { x: 22, y: 9, kind: "question" },
      { x: 23, y: 9, kind: "brick" },
      { x: 32, y: 9, kind: "brick" },
      { x: 33, y: 9, kind: "brick" },
      { x: 34, y: 9, kind: "brick" },
      { x: 35, y: 9, kind: "brick" },
      { x: 38, y: 7, kind: "hard" }, // ゲート g1 のキャップ
      { x: 56, y: 9, kind: "question" },
      { x: 57, y: 9, kind: "brick" },
      { x: 58, y: 9, kind: "question" },
      { x: 59, y: 9, kind: "brick" },
      { x: 60, y: 7, kind: "hiddencoin" }, // 隠しコイン
      { x: 76, y: 9, kind: "question" },
      { x: 77, y: 9, kind: "brick" },
      { x: 78, y: 5, kind: "fire" },
      { x: 78, y: 9, kind: "question" },
      { x: 79, y: 9, kind: "brick" },
      { x: 108, y: 7, kind: "hard" }, // ゲート g2 のキャップ
      { x: 126, y: 9, kind: "question" },
      { x: 127, y: 9, kind: "brick" },
      { x: 128, y: 9, kind: "question" },
      { x: 129, y: 9, kind: "brick" },
      // 縦リフトで登る雲の足場 (ボーナス)
      ...cloudDeck(144, 6, 4).blocks,
      { x: 154, y: 9, kind: "multicoin" },
      { x: 155, y: 9, kind: "brick" },
      { x: 156, y: 9, kind: "question" },
      { x: 157, y: 9, kind: "brick" },
      { x: 160, y: 9, kind: "hidden1up" }, // 階段手前の隠し 1UP
      ...stairBlocks(160, true, 4),
      ...stairBlocks(164, false, 4),
    ],
    pipes: [
      { x: 50, h: 2 },
      { x: 100, h: 2 },
    ],
    coins: [
      ...coinRow(14, 9, 4),
      ...coinArc(40, 9, 5), // 穴 [41-43] の上
      ...coinArc(86, 9, 5), // 穴 [87-89] の上
      ...coinArc(118, 9, 7), // 横リフトの穴 [119-123] の上
      ...cloudDeck(144, 6, 4).coins,
      ...coinRow(170, 9, 4),
    ],
    enemies: [
      { kind: "goomba", x: 10, y: 12 },
      { kind: "goomba", x: 16, y: 12 },
      { kind: "turtle", x: 22, y: 12 },
      { kind: "buzzy", x: 30, y: 12 },
      { kind: "goomba", x: 48, y: 12 },
      { kind: "goomba", x: 54, y: 12 },
      { kind: "turtle", x: 62, y: 12 },
      { kind: "flyer", x: 66, y: 6 },
      { kind: "goomba", x: 94, y: 12 },
      { kind: "goomba", x: 98, y: 12 },
      { kind: "buzzy", x: 104, y: 12 },
      { kind: "turtle", x: 112, y: 12 },
      { kind: "goomba", x: 128, y: 12 },
      { kind: "goomba", x: 134, y: 12 },
      { kind: "turtle", x: 138, y: 12 },
      { kind: "buzzy", x: 146, y: 12 },
      { kind: "flyer", x: 152, y: 5 },
      { kind: "goomba", x: 158, y: 12 },
      { kind: "piranha", x: 50, y: 12 },
    ],
    flagX: 168,
    checkpointX: 92,
    lifts: [
      // 穴 [119-123] (5 マス) を渡る横リフト
      { x: 119, y: 11, w: 3, axis: "x", range: 4, speed: 40 },
      // 雲の足場へ登る縦リフト
      { x: 140, y: 11, w: 3, axis: "y", range: 4, speed: 35 },
    ],
    coop: {
      // スイッチ2＋ゲート2の連続。1つ目は序盤、2つ目はチェックポイント直後。
      switches: [
        { x: 28, y: 12, gateId: "g1" },
        { x: 96, y: 12, gateId: "g2" },
      ],
      gates: [
        { id: "g1", x: 38, y: 8, w: 1, h: 5 },
        { id: "g2", x: 108, y: 8, w: 1, h: 5 },
      ],
      // コインのチームブロック (ボーナス)
      teamBlocks: [{ x: 70, y: 9, content: "coins" }],
    },
  },
  {
    id: "coop-3",
    name: "ふたりの地下",
    theme: "underground",
    timeLimit: 400,
    width: 170,
    ground: [
      [0, 45],
      [49, 95],
      [99, 135],
      [139, 169],
    ],
    blocks: [
      { x: 6, y: 9, kind: "question" },
      { x: 7, y: 9, kind: "brick" },
      { x: 8, y: 5, kind: "mushroom" },
      { x: 8, y: 9, kind: "question" },
      { x: 9, y: 9, kind: "brick" },
      // 地下の低い天井 (雰囲気づくり。ジャンプの邪魔にはならない高さ)
      { x: 10, y: 5, kind: "hard" },
      { x: 11, y: 5, kind: "hard" },
      { x: 12, y: 5, kind: "hard" },
      { x: 13, y: 5, kind: "hard" },
      { x: 20, y: 9, kind: "multicoin" },
      { x: 21, y: 9, kind: "brick" },
      { x: 22, y: 9, kind: "question" },
      { x: 23, y: 9, kind: "brick" },
      { x: 36, y: 9, kind: "question" },
      { x: 37, y: 9, kind: "brick" },
      { x: 38, y: 9, kind: "question" },
      { x: 39, y: 9, kind: "brick" },
      { x: 52, y: 9, kind: "question" },
      { x: 53, y: 9, kind: "brick" },
      { x: 54, y: 9, kind: "question" },
      { x: 55, y: 9, kind: "brick" },
      { x: 55, y: 5, kind: "hard" },
      { x: 56, y: 5, kind: "hard" },
      { x: 57, y: 5, kind: "hard" },
      { x: 58, y: 5, kind: "hard" },
      { x: 59, y: 5, kind: "hard" },
      { x: 60, y: 5, kind: "hard" },
      { x: 61, y: 5, kind: "hard" },
      { x: 62, y: 5, kind: "hard" },
      { x: 60, y: 7, kind: "hiddencoin" }, // 天井下の隠しコイン
      { x: 66, y: 9, kind: "question" },
      { x: 67, y: 9, kind: "brick" },
      { x: 68, y: 5, kind: "fire" },
      { x: 68, y: 9, kind: "question" },
      { x: 69, y: 9, kind: "brick" },
      { x: 90, y: 7, kind: "hard" }, // ゲート g1 のキャップ
      { x: 102, y: 9, kind: "question" },
      { x: 103, y: 9, kind: "brick" },
      { x: 104, y: 9, kind: "question" },
      { x: 105, y: 9, kind: "brick" },
      { x: 110, y: 9, kind: "multicoin" },
      { x: 111, y: 9, kind: "brick" },
      { x: 112, y: 9, kind: "question" },
      { x: 113, y: 9, kind: "brick" },
      // 高い足場 (hard) + その上のコイン
      { x: 122, y: 8, kind: "hard" },
      { x: 123, y: 8, kind: "hard" },
      { x: 124, y: 8, kind: "hard" },
      { x: 125, y: 8, kind: "hard" },
      { x: 140, y: 9, kind: "question" },
      { x: 141, y: 9, kind: "brick" },
      { x: 142, y: 9, kind: "question" },
      { x: 143, y: 9, kind: "brick" },
      { x: 144, y: 9, kind: "hidden1up" }, // 階段手前の隠し 1UP
      ...stairBlocks(148, true, 4),
      ...stairBlocks(152, false, 4),
    ],
    pipes: [
      { x: 40, h: 2 },
      { x: 80, h: 3 },
      { x: 145, h: 2 },
    ],
    coins: [
      ...coinRow(14, 9, 4),
      ...coinArc(45, 9, 5), // 穴 [46-48] の上
      ...coinArc(95, 9, 5), // 穴 [96-98] の上
      { x: 122, y: 7 },
      { x: 123, y: 7 },
      { x: 124, y: 7 },
      { x: 125, y: 7 },
      ...coinRow(130, 9, 4),
      ...coinArc(135, 9, 5), // 穴 [136-138] の上
    ],
    enemies: [
      { kind: "buzzy", x: 12, y: 12 },
      { kind: "goomba", x: 16, y: 12 },
      { kind: "turtle", x: 20, y: 12 },
      { kind: "buzzy", x: 26, y: 12 },
      { kind: "goomba", x: 54, y: 12 },
      { kind: "buzzy", x: 58, y: 12 },
      { kind: "spiny", x: 64, y: 12 },
      { kind: "turtle", x: 68, y: 12 },
      { kind: "goomba", x: 74, y: 12 },
      { kind: "buzzy", x: 84, y: 12 },
      { kind: "spiny", x: 88, y: 12 },
      { kind: "goomba", x: 104, y: 12 },
      { kind: "turtle", x: 108, y: 12 },
      { kind: "buzzy", x: 114, y: 12 },
      { kind: "spiny", x: 126, y: 12 },
      { kind: "goomba", x: 142, y: 12 },
      { kind: "buzzy", x: 146, y: 12 },
      { kind: "turtle", x: 156, y: 12 },
      { kind: "spiny", x: 160, y: 12 },
      { kind: "goomba", x: 164, y: 12 },
      { kind: "piranha", x: 40, y: 12 },
      { kind: "piranha", x: 145, y: 12 },
    ],
    flagX: 158,
    checkpointX: 100,
    coop: {
      switches: [{ x: 70, y: 12, gateId: "g1" }],
      gates: [{ id: "g1", x: 90, y: 8, w: 1, h: 5 }],
      // スターと 1UP のチームブロック 2 つ。スターは後半の敵ラッシュ用。
      teamBlocks: [
        { x: 30, y: 9, content: "star" },
        { x: 120, y: 9, content: "1up" },
      ],
    },
  },
  {
    id: "coop-4",
    name: "リフトの川",
    theme: "water",
    timeLimit: 400,
    width: 180,
    // 水中は海底に溝 (トレンチ) が 2 つ。泳げば渡れるが、リフトが速く安全。
    ground: [
      [0, 55],
      [62, 115],
      [122, 179],
    ],
    blocks: [
      { x: 6, y: 9, kind: "question" },
      { x: 7, y: 9, kind: "brick" },
      { x: 8, y: 5, kind: "mushroom" },
      { x: 8, y: 9, kind: "question" },
      { x: 9, y: 9, kind: "brick" },
      // 海底の岩
      { x: 22, y: 12, kind: "hard" },
      { x: 23, y: 12, kind: "hard" },
      { x: 24, y: 12, kind: "hard" },
      { x: 25, y: 12, kind: "hard" },
      { x: 30, y: 10, kind: "hiddencoin" }, // 岩の上の隠しコイン
      { x: 34, y: 9, kind: "multicoin" },
      { x: 35, y: 9, kind: "brick" },
      { x: 36, y: 9, kind: "question" },
      { x: 37, y: 9, kind: "brick" },
      { x: 66, y: 9, kind: "question" },
      { x: 67, y: 9, kind: "brick" },
      { x: 68, y: 9, kind: "question" },
      { x: 69, y: 9, kind: "brick" },
      { x: 76, y: 12, kind: "hard" },
      { x: 77, y: 12, kind: "hard" },
      { x: 78, y: 12, kind: "hard" },
      { x: 79, y: 12, kind: "hard" },
      { x: 96, y: 9, kind: "question" },
      { x: 97, y: 9, kind: "brick" },
      { x: 98, y: 5, kind: "fire" },
      { x: 98, y: 9, kind: "question" },
      { x: 99, y: 9, kind: "brick" },
      { x: 124, y: 12, kind: "hard" },
      { x: 125, y: 12, kind: "hard" },
      { x: 126, y: 12, kind: "hard" },
      { x: 127, y: 12, kind: "hard" },
      { x: 134, y: 9, kind: "question" },
      { x: 135, y: 9, kind: "brick" },
      { x: 136, y: 9, kind: "question" },
      { x: 137, y: 9, kind: "brick" },
      // 水中ゲートのキャップ (水面まで塞ぐ)
      { x: 146, y: 1, kind: "hard" },
      { x: 150, y: 9, kind: "hidden1up" }, // ゲートの先の隠し 1UP (ソロでは届かない)
      { x: 154, y: 12, kind: "hard" },
      { x: 155, y: 12, kind: "hard" },
      { x: 156, y: 12, kind: "hard" },
      { x: 157, y: 12, kind: "hard" },
      { x: 162, y: 9, kind: "multicoin" },
      { x: 163, y: 9, kind: "brick" },
      { x: 164, y: 9, kind: "question" },
      { x: 165, y: 9, kind: "brick" },
    ],
    pipes: [],
    coins: [
      ...coinRow(14, 9, 4),
      ...coinRow(44, 9, 5),
      ...coinArc(55, 9, 8), // トレンチ [56-61] の上
      ...coinRow(74, 9, 5),
      ...coinRow(79, 5, 3), // 縦リフトで登って取る高所コイン
      ...coinRow(104, 9, 5),
      ...coinArc(115, 9, 8), // トレンチ [116-121] の上
      ...coinRow(152, 9, 3),
    ],
    enemies: [
      { kind: "cheep", x: 10, y: 8 },
      { kind: "cheep", x: 10, y: 10 },
      { kind: "blooper", x: 20, y: 9 },
      { kind: "cheep", x: 30, y: 7 },
      { kind: "blooper", x: 38, y: 10 },
      { kind: "cheep", x: 48, y: 8 },
      { kind: "blooper", x: 58, y: 6 },
      { kind: "cheep", x: 59, y: 9 },
      { kind: "cheep", x: 70, y: 8 },
      { kind: "cheep", x: 70, y: 11 },
      { kind: "blooper", x: 80, y: 9 },
      { kind: "cheep", x: 90, y: 7 },
      { kind: "blooper", x: 98, y: 10 },
      { kind: "cheep", x: 108, y: 8 },
      { kind: "blooper", x: 118, y: 6 },
      { kind: "cheep", x: 119, y: 10 },
      { kind: "cheep", x: 130, y: 8 },
      { kind: "blooper", x: 136, y: 9 },
      { kind: "cheep", x: 142, y: 7 },
      { kind: "blooper", x: 152, y: 10 },
      { kind: "cheep", x: 162, y: 8 },
      { kind: "blooper", x: 170, y: 9 },
    ],
    flagX: 168,
    checkpointX: 100,
    lifts: [
      // トレンチ [56-61] を渡る横リフト
      { x: 55, y: 10, w: 3, axis: "x", range: 6, speed: 45 },
      // トレンチ [116-121] を渡る横リフト
      { x: 115, y: 10, w: 3, axis: "x", range: 6, speed: 45 },
      // 高所コインへ登る縦リフト
      { x: 80, y: 11, w: 3, axis: "y", range: 4, speed: 35 },
    ],
    coop: {
      // 水中ゲートは水面まで届く壁 (y=2, h=11)。泳いで越えることはできない。
      switches: [{ x: 128, y: 12, gateId: "g1" }],
      gates: [{ id: "g1", x: 146, y: 2, w: 1, h: 11 }],
      teamBlocks: [
        { x: 88, y: 9, content: "coins" },
        { x: 160, y: 9, content: "mushroom" },
      ],
    },
  },
  {
    id: "coop-5",
    name: "城の試練",
    theme: "castle",
    timeLimit: 400,
    width: 170,
    // 城: 溶岩の穴が 5 つ。ポドブーは城テーマで溶岩から自動出現する (エンジン側)。
    ground: [
      [0, 20],
      [24, 42],
      [46, 64],
      [68, 86],
      [90, 108],
      [112, 125],
      [136, 169],
    ],
    blocks: [
      { x: 8, y: 9, kind: "question" },
      { x: 9, y: 9, kind: "brick" },
      { x: 10, y: 5, kind: "mushroom" },
      { x: 10, y: 9, kind: "question" },
      { x: 11, y: 9, kind: "brick" },
      { x: 26, y: 9, kind: "multicoin" },
      { x: 27, y: 9, kind: "brick" },
      { x: 28, y: 9, kind: "question" },
      { x: 29, y: 9, kind: "brick" },
      { x: 30, y: 10, kind: "hard" }, // ファイアバーの支点
      { x: 40, y: 9, kind: "hidden1up" }, // 隠し 1UP
      { x: 48, y: 9, kind: "question" },
      { x: 49, y: 9, kind: "brick" },
      { x: 50, y: 9, kind: "question" },
      { x: 51, y: 9, kind: "brick" },
      { x: 55, y: 10, kind: "hard" }, // ファイアバーの支点
      { x: 74, y: 9, kind: "question" },
      { x: 75, y: 9, kind: "brick" },
      { x: 76, y: 5, kind: "fire" },
      { x: 76, y: 9, kind: "question" },
      { x: 77, y: 9, kind: "brick" },
      { x: 82, y: 7, kind: "hard" }, // ゲート g1 のキャップ
      { x: 92, y: 9, kind: "question" },
      { x: 93, y: 9, kind: "brick" },
      { x: 94, y: 9, kind: "question" },
      { x: 95, y: 9, kind: "brick" },
      { x: 96, y: 10, kind: "hard" }, // ファイアバーの支点
      { x: 114, y: 9, kind: "multicoin" },
      { x: 115, y: 9, kind: "brick" },
      { x: 116, y: 9, kind: "question" },
      { x: 117, y: 9, kind: "brick" },
      { x: 118, y: 7, kind: "hiddencoin" }, // 橋手前の隠しコイン (真下にブロックなし)
    ],
    pipes: [],
    coins: [
      ...coinArc(20, 9, 5), // 溶岩 [21-23] の上
      ...coinArc(42, 9, 5), // 溶岩 [43-45] の上
      ...coinArc(64, 9, 5), // 溶岩 [65-67] の上
      ...coinArc(86, 9, 5), // 溶岩 [87-89] の上
      ...coinArc(108, 9, 5), // 溶岩 [109-111] の上
      ...coinRow(140, 9, 4),
    ],
    enemies: [
      { kind: "goomba", x: 6, y: 12 },
      { kind: "turtle", x: 12, y: 12 },
      { kind: "buzzy", x: 16, y: 12 },
      { kind: "goomba", x: 28, y: 12 },
      { kind: "turtle", x: 34, y: 12 },
      { kind: "goomba", x: 50, y: 12 },
      { kind: "buzzy", x: 58, y: 12 },
      { kind: "turtle", x: 60, y: 12 },
      { kind: "goomba", x: 72, y: 12 },
      { kind: "turtle", x: 76, y: 12 },
      { kind: "buzzy", x: 94, y: 12 },
      { kind: "goomba", x: 98, y: 12 },
      { kind: "turtle", x: 104, y: 12 },
      { kind: "goomba", x: 116, y: 12 },
      { kind: "turtle", x: 120, y: 12 },
    ],
    // 旗は城ステージではダミー (クリアは斧/クッパ撃破)。それでも地面の上に置く。
    flagX: 164,
    checkpointX: 92,
    boss: { bridgeStart: 126, bridgeEnd: 135, bowserX: 129, axeX: 134, difficulty: 3 },
    // ファイアバー 3 本。速度・方向は SMBDIS の表 (i%5) に合わせる。
    firebars: [
      { x: 30, y: 10, len: 2, speed: 1.84, dir: 1, phase: 0.0 },
      { x: 55, y: 10, len: 2, speed: 2.58, dir: 1, phase: 1.7 },
      { x: 96, y: 10, len: 2, speed: 1.84, dir: -1, phase: 0.0 },
    ],
    coop: {
      switches: [{ x: 70, y: 12, gateId: "g1" }],
      gates: [{ id: "g1", x: 82, y: 8, w: 1, h: 5 }],
      // ファイアバー地帯の直後にスター。ボス戦前の保険。
      teamBlocks: [{ x: 100, y: 9, content: "star" }],
    },
  },
  {
    id: "coop-6",
    name: "さいごの協力",
    theme: "night",
    timeLimit: 300, // 最難関: 200 タイルを 300 秒で。タイトな制限時間。
    width: 200,
    ground: [
      [0, 32],
      [36, 70],
      [74, 108],
      [112, 136],
      [144, 168],
      [172, 199],
    ],
    blocks: [
      { x: 6, y: 9, kind: "question" },
      { x: 7, y: 9, kind: "brick" },
      { x: 8, y: 5, kind: "mushroom" },
      { x: 8, y: 9, kind: "question" },
      { x: 9, y: 9, kind: "brick" },
      { x: 18, y: 9, kind: "multicoin" },
      { x: 19, y: 9, kind: "brick" },
      { x: 20, y: 9, kind: "question" },
      { x: 21, y: 9, kind: "brick" },
      { x: 30, y: 7, kind: "hard" }, // ゲート g1 のキャップ
      { x: 38, y: 9, kind: "question" },
      { x: 39, y: 9, kind: "brick" },
      { x: 40, y: 9, kind: "question" },
      { x: 41, y: 9, kind: "brick" },
      { x: 56, y: 9, kind: "question" },
      { x: 57, y: 9, kind: "brick" },
      { x: 58, y: 5, kind: "fire" },
      { x: 58, y: 9, kind: "question" },
      { x: 59, y: 9, kind: "brick" },
      { x: 60, y: 7, kind: "hiddencoin" }, // 隠しコイン
      { x: 76, y: 9, kind: "question" },
      { x: 77, y: 9, kind: "brick" },
      { x: 78, y: 9, kind: "question" },
      { x: 79, y: 9, kind: "brick" },
      { x: 88, y: 9, kind: "multicoin" },
      { x: 89, y: 9, kind: "brick" },
      { x: 90, y: 9, kind: "question" },
      { x: 91, y: 9, kind: "brick" },
      { x: 100, y: 7, kind: "hard" }, // ゲート g2 のキャップ
      { x: 114, y: 9, kind: "question" },
      { x: 115, y: 9, kind: "brick" },
      { x: 116, y: 9, kind: "question" },
      { x: 117, y: 9, kind: "brick" },
      // 縦リフトで登る雲の足場 + 隠しスター
      ...cloudDeck(122, 6, 4).blocks,
      { x: 123, y: 3, kind: "star" }, // 雲の上からしか叩けない隠しスター
      { x: 146, y: 9, kind: "question" },
      { x: 147, y: 9, kind: "brick" },
      { x: 148, y: 9, kind: "question" },
      { x: 149, y: 9, kind: "brick" },
      // キラー砲台 (2 マス幅・高さ 2)
      { x: 155, y: 11, kind: "cannon" },
      { x: 155, y: 12, kind: "cannon" },
      { x: 156, y: 11, kind: "cannon" },
      { x: 156, y: 12, kind: "cannon" },
      { x: 162, y: 7, kind: "hard" }, // ゲート g3 のキャップ
      { x: 174, y: 9, kind: "multicoin" },
      { x: 175, y: 9, kind: "brick" },
      { x: 176, y: 9, kind: "question" },
      { x: 177, y: 9, kind: "brick" },
      { x: 182, y: 9, kind: "hidden1up" }, // 旗手前の隠し 1UP
      ...stairBlocks(186, true, 4),
      ...stairBlocks(190, false, 4),
    ],
    pipes: [
      { x: 44, h: 2 },
      { x: 84, h: 3 },
      { x: 130, h: 2 },
    ],
    coins: [
      ...coinRow(12, 9, 4),
      ...coinArc(32, 9, 5), // 穴 [33-35] の上
      ...coinRow(64, 9, 4),
      ...coinArc(70, 9, 5), // 穴 [71-73] の上
      ...coinArc(108, 9, 5), // 穴 [109-111] の上
      ...cloudDeck(122, 6, 4).coins,
      ...coinArc(136, 9, 9), // 横リフトの大穴 [137-143] の上
      ...coinRow(158, 9, 3),
      ...coinArc(168, 9, 5), // 穴 [169-171] の上
      ...coinRow(178, 9, 3),
    ],
    enemies: [
      { kind: "goomba", x: 8, y: 12 },
      { kind: "turtle", x: 12, y: 12 },
      { kind: "buzzy", x: 16, y: 12 },
      { kind: "flyer", x: 20, y: 6 },
      { kind: "goomba", x: 40, y: 12 },
      { kind: "spiny", x: 44, y: 12 },
      { kind: "turtle", x: 48, y: 12 },
      { kind: "buzzy", x: 54, y: 12 },
      { kind: "flyer", x: 58, y: 5 },
      { kind: "goomba", x: 78, y: 12 },
      { kind: "hammer", x: 86, y: 12 },
      { kind: "turtle", x: 90, y: 12 },
      { kind: "spiny", x: 94, y: 12 },
      { kind: "goomba", x: 116, y: 12 },
      { kind: "lakitu", x: 120, y: 2 },
      { kind: "buzzy", x: 122, y: 12 },
      { kind: "spiny", x: 130, y: 12 },
      { kind: "hammer", x: 134, y: 12 },
      { kind: "goomba", x: 148, y: 12 },
      { kind: "turtle", x: 152, y: 12 },
      { kind: "spiny", x: 158, y: 12 },
      { kind: "buzzy", x: 164, y: 12 },
      { kind: "goomba", x: 176, y: 12 },
      { kind: "flyer", x: 178, y: 6 },
      { kind: "buzzy", x: 182, y: 12 },
      { kind: "hammer", x: 184, y: 12 },
      { kind: "piranha", x: 44, y: 12 },
      { kind: "piranha", x: 84, y: 12 },
      { kind: "piranha", x: 130, y: 12 },
    ],
    flagX: 196,
    checkpointX: 105,
    cannons: [{ x: 155, h: 2 }],
    lifts: [
      // 大穴 [137-143] (7 マス) を渡る横リフト
      { x: 136, y: 11, w: 3, axis: "x", range: 5, speed: 50 },
      // 雲の足場へ登る縦リフト
      { x: 118, y: 11, w: 3, axis: "y", range: 4, speed: 40 },
    ],
    coop: {
      // スイッチ3＋ゲート3の連続。3つ目は砲台とハンマーブロスの先。
      switches: [
        { x: 24, y: 12, gateId: "g1" },
        { x: 82, y: 12, gateId: "g2" },
        { x: 150, y: 12, gateId: "g3" },
      ],
      gates: [
        { id: "g1", x: 30, y: 8, w: 1, h: 5 },
        { id: "g2", x: 100, y: 8, w: 1, h: 5 },
        { id: "g3", x: 162, y: 8, w: 1, h: 5 },
      ],
      // スターと 1UP のチームブロック 2 つ。旗ゴールは両者到着でボーナス (エンジン側)。
      teamBlocks: [
        { x: 52, y: 9, content: "star" },
        { x: 126, y: 9, content: "1up" },
      ],
    },
  },
];

// ---- 検証 ----

/** チームブロックの中身の有効値。 */
const TEAM_CONTENTS: readonly string[] = ["1up", "star", "coins", "mushroom"];

/** 地面区間 [a, b] (含む) の中にタイル x があるか。 */
function onGround(ground: [number, number][], x: number): boolean {
  return ground.some(([a, b]) => x >= a && x <= b);
}

/**
 * 協力プレイステージの純粋な検証関数。COOP_LEVELS (既定) または渡した
 * ステージ群を検査し、問題の説明の配列を返す。空配列 = 全 PASS。
 * 検査するもの:
 * - ステージ ID が重複していない / 幅が 150〜220 タイル
 * - 全スイッチの gateId に対応するゲートがある
 * - 全ゲートにスイッチがある (対応する gateId のスイッチが 1 つ以上)
 * - 旗・チェックポイントが地面区間の上にある (旗・チェックポイントが幅内にもある)
 * - スイッチ・ゲート・チームブロックがステージ幅内にある
 * - チームブロックの content が有効値 ("1up" | "star" | "coins" | "mushroom")
 * - (追加) スイッチ・ゲート・チームブロックが地面区間の上にある
 *   (スイッチは地面直上 y=GROUND_ROW-1、ゲートの底辺は地面直上、
 *   チームブロックは地面の上の y=9)
 */
export function validateCoopLevels(levels: CoopLevelSpec[] = COOP_LEVELS): string[] {
  const errors: string[] = [];
  const seenIds = new Set<string>();
  for (const lv of levels) {
    const tag = `[${lv.id}]`;
    if (seenIds.has(lv.id)) errors.push(`${tag} ステージ ID が重複している`);
    seenIds.add(lv.id);
    if (!(lv.width >= 150 && lv.width <= 220)) {
      errors.push(`${tag} 幅 ${lv.width} が 150〜220 タイルの範囲外`);
    }
    if (!lv.coop) {
      errors.push(`${tag} coop 仕掛けがない`);
      continue;
    }
    const { switches, gates, teamBlocks } = lv.coop;
    // 旗・チェックポイント: 幅内かつ地面区間の上
    if (!(lv.flagX >= 0 && lv.flagX < lv.width)) {
      errors.push(`${tag} 旗 flagX=${lv.flagX} がステージ幅 ${lv.width} の範囲外`);
    } else if (!onGround(lv.ground, lv.flagX)) {
      errors.push(`${tag} 旗 flagX=${lv.flagX} が地面区間の上にない`);
    }
    if (lv.checkpointX !== undefined) {
      if (!(lv.checkpointX >= 0 && lv.checkpointX < lv.width)) {
        errors.push(`${tag} チェックポイント checkpointX=${lv.checkpointX} がステージ幅の範囲外`);
      } else if (!onGround(lv.ground, lv.checkpointX)) {
        errors.push(`${tag} チェックポイント checkpointX=${lv.checkpointX} が地面区間の上にない`);
      }
    }
    // スイッチ: 幅内・gateId に対応するゲートあり・地面直上
    const gateIds = new Set(gates.map((g) => g.id));
    for (const sw of switches) {
      if (!(sw.x >= 0 && sw.x < lv.width) || !(sw.y >= 0 && sw.y < LEVEL_ROWS)) {
        errors.push(`${tag} スイッチ (${sw.x},${sw.y}) がステージ範囲外`);
      }
      if (!gateIds.has(sw.gateId)) {
        errors.push(`${tag} スイッチ (${sw.x},${sw.y}) の gateId="${sw.gateId}" に対応するゲートがない`);
      }
      if (!onGround(lv.ground, sw.x)) {
        errors.push(`${tag} スイッチ (${sw.x},${sw.y}) が地面区間の上にない`);
      }
      if (sw.y !== GROUND_ROW - 1) {
        errors.push(`${tag} スイッチ (${sw.x},${sw.y}) の y が地面直上 (${GROUND_ROW - 1}) ではない`);
      }
    }
    // ゲート: 幅内・スイッチあり・底辺が地面直上
    const switchGateIds = new Set(switches.map((s) => s.gateId));
    for (const g of gates) {
      if (!(g.x >= 0 && g.x + g.w <= lv.width) || !(g.y >= 0 && g.y + g.h <= LEVEL_ROWS)) {
        errors.push(`${tag} ゲート "${g.id}" (${g.x},${g.y},${g.w}x${g.h}) がステージ範囲外`);
      }
      if (!switchGateIds.has(g.id)) {
        errors.push(`${tag} ゲート "${g.id}" に対応するスイッチがない`);
      }
      if (g.y + g.h - 1 !== GROUND_ROW - 1) {
        errors.push(`${tag} ゲート "${g.id}" の底辺 (y+h-1=${g.y + g.h - 1}) が地面直上 (${GROUND_ROW - 1}) ではない`);
      }
      for (let gx = g.x; gx < g.x + g.w; gx++) {
        if (!onGround(lv.ground, gx)) {
          errors.push(`${tag} ゲート "${g.id}" の x=${gx} が地面区間の上にない`);
          break;
        }
      }
    }
    // チームブロック: 幅内・content 有効・地面の上
    for (const tb of teamBlocks) {
      if (!(tb.x >= 0 && tb.x < lv.width) || !(tb.y >= 0 && tb.y < LEVEL_ROWS)) {
        errors.push(`${tag} チームブロック (${tb.x},${tb.y}) がステージ範囲外`);
      }
      if (!TEAM_CONTENTS.includes(tb.content)) {
        errors.push(`${tag} チームブロック (${tb.x},${tb.y}) の content="${tb.content}" が有効値ではない`);
      }
      if (!onGround(lv.ground, tb.x)) {
        errors.push(`${tag} チームブロック (${tb.x},${tb.y}) が地面区間の上にない`);
      }
    }
  }
  return errors;
}
