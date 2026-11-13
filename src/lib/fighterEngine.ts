// スマブラ風 対戦アクションのゲームエンジン。
// 描画から独立した純粋なロジック (固定タイムステップ 120Hz) なので、
// - ローカル対戦 (2P / CPU)
// - オンライン対戦 (同じ stepMatch() をサーバー / クライアントで回す)
// のどちらでもそのまま使える。DOM / Canvas に一切依存しない。
//
// キャラクターは任天堂キャラクター (ユーザー承認済み 2026-11-13)。
// 描画アートはすべてオリジナルの Canvas ベクターアートで、公式素材は使わない。
// キャラクターデータは src/lib/fighterCharacters.ts。
//
// 設計方針:
// - 物理は 120Hz 固定ステップ。実時間は stepMatch() が吸収する。
// - 攻撃は「発生 (startup) → 判定 (active) → 硬直 (recovery)」の 3 段。
// - ダメージ % が高いほど吹っ飛びが大きくなる (本家と同じ考え方)。
// - ストック制。場外に出たら 1 ストック失って復帰する。
// - スマッシュ攻撃はため可能 (押し続けるとため、離すと発射。短く押すと弱攻撃)。
// - シールド・回避 (横回避/その場回避/空中回避)・つかみ・投げ・がけつかまり・
//   ヒットラグ・ベクトル変更 (DI)・飛び道具・反射など、本家の細部を再現する。
//
// スケール (本家準拠の比率で設計):
// - ワールド 1280x720。メイン足場の上面 y=560 が全ステージ共通の基準。
// - ファイターの高さはマリオ 78px 基準 (カービィ 56 〜 DK 96)。メイン足場は
//   約 11 マリオ身長分 (本家の終点は約 16 身長だが、撃墜が起きやすいよう少し狭め)。
// - 横の足場はメインから 130px 上 (フルジャンプ約 195px で届く)、上の足場は
//   250px 上 (二段ジャンプ/上必殺ワザ圏内)。
// - ブラストゾーンはメイン足場の端から横 340px、上 600px、下 560px。
//   旧版は横 210〜230px・下 340px と近すぎて、崖外に出た瞬間に即死していた
//   (落下速度 1250px/s に対し下まで 0.27 秒しかなく、横へ戻る暇がない)。
//   横 300px・下 520px なら 100% 前後でも二段ジャンプ+上必殺ワザで戻れた。
//   本家は台地幅の 3 倍のブラスト幅 (戦場: 台地 160 に対し左右 ±240、
//   上 192、下 -140) だが、固定カメラの 1280px ワールドでは本家通りの
//   3 倍 (左右 ±1400px) にすると撃墜が起きなくなるため、旧値より少し広い
//   中間値 (340/320/560) に留めていた。2026-11-13 の見直しで上だけ 600px に
//   引き上げた (旧 320px ではカービィが地上から 3 回跳ぶだけで死に、
//   上スマッシュも判定が届く前に天井に当たる感覚だったため)。
//   上方向の撃墜力を保つため、上向きのワザには縦吹っ飛び倍率 vyMult を付けた
//   (上スマッシュ 2.5・上空中 2.0・上必殺ワザ 2.2・上強攻撃 1.8)。
//   吹っ飛び速度も本家並みに補正したため (横 0.62→0.9・縦 0.4→0.6)、
//   中央からのスマッシュでも撃墜するようになった。
// - フレームデータはすべて 60fps 換算 (1f = 2 ティック)。発生/判定/硬直の
//   秒数はフレーム数から導く。後隙は recovery に含め、別途の cooldown は
//   再攻撃の誤爆防止 (0.03秒) のみにした。
import {
  CHARACTERS, getCharacter,
  type CharacterId, type ProjectileKind, type SpecialBehavior,
} from "./fighterCharacters";

export type { CharacterId };

export type Vec2 = { x: number; y: number };

export type StagePlatform = {
  /** 左上の座標とサイズ */ x: number; y: number; w: number; h: number;
  /** true = 上から乗れる足場 (すり抜け)。false = 壁としても機能する */ oneWay: boolean;
  /** 動く足場 (x/y は振動の中心)。fightTime の純粋関数で動くため決定的。
      描画側は state.platforms (ライブ位置) を読むこと */
  move?: { axis: "x" | "y"; amp: number; period: number; phase?: number };
};

export type StageDef = {
  id: string;
  name: string;
  /** ワールド座標の広さ (カメラの基準) */
  width: number;
  height: number;
  platforms: StagePlatform[];
  spawns: [Vec2, Vec2];
  blast: { left: number; right: number; top: number; bottom: number };
  /** 背景の雰囲気 (描画側で使う) */
  theme: "dusk" | "sky" | "ember";
};

export const STAGES: StageDef[] = [
  {
    id: "harbor",
    name: "夕暮れの波止場",
    width: 1280,
    height: 720,
    platforms: [
      { x: 210, y: 560, w: 860, h: 160, oneWay: false },
      { x: 300, y: 430, w: 220, h: 18, oneWay: true },
      { x: 760, y: 430, w: 220, h: 18, oneWay: true },
      { x: 545, y: 310, w: 190, h: 18, oneWay: true },
    ],
    spawns: [
      { x: 380, y: 480 },
      { x: 900, y: 480 },
    ],
    blast: { left: -130, right: 1410, top: -480, bottom: 1120 },
    theme: "dusk",
  },
  {
    id: "skyline",
    name: "空中庭園",
    width: 1280,
    height: 720,
    platforms: [
      { x: 240, y: 560, w: 800, h: 160, oneWay: false },
      { x: 150, y: 430, w: 180, h: 18, oneWay: true },
      { x: 950, y: 430, w: 180, h: 18, oneWay: true },
      { x: 545, y: 310, w: 190, h: 18, oneWay: true },
    ],
    spawns: [
      { x: 430, y: 490 },
      { x: 850, y: 490 },
    ],
    blast: { left: -100, right: 1380, top: -480, bottom: 1120 },
    theme: "sky",
  },
  {
    id: "forge",
    name: "溶鉱炉",
    width: 1280,
    height: 720,
    platforms: [
      { x: 170, y: 560, w: 940, h: 160, oneWay: false },
      { x: 250, y: 430, w: 190, h: 18, oneWay: true },
      { x: 840, y: 430, w: 190, h: 18, oneWay: true },
      { x: 520, y: 310, w: 240, h: 18, oneWay: true },
    ],
    spawns: [
      { x: 360, y: 470 },
      { x: 920, y: 470 },
    ],
    blast: { left: -170, right: 1450, top: -480, bottom: 1120 },
    theme: "ember",
  },
  {
    id: "battlefield",
    name: "戦場",
    width: 1280,
    height: 720,
    platforms: [
      { x: 210, y: 560, w: 860, h: 160, oneWay: false },
      { x: 290, y: 430, w: 210, h: 18, oneWay: true },
      { x: 780, y: 430, w: 210, h: 18, oneWay: true },
      { x: 545, y: 310, w: 190, h: 18, oneWay: true },
    ],
    spawns: [
      { x: 380, y: 480 },
      { x: 900, y: 480 },
    ],
    blast: { left: -130, right: 1410, top: -480, bottom: 1120 },
    theme: "sky",
  },
  {
    id: "final",
    name: "終点",
    width: 1280,
    height: 720,
    platforms: [
      { x: 170, y: 560, w: 940, h: 160, oneWay: false },
    ],
    spawns: [
      { x: 380, y: 480 },
      { x: 900, y: 480 },
    ],
    blast: { left: -170, right: 1450, top: -480, bottom: 1120 },
    theme: "dusk",
  },
  {
    id: "smallbattle",
    name: "小さな戦場",
    width: 1280,
    height: 720,
    platforms: [
      { x: 260, y: 560, w: 760, h: 160, oneWay: false },
      { x: 330, y: 430, w: 200, h: 18, oneWay: true },
      { x: 750, y: 430, w: 200, h: 18, oneWay: true },
    ],
    spawns: [
      { x: 440, y: 480 },
      { x: 840, y: 480 },
    ],
    blast: { left: -80, right: 1360, top: -480, bottom: 1120 },
    theme: "sky",
  },
  {
    id: "village",
    name: "すま村",
    width: 1280,
    height: 720,
    platforms: [
      { x: 210, y: 560, w: 860, h: 160, oneWay: false },
      // 横にゆっくり移動する足場 (7秒周期で ±150px)
      { x: 545, y: 400, w: 190, h: 18, oneWay: true, move: { axis: "x", amp: 150, period: 7 } },
    ],
    spawns: [
      { x: 380, y: 480 },
      { x: 900, y: 480 },
    ],
    blast: { left: -130, right: 1410, top: -480, bottom: 1120 },
    theme: "dusk",
  },
  {
    id: "stadium",
    name: "ポケモンスタジアム",
    width: 1280,
    height: 720,
    platforms: [
      { x: 190, y: 560, w: 900, h: 160, oneWay: false },
      // 高さが周期的に変わる足場 (2つは逆位相で上下する)
      { x: 300, y: 430, w: 210, h: 18, oneWay: true, move: { axis: "y", amp: 45, period: 9, phase: 0 } },
      { x: 770, y: 430, w: 210, h: 18, oneWay: true, move: { axis: "y", amp: 45, period: 9, phase: 4.5 } },
    ],
    spawns: [
      { x: 400, y: 480 },
      { x: 880, y: 480 },
    ],
    blast: { left: -150, right: 1430, top: -480, bottom: 1120 },
    theme: "ember",
  },
  {
    id: "steps",
    name: "段差",
    width: 1280,
    height: 720,
    platforms: [
      { x: 200, y: 560, w: 880, h: 160, oneWay: false },
      { x: 300, y: 330, w: 200, h: 18, oneWay: true },
      { x: 780, y: 470, w: 200, h: 18, oneWay: true },
    ],
    spawns: [
      { x: 400, y: 480 },
      { x: 880, y: 480 },
    ],
    blast: { left: -140, right: 1420, top: -480, bottom: 1120 },
    theme: "sky",
  },
];

export function getStage(id: string): StageDef {
  return STAGES.find((s) => s.id === id) ?? STAGES[0];
}

export type FighterInput = {
  left: boolean;
  right: boolean;
  /** 押した瞬間だけ true (押しっぱなしは不可)。jumpBuffered で数フレーム保持する。 */
  jump: boolean;
  /** 押した瞬間だけ true */
  attack: boolean;
  /** 押した瞬間だけ true (下入力 = 踏みつけ / 急降下) */
  down: boolean;
  /** 押している間シールド */
  shield: boolean;
  /** 上方向 (上スマッシュ・上必殺・上投げ用)。省略可 */
  up?: boolean;
  /** 必殺ワザ (Bボタン)。省略可 */
  special?: boolean;
  /** つかみ (Zボタン)。省略可 */
  grab?: boolean;
  /** アピール (アピールボタン)。省略可 */
  taunt?: boolean;
};

export const EMPTY_INPUT: FighterInput = {
  left: false, right: false, jump: false, attack: false, down: false, shield: false,
  up: false, special: false, grab: false, taunt: false,
};

export type AttackKind =
  | "jab" | "dash" | "air" | "special"
  | "fsmash" | "usmash" | "dsmash" | "ftilt" | "utilt" | "dtilt"
  | "nair" | "fair" | "bair" | "uair" | "dair"
  | "neutralB" | "sideB" | "upB" | "downB";

export type AttackDef = {
  kind: AttackKind;
  /** 発生・判定・硬直 (秒)。60fps換算のフレーム数と対応する (秒 = フレーム / 60) */
  startup: number; active: number; recovery: number;
  /** 60fps換算のフレーム数。UI が読むための正規のフレームデータ */
  startupF: number; activeF: number; recoveryF: number;
  /** 着地隙 (フレーム)。空中攻撃のみ */
  landingLagF: number;
  /** オートキャンセル窓 [開始F, 終了F] (本家と同じ)。このフレームで着地すると
      着地隙が通常着地 (4F) になる。終了F は Infinity 可 (例: [39, Infinity]) */
  autocancel?: [number, number][];
  /** 電気属性 (ピカチュウの空中攻撃・でんきショック・かみなり)。ヒットラグ 1.5 倍 */
  electric?: boolean;
  damage: number; baseKb: number; growthKb: number; lift: number;
  /** 上方向への吹っ飛び倍率 (既定 1)。上スマッシュ・上空中・上必殺ワザなど
      上向きのワザに付け、上ブラストゾーンを引き上げても上から撃墜できるようにする */
  vyMult?: number;
  /** 判定の広さ (攻撃者の中心からの前方オフセット, 半径) */
  reach: number; radius: number;
  /** 判定の方向。未指定 = front (前方)。back = 後方、up = 上方、down = 下方、center = 全方位 */
  hitDir?: "front" | "back" | "up" | "down" | "center";
  /** true = メテオ (相手を真下へ吹っ飛ばす。下空中攻撃など) */
  spike?: boolean;
  /** 攻撃終了直後の再攻撃までの猶予 (秒)。本家の後隙は recovery に含めるため
      ここは再攻撃の誤爆防止 (0.03秒) のみ */
  cooldown: number;
  /** 溜め中の移動速度の倍率 */
  moveScale: number;
};

/** フレーム数 (60fps) から攻撃定義を作る。1f = 2 ティック (120Hz)。 */
function mkDef(
  kind: AttackKind,
  startupF: number, activeF: number, recoveryF: number,
  o: {
    damage: number; baseKb: number; growthKb: number; lift: number;
    reach: number; radius: number; moveScale: number; landingLagF?: number; cooldown?: number;
    hitDir?: "front" | "back" | "up" | "down" | "center"; spike?: boolean;
    autocancel?: [number, number][]; electric?: boolean; vyMult?: number;
  },
): AttackDef {
  return {
    kind,
    startup: startupF / 60, active: activeF / 60, recovery: recoveryF / 60,
    startupF, activeF, recoveryF,
    landingLagF: o.landingLagF ?? 0,
    autocancel: o.autocancel, electric: o.electric,
    damage: o.damage, baseKb: o.baseKb, growthKb: o.growthKb, lift: o.lift,
    vyMult: o.vyMult ?? 1,
    reach: o.reach, radius: o.radius,
    hitDir: o.hitDir, spike: o.spike,
    cooldown: o.cooldown ?? 0.03,
    moveScale: o.moveScale,
  };
}

export const ATTACKS: Record<AttackKind, AttackDef> = {
  // 弱攻撃: 発生 3f。ジャブは連打できる軽いワザ
  jab: mkDef("jab", 3, 3, 9, { damage: 7, baseKb: 190, growthKb: 2.4, lift: 130, reach: 34, radius: 30, moveScale: 0 }),
  // ダッシュ攻撃: 発生 7f、後隙 18f
  dash: mkDef("dash", 7, 5, 18, { damage: 11, baseKb: 260, growthKb: 3.1, lift: 160, reach: 46, radius: 34, moveScale: 0.55 }),
  // 空中弱攻撃 (汎用): 発生 5f、着地隙 8f
  air: mkDef("air", 5, 6, 10, { damage: 9, baseKb: 210, growthKb: 2.8, lift: 90, reach: 26, radius: 36, landingLagF: 8, moveScale: 0.9 }),
  // 汎用スマッシュ (旧 special 種別。実質未使用だが念のため本家並みの後隙を付ける)
  special: mkDef("special", 16, 4, 30, { damage: 17, baseKb: 350, growthKb: 3.8, lift: 210, reach: 52, radius: 52, moveScale: 0.35 }),
  // スマッシュ攻撃: 発生 14/11/9f、後隙 30/28/26f。空振りは確実に反撃される
  fsmash: mkDef("fsmash", 14, 4, 30, { damage: 15, baseKb: 350, growthKb: 4.3, lift: 200, reach: 48, radius: 36, moveScale: 0 }),
  // 上スマッシュは縦吹っ飛び 2.5 倍 (上ブラストを引き上げても中央から 150〜170% で撃墜するため)。
  // 判定半径 46 は頭上中心のワイドな当たり判定で、背の低い相手 (カービィ) にも隣接で当たる。
  usmash: mkDef("usmash", 11, 5, 28, { damage: 14, baseKb: 340, growthKb: 4.3, lift: 280, reach: 30, radius: 46, moveScale: 0, vyMult: 2.5 }),
  dsmash: mkDef("dsmash", 9, 4, 26, { damage: 13, baseKb: 330, growthKb: 4.2, lift: 180, reach: 44, radius: 38, moveScale: 0 }),
  // 強攻撃 (チルト): 発生 5-6f、後隙 12-13f。上強は上方向、下強は下方向の判定。
  ftilt: mkDef("ftilt", 6, 3, 13, { damage: 8, baseKb: 220, growthKb: 2.6, lift: 120, reach: 42, radius: 32, moveScale: 0.2 }),
  utilt: mkDef("utilt", 6, 4, 13, { damage: 8, baseKb: 220, growthKb: 2.6, lift: 200, reach: 30, radius: 38, moveScale: 0.2, hitDir: "up", vyMult: 1.8 }),
  dtilt: mkDef("dtilt", 5, 3, 12, { damage: 7, baseKb: 200, growthKb: 2.4, lift: 100, reach: 40, radius: 30, moveScale: 0.2, hitDir: "down" }),
  // 空中攻撃: 発生 6-12f + 着地隙 (本家と同じく空中攻撃は着地で隙をさらす)。
  // それぞれ判定の方向が違う: 空中ニュートラルは全方位 (セックスキックで判定が長く残る)、
  // 前空中は前方、後ろ空中は後方、上空中は上方、下空中は下方。
  nair: mkDef("nair", 6, 10, 10, { damage: 9, baseKb: 210, growthKb: 2.8, lift: 90, reach: 0, radius: 40, landingLagF: 8, moveScale: 0.9, hitDir: "center" }),
  fair: mkDef("fair", 9, 4, 14, { damage: 11, baseKb: 250, growthKb: 3.0, lift: 120, reach: 40, radius: 34, landingLagF: 11, moveScale: 0.9, hitDir: "front" }),
  bair: mkDef("bair", 9, 4, 14, { damage: 11, baseKb: 260, growthKb: 3.0, lift: 110, reach: 40, radius: 34, landingLagF: 11, moveScale: 0.9, hitDir: "back" }),
  uair: mkDef("uair", 7, 5, 12, { damage: 10, baseKb: 230, growthKb: 2.8, lift: 200, reach: 28, radius: 38, landingLagF: 9, moveScale: 0.9, hitDir: "up", vyMult: 2.0 }),
  dair: mkDef("dair", 12, 5, 16, { damage: 11, baseKb: 240, growthKb: 3.0, lift: 60, reach: 28, radius: 38, landingLagF: 14, moveScale: 0.9, hitDir: "down" }),
  // 必殺ワザの既定値 (実際はキャラの SpecialDef から組み立てる)
  neutralB: mkDef("neutralB", 12, 5, 22, { damage: 8, baseKb: 220, growthKb: 2.4, lift: 100, reach: 36, radius: 36, moveScale: 0.35 }),
  sideB: mkDef("sideB", 10, 6, 24, { damage: 9, baseKb: 240, growthKb: 2.6, lift: 120, reach: 40, radius: 38, moveScale: 0.35 }),
  upB: mkDef("upB", 6, 18, 24, { damage: 12, baseKb: 300, growthKb: 3.4, lift: 300, reach: 30, radius: 44, landingLagF: 15, moveScale: 0.2 }),
  downB: mkDef("downB", 10, 7, 24, { damage: 10, baseKb: 260, growthKb: 2.8, lift: 140, reach: 34, radius: 44, moveScale: 0.3 }),
};

