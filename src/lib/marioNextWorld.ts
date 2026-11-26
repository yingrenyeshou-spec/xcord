// 全クリ後の「9ワールド」（9-1〜9-4）。
// 既存の LevelSpec の型・フィールドのみを使う（エンジン改修なし）。
// MARIO_LEVELS（既存34面）は変更しない。9ワールドは別リストとし、
// 統合リスト ALL_MARIO_LEVELS（全38面）で stageIdx を共有する。
// 解放条件は既存34面の全クリア（isNextWorldUnlocked）。
// クリア可能性の前提は既存手作り面のルール準拠：
// 穴は最大4マス、雲の足場は y=9/6/3 の3段まで、段差3マス以内、
// h=4 の土管には y=11 のレンガの踏み台を付ける。
// パワーアップ系は既存面より少なく：キノコは各面1個のみ、
// ファイア／スターは9ワールド全4面で0個、マルチコインは9-1・9-2に1個ずつ。

import { GROUND_ROW, MARIO_LEVELS, type LevelSpec } from "./marioLevels";
import { SECRET_STAGE_0_1, SECRET_STAGE_ID } from "./marioSecrets";

/** 階段ブロックを生成する。up=true なら上り、false なら下り。 */
function stairBlocks(x: number, up: boolean, maxH: number): LevelSpec["blocks"] {
  const out: LevelSpec["blocks"] = [];
  for (let i = 0; i < maxH; i++) {
    const h = up ? i + 1 : maxH - i;
    for (let j = 0; j < h; j++) {
      out.push({ x: x + i, y: GROUND_ROW - 1 - j, kind: "hard" });
    }
  }
  return out;
}

/** 弧を描くコイン列 (穴の上など)。 */
function coinArc(x: number, y: number, n: number): LevelSpec["coins"] {
  const out: LevelSpec["coins"] = [];
  for (let i = 0; i < n; i++) {
    const t = n === 1 ? 0.5 : i / (n - 1);
    out.push({ x: x + i, y: y - Math.round(Math.sin(Math.PI * t) * 1) });
  }
  return out;
}

/** 横一列のコイン。 */
function coinRow(x: number, y: number, n: number): LevelSpec["coins"] {
  const out: LevelSpec["coins"] = [];
  for (let i = 0; i < n; i++) out.push({ x: x + i, y });
  return out;
}

