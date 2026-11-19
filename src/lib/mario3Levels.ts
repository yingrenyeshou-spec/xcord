// スーパーマリオブラザーズ3風のステージデータ。
// タイル 1 マス = 32px。行 0 が最上段、行 14 が最下段。地面の上面は行 13。
// SMB1 (marioLevels.ts) と同じ座標系・物理定数を使い、ゴールだけが違う:
// SMB1 は旗 (flagX)、SMB3 は四角いゴールボックス (goalBoxX)。
// ゴールボックスはルーレット (キノコ/フラワー/スター) で、触れると止まって
// カードが出る。3 枚揃うとボーナス (バラバラ 1UP / キノコ 2UP / フラワー 3UP / スター 5UP)。
// 出典: MarioWiki「Goal (Super Mario Bros. 3)」「Card」。

import {
  TILE,
  LEVEL_ROWS,
  GROUND_ROW,
  ENEMY_SIZE,
  type BlockKind,
  type EnemyKind,
  type LiftSpec,
  type LevelTheme,
  type PipeSpec,
  type CoinSpec,
  type FirebarSpec,
  type CannonSpec,
  type WarpSpec,
} from "./marioLevels";

export { TILE, LEVEL_ROWS, GROUND_ROW };
export type { PipeSpec, CoinSpec, FirebarSpec, CannonSpec, WarpSpec, LevelTheme };

/** SMB3 の追加の敵。 */
export type EnemyKind3 =
  | EnemyKind
  | "boo" // テレサ (マリオが見ていないときだけ近づく。踏めない・火の玉で倒せる)
  | "thwomp" // ドッスン (マリオが真下に来ると落下。踏めない・火の玉無効)
  | "bobomb" // ボムへい (歩く。踏むと点滅して爆発。火の玉で爆発)
  | "drybones" // カロン (踏むとバラバラになり 2 秒で復活。火の玉無効)
  | "paragoomba"; // パタクリボー (羽付きクリボー。ホップしながら進む)

export type BlockKind3 =
  | BlockKind
  | "note" // 音符ブロック (上に乗ると大きく跳ねる。SMB3 のノートブロック)
  | "leaf"; // スーパーこのは入りのブロック (タヌキマリオになれる)

export interface BlockSpec3 {
  x: number;
  y: number;
  kind: BlockKind3;
}

export interface EnemySpec3 {
  kind: EnemyKind3;
  x: number;
  y: number; // 歩行型は地面に立つタイル行、ドッスンはぶら下がるタイル行、飛行型は中心のタイル行
}

/** ブンブン (砦のボス)。SMB3 の砦ボス。部屋の中を歩き回り、ジャンプし、
 *  たまに甲羅スピン (無敵) する。踏み 3 回 or 火の玉 3 発で倒せる。
 *  roomStart/roomEnd: ボス部屋の地面の範囲 (タイル)。 */
export interface BossSpec3 {
  roomStart: number;
  roomEnd: number;
  difficulty: 1 | 2; // 1〜2 (ワールド数で速さが上がる)
}

export interface LevelSpec3 {
  id: string;
  name: string;
  theme?: LevelTheme;
  timeLimit: number; // 秒 (表示上の秒。実時間は 2.5 倍速で減る)
  width: number; // タイル数
  ground: [number, number][];
  blocks: BlockSpec3[];
  pipes: PipeSpec[];
  coins: CoinSpec[];
  enemies: EnemySpec3[];
  /** ゴールボックスのタイル x。砦 (ボス面) は null (ボス撃破がクリア条件)。 */
  goalBoxX: number | null;
  checkpointX?: number;
  boss?: BossSpec3;
  warps?: WarpSpec[];
  firebars?: FirebarSpec[];
  cannons?: CannonSpec[];
  /** 動く足場 (リフト。196Z4)。SMB1 と同じ仕組み。 */
  lifts?: LiftSpec[];
}

export const ENEMY_SIZE3: Record<EnemyKind3, { w: number; h: number }> = {
  ...ENEMY_SIZE,
  boo: { w: 28, h: 28 },
  thwomp: { w: 32, h: 40 },
  bobomb: { w: 26, h: 26 },
  drybones: { w: 26, h: 30 },
  paragoomba: { w: 26, h: 26 },
};

