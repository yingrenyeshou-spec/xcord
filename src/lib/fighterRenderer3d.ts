// fighterRenderer3d.ts — 2.5D ビルボードレンダラー (Three.js 不要の素 WebGL)。
//
// 本家スマブラSPは3Dで、キャラは立体モデル、影はシルエット型、足場は奥行きの
// ある箱。本モジュールはそれを素の WebGL で再現する。
//   - 背景: drawStageBackdrop を描いたオフスクリーンキャンバスを、遠・中・近の
//     3枚の板 (z=-900/-620/-380) に分けて貼る。層ごとにカメラ倍率を変えて
//     描くため、射影と合わせて本物の視差が出る。空グラデーションは
//     drawStage と同じ色で描き直す (3D で暗い紺にならない)。
//   - 足場: 上面+前面の2面で箱に見せる (パースで奥行きが出る)。
//   - ファイター: 現在のフレーム絵 / レンダー画像を板 (ビルボード) に貼る。
//     板は毎フレームカメラを向く (本家と同じく常に正面を向く)。
//     板の見かけサイズは 2D と一致するよう (dist-65)/dist で補正し、
//     ポーズ別の高さ係数 (POSE_HEIGHT_FACTOR) でしゃがみ等を低く描く。
//   - 影: 足場の上に落ちる楕円の影。高さで小さく・薄くなる (本家通り)。
//   - カメラ: 2Dカメラ (中心+ズーム) からドリー距離へ写像。FOV 40°。
//   - 光と霧: シェーダに簡易ライティング (上明・下暗) と距離フォグを入れ、
//     ステージごとのフォグ色で遠近感を出す (STAGE_FOG)。
//
// three-spike (~/workspace/xcord-impl/three-spike/) の設計を素 WebGL に移植
// したもの。three.js を npm install せずに動くため、package.json は触らない。
// WebGL が使えない・初期化に失敗した場合は init() が false を返し、
// 呼び出し側は従来の Canvas 2D 描画にフォールバックする (2Dは残す)。
// 描画に失敗したフレームも render() が false を返すのでフォールバックできる。
//
// 座標系: 2D (x: 0..1280 右、y: 0..720 下、足元中心) → 3D
//   X = x - 640, Y = 360 - y、キャラの板は z = +65 (足場の箱より手前。
//   z = 0 だと板が箱の体積に入り、ジャンプで足場の x 範囲を通るときに
//   体が箱に隠れて切れる。three-spike の落とし穴1)。
// 板の高さは f.h (本家の実測: 立ち姿の高さは f.h そのもの。2D 描画と同じ)。幅は画像のアスペクト比を保つ。

import { crouchHeightFactorOf } from "./fighterCharacters";
import { fighterStageLift } from "./fighterGrade";

export type Fighter3DInput = {
  charId: string;
  /** 当たり判定の左端 x (2Dワールド座標)。 */
  x: number;
  /** 当たり判定の上端 y (2Dワールド座標)。 */
  y: number;
  /** 当たり判定の幅・高さ。 */
  w: number;
  h: number;
  facing: 1 | -1;
  /** 現在のフレーム絵 (なければレンダー画像、どちらもなければ null)。 */
  img: HTMLImageElement | null;
  /** カズヤのレイジ中は赤いオーラ (本家: レイジ中は体が赤く光る)。 */
  rage?: boolean;
  /** パレット色の CSS フィルタ (例: "hue-rotate(45deg)"。2D は ctx.filter で
      掛けるが WebGL には無いため、テクスチャ生成時にオフスクリーン canvas で
      掛ける。未指定 = 既定色。V-3D2) */
  filter?: string;
  /** 埋まり中は地面に沈める量 (px)。2Dは f.h*0.72。0 なら通常。 */
  burySink?: number;
  /**
   * 現在のポーズ／技キー (例: "crouch" / "dashAttack" / "dsmash" / "idle")。
   * 描画高さに POSE_HEIGHT_FACTOR を掛けるために使う。未指定なら 1.0。
   * UI 側は render3dFrame で fighterFrameFor が選んだ絵のフォルダ／技キー
   * (FRAME_MOVE_NAME / FRAME_STATE_NAME の値) を渡すこと。
   */
  pose?: string;
};

export type Platform3DInput = {
  x: number;
  y: number;
  w: number;
  h: number;
  oneWay: boolean;
};

export type Camera3DInput = {
  /** 2Dカメラの中心 x (ワールド座標)。 */
  x: number;
  /** 2Dカメラの中心 y (ワールド座標)。 */
  y: number;
  /** 2Dカメラのズーム倍率。 */
  scale: number;
};

// ---- ポーズ別の描画高さ係数 (196Z3 §1.3 / P0) ----
// フレーム絵は全ポーズが高さ f.h に正規化されるため、しゃがみ絵が立ちと
// 同じ高さで描かれるなどのズレがあった。描画高さ = f.h × 係数 とする。
// 2D 側 (FighterGame.tsx の drawCharacter) と共有するための export。
// 係数は初期値 (目安)。フレーム絵の manifest にポーズの真の高さ比が
// 記録できればそれで較正するのが最良。
export const POSE_HEIGHT_FACTOR: Record<string, number> = {
  idle: 1.0, walk: 1.0, run: 0.95, dash: 0.95,
  crouch: 0.6, shield: 0.85, jumpsquat: 0.8, ledge: 0.9, platdrop: 0.95,
  shorthop: 1.05, fullhop: 1.1, doublejump: 1.1, airdrift: 1.05,
  fastfall: 1.05, airdodge: 0.9, helpless: 1.0, wallcling: 0.95,
  walljump: 1.0, footstool: 1.0, landlag: 0.85, turnaround: 1.0,
  jab: 1.0, dashAttack: 0.75, fair: 1.0, nair: 1.0, bair: 1.0,
  uair: 1.0, dair: 1.0, ftilt: 0.95, utilt: 1.0, dtilt: 0.7,
  fsmash: 0.95, usmash: 1.0, dsmash: 0.8,
  neutralB: 1.0, sideB: 0.95, upB: 1.0, downB: 0.9,
  grab: 0.95, fthrow: 1.0, bthrow: 1.0, uthrow: 1.0, dthrow: 1.0, pummel: 0.95,
  // V-2911-NEW255: カズヤ斜め強・しゃがみ回し蹴り (初期値・実機較正前提)。
  btilt: 0.95, dbtilt: 0.8, ubtilt: 1.0, crouchDftilt: 0.65, crouchSpinKick: 0.65,
  // NEW264-A/263: 埋まり (半身+土盛り)・パリィ・眠り (横たわり)。
  buried: 0.6, parry: 1.0, sleep: 0.65,
};

/** ポーズの高さ係数。未登録のポーズは 1.0 (立ちと同じ)。
    しゃがみはキャラ別 (2026-11-22 P1-5: 判定側の crouchHeightFactor と統一。
    charId 未指定時は従来通り 0.6)。 */
export function poseHeightFactor(pose?: string | null, charId?: string | null): number {
  if (!pose) return 1;
  if (pose === "crouch" && charId) return crouchHeightFactorOf(charId);
  const v = POSE_HEIGHT_FACTOR[pose];
  return typeof v === "number" && v > 0 ? v : 1;
}

