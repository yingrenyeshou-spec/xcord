// フォートナイト（3Dバトルロイヤル）の共有型定義・モジュール間契約。
// 全モジュール（terrain / combat / build / bots / engine / audio / FortniteGame）は
// このファイルの型と、各モジュールに課した関数シグネチャに沿うこと。
// 座標系: X/Z が水平面、Y が上。マップは 2000x2000（中心 0,0、半辺 1000）。

export type Vec3 = { x: number; y: number; z: number };

/** 決定的な乱数（seed 固定で同じマップになる）。 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type Rarity = "common" | "uncommon" | "rare" | "epic" | "legendary";
export const RARITY_COLORS: Record<Rarity, string> = {
  common: "#9e9e9e",
  uncommon: "#4caf50",
  rare: "#2196f3",
  epic: "#9c27b0",
  legendary: "#ff9800",
};
export const RARITY_LABELS: Record<Rarity, string> = {
  common: "コモン",
  uncommon: "アンコモン",
  rare: "レア",
  epic: "エピック",
  legendary: "レジェンド",
};

export type WeaponKind = "ar" | "shotgun" | "smg" | "sniper" | "pistol";
export type AmmoType = "light" | "medium" | "heavy" | "shells";

export interface WeaponDef {
  id: string;
  name: string;
  kind: WeaponKind;
  rarity: Rarity;
  /** 1発（ショットガンは1ペレット）のダメージ。 */
  damage: number;
  headshotMult: number;
  /** 発/秒。 */
  fireRate: number;
  magSize: number;
  reloadTime: number;
  /** この距離までは減衰なし（m）。 */
  range: number;
  /** 拡散（ラジアン）。 */
  spread: number;
  auto: boolean;
  ammoType: AmmoType;
  /** ショットガンのペレット数（他は1）。 */
  pellets: number;
  /** 弾速の目安（m/s、トレーサー演出用）。 */
  bulletSpeed: number;
}

export interface WeaponInst {
  defId: string;
  ammoInMag: number;
  /** 最後に撃った時刻（ゲーム内秒）。連射間隔の管理用。 */
  lastShotAt: number;
  reloadingUntil: number;
}

export type HealKind = "bandage" | "medkit" | "shield" | "minis";
export interface HealDef {
  id: HealKind;
  name: string;
  /** 回復量（体力 or シールド）。 */
  amount: number;
  /** 使用時間（秒）。 */
  useTime: number;
  target: "hp" | "shield";
  maxStack: number;
}

export type BuildMaterial = "wood" | "brick" | "metal";
export const MATERIAL_HP: Record<BuildMaterial, number> = {
  wood: 150,
  brick: 300,
  metal: 500,
};
export const MATERIAL_LABELS: Record<BuildMaterial, string> = {
  wood: "木材",
  brick: "レンガ",
  metal: "鉄",
};
export const BUILD_COST = 10;

export type BuildPieceType = "wall" | "floor" | "stair" | "roof";
export interface BuildPiece {
  id: number;
  type: BuildPieceType;
  material: BuildMaterial;
  /** グリッド座標（1セル=4m）。 */
  gx: number;
  gz: number;
  /** 高さ段（1段=4m）。 */
  level: number;
  hp: number;
  maxHp: number;
  ownerId: string;
}

export interface LootItem {
  id: number;
  kind: "weapon" | "ammo" | "heal" | "material";
  weaponDefId?: string;
  healKind?: HealKind;
  ammoType?: AmmoType;
  amount: number;
  rarity: Rarity;
  pos: Vec3;
  /** 宝箱・補給物資から出たものか。 */
  fromChest: boolean;
}

export type PropKind = "tree" | "rock" | "car" | "house" | "bush";
export interface Prop {
  kind: PropKind;
  x: number;
  z: number;
  y: number;
  scale: number;
  rotY: number;
  /** つるはしで収穫できる素材（bush はなし）。 */
  harvestMaterial?: BuildMaterial;
  harvestAmount?: number;
}

export interface Building {
  x: number;
  z: number;
  w: number;
  d: number;
  h: number;
  rotY: number;
  /** 階数分の箱として描くための高さリスト。 */
  floors: number;
}

export interface World {
  seed: number;
  size: number;
  half: number;
  heightAt: (x: number, z: number) => number;
  props: Prop[];
  buildings: Building[];
  /** 地面ルートの出現位置（宝箱も含む）。 */
  lootSpots: Vec3[];
  /** 宝箱の出現位置（lootSpots とは別）。 */
  chestSpots: Vec3[];
  /** バスが通る直線（from→to）。 */
  busFrom: Vec3;
  busTo: Vec3;
}

export interface Input {
  moveX: number; // -1..1（右+）
  moveZ: number; // -1..1（前+）
  yaw: number;
  pitch: number;
  firing: boolean;
  jump: boolean;
  sprint: boolean;
  reload: boolean;
  /** 1..5 の武器スロット。0 = 変更なし。 */
  slot: number;
  /** 建築モード切替（Q）。 */
  toggleBuild: boolean;
  /** 建築ピース切替（1..4 相当のキー入力を班で決める）。 */
  buildPiece: BuildPieceType | null;
  buildMaterial: BuildMaterial | null;
  placeBuild: boolean;
  harvest: boolean;
  /** 回復アイテム使用（H）。 */
  useHeal: boolean;
}

