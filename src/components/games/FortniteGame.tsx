"use client";
// フォートナイト（3Dバトルロイヤル）の描画・UI班。
// ロジックは src/lib/fortniteEngine.ts、音は src/lib/fortniteAudio.ts に委譲し、
// ここは「three シーン + 入力 + HUD + 画面遷移」だけを担当する。
// three は動的 import のみ（トップレベル import 禁止）。/games を開くまで three を読まない。
import { useCallback, useEffect, useRef, useState } from "react";
import {
  createGame,
  startBus,
  dropPlayer,
  updateGame,
  aliveCount,
  loadSavedStats,
  saveMatchResult,
} from "@/lib/fortniteEngine";
import { initAudio, playSound, setMuted } from "@/lib/fortniteAudio";
import {
  RARITY_COLORS,
  MATERIAL_LABELS,
  type BuildMaterial,
  type BuildPieceType,
  type FighterState,
  type GamePhase,
  type GameState,
  type KillFeedEntry,
  type SavedStats,
  type StormState,
  type Vec3,
  type WeaponInst,
} from "@/lib/fortniteTypes";

type Quality = "low" | "medium" | "high";
type Screen = "title" | "bus" | "playing" | "paused" | "victory" | "defeat";

const QUALITY_KEY = "xcord:fortnite-quality";
const QUALITY_LABELS: Record<Quality, string> = { low: "低", medium: "中", high: "高" };
const QUALITY_SETTINGS: Record<
  Quality,
  { pixelRatio: number; shadows: boolean; fogNear: number; fogFar: number; drawDistance: number }
> = {
  low: { pixelRatio: 1.0, shadows: false, fogNear: 60, fogFar: 250, drawDistance: 250 },
  medium: { pixelRatio: 1.5, shadows: false, fogNear: 80, fogFar: 350, drawDistance: 350 },
  high: { pixelRatio: 2.0, shadows: true, fogNear: 100, fogFar: 500, drawDistance: 500 },
};

const PIECE_LABELS: Record<BuildPieceType, string> = {
  wall: "壁",
  floor: "床",
  stair: "階段",
  roof: "屋根",
};
const PIECE_KEYS: BuildPieceType[] = ["wall", "floor", "stair", "roof"];
const MATERIAL_KEYS: BuildMaterial[] = ["wood", "brick", "metal"];
const BOT_COLORS = ["#e74c3c", "#f39c12", "#9b59b6", "#1abc9c", "#e67e22", "#fd79a8", "#00cec9", "#6c5ce7"];

function loadQuality(): Quality {
  try {
    const raw = localStorage.getItem(QUALITY_KEY);
    if (raw === "low" || raw === "medium" || raw === "high") return raw;
  } catch {
    // localStorage が使えなくても遊べる
  }
  return "medium";
}

interface HudSnap {
  hp: number;
  shield: number;
  alive: number;
  kills: number;
  ammoInMag: number;
  ammoReserve: number;
  materials: Record<BuildMaterial, number>;
  slots: (WeaponInst | null)[];
  currentSlot: number;
  buildMode: boolean;
  selectedPiece: BuildPieceType;
  selectedMaterial: BuildMaterial;
  killFeed: KillFeedEntry[];
  stormTimer: number;
  stormState: StormState;
  stormRadius: number;
  stormCenter: Vec3;
  phase: GamePhase;
  gliding: boolean;
  healingLeft: number;
  healingKind: string | null;
  playerPos: Vec3;
  botDots: { x: number; z: number; alive: boolean }[];
  time: number;
  placement: number;
  survivalTime: number;
}

function emptySnap(): HudSnap {
  return {
    hp: 100,
    shield: 0,
    alive: 100,
    kills: 0,
    ammoInMag: 0,
    ammoReserve: 0,
    materials: { wood: 0, brick: 0, metal: 0 },
    slots: [null, null, null, null, null],
    currentSlot: 0,
    buildMode: false,
    selectedPiece: "wall",
    selectedMaterial: "wood",
    killFeed: [],
    stormTimer: 0,
    stormState: "waiting",
    stormRadius: 1000,
    stormCenter: { x: 0, y: 0, z: 0 },
    phase: "lobby",
    gliding: false,
    healingLeft: 0,
    healingKind: null,
    playerPos: { x: 0, y: 0, z: 0 },
    botDots: [],
    time: 0,
    placement: 0,
    survivalTime: 0,
  };
}

// three の動的 import の型。トップレベルでは three を import しない。
type ThreeModule = typeof import("three");

interface CharEntry {
  group: InstanceType<ThreeModule["Group"]>;
  armL: InstanceType<ThreeModule["Mesh"]>;
  armR: InstanceType<ThreeModule["Mesh"]>;
  legL: InstanceType<ThreeModule["Mesh"]>;
  legR: InstanceType<ThreeModule["Mesh"]>;
  glider: InstanceType<ThreeModule["Mesh"]>;
  weapon: InstanceType<ThreeModule["Mesh"]>;
}

interface ThreeCtx {
  THREE: ThreeModule;
  renderer: InstanceType<ThreeModule["WebGLRenderer"]>;
  scene: InstanceType<ThreeModule["Scene"]>;
  camera: InstanceType<ThreeModule["PerspectiveCamera"]>;
  dirLight: InstanceType<ThreeModule["DirectionalLight"]>;
  // キャラ id -> グループ（歩行アニメ用に四肢も保持）
  chars: Map<string, CharEntry>;
  charSpeed: Map<string, number>;
  charPrev: Map<string, Vec3>;
  pieceMeshes: Map<number, InstanceType<ThreeModule["Mesh"]>>;
  lootMeshes: InstanceType<ThreeModule["Mesh"]>[];
  houseMeshes: InstanceType<ThreeModule["Mesh"]>[];
  stormMesh: InstanceType<ThreeModule["Mesh"]>;
  busGroup: InstanceType<ThreeModule["Group"]>;
  propMeshes: InstanceType<ThreeModule["InstancedMesh"]>[];
  lootGeo: InstanceType<ThreeModule["BoxGeometry"]>;
}

const CONTROLS_TEXT =
  "WASD 移動 / マウス 視点 / クリック 発射 / 1〜5 武器切替 / Q 建築モード / 建築中 Z 壁・X 床・C 階段・V 屋根 / B 素材切替 / R リロード / Shift ダッシュ / Space ジャンプ・降下 / H 回復 / F つるはし / M ミュート / Esc ポーズ";

