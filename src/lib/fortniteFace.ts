// フォートナイトのキャラクターの顔（Team B 2026-11-26）。
// FortniteGame.tsx の箱型ローポリ人型は頭が肌色の無地ボックス
// （FortniteGame.tsx:1789 `box(0.55, 0.55, 0.55, skin, 0, 2.15, 0); // 頭`）
// で、目・口が一切なくカオナシに見える。fortniteEngine.ts 側にも顔の
// 生成は無い（"face|Face|head|Head" は headshot 判定のみ）。
// FortniteGame.tsx / fortniteEngine.ts は他班編集中のため直接触らず、
// 頭メッシュの前面に薄く載せる顔パーツだけを返す純粋なビルダー関数を
// ここに切り出した。統合は頭メッシュ生成直後に
// `head.add(buildFortniteFace(THREE, { skinColor }))` を1行足すだけ
// （統合パッチは報告書参照）。ロビーの SkinPreview3D
// （FortniteLobby.tsx:289 頭 0.42）にも headSize を変えて流用できる。
//
// 設計条件：
// (a) 頭のサイズ・位置・当たり判定に影響しない。顔パーツは全て厚さ
//     0.015〜0.02 の薄板で、頭の前面（z = +0.275）から最大 0.031 しか
//     出ない。頭メッシュの子として付けるのでキャラと一緒に動き、
//     回転・歩行アニメにも追従する。髪キャップも頭頂から 0.015 しか
//     はみ出さない。
// (b) 肌色は引数で受け取る。鼻は肌色を 0.8 倍に暗くした色で作るので、
//     スキンの肌色（#f2c89b / #e8b98a / #d9a06b）が変わっても追従する。
// (c) 遠くからでも読める大きさ・コントラスト。目の白は 0.11 幅
//     （頭幅の 20%）、瞳はほぼ真っ黒 #1a1a1a、口は濃い赤茶 #7a2e2e。
//     瞳と肌色のコントラスト比は全肌色で 4.5 以上（プローブで検証）。
// (d) 既存コスメとの干渉なし。帽子・髪型のコスメは存在しない
//     （fortniteCosmetics.ts に hat/hair は無し）。髪キャップは頭頂
//     のみで、グライダー（頭上 y=2.6、頭頂 2.425 より上）や
//     ネームプレート（頭上 y=3.1）とは重ならない。withHair: false で
//     髪だけ外すこともできる。
import type * as Three from "three";

/** buildFortniteFace に渡す THREE モジュール（FortniteGame.tsx:589 の ThreeModule と同じ型）。 */
export type FortniteFaceThree = typeof Three;

/** 頭の一辺（FortniteGame.tsx:1789 は 0.55、FortniteLobby.tsx:289 は 0.42）。 */
export const FORTNITE_FACE_HEAD_SIZE = 0.55;

/** 顔パーツの既定色。 */
export const FORTNITE_FACE_COLORS = {
  /** 目の白。 */
  eyeWhite: 0xffffff,
  /** 瞳。ほぼ真っ黒にして肌色とのコントラストを稼ぐ。 */
  pupil: 0x1a1a1a,
  /** 眉。濃い茶。 */
  brow: 0x3a2a1a,
  /** 口。濃い赤茶。 */
  mouth: 0x7a2e2e,
  /** 髪。濃い茶。 */
  hair: 0x2b2118,
  /** ほっぺ。薄いピンク。 */
  blush: 0xf2a0a0,
} as const;

export interface FortniteFaceOptions {
  /** 頭の肌色。頭メッシュと同じ値を渡すこと（数値 0xf2c89b でも "#f2c89b" でも可）。 */
  skinColor: number | string;
  /** 髪の色。既定は FORTNITE_FACE_COLORS.hair。 */
  hairColor?: number | string;
  /** 瞳の色。既定は FORTNITE_FACE_COLORS.pupil。 */
  eyeColor?: number | string;
  /** 口の色。既定は FORTNITE_FACE_COLORS.mouth。 */
  mouthColor?: number | string;
  /** 眉の色。既定は FORTNITE_FACE_COLORS.brow。 */
  browColor?: number | string;
  /** 髪キャップ＋後ろ髪を付けるか。既定 true。 */
  withHair?: boolean;
  /** 頭の一辺。既定 0.55。ロビーのプレビュー頭（0.42）では 0.42 を渡す。 */
  headSize?: number;
  /** 顔の個性（目の形・眉・口・髪型・色）。未指定なら既定の顔。 */
  params?: FortniteFaceParams;
}

