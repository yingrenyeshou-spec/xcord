// マリオブラザーズ風プラットフォーマーのステージデータ。
// タイル 1 マス = 32px。行 0 が最上段、行 14 が最下段。地面の上面は行 13。
// 座標はすべてタイル単位 (x: 左から, y: 上から)。描画・物理は MarioBros.tsx 側で行う。

export const TILE = 32;
export const LEVEL_ROWS = 15;
export const GROUND_ROW = 13;

export type EnemyKind = "goomba" | "turtle" | "flyer";
export type BlockKind = "brick" | "question" | "mushroom" | "hard";

export interface BlockSpec {
  x: number;
  y: number;
  kind: BlockKind;
}

export interface PipeSpec {
  x: number; // 左端タイル (幅 2 マス)
  h: number; // 高さ (タイル数)
}

export interface CoinSpec {
  x: number;
  y: number;
}

export interface EnemySpec {
  kind: EnemyKind;
  x: number;
  y: number; // 歩行型は地面に立つタイル行、飛行型は中心のタイル行
}

export interface LevelSpec {
  id: string;
  name: string;
  timeLimit: number; // 秒
  width: number; // タイル数
  /** 地面の区間 [開始タイル, 終了タイル (含む)]。行 13〜14 を埋める。 */
  ground: [number, number][];
  blocks: BlockSpec[];
  pipes: PipeSpec[];
  coins: CoinSpec[];
  enemies: EnemySpec[];
  flagX: number; // ゴールの旗のタイル x
  /** チェックポイント旗のタイル x (ここを越えると死んだときにここから復活する)。 */
  checkpointX?: number;
}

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
    out.push({ x: x + i, y: y - Math.round(Math.sin(Math.PI * t) * 2) });
  }
  return out;
}

/** 横一列のコイン。 */
function coinRow(x: number, y: number, n: number): CoinSpec[] {
  const out: CoinSpec[] = [];
  for (let i = 0; i < n; i++) out.push({ x: x + i, y });
  return out;
}

