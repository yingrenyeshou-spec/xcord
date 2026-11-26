// マリオブラザーズの裏技・隠し要素 (2026-11-25 マリオ大型アップデート Team B)。
// 隠しステージ 0-1「ひみつの もり」と、タイトル画面の隠しコマンド (コナミコマンド)。
// 裏技は「見つけたら嬉しい」ものにし、バランスを壊さないこと。
// 答えはゲーム内に全部書かない (タイトル画面にはあいまいなヒントだけ出す)。
import type { LevelSpec } from "./marioLevels";

/** 隠しステージの id。ワールド 0 (通常のワールド選択には出ない)。 */
export const SECRET_STAGE_ID = "0-1";

/** 隠しステージ解放フラグの localStorage キー。 */
export const SECRET_UNLOCK_KEY = "xcord.mario.secret01";

/** タイトル画面の隠しコマンド (コナミコマンド: ↑↑↓↓←→←→BA)。
 *  KeyboardEvent.code の並び。 */
export const KONAMI_CODE: string[] = [
  "ArrowUp",
  "ArrowUp",
  "ArrowDown",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "ArrowLeft",
  "ArrowRight",
  "KeyB",
  "KeyA",
];

/** 隠しコマンドの入力を1キー進める。現在の一致位置を返し、揃ったら -1 を返す。
 *  途中で外れたら先頭からやり直す (ただし押したキーが先頭と一致すれば 1)。 */
export function feedKonamiCode(pos: number, code: string): number {
  if (code === KONAMI_CODE[pos]) {
    const next = pos + 1;
    return next >= KONAMI_CODE.length ? -1 : next;
  }
  return code === KONAMI_CODE[0] ? 1 : 0;
}

/** 隠しステージが解放済みかどうか (localStorage)。SSR 安全。 */
export function isSecretStageUnlocked(): boolean {
  try {
    return typeof window !== "undefined" && window.localStorage.getItem(SECRET_UNLOCK_KEY) === "1";
  } catch {
    return false;
  }
}

/** 隠しステージを解放する。今回初めて解放したとき true を返す。 */
export function unlockSecretStage(): boolean {
  if (isSecretStageUnlocked()) return false;
  try {
    window.localStorage.setItem(SECRET_UNLOCK_KEY, "1");
  } catch {
    /* 保存できなくても今回だけ遊べる */
  }
  return true;
}

/** タイトル画面に出す、答えを書かないヒント。 */
export const SECRET_HINTS: string[] = [
  "タイトル画面で ひみつの あいことばを 入力すると…？",
  "ちかの どうくつ (1-2) の土管には「0」と書かれたものがあるらしい…",
];

/** 隠しステージ 0-1「ひみつの もり」。
 *  夜の森。短い (150 マス) が敵が多く、穴も 2 つある激ムズのボーナス面。
 *  9ワールドとは別枠: ALL_MARIO_LEVELS の末尾に追加し、真の全クリ判定には含めない。
 *  クリア後はタイトルへ戻る (次ステージのセーブは書かない)。 */
export const SECRET_STAGE_0_1: LevelSpec = {
  id: SECRET_STAGE_ID,
  name: "ステージ 0-1 ひみつの もり",
  theme: "night",
  timeLimit: 300,
  width: 150,
  ground: [
    [0, 40],
    [45, 90],
    [95, 149],
  ],
  blocks: [
    { x: 6, y: 9, kind: "question" },
    { x: 7, y: 9, kind: "brick" },
    { x: 8, y: 9, kind: "question" },
    { x: 9, y: 9, kind: "brick" },
    { x: 20, y: 9, kind: "hidden1up" }, // 森の入口の隠し 1UP
    { x: 34, y: 9, kind: "brick" },
    { x: 35, y: 9, kind: "brick" },
    { x: 36, y: 9, kind: "brick" },
    { x: 37, y: 9, kind: "brick" },
    { x: 50, y: 9, kind: "multicoin" },
    { x: 51, y: 9, kind: "brick" },
    { x: 52, y: 9, kind: "question" },
    { x: 53, y: 9, kind: "brick" },
    { x: 60, y: 9, kind: "hiddencoin" }, // 穴の上の隠しコイン
    { x: 70, y: 9, kind: "question" },
    { x: 71, y: 9, kind: "brick" },
    { x: 72, y: 5, kind: "star" },
    { x: 72, y: 9, kind: "question" },
    { x: 73, y: 9, kind: "brick" },
    { x: 100, y: 9, kind: "brick" },
    { x: 101, y: 9, kind: "brick" },
    { x: 102, y: 9, kind: "brick" },
    { x: 103, y: 9, kind: "brick" },
    { x: 110, y: 9, kind: "hiddencoin" }, // 終盤の隠しコイン
    { x: 120, y: 9, kind: "question" },
    { x: 121, y: 9, kind: "brick" },
    { x: 122, y: 5, kind: "mushroom" },
    { x: 122, y: 9, kind: "question" },
    { x: 123, y: 9, kind: "brick" },
    { x: 130, y: 12, kind: "hard" },
    { x: 131, y: 11, kind: "hard" },
    { x: 131, y: 12, kind: "hard" },
    { x: 132, y: 10, kind: "hard" },
    { x: 132, y: 11, kind: "hard" },
    { x: 132, y: 12, kind: "hard" },
    { x: 133, y: 9, kind: "hard" },
    { x: 133, y: 10, kind: "hard" },
    { x: 133, y: 11, kind: "hard" },
    { x: 133, y: 12, kind: "hard" },
    { x: 134, y: 9, kind: "hard" },
    { x: 134, y: 10, kind: "hard" },
    { x: 134, y: 11, kind: "hard" },
    { x: 134, y: 12, kind: "hard" },
    { x: 135, y: 10, kind: "hard" },
    { x: 135, y: 11, kind: "hard" },
    { x: 135, y: 12, kind: "hard" },
    { x: 136, y: 11, kind: "hard" },
    { x: 136, y: 12, kind: "hard" },
    { x: 137, y: 12, kind: "hard" },
  ],
  pipes: [
    { x: 28, h: 2 },
    { x: 115, h: 3 },
  ],
  coins: [
    { x: 41, y: 9 },
    { x: 42, y: 8 },
    { x: 43, y: 8 },
    { x: 44, y: 9 },
    { x: 91, y: 9 },
    { x: 92, y: 8 },
    { x: 93, y: 8 },
    { x: 94, y: 9 },
    { x: 105, y: 9 },
    { x: 106, y: 9 },
    { x: 107, y: 9 },
  ],
  enemies: [
    { kind: "goomba", x: 12, y: 12 },
    { kind: "goomba", x: 14, y: 12 },
    { kind: "turtle", x: 24, y: 12 },
    { kind: "goomba", x: 32, y: 12 },
    { kind: "turtle", x: 38, y: 12 },
    { kind: "goomba", x: 47, y: 12 },
    { kind: "flyer", x: 55, y: 6 },
    { kind: "goomba", x: 57, y: 12 },
    { kind: "turtle", x: 63, y: 12 },
    { kind: "goomba", x: 66, y: 12 },
    { kind: "buzzy", x: 78, y: 12 },
    { kind: "goomba", x: 84, y: 12 },
    { kind: "turtle", x: 88, y: 12 },
    { kind: "flyer", x: 98, y: 7 },
    { kind: "goomba", x: 106, y: 12 },
    { kind: "goomba", x: 108, y: 12 },
    { kind: "turtle", x: 112, y: 12 },
    { kind: "goomba", x: 125, y: 12 },
  ],
  flagX: 143,
  checkpointX: 75,
};
