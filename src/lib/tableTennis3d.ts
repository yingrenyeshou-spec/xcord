// 卓球の 3D 描画（three.js）。フォートナイトと同じく three は動的 import のみ
// （トップレベル import 禁止）。WebGL が使えない環境では false を返し、
// 呼び出し側は従来の Canvas 2D 描画にフォールバックする。
//
// 座標系は「テーブル空間」（メートル・実寸）：
// - X：台の長手方向（-1.37〜+1.37、左＝プレイヤー側・右＝CPU側）
// - Z：台の幅方向（-0.7625〜+0.7625、手前＝+Z）
// - Y：高さ（床 0、台の天板 0.76）
// 実寸：台 2.74m × 1.525m × 高さ 0.76m、ネット高 0.1525m（ITTF 規格）。
// 物理・ルールは src/lib/tableTennis.ts / サーバー側のものを一切変えない。
// このファイルは座標変換と描画だけを持つ。
"use client";

import type { GameState } from "@/lib/tableTennis";
import { BALL_R, CPU_X, TABLE_LEFT, TABLE_RIGHT, TABLE_Y } from "@/lib/tableTennis";
import type { TableTennisSnapshot } from "@/lib/tableTennisNet";
import { serverToDisplay, type TableTennisSlot } from "@/lib/tableTennisOnlineView";

type ThreeModule = typeof import("three");
type TScene = InstanceType<ThreeModule["Scene"]>;
type TCamera = InstanceType<ThreeModule["PerspectiveCamera"]>;
type TRenderer = InstanceType<ThreeModule["WebGLRenderer"]>;
type TGroup = InstanceType<ThreeModule["Group"]>;
type TMesh = InstanceType<ThreeModule["Mesh"]>;
type TMaterial = InstanceType<ThreeModule["MeshStandardMaterial"]>;

/** 台の長さ (m)。 */
export const TT3D_TABLE_LEN_M = 2.74;
/** 台の幅 (m)。 */
export const TT3D_TABLE_W_M = 1.525;
/** 台の高さ (m)。 */
export const TT3D_TABLE_H_M = 0.76;
/** ネットの高さ (m)。 */
export const TT3D_NET_H_M = 0.1525;
/** ローカル画面の 1px = 何 m（台の 680px が 2.74m）。 */
export const TT3D_LOCAL_M_PER_PX = TT3D_TABLE_LEN_M / (TABLE_RIGHT - TABLE_LEFT);
/** ボールの見た目の半径 (m)。2D の BALL_R と同じ見た目になるよう px 換算。 */
export const TT3D_BALL_R_M = BALL_R * TT3D_LOCAL_M_PER_PX;
/** ローカル画面のラケットの Z 位置 (m)。台の手前縁（+0.7625）の外側に置き、
// 天板と干渉させない（カメラ側にいる選手の位置）。 */
export const TT3D_LOCAL_PADDLE_Z_M = 0.85;
/** オンライン：サーバーがボールの高さを送ってこないため、天板から
 * この高さだけ浮かせて描く（影が真下に落ちるので位置は一意に読める）。 */
export const TT3D_ONLINE_BALL_HOVER_M = 0.06;
/** オンライン：ラケットの高さ（天板 + 0.10m）。 */
export const TT3D_ONLINE_PADDLE_Y_M = TT3D_TABLE_H_M + 0.1;

/** ローカル画面カメラ（横からのサイドビュー＋少し上から）。 */
export const TT3D_LOCAL_CAMERA = {
  fov: 42,
  position: [0, 1.32, 3.15] as const,
  lookAt: [0, 0.72, 0] as const,
};
/** オンライン画面カメラ（自分のエンドの後ろ・上から台の長手方向を見る）。 */
export const TT3D_ONLINE_CAMERA = {
  fov: 55,
  position: [0, 2.7, 4.6] as const,
  lookAt: [0, 0.7, -0.3] as const,
};