export const MARIO_LEVELS: LevelSpec[] = [
  {
    id: "1-1",
    name: "ステージ 1-1",
    timeLimit: 200,
    width: 180,
    ground: [
      [0, 28],
      [32, 55],
      [58, 90],
      [95, 130],
      [134, 179],
    ],
    blocks: [
      { x: 20, y: 9, kind: "question" },
      { x: 22, y: 9, kind: "brick" },
      { x: 23, y: 9, kind: "question" },
      { x: 24, y: 9, kind: "brick" },
      { x: 23, y: 5, kind: "mushroom" },
      { x: 60, y: 9, kind: "brick" },
      { x: 61, y: 9, kind: "question" },
      { x: 62, y: 9, kind: "brick" },
      { x: 61, y: 5, kind: "question" },
      { x: 100, y: 9, kind: "question" },
      { x: 103, y: 9, kind: "brick" },
      { x: 104, y: 9, kind: "brick" },
      { x: 140, y: 9, kind: "question" },
      { x: 142, y: 9, kind: "question" },
      { x: 145, y: 9, kind: "brick" },
      { x: 146, y: 9, kind: "question" },
      { x: 147, y: 9, kind: "brick" },
      { x: 118, y: 11, kind: "brick" }, // 高い土管 (x=120, h=4) への踏み台
      ...stairBlocks(150, true, 4),
      ...stairBlocks(154, false, 4),
    ],
    pipes: [
      { x: 40, h: 2 },
      { x: 48, h: 3 },
      { x: 110, h: 2 },
      { x: 120, h: 4 },
    ],
    coins: [
      ...coinArc(29, 8, 4),
      ...coinArc(56, 8, 3),
      ...coinArc(91, 8, 5),
      ...coinArc(131, 8, 4),
      ...coinRow(64, 8, 5),
      { x: 36, y: 7 },
      { x: 114, y: 6 },
    ],
    enemies: [
      { kind: "goomba", x: 35, y: 12 },
      { kind: "goomba", x: 45, y: 12 },
      { kind: "goomba", x: 66, y: 12 },
      { kind: "goomba", x: 80, y: 12 },
      { kind: "goomba", x: 105, y: 12 },
      { kind: "goomba", x: 118, y: 12 },
      { kind: "goomba", x: 136, y: 12 },
      { kind: "goomba", x: 148, y: 12 },
    ],
    flagX: 168,
    checkpointX: 86,
  },
  {
    id: "1-2",
    name: "ステージ 1-2",
    timeLimit: 220,
    width: 200,
    ground: [
      [0, 25],
      [29, 48],
      [52, 75],
      [80, 100],
      [104, 140],
      [145, 199],
    ],
    blocks: [
      { x: 15, y: 9, kind: "question" },
      { x: 17, y: 9, kind: "brick" },
      { x: 18, y: 9, kind: "question" },
      { x: 19, y: 9, kind: "brick" },
      { x: 18, y: 5, kind: "mushroom" },
      { x: 55, y: 9, kind: "question" },
      { x: 56, y: 9, kind: "question" },
      { x: 60, y: 9, kind: "brick" },
      { x: 82, y: 9, kind: "question" },
      { x: 85, y: 9, kind: "brick" },
      { x: 86, y: 9, kind: "question" },
      { x: 87, y: 9, kind: "brick" },
      { x: 86, y: 11, kind: "brick" },
      { x: 106, y: 9, kind: "question" },
      { x: 110, y: 5, kind: "question" },
      { x: 112, y: 9, kind: "brick" },
      { x: 150, y: 9, kind: "question" },
      { x: 152, y: 9, kind: "question" },
      { x: 160, y: 9, kind: "brick" },
      { x: 161, y: 9, kind: "brick" },
      ...stairBlocks(165, true, 4),
      ...stairBlocks(169, false, 4),
    ],
    pipes: [
      { x: 33, h: 3 },
      { x: 44, h: 2 },
      { x: 88, h: 4 },
      { x: 118, h: 3 },
      { x: 130, h: 2 },
    ],
    coins: [
      ...coinArc(26, 8, 4),
      ...coinArc(49, 8, 4),
      ...coinArc(76, 8, 5),
      ...coinArc(101, 8, 4),
      ...coinArc(141, 8, 5),
      ...coinRow(58, 8, 4),
      ...coinRow(122, 8, 4),
    ],
    enemies: [
      { kind: "goomba", x: 30, y: 12 },
      { kind: "goomba", x: 38, y: 12 },
      { kind: "goomba", x: 54, y: 12 },
      { kind: "goomba", x: 70, y: 12 },
      { kind: "goomba", x: 84, y: 12 },
      { kind: "goomba", x: 96, y: 12 },
      { kind: "goomba", x: 108, y: 12 },
      { kind: "goomba", x: 122, y: 12 },
      { kind: "goomba", x: 134, y: 12 },
      { kind: "goomba", x: 150, y: 12 },
      { kind: "turtle", x: 62, y: 12 },
      { kind: "turtle", x: 92, y: 12 },
      { kind: "turtle", x: 126, y: 12 },
      { kind: "turtle", x: 146, y: 12 },
    ],
    flagX: 188,
    checkpointX: 98,
  },
  {
    id: "1-3",
    name: "ステージ 1-3",
    timeLimit: 240,
    width: 220,
    ground: [
      [0, 22],
      [27, 45],
      [50, 68],
      [74, 95],
      [100, 118],
      [124, 150],
      [156, 180],
      [186, 219],
    ],
    blocks: [
      { x: 12, y: 9, kind: "question" },
      { x: 14, y: 9, kind: "brick" },
      { x: 15, y: 9, kind: "question" },
      { x: 16, y: 9, kind: "brick" },
      { x: 15, y: 5, kind: "mushroom" },
      { x: 52, y: 9, kind: "question" },
      { x: 53, y: 9, kind: "question" },
      { x: 60, y: 9, kind: "brick" },
      { x: 61, y: 9, kind: "question" },
      { x: 76, y: 9, kind: "question" },
      { x: 78, y: 5, kind: "question" },
      { x: 102, y: 9, kind: "brick" },
      { x: 103, y: 9, kind: "brick" },
      { x: 126, y: 9, kind: "question" },
      { x: 130, y: 9, kind: "brick" },
      { x: 131, y: 9, kind: "question" },
      { x: 132, y: 9, kind: "brick" },
      { x: 158, y: 9, kind: "question" },
      { x: 165, y: 9, kind: "brick" },
      { x: 165, y: 5, kind: "mushroom" },
      { x: 172, y: 9, kind: "brick" },
      { x: 173, y: 9, kind: "question" },
      { x: 36, y: 11, kind: "brick" },
      { x: 108, y: 11, kind: "brick" },
      ...stairBlocks(190, true, 4),
      ...stairBlocks(194, false, 4),
    ],
    pipes: [
      { x: 30, h: 2 },
      { x: 38, h: 4 },
      { x: 80, h: 3 },
      { x: 110, h: 4 },
      { x: 140, h: 2 },
      { x: 170, h: 3 },
    ],
    coins: [
      ...coinArc(23, 8, 5),
      ...coinArc(46, 8, 5),
      ...coinArc(69, 8, 6),
      ...coinArc(96, 8, 5),
      ...coinArc(119, 8, 6),
      ...coinArc(151, 8, 6),
      ...coinArc(181, 8, 6),
      ...coinRow(56, 8, 3),
      ...coinRow(134, 8, 3),
    ],
    enemies: [
      { kind: "goomba", x: 28, y: 12 },
      { kind: "goomba", x: 40, y: 12 },
      { kind: "goomba", x: 56, y: 12 },
      { kind: "goomba", x: 76, y: 12 },
      { kind: "goomba", x: 86, y: 12 },
      { kind: "goomba", x: 104, y: 12 },
      { kind: "goomba", x: 116, y: 12 },
      { kind: "goomba", x: 130, y: 12 },
      { kind: "goomba", x: 148, y: 12 },
      { kind: "goomba", x: 162, y: 12 },
      { kind: "goomba", x: 178, y: 12 },
      { kind: "goomba", x: 196, y: 12 },
      { kind: "turtle", x: 64, y: 12 },
      { kind: "turtle", x: 78, y: 12 },
      { kind: "turtle", x: 108, y: 12 },
      { kind: "turtle", x: 136, y: 12 },
      { kind: "turtle", x: 166, y: 12 },
      { kind: "turtle", x: 188, y: 12 },
      { kind: "flyer", x: 60, y: 6 },
      { kind: "flyer", x: 95, y: 6 },
      { kind: "flyer", x: 145, y: 5 },
      { kind: "flyer", x: 175, y: 6 },
    ],
    flagX: 208,
    checkpointX: 112,
  },
];

