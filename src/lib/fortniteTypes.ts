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
  /**
   * スコープ付き武器か（0702 #5/#6）。true の武器は ADS 時に
   * スコープズーム（FOV 20・推定値）＋スコープ枠オーバーレイになり、
   * 感度は adsSensMult ではなく scopeSensMult を使う。
   * 現行はボルトアクションスナイパー 3種のみ true。
   */
  scoped?: boolean;
  /**
   * 距離減衰テーブル（[距離m, 倍率] の折れ線。未設定なら従来式
   * range〜range*2 で 1→0.5）。最終点を超えたら最終倍率で固定。
   * 例：AR [[50,1],[75,0.8],[95,0.66]]、ポンプ [[7,1],[10,0.78],[15,0.49],[31,0]]。
   */
  falloff?: { points: [number, number][] };
  /**
   * 1発ずつリロードする武器の、1発あたりのリロード時間（秒）。
   * 未設定なら reloadTime で全弾まとめてリロード（従来通り）。
   * ポンプ：コモン 1.016秒/発（5発で合計約5.08秒）。
   */
  reloadPerShell?: number;
  /**
   * 建築物への1ペレットあたりのダメージ（未設定なら対人と同じ
   * damageAtDistance）。ポンプは対建築 43（4.3×10ペレット）。
   */
  structureDamage?: number;
  /**
   * プロジェクタイル化した武器の重力スケール（実重力 9.8m/s^2 に対する倍率）。
   * スナイパー 0.12（弾速 450m/s・遠距離で弾が落ちる）。
   */
  gravityScale?: number;
}

export interface WeaponInst {
  defId: string;
  ammoInMag: number;
  /** 最後に撃った時刻（ゲーム内秒）。連射間隔の管理用。 */
  lastShotAt: number;
  reloadingUntil: number;
}

export type HealKind =
  | "bandage"
  | "medkit"
  | "shield"
  | "minis"
  // D-9（2026-11-28 27巡）：チャグジャグ＋スラープジュース。
  | "chugjug"
  | "slurp"
  // D-11（2026-11-28 27巡）：野菜ボックスの野菜・果物。
  | "apple"
  | "banana"
  | "cabbage"
  | "corn"
  | "pepper"
  | "mushroom"
  | "slurpmushroom"
  // D-34（52巡・時限性が解消し Infinite S1 の生きた乖離）／D-64／D-65
  // （2026-12-08 A班）：投擲式スプラッシュ系。Infinite S1 v44.00 の復帰組。
  // chugsplash＝チャグスプラッシュ（レア・20効果HP）、
  // chilichugsplash＝チリチャグスプラッシュ（エキゾチック・20効果HP＋
  // 60秒速度ブースト）、shieldkeg＝シールドケグ（レア・樽設置型の持続回復）。
  | "chugsplash"
  | "chilichugsplash"
  | "shieldkeg"
  // D-67（v44.10）：投げられる Holiday Present。着弾で通常ルートを
  // 抽選して出す（中身・出現率は未確認のため設計値）。
  | "present";
export interface HealDef {
  id: HealKind;
  name: string;
  /** 回復量（体力 or シールド）。 */
  amount: number;
  /** 使用時間（秒）。 */
  useTime: number;
  // D-9/D-11（2026-11-28 27巡）："both" = 体力とシールドの両方に
  // 全量（チャグジャグ）、"effective" = 体力→シールドの順に合計量を
  // 配る（スラープジュース・スラープキノコ）。
  target: "hp" | "shield" | "both" | "effective";
  maxStack: number;
  /** 移動しながら使えるか（スラープジュースのみ true。D-9）。 */
  canUseWhileMoving?: boolean;
  // D-34／D-64／D-65（2026-12-08 A班）：投擲系の回復の届け方。
  // "channel"（既定）＝その場で使う従来型。"splash"＝投げて着弾で
  // 半径内の味方全員に即時効果（チャグ／チリチャグスプラッシュ）。
  // "keg"＝投げて着弾で樽プロップを設置し持続回復（シールドケグ）。
  // 投擲系は startHeal の満タン判定を素通りし、チャンネル完了時は
  // updateHeal が pendingSplashKind を立て、エンジンが効果を適用する。
  delivery?: "channel" | "splash" | "keg";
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
/**
 * 建物の壁の当たり判定の寸法（2302 #1・2026-11-26。本家は建物の壁は固体）。
 * fortniteEngine.ts の resolveBuildingWallCollision と fortniteBots.ts の
 * botWallDetourTarget が同じ値を使う（ボット側はエンジン import 禁止の
 * 契約のため、ここで共有する）。WALL_THICKNESS = 壁の厚さ（m。建物の
 * 外面から内側へこの厚さだけが壁）。WALL_BODY_RADIUS = 壁判定の体の半径
 * （m。ドア判定の 0.35 と同程度。被弾判定の FIGHTER_HIT_RADIUS 0.7 とは別）。
 */
export const BUILDING_WALL_THICKNESS = 0.35;
export const BUILDING_WALL_BODY_RADIUS = 0.4;

export type BuildPieceType = "wall" | "floor" | "stair" | "roof";
/**
 * 階段の形状（D-8・2026-11-28 22巡。本家は編集で形状を切り替えられる）。
 * full = 通常の階段、half = 細い階段（Half Stair）、
 * angled = 斜め階段（Angled Stair）。未設定 = full。
 */
export type StairShape = "full" | "half" | "angled";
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
  /**
   * エディット状態（P1・2026-11-25）。true = 1タイル分の穴が開いている。
   * false / 未設定 = 穴なし（通常のピース）。
   */
  edited?: boolean;
  /**
   * 壁の向き（0702 #4・2026-11-26）。設置時のオーナーの yaw。
   * 3x3 タイルの左右軸・射線のタイル判定・描画の回転に使う。
   * 未設定 = 0（前方 -Z。従来の描画と同じ）。
   */
  facing?: number;
  /**
   * 設置時刻（B-5・2026-11-27。state.time・秒）。
   * 建て込み時間（HPランプ）の起点として placePiece が記録する。
   * stepPieceHpRamp は現状 hp < maxHp だけでランプするため、形成時間で
   * 絞る場合はこの時刻を使うこと。
   */
  placedAt?: number;
  /**
   * 開いているタイルの一覧（0702 #4・2026-11-26）。0..8 のタイル番号
   * （行優先：0=左上・1=上中央・2=右上・3=左中央・4=中央・5=右中央・
   * 6=左下・7=下中央・8=右下。設置者の側＝壁の裏側から見た並び）。
   * 未設定のときは edited を見る（edited=true なら [4] と同じ）。
   * 空配列 = 穴なし。
   */
  editTiles?: number[];
  /**
   * 屋根の上がっているコーナー一覧（D-7・2026-11-28 22巡。本家は屋根を
   * 2x2 コーナー制で編集する）。コーナー番号は 0=奥左・1=奥右・2=手前左・
   * 3=手前右（設置者の yaw=0 を基準に、u>=0 が右・v>=0 が手前）。
   * 屋根以外では使わない。未設定・空配列 = 全コーナー下がった状態。
   */
  roofCorners?: number[];
  /**
   * 階段の形状（D-8・2026-11-28 22巡）。未設定 = "full"（通常の階段）。
   * 階段以外では使わない。
   */
  stairShape?: StairShape;
  /**
   * 黄色の未完成状態（D-27・2026-12-07 Team C）。true = 障害物（建物の壁・
   * 生きたプロップ）があって完成していないピース。本家 Wiki「Building」
   * の黄色状態：すり抜け可能で、障害物が消えると完成する。未完成の間は
   * 弾を遮らず、足場にならず、HPランプも進まない。未設定・false = 完成済み。
   */
  pending?: boolean;
  /**
   * 設置者のチーム（2026-12-07 Team C。分隊の建築の共有編集用）。
   * 0・未設定 = チームなし（ソロ・デュエル・クリエ）。
   */
  teamId?: number;
}

/**
 * インタラクトの種類（P6・2026-11-25）。
 * chest = 宝箱の開封（次フェーズで使う）。generic = 汎用の長押し操作。
 * revive = ダウンした味方の蘇生（DBNO・2026-11-26 A班。10秒）。
 * reboot = リブートバンでの復活（DBNO・2026-11-26 A班。10秒）。
 */
export type InteractKind =
  | "chest"
  | "generic"
  | "revive"
  | "reboot"
  | "container"
  | "vehicle"
  | "repair"
  /**
   * 車からの降車（K-16・2026-11-28 25巡。Eキー長押し 0.5秒のチャンネル。
   * 乗車と同じ長さ。車が動き続けるため updateInteract の範囲チェックは
   * この kind では適用しない。Space＝降車の旧挙動はブレーキに変わる）。
   */
  | "vehicleExit";

/** Eキー長押し中のインタラクト状態（P6）。FighterState.interact に持つ。 */
export interface InteractState {
  kind: InteractKind;
  /** 完了までに必要な長押し時間（秒）。 */
  duration: number;
  /** 進捗 0..1。 */
  progress: number;
  /** 対象のID（宝箱の loot id 等。無ければ null）。 */
  targetId: number | null;
  /** 対象の位置（範囲チェック用）。 */
  targetPos: Vec3;
  /**
   * 範囲チェックに使う最大距離（m。未設定時は INTERACT_RANGE = 2.5）。
   * 修理はピース中心までの距離で判定するため REPAIR_RANGE = 5 を入れる
   * （B-2 修理・2026-11-27 エンジン側）。
   */
  range?: number;
  /**
   * タップ開始のチャンネルか（K-31・2026-11-29 30巡。Tap to Search/Interact
   * オンで宝箱・弾薬箱・補給物資を開けたときだけ true）。true のとき
   * updateInteract は Eキーの長押しを要求せず、完了まで進捗が進む。
   * 移動・攻撃・ジャンプ・範囲外・滑空でのキャンセルは従来通り。
   */
  sticky?: boolean;
}

/**
 * よじ登れる上面（P4・2026-11-25）。建物の屋根・建築ピースの上面など。
 * topY = 上面の高さ（絶対Y。階段・屋根は代表値＝最大値）。
 * minX/maxX/minZ/maxZ = 上面の足場範囲。
 * slope/pyramid（2026-11-27 Team C・B-2/B-3）：斜面・ピラミッドの
 * 形状。ある場合は上面の高さは mantleTopYAt（fortniteEngine.ts）で
 * 位置ごとに求めること（topY は最大値として残す）。
 * pieceId（B-6）：建築ピース由来の上面のときのピース id。建物の
 * 上面には付かない。ピースが破壊されたらこの上面は無効になる。
 */
export interface MantleSurface {
  topY: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  /** 階段の斜面（B-2）。dir = 上り方向の単位ベクトル（xz）。lowY = 低い端の高さ。
   * rise / halfRun（2026-12-07 Team B：建物内の階段用。未設定 = 建築階段の
   * 4m 上昇・半走行 2m と同じ）。上面の高さ = lowY + rise*(u+halfRun)/(2*halfRun)
   * （u = 位置の上り方向への射影。中心で lowY + rise/2）。 */
  slope?: { dirX: number; dirZ: number; lowY: number; rise?: number; halfRun?: number };
  /** 屋根のピラミッド（B-3）。apexY = 頂点（中心）の高さ。 */
  pyramid?: { apexY: number };
  /** 建物の上面のときのピース id（B-6）。 */
  pieceId?: number;
  /**
   * 建物内の上面（2026-12-07 Team B：2階の床・室内階段）。true の面は
   * マントルの対象にしない（壁越しに室内の床へマントルできないようにする）。
   * 着地・足場維持では通常の上面として扱う。
   */
  interior?: boolean;
}

