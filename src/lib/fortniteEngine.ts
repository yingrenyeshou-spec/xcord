// フォートナイト（3Dバトルロイヤル）のゲームエンジン：全体進行のオーケストレーター。
// three には依存しない純粋ロジックのみ。型とシグネチャは fortniteTypes.ts の契約通り。
// 地形・戦闘・建築・ボットの詳細は各モジュールに委譲し、ここでは進行・
// 移動・発射（武器なしのときのつるはし近接攻撃を含む）・ストーム・勝敗だけを扱う。
//
// 注意点（他班との共有事項）：
// - terrain 班の busFrom/busTo は y=0 で返るため、バスの飛行高度はここで
//   BUS_ALTITUDE（300m）とし、busFrom/busTo は XZ の経路として使う。
// - terrain 班の createWorld は World 型に無い chestSpots も返す。ここでは
//   実行時にあれば使い、無ければ lootSpots の 5 点に 1 点を宝箱扱いにする。
// - LootItem には素材の種類フィールドが無いため、素材ルートは木材に加算する。
// - 建築ピースの上に立つ（足場）処理は無い。移動の y は常に地形 heightAt。
//   ピースは銃弾を遮るカバーとしてのみ働く。
// - Input の toggleBuild / placeBuild / harvest / useHeal / reload は
//   1 フレームだけ true になるパルス入力として扱う（描画班・ボット班と共有）。

import { createWorld } from "./fortniteTerrain";
import {
  HEALS,
  WEAPONS,
  applyHit,
  createWeaponInstance,
  damageAtDistance,
  getWeapon,
  startHeal,
  updateHeal,
} from "./fortniteCombat";
import {
  canPlacePiece,
  damagePiece,
  harvestFrom,
  placePiece,
} from "./fortniteBuild";
import { createBots, updateBots } from "./fortniteBots";
import {
  mulberry32,
  type BuildMaterial,
  type FighterState,
  type GameState,
  type HealKind,
  type Input,
  type LootItem,
  type Prop,
  type Rarity,
  type SavedStats,
  type StormPhase,
  type Vec3,
  type WeaponDef,
} from "./fortniteTypes";

const STATS_KEY = "xcord:fortnite-stats";

/** バスの飛行高度（m）。terrain の busFrom/busTo は y=0 のためここで決める。 */
const BUS_ALTITUDE = 300;
/** バスがマップを横切る時間（秒）。 */
const BUS_DURATION = 25;
/** グライダー降下速度（m/s）。 */
const GLIDE_FALL_SPEED = 12;
/** グライダー前進速度（m/s）。 */
const GLIDE_FORWARD_SPEED = 8;
/** 歩行速度（m/s）。 */
const WALK_SPEED = 6;
/** ダッシュ速度（m/s）。 */
const SPRINT_SPEED = 9;
/** ジャンプ初速（m/s）。重力 -25m/s^2 で約 1.6m 跳ぶ。 */
const JUMP_SPEED = 9;
/** 重力（m/s^2）。 */
const GRAVITY = -25;
/** マップの移動可能範囲（|x|,|z| <= 990）。 */
const MAP_BOUND = 990;
/** ルート拾得半径（m）。 */
const PICKUP_RADIUS = 2.5;
/** つるはしの射程（m）。 */
const HARVEST_RANGE = 3;
/** つるはしのクールダウン（秒）。収穫と近接攻撃で同じ値を使う。 */
const HARVEST_COOLDOWN = 0.8;
/** つるはし近接攻撃のダメージ。 */
const PICKAXE_MELEE_DAMAGE = 20;
/** つるはし近接攻撃の射程（m）。 */
const PICKAXE_MELEE_RANGE = 3;
/** つるはし近接攻撃の正面判定（60°幅 → cos30°）。 */
const PICKAXE_MELEE_CONE_COS = Math.cos(Math.PI / 6);
/** 射線の最大到達距離（m）。 */
const MAX_SHOT_DIST = 400;
/** ファイターの当たり半径（m）。拡散で広がる。 */
const FIGHTER_HIT_RADIUS = 0.7;
/** 建築ピースの当たり半径（m、簡易球判定）。 */
const PIECE_HIT_RADIUS = 2.8;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** yaw=0 で -Z が前。build 班と共有する前方ベクトル。 */
function forwardOf(yaw: number): { x: number; z: number } {
  return { x: -Math.sin(yaw), z: -Math.cos(yaw) };
}

function rightOf(yaw: number): { x: number; z: number } {
  return { x: Math.cos(yaw), z: -Math.sin(yaw) };
}

function defaultInput(): Input {
  return {
    moveX: 0,
    moveZ: 0,
    yaw: 0,
    pitch: 0,
    firing: false,
    jump: false,
    sprint: false,
    reload: false,
    slot: 0,
    toggleBuild: false,
    buildPiece: null,
    buildMaterial: null,
    placeBuild: false,
    harvest: false,
    useHeal: false,
  };
}

function allFighters(state: GameState): FighterState[] {
  return [state.player, ...state.bots];
}