// ---- ビルド済みレベル ----

export const ENEMY_SIZE: Record<EnemyKind, { w: number; h: number }> = {
  goomba: { w: 28, h: 26 },
  turtle: { w: 30, h: 32 },
  flyer: { w: 30, h: 24 },
};

export interface BuiltEnemy {
  kind: EnemyKind;
  x: number; // px (左上)
  y: number; // px (左上)
  baseY: number; // 飛行型の上下運動の中心 y
}

export interface BuiltLevel {
  spec: LevelSpec;
  width: number; // タイル数
  height: number; // タイル数
  grid: string[]; // height 行 × width 文字 ("." = 空き)
  enemies: BuiltEnemy[];
  coins: { x: number; y: number }[]; // px (中心)
  flagPx: number; // 旗の x (px)
  /** チェックポイント旗の x 座標 (px)。ないステージは null。 */
  checkpointPx: number | null;
  spawnX: number; // px
  spawnY: number; // px (小さい状態の左上 y)
}

const BLOCK_CHAR: Record<BlockKind, string> = {
  brick: "B",
  question: "?",
  mushroom: "M",
  hard: "=",
};

export function buildLevel(spec: LevelSpec): BuiltLevel {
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
    rows[b.y][b.x] = BLOCK_CHAR[b.kind];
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
  const grid = rows.map((r) => r.join(""));
  const enemies: BuiltEnemy[] = spec.enemies.map((e) => {
    const size = ENEMY_SIZE[e.kind];
    if (e.kind === "flyer") {
      const cy = e.y * TILE + TILE / 2;
      return { kind: e.kind, x: e.x * TILE + (TILE - size.w) / 2, y: cy - size.h / 2, baseY: cy };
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
    flagPx: spec.flagX * TILE,
    checkpointPx: spec.checkpointX != null ? spec.checkpointX * TILE : null,
    spawnX: 2 * TILE,
    spawnY: GROUND_ROW * TILE - 28,
  };
}