/** 進行中の攻撃 (1 フレーム単位で進む)。 */
export type ActiveAttack = {
  kind: AttackKind;
  t: number;
  hits: boolean;
  /** 飛び道具・衝撃波などを既に出したか */
  spawned?: boolean;
  /** 多段ヒットの最終ヒット時刻 */
  lastHitAt?: number;
  /** スマッシュ / ためパンチのチャージ量 (0..1) */
  charge?: number;
  /** ショートホップ空中攻撃のダメージ倍率 (本家と同じく 0.85) */
  dmgScale?: number;
  /** 必殺ワザの振る舞い */
  behavior?: SpecialBehavior;
};

export type FighterState = {
  id: number;
  name: string;
  charId: CharacterId;
  x: number; y: number;
  vx: number; vy: number;
  w: number; h: number;
  facing: 1 | -1;
  damage: number;
  stocks: number;
  grounded: boolean;
  jumpsLeft: number;
  /** 攻撃の経過時間 (null = 攻撃していない) */
  attack: ActiveAttack | null;
  attackCooldown: number;
  hitstun: number;
  /** ヒットラグ (両者とも一瞬止まる) */
  hitlag: number;
  /** ヒットストップ中の揺れの大きさ (UI が描画に使う。0 = 揺れない)。
      本家 B-2: 受ける側を大きく (~1.0・ダメージで増減)、与える側を小さく (~0.35)。
      ヒットラグが明けたら 0 に戻る。 */
  hitShake: number;
  invuln: number;
  shield: number;
  /** シールドブレイク中の気絶タイマー */
  shieldBreak: number;
  /** このフレームでシールドを張っているか (入力から決まる) */
  shielding: boolean;
  /** 回避中 (横回避 / その場回避 / 空中回避)。dur = 総時間 (秒)。
      mvx/mvy = 空中回避の移動方向の速度。back = 後ろロール。
      inv = 陳腐化後の無敵窓 (フレーム)。未指定時はキャラ基礎値 (崖上がりロールなど) */
  dodge: { kind: "spot" | "roll" | "air"; dir: 1 | -1; t: number; dur: number; mvx?: number; mvy?: number; back?: boolean; inv?: [number, number] } | null;
  /** 空中回避は空中で 1 回まで */
  airDodgeUsed: boolean;
  /** 回避の陳腐化 (本家 §5): 2 秒以内の連続回避の回数と、最後の回避開始時刻 (fightTime) */
  dodgeStreak: number;
  dodgeLastT: number;
  /** 受け身 (本家 §5): 11F 以内にシールドを押したときに残る予約 (秒)。
      40F のロックアウト中は受け身できない。techFlash は UI の受け身演出用 */
  techBuffer: number;
  techLockout: number;
  techFlash: number;
  techKind: "inplace" | "roll" | "wall" | "ceiling" | null;
  /** メテオで地面に叩きつけられた (この着地は受け身できない) */
  meteorSlam: boolean;
  /** タンブル (本家 §1): 発射速度が 380px/s を超えると入る。空中回避は
      タンブル開始 13F 後から、空中攻撃は 25F 後からヒットストゥン中でも出せる */
  tumble: boolean;
  tumbleT: number;
  /** 技の陳腐化 (本家 §8): 直近 9 回のヒットしたワザの種類 (先頭が最新) */
  staleQueue: AttackKind[];
  /** がけつかまり中 */
  ledge: { side: 1 | -1; t: number } | null;
  /** がけつかまりの再取得クールダウン */
  ledgeCooldown: number;
  /** 着地・被弾せずに崖をつかんだ回数 (本家と同じく最大 6 回。7 回目はすり抜ける) */
  ledgeGrabs: number;
  /** ジャンプスクワット中 (3F)。0 になると実際に跳ぶ */
  jumpSquat: number;
  /** ジャンプスクワット中に攻撃を押したときの空中攻撃 (ショートホップ空中攻撃用) */
  pendingAerial: AttackKind | null;
  /** シールド解除の硬直 (本家と同じく 11F)。ジャンプ・つかみ・回避では無視できる */
  shieldDrop: number;
  /** パリィの受付窓 (シールドを離してから 5F)。この間に攻撃を受けるとパリィ成立 */
  parryWindow: number;
  /** 前のフレームでシールドを張っていたか (解除のエッジ検出用) */
  prevShielding: boolean;
  /** つかまれている (相手の id) */
  grabbedBy: number | null;
  grabTimer: number;
  /** つかんでいる (相手の id) */
  grabbing: number | null;
  grabCooldown: number;
  /** シールドつかみの発生待ち (本家: +4F)。0 より大きい間は行動できない */
  grabStartup: number;
  pummelCd: number;
  /** 上必殺ワザを使い果たしたか (着地で回復) */
  upBUsed: boolean;
  /** 壁ジャンプを使い果たしたか (着地・がけつかまりで回復) */
  wallJumpUsed: boolean;
  /** この空中での壁ジャンプの回数 (初速は 0.96 倍ずつ減衰する。本家 §3) */
  wallJumps: number;
  /** DK: ジャイアントパンチのチャージ量 (0..1) */
  punchCharge: number;
  punchCharging: boolean;
  /** カービィに吸い込まれている */
  swallowed: { by: number; t: number } | null;
  /** カービィが吸い込んでいる (相手の id) */
  swallowing: number | null;
  /** 埋まっている (DK ヘッドバット) */
  buried: number;
  /** DK カーゴキャリー中 (つかみ中に動いている間だけ true。UI はこの間、相手を背中に描く) */
  cargoCarry: boolean;
  /** アピール中のタイマー */
  tauntT: number;
  /** 急降下中 (下入力で発動。着地・ジャンプ・必殺ワザ・被弾で解除) */
  fastFall: boolean;
  /** このフレームで下を押したか (急降下・足場すり抜けのエッジ検出用) */
  prevDown: boolean;
  /** 方向キーの前フレーム (強攻撃の即発動・初速ダッシュの検出用) */
  prevLeft: boolean;
  prevRight: boolean;
  prevUp: boolean;
  /** 地上で方向を押し続けている時間 (秒)。ダッシュ攻撃の判定に使う */
  runT: number;
  /** 初速ダッシュに入っている (ダッシュ攻撃の判定用)。走行中は維持され、
      方向を離す・空中に出る・行動不能になると解除される */
  dashing: boolean;
  /** 入力バッファ (秒): 攻撃・シールド・つかみのエッジを約 6F (0.1s) 覚え、
      硬直・着地隙明けに実行する (本家と同じ入力バッファ) */
  attackBuffer: number;
  shieldBuffer: number;
  grabBuffer: number;
  /** 着地隙 (秒)。着地時に攻撃中だった場合に設定され、行動を封じる */
  landingLag: number;
  /** すり抜け足場を降りる猶予 (秒)。この間はすり抜け足場に乗らない */
  dropThrough: number;
  /** 立っている足場の state.platforms での添字 (-1 = なし) */
  groundPlatform: number;
  respawn: number;
  flashing: number;
  lastHitBy: number | null;
  /** 直近の入力ジャンプ保持 */
  jumpBuffer: number;
  /** このフレームで押されたか (入力のエッジ検出用) */
  prevAttack: boolean;
  prevJump: boolean;
  prevShield: boolean;
  prevSpecial: boolean;
  prevGrab: boolean;
  prevTaunt: boolean;
  /** スマッシュのため中 */
  smashCharge: { kind: AttackKind; t: number } | null;
  koCount: number;
  dealt: number;
  taken: number;
};

export type HitEvent = {
  attacker: number;
  victim: number;
  damage: number;
  x: number;
  y: number;
  kb: number;
  heavy: boolean;
  /** パリィ成立 (ダメージ 0) */
  parry?: boolean;
};

export type KoEvent = { fighter: number; by: number | null; x: number; y: number };

export type ShieldBreakEvent = { fighter: number; x: number; y: number };

/** 受け身の発生 (種類と位置)。UI が受け身の演出 (フラッシュ等) を描く用 */
export type TechEvent = { fighter: number; kind: "inplace" | "roll" | "wall" | "ceiling"; x: number; y: number };

export type Projectile = {
  id: number;
  owner: number;
  kind: ProjectileKind;
  x: number; y: number;
  vx: number; vy: number;
  damage: number; baseKb: number; growthKb: number; lift: number;
  radius: number;
  life: number;
  gravity: number;
  /** ブーメランが戻り中 */
  returning?: boolean;
  /** 爆弾の信管 (秒) */
  fuse?: number;
  /** 自分にも当たる (ピカチュウのかみなり) */
  hitsOwner?: boolean;
  /** 電気属性 (ヒットラグ 1.5 倍) */
  electric?: boolean;
  /** 陳腐化の対象ワザ (必殺ワザの飛び道具など)。未指定なら陳腐化しない */
  staleKind?: AttackKind;
  reflectable: boolean;
};

export type MatchState = {
  stageId: string;
  /** ライブの足場一覧 (動く足場の現在位置を含む)。描画側は getStage() の
      静的な足場ではなくこちらを読むこと (動く足場の見た目と判定が一致する) */
  platforms: StagePlatform[];
  fighters: FighterState[];
  time: number;
  frame: number;
  over: boolean;
  winner: number | null;
  hitEvents: HitEvent[];
  koEvents: KoEvent[];
  shieldBreaks: ShieldBreakEvent[];
  /** 受け身の発生履歴 (UI が受け身演出を描く用)。drainEvents で消費する */
  techEvents: TechEvent[];
  projectiles: Projectile[];
  /** 画面の揺れ (0..1)。描画側が減衰させる */
  shake: number;
  /** 「3, 2, 1, GO!」のカウントダウン (秒)。0 になると試合開始 */
  countdown: number;
  /** "GO!" 表示の残り時間 */
  goTimer: number;
  /** 試合開始からの経過時間 (サドンデス判定用) */
  fightTime: number;
  /** 制限時間 (秒)。0 = なし */
  timeLimit: number;
  suddenDeath: boolean;
  /** ブラストゾーンの縮小率 (サドンデスで 0.72。サドンデス中は 1.0 から徐々に縮む) */
  blastScale: number;
  /** サドンデス開始からの経過時間 (スクリーンシュリンク・ボブ-omb用) */
  suddenDeathT: number;
  /** ボブ-omb (サドンデス 14 秒後に落下。null = なし。UI が描画する) */
  bobOmb: { x: number; y: number; vy: number } | null;
  /** ボブ-omb を既に落としたか (1 試合に 1 回だけ) */
  bobOmbSpawned: boolean;
  /** スローモーションの残り時間 (決着 KO 時) */
  slowmoT: number;
  /** KO ズームの中心と残り時間 */
  koZoom: { x: number; y: number; t: number } | null;
  /** 決着 KO から "GAME!" までの遅延 (秒) */
  finishing: number;
  projId: number;
};

const STEP = 1 / 120;
const GRAVITY = 2600;
/** 最大落下速度 (px/s)。マリオの本家落下速度 1.5 単位/F = 525px/s を基準にし、
    キャラ別 fallSpeed を掛ける (本家 §7 と同じ比率)。旧値 1250 は本家の 2.4 倍で、
    落下・急降下が石のように速かった。 */
const MAX_FALL = 525;
/** 急降下の速度 = 通常の最大落下速度の倍率 (本家と同じく 1.6 倍。カービィは 1.968 倍)。
    キャラごとの値は char.fastFallMult で持つ (既定 1.6)。 */
const FAST_FALL_MULT = 1.6;
const WALK_SPEED = 410;
const RUN_ACCEL = 2600;
const AIR_ACCEL = 1500;
const GROUND_FRICTION = 3000;
const AIR_FRICTION = 380;
const MAX_HORIZONTAL = 1000;
const RESPAWN_INVULN = 1.6;
/** シールドへのダメージ倍率 (本家: シールド体力 50 に対し被ダメージ ×1.19。
    こちらは体力 100 なので ×1.19 × 2 = 2.38)。シールドで受けた攻撃は % ダメージを受けない */
const SHIELD_DAMAGE_SCALE = 2.38;
/** シールドの減少速度。式は `X * 60 * STEP` / ティック = X*60 / 秒。
    本家は 0.15/F (9/秒・体力 50) = 18/秒 (体力 100) なので X = 0.3 */
const SHIELD_DRAIN = 0.3;
/** シールドの回復速度。本家は 0.08/F (4.8/秒・体力 50) = 9.6/秒 (体力 100) */
const SHIELD_REGEN = 0.16;

export const FIGHTER_W = 54;
export const FIGHTER_H = 78;

export function createFighter(id: number, name: string, spawn: Vec2, facing: 1 | -1, stocks = 3, charId: CharacterId = "mario"): FighterState {
  const char = getCharacter(charId);
  return {
    id, name,
    charId: char.id,
    x: spawn.x, y: spawn.y - char.h,
    vx: 0, vy: 0,
    w: char.w, h: char.h,
    facing,
    damage: 0,
    stocks,
    grounded: false,
    jumpsLeft: char.jumps,
    attack: null,
    attackCooldown: 0,
    hitstun: 0,
    hitlag: 0,
    hitShake: 0,
    invuln: 0,
    shield: 100,
    shieldBreak: 0,
    shielding: false,
    dodge: null,
    airDodgeUsed: false,
    dodgeStreak: 0,
    dodgeLastT: -999,
    techBuffer: 0,
    techLockout: 0,
    techFlash: 0,
    techKind: null,
    meteorSlam: false,
    tumble: false,
    tumbleT: 0,
    staleQueue: [],
    ledge: null,
    ledgeCooldown: 0,
    ledgeGrabs: 0,
    jumpSquat: 0,
    pendingAerial: null,
    shieldDrop: 0,
    parryWindow: 0,
    prevShielding: false,
    grabbedBy: null,
    grabTimer: 0,
    grabbing: null,
    grabCooldown: 0,
    grabStartup: 0,
    pummelCd: 0,
    upBUsed: false,
    wallJumpUsed: false,
    wallJumps: 0,
    punchCharge: 0,
    punchCharging: false,
    swallowed: null,
    swallowing: null,
    buried: 0,
    cargoCarry: false,
    tauntT: 0,
    fastFall: false,
    prevDown: false,
    prevLeft: false,
    prevRight: false,
    prevUp: false,
    runT: 0,
    dashing: false,
    attackBuffer: 0,
    shieldBuffer: 0,
    grabBuffer: 0,
    landingLag: 0,
    dropThrough: 0,
    groundPlatform: -1,
    respawn: 0,
    flashing: 0,
    lastHitBy: null,
    jumpBuffer: 0,
    prevAttack: false,
    prevJump: false,
    prevShield: false,
    prevSpecial: false,
    prevGrab: false,
    prevTaunt: false,
    smashCharge: null,
    koCount: 0,
    dealt: 0,
    taken: 0,
  };
}

export function createMatch(opts: {
  stageId: string;
  p1Name?: string;
  p2Name?: string;
  stocks?: number;
  p1Char?: CharacterId;
  p2Char?: CharacterId;
  timeLimit?: number;
}): MatchState {
  const stage = getStage(opts.stageId);
  const stocks = Math.max(1, Math.min(5, opts.stocks ?? 3));
  return {
    stageId: stage.id,
    platforms: stage.platforms.map((p) => ({ ...p })),
    fighters: [
      createFighter(1, opts.p1Name ?? "プレイヤー1", stage.spawns[0], 1, stocks, opts.p1Char ?? "mario"),
      createFighter(2, opts.p2Name ?? "プレイヤー2", stage.spawns[1], -1, stocks, opts.p2Char ?? "link"),
    ],
    time: 0,
    frame: 0,
    over: false,
    winner: null,
    hitEvents: [],
    koEvents: [],
    shieldBreaks: [],
    techEvents: [],
    projectiles: [],
    shake: 0,
    countdown: 3.2,
    goTimer: 0,
    fightTime: 0,
    timeLimit: Math.max(0, Math.min(600, opts.timeLimit ?? 0)),
    suddenDeath: false,
    blastScale: 1,
    suddenDeathT: 0,
    bobOmb: null,
    bobOmbSpawned: false,
    slowmoT: 0,
    koZoom: null,
    finishing: 0,
    projId: 1,
  };
}

function approach(value: number, target: number, delta: number): number {
  if (value < target) return Math.min(target, value + delta);
  if (value > target) return Math.max(target, value - delta);
  return target;
}

/** 矩形の重なり判定 (中心座標) */
function circleHitsBox(cx: number, cy: number, r: number, f: FighterState): boolean {
  const box = { left: f.x, right: f.x + f.w, top: f.y, bottom: f.y + f.h };
  const nx = Math.max(box.left, Math.min(cx, box.right));
  const ny = Math.max(box.top, Math.min(cy, box.bottom));
  const dx = cx - nx;
  const dy = cy - ny;
  return dx * dx + dy * dy <= r * r;
}