export interface FighterState {
  id: string;
  name: string;
  isBot: boolean;
  /** 0..1（ボットのみ。1=最強）。 */
  skill: number;
  pos: Vec3;
  yaw: number;
  /** 体力 0..100。 */
  hp: number;
  /** シールド 0..100。 */
  shield: number;
  alive: boolean;
  kills: number;
  /** 地面にいるか（ジャンプ・落下中は false）。 */
  grounded: boolean;
  vy: number;
  /** 5スロット。null = 空き。 */
  slots: (WeaponInst | null)[];
  currentSlot: number;
  materials: Record<BuildMaterial, number>;
  ammo: Record<AmmoType, number>;
  heals: Partial<Record<HealKind, number>>;
  /** 建築モード中か。 */
  buildMode: boolean;
  selectedPiece: BuildPieceType;
  selectedMaterial: BuildMaterial;
  /** 回復使用中の残り時間（秒）。0 = 使用していない。 */
  healingLeft: number;
  healingKind: HealKind | null;
  /** ボット用：AI が毎フレーム書き込む入力。プレイヤーは描画班が埋める。 */
  input: Input;
  /** 降下中か。 */
  gliding: boolean;
  /** 最後にダメージを受けた時刻（ゲーム内秒）。 */
  lastDamagedAt: number;
}

export interface KillFeedEntry {
  killer: string;
  victim: string;
  weaponName: string;
  at: number;
}

export type StormState = "waiting" | "shrinking" | "done";

export interface StormPhase {
  /** 縮小前の待機時間（秒）。 */
  waitTime: number;
  /** 縮小にかかる時間（秒）。 */
  shrinkTime: number;
  /** 円外ダメージ/秒。 */
  damage: number;
  /** 縮小後の半径（開始時 1000 に対する倍率）。 */
  radiusFactor: number;
}

export type GamePhase = "lobby" | "bus" | "playing" | "ended";

export interface GameState {
  seed: number;
  time: number;
  phase: GamePhase;
  world: World;
  player: FighterState;
  bots: FighterState[];
  pieces: BuildPiece[];
  loot: LootItem[];
  storm: {
    center: Vec3;
    radius: number;
    targetCenter: Vec3;
    targetRadius: number;
    phaseIndex: number;
    timer: number;
    state: StormState;
  };
  killFeed: KillFeedEntry[];
  winnerId: string | null;
  /** バスの現在位置（bus フェーズで使う）。 */
  busPos: Vec3;
  busT: number;
  /** 連番 ID の払い出し。 */
  nextId: number;
  stats: {
    kills: number;
    placement: number;
    survivalTime: number;
    damageDealt: number;
  };
}

export interface SavedStats {
  wins: number;
  matches: number;
  kills: number;
  bestPlacement: number;
}

export type SoundName =
  | "shot-ar"
  | "shot-shotgun"
  | "shot-smg"
  | "shot-sniper"
  | "shot-pistol"
  | "hit"
  | "kill"
  | "build"
  | "harvest"
  | "pickup"
  | "chest"
  | "shield"
  | "heal"
  | "storm"
  | "victory"
  | "bus"
  | "click"
  | "reload"
  | "damage";

// ---- モジュール間API（各班はこのシグネチャで export すること） ----
// fortniteTerrain.ts:
//   export function createWorld(seed: number): World
//   export function randomPointInCircle(world: World, rng: () => number, maxR: number): Vec3
// fortniteCombat.ts:
//   export const WEAPONS: WeaponDef[]
//   export function getWeapon(id: string): WeaponDef
//   export function createWeaponInstance(defId: string): WeaponInst
//   export function damageAtDistance(def: WeaponDef, dist: number): number
//   export function applyHit(target: FighterState, rawDamage: number, isHeadshot: boolean, headshotMult: number): number
//   export const HEALS: HealDef[]
//   export function startHeal(f: FighterState, kind: HealKind): boolean
//   export function updateHeal(f: FighterState, dt: number): void
// fortniteBuild.ts:
//   export function harvestFrom(prop: Prop): { material: BuildMaterial; amount: number } | null
//   export function gridSnap(v: number): number
//   export function pieceCost(): number // = BUILD_COST
//   export function canPlacePiece(state: GameState, owner: FighterState, type: BuildPieceType): boolean
//   export function placePiece(state: GameState, owner: FighterState, type: BuildPieceType): BuildPiece | null
//   export function damagePiece(state: GameState, pieceId: number, dmg: number): boolean // true=破壊
// fortniteBots.ts:
//   export const BOT_NAMES: string[]
//   export function createBots(count: number, rng: () => number): FighterState[]
//   export function updateBots(state: GameState, dt: number): void
// fortniteEngine.ts:
//   export function createGame(seed?: number): GameState
//   export function startBus(state: GameState): void
//   export function dropPlayer(state: GameState): void // グライダー降下開始
//   export function updateGame(state: GameState, dt: number): void
//   export function getStormPhases(): StormPhase[]
//   export function aliveCount(state: GameState): number
//   export function loadSavedStats(): SavedStats
//   export function saveMatchResult(won: boolean, kills: number, placement: number): SavedStats
// fortniteAudio.ts:
//   export function initAudio(): void
//   export function playSound(name: SoundName): void
//   export function setMuted(muted: boolean): void
// FortniteGame.tsx（デフォルトエクスポート、props なし）:
//   export default function FortniteGame(): JSX.Element
//   内部で await import('three')（動的 import のみ。トップレベルの import('three') は禁止）。
