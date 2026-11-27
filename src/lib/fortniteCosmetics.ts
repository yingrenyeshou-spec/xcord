// フォートナイトのスキン（コスメティック）カタログとロッカー保存。
// B班（スキン／ロッカー）が管理する。バトルパス班（D班）・ショップ班（C班）は
// このファイルの SKINS の id と unlockSkin を使って報酬スキンを付与すること。
// 保存先: localStorage "xcord:fortnite:cosmetics"（{ owned, equipped }）。
// SSR 安全（localStorage が無い環境では読み書きを何もしない）。
import type { Rarity } from "./fortniteTypes";

export interface FortniteSkin {
  id: string;
  name: string;
  rarity: Rarity;
  shirtColor: string;
  pantsColor: string;
  skinColor: string;
  accentColor: string;
  /** Vコイン価格。デフォルトスキンは 0。 */
  price: number;
  /**
   * ビルトインエモート（2026-11-26 2330 #4。本家の Built-in Emote）。
   * このスキンを装備しているときだけ使える固有エモートの id。
   * EMOTES にあるものだけ有効（secret は不可）。未指定なら「手を振る」。
   * 使えるエモートは9種しかないため、24スキンでは割り当てが重複する。
   */
  builtInEmote?: string;
}

export const DEFAULT_SKIN_ID = "default";

const COSMETICS_KEY = "xcord:fortnite:cosmetics";

export const SKINS: FortniteSkin[] = [
  {
    id: "default",
    name: "ブルー・ルーキー",
    rarity: "common",
    shirtColor: "#2f6fd0",
    pantsColor: "#1e3a5f",
    skinColor: "#f2c89b",
    accentColor: "#7fb3ff",
    price: 0,
    builtInEmote: "wave",
  },
  {
    id: "ranger",
    name: "フォレストレンジャー",
    rarity: "uncommon",
    shirtColor: "#2e7d32",
    pantsColor: "#1b3a24",
    skinColor: "#f2c89b",
    accentColor: "#a5d6a7",
    price: 200,
    builtInEmote: "cheer",
  },
  {
    id: "striker",
    name: "クリムゾンストライカー",
    rarity: "rare",
    shirtColor: "#c62828",
    pantsColor: "#4a1020",
    skinColor: "#f2c89b",
    accentColor: "#ff8a80",
    price: 400,
    builtInEmote: "dance",
  },
  {
    id: "pop",
    name: "ポップキャンディ",
    rarity: "rare",
    shirtColor: "#ec407a",
    pantsColor: "#4a1942",
    skinColor: "#f2c89b",
    accentColor: "#f8bbd0",
    price: 800,
    builtInEmote: "taunt",
  },
  {
    id: "snow",
    name: "ホワイトスノー",
    rarity: "epic",
    shirtColor: "#eceff1",
    pantsColor: "#90a4ae",
    skinColor: "#f2c89b",
    accentColor: "#b3e5fc",
    price: 1200,
    builtInEmote: "floss",
  },
  {
    id: "shadow",
    name: "ミッドナイトシャドウ",
    rarity: "epic",
    shirtColor: "#6a1b9a",
    pantsColor: "#2a0a3d",
    skinColor: "#e8b98a",
    accentColor: "#ce93d8",
    price: 1200,
    builtInEmote: "robot",
  },
  {
    id: "midnight",
    name: "ブラックミッドナイト",
    rarity: "epic",
    shirtColor: "#212121",
    pantsColor: "#111111",
    skinColor: "#d9a06b",
    accentColor: "#90caf9",
    price: 1200,
    builtInEmote: "bow",
  },
  {
    id: "legend",
    name: "ゴールデンレジェンド",
    rarity: "legendary",
    shirtColor: "#f9a825",
    pantsColor: "#5d4037",
    skinColor: "#f2c89b",
    accentColor: "#ffe082",
    price: 1500,
    builtInEmote: "laugh",
  },
  // ---- 2026-11-25 ロビー・コスメ班で追加（合計16種） ----
  {
    id: "surfer",
    name: "サーフライダー",
    rarity: "uncommon",
    shirtColor: "#00acc1",
    pantsColor: "#006064",
    skinColor: "#e8b98a",
    accentColor: "#80deea",
    price: 300,
    builtInEmote: "spin",
  },
  {
    id: "sunset",
    name: "メロウサンセット",
    rarity: "uncommon",
    shirtColor: "#ff8a65",
    pantsColor: "#4e342e",
    skinColor: "#f2c89b",
    accentColor: "#ffcc80",
    price: 300,
    builtInEmote: "wave",
  },
  {
    id: "pixel",
    name: "ピクセルヒーロー",
    rarity: "rare",
    shirtColor: "#5c6bc0",
    pantsColor: "#1a237e",
    skinColor: "#f2c89b",
    accentColor: "#9fa8da",
    price: 500,
    builtInEmote: "cheer",
  },
  {
    id: "ember",
    name: "エンバーブレイズ",
    rarity: "rare",
    shirtColor: "#e64a19",
    pantsColor: "#3e2723",
    skinColor: "#d9a06b",
    accentColor: "#ffab91",
    price: 600,
    builtInEmote: "dance",
  },
  {
    id: "volt",
    name: "ボルトスパーク",
    rarity: "rare",
    shirtColor: "#fdd835",
    pantsColor: "#424242",
    skinColor: "#f2c89b",
    accentColor: "#fff176",
    price: 800,
    builtInEmote: "taunt",
  },
  {
    id: "ninja",
    name: "シャドウニンジャ",
    rarity: "epic",
    shirtColor: "#37474f",
    pantsColor: "#102027",
    skinColor: "#e8b98a",
    accentColor: "#ef5350",
    price: 1200,
    builtInEmote: "floss",
  },
  {
    id: "aurora",
    name: "オーロラウィスプ",
    rarity: "epic",
    shirtColor: "#7e57c2",
    pantsColor: "#311b92",
    skinColor: "#f2c89b",
    accentColor: "#80cbc4",
    price: 1200,
    builtInEmote: "robot",
  },
  {
    id: "galaxy",
    name: "ギャラクシーナイト",
    rarity: "legendary",
    shirtColor: "#4527a0",
    pantsColor: "#12005e",
    skinColor: "#e8b98a",
    accentColor: "#ffd54f",
    price: 2000,
    builtInEmote: "bow",
  },
  // ---- 2026-11-26 1902 #4 で追加（色違いバリエーション8種。新規アセットの
  // 大量取得はせず、既存の色組み合わせを流用して品数を増やす） ----
  {
    id: "coral-pop",
    name: "コーラルポップ",
    rarity: "rare",
    shirtColor: "#ff7043",
    pantsColor: "#4e342e",
    skinColor: "#f2c89b",
    accentColor: "#ffcc80",
    price: 800,
    builtInEmote: "laugh",
  },
  {
    id: "frost-ranger",
    name: "フロストレンジャー",
    rarity: "uncommon",
    shirtColor: "#b3e5fc",
    pantsColor: "#37474f",
    skinColor: "#f2c89b",
    accentColor: "#eceff1",
    price: 300,
    builtInEmote: "spin",
  },
  {
    id: "golden-volt",
    name: "ゴールデンボルト",
    rarity: "rare",
    shirtColor: "#ffd54f",
    pantsColor: "#5d4037",
    skinColor: "#e8b98a",
    accentColor: "#ff8f00",
    price: 800,
    builtInEmote: "wave",
  },
  {
    id: "shadow-pixel",
    name: "シャドウピクセル",
    rarity: "rare",
    shirtColor: "#37474f",
    pantsColor: "#102027",
    skinColor: "#e8b98a",
    accentColor: "#9fa8da",
    price: 500,
    builtInEmote: "cheer",
  },
  {
    id: "mint-surfer",
    name: "ミントサーファー",
    rarity: "uncommon",
    shirtColor: "#80cbc4",
    pantsColor: "#00695c",
    skinColor: "#f2c89b",
    accentColor: "#e0f2f1",
    price: 300,
    builtInEmote: "dance",
  },
  {
    id: "crimson-aurora",
    name: "クリムゾンオーロラ",
    rarity: "epic",
    shirtColor: "#c62828",
    pantsColor: "#311b92",
    skinColor: "#f2c89b",
    accentColor: "#ce93d8",
    price: 1200,
    builtInEmote: "taunt",
  },
  {
    id: "midnight-galaxy",
    name: "ミッドナイトギャラクシー",
    rarity: "legendary",
    shirtColor: "#12005e",
    pantsColor: "#212121",
    skinColor: "#d9a06b",
    accentColor: "#7c4dff",
    price: 2000,
    builtInEmote: "floss",
  },
  {
    id: "sunset-ember",
    name: "サンセットエンバー",
    rarity: "rare",
    shirtColor: "#ff8a65",
    pantsColor: "#3e2723",
    skinColor: "#d9a06b",
    accentColor: "#ffab91",
    price: 600,
    builtInEmote: "robot",
  },
];