/** 攻撃の判定位置。hitDir があればそれを優先する (後ろ空中は後方、空中ニュートラルは
    全方位 = 中心、上空中は頭上、下空中は足元)。未指定のワザは従来通りワザ種別で決める。 */
export function hitboxCenter(f: FighterState, def: AttackDef): Vec2 {
  const dir = def.hitDir;
  if (def.kind === "usmash" || def.kind === "utilt") {
    // 地上上ワザ: 頭上中心だけだと、背の高い攻撃側の頭部より背の低い相手の頭が
    // 下にあり、横に隣接しても円が届かなかった (ドンキー utilt vs カービィ等)。
    // 前方の弧も覆うよう少し前に、短い相手にも当たるよう少し低めに置く。
    return { x: f.x + f.w / 2 + f.facing * def.reach * 0.1, y: f.y + f.h * 0.3 };
  }
  if (dir === "up" || def.kind === "uair") {
    // 頭上中心。y - 6 だと頭の真上だけで、背の低い相手 (カービィ) に隣接しても
    // 当たらなかったため、頭部〜上半身を覆う位置にした。
    return { x: f.x + f.w / 2, y: f.y + f.h * 0.15 };
  }
  if (dir === "down" || def.kind === "dsmash" || def.kind === "dtilt" || def.kind === "dair") {
    // 前方・足元。下強攻撃や下スマッシュは前方にも届く (旧仕様は体の真下だけで届かなかった)。
    return { x: f.x + f.w / 2 + f.facing * def.reach, y: f.y + f.h - 6 };
  }
  if (dir === "back") {
    return { x: f.x + f.w / 2 - f.facing * def.reach, y: f.y + f.h * 0.42 };
  }
  if (dir === "center") {
    return { x: f.x + f.w / 2, y: f.y + f.h * 0.5 };
  }
  return { x: f.x + f.w / 2 + f.facing * def.reach, y: f.y + f.h * 0.42 };
}

/** キャラのワザ上書きを反映した攻撃定義。
    上書きで秒数が変わった場合はフレーム数も秒数から再計算する。 */
export function getMoveDef(charId: CharacterId, kind: AttackKind): AttackDef {
  const base = ATTACKS[kind];
  const over = CHARACTERS[charId]?.moves?.[kind];
  if (!over) return base;
  const merged: AttackDef = { ...base, ...over };
  if (over.startup != null && over.startupF == null) merged.startupF = Math.round(over.startup * 60);
  if (over.active != null && over.activeF == null) merged.activeF = Math.round(over.active * 60);
  if (over.recovery != null && over.recoveryF == null) merged.recoveryF = Math.round(over.recovery * 60);
  return merged;
}

function specialDefOf(f: FighterState, kind: "neutralB" | "sideB" | "upB" | "downB") {
  const s = getCharacter(f.charId).specials;
  return kind === "neutralB" ? s.neutral : kind === "sideB" ? s.side : kind === "upB" ? s.up : s.down;
}

function behaviorOf(f: FighterState, kind: AttackKind): SpecialBehavior | null {
  if (kind === "neutralB" || kind === "sideB" || kind === "upB" || kind === "downB") {
    return specialDefOf(f, kind).behavior;
  }
  return null;
}

/** ファイターの攻撃定義 (必殺ワザはキャラの SpecialDef から組み立てる)。 */
export function attackDefOf(f: FighterState, kind: AttackKind): AttackDef {
  if (kind === "neutralB" || kind === "sideB" || kind === "upB" || kind === "downB") {
    const spec = specialDefOf(f, kind);
    const d: AttackDef = {
      kind, startup: spec.startup, active: spec.active, recovery: spec.recovery,
      startupF: Math.round(spec.startup * 60),
      activeF: Math.round(spec.active * 60),
      recoveryF: Math.round(spec.recovery * 60),
      landingLagF: spec.landingLagF ?? 0,
      damage: spec.damage, baseKb: spec.baseKb, growthKb: spec.growthKb, lift: spec.lift,
      // 上必殺ワザは縦吹っ飛び 2.2 倍 (上ブラストを引き上げても高%で上から撃墜するため)
      vyMult: kind === "upB" ? 2.2 : 1,
      reach: spec.reach, radius: spec.radius, cooldown: 0.03,
      // 上必殺ワザ中は横への操縦を残す (復帰でステージへ戻れるように)。他は 0.3。
      moveScale: kind === "upB" ? 0.6 : 0.3,
    };
    if (spec.behavior === "chargePunch") {
      const c = f.attack?.charge ?? 0;
      d.damage = 10 + 16 * c;
    }
    return d;
  }
  return getMoveDef(f.charId, kind);
}

/** UI 用のフレームデータ (60fps換算)。キャラ上書き・必殺ワザ込みの確定値。 */
export function getMoveFrameData(charId: CharacterId, kind: AttackKind): {
  kind: AttackKind; startupF: number; activeF: number; recoveryF: number; landingLagF: number;
  totalF: number; damage: number; baseKb: number; growthKb: number;
  autocancel?: [number, number][];
} {
  // attackDefOf は FighterState を取るが、フレームデータの計算に必要なのは
  // charId と (ためパンチの) charge だけなので最小限のオブジェクトで十分。
  const d = attackDefOf({ charId, attack: null } as FighterState, kind);
  return {
    kind,
    startupF: d.startupF, activeF: d.activeF, recoveryF: d.recoveryF,
    landingLagF: d.landingLagF,
    totalF: d.startupF + d.activeF + d.recoveryF,
    damage: d.damage, baseKb: d.baseKb, growthKb: d.growthKb,
    autocancel: d.autocancel,
  };
}

/** ヒットラグ (本家式: ⌊⌊(d×0.65＋6)⌋ × e × s × p⌋ フレーム)。
    d = 技のダメージ、e = 電気属性 1.5 倍、s = シールド時 0.67 倍、p = パリィ時 0.3 倍。
    攻撃側と被弾側で同じフレーム数だけ凍結する。 */
function hitlagSeconds(damage: number, electric: boolean, onShield: boolean, parry: boolean): number {
  const base = Math.floor(damage * 0.65 + 6);
  const frames = Math.floor(base * (electric ? 1.5 : 1) * (onShield ? 0.67 : 1) * (parry ? 0.3 : 1));
  return Math.min(0.35, frames / 60);
}

/** ヒットストゥン (本家式: 0.4 × KB − 1 フレーム。ひるみだけ最低 4F)。
    こちらの KB は本家の約 5.4 倍のスケール (px 換算) なので割って換算する。
    長すぎる硬直はゲームにならないため 60F (1秒) で頭打ち。 */
function hitstunSeconds(kb: number): number {
  const frames = 0.4 * (kb / 5.4) - 1;
  return Math.max(4 / 60, Math.min(1.0, frames / 60));
}

/** 技の陳腐化 (本家 §8)。直近 9 回のヒットしたワザをキューに入れ、同じワザの
    繰り返しでダメージとノックバックを下げる。SmashWiki の Ultimate の陳腐化倍率:
    キュー内の出現回数 n 回につきダメージ ×(1 − 0.09n)、下限 0.55。
    0 回 (キューに無い) → 1.00、1 回 → 0.91、2 回 → 0.82、3 回 → 0.73、
    4 回 → 0.64、5 回以上 → 0.55。KB は陳腐化後のダメージで計算する
    ため自動的に下がり、さらに KB 自体にも同じ倍率を掛ける。
    (1.05 倍の「新鮮さボーナス」はスマブラ for の仕様で、Ultimate には無い。
    初回ヒットを 1.00 倍にしないと全ワザの撃墜%が 5% ほど下がってしまう。) */
const STALE_QUEUE_MAX = 9;
function staleDamageMult(f: FighterState, kind: AttackKind): number {
  const n = f.staleQueue.filter((k) => k === kind).length;
  if (n === 0) return 1;
  return Math.max(0.55, 1 - 0.09 * n);
}
function pushStale(f: FighterState, kind: AttackKind) {
  f.staleQueue.unshift(kind);
  if (f.staleQueue.length > STALE_QUEUE_MAX) f.staleQueue.length = STALE_QUEUE_MAX;
}

/** 回避の陳腐化 (本家 §5)。2 秒以内に回避を繰り返すと総フレームが増え、
    無敵窓が前後 2F ずつ短くなる。総フレームはキャラ別データ (dodgeStale)。
    呼び出し時に連打回数を更新する。 */
function dodgeFramesFor(f: FighterState, state: MatchState, kind: "spot" | "roll" | "air", back: boolean): { total: number; invStart: number; invEnd: number } {
  const char = getCharacter(f.charId);
  const base = kind === "spot" ? char.dodges.spot : kind === "roll" ? (back ? char.dodges.rollBack : char.dodges.rollFwd) : char.dodges.air;
  const staleTotal = kind === "spot" ? char.dodgeStale.spot : kind === "roll" ? (back ? char.dodgeStale.rollBack : char.dodgeStale.rollFwd) : char.dodgeStale.air;
  const stale = f.dodgeStreak > 0 && state.fightTime - f.dodgeLastT < 2;
  f.dodgeLastT = state.fightTime;
  if (stale) {
    f.dodgeStreak += 1;
    const invStart = base[1] + 2;
    return { total: staleTotal, invStart, invEnd: Math.max(invStart, base[2] - 2) };
  }
  f.dodgeStreak = 1;
  return { total: base[0], invStart: base[1], invEnd: base[2] };
}

/** つかみ保持時間 (本家 §5): 相手の蓄積%が上がるほど短くなる。0% で 1.4 秒、
    100% で 0.8 秒、175% 以上で下限 0.35 秒。 */
function grabHoldTime(victimDamage: number): number {
  return Math.max(0.35, 1.4 - victimDamage * 0.006);
}