/** ローカル画面 (x, y) → テーブル空間。ボールの Z は常に 0（センター線）。 */
export function localToWorld3d(x: number, y: number): { x: number; y: number; z: number } {
  return {
    x: (x - (TABLE_LEFT + TABLE_RIGHT) / 2) * TT3D_LOCAL_M_PER_PX,
    y: TT3D_TABLE_H_M + (TABLE_Y - y) * TT3D_LOCAL_M_PER_PX,
    z: 0,
  };
}

/** テーブル空間 → ローカル画面 (x, y)。localToWorld3d の逆変換。 */
export function worldToLocal3d(wx: number, wy: number): { x: number; y: number } {
  return {
    x: wx / TT3D_LOCAL_M_PER_PX + (TABLE_LEFT + TABLE_RIGHT) / 2,
    y: TABLE_Y - (wy - TT3D_TABLE_H_M) / TT3D_LOCAL_M_PER_PX,
  };
}

/** ローカル画面のラケット位置 → テーブル空間（Z は手前側に固定）。 */
export function localPaddleToWorld3d(x: number, y: number): { x: number; y: number; z: number } {
  const w = localToWorld3d(x, y);
  return { ...w, z: TT3D_LOCAL_PADDLE_Z_M };
}

/** オンライン表示座標 (dx, dy) [cm] → テーブル空間。
 * dx+ が右、dy+ が手前（自分の側＝カメラ側＝+Z）。 */
export function onlineDisplayToWorld3d(dx: number, dy: number): { x: number; y: number; z: number } {
  return {
    x: dx / 100,
    y: TT3D_TABLE_H_M + TT3D_ONLINE_BALL_HOVER_M,
    z: dy / 100,
  };
}

/** テーブル空間 → オンライン表示座標 (dx, dy) [cm]。onlineDisplayToWorld3d の逆変換。 */
export function onlineWorldToDisplay3d(wx: number, wz: number): { dx: number; dy: number } {
  return { dx: wx * 100, dy: wz * 100 };
}

function spinColor(spin: number): number {
  if (spin > 0.15) return 0xffe9a8; // トップスピン＝金色
  if (spin < -0.15) return 0xcfe8ff; // バックスピン＝水色
  return 0xffffff;
}

export class TableTennis3dRenderer {
  private three: ThreeModule | null = null;
  private renderer: TRenderer | null = null;
  private scene: TScene | null = null;
  private localCamera: TCamera | null = null;
  private onlineCamera: TCamera | null = null;
  private mount: HTMLElement | null = null;
  private lastW = 0;
  private lastH = 0;

  private ball: TMesh | null = null;
  private ballMat: TMaterial | null = null;
  private localPlayerRacket: TGroup | null = null;
  private localCpuRacket: TGroup | null = null;
  private onlineOwnRacket: TGroup | null = null;
  private onlineOppRacket: TGroup | null = null;
  private targetRing: TMesh | null = null;

  /** 描画できる状態か（load 成功済み）。 */
  isReady = false;

  /** three を動的 import し、シーンを構築する。WebGL が使えなければ false。 */
  async load(): Promise<boolean> {
    if (this.isReady) return true;
    try {
      const THREE = await import("three");
      const renderer = new THREE.WebGLRenderer({ antialias: true });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      const canvas = renderer.domElement;
      canvas.style.display = "block";
      canvas.style.width = "100%";
      canvas.style.height = "100%";
      this.three = THREE;
      this.renderer = renderer;
      this.buildScene(THREE);
      this.isReady = true;
      return true;
    } catch {
      this.dispose();
      return false;
    }
  }

  /** レンダラーの canvas を mount 配下に付ける。 */
  attach(mount: HTMLElement): void {
    if (!this.renderer || this.mount === mount) return;
    this.detach();
    this.mount = mount;
    mount.appendChild(this.renderer.domElement);
    this.lastW = 0;
    this.lastH = 0;
  }