/**
 * phase の終了判定。updateGame 内では早期 return で phase が
 * "bus" | "playing" に絞り込まれるため、直接比較すると TS2367 になる。
 * 関数経由なら絞り込みが及ばず、実行時の変更（handleDeath による ended 化）
 * を正しく読める。
 */
function isEnded(state: GameState): boolean {
  return state.phase === "ended";
}

/** 文字列の簡易ハッシュ（ボットごとの降下タイミング決め用）。 */
function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967296;
}

/** ボットがバスから降りる busT（0.05..0.95）。id から決定的に決める。 */
function botDropT(bot: FighterState): number {
  // FNV ハッシュをそのまま使うと短い id（"bot-0" 等）で偏るため、
  // mulberry32 に通して一様に散らす。
  const rng = mulberry32(Math.floor(hashString(bot.id) * 4294967296));
  return 0.05 + rng() * 0.9;
}

const RARITIES: Rarity[] = ["common", "uncommon", "rare", "epic", "legendary"];

function randomRarity(rng: () => number): Rarity {
  const r = rng();
  if (r < 0.5) return "common";
  if (r < 0.75) return "uncommon";
  if (r < 0.9) return "rare";
  if (r < 0.97) return "epic";
  return "legendary";
}

/** レア度を 1 段上げる（宝箱用）。レジェンドはそのまま。 */
function bumpRarity(r: Rarity): Rarity {
  const i = RARITIES.indexOf(r);
  return RARITIES[Math.min(i + 1, RARITIES.length - 1)];
}

const AMMO_AMOUNTS: Record<string, number> = {
  light: 30,
  medium: 30,
  heavy: 12,
  shells: 12,
};

const HEAL_AMOUNTS: Record<HealKind, number> = {
  bandage: 3,
  medkit: 1,
  shield: 1,
  minis: 2,
};

function makeLootForSpot(
  state: GameState,
  pos: Vec3,
  rng: () => number,
  fromChest: boolean,
): LootItem {
  const rarity = fromChest
    ? bumpRarity(randomRarity(rng))
    : randomRarity(rng);
  const roll = rng();
  const id = state.nextId++;
  if (roll < 0.6) {
    // 武器 60%
    const ofRarity = WEAPONS.filter((w) => w.rarity === rarity);
    const pool = ofRarity.length > 0 ? ofRarity : WEAPONS;
    const def = pool[Math.floor(rng() * pool.length)];
    return {
      id,
      kind: "weapon",
      weaponDefId: def.id,
      amount: 1,
      rarity: def.rarity,
      pos: { ...pos },
      fromChest,
    };
  }
  if (roll < 0.8) {
    // 弾薬 20%
    const types = ["light", "medium", "heavy", "shells"] as const;
    const ammoType = types[Math.floor(rng() * types.length)];
    return {
      id,
      kind: "ammo",
      ammoType,
      amount: AMMO_AMOUNTS[ammoType],
      rarity,
      pos: { ...pos },
      fromChest,
    };
  }
  if (roll < 0.95) {
    // 回復 15%
    const kinds: HealKind[] = ["bandage", "medkit", "shield", "minis"];
    const healKind = kinds[Math.floor(rng() * kinds.length)];
    return {
      id,
      kind: "heal",
      healKind,
      amount: HEAL_AMOUNTS[healKind],
      rarity,
      pos: { ...pos },
      fromChest,
    };
  }
  // 素材 5%（LootItem に素材種別が無いため木材として扱う。拾得時も木材に加算）
  return {
    id,
    kind: "material",
    amount: 30,
    rarity,
    pos: { ...pos },
    fromChest,
  };
}

function makePlayer(busFrom: Vec3): FighterState {
  return {
    id: "player",
    name: "あなた",
    isBot: false,
    skill: 0,
    pos: { x: busFrom.x, y: BUS_ALTITUDE, z: busFrom.z },
    yaw: 0,
    hp: 100,
    shield: 0,
    alive: true,
    kills: 0,
    grounded: false,
    vy: 0,
    slots: [null, null, null, null, null],
    currentSlot: 0,
    materials: { wood: 0, brick: 0, metal: 0 },
    ammo: { light: 0, medium: 0, heavy: 0, shells: 0 },
    heals: {},
    buildMode: false,
    selectedPiece: "wall",
    selectedMaterial: "wood",
    healingLeft: 0,
    healingKind: null,
    input: defaultInput(),
    gliding: false,
    lastDamagedAt: 0,
  };
}

