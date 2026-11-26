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

/** SMB3 のワールド別テーマ。本家 SMB3 の 8 ワールドに対応 (草原・砂漠・水・巨大・空・氷・土管・闇)。
 *  既存の 5 テーマ (LevelTheme) に SMB3 専用の 6 テーマを追加。SMB1 (marioLevels.ts) には触らない。 */
export type LevelTheme3 =
  | LevelTheme
  | "desert" // ワールド2 砂漠：オレンジの空・砂・ピラミッド
  | "giant" // ワールド4 巨大：巨大な敵・大きな丘
  | "sky" // ワールド5 空：雲の上の足場・雲海
  | "ice" // ワールド6 氷：白・水色・滑る床
  | "pipe" // ワールド7 土管：緑の土管だらけ
  | "dark"; // ワールド8 闇：黒・赤・溶岩

export interface BlockSpec3 {
  x: number;
  y: number;
  kind: BlockKind3;
}

export interface EnemySpec3 {
  kind: EnemyKind3;
  x: number;
  y: number; // 歩行型は地面に立つタイル行、ドッスンはぶら下がるタイル行、飛行型は中心のタイル行
  giant?: boolean; // 巨大な敵 (ワールド4「巨大」の巨大クリボー等。2倍サイズで描画・判定。buildLevel3 が BuiltEnemy3 へ渡し、MarioBros3.tsx の createWorld で w/h を2倍にする)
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
  theme?: LevelTheme3;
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
  giant?: boolean; // 巨大な敵 (EnemySpec3.giant を引き継ぐ)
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
      return { kind: e.kind, giant: e.giant === true, x: e.x * TILE + (TILE - size.w) / 2, y: cy - size.h / 2, baseY: cy };
    }
    if (e.kind === "lakitu") {
      return { kind: e.kind, giant: e.giant === true, x: e.x * TILE, y: e.y * TILE, baseY: e.y * TILE + 18 };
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
        kind: e.kind, giant: e.giant === true,
        x: e.x * TILE + (TILE - size.w) / 2,
        y: pipeTopY - size.h + 34,
        baseY: pipeTopY,
      };
    }
    if (e.kind === "thwomp") {
      // ドッスン: 指定した行にぶら下がる (地面には置かない)
      return {
        kind: e.kind, giant: e.giant === true,
        x: e.x * TILE + (TILE - size.w) / 2,
        y: e.y * TILE,
        baseY: e.y * TILE,
      };
    }
    return {
      kind: e.kind, giant: e.giant === true,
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
// クリア可能性の前提 (SMB1 と同じ): 穴は最大 6 マス (幅 5 以上の穴の近くには
// 音符ブロックや雲の足場など回復手段を置く)、h=4 の土管には y=11 の
// 踏み台を付ける、ゴールボックス前は 6 マス以上の平地、雲の足場は y=9/6/3 の 3 段。
// テーマ割当 (本家 SMB3 の 8 ワールドに対応): 1-1 草原(day)、1-2 土管のどうくつ(pipe)、
// 1-3 空(sky)、1-4 草原(day)、1-F 砦(castle)、2-1 砂漠(desert)、2-2 闇(dark)、
// 2-3 砂漠(desert)、2-F 砦(castle)、3-1 水(water)、4-1 巨大(giant)、5-1 空(sky)、7-1 土管(pipe)、
// 6-1 氷(ice)、6-F 氷の砦(ice)、8-1 闇(dark)。
// 注意: theme は見た目だけでなく物理も決める (water=泳ぎ・ice=滑り。MarioBros3.tsx 参照)。
// 2026-11-24 の M-18 修正で 1-4 は泳ぎを失い、3-1 は泳ぎになり氷の滑りを失った。
// 物理を保ったまま直す別案はコース内容の移し替え (1-4 の水中内容→3-1、3-1 の氷内容→6-1)。
// 出典: MarioWiki「Desert Land」「Super Mario Bros. 3」/ SMB3 取扱説明書 (world-of-nintendo.com)。

export const MARIO3_LEVELS: LevelSpec3[] = [
  {
    id: "1-1",
    name: "ワールド 1-1 はじまりの草原",
    theme: "day",
    timeLimit: 240, // 2026-11-21: 300→240。3面磨きで制限時間を絞る (実時間は 2.5 倍速で減るため実質 96 秒)
    width: 210,
    ground: [[0, 55], [59, 100], [105, 150], [156, 209]],
    blocks: [
      { x: 8, y: 9, kind: "question" },
      { x: 9, y: 9, kind: "brick" },
      { x: 10, y: 9, kind: "question" },
      { x: 10, y: 5, kind: "mushroom" },
      { x: 11, y: 9, kind: "brick" },
      { x: 25, y: 9, kind: "question" },
      { x: 35, y: 9, kind: "brick" },
      { x: 36, y: 9, kind: "brick" }, // 2026-11-21: multicoin→brick。1面のアイテムを減らす (10 枚コインのシャワーは後半の 145 だけ残す)
      { x: 37, y: 9, kind: "brick" },
      { x: 38, y: 9, kind: "question" },
      { x: 50, y: 9, kind: "question" },
      { x: 52, y: 9, kind: "question" }, // 2026-11-21: このは (leaf) を削除。1面のパワーアップは最初のキノコだけにして、タヌキは 1-2 の火の玉バーの先で取る設計にする
      { x: 55, y: 9, kind: "question" },
      { x: 75, y: 9, kind: "question" },
      { x: 76, y: 9, kind: "brick" },
      { x: 77, y: 9, kind: "question" },
      { x: 85, y: 11, kind: "note" },
      { x: 95, y: 9, kind: "hidden1up" },
      { x: 97, y: 11, kind: "hard" },
      { x: 100, y: 11, kind: "hard" },
      { x: 105, y: 9, kind: "question" },
      { x: 120, y: 9, kind: "brick" },
      { x: 121, y: 9, kind: "brick" },
      { x: 122, y: 9, kind: "brick" },
      { x: 135, y: 9, kind: "question" },
      { x: 145, y: 9, kind: "multicoin" },
      { x: 149, y: 11, kind: "note" },
      { x: 160, y: 9, kind: "question" }, // 2026-11-21: 終盤のごほうび。キラー砲台 (x=135) とボムへい (x=172) の間の小休止
      { x: 170, y: 11, kind: "note" },
      ...stairBlocks(40, true, 3),
      ...stairBlocks(88, false, 2),
      ...stairBlocks(175, true, 5),
      ...stairBlocks(185, false, 5),
    ],
    pipes: [
      { x: 20, h: 2 },
      { x: 45, h: 3 },
      { x: 70, h: 2 },
      { x: 98, h: 4 },
      { x: 130, h: 3 },
    ],
    cannons: [
      // 2026-11-21: キラー砲台を初登場。? ブロック (x=135) の前で弾幕を張る
      { x: 135, h: 2 },
    ],
    lifts: [
      // 2026-11-21: 幅 5 の穴 (151-155) を渡る水平リフト。タイミングを計って乗る
      { x: 151, y: 11, w: 2, axis: "x", range: 3, speed: 40 },
    ],
    coins: [
      ...coinArc(56, 8, 3),
      ...coinArc(101, 8, 3),
      ...coinArc(151, 8, 3), // 2026-11-21: 幅 5 の穴 (151-155) の上の渡り目印。リフトと一緒に渡る
      ...coinRow(15, 8, 4),
      ...coinRow(50, 5, 3),
      ...coinRow(170, 8, 5),
    ],
    enemies: [
      { kind: "goomba", x: 12, y: 13 },
      { kind: "goomba", x: 22, y: 13 }, // 2026-11-19: 最初の間隔を 6→10 タイルに (踏んで死ぬ連鎖を避ける。土管 x=20-21 と被らないよう 22)
      { kind: "goomba", x: 26, y: 13 },
      { kind: "turtle", x: 30, y: 13 },
      { kind: "goomba", x: 33, y: 13 },
      { kind: "piranha", x: 45, y: 13 }, // 2026-11-21: h=3 の土管からパックン。土管ホッピングに待ちが要る
      { kind: "paragoomba", x: 47, y: 13 },
      { kind: "goomba", x: 52, y: 13 },
      { kind: "goomba", x: 55, y: 13 }, // 2026-11-24: メット→クリボー (M-10。1-1 はクリボー・ノコノコ中心に)
      { kind: "goomba", x: 59, y: 13 }, // 2026-11-21: 58→59。58 は穴 (56-58) の上で湧いて即消えていた (監査で発覚)。穴明けの最初の地面に置き、左へ歩いて穴に落ちる本家通りの動きにする
      { kind: "goomba", x: 62, y: 13 }, // 2026-11-24: トゲゾー→クリボー (M-10)
      { kind: "turtle", x: 65, y: 13 },
      { kind: "goomba", x: 72, y: 13 },
      { kind: "paragoomba", x: 78, y: 13 },
      { kind: "goomba", x: 82, y: 13 }, // 2026-11-24: メット→クリボー (M-10)。音符ブロック (x=85) の手前
      { kind: "turtle", x: 95, y: 13 },
      { kind: "paragoomba", x: 110, y: 13 },
      { kind: "turtle", x: 112, y: 13 }, // 2026-11-24: ハンマーブロス→ノコノコ (M-10)。チェックポイント直後
      { kind: "turtle", x: 120, y: 13 },
      { kind: "goomba", x: 128, y: 13 }, // 2026-11-24: トゲゾー→クリボー (M-10)。砲台 (x=135) の手前
      { kind: "piranha", x: 130, y: 13 }, // 2026-11-21: h=3 の土管からパックン 2 体目
      { kind: "paragoomba", x: 140, y: 13 },
      { kind: "flyer", x: 145, y: 7 },
      { kind: "flyer", x: 160, y: 6 }, // 2026-11-21: 空飛ぶノコノコ 2 体目。終盤の上空を制圧
      { kind: "paragoomba", x: 165, y: 13 },
      { kind: "bobomb", x: 172, y: 13 }, // 2026-11-21: ボムへい。踏むと爆発するので階段 (x=175) の手前で足止め
      { kind: "flyer", x: 195, y: 8 },
    ],
    checkpointX: 105,
    goalBoxX: 200,
  },
  {
    id: "1-2",
    name: "ワールド 1-2 土管のどうくつ",
    theme: "pipe",
    timeLimit: 240, // 2026-11-21: 300→240。3面磨きで制限時間を絞る
    width: 230,
    ground: [[0, 45], [52, 95], [99, 140], [146, 229]],
    blocks: [
      { x: 12, y: 9, kind: "question" },
      { x: 20, y: 9, kind: "question" },
      { x: 25, y: 5, kind: "mushroom" },
      { x: 27, y: 11, kind: "hard" },
      { x: 30, y: 11, kind: "hard" },
      { x: 40, y: 9, kind: "question" },
      { x: 44, y: 11, kind: "note" },
      { x: 55, y: 9, kind: "brick" },
      { x: 56, y: 9, kind: "brick" },
      { x: 57, y: 9, kind: "question" },
      { x: 63, y: 9, kind: "brick" }, // 2026-11-21: multicoin→brick。2面のアイテムを減らす (10 枚コインは 195 だけ残す)
      { x: 75, y: 9, kind: "question" },
      { x: 75, y: 5, kind: "leaf" },
      { x: 79, y: 11, kind: "hard" },
      { x: 79, y: 9, kind: "hard" }, // 2026-11-21: ファイアバーの支点 (下の y=11 と合わせて 2 段の柱)。このは (x=75) を取るにはバーの回転を待つ
      { x: 82, y: 11, kind: "hard" },
      { x: 90, y: 11, kind: "note" },
      { x: 90, y: 9, kind: "hidden1up" },
      { x: 100, y: 9, kind: "question" },
      { x: 119, y: 9, kind: "question" },
      { x: 139, y: 11, kind: "note" },
      { x: 152, y: 9, kind: "question" },
      { x: 165, y: 9, kind: "question" }, // 2026-11-21: テレサ (x=165) の上のごほうび
      { x: 175, y: 9, kind: "question" },
      { x: 185, y: 9, kind: "question" },
      { x: 195, y: 9, kind: "multicoin" },
      { x: 199, y: 11, kind: "hard" },
      { x: 202, y: 11, kind: "hard" },
      { x: 210, y: 9, kind: "question" },
      ...stairBlocks(130, true, 2),
      ...stairBlocks(160, false, 3),
    ],
    pipes: [
      { x: 10, h: 2 },
      { x: 18, h: 3 },
      { x: 28, h: 4 },
      { x: 38, h: 2 },
      { x: 60, h: 3 },
      { x: 70, h: 2 },
      { x: 80, h: 4 },
      { x: 105, h: 3 },
      { x: 115, h: 2 },
      { x: 155, h: 3 },
      { x: 170, h: 2 },
      { x: 190, h: 2 },
      { x: 205, h: 3 },
    ],
    coins: [
      ...coinArc(46, 8, 3),
      ...coinArc(96, 8, 3),
      ...coinArc(141, 8, 3), // 2026-11-21: 幅 5 の穴 (141-145) の上の渡り目印。リフトと一緒に渡る
      ...coinRow(20, 8, 4),
      ...coinRow(120, 5, 4),
      ...coinRow(195, 8, 5),
    ],
    enemies: [
      { kind: "piranha", x: 18, y: 13 },
      { kind: "goomba", x: 14, y: 13 },
      { kind: "piranha", x: 28, y: 13 }, // 2026-11-21: パックン追加。h=4 の土管から
      { kind: "turtle", x: 35, y: 13 },
      { kind: "goomba", x: 42, y: 13 },
      { kind: "buzzy", x: 55, y: 13 },
      { kind: "buzzy", x: 58, y: 13 }, // 2026-11-21: メット 2 体目。穴 (46-51) の出口を固める
      { kind: "piranha", x: 60, y: 13 },
      { kind: "paragoomba", x: 65, y: 13 },
      { kind: "spiny", x: 68, y: 13 }, // 2026-11-21: トゲゾー。踏めない
      { kind: "turtle", x: 75, y: 13 },
      { kind: "goomba", x: 90, y: 13 },
      { kind: "buzzy", x: 100, y: 13 },
      { kind: "thwomp", x: 100, y: 7 }, // 2026-11-21: ドッスン。真下に来ると落下 (メットの上)
      { kind: "piranha", x: 105, y: 13 },
      { kind: "bobomb", x: 118, y: 13 }, // 2026-11-21: ボムへい。? ブロック (x=119) の手前
      { kind: "turtle", x: 120, y: 13 },
      { kind: "goomba", x: 135, y: 13 },
      { kind: "buzzy", x: 148, y: 13 },
      { kind: "hammer", x: 150, y: 13 }, // 2026-11-21: ハンマーブロス。幅 5 の穴 (141-145) の出口でハンマーの雨
      { kind: "piranha", x: 155, y: 13 },
      { kind: "boo", x: 165, y: 13 }, // 2026-11-21: テレサ。見ている間は止まる
      { kind: "piranha", x: 170, y: 13 }, // 2026-11-21: パックン追加
      { kind: "spiny", x: 180, y: 13 }, // 2026-11-21: トゲゾー 2 体目
      { kind: "paragoomba", x: 185, y: 13 },
      { kind: "piranha", x: 190, y: 13 },
      { kind: "goomba", x: 210, y: 13 },
    ],
    warps: [
      // 隠しワープ: 目立たない h=2 の土管 (x=115) からワールド 3 (3-1 こおりの丘) へ。
      { pipeX: 115, toWorld: 3 },
    ],
    firebars: [
      // 2026-11-21: ファイアバーを初登場。このは (x=75) を取るにはバーの回転を待つ
      { x: 79, y: 9, len: 3, speed: 2.58, dir: 1 },
    ],
    lifts: [
      // 2026-11-21: 幅 5 の穴 (141-145) を渡る水平リフト。ハンマーブロス (x=150) の射線の下を渡る
      { x: 141, y: 11, w: 3, axis: "x", range: 3, speed: 35 },
    ],
    checkpointX: 125,
    goalBoxX: 220,
  },
  {
    id: "1-3",
    name: "ワールド 1-3 そらのさんぽみち",
    theme: "sky",
    timeLimit: 240, // 2026-11-21: 300→240。3面磨きで制限時間を絞る
    width: 220,
    ground: [[0, 38], [42, 88], [95, 140], [143, 219]],
    blocks: [
      { x: 10, y: 9, kind: "question" },
      { x: 15, y: 5, kind: "mushroom" },
      { x: 20, y: 11, kind: "note" },
      { x: 30, y: 9, kind: "question" },
      { x: 60, y: 11, kind: "note" },
      { x: 70, y: 9, kind: "question" }, // 2026-11-21: このは (leaf) を削除。3面のパワーアップはキノコとスターだけにする
      { x: 100, y: 11, kind: "note" },
      { x: 100, y: 5, kind: "hidden1up" }, // 2026-11-21: 音符ブロック (y=11) で跳ねて見つける隠し 1UP
      { x: 110, y: 9, kind: "question" },
      { x: 130, y: 9, kind: "star" },
      { x: 145, y: 9, kind: "question" }, // 2026-11-21: ジュゲム (x=145) の下のごほうび
      { x: 152, y: 9, kind: "question" },
      { x: 160, y: 11, kind: "note" },
      { x: 180, y: 9, kind: "question" },
      ...cloudDeck(39, 9, 4).blocks,
      ...cloudDeck(60, 6, 4).blocks,
      ...cloudDeck(89, 6, 6).blocks,
      ...cloudDeck(141, 9, 4).blocks,
      ...cloudDeck(170, 3, 5).blocks,
    ],
    pipes: [{ x: 55, h: 2 }],
    cannons: [
      // 2026-11-21: キラー砲台を初登場。終盤 (x=185-210) の空中戦に弾幕を足す
      { x: 190, h: 2 },
    ],
    coins: [
      ...cloudDeck(39, 9, 4).coins,
      ...cloudDeck(60, 6, 4).coins,
      ...cloudDeck(89, 6, 6).coins,
      ...cloudDeck(141, 9, 4).coins,
      ...cloudDeck(170, 3, 5).coins,
      ...coinRow(25, 8, 4),
      ...coinRow(175, 8, 5),
    ],
    enemies: [
      { kind: "paragoomba", x: 15, y: 13 },
      { kind: "paragoomba", x: 25, y: 13 },
      { kind: "goomba", x: 30, y: 13 },
      { kind: "paragoomba", x: 35, y: 13 }, // 2026-11-21: パタクリボー追加。序盤から羽付きで来る
      { kind: "paragoomba", x: 45, y: 13 }, // 2026-11-24: 密度上げ。最初の穴 (39-41) の出口
      { kind: "flyer", x: 40, y: 6 }, // 2026-11-21: 空飛ぶノコノコ。最初の穴 (39-41) の上で待ち構える
      { kind: "paragoomba", x: 50, y: 13 },
      { kind: "flyer", x: 65, y: 7 },
      { kind: "flycheep", x: 70, y: 8 },
      { kind: "paragoomba", x: 75, y: 13 },
      { kind: "goomba", x: 85, y: 13 },
      { kind: "flycheep", x: 90, y: 7 }, // 2026-11-21: 空飛ぶプクプク追加。幅 6 の穴 (89-94) の上で
      { kind: "paragoomba", x: 100, y: 13 },
      { kind: "spiny", x: 105, y: 13 }, // 2026-11-21: トゲゾー。雲の足場の手前で踏めない壁
      { kind: "goomba", x: 110, y: 13 },
      { kind: "flyer", x: 120, y: 6 },
      { kind: "paragoomba", x: 130, y: 13 },
      { kind: "buzzy", x: 135, y: 13 }, // 2026-11-21: メット。スター (x=130) を取った直後の壁
      { kind: "lakitu", x: 145, y: 3 },
      { kind: "paragoomba", x: 145, y: 13 }, // 2026-11-21: ジュゲムの下にもパタクリボー。上下の挟み撃ち
      { kind: "flycheep", x: 138, y: 7 }, // 2026-11-24: 密度上げ。ジュゲム (x=145) の手前の上空
      { kind: "flycheep", x: 150, y: 7 },
      { kind: "goomba", x: 155, y: 13 },
      { kind: "paragoomba", x: 160, y: 13 },
      { kind: "flyer", x: 170, y: 6 }, // 2026-11-21: 空飛ぶノコノコ追加。高い雲の足場 (y=3) への道を塞ぐ
      { kind: "lakitu", x: 175, y: 3 }, // 2026-11-21: ジュゲム 2 体目。終盤はトゲゾーの雨
      { kind: "flyer", x: 185, y: 7 },
      { kind: "flycheep", x: 205, y: 7 }, // 2026-11-21: 空飛ぶプクプク追加。ゴール前の最後の壁
      { kind: "goomba", x: 200, y: 13 },
    ],
    checkpointX: 110,
    lifts: [
      // 穴 [89-94] の上で上昇する垂直リフト。雲の足場 (y=6) の下を往復する。
      { x: 91, y: 12, w: 2, axis: "y", range: 5, speed: 35 },
      // 地上を横に動くリフト。雲の足場への踏み台になる。
      { x: 150, y: 11, w: 3, axis: "x", range: 3, speed: 40 },
    ],
    goalBoxX: 210,
  },
  {
    id: "1-4",
    name: "ワールド 1-4 プクプクのどうくつ",
    theme: "day",
    timeLimit: 300, // 2026-11-25: 400→300
    width: 240,
    ground: [[0, 239]],
    blocks: [
      { x: 20, y: 9, kind: "question" },
      { x: 30, y: 5, kind: "mushroom" },
      { x: 50, y: 9, kind: "question" },
      { x: 80, y: 9, kind: "question" },
      { x: 85, y: 11, kind: "note" },
      { x: 100, y: 9, kind: "question" }, // 2026-11-24: ファイア→? (アイテムを減らす)。キノコ (x=30) だけ残す
      { x: 120, y: 9, kind: "question" },
      { x: 150, y: 9, kind: "hidden1up" },
      { x: 160, y: 9, kind: "question" },
      { x: 179, y: 11, kind: "hard" },
      { x: 182, y: 11, kind: "hard" },
      { x: 200, y: 9, kind: "question" },
      { x: 220, y: 9, kind: "brick" },
      { x: 221, y: 9, kind: "brick" },
    ],
    pipes: [
      { x: 40, h: 2 },
      { x: 90, h: 3 },
      { x: 140, h: 2 },
      { x: 180, h: 4 },
      { x: 210, h: 3 },
    ],
    coins: [
      ...coinRow(15, 8, 5),
      ...coinRow(45, 10, 4),
      ...coinRow(70, 8, 5),
      ...coinRow(105, 10, 4),
      ...coinRow(110, 8, 4), // 2026-11-24: コインを増やす
      ...coinRow(130, 8, 4),
      ...coinRow(165, 10, 4),
      ...coinRow(195, 8, 4),
    ],
    enemies: [
      { kind: "goomba", x: 10, y: 13 },
      { kind: "goomba", x: 15, y: 13 }, // 2026-11-24: 密度上げ (M-18 で草原化したので陸の敵を追加)
      { kind: "goomba", x: 25, y: 13 }, // 2026-11-25 チケット1: 敵 21→27。スカスカの中盤に陸の敵を追加
      { kind: "flycheep", x: 30, y: 9 }, // 2026-11-24: プクプク→空飛ぶプクプク (M-18。陸の面では飛ぶ魚)
      { kind: "piranha", x: 40, y: 13 },
      { kind: "blooper", x: 50, y: 7 },
      { kind: "turtle", x: 55, y: 13 }, // 2026-11-25 チケット1
      { kind: "flycheep", x: 60, y: 8 },
      { kind: "flycheep", x: 70, y: 8 },
      { kind: "goomba", x: 75, y: 13 }, // 2026-11-25 チケット1
      { kind: "flycheep", x: 90, y: 10 },
      { kind: "blooper", x: 100, y: 7 },
      { kind: "turtle", x: 110, y: 13 }, // 2026-11-24: 密度上げ。ノコノコを追加
      { kind: "flycheep", x: 120, y: 8 },
      { kind: "flycheep", x: 130, y: 7 },
      { kind: "turtle", x: 135, y: 13 }, // 2026-11-25 チケット1
      { kind: "piranha", x: 140, y: 13 },
      { kind: "flycheep", x: 150, y: 9 },
      { kind: "blooper", x: 160, y: 7 },
      { kind: "goomba", x: 170, y: 13 }, // 2026-11-25 チケット1
      { kind: "paragoomba", x: 185, y: 13 }, // 2026-11-24: 密度上げ。土管 (x=180) の先
      { kind: "flycheep", x: 190, y: 8 },
      { kind: "blooper", x: 200, y: 7 },
      { kind: "piranha", x: 210, y: 13 },
      { kind: "flycheep", x: 215, y: 8 }, // 2026-11-25 チケット1
      { kind: "goomba", x: 225, y: 13 },
      { kind: "goomba", x: 232, y: 13 },
    ],
    // 2026-11-24: 中間チェックポイントを外す (M-17。本家 SMB3 には中間ポイントがない)。1-1〜1-3 のみ残す。
    lifts: [
      // どうくつを横に漂う足場 (2 個)。休憩所になる。
      { x: 65, y: 11, w: 3, axis: "x", range: 4, speed: 35 },
      { x: 165, y: 10, w: 2, axis: "x", range: 4, speed: 40 },
    ],
    goalBoxX: 230,
  },
  {
    id: "1-F",
    name: "ワールド 1-とりで ブンブンのとりで",
    theme: "castle",
    timeLimit: 240, // 2026-11-25: 300→240
    width: 180,
    ground: [[0, 50], [55, 100], [103, 145], [150, 179]],
    blocks: [
      { x: 15, y: 9, kind: "question" },
      { x: 25, y: 5, kind: "mushroom" },
      { x: 30, y: 9, kind: "hard" },
      { x: 40, y: 9, kind: "question" },
      { x: 65, y: 9, kind: "hard" },
      { x: 70, y: 9, kind: "question" },
      { x: 80, y: 9, kind: "question" }, // 2026-11-24: ファイア→? (アイテムを減らす)。キノコ (x=25) だけ残す
      { x: 95, y: 9, kind: "hard" },
      { x: 100, y: 9, kind: "question" },
      { x: 125, y: 9, kind: "hard" },
      { x: 135, y: 9, kind: "question" },
      { x: 144, y: 11, kind: "note" },
      ...stairBlocks(40, true, 2),
      ...stairBlocks(140, false, 3),
    ],
    pipes: [],
    coins: [
      ...coinArc(51, 8, 3),
      ...coinArc(101, 8, 3),
      ...coinArc(146, 8, 3),
      ...coinRow(45, 8, 4),
      ...coinRow(20, 8, 4), // 2026-11-24: コインを増やす
      ...coinRow(115, 8, 4),
    ],
    enemies: [
      { kind: "goomba", x: 10, y: 13 },
      { kind: "goomba", x: 15, y: 13 }, // 2026-11-24: 密度上げ
      { kind: "drybones", x: 20, y: 13 },
      { kind: "drybones", x: 30, y: 13 }, // 2026-11-24: 密度上げ。ドッスン (x=35) の手前
      { kind: "thwomp", x: 35, y: 7 },
      { kind: "boo", x: 45, y: 13 },
      { kind: "drybones", x: 50, y: 13 },
      { kind: "drybones", x: 55, y: 13 }, // 2026-11-25 チケット1: 敵 18→21
      { kind: "buzzy", x: 60, y: 13 },
      { kind: "boo", x: 70, y: 13 }, // 2026-11-24: 密度上げ。ドッスン (x=75) の手前
      { kind: "thwomp", x: 75, y: 7 },
      { kind: "drybones", x: 85, y: 13 },
      { kind: "boo", x: 90, y: 13 },
      { kind: "boo", x: 98, y: 13 }, // 2026-11-25 チケット1
      { kind: "drybones", x: 105, y: 13 }, // 2026-11-24: 密度上げ。ドッスン (x=115) の手前
      { kind: "buzzy", x: 110, y: 13 },
      { kind: "thwomp", x: 115, y: 7 },
      { kind: "thwomp", x: 140, y: 7 }, // 2026-11-25 チケット1
      { kind: "goomba", x: 120, y: 13 },
      { kind: "drybones", x: 125, y: 13 },
      { kind: "goomba", x: 130, y: 13 }, // 2026-11-24: 密度上げ
    ],
    firebars: [
      { x: 30, y: 9, len: 3, speed: 1.84, dir: 1 },
      { x: 65, y: 9, len: 4, speed: 2.58, dir: -1 },
      { x: 95, y: 9, len: 3, speed: 1.84, dir: 1 },
      { x: 125, y: 9, len: 4, speed: 2.58, dir: -1 },
    ],
    // 2026-11-24: 中間チェックポイントを外す (M-17)。
    goalBoxX: null,
    boss: { roomStart: 150, roomEnd: 178, difficulty: 1 },
  },
];

// ワールド 2 (砂漠の国)・ワールド 3 (海の国) を MARIO3_LEVELS に追加する。
MARIO3_LEVELS.push(
  {
    id: "2-1",
    name: "ワールド 2-1 さばくの丘",
    theme: "desert",
    timeLimit: 240, // 2026-11-25: 300→240
    width: 230,
    ground: [[0, 60], [66, 120], [124, 175], [182, 229]],
    blocks: [
      { x: 10, y: 9, kind: "question" },
      { x: 15, y: 5, kind: "mushroom" },
      { x: 28, y: 9, kind: "question" },
      { x: 50, y: 9, kind: "question" },
      { x: 59, y: 11, kind: "note" },
      { x: 60, y: 9, kind: "multicoin" },
      { x: 70, y: 9, kind: "question" },
      { x: 70, y: 5, kind: "question" }, // 2026-11-24: このは→? (アイテムを減らす)。キノコ (x=15) だけ残す
      { x: 90, y: 11, kind: "note" },
      { x: 120, y: 9, kind: "question" },
      { x: 140, y: 9, kind: "hidden1up" },
      { x: 167, y: 11, kind: "note" },
      { x: 178, y: 11, kind: "note" }, // 幅6の穴 (176..181) の上の回復用。落ちかけたら跳ねて渡れる
      { x: 200, y: 9, kind: "multicoin" },
      { x: 210, y: 9, kind: "question" },
      // ピラミッド (本家 2-1/2-3 の積み上げブロックの山): 高さ 5・4・3 の 3 基。
      ...stairBlocks(30, true, 5),
      ...stairBlocks(35, false, 5),
      ...stairBlocks(100, true, 4),
      ...stairBlocks(104, false, 4),
      ...stairBlocks(170, true, 3),
      ...stairBlocks(173, false, 3),
    ],
    pipes: [
      { x: 45, h: 2 },
      { x: 110, h: 3 },
      { x: 185, h: 2 },
    ],
    cannons: [
      { x: 85, h: 2 },
      { x: 160, h: 3 },
    ],
    coins: [
      ...coinArc(61, 8, 3),
      ...coinArc(121, 8, 3),
      ...coinArc(176, 8, 3),
      ...coinRow(20, 8, 4),
      ...coinRow(95, 5, 4),
      ...coinRow(135, 5, 4), // 2026-11-24: コインを増やす
      ...coinRow(150, 8, 5),
      ...coinRow(200, 8, 4),
    ],
    enemies: [
      { kind: "goomba", x: 12, y: 13 },
      { kind: "goomba", x: 18, y: 13 }, // 2026-11-24: 密度上げ
      { kind: "bobomb", x: 25, y: 13 },
      { kind: "spiny", x: 40, y: 13 },
      { kind: "turtle", x: 42, y: 13 },
      { kind: "spiny", x: 48, y: 13 }, // 2026-11-24: 密度上げ。土管 (x=45) の先
      { kind: "goomba", x: 55, y: 13 },
      { kind: "bobomb", x: 70, y: 13 },
      { kind: "spiny", x: 80, y: 13 },
      { kind: "turtle", x: 90, y: 13 },
      { kind: "hammer", x: 95, y: 13 },
      { kind: "goomba", x: 108, y: 13 }, // 2026-11-24: 密度上げ。ピラミッド (x=100-107) の出口
      { kind: "goomba", x: 112, y: 13 },
      { kind: "bobomb", x: 115, y: 13 },
      { kind: "bobomb", x: 125, y: 13 }, // 2026-11-24: 密度上げ。幅 3 の穴 (121-123) の出口
      { kind: "spiny", x: 130, y: 13 },
      { kind: "goomba", x: 135, y: 13 },
      { kind: "hammer", x: 145, y: 13 },
      { kind: "bobomb", x: 150, y: 13 },
      { kind: "paragoomba", x: 155, y: 13 }, // 2026-11-24: 密度上げ。砲台 (x=160) の手前
      { kind: "turtle", x: 165, y: 13 },
      { kind: "bobomb", x: 190, y: 13 },
      { kind: "hammer", x: 200, y: 13 },
      { kind: "spiny", x: 205, y: 13 },
      { kind: "goomba", x: 215, y: 13 }, // 2026-11-24: 密度上げ。ゴール前の最後の壁
      { kind: "goomba", x: 220, y: 13 },
    ],
    // 2026-11-24: 中間チェックポイントを外す (M-17)。
    goalBoxX: 220,
  },
  {
    id: "2-2",
    name: "ワールド 2-2 まっくらなどうくつ",
    theme: "dark",
    timeLimit: 240, // 2026-11-25: 300→240
    width: 240,
    ground: [[0, 50], [57, 100], [103, 150], [156, 200], [204, 239]],
    blocks: [
      { x: 15, y: 9, kind: "question" },
      { x: 20, y: 5, kind: "mushroom" },
      { x: 30, y: 9, kind: "question" },
      { x: 40, y: 9, kind: "question" },
      { x: 49, y: 11, kind: "note" },
      { x: 70, y: 9, kind: "multicoin" },
      { x: 80, y: 9, kind: "question" },
      { x: 85, y: 9, kind: "hard" },
      { x: 90, y: 9, kind: "question" },
      { x: 90, y: 5, kind: "question" }, // 2026-11-24: このは→? (アイテムを減らす)。キノコ (x=20) だけ残す
      { x: 110, y: 9, kind: "question" },
      { x: 130, y: 9, kind: "question" },
      { x: 145, y: 9, kind: "hard" },
      { x: 149, y: 11, kind: "note" },
      { x: 170, y: 9, kind: "question" },
      { x: 210, y: 9, kind: "question" },
      { x: 220, y: 9, kind: "question" },
      ...stairBlocks(65, true, 4),
      ...stairBlocks(130, false, 2),
    ],
    pipes: [
      { x: 35, h: 3 },
      { x: 175, h: 2 },
    ],
    coins: [
      ...coinArc(51, 8, 3),
      ...coinArc(101, 8, 3),
      ...coinArc(151, 8, 3),
      ...coinArc(201, 8, 3),
      ...coinRow(25, 8, 4),
      ...coinRow(100, 5, 4), // 2026-11-24: コインを増やす
      ...coinRow(115, 5, 4),
      ...coinRow(185, 8, 5),
    ],
    enemies: [
      { kind: "drybones", x: 15, y: 13 }, // 2026-11-24: 密度上げ
      { kind: "boo", x: 20, y: 13 },
      { kind: "drybones", x: 30, y: 13 },
      { kind: "buzzy", x: 40, y: 13 },
      { kind: "thwomp", x: 45, y: 7 },
      { kind: "boo", x: 60, y: 13 },
      { kind: "spiny", x: 70, y: 13 },
      { kind: "drybones", x: 75, y: 13 }, // 2026-11-24: 密度上げ
      { kind: "drybones", x: 80, y: 13 },
      { kind: "boo", x: 90, y: 13 },
      { kind: "buzzy", x: 100, y: 13 },
      { kind: "thwomp", x: 110, y: 7 },
      { kind: "boo", x: 115, y: 13 }, // 2026-11-25 チケット1: 敵 24→27
      { kind: "boo", x: 120, y: 13 },
      { kind: "boo", x: 125, y: 13 }, // 2026-11-24: 密度上げ
      { kind: "drybones", x: 135, y: 13 },
      { kind: "spiny", x: 140, y: 13 },
      { kind: "drybones", x: 148, y: 13 }, // 2026-11-25 チケット1
      { kind: "buzzy", x: 160, y: 13 },
      { kind: "thwomp", x: 165, y: 7 },
      { kind: "boo", x: 170, y: 13 },
      { kind: "thwomp", x: 185, y: 7 }, // 2026-11-24: 密度上げ。土管 (x=175) の先
      { kind: "spiny", x: 190, y: 13 },
      { kind: "thwomp", x: 195, y: 7 },
      { kind: "thwomp", x: 205, y: 7 }, // 2026-11-25 チケット1
      { kind: "drybones", x: 210, y: 13 }, // 2026-11-24: 密度上げ。ゴール前の最後の壁
      { kind: "drybones", x: 220, y: 13 },
    ],
    firebars: [
      // 暗闇の松明がわり (1-2 に無かった要素)。支点の hard ブロックも blocks に置く。
      { x: 85, y: 9, len: 3, speed: 2.58, dir: 1 },
      { x: 145, y: 9, len: 3, speed: 1.84, dir: -1 },
    ],
    // 2026-11-24: 中間チェックポイントを外す (M-17)。
    lifts: [
      // 穴 [51-56] を渡る水平リフト。ドッスンの真下でタイミングが要る。
      { x: 52, y: 11, w: 3, axis: "x", range: 3, speed: 40 },
    ],
    goalBoxX: 230,
  },
  {
    id: "2-3",
    name: "ワールド 2-3 さばくの大きな丘",
    theme: "desert",
    timeLimit: 240, // 2026-11-25: 300→240
    width: 230,
    ground: [[0, 55], [59, 110], [117, 165], [170, 229]],
    blocks: [
      { x: 10, y: 9, kind: "question" },
      { x: 15, y: 5, kind: "mushroom" },
      { x: 25, y: 9, kind: "question" },
      { x: 40, y: 9, kind: "question" },
      { x: 44, y: 11, kind: "hard" },
      { x: 47, y: 11, kind: "hard" },
      { x: 55, y: 9, kind: "question" },
      { x: 70, y: 9, kind: "question" },
      { x: 75, y: 5, kind: "question" }, // 2026-11-24: このは→? (アイテムを減らす)。キノコ (x=15) だけ残す
      { x: 90, y: 9, kind: "question" },
      { x: 100, y: 9, kind: "multicoin" },
      { x: 109, y: 11, kind: "note" },
      ...cloudDeck(111, 9, 6).blocks,
      { x: 120, y: 9, kind: "question" },
      { x: 130, y: 9, kind: "question" },
      { x: 140, y: 9, kind: "multicoin" },
      { x: 154, y: 11, kind: "hard" },
      { x: 157, y: 11, kind: "hard" },
      { x: 164, y: 11, kind: "note" },
      { x: 180, y: 9, kind: "question" },
      { x: 210, y: 9, kind: "question" },
      ...stairBlocks(65, true, 5),
      ...stairBlocks(175, false, 3),
    ],
    pipes: [
      { x: 45, h: 4 },
      { x: 105, h: 3 },
      { x: 155, h: 4 },
      { x: 200, h: 3 },
    ],
    coins: [
      ...coinArc(56, 8, 3),
      ...coinArc(166, 8, 3),
      ...cloudDeck(111, 9, 6).coins,
      ...coinRow(20, 8, 4),
      ...coinRow(85, 5, 4),
      ...coinRow(95, 5, 4), // 2026-11-24: コインを増やす
      ...coinRow(190, 8, 5),
    ],
    enemies: [
      { kind: "goomba", x: 15, y: 13, giant: true },
      { kind: "goomba", x: 20, y: 13, giant: true }, // 2026-11-24: 密度上げ
      { kind: "paragoomba", x: 25, y: 13, giant: true },
      { kind: "goomba", x: 30, y: 13, giant: true },
      { kind: "thwomp", x: 35, y: 7 },
      { kind: "turtle", x: 40, y: 13, giant: true },
      { kind: "turtle", x: 48, y: 13, giant: true }, // 2026-11-24: 密度上げ。土管 (x=45) の先
      { kind: "bobomb", x: 50, y: 13, giant: true },
      { kind: "paragoomba", x: 60, y: 13, giant: true },
      { kind: "goomba", x: 70, y: 13, giant: true },
      { kind: "paragoomba", x: 80, y: 13, giant: true }, // 2026-11-25 チケット1: 敵 24→27
      { kind: "turtle", x: 85, y: 13, giant: true },
      { kind: "thwomp", x: 90, y: 7 },
      { kind: "goomba", x: 95, y: 13, giant: true },
      { kind: "paragoomba", x: 100, y: 13, giant: true },
      { kind: "goomba", x: 108, y: 13, giant: true }, // 2026-11-24: 密度上げ。土管 (x=105) の先
      { kind: "bobomb", x: 120, y: 13, giant: true },
      { kind: "turtle", x: 130, y: 13, giant: true },
      { kind: "goomba", x: 140, y: 13, giant: true },
      { kind: "thwomp", x: 145, y: 7 },
      { kind: "paragoomba", x: 150, y: 13, giant: true },
      { kind: "bobomb", x: 160, y: 13, giant: true },
      { kind: "bobomb", x: 178, y: 13, giant: true }, // 2026-11-24: 密度上げ。階段 (x=175-177) の出口
      { kind: "turtle", x: 185, y: 13, giant: true },
      { kind: "goomba", x: 195, y: 13, giant: true }, // 2026-11-25 チケット1
      { kind: "goomba", x: 210, y: 13, giant: true }, // 2026-11-24: 密度上げ。ゴール前の最後の壁
      { kind: "thwomp", x: 220, y: 7 }, // 2026-11-25 チケット1
    ],
    // 2026-11-24: 中間チェックポイントを外す (M-17)。
    lifts: [
      // 巨大な丘を登る垂直リフト。頂上から右の地面へ飛ぶ。
      { x: 185, y: 12, w: 2, axis: "y", range: 4, speed: 35 },
    ],
    goalBoxX: 220,
  },
  {
    id: "2-F",
    name: "ワールド 2-とりで ブンブンのとりで2",
    theme: "castle",
    timeLimit: 240, // 2026-11-25: 300→240
    width: 200,
    ground: [[0, 45], [51, 95], [99, 140], [147, 160], [163, 199]],
    blocks: [
      { x: 15, y: 9, kind: "question" },
      { x: 25, y: 5, kind: "mushroom" },
      { x: 30, y: 9, kind: "hard" },
      { x: 44, y: 11, kind: "note" },
      { x: 55, y: 9, kind: "hard" },
      { x: 70, y: 9, kind: "question" },
      { x: 80, y: 9, kind: "hard" },
      { x: 85, y: 9, kind: "question" }, // 2026-11-24: ファイア→? (アイテムを減らす)。キノコ (x=25) だけ残す
      { x: 100, y: 9, kind: "question" },
      { x: 110, y: 9, kind: "hard" },
      { x: 115, y: 9, kind: "question" },
      { x: 130, y: 9, kind: "hard" },
      { x: 135, y: 9, kind: "question" },
      { x: 139, y: 11, kind: "note" },
      { x: 148, y: 9, kind: "question" },
      { x: 155, y: 9, kind: "hard" },
      // ボス部屋の段差 (1-F の平らな部屋と形を変える)。1 マス高の足場。
      { x: 180, y: 12, kind: "hard" },
      { x: 181, y: 12, kind: "hard" },
      { x: 182, y: 12, kind: "hard" },
      ...stairBlocks(60, true, 3),
      ...stairBlocks(150, false, 4),
    ],
    pipes: [],
    coins: [
      ...coinArc(46, 8, 3),
      ...coinArc(96, 8, 3),
      ...coinArc(141, 8, 3),
      ...coinArc(161, 8, 3),
      ...coinRow(60, 8, 4),
      ...coinRow(95, 5, 4), // 2026-11-24: コインを増やす
      ...coinRow(120, 8, 4),
    ],
    enemies: [
      { kind: "drybones", x: 15, y: 13 }, // 2026-11-24: 密度上げ
      { kind: "drybones", x: 20, y: 13 },
      { kind: "boo", x: 25, y: 13 },
      { kind: "thwomp", x: 35, y: 7 },
      { kind: "bobomb", x: 40, y: 13 },
      { kind: "buzzy", x: 52, y: 13 },
      { kind: "drybones", x: 57, y: 13 }, // 2026-11-24: 密度上げ。階段 (x=60-62) の手前
      { kind: "drybones", x: 65, y: 13 },
      { kind: "thwomp", x: 70, y: 7 },
      { kind: "boo", x: 85, y: 13 },
      { kind: "drybones", x: 90, y: 13 },
      { kind: "thwomp", x: 95, y: 7 }, // 2026-11-24: 密度上げ。幅 3 の穴 (96-98) の手前
      { kind: "bobomb", x: 100, y: 13 },
      { kind: "thwomp", x: 105, y: 7 },
      { kind: "buzzy", x: 115, y: 13 },
      { kind: "boo", x: 120, y: 13 },
      { kind: "drybones", x: 125, y: 13 },
      { kind: "boo", x: 148, y: 13 }, // 2026-11-25 チケット1: 敵 19→22
      { kind: "thwomp", x: 135, y: 7 },
      { kind: "goomba", x: 158, y: 13 },
      { kind: "drybones", x: 170, y: 13 }, // 2026-11-25 チケット1
      { kind: "thwomp", x: 185, y: 7 }, // 2026-11-25 チケット1 // 2026-11-24: 密度上げ。ボス部屋 (x=165) の手前
    ],
    firebars: [
      // 1-F の 4 本から 6 本に増量。速度・向きを交互にする。
      { x: 30, y: 9, len: 3, speed: 2.58, dir: 1 },
      { x: 55, y: 9, len: 4, speed: 1.84, dir: -1 },
      { x: 80, y: 9, len: 3, speed: 2.58, dir: 1 },
      { x: 110, y: 9, len: 4, speed: 1.84, dir: -1 },
      { x: 130, y: 9, len: 3, speed: 2.58, dir: 1 },
      { x: 155, y: 9, len: 4, speed: 1.84, dir: -1 },
    ],
    // 2026-11-24: 中間チェックポイントを外す (M-17)。
    goalBoxX: null,
    boss: { roomStart: 165, roomEnd: 196, difficulty: 2 },
  },
  {
    id: "3-1",
    name: "ワールド 3-1 うみべの丘",
    theme: "water",
    timeLimit: 240, // 2026-11-25: 300→240
    width: 230,
    ground: [[0, 45], [50, 95], [102, 150], [154, 200], [206, 229]],
    blocks: [
      { x: 10, y: 9, kind: "question" },
      { x: 15, y: 5, kind: "mushroom" },
      { x: 25, y: 9, kind: "question" },
      { x: 35, y: 9, kind: "question" },
      { x: 75, y: 9, kind: "question" },
      { x: 75, y: 5, kind: "question" }, // 2026-11-24: このは→? (アイテムを減らす)。キノコ (x=15) とスター (x=148) を残す
      { x: 94, y: 11, kind: "note" },
      ...cloudDeck(60, 9, 4).blocks,
      ...cloudDeck(96, 9, 6).blocks,
      ...cloudDeck(130, 6, 5).blocks,
      { x: 120, y: 9, kind: "question" },
      { x: 148, y: 9, kind: "star" },
      { x: 160, y: 9, kind: "question" },
      { x: 170, y: 9, kind: "question" },
      { x: 179, y: 11, kind: "hard" },
      { x: 182, y: 11, kind: "hard" },
      { x: 199, y: 11, kind: "note" },
      { x: 215, y: 9, kind: "question" },
      { x: 220, y: 9, kind: "multicoin" },
      ...stairBlocks(40, true, 4),
      ...stairBlocks(110, false, 2),
      ...stairBlocks(190, true, 3),
      ...stairBlocks(193, false, 3),
    ],
    pipes: [
      { x: 30, h: 2 },
      { x: 80, h: 3 },
      { x: 140, h: 2 },
      { x: 180, h: 4 },
      { x: 210, h: 3 },
    ],
    coins: [
      ...coinArc(46, 8, 3),
      ...coinArc(151, 8, 3),
      ...coinArc(201, 8, 3),
      ...cloudDeck(60, 9, 4).coins,
      ...cloudDeck(96, 9, 6).coins,
      ...cloudDeck(130, 6, 5).coins,
      ...coinRow(20, 8, 4),
      ...coinRow(100, 5, 4), // 2026-11-24: コインを増やす
      ...coinRow(185, 8, 5),
    ],
    enemies: [
      { kind: "goomba", x: 8, y: 13 }, // 2026-11-25: 難易度上げ (後半の敵 +30%)
      { kind: "goomba", x: 12, y: 13 },
      { kind: "turtle", x: 18, y: 13 }, // 2026-11-24: 密度上げ
      { kind: "turtle", x: 25, y: 13 },
      { kind: "goomba", x: 35, y: 13 },
      { kind: "paragoomba", x: 45, y: 13 },
      { kind: "cheep", x: 48, y: 8 }, // 2026-11-24: 海らしくプクプクを追加 (M-18 で水テーマ化)。幅 4 の穴 (46-49) の上
      { kind: "spiny", x: 55, y: 13 },
      { kind: "turtle", x: 59, y: 13 },
      { kind: "buzzy", x: 65, y: 13 },
      { kind: "goomba", x: 70, y: 13 },
      { kind: "spiny", x: 78, y: 13 },
      { kind: "turtle", x: 85, y: 13 },
      { kind: "flyer", x: 90, y: 7 },
      { kind: "cheep", x: 103, y: 8 }, // 2026-11-24: 海らしくプクプクを追加。幅 6 の穴 (96-101) の出口
      { kind: "paragoomba", x: 105, y: 13 },
      { kind: "spiny", x: 112, y: 13 }, // 2026-11-24: 密度上げ。階段 (x=110-111) の出口
      { kind: "spiny", x: 115, y: 13 },
      { kind: "goomba", x: 120, y: 13 },
      { kind: "buzzy", x: 125, y: 13 },
      { kind: "goomba", x: 132, y: 13 },
      { kind: "turtle", x: 139, y: 13 },
      { kind: "turtle", x: 145, y: 13 },
      { kind: "cheep", x: 152, y: 8 }, // 2026-11-24: 海らしくプクプクを追加。幅 3 の穴 (151-153) の上
      { kind: "buzzy", x: 155, y: 13 },
      { kind: "paragoomba", x: 160, y: 13 },
      { kind: "flyer", x: 165, y: 7 },
      { kind: "spiny", x: 175, y: 13 },
      { kind: "blooper", x: 180, y: 7 }, // 2026-11-24: 海らしくゲッソーを追加。土管 (x=180) の上空
      { kind: "turtle", x: 185, y: 13 },
      { kind: "paragoomba", x: 190, y: 13 },
      { kind: "buzzy", x: 198, y: 13 },
      { kind: "goomba", x: 208, y: 13 },
      { kind: "goomba", x: 215, y: 13 },
    ],
    // 2026-11-24: 中間チェックポイントを外す (M-17)。
    lifts: [
      // 穴 [201-205] を渡る水平リフト (泳ぎながらタイミングが要る)。
      { x: 202, y: 11, w: 3, axis: "x", range: 2, speed: 40 },
      // 高い雲の足場 (y=6) へ上がる垂直リフト。
      { x: 130, y: 12, w: 2, axis: "y", range: 4, speed: 35 },
    ],
    goalBoxX: 220,
  },
);

// ワールド 4 (巨大の国)・ワールド 5 (空の国)・ワールド 7 (土管の国) を追加する (2026-11-24)。
// 本家 SMB3 は全 8 ワールド・約 88〜90 面だが、ここでは各ワールドの 1 面目から増やす。
// 既存の慣習に従う: 穴は最大 6 マス、h=4 の土管には y=11 の踏み台、ゴール前は 6 マス以上の平地、
// 雲の足場は y=9/6/3 の 3 段。本家 SMB3 に中間チェックポイントはないので付けない (M-17)。
// パワーアップは各面キノコ 1 個だけに絞り、残りは ? ブロック (コイン) とコイン列にする。
MARIO3_LEVELS.push(
  {
    id: "4-1",
    name: "ワールド 4-1 きょだいな丘",
    theme: "giant",
    timeLimit: 240, // 2026-11-25: 300→240
    width: 230,
    ground: [[0, 55], [61, 115], [121, 170], [176, 229]],
    blocks: [
      { x: 10, y: 9, kind: "question" },
      { x: 15, y: 5, kind: "mushroom" },
      { x: 20, y: 9, kind: "brick" },
      { x: 21, y: 9, kind: "question" },
      { x: 22, y: 9, kind: "brick" },
      { x: 30, y: 9, kind: "question" },
      { x: 35, y: 9, kind: "brick" },
      { x: 36, y: 9, kind: "brick" },
      { x: 37, y: 9, kind: "question" },
      { x: 50, y: 9, kind: "question" },
      { x: 54, y: 11, kind: "note" },
      { x: 65, y: 9, kind: "question" },
      { x: 70, y: 9, kind: "brick" },
      { x: 71, y: 9, kind: "multicoin" },
      { x: 72, y: 9, kind: "brick" },
      { x: 80, y: 9, kind: "question" },
      { x: 85, y: 11, kind: "hard" },
      { x: 85, y: 9, kind: "hard" }, // ファイアバーの支点 (下の y=11 と合わせて 2 段の柱)
      { x: 95, y: 9, kind: "question" },
      { x: 104, y: 11, kind: "hard" }, // h=4 の土管 (x=105) の踏み台
      { x: 107, y: 11, kind: "hard" }, // 同上 (右側)
      { x: 110, y: 11, kind: "note" },
      { x: 125, y: 9, kind: "question" },
      { x: 130, y: 9, kind: "brick" },
      { x: 131, y: 9, kind: "brick" },
      { x: 132, y: 9, kind: "question" },
      { x: 145, y: 9, kind: "question" },
      { x: 148, y: 11, kind: "note" },
      { x: 160, y: 9, kind: "question" },
      { x: 165, y: 9, kind: "brick" },
      { x: 166, y: 9, kind: "question" },
      { x: 167, y: 9, kind: "brick" },
      { x: 180, y: 9, kind: "question" },
      { x: 190, y: 9, kind: "question" },
      { x: 200, y: 9, kind: "question" },
      { x: 210, y: 9, kind: "question" },
      // 巨大な丘 (本家 4-1 の大きな地形): 高さ 5 のピラミッドと高さ 3・4 の丘。
      ...stairBlocks(40, true, 5),
      ...stairBlocks(45, false, 5),
      ...stairBlocks(135, true, 3),
      ...stairBlocks(195, true, 4),
      ...stairBlocks(199, false, 4),
    ],
    pipes: [
      { x: 25, h: 2 },
      { x: 75, h: 3 },
      { x: 105, h: 4 },
      { x: 140, h: 3 },
      { x: 185, h: 2 },
      { x: 205, h: 3 }, // 2026-11-24: x=215 はゴール (x=220) の前 6 マスにかかるため x=205 に移動
    ],
    cannons: [{ x: 150, h: 2 }],
    coins: [
      ...coinArc(56, 8, 3),
      ...coinArc(116, 8, 3),
      ...coinArc(171, 8, 3),
      ...coinRow(15, 8, 4),
      ...coinRow(90, 5, 4),
      ...coinRow(155, 8, 5),
      ...coinRow(205, 8, 4),
    ],
    enemies: [
      { kind: "goomba", x: 8, y: 13 }, // 2026-11-25: 難易度上げ (後半の敵 +30%)
      { kind: "goomba", x: 12, y: 13, giant: true },
      { kind: "paragoomba", x: 18, y: 13, giant: true },
      { kind: "turtle", x: 28, y: 13, giant: true },
      { kind: "goomba", x: 33, y: 13, giant: true },
      { kind: "thwomp", x: 38, y: 7 },
      { kind: "paragoomba", x: 44, y: 13 },
      { kind: "bobomb", x: 50, y: 13 },
      { kind: "bobomb", x: 62, y: 13, giant: true },
      { kind: "paragoomba", x: 68, y: 13, giant: true },
      { kind: "turtle", x: 70, y: 13, giant: true },
      { kind: "turtle", x: 74, y: 13 },
      { kind: "spiny", x: 78, y: 13 },
      { kind: "goomba", x: 82, y: 13, giant: true },
      { kind: "paragoomba", x: 90, y: 13, giant: true },
      { kind: "turtle", x: 98, y: 13, giant: true },
      { kind: "bobomb", x: 108, y: 13, giant: true },
      { kind: "goomba", x: 112, y: 13, giant: true },
      { kind: "thwomp", x: 118, y: 7 },
      { kind: "paragoomba", x: 125, y: 13, giant: true },
      { kind: "turtle", x: 132, y: 13, giant: true },
      { kind: "goomba", x: 136, y: 13 },
      { kind: "goomba", x: 142, y: 13, giant: true },
      { kind: "bobomb", x: 152, y: 13, giant: true },
      { kind: "paragoomba", x: 158, y: 13, giant: true },
      { kind: "turtle", x: 165, y: 13, giant: true },
      { kind: "spiny", x: 169, y: 13 },
      { kind: "goomba", x: 180, y: 13, giant: true },
      { kind: "paragoomba", x: 190, y: 13, giant: true },
      { kind: "paragoomba", x: 194, y: 13 },
      { kind: "goomba", x: 200, y: 13 },
      { kind: "turtle", x: 204, y: 13, giant: true },
      { kind: "bobomb", x: 208, y: 13, giant: true },
      { kind: "goomba", x: 212, y: 13, giant: true },
    ],
    firebars: [
      // 巨大な丘のファイアバー。支点の hard ブロックも blocks に置く。
      { x: 85, y: 9, len: 3, speed: 2.58, dir: 1 },
    ],
    lifts: [
      // 幅 5 の穴 (56-60) を渡る水平リフト。
      { x: 56, y: 11, w: 2, axis: "x", range: 3, speed: 40 },
      // 幅 5 の穴 (116-120) を渡る水平リフト。
      { x: 116, y: 11, w: 3, axis: "x", range: 3, speed: 35 },
      // 幅 5 の穴 (171-175) で上下する垂直リフト。
      { x: 171, y: 12, w: 2, axis: "y", range: 4, speed: 35 },
    ],
    goalBoxX: 220,
  },
  {
    id: "5-1",
    name: "ワールド 5-1 くものうえのさんぽみち",
    theme: "sky",
    timeLimit: 240, // 2026-11-25: 300→240
    width: 230,
    ground: [[0, 35], [40, 80], [86, 130], [136, 180], [186, 229]],
    blocks: [
      { x: 10, y: 9, kind: "question" },
      { x: 15, y: 5, kind: "mushroom" },
      { x: 20, y: 11, kind: "note" },
      { x: 30, y: 9, kind: "question" },
      ...cloudDeck(36, 9, 4).blocks,
      { x: 50, y: 9, kind: "question" },
      { x: 60, y: 11, kind: "note" },
      ...cloudDeck(60, 6, 4).blocks,
      { x: 70, y: 9, kind: "question" },
      ...cloudDeck(82, 9, 4).blocks,
      { x: 90, y: 9, kind: "question" },
      { x: 100, y: 11, kind: "note" },
      ...cloudDeck(100, 6, 5).blocks,
      { x: 110, y: 9, kind: "question" },
      ...cloudDeck(132, 9, 4).blocks,
      { x: 140, y: 9, kind: "question" },
      { x: 150, y: 9, kind: "leaf" }, // 2026-11-25 チケット1: このは 0→1。空のコースにタヌキ (1-2 以外で初)
      { x: 148, y: 11, kind: "note" },
      { x: 160, y: 9, kind: "question" },
      { x: 170, y: 11, kind: "note" },
      ...cloudDeck(170, 3, 5).blocks,
      { x: 180, y: 9, kind: "question" },
      ...cloudDeck(186, 6, 4).blocks,
      { x: 190, y: 9, kind: "question" },
      { x: 200, y: 9, kind: "multicoin" },
      ...cloudDeck(205, 9, 4).blocks,
      { x: 210, y: 9, kind: "question" },
    ],
    pipes: [{ x: 55, h: 2 }],
    cannons: [{ x: 195, h: 2 }],
    coins: [
      ...cloudDeck(36, 9, 4).coins,
      ...cloudDeck(60, 6, 4).coins,
      ...cloudDeck(82, 9, 4).coins,
      ...cloudDeck(100, 6, 5).coins,
      ...cloudDeck(132, 9, 4).coins,
      ...cloudDeck(170, 3, 5).coins,
      ...cloudDeck(186, 6, 4).coins,
      ...cloudDeck(205, 9, 4).coins,
      ...coinRow(25, 8, 2),
      ...coinRow(120, 8, 2),
      ...coinRow(175, 8, 2),
    ],
    enemies: [
      { kind: "paragoomba", x: 8, y: 13 }, // 2026-11-25: 難易度上げ (後半の敵 +30%)
      { kind: "paragoomba", x: 12, y: 13 },
      { kind: "flyer", x: 20, y: 6 },
      { kind: "paragoomba", x: 25, y: 13 },
      { kind: "flyer", x: 34, y: 6 },
      { kind: "flycheep", x: 38, y: 7 },
      { kind: "paragoomba", x: 45, y: 13 },
      { kind: "flyer", x: 55, y: 6 },
      { kind: "paragoomba", x: 60, y: 13 },
      { kind: "lakitu", x: 70, y: 3 },
      { kind: "flycheep", x: 75, y: 7 },
      { kind: "flycheep", x: 79, y: 7 },
      { kind: "flyer", x: 83, y: 6 },
      { kind: "goomba", x: 90, y: 13 },
      { kind: "paragoomba", x: 100, y: 13 },
      { kind: "flyer", x: 105, y: 6 },
      { kind: "paragoomba", x: 110, y: 13 },
      { kind: "lakitu", x: 120, y: 3 },
      { kind: "flycheep", x: 125, y: 7 },
      { kind: "paragoomba", x: 130, y: 13 },
      { kind: "goomba", x: 140, y: 13 },
      { kind: "flyer", x: 145, y: 6 },
      { kind: "flyer", x: 150, y: 6 },
      { kind: "paragoomba", x: 155, y: 13 },
      { kind: "flycheep", x: 160, y: 7 },
      { kind: "paragoomba", x: 165, y: 13 },
      { kind: "lakitu", x: 175, y: 3 },
      { kind: "flyer", x: 185, y: 6 },
      { kind: "paragoomba", x: 190, y: 13 },
      { kind: "flycheep", x: 194, y: 7 },
      { kind: "paragoomba", x: 201, y: 13 },
      { kind: "flycheep", x: 205, y: 7 },
      { kind: "flyer", x: 215, y: 6 },
    ],
    lifts: [
      // 幅 5 の穴 (81-85) を渡る水平リフト。雲の足場 (y=9) の下を横切る。
      { x: 81, y: 11, w: 3, axis: "x", range: 3, speed: 35 },
      // 幅 5 の穴 (131-135) を渡る水平リフト。雲の足場 (y=9) の下を横切る。
      { x: 131, y: 11, w: 3, axis: "x", range: 3, speed: 40 },
      // 幅 5 の穴 (181-185) を渡る水平リフト。
      { x: 181, y: 11, w: 2, axis: "x", range: 3, speed: 35 },
    ],
    goalBoxX: 220,
  },
  {
    id: "7-1",
    name: "ワールド 7-1 ドカンだらけの丘",
    theme: "pipe",
    timeLimit: 240, // 2026-11-25: 300→240
    width: 230,
    ground: [[0, 60], [66, 120], [126, 180], [186, 229]],
    blocks: [
      { x: 10, y: 9, kind: "question" },
      { x: 15, y: 5, kind: "mushroom" },
      { x: 20, y: 9, kind: "brick" },
      { x: 21, y: 9, kind: "question" },
      { x: 22, y: 9, kind: "brick" },
      { x: 30, y: 9, kind: "question" },
      { x: 40, y: 9, kind: "question" },
      { x: 44, y: 11, kind: "hard" }, // h=4 の土管 (x=45) の踏み台
      { x: 47, y: 11, kind: "hard" }, // 同上 (右側)
      { x: 50, y: 9, kind: "question" },
      { x: 55, y: 11, kind: "note" },
      { x: 78, y: 11, kind: "hard" }, // h=4 の土管 (x=80) の踏み台
      { x: 82, y: 11, kind: "hard" }, // 同上 (右側)
      { x: 85, y: 11, kind: "hard" },
      { x: 85, y: 9, kind: "hard" }, // ファイアバーの支点 (下の y=11 と合わせて 2 段の柱)
      { x: 90, y: 9, kind: "question" },
      { x: 100, y: 9, kind: "question" },
      { x: 115, y: 11, kind: "note" },
      { x: 130, y: 9, kind: "question" }, // h=2 の土管 (x=130) の上
      { x: 140, y: 9, kind: "brick" },
      { x: 141, y: 9, kind: "multicoin" },
      { x: 142, y: 9, kind: "brick" },
      { x: 148, y: 11, kind: "hard" }, // h=4 の土管 (x=150) の踏み台
      { x: 152, y: 11, kind: "hard" }, // 同上 (右側)
      { x: 160, y: 9, kind: "question" },
      { x: 168, y: 11, kind: "note" },
      { x: 170, y: 11, kind: "hard" },
      { x: 170, y: 9, kind: "hard" }, // ファイアバーの支点 (下の y=11 と合わせて 2 段の柱)
      { x: 190, y: 9, kind: "question" }, // h=2 の土管 (x=190) の上
      { x: 200, y: 9, kind: "question" },
      { x: 210, y: 9, kind: "question" },
      { x: 215, y: 9, kind: "star" }, // 2026-11-25 チケット1: スター 0→1。ゴール前のごほうび
      ...stairBlocks(38, true, 2),
      ...stairBlocks(145, false, 2),
    ],
    pipes: [
      { x: 12, h: 2 },
      { x: 25, h: 3 },
      { x: 35, h: 2 },
      { x: 45, h: 4 },
      { x: 58, h: 2 },
      { x: 70, h: 3 },
      { x: 80, h: 4 },
      { x: 95, h: 2 },
      { x: 110, h: 3 },
      { x: 130, h: 2 },
      { x: 150, h: 4 },
      { x: 165, h: 3 },
      { x: 190, h: 2 },
      { x: 205, h: 3 },
    ],
    cannons: [{ x: 100, h: 2 }],
    coins: [
      ...coinArc(61, 8, 3),
      ...coinArc(121, 8, 3),
      ...coinArc(181, 8, 3),
      ...coinRow(15, 8, 4),
      ...coinRow(90, 5, 4),
      ...coinRow(155, 8, 5),
      ...coinRow(195, 8, 4),
    ],
    enemies: [
      { kind: "goomba", x: 10, y: 13 }, // 2026-11-24: x=12 は土管 (x=12) と重なるため x=10 に移動
      { kind: "goomba", x: 14, y: 13 }, // 2026-11-25: 難易度上げ (後半の敵 +30%)
      { kind: "turtle", x: 18, y: 13 },
      { kind: "piranha", x: 25, y: 13 },
      { kind: "goomba", x: 28, y: 13 },
      { kind: "buzzy", x: 33, y: 13 },
      { kind: "goomba", x: 37, y: 13 },
      { kind: "piranha", x: 45, y: 13 },
      { kind: "paragoomba", x: 48, y: 13 },
      { kind: "spiny", x: 52, y: 13 },
      { kind: "flyer", x: 63, y: 6 },
      { kind: "piranha", x: 70, y: 13 },
      { kind: "goomba", x: 75, y: 13 },
      { kind: "piranha", x: 80, y: 13 },
      { kind: "turtle", x: 84, y: 13 },
      { kind: "buzzy", x: 88, y: 13 },
      { kind: "buzzy", x: 97, y: 13 },
      { kind: "spiny", x: 103, y: 13 },
      { kind: "thwomp", x: 108, y: 7 },
      { kind: "piranha", x: 110, y: 13 },
      { kind: "bobomb", x: 118, y: 13 },
      { kind: "goomba", x: 128, y: 13 },
      { kind: "turtle", x: 135, y: 13 },
      { kind: "goomba", x: 143, y: 13 },
      { kind: "piranha", x: 150, y: 13 },
      { kind: "spiny", x: 155, y: 13 },
      { kind: "goomba", x: 160, y: 13 },
      { kind: "turtle", x: 166, y: 13 },
      { kind: "boo", x: 170, y: 13 },
      { kind: "paragoomba", x: 175, y: 13 },
      { kind: "turtle", x: 188, y: 13 },
      { kind: "goomba", x: 195, y: 13 },
      { kind: "paragoomba", x: 202, y: 13 },
      { kind: "bobomb", x: 208, y: 13 },
      { kind: "goomba", x: 215, y: 13 },
    ],
    firebars: [
      // 土管の谷のファイアバー 2 本。支点の hard ブロックも blocks に置く。
      { x: 85, y: 9, len: 3, speed: 2.58, dir: 1 },
      { x: 170, y: 9, len: 3, speed: 1.84, dir: -1 },
    ],
    lifts: [
      // 幅 5 の穴 (61-65) を渡る水平リフト。パックン土管 (x=58) の先。
      { x: 61, y: 11, w: 3, axis: "x", range: 3, speed: 40 },
      // 幅 5 の穴 (121-125) を渡る水平リフト。
      { x: 121, y: 11, w: 2, axis: "x", range: 3, speed: 35 },
      // 幅 5 の穴 (181-185) で上下する垂直リフト。
      { x: 181, y: 12, w: 2, axis: "y", range: 4, speed: 35 },
    ],
    goalBoxX: 220,
  },
);

// ワールド 6 (氷の国)・ワールド 8 (闇の国) を MARIO3_LEVELS に追加する (2026-11-26)。
// 末尾への追加のみ (既存 13 コースのインデックスを変えない。セーブは stageIdx 保持のため)。
// 難しめ・アイテム少なめ・要素多め: 3 コースともチェックポイントなし、パワーアップはキノコ 1 個のみ。
// 6-1/6-F は theme "ice" で氷の滑りが効く (MarioBros3.tsx の icy 分岐)。8-1 は theme "dark" で
// 穴が溶岩になりポドブーが自動出現する (城・闇テーマの溶岩扱い)。
MARIO3_LEVELS.push(
  {
    id: "6-1",
    name: "ワールド 6-1 こおりの大地",
    theme: "ice",
    timeLimit: 240,
    width: 230,
    ground: [[0, 55], [61, 105], [111, 150], [156, 200], [206, 229]],
    blocks: [
      { x: 8, y: 9, kind: "question" },
      { x: 9, y: 9, kind: "brick" },
      { x: 10, y: 9, kind: "question" },
      { x: 10, y: 5, kind: "mushroom" },
      { x: 11, y: 9, kind: "brick" },
      { x: 25, y: 9, kind: "question" },
      { x: 30, y: 9, kind: "brick" },
      { x: 31, y: 9, kind: "brick" },
      { x: 32, y: 9, kind: "question" },
      { x: 55, y: 11, kind: "note" }, // 幅 5 の穴 (56-60) の手前の音符ブロック
      { x: 65, y: 9, kind: "question" },
      { x: 66, y: 9, kind: "brick" },
      { x: 67, y: 9, kind: "brick" },
      { x: 68, y: 9, kind: "question" },
      { x: 75, y: 11, kind: "note" },
      { x: 85, y: 11, kind: "hard" },
      { x: 85, y: 9, kind: "hard" }, // ファイアバーの支点 (下の y=11 と合わせて 2 段の柱)
      { x: 90, y: 9, kind: "question" },
      { x: 95, y: 9, kind: "question" },
      { x: 98, y: 9, kind: "multicoin" },
      { x: 105, y: 11, kind: "note" }, // 幅 5 の穴 (106-110) の手前の音符ブロック
      { x: 115, y: 9, kind: "question" },
      { x: 120, y: 9, kind: "question" },
      { x: 125, y: 9, kind: "brick" },
      { x: 126, y: 9, kind: "brick" },
      { x: 127, y: 9, kind: "question" },
      { x: 135, y: 11, kind: "note" },
      { x: 140, y: 9, kind: "question" },
      { x: 150, y: 11, kind: "note" }, // 幅 5 の穴 (151-155) の手前の音符ブロック
      { x: 160, y: 9, kind: "question" },
      { x: 165, y: 9, kind: "question" },
      { x: 170, y: 9, kind: "brick" },
      { x: 171, y: 9, kind: "question" },
      { x: 172, y: 9, kind: "brick" },
      { x: 175, y: 11, kind: "hard" },
      { x: 175, y: 9, kind: "hard" }, // ファイアバーの支点
      { x: 180, y: 9, kind: "question" },
      { x: 185, y: 11, kind: "note" },
      { x: 190, y: 9, kind: "question" },
      { x: 195, y: 9, kind: "question" },
      { x: 200, y: 11, kind: "note" }, // 幅 5 の穴 (201-205) の手前の音符ブロック
      { x: 210, y: 9, kind: "question" },
      { x: 212, y: 9, kind: "brick" },
      { x: 213, y: 9, kind: "question" },
      { x: 214, y: 9, kind: "brick" },
      ...stairBlocks(40, true, 3),
      ...stairBlocks(48, false, 2),
      ...stairBlocks(142, true, 3),
      ...stairBlocks(146, false, 2),
    ],
    pipes: [
      { x: 20, h: 2 },
      { x: 35, h: 3 },
    ],
    cannons: [
      { x: 100, h: 2 },
      { x: 178, h: 2 },
    ],
    coins: [
      ...coinArc(56, 8, 3),
      ...coinArc(106, 8, 3),
      ...coinArc(151, 8, 3),
      ...coinArc(201, 8, 3),
      ...coinRow(15, 8, 4),
      ...coinRow(70, 5, 4),
      ...coinRow(120, 8, 4),
      ...coinRow(190, 8, 5),
    ],
    enemies: [
      { kind: "goomba", x: 12, y: 13 },
      { kind: "goomba", x: 22, y: 13 },
      { kind: "turtle", x: 26, y: 13 },
      { kind: "paragoomba", x: 32, y: 13 },
      { kind: "goomba", x: 38, y: 13 },
      { kind: "spiny", x: 45, y: 13 },
      { kind: "piranha", x: 20, y: 13 },
      { kind: "piranha", x: 35, y: 13 },
      { kind: "goomba", x: 62, y: 13 },
      { kind: "turtle", x: 68, y: 13 },
      { kind: "buzzy", x: 73, y: 13 },
      { kind: "paragoomba", x: 78, y: 13 },
      { kind: "goomba", x: 82, y: 13 },
      { kind: "spiny", x: 88, y: 13 },
      { kind: "thwomp", x: 92, y: 7 },
      { kind: "bobomb", x: 102, y: 13 },
      { kind: "flyer", x: 113, y: 6 },
      { kind: "goomba", x: 118, y: 13 },
      { kind: "turtle", x: 122, y: 13 },
      { kind: "paragoomba", x: 128, y: 13 },
      { kind: "goomba", x: 133, y: 13 },
      { kind: "buzzy", x: 138, y: 13 },
      { kind: "thwomp", x: 145, y: 7 },
      { kind: "goomba", x: 148, y: 13 },
      { kind: "goomba", x: 158, y: 13 },
      { kind: "spiny", x: 163, y: 13 },
      { kind: "turtle", x: 168, y: 13 },
      { kind: "paragoomba", x: 173, y: 13 },
      { kind: "goomba", x: 181, y: 13 },
      { kind: "buzzy", x: 184, y: 13 },
      { kind: "thwomp", x: 188, y: 7 },
      { kind: "flyer", x: 197, y: 6 },
      { kind: "goomba", x: 208, y: 13 },
      { kind: "turtle", x: 212, y: 13 },
      { kind: "paragoomba", x: 218, y: 13 },
    ],
    firebars: [
      // 氷原のかがり火 2 本。支点の hard ブロックも blocks に置く。
      { x: 85, y: 9, len: 3, speed: 2.58, dir: 1 },
      { x: 175, y: 9, len: 3, speed: 1.84, dir: -1 },
    ],
    lifts: [
      // 幅 5 の穴 (56-60) を渡る水平リフト。滑る床でタイミングが要る。
      { x: 56, y: 11, w: 2, axis: "x", range: 3, speed: 40 },
      // 幅 5 の穴 (106-110) を渡る水平リフト。
      { x: 106, y: 11, w: 2, axis: "x", range: 3, speed: 35 },
      // 幅 5 の穴 (151-155) で上下する垂直リフト。
      { x: 151, y: 12, w: 2, axis: "y", range: 4, speed: 35 },
      // 幅 5 の穴 (201-205) を渡る水平リフト。
      { x: 201, y: 11, w: 3, axis: "x", range: 3, speed: 40 },
    ],
    goalBoxX: 220,
  },
  {
    id: "6-F",
    name: "ワールド 6-とりで こおりのとりで",
    theme: "ice", // 氷の砦: 滑り物理を保つ (ボス部屋・ファイアバーはテーマ非依存)。BGM は地上曲になる
    timeLimit: 240,
    width: 200,
    ground: [[0, 45], [51, 95], [99, 140], [147, 160], [163, 199]],
    blocks: [
      { x: 15, y: 9, kind: "question" },
      { x: 25, y: 5, kind: "mushroom" },
      { x: 30, y: 9, kind: "hard" },
      { x: 40, y: 9, kind: "question" },
      { x: 44, y: 11, kind: "note" }, // 幅 5 の穴 (46-50) の手前の音符ブロック
      { x: 55, y: 9, kind: "hard" },
      { x: 70, y: 9, kind: "question" },
      { x: 80, y: 9, kind: "hard" },
      { x: 85, y: 9, kind: "question" },
      { x: 100, y: 9, kind: "question" },
      { x: 110, y: 9, kind: "hard" },
      { x: 115, y: 9, kind: "question" },
      { x: 130, y: 9, kind: "hard" },
      { x: 135, y: 9, kind: "question" },
      { x: 139, y: 11, kind: "note" }, // 幅 6 の穴 (141-146) の手前の音符ブロック
      { x: 148, y: 9, kind: "question" },
      { x: 155, y: 9, kind: "hard" },
      // ボス部屋の段差 (2-F と同じ形)。1 マス高の足場。
      { x: 180, y: 12, kind: "hard" },
      { x: 181, y: 12, kind: "hard" },
      { x: 182, y: 12, kind: "hard" },
      ...stairBlocks(60, true, 3),
      ...stairBlocks(150, false, 4),
    ],
    pipes: [],
    coins: [
      ...coinArc(46, 8, 3),
      ...coinArc(96, 8, 3),
      ...coinArc(141, 8, 3),
      ...coinArc(161, 8, 3),
      ...coinRow(60, 8, 4),
      ...coinRow(95, 5, 4),
      ...coinRow(120, 8, 4),
    ],
    enemies: [
      { kind: "drybones", x: 15, y: 13 },
      { kind: "drybones", x: 20, y: 13 },
      { kind: "boo", x: 25, y: 13 },
      { kind: "thwomp", x: 35, y: 7 },
      { kind: "bobomb", x: 40, y: 13 },
      { kind: "buzzy", x: 52, y: 13 },
      { kind: "drybones", x: 57, y: 13 },
      { kind: "drybones", x: 65, y: 13 },
      { kind: "thwomp", x: 70, y: 7 },
      { kind: "boo", x: 85, y: 13 },
      { kind: "drybones", x: 90, y: 13 },
      { kind: "thwomp", x: 95, y: 7 },
      { kind: "bobomb", x: 100, y: 13 },
      { kind: "thwomp", x: 105, y: 7 },
      { kind: "buzzy", x: 115, y: 13 },
      { kind: "boo", x: 120, y: 13 },
      { kind: "drybones", x: 125, y: 13 },
      { kind: "drybones", x: 130, y: 13 },
      { kind: "thwomp", x: 135, y: 7 },
      { kind: "boo", x: 148, y: 13 },
      { kind: "goomba", x: 158, y: 13 },
      { kind: "drybones", x: 170, y: 13 }, // ボス部屋の中
      { kind: "thwomp", x: 185, y: 7 }, // ボス部屋の中
      { kind: "boo", x: 190, y: 13 }, // ボス部屋の中
    ],
    firebars: [
      // 2-F と同じ 6 本。速度・向きを交互にする。
      { x: 30, y: 9, len: 3, speed: 2.58, dir: 1 },
      { x: 55, y: 9, len: 4, speed: 1.84, dir: -1 },
      { x: 80, y: 9, len: 3, speed: 2.58, dir: 1 },
      { x: 110, y: 9, len: 4, speed: 1.84, dir: -1 },
      { x: 130, y: 9, len: 3, speed: 2.58, dir: 1 },
      { x: 155, y: 9, len: 4, speed: 1.84, dir: -1 },
    ],
    lifts: [
      // 幅 6 の穴 (141-146) を渡る水平リフト。氷の滑りと合わせてタイミングが要る。
      { x: 141, y: 11, w: 2, axis: "x", range: 3, speed: 40 },
    ],
    goalBoxX: null,
    boss: { roomStart: 165, roomEnd: 196, difficulty: 2 },
  },
  {
    id: "8-1",
    name: "ワールド 8-1 やみの溶岩原",
    theme: "dark",
    timeLimit: 240,
    width: 240,
    ground: [[0, 50], [57, 100], [103, 150], [156, 200], [204, 239]],
    blocks: [
      { x: 15, y: 9, kind: "question" },
      { x: 20, y: 5, kind: "mushroom" },
      { x: 30, y: 9, kind: "question" },
      { x: 40, y: 9, kind: "question" },
      { x: 49, y: 11, kind: "note" }, // 幅 6 の溶岩の穴 (51-56) の手前の音符ブロック
      { x: 70, y: 9, kind: "multicoin" },
      { x: 80, y: 9, kind: "question" },
      { x: 85, y: 9, kind: "hard" },
      { x: 90, y: 9, kind: "question" },
      { x: 90, y: 5, kind: "question" },
      { x: 110, y: 9, kind: "question" },
      { x: 130, y: 9, kind: "question" },
      { x: 145, y: 9, kind: "hard" },
      { x: 149, y: 11, kind: "note" }, // 幅 5 の溶岩の穴 (151-155) の手前の音符ブロック
      { x: 170, y: 9, kind: "question" },
      { x: 210, y: 9, kind: "question" },
      { x: 220, y: 9, kind: "question" },
      ...stairBlocks(65, true, 4),
      ...stairBlocks(130, false, 2),
    ],
    pipes: [
      { x: 35, h: 3 },
      { x: 175, h: 2 },
    ],
    cannons: [
      { x: 120, h: 2 },
      { x: 185, h: 2 },
    ],
    coins: [
      ...coinArc(51, 8, 3),
      ...coinArc(101, 8, 3),
      ...coinArc(151, 8, 3),
      ...coinArc(201, 8, 3),
      ...coinRow(25, 8, 4),
      ...coinRow(100, 5, 4),
      ...coinRow(115, 5, 4),
      ...coinRow(185, 8, 5),
    ],
    enemies: [
      { kind: "drybones", x: 15, y: 13 },
      { kind: "boo", x: 20, y: 13 },
      { kind: "drybones", x: 30, y: 13 },
      { kind: "buzzy", x: 40, y: 13 },
      { kind: "thwomp", x: 45, y: 7 },
      { kind: "piranha", x: 35, y: 13 },
      { kind: "boo", x: 60, y: 13 },
      { kind: "spiny", x: 70, y: 13 },
      { kind: "drybones", x: 75, y: 13 },
      { kind: "drybones", x: 80, y: 13 },
      { kind: "boo", x: 90, y: 13 },
      { kind: "buzzy", x: 98, y: 13 },
      { kind: "thwomp", x: 110, y: 7 },
      { kind: "boo", x: 115, y: 13 },
      { kind: "drybones", x: 122, y: 13 },
      { kind: "spiny", x: 125, y: 13 },
      { kind: "buzzy", x: 135, y: 13 },
      { kind: "drybones", x: 140, y: 13 },
      { kind: "boo", x: 148, y: 13 },
      { kind: "thwomp", x: 165, y: 7 },
      { kind: "boo", x: 170, y: 13 },
      { kind: "piranha", x: 175, y: 13 },
      { kind: "drybones", x: 178, y: 13 },
      { kind: "spiny", x: 181, y: 13 },
      { kind: "buzzy", x: 190, y: 13 },
      { kind: "boo", x: 195, y: 13 },
      { kind: "thwomp", x: 198, y: 7 },
      { kind: "flyer", x: 208, y: 6 },
      { kind: "drybones", x: 210, y: 13 },
      { kind: "spiny", x: 215, y: 13 },
      { kind: "drybones", x: 220, y: 13 },
      { kind: "boo", x: 225, y: 13 },
    ],
    firebars: [
      // 暗闇の松明がわり (2-2 と同じ)。支点の hard ブロックも blocks に置く。
      { x: 85, y: 9, len: 3, speed: 2.58, dir: 1 },
      { x: 145, y: 9, len: 3, speed: 1.84, dir: -1 },
    ],
    lifts: [
      // 幅 6 の溶岩の穴 (51-56) を渡る水平リフト。ドッスンの真下でタイミングが要る。
      { x: 52, y: 11, w: 3, axis: "x", range: 3, speed: 40 },
      // 幅 5 の溶岩の穴 (151-155) で上下する垂直リフト。
      { x: 151, y: 12, w: 2, axis: "y", range: 4, speed: 35 },
    ],
    goalBoxX: 230,
  },
);