export interface LootItem {
  id: number;
  kind: "weapon" | "ammo" | "heal" | "material" | "bars" | "shard";
  /** BP-16（26巡）：キャプテンのマップの欠片（kind "shard" のとき）。拾うとシーズンクエストの進捗＋1。描画はコンポーネント側の loot 汎用描画（rarity 色の箱）がそのまま使う。 */
  weaponDefId?: string;
  healKind?: HealKind;
  ammoType?: AmmoType;
  /** 素材ルートの素材種別（kind "material" のとき。未設定 = 木材扱い・旧データ互換）。 */
  material?: BuildMaterial;
  amount: number;
  rarity: Rarity;
  pos: Vec3;
  /** 宝箱・補給物資から出たものか。 */
  fromChest: boolean;
  /**
   * スポーン島の拾得物か（19巡 L-2）。true のものは島終了時に回収され、
   * 本戦に持ち越せない。拾われてスロットに入った分も終了時に没収する。
   */
  spawnLoot?: boolean;
  /**
   * 武器ルートの残弾（1102 #3）。プレイヤーが落とした武器だけが持つ。
   * 未設定 = 満タン扱い（宝箱・床ルート・古いセーブ由来の互換フォールバック）。
   */
  ammoInMag?: number;
}

/**
 * 投げた回復アイテム（1102 #6・2026-11-27）。回復チャンネル中に投げると
 * 飛翔し、味方に当たれば直接付与、地面に着けばルートになる。
 * スナイパーの弾と同じく GameState には載せず、エンジン内の WeakMap で
 * 持つ（シリアライズ対象外にするため）。
 */
export interface ThrownHeal {
  id: number;
  pos: Vec3;
  vel: Vec3;
  kind: HealKind;
  amount: number;
  owner: FighterState;
}

/**
 * 設置されたシールドケグ（D-64・2026-12-08 A班）。
 * 本家（Fortnite Wiki「Shield Keg」）：投げると樽が設置され、1タイル
 * 半径内の味方へ 2シールド／ティック・4シールド／秒で 30秒間
 * （合計 120シールド）。樽は体力 100 の破壊可能なプロップ。
 * ThrownHeal と同じく GameState には載せず、エンジン内の WeakMap で
 * 持つ（シリアライズ対象外にするため）。描画班は getShieldKegs で
 * 一覧を取り、味方マーカー表示に使う。
 */
export interface ShieldKeg {
  id: number;
  pos: Vec3;
  /** 樽の残り体力（初期値 SHIELD_KEG_HP = 100。0 以下で破壊）。 */
  hp: number;
  owner: FighterState;
  /** 設置からの経過秒。SHIELD_KEG_DURATION_SECONDS（30秒）で消える。 */
  elapsed: number;
  /** 適用済みティック数（0.5秒ごと・SHIELD_KEG_TICK_AMOUNT ずつ）。 */
  ticked: number;
}

export type PropKind = "tree" | "rock" | "car" | "house" | "bush";
/** 木の種類（2330-map #9・バイオーム連動。tree のときだけ付く）。 */
export type TreeKind = "pine" | "cherry" | "palm" | "oak";
export interface Prop {
  kind: PropKind;
  x: number;
  z: number;
  y: number;
  scale: number;
  rotY: number;
  /** 木の種類（2330-map #9。雪=pine／桜=cherry／南=palm／それ以外=oak）。 */
  treeKind?: TreeKind;
  /** つるはしで収穫できる素材（bush はなし）。 */
  harvestMaterial?: BuildMaterial;
  harvestAmount?: number;
  /**
   * 弱点（Weak Spot）の相対位置（C-4・2026-11-28 22巡。環境物の収穫用）。
   * 1撃目で生成され、弱点ヒットで別の場所へ移動する。dx/dz はプロップ
   * 中心からの相対座標（m）。プレイヤー建築物には使わない。
   */
  weakSpot?: { dx: number; dz: number };
  /**
   * プロップのHP（1502項目10）。収穫ヒットごとに 50 減り、0 になると
   * 壊れて消える（描画も消える）。未設定のプロップは種類ごとの既定値
   * （木150・岩150・車200）で扱う。bush・house は収穫対象外。
   */
  hp?: number;
  /** プロップの最大HP（生成時に hp と同じ値で入る）。 */
  maxHp?: number;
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
  /** 所属するPOIの名前（未設定 = 野外の無名建物）。 */
  poi?: string;
  /** 建物テンプレートの種類（2026-11-25・POI班）。 */
  kind?: BuildingKind;
  /** 部屋数（house 2〜4 / shop 1〜2 / tower 3〜5 / warehouse 1）。 */
  rooms?: number;
  /** POIの色アクセント（屋根・看板の色。CSSカラー文字列）。 */
  accent?: string;
  /** 低い段差（ポーチ・1mの段など）。マントル（P4）で登れる場所を作る。 */
  steps?: BuildingStep[];
  /**
   * ドアの配置（0702 #8・2026-11-26）。正面の壁（ローカル +d/2 側）に付く。
   * house は2つ、shop / tower / warehouse は1つ（fortniteTerrain.ts が付ける）。
   * 未設定 = ドアなし（旧ワールド互換。描画・判定はドアなしとして扱う）。
   */
  doors?: BuildingDoor[];
}

/**
 * 建物のドア1枚分の配置（0702 #8・2026-11-26）。
 * dx = 建物中心からのローカル横オフセット（m。正面の壁に沿った位置）。
 * dz は正面の壁（ローカル +d/2）で固定。width 未設定 = 1.6m。
 */
export interface BuildingDoor {
  dx: number;
  /** ドアの幅（m。既定 1.6）。 */
  width?: number;
}

/**
 * 試合中のドアの状態（0702 #8・2026-11-26）。createGame が
 * world.buildings の doors から作る（GameState.doors）。
 * x / z = ドア中心のワールド座標、y = ドア下端の地面の高さ、
 * rotY = 建物と同じ向き（法線は (sin rotY, cos rotY)＝正面の外向き）、
 * width = ドアの幅、height = ドアの高さ（2.4m）、open = 開いているか。
 */
export interface DoorState {
  id: number;
  /** どの建物のドアか（world.buildings の添字）。 */
  buildingIndex: number;
  x: number;
  z: number;
  y: number;
  rotY: number;
  width: number;
  height: number;
  open: boolean;
}

/** 建物テンプレートの種類（2026-11-25・POI班）。 */
export type BuildingKind = "house" | "shop" | "tower" | "warehouse";
export const BUILDING_KIND_LABELS: Record<BuildingKind, string> = {
  house: "家",
  shop: "店",
  tower: "塔",
  warehouse: "倉庫",
};

/**
 * 建物の前の低い段差（ポーチ・1mの段など）。
 * dx/dz = 建物中心からのローカルオフセット（m。rotY で回転させて使う）。
 * h = 段の高さ（m。地面からの高さ。1.2m 以下でマントル可能）。
 */
export interface BuildingStep {
  dx: number;
  dz: number;
  w: number;
  d: number;
  h: number;
}

/** POI（名前付きの場所。2026-11-25・POI班。設計書項目1）。 */
export interface PoiDef {
  name: string;
  x: number;
  z: number;
  /** POIの色アクセント（屋根・看板の色）。 */
  accent: string;
  /** テーマ（道場／港町／森の集落／商店街／住宅／大橋）。 */
  theme: string;
}

/**
 * ランドマーク（名前なしPOI。2330-map #4・Team B との共有契約）。
 * kind: turtle=亀／village=集落／boat=船／skull=ドクロ／field=戦場／
 * other=その他／face=石の顔（Weeping Waters）／silos=サイロ群（Flaming Fields）。
 * 描画とマップ表示は Team B が担当する。ここでは型と配置だけを持つ。
 */
export interface LandmarkDef {
  name: string;
  x: number;
  z: number;
  kind: "turtle" | "village" | "boat" | "skull" | "field" | "other" | "face" | "silos";
}

/** 道路（2330-map #7・Team B との共有契約）。path はポリライン、width は幅(m)。描画は Team B。 */
export interface RoadDef {
  path: Array<{ x: number; z: number }>;
  width: number;
}

/** 橋（2330-map #7・Team B との共有契約）。rotY=0 で長軸が Z 軸方向。描画は Team B。 */
export interface BridgeDef {
  x: number;
  z: number;
  rotY: number;
  length: number;
  width: number;
}

/** 川（2026-11-27・マップ地形改善。RoadDef と同じ形）。path はポリライン、width は幅(m)。地形は川沿いを約 0.3m まで掘り下げ、Team B が水面を描く。 */
export interface RiverDef {
  path: Array<{ x: number; z: number }>;
  width: number;
}

/**
 * バイオーム（2330-map #9・Team B と同じ判定ルール）。
 * z < -500 → snow、x > 500 → cherry、z > 550 → desert、それ以外 → grass。
 * 判定はこの順番（重なる場所は先のルールが勝つ）。getBiome（fortniteTerrain.ts）参照。
 * 2026-11-27：境界は直線ではなく決定的なうねり付き（±70m・波長約260m）。
 */
export type BiomeKind = "snow" | "cherry" | "grass" | "desert";

/**
 * 宝箱（2026-11-25・宝箱班。設計書項目2）。
 * スポットごとに出現率50%で出現し、10%がレア宝箱（青）に置き換わる。
 * 中身は開封時に生成する（開封前は loot には出さない）。
 */
export interface Chest {
  id: number;
  pos: Vec3;
  /** レア宝箱（青）。武器はエピックかレジェンドのみ。 */
  rare: boolean;
  /** 開封済みか。 */
  opened: boolean;
  /**
   * 開封した時刻（ゲーム内秒。D-3・2026-11-28 22巡）。
   * stepChestRefills が CHEST_REFILL_SECONDS 経過で opened を false に
   * 戻し、再抽選できるようにする。未開封・リフィル前は未設定。
   */
  openedAt?: number;
  /** 宝箱のHP（マップ #21・本家500。破壊されると opened と共に立つ）。 */
  hp?: number;
  /** 宝箱の最大HP（破壊時の素材ドロップ判定用）。 */
  maxHp?: number;
  /** 破壊されたか（つるはし・銃で壊された場合。開封済み宝箱は破壊対象外）。 */
  destroyed?: boolean;
  /** 隠し宝箱（裏技 F2。マップ北西の端に1個だけ。レジェンド武器確定）。 */
  secret?: boolean;
}

/** その他コンテナの種類（マップ #14・#29）。 */
export type ContainerKind = "ammoBox" | "safe" | "cashRegister" | "produceBox" | "fishingBarrel";

/** その他コンテナ（マップ #14・#29・2026-11-26 Team B）。宝箱と同じく Eキー長押しで開けるか、つるはし・銃で壊して中身を出す。 */
export interface Container {
  id: number;
  kind: ContainerKind;
  pos: Vec3;
  /** レア変種（弾薬箱のみ。20%で8スタック）。 */
  rare?: boolean;
  /** 開封済みか。 */
  opened: boolean;
  /** コンテナのHP（弾薬箱250・金庫500・レジ250・野菜ボックス150・釣りバレル150。設計値）。 */
  hp: number;
  maxHp: number;
  /** 破壊されたか。 */
  destroyed?: boolean;
}

/** サプライラマ（マップ #15・2026-11-26 Team B）。 */
export interface Llama {
  id: number;
  pos: Vec3;
  /** HP250（本家アーカイブ版）。0になるとドロップを出して消える。 */
  hp: number;
  maxHp: number;
  /** スタンが切れる時刻（ゲーム内秒。200ダメージで約3秒スタン）。 */
  stunnedUntil: number;
  /** スタンに入ってからの累計ダメージ（200でスタン）。 */
  damageSinceStun: number;
  /** 逃走中に次にドロップを落とす時刻（ゲーム内秒）。 */
  nextFleeDropAt: number;
  /** 消えたか（倒された／開けられた）。 */
  gone?: boolean;
}