const BLOCK_CHAR3: Record<BlockKind3, string> = {
  brick: "B",
  question: "?",
  mushroom: "M",
  hard: "=", // 本家通り、hard ブロックは "=" (橋と同じ文字。SMB3 では橋は使わない)
  fire: "F",
  star: "S",
  hidden1up: "H",
  hiddencoin: "h",
  cloud: "C",
  vine: "V",
  multicoin: "Q",
  spring: "J",
  cannon: "K",
  note: "N",
  leaf: "L",
  team: "T", // 協力プレイ専用。SMB3のマップには出ないが BlockKind 継承のため型上必要 (marioLevels.ts の BLOCK_CHAR と同じ文字)
  gate: "G", // 協力プレイ専用。同上
};

export interface BuiltEnemy3 {
  kind: EnemyKind3;
  x: number;
  y: number;
  baseY: number;
}

export interface BuiltLevel3 {
  spec: LevelSpec3;
  width: number;
  height: number;
  grid: string[];
  enemies: BuiltEnemy3[];
  coins: { x: number; y: number }[];
  goalBoxPx: number; // ゴールボックスの x (px)。ボス面は -1
  checkpointPx: number | null;
  spawnX: number;
  spawnY: number;
}

export function buildLevel3(spec: LevelSpec3): BuiltLevel3 {
  const height = LEVEL_ROWS;
  const rows: string[][] = Array.from({ length: height }, () =>
    Array<string>(spec.width).fill("."),
  );
  for (const [x0, x1] of spec.ground) {
    for (let x = x0; x <= x1; x++) {
      if (x < 0 || x >= spec.width) continue;
      rows[GROUND_ROW][x] = "#";
      rows[GROUND_ROW + 1][x] = "#";
    }
  }
  for (const b of spec.blocks) {
    if (b.x < 0 || b.x >= spec.width || b.y < 0 || b.y >= height) continue;
    rows[b.y][b.x] = BLOCK_CHAR3[b.kind];
  }
  for (const p of spec.pipes) {
    for (let dx = 0; dx < 2; dx++) {
      for (let dy = 0; dy < p.h; dy++) {
        const x = p.x + dx;
        const y = GROUND_ROW - 1 - dy;
        if (x < 0 || x >= spec.width || y < 0) continue;
        rows[y][x] = "P";
      }
    }
  }
  for (const c of spec.cannons ?? []) {
    for (let dx = 0; dx < 2; dx++) {
      for (let dy = 0; dy < c.h; dy++) {
        const x = c.x + dx;
        const y = GROUND_ROW - 1 - dy;
        if (x < 0 || x >= spec.width || y < 0) continue;
        rows[y][x] = "K";
      }
    }
  }
  const grid = rows.map((r) => r.join(""));
  const enemies: BuiltEnemy3[] = spec.enemies.map((e) => {
    const size = ENEMY_SIZE3[e.kind];
    if (e.kind === "flyer" || e.kind === "cheep" || e.kind === "blooper" || e.kind === "flycheep") {
      const cy = e.y * TILE + TILE / 2;
      return { kind: e.kind, x: e.x * TILE + (TILE - size.w) / 2, y: cy - size.h / 2, baseY: cy };
    }
    if (e.kind === "lakitu") {
      return { kind: e.kind, x: e.x * TILE, y: e.y * TILE, baseY: e.y * TILE + 18 };
    }
    if (e.kind === "piranha") {
      let topRow = GROUND_ROW - 1;
      for (let ty = 0; ty < LEVEL_ROWS; ty++) {
        if (rows[ty][e.x] === "P") {
          topRow = ty;
          break;
        }
      }
      const pipeTopY = topRow * TILE;
      return {
        kind: e.kind,
        x: e.x * TILE + (TILE - size.w) / 2,
        y: pipeTopY - size.h + 34,
        baseY: pipeTopY,
      };
    }
    if (e.kind === "thwomp") {
      // ドッスン: 指定した行にぶら下がる (地面には置かない)
      return {
        kind: e.kind,
        x: e.x * TILE + (TILE - size.w) / 2,
        y: e.y * TILE,
        baseY: e.y * TILE,
      };
    }
    return {
      kind: e.kind,
      x: e.x * TILE + (TILE - size.w) / 2,
      y: GROUND_ROW * TILE - size.h,
      baseY: 0,
    };
  });
  const coins = spec.coins.map((c) => ({ x: c.x * TILE + TILE / 2, y: c.y * TILE + TILE / 2 }));
  return {
    spec,
    width: spec.width,
    height,
    grid,
    enemies,
    coins,
    goalBoxPx: spec.goalBoxX != null ? spec.goalBoxX * TILE : -1,
    checkpointPx: spec.checkpointX != null ? spec.checkpointX * TILE : null,
    spawnX: 2 * TILE,
    spawnY: GROUND_ROW * TILE - 28,
  };
}

