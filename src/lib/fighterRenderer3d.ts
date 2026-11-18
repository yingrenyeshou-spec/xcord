// fighterRenderer3d.ts — 2.5D ビルボードレンダラー (Three.js 不要の素 WebGL)。
//
// 本家スマブラSPは3Dで、キャラは立体モデル、影はシルエット型、足場は奥行きの
// ある箱。本モジュールはそれを素の WebGL で再現する。
//   - 背景: drawStageBackdrop を描いたオフスクリーンキャンバスを1枚の板に。
//   - 足場: 上面+前面の2面で箱に見せる (パースで奥行きが出る)。
//   - ファイター: 現在のフレーム絵 / レンダー画像を板 (ビルボード) に貼る。
//     板は毎フレームカメラを向く (本家と同じく常に正面を向く)。
//   - 影: 足場の上に落ちる楕円の影。高さで小さく・薄くなる (本家通り)。
//   - カメラ: 2Dカメラ (中心+ズーム) からドリー距離へ写像。FOV 40°。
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
  /** 埋まり中は地面に沈める量 (px)。2Dは f.h*0.72。0 なら通常。 */
  burySink?: number;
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

// ---- 4x4 行列 (列優先、WebGL 標準) ----
type Mat4 = Float32Array;

function mat4Identity(): Mat4 {
  const m = new Float32Array(16);
  m[0] = 1; m[5] = 1; m[10] = 1; m[15] = 1;
  return m;
}