export function createGame(seed: number = Date.now()): GameState {
  const rng = mulberry32(seed);
  const world = createWorld(seed);
  const busPos: Vec3 = { x: world.busFrom.x, y: BUS_ALTITUDE, z: world.busFrom.z };

  const state: GameState = {
    seed,
    time: 0,
    phase: "lobby",
    world,
    player: makePlayer(world.busFrom),
    bots: [],
    pieces: [],
    loot: [],
    storm: {
      center: { x: 0, y: 0, z: 0 },
      radius: 1000,
      targetCenter: { x: 0, y: 0, z: 0 },
      targetRadius: 1000,
      phaseIndex: 0,
      timer: 0,
      state: "waiting",
    },
    killFeed: [],
    winnerId: null,
    busPos,
    busT: 0,
    nextId: 1,
    stats: { kills: 0, placement: 0, survivalTime: 0, damageDealt: 0 },
  };

  // ボット 99 人。バスに乗った状態で開始する。
  const bots = createBots(99, rng);
  for (const b of bots) {
    b.pos = { x: world.busFrom.x, y: BUS_ALTITUDE, z: world.busFrom.z };
    b.grounded = false;
    b.gliding = false;
    b.vy = 0;
    if (!b.input) b.input = defaultInput();
  }
  state.bots = bots;

  // ルート配置：地面スポット 70 点＋宝箱スポット（あれば。無ければ 5 点に 1 点を宝箱扱い）。
  const chestSpots = (
    world as unknown as { chestSpots?: Vec3[] }
  ).chestSpots;
  const chestSet = new Set<string>();
  if (chestSpots && chestSpots.length > 0) {
    for (const p of chestSpots) {
      chestSet.add(`${p.x},${p.z}`);
      state.loot.push(makeLootForSpot(state, p, rng, true));
    }
  }
  for (let i = 0; i < world.lootSpots.length; i++) {
    const spot = world.lootSpots[i];
    const isChest =
      chestSpots && chestSpots.length > 0
        ? chestSet.has(`${spot.x},${spot.z}`)
        : i % 5 === 0;
    state.loot.push(makeLootForSpot(state, spot, rng, isChest));
  }

  return state;
}

export function startBus(state: GameState): void {
  state.phase = "bus";
  state.busT = 0;
  state.busPos = {
    x: state.world.busFrom.x,
    y: BUS_ALTITUDE,
    z: state.world.busFrom.z,
  };
  for (const f of allFighters(state)) {
    if (!f.alive) continue;
    f.pos = { ...state.busPos };
    f.gliding = false;
    f.grounded = false;
    f.vy = 0;
  }
}

export function dropPlayer(state: GameState): void {
  if (state.phase !== "bus") return;
  const p = state.player;
  if (!p.alive || p.gliding) return;
  p.gliding = true;
  p.grounded = false;
  p.vy = 0;
  // phase は 'bus' のまま。着地したら updateGame が 'playing' にする。
}

export function getStormPhases(): StormPhase[] {
  return [
    { waitTime: 60, shrinkTime: 60, damage: 1, radiusFactor: 0.6 },
    { waitTime: 45, shrinkTime: 45, damage: 2, radiusFactor: 0.4 },
    { waitTime: 30, shrinkTime: 30, damage: 5, radiusFactor: 0.25 },
    { waitTime: 25, shrinkTime: 25, damage: 10, radiusFactor: 0.12 },
    { waitTime: 20, shrinkTime: 20, damage: 15, radiusFactor: 0.05 },
    { waitTime: 15, shrinkTime: 15, damage: 20, radiusFactor: 0.0 },
  ];
}

export function aliveCount(state: GameState): number {
  let n = state.player.alive ? 1 : 0;
  for (const b of state.bots) if (b.alive) n++;
  return n;
}

export function loadSavedStats(): SavedStats {
  const fallback: SavedStats = {
    wins: 0,
    matches: 0,
    kills: 0,
    bestPlacement: 0,
  };
  try {
    if (typeof localStorage === "undefined") return fallback;
    const raw = localStorage.getItem(STATS_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<SavedStats>;
    return {
      wins: Math.max(0, Math.floor(parsed.wins ?? 0)),
      matches: Math.max(0, Math.floor(parsed.matches ?? 0)),
      kills: Math.max(0, Math.floor(parsed.kills ?? 0)),
      bestPlacement: Math.max(0, Math.floor(parsed.bestPlacement ?? 0)),
    };
  } catch {
    return fallback;
  }
}

export function saveMatchResult(
  won: boolean,
  kills: number,
  placement: number,
): SavedStats {
  const stats = loadSavedStats();
  stats.matches += 1;
  if (won) stats.wins += 1;
  stats.kills += Math.max(0, Math.floor(kills));
  if (placement > 0) {
    stats.bestPlacement =
      stats.bestPlacement === 0
        ? placement
        : Math.min(stats.bestPlacement, placement);
  }
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(STATS_KEY, JSON.stringify(stats));
    }
  } catch {
    // SSR / ストレージ不可のときは無視する。
  }
  return stats;
}

// ---- 内部処理 ----