export const NEXT_WORLD_LEVELS: LevelSpec[] = [
  {
    id: "9-1",
    name: "ステージ 9-1 嵐の丘・キラー街道",
    theme: "day",
    timeLimit: 400,
    width: 330,
    ground: [[0, 28], [33, 55], [60, 88], [93, 120], [125, 150], [155, 178], [183, 210], [215, 240], [245, 270], [275, 300], [305, 329]],
    blocks: [
      { x: 6, y: 9, kind: "question" },
      { x: 7, y: 9, kind: "brick" },
      { x: 8, y: 5, kind: "mushroom" }, // 9-1 唯一のパワーアップ（キノコ）
      { x: 8, y: 9, kind: "question" },
      { x: 9, y: 9, kind: "brick" },
      { x: 20, y: 9, kind: "multicoin" },
      { x: 21, y: 9, kind: "brick" },
      { x: 22, y: 9, kind: "question" },
      { x: 23, y: 9, kind: "brick" },
      { x: 45, y: 9, kind: "question" },
      { x: 46, y: 9, kind: "brick" },
      { x: 47, y: 9, kind: "question" },
      { x: 48, y: 9, kind: "brick" },
      // キラー砲台 (x=70, h=2) の "K" ブロック
      { x: 70, y: 11, kind: "cannon" },
      { x: 70, y: 12, kind: "cannon" },
      { x: 71, y: 11, kind: "cannon" },
      { x: 71, y: 12, kind: "cannon" },
      { x: 95, y: 9, kind: "brick" },
      { x: 96, y: 9, kind: "brick" },
      { x: 97, y: 9, kind: "brick" },
      { x: 98, y: 9, kind: "brick" },
      { x: 130, y: 9, kind: "question" },
      { x: 131, y: 9, kind: "brick" },
      { x: 132, y: 9, kind: "question" },
      { x: 133, y: 9, kind: "brick" },
      { x: 135, y: 9, kind: "cloud" },
      { x: 135, y: 10, kind: "vine" },
      { x: 135, y: 11, kind: "vine" },
      { x: 135, y: 12, kind: "vine" },
      { x: 136, y: 9, kind: "cloud" },
      { x: 137, y: 9, kind: "cloud" },
      { x: 138, y: 9, kind: "cloud" },
      { x: 139, y: 9, kind: "cloud" },
      { x: 140, y: 6, kind: "cloud" },
      { x: 141, y: 6, kind: "cloud" },
      { x: 142, y: 6, kind: "cloud" },
      { x: 143, y: 6, kind: "cloud" },
      { x: 144, y: 6, kind: "cloud" },
      { x: 158, y: 12, kind: "spring" },
      // キラー砲台 (x=165, h=3) の "K" ブロック
      { x: 165, y: 10, kind: "cannon" },
      { x: 165, y: 11, kind: "cannon" },
      { x: 165, y: 12, kind: "cannon" },
      { x: 166, y: 10, kind: "cannon" },
      { x: 166, y: 11, kind: "cannon" },
      { x: 166, y: 12, kind: "cannon" },
      { x: 170, y: 7, kind: "hard" },
      { x: 171, y: 7, kind: "hard" },
      { x: 172, y: 7, kind: "hard" },
      { x: 190, y: 9, kind: "question" },
      { x: 191, y: 9, kind: "brick" },
      { x: 192, y: 9, kind: "question" },
      { x: 193, y: 9, kind: "brick" },
      { x: 220, y: 9, kind: "brick" },
      { x: 221, y: 9, kind: "brick" },
      { x: 222, y: 9, kind: "brick" },
      { x: 223, y: 9, kind: "brick" },
      { x: 229, y: 11, kind: "brick" }, // h=4 土管 (x=230) への踏み台
      { x: 250, y: 9, kind: "question" },
      { x: 251, y: 9, kind: "brick" },
      { x: 252, y: 9, kind: "question" },
      { x: 253, y: 9, kind: "brick" },
      // キラー砲台 (x=285, h=2) の "K" ブロック
      { x: 285, y: 11, kind: "cannon" },
      { x: 285, y: 12, kind: "cannon" },
      { x: 286, y: 11, kind: "cannon" },
      { x: 286, y: 12, kind: "cannon" },
      { x: 290, y: 9, kind: "hidden1up" }, // 砲台の裏の隠し 1UP
      { x: 296, y: 9, kind: "question" },
      { x: 297, y: 9, kind: "brick" },
      ...stairBlocks(308, true, 4),
      ...stairBlocks(312, false, 4),
    ],
    pipes: [
      { x: 40, h: 2 },
      { x: 100, h: 3 },
      { x: 230, h: 4 },
    ],
    coins: [
      ...coinArc(28, 9, 6),
      ...coinArc(55, 9, 6),
      ...coinArc(88, 9, 6),
      ...coinArc(120, 9, 6),
      ...coinArc(150, 9, 6),
      ...coinArc(178, 9, 6),
      ...coinArc(210, 9, 6),
      ...coinArc(240, 9, 6),
      ...coinArc(270, 9, 6),
      ...coinArc(300, 9, 6),
      { x: 135, y: 8 },
      { x: 136, y: 8 },
      { x: 137, y: 8 },
      { x: 138, y: 8 },
      { x: 139, y: 8 },
      { x: 140, y: 5 },
      { x: 141, y: 5 },
      { x: 142, y: 5 },
      { x: 143, y: 5 },
      { x: 144, y: 5 },
      { x: 170, y: 6 },
      { x: 171, y: 6 },
      { x: 172, y: 6 },
    ],
    enemies: [
      { kind: "goomba", x: 8, y: 12 },
      { kind: "turtle", x: 12, y: 12 },
      { kind: "buzzy", x: 16, y: 12 },
      { kind: "goomba", x: 20, y: 12 },
      { kind: "turtle", x: 24, y: 12 },
      { kind: "spiny", x: 26, y: 12 },
      { kind: "goomba", x: 44, y: 12 },
      { kind: "turtle", x: 47, y: 12 },
      { kind: "buzzy", x: 50, y: 12 },
      { kind: "goomba", x: 53, y: 12 },
      { kind: "turtle", x: 63, y: 12 },
      { kind: "goomba", x: 66, y: 12 },
      { kind: "spiny", x: 72, y: 12 },
      { kind: "turtle", x: 76, y: 12 },
      { kind: "buzzy", x: 80, y: 12 },
      { kind: "goomba", x: 84, y: 12 },
      { kind: "goomba", x: 96, y: 12 },
      { kind: "turtle", x: 100, y: 12 },
      { kind: "spiny", x: 106, y: 12 },
      { kind: "buzzy", x: 110, y: 12 },
      { kind: "hammer", x: 115, y: 12 },
      { kind: "turtle", x: 117, y: 12 },
      { kind: "goomba", x: 128, y: 12 },
      { kind: "flyer", x: 130, y: 6 },
      { kind: "turtle", x: 132, y: 12 },
      { kind: "spiny", x: 138, y: 12 },
      { kind: "flycheep", x: 140, y: 8 },
      { kind: "buzzy", x: 142, y: 12 },
      { kind: "goomba", x: 146, y: 12 },
      { kind: "goomba", x: 158, y: 12 },
      { kind: "turtle", x: 162, y: 12 },
      { kind: "spiny", x: 168, y: 12 },
      { kind: "flyer", x: 170, y: 5 },
      { kind: "buzzy", x: 172, y: 12 },
      { kind: "goomba", x: 176, y: 12 },
      { kind: "turtle", x: 186, y: 12 },
      { kind: "goomba", x: 190, y: 12 },
      { kind: "spiny", x: 195, y: 12 },
      { kind: "buzzy", x: 200, y: 12 },
      { kind: "hammer", x: 205, y: 12 },
      { kind: "turtle", x: 207, y: 12 },
      { kind: "goomba", x: 218, y: 12 },
      { kind: "turtle", x: 222, y: 12 },
      { kind: "buzzy", x: 226, y: 12 },
      { kind: "spiny", x: 232, y: 12 },
      { kind: "goomba", x: 236, y: 12 },
      { kind: "turtle", x: 238, y: 12 },
      { kind: "goomba", x: 248, y: 12 },
      { kind: "flyer", x: 250, y: 6 },
      { kind: "lakitu", x: 250, y: 2 },
      { kind: "turtle", x: 252, y: 12 },
      { kind: "spiny", x: 258, y: 12 },
      { kind: "buzzy", x: 262, y: 12 },
      { kind: "flycheep", x: 265, y: 7 },
      { kind: "goomba", x: 266, y: 12 },
      { kind: "turtle", x: 278, y: 12 },
      { kind: "goomba", x: 282, y: 12 },
      { kind: "spiny", x: 288, y: 12 },
      { kind: "buzzy", x: 292, y: 12 },
      { kind: "turtle", x: 296, y: 12 },
      { kind: "goomba", x: 298, y: 12 },
      { kind: "goomba", x: 306, y: 12 },
      { kind: "piranha", x: 40, y: 12 },
      { kind: "piranha", x: 100, y: 12 },
      { kind: "piranha", x: 230, y: 12 },
    ],
    flagX: 318,
    checkpointX: 185,
    cannons: [
      { x: 70, h: 2 },
      { x: 165, h: 3 },
      { x: 285, h: 2 },
    ],
    lifts: [
      // 穴 [121-124] を渡る水平リフト
      { x: 121, y: 11, w: 3, axis: "x", range: 3, speed: 50 },
      // 穴 [241-244] を渡る上下リフト
      { x: 241, y: 10, w: 3, axis: "y", range: 2, speed: 40 },
    ],
  },
  {
    id: "9-2",
    name: "ステージ 9-2 地下迷宮・ワープの罠",
    theme: "underground",
    timeLimit: 420,
    width: 340,
    ground: [[0, 30], [35, 62], [67, 95], [100, 130], [135, 160], [165, 195], [200, 230], [235, 260], [265, 295], [300, 339]],
    blocks: [
      { x: 6, y: 9, kind: "question" },
      { x: 7, y: 9, kind: "brick" },
      { x: 8, y: 5, kind: "mushroom" }, // 9-2 唯一のパワーアップ（キノコ）
      { x: 8, y: 9, kind: "question" },
      { x: 9, y: 9, kind: "brick" },
      { x: 20, y: 9, kind: "multicoin" },
      { x: 21, y: 9, kind: "brick" },
      { x: 22, y: 9, kind: "question" },
      { x: 23, y: 9, kind: "brick" },
      { x: 33, y: 7, kind: "hiddencoin" }, // 穴 [31-34] の上の隠しコイン
      { x: 40, y: 9, kind: "question" },
      { x: 41, y: 9, kind: "brick" },
      { x: 42, y: 9, kind: "question" },
      { x: 43, y: 9, kind: "brick" },
      { x: 70, y: 9, kind: "brick" },
      { x: 71, y: 9, kind: "brick" },
      { x: 72, y: 9, kind: "brick" },
      { x: 73, y: 9, kind: "brick" },
      { x: 105, y: 9, kind: "question" },
      { x: 106, y: 9, kind: "brick" },
      { x: 107, y: 9, kind: "question" },
      { x: 108, y: 9, kind: "brick" },
      { x: 110, y: 12, kind: "spring" },
      { x: 112, y: 7, kind: "hard" },
      { x: 113, y: 7, kind: "hard" },
      { x: 114, y: 7, kind: "hard" },
      { x: 170, y: 9, kind: "brick" },
      { x: 171, y: 9, kind: "brick" },
      { x: 172, y: 9, kind: "brick" },
      { x: 173, y: 9, kind: "brick" },
      { x: 180, y: 9, kind: "question" },
      { x: 181, y: 9, kind: "brick" },
      { x: 182, y: 9, kind: "question" },
      { x: 183, y: 9, kind: "brick" },
      { x: 198, y: 7, kind: "hiddencoin" }, // 穴 [196-199] の上の隠しコイン
      { x: 215, y: 9, kind: "brick" },
      { x: 216, y: 9, kind: "brick" },
      { x: 217, y: 9, kind: "brick" },
      { x: 218, y: 9, kind: "brick" },
      { x: 240, y: 9, kind: "question" },
      { x: 241, y: 9, kind: "brick" },
      { x: 242, y: 9, kind: "question" },
      { x: 243, y: 9, kind: "brick" },
      // キラー砲台 (x=250, h=2) の "K" ブロック
      { x: 250, y: 11, kind: "cannon" },
      { x: 250, y: 12, kind: "cannon" },
      { x: 251, y: 11, kind: "cannon" },
      { x: 251, y: 12, kind: "cannon" },
      { x: 274, y: 11, kind: "brick" }, // h=4 土管 (x=275) への踏み台
      { x: 290, y: 9, kind: "hidden1up" }, // 砲台の先の隠し 1UP
      { x: 305, y: 9, kind: "question" },
      { x: 306, y: 9, kind: "brick" },
      { x: 307, y: 9, kind: "question" },
      { x: 308, y: 9, kind: "brick" },
      ...stairBlocks(318, true, 4),
      ...stairBlocks(322, false, 4),
    ],
    pipes: [
      { x: 50, h: 3 },
      { x: 140, h: 2 },
      { x: 144, h: 2 }, // 真ん中だけワープ土管（8ワールドへ戻る罠）
      { x: 148, h: 2 },
      { x: 210, h: 2 },
      { x: 275, h: 4 },
    ],
    coins: [
      ...coinArc(30, 9, 6),
      ...coinArc(62, 9, 6),
      ...coinArc(95, 9, 6),
      ...coinArc(130, 9, 6),
      ...coinArc(160, 9, 6),
      ...coinArc(195, 9, 6),
      ...coinArc(230, 9, 6),
      ...coinArc(260, 9, 6),
      ...coinArc(295, 9, 6),
      ...coinRow(75, 9, 4),
      ...coinRow(255, 9, 4),
      { x: 112, y: 6 },
      { x: 113, y: 6 },
      { x: 114, y: 6 },
    ],
    enemies: [
      { kind: "goomba", x: 8, y: 12 },
      { kind: "turtle", x: 12, y: 12 },
      { kind: "buzzy", x: 16, y: 12 },
      { kind: "spiny", x: 20, y: 12 },
      { kind: "goomba", x: 24, y: 12 },
      { kind: "turtle", x: 27, y: 12 },
      { kind: "buzzy", x: 38, y: 12 },
      { kind: "spiny", x: 44, y: 12 },
      { kind: "turtle", x: 48, y: 12 },
      { kind: "goomba", x: 54, y: 12 },
      { kind: "buzzy", x: 58, y: 12 },
      { kind: "spiny", x: 70, y: 12 },
      { kind: "buzzy", x: 74, y: 12 },
      { kind: "turtle", x: 78, y: 12 },
      { kind: "goomba", x: 82, y: 12 },
      { kind: "flyer", x: 85, y: 6 },
      { kind: "spiny", x: 88, y: 12 },
      { kind: "buzzy", x: 92, y: 12 },
      { kind: "goomba", x: 103, y: 12 },
      { kind: "turtle", x: 107, y: 12 },
      { kind: "buzzy", x: 112, y: 12 },
      { kind: "spiny", x: 116, y: 12 },
      { kind: "hammer", x: 120, y: 12 },
      { kind: "turtle", x: 124, y: 12 },
      { kind: "goomba", x: 127, y: 12 },
      { kind: "buzzy", x: 138, y: 12 },
      { kind: "spiny", x: 152, y: 12 },
      { kind: "flyer", x: 155, y: 5 },
      { kind: "turtle", x: 156, y: 12 },
      { kind: "goomba", x: 158, y: 12 },
      { kind: "spiny", x: 168, y: 12 },
      { kind: "buzzy", x: 172, y: 12 },
      { kind: "turtle", x: 176, y: 12 },
      { kind: "goomba", x: 180, y: 12 },
      { kind: "spiny", x: 184, y: 12 },
      { kind: "buzzy", x: 188, y: 12 },
      { kind: "hammer", x: 190, y: 12 },
      { kind: "goomba", x: 203, y: 12 },
      { kind: "turtle", x: 207, y: 12 },
      { kind: "buzzy", x: 212, y: 12 },
      { kind: "spiny", x: 218, y: 12 },
      { kind: "turtle", x: 222, y: 12 },
      { kind: "flyer", x: 225, y: 7 },
      { kind: "goomba", x: 227, y: 12 },
      { kind: "spiny", x: 238, y: 12 },
      { kind: "buzzy", x: 242, y: 12 },
      { kind: "turtle", x: 246, y: 12 },
      { kind: "goomba", x: 250, y: 12 },
      { kind: "spiny", x: 254, y: 12 },
      { kind: "buzzy", x: 258, y: 12 },
      { kind: "turtle", x: 268, y: 12 },
      { kind: "goomba", x: 272, y: 12 },
      { kind: "buzzy", x: 278, y: 12 },
      { kind: "hammer", x: 280, y: 12 },
      { kind: "spiny", x: 284, y: 12 },
      { kind: "turtle", x: 288, y: 12 },
      { kind: "flyer", x: 290, y: 6 },
      { kind: "goomba", x: 292, y: 12 },
      { kind: "goomba", x: 302, y: 12 },
      { kind: "turtle", x: 308, y: 12 },
      { kind: "buzzy", x: 312, y: 12 },
      { kind: "spiny", x: 316, y: 12 },
      { kind: "piranha", x: 50, y: 12 },
      { kind: "piranha", x: 140, y: 12 },
      { kind: "piranha", x: 148, y: 12 },
      { kind: "piranha", x: 210, y: 12 },
      { kind: "piranha", x: 275, y: 12 },
    ],
    flagX: 328,
    checkpointX: 175,
    warps: [
      // 真ん中の土管だけ 8ワールドへ戻る罠ワープ（入る前に「ワールド 8 へ！」と表示される）
      { pipeX: 144, toWorld: 8 },
    ],
    cannons: [{ x: 250, h: 2 }],
    lifts: [
      // 穴 [161-164] を渡る水平リフト
      { x: 161, y: 11, w: 3, axis: "x", range: 3, speed: 50 },
      // 穴 [296-299] を渡る上下リフト
      { x: 296, y: 10, w: 3, axis: "y", range: 2, speed: 40 },
    ],
  },
  {
    id: "9-3",
    name: "ステージ 9-3 夜の空中回廊",
    theme: "night",
    timeLimit: 400,
    width: 360,
    ground: [[0, 25], [30, 48], [53, 70], [75, 95], [100, 118], [123, 140], [145, 165], [170, 190], [195, 215], [220, 240], [245, 265], [270, 290], [295, 315], [320, 359]],
    blocks: [
      { x: 6, y: 9, kind: "question" },
      { x: 7, y: 9, kind: "brick" },
      { x: 8, y: 5, kind: "mushroom" }, // 9-3 唯一のパワーアップ（キノコ）
      { x: 8, y: 9, kind: "question" },
      { x: 9, y: 9, kind: "brick" },
      { x: 35, y: 9, kind: "question" },
      { x: 36, y: 9, kind: "brick" },
      { x: 37, y: 9, kind: "question" },
      { x: 38, y: 9, kind: "brick" },
      // 穴 [49-52] の上の hard の橋
      { x: 49, y: 9, kind: "hard" },
      { x: 50, y: 9, kind: "hard" },
      { x: 51, y: 9, kind: "hard" },
      { x: 52, y: 9, kind: "hard" },
      { x: 60, y: 9, kind: "brick" },
      { x: 61, y: 9, kind: "brick" },
      { x: 62, y: 9, kind: "brick" },
      { x: 63, y: 9, kind: "brick" },
      // 穴 [71-74] の上の雲の足場（y=9 → y=6 の2段）
      { x: 71, y: 9, kind: "cloud" },
      { x: 72, y: 9, kind: "cloud" },
      { x: 73, y: 9, kind: "cloud" },
      { x: 74, y: 9, kind: "cloud" },
      { x: 73, y: 6, kind: "cloud" },
      { x: 74, y: 6, kind: "cloud" },
      { x: 105, y: 9, kind: "question" },
      { x: 106, y: 9, kind: "brick" },
      { x: 107, y: 9, kind: "question" },
      { x: 108, y: 9, kind: "brick" },
      // 穴 [119-122] の上の hard の橋
      { x: 119, y: 9, kind: "hard" },
      { x: 120, y: 9, kind: "hard" },
      { x: 121, y: 9, kind: "hard" },
      { x: 122, y: 9, kind: "hard" },
      { x: 130, y: 12, kind: "spring" },
      { x: 132, y: 7, kind: "hard" },
      { x: 133, y: 7, kind: "hard" },
      { x: 134, y: 7, kind: "hard" },
      // 穴 [141-144] の上の雲の足場（y=9 → y=6 の2段）
      { x: 141, y: 9, kind: "cloud" },
      { x: 142, y: 9, kind: "cloud" },
      { x: 143, y: 9, kind: "cloud" },
      { x: 144, y: 9, kind: "cloud" },
      { x: 143, y: 6, kind: "cloud" },
      { x: 144, y: 6, kind: "cloud" },
      { x: 150, y: 9, kind: "brick" },
      { x: 151, y: 9, kind: "brick" },
      { x: 152, y: 9, kind: "brick" },
      { x: 153, y: 9, kind: "brick" },
      // 穴 [166-169] の上の雲の足場（y=9 → y=6 の2段）
      { x: 166, y: 9, kind: "cloud" },
      { x: 167, y: 9, kind: "cloud" },
      { x: 168, y: 9, kind: "cloud" },
      { x: 169, y: 9, kind: "cloud" },
      { x: 168, y: 6, kind: "cloud" },
      { x: 169, y: 6, kind: "cloud" },
      { x: 200, y: 9, kind: "question" },
      { x: 201, y: 9, kind: "brick" },
      { x: 202, y: 9, kind: "question" },
      { x: 203, y: 9, kind: "brick" },
      // 穴 [216-219] の上の hard の橋
      { x: 216, y: 9, kind: "hard" },
      { x: 217, y: 9, kind: "hard" },
      { x: 218, y: 9, kind: "hard" },
      { x: 219, y: 9, kind: "hard" },
      // 穴 [241-244] の上の雲の足場（y=9 → y=6 の2段）
      { x: 241, y: 9, kind: "cloud" },
      { x: 242, y: 9, kind: "cloud" },
      { x: 243, y: 9, kind: "cloud" },
      { x: 244, y: 9, kind: "cloud" },
      { x: 243, y: 6, kind: "cloud" },
      { x: 244, y: 6, kind: "cloud" },
      { x: 250, y: 9, kind: "brick" },
      { x: 251, y: 9, kind: "brick" },
      { x: 252, y: 9, kind: "brick" },
      { x: 253, y: 9, kind: "brick" },
      // 穴 [266-269] の上の hard の橋
      { x: 266, y: 9, kind: "hard" },
      { x: 267, y: 9, kind: "hard" },
      { x: 268, y: 9, kind: "hard" },
      { x: 269, y: 9, kind: "hard" },
      // 穴 [291-294] の上の hard の橋
      { x: 291, y: 9, kind: "hard" },
      { x: 292, y: 9, kind: "hard" },
      { x: 293, y: 9, kind: "hard" },
      { x: 294, y: 9, kind: "hard" },
      { x: 300, y: 9, kind: "hidden1up" }, // 橋の先の隠し 1UP
      // 穴 [316-319] の上の雲の足場（ツタで登る）
      { x: 316, y: 9, kind: "cloud" },
      { x: 316, y: 10, kind: "vine" },
      { x: 316, y: 11, kind: "vine" },
      { x: 316, y: 12, kind: "vine" },
      { x: 317, y: 9, kind: "cloud" },
      { x: 318, y: 9, kind: "cloud" },
      { x: 319, y: 9, kind: "cloud" },
      { x: 318, y: 6, kind: "cloud" },
      { x: 319, y: 6, kind: "cloud" },
      { x: 325, y: 9, kind: "question" },
      { x: 326, y: 9, kind: "brick" },
      { x: 327, y: 9, kind: "question" },
      { x: 328, y: 9, kind: "brick" },
      ...stairBlocks(338, true, 4),
      ...stairBlocks(342, false, 4),
    ],
    pipes: [],
    coins: [
      ...coinArc(25, 9, 6),
      ...coinArc(95, 9, 6),
      ...coinArc(190, 9, 6),
      { x: 50, y: 8 },
      { x: 51, y: 8 },
      { x: 120, y: 8 },
      { x: 121, y: 8 },
      { x: 217, y: 8 },
      { x: 218, y: 8 },
      { x: 267, y: 8 },
      { x: 268, y: 8 },
      { x: 292, y: 8 },
      { x: 293, y: 8 },
      { x: 71, y: 8 },
      { x: 72, y: 8 },
      { x: 73, y: 8 },
      { x: 74, y: 8 },
      { x: 73, y: 5 },
      { x: 74, y: 5 },
      { x: 141, y: 8 },
      { x: 142, y: 8 },
      { x: 143, y: 8 },
      { x: 144, y: 8 },
      { x: 143, y: 5 },
      { x: 144, y: 5 },
      { x: 166, y: 8 },
      { x: 167, y: 8 },
      { x: 168, y: 8 },
      { x: 169, y: 8 },
      { x: 168, y: 5 },
      { x: 169, y: 5 },
      { x: 241, y: 8 },
      { x: 242, y: 8 },
      { x: 243, y: 8 },
      { x: 244, y: 8 },
      { x: 243, y: 5 },
      { x: 244, y: 5 },
      { x: 316, y: 8 },
      { x: 317, y: 8 },
      { x: 318, y: 8 },
      { x: 319, y: 8 },
      { x: 318, y: 5 },
      { x: 319, y: 5 },
      { x: 132, y: 6 },
      { x: 133, y: 6 },
      { x: 134, y: 6 },
    ],
    enemies: [
      { kind: "goomba", x: 8, y: 12 },
      { kind: "turtle", x: 12, y: 12 },
      { kind: "buzzy", x: 16, y: 12 },
      { kind: "flyer", x: 20, y: 6 },
      { kind: "goomba", x: 22, y: 12 },
      { kind: "turtle", x: 33, y: 12 },
      { kind: "spiny", x: 38, y: 12 },
      { kind: "flycheep", x: 40, y: 8 },
      { kind: "goomba", x: 42, y: 12 },
      { kind: "goomba", x: 56, y: 12 },
      { kind: "turtle", x: 60, y: 12 },
      { kind: "flyer", x: 65, y: 5 },
      { kind: "buzzy", x: 67, y: 12 },
      { kind: "spiny", x: 78, y: 12 },
      { kind: "turtle", x: 82, y: 12 },
      { kind: "goomba", x: 86, y: 12 },
      { kind: "flyer", x: 88, y: 7 },
      { kind: "buzzy", x: 92, y: 12 },
      { kind: "goomba", x: 103, y: 12 },
      { kind: "turtle", x: 107, y: 12 },
      { kind: "hammer", x: 110, y: 12 },
      { kind: "spiny", x: 113, y: 12 },
      { kind: "buzzy", x: 116, y: 12 },
      { kind: "goomba", x: 126, y: 12 },
      { kind: "flycheep", x: 130, y: 8 },
      { kind: "turtle", x: 131, y: 12 },
      { kind: "spiny", x: 136, y: 12 },
      { kind: "turtle", x: 148, y: 12 },
      { kind: "goomba", x: 152, y: 12 },
      { kind: "flyer", x: 157, y: 6 },
      { kind: "lakitu", x: 150, y: 2 },
      { kind: "buzzy", x: 160, y: 12 },
      { kind: "goomba", x: 173, y: 12 },
      { kind: "turtle", x: 177, y: 12 },
      { kind: "spiny", x: 182, y: 12 },
      { kind: "flycheep", x: 185, y: 7 },
      { kind: "buzzy", x: 188, y: 12 },
      { kind: "goomba", x: 198, y: 12 },
      { kind: "flyer", x: 200, y: 5 },
      { kind: "turtle", x: 203, y: 12 },
      { kind: "spiny", x: 208, y: 12 },
      { kind: "buzzy", x: 212, y: 12 },
      { kind: "goomba", x: 223, y: 12 },
      { kind: "turtle", x: 227, y: 12 },
      { kind: "flyer", x: 232, y: 6 },
      { kind: "spiny", x: 236, y: 12 },
      { kind: "turtle", x: 248, y: 12 },
      { kind: "goomba", x: 252, y: 12 },
      { kind: "buzzy", x: 257, y: 12 },
      { kind: "flycheep", x: 260, y: 8 },
      { kind: "spiny", x: 262, y: 12 },
      { kind: "goomba", x: 273, y: 12 },
      { kind: "turtle", x: 277, y: 12 },
      { kind: "spiny", x: 281, y: 12 },
      { kind: "hammer", x: 285, y: 12 },
      { kind: "buzzy", x: 288, y: 12 },
      { kind: "goomba", x: 298, y: 12 },
      { kind: "turtle", x: 302, y: 12 },
      { kind: "flyer", x: 307, y: 5 },
      { kind: "spiny", x: 310, y: 12 },
      { kind: "goomba", x: 323, y: 12 },
      { kind: "turtle", x: 327, y: 12 },
      { kind: "buzzy", x: 331, y: 12 },
      { kind: "lakitu", x: 335, y: 2 },
      { kind: "goomba", x: 336, y: 12 },
    ],
    flagX: 348,
    checkpointX: 185,
    lifts: [
      // 穴 [26-29] を渡る水平リフト
      { x: 26, y: 11, w: 3, axis: "x", range: 3, speed: 55 },
      // 穴 [96-99] を渡る水平リフト
      { x: 96, y: 11, w: 3, axis: "x", range: 3, speed: 55 },
      // 穴 [191-194] を渡る水平リフト（最速）
      { x: 191, y: 11, w: 3, axis: "x", range: 3, speed: 60 },
    ],
  },
  {
    id: "9-4",
    name: "ステージ 9-4 真の決戦・クッパ城",
    theme: "castle",
    timeLimit: 500,
    width: 420,
    ground: [[0, 7], [12, 20], [25, 33], [38, 46], [51, 59], [64, 72], [77, 85], [90, 98], [103, 111], [116, 124], [129, 137], [142, 150], [155, 163], [168, 176], [181, 189], [194, 202], [207, 215], [220, 228], [233, 241], [246, 254], [259, 267], [272, 280], [285, 293], [298, 306], [311, 319], [324, 332], [337, 345], [350, 358], [363, 371], [376, 384], [389, 397], [410, 419]],
    blocks: [
      { x: 4, y: 9, kind: "hiddencoin" }, // 城の入口の隠しコイン
      { x: 6, y: 9, kind: "question" },
      { x: 7, y: 9, kind: "brick" },
      { x: 8, y: 5, kind: "mushroom" }, // 9-4 唯一のパワーアップ（キノコ）
      { x: 8, y: 9, kind: "question" },
      { x: 9, y: 9, kind: "brick" },
      { x: 43, y: 10, kind: "hard" }, // ファイアバーの支点
      { x: 82, y: 10, kind: "hard" }, // ファイアバーの支点
      { x: 130, y: 10, kind: "hard" }, // ファイアバーの支点
      { x: 173, y: 10, kind: "hard" }, // ファイアバーの支点
      { x: 211, y: 10, kind: "hard" }, // ファイアバーの支点（長腕）
      { x: 260, y: 10, kind: "hard" }, // ファイアバーの支点
      { x: 303, y: 10, kind: "hard" }, // ファイアバーの支点
      { x: 342, y: 10, kind: "hard" }, // ファイアバーの支点
      { x: 355, y: 10, kind: "hard" }, // ファイアバーの支点（長腕）
      { x: 356, y: 9, kind: "hidden1up" }, // 最後のファイアバーの先の隠し 1UP
    ],
    pipes: [],
    coins: [
      ...coinRow(100, 9, 4),
      ...coinRow(200, 9, 4),
      ...coinRow(300, 9, 4),
    ],
    enemies: [
      { kind: "goomba", x: 6, y: 12 },
      { kind: "turtle", x: 12, y: 12 },
      { kind: "buzzy", x: 14, y: 12 },
      { kind: "spiny", x: 16, y: 12 },
      { kind: "hammer", x: 18, y: 12 },
      { kind: "goomba", x: 26, y: 12 },
      { kind: "turtle", x: 28, y: 12 },
      { kind: "buzzy", x: 30, y: 12 },
      { kind: "spiny", x: 32, y: 12 },
      { kind: "hammer", x: 40, y: 12 },
      { kind: "goomba", x: 44, y: 12 },
      { kind: "turtle", x: 45, y: 12 },
      { kind: "buzzy", x: 52, y: 12 },
      { kind: "spiny", x: 54, y: 12 },
      { kind: "turtle", x: 56, y: 12 },
      { kind: "goomba", x: 58, y: 12 },
      { kind: "hammer", x: 66, y: 12 },
      { kind: "spiny", x: 68, y: 12 },
      { kind: "buzzy", x: 70, y: 12 },
      { kind: "turtle", x: 71, y: 12 },
      { kind: "goomba", x: 78, y: 12 },
      { kind: "turtle", x: 80, y: 12 },
      { kind: "spiny", x: 82, y: 12 },
      { kind: "buzzy", x: 84, y: 12 },
      { kind: "hammer", x: 92, y: 12 },
      { kind: "goomba", x: 94, y: 12 },
      { kind: "turtle", x: 96, y: 12 },
      { kind: "buzzy", x: 97, y: 12 },
      { kind: "spiny", x: 104, y: 12 },
      { kind: "buzzy", x: 106, y: 12 },
      { kind: "turtle", x: 108, y: 12 },
      { kind: "goomba", x: 110, y: 12 },
      { kind: "hammer", x: 118, y: 12 },
      { kind: "turtle", x: 120, y: 12 },
      { kind: "spiny", x: 122, y: 12 },
      { kind: "buzzy", x: 123, y: 12 },
      { kind: "goomba", x: 130, y: 12 },
      { kind: "turtle", x: 132, y: 12 },
      { kind: "buzzy", x: 134, y: 12 },
      { kind: "spiny", x: 136, y: 12 },
      { kind: "hammer", x: 144, y: 12 },
      { kind: "spiny", x: 146, y: 12 },
      { kind: "turtle", x: 148, y: 12 },
      { kind: "goomba", x: 149, y: 12 },
      { kind: "buzzy", x: 156, y: 12 },
      { kind: "turtle", x: 158, y: 12 },
      { kind: "spiny", x: 160, y: 12 },
      { kind: "goomba", x: 162, y: 12 },
      { kind: "hammer", x: 170, y: 12 },
      { kind: "goomba", x: 172, y: 12 },
      { kind: "turtle", x: 174, y: 12 },
      { kind: "buzzy", x: 175, y: 12 },
      { kind: "spiny", x: 182, y: 12 },
      { kind: "buzzy", x: 184, y: 12 },
      { kind: "turtle", x: 186, y: 12 },
      { kind: "goomba", x: 188, y: 12 },
      { kind: "hammer", x: 196, y: 12 },
      { kind: "turtle", x: 198, y: 12 },
      { kind: "spiny", x: 200, y: 12 },
      { kind: "buzzy", x: 201, y: 12 },
      { kind: "goomba", x: 208, y: 12 },
      { kind: "turtle", x: 210, y: 12 },
      { kind: "buzzy", x: 212, y: 12 },
      { kind: "spiny", x: 214, y: 12 },
      { kind: "hammer", x: 222, y: 12 },
      { kind: "spiny", x: 224, y: 12 },
      { kind: "turtle", x: 226, y: 12 },
      { kind: "goomba", x: 227, y: 12 },
      { kind: "buzzy", x: 234, y: 12 },
      { kind: "turtle", x: 236, y: 12 },
      { kind: "spiny", x: 238, y: 12 },
      { kind: "goomba", x: 240, y: 12 },
      { kind: "hammer", x: 248, y: 12 },
      { kind: "goomba", x: 250, y: 12 },
      { kind: "turtle", x: 252, y: 12 },
      { kind: "buzzy", x: 253, y: 12 },
      { kind: "spiny", x: 260, y: 12 },
      { kind: "buzzy", x: 262, y: 12 },
      { kind: "turtle", x: 264, y: 12 },
      { kind: "goomba", x: 266, y: 12 },
      { kind: "hammer", x: 274, y: 12 },
      { kind: "turtle", x: 276, y: 12 },
      { kind: "spiny", x: 278, y: 12 },
      { kind: "buzzy", x: 279, y: 12 },
      { kind: "goomba", x: 286, y: 12 },
      { kind: "turtle", x: 288, y: 12 },
      { kind: "buzzy", x: 290, y: 12 },
      { kind: "spiny", x: 292, y: 12 },
      { kind: "hammer", x: 300, y: 12 },
      { kind: "spiny", x: 302, y: 12 },
      { kind: "turtle", x: 304, y: 12 },
      { kind: "goomba", x: 305, y: 12 },
      { kind: "buzzy", x: 312, y: 12 },
      { kind: "turtle", x: 314, y: 12 },
      { kind: "spiny", x: 316, y: 12 },
      { kind: "goomba", x: 318, y: 12 },
      { kind: "hammer", x: 326, y: 12 },
      { kind: "goomba", x: 328, y: 12 },
      { kind: "turtle", x: 330, y: 12 },
      { kind: "buzzy", x: 331, y: 12 },
      { kind: "spiny", x: 338, y: 12 },
      { kind: "turtle", x: 340, y: 12 },
      { kind: "buzzy", x: 342, y: 12 },
      { kind: "goomba", x: 344, y: 12 },
      { kind: "hammer", x: 352, y: 12 },
      { kind: "turtle", x: 354, y: 12 },
      { kind: "spiny", x: 356, y: 12 },
      { kind: "buzzy", x: 357, y: 12 },
      { kind: "goomba", x: 364, y: 12 },
      { kind: "turtle", x: 366, y: 12 },
      { kind: "buzzy", x: 368, y: 12 },
      { kind: "spiny", x: 370, y: 12 },
      { kind: "hammer", x: 378, y: 12 },
      { kind: "spiny", x: 380, y: 12 },
      { kind: "turtle", x: 382, y: 12 },
      { kind: "goomba", x: 383, y: 12 },
      { kind: "turtle", x: 390, y: 12 },
      { kind: "buzzy", x: 392, y: 12 },
      { kind: "spiny", x: 394, y: 12 },
      { kind: "hammer", x: 396, y: 12 },
    ],
    flagX: 414,
    checkpointX: 235,
    // 強化版クッパ：difficulty 8（仕様上の最大値。8-4 と同じ数値だが、
    // ファイアバー9本＋橋前ガントレット＋溶岩の穴の多さで実質強化）。
    // 橋は 12 マス（8-4 は 16 マス）と狭く、回避スペースが少ない。
    boss: { bridgeStart: 398, bridgeEnd: 409, bowserX: 402, axeX: 407, difficulty: 8 },
    // ファイアバー9本（8-4 は7本）。方向は本家 SMBDIS の表通り
    // i%5 = 1,1,-1,-1,1 の繰り返し。長腕（len 3）2本・高速（2.58）4本を含む。
    firebars: [
      { x: 43, y: 10, len: 2, speed: 1.84, dir: 1, phase: 0.0 },
      { x: 82, y: 10, len: 2, speed: 2.58, dir: 1, phase: 1.7 },
      { x: 130, y: 10, len: 2, speed: 1.84, dir: -1, phase: 0.0 },
      { x: 173, y: 10, len: 2, speed: 2.58, dir: -1, phase: 1.7 },
      { x: 211, y: 10, len: 3, speed: 2.58, dir: 1, phase: 0.0 },
      { x: 260, y: 10, len: 2, speed: 1.84, dir: 1, phase: 1.7 },
      { x: 303, y: 10, len: 2, speed: 2.58, dir: 1, phase: 0.0 },
      { x: 342, y: 10, len: 2, speed: 1.84, dir: -1, phase: 1.7 },
      { x: 355, y: 10, len: 3, speed: 2.58, dir: -1, phase: 0.0 },
    ],
    lifts: [
      // 橋の直前の穴 [385-388] を渡る水平リフト
      { x: 385, y: 11, w: 3, axis: "x", range: 3, speed: 50 },
    ],
  },
];