export const DEFAULT_GLIDER_ID = "glider-default";
export const DEFAULT_PICKAXE_ID = "pickaxe-default";

/** グライダーの形状（種類ごとに異なるジオメトリで描く）。 */
export type GliderShape = "standard" | "wing" | "umbrella" | "surfboard";

/** グライダー（降下時の見た目。操作班との契約型）。 */
export interface GliderDef {
  id: string;
  name: string;
  rarity: Rarity;
  price: number;
  /** 形状。FortniteGame.tsx のグライダー描画が読む。 */
  shape: GliderShape;
  colors: { canopy: string; frame: string };
}

/** ツルハシ（収穫・近接攻撃時の見た目。操作班との契約型）。 */
export interface PickaxeDef {
  id: string;
  name: string;
  rarity: Rarity;
  price: number;
  colors: { head: string; handle: string };
}

export const GLIDERS: GliderDef[] = [
  {
    id: "glider-default",
    name: "スタンダードグライダー",
    rarity: "common",
    price: 0,
    shape: "standard",
    colors: { canopy: "#7fb3ff", frame: "#2f6fd0" },
  },
  {
    id: "glider-cloud",
    name: "クラウドサーファー",
    rarity: "uncommon",
    price: 400,
    shape: "surfboard",
    colors: { canopy: "#ffffff", frame: "#90caf9" },
  },
  {
    id: "glider-ember",
    name: "エンバーウィング",
    rarity: "rare",
    price: 800,
    shape: "wing",
    colors: { canopy: "#ff7043", frame: "#4a1020" },
  },
  {
    id: "glider-galaxy",
    name: "ギャラクシーセイル",
    rarity: "legendary",
    price: 1500,
    shape: "umbrella",
    colors: { canopy: "#7c4dff", frame: "#ffd54f" },
  },
  // ---- 2026-11-26 1902 #4 で追加（色違いバリエーション4種） ----
  {
    id: "glider-rainbow",
    name: "レインボーセイル",
    rarity: "rare",
    price: 800,
    shape: "standard",
    colors: { canopy: "#ff5252", frame: "#448aff" },
  },
  {
    id: "glider-frost",
    name: "フロストウィング",
    rarity: "rare",
    price: 800,
    shape: "wing",
    colors: { canopy: "#b3e5fc", frame: "#37474f" },
  },
  {
    id: "glider-shadow",
    name: "シャドウグライダー",
    rarity: "epic",
    price: 1200,
    shape: "standard",
    colors: { canopy: "#37474f", frame: "#ef5350" },
  },
  {
    id: "glider-sunset",
    name: "サンセットサーファー",
    rarity: "uncommon",
    price: 400,
    shape: "surfboard",
    colors: { canopy: "#ff8a65", frame: "#4e342e" },
  },
];

export const PICKAXES: PickaxeDef[] = [
  {
    id: "pickaxe-default",
    name: "スタンダードツルハシ",
    rarity: "common",
    price: 0,
    colors: { head: "#9e9e9e", handle: "#5d4037" },
  },
  {
    id: "pickaxe-candy",
    name: "キャンディハンマー",
    rarity: "uncommon",
    price: 300,
    colors: { head: "#ec407a", handle: "#4a1942" },
  },
  {
    id: "pickaxe-frost",
    name: "フロストアックス",
    rarity: "rare",
    price: 700,
    colors: { head: "#b3e5fc", handle: "#37474f" },
  },
  {
    id: "pickaxe-golden",
    name: "ゴールデンピッケル",
    rarity: "legendary",
    price: 1500,
    colors: { head: "#ffd54f", handle: "#5d4037" },
  },
  // ---- 2026-11-26 1902 #4 で追加（色違いバリエーション4種） ----
  {
    id: "pickaxe-ember",
    name: "エンバーハンマー",
    rarity: "rare",
    price: 700,
    colors: { head: "#ff7043", handle: "#4a1020" },
  },
  {
    id: "pickaxe-galaxy",
    name: "ギャラクシーピッケル",
    rarity: "legendary",
    price: 1500,
    colors: { head: "#7c4dff", handle: "#ffd54f" },
  },
  {
    id: "pickaxe-mint",
    name: "ミントピッケル",
    rarity: "uncommon",
    price: 300,
    colors: { head: "#80cbc4", handle: "#00695c" },
  },
  {
    id: "pickaxe-rainbow",
    name: "レインボーピッケル",
    rarity: "epic",
    price: 1200,
    colors: { head: "#ff5252", handle: "#448aff" },
  },
];

// ---- コントレイル（2026-11-26 0502 #2） ----
// 本家のコントレイルはロッカーの独立したコスメ枠で、バスから降りて
// スカイダイビング中・グライダー中にグライダーの後ろに軌跡を引く。
// 描画は FortniteGame.tsx が THREE.Line（頂点カラーで先細りにフェード）で
// 行う。style は軌跡の見た目（line＝連続ライン／dots＝点々のパフ／
// sparkle＝キラキラ混じりのライン）で、描画側が読み分ける。

export const DEFAULT_CONTRAIL_ID = "contrail-default";

/** コントレイルの軌跡スタイル。 */
export type ContrailStyle = "line" | "dots" | "sparkle";

/** コントレイル（降下時の軌跡。操作班との契約型）。 */
export interface ContrailDef {
  id: string;
  name: string;
  rarity: Rarity;
  price: number;
  /** 軌跡の見た目。 */
  style: ContrailStyle;
  colors: { primary: string; secondary: string };
}