/** 倒れたファイターの後処理：武器ドロップ・キルフィード・勝敗判定。 */
function handleDeath(
  state: GameState,
  victim: FighterState,
  killer: FighterState | null,
  weaponName: string,
): void {
  victim.hp = 0;
  victim.alive = false;
  victim.gliding = false;
  victim.grounded = true;
  victim.vy = 0;
  victim.healingLeft = 0;
  victim.healingKind = null;
  // 持っていた武器を全てその場にドロップする。
  for (const inst of victim.slots) {
    if (!inst) continue;
    let rarity: Rarity = "common";
    try {
      rarity = getWeapon(inst.defId).rarity;
    } catch {
      rarity = "common";
    }
    state.loot.push({
      id: state.nextId++,
      kind: "weapon",
      weaponDefId: inst.defId,
      amount: 1,
      rarity,
      pos: { x: victim.pos.x, y: victim.pos.y + 0.5, z: victim.pos.z },
      fromChest: false,
    });
  }
  victim.slots = [null, null, null, null, null];
  if (state.phase === "ended") return;
  state.killFeed.push({
    killer: killer ? killer.name : "ストーム",
    victim: victim.name,
    weaponName,
    at: state.time,
  });
  if (state.killFeed.length > 20) {
    state.killFeed.splice(0, state.killFeed.length - 20);
  }
  if (killer) {
    killer.kills += 1;
    if (killer === state.player) state.stats.kills += 1;
  }
  if (victim === state.player) {
    // プレイヤーが死んだらその時点で終了。順位 = 生存者数 + 1。
    const placement = aliveCount(state) + 1;
    state.stats.placement = placement;
    state.phase = "ended";
    saveMatchResult(false, state.stats.kills, placement);
    return;
  }
  if (aliveCount(state) === 1) {
    const winner = allFighters(state).find((f) => f.alive);
    if (winner) {
      state.winnerId = winner.id;
      state.phase = "ended";
      const won = winner === state.player;
      state.stats.placement = won ? 1 : aliveCount(state) + 1;
      saveMatchResult(won, state.stats.kills, state.stats.placement);
    }
  }
}

/** バス移動と自動降下。バスが飛んでいる間だけ進む。 */
function stepBus(state: GameState, dt: number): void {
  const riders = allFighters(state).filter(
    (f) =>
      f.alive &&
      !f.gliding &&
      !f.grounded &&
      f.pos.y >= BUS_ALTITUDE - 100,
  );
  if (state.busT >= 1 && riders.length === 0) return;
  if (state.phase !== "bus" && riders.length === 0) return;
  state.busT = Math.min(1, state.busT + dt / BUS_DURATION);
  const t = state.busT;
  state.busPos = {
    x: lerp(state.world.busFrom.x, state.world.busTo.x, t),
    y: BUS_ALTITUDE,
    z: lerp(state.world.busFrom.z, state.world.busTo.z, t),
  };
  for (const f of riders) {
    // ボットは busT に応じたランダムなタイミングで自動降下する。
    if (f.isBot && t >= botDropT(f)) {
      f.gliding = true;
      f.grounded = false;
      f.vy = 0;
      continue;
    }
    f.pos.x = state.busPos.x;
    f.pos.y = state.busPos.y;
    f.pos.z = state.busPos.z;
    f.vy = 0;
  }
  if (state.busT >= 1) {
    // バス終端：残っている者は全員グライダーで降りる。
    for (const f of allFighters(state)) {
      if (f.alive && !f.gliding && !f.grounded) {
        f.gliding = true;
        f.grounded = false;
      }
    }
  }
}

/** グライダー降下：落下 12m/s・前進 8m/s。着地で gliding=false。 */
function stepGliding(state: GameState, f: FighterState, dt: number): void {
  const fw = forwardOf(f.yaw);
  f.pos.x = clamp(f.pos.x + fw.x * GLIDE_FORWARD_SPEED * dt, -MAP_BOUND, MAP_BOUND);
  f.pos.z = clamp(f.pos.z + fw.z * GLIDE_FORWARD_SPEED * dt, -MAP_BOUND, MAP_BOUND);
  f.pos.y -= GLIDE_FALL_SPEED * dt;
  const groundY = state.world.heightAt(f.pos.x, f.pos.z);
  if (f.pos.y <= groundY) {
    f.pos.y = groundY;
    f.gliding = false;
    f.grounded = true;
    f.vy = 0;
    if (f === state.player && state.phase === "bus") {
      state.phase = "playing";
    }
  }
}