// ---- 解放判定・統合リスト（配線用ヘルパー） ----

/** 既存34面の id 一覧（MARIO_LEVELS から派生）。 */
export const BASE_LEVEL_IDS: string[] = MARIO_LEVELS.map((lv) => lv.id);

/** 既存の面数（34）。 */
export const BASE_LEVEL_COUNT = MARIO_LEVELS.length;

/** 既存の最終面 8-4 の統合リスト上の index。 */
export const BASE_LAST_INDEX = MARIO_LEVELS.length - 1;

/** 9ワールドの面 id 一覧。 */
export const NEXT_WORLD_IDS: string[] = NEXT_WORLD_LEVELS.map((lv) => lv.id);

/** 全39面の統合リスト。stageIdx はこのリスト上の index（0〜38）。
 *  末尾 (38) は隠しステージ 0-1。真の全クリ・9ワールド解放の対象外。 */
export const ALL_MARIO_LEVELS: LevelSpec[] = [...MARIO_LEVELS, ...NEXT_WORLD_LEVELS, SECRET_STAGE_0_1];

/** 真の全クリ面 9-4 の統合リスト上の index (37。末尾の隠し 0-1 を含めない)。 */
export const TRUE_CLEAR_INDEX = MARIO_LEVELS.length + NEXT_WORLD_LEVELS.length - 1;