  /** レンダラーの canvas を mount から外す。 */
  detach(): void {
    if (!this.renderer || !this.mount) return;
    if (this.renderer.domElement.parentElement === this.mount) {
      this.mount.removeChild(this.renderer.domElement);
    }
    this.mount = null;
  }

  dispose(): void {
    this.detach();
    if (this.scene && this.three) {
      this.scene.traverse((obj) => {
        const mesh = obj as TMesh;
        if (mesh.geometry) mesh.geometry.dispose();
        const mat = (mesh as { material?: { dispose?: () => void } | { dispose?: () => void }[] }).material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose?.());
        else mat?.dispose?.();
      });
    }
    this.renderer?.dispose();
    this.three = null;
    this.renderer = null;
    this.scene = null;
    this.localCamera = null;
    this.onlineCamera = null;
    this.ball = null;
    this.ballMat = null;
    this.localPlayerRacket = null;
    this.localCpuRacket = null;
    this.onlineOwnRacket = null;
    this.onlineOppRacket = null;
    this.targetRing = null;
    this.isReady = false;
  }

  private buildScene(THREE: ThreeModule): void {
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x12263f);

    // 体育館の床。
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(18, 18),
      new THREE.MeshStandardMaterial({ color: 0x1d3350, roughness: 0.95 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    scene.add(floor);

    // 照明：半球光＋影付きのメインライト。
    scene.add(new THREE.HemisphereLight(0xbfd9ff, 0x1a2027, 0.75));
    const sun = new THREE.DirectionalLight(0xffffff, 1.7);
    sun.position.set(2.5, 5, 2.5);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.camera.left = -3;
    sun.shadow.camera.right = 3;
    sun.shadow.camera.top = 3;
    sun.shadow.camera.bottom = -3;
    sun.shadow.camera.near = 0.5;
    sun.shadow.camera.far = 15;
    sun.shadow.bias = -0.0005;
    scene.add(sun);

    // 台：天板・白線・脚。
    const tableTop = new THREE.Mesh(
      new THREE.BoxGeometry(TT3D_TABLE_LEN_M, 0.04, TT3D_TABLE_W_M),
      new THREE.MeshStandardMaterial({ color: 0x2563eb, roughness: 0.55 }),
    );
    tableTop.position.y = TT3D_TABLE_H_M - 0.02;
    tableTop.castShadow = true;
    tableTop.receiveShadow = true;
    scene.add(tableTop);
    const lineMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.5 });
    const lineY = TT3D_TABLE_H_M + 0.001;
    const addLine = (w: number, d: number, x: number, z: number) => {
      const line = new THREE.Mesh(new THREE.BoxGeometry(w, 0.002, d), lineMat);
      line.position.set(x, lineY, z);
      line.receiveShadow = true;
      scene.add(line);
    };
    // エンドライン・サイドライン・センターライン（実寸の白線）。
    addLine(0.02, TT3D_TABLE_W_M, -TT3D_TABLE_LEN_M / 2 + 0.01, 0);
    addLine(0.02, TT3D_TABLE_W_M, TT3D_TABLE_LEN_M / 2 - 0.01, 0);
    addLine(TT3D_TABLE_LEN_M, 0.02, 0, -TT3D_TABLE_W_M / 2 + 0.01);
    addLine(TT3D_TABLE_LEN_M, 0.02, 0, TT3D_TABLE_W_M / 2 - 0.01);
    addLine(TT3D_TABLE_LEN_M, 0.003, 0, 0);
    const legMat = new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.8 });
    for (const lx of [-0.95, 0.95]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.06, TT3D_TABLE_H_M - 0.04, 1.1), legMat);
      leg.position.set(lx, (TT3D_TABLE_H_M - 0.04) / 2, 0);
      leg.castShadow = true;
      scene.add(leg);
    }
    const bar = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.05, 0.05), legMat);
    bar.position.set(0, 0.25, 0);
    scene.add(bar);

    // ネット：メッシュ柄のテクスチャ＋白い上部テープ＋ポスト。
    const netCanvas = document.createElement("canvas");
    netCanvas.width = 128;
    netCanvas.height = 16;
    const ng = netCanvas.getContext("2d");
    if (ng) {
      ng.fillStyle = "rgba(15,23,42,0.55)";
      ng.fillRect(0, 0, 128, 16);
      ng.strokeStyle = "rgba(255,255,255,0.55)";
      ng.lineWidth = 1;
      for (let x = 0; x <= 128; x += 8) {
        ng.beginPath();
        ng.moveTo(x, 0);
        ng.lineTo(x, 16);
        ng.stroke();
      }
      for (let y = 0; y <= 16; y += 4) {
        ng.beginPath();
        ng.moveTo(0, y);
        ng.lineTo(128, y);
        ng.stroke();
      }
    }
    const netTex = new THREE.CanvasTexture(netCanvas);
    netTex.colorSpace = THREE.SRGBColorSpace;
    const net = new THREE.Mesh(
      new THREE.PlaneGeometry(TT3D_TABLE_W_M, TT3D_NET_H_M),
      new THREE.MeshBasicMaterial({ map: netTex, transparent: true, side: THREE.DoubleSide }),
    );
    net.position.set(0, TT3D_TABLE_H_M + TT3D_NET_H_M / 2, 0);
    scene.add(net);
    const tape = new THREE.Mesh(
      new THREE.BoxGeometry(0.012, 0.015, TT3D_TABLE_W_M),
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.5 }),
    );
    tape.position.set(0, TT3D_TABLE_H_M + TT3D_NET_H_M, 0);
    scene.add(tape);
    const postMat = new THREE.MeshStandardMaterial({ color: 0x374151, roughness: 0.6 });
    for (const pz of [-TT3D_TABLE_W_M / 2, TT3D_TABLE_W_M / 2]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, TT3D_NET_H_M + 0.02, 12), postMat);
      post.position.set(0, TT3D_TABLE_H_M + TT3D_NET_H_M / 2, pz);
      scene.add(post);
    }

    // ボール：白い球（スピンで色が少し変わる）。
    this.ballMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.35 });
    this.ball = new THREE.Mesh(new THREE.SphereGeometry(TT3D_BALL_R_M, 24, 18), this.ballMat);
    this.ball.castShadow = true;
    scene.add(this.ball);

    // ラケット：ローカル用（立てた向き）とオンライン用（寝かせた向き）。
    this.localPlayerRacket = this.createRacket(THREE, 0xdc2626, "vertical");
    this.localCpuRacket = this.createRacket(THREE, 0x111827, "vertical");
    this.onlineOwnRacket = this.createRacket(THREE, 0xdc2626, "flat");
    this.onlineOppRacket = this.createRacket(THREE, 0x111827, "flat");
    scene.add(this.localPlayerRacket, this.localCpuRacket, this.onlineOwnRacket, this.onlineOppRacket);

    // オンライン用：自分のラケット目標マーカー（台の上の薄いリング）。
    this.targetRing = new THREE.Mesh(
      new THREE.RingGeometry(0.11, 0.13, 32),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.35, side: THREE.DoubleSide }),
    );
    this.targetRing.rotation.x = -Math.PI / 2;
    this.targetRing.visible = false;
    scene.add(this.targetRing);

    const aspect = 800 / 420;
    this.localCamera = new THREE.PerspectiveCamera(TT3D_LOCAL_CAMERA.fov, aspect, 0.1, 50);
    this.localCamera.position.set(...TT3D_LOCAL_CAMERA.position);
    this.localCamera.lookAt(...TT3D_LOCAL_CAMERA.lookAt);
    this.onlineCamera = new THREE.PerspectiveCamera(TT3D_ONLINE_CAMERA.fov, 420 / 560, 0.1, 50);
    this.onlineCamera.position.set(...TT3D_ONLINE_CAMERA.position);
    this.onlineCamera.lookAt(...TT3D_ONLINE_CAMERA.lookAt);

    this.scene = scene;
  }

  /** ラケットを作る。vertical＝面がネット向き（ローカル画面用）、
   * flat＝面が上向き（オンライン画面用）。 */
  private createRacket(THREE: ThreeModule, color: number, orientation: "vertical" | "flat"): TGroup {
    const g = new THREE.Group();
    const bladeMat = new THREE.MeshStandardMaterial({ color, roughness: 0.55 });
    const blade = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.085, 0.008, 32), bladeMat);
    blade.castShadow = true;
    const handleMat = new THREE.MeshStandardMaterial({ color: 0x92400e, roughness: 0.8 });
    if (orientation === "vertical") {
      blade.rotation.z = Math.PI / 2; // 面を ±X 向きに（ネット向き）。
      const handle = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.11, 0.03), handleMat);
      handle.position.set(0, -0.135, 0);
      handle.castShadow = true;
      g.add(blade, handle);
    } else {
      // 面を上向きにし、グリップを手前（+Z）に倒す。
      const handle = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.02, 0.11), handleMat);
      handle.position.set(0, -0.005, 0.135);
      handle.castShadow = true;
      g.add(blade, handle);
    }
    return g;
  }

  private resizeIfNeeded(camera: TCamera): boolean {
    if (!this.renderer || !this.mount) return false;
    const w = this.mount.clientWidth;
    const h = this.mount.clientHeight;
    if (w <= 0 || h <= 0) return false;
    if (w !== this.lastW || h !== this.lastH) {
      this.lastW = w;
      this.lastH = h;
      this.renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    }
    return true;
  }

  private setRacketVisible(local: boolean): void {
    if (this.localPlayerRacket) this.localPlayerRacket.visible = local;
    if (this.localCpuRacket) this.localCpuRacket.visible = local;
    if (this.onlineOwnRacket) this.onlineOwnRacket.visible = !local;
    if (this.onlineOppRacket) this.onlineOppRacket.visible = !local;
    if (this.targetRing) this.targetRing.visible = !local;
  }

  /** CPU 戦の 1 フレームを描く。g が null のときは待機シーン（台＋静止したボール）。 */
  renderLocal(g: GameState | null): void {
    if (!this.isReady || !this.renderer || !this.scene || !this.localCamera || !this.ball || !this.ballMat) return;
    if (!this.resizeIfNeeded(this.localCamera)) return;
    this.setRacketVisible(true);
    if (!g) {
      const idle = localToWorld3d(400, TABLE_Y);
      this.ball.position.set(idle.x, TT3D_TABLE_H_M + TT3D_BALL_R_M, idle.z);
      this.ballMat.color.setHex(0xffffff);
      this.placeLocalRacket(this.localPlayerRacket, 92, 220);
      this.placeLocalRacket(this.localCpuRacket, CPU_X, 220);
    } else {
      const b = localToWorld3d(g.ball.x, g.ball.y);
      this.ball.position.set(b.x, b.y, b.z);
      this.ballMat.color.setHex(spinColor(g.ball.spin));
      this.placeLocalRacket(this.localPlayerRacket, g.playerX, g.playerY);
      this.placeLocalRacket(this.localCpuRacket, CPU_X, g.cpuY);
    }
    this.renderer.render(this.scene, this.localCamera);
  }

  private placeLocalRacket(racket: TGroup | null, x: number, y: number): void {
    if (!racket) return;
    const w = localPaddleToWorld3d(x, y);
    racket.position.set(w.x, w.y, w.z);
    racket.rotation.set(0, 0, 0);
  }

  /** オンライン対戦の 1 フレームを描く。disp が null のときは待機シーン。 */
  renderOnline(
    disp: TableTennisSnapshot | null,
    slot: TableTennisSlot,
    target: { dx: number; dy: number },
  ): void {
    if (!this.isReady || !this.renderer || !this.scene || !this.onlineCamera || !this.ball || !this.ballMat) return;
    if (!this.resizeIfNeeded(this.onlineCamera)) return;
    this.setRacketVisible(false);
    if (!disp) {
      this.ball.position.set(0, TT3D_TABLE_H_M + TT3D_BALL_R_M, 0);
      this.ballMat.color.setHex(0xffffff);
      this.placeOnlineRacket(this.onlineOwnRacket, 0, 120, slot);
      this.placeOnlineRacket(this.onlineOppRacket, 0, -120, slot);
      if (this.targetRing) this.targetRing.visible = false;
    } else {
      const bd = serverToDisplay(disp.ball.x, disp.ball.y, slot);
      const bw = onlineDisplayToWorld3d(bd.dx, bd.dy);
      this.ball.position.set(bw.x, bw.y, bw.z);
      this.ballMat.color.setHex(spinColor(disp.ball.spin));
      for (let i = 0; i < 2; i++) {
        const p = disp.paddles[i];
        if (!p) continue;
        const pd = serverToDisplay(p.x, p.y, slot);
        this.placeOnlineRacket(i === slot ? this.onlineOwnRacket : this.onlineOppRacket, pd.dx, pd.dy, slot);
      }
      if (this.targetRing) {
        const tw = onlineDisplayToWorld3d(target.dx, target.dy);
        this.targetRing.position.set(tw.x, TT3D_TABLE_H_M + 0.002, tw.z);
        this.targetRing.visible = true;
      }
    }
    this.renderer.render(this.scene, this.onlineCamera);
  }

  private placeOnlineRacket(
    racket: TGroup | null,
    dx: number,
    dy: number,
    _slot: TableTennisSlot,
  ): void {
    if (!racket) return;
    const w = onlineDisplayToWorld3d(dx, dy);
    // ラケットは台の上に寝かせ、面を少しだけ相手側へ傾ける。
    racket.position.set(w.x, TT3D_ONLINE_PADDLE_Y_M, w.z);
    racket.rotation.set(dy >= 0 ? 0.25 : -0.25, 0, 0);
  }

  private pointerRay(
    clientX: number,
    clientY: number,
    rect: { left: number; top: number; width: number; height: number },
    camera: TCamera,
  ): InstanceType<ThreeModule["Raycaster"]> | null {
    if (!this.three) return null;
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;
    const ray = new this.three.Raycaster();
    ray.setFromCamera(new this.three.Vector2(ndcX, ndcY), camera);
    return ray;
  }

  /** ローカル画面：ポインター位置 → 論理座標 (x, y)。ラケットの動く面（Z 固定）との交点。 */
  localPointer(
    clientX: number,
    clientY: number,
    rect: { left: number; top: number; width: number; height: number },
  ): { x: number; y: number } | null {
    if (!this.three || !this.localCamera) return null;
    const ray = this.pointerRay(clientX, clientY, rect, this.localCamera);
    if (!ray) return null;
    const plane = new this.three.Plane(new this.three.Vector3(0, 0, 1), -TT3D_LOCAL_PADDLE_Z_M);
    const hit = ray.ray.intersectPlane(plane, new this.three.Vector3());
    if (!hit) return null;
    return worldToLocal3d(hit.x, hit.y);
  }

  /** オンライン画面：ポインター位置 → 表示座標 (dx, dy) [cm]。ラケットの動く面（Y 固定）との交点。 */
  onlinePointer(
    clientX: number,
    clientY: number,
    rect: { left: number; top: number; width: number; height: number },
  ): { dx: number; dy: number } | null {
    if (!this.three || !this.onlineCamera) return null;
    const ray = this.pointerRay(clientX, clientY, rect, this.onlineCamera);
    if (!ray) return null;
    const plane = new this.three.Plane(new this.three.Vector3(0, 1, 0), -TT3D_ONLINE_PADDLE_Y_M);
    const hit = ray.ray.intersectPlane(plane, new this.three.Vector3());
    if (!hit) return null;
    return onlineWorldToDisplay3d(hit.x, hit.z);
  }
}

export function createTableTennis3dRenderer(): TableTennis3dRenderer {
  return new TableTennis3dRenderer();
}