/** 地上移動：input に基づく歩行・ダッシュ・ジャンプ・重力。地形に沿う。 */
function stepMovement(state: GameState, f: FighterState, dt: number): void {
  // バスに乗っている間は重力を適用しない（位置は stepBus が追従させる）。
  if (!f.grounded && f.pos.y >= BUS_ALTITUDE - 100) return;
  const input = f.input;
  f.yaw = input.yaw;
  if (input.slot >= 1 && input.slot <= 5) {
    f.currentSlot = input.slot - 1;
  }
  if (input.buildPiece) f.selectedPiece = input.buildPiece;
  if (input.buildMaterial) f.selectedMaterial = input.buildMaterial;
  if (input.toggleBuild) f.buildMode = !f.buildMode;

  let mx = clamp(input.moveX, -1, 1);
  let mz = clamp(input.moveZ, -1, 1);
  const len = Math.hypot(mx, mz);
  if (len > 1) {
    mx /= len;
    mz /= len;
  }
  const speed = input.sprint ? SPRINT_SPEED : WALK_SPEED;
  const fw = forwardOf(f.yaw);
  const rt = rightOf(f.yaw);
  f.pos.x = clamp(
    f.pos.x + (rt.x * mx + fw.x * mz) * speed * dt,
    -MAP_BOUND,
    MAP_BOUND,
  );
  f.pos.z = clamp(
    f.pos.z + (rt.z * mx + fw.z * mz) * speed * dt,
    -MAP_BOUND,
    MAP_BOUND,
  );
  const groundY = state.world.heightAt(f.pos.x, f.pos.z);
  if (f.grounded) {
    f.pos.y = groundY;
    if (input.jump) {
      f.vy = JUMP_SPEED;
      f.grounded = false;
    }
  } else {
    f.vy += GRAVITY * dt;
    f.pos.y += f.vy * dt;
    if (f.pos.y <= groundY) {
      f.pos.y = groundY;
      f.grounded = true;
      f.vy = 0;
    }
  }
}

function currentWeapon(f: FighterState): {
  inst: NonNullable<FighterState["slots"][number]>;
  def: WeaponDef;
} | null {
  const inst = f.slots[f.currentSlot];
  if (!inst) return null;
  return { inst, def: getWeapon(inst.defId) };
}

/** リロード完了処理：リロード期限が来ていたらマガジンへ補充する。 */
function completeReloadIfDue(state: GameState, f: FighterState): void {
  const w = currentWeapon(f);
  if (!w) return;
  const { inst, def } = w;
  if (inst.reloadingUntil > 0 && state.time >= inst.reloadingUntil) {
    const need = def.magSize - inst.ammoInMag;
    const take = Math.min(need, f.ammo[def.ammoType] ?? 0);
    inst.ammoInMag += take;
    f.ammo[def.ammoType] -= take;
    inst.reloadingUntil = 0;
  }
}

function startReload(state: GameState, f: FighterState): void {
  const w = currentWeapon(f);
  if (!w) return;
  const { inst, def } = w;
  if (inst.reloadingUntil > 0) return;
  if (inst.ammoInMag >= def.magSize) return;
  if ((f.ammo[def.ammoType] ?? 0) <= 0) return;
  inst.reloadingUntil = state.time + def.reloadTime;
}

/** 視線方向（yaw/pitch）から単位ベクトルを作る。 */
function aimDir(yaw: number, pitch: number): Vec3 {
  const cp = Math.cos(pitch);
  return {
    x: -Math.sin(yaw) * cp,
    y: Math.sin(pitch),
    z: -Math.cos(yaw) * cp,
  };
}

/**
 * レイとファイター（中心 pos.y+1.0、半径 0.7＋拡散）の交差判定。
 * 狙った方向の直線上で最も近い敵を探すためのもの。
 */
function rayHitFighter(
  origin: Vec3,
  dir: Vec3,
  target: FighterState,
  spread: number,
): { t: number; dist: number } | null {
  const cx = target.pos.x;
  const cy = target.pos.y + 1.0;
  const cz = target.pos.z;
  const tx = cx - origin.x;
  const ty = cy - origin.y;
  const tz = cz - origin.z;
  const t = tx * dir.x + ty * dir.y + tz * dir.z;
  if (t < 0 || t > MAX_SHOT_DIST) return null;
  const px = origin.x + dir.x * t - cx;
  const py = origin.y + dir.y * t - cy;
  const pz = origin.z + dir.z * t - cz;
  const perp = Math.hypot(px, py, pz);
  const radius = FIGHTER_HIT_RADIUS + spread * t;
  if (perp > radius) return null;
  return { t, dist: Math.hypot(tx, ty, tz) };
}

/** レイと建築ピース（中心 gx*4, level*4+2, gz*4、半径 2.8）の交差判定。 */
function rayHitPiece(
  origin: Vec3,
  dir: Vec3,
  gx: number,
  gz: number,
  level: number,
  spread: number,
): { t: number } | null {
  const cx = gx * 4;
  const cy = level * 4 + 2;
  const cz = gz * 4;
  const tx = cx - origin.x;
  const ty = cy - origin.y;
  const tz = cz - origin.z;
  const t = tx * dir.x + ty * dir.y + tz * dir.z;
  if (t < 0 || t > MAX_SHOT_DIST) return null;
  const px = origin.x + dir.x * t - cx;
  const py = origin.y + dir.y * t - cy;
  const pz = origin.z + dir.z * t - cz;
  const perp = Math.hypot(px, py, pz);
  if (perp > PIECE_HIT_RADIUS + spread * t) return null;
  return { t };
}