// ---- ステージごとの空グラデーション (196Z3 §6-1 / P0) ----
// FighterGame.tsx の drawStage と同じ色・同じ stops。2D では空がこの色で
// 塗られていたが、3D は drawStage を呼ばないため 5 ステージが暗い紺の
// クリア色になっていた。updateBackground で背景キャンバスに先に描く。
export const STAGE_SKY_STOPS: Record<string, Array<readonly [number, string]>> = {
  harbor: [[0, "#2a1740"], [0.45, "#7a3a5e"], [0.75, "#e8734a"], [1, "#3a1f3c"]],
  skyline: [[0, "#060a24"], [0.55, "#0e2a52"], [1, "#123a5e"]],
  forge: [[0, "#1a0805"], [0.55, "#4a1408"], [1, "#8a2a10"]],
  battlefield: [[0, "#3f8fd2"], [0.5, "#7cc0ee"], [1, "#cfeaff"]],
  smallbattle: [[0, "#3f8fd2"], [0.5, "#7cc0ee"], [1, "#cfeaff"]],
  final: [[0, "#050308"], [0.55, "#160a2e"], [1, "#2a1048"]],
  village: [[0, "#2f3f7d"], [0.5, "#b65f83"], [0.78, "#ff9e5e"], [1, "#ffdca8"]],
  stadium: [[0, "#0a0f26"], [0.55, "#16224d"], [1, "#0a0f26"]],
  steps: [[0, "#2f7fc4"], [0.55, "#7cc4ee"], [1, "#e8f6ff"]],
};
const STAGE_SKY_DEFAULT: Array<readonly [number, string]> = [[0, "#0d2a4a"], [0.5, "#1c5b86"], [1, "#0b1b2e"]];

/** ステージの空グラデーション stops。未登録の id はデフォルト。 */
export function stageSkyStops(stageId: string): Array<readonly [number, string]> {
  return STAGE_SKY_STOPS[stageId] ?? STAGE_SKY_DEFAULT;
}

// ---- ステージごとのフォグ色・密度 (196Z3 §6-4 / P1) ----
// フォグ色は空の水平線の色に合わせる (遠景が霞んで見える)。density は
// フォグの掛かり具合 (0〜1)。値は目安で、実機での見た目で調整すること。
export const STAGE_FOG: Record<string, { fog: [number, number, number]; density: number }> = {
  battlefield: { fog: [0.81, 0.92, 1.0], density: 0.5 },
  smallbattle: { fog: [0.81, 0.92, 1.0], density: 0.5 },
  final: { fog: [0.16, 0.06, 0.28], density: 0.6 },
  harbor: { fog: [0.55, 0.35, 0.45], density: 0.55 },
  skyline: { fog: [0.07, 0.23, 0.37], density: 0.55 },
  forge: { fog: [0.45, 0.16, 0.06], density: 0.6 },
  village: { fog: [0.85, 0.65, 0.45], density: 0.5 },
  stadium: { fog: [0.09, 0.13, 0.3], density: 0.55 },
  steps: { fog: [0.85, 0.94, 1.0], density: 0.5 },
};
const STAGE_FOG_DEFAULT = { fog: [0.1, 0.35, 0.55] as [number, number, number], density: 0.55 };

/** ステージのフォグ設定。未登録の id はデフォルト。 */
export function stageFog(stageId: string): { fog: [number, number, number]; density: number } {
  return STAGE_FOG[stageId] ?? STAGE_FOG_DEFAULT;
}

// ---- 背景の 3 枚板化 (196Z3 §6-2 / P0) ----
// 遠・中・近の 3 層。z は射影で視差が出るよう分ける。板はカメラ中心に置く。
// 層ごとのカメラ倍率は、scale 1.0 で画面上の動きが 2D の視差係数
// (遠 0.15 / 中 0.35 / 近 0.6) と一致するよう較正した値。
// (板のストレッチ 3400/1280 × パース K=0.614 から逆算。目安であり、
//  実機での見た目で調整すること)。
export const BG_LAYER_Z = [-900, -620, -380] as const;
/** 背景キャンバス (1280x720) の帯域 [上端, 下端] (割合)。4% ずつ重ねて継ぎ目を隠す。 */
export const BG_LAYER_BANDS: Array<readonly [number, number]> = [
  [0, 0.47],
  [0.43, 0.74],
  [0.7, 1.0],
];
/** 層ごとのカメラ倍率 [遠, 中, 近]。 */
export const BG_LAYER_CAM_K = [0.12, 0.35, 1.0] as const;
/** 層ごとの描き直し間隔 (秒)。雲の流れがカクつかないよう遠層も 0.25s に留める。 */
export const BG_LAYER_INTERVAL_S = [0.25, 0.25, 0.1] as const;
/** 層ごとの描き直し条件 (カメラ移動 px。層の倍率を掛けた後の値で判定)。 */
export const BG_LAYER_CAM_PX = 16;

/** 3D 板のパース補正係数 (196Z3 §1.4 / P0)。板は z=+65 でカメラに近いため
 *  2D より dist/(dist-65) 倍大きく見える。板の高さ・幅に掛けて 2D と同じ
 *  見かけサイズにする。dist はカメラのドリー距離 (989/scale)。
 *  画面中心での近似。中心から外れたファイターには厳密版
 *  fighterBoardScaleExact を使う (差は scale 1.0 で約 1.3%、2.3 で約 7%)。 */
export function fighterBoardScale(dist: number): number {
  if (!(dist > 66)) return 1;
  return (dist - 65) / dist;
}

/** 視線方向の深度 (render() のカメラと同一)。cy はステージ座標 y (下向き)。
 *  カメラは約 2.9° 見下ろしているため、視線軸より下の点は遠く、上の点は近い。
 *  d = (50*(cy-camY+90) + dist*(dist-z))/L、L=hypot(50,dist)。 */
export function boardDepth(dist: number, camY: number, cy: number, z: number): number {
  const L = Math.hypot(50, dist) || 1;
  return (50 * (cy - camY + 90) + dist * (dist - z)) / L;
}

/** 板の見かけサイズを 2D と一致させる厳密な補正 (196Z3 §1.4)。
 *  画面高さは f_y*H/d*360 (d は視線方向の深度)。2D の高さは f.h*scale、
 *  dist=989/scale かつ f_y*360=989.1 のため、H=f.h*d/dist が 2D と一致する。
 *  板は足元アンカーのため中心 cy=f.y+f.h-boardH/2 が boardH に依存するが、
 *  2 回の反復で十分収束する (依存は 25*boardH/dist^2 ≈ 0.2% 程度)。 */
export function fighterBoardScaleExact(dist: number, camY: number, fy: number, fh: number, poseK: number): number {
  let k = fighterBoardScale(dist);
  for (let i = 0; i < 2; i++) {
    const boardH = fh * poseK * k;
    const cy = fy + fh - boardH / 2;
    k = boardDepth(dist, camY, cy, Z_FIGHTER) / dist;
  }
  return k;
}

/**
 * 画面Y一致: 基準板 (z=zRef) 上のワールドYを、深度 zBand の板上で
 * 同じ画面位置 (同じ NDC y) に見せるワールドYに変換する。
 * カメラの見下ろし (eye から target へ y が -50 下がる) を含めた厳密式。
 * eyeY はカメラの y、dist はドリー距離。
 */
export function matchScreenY(yRef: number, zRef: number, zBand: number, eyeY: number, dist: number): number {
  const L = Math.hypot(50, dist) || 1;
  const a = dist / L;
  const b = 50 / L;
  const P = yRef - eyeY;
  const Q = dist - zRef;
  const k = (a * P + b * Q) / (a * Q - b * P);
  const Q2 = dist - zBand;
  const P2 = (Q2 * (k * a - b)) / (a + k * b);
  return eyeY + P2;
}