/** 補給物資（マップ #16・2026-11-26 Team B）。 */
export interface SupplyDrop {
  id: number;
  pos: Vec3;
  /** 落下速度（m/s。風船付き8・風船破壊後25）。 */
  vy: number;
  /** 着地済みか。 */
  landed: boolean;
  /** 風船のHP（150・設計値。0になると急降下する）。 */
  balloonHp: number;
  /** 開封済みか。 */
  opened: boolean;
}

/** 乗り物（マップ #10・2026-11-26 Team B。車のみ）。 */
export interface Vehicle {
  id: number;
  pos: Vec3;
  /** 向き（ラジアン）。 */
  yaw: number;
  /** 燃料 0..100（走行で減る。0になると走れない。補給は次ラウンド）。 */
  fuel: number;
  /** HP800（本家 Islander Prevalent 相当。設計値）。 */
  hp: number;
  maxHp: number;
  /** 運転者の FighterState.id（null = 誰も乗っていない）。 */
  driverId: string | null;
  /** 現在の速度（m/s。表示・プローブ用）。 */
  speed: number;
  /** 対応する world.props の車プロップの添字（描画の位置連動用）。 */
  propIndex: number;
}

/** 建物の壁・屋根1枚分（マップ #19・2026-11-26 Team B）。 */
export interface BuildingPart {
  id: number;
  /** world.buildings の添字。 */
  buildingIndex: number;
  /** 壁か屋根か。 */
  kind: "wall" | "roof";
  /** 壁の向き（ローカル座標。east=+x／west=-x／north=-z／south=+z）。屋根は未設定。 */
  side?: "east" | "west" | "north" | "south";
  /** HP500（設計値。壁・屋根とも）。 */
  hp: number;
  maxHp: number;
  /** 壊れたか（壊れた壁は当たり判定から外れる。2302 #1 と整合）。 */
  destroyed: boolean;
}

export interface World {
  seed: number;
  size: number;
  half: number;
  heightAt: (x: number, z: number) => number;
  props: Prop[];
  buildings: Building[];
  /** POI（名前付きの場所。14か所。2026-12-07 Barrier Bay 化。現行シーズン「Fortnite Infinite: Season 1 / Barrier Bay」の14名・固定座標）。 */
  pois: PoiDef[];
  /**
   * ランドマーク（2330-map #4。現行シーズンの無名ランドマーク6か所。Team B が描画・マップ表示する）。
   * 未設定 = なし（旧ワールド互換）。
   */
  landmarks?: LandmarkDef[];
  /** 道路（2330-map #7。幹線道路のポリライン。Team B が描画する）。 */
  roads?: RoadDef[];
  /** 橋（2330-map #7。川・湖を渡る橋。Team B が描画する）。 */
  bridges?: BridgeDef[];
  /**
   * 湖（2330-map #5 関連・Team B との共有契約。2〜3か所の固定位置）。
   * rx / rz は楕円の半径(m)。その場所の地形高さは約 0.5m まで下げてあり、
   * Team B が y=1.0 に描く水面が埋もれないようになっている。
   */
  lakes?: Array<{ x: number; z: number; rx: number; rz: number }>;
  /** 川（2026-11-27。3本のポリライン。地形は川沿いを約 0.3m まで掘り下げてあり、Team B が水面を描く）。 */
  rivers?: RiverDef[];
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
  /** 照準中か（右クリック ADS。コンポーネント班が送る。無ければ非照準）。 */
  aiming?: boolean;
  /** しゃがみトグル（エッジ。Ctrl 押下時に true を1フレーム送る）。 */
  crouchToggle?: boolean;
  /**
   * しゃがみホールド（レベル。2102 #2）。true の間だけしゃがむ。
   * トグル方式のときは送らない（undefined）。ボットは送らないため
   * 従来通り crouchToggle で動く。両方来たら crouchHeld を優先する。
   */
  crouchHeld?: boolean;
  /** 1..6 の武器スロット。0 = 変更なし。6 = つるはし専用スロット（1102 #10）。 */
  slot: number;
  /** 建築モード切替（Q）。 */
  toggleBuild: boolean;
  /** 建築ピース切替（1..4 相当のキー入力を班で決める）。 */
  buildPiece: BuildPieceType | null;
  /**
   * Simple Build の2つ目ボタン（K-11・20巡。押したフレームだけ true）。
   * Simple Build 設定オンのとき、視点方向（input.pitch）から置くピース
   * を自動決定する：上向き＝階段、下向き＝床、もう1回下向き＝屋根、
   * 水平＝床。壁は常に1つ目のボタン（buildPiece="wall"）。画面側の
   * 配線は FortniteGame.tsx（3人目への申し送り）。
   */
  simpleBuildNext?: boolean;
  /**
   * Pre-Edit のタイル選択（K-13・20巡。押したフレームだけ送る）。
   * 設置前のブループリント状態で選んだタイル番号（0..8）の配列。
   * エンジンが次の設置まで保持し、置いたピースにそのまま反映する。
   * Disable Pre-Edit 設定オンのときは保持しない。画面側のブループリント
   * UI は FortniteGame.tsx（3人目への申し送り）。
   */
  preEditTiles?: number[];
  buildMaterial: BuildMaterial | null;
  placeBuild: boolean;
  harvest: boolean;
  /** 回復アイテム使用（H）。 */
  useHeal: boolean;
  /** Eキー長押し中か（P6・インタラクト。held の間だけ進捗が進む）。 */
  interactHeld?: boolean;
  /**
   * 修理キー長押し中か（B-2 修理・2026-11-27 エンジン側。held の間だけ
   * 修理チャンネルが進む。interactHeld（Eキー）とは別キー。
   * FORTNITE_ACTIONS に "repair" がある（K-15・25巡で追加）。既定キーは
   * 未割り当て（Fキーは harvest のまま。役割整理は親判断待ち）。
   * コンポーネント側は FORTNITE_ACTIONS の "repair" を held("repair") で
   * ここに渡すこと（パルスではなくレベル入力）。
   */
  repairHeld?: boolean;
  /** 建築エディットの切替パルス（P1・Gキー。押したフレームだけ true）。 */
  toggleEdit?: boolean;
  /**
   * 建築エディットの確定パルス（0702 #4・2026-11-26。左クリック。
   * 押したフレームだけ true）。K-27・25巡：エディット中の左クリックは
   * 「狙っているタイルの選択／選択解除」になり、確定はしなくなった。
   * Gキー2回目（toggleEdit）で、選択した全タイルの開閉をまとめて適用
   * してエディットを抜ける。選択が空で狙いがあるときは狙ったタイル1枚
   * を適用する（従来の G・G 流れ）。選択も狙いも無いときは何も変わらない。
   * Confirm Edit on Release 設定オンのときは離したフレームで送ること。
   */
  confirmEdit?: boolean;
  /** 飛行の切替パルス（クリエ・Space二回押し。押したフレームだけ true）。 */
  flyToggle?: boolean;
  /** 飛行中の下降（クリエ・Cキー長押し。Space が上昇）。 */
  flyDown?: boolean;
  /** 狙ったピースの削除パルス（クリエ・Deleteキー。押したフレームだけ true）。 */
  deletePiece?: boolean;
  /** 武器拾得パルス（Eキータップ。押したフレームだけ true。1502項目7）。 */
  pickupWeapon?: boolean;
  /** 武器ドロップパルス（ドロップキー。押したフレームだけ true。1502項目8）。 */
  dropWeapon?: boolean;
  /**
   * 建築ピースの回転パルス（A-13・2026-11-26 Team A。Rキー。
   * 押したフレームだけ true。建築モード中のみエンジンが
   * buildRotation を +1（90°ずつ・mod 4）する。戦闘中はリロード）。
   */
  rotateBuild?: boolean;
  /**
   * 車のホーン（B-2・2026-11-27 Team B。右クリック Mouse2。K-17・25巡で
   * 既定を KeyK から変更。本家も右クリック。押したフレームだけ
   * true のパルス。運転中のみ stepVehicles が読む。運転していなければ
   * 無視する。エンジン側で 0.8秒のクールダウンを掛ける）。
   */
  horn?: boolean;
  /**
   * 現在の入力デバイス（A-24・2026-12-07 Team B）。
   * "touch"＝タッチ操作（モバイル）、"pad"＝ゲームパッド、
   * "keyboard"＝キーボード＋マウス。FortniteGame.tsx が毎ティック
   * 送る（パッチはチームノート参照。ゲームループは useEffect([]) のため
   * state ではなく ref 経由で渡す）。未設定は "keyboard" 扱い
   * （エンジンの isTouchInput が false を返す＝自動実行しない安全側）。
   * 用途は Automatic Actions のモバイル判定のみ。ボットの input には
   * 付けない（AI 入力のため常に非タッチ扱い）。
   */
  inputDevice?: "touch" | "pad" | "keyboard";
}