/** 目の形。round＝丸目（既定）／sharp＝切れ長／dot＝点目。 */
export type FortniteFaceEyeShape = "round" | "sharp" | "dot";
/** 眉の形。straight＝横棒（既定）／angled＝への字／arched＝アーチ／thick＝太眉。 */
export type FortniteFaceBrowStyle = "straight" | "angled" | "arched" | "thick";
/** 口の形。smile＝笑い口（既定）／flat＝真一文字／open＝開いた口／grin＝歯を見せた笑い。 */
export type FortniteFaceMouthStyle = "smile" | "flat" | "open" | "grin";
/** 髪型。cap＝キャップ（既定）／long＝ロング（後ろ髪が長い）／spiky＝ツンツン／none＝髪なし。 */
export type FortniteFaceHairStyle = "cap" | "long" | "spiky" | "none";

/** スキンごとの顔の個性（B-A2。fortniteCosmetics.ts は編集禁止のためここに持つ）。 */
export interface FortniteFaceParams {
  eyeShape?: FortniteFaceEyeShape;
  browStyle?: FortniteFaceBrowStyle;
  mouthStyle?: FortniteFaceMouthStyle;
  hairStyle?: FortniteFaceHairStyle;
  hairColor?: number | string;
  eyeColor?: number | string;
  mouthColor?: number | string;
  browColor?: number | string;
  /** ほっぺを付けるか。既定 true。 */
  blush?: boolean;
}

/** 既定の顔パラメータ（B-A2 以前の固定顔と同一）。 */
export const DEFAULT_FACE_PARAMS: Required<Omit<FortniteFaceParams, "hairColor" | "eyeColor" | "mouthColor" | "browColor">> & {
  hairColor: number;
  eyeColor: number;
  mouthColor: number;
  browColor: number;
} = {
  eyeShape: "round",
  browStyle: "straight",
  mouthStyle: "smile",
  hairStyle: "cap",
  hairColor: FORTNITE_FACE_COLORS.hair,
  eyeColor: FORTNITE_FACE_COLORS.pupil,
  mouthColor: FORTNITE_FACE_COLORS.mouth,
  browColor: FORTNITE_FACE_COLORS.brow,
  blush: true,
};

type FacePartRole =
  | "hair"
  | "eyeWhite"
  | "pupil"
  | "brow"
  | "nose"
  | "mouth"
  | "blush";

interface FacePartSpec {
  name: string;
  role: FacePartRole;
  /** [幅, 高さ, 奥行]。頭の一辺 0.55 基準の値。 */
  size: [number, number, number];
  /** 頭中心からの位置（+Z がキャラの正面）。頭の一辺 0.55 基準の値。 */
  pos: [number, number, number];
  /** z 軸回転（ラジアン。口角の笑い用）。 */
  rotZ?: number;
}

/**
 * 顔パーツの仕様一覧（頭の一辺 0.55 基準）。座標は頭メッシュ中心原点、
 * +Z がキャラの正面（武器・ツルハシが +Z 側にあるのと同じ向き）。
 * 頭の前面は z = +0.275 で、顔パーツは z = 0.283〜0.296 に置く薄板。
 */