/** つかみ判定 (地上の相手に 112px 以内)。成功時はつかみ状態にする。 */
function tryGrabConnect(f: FighterState, state: MatchState): boolean {
  const victim = state.fighters.find(
    (o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0 && !o.ledge && o.grabbedBy == null && o.swallowed == null && o.grounded,
  );
  if (!victim) return false;
  const dx = victim.x + victim.w / 2 - (f.x + f.w / 2);
  const dy = victim.y - f.y;
  const inFront = Math.sign(dx) === f.facing || Math.abs(dx) < 40;
  if (Math.abs(dx) < 112 && Math.abs(dy) < 60 && inFront) {
    f.grabbing = victim.id;
    victim.grabbedBy = f.id;
    victim.grabTimer = grabHoldTime(victim.damage);
    victim.attack = null;
    victim.smashCharge = null;
    victim.grabStartup = 0;
    victim.tumble = false;
    victim.tumbleT = 0;
    victim.vx = 0;
    victim.vy = 0;
    return true;
  }
  return false;
}

/** 地上受け身 (本家 §5)。11F 以内にシールドを押していた & 40F ロックアウト中でない
    & メテオの叩きつけでない & 空中回避着地でない & 吹っ飛ばされている、の全てを
    満たすときのみ成立。方向を押していれば前転・後転受け身、それ以外はその場受け身。 */
function tryGroundTech(f: FighterState, state: MatchState, input: FighterInput): boolean {
  const airDodgeLanding = f.dodge != null && f.dodge.kind === "air";
  if (f.techBuffer <= 0 || f.techLockout > 0 || f.meteorSlam || airDodgeLanding) return false;
  if (!(f.hitstun > 0 || f.tumble)) return false;
  const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
  f.techBuffer = 0;
  f.techLockout = 40 / 60;
  f.techFlash = 0.4;
  f.hitstun = 0;
  f.tumble = false;
  f.tumbleT = 0;
  f.meteorSlam = false;
  f.attack = null;
  f.dodge = null;
  if (dir !== 0) {
    const back = dir !== f.facing;
    const fr = dodgeFramesFor(f, state, "roll", back);
    f.dodge = { kind: "roll", dir: dir > 0 ? 1 : -1, t: 0, dur: fr.total / 60, back, inv: [fr.invStart, fr.invEnd] };
    f.vx = dir * 640;
    f.techKind = "roll";
  } else {
    f.invuln = Math.max(f.invuln, 0.35);
    f.techKind = "inplace";
  }
  state.techEvents.push({ fighter: f.id, kind: f.techKind, x: f.x + f.w / 2, y: f.y + f.h });
  return true;
}

/** オートキャンセル判定: 技の経過フレームが AC 窓の中なら true。 */
function isAutocancel(def: AttackDef, frame: number): boolean {
  if (!def.autocancel) return false;
  return def.autocancel.some(([a, b]) => frame >= a && frame <= b);
}

/** 入力の方向から空中攻撃の種類を決める (本家と同じ)。
    下 = 空下、上 = 空上、進行方向と逆 = 空後、進行方向 = 空前、無方向 = 空N。 */
function aerialKindFromInput(f: FighterState, input: FighterInput): AttackKind {
  if (input.down) return "dair";
  if (input.up) return "uair";
  if (input.left || input.right) {
    return (input.left && f.facing === 1) || (input.right && f.facing === -1) ? "bair" : "fair";
  }
  return "nair";
}

function triggerShieldBreak(state: MatchState, victim: FighterState) {
  victim.shield = 0;
  victim.shieldBreak = 2.4;
  victim.attack = null;
  victim.smashCharge = null;
  victim.punchCharging = false;
  victim.vx = 0;
  state.shieldBreaks.push({ fighter: victim.id, x: victim.x + victim.w / 2, y: victim.y });
  state.shake = Math.min(1, state.shake + 0.5);
}

type HitOpts = {
  damage: number; baseKb: number; growthKb: number; lift: number;
  dir: 1 | -1; x: number; y: number; heavy: boolean;
  diX?: number; diUp?: boolean; diDown?: boolean;
  /** 上方向への吹っ飛び倍率 (既定 1)。上スマッシュ・上空中・上必殺ワザで縦の撃墜力を補う */
  vyMult?: number;
  /** 地面に埋める (DK ヘッドバット) */
  bury?: boolean;
  /** 多段ヒット: 相手の攻撃を中断しない */
  noInterrupt?: boolean;
  /** メテオ: 相手を真下へ吹っ飛ばす (下空中攻撃など) */
  spike?: boolean;
  /** 電気属性 (ヒットラグ 1.5 倍) */
  electric?: boolean;
  /** 運び (上必殺ワザの多段ヒット): 相手を固定ふっとびで上に運ぶ (本家 B-1)。
      蓄積%によらずほぼ同じ上昇で、攻撃者にくっついて上がる。 */
  carry?: boolean;
  /** 技の陳腐化の対象ワザ (指定するとダメージ・KB が陳腐化倍率で下がり、
      キューに記録される)。投げ・パンメル・多段の小ダメージは指定しない */
  staleKind?: AttackKind;
};

/** ダメージ・吹っ飛び・ヒットラグ・シールド判定をまとめて適用する。 */
function applyHit(state: MatchState, attacker: FighterState, victim: FighterState, o: HitOpts) {
  if (victim.respawn > 0 || victim.invuln > 0 || victim.stocks <= 0 || victim.ledge) return;
  const victimShielding = victim.shielding && victim.shield > 0;
  if (victimShielding) {
    // シールドで受けた攻撃は % ダメージを受けない (本家と同じ)。
    // シールド体力だけが減る (被ダメージ × 2.38)。
    const d = o.damage;
    victim.shield = Math.max(0, victim.shield - d * SHIELD_DAMAGE_SCALE);
    victim.vx = o.dir * 120;
    victim.vy = 0;
    // シールドストゥン (本家式: ⌊0.8 × d ＋ 2⌋F、上限 60F)。
    victim.hitstun = Math.min(60, Math.floor(0.8 * d + 2)) / 60;
    victim.fastFall = false;
    victim.flashing = 0.08;
    // 攻撃側にもヒットラグ (シールドに当てた感触。シールド時 0.67 倍)
    attacker.hitlag = Math.max(attacker.hitlag, hitlagSeconds(d, !!o.electric, true, false));
    // シールドに当てた側も小さく揺れる (本家 B-2 の非対称性)。
    attacker.hitShake = Math.max(attacker.hitShake, 0.35);
    state.hitEvents.push({
      attacker: attacker.id, victim: victim.id, damage: 0, x: o.x, y: o.y, kb: 0, heavy: false,
    });
    if (victim.shield <= 0) triggerShieldBreak(state, victim);
    return;
  }
  if (victim.parryWindow > 0) {
    // パリィ成立: シールドダメージ・押し出しなし、攻撃側のヒットラグは 0.3 倍、
    // シールド解除の 11F も無くなるため即反撃できる (本家と同じ)。
    const d = o.damage;
    attacker.hitlag = Math.max(attacker.hitlag, hitlagSeconds(d, !!o.electric, false, true));
    attacker.hitShake = Math.max(attacker.hitShake, 0.35);
    victim.shieldDrop = 0;
    victim.parryWindow = 0;
    state.hitEvents.push({
      attacker: attacker.id, victim: victim.id, damage: 0, x: o.x, y: o.y, kb: 0, heavy: false, parry: true,
    });
    return;
  }
  if (o.bury && victim.grounded) {
    victim.damage = Math.min(999, victim.damage + o.damage);
    attacker.dealt += o.damage;
    victim.taken += o.damage;
    // 埋まり時間は相手の蓄積%で変わる (本家と同じ傾向): 0% で約 0.5 秒、150% で約 2 秒。
    victim.buried = 0.5 + Math.min(1.5, victim.damage * 0.01);
    victim.vx = 0;
    victim.vy = 0;
    victim.hitstun = 0.15;
    victim.flashing = 0.1;
    victim.smashCharge = null;
    victim.punchCharging = false;
    state.hitEvents.push({
      attacker: attacker.id, victim: victim.id, damage: Math.round(o.damage), x: o.x, y: o.y, kb: 0, heavy: true,
    });
    return;
  }
  const char = getCharacter(victim.charId);
  const weightScale = Math.sqrt(100 / Math.max(50, char.weight));
  // 技の陳腐化 (本家 §8): 同じワザの繰り返しでダメージ・KB が下がる。
  // キューはヒット直前の状態で計算し、このヒットを記録する。
  const staleMult = o.staleKind ? staleDamageMult(attacker, o.staleKind) : 1;
  if (o.staleKind) pushStale(attacker, o.staleKind);
  // 埋まっている相手への攻撃は 1.2 倍 (本家と同じ)。
  const buriedMult = victim.buried > 0 ? 1.2 : 1;
  const dmg = o.damage * staleMult * buriedMult;
  victim.damage = Math.min(999, victim.damage + dmg);
  attacker.dealt += dmg;
  victim.taken += dmg;
  // 怒り (本家と同じ): 蓄積 50% から発生し、150% で最大 1.1 倍。ノックバックにのみ乗算。
  const rage = 1 + Math.min(0.1, Math.max(0, (attacker.damage - 50) / 100) * 0.1);
  const kb = (o.baseKb + victim.damage * o.growthKb) * weightScale * rage * staleMult;
  const diX = o.diX ?? 0;
  if (o.spike) {
    if (victim.grounded) {
      // メテオの地上バウンド (本家 §2): 地上の相手は真下へは吹っ飛ばず、
      // その場で上へ跳ね返る。メテオ叩きつけにはならない。
      victim.vx = o.dir * kb * 0.15 + diX * 80;
      victim.vy = -Math.max(120, kb * 0.45);
      victim.meteorSlam = false;
    } else {
      // メテオ: 横への吹っ飛びは小さく、真下へ強く叩き落とす (本家の下空中攻撃と同じ)。
      // 地面への叩きつけは受け身できない (本家 §5)。
      victim.vx = o.dir * kb * 0.25 + diX * 80;
      victim.vy = Math.max(380, kb * 0.9);
      victim.meteorSlam = true;
    }
  } else {
    // 吹っ飛び速度は本家並みに大きく取る。旧係数 (横 0.62・縦 0.4) では
    // 中央からのスマッシュが 200% でも撃墜せず、着地して止まってしまった。
    // 横 0.7 は MAX_HORIZONTAL を 1000 に上げた後の再調整 (0.9 では横スマッシュが
    // 中央から 112% で撃墜してしまう)。縦は vyMult で別途調整する。
    victim.vx = o.dir * kb * 0.7 + diX * 150;
    victim.vy = -Math.max(60, kb * 0.6 * (o.vyMult ?? 1)) - o.lift * 0.5 + (o.diUp ? 120 : 0) - (o.diDown ? 80 : 0);
  }
  if (!o.spike) victim.meteorSlam = false;
  if (o.carry) {
    // 運び (本家 B-1: マリオのスーパージャンプパンチ)。多段ヒットの小ダメージは
    // ふっとびを完全固定にし、相手の蓄積%によらず同じように上に運ぶ。
    // 弱い%依存だけ残す (高%ほどほんの少しだけ速く上がる) が、相手が攻撃者より
    // 速く上がることはない (0.95〜1.00 倍) ため判定からすっぽ抜けない。
    // 横は攻撃者の中心へ吸着させ、縦は攻撃者の上昇速度に合わせる。
    const pct = 0.95 + Math.min(0.05, victim.damage * 0.00025);
    const acx = attacker.x + attacker.w / 2;
    const vcx = victim.x + victim.w / 2;
    victim.vx = Math.max(-140, Math.min(140, (acx - vcx) * 4));
    victim.vy = attacker.vy * pct;
  }
  // タンブル (本家 §1): 発射速度が 380px/s を超えるとタンブル状態になる。
  // 閾値は UI のタンブル描画 (空中 + ヒットストゥン + 速度 > 380) と同じ値。
  const launchSpeed = Math.hypot(victim.vx, victim.vy);
  if (o.carry) { victim.tumble = false; victim.tumbleT = 0; }
  else if (launchSpeed > 380) { victim.tumble = true; victim.tumbleT = 0; }
  else { victim.tumble = false; victim.tumbleT = 0; }
  victim.grounded = false;
  victim.groundPlatform = -1;
  victim.fastFall = false;
  // ヒットストゥン (本家式: 0.4 × KB − 1F)。被弾で崖つかみ回数もリセット (本家と同じ)。
  victim.hitstun = hitstunSeconds(kb);
  victim.ledgeGrabs = 0;
  victim.pendingAerial = null;
  victim.jumpSquat = 0;
  victim.grabStartup = 0;
  if (!o.noInterrupt) {
    victim.attack = null;
    victim.smashCharge = null;
    victim.punchCharging = false;
  }
  victim.jumpsLeft = Math.max(victim.jumpsLeft, 1);
  victim.lastHitBy = attacker.id;
  victim.flashing = 0.1;
  // ヒットラグ (本家式)。攻撃側と被弾側で同じフレーム数だけ凍結する。
  // 電気属性は 1.5 倍 (hitlagSeconds 内で計算済み。本家 B-2)。
  const hitlag = hitlagSeconds(dmg, !!o.electric, false, false);
  victim.hitlag = Math.max(victim.hitlag, hitlag);
  attacker.hitlag = Math.max(attacker.hitlag, hitlag);
  // ヒットストップの揺れ (本家 B-2): 受ける側を大きく・与える側を小さく。
  // 受ける側はダメージで揺れが大きくなる (~1.0 前後)、与える側は ~0.35。
  if (hitlag > 0) {
    victim.hitShake = Math.max(victim.hitShake, Math.min(1.5, 0.75 + dmg * 0.02));
    attacker.hitShake = Math.max(attacker.hitShake, 0.35);
  }
  state.hitEvents.push({
    attacker: attacker.id, victim: victim.id, damage: Math.round(dmg), x: o.x, y: o.y,
    kb: Math.round(kb), heavy: o.heavy,
  });
  state.shake = Math.min(1, state.shake + Math.min(0.9, kb / 700));
}

/** 飛び道具の数制限 (本家 §7)。マリオのファイアボールは画面に最大 2 つまで。
    他の飛び道具は本家に数の指定がないため制限しない。 */
const PROJECTILE_CAPS: Partial<Record<ProjectileKind, number>> = { fireball: 2 };
function spawnProjectile(
  state: MatchState,
  owner: FighterState,
  kind: ProjectileKind,
  spec: { damage: number; baseKb: number; growthKb: number; lift: number; vx: number; vy?: number; radius: number; life?: number; gravity?: number; fuse?: number; hitsOwner?: boolean; electric?: boolean; staleKind?: AttackKind },
) {
  const cap = PROJECTILE_CAPS[kind];
  if (cap != null) {
    const n = state.projectiles.filter((p) => p.owner === owner.id && p.kind === kind).length;
    if (n >= cap) return;
  }
  const cx = owner.x + owner.w / 2;
  const cy = owner.y + owner.h * 0.42;
  state.projectiles.push({
    id: state.projId++, owner: owner.id, kind,
    x: cx, y: cy, vx: spec.vx, vy: spec.vy ?? 0,
    damage: spec.damage, baseKb: spec.baseKb, growthKb: spec.growthKb, lift: spec.lift,
    radius: spec.radius, life: spec.life ?? 2.2, gravity: spec.gravity ?? 0,
    fuse: spec.fuse, hitsOwner: spec.hitsOwner, electric: spec.electric ?? false, reflectable: true,
    staleKind: spec.staleKind,
  });
}

function explodeBomb(state: MatchState, p: Projectile) {
  const owner = state.fighters.find((o) => o.id === p.owner);
  if (!owner) return;
  for (const f of state.fighters) {
    if (f.id === p.owner || f.respawn > 0 || f.invuln > 0 || f.stocks <= 0 || f.ledge) continue;
    const dx = f.x + f.w / 2 - p.x;
    // 爆風の判定は円 vs 判定ボックス。中心間距離だと爆風半径 110px に体の半幅が
    // 届かず、届くはずの端が当たらなかった。
    if (circleHitsBox(p.x, p.y, 110, f)) {
      applyHit(state, owner, f, {
        damage: p.damage, baseKb: p.baseKb, growthKb: p.growthKb, lift: p.lift,
        dir: dx >= 0 ? 1 : -1, x: p.x, y: p.y, heavy: true, staleKind: p.staleKind,
      });
    }
  }
  state.shake = Math.min(1, state.shake + 0.4);
}

/** ボブ-omb の爆発 (サドンデス)。通常のヒットパイプライン (applyHit) で
    半径内の両ファイターに大ダメージ・大ノックバックを与える。攻撃者は
    中立 (id 0) のため KO の功績は誰にも付かない。 */
const bobOmbAttacker = { id: 0, damage: 0, dealt: 0, hitlag: 0 } as FighterState;
function explodeBobOmb(state: MatchState, b: { x: number; y: number }) {
  for (const f of state.fighters) {
    if (f.respawn > 0 || f.invuln > 0 || f.stocks <= 0 || f.ledge) continue;
    const dx = f.x + f.w / 2 - b.x;
    const dy = f.y + f.h / 2 - b.y;
    if (Math.abs(dx) < 220 && Math.abs(dy) < 180) {
      applyHit(state, bobOmbAttacker, f, {
        damage: 25, baseKb: 520, growthKb: 4.0, lift: 320,
        dir: dx >= 0 ? 1 : -1, x: b.x, y: b.y, heavy: true,
      });
    }
  }
  state.shake = 1;
}

/** ストーン着地の衝撃波 (カービィのストーン / クッパボム / ウィザードフット)。
    着地した瞬間に近くの相手へダメージ。攻撃処理側のチェックと着地処理側の
    両方から呼ぶ (着地ティックは攻撃が消えるため、片方だけでは発火しない)。 */
function fireStoneShockwave(state: MatchState, f: FighterState, def: AttackDef, kind: AttackKind) {
  for (const o of state.fighters) {
    if (o === f || o.respawn > 0 || o.invuln > 0 || o.stocks <= 0 || o.ledge) continue;
    const dx = o.x + o.w / 2 - (f.x + f.w / 2);
    if (Math.abs(dx) < 130 && Math.abs(o.y - f.y) < 80) {
      applyHit(state, f, o, {
        damage: def.damage, baseKb: def.baseKb, growthKb: def.growthKb, lift: def.lift,
        dir: dx >= 0 ? 1 : -1, x: f.x + f.w / 2, y: f.y, heavy: true, vyMult: def.vyMult,
        staleKind: kind,
      });
    }
  }
  state.shake = Math.min(1, state.shake + 0.4);
}

function updateProjectiles(state: MatchState) {
  const stage = getStage(state.stageId);
  const b = stage.blast;
  for (const p of state.projectiles) {
    p.life -= STEP;
    if (p.fuse != null) p.fuse -= STEP;
    if (p.kind === "boomerang" && !p.returning && p.life < 1.6) p.returning = true;
    if (p.kind === "boomerang" && p.returning) {
      const owner = state.fighters.find((f) => f.id === p.owner);
      if (owner) {
        const dx = owner.x + owner.w / 2 - p.x;
        const dy = owner.y + owner.h / 2 - p.y;
        const d = Math.hypot(dx, dy) || 1;
        p.vx = (dx / d) * 640;
        p.vy = (dy / d) * 640;
        if (d < 44) p.life = 0;
      }
    }
    p.vy += p.gravity * STEP;
    p.x += p.vx * STEP;
    p.y += p.vy * STEP;
    if (p.kind === "bomb" && p.fuse != null && p.fuse <= 0) {
      explodeBomb(state, p);
      p.life = 0;
      continue;
    }
    if (p.life <= 0) continue;
    // ケープ / リフレクターで跳ね返す
    for (const f of state.fighters) {
      if (f.id === p.owner || f.respawn > 0 || !f.attack || !p.reflectable) continue;
      const beh = f.attack.behavior;
      if (beh !== "cape" && beh !== "reflector") continue;
      const def = attackDefOf(f, f.attack.kind);
      const inActive = f.attack.t >= def.startup && f.attack.t <= def.startup + def.active;
      if (!inActive) continue;
      const cx = f.x + f.w / 2;
      const cy = f.y + f.h * 0.42;
      const dx = p.x - cx;
      const dy = p.y - cy;
      // マリオのケープは前方のみ (本家と同じ)。フォックスのリフレクターは全方位。
      if (beh === "cape" && Math.sign(dx) !== f.facing) continue;
      if (dx * dx + dy * dy < 90 * 90) {
        p.owner = f.id;
        p.vx = -p.vx * 1.3;
        if (Math.abs(p.vx) < 200) p.vx = (p.x >= cx ? 1 : -1) * 400;
        p.vy = -p.vy * 0.5;
        p.damage *= 1.5;
        p.life = Math.min(p.life, 2.5);
        p.returning = false;
      }
    }
    // ファイターに当たる
    for (const f of state.fighters) {
      if (f.id === p.owner && !p.hitsOwner) continue;
      if (f.respawn > 0 || f.invuln > 0 || f.stocks <= 0 || f.ledge) continue;
      if (p.kind === "bomb") {
        // 爆弾は接触したときにだけ爆発する。以前は距離チェックなしで即 explodeBomb
        // していたため、リンクの下Bもクルールの砲弾も投げた瞬間にその場で爆発していた。
        if (circleHitsBox(p.x, p.y, p.radius, f)) {
          explodeBomb(state, p);
          p.life = 0;
          break;
        }
        continue;
      }
      // 飛び道具の判定は円 vs 判定ボックス。中心間距離だと横方向に 12px ほど
      // 早く当たる (体の半幅 27px の代わりに身長の半分 39px を使っていた)。
      if (circleHitsBox(p.x, p.y, p.radius, f)) {
        const owner = state.fighters.find((o) => o.id === p.owner) ?? f;
        applyHit(state, owner, f, {
          damage: p.damage, baseKb: p.baseKb, growthKb: p.growthKb, lift: p.lift,
          dir: p.vx >= 0 ? 1 : -1, x: p.x, y: p.y, heavy: p.damage >= 12, electric: !!p.electric,
          staleKind: p.staleKind,
        });
        p.life = 0;
        break;
      }
    }
    if (p.life <= 0) continue;
    // 壁に当たる (サンダーボルトはすり抜ける)
    if (p.kind !== "thunderBolt") {
      for (const pl of state.platforms) {
        if (pl.oneWay) continue;
        if (p.x > pl.x && p.x < pl.x + pl.w && p.y > pl.y && p.y < pl.y + pl.h) {
          if (p.kind === "bomb") explodeBomb(state, p);
          p.life = 0;
          break;
        }
      }
    }
    if (p.life <= 0) continue;
    if (p.x < b.left - 100 || p.x > b.right + 100 || p.y < b.top - 100 || p.y > b.bottom + 100) p.life = 0;
  }
  state.projectiles = state.projectiles.filter((p) => p.life > 0);
}

function mainPlatform(state: MatchState): StagePlatform {
  let best = state.platforms[0];
  for (const p of state.platforms) {
    if (!p.oneWay && p.w > best.w) best = p;
  }
  return best;
}

/** 動く足場の現在位置を計算する (fightTime の純粋関数なので決定的)。 */
function platformPosAt(base: StagePlatform, t: number): { x: number; y: number } {
  if (!base.move) return { x: base.x, y: base.y };
  const phase = ((t + (base.move.phase ?? 0)) / base.move.period) * Math.PI * 2;
  const off = Math.sin(phase) * base.move.amp;
  return base.move.axis === "x" ? { x: base.x + off, y: base.y } : { x: base.x, y: base.y + off };
}

/** 動く足場を進め、乗っているファイターを一緒に運ぶ。
    描画側は state.platforms を読むため、見た目と判定は一致する。 */
function updateMovingPlatforms(state: MatchState) {
  const base = getStage(state.stageId).platforms;
  for (let i = 0; i < state.platforms.length; i++) {
    const p = state.platforms[i];
    if (!p.move) continue;
    const pos = platformPosAt(base[i], state.fightTime);
    const dx = pos.x - p.x;
    const dy = pos.y - p.y;
    if (dx === 0 && dy === 0) continue;
    p.x = pos.x;
    p.y = pos.y;
    for (const f of state.fighters) {
      if (f.grounded && f.groundPlatform === i) {
        f.x += dx;
        f.y += dy;
      }
    }
  }
}

/** がけからステージ上へ上がる (無敵付き)。 */
function climbFromLedge(f: FighterState, state: MatchState) {
  const main = mainPlatform(state);
  const side = f.ledge?.side ?? 1;
  const inward = side === -1 ? 1 : -1;
  const edgeX = side === -1 ? main.x : main.x + main.w;
  f.x = edgeX + inward * 12 - f.w / 2;
  f.y = main.y - f.h;
  f.grounded = true;
  f.groundPlatform = state.platforms.indexOf(main);
  f.ledge = null;
  f.ledgeCooldown = 0.6;
  f.ledgeGrabs = 0;
  f.invuln = Math.max(f.invuln, 0.4);
  f.vx = 0;
  f.vy = 0;
  f.jumpsLeft = getCharacter(f.charId).jumps;
  f.upBUsed = false;
  f.wallJumpUsed = false;
  f.wallJumps = 0;
  f.airDodgeUsed = false;
  f.tumble = false;
  f.tumbleT = 0;
  f.grabStartup = 0;
}

/** 後ろ投げの吹っ飛び倍率 (キャラ別。本家 A-4: マリオの後ろ投げは撃墜技。
    他キャラは既定 1.0 で従来の固定吹っ飛びのまま)。 */
const THROW_BACK_KB: Partial<Record<CharacterId, number>> = {
  mario: 1.3,
};

function releaseThrow(grabber: FighterState, victim: FighterState, vx: number, vy: number, dmg: number, stun: number) {
  victim.grabbedBy = null;
  grabber.grabbing = null;
  grabber.grabCooldown = 0.3;
  victim.damage = Math.min(999, victim.damage + dmg);
  grabber.dealt += dmg;
  victim.taken += dmg;
  victim.vx = vx;
  victim.vy = vy;
  victim.grounded = false;
  victim.hitstun = stun;
  victim.lastHitBy = grabber.id;
  victim.flashing = 0.1;
}

function syncEdges(f: FighterState, input: FighterInput) {
  f.prevAttack = !!input.attack;
  f.prevJump = !!input.jump;
  f.prevShield = !!input.shield;
  f.prevSpecial = !!input.special;
  f.prevGrab = !!input.grab;
  f.prevTaunt = !!input.taunt;
  f.prevDown = !!input.down;
  f.prevLeft = !!input.left;
  f.prevRight = !!input.right;
  f.prevUp = !!input.up;
}

/** 受け身が成立するまでの時間 (秒)。ファイターが 11F 以内に地面・壁・天井に
    当たる場合、その時間を返す。当たらない場合は Infinity。
    シールドを押したとき、受け身が成立しそうなら空中回避より受け身を優先する
    (本家と同じく、着地直前のシールドは受け身になる。空中回避のヒットストゥン
    キャンセルが 13F から出せるため、優先順位を付けないとタンブル中の受け身が
    ほぼ不可能になってしまう)。 */
function timeToSurface(f: FighterState, state: MatchState): number {
  let best = Infinity;
  const g = GRAVITY * getCharacter(f.charId).gravity;
  for (const p of state.platforms) {
    if (p.oneWay) continue;
    const overlapX = f.x + f.w > p.x && f.x < p.x + p.w;
    const overlapY = f.y + f.h > p.y && f.y < p.y + p.h;
    if (overlapX && overlapY) return 0; // すでに壁・天井に接している
    // 地面 (上から乗る): 横が重なっていて、下へ向かっている (上昇中は戻ってくる時間も含む)
    if (overlapX && f.y + f.h <= p.y) {
      const dist = p.y - (f.y + f.h);
      const disc = f.vy * f.vy + 2 * g * dist;
      const t = (-f.vy + Math.sqrt(Math.max(0, disc))) / g;
      if (t >= 0) best = Math.min(best, t);
    }
    // 壁 (横から当たる): 縦が重なっていて、壁へ向かっている
    if (overlapY) {
      if (f.vx > 0 && f.x + f.w <= p.x) {
        const t = (p.x - (f.x + f.w)) / f.vx;
        if (t >= 0) best = Math.min(best, t);
      } else if (f.vx < 0 && f.x >= p.x + p.w) {
        const t = ((p.x + p.w) - f.x) / -f.vx;
        if (t >= 0) best = Math.min(best, t);
      }
    }
    // 天井 (下から当たる): 横が重なっていて、上へ向かっている。
    // 重力で止まる前に届かない場合は当たらない。
    if (overlapX && f.y >= p.y + p.h && f.vy < 0) {
      const dist = f.y - (p.y + p.h);
      const rise = (f.vy * f.vy) / (2 * g);
      if (dist <= rise) {
        const t = (-f.vy - Math.sqrt(Math.max(0, f.vy * f.vy - 2 * g * dist))) / g;
        if (t >= 0) best = Math.min(best, t);
      }
    }
  }
  return best;
}

//** 壁に接しているか。戻り値は壁ジャンプで押し出す方向 (壁が右側なら -1、左側なら +1)。
//    本家の壁ジャンプと同じく、壁に張り付いた状態でジャンプすると壁から離れる方向へ跳ぶ。 */
function wallSide(f: FighterState, state: MatchState): -1 | 0 | 1 {
  if (f.grounded) return 0;
  for (const p of state.platforms) {
    if (p.oneWay) continue;
    const overlapY = f.y + f.h > p.y + 4 && f.y < p.y + p.h - 4;
    if (!overlapY) continue;
    // ファイターの右側が壁に接している → 左へ跳ぶ
    if (f.x + f.w >= p.x - 2 && f.x + f.w <= p.x + 10) return -1;
    // ファイターの左側が壁に接している → 右へ跳ぶ
    if (f.x <= p.x + p.w + 2 && f.x >= p.x + p.w - 10) return 1;
  }
  return 0;
}

/** 1 フレームぶん進める。外部からは stepMatch() を推奨。 */
function tickOnce(state: MatchState, inputs: [FighterInput, FighterInput]) {
  const stage = getStage(state.stageId);
  state.frame += 1;
  state.time += STEP;
  // 動く足場を進める (カウントダウン中は fightTime が止まるため静止)
  updateMovingPlatforms(state);
  if (state.koZoom) {
    state.koZoom.t -= STEP;
    if (state.koZoom.t <= 0) state.koZoom = null;
  }
  if (state.finishing > 0) {
    state.finishing -= STEP;
    if (state.finishing <= 0) {
      state.over = true;
      state.finishing = 0;
    }
  }
  // カウントダウン中はファイターを動かさない
  if (state.countdown > 0) {
    state.countdown = Math.max(0, state.countdown - STEP);
    if (state.countdown === 0) state.goTimer = 0.8;
    return;
  }
  if (state.goTimer > 0) state.goTimer = Math.max(0, state.goTimer - STEP);
  state.fightTime += STEP;

  for (const f of state.fighters) {
    const input = inputs[f.id - 1] ?? EMPTY_INPUT;
    const char = getCharacter(f.charId);
    f.attackCooldown = Math.max(0, f.attackCooldown - STEP);
    // やられポーズの保持 (本家 B-2 の 6 つ目): ヒットストップ中は
    // ヒットストゥンを減らさない (止まっている間は姿勢が変わらない)。
    if (f.hitlag <= 0) f.hitstun = Math.max(0, f.hitstun - STEP);
    f.invuln = Math.max(0, f.invuln - STEP);
    // 被弾フラッシュもヒットストップ中は減らさない (同上)。
    if (f.hitlag <= 0) f.flashing = Math.max(0, f.flashing - STEP);
    f.jumpBuffer = Math.max(0, f.jumpBuffer - STEP);
    f.grabCooldown = Math.max(0, f.grabCooldown - STEP);
    f.pummelCd = Math.max(0, f.pummelCd - STEP);
    f.ledgeCooldown = Math.max(0, f.ledgeCooldown - STEP);
    f.shieldDrop = Math.max(0, f.shieldDrop - STEP);
    f.parryWindow = Math.max(0, f.parryWindow - STEP);
    f.shieldBreak = Math.max(0, f.shieldBreak - STEP);
    f.buried = Math.max(0, f.buried - STEP);
    f.tauntT = Math.max(0, f.tauntT - STEP);
    f.landingLag = Math.max(0, f.landingLag - STEP);
    f.dropThrough = Math.max(0, f.dropThrough - STEP);
    f.techBuffer = Math.max(0, f.techBuffer - STEP);
    f.techLockout = Math.max(0, f.techLockout - STEP);
    f.techFlash = Math.max(0, f.techFlash - STEP);
    f.attackBuffer = Math.max(0, f.attackBuffer - STEP);
    f.shieldBuffer = Math.max(0, f.shieldBuffer - STEP);
    f.grabBuffer = Math.max(0, f.grabBuffer - STEP);
    // ---- 入力バッファ (約 6F = 0.1s): 攻撃・シールド・つかみのエッジを覚える。
    // 硬直・ヒットラグ・着地隙の最中に押された入力も、明けた瞬間に実行される。
    if (input.attack && !f.prevAttack) f.attackBuffer = 0.1;
    if (input.shield && !f.prevShield) f.shieldBuffer = 0.1;
    if (input.grab && !f.prevGrab) f.grabBuffer = 0.1;
    if (f.tumble) f.tumbleT += STEP;
    if (f.grounded) { f.tumble = false; f.tumbleT = 0; f.techBuffer = 0; }

    if (f.stocks <= 0) continue;

    if (f.respawn > 0) {
      f.respawn = Math.max(0, f.respawn - STEP);
      syncEdges(f, input);
      continue;
    }
    if (f.hitlag > 0) {
      f.hitlag = Math.max(0, f.hitlag - STEP);
      // ヒットストップが明けたら揺れも止める。
      if (f.hitlag <= 0) f.hitShake = 0;
      syncEdges(f, input);
      continue;
    }

    // ---- つかまれている ----
    if (f.grabbedBy != null) {
      const grabber = state.fighters.find((o) => o.id === f.grabbedBy);
      if (!grabber || grabber.grabbing !== f.id) {
        f.grabbedBy = null;
      } else {
        f.grabTimer -= STEP;
        // もがき (本家 §5): 攻撃・ジャンプ・必殺ワザ・シールドの連打で保持時間が短くなる。
        if ((input.attack && !f.prevAttack) || (input.jump && !f.prevJump) || (input.special && !f.prevSpecial) || (input.shield && !f.prevShield)) {
          f.grabTimer -= 0.12;
        }
        f.x = grabber.x + grabber.w / 2 + grabber.facing * 34 - f.w / 2;
        // カーゴキャリー中は相手を背中に乗せる (本家と同じ)。それ以外は正面に抱える。
        if (grabber.cargoCarry) {
          f.x = grabber.x + grabber.w / 2 - grabber.facing * 34 - f.w / 2;
        }
        // つかまれた相手の足を掴んだ側の足に合わせる (同じ地面に立たせる)。
        // 以前は grabber.y + 4 だったため、背の高い相手ほど足場に深く食い込み、
        // 投げ解放時の横からの押し出しでステージ端までテレポートしていた。
        f.y = grabber.y + grabber.h - f.h;
        f.vx = 0;
        f.vy = 0;
        if (f.grabTimer <= 0) {
          f.grabbedBy = null;
          grabber.grabbing = null;
          f.vx = -grabber.facing * 260;
          f.vy = -160;
          f.hitstun = 0.25;
          f.invuln = 0.3;
        }
        syncEdges(f, input);
        continue;
      }
    }

    // ---- カービィに吸い込まれている ----
    if (f.swallowed != null) {
      const sw = f.swallowed;
      const kirby = state.fighters.find((o) => o.id === sw.by);
      if (!kirby || kirby.swallowing !== f.id) {
        f.swallowed = null;
      } else {
        sw.t -= STEP;
        f.x = kirby.x + kirby.w / 2 - f.w / 2;
        f.y = kirby.y + kirby.h * 0.2 - f.h / 2;
        f.vx = 0;
        f.vy = 0;
        if (sw.t <= 0) {
          f.swallowed = null;
          kirby.swallowing = null;
          f.vx = kirby.facing * 300;
          f.vy = -240;
          f.hitstun = 0.3;
        }
        syncEdges(f, input);
        continue;
      }
    }

    // ---- 埋まっている (連打で抜ける) ----
    if (f.buried > 0) {
      // もがき: 攻撃・ジャンプ・方向キーの連打で埋まり時間が短くなる (本家と同じ)。
      if ((input.attack && !f.prevAttack) || (input.jump && !f.prevJump) ||
        (input.left && !f.prevLeft) || (input.right && !f.prevRight) ||
        (input.up && !f.prevUp) || (input.down && !f.prevDown)) {
        f.buried = Math.max(0, f.buried - 0.18);
      }
      f.vx = 0;
      syncEdges(f, input);
      continue;
    }

    const wasGrounded = f.grounded;

    // 受け身の入力バッファ (本家 §5): 空中で吹っ飛ばされている間にシールドを
    // 押すと、着地・壁・天井に当たる 11F 前までの受け身が予約される。
    if (!f.grounded && (f.hitstun > 0 || f.tumble) && input.shield && !f.prevShield && f.techLockout <= 0) {
      f.techBuffer = 11 / 60;
    }

    // ---- がけつかまり ----
    if (f.ledge) {
      f.ledge.t += STEP;
      const inward = f.ledge.side === -1 ? 1 : -1;
      const wantJump = input.jump && !f.prevJump;
      const wantAttack = input.attack && !f.prevAttack;
      const towardStage = (inward === 1 && input.right) || (inward === -1 && input.left);
      const wantRoll = input.shield && !f.prevShield;
      if (wantJump) {
        f.ledge = null;
        f.ledgeCooldown = 0.6;
        f.vy = -780;
        f.vx = inward * 200;
        f.invuln = Math.max(f.invuln, 0.35);
        f.jumpsLeft = char.jumps;
      } else if (wantAttack) {
        climbFromLedge(f, state);
        // 崖上がり攻撃 (本家 §3): 100% 以上では発生が遅く (+5F)、無敵が短い。
        const slow = f.damage >= 100;
        f.attack = { kind: "jab", t: slow ? -5 / 60 : 0, hits: false };
        if (slow) f.invuln = Math.min(f.invuln, 0.2);
      } else if (towardStage) {
        climbFromLedge(f, state);
      } else if (wantRoll) {
        climbFromLedge(f, state);
        f.dodge = { kind: "roll", dir: inward, t: 0, dur: char.dodges.rollFwd[0] / 60, back: inward !== f.facing };
        f.invuln = Math.max(f.invuln, 0.3);
        f.vx = inward * 640;
      } else if (f.ledge.t > 3) {
        climbFromLedge(f, state);
      }
      syncEdges(f, input);
      continue;
    }

    const dizzy = f.shieldBreak > 0;
    const grabbing = f.grabbing != null;
    // DK カーゴキャリー: つかみ中に行動できる (歩行・ジャンプ)。攻撃・シールド・回避は出せない。
    const cargoAct = f.charId === "donkeyKong" && f.grabbing != null && f.hitstun <= 0 && !dizzy && f.tauntT <= 0 && f.landingLag <= 0 && f.grabStartup <= 0;
    // DK カーゴキャリー: つかみ中に動いている間だけ true (UI はこの間、相手を背中に描く)。
    f.cargoCarry = f.charId === "donkeyKong" && grabbing && (Math.abs(f.vx) > 30 || !f.grounded || f.jumpSquat > 0);
    // canActBase: シールド解除の硬直を除いた行動可否。ジャンプ・つかみ・回避は
    // シールド解除中でも出せる (本家と同じ)。
    let canActBase = f.hitstun <= 0 && !dizzy && f.tauntT <= 0 && !grabbing && !f.punchCharging && f.landingLag <= 0 && f.jumpSquat <= 0 && f.grabStartup <= 0;
    let canAct = canActBase && f.shieldDrop <= 0;
    const attacking = !!f.attack;
    const def = f.attack ? attackDefOf(f, f.attack.kind) : null;
    const moveScale = f.punchCharging || f.smashCharge ? 0 : def && f.attack ? def.moveScale : 1;

    // ---- 回避 (シールドを押した瞬間の入力で決まる) ----
    // フレームデータはキャラ別 (本家準拠)。無敵は開始数F後から付くため、
    // 進行中に窓の間だけ invuln を更新する。方向空中回避は入力方向へ勢いがつく。
    // タンブル中の空中回避 (本家 §1): タンブル開始 13F 後から、ヒットストゥン中でも
    // 空中回避が出せる (ヒットストゥンキャンセル)。出したら硬直とタンブルが消える。
    // ただし 11F 以内に地面・壁・天井に当たる場合は受け身が優先される
    // (このティックに押されたシールドで受け身の予約が入っているため)。
    const tumbleDodgeCancel = f.tumble && f.tumbleT >= 13 / 60 && !f.grounded && !f.airDodgeUsed && timeToSurface(f, state) > 11 / 60;
    // 回避は (a) シールドの立ち上がり (バッファ付き) + そのときの方向、
    // (b) シールドを押している間に方向キーを新たに押したとき、のどちらでも出る
    // (本家と同じ。従来は (a) の順番しか受け付けなかった)。
    const dirEdge = (input.left && !f.prevLeft) || (input.right && !f.prevRight) || (input.down && !f.prevDown);
    const shieldHeldDodge = input.shield && f.prevShield && dirEdge;
    if ((canActBase || tumbleDodgeCancel) && (f.shieldBuffer > 0 || shieldHeldDodge) && !attacking && !f.smashCharge && !f.dodge) {
      f.shieldBuffer = 0;
      const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
      if (f.grounded) {
        if (dir !== 0) {
          const back = dir !== f.facing;
          const fr = dodgeFramesFor(f, state, "roll", back);
          f.dodge = { kind: "roll", dir: dir > 0 ? 1 : -1, t: 0, dur: fr.total / 60, back, inv: [fr.invStart, fr.invEnd] };
          f.vx = dir * 640;
        } else if (input.down) {
          const fr = dodgeFramesFor(f, state, "spot", false);
          f.dodge = { kind: "spot", dir: f.facing, t: 0, dur: fr.total / 60, inv: [fr.invStart, fr.invEnd] };
        }
      } else if (!f.airDodgeUsed) {
        const dirX = (input.right ? 1 : 0) - (input.left ? 1 : 0);
        const dirY = (input.down ? 1 : 0) - (input.up ? 1 : 0);
        const len = Math.hypot(dirX, dirY) || 1;
        const fr = dodgeFramesFor(f, state, "air", false);
        f.dodge = {
          kind: "air", dir: dirX !== 0 ? (dirX > 0 ? 1 : -1) : f.facing, t: 0, dur: fr.total / 60,
          mvx: (dirX / len) * 720, mvy: (dirY / len) * 720, inv: [fr.invStart, fr.invEnd],
        };
        f.airDodgeUsed = true;
        f.fastFall = false;
      }
      if (f.tumble && f.dodge) {
        f.hitstun = 0;
        f.tumble = false;
        f.tumbleT = 0;
      }
    }
    const busy = !!f.dodge;

    // ---- シールド ----
    // シールド中は体力が減る (約 5.56 秒で空になる)。使っていない間は回復する。
    if (canActBase && !busy && input.shield && f.grounded && !attacking && !f.smashCharge) {
      f.shield = Math.max(0, f.shield - SHIELD_DRAIN * 60 * STEP);
      // シールド中の滑りもキャラ別トラクション (本家と同じくリンクは滑りやすい)。
      f.vx = approach(f.vx, 0, (char.traction ?? 2400) * STEP);
    } else {
      f.shield = Math.min(100, f.shield + SHIELD_REGEN * 60 * STEP);
    }
    const shielding = canActBase && !busy && input.shield && f.shield > 0 && f.grounded && !attacking && !f.smashCharge;
    // シールドを「自分で離した」瞬間にパリィ受付 (5F) とシールド解除硬直 (11F) が始まる。
    // 被弾やブレイクでシールドが外れた場合は付かない (input.shield が押されたままのため)。
    if (f.prevShielding && !shielding && !input.shield) {
      f.shieldDrop = 11 / 60;
      f.parryWindow = 5 / 60;
    }
    f.prevShielding = shielding;
    f.shielding = shielding;
    if (shielding && f.shield <= 0 && f.shieldBreak <= 0) triggerShieldBreak(state, f);

    // ---- 回避の進行 ----
    // 回避は無敵が切れた後に後隙がある (本家と同じ)。総フレーム・無敵窓はキャラ別。
    // 空中回避中は重力を受けず、入力方向へ勢いよく進む。
    if (f.dodge) {
      const d = f.dodge;
      d.t += STEP;
      const dur = d.dur;
      // 無敵窓は dodge.inv (陳腐化後の値)。未指定の場合はキャラ基礎値 (崖上がりロールなど)。
      const dd = d.kind === "roll" ? (d.back ? char.dodges.rollBack : char.dodges.rollFwd) : d.kind === "spot" ? char.dodges.spot : char.dodges.air;
      const inv = d.inv ?? [dd[1], dd[2]];
      if (d.kind === "roll") {
        f.vx = d.dir * 640 * Math.max(0, 1 - d.t / dur);
      } else if (d.kind === "spot") {
        f.vx = approach(f.vx, 0, GROUND_FRICTION * STEP);
      } else {
        const k = Math.max(0, 1 - (d.t / dur) * 0.4);
        f.vx = (d.mvx ?? 0) * k;
      }
      if (d.t * 60 >= inv[0] && d.t * 60 <= inv[1]) f.invuln = Math.max(f.invuln, STEP * 2);
      if (d.t >= dur) f.dodge = null;
    }

    // ---- つかみ中 (パンメル / 投げ) ----
    if (grabbing) {
      const victim = state.fighters.find((o) => o.id === f.grabbing);
      if (!victim || victim.grabbedBy !== f.id) {
        f.grabbing = null;
      } else if (f.attackBuffer > 0) {
        f.attackBuffer = 0;
        const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
        if (input.down) {
          releaseThrow(f, victim, 0, -350, 8, 0.5);
        } else if (input.up) {
          releaseThrow(f, victim, f.facing * 80, -820, 8, 0.6);
        } else if (dir !== 0) {
          const fwd = dir === f.facing;
          if (fwd) {
            releaseThrow(f, victim, f.facing * 720, -260, 9, 0.55);
          } else {
            // 後ろ投げ (本家 A-4: マリオの後ろ投げは試合を決める撃墜技)。
            // 蓄積%で伸びる吹っ飛び + キャラ別倍率。前投げ・上下投げは固定のまま。
            const mult = THROW_BACK_KB[f.charId] ?? 1;
            const k = mult * (1 + victim.damage * 0.0035);
            releaseThrow(f, victim, -f.facing * 680 * k, -260 * k, 9, 0.55);
          }
        } else if (f.pummelCd <= 0) {
          f.pummelCd = 0.3;
          // パンメル 1.3% (本家 §5: マリオ。キャラ別の数値がないため全キャラ同じ)
          victim.damage = Math.min(999, victim.damage + 1.3);
          f.dealt += 1.3;
          victim.taken += 1.3;
          victim.hitlag = Math.max(victim.hitlag, 0.05);
          f.hitlag = Math.max(f.hitlag, 0.03);
          // パンメルも小さなヒットストップ + 非対称の揺れ。
          victim.hitShake = Math.max(victim.hitShake, 0.8);
          f.hitShake = Math.max(f.hitShake, 0.35);
          state.hitEvents.push({
            attacker: f.id, victim: victim.id, damage: 1,
            x: victim.x + victim.w / 2, y: victim.y, kb: 0, heavy: false,
          });
        }
      }
    }

    // ---- 吸い込み中 (吐く / 飲み込む) ----
    if (f.swallowing != null) {
      const victim = state.fighters.find((o) => o.id === f.swallowing);
      if (!victim || victim.swallowed == null) {
        f.swallowing = null;
      } else if (f.attackBuffer > 0) {
        f.attackBuffer = 0;
        victim.swallowed = null;
        f.swallowing = null;
        victim.vx = f.facing * 760;
        victim.vy = -320;
        victim.grounded = false;
        victim.damage = Math.min(999, victim.damage + 10);
        f.dealt += 10;
        victim.taken += 10;
        victim.hitstun = 0.7;
        victim.lastHitBy = f.id;
        victim.flashing = 0.1;
        spawnProjectile(state, f, "star", {
          damage: 8, baseKb: 260, growthKb: 2.6, lift: 120,
          vx: f.facing * 700, radius: 26, life: 1.2, gravity: 0,
        });
      } else if (input.special && !f.prevSpecial) {
        victim.swallowed = null;
        f.swallowing = null;
        victim.damage = Math.min(999, victim.damage + 8);
        f.dealt += 8;
        victim.taken += 8;
        victim.vy = -620;
        victim.vx = f.facing * 120;
        victim.grounded = false;
        victim.hitstun = 0.5;
        victim.lastHitBy = f.id;
      }
    }

    // ---- 移動 ----
    // 地上: 歩行 → 走行 (本家と同じ)。方向を押した瞬間は初速ダッシュで
    // バーストし、押し続けると走行速度まで加速する。離すとキャラ別トラクションで止まる。
    // 旧仕様は歩行速度までしか出ず、走行・ダッシュが存在しなかった。
    const traction = char.traction ?? 2400;
    if (canAct && !busy && !shielding) {
      const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
      if (dir !== 0 && moveScale > 0) {
        if (f.grounded) {
          const walkSpd = WALK_SPEED * char.walkSpeed * moveScale;
          const runSpd = WALK_SPEED * (char.runSpeed ?? 1.5) * moveScale;
          const dashSpd = WALK_SPEED * (char.dashSpeed ?? 1.65) * moveScale;
          const dirHeld = (dir > 0 && f.prevRight) || (dir < 0 && f.prevLeft);
          const reversing = Math.sign(f.vx) !== 0 && Math.sign(f.vx) !== dir;
          if (!dirHeld && Math.abs(f.vx) < walkSpd) {
            // 初速ダッシュ: 静止状態からの押し始めはダッシュ速度まで一気に加速
            f.vx = dir * dashSpd;
            f.dashing = true;
          } else if (reversing) {
            // 方向転換は速めに切り返す
            f.vx = approach(f.vx, dir * runSpd, 5200 * STEP);
          } else {
            f.vx = approach(f.vx, dir * runSpd, RUN_ACCEL * STEP);
          }
          f.runT += STEP;
          // 地上での移動を 0.1 秒続ければ走行状態 (ダッシュ攻撃が出る)。
          // 着地・攻撃後など、初速ダッシュを経ずに走り出したときの復帰用。
          if (f.runT > 0.1) f.dashing = true;
        } else {
          // 空中移動速度はキャラ別 (本家と同じく地上より遅いキャラが多い)
          const spd = WALK_SPEED * char.airSpeed * moveScale;
          f.vx = approach(f.vx, dir * spd, AIR_ACCEL * STEP);
          f.runT = 0;
          f.dashing = false;
        }
        // 向きは地上でしか変わらない (本家と同じ)。空中で方向キーを押しても
        // 向きはジャンプしたときのままなので、後ろ+攻撃で空後が出る。
        if (!attacking && f.grounded) f.facing = dir > 0 ? 1 : -1;
      } else if (f.grounded) {
        f.vx = approach(f.vx, 0, traction * STEP);
        f.runT = 0;
        f.dashing = false;
      } else {
        f.vx = approach(f.vx, 0, AIR_FRICTION * STEP);
      }
    } else if (f.grounded && !busy && !cargoAct) {
      f.vx = approach(f.vx, 0, traction * STEP);
      f.runT = 0;
      f.dashing = false;
    } else if (!f.grounded && !cargoAct) {
      // 空中では操作不能時 (ヒットストップ中など) でも空気抵抗で吹っ飛び速度は減衰する。
      // 旧仕様ではヒットストップ中に vx が一定のまま飛び続け、ブラストゾーンへ直行して即死していた。
      f.vx = approach(f.vx, 0, AIR_FRICTION * STEP);
      f.runT = 0;
      f.dashing = false;
    }

    // ---- DK カーゴキャリー (本家 §5): ドンキーはつかみ中に歩いて運べる。
    // 歩行のみ (走行なし) で速度は歩行の 0.55 倍。空中でも少し操縦できる。
    // 攻撃・シールド・回避は出せない (つかみ中の投げ・パンメルはそのまま使える)。
    if (cargoAct && !busy && f.jumpSquat <= 0) {
      const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
      if (dir !== 0) {
        if (f.grounded) {
          const spd = WALK_SPEED * char.walkSpeed * 0.55;
          f.vx = approach(f.vx, dir * spd, RUN_ACCEL * STEP);
          f.facing = dir > 0 ? 1 : -1;
        } else {
          const spd = WALK_SPEED * char.airSpeed * 0.7;
          f.vx = approach(f.vx, dir * spd, AIR_ACCEL * STEP);
        }
      } else if (f.grounded) {
        f.vx = approach(f.vx, 0, traction * STEP);
      } else {
        f.vx = approach(f.vx, 0, AIR_FRICTION * STEP);
      }
    }

    // ---- ジャンプ (ジャンプスクワット 3F: 本家と同じ) ----
    // ジャンプを押すと 3F のスクワットに入り、その後跳ぶ。スクワット終了時に
    // ジャンプをまだ押していればフルホップ、離していればショートホップ
    // (初速はフルホップの約 0.69 倍)。ジャンプ+攻撃の同時押しは
    // ショートホップ空中攻撃 (ダメージ 0.85 倍)。
    if (input.jump && !f.prevJump) f.jumpBuffer = 0.11;
    if (f.jumpSquat > 0) {
      f.jumpSquat -= STEP;
      // スクワット中の攻撃は「空中攻撃を出す」という予約だけする。
      // 種類は離陸時の入力で決め直す (Space→W→J でも空上が出る)。
      if (f.attackBuffer > 0 && !f.pendingAerial) {
        f.pendingAerial = aerialKindFromInput(f, input);
        f.attackBuffer = 0;
      }
      // 浮動小数点の誤差で 0.05 - 6/120 がごくわずかに正に残り、スクワットが
      // 1 ティック延びていた (3F → 実質 3.5F)。微小な残りは 0 とみなす。
      // 発動時に jumpSquat を 0 に戻さないと、翌ティックにもう一度発動して
      // ジャンプ初速が上書きされてしまう (フルホップが小ジャンプ化する)。
      if (f.jumpSquat <= 1e-9) {
        f.jumpSquat = 0;
        const short = !input.jump;
        f.vy = char.jumpVel * (short ? 0.69 : 1);
        f.grounded = false;
        f.groundPlatform = -1;
        f.jumpsLeft = char.jumps;
        f.jumpBuffer = 0;
        f.fastFall = false;
        if (f.pendingAerial) {
          // 離陸時の入力で種類を決め直す (押した瞬間の方向ではない)。
          f.attack = { kind: aerialKindFromInput(f, input), t: 0, hits: false, dmgScale: 0.85 };
          f.pendingAerial = null;
        }
      }
    } else if ((canActBase || cargoAct) && !busy && f.jumpBuffer > 0) {
      if (f.grounded) {
        f.jumpSquat = 0.05;
        f.jumpBuffer = 0;
        if (f.attackBuffer > 0) {
          f.pendingAerial = aerialKindFromInput(f, input);
          f.attackBuffer = 0;
        }
      } else {
        // 壁ジャンプ: 壁に張り付いた状態でジャンプすると壁から離れる方向へ跳ぶ
        // (二段ジャンプを消費しない)。本家ではマリオ・ピカチュウ・フォックスのみ可。
        const wdir = wallSide(f, state);
        if (wdir !== 0 && char.canWallJump) {
          // 壁ジャンプの減衰 (本家 §3): 空中での連続壁ジャンプは初速が 0.96 倍ずつ減衰する。
          // 1 回の制限は設けない (本家も壁ジャンプ自体は繰り返せる)。壁から離れるため
          // 連続するには壁へ戻る必要があり、減衰と合わせて無限滞空にはならない。
          const decay = Math.pow(0.96, f.wallJumps);
          f.vy = char.jumpVel * 0.95 * decay;
          f.vx = wdir * 420 * decay;
          f.facing = wdir > 0 ? 1 : -1;
          f.wallJumps += 1;
          f.wallJumpUsed = true;
          f.jumpBuffer = 0;
          f.fastFall = false;
        } else if (f.jumpsLeft > 0) {
          // カービィの空中ジャンプは回を追うごとに低くなる (本家と同じ)
          const idx = char.jumps - f.jumpsLeft;
          const vel = char.doubleJumpVels
            ? char.doubleJumpVels[Math.min(idx, char.doubleJumpVels.length - 1)]
            : char.doubleJumpVel;
          f.vy = vel;
          f.jumpsLeft -= 1;
          f.jumpBuffer = 0;
          f.flashing = 0.12;
          f.fastFall = false;
        }
      }
    }
    // ジャンプスクワットが始まったこのティックは canAct を更新する。
    // canAct はティック冒頭で計算済みのため、そのままだとスクワット開始と
    // 同じティックに攻撃・必殺ワザ・アピールなどが誤って出てしまう。
    if (f.jumpSquat > 0) {
      canActBase = false;
      canAct = false;
    }
    // ---- 急降下 (ファストフォール) ----
    // 空中で落下中に下を押した瞬間、落下速度を即座に 1.6 倍にする (本家と同じ)。
    // 押しっぱなしでは発動しない (頂点より前から下を押していても落ちない)。
    // 空中攻撃中は急降下を維持できる (本家の急降下空中攻撃と同じ)。
    if (canAct && !busy && !f.grounded && input.down && !f.prevDown && f.vy >= 0 && !f.fastFall) {
      f.fastFall = true;
      const ffVy = MAX_FALL * char.fallSpeed * (char.fastFallMult ?? FAST_FALL_MULT);
      f.vy = Math.max(f.vy, ffVy);
    }
    // ---- すり抜け足場から降りる ----
    // 地上で下を押した瞬間、乗っているすり抜け足場をすり抜けて降りる (本家と同じ)。
    // シールド+下はその場回避なので、回避中は発動しない。
    if (canAct && !busy && f.grounded && input.down && !f.prevDown && f.groundPlatform >= 0) {
      const gp = state.platforms[f.groundPlatform];
      if (gp && gp.oneWay) {
        f.grounded = false;
        f.groundPlatform = -1;
        f.dropThrough = 0.25;
        f.y += 4;
        f.vy = Math.max(f.vy, 60);
      }
    }

    // ---- アピール ----
    if (canAct && !busy && input.taunt && !f.prevTaunt && f.grounded && !attacking) {
      f.tauntT = 1.1;
    }

    // ---- DK ためパンチのチャージ ----
    if (f.punchCharging) {
      if (input.special) {
        f.punchCharge = Math.min(1, f.punchCharge + STEP / 1.2);
      } else {
        f.punchCharging = false;
        f.attack = { kind: "neutralB", t: 0, hits: false, behavior: "chargePunch", charge: f.punchCharge };
        f.punchCharge = 0;
      }
    }

    // ---- スマッシュのため ----
    if (f.smashCharge) {
      const sc = f.smashCharge;
      sc.t += STEP;
      f.vx = approach(f.vx, 0, GROUND_FRICTION * STEP);
      const released = !input.attack;
      const cancel = input.shield && !f.prevShield;
      if (cancel) {
        f.smashCharge = null;
      } else if (released) {
        if (sc.t < 0.12) {
          const tiltKind = sc.kind === "fsmash" ? "ftilt" : sc.kind === "usmash" ? "utilt" : "dtilt";
          f.attack = { kind: tiltKind, t: 0, hits: false };
        } else {
          f.attack = { kind: sc.kind, t: 0, hits: false, charge: Math.min(1, sc.t) };
        }
        f.smashCharge = null;
      } else if (sc.t >= 1.0) {
        f.attack = { kind: sc.kind, t: 0, hits: false, charge: 1 };
        f.smashCharge = null;
      }
    }

    // ---- つかみ開始 (つかみボタン or シールド中に攻撃) ----
    // シールドつかみは発生 +4F (本家 §4)。4F 後に判定し、相手が離れていれば空振りになる。
    const grabEdge = f.grabBuffer > 0 || (f.attackBuffer > 0 && f.shielding);
    if (canActBase && !busy && grabEdge && f.grounded && !attacking && !f.smashCharge && f.grabCooldown <= 0 && f.grabStartup <= 0) {
      f.grabBuffer = 0;
      f.attackBuffer = 0;
      if (f.shielding) {
        f.grabStartup = 4 / 60;
      } else if (!tryGrabConnect(f, state)) {
        // つかみ空振りは後隙 30f (本家と同じく反撃される)
        f.grabCooldown = 0.5;
      }
    }
    // シールドつかみの発生待ち (判定は tryGrabConnect で行う)
    if (f.grabStartup > 0) {
      f.grabStartup -= STEP;
      if (f.grabStartup <= 0) {
        f.grabStartup = 0;
        if (!tryGrabConnect(f, state)) f.grabCooldown = 0.5;
      }
    }

    // ---- 通常攻撃の開始 ----
    // タンブル中の空中攻撃 (本家 §1): タンブル開始 25F 後から、ヒットストゥン中でも
    // 空中攻撃が出せる (ヒットストゥンキャンセル)。出したら硬直とタンブルが消える。
    const tumbleAerialCancel = f.tumble && f.tumbleT >= 25 / 60 && !f.grounded;
    if ((canAct || tumbleAerialCancel) && !busy && f.attackBuffer > 0 && f.attackCooldown <= 0 && !attacking && !shielding && !f.smashCharge) {
      f.attackBuffer = 0;
      if (!f.grounded) {
        f.attack = { kind: aerialKindFromInput(f, input), t: 0, hits: false };
        if (tumbleAerialCancel) {
          f.hitstun = 0;
          f.tumble = false;
          f.tumbleT = 0;
        }
      } else if (
        f.dashing &&
        Math.abs(f.vx) > WALK_SPEED * char.walkSpeed &&
        ((input.left && f.prevLeft) || (input.right && f.prevRight))
      ) {
        // ダッシュ攻撃: 初速ダッシュ・走行中に攻撃 (本家と同じ)。
        // 方向を前から押していることが条件。方向と攻撃の同時押しは
        // 下の分岐でスマッシュのためになる。走行に入る前に方向を
        // 押していた場合 (着地直後など) は強攻撃になる。
        f.attack = { kind: "dash", t: 0, hits: false };
        f.vx = f.facing * Math.max(420, Math.abs(f.vx));
      } else {
        const dir = input.down ? "down" : input.up ? "up" : input.left || input.right ? "side" : "neutral";
        if (dir === "neutral") {
          f.attack = { kind: "jab", t: 0, hits: false };
        } else if (
          // 強攻撃の即発動 (本家と同じ): 方向を前から押している状態で攻撃を
          // タップすると強攻撃がすぐ出る。方向と攻撃の同時押しはスマッシュのため
          // (離すのが速ければ強攻撃、長押しでためスマッシュ)。
          (dir === "side" && ((input.left && f.prevLeft) || (input.right && f.prevRight))) ||
          (dir === "up" && input.up && f.prevUp) ||
          (dir === "down" && input.down && f.prevDown)
        ) {
          f.attack = { kind: dir === "side" ? "ftilt" : dir === "up" ? "utilt" : "dtilt", t: 0, hits: false };
        } else {
          f.smashCharge = {
            kind: dir === "side" ? "fsmash" : dir === "up" ? "usmash" : "dsmash",
            t: 0,
          };
        }
      }
    }

    // ---- 必殺ワザの開始 ----
    if (canAct && !busy && input.special && !f.prevSpecial && !attacking && !shielding && !f.smashCharge) {
      if (!(f.upBUsed && !f.grounded)) {
        const dir = input.down ? "down" : input.up ? "up" : input.left || input.right ? "side" : "neutral";
        const kind: AttackKind = dir === "neutral" ? "neutralB" : dir === "side" ? "sideB" : dir === "up" ? "upB" : "downB";
        const spec = specialDefOf(f, kind);
        if (spec.behavior === "chargePunch") {
          if (f.punchCharge >= 1) {
            f.attack = { kind, t: 0, hits: false, behavior: "chargePunch", charge: 1 };
            f.punchCharge = 0;
            f.fastFall = false;
          } else {
            f.punchCharging = true;
          }
        } else {
          f.attack = { kind, t: 0, hits: false, behavior: spec.behavior };
          f.fastFall = false;
          if (kind === "upB") f.upBUsed = true;
        }
      }
    }

    // ---- 攻撃の進行 ----
    if (f.attack) {
      const atk = f.attack;
      const d = attackDefOf(f, atk.kind);
      const beh = atk.behavior ?? behaviorOf(f, atk.kind);
      const spec =
        atk.kind === "neutralB" || atk.kind === "sideB" || atk.kind === "upB" || atk.kind === "downB"
          ? specialDefOf(f, atk.kind)
          : null;
      atk.t += STEP;
      const inActive = atk.t >= d.startup && atk.t <= d.startup + d.active;
      const isRise = beh === "spinRise" || beh === "punchRise" || beh === "spinningKong" || beh === "finalCutter";
      const isMulti = isRise || beh === "tornado";
      const isProjectileOnly = !!spec?.projectile || beh === "thunder";
      const hasMelee = !isMulti && beh !== "inhale" && beh !== "handSlap" && beh !== "stone" && !isProjectileOnly;

      // 上昇系: 判定中は上昇し続ける。復帰を成立させるため上昇速度を上げる
      // (旧 -640 だと上昇量が ~190px しかなく、下ブラストゾーンまで届かなかった)。
      if (isRise && inActive) f.vy = -800;
      // プロペラパックの巻き込み (クルールのみ): 判定中、近くにいる相手を上に運ぶ。
      // 風の判定で巻き込まれた相手はプロペラと一緒に上昇し、高% なら上ブラストまで
      // 運ばれて撃墜される (本家のプロペラパックと同じ)。
      if (beh === "spinningKong" && f.charId === "krool" && inActive) {
        const cx = f.x + f.w / 2;
        const cy = f.y + f.h / 2;
        for (const o of state.fighters) {
          if (o === f || o.respawn > 0 || o.invuln > 0 || o.stocks <= 0 || o.ledge) continue;
          const ocx = o.x + o.w / 2;
          const ocy = o.y + o.h / 2;
          if (Math.abs(ocx - cx) < 90 && Math.abs(ocy - cy) < 90) {
            o.vy = Math.min(o.vy, -800);
            o.vx = approach(o.vx, (cx - ocx) * 2, 3000 * STEP);
            if (o.grounded) { o.grounded = false; o.groundPlatform = -1; }
          }
        }
      }
      // ファイアフォックス: ため中は静止、発射後は狙った方向へ
      if (beh === "firefox" && atk.t < d.startup) {
        f.vx = 0;
        f.vy = 0;
      }
      if (beh === "firefox" && inActive) {
        const dirX = (input.right ? 1 : 0) - (input.left ? 1 : 0);
        const dirY = input.down ? 1 : input.up ? -1 : 0;
        const len = Math.hypot(dirX, dirY) || 1;
        const dx = dirX / len;
        const dy = dirY / len;
        f.vx = (dx !== 0 ? dx : f.facing) * 950;
        f.vy = dy * 950;
      }
      // ストーン: 急降下して無敵
      if (beh === "stone" && inActive) {
        f.vy = Math.min(1500, f.vy + GRAVITY * 2 * STEP);
        f.invuln = Math.max(f.invuln, 0.05);
      }
      // 突進系: 判定中は前方へ
      if (beh === "dashHit" && inActive) {
        f.vx = f.facing * (f.charId === "pikachu" ? 880 : 780);
      }
      // そらをとぶ: 発生時に瞬間移動
      if (beh === "teleport" && !atk.spawned && atk.t >= d.startup) {
        atk.spawned = true;
        const dirX = (input.right ? 1 : 0) - (input.left ? 1 : 0);
        const dirY = input.down ? 1 : input.up ? -1 : 0;
        const dx = dirX !== 0 ? dirX : f.facing;
        const dy = dirY !== 0 ? dirY : -1;
        f.x += dx * 230;
        f.y += dy * 150;
        f.x = Math.max(-100, Math.min(stage.width + 100 - f.w, f.x));
        f.vx = 0;
        f.vy = 0;
      }
      // 飛び道具・かみなり・ハンドスラップの発生
      if (!atk.spawned && atk.t >= d.startup && spec) {
        if (spec.behavior === "thunder") {
          atk.spawned = true;
          state.projectiles.push({
            id: state.projId++, owner: f.id, kind: "thunderBolt",
            x: f.x + f.w / 2, y: f.y - 430, vx: 0, vy: 1500,
            damage: spec.damage, baseKb: spec.baseKb, growthKb: spec.growthKb, lift: spec.lift,
            radius: 40, life: 1.2, gravity: 0, hitsOwner: true, electric: true, reflectable: false,
            staleKind: "downB",
          });
        } else if (spec.projectile) {
          atk.spawned = true;
          spawnProjectile(state, f, spec.projectile, {
            damage: spec.damage, baseKb: spec.baseKb, growthKb: spec.growthKb, lift: spec.lift,
            vx: f.facing * (spec.projSpeed ?? 500),
            vy: spec.projectile === "bomb" ? -260 : 0,
            radius: spec.radius,
            life: spec.projectile === "boomerang" ? 2.2 : 2.5,
            gravity: spec.projGravity ?? 0,
            fuse: spec.projectile === "bomb" ? 1.8 : undefined,
            electric: spec.projectile === "thunderJolt",
            staleKind: atk.kind,
          });
        } else if (spec.behavior === "handSlap") {
          atk.spawned = true;
          for (const o of state.fighters) {
            if (o === f || o.respawn > 0 || o.invuln > 0 || o.stocks <= 0 || o.ledge) continue;
            const dx = o.x + o.w / 2 - (f.x + f.w / 2);
            if (Math.abs(dx) < 150 && Math.abs(o.y - f.y) < 90) {
              applyHit(state, f, o, {
                damage: d.damage, baseKb: d.baseKb, growthKb: d.growthKb, lift: d.lift,
                dir: dx >= 0 ? 1 : -1, x: f.x + f.w / 2, y: f.y, heavy: false, vyMult: d.vyMult,
                staleKind: atk.kind,
              });
            }
          }
        }
      }
      // すいこみ: 前方の相手を吸い込む
      if (beh === "inhale" && inActive && f.swallowing == null) {
        const victim = state.fighters.find(
          (o) => o !== f && o.respawn <= 0 && o.stocks > 0 && o.invuln <= 0 && !o.ledge && o.grabbedBy == null && o.swallowed == null,
        );
        if (victim) {
          const dx = victim.x + victim.w / 2 - (f.x + f.w / 2);
          const dy = victim.y - f.y;
          if (Math.abs(dx) < 90 && Math.abs(dy) < 60 && Math.sign(dx) === f.facing) {
            victim.swallowed = { by: f.id, t: 1.6 };
            f.swallowing = victim.id;
            victim.attack = null;
            victim.smashCharge = null;
          }
        }
      }
      // ストーン着地: 衝撃波 (地上で使った場合)
      if (beh === "stone" && f.grounded && !atk.spawned) {
        atk.spawned = true;
        fireStoneShockwave(state, f, d, atk.kind);
      }
      // 多段ヒット (上昇系・トルネード): 0.09 秒ごとに小ダメージ
      if (isMulti && inActive) {
        const last = atk.lastHitAt ?? -1;
        if (atk.t - last >= 0.09) {
          const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0);
          if (victim && victim.invuln <= 0 && !victim.ledge) {
            const center = hitboxCenter(f, d);
            if (circleHitsBox(center.x, center.y, d.radius, victim)) {
              atk.lastHitAt = atk.t;
              applyHit(state, f, victim, {
                damage: 3, baseKb: 120, growthKb: 1.2, lift: 60,
                dir: f.facing, x: center.x, y: center.y, heavy: false, noInterrupt: true,
                // 上昇系の多段ヒットは相手を運ぶ (本家 B-1)。トルネード等は従来通り。
                carry: isRise,
              });
            }
          }
        }
      }
      // 多段ヒットの〆 (判定終了時に本ダメージ)
      if (isMulti && !atk.hits && atk.t >= d.startup + d.active && atk.t < d.startup + d.active + 0.12) {
        const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0);
        if (victim && victim.invuln <= 0 && !victim.ledge) {
          const center = hitboxCenter(f, d);
          if (circleHitsBox(center.x, center.y, d.radius, victim)) {
            atk.hits = true;
            const vInput = inputs[victim.id - 1] ?? EMPTY_INPUT;
            applyHit(state, f, victim, {
              damage: d.damage, baseKb: d.baseKb, growthKb: d.growthKb, lift: d.lift,
              dir: f.facing, x: center.x, y: center.y, heavy: true,
              diX: (vInput.right ? 1 : 0) - (vInput.left ? 1 : 0),
              diUp: !!vInput.up, diDown: !!vInput.down,
              vyMult: d.vyMult,
              staleKind: atk.kind,
            });
          }
        }
      }
      // 通常の近接ヒット判定
      if (hasMelee && !atk.hits && inActive) {
        const center = hitboxCenter(f, d);
        const victim = state.fighters.find((o) => o !== f && o.respawn <= 0 && o.stocks > 0);
        // 下スマッシュは本家と同じく後方にも判定がある (前方円だけだと後ろの相手に空振りする)。
        let hitCenter = center;
        let hitBack = false;
        let hit = !!victim && victim.invuln <= 0 && !victim.ledge && circleHitsBox(center.x, center.y, d.radius, victim);
        if (!hit && d.kind === "dsmash" && victim && victim.invuln <= 0 && !victim.ledge) {
          const back = { x: f.x + f.w / 2 - f.facing * d.reach, y: f.y + f.h - 6 };
          if (circleHitsBox(back.x, back.y, d.radius, victim)) { hit = true; hitBack = true; hitCenter = back; }
        }
        if (hit && victim) {
          // スマッシュのためは 1.5 倍までダメージが上がる (本家と同じ)。
          // ジャイアントパンチは attackDefOf ですでにチャージ量がダメージに
          // 織り込まれている (10 + 16c) ため、ここでは掛けない (二重計算になる)。
          const chargeScale = beh === "chargePunch" ? 1 : 1 + 0.5 * (atk.charge ?? 0);
          // ショートホップ空中攻撃はダメージ 0.85 倍 (本家と同じ)
          const dmg = d.damage * chargeScale * (atk.dmgScale ?? 1);
          const kbScale = 1 + 0.3 * (atk.charge ?? 0);
          const vInput = inputs[victim.id - 1] ?? EMPTY_INPUT;
          const isCape = beh === "cape";
          // 後ろ空中は後方へ吹っ飛ばす (前方向に吹っ飛ばす旧仕様は誤り)。
          // 後方ヒット (下スマッシュの後ろ側・後ろ空中) は外側へ吹っ飛ばす。
          const hitDirSign = (d.hitDir === "back" || hitBack ? -f.facing : f.facing) as 1 | -1;
          applyHit(state, f, victim, {
            damage: dmg, baseKb: d.baseKb * kbScale, growthKb: d.growthKb, lift: d.lift,
            dir: hitDirSign, x: hitCenter.x, y: hitCenter.y,
            heavy: d.baseKb * kbScale > 420 || atk.kind === "special",
            diX: (vInput.right ? 1 : 0) - (vInput.left ? 1 : 0),
            diUp: !!vInput.up, diDown: !!vInput.down,
            bury: beh === "headbutt",
            spike: !!d.spike,
            electric: !!d.electric,
            vyMult: d.vyMult,
            staleKind: atk.kind,
          });
          if (isCape) victim.facing = (f.facing * -1) as 1 | -1;
          atk.hits = true;
        }
      }
      if (f.attack && f.attack.t >= d.startup + d.active + d.recovery) {
        const wasFinalCutter = f.attack.behavior === "finalCutter";
        f.attack = null;
        f.attackCooldown = d.cooldown;
        if (wasFinalCutter && f.grounded) {
          spawnProjectile(state, f, "wave", {
            damage: 6, baseKb: 200, growthKb: 2.0, lift: 80,
            vx: f.facing * 420, radius: 26, life: 1.4, gravity: 0,
            staleKind: "upB",
          });
        }
      }
    }

    // ---- 物理 ----
    // 落下速度・急降下の上限はキャラ別 (本家と同じ)。空中回避中は重力を受けず、
    // 入力方向へ勢いよく進む (方向空中回避)。
    if (f.dodge && f.dodge.kind === "air") {
      const k = Math.max(0, 1 - (f.dodge.t / f.dodge.dur) * 0.4);
      f.vy = (f.dodge.mvy ?? 0) * k;
    } else {
      const maxFall = MAX_FALL * char.fallSpeed;
      const ffVy = maxFall * (char.fastFallMult ?? FAST_FALL_MULT);
      f.vy = Math.min(f.fastFall ? ffVy : maxFall, f.vy + GRAVITY * char.gravity * STEP);
    }
    f.vx = Math.max(-MAX_HORIZONTAL, Math.min(MAX_HORIZONTAL, f.vx));
    const prevBottom = f.y + f.h;
    f.x += f.vx * STEP;
    f.y += f.vy * STEP;

    // 壁 (oneWay=false の足場は横からも当たる)
    for (let pi = 0; pi < state.platforms.length; pi++) {
      const p = state.platforms[pi];
      if (p.oneWay) continue;
      const overlapX = f.x + f.w > p.x && f.x < p.x + p.w;
      const overlapY = f.y + f.h > p.y && f.y < p.y + p.h;
      if (!overlapY) continue;
      // 上から乗る
      if (f.vy >= 0 && prevBottom <= p.y + 6 && overlapX) {
        f.y = p.y - f.h;
        f.vy = 0;
        f.grounded = true;
        f.groundPlatform = pi;
        f.jumpsLeft = char.jumps;
        f.upBUsed = false;
        f.wallJumpUsed = false;
        f.wallJumps = 0;
        f.airDodgeUsed = false;
        continue;
      }
      if (!overlapX) continue;
      // 上面から数 px しか食い込んでいない場合は横からの押し出しをしない
      // (つかみ解放直後など、上面に立っているものとして扱う。押し出すと
      // ステージ端までテレポートして投げの速度が消えてしまう)。
      if (f.y + f.h <= p.y + 8) continue;
      // 壁・天井受け身 (本家 §5): 吹っ飛ばされている間に壁・天井に当たる 11F 前に
      // シールドを押していたら受け身が成立。受け身後は 40F ロックアウト。
      // ジャンプを押していれば壁受け身ジャンプ (壁ジャンプと同じ速度で壁から離れる)。
      // 上向きに当たった場合は天井受け身 (下へ跳ね返る)。
      if ((f.hitstun > 0 || f.tumble) && f.techBuffer > 0 && f.techLockout <= 0) {
        const away = f.x + f.w / 2 < p.x + p.w / 2 ? -1 : 1;
        f.techBuffer = 0;
        f.techLockout = 40 / 60;
        f.techFlash = 0.4;
        f.hitstun = 0;
        f.tumble = false;
        f.tumbleT = 0;
        f.invuln = Math.max(f.invuln, 0.35);
        if (f.vy < 0) {
          f.vy = 180;
          f.vx = away * 200;
          f.techKind = "ceiling";
        } else if (input.jump && !f.prevJump) {
          f.vy = char.jumpVel * 0.95;
          f.vx = away * 420;
          f.facing = away > 0 ? 1 : -1;
          f.techKind = "wall";
        } else {
          f.vy = -260;
          f.vx = away * 300;
          f.techKind = "wall";
        }
        state.techEvents.push({ fighter: f.id, kind: f.techKind, x: f.x + f.w / 2, y: f.y + f.h / 2 });
      }
      // 横から入った場合は押し出す
      if (f.x + f.w / 2 < p.x + p.w / 2) {
        f.x = p.x - f.w;
        if (f.vx > 0) f.vx = 0;
      } else {
        f.x = p.x + p.w;
        if (f.vx < 0) f.vx = 0;
      }
    }

    // すり抜け足場 (下からは通れる。降りる猶予中は乗らない)
    if (f.vy >= 0 && f.dropThrough <= 0) {
      for (let pi = 0; pi < state.platforms.length; pi++) {
        const p = state.platforms[pi];
        if (!p.oneWay) continue;
        const overlapX = f.x + f.w > p.x + 4 && f.x < p.x + p.w - 4;
        if (!overlapX) continue;
        if (prevBottom <= p.y + 2 && f.y + f.h >= p.y) {
          f.y = p.y - f.h;
          f.vy = 0;
          f.grounded = true;
          f.groundPlatform = pi;
          f.jumpsLeft = char.jumps;
          f.upBUsed = false;
          f.wallJumpUsed = false;
          f.wallJumps = 0;
          f.airDodgeUsed = false;
        }
      }
    }
    if (f.grounded) {
      const supported = state.platforms.some(
        (p) => f.x + f.w > p.x + 2 && f.x < p.x + p.w - 2 && Math.abs(f.y + f.h - p.y) < 3,
      );
      if (!supported) {
        f.grounded = false;
        f.groundPlatform = -1;
      }
    }
    // 地面を離れた直後はがけをつかめない (本家と同じルール)。
    // 旧 0.3 秒は長すぎて、飛ばされた直後にがけへ届いてもつかめず即死していたため 0.15 秒に短縮。
    if (wasGrounded && !f.grounded) {
      f.ledgeCooldown = Math.max(f.ledgeCooldown, 0.15);
    }
    const justLanded = !wasGrounded && f.grounded;
    // ---- 着地 ----
    if (justLanded) {
      f.fastFall = false;
      // 着地・被弾せずに崖をつかんだ回数をリセット (本家と同じ)
      f.ledgeGrabs = 0;
      // 受け身 (本家 §5): 予約が成立すれば着地隙なしで受け身を取る。
      // タンブル着地 (受け身失敗) は通常より長い着地隙 (8F)。
      const teched = tryGroundTech(f, state, input);
      if (!teched && f.tumble) {
        f.landingLag = Math.max(f.landingLag, 8 / 60);
      }
      f.tumble = false;
      f.tumbleT = 0;
      f.meteorSlam = false;
      if (!teched && f.dodge && f.dodge.kind === "air") {
        // 空中回避中に着地すると着地隙 (本家と同じ)。方向回避は 15F、無方向は 10F。
        const directional = (f.dodge.mvx ?? 0) !== 0 || (f.dodge.mvy ?? 0) !== 0;
        f.dodge = null;
        f.landingLag = Math.max(f.landingLag, directional ? 15 / 60 : 10 / 60);
      }
      if (!teched && f.attack) {
        // 空中攻撃は着地隙、上必殺ワザは 15f、地上ワザは小さな隙。
        // オートキャンセル窓で着地すると通常着地 (4F) になる (本家と同じ)。
        // 着地隙の間は移動も含めて行動できない (本家と同じ)。
        const wasUpB = f.attack.kind === "upB";
        const isAerial =
          f.attack.kind === "nair" || f.attack.kind === "fair" || f.attack.kind === "bair" ||
          f.attack.kind === "uair" || f.attack.kind === "dair";
        const def = attackDefOf(f, f.attack.kind);
        const frame = Math.floor(f.attack.t * 60) + 1;
        const lag = wasUpB ? 0.25 : isAerial ? (isAutocancel(def, frame) ? 4 / 60 : def.landingLagF / 60) : 0.07;
        f.landingLag = Math.max(f.landingLag, lag);
        // ストーン着地: 衝撃波。空中から着地したティックはこの直後に攻撃が消えるため、
        // 攻撃処理側の grounded チェックでは発火しない。着地処理で確実に発火させる
        // (カービィのストーン / クッパボム / ウィザードフットの空中着地が 0 ダメージだったバグ)。
        if (behaviorOf(f, f.attack.kind) === "stone" && !f.attack.spawned) {
          f.attack.spawned = true;
          fireStoneShockwave(state, f, def, f.attack.kind);
        }
        f.attack = null;
        f.attackCooldown = Math.max(f.attackCooldown, 0.03);
      } else if (!teched) {
        // 空振り着地も硬着地 4F の隙がある (本家と同じ)
        f.landingLag = Math.max(f.landingLag, 4 / 60);
      }
    }

    // ---- がけつかまり判定 ----
    // がけのマグネット範囲は本家並みに広く取る (旧: 横 42px・縦 -14〜+80px では
    // 落下速度 1250px/s だと 0.08 秒で通り過ぎてしまい、つかめず即死していた)。
    if (!f.grounded && !f.ledge && f.ledgeCooldown <= 0 && f.respawn <= 0 && f.hitstun <= 0) {
      const main = mainPlatform(state);
      const cx = f.x + f.w / 2;
      const topY = main.y;
      if (f.y > topY - 24 && f.y < topY + 110) {
        const dLeft = Math.abs(cx - main.x);
        const dRight = Math.abs(cx - (main.x + main.w));
        // 崖つかみは最大 6 回まで (本家と同じ)。7 回目はすり抜ける。
        if ((dLeft < 70 || dRight < 70) && f.ledgeGrabs < 6) {
          const side = dLeft <= dRight ? -1 : 1;
          // 崖トランプ: 相手が崖をつかんでいたら無敵なしで落とす (本家と同じ)
          const holder = state.fighters.find((o) => o !== f && o.ledge && o.ledge.side === side);
          if (holder) {
            holder.ledge = null;
            holder.invuln = 0;
            holder.vx = side === -1 ? -160 : 160;
            holder.vy = 0;
            holder.grounded = false;
            holder.ledgeCooldown = 0.6;
          }
          const edgeX = side === -1 ? main.x : main.x + main.w;
          f.x = edgeX - f.w / 2;
          f.y = topY - 2;
          f.vx = 0;
          f.vy = 0;
          f.grounded = false;
          f.groundPlatform = -1;
          f.fastFall = false;
          f.ledge = { side: side as 1 | -1, t: 0 };
          f.ledgeGrabs += 1;
          f.invuln = Math.max(f.invuln, 0.6);
          f.jumpsLeft = char.jumps;
          f.upBUsed = false;
          f.wallJumpUsed = false;
          f.wallJumps = 0;
          f.tumble = false;
          f.tumbleT = 0;
          f.grabStartup = 0;
          f.attack = null;
          f.smashCharge = null;
          f.punchCharging = false;
          f.jumpSquat = 0;
          f.pendingAerial = null;
        }
      }
    }

    // ---- 場外 (KO) ----
    const b = stage.blast;
    const bs = state.blastScale;
    const bcx = stage.width / 2;
    const bcy = stage.height / 2;
    const bl = bcx + (b.left - bcx) * bs;
    const br = bcx + (b.right - bcx) * bs;
    const bt = bcy + (b.top - bcy) * bs;
    const bb = bcy + (b.bottom - bcy) * bs;
    if (f.x + f.w < bl || f.x > br || f.y > bb || f.y + f.h < bt) {
      f.stocks = Math.max(0, f.stocks - 1);
      f.koCount += 1;
      state.koEvents.push({ fighter: f.id, by: f.lastHitBy, x: f.x, y: f.y });
      state.shake = 1;
      state.koZoom = { x: f.x + f.w / 2, y: f.y + f.h / 2, t: f.stocks === 0 ? 1.0 : 0.6 };
      if (f.stocks <= 0) {
        f.respawn = 0;
        if (state.finishing <= 0 && !state.over) {
          state.finishing = 1.0;
          state.slowmoT = 1.0;
          state.winner = f.id === 1 ? 2 : 1;
        }
      } else {
        const spawn = stage.spawns[f.id - 1];
        f.x = spawn.x;
        f.y = spawn.y - f.h;
        f.vx = 0;
        f.vy = 0;
        f.damage = 0;
        f.respawn = 0.9;
        f.invuln = RESPAWN_INVULN;
        f.grounded = false;
        f.groundPlatform = -1;
        f.fastFall = false;
        f.landingLag = 0;
        f.dropThrough = 0;
        f.jumpsLeft = char.jumps;
        f.upBUsed = false;
        f.wallJumpUsed = false;
        f.wallJumps = 0;
        f.airDodgeUsed = false;
        f.hitstun = 0;
        f.attack = null;
        f.smashCharge = null;
        f.punchCharging = false;
        f.punchCharge = 0;
        f.ledge = null;
        f.ledgeGrabs = 0;
        f.jumpSquat = 0;
        f.pendingAerial = null;
        f.dodge = null;
        f.staleQueue = [];
        f.techBuffer = 0;
        f.techLockout = 0;
        f.techFlash = 0;
        f.techKind = null;
        f.meteorSlam = false;
        f.tumble = false;
        f.tumbleT = 0;
        f.dodgeStreak = 0;
        f.dodgeLastT = -999;
        f.grabStartup = 0;
        f.grabbedBy = null;
        f.grabbing = null;
        f.swallowed = null;
        f.swallowing = null;
        f.lastHitBy = null;
        for (const o of state.fighters) {
          if (o.grabbing === f.id) o.grabbing = null;
          if (o.swallowing === f.id) o.swallowing = null;
        }
      }
    }

    syncEdges(f, input);
  }

  updateProjectiles(state);

  // ---- サドンデス (制限時間切れ) ----
  if (!state.over && state.finishing <= 0 && state.timeLimit > 0 && !state.suddenDeath && state.fightTime >= state.timeLimit) {
    state.suddenDeath = true;
    state.suddenDeathT = 0;
    // ブラストゾーンはここから徐々に縮む (下のスクリーンシュリンクで 1.0 → 0.72)。
    state.blastScale = 1;
    for (const f of state.fighters) {
      if (f.stocks > 0) f.damage = 300;
    }
    state.shake = 1;
  }
  // サドンデスの進行: スクリーンシュリンク + ボブ-omb (本家 §3)。
  if (state.suddenDeath && !state.over && state.finishing <= 0) {
    state.suddenDeathT += STEP;
    // スクリーンシュリンク: ブラストゾーンが 30 秒かけて 1.0 → 0.72 まで縮む。
    state.blastScale = Math.max(0.72, 1 - 0.28 * Math.min(1, state.suddenDeathT / 30));
    // ボブ-omb: サドンデス開始 14 秒後に 1 回だけ落下してくる。
    if (!state.bobOmbSpawned && state.suddenDeathT >= 14) {
      state.bobOmbSpawned = true;
      const main = mainPlatform(state);
      const bx = main.x + 80 + ((state.frame * 7919) % Math.max(1, main.w - 160));
      state.bobOmb = { x: bx, y: -60, vy: 0 };
    }
    if (state.bobOmb) {
      const b = state.bobOmb;
      b.vy += GRAVITY * STEP;
      b.y += b.vy * STEP;
      const main = mainPlatform(state);
      if (b.y >= main.y && b.x >= main.x && b.x <= main.x + main.w) {
        explodeBobOmb(state, b);
        state.bobOmb = null;
      } else if (b.y > 1200) {
        // ステージを外れて落下した (爆発しない)
        state.bobOmb = null;
      }
    }
  }

  state.hitEvents.length = Math.min(state.hitEvents.length, 12);
}