// ---- 4x4 行列 (列優先、WebGL 標準) ----
type Mat4 = Float32Array;

/** 3D の行列 (プローブ用に export。render() のカメラ計算と同一)。 */
export function mat4Identity(): Mat4 {
  const m = new Float32Array(16);
  m[0] = 1; m[5] = 1; m[10] = 1; m[15] = 1;
  return m;
}

export function mat4Multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
      out[c * 4 + r] = s;
    }
  }
  return out;
}

/** mat4Multiply の確保なし版 (out に書き込む。PERF: render() は毎フレーム
 *  20回ほど呼ぶため、毎回の new Float32Array(16) をやめる)。
 *  out と a/b の別名は不可 (読みながら書くため)。 */
export function mat4MultiplyInto(out: Mat4, a: Mat4, b: Mat4): Mat4 {
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
      out[c * 4 + r] = s;
    }
  }
  return out;
}

/** 単位行列 (使い回し。変更しないこと)。 */
const MAT4_IDENT: Mat4 = (() => {
  const m = new Float32Array(16);
  m[0] = 1; m[5] = 1; m[10] = 1; m[15] = 1;
  return m;
})();

export function mat4Perspective(fovYRad: number, aspect: number, near: number, far: number): Mat4 {
  const f = 1 / Math.tan(fovYRad / 2);
  const m = new Float32Array(16);
  m[0] = f / aspect;
  m[5] = f;
  m[10] = (far + near) / (near - far);
  m[11] = -1;
  m[14] = (2 * far * near) / (near - far);
  return m;
}

export function mat4LookAt(
  eye: [number, number, number],
  target: [number, number, number],
  up: [number, number, number],
): Mat4 {
  const z = norm3([eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]]);
  const x = norm3(cross3(up, z));
  const y = cross3(z, x);
  const m = new Float32Array(16);
  m[0] = x[0]; m[4] = x[1]; m[8] = x[2]; m[12] = -dot3(x, eye);
  m[1] = y[0]; m[5] = y[1]; m[9] = y[2]; m[13] = -dot3(y, eye);
  m[2] = z[0]; m[6] = z[1]; m[10] = z[2]; m[14] = -dot3(z, eye);
  m[15] = 1;
  return m;
}