export const CONTRAILS: ContrailDef[] = [
  {
    id: "contrail-default",
    name: "ホワイトスモーク",
    rarity: "common",
    price: 0,
    style: "line",
    colors: { primary: "#ffffff", secondary: "#cfd8dc" },
  },
  {
    id: "contrail-rainbow",
    name: "レインボートレイル",
    rarity: "rare",
    price: 800,
    style: "line",
    colors: { primary: "#ff5252", secondary: "#448aff" },
  },
  {
    id: "contrail-ember",
    name: "エンバーフレイム",
    rarity: "epic",
    price: 1200,
    style: "sparkle",
    colors: { primary: "#ff7043", secondary: "#ffd54f" },
  },
  {
    id: "contrail-frost",
    name: "フロストスノー",
    rarity: "rare",
    price: 800,
    style: "dots",
    colors: { primary: "#b3e5fc", secondary: "#e1f5fe" },
  },
  {
    id: "contrail-galaxy",
    name: "ギャラクシースパークル",
    rarity: "legendary",
    price: 1500,
    style: "sparkle",
    colors: { primary: "#7c4dff", secondary: "#ffd54f" },
  },
  {
    id: "contrail-golden",
    name: "ゴールデンリボン",
    rarity: "epic",
    price: 1200,
    style: "line",
    colors: { primary: "#ffd54f", secondary: "#ff8f00" },
  },
  // ---- 2026-11-26 1902 #4 で追加（色違いバリエーション4種） ----
  {
    id: "contrail-mint",
    name: "ミントトレイル",
    rarity: "uncommon",
    price: 500,
    style: "dots",
    colors: { primary: "#80cbc4", secondary: "#e0f2f1" },
  },
  {
    id: "contrail-crimson",
    name: "クリムゾントレイル",
    rarity: "rare",
    price: 800,
    style: "line",
    colors: { primary: "#c62828", secondary: "#ff8a80" },
  },
  {
    id: "contrail-shadow",
    name: "シャドウトレイル",
    rarity: "epic",
    price: 1200,
    style: "sparkle",
    colors: { primary: "#37474f", secondary: "#ef5350" },
  },
  {
    id: "contrail-sunset",
    name: "サンセットトレイル",
    rarity: "rare",
    price: 800,
    style: "line",
    colors: { primary: "#ff8a65", secondary: "#ffcc80" },
  },
];

/** 軌跡に保持する点の最大数（約0.4秒分・60fps換算で24点）。 */
export const CONTRAIL_TRAIL_MAX_POINTS = 24;

/**
 * 軌跡の点列を1点進める（純粋関数・テスト可能）。
 * 新しい位置を末尾に追加し、最大数を超えた分は古い方から捨てる。
 * dots スタイルは1フレームおきに点を足す（描画側が間引いて使うため
 * ここでは足すだけにしてある）。
 */
export function updateContrailTrail(
  prev: { x: number; y: number; z: number }[],
  pos: { x: number; y: number; z: number },
  maxPoints: number = CONTRAIL_TRAIL_MAX_POINTS,
): { x: number; y: number; z: number }[] {
  const next = [...prev, { x: pos.x, y: pos.y, z: pos.z }];
  return next.length > maxPoints
    ? next.slice(next.length - maxPoints)
    : next;
}

/** 16進カラー文字列（#rrggbb）を 0..1 の RGB に分解する。 */
function hexToRgb01(hex: string): { r: number; g: number; b: number } {
  const h = hex.replace("#", "");
  const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16);
  if (!Number.isFinite(n)) return { r: 1, g: 1, b: 1 };
  return { r: ((n >> 16) & 0xff) / 255, g: ((n >> 8) & 0xff) / 255, b: (n & 0xff) / 255 };
}