export interface FighterState {
  id: string;
  name: string;
  isBot: boolean;
  /**
   * チーム番号。
   * 0 / 未設定 = チームなし（ソロ・FFA・全員が敵同士）。
   * ボット専用スクワッド・2026-11-27 Team A：br / zeroBuild の
   * チームモード（teamSize>1）ではボット同士を teamSize 人ずつの
   * スクワッドに分け、teamId を 1 から順に振る。プレイヤーは常に
   * teamId=0 で、ボットと決して同じチームにならない（本家はボットを
   * 人間の味方にしない。旧 Plan A の味方ボット teamId=1 は廃止）。
   * ソロ・duel・creative では全員 teamId=0 のまま。isTeammate() で判定すること。
   */
  teamId?: number;
  /** 0..1（ボットのみ。1=最強）。 */
  skill: number;
  /**
   * バトルパスレベル（16巡 B-3。本家はキルフィードでボットのBPレベルが見える）。
   * ボットは createBots が 1〜100 で付与する。プレイヤーは未設定
   * （アカウント側のレベル表示は描画ラウンドで解決する）ため optional。
   */
  battlePassLevel?: number;
  /**
   * 装備中のアウトフィット（スキン）の id（28巡 B-8。ボットのみ付与）。
   * SKINS（fortniteCosmetics.ts）の id。描画側が getSkinById で色を引く。
   * 本家はボットごとに別アウトフィットを使う（Wiki「Bots」Cosmetics 節）。
   * プレイヤーはロッカーの装備を描画側で直接読むため未設定。
   */
  skinId?: string;
  /**
   * 装備中のバックブリングの id（28巡 B-8。ボットのみ付与）。
   * BOT_BACKBLINGS（fortniteBots.ts）の id。描画側が形状・色を引く。
   * バックブリングのカタログ自体が xcord に存在しないため、ボット用の
   * プールは fortniteBots.ts 内の BOT_BACKBLINGS（設計値）で定義する。
   */
  backblingId?: string;
  pos: Vec3;
  yaw: number;
  /** 体力 0..100。 */
  hp: number;
  /** シールド 0..100。 */
  shield: number;
  /**
   * オーバーシールド 0..50（ゼロビルド専用・2026-11-25）。
   * BRでは使わず常に0。ダメージはオーバーシールド→シールド→体力の順に受ける。
   * createBots のリテラルには無いため optional とし、エンジンが
   * ensureFighterState で 0 に正規化する（stamina 等と同じ扱い）。
   */
  overshield?: number;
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
  /**
   * メドキットの段階回復で既に回復した HP（D-6・2026-11-28 22巡）。
   * 中断時に回復済み分を保持するため、updateHeal がティックごとに加算
   * する。startHeal で 0 にリセットする。メドキット以外では使わない。
   */
  healApplied?: number;
  /**
   * スラープジュースの持続回復の残り時間（秒。D-9・2026-11-28 27巡）。
   * 飲み終わった後、20秒かけて 0.5秒ごとに 2効果HP 回復する。
   * updateHeal が減らし、slurpTicked に適用済みティック数を数える。
   * 回復チャンネルとは別枠で、移動中・戦闘中も継続する。
   */
  slurpLeft?: number;
  slurpTicked?: number;
  /**
   * ペッパーの速度ブーストの残り時間（秒。D-11・2026-11-28 27巡）。
   * ペッパー使用完了時に 20秒（設計値）を入れ、updateHeal が減らす。
   * 残り時間 > 0 の間、stepMovement が移動速度に ×1.4（設計値）を掛ける。
   */
  pepperBoostLeft?: number;
  /**
   * チリチャグスプラッシュの速度ブーストの残り時間（秒。D-65・
   * 2026-12-08 A班）。スプラッシュを受けたときに 60秒を入れ、
   * updateHeal が減らす。残り時間 > 0 の間、stepMovement が移動速度に
   * ×CHILI_SPEED_MULT（暫定 1.4・未確認）を掛ける。ペッパーと同時の
   * 場合は倍率の大きい方だけを掛ける（二重掛けしない）。
   */
  chiliBoostLeft?: number;
  /**
   * 投擲スプラッシュ系のチャンネルが完了し、エンジンによる着弾効果の
   * 適用待ちの種別（D-34／D-64／D-65・2026-12-08 A班）。
   * updateHeal がチャンネル完了時に立て、エンジンの stepHeal が
   * 範囲回復（splash）／樽設置（keg）を適用して消す。
   * null / 未設定 = 適用待ちなし。
   */
  pendingSplashKind?: HealKind | null;
  /**
   * 装備時間の終了時刻（ゲーム内秒。1102 #3）。
   * 武器を切り替えた直後はこの時刻まで発射できない（ダブルポンプ封じ）。
   * 0 / 未設定 = 制限なし。エンジンが切替時に設定する。
   */
  equipUntil?: number;
  /**
   * つるはしの振りモーションの残り時間（秒。1102 #10）。
   * 0 / 未設定 = 振っていない。エンジンが振ったときに設定し、
   * updateGame が減らす。描画班が読んで振り角を決める。
   */
  pickaxeSwingLeft?: number;
  /**
   * 再生中のエモート（2026-11-25 Team C・1902 #2。ボット用。プレイヤーは
   * FortniteGame.tsx の activeEmoteRef が持つためここには書かない）。
   * startedAt は performance.now()（ms。プレイヤー側と同じ時計）で、
   * シンクロ参加時に同じ startedAt を使うとポーズが同期する。
   * null / 未設定 = エモートしていない。Team B（ボット班）が設定する。
   */
  emote?: { id: string; startedAt: number } | null;
  /** ボット用：AI が毎フレーム書き込む入力。プレイヤーは描画班が埋める。 */
  input: Input;
  /**
   * ボットのエモート状態（2026-11-25・1702 Team B #14・Team C すり合わせ）。
   * emoteId = fortniteEmotes.ts の EMOTES の id（"dance" / "cheer" 等）。
   * emoteStartedAt = 開始したゲーム内時刻（state.time・秒）。
   * Team B 自前のフィールドで、updateBots の期限切れ判定が読む。
   * Team C（シンクロ参加・ミミック・描画）が読むのは FighterState.emote
   * （上記。startedAt は performance.now() の壁時計）。startBotEmote /
   * clearBotEmote が両方を同時に書き・消す（二重書き）。
   * プレイヤーは FortniteGame.tsx 側の ref で管理するため未使用。
   * 持続時間：ループしないエモート 2.0秒（EMOTE_ONE_SHOT_SECONDS）、
   * ループするエモートはボット側で 3.0秒で打ち切る（BOT_EMOTE_LOOP_SECONDS）。
   * null / 未設定 = エモートしていない。
   */
  emoteId?: string | null;
  emoteStartedAt?: number;
  /** 降下中か。 */
  gliding: boolean;
  /**
   * 自由落下（スカイダイビング）中か（エモート #1・2026-11-26 Team B）。
   * バスから降りた直後は skydiving=true・gliding=false。グライダーは
   * 手動展開（ジャンプ）か地面の約100m上で自動展開する。
   * ランチパッド／リフトからは35mで自動展開（skydivingSource="launchpad"）。
   */
  skydiving?: boolean;
  /** スカイダイビングに入った経路（自動展開の高さを決める）。 */
  skydivingSource?: "bus" | "launchpad";
  /** 最後にダメージを受けた時刻（ゲーム内秒）。 */
  lastDamagedAt: number;
  /**
   * 最後にプレイヤーからダメージを受けた時刻（ゲーム内秒。B-C6・
   * 2026-11-26 Team A。ストーム・ボット同士・落下のダメージでは更新
   * しない。HUD の敵HP表示（Team C／Team B）が「直近4秒以内に
   * プレイヤーがダメージを与えた敵」を特定するために読む。初期値 0。
   * createBots（fortniteBots.ts）のリテラルには無いため optional とし、
   * エンジンが ensureFighterState で 0 に正規化する）。
   */
  lastDamagedByPlayerAt?: number;
  /**
   * 所持 Bars（マップ #24・2026-11-26 Team B。試合中の通貨。宝箱の
   * 5枠目・金庫・レジ・ラマから得る。自販機・NPC の本格実装までは
   * 使う場所がない。Vコインとは別（Vコインは試合後の報酬計算用）。
   */
  bars?: number;
  /**
   * 最後にダメージを受けた方向（B-C10・2026-11-26 Team B）。
   * angle = 攻撃者のワールド方位（atan2(dx, dz)）。at = ゲーム内時刻。
   * shield = 被弾時にシールドが残っていたか（青アーク／赤アークの区別）。
   */
  lastDamageFrom?: { angle: number; at: number; shield: boolean } | null;
  /**
   * 直近にダメージを与えた攻撃者の id（S-1・2026-11-27 Team B）。
   * noteDamageFrom が武器・つるはし・プロジェクタイルの命中時に記録する
   * （落下・ストーム・サージからは呼ばない）。ストーム／サージ死の
   * キルクレジット判定（stormKillerFor）が読む。id で持つのは
   * FighterState 同士の直接参照がシリアライズ時に循環するため。
   * null / 未設定 = 直近の攻撃者なし。
   */
  lastAttackerId?: string | null;
  /**
   * 直近にダメージを与えた時刻（ゲーム内秒。S-1）。
   * ストーム死のクレジットはこの時刻から
   * STORM_KILL_CREDIT_WINDOW_SEC（10秒・仮定値）以内のときだけ付く。
   */
  lastAttackerAt?: number;
  /**
   * 最後に着地した時刻（ゲーム内秒。2026-11-27 着地直後の猶予）。
   * bunnyLastLandAt（エンジン内 WeakMap）と同期してエンジンが着地時に
   * 記録する。BOT 班が読めるよう FighterState にも持つ（エンジンは
   * fortniteBots を import するため逆方向の import は循環になる）。
   * 未着地 = -Infinity（ensureFighterState で初期化）。
   */
  lastLandAt?: number;
  /**
   * 最後に攻撃した時刻（ゲーム内秒。2026-11-27 着地直後の猶予）。
   * 武器の発射（tryFire）・つるはし振り（tryPickaxeAttack）でエンジンが
   * 記録する。着地後に攻撃したら猶予を解除する判定に使う。
   * 未攻撃 = -Infinity（ensureFighterState で初期化）。
   */
  lastFiredAt?: number;
  /** 運転中の乗り物の id（マップ #10。null / 未設定 = 運転していない）。 */
  vehicleId?: number | null;
  /**
   * ジップライン／アセンダー搭乗中（A-24・2026-12-07 Team B）。
   * null / 未設定 = 搭乗していない。t は a→b の進行度（0..1）、
   * dir は進行方向（1 = b へ、-1 = a へ）。乗った側の端が t の起点
   * （a 側から乗れば t=0・dir=1、b 側から乗れば t=1・dir=-1）。
   * 搭乗中は stepMovement を飛ばし、stepZiplineRides が位置を進める。
   * 描画班はこの有無で搭乗ポーズを付けられる（未対応なら位置だけ動く）。
   */
  ziplineRide?: { ziplineId: number; t: number; dir: 1 | -1 } | null;
  /**
   * 建築ピースの回転（A-13・2026-11-26 Team A。0..3＝90°ずつ。
   * 建築モードで R を押すたびに +1（mod 4）。配置時の facing への
   * 反映は済み（2026-11-27 Team B：placePiece で yaw に加算する）。
   * 階段の上り方向は facing 方向になる。）
   */
  buildRotation?: number;
  /**
   * この試合で与えた合計ダメージ（ストームサージの判定用。1702 Team A #7）。
   * 武器・つるはし・ショットガンの最低ペレット保証分を加算する。
   * optional：createBots のリテラルに無いためエンジンが 0 に正規化する。
   */
  damageDealt?: number;
  /**
   * 累計ストームダメージ（ストームシックネスの判定用。0302 #4）。
   * ストーム本体・ストームサージで受けたダメージの累計（シックネス倍率
   * 込みの実ダメージ）。円内に戻っても減らない。500で警告、600で
   * シックネス発動（3倍）、800で即全滅。
   */
  stormTotalDamage?: number;
  /** 照準中か（エンジンが input.aiming から反映。HUD・描画班が読む）。 */
  aiming?: boolean;
  /**
   * 現在の実効拡散（ラジアン。2026-11-26 Team C #6）。
   * エンジンが毎フレーム tryFire と同じ effectiveSpread の計算で更新する。
   * 武器なしのときは 0。HUD のクロスヘアがこれを読んで広がる。
   */
  spreadNow?: number;
  /**
   * ファーストショット精度が発動しているか（A-1・2026-11-27 Team A）。
   * エンジンが毎ティック更新する。true になるのは AR・ピストルで
   * 「最終発射から0.8秒以上 かつ ADS中 かつ 実際に静止中 かつ 接地中」
   * のときだけ。HUD のクロスヘア表示用（本家はレティクルの赤い輝き）。
   * 描画班が読む。false / 未設定 = 発動していない。
   */
  fsaActive?: boolean;
  /**
   * リコイル（反動）の蓄積（ラジアン。A-3・2026-11-27 Team A）。
   * 発射ごとに武器種ごとの垂直キックが recoilPitch に加算され、
   * recoilYaw には垂直キックの ±20% がランダムに加算される。
   * 毎ティック時定数 0.12秒で指数減衰する。recoilPitch の合計は
   * 0.15 rad でクランプされる。実際の照準は
   * aimDir(yaw + recoilYaw, pitch + recoilPitch) で求める。
   * カメラ側の反映（視点への加算）は後続の描画班が行う。
   * 0 / 未設定 = 反動なし。エンジンが ensureFighterState で 0 に正規化する。
   */
  recoilPitch?: number;
  /** リコイルの水平成分（ラジアン。A-3。上記 recoilPitch を参照）。 */
  recoilYaw?: number;
  /** しゃがみ中か（input.crouchToggle でトグル）。 */
  crouching?: boolean;
  /** スライド中か（ダッシュ中のしゃがみトグルで入る）。 */
  sliding?: boolean;
  /** スキッド中か（A-8・2026-11-27 13巡。下り斜面への着地で立つ高速スライド状態）。 */
  skidding?: boolean;
  /** スタミナ 0..100（初期100。HUD は state.player.stamina を読む）。 */
  stamina?: number;
  /**
   * インタラクト中か（P6・Eキー長押し）。null / 未設定 = していない。
   * 進捗は interact.progress（0..1）。完了コールバックはエンジン側の
   * WeakMap に保持する（GameState をシリアライズ可能に保つため）。
   */
  interact?: InteractState | null;
  /** 建築エディット中か（P1・Gキーで入る。エディット中は撃てない）。 */
  editing?: boolean;
  /** エディット中のピース id（editing のときのみ有効）。 */
  editingPieceId?: number | null;
  /**
   * エディット中にクロスヘアで狙っているタイル（0702 #4・2026-11-26）。
   * 0..8（pieceEditTiles と同じ番号）。狙っていない・壁の外なら null。
   * editing のときだけ有効。HUD・確定処理が読む。
   */
  editingTile?: number | null;
  /**
   * ダウン（DBNO）中か（2026-11-26 A班）。
   * チームモード（teamSize>1・br/zeroBuild）で HP が 0 になった味方は
   * 即死せずダウンに入る。ダウン中は alive=true のまま、HP=0、
   * 這い移動のみ（通常の約40%）、発射・建築・回復・拾得は不可。
   * 気力（bleedoutLeft）が 0 になると完全ダウン（死亡扱い）になる。
   * ソロ・duel・creative では使わない。optional：createBots の
   * リテラルに無いためエンジンが ensureFighterState で正規化する。
   */
  downed?: boolean;
  /**
   * ダウン中の転がりが終わる時刻（ゲーム内時刻。A-3・2026-11-27 Team A）。
   * fortniteBots.ts のダウン中分岐が立てる。エンジンの速度選択が読み、
   * この時刻までは這い（2.4m/s）ではなく転がり速度（6.5m/s）で移動する。
   * 描画側（FortniteGame.tsx）も読み、転がり中の回転ポーズを付ける。
   * downed でないときの値は無視される。
   */
  downedRollUntil?: number;
  /**
   * 次に転がりを始めてよい時刻（ゲーム内時刻。A-3・2026-11-27 Team A）。
   * 転がりの間隔（DOWNED_ROLL_COOLDOWN_SEC）を空けるためのもの。
   */
  downedRollNextAt?: number;
  /**
   * ダウン中の残り気力（秒。初期 50。2026-11-26 A班。
   * 0302調査で60→50に訂正：本家は100HPを2/秒で削る＝50秒）。
   * 0 になると完全ダウン。蘇生・リブートで 0 にリセットされる。
   */
  bleedoutLeft?: number;
  /**
   * ダウン直後の無敵が切れる時刻（ゲーム内時刻。2026-11-26 0302調査の追加指示）。
   * enterDowned で state.time + DOWNED_INVULN_SECONDS（3秒）にセットされる。
   * この時刻までは武器・落下ダメージを受けない（applyHitZB・applyFallDamage
   * がガードする）。蘇生・リブート・完全ダウンで 0 に戻る。
   * ストームダメージは applyStormDamage が hp を直接削るため対象外。
   * その扱いは 0302班の項目5（ダウン中のストーム被弾）に委ねる。
   */
  downedInvulnUntil?: number;
  /**
   * ビクトリークラウンの保持者か（C-54・Infinite S1 v44.00）。
   * v44.00 で王冠は持ち運び・装備ができなくなったため、このフラグは
   * 「撃破時に王冠を落とす」ためだけの目印。プレイヤーには立たない。
   * 当面は少数のボットだけが保持者（C-57 の Run 実装時に本物の
   * Infinite へ置き換える）。拾得した者は保持者にならず即全回復する。
   * optional：createBots のリテラルに無いためエンジンが初回 updateGame で
   * false に正規化する（他フィールドと同じ扱い）。
   */
  hasCrown?: boolean;
  /**
   * 所持中のリブートカード（2026-11-26 A班）。
   * 完全ダウンした味方のカードを拾うとここに入る。リブートバンで
   * 直近の1枚（配列の末尾）を使って持ち主を復活させる。
   * ownerId = カードの元プレイヤーの FighterState.id。
   */
  rebootCards?: { ownerId: string; ownerName: string }[];
  // 注意：上記4フィールドは optional。createBots（編集対象外ファイル）の
  // FighterState リテラルを壊さないためで、エンジンが初回 updateGame で
  // デフォルト値（false/false/false/100）に正規化する。プレイヤーは
  // makePlayer で最初から設定される。
}