/** 1 ペレット分の発射：最も近い敵かピースに当てる。 */
function firePellet(
  state: GameState,
  shooter: FighterState,
  def: WeaponDef,
  dir: Vec3,
): void {
  const origin: Vec3 = {
    x: shooter.pos.x,
    y: shooter.pos.y + 1.5,
    z: shooter.pos.z,
  };
  let bestTarget: FighterState | null = null;
  let bestT = Infinity;
  let bestDist = 0;
  for (const target of allFighters(state)) {
    if (target === shooter || !target.alive) continue;
    const hit = rayHitFighter(origin, dir, target, def.spread);
    if (hit && hit.t < bestT) {
      bestTarget = target;
      bestT = hit.t;
      bestDist = hit.dist;
    }
  }
  // 建築ピースが敵より手前にあれば弾を遮る。
  let bestPieceId = -1;
  let bestPieceT = Infinity;
  for (const piece of state.pieces) {
    const hit = rayHitPiece(origin, dir, piece.gx, piece.gz, piece.level, def.spread);
    if (hit && hit.t < bestPieceT) {
      bestPieceId = piece.id;
      bestPieceT = hit.t;
    }
  }
  if (bestPieceId !== -1 && bestPieceT < bestT) {
    damagePiece(state, bestPieceId, damageAtDistance(def, bestPieceT));
    return;
  }
  if (!bestTarget) return;
  // ヘッドショットは確率による簡易判定（スナイパー 30%、他 20%）。
  const headshotChance = def.kind === "sniper" ? 0.3 : 0.2;
  const isHeadshot = Math.random() < headshotChance;
  const dealt = applyHit(
    bestTarget,
    damageAtDistance(def, bestDist),
    isHeadshot,
    def.headshotMult,
  );
  bestTarget.lastDamagedAt = state.time;
  if (shooter === state.player) state.stats.damageDealt += dealt;
  if (!bestTarget.alive) {
    handleDeath(state, bestTarget, shooter, def.name);
  }
}

/** つるはし近接攻撃のクールダウン（収穫とは別系統のタイマー）。 */
const pickaxeCooldown = new WeakMap<FighterState, number>();

/**
 * つるはし近接攻撃：武器を1つも持たないファイターが input.firing のとき、
 * 前方 3m・正面 60°以内で最も近い敵に 20 ダメージを与える（applyHit 経由）。
 * クールダウン 0.8 秒（収穫と同じ値だがタイマーは別系統で互いに邪魔しない）。
 * 敵がいなければ代わりに正面 3m 以内の建築ピースに 20 ダメージを与える。
 */
function tryPickaxeAttack(state: GameState, f: FighterState): void {
  if (!f.input.firing) return;
  const readyAt = pickaxeCooldown.get(f) ?? 0;
  if (state.time < readyAt) return;
  // 振る（当たっても外れてもクールダウンに入る）。
  pickaxeCooldown.set(f, state.time + HARVEST_COOLDOWN);
  const fw = forwardOf(f.yaw);
  const inCone = (dx: number, dz: number, d: number): boolean =>
    d <= 0.0001 || (dx * fw.x + dz * fw.z) / d >= PICKAXE_MELEE_CONE_COS;
  let best: FighterState | null = null;
  let bestD = Infinity;
  for (const target of allFighters(state)) {
    if (target === f || !target.alive) continue;
    const dx = target.pos.x - f.pos.x;
    const dz = target.pos.z - f.pos.z;
    const d = Math.hypot(dx, dz);
    if (d > PICKAXE_MELEE_RANGE || d >= bestD || !inCone(dx, dz, d)) continue;
    best = target;
    bestD = d;
  }
  if (best) {
    const dealt = applyHit(best, PICKAXE_MELEE_DAMAGE, false, 1);
    best.lastDamagedAt = state.time;
    if (f === state.player) state.stats.damageDealt += dealt;
    if (!best.alive) handleDeath(state, best, f, "つるはし");
    return;
  }
  // 敵がいなければ正面の建築ピースを壊す（壁に隣接していれば届く）。
  let bestPieceId = -1;
  let bestPieceD = Infinity;
  for (const piece of state.pieces) {
    const dx = piece.gx * 4 - f.pos.x;
    const dz = piece.gz * 4 - f.pos.z;
    const d = Math.hypot(dx, dz);
    if (d > PICKAXE_MELEE_RANGE || d >= bestPieceD || !inCone(dx, dz, d)) continue;
    bestPieceId = piece.id;
    bestPieceD = d;
  }
  if (bestPieceId !== -1) {
    damagePiece(state, bestPieceId, PICKAXE_MELEE_DAMAGE);
  }
}

/** 武器発射：連射間隔・残弾・リロードを満たす場合に撃つ。 */
function tryFire(state: GameState, f: FighterState): void {
  const w = currentWeapon(f);
  if (!w) {
    // 武器を1つも持たないときだけつるはし近接攻撃に入る。
    tryPickaxeAttack(state, f);
    return;
  }
  const { inst, def } = w;
  if (inst.reloadingUntil > 0) return;
  if (inst.ammoInMag <= 0) {
    startReload(state, f);
    return;
  }
  if (f.input.reload) {
    startReload(state, f);
    return;
  }
  if (!f.input.firing) return;
  if (state.time - inst.lastShotAt < 1 / def.fireRate) return;
  inst.ammoInMag -= 1;
  inst.lastShotAt = state.time;
  for (let p = 0; p < def.pellets; p++) {
    // ペレットごとに拡散の範囲で狙いをずらす。
    const yawJ =
      f.input.yaw + (Math.random() * 2 - 1) * def.spread * 2;
    const pitchJ =
      f.input.pitch + (Math.random() * 2 - 1) * def.spread * 2;
    firePellet(state, f, def, aimDir(yawJ, pitchJ));
    if (state.phase === "ended") return;
  }
  if (inst.ammoInMag <= 0) startReload(state, f);
}

