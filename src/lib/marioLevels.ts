// マリオブラザーズ風プラットフォーマーのステージデータ。
// タイル 1 マス = 32px。行 0 が最上段、行 14 が最下段。地面の上面は行 13。
// 座標はすべてタイル単位 (x: 左から, y: 上から)。描画・物理は MarioBros.tsx 側で行う。

export const TILE = 32;
export const LEVEL_ROWS = 15;
export const GROUND_ROW = 13;

export type EnemyKind =
  | "goomba"
  | "turtle"
  | "flyer"
  | "piranha"
  | "buzzy" // メット (火の玉が効かない甲羅。踏むと甲羅になる。本家は 2-2 から)
  | "spiny" // トゲゾー (踏めない。火の玉は効く。ジュゲムが卵で落とす)
  | "lakitu" // ジュゲム (雲に乗ってトゲゾーの卵を落とす。本家は 4-1 から)
  | "hammer" // ハンマーブロス (ジャンプしながらハンマーを投げる。本家は 5-1 から)
  | "cheep" // プクプク (水中を泳ぐ魚。本家は 2-2 / 7-2)
  | "blooper"; // ゲッソー (水中で追ってくるイカ。本家は 2-2 / 7-2)
export type LevelTheme = "day" | "underground" | "night" | "castle" | "water";
export type BlockKind =
  | "brick"
  | "question"
  | "mushroom"
  | "hard"
  | "fire"
  | "star"
  | "hidden1up" // 隠しブロック (1UP キノコ。本家 1-1 は 4 本目の土管と穴の間)
  | "hiddencoin"; // 隠しブロック (コイン 1 枚)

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
  y: number; // 歩行型は地面に立つタイル行、飛行型は中心のタイル行、パックンフラワーは土管の左端タイル x (y は無視)
}

export interface BossSpec {
  bridgeStart: number; // 溶岩の橋の左端タイル (橋は GROUND_ROW-1 行の "=" タイル)
  bridgeEnd: number; // 橋の右端タイル (含む)
  bowserX: number; // クッパの初期位置タイル x
  axeX: number; // 斧のタイル x (ここに触れると橋が崩れてクリア演出)
  difficulty: number; // 1〜8 (ワールド数でハンマー・火炎の頻度が上がる)
}

export interface WarpSpec {
  pipeX: number; // ワープ土管の左端タイル x
  toWorld: number; // ワープ先のワールド (そのワールドの 1 面へ)
}