/**
 * キルフィード項目の死因の種別（28巡 ST-8）。
 * 本家（Wiki「Message Feed」）は環境死に専用文型を使うため、描画側が
 * 文型を分けるためのもの。未設定＝通常の武器キル（"kill" と同義）。
 * - "kill"：通常の武器キル（`{killer} が {victim} を倒した {武器}`）。
 * - "storm"：ストーム死（`Player 1 was lost in the storm`。キラー・武器なし）。
 * - "surge"：サージ死（`Player 1 was eliminated by the storm surge`）。
 * - "storm-credit"：キルクレジット付きストーム死／サージ死
 *   （`Player 1 eliminated Player 2 in the storm`）。
 * - "storm-knock"：ストームによるノック
 *   （`Player 1 was knocked out by the storm`）。
 * - "bus-thanks"：バスドライバーへの感謝（29巡 E-11）
 *   （`[name] has thanked the bus driver.`。キラー・武器なし。
 *   描画は kind で分岐し、killer の名前から文言を組み立てる）。
 */
export type KillFeedKind =
  | "kill"
  | "storm"
  | "surge"
  | "storm-credit"
  | "storm-knock"
  | "bus-thanks";

export interface KillFeedEntry {
  killer: string;
  victim: string;
  weaponName: string;
  at: number;
  /** 死因の種別（28巡 ST-8）。未設定＝通常の武器キル。 */
  kind?: KillFeedKind;
  /** キラーのバトルパスレベル（16巡 B-3。ボットのみ付与。未設定＝表示なし）。 */
  killerLevel?: number;
  /** 被害者のバトルパスレベル（同上）。 */
  victimLevel?: number;
}

export type StormState = "waiting" | "shrinking" | "done";

export interface StormPhase {
  /** 縮小前の待機時間（秒）。 */
  waitTime: number;
  /** 縮小にかかる時間（秒）。 */
  shrinkTime: number;
  /**
   * 円外ダメージ/秒（最大HPに対する割合%。最大HP=100のため数値＝dps）。
   * 本家通りフェーズ0は0%、1〜5は1%、6は2%、7は5%、8は8%、9〜12は10%。
   * シールドでは防げない（HPに直接入る。1702 Team A #2・#3）。
   */
  damagePct: number;
  /** 縮小後の半径（開始時 1500 に対する倍率）。 */
  radiusFactor: number;
  /**
   * 縮小時の中心の最大移動距離（m。本家はフェーズ1〜6が0m、7から
   * 150/120/120/48/66m。xcordはマップの小ささに合わせて本家×0.66に
   * 縮小（99/79/79/32/44m）。0302 #1）。
   */
  moveDistance: number;
}

export type GamePhase = "lobby" | "spawn" | "bus" | "playing" | "ended";

/** チームの人数（Plan A・味方ボット。2026-11-25）。1=ソロ／2=デュオ／3=トリオ／4=スクワッド（19巡 L-1 でトリオ追加）。 */
export type TeamSize = 1 | 2 | 3 | 4;

/**
 * ゲームモード（P8・2026-11-25 前提条件）。
 * br = バトルロイヤル（建築あり・80人）、zeroBuild = ゼロビルド、
 * creative = クリエ（自由建築）、duel = 1v1、
 * reload = リロード（建築あり・40人・小さいストーム。Doomsday Island）。
 * createGame(seed, { mode }) で指定する。既存の createGame(seed) は
 * デフォルト mode "br"・botCount 99・storm true で従来通り動く。
 */
export type GameMode = "br" | "zeroBuild" | "creative" | "duel" | "reload";

export interface CreateGameOptions {
  mode?: GameMode;
  /** チームの人数（Plan A。br / zeroBuild のときだけ有効。既定 1=ソロ）。 */
  teamSize?: TeamSize;
  /** ボット数（0..99。デフォルト 99。duel の既定は 1）。 */
  botCount?: number;
  /** ストーム有無（デフォルト true。false = ストームなし・縮小しない。duel では false 固定）。 */
  storm?: boolean;
  /** 1v1 の設定（先取・ライバルのレベル・サイフォン。duel のときだけ使う）。 */
  duel?: DuelOptions;
}

/** 1v1 の先取数（5／7／10 から選択可。既定 5）。 */
export type DuelFirstTo = 5 | 7 | 10;
/** ライバル（ボット）のレベル（Lv5=中・Lv7=中高・Lv9=高。既定 Lv7）。 */
export type DuelBotLevel = 5 | 7 | 9;
/** 1v1 の設定（ロビーで選ぶ。createGame の opts.duel で渡す）。 */
export interface DuelOptions {
  firstTo?: DuelFirstTo;
  botLevel?: DuelBotLevel;
  /** サイフォン（撃破で体力＋50・シールド＋50）。既定 true。 */
  siphon?: boolean;
}

/** 1v1 の進行フェーズ（countdown=バリア＋3秒／fighting／respawn=即リスポーン待ち／ended）。 */
export type DuelPhase = "countdown" | "fighting" | "respawn" | "ended";

/** 1v1 の対戦状態（GameState.duel。詳細は fortniteDuel.ts）。 */
export interface DuelState {
  firstTo: DuelFirstTo;
  botLevel: DuelBotLevel;
  siphon: boolean;
  phase: DuelPhase;
  /** カウントダウンの残り（秒。countdown のときだけ有効）。 */
  countdownLeft: number;
  /** リスポーンまでの残り（秒。respawn のときだけ有効）。 */
  respawnLeft: number;
  /** 現在のラウンド数（1 から始まり撃破ごとに +1）。 */
  round: number;
  playerScore: number;
  rivalScore: number;
  /** 勝者のファイター id（決着時のみ。未決着は null）。 */
  winnerId: string | null;
  /** 試合開始時刻（state.time。所要時間の計算用）。 */
  startTime: number;
  /** 試合終了時刻（state.time。未終了は null）。 */
  endTime: number | null;
}

// ---- フォートナイト Plan B：サーバー権威 1v1 オンライン対戦（2026-11-25） ----
// クライアント→サーバーは入力（FortniteOnlineInput）だけ。位置・体力・武器・
// スコアはサーバー（fortniteOnlineServer.js）が決め、20Hz のスナップショット
// （FortniteOnlineSnapshot）で両者へ送る。クライアントは位置・体力を送らない。
// 1人の人間プレイヤーはボットと同じ FighterState として扱う（isBot=false の
// FighterState を state.bots[0] に入れる。描画・HUD はボットと同じ経路）。

/** クライアント→サーバーへ送る入力（20Hz。状態値は含まない）。 */
export interface FortniteOnlineInput {
  moveX: number; // -1..1（右+）
  moveZ: number; // -1..1（前+）
  yaw: number;
  pitch: number;
  firing: boolean;
  jump: boolean;
  sprint: boolean;
  reload: boolean;
  aiming: boolean;
  crouchHeld?: boolean;
  /** 1..2 の武器スロット。0 = 変更なし。 */
  slot: number;
}

/** サーバーが決めた1人のファイターの状態（スナップショット1人分）。 */
export interface FortniteOnlineFighterSnap {
  slot: 0 | 1;
  id: string;
  name: string;
  isBot: boolean;
  pos: Vec3;
  yaw: number;
  pitch: number;
  hp: number;
  shield: number;
  alive: boolean;
  kills: number;
  currentSlot: number;
  weaponDefId: string | null;
  ammoInMag: number;
  ammoReserve: number;
  slots: ({ defId: string; ammoInMag: number } | null)[];
  crouching: boolean;
  aiming: boolean;
  firing: boolean;
  grounded: boolean;
  damageDealt: number;
}

/** サーバー→クライアントのスナップショット（20Hz）。 */
export interface FortniteOnlineSnapshot {
  roomId: string;
  seq: number;
  time: number;
  phase: "waiting" | "countdown" | "fighting" | "respawn" | "ended";
  countdownLeft: number;
  respawnLeft: number;
  round: number;
  firstTo: number;
  scores: [number, number];
  winnerId: string | null;
  winnerSlot: number;
  fighters: [FortniteOnlineFighterSnap | null, FortniteOnlineFighterSnap | null];
  killFeed: KillFeedEntry[];
  events: { type: string; [key: string]: unknown }[];
}