export default function FortniteGame() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const minimapRef = useRef<HTMLCanvasElement | null>(null);
  const stateRef = useRef<GameState | null>(null);
  const threeRef = useRef<ThreeCtx | null>(null);
  const threeLoadingRef = useRef<Promise<ThreeModule> | null>(null);
  const keysRef = useRef<Set<string>>(new Set());
  const yawRef = useRef(0);
  const pitchRef = useRef(-0.15);
  const camDistRef = useRef(6);
  const firingRef = useRef(false);
  const pulsesRef = useRef({
    reload: false,
    toggleBuild: false,
    buildPiece: null as BuildPieceType | null,
    buildMaterial: null as BuildMaterial | null,
    placeBuild: false,
    harvest: false,
    useHeal: false,
    slot: 0,
  });
  const screenRef = useRef<Screen>("title");
  const qualityRef = useRef<Quality>("medium");
  const resultSavedRef = useRef(false);
  const lastHudAtRef = useRef(0);
  const lastShotSoundRef = useRef(0);

  const [screen, setScreenState] = useState<Screen>("title");
  const [quality, setQualityState] = useState<Quality>("medium");
  const [muted, setMutedState] = useState(false);
  const [savedStats, setSavedStats] = useState<SavedStats>({ wins: 0, matches: 0, kills: 0, bestPlacement: 0 });
  const [hud, setHud] = useState<HudSnap>(emptySnap);
  const [pointerLocked, setPointerLocked] = useState(false);
  const [endStats, setEndStats] = useState({ kills: 0, placement: 0, survivalTime: 0 });

  const setScreen = useCallback((s: Screen) => {
    screenRef.current = s;
    setScreenState(s);
  }, []);

  // 初回: 画質設定と通算戦績を読み込む（three はここでは読まない）。
  useEffect(() => {
    const q = loadQuality();
    qualityRef.current = q;
    setQualityState(q);
    try {
      setSavedStats(loadSavedStats());
    } catch {
      // エンジン班の実装待ちでもタイトルは出せる
    }
  }, []);

  const applyQuality = useCallback((q: Quality, ctx?: ThreeCtx | null) => {
    const s = QUALITY_SETTINGS[q];
    const c = ctx ?? threeRef.current;
    if (!c) return;
    c.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, s.pixelRatio));
    c.renderer.shadowMap.enabled = s.shadows;
    c.dirLight.castShadow = s.shadows;
    c.scene.fog = new c.THREE.Fog(0x87ceeb, s.fogNear, s.fogFar);
    c.camera.far = s.drawDistance + 200;
    c.camera.updateProjectionMatrix();
  }, []);

  const setQuality = useCallback(
    (q: Quality) => {
      qualityRef.current = q;
      setQualityState(q);
      try {
        localStorage.setItem(QUALITY_KEY, q);
      } catch {
        // 保存できなくても続行
      }
      applyQuality(q);
    },
    [applyQuality],
  );

  const setMutedAll = useCallback((m: boolean) => {
    setMutedState(m);
    try {
      setMuted(m);
    } catch {
      // 音班の実装待ちでも続行
    }
  }, []);

  // ---- three シーン構築（動的 import 後に一度だけ） ----
  const buildScene = useCallback(async (state: GameState): Promise<ThreeCtx | null> => {
    if (threeRef.current) return threeRef.current;
    if (!threeLoadingRef.current) {
      threeLoadingRef.current = import("three") as Promise<ThreeModule>;
    }
    const THREE = await threeLoadingRef.current;
    const mount = mountRef.current;
    if (!mount) return null;
    const world = state.world;
    const q = QUALITY_SETTINGS[loadQuality()];

    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, q.pixelRatio));
    renderer.setSize(mount.clientWidth, mount.clientHeight);
    renderer.shadowMap.enabled = q.shadows;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.style.display = "block";
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    mount.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x87ceeb);
    scene.fog = new THREE.Fog(0x87ceeb, q.fogNear, q.fogFar);

    const camera = new THREE.PerspectiveCamera(70, mount.clientWidth / Math.max(1, mount.clientHeight), 0.1, q.drawDistance + 200);

    const hemi = new THREE.HemisphereLight(0xbfdfff, 0x4a7c3a, 0.9);
    scene.add(hemi);
    const dirLight = new THREE.DirectionalLight(0xfff2d9, 1.6);
    dirLight.position.set(300, 500, 200);
    dirLight.castShadow = q.shadows;
    dirLight.shadow.mapSize.set(2048, 2048);
    dirLight.shadow.camera.left = -260;
    dirLight.shadow.camera.right = 260;
    dirLight.shadow.camera.top = 260;
    dirLight.shadow.camera.bottom = -260;
    dirLight.shadow.camera.far = 1200;
    scene.add(dirLight);

    // 地形: PlaneGeometry 64x64 を heightAt で変形、頂点カラーで草・土・岩を塗り分け。
    const SEG = 64;
    const terrainGeo = new THREE.PlaneGeometry(world.size, world.size, SEG, SEG);
    terrainGeo.rotateX(-Math.PI / 2);
    const posAttr = terrainGeo.attributes.position as InstanceType<ThreeModule["BufferAttribute"]>;
    const colors = new Float32Array(posAttr.count * 3);
    const cGrass = new THREE.Color(0x5da244);
    const cGrass2 = new THREE.Color(0x6fb354);
    const cDirt = new THREE.Color(0x8a6b46);
    const cRock = new THREE.Color(0x8d8d8d);
    const cSand = new THREE.Color(0xd9c27a);
    for (let i = 0; i < posAttr.count; i++) {
      const x = posAttr.getX(i);
      const z = posAttr.getZ(i);
      const h = world.heightAt(x, z);
      posAttr.setY(i, h);
      // 傾斜を近似して岩肌にする
      const slope = Math.abs(world.heightAt(x + 4, z) - h) + Math.abs(world.heightAt(x, z + 4) - h);
      const tmp = new THREE.Color();
      if (h < 1.5) tmp.copy(cSand);
      else if (slope > 3.5 || h > 55) tmp.copy(cRock);
      else if (h > 28) tmp.copy(cDirt).lerp(cGrass, 0.4);
      else tmp.copy(cGrass).lerp(cGrass2, ((x * 13 + z * 7) % 10) / 10);
      colors[i * 3] = tmp.r;
      colors[i * 3 + 1] = tmp.g;
      colors[i * 3 + 2] = tmp.b;
    }
    terrainGeo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    terrainGeo.computeVertexNormals();
    const terrain = new THREE.Mesh(
      terrainGeo,
      new THREE.MeshLambertMaterial({ vertexColors: true }),
    );
    terrain.receiveShadow = true;
    scene.add(terrain);

    // プロップ: 共有ジオメトリ + InstancedMesh（ドローコール削減）。
    const propMeshes: InstanceType<ThreeModule["InstancedMesh"]>[] = [];
    const dummy = new THREE.Object3D();
    const byKind = new Map<string, typeof world.props>();
    for (const p of world.props) {
      const arr = byKind.get(p.kind) ?? [];
      arr.push(p);
      byKind.set(p.kind, arr);
    }
    const addInstanced = (
      list: typeof world.props | undefined,
      geo: InstanceType<ThreeModule["BufferGeometry"]>,
      mat: InstanceType<ThreeModule["Material"]>,
    ) => {
      if (!list || list.length === 0) return;
      // three 0.187 の型では CylinderGeometry 等が NormalOrGLBufferAttributes 付きで
      // InstancedMesh の引数型と合わないため、BoxGeometry（NormalBufferAttributes）に寄せる。
      const mesh = new THREE.InstancedMesh(
        geo as unknown as InstanceType<ThreeModule["BoxGeometry"]>,
        mat,
        list.length,
      );
      list.forEach((p, i) => {
        dummy.position.set(p.x, p.y, p.z);
        dummy.rotation.set(0, p.rotY, 0);
        dummy.scale.setScalar(p.scale);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
      });
      mesh.instanceMatrix.needsUpdate = true;
      mesh.castShadow = false;
      scene.add(mesh);
      propMeshes.push(mesh);
    };
    const trees = byKind.get("tree") ?? [];
    addInstanced(trees, new THREE.CylinderGeometry(0.5, 0.8, 5, 6), new THREE.MeshLambertMaterial({ color: 0x6b4a2b }));
    // 木の葉は幹と同じ位置に円錐を置く（2つ目の InstancedMesh）
    addInstanced(trees, new THREE.ConeGeometry(3.2, 8, 7), new THREE.MeshLambertMaterial({ color: 0x2f7d32 }));
    // 円錐の原点が中心なので幹より上にずらす: 行列を組み直す
    if (trees.length > 0) {
      const cone = propMeshes[propMeshes.length - 1];
      trees.forEach((p, i) => {
        dummy.position.set(p.x, p.y + 7 * p.scale, p.z);
        dummy.rotation.set(0, p.rotY, 0);
        dummy.scale.setScalar(p.scale);
        dummy.updateMatrix();
        cone.setMatrixAt(i, dummy.matrix);
      });
      cone.instanceMatrix.needsUpdate = true;
    }
    addInstanced(byKind.get("rock"), new THREE.DodecahedronGeometry(2.2, 0), new THREE.MeshLambertMaterial({ color: 0x8d8d8d, flatShading: true }));
    addInstanced(byKind.get("bush"), new THREE.SphereGeometry(1.6, 8, 6), new THREE.MeshLambertMaterial({ color: 0x3e8e41 }));
    // 車: 車体とキャビンの2つの InstancedMesh
    const cars = byKind.get("car") ?? [];
    addInstanced(cars, new THREE.BoxGeometry(4.4, 1.1, 2.0), new THREE.MeshLambertMaterial({ color: 0xc0392b }));
    if (cars.length > 0) {
      const cabin = propMeshes[propMeshes.length - 1];
      cars.forEach((p, i) => {
        dummy.position.set(p.x, p.y + 1.0 * p.scale, p.z);
        dummy.rotation.set(0, p.rotY, 0);
        dummy.scale.setScalar(p.scale);
        dummy.updateMatrix();
        cabin.setMatrixAt(i, dummy.matrix);
      });
      cabin.instanceMatrix.needsUpdate = true;
    }

    // 建物: 階数分の箱を積む（数は少ないので個別メッシュ＋共有ジオメトリ/マテリアル）。
    const boxGeo = new THREE.BoxGeometry(1, 1, 1);
    const houseMats = [0xd8cfc0, 0xb0a89a, 0x9db3c8, 0xc8a89d].map(
      (c) => new THREE.MeshLambertMaterial({ color: c }),
    );
    const houseMeshes: InstanceType<ThreeModule["Mesh"]>[] = [];
    world.buildings.forEach((b, bi) => {
      const mat = houseMats[bi % houseMats.length];
      const baseY = world.heightAt(b.x, b.z);
      // Building.floors は階数（number）。1階 = 高さ 3.2m の箱。
      for (let fi = 0; fi < b.floors; fi++) {
        const m = new THREE.Mesh(boxGeo, mat);
        m.position.set(b.x, baseY + 1.6 + fi * 3.2, b.z);
        m.scale.set(b.w, 3.2, b.d);
        m.rotation.y = b.rotY;
        m.castShadow = q.shadows;
        m.receiveShadow = true;
        scene.add(m);
        houseMeshes.push(m);
      }
      // 屋根
      const roof = new THREE.Mesh(boxGeo, new THREE.MeshLambertMaterial({ color: 0x7a4a3a }));
      const topY = baseY + b.floors * 3.2;
      roof.position.set(b.x, topY + 0.8, b.z);
      roof.scale.set(b.w + 1, 1.2, b.d + 1);
      roof.rotation.y = b.rotY;
      scene.add(roof);
      houseMeshes.push(roof);
    });

    // ストーム円: 半透明の円筒壁
    const stormMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(1, 1, 220, 48, 1, true),
      new THREE.MeshBasicMaterial({ color: 0x9c27b0, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false }),
    );
    stormMesh.position.set(0, 110, 0);
    scene.add(stormMesh);

    // バス: 細長い箱 + 気球
    const busGroup = new THREE.Group();
    const busBody = new THREE.Mesh(boxGeo, new THREE.MeshLambertMaterial({ color: 0x2f6fd0 }));
    busBody.scale.set(14, 3, 4);
    busGroup.add(busBody);
    const balloon = new THREE.Mesh(
      new THREE.SphereGeometry(6, 12, 10),
      new THREE.MeshLambertMaterial({ color: 0xe74c3c }),
    );
    balloon.position.y = 9;
    busGroup.add(balloon);
    busGroup.visible = false;
    scene.add(busGroup);

    const ctx: ThreeCtx = {
      THREE,
      renderer,
      scene,
      camera,
      dirLight,
      chars: new Map(),
      charSpeed: new Map(),
      charPrev: new Map(),
      pieceMeshes: new Map(),
      lootMeshes: [],
      houseMeshes,
      stormMesh,
      busGroup,
      propMeshes,
      lootGeo: new THREE.BoxGeometry(0.9, 0.9, 0.9),
    };
    threeRef.current = ctx;
    return ctx;
  }, []);

  // ---- キャラクターの箱型ローポリ人型 ----
  const getOrCreateChar = useCallback((ctx: ThreeCtx, f: FighterState): CharEntry => {
    const existing = ctx.chars.get(f.id);
    if (existing) return existing;
    const { THREE } = ctx;
    const isPlayer = f.id === stateRef.current?.player.id;
    const color = isPlayer ? 0x2f6fd0 : new THREE.Color(BOT_COLORS[Math.abs(hashStr(f.id)) % BOT_COLORS.length]).getHex();
    const group = new THREE.Group();
    const mat = new THREE.MeshLambertMaterial({ color });
    const skin = new THREE.MeshLambertMaterial({ color: 0xf2c89b });
    const pants = new THREE.MeshLambertMaterial({ color: isPlayer ? 0x1e3a5f : 0x333333 });
    const box = (w: number, h: number, d: number, m: InstanceType<ThreeModule["Material"]>, x: number, y: number, z: number) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
      mesh.position.set(x, y, z);
      mesh.castShadow = true;
      group.add(mesh);
      return mesh;
    };
    box(0.9, 1.0, 0.5, mat, 0, 1.35, 0); // 胴
    box(0.55, 0.55, 0.55, skin, 0, 2.15, 0); // 頭
    const armL = box(0.28, 0.9, 0.28, mat, -0.62, 1.35, 0);
    const armR = box(0.28, 0.9, 0.28, mat, 0.62, 1.35, 0);
    const legL = box(0.32, 0.85, 0.32, pants, -0.22, 0.43, 0);
    const legR = box(0.32, 0.85, 0.32, pants, 0.22, 0.43, 0);
    // 武器: 手元に小さな箱
    const weapon = box(0.14, 0.14, 1.1, new THREE.MeshLambertMaterial({ color: 0x222222 }), 0.62, 1.1, 0.45);
    // グライダー: 傘状の板（降下中のみ表示）
    const glider = new THREE.Mesh(
      new THREE.BoxGeometry(2.2, 0.06, 1.4),
      new THREE.MeshLambertMaterial({ color: 0xffd54f }),
    );
    glider.position.set(0, 2.6, -0.2);
    glider.visible = false;
    group.add(glider);
    ctx.scene.add(group);
    const entry: CharEntry = { group, armL, armR, legL, legR, glider, weapon };
    ctx.chars.set(f.id, entry);
    ctx.charPrev.set(f.id, { ...f.pos });
    ctx.charSpeed.set(f.id, 0);
    return entry;
  }, []);

  // ---- ゲーム開始 ----
  const startGame = useCallback(async () => {
    try {
      initAudio();
    } catch {
      // 音班の実装待ちでも続行
    }
    const state = createGame();
    stateRef.current = state;
    resultSavedRef.current = false;
    yawRef.current = Math.PI;
    pitchRef.current = -0.15;
    camDistRef.current = 6;
    keysRef.current.clear();
    firingRef.current = false;
    try {
      await buildScene(state);
    } catch {
      // three の読み込み失敗時は HUD だけでも出す（タイトルに戻す）
      setScreen("title");
      return;
    }
    try {
      startBus(state);
      playSound("bus");
    } catch {
      // エンジン班の実装待ちでもバス画面は出す
    }
    setHud(emptySnap());
    setScreen("bus");
    // バス画面でクリックしたらポインターロックを取る
    setTimeout(() => {
      const el = mountRef.current;
      if (el && document.pointerLockElement !== el) {
        el.requestPointerLock?.();
      }
    }, 50);
  }, [buildScene, setScreen]);

  const endToResult = useCallback(
    (state: GameState) => {
      const won = state.winnerId === state.player.id;
      const placement = state.stats.placement || aliveCount(state);
      const kills = state.stats.kills;
      const survivalTime = state.stats.survivalTime;
      setEndStats({ kills, placement, survivalTime });
      if (!resultSavedRef.current) {
        resultSavedRef.current = true;
        try {
          const s = saveMatchResult(won, kills, placement);
          setSavedStats(s);
        } catch {
          // エンジン班の実装待ち
        }
      }
      try {
        if (won) playSound("victory");
      } catch {
        // 音班の実装待ち
      }
      if (document.pointerLockElement) document.exitPointerLock();
      setScreen(won ? "victory" : "defeat");
    },
    [setScreen],
  );

  // ---- メインループ ----
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    let disposed = false;
    const loop = (now: number) => {
      if (disposed) return;
      raf = requestAnimationFrame(loop);
      const rawDt = (now - last) / 1000;
      last = now;
      const dt = Math.min(rawDt, 0.05); // dt は 0.05 秒でクランプ
      const state = stateRef.current;
      const ctx = threeRef.current;
      const scr = screenRef.current;
      if (!state || !ctx) return;
      const { THREE } = ctx;

      // 入力を組み立てる（プレイヤーのみ。ボットはエンジンが埋める）
      const keys = keysRef.current;
      const p = state.player;
      if (scr === "playing" || scr === "bus") {
        let fwd = 0;
        let strafe = 0;
        if (keys.has("KeyW")) fwd += 1;
        if (keys.has("KeyS")) fwd -= 1;
        if (keys.has("KeyD")) strafe += 1;
        if (keys.has("KeyA")) strafe -= 1;
        // エンジンが yaw で回転させるので、ここではローカル成分（右・前）をそのまま渡す。
        // ここで yaw 回転をかけると二重回転になり、W がワールド軸固定の移動になる。
        const moveX = strafe;
        const moveZ = fwd;
        const pulses = pulsesRef.current;
        p.input = {
          moveX: Math.max(-1, Math.min(1, moveX)),
          moveZ: Math.max(-1, Math.min(1, moveZ)),
          yaw: yawRef.current,
          pitch: pitchRef.current,
          firing: firingRef.current && !p.buildMode,
          jump: keys.has("Space"),
          sprint: keys.has("ShiftLeft") || keys.has("ShiftRight"),
          reload: pulses.reload,
          slot: pulses.slot,
          toggleBuild: pulses.toggleBuild,
          buildPiece: pulses.buildPiece,
          buildMaterial: pulses.buildMaterial,
          placeBuild: pulses.placeBuild,
          harvest: pulses.harvest,
          useHeal: pulses.useHeal,
        };
        pulses.reload = false;
        pulses.toggleBuild = false;
        pulses.buildPiece = null;
        pulses.buildMaterial = null;
        pulses.placeBuild = false;
        pulses.harvest = false;
        pulses.useHeal = false;
        pulses.slot = 0;
        // バス降下: Space で降下
        if (scr === "bus" && keys.has("Space")) {
          try {
            dropPlayer(state);
          } catch {
            // エンジン班の実装待ち
          }
          setScreen("playing");
        }
      }

      // エンジン更新（ポーズ・タイトル・結果画面では止める）
      if (scr === "playing" || scr === "bus") {
        try {
          updateGame(state, dt);
        } catch {
          // エンジン班の実装待ち
        }
        if (state.phase === "ended") {
          endToResult(state);
        } else if (!state.player.alive && scr === "playing") {
          endToResult(state);
        }
      }

      // ---- 描画同期 ----
      // キャラ
      const fighters: FighterState[] = [state.player, ...state.bots];
      const seen = new Set<string>();
      const drawDist = QUALITY_SETTINGS[qualityRef.current].drawDistance;
      for (const f of fighters) {
        if (!f.alive && !f.gliding) {
          const old = ctx.chars.get(f.id);
          if (old) old.group.visible = false;
          continue;
        }
        seen.add(f.id);
        const entry = getOrCreateChar(ctx, f);
        const prev = ctx.charPrev.get(f.id) ?? f.pos;
        const dx = f.pos.x - prev.x;
        const dz = f.pos.z - prev.z;
        const speed = Math.hypot(dx, dz) / Math.max(dt, 0.001);
        ctx.charSpeed.set(f.id, speed);
        ctx.charPrev.set(f.id, { ...f.pos });
        entry.group.position.set(f.pos.x, f.pos.y, f.pos.z);
        // モデルの正面は +Z（武器側）。+Math.PI なしだとカメラ側を向いて後ろ歩きに見える。
        entry.group.rotation.y = f.yaw + Math.PI;
        entry.group.visible = true;
        // 歩行アニメ（腕・脚を振る）
        const swing = speed > 0.5 ? Math.sin(now / 90) * 0.55 : 0;
        entry.armL.rotation.x = swing;
        entry.armR.rotation.x = -swing;
        entry.legL.rotation.x = -swing;
        entry.legR.rotation.x = swing;
        entry.glider.visible = f.gliding;
        entry.weapon.visible = !f.gliding;
        // 描画距離外のボットは非表示（軽量第一）
        if (f.id !== state.player.id) {
          const d = Math.hypot(f.pos.x - state.player.pos.x, f.pos.z - state.player.pos.z);
          entry.group.visible = d < drawDist;
        }
      }
      // 消えたキャラのグループを掃除
      for (const [id, entry] of ctx.chars) {
        if (!seen.has(id)) entry.group.visible = false;
      }

      // 建築ピースの同期
      const pieceIds = new Set<number>();
      for (const piece of state.pieces) {
        pieceIds.add(piece.id);
        let mesh = ctx.pieceMeshes.get(piece.id);
        if (!mesh) {
          const matColor = piece.material === "wood" ? 0x9c7a4a : piece.material === "brick" ? 0xa85b4a : 0x8a97a5;
          mesh = new THREE.Mesh(
            new THREE.BoxGeometry(4, piece.type === "floor" || piece.type === "roof" ? 0.3 : 4, 4),
            new THREE.MeshLambertMaterial({ color: matColor, transparent: true, opacity: 0.92 }),
          );
          ctx.scene.add(mesh);
          ctx.pieceMeshes.set(piece.id, mesh);
        }
        mesh.position.set(piece.gx * 4 + 2, piece.level * 4 + 2, piece.gz * 4 + 2);
        const d = Math.hypot(mesh.position.x - state.player.pos.x, mesh.position.z - state.player.pos.z);
        mesh.visible = d < drawDist;
      }
      for (const [id, mesh] of ctx.pieceMeshes) {
        if (!pieceIds.has(id)) {
          ctx.scene.remove(mesh);
          mesh.geometry.dispose();
          (mesh.material as InstanceType<ThreeModule["Material"]>).dispose();
          ctx.pieceMeshes.delete(id);
        }
      }

      // ルートの同期（共有ジオメトリ、個別メッシュは最大 120 個まで再利用）
      state.loot.slice(0, 120).forEach((item, i) => {
        let mesh = ctx.lootMeshes[i];
        if (!mesh) {
          mesh = new THREE.Mesh(ctx.lootGeo, new THREE.MeshLambertMaterial({ color: 0xffffff }));
          ctx.scene.add(mesh);
          ctx.lootMeshes[i] = mesh;
        }
        (mesh.material as InstanceType<ThreeModule["MeshLambertMaterial"]>).color.set(RARITY_COLORS[item.rarity] ?? "#ffffff");
        mesh.position.set(item.pos.x, item.pos.y + 0.6 + Math.sin(now / 400 + i) * 0.15, item.pos.z);
        mesh.rotation.y = now / 900 + i;
        const d = Math.hypot(item.pos.x - state.player.pos.x, item.pos.z - state.player.pos.z);
        mesh.visible = d < drawDist;
      });
      for (let i = state.loot.length; i < ctx.lootMeshes.length; i++) {
        const m = ctx.lootMeshes[i];
        if (m) m.visible = false;
      }

      // ストーム円
      ctx.stormMesh.position.set(state.storm.center.x, 110, state.storm.center.z);
      ctx.stormMesh.scale.set(Math.max(1, state.storm.radius), 1, Math.max(1, state.storm.radius));
      // バス
      ctx.busGroup.visible = state.phase === "bus";
      if (state.phase === "bus") {
        ctx.busGroup.position.set(state.busPos.x, state.busPos.y + 40, state.busPos.z);
        ctx.busGroup.rotation.y = Math.atan2(
          state.world.busTo.x - state.world.busFrom.x,
          state.world.busTo.z - state.world.busFrom.z,
        );
      }
      // 影の追従（高画質のみ）: ライトをプレイヤー中心に寄せる
      if (ctx.dirLight.castShadow) {
        ctx.dirLight.position.set(state.player.pos.x + 300, 500, state.player.pos.z + 200);
        ctx.dirLight.target.position.set(state.player.pos.x, 0, state.player.pos.z);
        ctx.dirLight.target.updateMatrixWorld();
      }

      // 三人称カメラ: 背後 6m・上 3m
      const camDist = camDistRef.current;
      const cy = Math.cos(pitchRef.current);
      const sy = Math.sin(pitchRef.current);
      const camX = state.player.pos.x - Math.sin(yawRef.current) * cy * camDist;
      const camZ = state.player.pos.z - Math.cos(yawRef.current) * cy * camDist;
      let camY = state.player.pos.y + 3 - sy * camDist;
      const groundY = state.world.heightAt(camX, camZ) + 0.6;
      if (camY < groundY) camY = groundY;
      ctx.camera.position.set(camX, camY, camZ);
      ctx.camera.lookAt(state.player.pos.x, state.player.pos.y + 2, state.player.pos.z);

      ctx.renderer.render(ctx.scene, ctx.camera);

      // HUD スナップショット（約 10Hz）
      if (now - lastHudAtRef.current > 100) {
        lastHudAtRef.current = now;
        const cur = state.player.slots[state.player.currentSlot] ?? null;
        setHud({
          hp: state.player.hp,
          shield: state.player.shield,
          alive: aliveCountSafe(state),
          kills: state.stats.kills,
          ammoInMag: cur ? cur.ammoInMag : 0,
          ammoReserve: cur ? state.player.ammo[weaponAmmoType(cur.defId)] ?? 0 : 0,
          materials: { ...state.player.materials },
          slots: [...state.player.slots],
          currentSlot: state.player.currentSlot,
          buildMode: state.player.buildMode,
          selectedPiece: state.player.selectedPiece,
          selectedMaterial: state.player.selectedMaterial,
          killFeed: state.killFeed.slice(-5),
          stormTimer: state.storm.timer,
          stormState: state.storm.state,
          stormRadius: state.storm.radius,
          stormCenter: { ...state.storm.center },
          phase: state.phase,
          gliding: state.player.gliding,
          healingLeft: state.player.healingLeft,
          healingKind: state.player.healingKind,
          playerPos: { ...state.player.pos },
          botDots: state.bots.map((b) => ({ x: b.pos.x, z: b.pos.z, alive: b.alive })),
          time: state.time,
          placement: state.stats.placement,
          survivalTime: state.stats.survivalTime,
        });
      }
    };
    raf = requestAnimationFrame(loop);
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- アンマウント時の破棄 ----
  useEffect(() => {
    return () => {
      const ctx = threeRef.current;
      if (ctx) {
        ctx.renderer.dispose();
        ctx.renderer.domElement.remove();
        threeRef.current = null;
      }
      if (document.pointerLockElement) document.exitPointerLock();
    };
  }, []);

  // ---- キーボード / マウス ----
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const scr = screenRef.current;
      if (scr === "title" || scr === "victory" || scr === "defeat") return;
      if (e.code === "Escape") {
        // Esc はブラウザがポインターロック解除に使う。ポーズは pointerlockchange で拾う。
        return;
      }
      if (e.code === "Space") e.preventDefault();
      keysRef.current.add(e.code);
      const pulses = pulsesRef.current;
      if (e.code === "KeyR") pulses.reload = true;
      if (e.code === "KeyQ" && !e.repeat) pulses.toggleBuild = true;
      if (e.code === "KeyH" && !e.repeat) pulses.useHeal = true;
      if (e.code === "KeyF" && !e.repeat) pulses.harvest = true;
      if (e.code === "KeyB" && !e.repeat) {
        const i = MATERIAL_KEYS.indexOf(stateRef.current?.player.selectedMaterial ?? "wood");
        pulses.buildMaterial = MATERIAL_KEYS[(i + 1) % MATERIAL_KEYS.length];
      }
      if (e.code === "KeyM" && !e.repeat) setMutedAll(!mutedRefValue());
      if (e.code.startsWith("Digit")) {
        const n = Number(e.code.slice(5));
        if (n >= 1 && n <= 5) {
          const p = stateRef.current?.player;
          if (p?.buildMode && n >= 1 && n <= 4) {
            pulses.buildPiece = PIECE_KEYS[n - 1];
          } else {
            pulses.slot = n;
          }
        }
      }
      if (e.code === "KeyZ") pulses.buildPiece = "wall";
      if (e.code === "KeyX") pulses.buildPiece = "floor";
      if (e.code === "KeyC") pulses.buildPiece = "stair";
      if (e.code === "KeyV") pulses.buildPiece = "roof";
    };
    const onKeyUp = (e: KeyboardEvent) => {
      keysRef.current.delete(e.code);
    };
    const onMouseMove = (e: MouseEvent) => {
      if (document.pointerLockElement !== mountRef.current) return;
      yawRef.current -= e.movementX * 0.0025;
      // マウスを下に動かしたら下を向く（フォートナイトと同じ向き）。
      // 逆符号だとマウスを下げると上を向いてしまう。
      pitchRef.current = Math.max(-1.2, Math.min(1.2, pitchRef.current - e.movementY * 0.0025));
    };
    const onMouseDown = (e: MouseEvent) => {
      if (e.button !== 0) return;
      const scr = screenRef.current;
      if (scr !== "playing" && scr !== "bus") return;
      if (document.pointerLockElement !== mountRef.current) {
        mountRef.current?.requestPointerLock?.();
        return;
      }
      const p = stateRef.current?.player;
      if (p?.buildMode) {
        pulsesRef.current.placeBuild = true;
      } else {
        firingRef.current = true;
      }
    };
    const onMouseUp = (e: MouseEvent) => {
      if (e.button === 0) firingRef.current = false;
    };
    const onWheel = (e: WheelEvent) => {
      const scr = screenRef.current;
      if (scr !== "playing" && scr !== "bus") return;
      camDistRef.current = Math.max(4, Math.min(10, camDistRef.current + (e.deltaY > 0 ? 0.5 : -0.5)));
    };
    const onLockChange = () => {
      const locked = document.pointerLockElement === mountRef.current;
      setPointerLocked(locked);
      // ロックが外れたらポーズ（プレイ中のみ。結果画面では何もしない）
      if (!locked && screenRef.current === "playing") {
        firingRef.current = false;
        setScreen("paused");
      }
    };
    const onResize = () => {
      const ctx = threeRef.current;
      const mount = mountRef.current;
      if (!ctx || !mount) return;
      ctx.camera.aspect = mount.clientWidth / Math.max(1, mount.clientHeight);
      ctx.camera.updateProjectionMatrix();
      ctx.renderer.setSize(mount.clientWidth, mount.clientHeight);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mousedown", onMouseDown);
    window.addEventListener("mouseup", onMouseUp);
    window.addEventListener("wheel", onWheel);
    document.addEventListener("pointerlockchange", onLockChange);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("mouseup", onMouseUp);
      window.removeEventListener("wheel", onWheel);
      document.removeEventListener("pointerlockchange", onLockChange);
      window.removeEventListener("resize", onResize);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // M キーのミュート切替で最新の muted を読むための小さな逃げ道
  const mutedRef = useRef(false);
  mutedRef.current = muted;
  function mutedRefValue() {
    return mutedRef.current;
  }

  const resumeGame = useCallback(() => {
    setScreen("playing");
    mountRef.current?.requestPointerLock?.();
  }, [setScreen]);

  const quitToTitle = useCallback(() => {
    if (document.pointerLockElement) document.exitPointerLock();
    stateRef.current = null;
    try {
      setSavedStats(loadSavedStats());
    } catch {
      // エンジン班の実装待ち
    }
    setScreen("title");
  }, [setScreen]);

  // ---- ミニマップ描画（Canvas 2D） ----
  useEffect(() => {
    if (screen !== "playing" && screen !== "bus" && screen !== "paused") return;
    const canvas = minimapRef.current;
    if (!canvas) return;
    const g = canvas.getContext("2d");
    if (!g) return;
    const W = canvas.width;
    const H = canvas.height;
    const toMap = (x: number, z: number): [number, number] => [
      ((x + 1000) / 2000) * W,
      ((z + 1000) / 2000) * H,
    ];
    g.clearRect(0, 0, W, H);
    g.fillStyle = "rgba(20, 40, 24, 0.85)";
    g.beginPath();
    g.arc(W / 2, H / 2, W / 2 - 2, 0, Math.PI * 2);
    g.fill();
    // ストーム円
    const [sx, sy] = toMap(hud.stormCenter.x, hud.stormCenter.z);
    const sr = (hud.stormRadius / 2000) * W;
    g.strokeStyle = "#c026d3";
    g.lineWidth = 2;
    g.beginPath();
    g.arc(sx, sy, Math.max(1, sr), 0, Math.PI * 2);
    g.stroke();
    g.fillStyle = "rgba(192, 38, 211, 0.15)";
    g.beginPath();
    g.arc(sx, sy, Math.max(1, sr), 0, Math.PI * 2);
    g.fill();
    // ボット
    g.fillStyle = "#ef4444";
    for (const b of hud.botDots) {
      if (!b.alive) continue;
      const [bx, by] = toMap(b.x, b.z);
      g.beginPath();
      g.arc(bx, by, 2.5, 0, Math.PI * 2);
      g.fill();
    }
    // プレイヤー
    const [px, py] = toMap(hud.playerPos.x, hud.playerPos.z);
    g.fillStyle = "#3b82f6";
    g.beginPath();
    g.arc(px, py, 4, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = "#ffffff";
    g.lineWidth = 1.5;
    g.beginPath();
    g.arc(px, py, 4, 0, Math.PI * 2);
    g.stroke();
  }, [hud, screen]);

  const inGame = screen === "playing" || screen === "bus" || screen === "paused";
  const currentWeapon = hud.slots[hud.currentSlot] ?? null;

  return (
    <div
      ref={mountRef}
      data-testid="fortnite-game"
      style={{
        position: "relative",
        width: "100%",
        height: "min(78vh, 720px)",
        minHeight: 420,
        background: "#0b1622",
        borderRadius: 12,
        overflow: "hidden",
        userSelect: "none",
      }}
    >
      {/* ===== タイトル画面 ===== */}
      {screen === "title" && (
        <div
          data-testid="fortnite-title"
          style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 14, background: "linear-gradient(160deg, #1b3a6b 0%, #0b1622 60%, #3b1d5e 100%)", color: "#fff", padding: 20, textAlign: "center", zIndex: 5 }}
        >
          <div style={{ fontSize: 44, fontWeight: 900, letterSpacing: 2, textShadow: "0 4px 0 rgba(0,0,0,0.4)" }}>
            FORTNITE <span style={{ color: "#ffd54f" }}>in xcord</span>
          </div>
          <div style={{ fontSize: 15, opacity: 0.9 }}>100人バトルロイヤル — 最後の一人になれ！</div>
          <button
            data-testid="fortnite-play-button"
            onClick={startGame}
            style={{ fontSize: 20, fontWeight: 800, padding: "12px 36px", borderRadius: 999, border: "none", background: "#ffd54f", color: "#222", cursor: "pointer" }}
          >
            ソロでプレイ
          </button>
          <div style={{ fontSize: 13, lineHeight: 1.7, opacity: 0.85, maxWidth: 640 }}>{CONTROLS_TEXT}</div>
          <div data-testid="fortnite-saved-stats" style={{ fontSize: 14, background: "rgba(255,255,255,0.12)", borderRadius: 10, padding: "10px 18px", lineHeight: 1.8 }}>
            通算戦績： {savedStats.matches}戦 {savedStats.wins}勝 ・ キル {savedStats.kills} ・ 最高順位{" "}
            {savedStats.bestPlacement > 0 ? `#${savedStats.bestPlacement}` : "—"}
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 14 }}>
            画質：
            {(["low", "medium", "high"] as Quality[]).map((q) => (
              <button
                key={q}
                data-testid={`fortnite-quality-${q}`}
                onClick={() => setQuality(q)}
                style={{
                  padding: "6px 14px",
                  borderRadius: 999,
                  border: quality === q ? "2px solid #ffd54f" : "1px solid rgba(255,255,255,0.4)",
                  background: quality === q ? "rgba(255,213,79,0.25)" : "transparent",
                  color: "#fff",
                  cursor: "pointer",
                }}
              >
                {QUALITY_LABELS[q]}
              </button>
            ))}
          </div>
          <div style={{ fontSize: 12, opacity: 0.6 }}>低=描画250m・影なし / 中=350m・影なし / 高=500m・影あり</div>
        </div>
      )}

      {/* ===== HUD（プレイ中・バス・ポーズ） ===== */}
      {inGame && (
        <div data-testid="fortnite-hud" style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: 4 }}>
          {/* 上部: 残り人数・ストームタイマー */}
          <div style={{ position: "absolute", top: 10, left: "50%", transform: "translateX(-50%)", display: "flex", gap: 16, fontSize: 15, fontWeight: 700, color: "#fff", textShadow: "0 1px 3px rgba(0,0,0,0.8)" }}>
            <span data-testid="fortnite-alive-count">残り {hud.alive}人</span>
            <span data-testid="fortnite-kills">キル {hud.kills}</span>
            <span data-testid="fortnite-storm-timer">
              ストーム {hud.stormState === "waiting" ? "縮小まで" : hud.stormState === "shrinking" ? "縮小中" : "終了"}{" "}
              {Math.max(0, Math.ceil(hud.stormTimer))}秒
            </span>
          </div>

          {/* キルフィード（右上） */}
          <div data-testid="fortnite-killfeed" style={{ position: "absolute", top: 10, right: 12, display: "flex", flexDirection: "column", gap: 4, alignItems: "flex-end", fontSize: 12, color: "#fff" }}>
            {hud.killFeed.map((k, i) => (
              <div key={`${k.at}-${i}`} style={{ background: "rgba(0,0,0,0.55)", borderRadius: 6, padding: "3px 8px" }}>
                {k.killer} が {k.victim} を倒した（{k.weaponName}）
              </div>
            ))}
          </div>

          {/* クロスヘア（中央） */}
          {!hud.buildMode && (
            <div data-testid="fortnite-crosshair" style={{ position: "absolute", left: "50%", top: "50%", transform: "translate(-50%, -50%)", width: 18, height: 18 }}>
              <div style={{ position: "absolute", left: 8, top: 0, width: 2, height: 6, background: "#fff", boxShadow: "0 0 2px #000" }} />
              <div style={{ position: "absolute", left: 8, bottom: 0, width: 2, height: 6, background: "#fff", boxShadow: "0 0 2px #000" }} />
              <div style={{ position: "absolute", top: 8, left: 0, width: 6, height: 2, background: "#fff", boxShadow: "0 0 2px #000" }} />
              <div style={{ position: "absolute", top: 8, right: 0, width: 6, height: 2, background: "#fff", boxShadow: "0 0 2px #000" }} />
            </div>
          )}

          {/* 体力・シールドバー（左下） */}
          <div style={{ position: "absolute", left: 12, bottom: 12, width: 240, display: "flex", flexDirection: "column", gap: 5 }}>
            <div data-testid="fortnite-hp-bar" style={{ height: 16, background: "rgba(0,0,0,0.6)", borderRadius: 8, overflow: "hidden", border: "1px solid rgba(255,255,255,0.35)" }}>
              <div style={{ width: `${Math.max(0, Math.min(100, hud.hp))}%`, height: "100%", background: hud.hp > 30 ? "#4caf50" : "#e53935" }} />
            </div>
            <div style={{ fontSize: 12, color: "#fff", textShadow: "0 1px 2px #000" }}>体力 {Math.ceil(hud.hp)}</div>
            <div data-testid="fortnite-shield-bar" style={{ height: 12, background: "rgba(0,0,0,0.6)", borderRadius: 8, overflow: "hidden", border: "1px solid rgba(255,255,255,0.35)" }}>
              <div style={{ width: `${Math.max(0, Math.min(100, hud.shield))}%`, height: "100%", background: "#2196f3" }} />
            </div>
            <div style={{ fontSize: 12, color: "#fff", textShadow: "0 1px 2px #000" }}>シールド {Math.ceil(hud.shield)}</div>
            {hud.healingLeft > 0 && (
              <div style={{ fontSize: 12, color: "#a5d6a7", textShadow: "0 1px 2px #000" }}>
                回復中… {hud.healingKind}（残り {hud.healingLeft.toFixed(1)}秒）
              </div>
            )}
          </div>

          {/* 弾薬・素材（左下の右隣） */}
          <div style={{ position: "absolute", left: 264, bottom: 12, fontSize: 13, color: "#fff", textShadow: "0 1px 2px #000", lineHeight: 1.7 }}>
            <div data-testid="fortnite-ammo">
              弾薬 {currentWeapon ? `${currentWeapon.ammoInMag} / ${hud.ammoReserve}` : "—"}
            </div>
            <div data-testid="fortnite-materials">
              木 {hud.materials.wood} / レンガ {hud.materials.brick} / 鉄 {hud.materials.metal}
            </div>
          </div>

          {/* 武器スロット5つ（右下・ミニマップの上） */}
          <div data-testid="fortnite-weapon-slots" style={{ position: "absolute", right: 12, bottom: 176, display: "flex", gap: 6 }}>
            {hud.slots.map((slot, i) => (
              <div
                key={i}
                style={{
                  width: 64,
                  height: 44,
                  borderRadius: 8,
                  border: `2px solid ${i === hud.currentSlot ? "#ffd54f" : slot ? RARITY_COLORS.common : "rgba(255,255,255,0.35)"}`,
                  background: i === hud.currentSlot ? "rgba(255,213,79,0.2)" : "rgba(0,0,0,0.55)",
                  color: "#fff",
                  fontSize: 11,
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <span>{i === 0 ? "⛏" : `${i + 1}`}</span>
                <span>{slot ? slot.defId : i === 0 ? "つるはし" : "—"}</span>
                <span>{slot ? `${slot.ammoInMag}発` : ""}</span>
              </div>
            ))}
          </div>

          {/* ミニマップ（右下） */}
          <canvas
            ref={minimapRef}
            data-testid="fortnite-minimap"
            width={160}
            height={160}
            style={{ position: "absolute", right: 12, bottom: 12, width: 160, height: 160, borderRadius: "50%", border: "2px solid rgba(255,255,255,0.5)" }}
          />

          {/* 建築モード表示 */}
          {hud.buildMode && (
            <div data-testid="fortnite-build-mode" style={{ position: "absolute", left: "50%", bottom: 90, transform: "translateX(-50%)", background: "rgba(0,0,0,0.65)", color: "#fff", borderRadius: 10, padding: "8px 16px", fontSize: 14, textAlign: "center" }}>
              建築モード： {PIECE_LABELS[hud.selectedPiece]}（{MATERIAL_LABELS[hud.selectedMaterial]}） — Z 壁 / X 床 / C 階段 / V 屋根 / B 素材切替 / クリックで設置
            </div>
          )}

          {/* 操作ヒント */}
          <div style={{ position: "absolute", left: 12, top: 10, fontSize: 11, color: "rgba(255,255,255,0.75)", textShadow: "0 1px 2px #000", maxWidth: 260, lineHeight: 1.6 }}>
            {CONTROLS_TEXT}
          </div>

          {/* バス降下中の表示 */}
          {screen === "bus" && (
            <div data-testid="fortnite-bus-screen" style={{ position: "absolute", left: "50%", top: "38%", transform: "translateX(-50%)", background: "rgba(0,0,0,0.65)", color: "#fff", borderRadius: 12, padding: "14px 26px", fontSize: 20, fontWeight: 800, textAlign: "center" }}>
              バトルバス飛行中…<br />
              <span style={{ fontSize: 15, fontWeight: 600 }}>Spaceキーで降下（グライダー展開）</span>
              {!pointerLocked && <div style={{ fontSize: 13, fontWeight: 400, marginTop: 6 }}>画面をクリックするとマウス視点になります</div>}
            </div>
          )}
        </div>
      )}

      {/* ===== ポーズ画面 ===== */}
      {screen === "paused" && (
        <div data-testid="fortnite-pause" style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 14, background: "rgba(0,0,0,0.72)", color: "#fff", zIndex: 6 }}>
          <div style={{ fontSize: 30, fontWeight: 900 }}>ポーズ</div>
          <button onClick={resumeGame} style={{ fontSize: 17, fontWeight: 700, padding: "10px 30px", borderRadius: 999, border: "none", background: "#ffd54f", color: "#222", cursor: "pointer" }}>
            再開する
          </button>
          <button onClick={() => setMutedAll(!muted)} style={{ fontSize: 15, padding: "8px 22px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.5)", background: "transparent", color: "#fff", cursor: "pointer" }}>
            音量： {muted ? "ミュート中" : "オン"}（Mキーでも切替）
          </button>
          <div style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 14 }}>
            画質：
            {(["low", "medium", "high"] as Quality[]).map((q) => (
              <button
                key={q}
                onClick={() => setQuality(q)}
                style={{ padding: "6px 14px", borderRadius: 999, border: quality === q ? "2px solid #ffd54f" : "1px solid rgba(255,255,255,0.4)", background: quality === q ? "rgba(255,213,79,0.25)" : "transparent", color: "#fff", cursor: "pointer" }}
              >
                {QUALITY_LABELS[q]}
              </button>
            ))}
          </div>
          <button onClick={quitToTitle} style={{ fontSize: 15, padding: "8px 22px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.5)", background: "transparent", color: "#fff", cursor: "pointer" }}>
            タイトルに戻る（終了）
          </button>
        </div>
      )}

      {/* ===== ビクトリーロイヤル ===== */}
      {screen === "victory" && (
        <div data-testid="fortnite-victory" style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 12, background: "linear-gradient(160deg, #8a6d00 0%, #3b2f00 70%)", color: "#fff", zIndex: 6, textAlign: "center" }}>
          <div style={{ fontSize: 52, fontWeight: 900, color: "#ffd54f", textShadow: "0 4px 0 rgba(0,0,0,0.5)" }}>#1 Victory Royale</div>
          <div style={{ fontSize: 18 }}>ビクトリーロイヤル！最後の一人になった！</div>
          <div style={{ fontSize: 16, lineHeight: 1.9, background: "rgba(0,0,0,0.35)", borderRadius: 10, padding: "10px 24px" }}>
            キル数 {endStats.kills} / 順位 #{endStats.placement} / 生存時間 {Math.floor(endStats.survivalTime / 60)}分{Math.floor(endStats.survivalTime % 60)}秒
          </div>
          <button onClick={startGame} style={{ fontSize: 18, fontWeight: 800, padding: "12px 32px", borderRadius: 999, border: "none", background: "#ffd54f", color: "#222", cursor: "pointer" }}>
            もう一度プレイ
          </button>
          <button onClick={quitToTitle} style={{ fontSize: 15, padding: "8px 22px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.5)", background: "transparent", color: "#fff", cursor: "pointer" }}>
            タイトルに戻る
          </button>
        </div>
      )}

      {/* ===== 敗北画面 ===== */}
      {screen === "defeat" && (
        <div data-testid="fortnite-defeat" style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 12, background: "rgba(10,10,20,0.92)", color: "#fff", zIndex: 6, textAlign: "center" }}>
          <div style={{ fontSize: 40, fontWeight: 900 }}>敗北…</div>
          <div style={{ fontSize: 16, lineHeight: 1.9, background: "rgba(255,255,255,0.08)", borderRadius: 10, padding: "10px 24px" }}>
            順位 #{endStats.placement} / キル数 {endStats.kills} / 生存時間 {Math.floor(endStats.survivalTime / 60)}分{Math.floor(endStats.survivalTime % 60)}秒
          </div>
          <button onClick={startGame} style={{ fontSize: 18, fontWeight: 800, padding: "12px 32px", borderRadius: 999, border: "none", background: "#ffd54f", color: "#222", cursor: "pointer" }}>
            もう一度プレイ
          </button>
          <button onClick={quitToTitle} style={{ fontSize: 15, padding: "8px 22px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.5)", background: "transparent", color: "#fff", cursor: "pointer" }}>
            タイトルに戻る
          </button>
        </div>
      )}
    </div>
  );
}

function hashStr(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

function aliveCountSafe(state: GameState): number {
  try {
    return aliveCount(state);
  } catch {
    return [state.player, ...state.bots].filter((f) => f.alive).length;
  }
}

/** 武器 defId から弾薬種別を推測する（戦闘班の WEAPONS が無い場合のフォールバック）。 */
function weaponAmmoType(defId: string): "light" | "medium" | "heavy" | "shells" {
  if (defId.includes("shotgun")) return "shells";
  if (defId.includes("sniper")) return "heavy";
  if (defId.includes("smg") || defId.includes("pistol")) return "light";
  return "medium";
}