export interface LevelSpec {
  id: string;
  name: string;
  /** 背景テーマ。省略時は "day"。 */
  theme?: LevelTheme;
  timeLimit: number; // 秒
  width: number; // タイル数
  /** 地面の区間 [開始タイル, 終了タイル (含む)]。行 13〜14 を埋める。 */
  ground: [number, number][];
  blocks: BlockSpec[];
  pipes: PipeSpec[];
  coins: CoinSpec[];
  enemies: EnemySpec[];
  flagX: number; // ゴールの旗のタイル x (城ステージではダミー。クリアは斧/クッパ撃破)
  /** チェックポイント旗のタイル x (ここを越えると死んだときにここから復活する)。 */
  checkpointX?: number;
  /** 城ステージのクッパ戦。あるステージは旗ゴールではなく斧/撃破がクリア条件。 */
  boss?: BossSpec;
  /** ワープ土管 (下キーを押しながら土管の上に立つと指定ワールドへ)。 */
  warps?: WarpSpec[];
  /** コイン部屋への土管 (下キーで入る。1-1 の 4 本目の土管など)。 */
  coinPipeX?: number;
  /** コイン部屋から戻る先の x (タイル)。 */
  coinExitX?: number;
  /** ボーナス部屋の出口の土管 (下キーで元のステージへ戻る)。 */
  exitPipeX?: number;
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


// ---- 2〜8ワールドの生成 (決定的な疑似乱数で毎回同じマップになる) ----

function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type StageKind = "overworld" | "underground" | "treetop" | "water" | "castle";

/** 本家の構成: 1=地上, 2=地下/水中, 3=地上/樹上, 4=城。水中は 2-2 と 7-2。 */
function stageKindOf(world: number, stage: number): StageKind {
  if (stage === 4) return "castle";
  if (stage === 2) {
    if (world === 2 || world === 7) return "water";
    if (world === 3) return "overworld";
    return "underground";
  }
  if (stage === 3) {
    if (world === 2 || world === 8) return "overworld";
    return "treetop";
  }
  return "overworld";
}

function themeOf(world: number, kind: StageKind): LevelTheme {
  if (kind === "underground") return "underground";
  if (kind === "water") return "water";
  if (kind === "castle") return "castle";
  // ワールド8の地上ステージは夜 (本家通り、暗い空)
  if (world === 8) return "night";
  return "day";
}

function genLevel(world: number, stage: number): LevelSpec {
  const kind = stageKindOf(world, stage);
  const rnd = mulberry32(world * 997 + stage * 131 + 17);
  const width =
    kind === "castle" ? 148 + world * 2 : 172 + world * 6 + stage * 6;
  const ground: [number, number][] = [];
  let bridgeStart = 0;
  let bridgeEnd = 0;
  if (kind === "water") {
    // 水中は底なしの穴なし (泳いで戻れるよう全面に地面)
    ground.push([0, width - 1]);
  } else if (kind === "castle") {
    bridgeStart = width - 44;
    bridgeEnd = bridgeStart + 9;
    let x = 0;
    while (x < bridgeStart - 8) {
      const segLen = 16 + Math.floor(rnd() * 12);
      const end = Math.min(bridgeStart - 1, x + segLen);
      ground.push([x, end]);
      x = end + 1 + 2 + Math.floor(rnd() * 3); // 穴 2〜4 マス (立ちジャンプで越えられる上限)
    }
    // 橋の直前まで地面を伸ばす (橋の手前に越えられない穴を作らない)
    const lastPre = ground[ground.length - 1];
    if (lastPre[1] < bridgeStart - 1) lastPre[1] = bridgeStart - 1;
    ground.push([bridgeEnd + 1, width - 1]);
  } else {
    let x = 0;
    const endZone = width - 16;
    while (x < endZone) {
      const segLen = 18 + Math.floor(rnd() * 12);
      const end = Math.min(endZone - 1, x + segLen);
      ground.push([x, end]);
      x = end + 1 + 2 + Math.floor(rnd() * 3);
    }
    ground.push([endZone, width - 1]);
  }
  const onGround = (x: number) =>
    ground.some(([a, b]) => x >= a && x + 1 <= b);

  // 土管
  const pipes: PipeSpec[] = [];
  const pipeXs: number[] = [];
  if (kind !== "water" && kind !== "castle") {
    for (let x = 34; x < width - 24; x += 24 + Math.floor(rnd() * 12)) {
      if (!onGround(x)) continue;
      const h = 2 + Math.floor(rnd() * 3);
      pipes.push({ x, h });
      pipeXs.push(x);
    }
  }
  // 4-2 のワープゾーン (本家通り 6/7/8 ワールドへ)
  let warps: WarpSpec[] | undefined;
  if (world === 4 && stage === 2) {
    const seg =
      ground.find(([a, b]) => b - a >= 18 && a > width * 0.4 && a < width * 0.75) ??
      ground[ground.length - 2];
    if (seg) {
      let wx = seg[0] + 4;
      if (pipeXs.some((px) => Math.abs(px - wx) < 12)) wx += 12;
      pipes.push({ x: wx, h: 2 }, { x: wx + 4, h: 2 }, { x: wx + 8, h: 2 });
      warps = [
        { pipeX: wx, toWorld: 6 },
        { pipeX: wx + 4, toWorld: 7 },
        { pipeX: wx + 8, toWorld: 8 },
      ];
    }
  }

  // コイン (穴の上に弧、平らな場所に横一列)
  const coins: CoinSpec[] = [];
  for (let i = 0; i + 1 < ground.length; i++) {
    const gapStart = ground[i][1] + 1;
    const gapEnd = ground[i + 1][0] - 1;
    const gapW = gapEnd - gapStart + 1;
    if (gapW < 2) continue;
    coins.push(...coinArc(gapStart - 1, 9, gapW + 2));
  }
  for (const [a, b] of ground) {
    if (b - a > 20 && rnd() < 0.7) {
      const cx = a + 8 + Math.floor(rnd() * 6);
      coins.push(...coinRow(cx, 9, 4));
    }
  }

  // ブロック (はてな・レンガの並び + キノコ/ファイア/スター)
  const blocks: BlockSpec[] = [];
  const nearPipe = (x: number) => pipeXs.some((px) => Math.abs(px - x) < 4);
  let firePlaced = false;
  let starPlaced = false;
  for (const [a, b] of ground) {
    const len = b - a;
    if (len < 12) continue;
    let x = a + 6 + Math.floor(rnd() * 4);
    while (x + 3 < b - 2) {
      if (nearPipe(x)) {
        x += 10;
        continue;
      }
      const roll = rnd();
      if (roll < 0.42) {
        blocks.push({ x, y: 9, kind: "question" });
        blocks.push({ x: x + 1, y: 9, kind: "brick" });
        blocks.push({ x: x + 2, y: 9, kind: "question" });
        blocks.push({ x: x + 3, y: 9, kind: "brick" });
        if (rnd() < 0.5) blocks.push({ x: x + 2, y: 5, kind: "mushroom" });
      } else if (roll < 0.62) {
        blocks.push({ x, y: 9, kind: "question" });
        if (rnd() < 0.4) blocks.push({ x: x + 1, y: 9, kind: "question" });
      } else if (roll < 0.78 && world >= 2 && !firePlaced) {
        blocks.push({ x, y: 9, kind: "question" });
        blocks.push({ x: x + 1, y: 9, kind: "fire" });
        blocks.push({ x: x + 2, y: 9, kind: "brick" });
        firePlaced = true;
      } else if (roll < 0.88 && world >= 3 && !starPlaced) {
        blocks.push({ x, y: 9, kind: "star" });
        starPlaced = true;
      } else {
        blocks.push({ x, y: 9, kind: "brick" });
        blocks.push({ x: x + 1, y: 9, kind: "brick" });
      }
      x += 13 + Math.floor(rnd() * 8);
    }
  }
  // 隠し 1UP (生成ステージにも 40% の確率で 1 個。地面から叩ける y=9 に置く)
  if (rnd() < 0.4 && ground.length > 0) {
    const seg = ground[Math.floor(rnd() * ground.length)];
    const hx = seg[0] + 4 + Math.floor(rnd() * Math.max(1, seg[1] - seg[0] - 8));
    if (!nearPipe(hx) && !blocks.some((b) => b.x === hx && b.y === 9)) {
      blocks.push({ x: hx, y: 9, kind: "hidden1up" });
    }
  }
  // 樹上ステージ: 高い足場 (かたいブロック) + その上のコイン
  if (kind === "treetop") {
    for (const [a, b] of ground) {
      if (b - a < 16) continue;
      const px = a + 8 + Math.floor(rnd() * 6);
      for (let i = 0; i < 4; i++) blocks.push({ x: px + i, y: 8, kind: "hard" });
      for (let i = 0; i < 3; i++) coins.push({ x: px + i, y: 7 });
    }
  }

  // 敵 (ワールドが進むほど多く・強くなる。本家の出現ワールド通り)
  const enemies: EnemySpec[] = [];
  const enemyBudget = Math.min(34, 8 + world * 2 + stage * 2);
  let placed = 0;
  if (kind === "water") {
    // 水中: プクプクとゲッソー (本家 2-2 / 7-2 通り)
    for (const [a, b] of ground) {
      const len = b - a;
      if (len < 12) continue;
      for (let x = a + 6; x < b - 4 && placed < enemyBudget; x += 9 + Math.floor(rnd() * 5)) {
        if (rnd() < 0.6) enemies.push({ kind: "cheep", x, y: 6 + Math.floor(rnd() * 4) });
        else enemies.push({ kind: "blooper", x, y: 5 + Math.floor(rnd() * 4) });
        placed++;
      }
    }
  } else {
    for (const [a, b] of ground) {
      const len = b - a;
      if (len < 10) continue;
      const step = Math.max(8, 13 - world);
      // 直前の敵の種類と位置。亀はクリボーより速いので、クリボーの直後に亀を置くと
      // 追いついて同時に来てしまう。亀を後ろへずらして間隔を空ける。
      let lastKind: EnemyKind | null = null;
      let lastX = -999;
      for (let x = a + 5; x < b - 3 && placed < enemyBudget; x += step + Math.floor(rnd() * 4)) {
        const r = rnd();
        let k: EnemyKind = "goomba";
        if (world >= 3 && r > 0.86) k = "flyer";
        else if (kind === "underground" && world >= 2 && r > 0.7) k = "buzzy";
        else if (world >= 3 && r > 0.78) k = "spiny";
        else if (world >= 2 && r > 0.62) k = "turtle";
        let ex = x;
        if (k === "turtle" && lastKind === "goomba" && x - lastX < 8) {
          if (lastX + 8 < b - 3) {
            ex = lastX + 8;
            x = ex; // 次のスロットもここから (重なり防止)
          } else {
            k = "goomba"; // 区間をはみ出す場合はクリボーにする (同時出現を避ける)
          }
        }
        enemies.push({ kind: k, x: ex, y: k === "flyer" ? 5 + Math.floor(rnd() * 3) : 12 });
        lastKind = k;
        lastX = ex;
        placed++;
      }
    }
    // ジュゲム (ワールド4以降の地上ステージ。本家 4-1 から登場)
    if (world >= 4 && kind === "overworld") {
      const n = world >= 6 ? 2 : 1;
      for (let i = 0; i < n; i++) {
        enemies.push({ kind: "lakitu", x: 60 + i * 50 + Math.floor(rnd() * 20), y: 2 });
      }
    }
    // ハンマーブロス (ワールド5以降。本家 5-1 から登場)
    if (world >= 5 && (kind === "overworld" || kind === "castle")) {
      const n = world >= 7 ? 2 : 1;
      for (let i = 0; i < n; i++) {
        const gx = 50 + i * 45 + Math.floor(rnd() * 15);
        if (onGround(gx)) enemies.push({ kind: "hammer", x: gx, y: 12 });
      }
    }
  }
  if (world >= 2) {
    for (const px of pipeXs) {
      if (rnd() < 0.45) enemies.push({ kind: "piranha", x: px, y: 12 });
    }
  }

  // 終盤の階段 (城以外)
  if (kind !== "castle") {
    const sx = width - 22;
    blocks.push(...stairBlocks(sx, true, 4));
    blocks.push(...stairBlocks(sx + 4, false, 4));
  }

  // ブロック (樹上ステージの足場など) と重なるコインは除く
  const blockSet = new Set(blocks.map((b) => `${b.x},${b.y}`));
  const cleanCoins = coins.filter((c) => !blockSet.has(`${c.x},${c.y}`));
  const flagX = kind === "castle" ? width - 6 : width - 12;
  const cpTarget = Math.floor(width * 0.55);
  const cpSeg = ground.find(([a, b]) => cpTarget >= a && cpTarget <= b);
  const checkpointX = cpSeg
    ? Math.max(cpSeg[0] + 2, Math.min(cpTarget, cpSeg[1] - 2))
    : undefined;
  const boss: BossSpec | undefined =
    kind === "castle"
      ? {
          bridgeStart,
          bridgeEnd,
          bowserX: bridgeStart + 3,
          axeX: bridgeStart + 8,
          difficulty: world,
        }
      : undefined;
  return {
    id: `${world}-${stage}`,
    name: `ステージ ${world}-${stage}`,
    theme: themeOf(world, kind),
    timeLimit: kind === "castle" || kind === "water" ? 300 : 200 + world * 10 + stage * 5,
    width,
    ground,
    blocks,
    pipes,
    coins: cleanCoins,
    enemies,
    flagX,
    checkpointX,
    ...(boss ? { boss } : {}),
    ...(warps ? { warps } : {}),
  };
}

function generateWorldLevels(): LevelSpec[] {
  const out: LevelSpec[] = [];
  for (let world = 2; world <= 8; world++) {
    for (let stage = 1; stage <= 4; stage++) out.push(genLevel(world, stage));
  }
  return out;
}

export function stageIndexById(id: string): number {
  return MARIO_LEVELS.findIndex((lv) => lv.id === id);
}

export const MARIO_LEVELS: LevelSpec[] = [
  {
    id: "1-1",
    name: "ステージ 1-1",
    theme: "day",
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
      { x: 126, y: 9, kind: "hidden1up" }, // 本家通り: 4 本目の土管と穴の間にある隠し 1UP
      { x: 30, y: 9, kind: "hiddencoin" }, // 最初の穴の上にある隠しコイン
      ...stairBlocks(150, true, 4),
      ...stairBlocks(154, false, 4),
    ],
    pipes: [
      { x: 40, h: 2 },
      { x: 48, h: 3 },
      { x: 110, h: 2 },
      { x: 120, h: 4 },
      { x: 160, h: 2 }, // コイン部屋の出口 (本家通り、旗の少し手前の土管)
    ],
    coins: [
      ...coinArc(29, 9, 4),
      ...coinArc(56, 9, 3),
      ...coinArc(91, 9, 5),
      ...coinArc(131, 9, 4),
      ...coinRow(64, 9, 5),
      { x: 36, y: 8 },
      { x: 114, y: 8 },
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
    coinPipeX: 120, // 4 本目の土管 (本家通り、コイン部屋へ)
    coinExitX: 160, // コイン部屋の出口は旗の少し手前 (本家通り、終盤の土管の近く)
  },
  {
    id: "1-2",
    name: "ステージ 1-2",
    theme: "underground",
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
      { x: 110, y: 9, kind: "question" },
      { x: 112, y: 9, kind: "brick" },
      { x: 150, y: 9, kind: "question" },
      { x: 152, y: 9, kind: "question" },
      { x: 160, y: 9, kind: "brick" },
      { x: 161, y: 9, kind: "brick" },
      { x: 40, y: 9, kind: "hiddencoin" },
      { x: 112, y: 5, kind: "hidden1up" }, // 地下の隠し 1UP (レンガの上から届く)
      ...stairBlocks(165, true, 4),
      ...stairBlocks(169, false, 4),
    ],
    pipes: [
      { x: 33, h: 3 },
      { x: 44, h: 2 },
      { x: 88, h: 4 },
      { x: 118, h: 3 },
      { x: 130, h: 2 },
      { x: 176, h: 2 }, // ワープ土管 → ワールド2
      { x: 180, h: 2 }, // ワープ土管 → ワールド3
      { x: 184, h: 2 }, // ワープ土管 → ワールド4
    ],
    coins: [
      ...coinArc(26, 9, 4),
      ...coinArc(49, 9, 4),
      ...coinArc(76, 9, 5),
      ...coinArc(101, 9, 4),
      ...coinArc(141, 9, 5),
      ...coinRow(58, 9, 4),
      ...coinRow(122, 9, 4),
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
      { kind: "piranha", x: 88, y: 12 },
    ],
    flagX: 188,
    checkpointX: 98,
    warps: [
      { pipeX: 176, toWorld: 2 },
      { pipeX: 180, toWorld: 3 },
      { pipeX: 184, toWorld: 4 },
    ],
  },
  {
    id: "1-3",
    name: "ステージ 1-3",
    theme: "day",
    timeLimit: 240,
    width: 220,
    ground: [
      [0, 22],
      [27, 45],
      [50, 69],
      [74, 95],
      [100, 119],
      [124, 151],
      [156, 180],
      [184, 219],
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
      { x: 78, y: 9, kind: "question" },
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
      // 樹上 (本家 1-3 は木の上のステージ。穴の上に高い足場がある)
      { x: 24, y: 9, kind: "hard" },
      { x: 25, y: 9, kind: "hard" },
      { x: 26, y: 9, kind: "hard" },
      { x: 27, y: 9, kind: "hard" },
      { x: 47, y: 9, kind: "hard" },
      { x: 48, y: 9, kind: "hard" },
      { x: 49, y: 9, kind: "hard" },
      { x: 50, y: 9, kind: "hard" },
      { x: 70, y: 9, kind: "hard" },
      { x: 71, y: 9, kind: "hard" },
      { x: 72, y: 9, kind: "hard" },
      { x: 73, y: 9, kind: "hard" },
      { x: 97, y: 9, kind: "hard" },
      { x: 98, y: 9, kind: "hard" },
      { x: 99, y: 9, kind: "hard" },
      { x: 100, y: 9, kind: "hard" },
      { x: 120, y: 9, kind: "hard" },
      { x: 121, y: 9, kind: "hard" },
      { x: 122, y: 9, kind: "hard" },
      { x: 123, y: 9, kind: "hard" },
      { x: 152, y: 9, kind: "hard" },
      { x: 153, y: 9, kind: "hard" },
      { x: 154, y: 9, kind: "hard" },
      { x: 155, y: 9, kind: "hard" },
      { x: 182, y: 9, kind: "hard" },
      { x: 183, y: 9, kind: "hard" },
      { x: 184, y: 9, kind: "hard" },
      { x: 185, y: 9, kind: "hard" },
      { x: 108, y: 7, kind: "hidden1up" },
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
      ...coinArc(23, 9, 5),
      ...coinArc(46, 9, 5),
      ...coinArc(69, 9, 6),
      ...coinArc(96, 9, 5),
      ...coinArc(119, 9, 6),
      ...coinArc(151, 9, 6),
      ...coinArc(181, 9, 6),
      ...coinRow(56, 9, 3),
      ...coinRow(134, 9, 3),
      ...coinRow(24, 9, 4),
      ...coinRow(47, 9, 4),
      ...coinRow(70, 9, 4),
      ...coinRow(97, 9, 4),
      ...coinRow(120, 9, 4),
      ...coinRow(152, 9, 4),
      ...coinRow(182, 9, 4),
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
      { kind: "piranha", x: 110, y: 12 },
    ],
    flagX: 208,
    checkpointX: 112,
  },
  {
    id: "1-4",
    name: "ステージ 1-4",
    theme: "castle",
    timeLimit: 220,
    width: 190,
    ground: [
      [0, 24],
      [28, 50],
      [54, 78],
      [82, 105],
      [109, 135],
      [139, 165],
      [176, 189],
    ],
    blocks: [
      { x: 14, y: 9, kind: "question" },
      { x: 16, y: 9, kind: "brick" },
      { x: 17, y: 9, kind: "question" },
      { x: 18, y: 9, kind: "brick" },
      { x: 17, y: 5, kind: "mushroom" },
      { x: 56, y: 9, kind: "question" },
      { x: 58, y: 9, kind: "brick" },
      { x: 59, y: 9, kind: "question" },
      { x: 84, y: 9, kind: "question" },
      { x: 86, y: 9, kind: "question" },
      { x: 111, y: 9, kind: "brick" },
      { x: 112, y: 9, kind: "question" },
      { x: 113, y: 9, kind: "brick" },
      { x: 141, y: 9, kind: "question" },
      { x: 143, y: 9, kind: "question" },
      { x: 150, y: 9, kind: "brick" },
      { x: 151, y: 9, kind: "question" },
      { x: 152, y: 9, kind: "brick" },
      { x: 151, y: 5, kind: "mushroom" },
      { x: 60, y: 11, kind: "brick" }, // 高い土管 (x=62, h=4) への踏み台
    ],
    pipes: [
      { x: 32, h: 3 },
      { x: 44, h: 2 },
      { x: 62, h: 4 },
      { x: 88, h: 3 },
      { x: 118, h: 2 },
      { x: 146, h: 3 },
    ],
    coins: [
      ...coinArc(25, 9, 4),
      ...coinArc(51, 9, 4),
      ...coinArc(79, 9, 5),
      ...coinArc(106, 9, 4),
      ...coinArc(136, 9, 5),
      ...coinArc(166, 9, 4),
      ...coinRow(64, 9, 4),
      ...coinRow(120, 9, 4),
    ],
    enemies: [
      { kind: "goomba", x: 30, y: 12 },
      { kind: "goomba", x: 40, y: 12 },
      { kind: "goomba", x: 58, y: 12 },
      { kind: "goomba", x: 72, y: 12 },
      { kind: "goomba", x: 90, y: 12 },
      { kind: "goomba", x: 104, y: 12 },
      { kind: "goomba", x: 122, y: 12 },
      { kind: "goomba", x: 140, y: 12 },
      { kind: "goomba", x: 152, y: 12 },
      { kind: "goomba", x: 164, y: 12 },
      { kind: "turtle", x: 48, y: 12 },
      { kind: "turtle", x: 76, y: 12 },
      { kind: "turtle", x: 96, y: 12 },
      { kind: "turtle", x: 126, y: 12 },
      { kind: "turtle", x: 156, y: 12 },
      { kind: "piranha", x: 32, y: 12 },
      { kind: "piranha", x: 88, y: 12 },
      { kind: "piranha", x: 118, y: 12 },
    ],
    flagX: 180,
    checkpointX: 92,
    boss: { bridgeStart: 166, bridgeEnd: 175, bowserX: 169, axeX: 174, difficulty: 1 },
  },
  {
    id: "1-5",
    name: "ステージ 1-5",
    theme: "night",
    timeLimit: 240,
    width: 210,
    ground: [
      [0, 22],
      [26, 46],
      [50, 72],
      [76, 98],
      [102, 124],
      [128, 150],
      [154, 176],
      [180, 209],
    ],
    blocks: [
      { x: 13, y: 9, kind: "question" },
      { x: 15, y: 9, kind: "brick" },
      { x: 16, y: 9, kind: "question" },
      { x: 17, y: 9, kind: "brick" },
      { x: 16, y: 5, kind: "mushroom" },
      { x: 53, y: 9, kind: "question" },
      { x: 55, y: 9, kind: "question" },
      { x: 60, y: 9, kind: "brick" },
      { x: 61, y: 9, kind: "question" },
      { x: 78, y: 9, kind: "question" },
      { x: 80, y: 9, kind: "question" },
      { x: 104, y: 9, kind: "brick" },
      { x: 105, y: 9, kind: "brick" },
      { x: 130, y: 9, kind: "question" },
      { x: 134, y: 9, kind: "brick" },
      { x: 135, y: 9, kind: "question" },
      { x: 136, y: 9, kind: "brick" },
      { x: 156, y: 9, kind: "question" },
      { x: 160, y: 9, kind: "brick" },
      { x: 160, y: 5, kind: "mushroom" },
      { x: 164, y: 9, kind: "brick" },
      { x: 165, y: 9, kind: "question" },
      { x: 34, y: 11, kind: "brick" },
      { x: 108, y: 11, kind: "brick" },
      ...stairBlocks(186, true, 4),
      ...stairBlocks(190, false, 4),
    ],
    pipes: [
      { x: 30, h: 2 },
      { x: 54, h: 3 },
      { x: 80, h: 4 },
      { x: 106, h: 2 },
      { x: 132, h: 3 },
      { x: 158, h: 4 },
    ],
    coins: [
      ...coinArc(23, 9, 5),
      ...coinArc(47, 9, 5),
      ...coinArc(73, 9, 6),
      ...coinArc(99, 9, 5),
      ...coinArc(125, 9, 6),
      ...coinArc(151, 9, 6),
      ...coinArc(177, 9, 6),
      ...coinRow(56, 9, 3),
      ...coinRow(138, 9, 3),
    ],
    enemies: [
      { kind: "goomba", x: 28, y: 12 },
      { kind: "goomba", x: 40, y: 12 },
      { kind: "goomba", x: 56, y: 12 },
      { kind: "goomba", x: 70, y: 12 },
      { kind: "goomba", x: 82, y: 12 },
      { kind: "goomba", x: 96, y: 12 },
      { kind: "goomba", x: 110, y: 12 },
      { kind: "goomba", x: 130, y: 12 },
      { kind: "goomba", x: 144, y: 12 },
      { kind: "goomba", x: 160, y: 12 },
      { kind: "goomba", x: 176, y: 12 },
      { kind: "turtle", x: 62, y: 12 },
      { kind: "turtle", x: 78, y: 12 },
      { kind: "turtle", x: 108, y: 12 },
      { kind: "turtle", x: 136, y: 12 },
      { kind: "turtle", x: 166, y: 12 },
      { kind: "flyer", x: 66, y: 6 },
      { kind: "flyer", x: 100, y: 5 },
      { kind: "flyer", x: 140, y: 6 },
      { kind: "flyer", x: 172, y: 5 },
      { kind: "piranha", x: 80, y: 12 },
      { kind: "piranha", x: 158, y: 12 },
    ],
    flagX: 200,
    checkpointX: 104,
  },
  {
    id: "1-6",
    name: "ステージ 1-6",
    theme: "castle",
    timeLimit: 260,
    width: 200,
    ground: [
      [0, 20],
      [24, 44],
      [48, 68],
      [72, 92],
      [96, 116],
      [120, 142],
      [146, 168],
      [172, 199],
    ],
    blocks: [
      { x: 11, y: 9, kind: "question" },
      { x: 13, y: 9, kind: "brick" },
      { x: 14, y: 9, kind: "question" },
      { x: 15, y: 9, kind: "brick" },
      { x: 14, y: 5, kind: "mushroom" },
      { x: 50, y: 9, kind: "question" },
      { x: 52, y: 9, kind: "question" },
      { x: 56, y: 9, kind: "brick" },
      { x: 57, y: 9, kind: "question" },
      { x: 74, y: 9, kind: "question" },
      { x: 76, y: 9, kind: "question" },
      { x: 98, y: 9, kind: "brick" },
      { x: 99, y: 9, kind: "brick" },
      { x: 122, y: 9, kind: "question" },
      { x: 126, y: 9, kind: "brick" },
      { x: 127, y: 9, kind: "question" },
      { x: 128, y: 9, kind: "brick" },
      { x: 148, y: 9, kind: "question" },
      { x: 152, y: 9, kind: "brick" },
      { x: 152, y: 5, kind: "mushroom" },
      { x: 156, y: 9, kind: "brick" },
      { x: 157, y: 9, kind: "question" },
      { x: 30, y: 11, kind: "brick" },
      { x: 102, y: 11, kind: "brick" },
      ...stairBlocks(178, true, 4),
      ...stairBlocks(182, false, 4),
    ],
    pipes: [
      { x: 28, h: 4 },
      { x: 52, h: 3 },
      { x: 76, h: 2 },
      { x: 100, h: 4 },
      { x: 124, h: 3 },
      { x: 150, h: 2 },
    ],
    coins: [
      ...coinArc(21, 9, 5),
      ...coinArc(45, 9, 5),
      ...coinArc(69, 9, 6),
      ...coinArc(93, 9, 5),
      ...coinArc(117, 9, 6),
      ...coinArc(143, 9, 6),
      ...coinArc(169, 9, 6),
      ...coinRow(54, 9, 3),
      ...coinRow(130, 9, 3),
    ],
    enemies: [
      { kind: "goomba", x: 26, y: 12 },
      { kind: "goomba", x: 36, y: 12 },
      { kind: "goomba", x: 54, y: 12 },
      { kind: "goomba", x: 66, y: 12 },
      { kind: "goomba", x: 78, y: 12 },
      { kind: "goomba", x: 90, y: 12 },
      { kind: "goomba", x: 104, y: 12 },
      { kind: "goomba", x: 114, y: 12 },
      { kind: "goomba", x: 128, y: 12 },
      { kind: "goomba", x: 148, y: 12 },
      { kind: "goomba", x: 158, y: 12 },
      { kind: "goomba", x: 174, y: 12 },
      { kind: "turtle", x: 60, y: 12 },
      { kind: "turtle", x: 74, y: 12 },
      { kind: "turtle", x: 98, y: 12 },
      { kind: "turtle", x: 120, y: 12 },
      { kind: "turtle", x: 134, y: 12 },
      { kind: "turtle", x: 162, y: 12 },
      { kind: "flyer", x: 62, y: 6 },
      { kind: "flyer", x: 96, y: 5 },
      { kind: "flyer", x: 130, y: 6 },
      { kind: "flyer", x: 166, y: 5 },
      { kind: "piranha", x: 28, y: 12 },
      { kind: "piranha", x: 100, y: 12 },
      { kind: "piranha", x: 124, y: 12 },
    ],
    flagX: 190,
    checkpointX: 100,
  },
  // 2〜8ワールド (各4面。1ワールドは手作りの6面のまま)
  ...generateWorldLevels(),
];