/** オンライン1v1のセッション（ロビー→ゲームへの受け渡し）。 */
export interface FortniteOnlineSession {
  roomId: string;
  code: string;
  /** 自分のスロット（0=ホスト／1=ゲスト）。 */
  slot: 0 | 1;
  /** 相手の表示名（待機中は null。matched で決まる）。 */
  peerName: string | null;
  firstTo: number;
}

/** オンライン対戦の切断・終了の通知。 */
export interface FortniteOnlinePeerEvent {
  roomId: string;
  slot: number;
  name?: string;
  /** 再参加の猶予（ms）。切断通知のときだけある。 */
  graceMs?: number;
  /** 不戦勝・不戦敗のときの勝者スロット。 */
  winnerSlot?: number;
  reason?: string;
}

/**
 * リブートカード（DBNO・2026-11-26 A班）。
 * 完全ダウンした味方が落とす。味方が近くを通ると自動で拾う。
 * expiresAt（ゲーム内秒）を過ぎると消滅する（落下から約60秒）。
 */
export interface RebootCard {
  id: number;
  pos: Vec3;
  /** カードの元プレイヤーの FighterState.id。 */
  ownerId: string;
  /** カードの元プレイヤーの表示名（HUD 表示用）。 */
  ownerName: string;
  /** 消滅時刻（ゲーム内秒。state.time と比較）。 */
  expiresAt: number;
}

/**
 * 地面に落ちているビクトリークラウン（C-54・Infinite S1 v44.00）。
 * クラウン保持者（当面は保持者ボット。C-57 で本物の Infinite へ）の
 * 撃破時に落とす。誰でも拾えるが、拾った者は保持者にならず、その場で
 * 体力・シールドが全回復して王冠は消滅する（消耗品）。
 * expiresAt（ゲーム内秒）を過ぎると消滅する（落下から約60秒＝本家の1分）。
 * インベントリの枠は取らない。
 */
export interface VictoryCrownDrop {
  id: number;
  pos: Vec3;
  /** クラウンの元保持者の FighterState.id。 */
  ownerId: string;
  /** クラウンの元保持者の表示名（HUD 表示用）。 */
  ownerName: string;
  /** 消滅時刻（ゲーム内秒。state.time と比較）。 */
  expiresAt: number;
}

/**
 * リブートバン（DBNO・2026-11-26 A班）。
 * マップ内の固定位置（POI付近に 2〜3台）。カード所持者が近くで
 * Eキー10秒チャンネルするとカードの持ち主がバン位置に復活する。
 * 使用後は cooldownUntil（ゲーム内秒）まで使えない（約60秒）。
 */
export interface RebootVan {
  id: number;
  pos: Vec3;
  /** 次に使えるようになる時刻（ゲーム内秒）。0 = すぐ使える。 */
  cooldownUntil: number;
}

/**
 * ジップライン／アセンダー（A-24・2026-12-07 Team B）。
 * a・b は線の両端（3次元）。"zipline" は斜めの移動用ワイヤー、
 * "ascender" は垂直方向の昇降用ワイヤー（本家は POI の壁面等にある
 * 縦のジップライン）。エンジンは両方とも同じ搭乗処理で扱う
 * （乗った側の端から反対の端へ進む。アセンダーは下端から乗ると上へ進む）。
 * 進行速度 ZIPLINE_RIDE_SPEED は設計値（本家の実測値は未確認）。
 */
export interface Zipline {
  id: number;
  kind: "zipline" | "ascender";
  /** 始端。 */
  a: Vec3;
  /** 終端。 */
  b: Vec3;
}

export interface GameState {
  seed: number;
  /** ゲームモード（P8。createGame の opts.mode。デフォルト "br"）。 */
  mode: GameMode;
  /** チームの人数（Plan A。1=ソロ／2=デュオ／3=トリオ／4=スクワッド。既定 1）。 */
  teamSize: TeamSize;
  /** 1v1 の対戦状態（mode "duel" のときだけある。詳細は fortniteDuel.ts）。 */
  duel?: DuelState | null;
  time: number;
  phase: GamePhase;
  world: World;
  player: FighterState;
  bots: FighterState[];
  pieces: BuildPiece[];
  loot: LootItem[];
  /** 宝箱（スポットごとに50%で出現。開封前は loot には出さない）。 */
  chests: Chest[];
  /** その他コンテナ（マップ #14・#29・2026-11-26 Team B。弾薬箱・金庫・レジ・野菜ボックス・釣りバレル）。 */
  containers: Container[];
  /** サプライラマ（マップ #15・2026-11-26 Team B。1試合5体）。 */
  llamas: Llama[];
  /** 補給物資（マップ #16・2026-11-26 Team B。風船付きで落下する）。 */
  supplyDrops: SupplyDrop[];
  /** 乗り物（マップ #10・2026-11-26 Team B。車のみ。ボート・チョッパーは対象外）。 */
  vehicles: Vehicle[];
  /** 建物の壁・屋根のパーツ（マップ #19・2026-11-26 Team B。HPを持ち、壊すと素材が出る）。 */
  buildingParts: BuildingPart[];
  /**
   * 地面に落ちているビクトリークラウン（2102 #1・2026-11-26）。
   * クラウン保持者の完全ダウン時に作られ、誰かが拾うか約60秒で消滅すると消える。
   */
  crownDrops: VictoryCrownDrop[];
  /**
   * 地面に落ちているリブートカード（DBNO・2026-11-26 A班）。
   * 完全ダウン時に作られ、味方が拾うか約60秒で消滅すると消える。
   */
  rebootCards: RebootCard[];
  /**
   * リブートバン（DBNO・2026-11-26 A班。br / zeroBuild のみ 2〜3台）。
   * creative / duel では空。
   */
  rebootVans: RebootVan[];
  /**
   * ランチパッド（ジャンプパッド。1102 #13）。
   * 乗ると高く跳ぶ。createGame が POI の近くに配置する。
   * 車・バイク等の乗り物本体は未実装（報告書に理由と次の手順を記載）。
   */
  launchPads: Vec3[];
  /**
   * ジップライン／アセンダー（A-24・2026-12-07 Team B）。
   * a・b は両端（アセンダーは a が下・b が上）。搭乗はエンジンの
   * stepZiplineRides／tryBoardZipline が行う。自動使用は
   * stepAutoActions（設定 autoUseZiplines＋タッチ操作のときだけ）。
   * ワールド生成での配置は未実装（createGame は空で初期化する。
   * 配置と描画はワールド／画面チームへの申し送り。プローブは合成の
   * ジップラインを state.ziplines へ入れて検証する）。
   */
  ziplines: Zipline[];
  /**
   * ドアの状態（0702 #8・2026-11-26）。createGame が world.buildings の
   * doors から作る。閉じたドアは移動と視線（弾）を遮る。
   */
  doors: DoorState[];
  storm: {
    /** false = ストームなし（P8。createGame の opts.storm=false）。 */
    enabled: boolean;
    center: Vec3;
    radius: number;
    targetCenter: Vec3;
    targetRadius: number;
    phaseIndex: number;
    timer: number;
    state: StormState;
    /**
     * ストームサージの前回発動からの経過時間（秒。1702 Team A #7）。
     * 5秒ごとにサージ判定を行う。
     */
    surgeTimer: number;
    /**
     * ストームサージの現在のダメージ閾値（16巡 ST-2。生存者の与ダメージ
     * 平均。サージ判定のタイミングで更新する。描画ラウンドが HUD の
     * 「X/50」表示を「X/<この値>」に置き換えるための露出。初回計算
     * まではフォールバック値 50）。
     */
    surgeThreshold: number;
  };
  killFeed: KillFeedEntry[];
  /** エンジンが排出した未再生の音イベント（2026-11-25 音班。UIが毎フレーム取り出す）。 */
  soundEvents: SoundEvent[];
  winnerId: string | null;
  /** バスの現在位置（bus フェーズで使う）。 */
  busPos: Vec3;
  busT: number;
  /**
   * スポーン島の残り時間（秒。19巡 L-2）。phase === "spawn" のときだけ
   * 10 から減り、0 になるとエンジンが装備をリセットして startBus を呼ぶ。
   * それ以外は 0。
   */
  spawnT: number;
  /**
   * スポーン島開始時点の nextId（19巡 L-2）。この値以上の id の建築ピースは
   * スポーン島で建てたものとして、島終了時に除去する。
   */
  spawnPieceIdStart: number;
  /** 連番 ID の払い出し。 */
  nextId: number;
  /**
   * BP-14（26巡）：この試合で発見済みのネームドロケーション名。
   * 試合中の重複記録を防ぐための一時記録（シーズン通算の重複除去は
   * クエスト側の保存データで行う）。未設定のときは stepPoiVisits が
   * 遅延初期化する（旧セーブ・テスト用 state との互換のため任意）。
   */
  poiVisitedThisMatch?: Set<string>;
  stats: {
    kills: number;
    placement: number;
    survivalTime: number;
    damageDealt: number;
    /** プレイヤーの移動距離（m）。playing 中のみ加算（D班・クエスト用）。 */
    distanceTraveled: number;
    /** プレイヤーが開封した宝箱の数（報酬計算用。XP +10・Vコイン +5/個）。 */
    chestsOpened: number;
    /** プレイヤーが開封した隠し宝箱の数（裏技 F2。1試合1個まで。Vコイン +100/個）。 */
    secretChestsOpened: number;
    /** この試合でプレイヤーが得た Bars の合計（マップ #24・結果画面用）。 */
    barsEarned?: number;
    /**
     * クリエイティブでこのセッションに付与済みの XP（19巡 新-3）。
     * エンジンがプレイ時間・建築数に応じて加算していく。セッション上限
     * CREATIVE_XP_SESSION_CAP（fortniteCreative.ts）で頭打ち。
     */
    creativeXpAwarded?: number;
    /** クリエイティブの累計プレイ時間（秒。19巡 新-3。playing 中のみ加算）。 */
    creativePlaySeconds?: number;
    /** クリエイティブで建てたピース数（19巡 新-3。XP 計算用）。 */
    creativePiecesBuilt?: number;
  };
}

/**
 * チーム判定ヘルパー（Plan A・味方ボット。2026-11-25）。
 * teamId が 0 / 未設定の者はチームなし（全員が敵同士）。同じ 0 でない
 * teamId を持つ者同士だけが味方。ソロ（全員 teamId 0）では
 * isTeammate は常に false になり、従来の FFA 挙動と同一になる。
 */
export function isTeammate(a: FighterState, b: FighterState): boolean {
  const ta = a.teamId ?? 0;
  const tb = b.teamId ?? 0;
  return ta !== 0 && ta === tb;
}

/** プレイヤーの味方ボット（生死を問わず。HUD 表示用）。 */
export function getAllies(state: GameState): FighterState[] {
  const teamId = state.player.teamId ?? 0;
  if (teamId === 0) return [];
  return state.bots.filter((b) => (b.teamId ?? 0) === teamId);
}

/** 生存中のプレイヤーの味方ボット。 */
export function aliveAllies(state: GameState): FighterState[] {
  return getAllies(state).filter((b) => b.alive);
}

/**
 * ダウン中の味方（DBNO・2026-11-26 A班）。
 * プレイヤー本人も含む（プレイヤーがダウン中のとき）。alive=true だが
 * downed=true の者を返す。ソロでは常に空。
 */
export function downedAllies(state: GameState): FighterState[] {
  const all = [state.player, ...state.bots];
  return all.filter((f) => f.downed === true && f.alive);
}

/**
 * 指定ファイターから最も近いダウン中の味方（DBNO・2026-11-26 A班）。
 * 蘇生の対象探し用（プレイヤー・味方ボット共通）。maxDist m 以内、
 * 無ければ null。ダウンしていない味方・敵は返さない。
 */