/**
 * 実時間を固定ステップに分割して進める。
 * @param dtMs 前フレームからの経過ミリ秒 (タブ復帰時などの巨大な値は丸める)
 * @returns 実行したステップ数
 */
export function stepMatch(state: MatchState, dtMs: number, inputs: [FighterInput, FighterInput], maxSteps = 6): number {
  if (state.over) return 0;
  if (state.slowmoT > 0) state.slowmoT = Math.max(0, state.slowmoT - dtMs / 1000);
  const scale = state.slowmoT > 0 ? 0.35 : 1;
  const clamped = (Math.max(0, Math.min(120, dtMs)) / 1000) * scale;
  let remaining = clamped;
  let steps = 0;
  while (remaining >= STEP && steps < maxSteps) {
    tickOnce(state, inputs);
    remaining -= STEP;
    steps += 1;
    if (state.over) break;
  }
  return steps;
}

/** 描画側でイベントを消費する (多重表示を防ぐ)。受け身 (techs) もここで返す。
    UI は ev.techs を読んで受け身の演出 (フラッシュ等) を描く。f.techFlash /
    f.techKind でも同じ情報が読める。 */
export function drainEvents(state: MatchState): { hits: HitEvent[]; kos: KoEvent[]; breaks: ShieldBreakEvent[]; techs: TechEvent[] } {
  const hits = state.hitEvents.slice();
  const kos = state.koEvents.slice();
  const breaks = state.shieldBreaks.slice();
  const techs = state.techEvents.slice();
  state.hitEvents.length = 0;
  state.koEvents.length = 0;
  state.shieldBreaks.length = 0;
  state.techEvents.length = 0;
  return { hits, kos, breaks, techs };
}