/** 1-1 のコイン部屋 (4 本目の土管から入るボーナス部屋。本家通り 19 枚のコイン)。 */
export const COIN_ROOM_SPEC: LevelSpec = {
  id: "1-1-bonus",
  name: "コイン部屋",
  theme: "underground",
  timeLimit: 400, // 本家通り、コイン部屋は 400 秒
  width: 40,
  ground: [[0, 39]],
  blocks: [],
  pipes: [{ x: 34, h: 2 }],
  coins: [...coinRow(4, 9, 10), ...coinRow(5, 5, 9)],
  enemies: [],
  flagX: 38,
  exitPipeX: 34,
};

// ---- ビルド済みレベル ----

export const ENEMY_SIZE: Record<EnemyKind, { w: number; h: number }> = {
  goomba: { w: 28, h: 26 },
  turtle: { w: 30, h: 32 },
  flyer: { w: 30, h: 24 },
  piranha: { w: 26, h: 34 },
  buzzy: { w: 28, h: 26 },
  spiny: { w: 28, h: 26 },
  lakitu: { w: 34, h: 36 },
  hammer: { w: 30, h: 34 },
  cheep: { w: 26, h: 22 },
  blooper: { w: 28, h: 30 },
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
  fire: "F",
  star: "S",
  hidden1up: "H",
  hiddencoin: "h",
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
  if (spec.boss) {
    for (let x = spec.boss.bridgeStart; x <= spec.boss.bridgeEnd; x++) {
      if (x < 0 || x >= spec.width) continue;
      rows[GROUND_ROW - 1][x] = "=";
    }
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
    if (e.kind === "lakitu") {
      // 雲の中心を baseY にする (ジュゲムは画面上部を漂う)
      return { kind: e.kind, x: e.x * TILE, y: e.y * TILE, baseY: e.y * TILE + 18 };
    }
    if (e.kind === "cheep" || e.kind === "blooper") {
      const cy = e.y * TILE + TILE / 2;
      return { kind: e.kind, x: e.x * TILE + (TILE - size.w) / 2, y: cy - size.h / 2, baseY: cy };
    }
    if (e.kind === "piranha") {
      // 土管の天面を探す (その列で一番上の "P")。baseY = 土管の天面 y。
      // 最初は土管の中に隠れている (y は天面 - 高さ + 34 = 天面ちょうど)。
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
