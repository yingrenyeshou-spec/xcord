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
}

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
 * 頭メッシュに取り付ける顔グループを作る。頭メッシュの子にする前提
 * （`head.add(buildFortniteFace(THREE, { skinColor }))`）。
 * 返すグループ自体は位置 (0,0,0)・回転なしで、パーツ座標は頭中心原点。
 * 頭のジオメトリ・位置・当たり判定には一切触らない。
 */
export function buildFortniteFace(
  THREE: FortniteFaceThree,
  options: FortniteFaceOptions,
): Three.Group {
  const headSize = options.headSize ?? FORTNITE_FACE_HEAD_SIZE;
  const scale = headSize / FORTNITE_FACE_HEAD_SIZE;
  const withHair = options.withHair ?? true;
  const hairColor = options.hairColor ?? FORTNITE_FACE_COLORS.hair;
  const eyeColor = options.eyeColor ?? FORTNITE_FACE_COLORS.pupil;
  const mouthColor = options.mouthColor ?? FORTNITE_FACE_COLORS.mouth;
  const browColor = options.browColor ?? FORTNITE_FACE_COLORS.brow;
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
  for (const spec of FORTNITE_FACE_PARTS) {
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