export function nearestDownedTeammate(
  state: GameState,
  f: FighterState,
  maxDist: number,
): FighterState | null {
  let best: FighterState | null = null;
  let bestD = maxDist;
  for (const other of [state.player, ...state.bots]) {
    if (other === f) continue;
    if (!other.alive || other.downed !== true) continue;
    if (!isTeammate(f, other)) continue;
    const d = Math.hypot(other.pos.x - f.pos.x, other.pos.z - f.pos.z);
    if (d <= bestD) {
      bestD = d;
      best = other;
    }
  }
  return best;
}

/**
 * 指定ファイターから最も近い、使える状態のリブートバン（DBNO・2026-11-26 A班）。
 * クールダウン中のバンは返さない。maxDist m 以内、無ければ null。
 */
export function nearestReadyRebootVan(
  state: GameState,
  f: FighterState,
  maxDist: number,
): RebootVan | null {
  let best: RebootVan | null = null;
  let bestD = maxDist;
  for (const van of state.rebootVans) {
    if (van.cooldownUntil > state.time) continue;
    const d = Math.hypot(van.pos.x - f.pos.x, van.pos.z - f.pos.z);
    if (d <= bestD) {
      bestD = d;
      best = van;
    }
  }
  return best;
}

/** プレイヤーのチームに生存者がいるか（プレイヤー本人を含む）。 */
export function playerTeamAlive(state: GameState): boolean {
  if (state.player.alive) return true;
  return aliveAllies(state).length > 0;
}

/**
 * 生存中のチーム数（ボット専用スクワッド・2026-11-27 Team A）。
 * プレイヤーのチームが生存していれば 1。敵ボットは生存中の異なる
 * teamId の数だけ数える（同じ teamId の生存ボットは1チーム）。
 * teamId=0 の生存ボットは1人1チーム。ソロでは生存者数と等しい。
 * teamPlacement はここから導かれるため、順位もチーム単位になる。
 */
export function aliveTeamCount(state: GameState): number {
  let n = playerTeamAlive(state) ? 1 : 0;
  const seen = new Set<number>();
  for (const b of state.bots) {
    if (!b.alive || isTeammate(b, state.player)) continue;
    const tid = b.teamId ?? 0;
    if (tid === 0) {
      n++;
    } else if (!seen.has(tid)) {
      seen.add(tid);
      n++;
    }
  }
  return n;
}

/**
 * プレイヤーのチームの現在の順位（チーム単位）。
 * チーム生存中は aliveTeamCount、チーム全滅時は aliveTeamCount + 1。
 * ソロでは従来の aliveCount(state) と等しい。
 */