export function stageIndexById3(id: string): number {
  return MARIO3_LEVELS.findIndex((s) => s.id === id);
}

/** 階段ブロックを生成する。up=true なら上り、false なら下り。 */
function stairBlocks(x: number, up: boolean, maxH: number): BlockSpec3[] {
  const out: BlockSpec3[] = [];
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

/** 雲の上の足場 (足場 + その上のコイン列)。y=9/6/3 の 3 段まで。 */
function cloudDeck(x: number, y: number, w: number): { blocks: BlockSpec3[]; coins: CoinSpec[] } {
  const blocks: BlockSpec3[] = [];
  const coins: CoinSpec[] = [];
  for (let i = 0; i < w; i++) {
    blocks.push({ x: x + i, y, kind: "cloud" });
    coins.push({ x: x + i, y: y - 1 });
  }
  return { blocks, coins };
}

// ---- ステージデータ ----
// クリア可能性の前提 (SMB1 と同じ): 穴は最大 4 マス、h=4 の土管には y=11 の
// 踏み台を付ける、ゴールボックス前は 6 マス以上の平地、雲の足場は y=9/6/3 の 3 段。

export const MARIO3_LEVELS: LevelSpec3[] = [
  {
    id: "1-1",
    name: "ワールド 1-1 はじまりの草原",
    theme: "day",
    timeLimit: 300,
    width: 210,
    ground: [[0, 60], [64, 110], [114, 150], [154, 209]],
    blocks: [
      { x: 8, y: 9, kind: "question" },
      { x: 9, y: 9, kind: "brick" },
      { x: 10, y: 9, kind: "question" },
      { x: 10, y: 5, kind: "mushroom" },
      { x: 11, y: 9, kind: "brick" },
      { x: 25, y: 9, kind: "question" },
      { x: 35, y: 9, kind: "brick" },
      { x: 36, y: 9, kind: "multicoin" },
      { x: 37, y: 9, kind: "brick" },
      { x: 38, y: 9, kind: "question" },
      { x: 55, y: 9, kind: "question" },
      { x: 56, y: 5, kind: "leaf" },
      { x: 75, y: 9, kind: "question" },
      { x: 76, y: 9, kind: "brick" },
      { x: 77, y: 9, kind: "question" },
      { x: 85, y: 11, kind: "note" },
      { x: 95, y: 9, kind: "hidden1up" },
      { x: 99, y: 11, kind: "hard" },
      { x: 102, y: 11, kind: "hard" },
      { x: 105, y: 9, kind: "question" },
      { x: 120, y: 9, kind: "brick" },
      { x: 121, y: 9, kind: "brick" },
      { x: 122, y: 9, kind: "brick" },
      { x: 135, y: 9, kind: "question" },
      { x: 145, y: 9, kind: "multicoin" },
      { x: 170, y: 11, kind: "note" },
      ...stairBlocks(160, true, 4),
      ...stairBlocks(166, false, 4),
    ],
    pipes: [
      { x: 20, h: 2 },
      { x: 45, h: 3 },
      { x: 70, h: 2 },
      { x: 100, h: 4 },
      { x: 130, h: 2 },
    ],
    coins: [
      ...coinArc(61, 8, 3),
      ...coinArc(111, 8, 3),
      ...coinArc(151, 8, 3),
      ...coinRow(15, 8, 4),
      ...coinRow(50, 5, 3),
      ...coinRow(170, 8, 5),
    ],
    enemies: [
      { kind: "goomba", x: 12, y: 13 },
      { kind: "goomba", x: 25, y: 13 },
      { kind: "goomba", x: 32, y: 13 },
      { kind: "turtle", x: 28, y: 13 },
      { kind: "paragoomba", x: 40, y: 13 },
      { kind: "goomba", x: 48, y: 13 },
      { kind: "goomba", x: 58, y: 13 },
      { kind: "turtle", x: 65, y: 13 },
      { kind: "goomba", x: 72, y: 13 },
      { kind: "paragoomba", x: 80, y: 13 },
      { kind: "goomba", x: 88, y: 13 },
      { kind: "turtle", x: 98, y: 13 },
      { kind: "goomba", x: 105, y: 13 },
      { kind: "goomba", x: 118, y: 13 },
      { kind: "goomba", x: 135, y: 13 },
      { kind: "paragoomba", x: 145, y: 13 },
      { kind: "goomba", x: 150, y: 13 },
      { kind: "flyer", x: 155, y: 8 },
      { kind: "goomba", x: 175, y: 13 },
    ],
    checkpointX: 105,
    goalBoxX: 200,
  },
  {
    id: "1-2",
    name: "ワールド 1-2 ちかのどうくつ",
    theme: "underground",
    timeLimit: 300,
    width: 230,
    ground: [[0, 50], [54, 100], [104, 160], [164, 229]],
    blocks: [
      { x: 12, y: 9, kind: "question" },
      { x: 20, y: 9, kind: "question" },
      { x: 25, y: 5, kind: "mushroom" },
      { x: 30, y: 11, kind: "note" },
      { x: 40, y: 9, kind: "question" },
      { x: 55, y: 9, kind: "brick" },
      { x: 56, y: 9, kind: "brick" },
      { x: 60, y: 9, kind: "multicoin" },
      { x: 70, y: 11, kind: "note" },
      { x: 75, y: 5, kind: "leaf" },
      { x: 90, y: 9, kind: "hidden1up" },
      { x: 100, y: 9, kind: "question" },
      { x: 120, y: 11, kind: "note" },
      { x: 140, y: 9, kind: "hiddencoin" },
      { x: 155, y: 9, kind: "question" },
      { x: 170, y: 9, kind: "brick" },
      { x: 171, y: 9, kind: "brick" },
      { x: 185, y: 9, kind: "question" },
      { x: 200, y: 9, kind: "multicoin" },
    ],
    pipes: [
      { x: 35, h: 2 },
      { x: 85, h: 3 },
      { x: 150, h: 2 },
    ],
    coins: [
      ...coinArc(51, 8, 3),
      ...coinArc(101, 8, 3),
      ...coinArc(161, 8, 3),
      ...coinRow(45, 8, 4),
      ...coinRow(125, 5, 4),
      ...coinRow(190, 8, 5),
    ],
    enemies: [
      { kind: "turtle", x: 15, y: 13 },
      { kind: "goomba", x: 20, y: 13 },
      { kind: "buzzy", x: 25, y: 13 },
      { kind: "turtle", x: 45, y: 13 },
      { kind: "goomba", x: 55, y: 13 },
      { kind: "buzzy", x: 65, y: 13 },
      { kind: "turtle", x: 85, y: 13 },
      { kind: "goomba", x: 95, y: 13 },
      { kind: "spiny", x: 105, y: 13 },
      { kind: "buzzy", x: 115, y: 13 },
      { kind: "turtle", x: 130, y: 13 },
      { kind: "goomba", x: 140, y: 13 },
      { kind: "lakitu", x: 150, y: 3 },
      { kind: "spiny", x: 170, y: 13 },
      { kind: "goomba", x: 180, y: 13 },
      { kind: "buzzy", x: 200, y: 13 },
    ],
    checkpointX: 115,
    goalBoxX: 220,
  },
  {
    id: "1-3",
    name: "ワールド 1-3 そらのさんぽみち",
    theme: "day",
    timeLimit: 300,
    width: 220,
    ground: [[0, 40], [44, 90], [94, 140], [144, 219]],
    blocks: [
      { x: 10, y: 9, kind: "question" },
      { x: 15, y: 5, kind: "mushroom" },
      { x: 20, y: 11, kind: "note" },
      { x: 30, y: 9, kind: "question" },
      { x: 60, y: 11, kind: "note" },
      { x: 70, y: 9, kind: "question" },
      { x: 75, y: 5, kind: "leaf" },
      { x: 100, y: 11, kind: "note" },
      { x: 110, y: 9, kind: "question" },
      { x: 130, y: 9, kind: "star" },
      { x: 152, y: 9, kind: "question" },
      { x: 160, y: 11, kind: "note" },
      { x: 180, y: 9, kind: "question" },
      ...cloudDeck(41, 9, 6).blocks,
      ...cloudDeck(95, 6, 6).blocks,
      ...cloudDeck(145, 9, 6).blocks,
    ],
    pipes: [{ x: 55, h: 2 }],
    coins: [
      { x: 91, y: 5 },
      { x: 92, y: 4 },
      { x: 93, y: 5 },
      ...coinArc(41, 8, 3),
      ...coinArc(91, 8, 3),
      ...coinArc(141, 8, 3),
      ...cloudDeck(41, 9, 6).coins,
      ...cloudDeck(95, 6, 6).coins,
      ...cloudDeck(145, 9, 6).coins,
      ...coinRow(25, 8, 4),
      ...coinRow(175, 8, 5),
    ],
    enemies: [
      { kind: "paragoomba", x: 20, y: 13 },
      { kind: "goomba", x: 30, y: 13 },
      { kind: "paragoomba", x: 50, y: 13 },
      { kind: "flyer", x: 60, y: 7 },
      { kind: "flycheep", x: 70, y: 8 },
      { kind: "paragoomba", x: 80, y: 13 },
      { kind: "goomba", x: 90, y: 13 },
      { kind: "paragoomba", x: 110, y: 13 },
      { kind: "flyer", x: 120, y: 6 },
      { kind: "paragoomba", x: 140, y: 13 },
      { kind: "flycheep", x: 150, y: 7 },
      { kind: "goomba", x: 160, y: 13 },
      { kind: "paragoomba", x: 170, y: 13 },
      { kind: "flyer", x: 190, y: 7 },
      { kind: "paragoomba", x: 200, y: 13 },
      { kind: "paragoomba", x: 202, y: 13 },
      { kind: "paragoomba", x: 204, y: 13 },
    ],
    checkpointX: 110,
    lifts: [
      // 穴 [90-94] の上で上昇する垂直リフト。頂上から右の地面へ飛ぶ。
      { x: 91, y: 12, w: 2, axis: "y", range: 5, speed: 35 },
    ],
    goalBoxX: 210,
  },
  {
    id: "1-4",
    name: "ワールド 1-4 すいちゅうのどうくつ",
    theme: "water",
    timeLimit: 400,
    width: 240,
    ground: [[0, 239]],
    blocks: [
      { x: 20, y: 9, kind: "question" },
      { x: 30, y: 5, kind: "mushroom" },
      { x: 50, y: 9, kind: "question" },
      { x: 80, y: 9, kind: "question" },
      { x: 100, y: 9, kind: "fire" },
      { x: 120, y: 9, kind: "question" },
      { x: 150, y: 9, kind: "hidden1up" },
      { x: 160, y: 9, kind: "question" },
      { x: 200, y: 9, kind: "question" },
      { x: 210, y: 9, kind: "brick" },
      { x: 211, y: 9, kind: "brick" },
    ],
    pipes: [
      { x: 40, h: 2 },
      { x: 90, h: 3 },
      { x: 140, h: 2 },
      { x: 180, h: 3 },
    ],
    coins: [
      ...coinRow(15, 8, 5),
      ...coinRow(45, 10, 4),
      ...coinRow(70, 8, 5),
      ...coinRow(105, 10, 4),
      ...coinRow(130, 8, 5),
      ...coinRow(165, 10, 4),
      ...coinRow(195, 8, 5),
      ...coinRow(220, 10, 4),
    ],
    enemies: [
      { kind: "goomba", x: 10, y: 13 },
      { kind: "cheep", x: 30, y: 9 },
      { kind: "blooper", x: 50, y: 7 },
      { kind: "cheep", x: 60, y: 8 },
      { kind: "cheep", x: 90, y: 10 },
      { kind: "blooper", x: 100, y: 7 },
      { kind: "cheep", x: 120, y: 8 },
      { kind: "cheep", x: 150, y: 9 },
      { kind: "blooper", x: 160, y: 7 },
      { kind: "cheep", x: 180, y: 8 },
      { kind: "blooper", x: 200, y: 7 },
      { kind: "cheep", x: 210, y: 9 },
      { kind: "goomba", x: 225, y: 13 },
    ],
    checkpointX: 120,
    goalBoxX: 230,
  },
  {
    id: "1-F",
    name: "ワールド 1-とりで ブンブンのとりで",
    theme: "castle",
    timeLimit: 300,
    width: 180,
    ground: [[0, 55], [59, 105], [109, 145], [149, 179]],
    blocks: [
      { x: 15, y: 9, kind: "question" },
      { x: 25, y: 5, kind: "mushroom" },
      { x: 30, y: 9, kind: "hard" },
      { x: 40, y: 9, kind: "question" },
      { x: 65, y: 9, kind: "hard" },
      { x: 70, y: 9, kind: "question" },
      { x: 80, y: 9, kind: "fire" },
      { x: 95, y: 9, kind: "hard" },
      { x: 100, y: 9, kind: "question" },
      { x: 125, y: 9, kind: "hard" },
      { x: 135, y: 9, kind: "question" },
    ],
    pipes: [],
    coins: [
      ...coinArc(56, 8, 3),
      ...coinArc(106, 8, 3),
      ...coinArc(146, 8, 3),
      ...coinRow(45, 8, 4),
      ...coinRow(115, 8, 4),
    ],
    enemies: [
      { kind: "goomba", x: 10, y: 13 },
      { kind: "drybones", x: 20, y: 13 },
      { kind: "thwomp", x: 35, y: 7 },
      { kind: "boo", x: 45, y: 13 },
      { kind: "drybones", x: 50, y: 13 },
      { kind: "goomba", x: 60, y: 13 },
      { kind: "thwomp", x: 75, y: 7 },
      { kind: "drybones", x: 85, y: 13 },
      { kind: "boo", x: 90, y: 13 },
      { kind: "thwomp", x: 115, y: 7 },
      { kind: "drybones", x: 120, y: 13 },
      { kind: "boo", x: 130, y: 13 },
    ],
    firebars: [
      { x: 30, y: 9, len: 3, speed: 1.84, dir: 1 },
      { x: 65, y: 9, len: 4, speed: 2.58, dir: -1 },
      { x: 95, y: 9, len: 3, speed: 1.84, dir: 1 },
      { x: 125, y: 9, len: 4, speed: 2.58, dir: -1 },
    ],
    checkpointX: 100,
    goalBoxX: null,
    boss: { roomStart: 150, roomEnd: 178, difficulty: 1 },
  },
];

// ワールド 2 (砂漠の国) を MARIO3_LEVELS に追加する。
MARIO3_LEVELS.push(
  {
    id: "2-1",
    name: "ワールド 2-1 さばくの丘",
    theme: "day",
    timeLimit: 300,
    width: 230,
    ground: [[0, 55], [59, 105], [109, 160], [164, 229]],
    blocks: [
      { x: 10, y: 9, kind: "question" },
      { x: 15, y: 5, kind: "mushroom" },
      { x: 30, y: 9, kind: "question" },
      { x: 50, y: 9, kind: "question" },
      { x: 60, y: 9, kind: "multicoin" },
      { x: 70, y: 5, kind: "leaf" },
      { x: 80, y: 9, kind: "question" },
      { x: 90, y: 11, kind: "note" },
      { x: 100, y: 9, kind: "question" },
      { x: 120, y: 9, kind: "question" },
      { x: 140, y: 9, kind: "hidden1up" },
      { x: 170, y: 9, kind: "question" },
      { x: 180, y: 11, kind: "note" },
      { x: 200, y: 9, kind: "multicoin" },
    ],
    pipes: [
      { x: 25, h: 2 },
      { x: 75, h: 3 },
      { x: 130, h: 2 },
    ],
    cannons: [
      { x: 85, h: 2 },
      { x: 170, h: 3 },
    ],
    coins: [
      ...coinArc(56, 8, 3),
      ...coinArc(106, 8, 3),
      ...coinArc(161, 8, 3),
      ...coinRow(20, 8, 4),
      ...coinRow(95, 5, 4),
      ...coinRow(150, 8, 5),
      ...coinRow(195, 8, 4),
    ],
    enemies: [
      { kind: "goomba", x: 12, y: 13 },
      { kind: "goomba", x: 35, y: 13 },
      { kind: "spiny", x: 45, y: 13 },
      { kind: "goomba", x: 55, y: 13 },
      { kind: "turtle", x: 60, y: 13 },
      { kind: "bobomb", x: 70, y: 13 },
      { kind: "spiny", x: 90, y: 13 },
      { kind: "goomba", x: 95, y: 13 },
      { kind: "turtle", x: 110, y: 13 },
      { kind: "hammer", x: 120, y: 13 },
      { kind: "goomba", x: 125, y: 13 },
      { kind: "spiny", x: 145, y: 13 },
      { kind: "bobomb", x: 150, y: 13 },
      { kind: "goomba", x: 165, y: 13 },
      { kind: "turtle", x: 170, y: 13 },
      { kind: "bobomb", x: 185, y: 13 },
      { kind: "spiny", x: 190, y: 13 },
      { kind: "goomba", x: 210, y: 13 },
    ],
    checkpointX: 115,
    goalBoxX: 220,
  },
  {
    id: "2-2",
    name: "ワールド 2-2 まっくらなどうくつ",
    theme: "underground",
    timeLimit: 300,
    width: 240,
    ground: [[0, 60], [64, 120], [124, 180], [184, 239]],
    blocks: [
      { x: 15, y: 9, kind: "question" },
      { x: 20, y: 5, kind: "mushroom" },
      { x: 40, y: 9, kind: "question" },
      { x: 50, y: 11, kind: "note" },
      { x: 70, y: 9, kind: "multicoin" },
      { x: 80, y: 9, kind: "question" },
      { x: 90, y: 5, kind: "leaf" },
      { x: 110, y: 11, kind: "note" },
      { x: 130, y: 9, kind: "question" },
      { x: 150, y: 9, kind: "question" },
      { x: 170, y: 9, kind: "question" },
      { x: 190, y: 9, kind: "hidden1up" },
      { x: 200, y: 11, kind: "note" },
      { x: 210, y: 9, kind: "question" },
    ],
    pipes: [
      { x: 35, h: 2 },
      { x: 115, h: 3 },
      { x: 175, h: 2 },
    ],
    coins: [
      ...coinArc(61, 8, 3),
      ...coinArc(121, 8, 3),
      ...coinArc(181, 8, 3),
      ...coinRow(25, 8, 4),
      ...coinRow(95, 5, 4),
      ...coinRow(145, 8, 5),
      ...coinRow(205, 8, 4),
    ],
    enemies: [
      { kind: "boo", x: 20, y: 13 },
      { kind: "drybones", x: 30, y: 13 },
      { kind: "thwomp", x: 50, y: 7 },
      { kind: "boo", x: 60, y: 13 },
      { kind: "drybones", x: 80, y: 13 },
      { kind: "boo", x: 100, y: 13 },
      { kind: "lakitu", x: 100, y: 3 },
      { kind: "thwomp", x: 120, y: 7 },
      { kind: "drybones", x: 130, y: 13 },
      { kind: "boo", x: 140, y: 13 },
      { kind: "drybones", x: 170, y: 13 },
      { kind: "boo", x: 180, y: 13 },
      { kind: "thwomp", x: 190, y: 7 },
      { kind: "drybones", x: 210, y: 13 },
      { kind: "boo", x: 220, y: 13 },
    ],
    checkpointX: 120,
    lifts: [
      // ドッスンの真下、穴 [120-124] を渡る水平リフト。タイミングが要る。
      { x: 121, y: 11, w: 3, axis: "x", range: 2, speed: 40 },
    ],
    goalBoxX: 230,
  },
  {
    id: "2-3",
    name: "ワールド 2-3 とげとげの空",
    theme: "day",
    timeLimit: 300,
    width: 230,
    ground: [[0, 50], [54, 100], [104, 150], [154, 229]],
    blocks: [
      { x: 10, y: 9, kind: "question" },
      { x: 15, y: 5, kind: "mushroom" },
      { x: 25, y: 11, kind: "note" },
      { x: 40, y: 9, kind: "question" },
      { x: 60, y: 9, kind: "multicoin" },
      { x: 65, y: 11, kind: "note" },
      { x: 70, y: 9, kind: "question" },
      { x: 75, y: 5, kind: "leaf" },
      { x: 105, y: 11, kind: "note" },
      { x: 110, y: 9, kind: "question" },
      { x: 120, y: 9, kind: "question" },
      { x: 145, y: 11, kind: "note" },
      { x: 150, y: 9, kind: "question" },
      { x: 185, y: 11, kind: "note" },
      { x: 190, y: 9, kind: "question" },
    ],
    pipes: [{ x: 45, h: 2 }],
    cannons: [
      { x: 60, h: 2 },
      { x: 160, h: 3 },
    ],
    coins: [
      { x: 100, y: 5 },
      { x: 101, y: 4 },
      { x: 102, y: 5 },
      ...coinArc(51, 8, 3),
      ...coinArc(101, 8, 3),
      ...coinArc(151, 8, 3),
      ...coinRow(20, 8, 4),
      ...coinRow(85, 5, 4),
      ...coinRow(130, 8, 5),
      ...coinRow(200, 8, 4),
    ],
    enemies: [
      { kind: "paragoomba", x: 20, y: 13 },
      { kind: "thwomp", x: 30, y: 7 },
      { kind: "bobomb", x: 40, y: 13 },
      { kind: "goomba", x: 55, y: 13 },
      { kind: "thwomp", x: 70, y: 7 },
      { kind: "paragoomba", x: 80, y: 13 },
      { kind: "bobomb", x: 90, y: 13 },
      { kind: "thwomp", x: 110, y: 7 },
      { kind: "goomba", x: 120, y: 13 },
      { kind: "paragoomba", x: 130, y: 13 },
      { kind: "bobomb", x: 140, y: 13 },
      { kind: "thwomp", x: 150, y: 7 },
      { kind: "paragoomba", x: 170, y: 13 },
      { kind: "bobomb", x: 180, y: 13 },
      { kind: "thwomp", x: 190, y: 7 },
      { kind: "bobomb", x: 196, y: 13 },
      { kind: "bobomb", x: 198, y: 13 },
      { kind: "bobomb", x: 200, y: 13 },
      { kind: "goomba", x: 210, y: 13 },
    ],
    checkpointX: 115,
    lifts: [
      // コイン弧へ上がる垂直リフト。
      { x: 100, y: 12, w: 2, axis: "y", range: 4, speed: 35 },
    ],
    goalBoxX: 220,
  },
  {
    id: "2-F",
    name: "ワールド 2-とりで ブンブンのとりで2",
    theme: "castle",
    timeLimit: 300,
    width: 200,
    ground: [[0, 60], [64, 120], [124, 199]],
    blocks: [
      { x: 15, y: 9, kind: "question" },
      { x: 25, y: 5, kind: "mushroom" },
      { x: 30, y: 9, kind: "hard" },
      { x: 45, y: 9, kind: "question" },
      { x: 55, y: 9, kind: "hard" },
      { x: 75, y: 9, kind: "question" },
      { x: 80, y: 9, kind: "hard" },
      { x: 85, y: 9, kind: "fire" },
      { x: 100, y: 9, kind: "hard" },
      { x: 105, y: 9, kind: "question" },
      { x: 130, y: 9, kind: "hard" },
      { x: 135, y: 9, kind: "question" },
    ],
    pipes: [],
    coins: [
      ...coinArc(61, 8, 3),
      ...coinArc(121, 8, 3),
      ...coinArc(165, 8, 3),
      ...coinRow(50, 8, 4),
      ...coinRow(110, 8, 4),
      ...coinRow(145, 8, 4),
    ],
    enemies: [
      { kind: "drybones", x: 20, y: 13 },
      { kind: "thwomp", x: 35, y: 7 },
      { kind: "boo", x: 45, y: 13 },
      { kind: "drybones", x: 50, y: 13 },
      { kind: "bobomb", x: 60, y: 13 },
      { kind: "thwomp", x: 70, y: 7 },
      { kind: "drybones", x: 90, y: 13 },
      { kind: "bobomb", x: 100, y: 13 },
      { kind: "thwomp", x: 110, y: 7 },
      { kind: "boo", x: 125, y: 13 },
      { kind: "drybones", x: 130, y: 13 },
      { kind: "thwomp", x: 145, y: 7 },
      { kind: "boo", x: 155, y: 13 },
    ],
    firebars: [
      { x: 30, y: 9, len: 3, speed: 2.58, dir: 1 },
      { x: 55, y: 9, len: 4, speed: 1.84, dir: -1 },
      { x: 80, y: 9, len: 3, speed: 2.58, dir: 1 },
      { x: 100, y: 9, len: 4, speed: 1.84, dir: -1 },
      { x: 130, y: 9, len: 3, speed: 2.58, dir: 1 },
    ],
    checkpointX: 110,
    goalBoxX: null,
    boss: { roomStart: 168, roomEnd: 198, difficulty: 2 },
  },
);