export const FORTNITE_FACE_PARTS: FacePartSpec[] = [
  // 髪：頭頂のキャップ（頭頂 +0.275 から 0.015 だけはみ出す）と後ろ髪。
  { name: "hairCap", role: "hair", size: [0.59, 0.13, 0.59], pos: [0, 0.225, -0.01] },
  { name: "hairBack", role: "hair", size: [0.59, 0.3, 0.05], pos: [0, 0.08, -0.265] },
  // 目：白目 0.11 幅（頭幅の 20%）＋真っ黒な瞳 0.05 幅。
  { name: "eyeWhiteL", role: "eyeWhite", size: [0.11, 0.14, 0.02], pos: [-0.13, 0.06, 0.285] },
  { name: "eyeWhiteR", role: "eyeWhite", size: [0.11, 0.14, 0.02], pos: [0.13, 0.06, 0.285] },
  { name: "pupilL", role: "pupil", size: [0.05, 0.07, 0.02], pos: [-0.13, 0.05, 0.296] },
  { name: "pupilR", role: "pupil", size: [0.05, 0.07, 0.02], pos: [0.13, 0.05, 0.296] },
  // 眉：目の上に濃い茶の横棒。
  { name: "browL", role: "brow", size: [0.13, 0.035, 0.02], pos: [-0.13, 0.16, 0.285] },
  { name: "browR", role: "brow", size: [0.13, 0.035, 0.02], pos: [0.13, 0.16, 0.285] },
  // 鼻：肌色を暗くした小さい縦棒（色はビルダーで肌色から作る）。
  { name: "nose", role: "nose", size: [0.05, 0.09, 0.02], pos: [0, -0.03, 0.285] },
  // 口：濃い赤茶の横棒＋両端を上げた笑いの口角。
  { name: "mouth", role: "mouth", size: [0.17, 0.04, 0.02], pos: [0, -0.145, 0.285] },
  { name: "smileL", role: "mouth", size: [0.045, 0.045, 0.02], pos: [-0.105, -0.125, 0.285], rotZ: 0.6 },
  { name: "smileR", role: "mouth", size: [0.045, 0.045, 0.02], pos: [0.105, -0.125, 0.285], rotZ: -0.6 },
  // ほっぺ：薄いピンクの丸み（四角の薄板で代用）。
  { name: "blushL", role: "blush", size: [0.07, 0.045, 0.015], pos: [-0.205, -0.06, 0.283] },
  { name: "blushR", role: "blush", size: [0.07, 0.045, 0.015], pos: [0.205, -0.06, 0.283] },
];