function rgb01ToHex(c: { r: number; g: number; b: number }): string {
  const to = (v: number): string =>
    Math.round(Math.max(0, Math.min(1, v)) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${to(c.r)}${to(c.g)}${to(c.b)}`;
}

/**
 * 軌跡の i 番目（0＝最も古い点）の色（純粋関数・テスト可能）。
 * primary → secondary へ補間しながら、古い方ほど暗くフェードする
 * （描画側はこの色を頂点カラーに使う）。total が 1 以下のときは primary。
 */
export function contrailSegmentColor(
  def: ContrailDef,
  i: number,
  total: number,
): string {
  const from = hexToRgb01(def.colors.primary);
  const to = hexToRgb01(def.colors.secondary);
  const t = total <= 1 ? 0 : Math.max(0, Math.min(1, i / (total - 1)));
  // 古い点（i が小さい）ほど暗く：0.35〜1.0 のフェード。
  const fade = 0.35 + 0.65 * t;
  return rgb01ToHex({
    r: (from.r + (to.r - from.r) * t) * fade,
    g: (from.g + (to.g - from.g) * t) * fade,
    b: (from.b + (to.b - from.b) * t) * fade,
  });
}

/**
 * ボットのコントレイル（id のハッシュで決定的に選ぶ。グライダーと同じ流儀）。
 * ロッカー装備はプレイヤーだけが持つため、ボットは見た目のバラつき用に
 * カタログから選ぶ。カタログが空なら null。
 */
export function contrailForBot(botId: string): ContrailDef | null {
  if (CONTRAILS.length === 0) return null;
  let h = 0;
  for (let i = 0; i < botId.length; i++) {
    h = (h * 31 + botId.charCodeAt(i)) | 0;
  }
  return CONTRAILS[Math.abs(h) % CONTRAILS.length];
}

// ---- スプレー（2026-11-26 0502 #3） ----
// 本家のスプレーはロッカーの独立したコスメ枠で、壁・床などの表面に
// グラフィティ画像を貼る。xcord では外部画像を使わず、Canvas に図形・文字を
// 描いてテクスチャにする（FortniteGame.tsx の drawSprayGlyph）。
// glyph が描く図形、text は text グリフの文字（それ以外はロッカー表示用の
//  short label としても使う）。

export const DEFAULT_SPRAY_ID = "spray-gg";

/** スプレーの図形種別。 */
export type SprayGlyph = "star" | "heart" | "crown" | "bolt" | "skull" | "text";

/** スプレー（表面に貼るグラフィティ。操作班との契約型）。 */
export interface SprayDef {
  id: string;
  name: string;
  rarity: Rarity;
  price: number;
  glyph: SprayGlyph;
  /** text グリフの文字（それ以外はロッカーでの表示ラベル）。 */
  text: string;
  colors: { primary: string; secondary: string };
}

export const SPRAYS: SprayDef[] = [
  {
    id: "spray-gg",
    name: "GG！",
    rarity: "common",
    price: 0,
    glyph: "text",
    text: "GG",
    colors: { primary: "#ffd54f", secondary: "#212121" },
  },
  {
    id: "spray-star",
    name: "ゴールデンスター",
    rarity: "uncommon",
    price: 300,
    glyph: "star",
    text: "★",
    colors: { primary: "#ffd54f", secondary: "#ff8f00" },
  },
  {
    id: "spray-heart",
    name: "ハートマーク",
    rarity: "rare",
    price: 500,
    glyph: "heart",
    text: "♥",
    colors: { primary: "#ec407a", secondary: "#ad1457" },
  },
  {
    id: "spray-crown",
    name: "クラウン",
    rarity: "epic",
    price: 800,
    glyph: "crown",
    text: "♛",
    colors: { primary: "#ffd54f", secondary: "#7c4dff" },
  },
  {
    id: "spray-bolt",
    name: "ライトニング",
    rarity: "rare",
    price: 500,
    glyph: "bolt",
    text: "⚡",
    colors: { primary: "#ffee58", secondary: "#1565c0" },
  },
  {
    id: "spray-skull",
    name: "スカルマーク",
    rarity: "epic",
    price: 800,
    glyph: "skull",
    text: "☠",
    colors: { primary: "#eceff1", secondary: "#37474f" },
  },
  // ---- 2026-11-26 1902 #4 で追加（文字・色違いバリエーション4種） ----
  {
    id: "spray-moon",
    name: "ムーンマーク",
    rarity: "uncommon",
    price: 300,
    glyph: "text",
    text: "☾",
    colors: { primary: "#eceff1", secondary: "#37474f" },
  },
  {
    id: "spray-flame",
    name: "フレイムマーク",
    rarity: "rare",
    price: 500,
    glyph: "text",
    text: "🔥",
    colors: { primary: "#ff7043", secondary: "#ffd54f" },
  },
  {
    id: "spray-wave",
    name: "ウェーブマーク",
    rarity: "rare",
    price: 500,
    glyph: "text",
    text: "🌊",
    colors: { primary: "#4fc3f7", secondary: "#1565c0" },
  },
  {
    id: "spray-diamond",
    name: "ダイヤモンドマーク",
    rarity: "epic",
    price: 800,
    glyph: "text",
    text: "◆",
    colors: { primary: "#80cbc4", secondary: "#00695c" },
  },
];

/** スプレーのクールダウン（ms。連打防止）。 */
export const SPRAY_COOLDOWN_MS = 3000;
/** 試合中に残せるスプレーの最大数（超えたら古いものから消える）。 */
export const SPRAY_MAX_COUNT = 20;
/** スプレーが消えるまでの時間（ms）。 */
export const SPRAY_LIFETIME_MS = 60000;
/** スプレーを貼る位置：プレイヤーの前方何mか。 */
export const SPRAY_DISTANCE_M = 2.5;

/**
 * スプレーを貼る地面上の点（純粋関数・テスト可能）。
 * プレイヤーの前方 SPRAY_DISTANCE_M の地点を返す。高さ（y）は地形の
 * heightAt を描画側で足す。yaw は fortniteEngine と同じ定義
 * （forward = (-sin yaw, -cos yaw)）。
 */
export function sprayGroundPoint(
  pos: { x: number; z: number },
  yaw: number,
  distance: number = SPRAY_DISTANCE_M,
): { x: number; z: number } {
  return {
    x: pos.x + -Math.sin(yaw) * distance,
    z: pos.z + -Math.cos(yaw) * distance,
  };
}

// ---- エモーティコン（2026-11-26 2330 #5） ----
// 本家のエモーティコンは Season 2 からある独立したコスメ種で、頭上に表示する
// 2Dアイコン。xcord ではカタログ＋ロッカー装備＋ホイール登録までをこの
// ラウンドで作る。ゲーム内での頭上表示は次ラウンド（FortniteGame.tsx は
// Team B の管轄のため、このラウンドでは触れない）。
// icon はロッカー表示用の絵文字・短い文字（外部画像は使わない）。

export const DEFAULT_EMOTICON_ID = "emoticon-gg";

/** エモーティコン（頭上に表示するスタンプ。操作班との契約型）。 */
export interface EmoticonDef {
  id: string;
  name: string;
  rarity: Rarity;
  price: number;
  /** ロッカー表示用の絵文字・短い文字。次ラウンドで頭上表示にも使う。 */
  icon: string;
  description: string;
}

export const EMOTICONS: EmoticonDef[] = [
  { id: "emoticon-gg", name: "GG！", rarity: "common", price: 0, icon: "GG", description: "試合の終わりに「Good Game！」と伝える。" },
  { id: "emoticon-thanks", name: "ありがとう", rarity: "uncommon", price: 300, icon: "🙏", description: "助けてもらったときのお礼。" },
  { id: "emoticon-amazing", name: "すごい！", rarity: "rare", price: 500, icon: "🤩", description: "味方のすごいプレイをたたえる。" },
  { id: "emoticon-sorry", name: "ごめん", rarity: "uncommon", price: 300, icon: "🙇", description: "ミスしたときの謝罪。" },
  { id: "emoticon-heart", name: "ハート", rarity: "rare", price: 500, icon: "❤️", description: "味方への感謝と好意を伝える。" },
  { id: "emoticon-like", name: "いいね！", rarity: "common", price: 200, icon: "👍", description: "作戦への賛成・ナイスプレイの合図。" },
  { id: "emoticon-laugh", name: "笑", rarity: "common", price: 200, icon: "😂", description: "面白かったときの笑い。" },
  { id: "emoticon-help", name: "助けて！", rarity: "uncommon", price: 300, icon: "🆘", description: "ダウンしたとき・敵に囲まれたときの救援要請。" },
  { id: "emoticon-go", name: "行くよ！", rarity: "uncommon", price: 300, icon: "🏃", description: "突撃・移動の合図。" },
  { id: "emoticon-otsu", name: "おつかれ！", rarity: "rare", price: 500, icon: "👋", description: "試合の終わりのあいさつ。" },
];

// ---- トイ（2026-11-26 2330 #6） ----
// 本家のトイは Season 5 からあるインタラクティブなコスメ・エモートで、
// エモートホイールに装備して使う。バスケットボール・ゴルフボール等があり、
// 投げたボールは他のプレイヤーも触って遊べる。xcord ではカタログ＋
// ロッカー装備＋ホイール登録までをこのラウンドで作る。投げて遊ぶ挙動は
// エンジン（fortniteEngine.ts）の仕事のため次ラウンド送り。
// kind は投げる物の種別（今はボール類だけ。将来の追加に備えて型だけ用意）。

export const DEFAULT_TOY_ID = "toy-basketball";

/** トイの種別。 */
export type ToyKind = "ball";

/** トイ（投げて遊ぶおもちゃ。操作班との契約型）。 */
export interface ToyDef {
  id: string;
  name: string;
  rarity: Rarity;
  price: number;
  kind: ToyKind;
  /** ロッカー表示用の絵文字。次ラウンドで投げる物の見た目にも使う。 */
  icon: string;
  description: string;
}

export const TOYS: ToyDef[] = [
  { id: "toy-basketball", name: "バスケットボール", rarity: "uncommon", price: 300, kind: "ball", icon: "🏀", description: "投げてドリブルできるボール。味方とパスし合って遊べる。" },
  { id: "toy-soccer", name: "サッカーボール", rarity: "uncommon", price: 300, kind: "ball", icon: "⚽", description: "蹴って転がせるボール。" },
  { id: "toy-golf", name: "ゴルフボール", rarity: "rare", price: 500, kind: "ball", icon: "⛳", description: "小さくて遠くまで転がるボール。" },
  { id: "toy-beach", name: "ビーチボール", rarity: "rare", price: 500, kind: "ball", icon: "🏐", description: "軽くてふわりと飛ぶ大きなボール。" },
  { id: "toy-tennis", name: "テニスボール", rarity: "uncommon", price: 300, kind: "ball", icon: "🎾", description: "小さくて跳ねるボール。" },
  { id: "toy-bowling", name: "ボウリングボール", rarity: "epic", price: 800, kind: "ball", icon: "🎳", description: "重くてまっすぐ転がるボール。" },
];

interface CosmeticsSave {
  owned: string[];
  equipped: string;
  /** 旧セーブには無いため optional。無い場合はデフォルトのみ所持扱い。 */
  ownedGliders?: string[];
  equippedGlider?: string;
  ownedPickaxes?: string[];
  equippedPickaxe?: string;
  ownedContrails?: string[];
  equippedContrail?: string;
  ownedSprays?: string[];
  equippedSpray?: string;
  /** 旧セーブには無いため optional。無い場合はデフォルトのみ所持扱い。 */
  ownedEmoticons?: string[];
  equippedEmoticon?: string;
  ownedToys?: string[];
  equippedToy?: string;
}

function loadSave(): CosmeticsSave {
  const fallback: CosmeticsSave = {
    owned: [DEFAULT_SKIN_ID],
    equipped: DEFAULT_SKIN_ID,
    ownedGliders: [DEFAULT_GLIDER_ID],
    equippedGlider: DEFAULT_GLIDER_ID,
    ownedPickaxes: [DEFAULT_PICKAXE_ID],
    equippedPickaxe: DEFAULT_PICKAXE_ID,
    ownedContrails: [DEFAULT_CONTRAIL_ID],
    equippedContrail: DEFAULT_CONTRAIL_ID,
    ownedSprays: [DEFAULT_SPRAY_ID],
    equippedSpray: DEFAULT_SPRAY_ID,
    ownedEmoticons: [DEFAULT_EMOTICON_ID],
    equippedEmoticon: DEFAULT_EMOTICON_ID,
    ownedToys: [DEFAULT_TOY_ID],
    equippedToy: DEFAULT_TOY_ID,
  };
  if (typeof localStorage === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(COSMETICS_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<CosmeticsSave>;
    const owned = Array.isArray(parsed.owned)
      ? parsed.owned.filter((id): id is string => typeof id === "string")
      : [DEFAULT_SKIN_ID];
    const equipped = typeof parsed.equipped === "string" ? parsed.equipped : DEFAULT_SKIN_ID;
    // グライダー／ツルハシ：旧セーブには無いのでデフォルトのみ所持扱い。
    // カタログに無い id は捨てる（将来の削除・改名に備える）。
    const ownedGliders = Array.isArray(parsed.ownedGliders)
      ? parsed.ownedGliders.filter(
          (id): id is string =>
            typeof id === "string" && GLIDERS.some((g) => g.id === id),
        )
      : [];
    if (!ownedGliders.includes(DEFAULT_GLIDER_ID)) ownedGliders.unshift(DEFAULT_GLIDER_ID);
    const equippedGlider =
      typeof parsed.equippedGlider === "string" &&
      ownedGliders.includes(parsed.equippedGlider)
        ? parsed.equippedGlider
        : DEFAULT_GLIDER_ID;
    const ownedPickaxes = Array.isArray(parsed.ownedPickaxes)
      ? parsed.ownedPickaxes.filter(
          (id): id is string =>
            typeof id === "string" && PICKAXES.some((p) => p.id === id),
        )
      : [];
    if (!ownedPickaxes.includes(DEFAULT_PICKAXE_ID)) ownedPickaxes.unshift(DEFAULT_PICKAXE_ID);
    const equippedPickaxe =
      typeof parsed.equippedPickaxe === "string" &&
      ownedPickaxes.includes(parsed.equippedPickaxe)
        ? parsed.equippedPickaxe
        : DEFAULT_PICKAXE_ID;
    // コントレイル／スプレー：旧セーブには無いのでデフォルトのみ所持扱い。
    const ownedContrails = Array.isArray(parsed.ownedContrails)
      ? parsed.ownedContrails.filter(
          (id): id is string =>
            typeof id === "string" && CONTRAILS.some((c) => c.id === id),
        )
      : [];
    if (!ownedContrails.includes(DEFAULT_CONTRAIL_ID)) ownedContrails.unshift(DEFAULT_CONTRAIL_ID);
    const equippedContrail =
      typeof parsed.equippedContrail === "string" &&
      ownedContrails.includes(parsed.equippedContrail)
        ? parsed.equippedContrail
        : DEFAULT_CONTRAIL_ID;
    const ownedSprays = Array.isArray(parsed.ownedSprays)
      ? parsed.ownedSprays.filter(
          (id): id is string =>
            typeof id === "string" && SPRAYS.some((s) => s.id === id),
        )
      : [];
    if (!ownedSprays.includes(DEFAULT_SPRAY_ID)) ownedSprays.unshift(DEFAULT_SPRAY_ID);
    const equippedSpray =
      typeof parsed.equippedSpray === "string" &&
      ownedSprays.includes(parsed.equippedSpray)
        ? parsed.equippedSpray
        : DEFAULT_SPRAY_ID;
    // エモーティコン／トイ：旧セーブには無いのでデフォルトのみ所持扱い。
    const ownedEmoticons = Array.isArray(parsed.ownedEmoticons)
      ? parsed.ownedEmoticons.filter(
          (id): id is string =>
            typeof id === "string" && EMOTICONS.some((e) => e.id === id),
        )
      : [];
    if (!ownedEmoticons.includes(DEFAULT_EMOTICON_ID)) ownedEmoticons.unshift(DEFAULT_EMOTICON_ID);
    const equippedEmoticon =
      typeof parsed.equippedEmoticon === "string" &&
      ownedEmoticons.includes(parsed.equippedEmoticon)
        ? parsed.equippedEmoticon
        : DEFAULT_EMOTICON_ID;
    const ownedToys = Array.isArray(parsed.ownedToys)
      ? parsed.ownedToys.filter(
          (id): id is string =>
            typeof id === "string" && TOYS.some((t) => t.id === id),
        )
      : [];
    if (!ownedToys.includes(DEFAULT_TOY_ID)) ownedToys.unshift(DEFAULT_TOY_ID);
    const equippedToy =
      typeof parsed.equippedToy === "string" &&
      ownedToys.includes(parsed.equippedToy)
        ? parsed.equippedToy
        : DEFAULT_TOY_ID;
    return {
      owned: owned.length > 0 ? owned : [DEFAULT_SKIN_ID],
      equipped,
      ownedGliders,
      equippedGlider,
      ownedPickaxes,
      equippedPickaxe,
      ownedContrails,
      equippedContrail,
      ownedSprays,
      equippedSpray,
      ownedEmoticons,
      equippedEmoticon,
      ownedToys,
      equippedToy,
    };
  } catch {
    return fallback;
  }
}

function saveSave(save: CosmeticsSave): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(COSMETICS_KEY, JSON.stringify(save));
  } catch {
    // 保存失敗時は無視（容量不足などでもゲームは続行できる）。
  }
}

export function getSkinById(id: string): FortniteSkin | undefined {
  return SKINS.find((s) => s.id === id);
}

export function getOwnedSkinIds(): string[] {
  return loadSave().owned;
}

export function isSkinOwned(id: string): boolean {
  return loadSave().owned.includes(id);
}

export function getEquippedSkinId(): string {
  const save = loadSave();
  if (save.owned.includes(save.equipped) && getSkinById(save.equipped)) {
    return save.equipped;
  }
  return DEFAULT_SKIN_ID;
}

export function getEquippedSkin(): FortniteSkin {
  return getSkinById(getEquippedSkinId()) ?? SKINS[0];
}

export function setEquippedSkin(id: string): boolean {
  if (!isSkinOwned(id) || !getSkinById(id)) return false;
  const save = loadSave();
  save.equipped = id;
  saveSave(save);
  return true;
}

export function unlockSkin(id: string): void {
  const save = loadSave();
  if (!save.owned.includes(id)) {
    save.owned.push(id);
    saveSave(save);
  }
}

// ---- 取り消し・返品用の取り外し（2026-11-26 0902 #4） ----
// Cancel Purchase／Return Ticket で購入を取り消すとき、所持から外す。
// デフォルト品は外せない（false）。装備中だった場合はデフォルトに
// 戻す。存在しない id・未所持は false。

export function removeSkin(id: string): boolean {
  if (id === DEFAULT_SKIN_ID || !getSkinById(id)) return false;
  const save = loadSave();
  if (!save.owned.includes(id)) return false;
  save.owned = save.owned.filter((x) => x !== id);
  if (save.equipped === id) save.equipped = DEFAULT_SKIN_ID;
  saveSave(save);
  return true;
}

/** グライダーを所持から外す（デフォルト品は外せない）。 */
export function removeGlider(id: string): boolean {
  if (id === DEFAULT_GLIDER_ID || !getGliderById(id)) return false;
  const save = loadSave();
  const owned = save.ownedGliders ?? [DEFAULT_GLIDER_ID];
  if (!owned.includes(id)) return false;
  save.ownedGliders = owned.filter((x) => x !== id);
  if (save.equippedGlider === id) save.equippedGlider = DEFAULT_GLIDER_ID;
  saveSave(save);
  return true;
}

/** ツルハシを所持から外す（デフォルト品は外せない）。 */
export function removePickaxe(id: string): boolean {
  if (id === DEFAULT_PICKAXE_ID || !getPickaxeById(id)) return false;
  const save = loadSave();
  const owned = save.ownedPickaxes ?? [DEFAULT_PICKAXE_ID];
  if (!owned.includes(id)) return false;
  save.ownedPickaxes = owned.filter((x) => x !== id);
  if (save.equippedPickaxe === id) save.equippedPickaxe = DEFAULT_PICKAXE_ID;
  saveSave(save);
  return true;
}

/** コントレイルを所持から外す（デフォルト品は外せない）。 */
export function removeContrail(id: string): boolean {
  if (id === DEFAULT_CONTRAIL_ID || !getContrailById(id)) return false;
  const save = loadSave();
  const owned = save.ownedContrails ?? [DEFAULT_CONTRAIL_ID];
  if (!owned.includes(id)) return false;
  save.ownedContrails = owned.filter((x) => x !== id);
  if (save.equippedContrail === id) save.equippedContrail = DEFAULT_CONTRAIL_ID;
  saveSave(save);
  return true;
}

/** スプレーを所持から外す（デフォルト品は外せない）。 */
export function removeSpray(id: string): boolean {
  if (id === DEFAULT_SPRAY_ID || !getSprayById(id)) return false;
  const save = loadSave();
  const owned = save.ownedSprays ?? [DEFAULT_SPRAY_ID];
  if (!owned.includes(id)) return false;
  save.ownedSprays = owned.filter((x) => x !== id);
  if (save.equippedSpray === id) save.equippedSpray = DEFAULT_SPRAY_ID;
  saveSave(save);
  return true;
}

/** エモーティコンを所持から外す（デフォルト品は外せない）。 */
export function removeEmoticon(id: string): boolean {
  if (id === DEFAULT_EMOTICON_ID || !getEmoticonById(id)) return false;
  const save = loadSave();
  const owned = save.ownedEmoticons ?? [DEFAULT_EMOTICON_ID];
  if (!owned.includes(id)) return false;
  save.ownedEmoticons = owned.filter((x) => x !== id);
  if (save.equippedEmoticon === id) save.equippedEmoticon = DEFAULT_EMOTICON_ID;
  saveSave(save);
  return true;
}

/** トイを所持から外す（デフォルト品は外せない）。 */
export function removeToy(id: string): boolean {
  if (id === DEFAULT_TOY_ID || !getToyById(id)) return false;
  const save = loadSave();
  const owned = save.ownedToys ?? [DEFAULT_TOY_ID];
  if (!owned.includes(id)) return false;
  save.ownedToys = owned.filter((x) => x !== id);
  if (save.equippedToy === id) save.equippedToy = DEFAULT_TOY_ID;
  saveSave(save);
  return true;
}

// ---- グライダー／ツルハシ（2026-11-25 ロビー・コスメ班） ----
// 操作班との契約：getEquippedGlider / getEquippedPickaxe / getGliderById /
// getPickaxeById / unlockGlider / unlockPickaxe / setEquippedGlider /
// setEquippedPickaxe をこの名前・形で export する。保存先はスキンと同じ
// localStorage "xcord:fortnite:cosmetics"（glider / pickaxe 欄を追加）。

export function getGliderById(id: string): GliderDef | undefined {
  return GLIDERS.find((g) => g.id === id);
}

export function getPickaxeById(id: string): PickaxeDef | undefined {
  return PICKAXES.find((p) => p.id === id);
}

export function getOwnedGliderIds(): string[] {
  return [...(loadSave().ownedGliders ?? [DEFAULT_GLIDER_ID])];
}

export function getOwnedPickaxeIds(): string[] {
  return [...(loadSave().ownedPickaxes ?? [DEFAULT_PICKAXE_ID])];
}

export function isGliderOwned(id: string): boolean {
  return getOwnedGliderIds().includes(id);
}

export function isPickaxeOwned(id: string): boolean {
  return getOwnedPickaxeIds().includes(id);
}

export function getEquippedGliderId(): string {
  const save = loadSave();
  const equipped = save.equippedGlider ?? DEFAULT_GLIDER_ID;
  if ((save.ownedGliders ?? []).includes(equipped) && getGliderById(equipped)) {
    return equipped;
  }
  return DEFAULT_GLIDER_ID;
}

export function getEquippedPickaxeId(): string {
  const save = loadSave();
  const equipped = save.equippedPickaxe ?? DEFAULT_PICKAXE_ID;
  if ((save.ownedPickaxes ?? []).includes(equipped) && getPickaxeById(equipped)) {
    return equipped;
  }
  return DEFAULT_PICKAXE_ID;
}

/** 装備中のグライダー。カタログが空でない限り null にはならない（デフォルトにフォールバック）。 */
export function getEquippedGlider(): GliderDef | null {
  return getGliderById(getEquippedGliderId()) ?? GLIDERS[0] ?? null;
}

/** 装備中のツルハシ。カタログが空でない限り null にはならない（デフォルトにフォールバック）。 */
export function getEquippedPickaxe(): PickaxeDef | null {
  return getPickaxeById(getEquippedPickaxeId()) ?? PICKAXES[0] ?? null;
}

/**
 * グライダーを解放する。未所持のものだけ追加し true を返す。
 * 既に所持・存在しない id は何もせず false。
 */
export function unlockGlider(id: string): boolean {
  if (!getGliderById(id)) return false;
  const save = loadSave();
  const owned = save.ownedGliders ?? [DEFAULT_GLIDER_ID];
  if (owned.includes(id)) return false;
  owned.push(id);
  save.ownedGliders = owned;
  saveSave(save);
  return true;
}

/**
 * ツルハシを解放する。未所持のものだけ追加し true を返す。
 * 既に所持・存在しない id は何もせず false。
 */
export function unlockPickaxe(id: string): boolean {
  if (!getPickaxeById(id)) return false;
  const save = loadSave();
  const owned = save.ownedPickaxes ?? [DEFAULT_PICKAXE_ID];
  if (owned.includes(id)) return false;
  owned.push(id);
  save.ownedPickaxes = owned;
  saveSave(save);
  return true;
}

/** グライダーを装備する。未所持・存在しない id は false。 */
export function setEquippedGlider(id: string): boolean {
  if (!isGliderOwned(id) || !getGliderById(id)) return false;
  const save = loadSave();
  save.equippedGlider = id;
  saveSave(save);
  return true;
}

/** ツルハシを装備する。未所持・存在しない id は false。 */
export function setEquippedPickaxe(id: string): boolean {
  if (!isPickaxeOwned(id) || !getPickaxeById(id)) return false;
  const save = loadSave();
  save.equippedPickaxe = id;
  saveSave(save);
  return true;
}

// ---- コントレイル／スプレー（2026-11-26 0502 #2/#3） ----
// グライダー／ツルハシと同じ流儀：getContrailById / getSprayById、
// getEquipped* / unlock* / setEquipped* をこの名前・形で export する。
// 保存先はスキンと同じ localStorage "xcord:fortnite:cosmetics"
// （contrail / spray 欄を追加）。

export function getContrailById(id: string): ContrailDef | undefined {
  return CONTRAILS.find((c) => c.id === id);
}

export function getSprayById(id: string): SprayDef | undefined {
  return SPRAYS.find((s) => s.id === id);
}

export function getOwnedContrailIds(): string[] {
  return [...(loadSave().ownedContrails ?? [DEFAULT_CONTRAIL_ID])];
}

export function getOwnedSprayIds(): string[] {
  return [...(loadSave().ownedSprays ?? [DEFAULT_SPRAY_ID])];
}

export function isContrailOwned(id: string): boolean {
  return getOwnedContrailIds().includes(id);
}

export function isSprayOwned(id: string): boolean {
  return getOwnedSprayIds().includes(id);
}

export function getEquippedContrailId(): string {
  const save = loadSave();
  const equipped = save.equippedContrail ?? DEFAULT_CONTRAIL_ID;
  if ((save.ownedContrails ?? []).includes(equipped) && getContrailById(equipped)) {
    return equipped;
  }
  return DEFAULT_CONTRAIL_ID;
}

export function getEquippedSprayId(): string {
  const save = loadSave();
  const equipped = save.equippedSpray ?? DEFAULT_SPRAY_ID;
  if ((save.ownedSprays ?? []).includes(equipped) && getSprayById(equipped)) {
    return equipped;
  }
  return DEFAULT_SPRAY_ID;
}

/** 装備中のコントレイル。カタログが空でない限り null にはならない（デフォルトにフォールバック）。 */
export function getEquippedContrail(): ContrailDef | null {
  return getContrailById(getEquippedContrailId()) ?? CONTRAILS[0] ?? null;
}

/** 装備中のスプレー。カタログが空でない限り null にはならない（デフォルトにフォールバック）。 */
export function getEquippedSpray(): SprayDef | null {
  return getSprayById(getEquippedSprayId()) ?? SPRAYS[0] ?? null;
}

/**
 * コントレイルを解放する。未所持のものだけ追加し true を返す。
 * 既に所持・存在しない id は何もせず false。
 */
export function unlockContrail(id: string): boolean {
  if (!getContrailById(id)) return false;
  const save = loadSave();
  const owned = save.ownedContrails ?? [DEFAULT_CONTRAIL_ID];
  if (owned.includes(id)) return false;
  owned.push(id);
  save.ownedContrails = owned;
  saveSave(save);
  return true;
}

/**
 * スプレーを解放する。未所持のものだけ追加し true を返す。
 * 既に所持・存在しない id は何もせず false。
 */
export function unlockSpray(id: string): boolean {
  if (!getSprayById(id)) return false;
  const save = loadSave();
  const owned = save.ownedSprays ?? [DEFAULT_SPRAY_ID];
  if (owned.includes(id)) return false;
  owned.push(id);
  save.ownedSprays = owned;
  saveSave(save);
  return true;
}

/** コントレイルを装備する。未所持・存在しない id は false。 */
export function setEquippedContrail(id: string): boolean {
  if (!isContrailOwned(id) || !getContrailById(id)) return false;
  const save = loadSave();
  save.equippedContrail = id;
  saveSave(save);
  return true;
}

/** スプレーを装備する。未所持・存在しない id は false。 */
export function setEquippedSpray(id: string): boolean {
  if (!isSprayOwned(id) || !getSprayById(id)) return false;
  const save = loadSave();
  save.equippedSpray = id;
  saveSave(save);
  return true;
}

// ---- エモーティコン／トイ（2026-11-26 2330 #5/#6） ----
// コントレイル／スプレーと同じ流儀：getEmoticonById / getToyById、
// getEquipped* / unlock* / setEquipped* をこの名前・形で export する。
// 保存先はスキンと同じ localStorage "xcord:fortnite:cosmetics"
// （emoticon / toy 欄を追加）。

export function getEmoticonById(id: string): EmoticonDef | undefined {
  return EMOTICONS.find((e) => e.id === id);
}

export function getToyById(id: string): ToyDef | undefined {
  return TOYS.find((t) => t.id === id);
}

export function getOwnedEmoticonIds(): string[] {
  return [...(loadSave().ownedEmoticons ?? [DEFAULT_EMOTICON_ID])];
}

export function getOwnedToyIds(): string[] {
  return [...(loadSave().ownedToys ?? [DEFAULT_TOY_ID])];
}

export function isEmoticonOwned(id: string): boolean {
  return getOwnedEmoticonIds().includes(id);
}

export function isToyOwned(id: string): boolean {
  return getOwnedToyIds().includes(id);
}

export function getEquippedEmoticonId(): string {
  const save = loadSave();
  const equipped = save.equippedEmoticon ?? DEFAULT_EMOTICON_ID;
  if ((save.ownedEmoticons ?? []).includes(equipped) && getEmoticonById(equipped)) {
    return equipped;
  }
  return DEFAULT_EMOTICON_ID;
}

export function getEquippedToyId(): string {
  const save = loadSave();
  const equipped = save.equippedToy ?? DEFAULT_TOY_ID;
  if ((save.ownedToys ?? []).includes(equipped) && getToyById(equipped)) {
    return equipped;
  }
  return DEFAULT_TOY_ID;
}

/** 装備中のエモーティコン。カタログが空でない限り null にはならない（デフォルトにフォールバック）。 */
export function getEquippedEmoticon(): EmoticonDef | null {
  return getEmoticonById(getEquippedEmoticonId()) ?? EMOTICONS[0] ?? null;
}

/** 装備中のトイ。カタログが空でない限り null にはならない（デフォルトにフォールバック）。 */
export function getEquippedToy(): ToyDef | null {
  return getToyById(getEquippedToyId()) ?? TOYS[0] ?? null;
}

/**
 * エモーティコンを解放する。未所持のものだけ追加し true を返す。
 * 既に所持・存在しない id は何もせず false。
 */
export function unlockEmoticon(id: string): boolean {
  if (!getEmoticonById(id)) return false;
  const save = loadSave();
  const owned = save.ownedEmoticons ?? [DEFAULT_EMOTICON_ID];
  if (owned.includes(id)) return false;
  owned.push(id);
  save.ownedEmoticons = owned;
  saveSave(save);
  return true;
}

/**
 * トイを解放する。未所持のものだけ追加し true を返す。
 * 既に所持・存在しない id は何もせず false。
 */
export function unlockToy(id: string): boolean {
  if (!getToyById(id)) return false;
  const save = loadSave();
  const owned = save.ownedToys ?? [DEFAULT_TOY_ID];
  if (owned.includes(id)) return false;
  owned.push(id);
  save.ownedToys = owned;
  saveSave(save);
  return true;
}

/** エモーティコンを装備する。未所持・存在しない id は false。 */
export function setEquippedEmoticon(id: string): boolean {
  if (!isEmoticonOwned(id) || !getEmoticonById(id)) return false;
  const save = loadSave();
  save.equippedEmoticon = id;
  saveSave(save);
  return true;
}

/** トイを装備する。未所持・存在しない id は false。 */
export function setEquippedToy(id: string): boolean {
  if (!isToyOwned(id) || !getToyById(id)) return false;
  const save = loadSave();
  save.equippedToy = id;
  saveSave(save);
  return true;
}

// ---- アーカイブ（2026-11-27 0902 #3） ----
// 本家 v21.30：ロッカーのコスメはアーカイブでき、アーカイブしたものは
// 通常のロッカーに表示されなくなる。フィルター「アーカイブ済み」で
// 閲覧・再装備・アーカイブ解除ができる。
// フラグの保存先は別キー "xcord:fortnite:archived"（{ kind: string[] }）。
// コスメ7種・エモート・ロビー音楽の9種を1キーにまとめるため、
// 将来のアカウント同期でもこの1キーだけ追加すればよい。
// 永続化は既存の localStorage の流儀（アカウント同期のゲーム配線は
// 別ラウンド待ちのため、ここでは localStorage に合わせる）。

/** アーカイブできる所持品の種別（ロッカーの9タブ分）。 */
export type ArchivableKind =
  | "skin"
  | "glider"
  | "pickaxe"
  | "contrail"
  | "spray"
  | "emoticon"
  | "toy"
  | "emote"
  | "music";

/** アーカイブできるコスメの種別（このファイルのカタログにある7種）。 */
export type CosmeticsArchivableKind =
  | "skin"
  | "glider"
  | "pickaxe"
  | "contrail"
  | "spray"
  | "emoticon"
  | "toy";

const ARCHIVED_KEY = "xcord:fortnite:archived";

type ArchivedSave = Partial<Record<ArchivableKind, string[]>>;

function loadArchived(): ArchivedSave {
  const fallback: ArchivedSave = {};
  if (typeof localStorage === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(ARCHIVED_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null) return fallback;
    const out: ArchivedSave = {};
    for (const [kind, ids] of Object.entries(parsed as Record<string, unknown>)) {
      if (!Array.isArray(ids)) continue;
      out[kind as ArchivableKind] = ids.filter(
        (id): id is string => typeof id === "string",
      );
    }
    return out;
  } catch {
    return fallback;
  }
}

function saveArchived(save: ArchivedSave): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(ARCHIVED_KEY, JSON.stringify(save));
  } catch {
    // 保存失敗時は無視（ゲームは続行できる）。
  }
}

/** アーカイブ済み id 一覧（種別ごと。常にコピーを返す）。 */
export function getArchivedIds(kind: ArchivableKind): string[] {
  return [...(loadArchived()[kind] ?? [])];
}

/** アーカイブ済みか。 */
export function isArchived(kind: ArchivableKind, id: string): boolean {
  return getArchivedIds(kind).includes(id);
}

/**
 * アーカイブ済みフラグだけを付ける／外す（種別を問わない低レイヤー）。
 * カタログ・所持・装備の検証はしない（呼ぶ側の setArchived／
 * setEmoteArchived・ロッカーの音楽処理が行う）。空の id は false。
 */
export function setArchivedFlag(
  kind: ArchivableKind,
  id: string,
  archived: boolean,
): boolean {
  if (typeof id !== "string" || id.length === 0) return false;
  const save = loadArchived();
  const list = [...(save[kind] ?? [])];
  const at = list.indexOf(id);
  if (archived) {
    if (at < 0) list.push(id);
  } else if (at >= 0) {
    list.splice(at, 1);
  }
  save[kind] = list;
  saveArchived(save);
  return true;
}

interface ArchiveKindMeta {
  exists: (id: string) => boolean;
  isOwned: (id: string) => boolean;
  getOwnedIds: () => string[];
  getEquippedId: () => string;
  resetEquipped: () => void;
  defaultId: string;
}

/** 種別ごとのカタログ・所持・装備の対応表（setArchived／getVisibleOwnedIds 用）。 */
const ARCHIVE_META: Record<CosmeticsArchivableKind, ArchiveKindMeta> = {
  skin: {
    exists: (id) => getSkinById(id) !== undefined,
    isOwned: isSkinOwned,
    getOwnedIds: getOwnedSkinIds,
    getEquippedId: getEquippedSkinId,
    resetEquipped: () => {
      setEquippedSkin(DEFAULT_SKIN_ID);
    },
    defaultId: DEFAULT_SKIN_ID,
  },
  glider: {
    exists: (id) => getGliderById(id) !== undefined,
    isOwned: isGliderOwned,
    getOwnedIds: getOwnedGliderIds,
    getEquippedId: getEquippedGliderId,
    resetEquipped: () => {
      setEquippedGlider(DEFAULT_GLIDER_ID);
    },
    defaultId: DEFAULT_GLIDER_ID,
  },
  pickaxe: {
    exists: (id) => getPickaxeById(id) !== undefined,
    isOwned: isPickaxeOwned,
    getOwnedIds: getOwnedPickaxeIds,
    getEquippedId: getEquippedPickaxeId,
    resetEquipped: () => {
      setEquippedPickaxe(DEFAULT_PICKAXE_ID);
    },
    defaultId: DEFAULT_PICKAXE_ID,
  },
  contrail: {
    exists: (id) => getContrailById(id) !== undefined,
    isOwned: isContrailOwned,
    getOwnedIds: getOwnedContrailIds,
    getEquippedId: getEquippedContrailId,
    resetEquipped: () => {
      setEquippedContrail(DEFAULT_CONTRAIL_ID);
    },
    defaultId: DEFAULT_CONTRAIL_ID,
  },
  spray: {
    exists: (id) => getSprayById(id) !== undefined,
    isOwned: isSprayOwned,
    getOwnedIds: getOwnedSprayIds,
    getEquippedId: getEquippedSprayId,
    resetEquipped: () => {
      setEquippedSpray(DEFAULT_SPRAY_ID);
    },
    defaultId: DEFAULT_SPRAY_ID,
  },
  emoticon: {
    exists: (id) => getEmoticonById(id) !== undefined,
    isOwned: isEmoticonOwned,
    getOwnedIds: getOwnedEmoticonIds,
    getEquippedId: getEquippedEmoticonId,
    resetEquipped: () => {
      setEquippedEmoticon(DEFAULT_EMOTICON_ID);
    },
    defaultId: DEFAULT_EMOTICON_ID,
  },
  toy: {
    exists: (id) => getToyById(id) !== undefined,
    isOwned: isToyOwned,
    getOwnedIds: getOwnedToyIds,
    getEquippedId: getEquippedToyId,
    resetEquipped: () => {
      setEquippedToy(DEFAULT_TOY_ID);
    },
    defaultId: DEFAULT_TOY_ID,
  },
};

/**
 * コスメ（7種）のアーカイブ／解除。デフォルト品・存在しない id・未所持は false。
 * 装備中のものをアーカイブすると装備がデフォルトに戻る（remove* と同じ流儀）。
 * 解除はフラグを外すだけ（装備は戻らない）。
 */
export function setArchived(
  kind: CosmeticsArchivableKind,
  id: string,
  archived: boolean,
): boolean {
  const meta = ARCHIVE_META[kind];
  if (!meta) return false;
  if (id === meta.defaultId || !meta.exists(id) || !meta.isOwned(id)) return false;
  if (!setArchivedFlag(kind, id, archived)) return false;
  if (archived && meta.getEquippedId() === id) meta.resetEquipped();
  return true;
}

/**
 * アーカイブ済みを除いた所持一覧。ロッカーの通常表示の母集団で、
 * 将来ランダム装備が付いたときの抽選母集団にもなる（アーカイブ済みは
 * ランダム装備の対象外＝本家通り。現状ランダム装備機能自体は未実装）。
 */
export function getVisibleOwnedIds(kind: CosmeticsArchivableKind): string[] {
  const meta = ARCHIVE_META[kind];
  if (!meta) return [];
  const archived = new Set(getArchivedIds(kind));
  return meta.getOwnedIds().filter((id) => !archived.has(id));
}