function mat4Multiply(a: Mat4, b: Mat4): Mat4 {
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

function mat4Perspective(fovYRad: number, aspect: number, near: number, far: number): Mat4 {
  const f = 1 / Math.tan(fovYRad / 2);
  const m = new Float32Array(16);
  m[0] = f / aspect;
  m[5] = f;
  m[10] = (far + near) / (near - far);
  m[11] = -1;
  m[14] = (2 * far * near) / (near - far);
  return m;
}

function mat4LookAt(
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
/** 背景の板の z。 */
const Z_BG = -620;
/** カメラ FOV (three-spike と同じ 40°)。 */
const FOV_DEG = 40;

const VERT_SRC = `
attribute vec3 aPos;
attribute vec2 aUv;
attribute vec4 aColor;
uniform mat4 uMvp;
varying vec2 vUv;
varying vec4 vColor;
void main() {
  gl_Position = uMvp * vec4(aPos, 1.0);
  vUv = aUv;
  vColor = aColor;
}
`;
const FRAG_SRC = `
precision mediump float;
varying vec2 vUv;
varying vec4 vColor;
uniform sampler2D uTex;
uniform float uUseTex;
void main() {
  vec4 tex = texture2D(uTex, vUv);
  if (uUseTex > 0.5) {
    if (tex.a < 0.05) discard;
    gl_FragColor = tex * vColor;
  } else {
    gl_FragColor = vColor;
  }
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
  private loc: { aPos: number; aUv: number; aColor: number; uMvp: WebGLUniformLocation | null; uTex: WebGLUniformLocation | null; uUseTex: WebGLUniformLocation | null } | null = null;
  private posBuf: WebGLBuffer | null = null;
  private uvBuf: WebGLBuffer | null = null;
  private colorBuf: WebGLBuffer | null = null;
  private idxBuf: WebGLBuffer | null = null;
  private whiteTex: WebGLTexture | null = null;
  private bgTex: WebGLTexture | null = null;
  private bgAspect = 16 / 9;
  /** 背景描き直し用のオフスクリーンキャンバス (V-3D1。使い回す)。 */
  private bgCanvas: HTMLCanvasElement | null = null;
  /** 最後に背景を描いたステージ・時刻・カメラ (V-3D1)。 */
  private bgStage: string | null = null;
  private bgTime = -1;
  private bgCamX: number | null = null;
  private bgCamY: number | null = null;
  private shadowTex: WebGLTexture | null = null;
  private imgTex = new Map<HTMLImageElement, WebGLTexture>();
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
      };
      this.posBuf = gl.createBuffer();
      this.uvBuf = gl.createBuffer();
      this.colorBuf = gl.createBuffer();
      this.idxBuf = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.idxBuf);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 0, 2, 3]), gl.STATIC_DRAW);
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

  /** 背景を差し替える (drawStageBackdrop を描いたオフスクリーンキャンバスを渡す。ステージ切替時に呼ぶ)。 */
  setBackground(source: HTMLCanvasElement | HTMLImageElement): void {
    const gl = this.gl;
    if (!gl) return;
    if (this.bgTex) gl.deleteTexture(this.bgTex);
    const tex = gl.createTexture();
    if (!tex) return;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.bgTex = tex;
    const w = (source as HTMLCanvasElement).width || (source as HTMLImageElement).naturalWidth || STAGE_W;
    const h = (source as HTMLCanvasElement).height || (source as HTMLImageElement).naturalHeight || STAGE_H;
    this.bgAspect = w / Math.max(1, h);
  }

  /**
   * 背景テクスチャを必要なら描き直す (V-3D1。3D 背景のアニメ・視差)。
   * 従来はステージ切替時に t=0・カメラ固定で1回だけ描いていたため静止画だった。
   * 2D と同じ draw コールバックに現在時刻と現在カメラを渡すため、雲・鳥・星・
   * オーロラのアニメと3層の視差が 3D でも動く。描き直すのは次のいずれかのとき:
   * ステージ切替 / 前回から 0.1s 以上経過 / カメラが 16px 以上移動 /
   * 時刻が巻き戻った (試合リセット)。毎フレーム描き直すと 2D 描画+転送が
   * 重いため間引く (1x 解像度 1280x720。2x は転送量が4倍になるため使わない)。
   * 雲は 12px/s なので 0.1s で 1.2px 進み、滑らかに見える。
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
    const stale =
      stageId !== this.bgStage ||
      this.bgTime < 0 ||
      time < this.bgTime ||
      time - this.bgTime >= 0.1 ||
      this.bgCamX == null ||
      this.bgCamY == null ||
      Math.abs(camX - this.bgCamX) >= 16 ||
      Math.abs(camY - this.bgCamY) >= 16;
    if (!stale) return;
    try {
      let bg = this.bgCanvas;
      if (!bg) {
        bg = document.createElement("canvas");
        bg.width = STAGE_W;
        bg.height = STAGE_H;
        this.bgCanvas = bg;
      }
      const bctx = bg.getContext("2d");
      if (!bctx) return;
      bctx.clearRect(0, 0, STAGE_W, STAGE_H);
      draw(bctx, stageId, time, camX, camY);
      this.setBackground(bg);
      this.bgStage = stageId;
      this.bgTime = time;
      this.bgCamX = camX;
      this.bgCamY = camY;
    } catch {
      // 背景だけ前のコマのまま。試合の描画は続ける。
    }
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

  private textureFor(img: HTMLImageElement): WebGLTexture | null {
    const gl = this.gl;
    if (!gl) return null;
    const hit = this.imgTex.get(img);
    if (hit) return hit;
    // キャッシュ上限 (古いものから捨てる。フレームが変わるたびに増えるため)。
    if (this.imgTex.size >= 64) {
      const first = this.imgTex.keys().next().value as HTMLImageElement | undefined;
      if (first) {
        const t = this.imgTex.get(first);
        if (t) gl.deleteTexture(t);
        this.imgTex.delete(first);
      }
    }
    const tex = gl.createTexture();
    if (!tex) return null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.imgTex.set(img, tex);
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
    gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(q.pos), gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(this.loc.aPos);
    gl.vertexAttribPointer(this.loc.aPos, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.uvBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(q.uv), gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(this.loc.aUv);
    gl.vertexAttribPointer(this.loc.aUv, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.colorBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(q.color), gl.DYNAMIC_DRAW);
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
      const mvpOf = (m: Mat4): Mat4 => mat4Multiply(vp, m);
      const ident = mat4Identity();

      // 背景 (1枚の大きな板。見える範囲より広くする。three-spike の落とし穴2)。
      const bgW = 3400, bgH = bgW / Math.max(0.1, this.bgAspect);
      const bgQ = quad(cam.x - STAGE_W / 2, 360 - cam.y, Z_BG, bgW / 2, bgH / 2, [1, 1, 1, 1]);
      this.drawQuad(bgQ, mvpOf(ident), this.bgTex, !!this.bgTex);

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
      for (const f of fighters) {
        const groundY = this.groundBelow(f);
        if (groundY == null) continue;
        const feetY = f.y + f.h;
        const heightAbove = Math.max(0, feetY - groundY);
        if (heightAbove > 420) continue;
        const k = Math.max(0.25, 1 - heightAbove / 420);
        const sw = f.w * 0.9 * (0.6 + 0.4 * k);
        const sh = sw * 0.32;
        const alpha = 0.55 * k;
        const shadowQ = quad(f.x + f.w / 2 - STAGE_W / 2, 360 - groundY, 62, sw / 2, sh / 2, [1, 1, 1, alpha]);
        this.drawQuad(shadowQ, mvpOf(ident), this.shadowTex, true);
      }

      // ファイター (ビルボード)。奥 (y が大きい=下) から手前へ。
      const sorted = [...fighters].sort((a, b) => a.y - b.y);
      for (const f of sorted) {
        if (!f.img || !f.img.complete || f.img.naturalWidth <= 0) return false;
        const tex = this.textureFor(f.img);
        if (!tex) return false;
        const boardH = f.h;
        const aspectImg = f.img.naturalWidth / Math.max(1, f.img.naturalHeight);
        const boardW = boardH * aspectImg;
        // 板の中心は2Dと同じ (f.x+f.w/2, f.y+f.h/2)。
        const cx3 = f.x + f.w / 2 - STAGE_W / 2;
        const cy3 = 360 - (f.y + f.h / 2);
        const flipU = f.facing < 0;
        const sink = f.burySink ?? 0;
        if (sink > 0) {
          // 埋まり中 (2Dと同じく地面のラインで切り取り、頭と肩だけ見せる)。
          // 板の上端から地面 (f.y+f.h) までの高さだけ見せる。UVも上部だけ使う。
          const boardTopY = f.y + f.h / 2 - boardH / 2 + sink;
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
      for (const t of this.imgTex.values()) gl.deleteTexture(t);
      this.imgTex.clear();
      if (this.bgTex) gl.deleteTexture(this.bgTex);
      this.bgTex = null;
      this.bgStage = null;
      this.bgTime = -1;
      this.bgCamX = null;
      this.bgCamY = null;
      if (this.shadowTex) gl.deleteTexture(this.shadowTex);
      if (this.whiteTex) gl.deleteTexture(this.whiteTex);
      if (this.prog) gl.deleteProgram(this.prog);
    }
    this.gl = null;
    this._ready = false;
  }
}