// ---- CPU ----
// 難易度で反応速度と攻撃頻度を変える。1-9 の数値レベルにも対応。
export type CpuLevel = "easy" | "normal" | "hard";

const CPU_PROFILE: Record<CpuLevel, { react: number; aggro: number; jumpChance: number; shieldChance: number }> = {
  easy: { react: 0.28, aggro: 0.35, jumpChance: 0.2, shieldChance: 0.05 },
  normal: { react: 0.16, aggro: 0.6, jumpChance: 0.4, shieldChance: 0.18 },
  hard: { react: 0.08, aggro: 0.85, jumpChance: 0.6, shieldChance: 0.35 },
};

type CpuProfile = {
  react: number; aggro: number; jumpChance: number; shieldChance: number;
  dodgeChance: number; specialChance: number;
};

function cpuInputWithProfile(state: MatchState, self: FighterState, p: CpuProfile, t: number, levelNum = 5): FighterInput {
  const foe = state.fighters.find((f) => f.id !== self.id);
  if (!foe || state.over) return EMPTY_INPUT;
  const dx = foe.x + foe.w / 2 - (self.x + self.w / 2);
  const dy = foe.y - self.y;
  const dist = Math.abs(dx);
  const dir = dx > 0 ? 1 : -1;
  // 時間で揺らぐ擬似ランダム (Math.random を毎フレーム使うと暴れるため)
  const noise = Math.sin(t * 3.1 + self.id * 1.7);
  const reacting = noise > -1 + p.react * 2;
  const away = Math.abs(self.x + self.w / 2 - getStage(state.stageId).width / 2) > 520;

  const input: FighterInput = { ...EMPTY_INPUT };
  if (!reacting) return input;

  // 場外に出そうなら中央へ戻る (復帰は上必殺ワザで)
  if (away && !self.grounded) {
    input.left = self.x > getStage(state.stageId).width / 2;
    input.right = !input.left;
    if (self.jumpsLeft > 0) {
      input.jump = true;
    } else {
      input.special = true;
      input.up = true;
    }
    return input;
  }
  // 下に落ちていたら上必殺ワザで復帰
  if (!self.grounded && self.y > getStage(state.stageId).height * 0.6 && self.jumpsLeft === 0) {
    input.special = true;
    input.up = true;
    return input;
  }

  if (dist > 70) {
    input.left = dir < 0;
    input.right = dir > 0;
  }
  if (dy < -70 && self.grounded && Math.sin(t * 1.7 + self.id) > 1 - p.jumpChance) input.jump = true;
  if (!self.grounded && self.vy > 200 && self.jumpsLeft > 0 && dist > 90 && Math.random() < 0.03) input.jump = true;
  if (dist < 86 && self.attackCooldown <= 0 && self.hitstun <= 0) {
    // 攻撃の頻度を aggro で調整
    if (Math.random() < 0.5 * p.aggro + 0.02) input.attack = true;
  }
  // 遠距離では飛び道具 (必殺ワザ) を使う
  if (dist > 150 && dist < 420 && Math.random() < p.specialChance * 0.02) input.special = true;
  // 相手が攻撃中なら回避
  if (foe.attack && dist < 130 && Math.random() < p.dodgeChance * 0.1) {
    input.shield = true;
    input.left = dir < 0;
    input.right = dir > 0;
  }
  if (dist < 54 && Math.random() < p.shieldChance * 0.02) input.shield = true;
  // たまにつかむ
  if (dist < 60 && Math.random() < 0.01 * (levelNum / 9)) input.grab = true;
  // 余裕があるときはアピール (上級のみ)
  if (levelNum >= 7 && foe.damage > 130 && Math.random() < 0.002) input.taunt = true;
  return input;
}