export function teamPlacement(state: GameState): number {
  const n = aliveTeamCount(state);
  return playerTeamAlive(state) ? n : n + 1;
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
  | "whiz"
  | "hit"
  | "headshot"
  | "kill"
  | "build"
  | "build-break"
  // 弾の着弾音（29巡 N-20・v10.00「Added new bullet impact sounds」）。
  // 建築ピースへの非破壊命中・地面や地形への命中で鳴る短い音。
  // 破壊時は build-break が鳴る（素材別の分離は今後の課題）。
  | "bullet-impact"
  | "harvest"
  // 弱点ヒット専用音（24巡 N-11・v8.00「弱点ヒット音を改善」）。
  // 通常の harvest より高く明るい音で、弱点に当たった手応えを分からせる。
  | "harvest-weak"
  | "pickup"
  // クラウン拾得専用音（17巡 N-2）。汎用 pickup とは別物にする。
  | "crown-pickup"
  | "chest"
  | "chest-hum"
  | "shield"
  | "shield-break"
  | "heal"
  | "storm"
  | "storm-warning"
  | "storm-tick"
  | "victory"
  | "quest-complete"
  | "level-up-fanfare"
  | "bus"
  // バスドライバーへの感謝音（29巡 E-11）。Bキーで感謝したときに鳴る
  // 短いチャイム。フィード表示（pushBusThanksFeed）と対で使う。
  | "bus-thanks"
  | "click"
  | "reload"
  | "damage"
  | "footstep"
  | "footstep-wood"
  | "footstep-stone"
  | "footstep-metal"
  | "footstep-dirt"
  | "jump"
  | "land"
  // ハードル／マントル音（29巡 N-19・v34.00「The mantling sound effect
  // volume has been adjusted」＝マントル音の存在が前提）。段差の乗り上がり・
  // よじ登り成立時に鳴る短い音。音色・到達距離は未確認のため設計値。
  | "mantle"
  | "glider-deploy"
  | "glider-wind"
  | "emote-dance"
  | "emote-floss"
  | "emote-robot"
  | "emote-cheer"
  | "emote-taunt"
  | "emote-wave"
  | "weapon-equip"
  | "heal-use"
  | "heal-bandage"
  | "heal-drink"
  | "revive"
  | "reboot-horn"
  | "launchpad"
  | "bus-horn"
  | "door"
  | "downed"
  // B-1〜B-4（2026-11-27 Team B。補給物資・車・スライド・リブート完了の音）。
  | "supply-drop-beep"
  | "supply-drop-fall"
  | "supply-drop-land"
  | "supply-balloon-pop"
  | "supply-drop-open"
  // コンテナ（弾薬箱・金庫など）の開封音（24巡 N-12）。
  | "container-open"
  | "vehicle-engine"
  | "vehicle-horn"
  | "vehicle-explosion"
  | "slide-start"
  | "slide"
  | "reboot-complete"
  // B-1〜B-13（2026-11-27 1502 Team B。エディット確定・ラマ・
  // ストームシックネス警告・ADS／しゃがみ・ヘッドショット＋シールドブレイク）。
  | "edit-confirm"
  | "llama-break"
  | "llama-baa"
  | "storm-sickness-warning"
  | "ads-in"
  | "ads-out"
  | "crouch-in"
  | "crouch-out"
  | "headshot-shield-break";

/**
 * エンジンからUIへ渡す音イベント（2026-11-25 エモート・音班）。
 * エンジン（fortniteEngine.ts）は行動が起きた箇所で emitSound() を呼び、
 * UI（FortniteGame.tsx）は毎フレーム drainSoundEvents() で取り出して
 * playSound() する。pos があれば距離減衰・ステレオパンを付ける。
 * volume は 0..1 の追加倍率（距離減衰と掛け合わせる）。
 */
export interface SoundEvent {
  name: SoundName;
  pos?: Vec3;
  volume?: number;
  /**
   * 距離減衰の最大距離（m）。UI 側 spatialParams の maxDist に渡す。
   * 省略時は既定 120m。リブートバンのホーンのように遠くまで聞こえる
   * べき音だけ大きくする（0502 #10）。
   */
  maxDist?: number;
  /**
   * 音を出したのがローカルプレイヤー本人か（24巡 N-6）。
   * 本家は自分の武器音＝ドライな2Dステレオ、他人の音＝モノラル＋リバーブ
   * のため、UI 側は shot-* で isSelf が true のときに playSound へ
   * dry: true を渡す。省略時は他人扱い。
   */
  isSelf?: boolean;
}

// ---- モジュール間API（各班はこのシグネチャで export すること） ----
// fortniteTerrain.ts:
//   export function createWorld(seed: number): World
//   export function randomPointInCircle(world: World, rng: () => number, maxR: number): Vec3
//   World.pois は12か所のPOI（2330-map #1・#2・#3。現行シーズンの12名・固定座標）。
//   建物はPOIごとに3〜6棟で、道路沿いに並び向きを道路に揃える（2330-map #28）。
//   Building.poi/kind/rooms/accent/steps を持つ。宝箱スポットはPOIごとに
//   6〜10個＋野外30個＋ランドマーク各2個（約150か所。2330-map #17）。
//   World.landmarks/roads/bridges/lakes は Team B との共有契約（2330-map #4・#7）。
//   getBiome(x, z) はバイオーム判定の純粋関数（2330-map #9）。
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
//   export function placeBlockReason(state: GameState, owner: FighterState, type: BuildPieceType): PlaceBlockReason | null // 置けない理由（2026-12-07 Team C）
//   export function placePiece(state: GameState, owner: FighterState, type: BuildPieceType): BuildPiece | null
//   export function pieceObstacleAt(state: GameState, gx: number, gz: number, level: number): boolean // 障害物（建物の壁・生きたプロップ）との重なり（D-27）
//   export function placeWouldBePending(state: GameState, owner: FighterState, type: BuildPieceType): boolean // 黄色の未完成になるか
//   export function stepPendingPieces(state: GameState): BuildPiece[] // 障害物が消えた黄色ピースを完成させる
//   export function pieceLimitForMode(mode: GameMode): number // BR 1200・デュエル 300・クリエ 500・ゼロビルド 0（2026-12-07 Team C）
//   export function damagePiece(state: GameState, pieceId: number, dmg: number): boolean // true=破壊
//   export function applyEditPreset(piece: BuildPiece, preset: "window" | "door"): boolean // 窓 [1]・ドア [4,7] の開口プリセット（2026-12-07 Team C）
//   export function canEditPiece(owner: FighterState, piece: BuildPiece): boolean // 自分・チームメイトのピースを編集可（2026-12-07 Team C）
//   export const EDIT_RANGE: number // = 5（P1。エディット対象を探す距離）
//   export function findEditTarget(state: GameState, owner: FighterState): BuildPiece | null
//   export function togglePieceEdit(piece: BuildPiece): boolean // 穴の開閉を反転し、新しい edited を返す
//   export function pieceEditTiles(piece: BuildPiece): number[] // 開いているタイル一覧（0702 #4）
//   export function toggleEditTile(piece: BuildPiece, tile: number): boolean
//   export function tileIndexAtPiece(piece: BuildPiece, baseY: number, origin: Vec3, dir: Vec3): number | null
// fortniteCreative.ts（クリエ・2026-11-25）:
//   export const CREATIVE_VERSION: number // = 1（保存JSONのバージョン）
//   export const CREATIVE_PIECE_LIMIT: number // = 500（島あたりのピース上限）
//   export const CREATIVE_ISLAND_HALF: number // = 200（島の半辺・m）
//   export const CREATIVE_MATERIALS: number // = 9999（素材・各）
//   export const CREATIVE_FLY_SPEED: number // = 12（フライ速度 m/s。Shiftで2倍）
//   export const CREATIVE_FLY_DOUBLE_PRESS_MS: number // = 350
//   export const CREATIVE_DELETE_RANGE: number // = 5（削除の到達距離・m）
//   export function createCreativeWorld(seed: number): World
//   export type CreativeGravity = "normal" | "low" | "high"
//   export type CreativeTimeLimit = 0 | 300 | 600
//   export function getCreativeSettings(): CreativeSettings
//   export function setCreativeSettings(next: Partial<CreativeSettings>): CreativeSettings
//   export function loadCreativeSettings(): CreativeSettings
//   export function creativeTimeUp(state: GameState, settings: CreativeSettings): boolean
//   export function wallHoleSegments(): { dx, dy, dz, w, h, d }[]
//     // エディットで穴が開いた壁の分割ボックス（1v1班と共有。穴の部分だけ描かない）
//   export const CREATIVE_SLOT_COUNT: number // = 3
//   export function listCreativeSlots(): (CreativeSlot | null)[]
//   export function saveCreativeIsland(slotIndex: number, name: string, pieces: BuildPiece[]): CreativeSlot | null
//   export function loadCreativeIsland(slotIndex: number): LoadCreativeResult
//   export function clearCreativeSlot(slotIndex: number): void
//   export function exportCreativeIsland(slotIndex: number): string | null
//   export function importCreativeIsland(slotIndex: number, json: string): LoadCreativeResult
//   export function applyIslandPieces(state: GameState, data: SavedIslandData): number
//   export function islandSignature(pieces: BuildPiece[]): string
//   export function creativeDeleteTarget(state: GameState, f: { pos: Vec3; yaw: number; id: string }): BuildPiece | null
// fortniteBots.ts:
//   export const BOT_NAMES: string[]
//   export function createBots(count: number, rng: () => number): FighterState[]
//   export function updateBots(state: GameState, dt: number): void
// fortniteDuel.ts（1v1・2026-11-25）：
//   export const DUEL_ARENA_HALF: number // = 20（アリーナは 40×40m）
//   export const DUEL_COUNTDOWN: number // = 3（ラウンド開始のバリア＋カウントダウン・秒）
//   export const DUEL_RESPAWN_DELAY: number // = 3（即リスポーンまでの待ち時間・秒）
//   export const DUEL_SIPHON_HP: number // = 50（撃破回復・体力）
//   export const DUEL_SIPHON_SHIELD: number // = 50（撃破回復・シールド）
//   export const DUEL_WIN_XP: number // = 20（勝利報酬 XP）
//   export const DUEL_WIN_VCOINS: number // = 10（勝利報酬 Vコイン）
//   export const DUEL_RIVAL_NAME: string // = "ライバル"
//   export function createDuelState(opts?: DuelOptions): DuelState
//   export function duelBotSkill(level: DuelBotLevel): number // Lv5=0.5・Lv7=0.7・Lv9=0.9
//   export function giveDuelLoadout(f: FighterState): void // ポンプ＋AR＋ミニ2＋木500・弾薬各30
//   export function createDuelArenaPieces(state: GameState): void // 遮蔽物（箱2個＝壁ピース2枚）
//   export function resetDuelRound(state: GameState): void // 建築リセット＋両者リスポーン＋カウントダウン
//   export function startDuel(state: GameState): void // バスなしでアリーナ直行・phase "playing"
//   export function applyDuelSiphon(duel: DuelState, killer: FighterState): void
//   export function recordDuelKill(duel: DuelState, killer: FighterState | null, player: FighterState): boolean // true=決着
// fortniteEngine.ts:
//   export function createGame(seed?: number, opts?: CreateGameOptions): GameState
//   // チーム（A-4・2026-11-27 Team A：味方ボットは作らない）：
//   // createGame(seed, { teamSize: 2 | 3 | 4 }) は br / zeroBuild のときだけ有効
//   // （duel / creative は強制 teamSize=1）。本家はボットを人間の味方に
//   // しないためプレイヤーは常に teamId=0。ボット同士はチームモードで
//   // teamSize 人ずつのボット専用スクワッドに分け、teamId を 1 から順に
//   // 振る（2026-11-27 Team A）。ソロ・duel・creative では全員 teamId=0。
//   // ボット総数 99 は維持。
//   // teamSize は DBNO・リブート・順位のチームモード判定に使う。
//   // firePellet / tryPickaxeAttack は味方（isTeammate）と味方所有の
//   // 建築ピースを標的から外す（味方の建築は弾を遮らない・壊されない）。
//   // 勝敗はチーム単位：プレイヤー死亡時は味方生存中なら ended にせず観戦へ
//   // 移り、チーム全滅で敗北（placement = teamPlacement）、敵全滅でチーム勝利
//   // （winnerId = player.id・placement=1）。キル報酬は自分のキルのみ
//   // （stats.kills はプレイヤーのキルのみ。味方のキルは味方本人の kills）。
//   export const INTERACT_RANGE: number // = 2.5（P6。Eキー・インタラクトの到達距離）
//   export const CHEST_SPAWN_RATE: number // = 0.5（宝箱班。スポットごとの出現率）
//   export const CHEST_RARE_RATE: number // = 0.1（宝箱班。レア宝箱への置き換わり率）
//   export const CHEST_OPEN_TIME: number // = 1.0（宝箱班。Eキー長押しの開封時間・秒）
//   export const CHEST_HUM_RANGE: number // = 15（宝箱班。環境音が聞こえる距離・m）
//   export const CHEST_XP: number // = 1000（宝箱班。開封1個あたりのバトルパスXP。0902 #8）
//   export const CHEST_VCOINS: number // = 5（宝箱班。開封1個あたりのVコイン）
//   export function nearestUnopenedChest(state: GameState, f: FighterState, maxDist: number): Chest | null
//   export function makeChestContents(state: GameState, chest: Chest): LootItem[] // 5アイテム構成のうちルート4件を生成（Vコインは報酬計算で扱う）
//   export function openChest(state: GameState, chest: Chest, opener: FighterState): LootItem[]
//   export function startInteract(state: GameState, f: FighterState, kind: InteractKind, duration: number, targetPos: Vec3, onComplete: () => void, targetId?: number | null): boolean
//   export function cancelInteract(state: GameState, f: FighterState): void
//   // 修理（B-2・2026-11-27 エンジン側。チャンネル式・素材予約＋返金方式）：
//   export const REPAIR_RANGE: number // = 5（修理の到達距離・m。ピース中心までの3D距離。仮定値）
//   export const REPAIR_HP_PER_SEC: number // = 32（修理速度・HP/秒。建築ランプ 16 の2倍「建築と同程度だが速い」。仮定値）
//   export const REPAIR_MIN_DURATION: number // = 0.5（最短チャンネル時間・秒。仮定値）
//   export function repairCostFor(piece: BuildPiece): number // 修理コスト = ceil(10 × ダメージ割合)。本家 Wiki「Building」
//   export function findRepairTarget(state: GameState, f: FighterState): BuildPiece | null // 自分のダメージ済みピースを前方・5m以内で探す
//   // 足音の遮蔽（B-6・2026-11-27 エンジン側。地形・建物・ピースでレイキャスト）：
//   export const FOOTSTEP_OCCLUDED_ONE: number // = 0.7（遮蔽物1つのときの音量倍率）
//   export const FOOTSTEP_OCCLUDED_MULTI: number // = 0.5（遮蔽物2つ以上のときの音量倍率）
//   export function footstepOcclusionFactor(state: GameState, from: Vec3, to: Vec3): number // 遮蔽なし=1・1つ=0.7・2つ以上=0.5
//   // ダウン（DBNO）・蘇生・リブート（2026-11-26 A班）：
//   export const REVIVE_TIME: number // = 10（蘇生の長押し時間・秒）
//   export const REVIVE_HP: number // = 30（蘇生後の体力）
//   export const BLEEDOUT_SECONDS: number // = 50（ダウン中の気力・秒。100HPを2/秒で削る。0302調査で60→50に訂正）
//   export const DOWNED_INVULN_SECONDS: number // = 3（ダウン直後の無敵・秒。0302調査の追加指示）
//   export const REBOOT_CARD_EXPIRE_SECONDS: number // = 60（カード消滅まで・秒）
//   export const REBOOT_CHANNEL_TIME: number // = 10（バンのチャンネル時間・秒。ゼロビルド値。S-3 で br は 15秒に分離）
//   export const REBOOT_CHANNEL_TIME_BR: number // = 15（S-3。建築ありBRのリブート時間・秒）
//   export function rebootChannelTime(mode: GameMode): number // S-3。モード別のリブート時間（br 15秒・zeroBuild 10秒）
//   export const REBOOT_VAN_COOLDOWN: number // = 60（バンの使用後クールダウン・秒）
//   export const CRAWL_SPEED_MULT: number // = 0.4（這い速度＝通常の40%）
//   export function dbnoEligible(state: GameState, victim: FighterState): boolean
//   export function reviveFighter(state: GameState, target: FighterState): void
//   export function rebootFighter(state: GameState, owner: FighterState, vanPos: Vec3): void
//   export function nearestDownedTeammate(state: GameState, f: FighterState, maxDist: number): FighterState | null
//   export function nearestReadyRebootVan(state: GameState, f: FighterState, maxDist: number): RebootVan | null
//   export function downedAllies(state: GameState): FighterState[]
//   export const EDIT_RANGE: number // = 5（P1。エディット対象を探す距離）
//   export function findEditTarget(state: GameState, owner: FighterState): BuildPiece | null
//   export function togglePieceEdit(piece: BuildPiece): boolean // 穴の開閉を反転し、新しい edited を返す
//   export function pieceEditTiles(piece: BuildPiece): number[] // 開いているタイル一覧（0702 #4）
//   export function toggleEditTile(piece: BuildPiece, tile: number): boolean
//   export function tileIndexAtPiece(piece: BuildPiece, baseY: number, origin: Vec3, dir: Vec3): number | null
//   export const MANTLE_MAX_HEIGHT: number // = 1.2（P4。よじ登れる最大の高さ）
//   export function findMantleLedge(state: GameState, f: FighterState): MantleSurface | null
//   export const OVERSHIELD_MAX: number // = 50（ゼロビルド専用）
//   export const OVERSHIELD_REGEN_DELAY: number // = 5（被弾から回復開始までの秒数）
//   export const OVERSHIELD_REGEN_PER_SEC: number // = 7（回復速度 HP/秒）
//   export function getLootWeights(mode: GameMode): { weapon: number; ammo: number; heal: number; material: number; sniper: number }
//   // ゼロビルド：createGame(seed, { mode: "zeroBuild" }) で開始時装備
//   // （コモンピストル＋ミニシールド1個）・オーバーシールド・建築無効・
//   // グライダー再展開・落下致命傷→HP1生存が有効になる。
//   // クリエ：createGame(seed, { mode: "creative" }) で平らな空き島
//   // （400×400m・高低差なし・プロップなし）に1人で出現する。
//   // ボットなし・ストームなし・ルートなし・武器なし（つるはしのみ）。
//   // 素材は各9999で固定。Space二回押しでフライ（isFlying / toggleFly）。
//   // Deleteキーで狙ったピースを削除（deleteAimedPiece）。
//   // ピース上限 500／島。落下ダメージは島設定に従い、死なない（HP1で止まる）。
//   export function setAutoPickupWeapons(v: boolean): void // 武器の自動拾得 on/off（既定 off。1502項目7）
//   export function setAutoMaterialChange(v: boolean): void // 素材切れの自動切替 on/off（既定 on。0702 #7）
//   export function nearestWeaponLoot(state: GameState, f: FighterState, maxDist: number): LootItem | null
//   export function dropCurrentWeapon(state: GameState, f: FighterState): boolean // 現在の武器を地面に落とす（1502項目8）
//   export function dropAmmo(state: GameState, f: FighterState, ammoType: AmmoType, amount: number): number // 弾薬を地面に落とす（2026-11-26 Team C #5。戻り値 = 実際に落とした数）
//   export function dropMaterial(state: GameState, f: FighterState, material: BuildMaterial, amount: number): number // 素材を地面に落とす（2026-11-26 Team C #5。戻り値 = 実際に落とした数）
//   export function moveWeaponSlot(f: FighterState, from: number, to: number): boolean // スロット並べ替え（1502項目8）
//   export function isFlying(f: FighterState): boolean
//   export function toggleFly(state: GameState, f: FighterState): boolean
//   export function deleteAimedPiece(state: GameState, f: FighterState): BuildPiece | null
//   export const LAUNCHPAD_RADIUS: number // = 1.6（Team C・1102 #13。パッドの発動半径）
//   export const LAUNCHPAD_VY: number // = 22（Team C・1102 #13。跳躍初速 m/s。約 9.7m）
//   export function resetEdit(state: GameState, f: FighterState): boolean
//     // Team C・1102 #14。エディット中のリセット（穴を閉じてエディット解除）
//   export function startBus(state: GameState): void
//   export function dropPlayer(state: GameState): void // グライダー降下開始
//   export function updateGame(state: GameState, dt: number): void
//   export function getStormPhases(): StormPhase[]
//   音イベント（2026-11-25 エモート・音班）：
//   export const SOUND_EVENT_QUEUE_MAX: number // = 64
//   export function emitSound(state: GameState, name: SoundName, pos?: Vec3, volume?: number): void
//   export function drainSoundEvents(state: GameState): SoundEvent[]
//   export function shotSoundForKind(kind: WeaponDef["kind"]): SoundName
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