function norm3(v: [number, number, number]): [number, number, number] {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}
function cross3(a: [number, number, number], b: [number, number, number]): [number, number, number] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function dot3(a: [number, number, number], b: [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

const STAGE_W = 1280;
const STAGE_H = 720;
/** ファイターの板の z (足場の箱より手前)。three-spike の落とし穴1。 */
const Z_FIGHTER = 65;
/** 背景の板の z (3層。BG_LAYER_Z と同じ値。旧 Z_BG = 中層 -620)。 */
const Z_BG_FAR = -900;
const Z_BG_MID = -620;
const Z_BG_NEAR = -380;
/** 空の板の z (一番奥。継ぎ目の隙間・画面端の保険)。 */
const Z_SKY = -1400;
/** カメラ FOV (three-spike と同じ 40°)。 */
const FOV_DEG = 40;

const VERT_SRC = `
attribute vec3 aPos;
attribute vec2 aUv;
attribute vec4 aColor;
uniform mat4 uMvp;
uniform float uCamDist;
uniform float uFogNear;
uniform float uFogFar;
varying vec2 vUv;
varying vec4 vColor;
varying float vFog;
void main() {
  vec4 pos = uMvp * vec4(aPos, 1.0);
  gl_Position = pos;
  vUv = aUv;
  vColor = aColor;
  // 距離フォグ: カメラ (z=uCamDist) からの距離で 0..1。
  // 板の z が遠いほど霧が濃くなる (ファイター z=+65 はほぼ 0)。
  float d = uCamDist - aPos.z;
  vFog = clamp((d - uFogNear) / (uFogFar - uFogNear), 0.0, 1.0);
}
`;
const FRAG_SRC = `
precision mediump float;
varying vec2 vUv;
varying vec4 vColor;
varying float vFog;
uniform sampler2D uTex;
uniform float uUseTex;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uAmbient;
void main() {
  vec4 tex = texture2D(uTex, vUv);
  vec4 base;
  if (uUseTex > 0.5) {
    if (tex.a < 0.05) discard;
    base = tex * vColor;
  } else {
    base = vColor;
  }
  // 簡易ライティング: 上を明るく・下を暗く (vUv.y=0 が上)。
  // 色味・CGラウンド: uAmbient はステージの明るさに連動（暗いステージほど少し上げる）。
  vec3 col = base.rgb * (0.94 + 0.12 * (1.0 - vUv.y)) * uAmbient;
  // 距離フォグ: 遠いものほどフォグ色に寄せる。
  col = mix(col, uFogColor, vFog * uFogDensity);
  gl_FragColor = vec4(col, base.a);
}
`;

/** 1枚の四角 (2三角形)。位置・UV・色を1頂点ずつ持つ。 */
type Quad = {
  pos: number[]; // 4頂点 x 3
  uv: number[]; // 4頂点 x 2
  color: number[]; // 4頂点 x 4
};

function quad(
  cx: number, cy: number, cz: number,
  hw: number, hh: number,
  color: [number, number, number, number],
  flipU = false,
  right: [number, number, number] = [1, 0, 0],
  up: [number, number, number] = [0, 1, 0],
): Quad {
  // 中心 + right/up ベクトルで板を作る (ビルボードはカメラの right/up を渡す)。
  const c = (sx: number, sy: number): [number, number, number] => [
    cx + right[0] * hw * sx + up[0] * hh * sy,
    cy + right[1] * hw * sx + up[1] * hh * sy,
    cz + right[2] * hw * sx + up[2] * hh * sy,
  ];
  const p0 = c(-1, -1), p1 = c(1, -1), p2 = c(1, 1), p3 = c(-1, 1);
  const u0 = flipU ? 1 : 0, u1 = flipU ? 0 : 1;
  return {
    pos: [...p0, ...p1, ...p2, ...p3],
    uv: [u0, 1, u1, 1, u1, 0, u0, 0],
    color: [...color, ...color, ...color, ...color],
  };
}

export class FighterRenderer3D {
  private canvas: HTMLCanvasElement;
  private gl: WebGLRenderingContext | null = null;
  private prog: WebGLProgram | null = null;
  private loc: {
    aPos: number; aUv: number; aColor: number;
    uMvp: WebGLUniformLocation | null; uTex: WebGLUniformLocation | null; uUseTex: WebGLUniformLocation | null;
    uCamDist: WebGLUniformLocation | null; uFogNear: WebGLUniformLocation | null; uFogFar: WebGLUniformLocation | null;
    uFogColor: WebGLUniformLocation | null; uFogDensity: WebGLUniformLocation | null;
    uAmbient: WebGLUniformLocation | null;
  } | null = null;
  private posBuf: WebGLBuffer | null = null;
  private uvBuf: WebGLBuffer | null = null;
  private colorBuf: WebGLBuffer | null = null;
  private idxBuf: WebGLBuffer | null = null;
  /** drawQuad 用の使い回しバッファ (PERF: 毎クアッドの new Float32Array をやめる)。 */
  private posScratch = new Float32Array(12);
  private uvScratch = new Float32Array(8);
  private colorScratch = new Float32Array(16);
  /** render() 用の MVP 使い回しバッファ (PERF: 毎クアッドの mat4Multiply 確保をやめる)。 */
  private mvpScratch = new Float32Array(16);
  private whiteTex: WebGLTexture | null = null;
  /** 背景テクスチャ (3層。旧 bgTex = 中層)。 */
  private bgTex: WebGLTexture | null = null;
  private bgTexFar: WebGLTexture | null = null;
  private bgTexNear: WebGLTexture | null = null;
  private bgAspect = 16 / 9;
  /** 背景描き直し用のオフスクリーンキャンバス (層ごとの帯域分。使い回す)。 */
  private bgCanvas: HTMLCanvasElement | null = null;
  private bgCanvasFar: HTMLCanvasElement | null = null;
  private bgCanvasNear: HTMLCanvasElement | null = null;
  /** 最後に背景を描いたステージ・時刻・カメラ (層ごと)。 */
  private bgStage: string | null = null;
  private bgTime = -1;
  private bgCamX: number | null = null;
  private bgCamY: number | null = null;
  private bgMidTime = -1;
  private bgMidCamX: number | null = null;
  private bgMidCamY: number | null = null;
  private bgFarTime = -1;
  private bgFarCamX: number | null = null;
  private bgFarCamY: number | null = null;
  /** 空グラデーションのテクスチャ (ステージ切替時に作り直す)。 */
  private skyTex: WebGLTexture | null = null;
  private skyStage: string | null = null;
  /** 現在のステージのフォグ色・密度 (updateBackground で設定)。 */
  private fogColor: [number, number, number] = [0.1, 0.35, 0.55];
  private fogDensity = 0.55;
  // 色味・CGラウンド: ステージの明るさに連動する環境光（暗いステージほど少し上げる）。
  private ambient = 1;
  private shadowTex: WebGLTexture | null = null;
  private imgTex = new Map<HTMLImageElement, Map<string, WebGLTexture>>();
  private imgTexCount = 0;
  private filterCanvas: HTMLCanvasElement | null = null;
  private platforms: Platform3DInput[] = [];
  private dpr = 1;
  private _failed = false;
  private _ready = false;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
  }

  get ready(): boolean {
    return this._ready && !this._failed;
  }

  get failed(): boolean {
    return this._failed;
  }

  /** WebGL 初期化。失敗したら false (呼び出し側は 2D にフォールバック)。 */
  init(): boolean {
    try {
      const gl = (this.canvas.getContext("webgl", { alpha: false, antialias: true, preserveDrawingBuffer: false }) ||
        this.canvas.getContext("experimental-webgl", { alpha: false, antialias: true })) as WebGLRenderingContext | null;
      if (!gl) return false;
      this.gl = gl;
      this.dpr = Math.min(2, typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1);
      const vs = this.compile(gl.VERTEX_SHADER, VERT_SRC);
      const fs = this.compile(gl.FRAGMENT_SHADER, FRAG_SRC);
      if (!vs || !fs) return false;
      const prog = gl.createProgram();
      if (!prog) return false;
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return false;
      this.prog = prog;
      this.loc = {
        aPos: gl.getAttribLocation(prog, "aPos"),
        aUv: gl.getAttribLocation(prog, "aUv"),
        aColor: gl.getAttribLocation(prog, "aColor"),
        uMvp: gl.getUniformLocation(prog, "uMvp"),
        uTex: gl.getUniformLocation(prog, "uTex"),
        uUseTex: gl.getUniformLocation(prog, "uUseTex"),
        uCamDist: gl.getUniformLocation(prog, "uCamDist"),
        uFogNear: gl.getUniformLocation(prog, "uFogNear"),
        uFogFar: gl.getUniformLocation(prog, "uFogFar"),
        uFogColor: gl.getUniformLocation(prog, "uFogColor"),
        uFogDensity: gl.getUniformLocation(prog, "uFogDensity"),
        uAmbient: gl.getUniformLocation(prog, "uAmbient"),
      };
      this.posBuf = gl.createBuffer();
      this.uvBuf = gl.createBuffer();
      this.colorBuf = gl.createBuffer();
      this.idxBuf = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.idxBuf);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 0, 2, 3]), gl.STATIC_DRAW);
      // 頂点バッファの GPU 領域は初回に確保し、以後は bufferSubData で書き換える
      // (PERF: 毎クアッドの bufferData は GPU 再確保＋GC の原因だった)。
      gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuf);
      gl.bufferData(gl.ARRAY_BUFFER, 12 * 4, gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.uvBuf);
      gl.bufferData(gl.ARRAY_BUFFER, 8 * 4, gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.colorBuf);
      gl.bufferData(gl.ARRAY_BUFFER, 16 * 4, gl.DYNAMIC_DRAW);
      gl.enable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      // 1x1 白テクスチャ (色だけの四角用)。
      const white = gl.createTexture();
      if (!white) return false;
      gl.bindTexture(gl.TEXTURE_2D, white);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      this.whiteTex = white;
      // 影テクスチャ (放射グラデーションの楕円)。1回だけ作る。
      this.shadowTex = this.makeShadowTexture();
      if (!this.shadowTex) return false;
      this._ready = true;
      return true;
    } catch {
      this._failed = true;
      return false;
    }
  }

  private compile(type: number, src: string): WebGLShader | null {
    const gl = this.gl;
    if (!gl) return null;
    const sh = gl.createShader(type);
    if (!sh) return null;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  private makeShadowTexture(): WebGLTexture | null {
    const gl = this.gl;
    if (!gl) return null;
    const c = document.createElement("canvas");
    c.width = 128; c.height = 128;
    const g = c.getContext("2d");
    if (!g) return null;
    const grad = g.createRadialGradient(64, 64, 4, 64, 64, 62);
    grad.addColorStop(0, "rgba(0,0,0,0.55)");
    grad.addColorStop(0.7, "rgba(0,0,0,0.28)");
    grad.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
    const tex = gl.createTexture();
    if (!tex) return null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  /**
   * 背景を差し替える (drawStageBackdrop を描いたオフスクリーンキャンバスを渡す。
   * ステージ切替時に呼ぶ。互換用: ソースを3層の帯域に切り分けてテクスチャ化する。
   * 通常は updateBackground 経由で層ごとに描き直す)。
   */
  setBackground(source: HTMLCanvasElement | HTMLImageElement): void {
    const gl = this.gl;
    if (!gl) return;
    const w = (source as HTMLCanvasElement).width || (source as HTMLImageElement).naturalWidth || STAGE_W;
    const h = (source as HTMLCanvasElement).height || (source as HTMLImageElement).naturalHeight || STAGE_H;
    this.bgAspect = w / Math.max(1, h);
    for (let li = 0; li < 3; li++) {
      const band = BG_LAYER_BANDS[li]!;
      const y0 = Math.round(band[0] * h);
      const bh = Math.max(1, Math.round((band[1] - band[0]) * h));
      let canvas = li === 0 ? this.bgCanvasFar : li === 1 ? this.bgCanvas : this.bgCanvasNear;
      if (!canvas) {
        canvas = document.createElement("canvas");
        if (li === 0) this.bgCanvasFar = canvas; else if (li === 1) this.bgCanvas = canvas; else this.bgCanvasNear = canvas;
      }
      canvas.width = w;
      canvas.height = bh;
      const ctx = canvas.getContext("2d");
      if (!ctx) continue;
      ctx.clearRect(0, 0, w, bh);
      ctx.drawImage(source, 0, y0, w, bh, 0, 0, w, bh);
      this.uploadLayerTexture(li as 0 | 1 | 2, canvas);
    }
    this.bgStage = null;
    this.bgTime = -1;
    this.bgMidTime = -1;
    this.bgFarTime = -1;
  }

  /** ステージの空グラデーションを 2D コンテキストに塗る (drawStage と同じ色・順序)。
   *  y0 は帯域の上端 (描画座標系)。グラデーションは絵全体 (0..720) の位置で作る。 */
  private paintSky(ctx: CanvasRenderingContext2D, stageId: string, y0: number): void {
    const grad = ctx.createLinearGradient(0, -y0, 0, STAGE_H - y0);
    for (const [pos, color] of stageSkyStops(stageId)) grad.addColorStop(pos, color);
    ctx.fillStyle = grad;
    ctx.fillRect(-500, -400, STAGE_W + 1000, STAGE_H + 800);
  }

  /** 空グラデーションのテクスチャ (継ぎ目の隙間・画面端の保険の空の板用)。
   *  ステージが変わったときだけ作り直す。 */
  private ensureSkyTexture(stageId: string): void {
    const gl = this.gl;
    if (!gl) return;
    if (this.skyTex && this.skyStage === stageId) return;
    const c = document.createElement("canvas");
    c.width = 4;
    c.height = 256;
    const g = c.getContext("2d");
    if (!g) return;
    const grad = g.createLinearGradient(0, 0, 0, 256);
    for (const [pos, color] of stageSkyStops(stageId)) grad.addColorStop(pos, color);
    g.fillStyle = grad;
    g.fillRect(0, 0, 4, 256);
    const tex = gl.createTexture();
    if (!tex) return;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (this.skyTex) gl.deleteTexture(this.skyTex);
    this.skyTex = tex;
    this.skyStage = stageId;
  }

  /** 層の帯域キャンバスをテクスチャに上げる。 */
  private uploadLayerTexture(li: 0 | 1 | 2, canvas: HTMLCanvasElement): void {
    const gl = this.gl;
    if (!gl) return;
    // DRAWP-3: テクスチャを使い回す。旧は背景の描き直し (対戦中の約半分の
    // フレーム) のたびに deleteTexture + createTexture していた。texImage2D
    // で中身だけ差し替えれば見た目は同一。dispose() は 3 フィールドを null
    // に戻すため、再利用は安全。
    let tex = li === 0 ? this.bgTexFar : li === 1 ? this.bgTex : this.bgTexNear;
    if (!tex) {
      tex = gl.createTexture();
      if (!tex) return;
      if (li === 0) this.bgTexFar = tex; else if (li === 1) this.bgTex = tex; else this.bgTexNear = tex;
    }
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  /** 1 層分の背景を描く。帯域の上端がキャンバス y=0 になるよう平行移動し、
   *  空グラデーション → drawStageBackdrop の順で描く (2D の drawStage と同じ順序)。
   *  camX/camY は層の倍率を掛けた後の値。 */
  private drawLayer(
    li: 0 | 1 | 2,
    stageId: string,
    time: number,
    camX: number,
    camY: number,
    draw: (ctx: CanvasRenderingContext2D, stageId: string, t: number, camX: number, camY: number) => void,
  ): void {
    const gl = this.gl;
    if (!gl) return;
    const band = BG_LAYER_BANDS[li]!;
    const y0 = Math.round(band[0] * STAGE_H);
    const bh = Math.max(1, Math.round((band[1] - band[0]) * STAGE_H));
    let canvas = li === 0 ? this.bgCanvasFar : li === 1 ? this.bgCanvas : this.bgCanvasNear;
    if (!canvas) {
      canvas = document.createElement("canvas");
      canvas.width = STAGE_W;
      canvas.height = bh;
      if (li === 0) this.bgCanvasFar = canvas; else if (li === 1) this.bgCanvas = canvas; else this.bgCanvasNear = canvas;
    } else if (canvas.height !== bh) {
      canvas.height = bh;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    try {
      ctx.save();
      ctx.clearRect(0, 0, STAGE_W, bh);
      ctx.translate(0, -y0);
      this.paintSky(ctx, stageId, y0);
      draw(ctx, stageId, time, camX, camY);
      ctx.restore();
      this.uploadLayerTexture(li, canvas);
    } catch {
      // 背景だけ前のコマのまま。試合の描画は続ける。
    }
  }

  /**
   * 背景テクスチャを必要なら描き直す (3層化。V-3D1 の発展形)。
   * 2D と同じ draw コールバックに現在時刻と現在カメラを渡すため、雲・鳥・星・
   * オーロラのアニメと視差が 3D でも動く。層ごとに描き直し頻度を分ける:
   * 近層は従来通り 0.1s・16px、中層は 0.25s、遠層も 0.25s (雲の流れが
   * カクつかないよう)。層のカメラ倍率 (BG_LAYER_CAM_K) を掛けた後の
   * カメラ位置で判定する。転送量は帯域分だけになり、3層合計でも現行以下
   * (近 1.1MB×10Hz + 中 1.5MB×4Hz + 遠 1.7MB×4Hz ≒ 24MB/s < 37MB/s)。
   * 空グラデーションは各層のキャンバスに先に描くため、3D でも 2D と同じ空になる。
   * 描画に失敗したら旧テクスチャのままにする (背景だけ前のコマが残る)。
   */
  updateBackground(
    stageId: string,
    time: number,
    camX: number,
    camY: number,
    draw: (ctx: CanvasRenderingContext2D, stageId: string, t: number, camX: number, camY: number) => void,
  ): void {
    const gl = this.gl;
    if (!gl) return;
    // フォグ色・密度をステージに合わせる (render() で uniform に渡す)。
    const fg = stageFog(stageId);
    this.fogColor = fg.fog;
    this.fogDensity = fg.density;
    // 色味・CGラウンド: 環境光もステージの明るさに合わせる（すま村は時間帯が
    // 分からないため既定の夕方値で計算する。2D側は時間帯別に計算している）。
    this.ambient = fighterStageLift(stageId);
    this.ensureSkyTexture(stageId);
    const states = [
      { t: this.bgFarTime, x: this.bgFarCamX, y: this.bgFarCamY },
      { t: this.bgMidTime, x: this.bgMidCamX, y: this.bgMidCamY },
      { t: this.bgTime, x: this.bgCamX, y: this.bgCamY },
    ];
    for (let li = 0; li < 3; li++) {
      const k = BG_LAYER_CAM_K[li]!;
      const lx = STAGE_W / 2 + (camX - STAGE_W / 2) * k;
      const ly = 340 + (camY - 340) * k;
      const st = states[li]!;
      const interval = BG_LAYER_INTERVAL_S[li]!;
      const stale =
        stageId !== this.bgStage ||
        st.t < 0 ||
        time < st.t ||
        time - st.t >= interval ||
        st.x == null ||
        st.y == null ||
        Math.abs(lx - st.x) >= BG_LAYER_CAM_PX ||
        Math.abs(ly - st.y) >= BG_LAYER_CAM_PX;
      if (!stale) continue;
      this.drawLayer(li as 0 | 1 | 2, stageId, time, lx, ly, draw);
      st.t = time;
      st.x = lx;
      st.y = ly;
    }
    this.bgFarTime = states[0]!.t;
    this.bgFarCamX = states[0]!.x;
    this.bgFarCamY = states[0]!.y;
    this.bgMidTime = states[1]!.t;
    this.bgMidCamX = states[1]!.x;
    this.bgMidCamY = states[1]!.y;
    this.bgTime = states[2]!.t;
    this.bgCamX = states[2]!.x;
    this.bgCamY = states[2]!.y;
    this.bgStage = stageId;
  }

  setPlatforms(platforms: Platform3DInput[]): void {
    this.platforms = platforms;
  }

  resize(cssW: number, cssH: number): void {
    const w = Math.max(1, Math.round(cssW * this.dpr));
    const h = Math.max(1, Math.round(cssH * this.dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  private textureFor(img: HTMLImageElement, filter?: string): WebGLTexture | null {
    const gl = this.gl;
    if (!gl) return null;
    // パレット色 (V-3D2): 3D は ctx.filter を持たないため、フィルタ付きは
    // オフスクリーン canvas に filter を掛けて描いてからアップロードする。
    // キャッシュは (画像, フィルタ) 単位。既定色は直接アップロード。
    const fkey = filter ?? "";
    let byFilter = this.imgTex.get(img);
    const hit = byFilter?.get(fkey);
    if (hit) return hit;
    // キャッシュ上限 (古いものから捨てる。フレームが変わるたびに増えるため)。
    // PERF: 128 枚まで保持する (64 だと待機サイクル等のループ絵がすぐ追放され、
    // 再表示のたびに texImage2D で再アップロードされていた)。
    if (this.imgTexCount >= 128) {
      const firstImg = this.imgTex.keys().next().value as HTMLImageElement | undefined;
      if (firstImg) {
        const m = this.imgTex.get(firstImg);
        const firstFilter = m?.keys().next().value as string | undefined;
        if (m && firstFilter != null) {
          const t = m.get(firstFilter);
          if (t) gl.deleteTexture(t);
          m.delete(firstFilter);
          this.imgTexCount--;
          if (m.size === 0) this.imgTex.delete(firstImg);
        }
      }
    }
    const tex = gl.createTexture();
    if (!tex) return null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    let source: HTMLImageElement | HTMLCanvasElement = img;
    if (filter) {
      if (!this.filterCanvas) this.filterCanvas = document.createElement("canvas");
      const c = this.filterCanvas;
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const cctx = c.getContext("2d");
      if (cctx) {
        cctx.clearRect(0, 0, c.width, c.height);
        cctx.filter = filter;
        cctx.drawImage(img, 0, 0);
        cctx.filter = "none";
        source = c;
      }
    }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (!byFilter) { byFilter = new Map<string, WebGLTexture>(); this.imgTex.set(img, byFilter); }
    byFilter.set(fkey, tex);
    this.imgTexCount++;
    return tex;
  }

  private drawQuad(q: Quad, mvp: Mat4, tex: WebGLTexture | null, useTex: boolean): void {
    const gl = this.gl;
    if (!gl || !this.prog || !this.loc || !this.posBuf || !this.uvBuf || !this.colorBuf) return;
    gl.useProgram(this.prog);
    gl.uniformMatrix4fv(this.loc.uMvp, false, mvp);
    gl.uniform1i(this.loc.uTex, 0);
    gl.uniform1f(this.loc.uUseTex, useTex ? 1 : 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, useTex && tex ? tex : this.whiteTex);
    // 使い回しバッファ＋bufferSubData (PERF: 毎クアッドの new Float32Array×3 と
    // bufferData の GPU 再確保をやめる。頂点数は固定 4 頂点のためサイズは一定)。
    this.posScratch.set(q.pos);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.posScratch);
    gl.enableVertexAttribArray(this.loc.aPos);
    gl.vertexAttribPointer(this.loc.aPos, 3, gl.FLOAT, false, 0, 0);
    this.uvScratch.set(q.uv);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.uvBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.uvScratch);
    gl.enableVertexAttribArray(this.loc.aUv);
    gl.vertexAttribPointer(this.loc.aUv, 2, gl.FLOAT, false, 0, 0);
    this.colorScratch.set(q.color);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.colorBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.colorScratch);
    gl.enableVertexAttribArray(this.loc.aColor);
    gl.vertexAttribPointer(this.loc.aColor, 4, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.idxBuf);
    gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
  }

  /**
   * 1フレーム描く。成功したら true、失敗したら false (呼び出し側は2Dへ)。
   * cam は2Dカメラ (中心+ズーム)。fighters は描画順 (奥→手前は y 順)。
   */
  render(cam: Camera3DInput, fighters: Fighter3DInput[], time: number): boolean {
    const gl = this.gl;
    if (!gl || !this._ready || this._failed) return false;
    try {
      const cw = this.canvas.width;
      const ch = this.canvas.height;
      if (cw < 2 || ch < 2) return false;
      gl.viewport(0, 0, cw, ch);
      gl.clearColor(0.05, 0.08, 0.16, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      const aspect = cw / Math.max(1, ch);
      // 2Dズーム → ドリー距離。FOV 40°で可視高さ 720/scale になる距離。
      // d = (720/scale) / (2*tan(20°)) = 989/scale。
      const dist = 989 / Math.max(0.2, cam.scale);
      // カメラは少し上から見下ろす (three-spike の +90/+40 と同じ傾き)。
      // こうしないと足場の上面が見えない。
      const eye: [number, number, number] = [cam.x - STAGE_W / 2, 360 - cam.y + 90, dist];
      const target: [number, number, number] = [cam.x - STAGE_W / 2, 360 - cam.y + 40, 0];
      const view = mat4LookAt(eye, target, [0, 1, 0]);
      const proj = mat4Perspective((FOV_DEG * Math.PI) / 180, aspect, 1, 6000);
      const vp = mat4Multiply(proj, view);
      // ビルボードの向き (カメラの right/up)。視線に垂直な板にする。
      const fwd = norm3([target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]]);
      const right = norm3(cross3(fwd, [0, 1, 0]));
      const up = cross3(right, fwd);
      // MVP は使い回しバッファに書き込む (PERF: 毎クアッドの mat4Multiply 確保をやめる。
      // drawQuad は uniformMatrix4fv で値をコピーするため、次クアッドでの上書きは安全)。
      const mvpOf = (m: Mat4): Mat4 => mat4MultiplyInto(this.mvpScratch, vp, m);
      const ident = MAT4_IDENT;

      // フォグ uniform (毎フレーム。dist はズームで変わる)。
      // フォグはカメラから 200 先で始まり 2200 先で最大。ファイター (z=+65)
      // はほぼ 0、近層は薄く、遠層・空は濃くなる。
      if (this.loc) {
        gl.useProgram(this.prog);
        gl.uniform1f(this.loc.uCamDist, dist);
        gl.uniform1f(this.loc.uFogNear, dist + 200);
        gl.uniform1f(this.loc.uFogFar, dist + 2200);
        gl.uniform3f(this.loc.uFogColor, this.fogColor[0], this.fogColor[1], this.fogColor[2]);
        gl.uniform1f(this.loc.uFogDensity, this.fogDensity);
        gl.uniform1f(this.loc.uAmbient, this.ambient);
      }
      const eyeY = 360 - cam.y + 90;
      // 空 (一番奥の大きな板。空グラデーション。継ぎ目の隙間・画面端の保険)。
      // フォグは掛けない (空そのもののため)。
      if (this.skyTex) {
        const skyW = 6000, skyH = skyW / Math.max(0.1, this.bgAspect);
        const skyQ = quad(cam.x - STAGE_W / 2, 360 - cam.y, Z_SKY, skyW / 2, skyH / 2, [1, 1, 1, 1]);
        if (this.loc) gl.uniform1f(this.loc.uFogDensity, 0);
        this.drawQuad(skyQ, mvpOf(ident), this.skyTex, true);
        if (this.loc) gl.uniform1f(this.loc.uFogDensity, this.fogDensity);
      }

      // 背景 (遠・中・近の3枚の板。帯域ごとに z を分け、射影で視差を出す。
      // 板はカメラ中心に置く。見える範囲より広くする。three-spike の落とし穴2)。
      // 各帯域の上下端は、基準板 (中層 z=-620) と同じ画面位置になるよう
      // matchScreenY で変換する (継ぎ目がずれない)。幅も深度比で調整する。
      const bgW = 3400, bgH = bgW / Math.max(0.1, this.bgAspect);
      const bgCy = 360 - cam.y;
      const bgTexs = [this.bgTexFar, this.bgTex, this.bgTexNear];
      const L = Math.hypot(50, dist) || 1;
      const aP = dist / L, bP = 50 / L;
      for (let li = 0; li < 3; li++) {
        const tex = bgTexs[li];
        if (!tex) continue;
        const zB = BG_LAYER_Z[li]!;
        const band = BG_LAYER_BANDS[li]!;
        const yTopRef = bgCy + bgH / 2 - band[0]! * bgH;
        const yBotRef = bgCy + bgH / 2 - band[1]! * bgH;
        const yTop = matchScreenY(yTopRef, Z_BG_MID, zB, eyeY, dist);
        const yBot = matchScreenY(yBotRef, Z_BG_MID, zB, eyeY, dist);
        const cyB = (yTop + yBot) / 2;
        const hhB = Math.max(1, (yTop - yBot) / 2);
        const refP = (yTopRef + yBotRef) / 2 - eyeY;
        const bandP = cyB - eyeY;
        const refDepth = aP * (dist - Z_BG_MID) - bP * refP;
        const bandDepth = aP * (dist - zB) - bP * bandP;
        const wB = bgW * (bandDepth / Math.max(1, refDepth));
        const q = quad(cam.x - STAGE_W / 2, cyB, zB, wB / 2, hhB, [1, 1, 1, 1]);
        this.drawQuad(q, mvpOf(ident), tex, true);
      }

      // 足場 (上面+前面の2面で箱に見せる)。
      for (const p of this.platforms) {
        const depth = p.oneWay ? 90 : 120;
        const cx3 = p.x + p.w / 2 - STAGE_W / 2;
        const topY3 = 360 - p.y;
        const frontZ = depth / 2;
        // 上面 (明るい)。
        const topColor: [number, number, number, number] = p.oneWay ? [0.85, 0.9, 0.93, 1] : [0.62, 0.72, 0.79, 1];
        const topQ: Quad = {
          pos: [
            cx3 - p.w / 2, topY3, -depth / 2,
            cx3 + p.w / 2, topY3, -depth / 2,
            cx3 + p.w / 2, topY3, frontZ,
            cx3 - p.w / 2, topY3, frontZ,
          ],
          uv: [0, 0, 1, 0, 1, 1, 0, 1],
          color: [...topColor, ...topColor, ...topColor, ...topColor],
        };
        this.drawQuad(topQ, mvpOf(ident), null, false);
        // 前面 (暗い)。
        const sideColor: [number, number, number, number] = p.oneWay ? [0.42, 0.55, 0.64, 1] : [0.33, 0.47, 0.6, 1];
        const frontQ = quad(cx3, topY3 - p.h / 2, frontZ, p.w / 2, p.h / 2, sideColor);
        this.drawQuad(frontQ, mvpOf(ident), null, false);
      }

      // 影 (ファイターの下の足場に楕円の影。高さで小さく・薄くなる)。
      // 影の板も z=62 でカメラに近いため、2D と同じ見かけサイズになるよう
      // 視線方向の深度で補正する (板と同じ考え方。地面の y で計算)。
      for (const f of fighters) {
        const groundY = this.groundBelow(f);
        if (groundY == null) continue;
        const feetY = f.y + f.h;
        const heightAbove = Math.max(0, feetY - groundY);
        if (heightAbove > 420) continue;
        const k = Math.max(0.25, 1 - heightAbove / 420);
        const shadowK = boardDepth(dist, cam.y, groundY, 62) / dist;
        const sw = f.w * 0.9 * (0.6 + 0.4 * k) * shadowK;
        const sh = sw * 0.32;
        const alpha = 0.55 * k;
        const shadowQ = quad(f.x + f.w / 2 - STAGE_W / 2, 360 - groundY, 62, sw / 2, sh / 2, [1, 1, 1, alpha]);
        this.drawQuad(shadowQ, mvpOf(ident), this.shadowTex, true);
      }

      // ファイター (ビルボード)。奥 (y が大きい=下) から手前へ。
      // 板の見かけサイズは 2D と一致するよう位置依存の厳密補正
      // fighterBoardScaleExact を掛ける (196Z3 §1.4)。
      // 描画高さは f.h × ポーズ係数 (196Z3 §1.3)。
      const sorted = [...fighters].sort((a, b) => a.y - b.y);
      for (const f of sorted) {
        if (!f.img || !f.img.complete || f.img.naturalWidth <= 0) return false;
        const tex = this.textureFor(f.img, f.filter);
        if (!tex) return false;
        const poseK = poseHeightFactor(f.pose, f.charId);
        const perspK = fighterBoardScaleExact(dist, cam.y, f.y, f.h, poseK);
        const boardH = f.h * poseK * perspK;
        const aspectImg = f.img.naturalWidth / Math.max(1, f.img.naturalHeight);
        const boardW = boardH * aspectImg;
        // 板の中心は2Dと同じ (f.x+f.w/2, 足元 f.y+f.h - boardH/2)。
        // 2D は足元アンカー (feetOffsetY で足を +33 に合わせる) のため、
        // ポーズ係数で板が低くなっても足が地面に残る。係数 1.0 では
        // 従来の中心 (f.y+f.h/2) と同一。
        const cx3 = f.x + f.w / 2 - STAGE_W / 2;
        const cy3 = 360 - (f.y + f.h - boardH / 2);
        const flipU = f.facing < 0;
        const sink = f.burySink ?? 0;
        if (sink > 0) {
          // 埋まり中 (2Dと同じく地面のラインで切り取り、頭と肩だけ見せる)。
          // 板の上端から地面 (f.y+f.h) までの高さだけ見せる。UVも上部だけ使う。
          // 板は足元アンカーのため上端は f.y+f.h-boardH。
          const boardTopY = f.y + f.h - boardH + sink;
          const groundY = f.y + f.h;
          const visH = Math.max(4, groundY - boardTopY);
          const visFrac = Math.min(1, visH / boardH);
          const visCy3 = 360 - (boardTopY + visH / 2);
          const q = quad(cx3, visCy3, Z_FIGHTER, boardW / 2, visH / 2, [1, 1, 1, 1], flipU, right, up);
          // UVの v は上が 0。見せるのは画像の上部 visFrac だけ。
          const u0 = flipU ? 1 : 0, u1 = flipU ? 0 : 1;
          q.uv = [u0, visFrac, u1, visFrac, u1, 0, u0, 0];
          this.drawQuad(q, mvpOf(ident), tex, true);
        } else {
          const q = quad(cx3, cy3, Z_FIGHTER, boardW / 2, boardH / 2, [1, 1, 1, 1], flipU, right, up);
          this.drawQuad(q, mvpOf(ident), tex, true);
        }
        // カズヤのレイジ: 赤いオーラ (板の後ろに赤いハローを重ねる)。
        if (f.rage) {
          const pulse = 0.5 + 0.5 * Math.sin(time * 8);
          const auraQ = quad(cx3, cy3, Z_FIGHTER - 2, boardW * 0.62, boardH * 0.62, [1, 0.15, 0.1, 0.18 + pulse * 0.1], false, right, up);
          this.drawQuad(auraQ, mvpOf(ident), this.shadowTex, true);
        }
      }
      return true;
    } catch {
      this._failed = true;
      return false;
    }
  }

  /** ファイターの真下にある一番高い足場の上面 y。なければ null。 */
  private groundBelow(f: Fighter3DInput): number | null {
    const feetY = f.y + f.h;
    const cx = f.x + f.w / 2;
    let best: number | null = null;
    for (const p of this.platforms) {
      if (cx < p.x - 10 || cx > p.x + p.w + 10) continue;
      if (p.y > feetY + 4) continue;
      if (best == null || p.y > best) best = p.y;
    }
    return best;
  }

  dispose(): void {
    const gl = this.gl;
    if (gl) {
      for (const m of this.imgTex.values()) for (const t of m.values()) gl.deleteTexture(t);
      this.imgTex.clear();
      this.imgTexCount = 0;
      if (this.bgTex) gl.deleteTexture(this.bgTex);
      if (this.bgTexFar) gl.deleteTexture(this.bgTexFar);
      if (this.bgTexNear) gl.deleteTexture(this.bgTexNear);
      this.bgTex = null;
      this.bgTexFar = null;
      this.bgTexNear = null;
      if (this.skyTex) gl.deleteTexture(this.skyTex);
      this.skyTex = null;
      this.skyStage = null;
      this.bgStage = null;
      this.bgTime = -1;
      this.bgMidTime = -1;
      this.bgFarTime = -1;
      this.bgCamX = null;
      this.bgCamY = null;
      this.bgMidCamX = null;
      this.bgMidCamY = null;
      this.bgFarCamX = null;
      this.bgFarCamY = null;
      if (this.shadowTex) gl.deleteTexture(this.shadowTex);
      if (this.whiteTex) gl.deleteTexture(this.whiteTex);
      if (this.prog) gl.deleteProgram(this.prog);
    }
    this.gl = null;
    this._ready = false;
  }
}

// ---- フィニッシュズーム / スペシャルズームの背景バースト ----
// 本家 (SmashWiki "Special Zoom" + 実機スクリーンショット FinishZoomDuckHunt.jpg):
// 撃墜が予測される瞬間、画面全体が着弾点を中心とした放射状のバーストに変わる。
// フィニッシュズームは赤背景 (中心は黄白の稲妻状の streak、縁は深い赤)、
// スペシャルズームは同じ構図の青背景。音は「ピン＋剣の斬撃」 (赤) /
// KOアッパーカット音 (青)。単なる色ベタ塗り (旧実装: #ff2222 alpha 0.15) ではない。
// weight は 0..1 (フィニッシュズームは fz.t/0.5、スペシャルズームは kz.t/kz.t0)。
// cx, cy は着弾点のスクリーン座標、screenW/H は画面サイズ (STAGE_W/STAGE_H)。
export type ZoomBurstKind = "red" | "blue";

const ZOOM_BURST_PALETTE: Record<ZoomBurstKind, {
  core: string; mid: string; hot: string; edge: string;
  streakGlow: string; streakCore: string;
}> = {
  red: {
    core: "#fff3b0", mid: "#ffb020", hot: "#e10600", edge: "#6e0000",
    streakGlow: "#ff3b1f", streakCore: "#fff7cc",
  },
  blue: {
    core: "#d6ecff", mid: "#66aaff", hot: "#1155cc", edge: "#001a4d",
    streakGlow: "#2f7bff", streakCore: "#cfe8ff",
  },
};

function zoomBurstFrac(n: number): number {
  const h = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return h - Math.floor(h);
}

export function drawZoomBurst(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  screenW: number,
  screenH: number,
  weight: number,
  kind: ZoomBurstKind,
): void {
  const w = Math.max(0, Math.min(1, weight));
  if (w <= 0) return;
  const p = ZOOM_BURST_PALETTE[kind];
  // 着弾点から最も遠い隅まで届く半径 (画面外まで)。
  const r = Math.hypot(Math.max(cx, screenW - cx), Math.max(cy, screenH - cy)) + 80;
  ctx.save();
  ctx.globalAlpha = w;
  // (1) 放射グラデーション: 明るい中心 → 橙/青 → 濃い縁 (画面全体が赤/青に染まる)。
  const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
  g.addColorStop(0, p.core);
  g.addColorStop(0.22, p.mid);
  g.addColorStop(0.55, p.hot);
  g.addColorStop(1, p.edge);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, screenW, screenH);
  // (2) 画面端の赤/青い光 (ビネット): 縁ほど強く光る。
  const v = ctx.createRadialGradient(cx, cy, r * 0.45, cx, cy, r);
  v.addColorStop(0, "rgba(0,0,0,0)");
  v.addColorStop(0.7, "rgba(0,0,0,0)");
  v.addColorStop(1, kind === "red" ? "rgba(255,32,16,0.55)" : "rgba(40,110,255,0.55)");
  ctx.fillStyle = v;
  ctx.fillRect(0, 0, screenW, screenH);
  // (3) 中心の白い閃光。
  const f = ctx.createRadialGradient(cx, cy, 0, cx, cy, r * 0.2);
  f.addColorStop(0, "rgba(255,255,255,0.55)");
  f.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = f;
  ctx.fillRect(cx - r * 0.2, cy - r * 0.2, r * 0.4, r * 0.4);
  // (4) 稲妻状の放射 streak 12 本 (決定論的ジッターで毎回同じ構図)。
  // 本家スクリーンショット: 中心から放射状に伸びる黄白の稲妻。
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  for (let pass = 0; pass < 2; pass++) {
    ctx.strokeStyle = pass === 0 ? p.streakGlow : p.streakCore;
    ctx.globalAlpha = w * (pass === 0 ? 0.4 : 0.9);
    ctx.lineWidth = pass === 0 ? 10 : 2.5;
    for (let i = 0; i < 12; i++) {
      const base = (i / 12) * Math.PI * 2 + (zoomBurstFrac(i * 3 + 1) - 0.5) * 0.4;
      const fr = [0.06, 0.34, 0.62, 1.0];
      ctx.beginPath();
      for (let s = 0; s < fr.length; s++) {
        const rr = r * fr[s];
        const jig = s === 0 || s === fr.length - 1 ? 0 : (zoomBurstFrac(i * 7 + s * 13) - 0.5) * 0.22;
        const a = base + jig;
        const x = cx + Math.cos(a) * rr;
        const y = cy + Math.sin(a) * rr;
        if (s === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  }
  ctx.restore();
}