/** 隠しステージ 0-1 の統合リスト上の index (38)。 */
export const SECRET_STAGE_INDEX = MARIO_LEVELS.length + NEXT_WORLD_LEVELS.length;

/** 隠しステージ 0-1 の id かどうか。 */
export function isSecretStageId(id: string): boolean {
  return id === SECRET_STAGE_ID;
}

/** 真の全クリ面の id。 */
export const TRUE_CLEAR_ID = "9-4";

/** 統合リスト（全38面）での stageIndexById。 */
export function allStageIndexById(id: string): number {
  return ALL_MARIO_LEVELS.findIndex((lv) => lv.id === id);
}

/** 9ワールドの解放条件：既存34面をすべてクリア済みかどうか。 */
export function isNextWorldUnlocked(cleared: string[]): boolean {
  return BASE_LEVEL_IDS.every((id) => cleared.includes(id));
}

/** 既存34面のうちクリア済みの数。 */
export function countBaseCleared(cleared: string[]): number {
  return BASE_LEVEL_IDS.filter((id) => cleared.includes(id)).length;
}

/** 9ワールド解放までに残っている既存面の数。 */
export function nextWorldRemainingCount(cleared: string[]): number {
  return BASE_LEVEL_COUNT - countBaseCleared(cleared);
}

/** 9ワールドのクリア済み面の id だけを抜き出す。 */
export function filterNextWorldCleared(cleared: string[]): string[] {
  return cleared.filter((id) => NEXT_WORLD_IDS.includes(id));
}

/** 9-4（真の全クリ面）かどうか。 */
export function isTrueClearId(id: string): boolean {
  return id === TRUE_CLEAR_ID;
}

/** 未解放時にステージ選択画面に出すヒント文。 */
export const NEXT_WORLD_LOCK_HINT = "全34面をクリアすると開く";