/** つるはし収穫：前方 3m 以内の prop から素材を得る（0.8 秒クールダウン）。 */
const harvestCooldown = new WeakMap<FighterState, number>();

function tryHarvest(state: GameState, f: FighterState): void {
  if (!f.input.harvest) return;
  const until = harvestCooldown.get(f) ?? 0;
  if (state.time < until) return;
  const fw = forwardOf(f.yaw);
  let best: Prop | null = null;
  let bestD = HARVEST_RANGE;
  for (const p of state.world.props) {
    const dx = p.x - f.pos.x;
    const dz = p.z - f.pos.z;
    const d = Math.hypot(dx, dz);
    if (d > HARVEST_RANGE || d >= bestD) continue;
    if (dx * fw.x + dz * fw.z <= 0) continue;
    best = p;
    bestD = d;
  }
  if (!best) return;
  const got = harvestFrom(best);
  if (!got) return;
  f.materials[got.material] =
    (f.materials[got.material] ?? 0) + got.amount;
  harvestCooldown.set(f, state.time + HARVEST_COOLDOWN);
}

/** 回復アイテムの選択：体力優先、無ければシールド。 */
function pickHealKind(f: FighterState): HealKind | null {
  if (f.hp < 100) {
    if ((f.heals.medkit ?? 0) > 0) return "medkit";
    if ((f.heals.bandage ?? 0) > 0) return "bandage";
  }
  if (f.shield < 100) {
    if ((f.heals.shield ?? 0) > 0) return "shield";
    if ((f.heals.minis ?? 0) > 0) return "minis";
  }
  return null;
}

function stepHeal(state: GameState, f: FighterState, dt: number): void {
  if (f.input.useHeal && f.healingLeft <= 0) {
    const kind = pickHealKind(f);
    if (kind) startHeal(f, kind);
  }
  updateHeal(f, dt);
}

/** ルート拾得：半径 2.5m 以内を自動拾得する。 */
function stepPickups(state: GameState): void {
  if (state.loot.length === 0) return;
  const snapshot = [...state.loot];
  const taken = new Set<number>();
  for (const f of allFighters(state)) {
    if (!f.alive || f.gliding) continue;
    for (const item of snapshot) {
      if (taken.has(item.id)) continue;
      const dx = item.pos.x - f.pos.x;
      const dz = item.pos.z - f.pos.z;
      if (dx * dx + dz * dz > PICKUP_RADIUS * PICKUP_RADIUS) continue;
      if (pickUp(state, f, item)) taken.add(item.id);
    }
  }
  if (taken.size > 0) {
    state.loot = state.loot.filter((l) => !taken.has(l.id));
  }
}

function pickUp(state: GameState, f: FighterState, item: LootItem): boolean {
  switch (item.kind) {
    case "weapon": {
      if (!item.weaponDefId) return false;
      const inst = createWeaponInstance(item.weaponDefId);
      const empty = f.slots.findIndex((s) => s === null);
      if (empty !== -1) {
        f.slots[empty] = inst;
        return true;
      }
      // 満杯なら現在の武器と交換し、古い武器をその場に落とす。
      const cur = f.slots[f.currentSlot];
      if (cur) {
        let rarity: Rarity = "common";
        try {
          rarity = getWeapon(cur.defId).rarity;
        } catch {
          rarity = "common";
        }
        state.loot.push({
          id: state.nextId++,
          kind: "weapon",
          weaponDefId: cur.defId,
          amount: 1,
          rarity,
          pos: { x: f.pos.x, y: f.pos.y + 0.5, z: f.pos.z },
          fromChest: false,
        });
      }
      f.slots[f.currentSlot] = inst;
      return true;
    }
    case "ammo": {
      if (!item.ammoType) return false;
      f.ammo[item.ammoType] = (f.ammo[item.ammoType] ?? 0) + item.amount;
      return true;
    }
    case "heal": {
      if (!item.healKind) return false;
      const def = HEALS.find((h) => h.id === item.healKind);
      if (!def) return false;
      const cur = f.heals[item.healKind] ?? 0;
      f.heals[item.healKind] = Math.min(def.maxStack, cur + item.amount);
      return true;
    }
    case "material": {
      // LootItem に素材種別が無いため木材に加算する（作成時も木材扱い）。
      f.materials.wood = (f.materials.wood ?? 0) + item.amount;
      return true;
    }
  }
}