/** 文字列の決定的ハッシュ（ボットの顔・肌色振り分け用。FortniteGame.tsx の hashStr と同じ流儀）。 */
export function fortniteFaceHash(str: string): number {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = (h * 31 + str.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

/**
 * スキンID→顔パラメータの対応表（B-A2。24スキン全員分）。
 * fortniteCosmetics.ts は別班が編集中のため FortniteSkin 型には触れず、
 * ここで id だけを鍵にする。髪色はスキンのテーマ色に寄せ、目・眉・口・
 * 髪型を組み合わせて 24 通りの顔にする（同一パターンの使い回しなし）。
 * 未知の id は DEFAULT_FACE_PARAMS になる。
 */
export const SKIN_FACE_PARAMS: Record<string, FortniteFaceParams> = {
  default: { eyeShape: "round", browStyle: "straight", mouthStyle: "smile", hairStyle: "cap", hairColor: 0x2b2118 },
  ranger: { eyeShape: "sharp", browStyle: "angled", mouthStyle: "flat", hairStyle: "cap", hairColor: 0x1b3a24 },
  striker: { eyeShape: "sharp", browStyle: "angled", mouthStyle: "grin", hairStyle: "spiky", hairColor: 0xb03a2e },
  pop: { eyeShape: "round", browStyle: "arched", mouthStyle: "smile", hairStyle: "cap", hairColor: 0xec407a },
  snow: { eyeShape: "round", browStyle: "straight", mouthStyle: "smile", hairStyle: "long", hairColor: 0xeceff1 },
  shadow: { eyeShape: "sharp", browStyle: "angled", mouthStyle: "flat", hairStyle: "long", hairColor: 0x6a1b9a },
  midnight: { eyeShape: "dot", browStyle: "straight", mouthStyle: "flat", hairStyle: "cap", hairColor: 0x111111 },
  legend: { eyeShape: "round", browStyle: "arched", mouthStyle: "grin", hairStyle: "spiky", hairColor: 0xd9a441 },
  surfer: { eyeShape: "round", browStyle: "straight", mouthStyle: "smile", hairStyle: "cap", hairColor: 0xd9a441 },
  sunset: { eyeShape: "round", browStyle: "arched", mouthStyle: "smile", hairStyle: "long", hairColor: 0xe64a19 },
  pixel: { eyeShape: "dot", browStyle: "straight", mouthStyle: "flat", hairStyle: "cap", hairColor: 0x2f6fd0 },
  ember: { eyeShape: "sharp", browStyle: "angled", mouthStyle: "grin", hairStyle: "spiky", hairColor: 0xe64a19 },
  volt: { eyeShape: "sharp", browStyle: "straight", mouthStyle: "grin", hairStyle: "spiky", hairColor: 0xfdd835 },
  ninja: { eyeShape: "dot", browStyle: "angled", mouthStyle: "flat", hairStyle: "none", hairColor: 0x111111 },
  aurora: { eyeShape: "round", browStyle: "arched", mouthStyle: "smile", hairStyle: "long", hairColor: 0x00897b },
  galaxy: { eyeShape: "round", browStyle: "arched", mouthStyle: "smile", hairStyle: "long", hairColor: 0x7c4dff },
  "coral-pop": { eyeShape: "round", browStyle: "arched", mouthStyle: "grin", hairStyle: "cap", hairColor: 0xff7043 },
  "frost-ranger": { eyeShape: "sharp", browStyle: "straight", mouthStyle: "flat", hairStyle: "cap", hairColor: 0xb3e5fc },
  "golden-volt": { eyeShape: "sharp", browStyle: "arched", mouthStyle: "grin", hairStyle: "spiky", hairColor: 0xffd54f },
  "shadow-pixel": { eyeShape: "dot", browStyle: "angled", mouthStyle: "flat", hairStyle: "cap", hairColor: 0x1a237e },
  "mint-surfer": { eyeShape: "round", browStyle: "straight", mouthStyle: "smile", hairStyle: "cap", hairColor: 0x80cbc4 },
  "crimson-aurora": { eyeShape: "sharp", browStyle: "angled", mouthStyle: "grin", hairStyle: "long", hairColor: 0xc62828 },
  "midnight-galaxy": { eyeShape: "dot", browStyle: "straight", mouthStyle: "smile", hairStyle: "long", hairColor: 0x4527a0 },
  "sunset-ember": { eyeShape: "round", browStyle: "arched", mouthStyle: "grin", hairStyle: "long", hairColor: 0xff7043 },
};

/** スキンIDから顔パラメータを返す。未知の id は既定の顔。 */
export function faceParamsForSkin(skinId: string): FortniteFaceParams {
  return SKIN_FACE_PARAMS[skinId] ?? DEFAULT_FACE_PARAMS;
}

/** ボットの肌色カタログ（B-A3。スキンカタログの3色と同じ）。 */
export const BOT_SKIN_COLORS = ["#f2c89b", "#e8b98a", "#d9a06b"] as const;

/** ボット id のハッシュで決定的に肌色を選ぶ（B-A3）。 */
export function botSkinColor(botId: string): string {
  return BOT_SKIN_COLORS[fortniteFaceHash(botId) % BOT_SKIN_COLORS.length];
}

/** ボットの顔に使うスキンIDのパターン（B-A3。対応表のうち8パターンを循環）。 */
export const BOT_FACE_PATTERN_IDS = [
  "default",
  "striker",
  "pop",
  "snow",
  "shadow",
  "legend",
  "pixel",
  "galaxy",
] as const;

/** ボット id のハッシュで決定的に顔パターンを選ぶ（B-A3。肌色とは別のハッシュ）。 */
export function faceParamsForBot(botId: string): FortniteFaceParams {
  const id = BOT_FACE_PATTERN_IDS[fortniteFaceHash(`${botId}:face`) % BOT_FACE_PATTERN_IDS.length];
  return SKIN_FACE_PARAMS[id] ?? DEFAULT_FACE_PARAMS;
}

/**
 * 顔パラメータを FORTNITE_FACE_PARTS の仕様一覧に反映する（B-A2）。
 * 元の配列は変更せず、パラメータ分の差し替えをしたコピーを返す。
 * - 目：sharp＝細く切れ長、dot＝小さな点目、round＝既定の丸目。
 * - 眉：angled＝への字（内側を下げる回転）、arched＝細いアーチ、thick＝太眉。
 * - 口：flat＝真一文字（笑い口角なし）、open＝開いた口（縦長）、grin＝広い笑い口。
 * - 髪：long＝後ろ髪を長く、spiky＝キャップを高く、none＝髪なし。
 */
export function facePartsForParams(params?: FortniteFaceParams): FacePartSpec[] {
  const p: FortniteFaceParams = { ...DEFAULT_FACE_PARAMS, ...(params ?? {}) };
  const out: FacePartSpec[] = FORTNITE_FACE_PARTS.map((spec) => ({ ...spec }));
  const byName = new Map(out.map((spec) => [spec.name, spec]));
  const set = (name: string, patch: Partial<FacePartSpec>): void => {
    const spec = byName.get(name);
    if (spec) Object.assign(spec, patch);
  };
  if (p.eyeShape === "sharp") {
    set("eyeWhiteL", { size: [0.12, 0.09, 0.02] });
    set("eyeWhiteR", { size: [0.12, 0.09, 0.02] });
    set("pupilL", { size: [0.05, 0.05, 0.02] });
    set("pupilR", { size: [0.05, 0.05, 0.02] });
  } else if (p.eyeShape === "dot") {
    set("eyeWhiteL", { size: [0.07, 0.07, 0.02] });
    set("eyeWhiteR", { size: [0.07, 0.07, 0.02] });
    set("pupilL", { size: [0.04, 0.04, 0.02] });
    set("pupilR", { size: [0.04, 0.04, 0.02] });
  }
  if (p.browStyle === "angled") {
    set("browL", { rotZ: -0.35 });
    set("browR", { rotZ: 0.35 });
  } else if (p.browStyle === "arched") {
    set("browL", { size: [0.13, 0.025, 0.02], rotZ: 0.15 });
    set("browR", { size: [0.13, 0.025, 0.02], rotZ: -0.15 });
  } else if (p.browStyle === "thick") {
    set("browL", { size: [0.13, 0.055, 0.02] });
    set("browR", { size: [0.13, 0.055, 0.02] });
  }
  // flat / open の口は笑い口角を出さない（除去は最後の filter でまとめて行う）。
  let dropSmileCorners = false;
  if (p.mouthStyle === "flat") {
    set("mouth", { size: [0.15, 0.03, 0.02], pos: [0, -0.14, 0.285] });
    dropSmileCorners = true;
  }
  if (p.mouthStyle === "open") {
    set("mouth", { size: [0.1, 0.09, 0.02], pos: [0, -0.15, 0.285] });
    dropSmileCorners = true;
  }
  if (p.mouthStyle === "grin") {
    set("mouth", { size: [0.22, 0.045, 0.02] });
    set("smileL", { size: [0.06, 0.06, 0.02], pos: [-0.135, -0.12, 0.285] });
    set("smileR", { size: [0.06, 0.06, 0.02], pos: [0.135, -0.12, 0.285] });
  }
  if (p.hairStyle === "long") {
    set("hairBack", { size: [0.59, 0.52, 0.05], pos: [0, -0.03, -0.265] });
  } else if (p.hairStyle === "spiky") {
    set("hairCap", { size: [0.59, 0.21, 0.59], pos: [0, 0.26, -0.01] });
  }
  return out.filter((spec) => {
    if (dropSmileCorners && (spec.name === "smileL" || spec.name === "smileR")) return false;
    if (p.hairStyle === "none" && spec.role === "hair") return false;
    if (p.blush === false && spec.role === "blush") return false;
    return true;
  });
}

/** WCAG 2.x の相対輝度（0〜1）。hex は 0xRRGGBB。 */
export function faceLuminance(hex: number): number {
  const channel = (c: number): number => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  const r = channel((hex >> 16) & 0xff);
  const g = channel((hex >> 8) & 0xff);
  const b = channel(hex & 0xff);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2.x のコントラスト比（1〜21）。 */
export function faceContrastRatio(fg: number, bg: number): number {
  const l1 = Math.max(faceLuminance(fg), faceLuminance(bg));
  const l2 = Math.min(faceLuminance(fg), faceLuminance(bg));
  return (l1 + 0.05) / (l2 + 0.05);
}

/**
 * 麦わら帽子を作る（ワンピースコラボ・チケット2）。
 * 本家 Fortnite × ワンピース「Treasure Hunters」（2026-11-01〜）では
 * ルフィの麦わら帽子がバックアクセサリー／帽子コスメとして登場する。
 * 頭メッシュの子にする前提（`head.add(buildStrawHat(THREE, { headSize }))`）。
 * つば（黄色い円盤）＋ドーム＋赤いバンドの3パーツで、顔パーツと重ならない
 * （頭頂より上だけに出る）。ロビーのプレビュー頭（0.42）と試合中の頭
 * （0.55）の両方で headSize を渡して使う。
 */
export interface StrawHatOptions {
  /** 頭の一辺。既定 FORTNITE_FACE_HEAD_SIZE（0.55）。 */
  headSize?: number;
  /** つばの色。既定は麦わら色 0xf2d06b。 */
  brimColor?: number | string;
  /** バンドの色。既定は赤 0xd43d2a。 */
  bandColor?: number | string;
}

export function buildStrawHat(
  THREE: FortniteFaceThree,
  options: StrawHatOptions = {},
): Three.Group {
  const headSize = options.headSize ?? FORTNITE_FACE_HEAD_SIZE;
  const scale = headSize / FORTNITE_FACE_HEAD_SIZE;
  const brimColor = options.brimColor ?? 0xf2d06b;
  const bandColor = options.bandColor ?? 0xd43d2a;
  const hat = new THREE.Group();
  hat.name = "strawHat";
  // つば：頭頂に載る黄色い円盤（頭の一辺 0.55 に対して半径 0.42）。
  // グライダー（頭上 y=2.6＝頭中心から +0.45）に当たらないよう、
  // 帽子全体の頂点は頭中心から +0.45 未満に収める。
  const brim = new THREE.Mesh(
    new THREE.CylinderGeometry(0.42 * scale, 0.42 * scale, 0.03 * scale, 20),
    new THREE.MeshLambertMaterial({ color: brimColor }),
  );
  brim.position.y = headSize / 2 + 0.005;
  brim.castShadow = false;
  hat.add(brim);
  // ドーム：半球を少しつぶした形。
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(0.24 * scale, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2),
    new THREE.MeshLambertMaterial({ color: brimColor }),
  );
  dome.scale.y = 0.7;
  dome.position.y = headSize / 2 + 0.005;
  dome.castShadow = false;
  hat.add(dome);
  // バンド：ドームの根元の赤い帯。
  const band = new THREE.Mesh(
    new THREE.CylinderGeometry(0.25 * scale, 0.25 * scale, 0.06 * scale, 14),
    new THREE.MeshLambertMaterial({ color: bandColor }),
  );
  band.position.y = headSize / 2 + 0.05;
  band.castShadow = false;
  hat.add(band);
  return hat;
}

/** 麦わら帽子のオン／オフの保存先（ロッカーの流儀に合わせた localStorage）。 */
export const STRAW_HAT_STORAGE_KEY = "xcord:fortnite:strawHat";

/** 麦わら帽子がオンか（SSR 安全。未設定ならオフ）。 */
export function isStrawHatEnabled(): boolean {
  try {
    if (typeof localStorage === "undefined") return false;
    return localStorage.getItem(STRAW_HAT_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

/** 麦わら帽子のオン／オフを保存する（SSR 安全）。 */
export function setStrawHatEnabled(enabled: boolean): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(STRAW_HAT_STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    // 保存できなくても続行する。
  }
}
export function buildFortniteFace(
  THREE: FortniteFaceThree,
  options: FortniteFaceOptions,
): Three.Group {
  const headSize = options.headSize ?? FORTNITE_FACE_HEAD_SIZE;
  const scale = headSize / FORTNITE_FACE_HEAD_SIZE;
  const params = options.params ?? {};
  // hairStyle "none" は髪なし。withHair: false と同じ扱い。
  const withHair = (options.withHair ?? true) && params.hairStyle !== "none";
  const hairColor = options.hairColor ?? params.hairColor ?? FORTNITE_FACE_COLORS.hair;
  const eyeColor = options.eyeColor ?? params.eyeColor ?? FORTNITE_FACE_COLORS.pupil;
  const mouthColor = options.mouthColor ?? params.mouthColor ?? FORTNITE_FACE_COLORS.mouth;
  const browColor = options.browColor ?? params.browColor ?? FORTNITE_FACE_COLORS.brow;
  // 鼻は肌色を 0.8 倍に暗くした色（肌色が変わっても追従する）。
  const noseColor = new THREE.Color(options.skinColor).multiplyScalar(0.8).getHex();

  const colorFor = (role: FacePartRole): number | string => {
    switch (role) {
      case "hair":
        return hairColor;
      case "eyeWhite":
        return FORTNITE_FACE_COLORS.eyeWhite;
      case "pupil":
        return eyeColor;
      case "brow":
        return browColor;
      case "nose":
        return noseColor;
      case "mouth":
        return mouthColor;
      case "blush":
        return FORTNITE_FACE_COLORS.blush;
    }
  };

  const face = new THREE.Group();
  face.name = "fortniteFace";
  for (const spec of facePartsForParams(options.params)) {
    if (spec.role === "hair" && !withHair) continue;
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(spec.size[0] * scale, spec.size[1] * scale, spec.size[2] * scale),
      // キャラ本体と同じ MeshLambertMaterial（ライティングの見え方を揃える）。
      new THREE.MeshLambertMaterial({ color: colorFor(spec.role) }),
    );
    mesh.name = spec.name;
    mesh.position.set(spec.pos[0] * scale, spec.pos[1] * scale, spec.pos[2] * scale);
    if (spec.rotZ !== undefined) mesh.rotation.z = spec.rotZ;
    // 薄板に影を落とさせない（顔に影の線が入るのを防ぐ）。
    mesh.castShadow = false;
    face.add(mesh);
  }
  return face;
}