export function cpuInput(state: MatchState, self: FighterState, level: CpuLevel, t: number): FighterInput {
  const base = CPU_PROFILE[level];
  const levelNum = level === "easy" ? 1 : level === "hard" ? 9 : 5;
  return cpuInputWithProfile(
    state, self,
    { ...base, dodgeChance: 0.08, specialChance: 0.1 },
    t, levelNum,
  );
}

/** CPU レベル 1-9 (1 = よわい、5 = ふつう、9 = 最強)。 */
export function cpuInputByLevel(state: MatchState, self: FighterState, level: number, t: number): FighterInput {
  const lv = Math.max(1, Math.min(9, Math.round(level)));
  const k = (lv - 1) / 8;
  const p: CpuProfile = {
    react: 0.3 + (0.05 - 0.3) * k,
    aggro: 0.3 + (0.95 - 0.3) * k,
    jumpChance: 0.15 + (0.7 - 0.15) * k,
    shieldChance: 0.05 + (0.45 - 0.05) * k,
    dodgeChance: 0.02 + (0.28 - 0.02) * k,
    specialChance: 0.05 + (0.45 - 0.05) * k,
  };
  return cpuInputWithProfile(state, self, p, t, lv);
}

/** 表示用: ダメージ % に応じた色 (本家と同じく連続グラデーション)。
    白 (低%) → 黄 → 赤 → 暗い赤 (約 300% で最も暗くなる)。 */
export function damageColor(damage: number): string {
  const stops: [number, number, number, number][] = [
    [0, 255, 255, 255],   // 白
    [80, 255, 215, 0],    // 黄
    [150, 255, 68, 68],   // 赤
    [300, 110, 10, 30],   // 暗い赤 (マローン)
  ];
  const d = Math.max(0, damage);
  for (let i = 0; i < stops.length - 1; i++) {
    const [p0, r0, g0, b0] = stops[i];
    const [p1, r1, g1, b1] = stops[i + 1];
    if (d <= p1) {
      const k = (d - p0) / (p1 - p0);
      const r = Math.round(r0 + (r1 - r0) * k);
      const g = Math.round(g0 + (g1 - g0) * k);
      const b = Math.round(b0 + (b1 - b0) * k);
      return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, "0")}`;
    }
  }
  const [, r, g, b] = stops[stops.length - 1];
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, "0")}`;
}