/** ストーム：待機→縮小→次フェーズ。円外に毎秒ダメージ。 */
function stepStorm(state: GameState, dt: number): void {
  const phases = getStormPhases();
  const s = state.storm;
  if (s.state === "done" || s.phaseIndex >= phases.length) {
    s.state = "done";
    applyStormDamage(state, phases[phases.length - 1].damage, dt);
    return;
  }
  const ph = phases[s.phaseIndex];
  s.timer += dt;
  if (s.state === "waiting") {
    if (s.timer >= ph.waitTime) {
      s.state = "shrinking";
      s.timer = 0;
      s.targetRadius = 1000 * ph.radiusFactor;
      // 縮小後の中心は現在の円内のランダムな点（半径の 30% 以内）。
      const ang = Math.random() * Math.PI * 2;
      const dist = Math.random() * 0.3 * s.radius;
      s.targetCenter = {
        x: clamp(s.center.x + Math.cos(ang) * dist, -MAP_BOUND, MAP_BOUND),
        y: 0,
        z: clamp(s.center.z + Math.sin(ang) * dist, -MAP_BOUND, MAP_BOUND),
      };
    }
  } else if (s.state === "shrinking") {
    const remaining = Math.max(ph.shrinkTime - s.timer, 0.0001);
    const k = Math.min(dt / remaining, 1);
    s.center.x += (s.targetCenter.x - s.center.x) * k;
    s.center.z += (s.targetCenter.z - s.center.z) * k;
    s.radius += (s.targetRadius - s.radius) * k;
    if (s.timer >= ph.shrinkTime) {
      s.center = { ...s.targetCenter };
      s.radius = s.targetRadius;
      s.timer = 0;
      s.phaseIndex += 1;
      s.state = s.phaseIndex >= phases.length ? "done" : "waiting";
    }
  }
  applyStormDamage(state, ph.damage, dt);
}

function applyStormDamage(state: GameState, dps: number, dt: number): void {
  if (dps <= 0 || dt <= 0) return;
  for (const f of allFighters(state)) {
    if (!f.alive) continue;
    const dx = f.pos.x - state.storm.center.x;
    const dz = f.pos.z - state.storm.center.z;
    if (Math.hypot(dx, dz) <= state.storm.radius) continue;
    const dmg = dps * dt;
    const shieldTaken = Math.min(f.shield, dmg);
    f.shield -= shieldTaken;
    f.hp -= dmg - shieldTaken;
    f.lastDamagedAt = state.time;
    if (f.hp <= 0) {
      f.hp = 0;
      f.alive = false;
      handleDeath(state, f, null, "ストーム");
      if (state.phase === "ended") return;
    }
  }
}

export function updateGame(state: GameState, dt: number): void {
  if (state.phase === "lobby" || state.phase === "ended") return;
  const step = clamp(dt, 0, 0.1);
  if (step <= 0) return;
  state.time += step;

  // バス移動と自動降下（ボットは busT に応じてランダム降下）。
  stepBus(state, step);

  // グライダー降下。
  for (const f of allFighters(state)) {
    if (f.alive && f.gliding) stepGliding(state, f, step);
  }

  // 移動（歩行・ダッシュ・ジャンプ・重力）。
  for (const f of allFighters(state)) {
    if (f.alive && !f.gliding) stepMovement(state, f, step);
  }

  // リロード完了・武器発射。
  for (const f of allFighters(state)) {
    if (!f.alive || f.gliding) continue;
    completeReloadIfDue(state, f);
    tryFire(state, f);
    if (isEnded(state)) break;
  }
  if (isEnded(state)) {
    state.stats.survivalTime = state.time;
    return;
  }

  // 建築。
  for (const f of allFighters(state)) {
    if (!f.alive || f.gliding || !f.input.placeBuild) continue;
    const type = f.input.buildPiece ?? f.selectedPiece;
    if (canPlacePiece(state, f, type)) placePiece(state, f, type);
  }

  // つるはし収穫。
  for (const f of allFighters(state)) {
    if (f.alive && !f.gliding) tryHarvest(state, f);
  }

  // 回復。
  for (const f of allFighters(state)) {
    if (f.alive && !f.gliding) stepHeal(state, f, step);
  }

  // ルート拾得。
  stepPickups(state);

  // ストーム（playing 中のみ進行）。
  if (state.phase === "playing") stepStorm(state, step);
  if (isEnded(state)) {
    state.stats.survivalTime = state.time;
    return;
  }

  // ボット更新（AI が次のフレーム用の input を書き込む）。
  updateBots(state, step);

  state.stats.survivalTime = state.time;
  if (state.player.alive) state.stats.placement = aliveCount(state);

  // 勝利判定：残り 1 人になったら終了。
  if (state.phase === "playing" && aliveCount(state) === 1) {
    const winner = allFighters(state).find((f) => f.alive);
    if (winner) {
      state.winnerId = winner.id;
      state.phase = "ended";
      const won = winner === state.player;
      state.stats.placement = won ? 1 : aliveCount(state) + 1;
      saveMatchResult(won, state.stats.kills, state.stats.placement);
    }
  }
}
