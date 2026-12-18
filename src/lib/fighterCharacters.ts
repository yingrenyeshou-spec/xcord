// スマブラ風ファイターのキャラクターデータ。
// ユーザー承認済み (2026-11-13): 任天堂キャラクターの名前・技名を使用する。
// 描画はすべてオリジナルの Canvas ベクターアート (公式スプライトは使わない)。
// このファイルは fighterEngine.ts の型だけを import する (実行時の循環参照なし)。
// 数値は SMASH_SPEC_2026-11-13.md (SmashWiki / Ultimate Frame Data 調べ) に準拠。
// 本家のゲーム内単位をこちらの px/秒スケールへ換算したもの。
// (ジャンプ高さ: 1単位 ≒ 5.83px。走行速度はマリオ 1.76 を 1.0 とした相対値)
import type { AttackDef, AttackKind, LandingHit, MultiHit } from "./fighterEngine";

export type CharacterId = "mario" | "link" | "pikachu" | "kirby" | "donkeyKong" | "fox" | "krool" | "steve" | "kazuya" | "bowser" | "ganondorf" | "falcon" | "samus" | "yoshi" | "marth" | "sephiroth" | "rob" | "chrom" | "littlemac" | "joker";

export type ProjectileKind =
  | "fireball" | "arrow" | "boomerang" | "bomb" | "thunderJolt"
  | "thunderBolt" | "star" | "blaster" | "wave" | "crown" | "cannonball"
  | "chargeShot" | "egg" | "homingMissile" | "superMissile"
  | "flare" | "megaflare" | "gigaflare" | "shadowFlare"
  | "roboBeam" | "gyro"
  // ジョーカー (新ファイター #23。2026-11-21): ガンの弾 / エイハの呪い弾。
  // エイガオン (アルセーヌ版エイハ) は "eiha" の強化版として同 kind で扱う。
  | "bullet" | "eiha";

/** フレーム数 (60fps) を秒に変換する。エンジンは 120Hz で回るが、
// フレームデータは本家と同じ 60fps 換算で持つ (1f = 2 ティック)。
// エンジン側は秒数からフレーム数を再計算するため、ここは秒数が正本。 */
const fr = (frames: number) => frames / 60;

/** 必殺ワザの振る舞い。エンジン側で分岐して処理する。 */
export type SpecialBehavior =
  | "fireball" | "arrow" | "boomerang" | "bomb" | "thunderJolt"
  | "cape" | "reflector" | "fludd"
  | "spinRise" | "punchRise" | "teleport" | "dashHit"
  | "inhale" | "stone" | "hammer" | "chargePunch" | "headbutt"
  | "handSlap" | "thunder" | "tornado" | "finalCutter"
  | "blaster" | "devilBlaster" | "firefox" | "spinningKong"
  | "spinAttack" | "fortress" | "elytra" | "devilWings" | "darkDive"
  | "cannonball" // キングクルールのブランダーバス (砲弾は engine の bomb 挙動で飛ぶ)
  // コマンドつかみ (本家 §14-4)。つかみ→運び→投げの 3 段で動く。
  | "flyingSlam" | "flameChoke" | "heavensDoor"
  // スティーブ (本家 STEVE_SPEC §1-§4): トロッコ・採掘・TNT・作業台召喚。
  | "minecart" | "mine" | "tnt" | "summonBench"
  // 2026-11-15 新キャラ (NEW_CHARS_2026-11-15.md)。
  | "chargeShot" | "homingMissile" | "superMissile" | "screwAttack" | "samusBomb"
  | "falconPunch" | "raptorBoost" | "falconDive" | "falconKick"
  | "shieldBreaker" | "dancingBlade" | "dolphinSlash" | "counter"
  | "eggLay" | "eggRoll" | "eggThrow" | "yoshiBomb"
  | "devilFist" // カズヤ横B デビルフィスト (S-M10。本家)。
  // セフィロス (新ファイター #19。2026-11-20): フレア / シャドウフレア /
  // ブレードダッシュ (オクタスラッシュ含む) / シンティラ。
  | "flare" | "shadowFlare" | "bladeDash" | "scintilla"
  // R.O.B. (新ファイター #20。2026-11-21): ロボビーム / アームローター /
  // ロボバーナー / ジャイロ。
  | "roboBeam" | "armRotor" | "roboBurner" | "gyro"
  // クロム (新ファイター #21。2026-11-21): フレアブレード / ソアリングスラッシュ。
  // ダブルエッジダンスとカウンターはマルスの "dancingBlade" / "counter" を流用。
  | "flareBlade" | "soaringSlash"
  // リトル・マック (新ファイター #22。2026-11-21): ストレートラッシュ /
  // ジョルトブロー / ライジングアッパーカット / KOアッパーカット (ゲージMAX時のNB)。
  // スリッピングカウンターは既存の "counter" を流用 (counterMult 1.5)。
  | "straightLunge" | "joltHaymaker" | "risingUppercut" | "koUppercut"
  // ジョーカー (新ファイター #23。2026-11-21): ガン / エイハ / グラップリングフック /
  // 反逆の守り / テトラカーン・マカラカーン (アルセーヌ時の下B)。
  // ガンスペシャル・エイガオン・反逆の翼は同じ behavior でアルセーヌ版に差し替える。
  | "gun" | "eiha" | "grapplingHook" | "rebelsGuard" | "tetrakarn";

/** ダンシングブレイド (マルス横B、本家 NEW_CHARS §3.3) の 1 段分の分岐。
    chainWindow は「この段から次の段への移行受付」(フレーム、60fps 換算)。
    下段がない段 (2 段目) は down を省略し、下入力時は neutral を使う。 */
export type DanceStageDef = {
  neutral?: SpecialDef;
  up?: SpecialDef;
  down?: SpecialDef;
  chainWindow: [number, number];
  /** NEW450: 分岐別の移行受付窓 (クロム3段目: 中立7F〜/上・下8F〜、UFD)。
      未指定の分岐は chainWindow を使う (マルスは未指定=挙動不変)。 */
  chainWindowUp?: [number, number];
  chainWindowDown?: [number, number];
};

/** ヒット火花の属性 (V-SP1。本家: 技ごとに火花の色・形が変わる)。
    flame=炎 (赤オレンジの点滅)、darkness=闇 (影の炎)、slash=斬撃 (切り裂き)、
    magic=魔法 (煌めき)、electric=電気 (稲妻)。electric は既存の electric
    フラグからも導出されるため、技定義に書かなくてよい。 */
export type HitEffect = "flame" | "darkness" | "slash" | "magic" | "electric" | "rage";

export type SpecialDef = {
  name: string;
  desc: string;
  behavior: SpecialBehavior;
  damage: number;
  baseKb: number;
  growthKb: number;
  lift: number;
  startup: number;
  active: number;
  recovery: number;
  /** 着地隙 (フレーム)。上必殺ワザのみ使う */
  landingLagF?: number;
  reach: number;
  radius: number;
  /** 飛び道具の接触判定半径 (C-2906-NEW420。radius は描画半径として残し、
      判定だけを分ける。未指定時は radius を判定にも使う) */
  hitRadius?: number;
  /** 判定の方向 (U-P0: セフィロス上B "aim"・クルール上B "propeller"・スティーブ上B "aim")。
      attackDefOf が engine へ伝播させる。未指定時は前方。 */
  hitDir?: AttackDef["hitDir"];
  /** 飛び道具を出す場合の種類 */
  projectile?: ProjectileKind;
  projSpeed?: number;
  projGravity?: number;
  /** 多段ヒット (本家 §14-2): 必殺ワザの多段版 (DK 上B など)。 */
  hits?: MultiHit[];
  /** メテオ (本家: DK ハンドスラップなど)。attackDefOf が engine へ伝播させる */
  spike?: boolean;
  /** 電気属性 (本家: ピカチュウ ボルテッカーなど。ヒットラグ 1.5 倍) */
  electric?: boolean;
  /** ヒット火花の属性 (V-SP1)。未指定時は electric なら "electric"、それ以外は無属性 (白) */
  effect?: HitEffect;
  /** チップ判定 (NEW_CHARS N1、マルスの剣先など): 先端ヒット時のダメージ */
  tip?: number;
  /** 先端とみなす距離範囲 (本家「剣先」。単位 px)。未指定時は reach + radius*0.5 から。 */
  tipFrom?: number;
  tipTo?: number;
  /** 先端判定が有効なフレーム区間 [開始F, 終了F]。未指定時は発生全体 */
  tipFrames?: [number, number];
  /** 先端ヒットの KB (未指定時は技全体の baseKb/growthKb を使う。マルスの
      チップ倍率 (tipperKbMult) よりこちらが優先される。本家は先端と根元で
      BKB/KBG が違う技がある (マリオ下強: 先端 268/2.12・根元 259/2.72)) */
  tipBaseKb?: number;
  tipGrowthKb?: number;
  /** 着地ヒット (ファルコンキック 9% / ヨッシーボム 4%。着地時に周囲へ与えるダメージ) */
  landingHit?: LandingHit;
  /** 技の持続中にダメージが段階的に減る (本家: ファルコンキック等) */
  damageFalloff?: { damage: number; fromF: number }[];
  /** 吹っ飛び角度の時間減衰 (C-2906-NEW447: ファルコンキック clean/mid 52°→late 46°) */
  angleFalloff?: { angleDeg: number; fromF: number }[];
  /** メテオが何フレーム目だけ出るか [開始F, 終了F]。範囲外は通常判定 (本家: マルス空下など) */
  meteorFrames?: [number, number];
  /** そのフレーム区間のダメージ (未指定時は tip ?? damage) */
  meteorDamage?: number;
  /** メテオの吹っ飛び角度 (度。カズヤ下スマ 277° と同型。attackDefOf が伝播) */
  meteorAngleDeg?: number;
  /** 部位 intangible (C-2906-NEW5/NEW8。AttackDef と同型。attackDefOf が伝播) */
  intangible?: AttackDef["intangible"];
  /** セミスパイク (本家: ファルコンのニー・下強。15° の低い角度で飛ぶ) */
  semiSpike?: boolean;
  /** シールド削りボーナス (NEW_CHARS N9。エンジン KB 単位ではなくシールド値への加算分) */
  shieldBonus?: number;
  /** マルス ダンシングブレイド: この段から次の段への移行受付 [開始F, 終了F] */
  chainWindow?: [number, number];
  /** マルス ダンシングブレイド: 2 段目以降の分岐定義 [2段目, 3段目, 4段目] */
  danceStages?: DanceStageDef[];
  /** 攻撃側だけヒットラグを受けない (カズヤ デビルフィスト。本家 §14-9)。
      被弾側のヒットラグ・シールド時の攻撃側ヒットラグは通常通り */
  noAttackerHitlag?: boolean;
  /** 間接・非飛び道具 (S-PR2b): パリィ時は防御側 +2F (直接は +11F)。
      スティーブ空下など */
  indirect?: boolean;
  /** 直接飛び道具としての近接ヒット (C-F1・S-DP1): フォックスイリュージョンの
      残像は反射不能の飛び道具 (SmashWiki・Direct)。パリィ時は攻撃側変化なし／
      防御側 +8F。engine はこのフラグを applyHit の fromProjectile /
      directProjectile へ伝播させる。間接フラグとは併用しない */
  directProjectile?: boolean;
  /** 固定ふっとび (S-RF1。本家 KB 単位。レイジ・陳腐化・しゃがみ軽減・蓄積%は
      乗らず、体重係数だけが掛かる。ケープ攻撃 80 など) */
  fixedKb?: number;
  /** 吹っ飛び角度の上書き (度。ケープ 110° など) */
  angleDeg?: number;
  /** 根元の吹っ飛び角度 (度。ドルフィンスラッシュ C-M10・196Z3 §51。
      先端は angleDeg (361°)、根元はこの角度 (76°)。未指定時は先端と同じ) */
  rootAngleDeg?: number;
  /** シールドストゥン倍率 m (196Z3 5-2。本家: floor(0.8×d×t×m×p+2) の m。
      未指定時は 1.0) */
  shieldstunMult?: number;
  /** 反射判定の窓 [開始秒, 終了秒] (C-MA3)。未指定時は技の判定窓
      (startup〜startup+active)。ケープ F9-20 など */
  reflectWindow?: [number, number];
  /** 攻撃判定の窓 [開始秒, 終了秒] (C-2906-NEW533。attackDefOf が伝播。
      フォックス リフレクターの起動判定 F3 のみ用) */
  hitWindow?: [number, number];
  /** SDI 倍率 (C-2906-NEW536。attackDefOf が伝播。既定 1.0) */
  sdiMult?: number;
  /** 反射倍率 (C-MA4。SmashWiki「Reflection」)。未指定時は汎用
      (ダメージ 1.5・速度 横 1.3/縦 0.5・寿命 min 2.5 秒) */
  reflectDmgMult?: number;
  reflectSpeedMult?: number;
  reflectLifeMult?: number;
  /** 反射可能な上限ダメージ % (C-MA4)。未指定時は上限なし */
  reflectMaxDmg?: number;
  /** 着地衝撃波のダメージ (本家: クッパボム 11% / ウィザードフット 8% /
      カービィのストーン 14% (着地時・セミスパイク)。ない技には衝撃波が出ない) */
  shockwave?: number;
  /** 着地衝撃波の KB (本家 BKB/KBG 換算。未指定時は技の baseKb/growthKb を使う。
      ガノン ウィザードフット 8%: BKB 80/KBG 35 → 476/1.32) */
  shockwaveBaseKb?: number;
  shockwaveGrowthKb?: number;
  /** 着地衝撃波の吹っ飛び角度 (度。未指定時は技の angleDeg) */
  shockwaveAngleDeg?: number;
  /** 着地衝撃波のシールド削り (本家 Shield damage 表。S-2911-NEW128: クッパボム +5 /
      S-2911-NEW142: ピカチュウ かみなり放電 +2。未指定時は 0) */
  shockwaveShieldBonus?: number;
  /** カウンターの反撃倍率 (本家: クルール ガットチェック 1.5倍・マルス カウンター
      1.2倍。反撃ダメージ = min(50, max(技ダメージ, 被弾ダメージ × 倍率))。未指定時は 1.2) */
  counterMult?: number;
  /** ガード不能 (本家: リトル・マック KOアッパーカット地上版。ウィッチタイム以外では
      防げない。AttackDef.unblockable へ伝播させる。未指定時はガード可) */
  unblockable?: boolean;
};

/** 床起き上がり攻撃の 1 パターン (C-MA15)。仰向け (back) / うつ伏せ (front) 別。
    startF / endF は攻撃開始からの判定窓 (フレーム)。totalF は全体フレーム。
    無敵は 1〜endF (Dragdown)。 */
export type GetupAttackDef = { damage: number; startF: number; endF: number; totalF: number };

/** 弱の連段の 1 段 (C-MA11)。chainFromF はこの段から次の段への移行受付の開始
    フレーム (未指定は 5F)。最終段は chainFromF を持たない。 */
export type JabStageDef = { damage: number; startupF: number; activeF: number; recoveryF: number; chainFromF?: number; tip?: number; loop?: boolean; /** 段別ふっとび (本家 BKB/KBG 換算。未指定時は弱定義の baseKb/growthKb) */ baseKb?: number; growthKb?: number; /** 段別吹っ飛び角度 (度。未指定時は技定義の angleDeg)。リンク弱3段目 30° (C-L15) */ angleDeg?: number; /** 段別ヒットストゥン補正 (S-HM1。本家 Hitstun 表の値。フレーム単位。未指定時は 0) */ hitstunMod?: number; /** ガード不能 (K-NEW-6。本家: カズヤ弱10段目はシールド不能。未指定時はガード可) */ unblockable?: boolean; /** オートシフト効果 (S-2506-NEW2。本家 SmashWiki「Smash directional influence」: カズヤの10連コンボ専用。ASDI が電気と同じく 2 回分適用される。未指定時は対象外) */ autoshift?: boolean; /** 段別 3ゾーン (C-2706-NEW12。NEW18 機構の段別版): tip/rootDamage がある段は先端・中間・根元の 3 区域に分かれる (damage は中間の値。rootFrom/tipFrom は中心間距離 px)。未指定時は従来通り単一ダメージ */ tipFrom?: number; tipBaseKb?: number; tipGrowthKb?: number; /** 段別先端角度 (C-2806-NEW11: マリオ弱1の最先端 180°。未指定時は技定義の angleDeg) */ angleTip?: number; rootDamage?: number; rootBaseKb?: number; rootGrowthKb?: number; rootFrom?: number; /** 全ゾーン電気 (C-2706-NEW12): true の段は tip/root/中間の全ゾーンで電気属性を維持する。未指定時は従来通り先端のみ電気・非先端は非電気 */ electricAllZones?: boolean; /** 段別ヒットラグ倍率 (C-2906-NEW443: ファルコン連打 0.5・〆 3.0。NEW437/438 の段別対応を本件分だけ先行。未指定時は技定義の hitlagMult) */ hitlagMult?: number; /** 段別シールドストゥン倍率 (S-2911-NEW185。本家: 技種でシールドストゥンが違う。未指定時は技定義の shieldstunMult) */ shieldstunMult?: number; /** 選択式分岐 (C-2906-NEW443/NEW122。本家 Choosable): この段の相対 rapidFromF〜rapidToF の間に弱1開始から攻撃ボタン 3回以上押し・2回以上離していれば rapidStage 段目 (連打) へ、そうでなければ次段 (ジェントルマン) へ。未指定段は従来通り線形 */ branch?: { rapidFromF: number; rapidToF: number; rapidStage: number } };

/** 回避のフレームデータ [総フレーム, 無敵開始フレーム, 無敵終了フレーム] (本家準拠)。
    その場回避の総Fは UFD の2数表記 (例: マリオ「20/25」) のうち後者を総Fとして
    採用した。どちらが FAF でどちらが総Fかはテキストでは未確認のため、要再確認 (§14-7)。 */
export type DodgeFrames = [number, number, number];

/** キャラのカラーバリエーション 1色分 (196F。本家 SSBU は 1キャラ8色)。
    name は本家の色名。filter は描画時の canvas filter (hue-rotate の近似。
    黒・白・灰は hue-rotate では作れないため grayscale+brightness)。
    main は選択UIのスウォッチ表示色。 */
export type CharPalette = { name: string; filter: string; main: string };

export type CharacterDef = {
  id: CharacterId;
  name: string;
  nameEn: string;
  desc: string;
  /** 重さ (大きいほど吹っ飛びにくい)。100 = マリオ基準 (本家の数値に近い) */
  weight: number;
  /** 歩行速度の倍率 (WALK_SPEED 410px/s × 倍率)。本家 (仕様書 §7) の歩行速度に合わせる */
  walkSpeed: number;
  /** 走行速度の倍率 (WALK_SPEED × 倍率)。方向を押し続けると歩行から走行へ加速する */
  runSpeed: number;
  /** 初速ダッシュの速度の倍率 (WALK_SPEED × 倍率)。方向を押した瞬間のバースト速度 */
  dashSpeed: number;
  /** トラクション (px/s²)。方向を離したときの減速。キャラ別 (本家 §5 の値を px 換算) */
  traction: number;
  /** 空中移動速度の倍率 (マリオの空中速度 1.208 を 1.0 とした相対値) */
  airSpeed: number;
  /** 空中加速 (px/s²。§5: 本家 UFD stats の最大値を換算。マリオ 1679、
      ヨッシー 2057、カービィ 1994、ガノン 840 など。未指定 = 1500) */
  airAccel?: number;
  /** ダッシュの持続フレーム (§5: 本家 UFD stats。マリオ 10、DK 15、
      ファルコン 15、リンク 12、ピカチュウ 13、ヨッシー 14 など。
      この F を過ぎると走行へ移行し、ダッシュ攻撃は出なくなる。未指定 = 10) */
  dashFrames?: number;
  /** しゃがみ歩き (S-NEW20 / SmashWiki「Crawl」): 前進・後退の速度倍率
      (WALK_SPEED × 倍率)。本家は大半が前進 0.7／後退 0.5。スティーブは
      最も遅く 0.3 (Minecraft のスニーク速度 1.8m/s と同一)。未指定 = 不可。 */
  crawlFwd?: number;
  crawlBwd?: number;
  /** 最大落下速度の倍率 (マリオの落下速度 1.5 を 1.0 とした相対値) */
  fallSpeed: number;
  /** 急降下の倍率 (既定 1.6。リンクは本家通り 1.9)。カービィの 1.968 は本家の
      絶対値 (単位/F) であって倍率ではないため、誤って指定しないこと */
  fastFallMult?: number;
  jumpVel: number;
  doubleJumpVel: number;
  /** 空中ジャンプごとの上昇速度 (カービィのみ。1回目から逓減する) */
  doubleJumpVels?: number[];
  /** 短ジャンプの速度倍率 (既定 0.69。本家 FULL/SHORT 高さ比はキャラ別:
      DK 0.713 / Krool 0.640 / Steve 0.779 / Kazuya 0.816 / Yoshi 0.632、
      それ以外 0.69。JUMP_HEIGHTS 2026-11-15 §2) */
  shortJumpMult?: number;
  /** 重力の倍率 (1.0 = 1826。S-M1 で 2600→1826 に変更。旧コメントの 2600 は陳腐化)。本家の重力比に合わせる */
  gravity: number;
  /** 空中ジャンプの回数 (カービィは 5) */
  jumps: number;
  /** ジャンプスクワット (フレーム)。既定 3F。カズヤだけ 7F (UFD) */
  jumpSquatF?: number;
  /** ヒットラグ倍率 h (本家 §1: 技ごとの倍率。既定 1.0)。
      カズヤは 0.2〜0.6 倍 (SmashWiki ヒットラグ)。技ごとの値は未公表のため
      範囲の中間値 0.4 倍を全ワザに使う */
  hitlagMult?: number;
  /** 壁ジャンプができるか (本家: マリオ・ピカチュウ・フォックスのみ可) */
  canWallJump: boolean;
  /** 回避のフレームデータ (本家準拠) */
  dodges: { spot: DodgeFrames; rollFwd: DodgeFrames; rollBack: DodgeFrames; air: DodgeFrames };
  /** 方向別空中回避の総フレーム (本家 UFD 準拠。単位 F)。方向によって総Fが大きく
      違う (マリオ: 下 71F / 上 116F、無方向 52F)。未指定のキャラ (DK: UFD の
      該当行が取得できず未検証) は無方向の値を使う。 */
  airDodgeDirTotals?: { down: number; diagDown: number; side: number; diagUp: number; up: number };
  /** 回避の陳腐化 (本家 §5): 2 秒以内に回避を繰り返したときの総フレーム。
      空中回避の本家数値は未調査のため基礎値 +5F。無敵窓は前後 2F ずつ短くなる
      (エンジン側で計算)。 */
  dodgeStale: { spot: number; rollFwd: number; rollBack: number; air: number };
  /** 当たり判定の矩形サイズ (px、足元アンカー)。w = 横幅、h = 身長。 */
  w: number;
  h: number;
  /** シールドバブルのフル HP 時半径 (px。196Z3 1-1 P1。本家 shield_radius u
      から換算: (u - 0.45) × 5.6。u は CHAR_SIZES_GRABS §2-2 の SSBU 補正済み
      最大シールド半径 (DrakRoar: 真のサイズは表示より 0.4〜0.5u 小さい)。
      未指定時は w × 0.96 で近似する。196Z3 レポートの ×0.55 係数は
      DrakRoar の「0.4〜0.5u 小さい」の読み違いのため不採用 (詳細は
      round-fighter-196z3-2026-11-19-report.md §1)。 */
  shieldR?: number;
  /** 重着地のラグ (F。196Z3 5-1 P1。本家 landing_frame + 1。既定 4F。
      DrakRoar パラメータ表: 大多数 4F、範囲 3〜6F。キャラ別値は未確定の
      ため全キャラ既定 4F、確定したキャラから上書きする)。 */
  heavyLandingF?: number;
  /** つかみリーチ (中心間 px。CHAR_SIZES_GRABS §3-3: 立ち／ダッシュ／ピボットの
      最遠端を 5.83 px/u で換算した値 (2026-11-22: 旧 9.33 px/u は 112px からの
      循環値で誤りのため 0.625 倍に是正)。ピボットはエンジンに方向転換の状態が
      ないため未使用で参照用)。未指定のキャラは既定 112px。 */
  grabReach?: { stand: number; dash: number; pivot: number };
  /** しゃがみ時の実効身長係数 (本家: キャラ別 0.6〜0.78。未指定は 0.6 = 描画
      POSE_HEIGHT_FACTOR のしゃがみ係数と統一。2026-11-22 reach-size-stage P1-5)。
      クッパは本家通りほとんど低くならないため 0.78 (SmashWiki「Crouching」)。 */
  crouchHeightFactor?: number;
  /** ダッシュ時の実効身長係数 (未指定は 0.95 = 描画 POSE_HEIGHT_FACTOR の dash)。
      クルールは四つん這いで走るため 0.65 (SmashWiki「King K. Rool (SSBU)」)。
      2026-11-22 reach-size-stage P1-7。 */
  dashHeightFactor?: number;
  /** ダウンからの自動起き上がりまでの時間 (フレーム。S-DW1)。未指定は 220F (3.67 秒)。
      本家は全キャラ共通 220F (SmashWiki User:DrakRoar パラメータ表の down_frame)。
      旧 120F は誤りだった。downTimeF は個別上書き用の構造として残す */
  downTimeF?: number;
  /** 床起き上がり攻撃 (C-MA15)。仰向け (back) / うつ伏せ (front) 別。
      未指定は汎用 7%・総 45F・F16-25・無敵 25F */
  getupAttack?: { back: GetupAttackDef; front: GetupAttackDef };
  /** 床起き上がり攻撃のふっとび (F-NEW-9 / DK-NEW-12)。本家 BKB80/KBG48 → 比率法 baseKb 489 / growthKb 1.63・角度 48°。
      既存の getupAttack (back/front の窓・ダメージ) とは別フィールド (同名は重複キーになるため getupAttackKb とした)。
      未指定はエンジン既定 712/1.08・角度 33.7° */
  getupAttackKb?: { baseKb: number; growthKb: number; angleDeg: number };
  /** 転倒攻撃 (C-N6。本家: 全キャラ 5%・判定窓・総Fはキャラ別。
      フォックス F19–26・総 49F、マルス F20–30・総 50F、サムス F19–36・総 49F。
      未指定は汎用 5%・F19–26・総 49F) */
  tripAttack?: GetupAttackDef;
  /** 床起き上がりロールの無敵終了フレーム (本家: 仰向け/うつ伏せ × 前転/後転別)。
      開始は全キャラ 1F、全体は全キャラ 35F (エンジン側で固定)。
      SmashWiki User:DrakRoar/Getup_option_data。未指定は汎用 22F */
  getupRollIntang?: { back: { fwd: number; back: number }; front: { fwd: number; back: number } };
  /** 弱の連段 (C-MA11)。未指定は単発の弱定義のまま */
  jabChain?: { stages: JabStageDef[] };
  colors: { main: string; dark: string; light: string; accent: string; skin: string };
  /** カラーバリエーション (196F): 本家 SSBU のオルトコスチューム 8色。
      [0] は通常色 (colors と同じメイン色)。 */
  palettes: CharPalette[];
  /** 通常ワザの上書き (ダメージ・リーチ等)。指定しない項目は ATTACKS の既定値 */
  moves: Partial<Record<AttackKind, Partial<AttackDef>>>;
  specials: { neutral: SpecialDef; side: SpecialDef; up: SpecialDef; down: SpecialDef };
};

export const CHARACTERS: Record<CharacterId, CharacterDef> = {
  mario: {
    id: "mario", name: "マリオ", nameEn: "Mario", desc: "バランス型のオールラウンダー。ファイアボールで牽制し、スーパージャンプパンチで復帰。",
    // jumpVel は較正済み式値 (def÷0.9219 ≒ -874) に ×0.9219 を掛けて調整済み (C-2906-NEW320。GRAVITY=1683 への 5.375 基準統一に伴う再調整)。doubleJumpVel は S-2911-NEW205: 離散積分込みで本家二段ジャンプ高さ表 (R-NEW387) に一致するよう再較正。
    weight: 98, walkSpeed: 1.0, runSpeed: 1.5, dashSpeed: 1.65, traction: 1973, airSpeed: 1.03, airAccel: 1548, dashFrames: 10, fallSpeed: 1.0, jumpVel: -806, doubleJumpVel: -818, gravity: 1.0, jumps: 1,
    canWallJump: true,
    dodges: { spot: [20, 3, 17], rollFwd: [29, 4, 15], rollBack: [34, 5, 16], air: [52, 3, 29] },
    // S-M4 (2026-11-17・manifest 136): 方向別空中回避の総F (UFD)。スポット回避の
    // 総Fも本家値 20F に訂正 (旧 25F は誤り)。
    airDodgeDirTotals: { down: 71, diagDown: 77, side: 87, diagUp: 102, up: 116 },
    dodgeStale: { spot: 25, rollFwd: 35, rollBack: 41, air: 57 },
    w: 54, h: 78,
    shieldR: 51.8, // 盾半径 9.7u。(9.7-0.45)×5.6 (196Z3 1-1)。
    grabReach: { stand: 70, dash: 76, pivot: 105 },
    // 床起き上がり攻撃 (C-MA15。Dragdown): 仰向け 7% F19-25・総 45F、うつ伏せ 7% F16-22・総 45F。
    getupAttack: { back: { damage: 7, startF: 19, endF: 25, totalF: 45 }, front: { damage: 7, startF: 16, endF: 22, totalF: 45 } },
    // 床起き上がりロールの無敵終了F (Dragdown): 仰向け 前転 21F・後転 22F、うつ伏せ 前転 19F・後転 24F。
    getupRollIntang: { back: { fwd: 21, back: 22 }, front: { fwd: 19, back: 24 } },
    // 弱の連段 (C-MA11。UFD): 弱1 2.2% F2-3・総 19F (F5 から弱2へ)、弱2 1.7% F2-3・総 21F (F6 から弱3へ)、弱3 4.0% F3-4・総 33F。
    // 全段 桜井角度 361° (196Y。Kurogane Hammer の解説でマリオの弱1・弱2 は 361° と明記。弱3 も同角度)。
    // 弱1 の最先端 ID2 だけ 180°・Forward、BKB 15/KBG 20 → 比率法 104/0.32 (C-2806-NEW11。SmashWiki「Mario (SSBU)/Neutral attack/Hit 1」。tipFrom 70px (既定の reach+radius/2 = 49px は体接触距離の内側で根元が到達不能になるため明示。未較正の近似値。真の ID2 境界は UFD のヒットボックス座標が要る)。
    // 旧は角度未指定で、既定の打ち上げ (vy ≈ -190) が相手を空中に浮かせ、空気抵抗の弱い空中で
    // ~35px 漂わせて弱3 が空振りしていた (196K の押し出し 4.5px は副因)。361° なら低%は
    // ほぼ水平 (0°) に滑り、地上摩擦 (2400) で ~11px しか動かず弱3 が届く。
    jabChain: { stages: [{ damage: 2.2, startupF: 2, activeF: 2, recoveryF: 15, chainFromF: 5, baseKb: 204, growthKb: 0.31, angleDeg: 361, tip: 2.2, tipBaseKb: 104, tipGrowthKb: 0.32, angleTip: 180, tipFrom: 70 }, { damage: 1.7, startupF: 2, activeF: 2, recoveryF: 17, chainFromF: 6, baseKb: 204, growthKb: 0.28, angleDeg: 361 }, { damage: 4.0, startupF: 3, activeF: 2, recoveryF: 28, baseKb: 598, growthKb: 1.20, angleDeg: 361 }] },
    colors: { main: "#e52521", dark: "#8f130f", light: "#ff7a6e", accent: "#2563eb", skin: "#ffcf9e" },
    // カラー8色 (196F。SmashWiki オルトコスチューム準拠: 赤/黄(ワリオ)/茶(フォアマンスパイク)/青/緑(ルイージ)/黒/ピンク/白(ウェディング))。
    palettes: [{ name: "赤", filter: "", main: "#e52521" }, { name: "黄", filter: "hue-rotate(49deg)", main: "#ffd60a" }, { name: "茶", filter: "hue-rotate(27deg)", main: "#8d5524" }, { name: "青", filter: "hue-rotate(220deg)", main: "#2563eb" }, { name: "緑", filter: "hue-rotate(130deg)", main: "#2f9e44" }, { name: "黒", filter: "grayscale(1) brightness(0.45)", main: "#2b2b2b" }, { name: "ピンク", filter: "hue-rotate(339deg)", main: "#ff8fb3" }, { name: "白", filter: "grayscale(1) brightness(1.6)", main: "#f0f0f0" }],
    moves: {
      // 弱攻撃: 本家は 3 連ジャブ (2.2/1.7/4.0%、発生 2/2/3F、総 19/21/33F)。
      // 連段は jabChain (上のキャラ定義) で実装。ここの単発定義は崖上がり攻撃の
      // ジャブ流用と、連段を使わない場合のフォールバック (総 19F。jabChain 第1段と同じ 2.2%/2F/19F。138 で訂正)。
      jab: { damage: 2.2, baseKb: 204, growthKb: 0.31, angleDeg: 361, startup: fr(2), active: fr(2), recovery: fr(15) },
      // 強攻撃 (チルト): 方向を押しながら攻撃をタップで即発動。横強は中距離の牽制、
      // 上強は速い対空、下強は低い牽制。
      ftilt: { damage: 7, startup: fr(5), active: fr(3), recovery: fr(17), baseKb: 361, growthKb: 2.38, angleDeg: 361, lift: 120, reach: 42, radius: 32 }, // 本家: 7%・361°・BKB 55・KBG 70 → 比率法 361/2.38 (141式 543/1.57 は低%で過大評価のため比率法へ)
      utilt: { damage: 5.5, startup: fr(5), active: fr(7), recovery: fr(17), baseKb: 320, growthKb: 2.6, angleDeg: 96, lift: 220, reach: 30, radius: 38 }, // 持続 7F (C-MA10。本家 F5-11、総 29F)。196A: baseKb 320 (旧 220)。上強→空上のためヒットストゥンを ~17.8F→~25.5F に延長 (被害者 10.5% 時)。旧 220 では上強の総 29F に対しヒットストゥン 17.8F しかなく、マリオ行動可前に被害者が復帰・落下して空上が繋がらなかった。本家 BKB28/KBG130 (Kurogane Hammer) からの実ヒットストゥン ~22.5F に近い値。
      dtilt: { damage: 7, startup: fr(5), active: fr(3), recovery: fr(19), baseKb: 259, growthKb: 2.72, angleDeg: 80, lift: 80, reach: 40, radius: 30, tip: 5, tipFrom: 64, tipBaseKb: 268, tipGrowthKb: 2.12 }, // 近 7.0%・遠 5.0%・80°・BKB 35・KBG 80 → 比率法 近 259/2.72・遠 268/2.12 (M-2)。旧 baseKb 200/growthKb 2.4 は BKB 26/KBG 71 に相当し出典なしのため較正。angleDeg 80 は M-2b (旧は既定 33.7°)。tipFrom 64 は膝サークル到達 36px + 平均半幅 28px (下記)
      // ダッシュ攻撃: 本家は前半 8.0% (6-9F) / 後半 6.0% (10-25F)。後半は
      // ダッシュ攻撃: 前半 8% F6-9 / 後半 6% F10-25 を hits[] で実装済み
      // (C-2106-NEW5。旧コメントの「後半ダメージは未再現」は陳腐化)。
      dash: {shieldBonus: 1, damage: 8, angleDeg: 50, baseKb: 575, growthKb: 1.62, shieldstunMult: 1.875, startup: fr(6), active: fr(20), recovery: fr(11), hits: [{ damage: 8, startupF: 6, activeF: 4, angleDeg: 50, baseKb: 575, growthKb: 1.62, shieldstunMult: 1.875 }, { damage: 6, startupF: 10, activeF: 16, angleDeg: 48, baseKb: 563, growthKb: 0.91, shieldstunMult: 1.875 }] }, // 前半 8% F6-9 / 後半 6% F10-25 (S-M7。本家)。196Z3 5-3: 角度 50°/48°・BKB100/KBG43/30 → 比率法 575/1.62・563/0.91。シールドストゥン倍率 1.875 (Dragdown)
      fsmash: { effect: "flame", damage: 14.7, tip: 17.8, baseKb: 146, growthKb: 6.62, angleDeg: 361, reach: 40, radius: 30, startup: fr(15), active: fr(3), recovery: fr(29), tipBaseKb: 103, tipGrowthKb: 7.48 }, // 酸 14.7%・361°・BKB 25/KBG 105 → 比率法 146/6.62 (F9。旧 350/4.3 は未較正で中央撃墜が本家より ~24% 早かった)。甘 17.8% (BKB 25/KBG 99-101) は tip 機構でダメージだけでなく KB も変わる: 方向別 99/100/101 は1欄に収まらないため代表値 KBG 100 → 比率法 103/7.48 (C-2606-NEW6。99→104/7.40・101→103/7.55 で spread は baseKb ±1・growthKb ±0.08 と無視できる)。持続 3F (C-MA13。本家 F15-17、総 47F)
      usmash: { damage: 14, baseKb: 193, growthKb: 5.68, angleDeg: 83, lift: 260, startup: fr(9), active: fr(4), recovery: fr(26) }, // 本家: 14%・83°・BKB 32・KBG 94 → 比率法 193/5.68 (F9。旧 393/3.76 は旧バルーン時代の較正値で、実速換算では ~152% と遅すぎた。本家 ~112%)。持続 4F (C-MA13。本家 F9-12、総 39F)。頭部無敵 9-12F はエンジン側で実装
      dsmash: { damage: 10, baseKb: 330, growthKb: 4.53, angleDeg: 32, startup: fr(5), active: fr(2), recovery: fr(36), backDamage: 12, backFrames: [13, 13], backAngleDeg: 30, backGrowthKb: 5.29 }, // 前 F5-6・後ろ F14 のみ 12%・角度 30° (C-MA9。本家、総 43F)。backFrames は zoneFrame [実F-1, 実F-1]
      // 空中攻撃 (本家フレームデータ準拠): 空Nはセックスキック (判定が長く残る)、
      // 空前は 16F 発生・14%、空後は 6F 発生・10.5%、空上は 4F 発生・7%、
      // 空下は多段ヒット (メテオではない)。オートキャンセル窓あり。
      nair: { damage: 8, baseKb: 183, growthKb: 3.78, angleDeg: 361, startup: fr(3), active: fr(25), recovery: fr(17), landingLagF: 6, autocancel: [[1, 2], [39, Infinity]], hits: [{ damage: 8, startupF: 3, activeF: 3, baseKb: 183, growthKb: 3.78, angleDeg: 361 }, { damage: 5, startupF: 6, activeF: 22, baseKb: 152, growthKb: 2.38, angleDeg: 361 }] }, // 序盤 8% F3-5・後半 5% F6-27 (C-MA14。本家、総 45F)。C-2606-NEW8: 各段 361° (旧は角度未指定で既定 33.7°)
      // 空前: 序盤 12% F16 (非メテオ)、クリーン 14% F17-20 (メテオ)、終盤 10% F21 (C-MA8。本家 UFD、総 59F・着地隙 17F)。C-2606-NEW8: 序盤・終盤 361° (メテオ窓は spike のため対象外)。
      fair: { damage: 14, baseKb: 191, growthKb: 4.71, angleDeg: 361, reach: 30, radius: 26, startup: fr(16), active: fr(6), recovery: fr(37), landingLagF: 17, autocancel: [[1, 2], [43, Infinity]], hits: [{ damage: 12, startupF: 16, activeF: 1, baseKb: 198, growthKb: 4.23, angleDeg: 361 }, { damage: 14, startupF: 17, activeF: 4, spike: true, baseKb: 191, growthKb: 4.71 }, { damage: 10, startupF: 21, activeF: 1, baseKb: 156, growthKb: 3.63, angleDeg: 361 }] },
      bair: { damage: 10.5, baseKb: 120, growthKb: 5.01, angleDeg: 361, startup: fr(6), active: fr(5), recovery: fr(22), landingLagF: 6, autocancel: [[1, 5], [19, Infinity]], hits: [{ damage: 10.5, startupF: 6, activeF: 2, baseKb: 120, growthKb: 5.01, angleDeg: 361 }, { damage: 7, startupF: 8, activeF: 3, baseKb: 109, growthKb: 3.06, angleDeg: 361 }] }, // 序盤 10.5% F6-7・後半 7% F8-10 (C-MA14。本家、総 33F)。C-2606-NEW8: 各段 361° (旧は角度未指定で既定 33.7°)
      uair: { damage: 7, lift: 0, baseKb: 160, growthKb: 4.59, angleDeg: 75, startup: fr(4), active: fr(4), recovery: fr(22), landingLagF: 6, autocancel: [[17, Infinity]] }, // 持続 4F (C-MA14。本家 F4-7、総 30F)。2026-11-27 修正 (N-2706-NEW3): baseKb 200→160 へ戻す。本家 UFD は BKB 10/KBG 135 → 比率法 160/4.59。200 は KB 式の切片誤り (加算前%を加算後%と誤認) を補うための手調整で、式修正後は 160 が正しい (0% 打ち上げは式修正で ~44px を維持)。苦情ラウンドの 300→200・lift 220→0 はそのまま残す。プローブ probe-new3-new4-2026-11-27.cjs 参照。
      dair: { damage: 12.5, baseKb: 537, growthKb: 2.83, startup: fr(5), active: fr(18), recovery: fr(14), landingLagF: 15, autocancel: [[1, 4], [33, Infinity]], hits: [{ damage: 1.4, startupF: 5, activeF: 2, baseKb: 297, growthKb: 0.19, angleDeg: 94 }, { damage: 1.4, startupF: 7, activeF: 2, baseKb: 297, growthKb: 0.19, angleDeg: 94 }, { damage: 1.4, startupF: 9, activeF: 2, baseKb: 297, growthKb: 0.19, angleDeg: 94 }, { damage: 1.4, startupF: 11, activeF: 2, baseKb: 297, growthKb: 0.19, angleDeg: 94 }, { damage: 1.4, startupF: 13, activeF: 2, baseKb: 297, growthKb: 0.19, angleDeg: 94 }, { damage: 5.5, startupF: 23, activeF: 2, baseKb: 537, growthKb: 2.83, angleDeg: 75 }], landingHit: { damage: 2.0, radius: 60, fixedKb: 60, angleDeg: 361 } }, // 多段 1.4% (C-MA12。本家、合計 12.5%。C-2106-NEW4: 旧コメントの 1.3%/12.0% は誤りで、UFD は多段 1.4%・合計 12.5%)。C-2606-NEW8: 多段 94°・〆 75°・着地 361° (旧は角度未指定で既定 33.7°。landingHit.angleDeg は LandingHit 型に欄あり)
    },
    specials: {
      neutral: {shieldBonus: -2.5, effect: "flame", name: "ファイアボール", desc: "炎の玉を飛ばす", behavior: "fireball", damage: 5, baseKb: 200, growthKb: 2.0, lift: 60, startup: fr(17), active: fr(4), recovery: fr(28), reach: 34, radius: 26, projectile: "fireball", projSpeed: 540, projGravity: 120 }, // 遠は 4.0% (C-MA2: エンジン側で距離減衰)。寿命 71F・バウンド・ヒットラグ 0.6 はエンジン側で実装
      side: {shieldBonus: 4, name: "スーパーケープ", desc: "飛び道具を跳ね返す", behavior: "cape", damage: 7, baseKb: 260, growthKb: 2.6, lift: 120, startup: fr(12), active: fr(3), recovery: fr(20), reach: 46, radius: 40, fixedKb: 80, angleDeg: 110, reflectWindow: [9 / 60, 20 / 60], reflectDmgMult: 1.5, reflectSpeedMult: 1.0, reflectLifeMult: 0.75, reflectMaxDmg: 50 }, // 攻撃 F12-14・反射 F9-20 (C-MA3)、反射倍率 1.5/1.0/0.75・上限 50% (C-MA4)、固定ふっとび 80・角度 110° (C-MA5)。総 35F (UFD。旧 36F は 1F 長かった)。空中ストールはエンジン側 (C-MA6)
      up: { name: "スーパージャンプパンチ", desc: "上昇しながらコイン連打", behavior: "punchRise", damage: 11, baseKb: 300, growthKb: 3.4, lift: 320, startup: fr(3), active: fr(18), recovery: fr(17), landingLagF: 30, reach: 30, radius: 44, hits: [{ damage: 5.0, startupF: 3, activeF: 4, fixedKb: 160 }, { damage: 0.6, startupF: 7, activeF: 2, fixedKb: 180 }, { damage: 0.6, startupF: 9, activeF: 2, fixedKb: 180 }, { damage: 0.6, startupF: 11, activeF: 2, fixedKb: 170 }, { damage: 0.6, startupF: 13, activeF: 2, fixedKb: 110 }, { damage: 0.6, startupF: 15, activeF: 2, fixedKb: 110 }, { damage: 3.0, startupF: 17, activeF: 2 }] }, // 初段 160・多段 180/180/170/110/110 は固定ふっとび (C-MA7。Dragdown は多段に 180/170/110 の 3 値を挙げるため、5 段への割り当ては近似)。〆は通常ふっとび
      down: { name: "F.L.U.D.D.", desc: "ポンプの水で相手を押し出す", behavior: "fludd", damage: 0, baseKb: 0, growthKb: 0, lift: 0, startup: fr(2), active: fr(26), recovery: fr(20), reach: 120, radius: 40, fixedKb: 70 }, // C-MA1: 本家 SP の下Bはポンプ。ため最大 100F・ため入り 19F・総 48F/67F・水流は固定ふっとび 70。ため・発射フレームはエンジン側 (attackDefOf) で調整
    },
  },
  link: {
    id: "link", name: "リンク", nameEn: "Link", desc: "剣のリーチが長い重装戦士。弓・ブーメラン・爆弾の3つの飛び道具を持つ。",
    // jumpVel は較正済み式値 (def÷0.9219 ≒ -802) に ×0.9219 を掛けて調整済み (C-2906-NEW320。GRAVITY=1683 への 5.375 基準統一に伴う再調整)。doubleJumpVel は S-2911-NEW205: 離散積分込みで本家二段ジャンプ高さ表 (R-NEW387) に一致するよう再較正。
    weight: 104, walkSpeed: 1.06, runSpeed: 1.31, dashSpeed: 1.69, traction: 1411, fastFallMult: 1.9, airSpeed: 0.788, airAccel: 967, dashFrames: 12, fallSpeed: 1.067, jumpVel: -739, doubleJumpVel: -767, gravity: 1.1, jumps: 1,
    canWallJump: false,
    dodges: { spot: [21, 3, 17], rollFwd: [30, 4, 15], rollBack: [35, 5, 16], air: [49, 3, 30] },
    // S-M4 (2026-11-17・manifest 136): スポット回避の総Fを本家値 21F に訂正
    // (旧 26F は誤り)。無方向空中回避の無敵は UFD 3–30F (2026-11-18・manifest 172
    // で訂正。136 の「3–25F」は誤りだった。UFD Link ページで確認済み)。
    airDodgeDirTotals: { down: 69, diagDown: 74, side: 82, diagUp: 95, up: 108 },
    dodgeStale: { spot: 26, rollFwd: 36, rollBack: 42, air: 54 },
    w: 61, h: 93,
    shieldR: 58.5, // 盾半径 10.9u。(10.9-0.45)×5.6 (196Z3 1-1)。
    grabReach: { stand: 64, dash: 70, pivot: 96 },
    // 床起き上がり攻撃 (Dragdown): 仰向け 7% F17-22・総 45F、うつ伏せ 7% F17-22・総 45F。
    getupAttack: { back: { damage: 7, startF: 17, endF: 22, totalF: 45 }, front: { damage: 7, startF: 17, endF: 22, totalF: 45 } },
    getupAttackKb: { baseKb: 489, growthKb: 1.63, angleDeg: 48 }, // C-2906-NEW196: 床起き上がり攻撃 7%・BKB80/KBG48 → 比率法 489/1.63・48° (DK・フォックスと共通の全キャラ共通値。旧エンジン既定 712/1.08・33.7° は誤り)
    // 転倒攻撃 (C-2906-NEW195。本家 Dragdown: 5%・F19-29・総 49F・361°・BKB 60/KBG 50・無敵 1-7F。旧はエンジン既定 F19-26)。
    tripAttack: { damage: 5, startF: 19, endF: 29, totalF: 49 },
    // 床起き上がりロールの無敵終了F (Dragdown): 仰向け 前転 24F・後転 31F、うつ伏せ 前転 19F・後転 25F。
    getupRollIntang: { back: { fwd: 24, back: 31 }, front: { fwd: 19, back: 25 } },
    // 弱の連段 (S-M8。UFD): 弱1 3.0% F7-8・総 23F (F12 から弱2へ)、弱2 3.0% F5-6・総 25F (F8 から弱3へ)、弱3 4.0% F6-7・総 34F。弱3は BKB70/KBG70・角度 30° (C-L15。換算 442/1.59)。
    jabChain: { stages: [{ damage: 3.0, startupF: 7, activeF: 2, recoveryF: 14, chainFromF: 12, baseKb: 165, growthKb: 0.47, angleDeg: 361 }, { damage: 3.0, startupF: 5, activeF: 2, recoveryF: 18, chainFromF: 8, baseKb: 165, growthKb: 0.47, angleDeg: 361 }, { damage: 4.0, startupF: 6, activeF: 2, recoveryF: 26, baseKb: 460, growthKb: 1.59, angleDeg: 30 }] }, // C-2706-NEW4: 弱1・弱2 は 361° (本家 361°/180° のうち 361° を代表値とする。180° のヒットボックスは単一角度欄では表現できないため未表現)
    colors: { main: "#2f9e44", dark: "#1b5e20", light: "#8ce99a", accent: "#b08968", skin: "#ffcf9e" },
    // カラー8色 (196F。SmashWiki 準拠: 緑(クラシック)/青(チャンピオン)/赤(ハイリアン)/灰(鬼神)/藍(近衛)/ティール(トワイライト)/白(スカイウォード)/黒(ダークリンク))。
    palettes: [{ name: "緑", filter: "", main: "#2f9e44" }, { name: "青", filter: "hue-rotate(90deg)", main: "#2563eb" }, { name: "赤", filter: "hue-rotate(230deg)", main: "#e52521" }, { name: "灰", filter: "grayscale(1) brightness(0.85)", main: "#9aa0a6" }, { name: "藍", filter: "hue-rotate(109deg)", main: "#3d3d8f" }, { name: "ティール", filter: "hue-rotate(44deg)", main: "#0f766e" }, { name: "白", filter: "grayscale(1) brightness(1.6)", main: "#f0f0f0" }, { name: "黒", filter: "grayscale(1) brightness(0.45)", main: "#2b2b2b" }],
    moves: {
      // 弱攻撃: 本家は 3 連ジャブ (3.0/3.0/4.0%、発生 7/5/6F、総 23/25/34F)。
      // 連段は jabChain (上のキャラ定義) で実装。ここの単発定義はフォールバック。
      jab: { effect: "slash", damage: 3, baseKb: 165, growthKb: 0.47, angleDeg: 361, reach: 40, startup: fr(7), active: fr(2), recovery: fr(14) },
      // 強攻撃: 剣のリーチが長い分、発生は遅め・威力は高め。
      ftilt: { effect: "slash", damage: 13, startup: fr(15), active: fr(5), recovery: fr(19), baseKb: 331, growthKb: 4.65, angleDeg: 361, lift: 120, reach: 56, radius: 32 }, // 本家: 13%・361°・BKB 55・KBG 82 → 比率法 331/4.65。持続 F15-19 (5F)・総 39F (C-L14)
      utilt: { effect: "slash", damage: 11, startup: fr(8), active: fr(5), recovery: fr(22), baseKb: 240, growthKb: 2.8, angleDeg: 95, lift: 220, reach: 40, radius: 38 }, // 持続 F8-12 (5F)・総 35F (C-L14)。C-2706-NEW3: 95° (本家 95°/85° のうち 95° を代表値とする。85° は単一角度欄では未表現)
      dtilt: { effect: "slash", damage: 9, startup: fr(10), active: fr(2), recovery: fr(18), baseKb: 220, growthKb: 2.6, angleDeg: 85, lift: 80, reach: 48, radius: 30 }, // 持続 F10-11 (2F)・総 30F (C-L14)。C-2706-NEW3: 85° (本家 BK90/KS30)
      // ダッシュ攻撃: 本家は先端 14.0% / 中間 13.0% / 根元 12.0% (20-23F)。角度は
      // 先端 45° / 中間 50° / 根元 55°。tip の仕組みで 2 区域のみ表現 (近 13% / 遠 14%。根元 12% は近似で 13%)。角度は中間の 50° を代表値とする (C-L15)。
      // (C-NEW-30: 根元 12% は 3 区域目のため tip 機構では表現不可。現状維持)
      dash: {effect: "slash", damage: 13, tip: 14, angleDeg: 50, baseKb: 536, growthKb: 4.82, shieldstunMult: 1.4, startup: fr(20), active: fr(4), recovery: fr(32) }, // 判定 [20-24]→[20-23] (S-M7。本家)。総 56F 維持。196Z3 5-3: 中間 13%・50°・BKB85/KBG85 → 直接較正 (kbDirect) 536/4.82 (旧 KBG77 は根元 12% 部位の値で誤り。先端 14%・45°・BKB70/KBG85 → 456/5.14 は tip 共有のため def は中間値)。シールドストゥン倍率 1.4 (Dragdown) S-2911-NEW146: DA の +1 を外す (本家 Shield damage 表では DA は 0)。
      // 前スマッシュ: 本家は 2 段攻撃。1 段目 7.0% (刃) / 14.0% (先端) F17-18・総 50F、
      // F22 から再押しで 2 段目 13.0% (遠) / 12.0% (近) F10-11 (2段目開始から)・総 60F。
      // 2段目は requiresPress (再押し時のみ。engine 側で F22-31 の再押しを検出)。
      // 1段目のみなら totalOverride で総 50F。2段目ありは総 82F (エンジン totalOverride 82/60。C-2906-NEW179。旧「総 60F」は 2段目単体の総Fを全体に誤用。本家 2段目あり総 82F)。角度は 1段目 69°/361°/60°
      // (先端 361° は段別 angleTip で反映。60° は内側部位で未表現)・2段目 48° (段別 angleDeg)。C-2906-NEW184: 先端 KB (1段目 14% BK30/KS100 → 182/6.04、2段目 13% BK85/KS89 → 502/5.04)。
      // ソードビーム (0% 時のみ。ためで 5〜13%・寿命 32〜40F・初速 2.4〜3.4単位/F) は engine 側で生成 (C-L6)。
      fsmash: { effect: "slash", damage: 20, baseKb: 360, growthKb: 4.2, reach: 62, radius: 34, startup: fr(17), active: fr(12), recovery: fr(31), hits: [{ damage: 7.0, tip: 14, startupF: 17, activeF: 2, baseKb: 264, growthKb: 0.41, angleDeg: 69, angleTip: 361, tipBaseKb: 182, tipGrowthKb: 6.04 }, { damage: 12.0, tip: 13, startupF: 32, activeF: 2, angleDeg: 48, requiresPress: true, tipBaseKb: 502, tipGrowthKb: 5.04 }] },
      usmash: { effect: "slash", damage: 18, baseKb: 350, lift: 260, startup: fr(10), active: fr(36), recovery: fr(31), hits: [ { damage: 4.0, startupF: 10, activeF: 6, fixedKb: 55, hitstunMod: 3, lift: 0, angleDeg: 105 },  { damage: 3.0, startupF: 25, activeF: 6, fixedKb: 55, hitstunMod: 3, lift: 0, angleDeg: 105 }, { damage: 9.0, tip: 11, startupF: 41, activeF: 5, angleDeg: 80, baseKb: 413, growthKb: 4.72, tipBaseKb: 384, tipGrowthKb: 4.96 }] }, // 1-2段目: F10-15・F25-30 (6F化)・固定KB 55 (C-L8。FKB 55/38/28 は部位別 (剣/腕/体) のため代表値 55)。1-2段目は lift 0・角度 105° で相手を真上に打ち上げ、その場に留める (旧は角度なしで前方へ飛ばし、2段目が届かなかった)。C-2706-NEW7: 1・2段目の本家角度は 105°/115°/107° (FKV55/38/28。今回の調査で入手済みのため「未入手」は陳腐化)。単一段では 105° を代表値とする (115°・107° は部位別ヒットボックスのため単一角度欄では未表現)。真上に打ち上げることで多段が繋がる。3段目: 剣 11.0% / 腕 10.0% / 体 9.0% (tip で 2 区域。腕 10% は未表現)。角度 80° (本家 80°/90° のうち 80° を代表値とする。90° は単一角度欄では未表現)・BKB 60／KBG 96 → 比率法 413／4.72 (根元 9%。C-2906-NEW184: 先端 11% は BK60/KS101 → tipBaseKb 384/tipGrowthKb 4.96。旧コメントの KS 96 は先端の誤りで 101 が正しい。なお根元 413/4.72 は 60/96 から比率法で再現できず (9%→399/3.99、11%→382/4.71)。根元値は変更せず要フォローアップ)。1-2段のヒットストゥン補正 +3F (S-HM1。本家 Hitstun 表)
      dsmash: { effect: "slash", damage: 16, tip: 17, tipBaseKb: 203, tipGrowthKb: 6.32, baseKb: 340, growthKb: 5.98, angleDeg: 78, startup: fr(12), active: fr(2), recovery: fr(42), backDamage: 11, backBaseKb: 474, backFrames: [23, 24], backTip: 12, backAngleDeg: 30, backGrowthKb: 3.33 }, // 前 中間 16% / 先端 17% / 体 14% (F12-13・78°。tip で 2 区域。体 14% は未表現) / 後ろ 剣 12% / 腕 11% / 体 10% (F24-25・30°セミスパイク。backDamage 11 + backTip 12。体 10% は未表現)。backFrames [23, 24] は zoneFrame (実F24-25。C-NEW-29。旧 [23, 25] は実F26 まで含んでいた)。(C-L7。本家 Dragdown/UFD)。C-2906-NEW184: 先端 17% BK40/KS88 → tipBaseKb 203/tipGrowthKb 6.32。C-2906-NEW185: 後ろ baseKb 474 を追加 (後ろ BK80/KS63。backGrowthKb 3.33 は KS63 を先端 12% で換算した値と一致するため変更なし。後ろ 11% (腕) で換算すると 480/3.09 になるが、単一欄のため先端 12% 基準を採用)
      // 空中攻撃 (本家フレームデータ準拠): 空Nはセックスキック、下空中は剣を下へ
      // 突き刺すメテオ (18%)。ジャンプが低く落下が速い = 復帰は弱め (本家通り)。
      nair: { effect: "slash", damage: 11, baseKb: 169, growthKb: 4.91, angleDeg: 361, startup: fr(7), active: fr(25), recovery: fr(6), landingLagF: 6, autocancel: [[1, 3], [36, Infinity]], tipFrom: 50, hits: [{ damage: 9, tip: 11, startupF: 7, activeF: 2, baseKb: 169, growthKb: 4.91, angleDeg: 361, tipBaseKb: 169, tipGrowthKb: 4.91 }, { damage: 6, startupF: 9, activeF: 23, baseKb: 167, growthKb: 3.02, angleDeg: 361 }] }, // 196A: 11% F7-8 / 6% F9-31 (UFD。旧は 11% 一律)。C-NEW-30: クリーン 足 11% / 脚 9% (tip で再現。tipFrom 50 はマルス横強・セフィロス空後と同値の暫定。プローブ較正が望ましい)。C-2906-NEW184: 先端 11% BK22/KS100 → tipBaseKb 169/tipGrowthKb 4.91 を追加 (根元値と同値。旧「KB 分割は未確認のため tipBaseKb は未指定」は陳腐化)
      fair: { effect: "slash", damage: 18, angleDeg: 43, reach: 56, startup: fr(16), active: fr(11), recovery: fr(24), landingLagF: 11, autocancel: [[53, Infinity]], hits: [{ damage: 8.0, startupF: 16, activeF: 2, baseKb: 193, growthKb: 1.06, angleDeg: 43, groundAngleDeg: 43, airAngleDeg: 367, carry: true }, { damage: 10.0, startupF: 24, activeF: 2, baseKb: 345, growthKb: 5.44, angleDeg: 44 }] }, // 1段目 8.0% は BKB31/KBG28 → 換算 193/1.06 (C-L15)。2段目へ繋ぎやすくするため弱めに。C-2706-NEW1/NEW2: 1段目 43° (本家: 地上 43°/47°・空中 367°(オートリンク)/38°。C-2906-NEW1: 地上は 43° を代表値、空中は 367° + carry で 2段目へ繋げる。47°/38° は ID 別バリエーションのため代表値で近似)・2段目 44°・BK43/KBG120 → 比率法 345/5.44 (タスク文の「baseKb 43・growthKb 120」は本家 BK/KBG 値そのもので、エンジン単位への換算が必要なため比率法を適用。43/120 を直値で入れると KB 式 (baseKb + 蓄積% × growthKb) で growthKb 120 が暴走するため採用しない。詳細は Team A 報告書参照)
      bair: { effect: "slash", damage: 12, baseKb: 329, growthKb: 3.33, angleDeg: 73, reach: 52, startup: fr(6), active: fr(12), recovery: fr(12), landingLagF: 6, autocancel: [[29, Infinity]], hits: [{ damage: 5.0, startupF: 6, activeF: 3, fixedKb: 50, groundFixedKb: 50, airFixedKb: 36, angleDeg: 73 }, { damage: 7.0, startupF: 15, activeF: 3, baseKb: 329, growthKb: 3.33, angleDeg: 361 }] }, // 1段目 5.0% は固定ふっとび FKB50/36 (C-L15。C-2906-NEW2: 地上 50・空中 36 を groundFixedKb/airFixedKb で分離。fixedKb 50 は地上既定値として残す)。C-2706-NEW1: 1段目 73° (本家 73°/70°/66° のうち 73° を代表値。FKV50/36)・2段目 361° (BK45/KS98)
      uair: { effect: "slash", damage: 15, baseKb: 130, growthKb: 5.97, angleDeg: 85, lift: 220, startup: fr(11), active: fr(30), recovery: fr(18), landingLagF: 14, autocancel: [[1, 10], [43, Infinity]], hits: [{ damage: 15, startupF: 11, activeF: 3, baseKb: 130, growthKb: 5.97, angleDeg: 85 }, { damage: 13, startupF: 14, activeF: 27, baseKb: 123, growthKb: 4.99 }] }, // 196A: 15% F11-13 / 13% F14-40 (UFD。旧は 15% 一律)
      dair: { effect: "slash", damage: 18, baseKb: 137, growthKb: 6.04, startup: fr(14), active: fr(51), recovery: fr(14), landingLagF: 19, autocancel: [[1, 9], [65, Infinity]], spike: true, hits: [{ damage: 18, startupF: 14, activeF: 6, spike: true, spikeGroundAngleDeg: 60, baseKb: 137, growthKb: 6.04 }, { damage: 15, startupF: 20, activeF: 45, spike: false, angleDeg: 60, baseKb: 170, growthKb: 5.14 }] }, // クリーン 18% F14-19 メテオ (地上の被害者は 60°。C-NEW-2) / 後半 15% F20-64 角度 60° (C-L10。メテオは前半のみ)。C-2706-NEW5: ポゴ再ヒットを実装 (ポゴ 11%・65°・BK50/KS80 → 比率法 344/3.93。ヒット時 (急降下なし) に vy -465px/s (1.33u/F) へ跳ね返り、30F後に判定が再出現し、最大 3ヒット。エンジン側の ActiveAttack.pogoHits/pogoRearmAt で管理)
    },
    specials: {
      neutral: { name: "弓矢", desc: "速い矢を放つ", behavior: "arrow", damage: 4, baseKb: 220, growthKb: 2.4, angleDeg: 361, lift: 80, startup: fr(16), active: fr(3), recovery: fr(25), reach: 34, radius: 8, projectile: "arrow", projSpeed: 950, projGravity: 60 }, // ため矢 (C-L3。本家: 4〜12%・速度 950〜3500px/s・発生 16〜52F・総 44〜80F。矢の寿命 46F・判定半径 8px。ためはエンジン側で実装)。C-2706-NEW6: 桜井角度 361° (本家 BK10/KS71)。ダメージは UFD 値 4% を維持し SW 値 5% にはしない (出典衝突のため)
      side: {shieldBonus: -4, name: "ブーメラン", desc: "投げると戻ってくる", behavior: "boomerang", damage: 8, baseKb: 240, growthKb: 2.6, angleDeg: 70, lift: 100, startup: fr(27), active: fr(4), recovery: fr(14), reach: 34, radius: 23, projectile: "boomerang", projSpeed: 640, projGravity: 0 }, // クリーン 8%・後半 6%・戻り 3%。スマッシュ投げ 9.6%・1個制限・キャッチ 9F はエンジン側で実装 (C-L1)。C-2706-NEW6: 70° (本家。クリーン 8% 70°・戻り 3% 70°。後半 6% の 65° は段別角度欄がないため未表現)
      up: { effect: "slash", name: "回転斬り", desc: "地上はその場で回転、空中は上昇斬り", behavior: "spinAttack", damage: 14, baseKb: 320, growthKb: 3.6, lift: 300, startup: fr(7), active: fr(33), recovery: fr(36), landingLagF: 30, reach: 32, radius: 48, tipFrom: 65, hits: [{ damage: 14, tip: 11.2, startupF: 7, activeF: 2, baseKb: 88, growthKb: 0.27, carry: true, angleDeg: 45, group: "spin1" }, { damage: 14, tip: 11.2, startupF: 7, activeF: 2, baseKb: 88, growthKb: 0.27, carry: true, angleDeg: 45, group: "spin1", hitDir: "back" }, { damage: 12, tip: 9.6, startupF: 9, activeF: 5, baseKb: 81, growthKb: 0.23, carry: true, angleDeg: 43, group: "spin2" }, { damage: 12, tip: 9.6, startupF: 9, activeF: 5, baseKb: 81, growthKb: 0.23, carry: true, angleDeg: 43, group: "spin2", hitDir: "back" }, { damage: 9, tip: 7.2, startupF: 14, activeF: 10, baseKb: 81, growthKb: 0.17, carry: true, angleDeg: 43, group: "spin3" }, { damage: 9, tip: 7.2, startupF: 14, activeF: 10, baseKb: 81, growthKb: 0.17, carry: true, angleDeg: 43, group: "spin3", hitDir: "back" }, { damage: 7, tip: 5.6, startupF: 24, activeF: 16, baseKb: 176, growthKb: 2.79, carry: false, angleDeg: 361, group: "spin4" }, { damage: 7, tip: 5.6, startupF: 24, activeF: 16, baseKb: 176, growthKb: 2.79, carry: false, angleDeg: 361, group: "spin4", hitDir: "back" }] }, // 地上は減衰 14->12->9->7% (F7-8/9-13/14-23/24-39)。C-NEW-30: 各段に先端 11.2/9.6/7.2/5.6% を tip で追加 (刀身/先端)。U-P0-5: tipFrom 65 (身体押し出しの最短 57.5px を刃に。既定 56 だと刃が到達不能)。C-2906-NEW414: 地上版の角度を本家値 45°/43°/43°/桜井角 361° に是正 (旧 367°/367°/367°/69° は多段を繋げるための回避策だった。旧コメントの「83°」は空中版の角度で地上版の文脈では不正確)。1〜3 段目の carry: true は運びのため維持。ただし具体角度では carry が上書きされず (S-2203 ゲート)、Plan A (角度のみ・本家 KB) では被害者が吹き飛んで合計 23.6% 止まりだったため、設計の Plan B で 1〜3 段目の KB を較正した (baseKb は比率法値の 0.25 倍、growthKb は 0.05 倍: 88/0.27・81/0.23・81/0.17。高%でも全段接続させるため growthKb はさらに抑えた。本家 BKB/KBG 60/88・52/88・48/84 の比率法値 350/5.32・325/4.65・324/3.49 を崩す較正値。baseKb 0.28 倍では 3 段止まり 33.2%、上記較正で 0/50/100% とも全 4 段接続し先端減衰込み合計 38.8% をプローブ実測) ＋各段に後ろ段を追加 (C-NEW-38 の同窓ペア段。前後で同じ group のため同一相手に二重ヒットしない)。ため (最大 60F・最大 1.6倍で 22.4%) はエンジン側で実装 (C-L4)。C-2906-NEW184/NEW186: 地上版の各段に baseKb/growthKb を追加 (本家 BKB/KBG 60/88・52/88・48/84・20/82 → 比率法 350/5.32・325/4.65・324/3.49・176/2.79。旧は全段 top-level 320/3.6。1〜3 段目は NEW414 Plan B 較正で変更済み、上記参照)。空中版は attackDefOf で分離 (S-M9。初段 4% / 多段 2% / 最終 4%、総 91F。C-2906-NEW180。旧「総 79F」は誤り。SmashWiki Animation length 91)
      down: { name: "爆弾", desc: "爆弾を投げる。もう一度下Bで起爆", behavior: "bomb", damage: 7, baseKb: 427, growthKb: 3.91, angleDeg: 52, lift: 200, startup: fr(17), active: fr(4), recovery: fr(18), reach: 34, radius: 30, hitRadius: 11, projectile: "bomb", projSpeed: 420, projGravity: 900 }, // リモートボム (C-L2。本家: 手動起爆・爆発 30秒後・持ち主にも当たる・爆風半径 約75px (C-2906-NEW419: 14.0u×5.375px/u)・接触判定半径 11px (C-2906-NEW420: 2.0u×5.375。radius 30 は描画半径)・投げヒット 1%。発生 17F (爆発 F12-13)・総 39F。旧 44F は 5F 長かった)。C-2706-NEW6: 爆発 52° (本家 BK60/KS115 → 比率法 427/3.91。C-2906-NEW418。旧 300/3.2 は約 BK40/KBG94 相当で不足していた)。投げヒット 1% はエンジン側で 361° 固定のまま
    },
  },
  pikachu: {
    id: "pikachu", name: "ピカチュウ", nameEn: "Pikachu", desc: "素早く軽い電気ネズミ。でんきショックで牽制し、そらをとぶで自在に復帰。",
    // jumpVel は較正済み式値 (def÷0.9219 ≒ -902) に ×0.9219 を掛けて調整済み (C-2906-NEW320。GRAVITY=1683 への 5.375 基準統一に伴う再調整)。doubleJumpVel は S-2911-NEW205: 離散積分込みで本家二段ジャンプ高さ表 (R-NEW387) に一致するよう再較正。
    weight: 79, walkSpeed: 1.11, runSpeed: 1.74, dashSpeed: 1.69, traction: 2130, airSpeed: 0.816, airAccel: 1742, dashFrames: 13, crawlFwd: 0.7, crawlBwd: 0.5, fallSpeed: 1.033, jumpVel: -832, doubleJumpVel: -844, gravity: 1.09, jumps: 1,
    canWallJump: true,
    dodges: { spot: [19, 3, 16], rollFwd: [28, 4, 14], rollBack: [33, 4, 15], air: [50, 2, 26] },
    // S-M4 (2026-11-17・manifest 136): スポット回避の総Fを本家値 19F に訂正 (旧 24F は誤り)。
    airDodgeDirTotals: { down: 69, diagDown: 76, side: 85, diagUp: 97, up: 109 },
    dodgeStale: { spot: 24, rollFwd: 34, rollBack: 40, air: 55 },
    w: 49, h: 52,
    shieldR: 46.4, // 盾半径 8.736u。(8.736-0.45)×5.6 (196Z3 1-1)。
    grabReach: { stand: 69, dash: 67, pivot: 92 },
    // 床起き上がり攻撃 (Dragdown): 仰向け 7% F16-22・総 45F、うつ伏せ 7% F16-22・総 45F。
    getupAttack: { back: { damage: 7, startF: 16, endF: 22, totalF: 45 }, front: { damage: 7, startF: 16, endF: 22, totalF: 45 } },
    // 床起き上がりロールの無敵終了F (Dragdown): 仰向け 前転 14F・後転 19F、うつ伏せ 前転 19F・後転 19F。
    getupRollIntang: { back: { fwd: 14, back: 19 }, front: { fwd: 19, back: 19 } },
    // 弱の連段 (S-M8。UFD): 弱1 1.4% F2-3・総 17F (F7 から弱2へ)、弱2 1.2%
    // F2-3・総 17F。C-2706-NEW12: 本家は 1 回の弱に近 1.4% / 中 1.2% /
    // 遠 1.0% の 3 区域 (SW「Pikachu (SSBU)/Neutral attack」ID 0/1/2。
    // 近 BK12/KS20・中 BK12/KS20・遠 BK18/KS30、角度はすべて 0°)。
    // 3 区域は距離によるため jabChain の 3 段目 (連打ステップ) にはせず、
    // 1 段目を NEW18 3ゾーン (段別) で実装する (damage は中間の 1.2%。
    // rootDamage 1.4% / tip 1.0%、KB は比率法で近 88/0.26・中 88/0.24・遠 132/0.34)。
    // 区域の境界は本家ヒットボックスの遠端 (近端距離 E で 59.5px・73.5px。
    // 1u=5.83px) をエンジンの弱到達 (E 最大 64px) に線形圧縮して
    // E'=44.4/52.4px、キャラ平均半幅 33px を足して中心間距離 rootFrom 77 / tipFrom 85。
    // 2段目も 1段目と同じ 3ゾーン (C-2806-NEW14。ピカチュウの弱は単一のループ式ジャブのため毎回同じ距離別区域。旧「2段目は未調査のため単一」は誤りのため訂正)。
    jabChain: { stages: [{ damage: 1.2, rootDamage: 1.4, rootBaseKb: 88, rootGrowthKb: 0.26, rootFrom: 77, tip: 1.0, tipBaseKb: 132, tipGrowthKb: 0.34, tipFrom: 85, electricAllZones: true, startupF: 2, activeF: 2, recoveryF: 13, chainFromF: 7, loop: true, baseKb: 88, growthKb: 0.24, angleDeg: 0 }] }, // C-2906-NEW539: 単発ループ型 (フィニッシャーなし)。F7から自分自身へ無制限反復、長押しでも反復 (エンジン側)
    colors: { main: "#ffd60a", dark: "#b89b00", light: "#fff3a3", accent: "#ff6b6b", skin: "#ffd60a" },
    // カラー8色 (196F。本家は主に帽子の色違い。体色の hue-rotate は近似)。
    palettes: [{ name: "黄", filter: "", main: "#ffd60a" }, { name: "赤", filter: "hue-rotate(311deg)", main: "#e52521" }, { name: "青", filter: "hue-rotate(171deg)", main: "#2563eb" }, { name: "緑", filter: "hue-rotate(81deg)", main: "#2f9e44" }, { name: "オレンジ", filter: "hue-rotate(341deg)", main: "#f08c21" }, { name: "紫", filter: "hue-rotate(212deg)", main: "#7c3aed" }, { name: "白", filter: "grayscale(1) brightness(1.6)", main: "#f0f0f0" }, { name: "黒", filter: "grayscale(1) brightness(0.45)", main: "#2b2b2b" }],
    moves: {
      // 弱攻撃: 本家は 1 回の弱に近 1.4% / 中 1.2% / 遠 1.0% (発生 2F /
      // 総 17F。SW)。連段は jabChain で実装。1段目は NEW18 3ゾーン (段別) で
      // 距離別ダメージ (C-2706-NEW12。damage は中間の 1.2%)。
      jab: { damage: 1.4, baseKb: 88, growthKb: 0.26, angleDeg: 0, startup: fr(2), active: fr(2), recovery: fr(13), electric: true },
      // 強攻撃: 小柄で素早い。トラクションは仕様書に記載がないため本家 Wiki 準拠の推定値 (0.11)。
      ftilt: { damage: 9, startup: fr(6), active: fr(3), recovery: fr(20), baseKb: 147, growthKb: 4.16, angleDeg: 361, lift: 120, reach: 40, radius: 30, electric: true, angleUpDamage: 10, angleUpBaseKb: 139, angleUpGrowthKb: 4.53, angleDownDamage: 8, angleDownBaseKb: 155, angleDownGrowthKb: 3.78, angleDownSemiSpike: true }, // C-2906-NEW540: 下角度はセミスパイク (SmashWiki。正確な角度未確認のためエンジンのセミスパイク15°), // 本家: 正面 9%・上 10%・下 8%・361°・BKB 15・KBG 100 → 比率法 正面 147/4.16・上 139/4.53・下 155/3.78 (P-1)。旧 baseKb 176 は BKB 20 に相当し誤りだったため訂正
      utilt: { damage: 5, startup: fr(7), active: fr(7), recovery: fr(12), baseKb: 360, growthKb: 3.17, angleDeg: 105, lift: 220, reach: 30, radius: 36, electric: true, tip: 5, tipBaseKb: 360, tipGrowthKb: 3.17, angleTip: 110, tipFrom: 60, rootDamage: 5, rootBaseKb: 331, rootGrowthKb: 3.17, rootFrom: 45 }, // C-2806-NEW12: 先端 110°・BKB 45/KBG 120 → 比率法 360/3.17 (根元 105°・BKB 40、中間 105°・BKB 45。SmashWiki「Pikachu (SSBU)/Up tilt」。tipFrom 60px (既定の reach+radius/2 = 48px は到達範囲の下限付近でほぼ全ヒットが先端になるため明示。未較正の近似値。真の tail4 境界は UFD のヒットボックス座標が要る)
      dtilt: { damage: 6, startup: fr(7), active: fr(2), recovery: fr(9), baseKb: 150, growthKb: 3.02, angleDeg: 361, lift: 80, reach: 38, radius: 30, electric: true, tripChance: 0.3 }, // C-2906-NEW542: 低%で転倒 (SmashWiki)。率30%はSSB4/SSBBの値でSSBU未確認の暫定
      // ダッシュ攻撃: 本家は前半 11% / 後半 6% (発生 6F / 総 35F)。代表値 (前半) 11%。
      dash: {damage: 11, angleDeg: 60, baseKb: 458, growthKb: 4.32, shieldstunMult: 1.8, startup: fr(6), active: fr(7), recovery: fr(22), electric: true, hits: [{ damage: 11, startupF: 6, activeF: 3, angleDeg: 60, baseKb: 458, growthKb: 4.32, shieldstunMult: 1.8 }, { damage: 6, startupF: 9, activeF: 4, angleDeg: 70, baseKb: 582, growthKb: 1.51, shieldstunMult: 1.8 }] }, // 前半 11% F6-8 / 後半 6% F9-12 (S-M7。本家)。196Z3 5-3: 角度 60°/70°・BKB70/KBG88・BKB100/KBG50 → 比率法 458/4.32・582/1.51。シールドストゥン倍率 1.75 (Dragdown) S-2911-NEW146: DA の +1 を外す (本家 Shield damage 表では DA は 0)。
      fsmash: { damage: 18, baseKb: 252, growthKb: 5.67, angleDeg: 45, startup: fr(15), active: fr(15), recovery: fr(23), electric: true, tipFrom: 90, rootFrom: 65, hits: [{ damage: 15, startupF: 15, activeF: 2, baseKb: 283, growthKb: 4.69, angleDeg: 45 }, { damage: 18, startupF: 17, activeF: 3, baseKb: 252, growthKb: 5.67, angleDeg: 45, tip: 12, tipBaseKb: 262, tipGrowthKb: 5.39, rootDamage: 15, rootBaseKb: 283, rootGrowthKb: 4.69 }, { damage: 12, startupF: 20, activeF: 10, baseKb: 262, growthKb: 5.39, angleDeg: 45 }] }, // 前半 15% F15-16 / クリーン 18% F17-19 / 後半 12% F20-29 (UFD。hits で実装済み)
      usmash: { damage: 14, baseKb: 330, growthKb: 5.38, lift: 280, startup: fr(10), active: fr(8), recovery: fr(26), electric: true, hitDir: "up", tipFrom: 60, hits: [{ damage: 14, tip: 13, startupF: 10, activeF: 3, baseKb: 330, growthKb: 5.38, angleDeg: 87 }, { damage: 11, tip: 11, tipBaseKb: 97, tipGrowthKb: 4.42, startupF: 13, activeF: 2, baseKb: 210, growthKb: 4.42, angleDeg: 85 }, { damage: 7, startupF: 15, activeF: 3, baseKb: 348, growthKb: 1.63, angleDeg: 80 }] }, // F10-12 は胴体 14% / 尻尾 13% (C-0506-NEW4: 1段目に tip: 13)。2段目 11% F13-14 / 3段目 7% F15-17 は時間窓で実装済み。2段目に tip: 11・tipBaseKb 97/tipGrowthKb 4.42 (C-2806-NEW15: 中段の尻尾先端 tail4 だけ BKB 10 → 比率法 97/4.42。1段目の tip: 13 と同型)。hitDir "up" + tipFrom 60 はガノンドロフ上スマと同型 (地上隣接は近、頭上は遠)。138: 代表値を 11%→14% に訂正 (MOVE_ASSIGN P0-7)
      dsmash: { damage: 13, baseKb: 472, growthKb: 3.63, startup: fr(8), active: fr(16), recovery: fr(41), electric: true, hits: [{ damage: 2.0, startupF: 8, activeF: 2, baseKb: 397, growthKb: 0.45, group: "pikaDsmash1", angleDeg: 178 }, { damage: 2.0, startupF: 8, activeF: 2, baseKb: 397, growthKb: 0.45, group: "pikaDsmash1", angleDeg: 178, hitDir: "back" }, { damage: 2.0, startupF: 8, activeF: 2, baseKb: 199, growthKb: 0.45, group: "pikaDsmash1", angleDeg: 90, hitDir: "center" }, { damage: 2.0, startupF: 11, activeF: 2, baseKb: 397, growthKb: 0.45, group: "pikaDsmash2", angleDeg: 178 }, { damage: 2.0, startupF: 11, activeF: 2, baseKb: 397, growthKb: 0.45, group: "pikaDsmash2", angleDeg: 178, hitDir: "back" }, { damage: 2.0, startupF: 11, activeF: 2, baseKb: 199, growthKb: 0.45, group: "pikaDsmash2", angleDeg: 90, hitDir: "center" }, { damage: 2.0, startupF: 14, activeF: 2, baseKb: 397, growthKb: 0.45, group: "pikaDsmash3", angleDeg: 178 }, { damage: 2.0, startupF: 14, activeF: 2, baseKb: 397, growthKb: 0.45, group: "pikaDsmash3", angleDeg: 178, hitDir: "back" }, { damage: 2.0, startupF: 14, activeF: 2, baseKb: 199, growthKb: 0.45, group: "pikaDsmash3", angleDeg: 90, hitDir: "center" }, { damage: 2.0, startupF: 17, activeF: 2, baseKb: 397, growthKb: 0.45, group: "pikaDsmash4", angleDeg: 178 }, { damage: 2.0, startupF: 17, activeF: 2, baseKb: 397, growthKb: 0.45, group: "pikaDsmash4", angleDeg: 178, hitDir: "back" }, { damage: 2.0, startupF: 17, activeF: 2, baseKb: 199, growthKb: 0.45, group: "pikaDsmash4", angleDeg: 90, hitDir: "center" }, { damage: 2.0, startupF: 20, activeF: 2, baseKb: 397, growthKb: 0.45, group: "pikaDsmash5", angleDeg: 178 }, { damage: 2.0, startupF: 20, activeF: 2, baseKb: 397, growthKb: 0.45, group: "pikaDsmash5", angleDeg: 178, hitDir: "back" }, { damage: 2.0, startupF: 20, activeF: 2, baseKb: 199, growthKb: 0.45, group: "pikaDsmash5", angleDeg: 90, hitDir: "center" }, { damage: 3.0, startupF: 23, activeF: 1, baseKb: 472, growthKb: 3.63, group: "pikaDsmash6", angleDeg: 37 }, { damage: 3.0, startupF: 23, activeF: 1, baseKb: 472, growthKb: 3.63, group: "pikaDsmash6", angleDeg: 143, hitDir: "back" }] }, // 多段 2.0%x5 + フィニッシャー 3.0% (C-NEW-38: 回転多段のため各段に後ろ段を追加。後ろ段は同窓・hitDir back。C-2806-NEW13: 各段に中央 90°・BKB 30/KBG 30 → 比率法 199/0.45 の第3判定 (hitDir center) を追加。SmashWiki「Pikachu (SSBU)/Down smash」。フィニッシャーは中央なし。同窓3段は窓別共有 group (pikaDsmash1-6。R.O.B. 下スマと同型) で同一相手の二重ヒットを防ぐ (中央円は前・後ろ円と重なるため group なしだと同窓で二重ヒットし §17 挙動が 2%x5+3% にならない)。フィニッシャー後ろ段は 143° で前方へ吹っ飛ばす (本家: 下スマは常にピカチュウの向いている方向へ吹っ飛ばす・SmashWiki))
      // 空中攻撃 (本家フレームデータ準拠): 下空中は 13% メテオ。
      // ピカチュウの空中攻撃は電気属性 (ヒットラグ 1.5 倍)。
      nair: { damage: 8.9, baseKb: 414, growthKb: 2.91, angleDeg: 60, startup: fr(3), active: fr(12), recovery: fr(23), landingLagF: 9, autocancel: [[37, Infinity]], electric: true, hits: [{ damage: 1.8, startupF: 3, activeF: 4, fixedKb: 45, carry: true, angleDeg: 367 }, { damage: 1.8, startupF: 9, activeF: 4, fixedKb: 45, carry: true, angleDeg: 367 }, { damage: 1.8, startupF: 15, activeF: 4, fixedKb: 45, carry: true, angleDeg: 367 }, { damage: 3.5, startupF: 21, activeF: 2, baseKb: 414, growthKb: 2.91, angleDeg: 60 }] }, // 196A: 多段窓 F3-6/9-12/15-18/21-22 (UFD。旧 3F間隔 F3/6/9 はスマブラ4時代の値で F15-18 段が欠落)。多段 1.8%x3 + 〆 3.5% (合計 8.9%。SmashWiki・Dragdown。UFD の 1.7% は不採用) S-0306-NEW1: 367°段に carry: true (オートリンク運び)。
      fair: { damage: 11.8, baseKb: 363, growthKb: 3.96, angleDeg: 48, startup: fr(11), active: fr(17), recovery: fr(13), landingLagF: 12, autocancel: [[1, 4], [32, Infinity]], electric: true, hits: [{ damage: 1.4, startupF: 11, activeF: 3, fixedKb: 50, angleDeg: 35 }, { damage: 1.4, startupF: 14, activeF: 3, fixedKb: 45, angleDeg: 290 }, { damage: 1.4, startupF: 17, activeF: 3, fixedKb: 35, angleDeg: 60 }, { damage: 1.4, startupF: 20, activeF: 3, fixedKb: 35, angleDeg: 280 }, { damage: 1.4, startupF: 23, activeF: 3, fixedKb: 35, angleDeg: 280 }, { damage: 4.8, startupF: 27, activeF: 1, baseKb: 363, growthKb: 3.96, angleDeg: 48 }] }, // 多段 1.4%x5 + フィニッシャー 4.8%。本家は初段 F11・総 41F (UFD。旧 F10・総 40F は誤り)。多段は SmashWiki・Dragdown の 1.4% (UFD の 1.3% は不採用)
      bair: { damage: 8.6, baseKb: 376, growthKb: 3.38, angleDeg: 45, startup: fr(4), active: fr(22), recovery: fr(17), landingLagF: 18, autocancel: [[1, 3], [38, Infinity]], electric: true, hits: [{ damage: 1.0, startupF: 4, activeF: 2, fixedKb: 40, carry: true, angleDeg: 367 }, { damage: 1.0, startupF: 8, activeF: 2, fixedKb: 40, carry: true, angleDeg: 367 }, { damage: 1.0, startupF: 12, activeF: 2, fixedKb: 40, carry: true, angleDeg: 367 }, { damage: 1.0, startupF: 16, activeF: 2, fixedKb: 40, carry: true, angleDeg: 367 }, { damage: 1.0, startupF: 20, activeF: 2, fixedKb: 40, carry: true, angleDeg: 367 }, { damage: 3.6, startupF: 24, activeF: 2, baseKb: 376, growthKb: 3.38, angleDeg: 45 }], landingHit: { damage: 4.0, radius: 60, baseKb: 356, growthKb: 1.81, angleDeg: 361 } }, // 多段 1.0%x5 + フィニッシャー 3.6% + 着地 4.0%。〆は SmashWiki・Dragdown の 3.6% (UFD の 3.5% は不採用) S-0306-NEW1: 367°段に carry: true (オートリンク運び)。
      uair: { damage: 6, lift: 230, baseKb: 376, growthKb: 3.41, angleDeg: 68, startup: fr(4), active: fr(5), recovery: fr(17), landingLagF: 14, autocancel: [[1, 3], [18, Infinity]], electric: true, hits: [{ damage: 6, tip: 5, startupF: 4, activeF: 3, baseKb: 376, growthKb: 3.41, angleDeg: 68 }, { damage: 4, startupF: 7, activeF: 2, baseKb: 300, growthKb: 1.81, angleDeg: 55 }] }, // F4-6 は尻尾 6% / 先端 5% (C-0506-NEW4: 1段目に tip: 5)。2段目 4% F7-8 は不変。tipFrom は既定 (reach 28 + radius 38/2 = 47px)
      dair: { damage: 13, baseKb: 142, growthKb: 4.44, angleDeg: 361, startup: fr(14), active: fr(13), recovery: fr(20), landingLagF: 22, autocancel: [[38, Infinity]], spike: true, meteorFrames: [13, 14], meteorBaseKb: 111, meteorGrowthKb: 4.87, electric: true, landingHit: { damage: 4.0, radius: 60, baseKb: 375, growthKb: 2.27, angleDeg: 15 }, damageFalloff: [{ fromF: 15, damage: 12 }] }, // §4: メテオは最初の 2F (F14-15) のみ (本家)。後半 12% (F16〜) は通常判定。着地 4.0%。C-NEW-10: meteorFrames は zoneFrame 表記 (実F-1) のため [13,14] = 実F14-15。旧 [13,15] は実F16 までメテオになっていた。
    },
    specials: {
      neutral: {shieldBonus: -2.5, name: "でんきショック", desc: "地面を走る電気の玉", behavior: "thunderJolt", damage: 6, baseKb: 223, growthKb: 0.91, angleDeg: 361, lift: 60, startup: fr(19), active: fr(4), recovery: fr(28), reach: 34, radius: 26, projectile: "thunderJolt", projSpeed: 500, projGravity: 500 }, // 遠距離は 6→5→4% の二段階減衰 (P-18)。空中発射は 4.8% 一律
      side: { name: "ロケットずつき", desc: "体当たりで突進する", behavior: "dashHit", damage: 6.2, baseKb: 268, growthKb: 3.54, angleDeg: 361, lift: 140, startup: fr(18), active: fr(35), recovery: fr(43), reach: 40, radius: 40, electric: true }, // 本家名はロケットずつき。B長押しでため (前ラグ13F・最大80F)、離すと突進。スマッシュ入力で初期ため20F (10.0%から)。解放遅延 floor(12×手動ためF/80) (最大12F)。ダメージ 6.2+15.2×(ためF/80)・角度361°・BKB40/KBG78。Clean F18-25 半径40 / Late F26-52 半径30 (遅延分ずれる)。空中版は総74F＋遅延 (attackDefOf で分離)。C-2906-NEW439/440
      up: {shieldBonus: 5, name: "そらをとぶ", desc: "2回すばやく移動する", behavior: "teleport", damage: 5, baseKb: 161, growthKb: 0.76, lift: 120, startup: fr(15), active: fr(21), recovery: fr(16), landingLagF: 24, reach: 30, radius: 46, hits: [{ damage: 2.0, startupF: 15, activeF: 5, baseKb: 161, growthKb: 0.76, angleDeg: 70 }, { damage: 3.0, startupF: 29, activeF: 5, baseKb: 261, growthKb: 2.83, angleDeg: 70 }] }, // 2段ジップ 2.0% (F15-19) + 3.0% (F29-33)。角度 70°・BKB 20・KBG 50/150 (SmashWiki技術ページ・Dragdown。UFD の 3.0/2.0% は外れ値のため不採用。P-QA-NEW-1)。KB は比率法で入れ替え (C-NEW-6: 1段目 growthKb 0.94→0.76、2段目 2.27→2.83。baseKb 161/261 は比率法 162/257 と整合するため据え置き)。空中版の総 66F は attackDefOf :3443-3447 で分離済み
      down: { name: "かみなり", desc: "空から雷を落とす", behavior: "thunder", damage: 8, baseKb: 460, growthKb: 2.27, angleDeg: 70, lift: 260, startup: fr(13), active: fr(21), recovery: fr(52), reach: 30, radius: 50, shockwave: 15, shockwaveBaseKb: 396, shockwaveGrowthKb: 4.94, shockwaveAngleDeg: 361, shockwaveShieldBonus: 2 }, // 雷本体 8%・70°・BKB 74/KBG 60 → 460/2.27。メテオ 6%・FKB 125。F34 衝撃波 15%・361°・BKB 70/KBG 77 → 396/4.94・無敵 F34-43 (P-12)
    },
  },
  kirby: {
    id: "kirby", name: "カービィ", nameEn: "Kirby", desc: "5回ジャンプできる浮遊ファイター。吸い込んで星にして吐き出す。",
    // jumpVel は較正済み式値 (def÷0.9219 ≒ -628) に ×0.9219 を掛けて調整済み (C-2906-NEW320。GRAVITY=1683 への 5.375 基準統一に伴う再調整)。doubleJumpVel は S-2911-NEW205: 離散積分込みで本家二段ジャンプ高さ表 (R-NEW387) に一致するよう再較正。
    weight: 79, walkSpeed: 0.83, runSpeed: 1.47, dashSpeed: 1.62, traction: 2240, airSpeed: 0.716, airAccel: 1838, dashFrames: 12, fallSpeed: 0.82, jumpVel: -579, doubleJumpVel: -548,
    // 空中ジャンプは本家通り (回を追うごとに低くなる)。以前は上ブラストが
    // 低かったため ×0.9 に弱めていたが、天井を上げたので本家の速度に戻す。
    doubleJumpVels: [-548, -514, -476, -437, -392],
    gravity: 0.74, jumps: 5,
    canWallJump: false,
    dodges: { spot: [21, 3, 17], rollFwd: [30, 4, 15], rollBack: [35, 5, 16], air: [62, 3, 29] },
    airDodgeDirTotals: { down: 82, diagDown: 91, side: 102, diagUp: 134, up: 141 },
    dodgeStale: { spot: 26, rollFwd: 35, rollBack: 41, air: 67 },
    w: 51, h: 54,
    shieldR: 48.6, // 盾半径 9.12u。(9.12-0.45)×5.6 (196Z3 1-1)。
    grabReach: { stand: 73, dash: 79, pivot: 110 },
    // 床起き上がり攻撃 (Dragdown): 仰向け 7% F16-21・総 45F、うつ伏せ 7% F16-21・総 45F。
    getupAttack: { back: { damage: 7, startF: 16, endF: 21, totalF: 45 }, front: { damage: 7, startF: 16, endF: 21, totalF: 45 } },
    // 床起き上がりロールの無敵終了F (Dragdown): 仰向け 前転 18F・後転 20F、うつ伏せ 前転 23F・後転 28F。
    getupRollIntang: { back: { fwd: 18, back: 20 }, front: { fwd: 23, back: 28 } },
    // 弱の連段 (S-M8。UFD): 弱1 1.8% F2・総 14F (F4 から弱2へ)、弱2 1.6% F3・総 15F (F5 から連打へ)。
    // 連打ループ (0.2%) はエンジンに表現なしのため、3段目はフィニッシャー 3.0% F3-4・総 39F を置く (近似)。
    jabChain: { stages: [{ damage: 1.8, startupF: 2, activeF: 1, recoveryF: 11, chainFromF: 4, baseKb: 138, growthKb: 0.36, angleDeg: 361 }, { damage: 1.6, startupF: 3, activeF: 1, recoveryF: 11, chainFromF: 5, baseKb: 156, growthKb: 0.20, angleDeg: 361 }, { damage: 3.0, startupF: 3, activeF: 2, recoveryF: 34, baseKb: 506, growthKb: 2.17, angleDeg: 361 }] }, // C-2906-NEW570: 全段361° (Dragdown。弱1の180°側判定は単一角度欄で未表現)
    colors: { main: "#ff8fb3", dark: "#d6336c", light: "#ffc2d4", accent: "#4dabf7", skin: "#ff8fb3" },
    // カラー8色 (196F。SmashWiki 準拠: ピンク/黄(キービィ)/青(アイス)/赤(ファイア)/緑(プラズマ)/白(ゲームボーイ)/紫/黒)。
    palettes: [{ name: "ピンク", filter: "", main: "#ff8fb3" }, { name: "黄", filter: "hue-rotate(69deg)", main: "#ffd60a" }, { name: "青", filter: "hue-rotate(226deg)", main: "#4dabf7" }, { name: "赤", filter: "hue-rotate(21deg)", main: "#e52521" }, { name: "緑", filter: "hue-rotate(151deg)", main: "#2f9e44" }, { name: "白", filter: "grayscale(1) brightness(1.6)", main: "#f0f0f0" }, { name: "紫", filter: "hue-rotate(281deg)", main: "#7c3aed" }, { name: "黒", filter: "grayscale(1) brightness(0.45)", main: "#2b2b2b" }],
    moves: {
      jab: { damage: 1.8, baseKb: 138, growthKb: 0.36, angleDeg: 361, startup: fr(2), active: fr(1), recovery: fr(11) }, // 3連ジャブ (弱1 1.8% F2・総 14F、弱2 1.6% F3・総 15F、フィニッシャー 3.0% F3-4・総 39F)。連段は jabChain で実装 (S-M8)。
      // 強攻撃: 発生は速いがリーチは短い。
      ftilt: { damage: 8, tip: 7, tipFrom: 60, startup: fr(5), active: fr(4), recovery: fr(14), baseKb: 310, growthKb: 3.78, angleDeg: 361, lift: 120, reach: 36, radius: 30, angleUpDamage: 8, angleDownDamage: 8, angleTip: 7 }, // 本家: 根元 8% / 先端 7% (C-0506-NEW5: tip: 7)。tipFrom 60 (既定 51px だと隣接でも先端になるため。ファルコン横強と同値)。C-2906-NEW571: 角度付きでも根元8%/先端7%で無角度と同値 (UFD/Dragdownに角度別ダメージの記載なし) のため angleUp/DownDamage 8・angleTip 7 を明示配線
      utilt: { damage: 5, startup: fr(4), active: fr(7), recovery: fr(9), baseKb: 285, growthKb: 3.49, angleDeg: 100, lift: 220, reach: 28, radius: 34, damageFalloff: [{ damage: 4, fromF: 5 }], kbFalloff: [{ baseKb: 267, growthKb: 2.95, fromF: 5 }], angleFalloff: [{ angleDeg: 88, fromF: 5 }] }, // 前半 5% F4-5・100° (先端98°は未表現)・BKB30/KBG132→比率法285/3.49 / 後半 4% F6-10・88° (先端86°未表現)・BKB26/KBG130→267/2.95 (C-2906-NEW569。Dragdown/SmashWiki。fromF は zoneFrame 表記 (実F-1) のため F6 → 5)。脚無敵 4-10F はエンジンに表現なし (NEW388: コード未実装)
      dtilt: { damage: 6, startup: fr(4), active: fr(3), recovery: fr(13), baseKb: 190, growthKb: 2.3, angleDeg: 361, lift: 80, reach: 34, radius: 28, tripChance: 0.37 }, // C-2906-NEW569/572: 361°・転倒率 基礎7%+追加30% (根元) =37% (Dragdown。先端 7+35=42% は先端別trip欄が無いため未表現。BKB/KBG未確認のためKBは旧値保留)
      // ダッシュ攻撃: 本家は前半 12% / 中間 9% / 後半 6% (発生 9F / 総 51F)。代表値 (前半) 12%。
      dash: {damage: 12, angleDeg: 46, baseKb: 506, growthKb: 3.75, startup: fr(9), active: fr(26), recovery: fr(16), hits: [{ damage: 12, startupF: 9, activeF: 9, angleDeg: 46, baseKb: 506, growthKb: 3.75, group: "kirbyDash" }, { damage: 9, startupF: 18, activeF: 9, angleDeg: 76, baseKb: 475, growthKb: 2.08, group: "kirbyDash" }, { damage: 6, startupF: 27, activeF: 8, angleDeg: 76, baseKb: 475, growthKb: 1.51, group: "kirbyDash" }] }, // 12% F9-17 / 9% F18-26 / 6% F27-34 (S-M7。本家)。196Z3 5-3: 角度 46°/76°/76°・BKB82/KBG71・BKB80/KBG50・BKB80/KBG50 → 比率法 506/3.75・475/2.08・475/1.51 S-2911-NEW146: DA の +1 を外す (本家 Shield damage 表では DA は 0)。
      fsmash: { damage: 15, baseKb: 181, growthKb: 7.0, angleDeg: 361, reach: 52, radius: 38, startup: fr(13), active: fr(7), recovery: fr(27), damageFalloff: [{ damage: 11, fromF: 15 }], angleFalloff: [{ angleDeg: 60, fromF: 15 }] }, // C-2906-NEW569: 前半 15% F13-15・361°・BKB32/KBG109→比率法181/7.0 (SmashWiki/Dragdown。旧370/4.3は汎用値) / 後半 11% F16-19・60° (Dragdown。後半BKB/KBG未確認のためKBは前半値のまま保留)
      usmash: { damage: 15, baseKb: 204, growthKb: 6.68, angleDeg: 75, lift: 280, startup: fr(12), active: fr(6), recovery: fr(27), hitDir: "up", tipFrom: 60, hits: [{ damage: 15, tip: 14, startupF: 12, activeF: 3, baseKb: 204, growthKb: 6.68, angleDeg: 75, group: "kirbyUsmash" }, { damage: 14, tip: 13, startupF: 15, activeF: 2, baseKb: 126, growthKb: 5.92, angleDeg: 88, group: "kirbyUsmash" }, { damage: 13, tip: 12, startupF: 17, activeF: 1, baseKb: 69, growthKb: 2.95, angleDeg: 50, group: "kirbyUsmash" }] }, // K-10: 15% F12-14・75° / 14% F15-16・88° / 13% F17・50° (UFD/Dragdown。C-2906-NEW569: 角度追加。クリーンBKB36/KBG104→比率法204/6.68、旧baseKb350は汎用値。中/遅BKB/KBG未確認のためKB旧値保留。C-2906-NEW573: 時間減衰のため同一group)。各段の先端は 14% / 13% / 12% (C-0506-NEW5)。hitDir "up" + tipFrom 60 はガノンドロフ上スマと同型。総 45F 維持 (12+6+27)。
      dsmash: { damage: 14, baseKb: 340, growthKb: 5.68, angleDeg: 29, startup: fr(7), active: fr(13), recovery: fr(30), hits: [{ damage: 14, startupF: 7, activeF: 5, baseKb: 340, growthKb: 5.68, angleDeg: 29, group: "kirbyDsmash" }, { damage: 14, startupF: 7, activeF: 5, baseKb: 340, growthKb: 5.68, angleDeg: 29, group: "kirbyDsmash", hitDir: "back" }, { damage: 10, startupF: 12, activeF: 8, baseKb: 340, growthKb: 4.26, angleDeg: 29, group: "kirbyDsmash" }, { damage: 10, startupF: 12, activeF: 8, baseKb: 340, growthKb: 4.26, angleDeg: 29, group: "kirbyDsmash", hitDir: "back" }] }, // K-11: 14% F7-11 / 10% F12-19・29° (UFD/Dragdown。C-2906-NEW569: 角度追加。BKB/KBG未確認のためKB旧値保留。C-2906-NEW573: 前後・減衰とも同一groupで単発化)。総 50F 維持。脚無敵 3-11F はエンジンに表現なし (C-NEW-38: スプリットキックで前後両方に当たる・SmashWiki。各段に後ろ段を追加)
      // 空中攻撃 (本家フレームデータ準拠): 空Nは 8F 発生・10%、空後は 6F 発生・13%、
      // 空下は多段ドリル (メテオではない)。5 回ジャンプは回を追うごとに低くなる (本家通り)。
      nair: { damage: 10, baseKb: 261, growthKb: 5.30, angleDeg: 46, startup: fr(8), active: fr(25), recovery: fr(19), landingLagF: 6, autocancel: [[1, 3], [49, Infinity]], hits: [{ damage: 10, startupF: 8, activeF: 2, baseKb: 261, growthKb: 5.30, angleDeg: 46, group: "kirbyNair" }, { damage: 8, startupF: 10, activeF: 4, baseKb: 232, growthKb: 3.40, angleDeg: 46, group: "kirbyNair" }, { damage: 6, startupF: 14, activeF: 5, baseKb: 244, growthKb: 2.72, angleDeg: 46, group: "kirbyNair" }, { damage: 4, startupF: 19, activeF: 14, baseKb: 252, growthKb: 2.04, angleDeg: 46, group: "kirbyNair" }] }, // 196A: 10% F8-9 / 8% F10-13 / 6% F14-18 / 4% F19-32 (UFD。旧は 10% 一律) C-2706-NEW15: 2-4段目に 46° を追加 (SmashWiki。旧は角度未指定で既定 33.7°。段別確認で見つかった同型欠落)。
      fair: { damage: 14, baseKb: 258, growthKb: 4.47, startup: fr(10), active: fr(18), recovery: fr(19), landingLagF: 8, autocancel: [[1, 9], [41, Infinity]], hits: [{ damage: 4.0, startupF: 10, activeF: 2, baseKb: 279, growthKb: 0.88, angleDeg: 53 }, { damage: 4.0, startupF: 17, activeF: 2, baseKb: 186, growthKb: 0.68, carry: true, angleDeg: 367 }, { damage: 6.0, startupF: 25, activeF: 3, baseKb: 258, growthKb: 4.47, angleDeg: 361 }] }, // 196A: ヒット1・2 は F10-11/F17-18 (各2F。UFD。旧 3F は 1F 長い)。ヒット3 F25-27 は 3F のまま S-0306-NEW1: 2段目 367° に carry: true (オートリンク運び)。C-2706-NEW15: 3段目に桜井 361° を追加 (SmashWiki。旧は角度未指定で既定 33.7°)。
      bair: { damage: 13, baseKb: 110, growthKb: 5.89, angleDeg: 361, startup: fr(6), active: fr(7), recovery: fr(27), landingLagF: 10, autocancel: [[1, 2], [32, Infinity]], hits: [{ damage: 13, startupF: 6, activeF: 3, baseKb: 110, growthKb: 5.89, angleDeg: 361, group: "kirbyBair" }, { damage: 8, startupF: 9, activeF: 4, baseKb: 78, growthKb: 4.23, angleDeg: 361, group: "kirbyBair" }] }, // 196A: 13% F6-8 / 8% F9-12 (UFD)。持続 4F→7F・後隙 30F→27F (総 40F 維持。旧は判定 F6-9 のみで F10-12 が欠落) C-2706-NEW13: 両窓 361° (Dragdown)。
      uair: { damage: 10, lift: 220, baseKb: 175, growthKb: 5.21, angleDeg: 70, startup: fr(8), active: fr(6), recovery: fr(21), landingLagF: 7, autocancel: [[1, 7], [20, Infinity]] },
      dair: { damage: 8.5, baseKb: 221, growthKb: 1.66, startup: fr(18), active: fr(18), recovery: fr(18), landingLagF: 16, autocancel: [[1, 17], [48, Infinity]], hits: [{ damage: 1.3, startupF: 18, activeF: 2, baseKb: 213, growthKb: 1.25, angleDeg: 367 }, { damage: 1.3, startupF: 21, activeF: 2, baseKb: 213, growthKb: 1.25, angleDeg: 367 }, { damage: 1.3, startupF: 24, activeF: 2, baseKb: 213, growthKb: 1.25, angleDeg: 367 }, { damage: 1.3, startupF: 27, activeF: 2, baseKb: 213, growthKb: 1.25, angleDeg: 367 }, { damage: 1.3, startupF: 30, activeF: 2, baseKb: 213, growthKb: 1.25, angleDeg: 367 }, { damage: 2.0, startupF: 34, activeF: 1, spike: true, baseKb: 221, growthKb: 1.66 }], landingHit: { damage: 2.0, radius: 60, fixedKb: 40, angleDeg: 60 } }, // §4: 多段ドリル 1.3%x5 + 2.0% + 着地 2.0% (C-2906-NEW9: SW・Dragdown 一致で 1.3% を採用。旧 UFD 準拠 1.2% (C-NEW-37) は訂正。合計 8.0%→8.5%)。最終段 (F34, 2.0%) だけがメテオ (本家)。196A: 最終段は F34 のみ 1F (旧 2F は 1F 長い)。C-NEW-12: 着地ヒット角度 60° (本家。fox fair と同型)。C-2706-NEW15: 多段 1-5段目に 367°オートリンクを追加 (SmashWiki。旧は角度未指定で既定 33.7°)。
    },
    specials: {
      neutral: { name: "すいこみ", desc: "吸い込んで星にして吐く", behavior: "inhale", damage: 0, baseKb: 0, growthKb: 0, lift: 0, startup: fr(10), active: fr(35), recovery: fr(19), reach: 56, radius: 40 }, // K-6: 総 67F → 64F (本家 中断可 64F・アニメーション 63F。6.0.0 で発生 14F→10F・FAF 68→64)。 // 吐き出し 6% / 星の体重依存 10-21% / コピー能力はエンジン未実装 (吐き出し等は engine 固定値)
      side: { name: "ハンマー", desc: "大きなハンマーを振り下ろす", behavior: "hammer", damage: 19, baseKb: 295, growthKb: 6.19, angleDeg: 48, lift: 180, startup: fr(11), active: fr(2), recovery: fr(41), reach: 53, radius: 42 }, // K-7/C-2906-NEW461: 判定・全体Fは離し基準 (発生 F11-12・合計 54F。ため入り 15F はため進行側で数え、無ためタップの判定は入力から F26-27)。フルため地上は合計 60F・無敵 F2-10・SA F11-17・角度 361° (attackDefOf / armorFor)。K-9: 19%・48°・BKB 60/KBG 78 → 比率法 295/6.19。ためで 19-35% (中ため +0.085%/F。NEW464)。CHAR_SIZES_GRABS §4-1/§6: ハンマー先端 16.9u (絶対値)。スティーブ横スマ 19.1u→60px 基準で 53
      up: { name: "ファイナルカッター", desc: "上昇斬りと衝撃波", behavior: "finalCutter", damage: 5, baseKb: 300, growthKb: 3.4, lift: 300, startup: fr(23), active: fr(14), recovery: fr(21), landingLagF: 30, reach: 30, radius: 46, landingHit: { damage: 5, baseKb: 440, growthKb: 3.0, angleDeg: 60, radius: 60 }, hits: [{ damage: 5.0, startupF: 23, activeF: 4, fixedKb: 117, angleDeg: 90, fixedKbLate: 60, fixedKbLateF: 25 }, { damage: 2.0, startupF: 41, activeF: 9, spike: true, fixedKb: 40 }, { damage: 2.0, startupF: 50, activeF: 3, angleDeg: 361, baseKb: 347, growthKb: 2.72, repeatWhileFalling: true }] }, // §4: 上昇 5.0% (F23-26) + 降下 2.0% メテオ (固定ふっとび)。C-NEW-15 訂正: 上昇は本家通り単一ヒット (同一ヒット ID・5% のみ)。前半 F23-24 は FKV 117、後半 F25-26 は FKV 60 (fixedKbLate/fixedKbLateF)。旧 2段分割 (group "rise") は廃止。196W・C-K2: 降下 F37-46→F41-49 (UFD。旧は推測)。fixedKb 40 は推測のまま。衝撃波は engine 固定 6%
      down: { name: "ストーン", desc: "岩になって落下する", behavior: "stone", damage: 18, baseKb: 489, growthKb: 1.81, lift: 160, startup: fr(11), active: fr(30), recovery: fr(19), landingLagF: 31, reach: 30, radius: 56, angleDeg: 25, shockwave: 14 }, // 本家 (UFD・MOVE_ASSIGN P1-18): 落下ヒット 18% (BKB 69・KBG 76・角度 70°・F29-46、engine 側で落下ヒットを実装。KB は比率法 359/5.75 を直値で使う。K-26) / 着地衝撃波 14% (BKB 86・KBG 30・角度 25°、baseKb/growthKb は衝撃波の比率法 489/1.81。K-19) / 解除 31F (landingLagF) / アーマー閾値 地上 25%・空中 25% (engine 側 armorFor。K-20)
    },
  },
  donkeyKong: {
    id: "donkeyKong", name: "ドンキーコング", nameEn: "Donkey Kong", desc: "最重量級のパワーファイター。ためパンチは溜めるほど強烈。",
    // jumpVel は較正済み式値 (def÷0.9219 ≒ -837) に ×0.9219 を掛けて調整済み (C-2906-NEW320。GRAVITY=1683 への 5.375 基準統一に伴う再調整)。doubleJumpVel は S-2911-NEW205: 離散積分込みで本家二段ジャンプ高さ表 (R-NEW387) に一致するよう再較正。
    weight: 127, walkSpeed: 1.16, runSpeed: 1.6, dashSpeed: 1.78, traction: 2379, airSpeed: 1.03, airAccel: 1161, dashFrames: 15, fallSpeed: 1.087, jumpVel: -772, doubleJumpVel: -800, shortJumpMult: 0.713, gravity: 0.98, jumps: 1,
    canWallJump: false,
    dodges: { spot: [21, 3, 17], rollFwd: [30, 4, 15], rollBack: [35, 5, 16], air: [48, 4, 32] },
    // S-M4 (2026-11-17・manifest 136): 方向別空中回避の総F (UFD)。
    airDodgeDirTotals: { down: 66, diagDown: 73, side: 82, diagUp: 88, up: 109 },
    dodgeStale: { spot: 26, rollFwd: 35, rollBack: 41, air: 53 },
    w: 86, h: 100,
    shieldR: 83.7, // 盾半径 15.4u。(15.4-0.45)×5.6 (196Z3 1-1)。
    grabReach: { stand: 114, dash: 120, pivot: 159 },
    // 床起き上がり攻撃 (Dragdown): 仰向け 7% F18-24・総 45F、うつ伏せ 7% F18-24・総 45F。
    getupAttack: { back: { damage: 7, startF: 18, endF: 24, totalF: 45 }, front: { damage: 7, startF: 18, endF: 24, totalF: 45 } },
    getupAttackKb: { baseKb: 489, growthKb: 1.63, angleDeg: 48 }, // DK-NEW-12: 床起き上がり攻撃 7%・BKB80/KBG48 → 比率法 489/1.63・48° (エンジン既定 712/1.08・33.7° は誤り)
    // 転倒攻撃 (C-2906-NEW195。本家 Dragdown: 5%・F19-25・総 49F・361°・BKB 60/KBG 50・無敵 1-7F。旧はエンジン既定 F19-26)。
    tripAttack: { damage: 5, startF: 19, endF: 25, totalF: 49 },
    // 床起き上がりロールの無敵終了F (Dragdown): 仰向け 前転 19F・後転 24F、うつ伏せ 前転 14F・後転 24F。
    getupRollIntang: { back: { fwd: 19, back: 24 }, front: { fwd: 14, back: 24 } },
    // 弱の連段 (S-M8。UFD): 弱1 4.0% F5-6・総 24F (F8 から弱2へ)、弱2 6.0% F4-6・総 31F。
    jabChain: { stages: [{ damage: 4.0, startupF: 5, activeF: 2, recoveryF: 17, chainFromF: 8, baseKb: 174, growthKb: 0.79, angleDeg: 361 }, { damage: 6.0, startupF: 4, activeF: 3, recoveryF: 24, baseKb: 309, growthKb: 3.02, angleDeg: 70 }] }, // C-2906-NEW193: 弱2 の角度 361°→70° (本家 Dragdown。弱1 は 361° のまま)
    colors: { main: "#8d5524", dark: "#5c3a1a", light: "#c08a4e", accent: "#e52521", skin: "#e8c39e" },
    // カラー8色 (196F)。
    palettes: [{ name: "茶", filter: "", main: "#8d5524" }, { name: "赤", filter: "hue-rotate(333deg)", main: "#e52521" }, { name: "青", filter: "hue-rotate(193deg)", main: "#2563eb" }, { name: "緑", filter: "hue-rotate(103deg)", main: "#2f9e44" }, { name: "白", filter: "grayscale(1) brightness(1.6)", main: "#f0f0f0" }, { name: "黒", filter: "grayscale(1) brightness(0.45)", main: "#2b2b2b" }, { name: "黄", filter: "hue-rotate(22deg)", main: "#ffd60a" }, { name: "ピンク", filter: "hue-rotate(313deg)", main: "#ff8fb3" }],
    moves: {
      // 弱攻撃: 本家は 4.0% + 6.0% の 2 連ジャブ (発生 5F / 総 24F・31F)。
      jab: { damage: 4, startup: fr(5), active: fr(2), recovery: fr(17), baseKb: 174, growthKb: 0.79, angleDeg: 361 }, // 2連ジャブ (弱1 4.0%・BKB 25/KBG 35 → 比率法 174/0.79) (弱1 4.0% F5-6・総 24F、弱2 6.0% F4-6・総 31F)。連段は jabChain で実装 (S-M8)。
      // 強攻撃 (本家 UFD): 横強 8.0% / 7F / 34F、上強 10.0% / 5F / 38F、下強 6.0% / 6F / 24F。
      // 腕無敵・ヒットストゥン補正はエンジンに表現手段がないため未再現。転倒 (下強 40%) は
      // tripChance: 0.4 で実装済み (C-2906-NEW189。旧「転倒は未再現」は陳腐化)。
      ftilt: { damage: 8, startup: fr(7), active: fr(3), recovery: fr(24), baseKb: 342, growthKb: 2.95, angleDeg: 361, lift: 120, reach: 52, radius: 36, angleUpDamage: 9, angleDownDamage: 9, angleUpBaseKb: 331, angleUpGrowthKb: 3.24, angleDownBaseKb: 331, angleDownGrowthKb: 3.24 }, // 本家: 8%（角度付き 9%）・361°・BKB 50・KBG 78 → 比率法 342/2.95。角度付き 9% は P-1 の角度付き横強機構で再現 (331/3.24)
      utilt: { damage: 10, startup: fr(5), active: fr(7), recovery: fr(26), baseKb: 283, growthKb: 4.76, angleDeg: 100, lift: 220, reach: 36, radius: 40 }, // D7: 持続 4F→7F (本家)。総 38F 維持 (5+7+26)。DK-NEW-1: 10%・100°・BKB 40/KBG 105 → 比率法 283/4.76。3段階 (10/9/8%) は部位分けなし。
      dtilt: { damage: 6, angleDeg: 361, startup: fr(6), active: fr(2), recovery: fr(16), baseKb: 123, growthKb: 2.42, tripChance: 0.4, lift: 80, reach: 48, radius: 32 }, // DK-NEW-2: 6%・361°・BKB 10/KBG 80 → 比率法 123/2.42。転倒率 40%。C-2906-NEW190: angleDeg 361 を追加 (旧は未指定で既定 33.7°)。
      // ダッシュ攻撃: 本家 12.0% (前半) / 9.0% (後半) / 9F / 34F。代表値 (クリーン) 12%。
      dash: {shieldBonus: 1, damage: 12, angleDeg: 53, baseKb: 498, growthKb: 2.43, startup: fr(9), active: fr(16), recovery: fr(9), hits: [{ damage: 12, startupF: 9, activeF: 4, angleDeg: 53, baseKb: 498, growthKb: 2.43 }, { damage: 9, startupF: 13, activeF: 12, angleDeg: 45, baseKb: 378, growthKb: 2.49 }] }, // 前半 12% F9-12 / 後半 9% F13-24 (S-M7。本家)。総 34F 維持。196Z3 5-3: 角度 53°/45°・BKB85/KBG46・BKB60/KBG60 → 比率法 498/2.43・378/2.49
      // 横スマ: 本家 22.0% (遠) / 21.0% (近) / 22F / 54F。代表値 22%。
      fsmash: {shieldBonus: 1, damage: 22, baseKb: 24, growthKb: 7.98, angleDeg: 46, reach: 56, radius: 40, startup: fr(22), active: fr(2), recovery: fr(30) }, // DK-NEW-3: クリーン 22%・46°・BKB 21/KBG 88 → 比率法 24/7.98 (F9。旧 400/4.6 は未較正)。遅 21% (BKB 18/KBG 86) は窓違いで未再現。判定 F22-23・総 54F (UFD)
      // 上スマ: 本家 19.0% / 14F / 49F。下スマ: 本家 17.0% (拳前半) / 11F / 55F。
      usmash: {shieldBonus: 4, damage: 19, baseKb: 178, growthKb: 6.66, angleDeg: 90, lift: 280, startup: fr(14), active: fr(2), recovery: fr(33) }, // 19%・BKB 40/KBG 84 → 比率法 178/6.66 (旧 380 は既定値の 2.1 倍で撃墜が早すぎた)。DK-NEW-4: 角度 90°。
      dsmash: {shieldBonus: 1, damage: 17, baseKb: 175, growthKb: 6.32, angleDeg: 70, startup: fr(11), active: fr(4), recovery: fr(40), backFrames: [12, 13], backDamage: 18, backBaseKb: 133, backGrowthKb: 6.65, backAngleDeg: 55 }, // 17%・BKB 35/KBG 88 → 比率法 175/6.32。DK-NEW-5: 角度 70° (代表値・前半拳)。D8: 本家は 17/18/14% の 3 段階。後ろ 18% F13-14 (BKB 30/KBG 88 → 133/6.65) は backFrames で追加 (C-NEW-38)。腕 14% は位置分割のため未再現 (要フォローアップ)。C-2906-NEW192: 後ろ段の角度 55° を backAngleDeg で追加 (旧は前段 70° を流用。後ろ 14% (腕) の 98° は部位別ヒットボックスのため未表現)。
      // 空中攻撃 (本家フレームデータ準拠): 空前は 18F 発生・16% メテオ、
      // 空後は 7F 発生・13%、空上は 6F 発生・15%、空下は 14F 発生・13%
      // (メテオではない)。威力は全キャラ最大級だが発生が遅い。
      nair: { damage: 12, startup: fr(10), active: fr(17), recovery: fr(11), landingLagF: 10, autocancel: [[1, 9], [27, Infinity]], baseKb: 148, growthKb: 5.29, angleDeg: 361, hits: [{ damage: 12, startupF: 10, activeF: 4, baseKb: 148, growthKb: 5.29 }, { damage: 9, startupF: 14, activeF: 13, baseKb: 119, growthKb: 4.16 }] }, // D5: 12% F10-13 (BKB 20/KBG 100 → 148/5.29) / 9% F14-26 (BKB 10/KBG 100 → 119/4.16)。持続 F10-26 (17F)。総 38F 維持 (10+17+11)。 C-2706-NEW13: 両窓 361° (Dragdown)。
      // 空前: D4 (本家): 遅い判定 F21-23 だけがメテオ (13%)。持続を F18-23 (6F) に延ばし、
      // meteorFrames [21,23] で窓を限定。総 55F 維持 (18+6+31)。早い判定は 16%。
      fair: { damage: 16, reach: 48, startup: fr(18), active: fr(6), recovery: fr(31), landingLagF: 17, autocancel: [[56, Infinity]], baseKb: 102, growthKb: 5.78, angleDeg: 361, spike: true, meteorFrames: [20, 22], tip: 15, tipBaseKb: 170, tipGrowthKb: 6.42, tipFrames: [20, 22], damageFalloff: [{ fromF: 20, damage: 13 }], kbFalloff: [{ fromF: 20, baseKb: 194, growthKb: 5.67 }] }, // 早 16% F18-20 (BKB 20/KBG 85 → 102/5.78) / 遅 F21-23: 先端 15% メテオ (BKB 30/KBG 100 → 170/6.42、tipFrames [20,22]) と根元 13% 桜井 (BKB 30/KBG 100 → 194/5.67、damageFalloff/kbFalloff fromF 20) が同時発生。C-2806-NEW1: tip 分割で再現。meteorDamage/meteorBaseKb/meteorGrowthKb は tip 設定後は到達しない死に値のため除去。C-NEW-18: meteorFrames [21,23]→[20,22] (zoneFrame。実F21-23)。C-2706-NEW13: 非メテオ窓 361° (Dragdown)。
      bair: { damage: 13, reach: 48, startup: fr(7), active: fr(10), recovery: fr(14), landingLagF: 11, autocancel: [[1, 6], [31, Infinity]], baseKb: 137, growthKb: 5.50, angleDeg: 361, damageFalloff: [{ damage: 8, fromF: 8 }], kbFalloff: [{ fromF: 8, baseKb: 126, growthKb: 3.78 }] }, // D6: 持続 4F→10F (本家 F7-16)。総 31F 維持 (7+10+14)。早 13%・BKB 20/KBG 97 → 137/5.50。後半 8% F9-16 は damageFalloff で追加 (C-NEW-30)。C-2906-NEW186: 後半 KB は kbFalloff で追加 (後半 BK10/KS100 → 比率法 126/3.78。fromF 8 は zoneFrame で実F9。DK 空前と同型)。旧「126/3.78 は damageFalloff では変えられないため近似」は陳腐化 C-2706-NEW13: 両窓 361° (Dragdown)。
      uair: { damage: 13, lift: 230, startup: fr(6), active: fr(5), recovery: fr(26), landingLagF: 15, autocancel: [[1, 5], [26, Infinity]], baseKb: 203, growthKb: 5.10, angleDeg: 90 }, // 13%・BKB 32/KBG 90 → 比率法 203/5.10。DK-NEW-6: 角度 90°。
      // 空下: メテオ 270° (本家 UFD 14-54F)。判定窓 14-19F はその範囲内。
      dair: { damage: 13, startup: fr(14), active: fr(3), recovery: fr(37), landingLagF: 14, spike: true, autocancel: [[1, 2], [50, Infinity]], baseKb: 135, growthKb: 5.10, angleDeg: 361, tip: 16, tipBaseKb: 158, tipGrowthKb: 6.12, hitDir: "down", tipFrom: 50 }, // C-NEW-32: 足 16% メテオ (先端・tip) / 脚 13% 斜め (根元)。tipFrom 50 はファルコン空下の較正値流用 (要較正)。足 BKB 30/KBG 90 → 158/6.12・脚 BKB 20/KBG 90 → 135/5.10。脚の角度は桜井 361° (C-2806-NEW2: angleDeg 361 を追加。旧は角度未指定で既定 33.7°。tip 分岐があるため根元は spike:false)。フレーム分割は UFD・SmashWiki とも未特定のため位置分割で実装。
    },
    specials: {
      neutral: { name: "ジャイアントパンチ", desc: "ためて放つ大パンチ", behavior: "chargePunch", damage: 28, baseKb: 29, growthKb: 8.27, lift: 200, startup: fr(19), active: fr(5), recovery: fr(23), reach: 52, radius: 44 }, // フルチャージの値 (本家 BKB35/KBG73 → 比率法 29/8.27)。無ためは BKB45/KBG70 → 292/3.17。attackDefOf がため量で補間する (旧 420/4.4 は固定で無ためがフル並みに吹っ飛んでいた)。
      // 横必殺: D1 (本家): 発生 20F / 総 62F。ダッシュの惰性で素通りしないよう
      // エンジン側で開始時に横速度を止める (fighterEngine.ts の headbutt 開始処理)。
      // 総 F は 62F (20+8+34)。旧 8F 発生はダッシュの惰性対策の暫定だった。
      side: { name: "ヘッドバット", desc: "当てると相手を地面に埋める", behavior: "headbutt", damage: 10, shieldBonus: 25, angleDeg: 270, baseKb: 248, growthKb: 1.81, lift: 100, startup: fr(20), active: fr(2), recovery: fr(40), reach: 48, radius: 40 }, // S-2911-NEW122: シールド削り +25 (Shield damage 表)。(10+25)×2.38=83.3。近接ヒット経路が zone.shieldBonus を渡すため def 追加だけで効く。 // D9 一部対応: 角度 270° を設定 (スイートスポット・弧の底。C-2906-NEW191)。サワースポット 70° は単一角度欄では未表現 (位置分けの仕組みなし)。spike フラグは付けない (付けるとサワー側もメテオ扱いになるため)。地上の相手は埋めのため角度は無関係。判定 F20-21・総 62F (UFD)。DK-NEW-8: 地上版 10%・BKB 40/KBG 40 → 比率法 248/1.81。
      up: { name: "スピニングコング", desc: "回転しながら上昇する", behavior: "spinningKong", damage: 15.5, baseKb: 300, growthKb: 3.4, lift: 300, startup: fr(6), active: fr(59), recovery: fr(39), landingLagF: 38, reach: 34, radius: 50, hits: [{ damage: 5.0, startupF: 19, activeF: 1, fixedKb: 90, angleDeg: 95, group: "dkSpin1", shieldBonus: 1 }, { damage: 5.0, startupF: 19, activeF: 1, fixedKb: 90, angleDeg: 95, group: "dkSpin1", hitDir: "back", shieldBonus: 1 }, { damage: 1.3, startupF: 25, activeF: 3, fixedKb: 90, angleDeg: 367, group: "dkSpin2" }, { damage: 3.5, startupF: 25, activeF: 3, baseKb: 292, growthKb: 2.08, angleDeg: 60, group: "dkSpin2", hitDir: "back" }, { damage: 1.3, startupF: 32, activeF: 2, fixedKb: 80, angleDeg: 367, group: "dkSpin3" }, { damage: 3.5, startupF: 32, activeF: 2, baseKb: 292, growthKb: 2.08, angleDeg: 60, group: "dkSpin3", hitDir: "back" }, { damage: 1.3, startupF: 40, activeF: 3, fixedKb: 90, angleDeg: 367, group: "dkSpin4" }, { damage: 3.5, startupF: 40, activeF: 3, baseKb: 292, growthKb: 2.08, angleDeg: 60, group: "dkSpin4", hitDir: "back" }, { damage: 1.3, startupF: 49, activeF: 2, fixedKb: 90, angleDeg: 367, group: "dkSpin5" }, { damage: 3.5, startupF: 49, activeF: 2, baseKb: 292, growthKb: 2.08, angleDeg: 60, group: "dkSpin5", hitDir: "back" }, { damage: 1.3, startupF: 55, activeF: 4, fixedKb: 90, angleDeg: 367, group: "dkSpin6" }, { damage: 3.5, startupF: 55, activeF: 4, baseKb: 292, growthKb: 2.08, angleDeg: 60, group: "dkSpin6", hitDir: "back" }, { damage: 4.0, startupF: 62, activeF: 1, baseKb: 484, growthKb: 3.56, angleDeg: 361, lift: 0, group: "dkSpin7" }, { damage: 4.0, startupF: 62, activeF: 1, baseKb: 484, growthKb: 3.56, angleDeg: 361, lift: 0, group: "dkSpin7", hitDir: "back" }] }, // P1-8: 各段に後ろ段を追加 (C-NEW-38 の同窓ペア段。前後で同じ group)。DK-NEW-9: 初段 5%・95°・固定 90 (C-2906-NEW198。旧 30 は KS 30 の誤用) / 回転 1.3%・367°・固定 90 (Hit 3 前段のみ固定 80。C-2906-NEW200) / 後ろ回転 3.5%・60°・BKB 35/KBG 100 → 292/2.08 (C-2906-NEW199。同窓ペア段で同時判定を再現) / 〆 4%・361°・BKB 60/KBG 157 → 484/3.56。旧「〆 70°・クルールと同じ」は誤り (本家 DK 〆は桜井角度)。旧「3.5% の窓は出典に記載なし」は陳腐化 (2106 で技術頁取得。1.4% 段と同一タイミングの同時判定)
      // D2: 地上版 9%→14% (本家)。空中版は 5%/6% の2段構造 (初段 5% F19-21 / 2段目 6% F28-30 メテオ。attackDefOf + 進行側の窓表。C-2906-NEW187。旧「5.5% に上書き」は単発平均の旧仕様)。C-2906-NEW183: top-level の spike: true は死に値のため除去 (メテオは窓表の空中版 2段目のみ。汎用経路は handSlap 除外のため読まれない)。
      // D3: メテオは空中版の 2 段目だけ。エンジンの単発ショックウェーブは空中版を
      // メテオとし、地上版は通常判定にする (fighterEngine.ts の handSlap 適用で分岐)。
      down: { name: "ハンドスラップ", desc: "両手で地面を叩く衝撃波", behavior: "handSlap", damage: 14, baseKb: 260, growthKb: 2.8, lift: 160, startup: fr(12), active: fr(6), recovery: fr(28), reach: 60, radius: 60, shieldstunMult: 0.58 }, // S-2911-NEW179: シールドストゥン倍率 0.58 (SmashWiki Shieldstun 頁 m 一覧)。窓処理側で shieldstunMult を明示的に渡す (def だけでは効かない)
    },
  },
  fox: {
    id: "fox", name: "フォックス", nameEn: "Fox", desc: "最速クラスのスピードファイター。ブラスターで削り、ファイアフォックスで復帰。",
    // jumpVel は較正済み式値 (def÷0.9219 ≒ -1394) に ×0.9219 を掛けて調整済み (C-2906-NEW320。GRAVITY=1683 への 5.375 基準統一に伴う再調整)。doubleJumpVel は S-2911-NEW205: 離散積分込みで本家二段ジャンプ高さ表 (R-NEW387) に一致するよう再較正。
    weight: 77, walkSpeed: 1.3, runSpeed: 2.05, dashSpeed: 1.78, traction: 2222, airSpeed: 0.947, airAccel: 1742, dashFrames: 10, fallSpeed: 1.4, jumpVel: -1285, doubleJumpVel: -1348, shortJumpMult: 0.685, gravity: 2.64, jumps: 1,
    canWallJump: true,
    dodges: { spot: [18, 3, 14], rollFwd: [26, 4, 12], rollBack: [32, 4, 14], air: [38, 2, 26] },
    airDodgeDirTotals: { down: 54, diagDown: 59, side: 64, diagUp: 70, up: 75 },
    dodgeStale: { spot: 23, rollFwd: 32, rollBack: 39, air: 43 },
    w: 55, h: 79,
    shieldR: 53.1, // 盾半径 9.936u。(9.936-0.45)×5.6 (196Z3 1-1)。
    grabReach: { stand: 64, dash: 70, pivot: 96 },
    // 床起き上がり攻撃 (Dragdown): 仰向け 7% F16-22・総 45F、うつ伏せ 7% F16-22・総 45F。
    getupAttack: { back: { damage: 7, startF: 16, endF: 22, totalF: 45 }, front: { damage: 7, startF: 16, endF: 22, totalF: 45 } },
    getupAttackKb: { baseKb: 489, growthKb: 1.63, angleDeg: 48 }, // F-NEW-9: 床起き上がり攻撃 7%・BKB80/KBG48 → 比率法 489/1.63・48° (エンジン既定 712/1.08・33.7° は誤り)
    // 床起き上がりロールの無敵終了F (Dragdown): 仰向け 前転 19F・後転 20F、うつ伏せ 前転 19F・後転 24F。
    getupRollIntang: { back: { fwd: 19, back: 20 }, front: { fwd: 19, back: 24 } },
    // 弱の連段 (S-M8。UFD): 弱1 1.8% F2・総 17F (F5 から弱2へ)、弱2 1.0% F2・総 20F (F6 から連打へ)。
    // 連打ループ (0.6%) はエンジンに表現なしのため、3段目はフィニッシャー 2.0% F3・総 38F を置く (近似)。
    jabChain: { stages: [{ damage: 1.8, startupF: 2, activeF: 1, recoveryF: 14, chainFromF: 5, baseKb: 148, growthKb: 0.50, angleDeg: 361 }, { damage: 1.0, startupF: 2, activeF: 1, recoveryF: 17, chainFromF: 6, baseKb: 148, growthKb: 0.40, angleDeg: 361 }, { damage: 2.0, startupF: 3, activeF: 1, recoveryF: 34, baseKb: 439, growthKb: 1.96, angleDeg: 361 }] },
    colors: { main: "#f08c21", dark: "#9c5510", light: "#ffc078", accent: "#ffffff", skin: "#f8f9fa" },
    // カラー8色 (196F)。
    palettes: [{ name: "オレンジ", filter: "", main: "#f08c21" }, { name: "赤", filter: "hue-rotate(330deg)", main: "#e52521" }, { name: "青", filter: "hue-rotate(190deg)", main: "#2563eb" }, { name: "緑", filter: "hue-rotate(100deg)", main: "#2f9e44" }, { name: "白", filter: "grayscale(1) brightness(1.6)", main: "#f0f0f0" }, { name: "黒", filter: "grayscale(1) brightness(0.45)", main: "#2b2b2b" }, { name: "紫", filter: "hue-rotate(231deg)", main: "#7c3aed" }, { name: "黄", filter: "hue-rotate(19deg)", main: "#ffd60a" }],
    moves: {
      jab: { damage: 1.8, startup: fr(2), active: fr(1), recovery: fr(14), baseKb: 148, growthKb: 0.50, angleDeg: 361 }, // 3連ジャブ (弱1 1.8%・BKB 20/KBG 35 → 比率法 148/0.50) (弱1 1.8% F2・総 17F、弱2 1.0% F2・総 20F、フィニッシャー 2.0% F3・総 38F)。連段は jabChain で実装 (S-M8)。
      // 強攻撃: 全体的に速い。走行速度は全キャラ最速 (本家通り)。
      ftilt: { damage: 6, startup: fr(6), active: fr(3), recovery: fr(14), baseKb: 291, growthKb: 2.42, angleDeg: 361, lift: 120, reach: 40, radius: 30, angleUpDamage: 7, angleDownDamage: 7, angleUpBaseKb: 287, angleUpGrowthKb: 2.72, angleDownBaseKb: 287, angleDownGrowthKb: 2.72 }, // 本家: 6%（角度付き 7%）・361°・BKB 40・KBG 80 → 比率法 291/2.42。角度付き 7% は P-1 の角度付き横強機構で再現 (287/2.72)
      utilt: { damage: 6, startup: fr(3), active: fr(5), recovery: fr(19), baseKb: 216, growthKb: 3.78, angleDeg: 84, lift: 220, reach: 30, radius: 36 }, // F-3: 6%・BKB 20/KBG 125 → 比率法 216/3.78 (後半 KBG 110 → 204/3.32 は未再現)。前半 6/7/8% / 後半 5/6% は部位・窓違いで未再現。F-NEW-5: 角度 84° (代表値。110°/84° の2段分けは構造がないため未実施)
      dtilt: { damage: 8, startup: fr(7), active: fr(2), recovery: fr(18), baseKb: 431, growthKb: 1.89, angleDeg: 75, lift: 80, reach: 38, radius: 30, hitstunMod: 3 }, // F-3: 8%・BKB 70/KBG 50 → 比率法 431/1.89 // 下強のヒットストゥン補正 +3F (S-HM1。本家 Hitstun 表)。F-NEW-5: 角度 75° (代表値)
      // ダッシュ攻撃: 本家は前半 6% / 後半 4% (発生 4F / 総 31F)。代表値 (前半) 6%。
      dash: {damage: 6, angleDeg: 70, baseKb: 380, growthKb: 2.72, shieldstunMult: 1.8, startup: fr(4), active: fr(12), recovery: fr(15), hits: [{ damage: 6, startupF: 4, activeF: 4, angleDeg: 70, baseKb: 380, growthKb: 2.72, shieldstunMult: 1.8 }, { damage: 4, startupF: 8, activeF: 8, angleDeg: 70, baseKb: 300, growthKb: 2.04, shieldstunMult: 1.8 }] }, // 前半 6% F4-7 / 後半 4% F8-15 (S-M7。本家)。196Z3 5-3: 角度 70°/70°・BKB55/KBG90・BKB40/KBG90 → 比率法 380/2.72・300/2.04。シールドストゥン倍率 1.75 (Dragdown) S-2911-NEW146: DA の +1 を外す (本家 Shield damage 表では DA は 0)。
      fsmash: { damage: 14, baseKb: 171, growthKb: 6.04, angleDeg: 361, startup: fr(13), active: fr(4), recovery: fr(28) }, // 前半 14%・361°・BKB 28/KBG 100 → 比率法 171/6.04。後半 11% は窓違いで未再現
      usmash: { damage: 16, baseKb: 157, growthKb: 6.60, angleDeg: 80, lift: 300, startup: fr(8), active: fr(4), recovery: fr(43), hits: [{ damage: 16, startupF: 8, activeF: 2, baseKb: 157, growthKb: 6.60, angleDeg: 80 }, { damage: 11, startupF: 10, activeF: 2, baseKb: 101, growthKb: 4.91, angleDeg: 361 }] }, // F-NEW-14: 前半 16% F8-9・80° (BKB 30/KBG 97 → 157/6.60) / 後半 11% F10-11・361° (BKB 10/KBG 100 → 101/4.91)。脚無敵はエンジンに部分無敵なしのため未再現
      dsmash: { damage: 14, startup: fr(6), active: fr(2), recovery: fr(44), baseKb: 179, growthKb: 4.53, angleDeg: 25, backFrames: [5, 6] }, // 外側 14%・25°・BKB 30/KBG 75 → 比率法 179/4.53。後ろ 14% F6-7 は backFrames で追加 (C-NEW-38。スプリットキックで前後両方に当たる・SmashWiki)。内側 12% (196/3.97) は部位別で未再現。脚無敵 6-7F はエンジンに部分無敵なしのため未再現
      // 空中攻撃 (本家フレームデータ準拠): 空Nは 4F 発生・9%、空後は 9F 発生・13%、
      // 空下は多段ドリル (メテオではない)。落下速度は全キャラ最速。
      nair: { damage: 9, startup: fr(4), active: fr(20), recovery: fr(14), landingLagF: 7, autocancel: [[1, 3], [32, Infinity]], baseKb: 119, growthKb: 4.16, angleDeg: 361, hits: [{ damage: 9, startupF: 4, activeF: 3, baseKb: 119, growthKb: 4.16 }, { damage: 6, startupF: 7, activeF: 17, baseKb: 83, growthKb: 3.02 }] }, // 前半 9% F4-6 (BKB 10/KBG 100 → 119/4.16) / 後半 6% F7-23 (BKB 0/KBG 100 → 83/3.02) C-2706-NEW13: 両窓 361° (Dragdown)。
      fair: { damage: 12.2, startup: fr(7), active: fr(21), recovery: fr(15), landingLagF: 18, autocancel: [[45, Infinity]], hits: [{ damage: 1.8, startupF: 7, activeF: 2, fixedKb: 120, angleDeg: 367 }, { damage: 1.2, startupF: 11, activeF: 2, fixedKb: 120, angleDeg: 367 }, { damage: 1.7, startupF: 16, activeF: 2, fixedKb: 120, angleDeg: 367 }, { damage: 2.7, startupF: 21, activeF: 2, fixedKb: 120, angleDeg: 367 }, { damage: 4.8, startupF: 26, activeF: 2, baseKb: 430, growthKb: 2.65, angleDeg: 70 }], landingHit: { damage: 2.0, radius: 60, baseKb: 599, growthKb: 0.53 } }, // H1-H4 367°オートリンク・FKV 120 (SmashWiki Fox 空前。C-2706-NEW15: 旧は角度未指定で既定 33.7°・H2-H4 はフォールバック 50) / H5 4.8%・70°・BKB 60/KBG 103 → 430/2.65 / 着地 2.0%・BKB 100/KBG 35 → 599/0.53
      bair: { damage: 13, startup: fr(9), active: fr(3), recovery: fr(36), landingLagF: 9, autocancel: [[1, 6], [18, Infinity]], baseKb: 134, growthKb: 4.99, angleDeg: 30 }, // 13%・30°・BKB 20/KBG 88 → 比率法 134/4.99。持続 F9-11
      uair: { damage: 15, startup: fr(9), active: fr(5), recovery: fr(21), landingLagF: 13, autocancel: [[1, 8], [25, Infinity]], baseKb: 228, growthKb: 4.90, angleDeg: 85, hits: [{ damage: 5.0, startupF: 9, activeF: 2, fixedKb: 30, angleDeg: 92 }, { damage: 10.0, startupF: 12, activeF: 2, baseKb: 228, growthKb: 4.90, angleDeg: 85 }] }, // 2段 5.0% (固定 30) + 10.0%・85°・BKB 30/KBG 108 → 228/4.90。本家は発生 9F・総 35F (UFD)。F-NEW-12: 1段目 92°
      dair: { damage: 11.4, startup: fr(5), active: fr(19), recovery: fr(25), landingLagF: 17, autocancel: [[1, 4], [28, Infinity]], hits: [{ damage: 1.4, startupF: 5, activeF: 2, fixedKb: 20, angleDeg: 325 }, { damage: 1.4, startupF: 8, activeF: 2, fixedKb: 20, angleDeg: 325 }, { damage: 1.4, startupF: 11, activeF: 2, fixedKb: 20, angleDeg: 325 }, { damage: 1.4, startupF: 14, activeF: 2, fixedKb: 20, angleDeg: 325 }, { damage: 1.4, startupF: 17, activeF: 2, fixedKb: 20, angleDeg: 325 }, { damage: 1.4, startupF: 20, activeF: 2, fixedKb: 20, angleDeg: 325 }, { damage: 3.0, startupF: 23, activeF: 2, baseKb: 417, growthKb: 2.64, angleDeg: 60 }], landingHit: { damage: 1.0, radius: 60, baseKb: 264, growthKb: 1.70 } }, // 多段 1.4%x6 (固定 20・角度 325°。F-NEW-10。BKB は KH 65 vs Dragdown 15 で出典が衝突) + 〆 3.0%・60°・BKB 50/KBG 140 → 417/2.64 + 着地 1.0%・BKB 20/KBG 150 → 264/1.70 (UFD 準拠)
    },
    specials: {
      neutral: { name: "ブラスター", desc: "速いレーザーを連射", behavior: "blaster", damage: 3, baseKb: 120, growthKb: 1.2, lift: 40, startup: fr(11), active: fr(22), recovery: fr(3), reach: 34, radius: 8, projectile: "blaster", projSpeed: 2449, projGravity: 0 }, // 近 3.0% / 遠 1.4% (MOVE_ASSIGN P1-19・UFD)。遠距離は engine 側で 1.4% に減衰 (300px〜、近似しきい値)。ひるみ無しは engine 側で flinchless 実装済み。F-NEW-1/3: 弾速 1150→2449・半径 22→8 (本家 7u/F・半径 1.44u)。寿命はエンジン側
      side: { name: "フォックスイリュージョン", desc: "幻影のダッシュ攻撃", behavior: "dashHit", damage: 8, angleDeg: 85, baseKb: 275, growthKb: 4.16, lift: 120, startup: fr(25), active: fr(5), recovery: fr(25), landingLagF: 16, reach: 40, radius: 40, directProjectile: true }, // 直接飛び道具 (C-F1・196W。SmashWiki: 残像は反射不能の飛び道具・Direct。パリィ時は攻撃側変化なし／防御側 +8F。旧 indirect: true は誤りで防御側 +2F になっていた)。判定は F25-29。ダッシュ開始と判定開始を分ける手段がエンジンにないため突進開始も 25F になる。空中版の総 72F / ヒットラグ無しは未再現。C-F19: 地上版 85° (UFD。空中版 60° は engine 側の分岐で設定済み。旧は地上版の角度未設定で実効約 38-42°。KB 成長は未確認のため角度だけ直す)
      up: {shieldBonus: 5, name: "ファイアフォックス", desc: "炎をまとって狙った方向へ", behavior: "firefox", damage: 38.6, baseKb: 320, growthKb: 3.6, lift: 300, startup: fr(43), active: fr(44), recovery: fr(4), landingLagF: 20, reach: 30, radius: 46, hits: [{ damage: 1.8, startupF: 20, activeF: 1, baseKb: 133, growthKb: 0.29, angleDeg: 105, hitDir: "center", hitlagMult: 0.8, sdiMult: 0.6 }, { damage: 1.8, startupF: 22, activeF: 1, baseKb: 133, growthKb: 0.29, angleDeg: 105, hitDir: "center", hitlagMult: 0.8, sdiMult: 0.6 }, { damage: 1.8, startupF: 24, activeF: 1, baseKb: 133, growthKb: 0.29, angleDeg: 105, hitDir: "center", hitlagMult: 0.8, sdiMult: 0.6 }, { damage: 1.8, startupF: 26, activeF: 1, baseKb: 133, growthKb: 0.29, angleDeg: 105, hitDir: "center", hitlagMult: 0.8, sdiMult: 0.6 }, { damage: 1.8, startupF: 28, activeF: 1, baseKb: 133, growthKb: 0.29, angleDeg: 105, hitDir: "center", hitlagMult: 0.8, sdiMult: 0.6 }, { damage: 1.8, startupF: 30, activeF: 1, baseKb: 133, growthKb: 0.29, angleDeg: 105, hitDir: "center", hitlagMult: 0.8, sdiMult: 0.6 }, { damage: 1.8, startupF: 32, activeF: 1, baseKb: 133, growthKb: 0.29, angleDeg: 105, hitDir: "center", hitlagMult: 0.8, sdiMult: 0.6 }, { damage: 16.0, startupF: 43, activeF: 4, baseKb: 388, growthKb: 4.08, angleDeg: 60, hitDir: "aim" }, { damage: 10.0, startupF: 47, activeF: 26, baseKb: 507, growthKb: 2.27, angleDeg: 60, hitDir: "aim" }] }, // ため 43F で発射。炎 1.8%x7 (F20-32。BKB 20/KBG 20 → 133/0.29) + 16.0% (F43-46。BKB 70/KBG 60 → 388/4.08・60°) + 移動中 10.0% (F47-72。507/2.27・60°。BKB 85/KBG 50 → 比率法 507/2.27。F-NEW-7: クリーンと同一の仮定は誤り)
      down: { name: "リフレクター", desc: "飛び道具を跳ね返すバリア", behavior: "reflector", damage: 2, angleDeg: 10, baseKb: 404, growthKb: 0.48, lift: 100, startup: fr(3), active: fr(21), recovery: fr(12), reach: 40, radius: 52, hitWindow: [fr(3), fr(4)] }, // 発生 3F (UFD。旧 4F は誤り)。総 36F。無敵 2-3F は engine 側で実装 (F2-3)。反射は F4-23。保持 / 空中滞空はエンジンに表現なし。反射窓は active 窓 (F3-23)。C-2906-NEW202: 攻撃角度 10° (地上。本家 Dragdown)。空中 24° は単発経路に地上/空中分割がないため未表現 (groundAngleDeg/airAngleDeg は多段経路のみ)。攻撃 KB は地上 BK66/KS32 → 比率法 404/0.48 で既存値と一致。空中 BK66/KS45 → 417/0.68 は表現場所なし (leftover)。
    },
  },
  joker: {
    id: "joker", name: "ジョーカー", nameEn: "Joker",
    desc: "ペルソナ5の主人公。反逆ゲージが溜まるとアルセーヌを召喚し、全ての技が強化される。銃とナイフのラッシュダウン。",
    // 本家数値 (SmashWiki / UFD / Kurogane Hammer / Dragdown。調査 joker-research.md):
    // 体重 93、走行 2.06、歩行 1.12、初速 1.9、空中速度 1.1、落下速度 1.63、
    // 早落とし 3.097、重力 0.127、フルジャンプ 32.5u、小ジャンプ 14.2u、
    // 2段ジャンプ 34.0u、トラクション 0.13、空中加速 合計 0.08、
    // シールド半径 11.8u、scale 0.98、ジャンプスクワット 3F、壁ジャンプ可、テザー可。
    // 換算: walk = 本家/1.76、run/dash = 本家×0.852、airSpeed = 本家/1.208、
    // fallSpeed = 本家/1.5、fastFallMult = 3.097/1.63、gravity = 本家/0.087、
    // traction = 本家×20980、airAccel = 0.08 (マリオと同じ)、
    // jumpVel = √(2×1826×1.46×32.5×5.83)、doubleJumpVel = √(2×1826×1.46×34.0×5.83) (S-2911-NEW205 で再較正済み)、
    // shortJumpMult = √(14.2/32.5)、shieldR = (11.8-0.45)×5.6。
    weight: 93, walkSpeed: 0.64, runSpeed: 1.76, dashSpeed: 1.62,
    traction: 2514, airSpeed: 0.91, airAccel: 1548,
    // TODO(未確認): ダッシュ持続フレーム (dashFrames)。出典に記載なしのため省略 (既定 10F)。
    fallSpeed: 1.09, fastFallMult: 1.9,
    // jumpVel は較正済み式値 (def÷0.9219 ≒ -1006) に ×0.9219 を掛けて調整済み (C-2906-NEW320。GRAVITY=1683 への 5.375 基準統一に伴う再調整)。doubleJumpVel は S-2911-NEW205: 離散積分込みで本家二段ジャンプ高さ表 (R-NEW387) に一致するよう再較正。
    jumpVel: -927, doubleJumpVel: -958, shortJumpMult: 0.66, gravity: 1.46, jumps: 1,
    jumpSquatF: 3, canWallJump: true,
    // 回避 (UFD): その場 総 20F (無敵 3-17)、前転 総 29F (無敵 4-15)、
    // 後転 総 34F (無敵 5-16)、空中 (無方向) 総 47F (無敵 3-30)。
    // UFD の "20/25" は総 20F / 陳腐化 25F と読む (マリオと同じ表記)。
    dodges: { spot: [20, 3, 17], rollFwd: [29, 4, 15], rollBack: [34, 5, 16], air: [47, 3, 30] },
    // 方向別空中回避の総F (UFD)。無敵は全方向 3-21F。
    airDodgeDirTotals: { down: 67, diagDown: 73, side: 83, diagUp: 90, up: 100 },
    // 陳腐化は総F +5 (スポット・前転・後転・空中とも。検証 E9)。
    dodgeStale: { spot: 25, rollFwd: 34, rollBack: 39, air: 52 },
    // TODO(未確認): w / h (身長・横幅の px 値)。本家単位での身長が未確認のため
    // 細身・やや小柄として仮置き (マリオ w54/h78・マルス w63/h95 が参考)。
    w: 54, h: 88, shieldR: 62.2, // 盾 11.564u (Alex補正値)。(11.564-0.45)×5.6 (2026-11-22 P2-17)。
    grabReach: { stand: 72, dash: 77, pivot: 117 }, // 立ち 12.3u / ダッシュ 13.2u / ピボット 20.0u (SmashWiki「Joker (SSBU)/Grab」最遠端 ×5.83)。2026-11-22 P0-1 新設。
    heavyLandingF: 4, // landing_heavy_frame 4 (Dragdown 生データ)
    // つかみリーチは 2026-11-22 P0-1 で SmashWiki 最遠端から設定済み。
    // TODO(未確認): 床起き上がりロールの無敵終了F (getupRollIntang)。
    // Dragdown の Getup_option_data にジョーカーの記載を確認できず省略 (既定 22F)。
    // 床起き上がり攻撃 (Dragdown): 仰向け・うつ伏せとも 7% F15-25・総 46F・
    // 角度 48°・BKB 80・KBG 48・無敵 1-25F。
    getupAttack: { back: { damage: 7, startF: 15, endF: 25, totalF: 46 }, front: { damage: 7, startF: 15, endF: 25, totalF: 46 } },
    getupAttackKb: { baseKb: 489, growthKb: 1.63, angleDeg: 48 }, // C-2906-NEW235: 床起き上がり攻撃 7%・BKB80/KBG48 → 比率法 489/1.63・48°（リンク・DK・フォックスと共通の全キャラ共通値。旧エンジン既定 712/1.08・33.7° は誤り）
    // 転倒起き上がり攻撃 (Dragdown): 5% F19-32・総 50F・361°・BKB 60/KBG 50・無敵 1-7F。
    tripAttack: { damage: 5, startF: 19, endF: 32, totalF: 50 },
    colors: { main: "#1f1f24", dark: "#0d0d0f", light: "#9ca3af", accent: "#e52521", skin: "#ffcf9e" },
    // カラー8色 (SmashWiki オルトコスチューム / Dragdown の画像一覧:
    // Default・Purple・Blue・Yellow・Red・White・School・School White)。
    // TODO(未確認): 各色の正確なメイン色と filter 値は近似。統合時に要確認。
    palettes: [
      { name: "黒", filter: "", main: "#1f1f24" },
      { name: "紫", filter: "hue-rotate(150deg)", main: "#7c3aed" },
      { name: "青", filter: "hue-rotate(190deg)", main: "#2563eb" },
      { name: "黄", filter: "hue-rotate(49deg)", main: "#ffd60a" },
      { name: "赤", filter: "hue-rotate(330deg)", main: "#e52521" },
      { name: "白", filter: "grayscale(1) brightness(1.6)", main: "#f0f0f0" },
      { name: "制服", filter: "grayscale(1) brightness(0.85)", main: "#6b7280" },
      { name: "制服白", filter: "grayscale(1) brightness(1.4)", main: "#e5e5e0" },
    ],
    moves: {
      // 弱攻撃: 3 連ジャブ (下記 jabChain)。ここの単発定義はフォールバック。
      jab: { damage: 2.0, baseKb: 200, growthKb: 0.45, angleDeg: 361, startup: fr(4), active: fr(2), recovery: fr(17) }, // 検証 E1: 総 23F (UFD。ドラフトの 24F は Dragdown 値)。
      // 横強: 2 段 (1段目 3.0% F8-9・固定KB 20、2段目 5.0% F13-15・35°・
      // BKB 45/KBG 110 → 351/2.91)。総 34F。角度付き可 (全角度 同ダメージ)。
      // 注: 2段目の角度・KBG は出典が衝突 (KH: 25°/KBG 105、Dragdown: 35°/KBG 110)。
      // 検証 E4: Dragdown を採用 (35°/KBG 110)。総Fは検証 E1 で 35F → 34F。
      // 下向き横強が最もふっとばす (UFD 注記) が、角度別 KB の数値は未確認。
      ftilt: { damage: 3.0, fixedKb: 20, angleDeg: 40, startup: fr(8), active: fr(8), recovery: fr(18), baseKb: 351, growthKb: 2.91, lift: 120, reach: 40, radius: 30,
        hits: [
          { damage: 3.0, startupF: 8, activeF: 2, fixedKb: 20, angleDeg: 40 },
          { damage: 5.0, startupF: 13, activeF: 3, baseKb: 351, growthKb: 2.91, angleDeg: 35 },
        ] },
      // 上強: 初段 4.0% F8 (固定KB 150・角度 約110°・多部位で 100-123°)、
      // 多段 1.0%×3 F10-19 (固定KB 20・367°・再ヒット間隔 3F)、
      // 〆 1.0% F20-23 (90°・BKB 35/KBG 270 → 469/3.06)。総 40F (検証 E1)。
      // 注: hits[] は再ヒット間隔を表現できないため、多段は F10-19 の 1 区間で
      // 近似 (エンジン側で再ヒット間隔 3F の対応が必要。TODO)。
      utilt: { damage: 4.0, fixedKb: 150, angleDeg: 110, startup: fr(8), active: fr(16), recovery: fr(16), baseKb: 469, growthKb: 3.06, lift: 200, reach: 30, radius: 38,
        hits: [
          { damage: 4.0, startupF: 8, activeF: 2, fixedKb: 150, angleDeg: 110 },
          { damage: 1.0, startupF: 10, activeF: 10, fixedKb: 20, carry: true, angleDeg: 367 }, // S-0306-NEW1: 367°段に carry: true (オートリンク運び)
          { damage: 1.0, startupF: 20, activeF: 4, baseKb: 469, growthKb: 3.06, angleDeg: 90 },
        ] },
      // 下強: 6.0% F8-14。早 F8-9 (75°)、中 F10-11 (82°)、遅 F12-14 (85°)。
      // BKB 75/KBG 66 → 478/2.00 (全窓共通)。総 37F (検証 E1)。
      dtilt: { damage: 6.0, baseKb: 478, growthKb: 2.00, angleDeg: 75, startup: fr(8), active: fr(7), recovery: fr(22), lift: 80, reach: 42, radius: 30,
        hits: [
          { damage: 6.0, startupF: 8, activeF: 2, baseKb: 478, growthKb: 2.00, angleDeg: 75 },
          { damage: 6.0, startupF: 10, activeF: 2, baseKb: 478, growthKb: 2.00, angleDeg: 82 },
          { damage: 6.0, startupF: 12, activeF: 3, baseKb: 478, growthKb: 2.00, angleDeg: 85 },
        ] },
      // ダッシュ攻撃: 1段目 2.0% F6-7 (固定KB 70・角度 35°。部位で
      // 35/40/50/25/10/15°・固定KB 70/80/50/40/30/25 と分かれるが代表値で近似)、
      // 2段目 6.0% F15-21 (361°・BKB 60/KBG 85 → 409/2.57)。総 45F (検証 E1)。
      dash: { damage: 2.0, fixedKb: 70, angleDeg: 35, startup: fr(6), active: fr(16), recovery: fr(23), baseKb: 409, growthKb: 2.57, lift: 150, reach: 46, radius: 34,
        hits: [
          { damage: 2.0, startupF: 6, activeF: 2, fixedKb: 70, angleDeg: 35 },
          { damage: 6.0, startupF: 15, activeF: 7, baseKb: 409, growthKb: 2.57, angleDeg: 361 },
        ] },
      // 前スマッシュ: 14.0% F16-18・361°・BKB 40/KBG 98 → 239/5.92。総 47F (検証 E1)。
      // ため保持は F5 から (エンジンの汎用ため処理)。
      fsmash: { damage: 14.0, baseKb: 239, growthKb: 5.92, angleDeg: 361, startup: fr(16), active: fr(3), recovery: fr(28), reach: 48, radius: 36 },
      // 上スマッシュ: 12.0% F10-14・83°・BKB 43/KBG 100 → 278/5.29。総 51F (検証 E1)。
      // ため保持は F4 から。アルセーヌ版の右腕は intangible F12-17＋6% ダメージ制
      // アーマー F7-11 (本家 UFD。エンジンに部位 intangible の表現がないため未実装
      // TODO。C-2106-NEW7: 旧コメントの「右腕無敵 F10-14」は誤り。本家は無敵では
      // なく intangible で、フレームも違う。素の上スマの腕無敵は未確認)。
      usmash: { damage: 12.0, baseKb: 278, growthKb: 5.29, angleDeg: 83, lift: 260, startup: fr(10), active: fr(5), recovery: fr(36) },
      // 下スマッシュ: 前 12.0% F12-13 (32°・BKB 30/KBG 93 → 202/4.92)、
      // 後ろ 12.0% F16-17 (30°・BKB 35/KBG 93 → 230/4.92)。総 51F (検証 E1: UFD 51 を採用)。
      // 注: 総Fは出典が衝突 (UFD 51 / Dragdown 52 / KH FAF 46)。検証 E1 で UFD 51 に統一。
      dsmash: { damage: 12.0, baseKb: 202, growthKb: 4.92, angleDeg: 32, startup: fr(12), active: fr(6), recovery: fr(33), reach: 50, radius: 34,
        backDamage: 12, backFrames: [15, 16], backAngleDeg: 30, backBaseKb: 230, backGrowthKb: 4.92 },
      // 空N: 7.0% F12-27・46°・BKB 35/KBG 93 → 269/3.16。総 54F・着地隙 8F・(検証 E1)
      // AC F1-4・F48〜。アルセーヌ版は背後にも別判定 (+4.0%) が出る。
      nair: { damage: 7.0, baseKb: 269, growthKb: 3.16, angleDeg: 46, startup: fr(12), active: fr(16), recovery: fr(26), landingLagF: 8, autocancel: [[1, 4], [48, Infinity]] },
      // 空前: 1段目 2.0% F7-8 (367°・BKB 70/KBG 25 → 420/0.38。部位で
      // 367/76/80°・KBG 25/50/5 と分かれるが代表値で近似)、
      // 2段目 5.0% F12-14 (361°・BKB 46/KBG 125 → 370/3.31)。総 47F・(検証 E1)
      // 着地隙 12F・AC F1-3・F42〜。
      fair: { damage: 2.0, baseKb: 420, growthKb: 0.38, angleDeg: 367, startup: fr(7), active: fr(8), recovery: fr(32), landingLagF: 12, autocancel: [[1, 3], [42, Infinity]],
        hits: [
          { damage: 2.0, startupF: 7, activeF: 2, baseKb: 420, growthKb: 0.38, carry: true, angleDeg: 367 }, // S-0306-NEW1: 367°段に carry: true (オートリンク運び)
          { damage: 5.0, startupF: 12, activeF: 3, baseKb: 370, growthKb: 3.31, angleDeg: 361 },
        ] },
      // 空後: 9.0% F7-8・43°・BKB 54/KBG 90 → 361/3.74。総 31F・着地隙 9F・(検証 E1)
      // AC F1-3・F30〜。本家屈指の空後 (発生 7F・後隙 22F)。
      bair: { damage: 9.0, baseKb: 361, growthKb: 3.74, angleDeg: 43, startup: fr(7), active: fr(2), recovery: fr(22), landingLagF: 9, autocancel: [[1, 3], [30, Infinity]] },
      // 空上: 多段 0.75% F5-18 (ID 0: 80°・BKB 20/KBG 80 → 194/0.83・地上の相手のみ、
      // ID 1: 367° オートリンク・BKB 30/KBG 100・空中の相手のみ。再ヒット間隔 4F)、
      // 〆 3.0% F20-21 (80°・BKB 50/KBG 155 → 431/2.93)。総 39F・着地隙 14F・(検証 E1・E5)
      // AC F1-4・F40〜。注: 多段は再ヒット間隔の表現がなく 1 区間で近似 (TODO)。
      // C-1306-NEW3: MultiHit に地上のみ/空中ののみのフィールドがなく、段の選択時に
      // 被害者の接地を見ないため、ID 0 (80°・地上のみ) と ID 1 (367°・空中ののみ) の
      // 区別は付けられない。近似として多段は 1 区間 367°+carry (S-0306-NEW1 と同じ
      // パターン。ジョーカー上強の多段定義を参考) とし、空中の相手を運んでドラッグ
      // ダウンに繋げる。地上の相手への 80° 小ポップは失われるが、carry でふっとびが
      // 抑制され被害者はその場に残るため〆は繋がる。KB 値は ID 0 の 184/0.83 のまま
      // (carry 中はふっとびが運び速度で上書きされるため ID 1 の BKB 30/KBG 100 は
      // 観測不能。0.7% での比率法換算も未確認のため数値は捏造しない)。
      uair: { damage: 0.75, baseKb: 194, growthKb: 0.83, angleDeg: 80, startup: fr(5), active: fr(17), recovery: fr(17), landingLagF: 14, autocancel: [[1, 4], [40, Infinity]],
        hits: [
          { damage: 0.75, startupF: 5, activeF: 14, baseKb: 194, growthKb: 0.83, carry: true, angleDeg: 367 }, // C-1306-NEW3: 367°段に carry: true (オートリンク運び)。C-2106-NEW6: 多段 0.7%→0.75% (UFD)
          { damage: 3.0, startupF: 20, activeF: 2, baseKb: 431, growthKb: 2.93, angleDeg: 80 },
        ] },
      // 空下: 8.0% F13-16・38°・BKB 40/KBG 100 → 296/3.78。総 46F・着地隙 11F・(検証 E1)
      // AC F1-3・F40〜。素のジョーカーにメテオなし (アルセーヌ版のみ F15-16 で
      // メテオ 8.0%・270°・BKB 35/KBG 96 → 279/3.63)。
      dair: { damage: 8.0, baseKb: 296, growthKb: 3.78, angleDeg: 38, startup: fr(13), active: fr(4), recovery: fr(29), landingLagF: 11, autocancel: [[1, 3], [40, Infinity]] },
    },
    // 弱の連段 (UFD/KH): 弱1 2.0% F4-5・総 23F (F7 から弱2へ)、
    // 弱2 1.5% F3-4・総 23F (F11 から弱3へ)、弱3 4.0% F3-4・総 34F。検証 E1。
    // 弱1・弱2 は角度 361/180 (2 個目の判定が 180°)。
    jabChain: { stages: [
      { damage: 2.0, startupF: 4, activeF: 2, recoveryF: 17, chainFromF: 7, baseKb: 200, growthKb: 0.45, angleDeg: 361 },
      { damage: 1.5, startupF: 3, activeF: 2, recoveryF: 18, chainFromF: 11, baseKb: 163, growthKb: 0.40, angleDeg: 361 },
      { damage: 4.0, startupF: 3, activeF: 2, recoveryF: 29, baseKb: 398, growthKb: 1.81, angleDeg: 361 },
    ] },
    specials: {
      // 通常必殺: ガン。1 発 F12・総 36F (2 発目 61F・3 発目 92F)。
      // 近/中/遠 5.0/3.0/1.0%・361°・BKB 5/1/0・KBG 75/50/0。
      // 間接攻撃 (indirect: 飛び道具ではなく、反射不可・リンクの盾でも防げない。
      // SmashWiki「Gun」)。距離でダメージ・ふっとびが減衰し、最遠ではふっとびなし。
      // 派生 (前ダッシュ F20/総 39F・後ろダッシュ F22/総 45F・ジャンプ F10/17/24/31・
      // 空中スピン F12〜54・空中下向き F7/21/35/44) はエンジン未対応 (TODO)。
      // TODO(未確認): 弾速 (間接判定の到達速度)。出典に数値なし。エンジンでは
      // ブラスター相当の 1150px/s を仮置き。
      neutral: { name: "ガン", desc: "銃を撃つ。距離で威力が減衰する間接攻撃", behavior: "gun", damage: 5.0, baseKb: 94, growthKb: 1.98, angleDeg: 361, lift: 40, startup: fr(12), active: fr(1), recovery: fr(23), reach: 34, radius: 22, indirect: true },
      // 横必殺: エイハ。発生 16F・総 52F。飛び道具の接触 1.0% (361°・
      // BKB 35/KBG 20 → 218/0.23)、接触の 1F 後に爆発 2.0% (75°・BKB 20/
      // KBG 210 → 309/3.17)。爆発はシールドでは起きない。
      // 呪い: 再ヒット間隔 45F で 1% ずつ (1v1)、合計 11%。使用時に少し浮く。
      // TODO(未確認): 飛び道具の速度・射程・寿命 (判定窓は F16-42)。エンジンでは
      // 弾速 600px/s・寿命 2.5 秒を仮置き。
      side: { name: "エイハ", desc: "呪いの弾を放つ。当たると爆発し、呪いで削る", behavior: "eiha", damage: 1.0, baseKb: 218, growthKb: 0.23, angleDeg: 361, lift: 60, startup: fr(16), active: fr(27), recovery: fr(9), reach: 34, radius: 26, projectile: "eiha" },
      // 上必殺: グラップリングフック。発生 20F・総 59F (地上) / 44F (空中)。
      // F12 で崖につかまる (テザー)。特殊落下にならない。
      // 地上: 相手をつかむと投げ 11.0% (78°・BKB 75/KBG 40 → 442/1.97)。
      // 空中: つかめず攻撃 5.0% F20-23 (55°・BKB 76/KBG 56 → 460/1.48・総 44F。検証 E8)。
      // TODO(未確認): テザーの到達範囲 (単位)。「非常に高い垂直リーチ」とのみ記載。
      // エンジンでは崖から 220px/160px 以内でテザー成立 (サムスのテザー判定と同じ半径)。
      up: { name: "グラップリングフック", desc: "フックで崖や相手をつかむ", behavior: "grapplingHook", damage: 11.0, baseKb: 442, growthKb: 1.97, angleDeg: 78, lift: 200, startup: fr(20), active: fr(7), recovery: fr(32), reach: 30, radius: 44 },
      // 下必殺: 反逆の守り。構え開始 F3・総 52F (最小使用時。長押しの後隙 33F・
      // 最大保持 60F)。被弾時: ダメージ 0.4 倍・ふっとびなし・反逆ゲージが
      // 被ダメージ × 6.7368 × 1.3 × 0.4 だけ溜まる (28.6% でゲージ満タン)。
      // ヒットストゥン 1.1 倍・ヒットラグ 1.5 倍。ブロック後のみ反撃可:
      // 反撃 2.4% F8-9・総 30F・無敵 1-14F・50°・固定KB 82・KBG 100。
      // def の active は構え窓 (F3-51) を表す (draft の 17F から変更。
      // 総 52F = 3+49+0。保持 60F はエンジン側で totalOverride で延長)。
      down: { name: "反逆の守り", desc: "攻撃を受けて反逆ゲージを溜める。反撃もできる", behavior: "rebelsGuard", damage: 2.4, fixedKb: 82, baseKb: 535, growthKb: 1.66, angleDeg: 50, lift: 100, startup: fr(3), active: fr(49), recovery: fr(0), reach: 40, radius: 48 },
    },
  },
  krool: {
    id: "krool", name: "キングクルール", nameEn: "King K. Rool", desc: "最重量級のワニの王。王冠と大砲、プロペラパック。",
    // 本家数値 (SmashWiki / UFD): 体重 133 (全キャラ最重)、走行 1.63、歩行 1.218、
    // 空中速度 1.122、落下速度 1.75、重力 0.105、フルジャンプ 34.35、2段ジャンプ 33.5。
    // engine 換算は既存キャラと同じ式 (walk = 本家/1.76、run = 本家×0.852、
    // airSpeed = 本家/1.208、fallSpeed = 本家/1.5、gravity = 本家/0.087、
    // jumpVel = √(2×2600×gravity×(単位×5.83)))。
    // jumpVel は較正済み式値 (def÷0.9219 ≒ -916) に ×0.9219 を掛けて調整済み (C-2906-NEW320。GRAVITY=1683 への 5.375 基準統一に伴う再調整)。doubleJumpVel は S-2911-NEW205: 離散積分込みで本家二段ジャンプ高さ表 (R-NEW387) に一致するよう再較正。
    weight: 133, walkSpeed: 0.77, runSpeed: 1.267, dashSpeed: 1.652, traction: 2213, airSpeed: 0.83, airAccel: 967, dashFrames: 10, fallSpeed: 1.133, jumpVel: -844, doubleJumpVel: -852, shortJumpMult: 0.64, gravity: 1.207, jumps: 1,
    canWallJump: false,
    // 回避 (本家 UFD 準拠): その場 23F (無敵 3-18)、前転 32F (4-16)、後転 37F (5-17)、空中 46F (4-30)。
    dodges: { spot: [23, 3, 18], rollFwd: [32, 4, 16], rollBack: [37, 5, 17], air: [46, 4, 30] },
    airDodgeDirTotals: { down: 64, diagDown: 74, side: 78, diagUp: 88, up: 102 },
    dodgeStale: { spot: 27, rollFwd: 36, rollBack: 41, air: 59 },
    w: 88, h: 92,
    shieldR: 85.7, // 盾半径 15.753u。(15.753-0.45)×5.6 (196Z3 1-1)。
    dashHeightFactor: 0.65, // 四つん這いで走る (SmashWiki「King K. Rool (SSBU)」)。2026-11-22 P1-7。
    grabReach: { stand: 117, dash: 90, pivot: 157 },
    // 床起き上がり攻撃 (Dragdown): 仰向け 7% F19-23・総 45F、うつ伏せ 7% F19-25・総 45F。
    getupAttack: { back: { damage: 7, startF: 19, endF: 23, totalF: 45 }, front: { damage: 7, startF: 19, endF: 25, totalF: 45 } },
    // 転倒攻撃 (C-N6。本家 Dragdown: 5%・F19–26・総 49F)。
    tripAttack: { damage: 5, startF: 19, endF: 26, totalF: 49 },
    // 床起き上がりロールの無敵終了F (Dragdown): 仰向け 前転 21F・後転 22F、うつ伏せ 前転 19F・後転 24F。
    getupRollIntang: { back: { fwd: 21, back: 22 }, front: { fwd: 19, back: 24 } },
    // 弱の連段 (S-M8。UFD): 弱1 2.5% F4-5・総 24F、弱2 2.5% F3-4・総 27F、弱3 7.0% F5-8・総 33F。
    // chainFromF は UFD の移行フレームが DATA に無いため、判定終了+3F の近似値。
    jabChain: { stages: [{ damage: 2.5, startupF: 4, activeF: 2, recoveryF: 18, chainFromF: 8, hitstunMod: 4, baseKb: 199, growthKb: 0.51, angleDeg: 361 }, { damage: 2.5, startupF: 3, activeF: 2, recoveryF: 22, chainFromF: 7, hitstunMod: 4, baseKb: 170, growthKb: 0.51, angleDeg: 361 }, { damage: 7.0, startupF: 5, activeF: 4, recoveryF: 24, baseKb: 394, growthKb: 2.45, angleDeg: 361 }] }, // 弱1-2 +4F (S-HM1。本家 Hitstun 表)。弱1 2.5%・BKB 30/KBG 30 → 199/0.51 / 弱2 2.5%・BKB 25/KBG 30 → 170/0.51 / 弱3 7.0%・BKB 60/KBG 72 → 394/2.45
    colors: { main: "#4da53f", dark: "#2c6b24", light: "#9ed98e", accent: "#ffd60a", skin: "#5cb84a" },
    // カラー8色 (196F)。
    palettes: [{ name: "緑", filter: "", main: "#4da53f" }, { name: "赤", filter: "hue-rotate(249deg)", main: "#e52521" }, { name: "青", filter: "hue-rotate(109deg)", main: "#2563eb" }, { name: "紫", filter: "hue-rotate(150deg)", main: "#7c3aed" }, { name: "茶", filter: "hue-rotate(276deg)", main: "#8d5524" }, { name: "白", filter: "grayscale(1) brightness(1.6)", main: "#f0f0f0" }, { name: "黒", filter: "grayscale(1) brightness(0.45)", main: "#2b2b2b" }, { name: "金", filter: "hue-rotate(292deg)", main: "#d4a017" }],
    moves: {
      // 弱攻撃: 本家は 2.5% / 2.5% / 7.0% の 3 連ジャブ (発生 4/3/5F / 総 24/27/33F)。
      jab: { damage: 2.5, startup: fr(4), active: fr(2), recovery: fr(18), reach: 44, radius: 34, baseKb: 199, growthKb: 0.51, angleDeg: 361 }, // 3連ジャブ (弱1 2.5%・BKB 30/KBG 30 → 比率法 199/0.51) (弱1 2.5% F4-5・総 24F、弱2 2.5% F3-4・総 27F、弱3 7.0% F5-8・総 33F)。連段は jabChain で実装 (S-M8)。
      // 強攻撃 (本家 UFD): 横強 11.0% (近) / 12F / 42F、ベリーアーマー F5-11 (engine 側)。
      // 上強 12.5% / 5F / 37F、下強 13.0% (クリーン) / 13F / 42F。下強の埋めは
      // engine の埋めがヘッドバット専用のため未再現。
      ftilt: { damage: 11, tip: 13, startup: fr(12), active: fr(2), recovery: fr(28), baseKb: 396, growthKb: 3.73, angleDeg: 361, lift: 120, reach: 52, radius: 34 }, // 本家: 根元 11%・先端 13%・361°・BKB 64・KBG 76 → 比率法 396/3.73。先端 13% (BKB 60/KBG 80 → 380/4.31) はチップ倍率で近似。判定 F12-13・総 42F (UFD。196C: 旧 active 3F/recovery 27F)
      utilt: { damage: 12.5, startup: fr(5), active: fr(9), recovery: fr(23), baseKb: 309, growthKb: 4.93, angleDeg: 50, lift: 230, reach: 34, radius: 40, hits: [{ damage: 12.5, startupF: 5, activeF: 2, baseKb: 309, growthKb: 4.93, angleDeg: 50 }, { damage: 8.9, startupF: 7, activeF: 7, baseKb: 418, growthKb: 2.96, angleDeg: 82 }] }, // 判定 F5-6 (早 12.5%・50°・BKB 50/KBG 90 → 309/4.93) / F7-13 (遅 外側 8.9%・82°・BKB 66/KBG 72 → 418/2.96。内側 7.4%・BKB 66/KBG 72 → 426/2.56 は位置別で未再現)。総 37F (UFD。196C: 旧 active 4F/recovery 28F)
      // 下強は地上 8% + 埋め / 空中 13% で埋めなし (本家)。ダメージの切り替えと
      // 埋め・衝撃波はエンジン側 (attackDefOf / 汎用ヒット経路) で行う。def の 13% は空中版。
      dtilt: { damage: 13, startup: fr(13), active: fr(3), recovery: fr(26), baseKb: 247, growthKb: 4.82, lift: 90, reach: 48, radius: 32 }, // 空中版 早 13%・BKB 40/KBG 85 → 247/4.82。空中版 遅 10% (BKB 80/KBG 50 → 479/2.27)・地上版 埋め 8% (BKB 30/KBG 50 → 204/1.89)・地上版 遅 7% (BKB 100/KBG 25 → 584/0.85・85°) は地上/空中分岐と埋めの仕組みがなく未再現
      // ダッシュ攻撃: 本家 15.0% (前半) / 7F / 60F、ベリーアーマー F7-28 (engine 側)。
      dash: {shieldBonus: 1, damage: 15, angleDeg: 45, baseKb: 486, growthKb: 3.92, shieldstunMult: 1.15, startup: fr(7), active: fr(19), recovery: fr(34), lift: 150, reach: 52, radius: 38, hits: [{ damage: 15, startupF: 7, activeF: 8, angleDeg: 45, baseKb: 486, growthKb: 3.92, shieldstunMult: 1.15 }, { damage: 11, startupF: 15, activeF: 11, angleDeg: 45, baseKb: 480, growthKb: 2.70, shieldstunMult: 1.15 }] }, // 前半 15% F7-14 / 後半 11% F15-25 (S-M7。本家)。総 60F 維持。196Z3 5-3: 角度 45°/45°・BKB80/KBG61・BKB80/KBG55 → 比率法 486/3.92・480/2.70。シールドストゥン倍率 1.15 (Dragdown)
      // スマッシュ (本家 UFD): 前スマ 19.0% / 19F / 61F、上スマ 17.0% / 3.0% / 8.0% の
      // 3 段 (発生 6/19/22F / 総 71F)、下スマ 18.0% / 22F / 63F。
      fsmash: { damage: 19, baseKb: 172, growthKb: 7.62, reach: 58, radius: 40, startup: fr(19), active: fr(3), recovery: fr(39) }, // 19%・BKB 40/KBG 96 → 比率法 172/7.62 (旧 380/4.5 は baseKb 2.2 倍・growthKb 41% 不足)。判定 F19-21・総 61F (UFD。196C: 旧 active 4F/recovery 38F)
      // 上スマ: 2段目 (3.0%) だけがメテオ (小)。段別 spike で再現。ベリーアーマー F6-19 (engine 側)。
      usmash: { damage: 35, baseKb: 151, growthKb: 6.46, angleDeg: 83, lift: 280, startup: fr(6), active: fr(19), recovery: fr(46), reach: 32, radius: 48, hits: [{ damage: 17.0, startupF: 6, activeF: 6, baseKb: 151, growthKb: 6.46, angleDeg: 83 }, { damage: 8.0, startupF: 19, activeF: 3, baseKb: 370, growthKb: 1.70 }, { damage: 10.0, startupF: 22, activeF: 2, baseKb: 423, growthKb: 2.27 }] }, // H1 17% F6-11 (BKB 31/KBG 90 → 151/6.46・83°。遅 8% F10-11・BKB 32/KBG 84 → 240/3.17 は同一窓の代替のため単段で近似) / H2 8% F19-21 (BKB 60/KBG 45 → 370/1.70。F20 の 3% メテオ 290°・BKB 80/KBG 5 → 457/0.09 と F21 の 3%・BKB 30/KBG 20 → 189/0.38 は代替窓のため未再現。2026-11-18 の spike 削除は KH のヒットボックス表 (290°) を根拠に覆す) / H3 〆 10% F22-23 (BKB 70/KBG 50 → 423/2.27)。頭無敵 6-11F はエンジンに部分無敵なしのため未再現
      dsmash: {shieldBonus: 10, damage: 18, baseKb: 334, growthKb: 6.04, startup: fr(22), active: fr(3), recovery: fr(38), reach: 52, radius: 40, backDamage: 18, backFrames: [21, 23] }, // 本体 18% F22-24・BKB 65/KBG 80 → 比率法 334/6.04。衝撃波 4% F25-26・85°・BKB 80/KBG 30 → 480/0.68 はエンジン側で発生 (下記参照)。総 63F (UFD。196C: 旧 active 4F/recovery 37F)。後ろ 18% F22-24 は backFrames [21, 23] (zoneFrame) で追加 (C-NEW-38。本体は前後 -4.5〜10.5 の1判定のため KB・角度は前と同じ 334/6.04・361°)
      // 空中攻撃 (本家フレームデータ準拠): 空Nは腹スピン 8F・10%、空前は王冠の薙ぎ払い 11F・13%、
      // 空後は後ろ蹴り 8F・13%、空上はアッパーカット 7F・12%、空下は踏みつけ 14F・14% メテオ。
      // メテオは本家でも空下のみだが、空後もメテオにするのはユーザーの要望
      // (engine 内ではリンク・ピカチュウの空下、DK の空前に次ぐ 5 件目)。
      nair: { damage: 12, startup: fr(7), active: fr(24), recovery: fr(14), landingLagF: 9, autocancel: [[1, 3], [40, Infinity]], baseKb: 251, growthKb: 3.70, angleDeg: 361, hits: [{ damage: 12, startupF: 7, activeF: 2, baseKb: 251, growthKb: 3.70 }, { damage: 8, startupF: 9, activeF: 22, baseKb: 136, growthKb: 3.40 }] }, // 判定 F7-8 (早 12%・BKB 40/KBG 70 → 251/3.70) / F9-30 (遅 8%・BKB 13/KBG 90 → 136/3.40)。総 45F (UFD。196C: 旧 active 10F/recovery 28F) C-2706-NEW13: 両窓 361° (Dragdown)。
      fair: { damage: 15.5, startup: fr(11), active: fr(7), recovery: fr(36), landingLagF: 11, reach: 52, radius: 55, autocancel: [[1, 2], [40, Infinity]], baseKb: 199, growthKb: 5.02, angleDeg: 361 }, // S-TH3: 埋め追撃のため判定を大きく。判定 F11 / F12-14 / F15-17。総 54F (UFD。196C: 旧 active 4F/recovery 39F)。早 先端 15.5%・BKB 36/KBG 76 → 199/5.02。根元 13.5% (218/4.45)・遅 先端 10% (207/3.17)・遅 根元 8% (218/2.64) は位置・窓別で未再現 C-2706-NEW13: 全窓 361° (Dragdown)。
      bair: { damage: 14.5, tip: 19, tipBaseKb: 206, tipGrowthKb: 6.74, startup: fr(18), active: fr(3), recovery: fr(28), landingLagF: 14, reach: 50, spike: true, autocancel: [[1, 3], [50, Infinity]], baseKb: 90, growthKb: 4.99, angleDeg: 270, rootAngleDeg: 45 }, // 判定 F18-20・総 49F (UFD。196C: 旧 active 4F/recovery 27F)。甘いメテオ 19%・270°・BKB 45/KBG 85 → 206/6.74 は tip で再現 (遠=拳)。酸っぱい 14.5%・BKB 15/KBG 80 → 90/4.99 は近=腕 (C-NEW-27 と同型の tip 構造。ガノン空下と同型)。酸っぱい判定の 45° は rootAngleDeg (C-NEW-41: 汎用 tip 経路で使用し、近ヒットは 45° で打ち出す)。tipFrom は既定 (reach 50 + radius 34/2 = 67)。プローブ較正が望ましい
      uair: { damage: 14, startup: fr(7), active: fr(13), recovery: fr(51), landingLagF: 13, lift: 230, autocancel: [[1, 2], [70, Infinity]], baseKb: 482, growthKb: 3.63, angleDeg: 85, hits: [{ damage: 14, startupF: 7, activeF: 7, baseKb: 482, growthKb: 3.63, angleDeg: 85 }, { damage: 10, startupF: 14, activeF: 6, baseKb: 508, growthKb: 2.36, angleDeg: 85 }] }, // 判定 F7-13 (早 14%・85°・BKB 84/KBG 60 → 482/3.63。Dragdown 採用。KH 56/85 → 327/5.14 と衝突) / F14-19 (遅 10%・BKB 85/KBG 52 → 508/2.36)。総 71F (UFD。196C: 旧 active 5F/recovery 59F)。2026-12-18 検証: KH の 85/56 は 6.0.0 前の旧値で、現行は 84/60 (SmashWiki 更新履歴「85 base/56 scaling → 84/60」)。比率法 growthKb=7.555×(0.1+d/20)×KBG/100、baseKb=5.65×(18×KBG/100+BKB)−1.05×d×growthKb で早 482.3/3.626・遅 508.4/2.357 となり実装 482/3.63・508/2.36 と一致 (数値変更なし)
      dair: { damage: 9, startup: fr(14), active: fr(8), recovery: fr(39), landingLagF: 14, spike: true, autocancel: [[1, 3], [40, Infinity]], baseKb: 288, growthKb: 4.16, angleDeg: 361, meteorFrames: [13, 14], meteorDamage: 12, meteorBaseKb: 88, meteorGrowthKb: 4.76 }, // 判定 F14-15 (早 メテオ 12%・270°・BKB 10/KBG 90 → 88/4.76) / F16-21 (遅 非メテオ 9%・361°・BKB 40/KBG 20 → 288/4.16)。総 61F (UFD。196C: 旧 active 4F/recovery 43F)。C-NEW-25: meteorFrames [13, 15]→[13, 14] (zoneFrame。実F14-15 のみ。旧は実F16 もメテオになっていた)
    },
    specials: {
      // 通常必殺: ブランダーバス (砲弾)。本家 (SmashWiki): 砲弾はまっすぐ飛んで
      // 徐々に減速し、13%・撃墜 130-150%。約 2 秒で消える。壁や相手に当たると
      // 落ちて、床に着くと消える (爆発はしない)。そのため projectile は専用の
      // "cannonball" (爆発なし・水平飛行) を使う。1 発制限は PROJECTILE_CAPS
      // (cannonball: 1) で実装。B 押し続けで吸引 (エンジン側の vacuum)。
      // 角度 60°・BKB18/KBG92 → 比率法 124/5.21 (6.0.0 強化後。旧 BKB30/KBG70 → 228/3.96 は 6.0.0 前の値)。
      // 総 65F (発生 25 + 判定 4 + 後隙 36。UFD 総F 65。C-2106-NEW2: KH の FAF 70 とは出典間で食い違うが、プロジェクトの総F基準は UFD のため 65F を採用。旧総 69F は「UFD 割り込み可 70F」という誤った帰属に基づくものだった)。
      neutral: { name: "ブランダーバス", desc: "大砲の弾を放つ", behavior: "cannonball", damage: 13, baseKb: 124, growthKb: 5.21, lift: 120, angleDeg: 60, startup: fr(25), active: fr(4), recovery: fr(36), reach: 34, radius: 26, projectile: "cannonball", projSpeed: 700, projGravity: 0 }, // 弾速 700px/s は設計値 (2026-12-18 出典確認: SmashWiki は「終点の3/4を徐々に減速しながら約2秒飛ぶ」のみで速度数値なし。減速 0.9925/tick 込みで飛距離約650px になるよう較正した値)
      // 横必殺: クラウナーラン (王冠ブーメラン)。本家 (SmashWiki / UFD): 往路 9%・
      // 復路 7% (engine が戻り開始で damage=7 に切替)、アイテム化した王冠の
      // 基礎ダメージは 6.0% (投げ実ダメージは本家式 6.0-0.4+速度×1.5。engine 側)。王冠はブーメランのように戻り、受け取れ
      // なければ地面に落ちて誰でも拾えるアイテムになる。王冠が崖外に落ちるか
      // 地面で 12 秒経つとクルールの頭に新しい王冠が戻る。王冠がない間は横必殺は
      // 出せない (engine の crown 状態で管理)。projectile は専用の "crown"。
      side: {shieldBonus: -4.5, name: "クラウナーラン", desc: "王冠を投げると戻ってくる", behavior: "boomerang", damage: 9, baseKb: 250, growthKb: 2.8, lift: 110, startup: fr(27), active: fr(4), recovery: fr(32), reach: 34, radius: 30, projectile: "crown", projSpeed: 660, projGravity: 0 },
      // 上必殺: プロペラパック。上昇系 (spinningKong と同じく判定中 vy=-430)。
      // ヒットは UFD 通り 11/26/41/56/71/86/101F の 7 段 (各 3.0%)、active は
      // fr(95)。上昇速度 -430 は 2026-11-15 不満4点ラウンドの
      // 実測調整 (旧 -600 だと 2段ジャンプ併用で上ブラストを越えて自滅する)。
      // 2026-11-27 修正: 発生中のブースト速度を -430 にクランプし、上昇を
      // 80F で区切った (判定・ヒット段は不変)。地面からの上昇 585.9px、
      // フル復帰の最高到達は全 9 ステージで上ブラスト線以下 (終点で余裕 108.7px、
      // 2段ジャンプ頂点タイミングでも余裕 4.8px)。上昇終了後はバタバタ落下
      // (kroolFlutter。本家)。運搬で被害者をさらに高く上げるには吸引の位置制御の
      // 変更が必要 (別途。吸着は本家にないものとして削除済み。fix-check §62 は期待値更新 #57 (2026-12-14) で本家仕様の期待値に更新済み)。
      up: { name: "プロペラパック", desc: "プロペラで大きく上昇する", behavior: "spinningKong", damage: 9, baseKb: 300, growthKb: 3.4, lift: 300, startup: fr(11), active: fr(95), recovery: fr(26), landingLagF: 30, reach: 0, radius: 35, hitDir: "propeller", hits: [{ damage: 3.0, startupF: 11, activeF: 3 }, { damage: 3.0, startupF: 26, activeF: 3 }, { damage: 3.0, startupF: 41, activeF: 3 }, { damage: 3.0, startupF: 56, activeF: 3 }, { damage: 3.0, startupF: 71, activeF: 3 }, { damage: 3.0, startupF: 86, activeF: 3 }, { damage: 3.0, startupF: 101, activeF: 3, angleDeg: 80, lift: 0 }] }, // U-P0-1: 本家は吸着なし・頭上のプロペラのみ (F11-108・3.0%・リヒット 15F・半径 6.0u=35px・角度 80°)。旧は本家にない吸着 (エンジン側で削除) ＋半径 50px・胸＋前方 32px で地上の隣接相手にも当たっていた。最終段の角度 70°→80° (本家)。
      // 下必殺: ガットチェック (MOVE_ASSIGN P1-2・UFD)。本家はカウンター (反射ではない):
      // 構え F5-28、反撃 1.5倍 (最低 12%・最大 50%)、無敵 F4-15、総 62F、相手を反転。
      // engine の counter 挙動 (マルスと同じ仕組み) で実装。反撃の KB は baseKb/growthKb (380/4.0)。C-2906-NEW244: 反撃は 45° (SW「King K. Rool (SSBU)/Down special」: "angle of 45 unlike most (usually 361..."。BK90/KS56)。
      down: { name: "ガットチェック", desc: "腹で受けて反撃するカウンター", behavior: "counter", damage: 12, baseKb: 380, growthKb: 4.0, angleDeg: 45, lift: 140, startup: fr(5), active: fr(24), recovery: fr(33), reach: 40, radius: 52, counterMult: 1.5, shieldBonus: 1 }, // S-2911-NEW138: 反撃のシールド削り +1 (Shield damage 表: Gut Check 1 (counterattack))
    },
  },
  steve: {
    id: "steve", name: "スティーブ", nameEn: "Steve", desc: "マイクラの冒険者。ツルハシとトロッコ、エリトラ。",
    // 本家数値 (SmashWiki / UFD): 体重 92、走行 1.53、歩行 0.97、空中速度 1.09、
    // 落下速度 1.55、重力 0.09、フルジャンプ 35.4。engine 換算は既存キャラと同じ式。
    // jumpVel は較正済み式値 (def÷0.9219 ≒ -529) に ×0.9219 を掛けて調整済み (C-2906-NEW320。GRAVITY=1683 への 5.375 基準統一に伴う再調整)。doubleJumpVel は S-2911-NEW205: 離散積分込みで本家二段ジャンプ高さ表 (R-NEW387) に一致するよう再較正。
    weight: 92, walkSpeed: 0.725, runSpeed: 1.237, dashSpeed: 1.237, traction: 2028, airSpeed: 0.756, airAccel: 967, dashFrames: 10, crawlFwd: 0.3, crawlBwd: 0.3, fallSpeed: 0.946, jumpVel: -488, doubleJumpVel: -578, shortJumpMult: 0.779, gravity: 0.805, jumps: 1,
    canWallJump: false,
    dodges: { spot: [20, 3, 17], rollFwd: [29, 4, 15], rollBack: [34, 5, 16], air: [54, 3, 30] },
    airDodgeDirTotals: { down: 75, diagDown: 82, side: 92, diagUp: 108, up: 121 },
    dodgeStale: { spot: 25, rollFwd: 35, rollBack: 41, air: 55 },
    w: 58, h: 78,
    shieldR: 55.7, // 盾半径 10.4u。(10.4-0.45)×5.6 (196Z3 1-1)。
    grabReach: { stand: 186, dash: 73, pivot: 73 },
    // 床起き上がり攻撃 (Dragdown): 仰向け 7% F19-25・総 45F、うつ伏せ 7% F19-25・総 45F。
    getupAttack: { back: { damage: 7, startF: 19, endF: 25, totalF: 45 }, front: { damage: 7, startF: 19, endF: 25, totalF: 45 } },
    getupAttackKb: { baseKb: 489, growthKb: 1.63, angleDeg: 48 }, // C-2906-NEW235: 床起き上がり攻撃 7%・BKB80/KBG48 → 比率法 489/1.63・48°（リンク・DK・フォックスと共通の全キャラ共通値。旧エンジン既定 712/1.08・33.7° は誤り）
    tripAttack: { damage: 5, startF: 19, endF: 32, totalF: 50 }, // C-2906-NEW236: 転倒攻撃 5.0%・Hit 1 F19-20・Hit 2 F31-32・Interruptible 50・361°・BK60/KS50 (SW技術頁。エンジン既定 {5,19,26,49} は誤り。C-2906-NEW314: エンジンで D-1 型 2 窓化 [[19,20],[31,32]])
    // 床起き上がりロールの無敵終了F (Dragdown): 仰向け 前転 21F・後転 22F、うつ伏せ 前転 19F・後転 24F。
    getupRollIntang: { back: { fwd: 21, back: 22 }, front: { fwd: 19, back: 24 } },
    colors: { main: "#3fa7d6", dark: "#2b6a8a", light: "#8ed0f0", accent: "#8b5a2b", skin: "#f0c08a" },
    // カラー8色 (196F。本家はスティーブ/アレックス/ゾンビ/エンダーマンの別人格4種×2色。モデル差し替えはできないため衣装色の近似。196E とは別レイヤー)。
    palettes: [{ name: "スティーブ", filter: "", main: "#3fa7d6" }, { name: "アレックス", filter: "hue-rotate(251deg)", main: "#7cb342" }, { name: "ゾンビ", filter: "hue-rotate(247deg)", main: "#4d7c0f" }, { name: "エンダーマン", filter: "grayscale(1) brightness(0.45)", main: "#2b2b2b" }, { name: "赤", filter: "hue-rotate(163deg)", main: "#e52521" }, { name: "黄", filter: "hue-rotate(211deg)", main: "#ffd60a" }, { name: "白", filter: "grayscale(1) brightness(1.6)", main: "#f0f0f0" }, { name: "紫", filter: "hue-rotate(63deg)", main: "#7c3aed" }],
    moves: {
      // 弱・横強・空N・空前・空後・上強・空上・ダッシュ・横スマは素材依存
      // (STEVE_SPEC §5。木・石・鉄・ダイヤ・素手・金の 6 列。エンジン側の
      // STEVE_TOOL_DAMAGE で切り替える。ここの値は §18 の回帰ガード用の代表値)。
      // 弱・横強・空Nの表は 138 で UFD 通りに訂正 ([3.4, 3.7, 4.0, 4.5, 2.7, 3.4]。
      // 旧 [2.7, 3.4, 3.7, 4.0, 2.72, 3.4] は木・石・鉄・ダイヤが 1 段弱かった)。
      jab: { damage: 3.4, baseKb: 240, growthKb: 2.73, angleDeg: 57, startup: fr(4), active: fr(3), recovery: fr(9), reach: 40, radius: 32, shieldstunMult: 0.25 }, // S-2911-NEW182 Plan A: シールドストゥン倍率 0.25 (SmashWiki Shieldstun 頁 m 一覧「スティーブ弱」)。全素材 tier で 4-5F→2F。横強・空N (同一技) への適用は未確認のため保留 // C-2906-NEW363: 弱・横強・空Nは同一技 (UFD「Identical to Jab」)。対地 57°・240 / 対空 45°・279 は被害者の接地で分離 (エンジン側)。BKB/KBG は未確認値 (STEVE_SPEC 由来。2026-12-09 調査班)
      ftilt: { damage: 3.4, startup: fr(4), active: fr(3), recovery: fr(9), baseKb: 236, growthKb: 2.74, angleDeg: 57, lift: 120, reach: 46, radius: 32 }, // 本家(木): 3.4%・BKB 20（対地）・KBG 134 → 比率法 236/2.74。対空は BKB 27・角度 45°・279 (C-2906-NEW363 でエンジン側の被害者接地による分割を実装し、NEW238 を解決)。BKB 20/27・KBG 134 は STEVE_SPEC 由来の未確認値 (Dragdown Frame_Data 頁 404・UFD は GIF 内のため現存ソースで裏取りできず。2026-12-09 調査班)。素材別ダメージは STEVE_TOOL_DAMAGE 参照
      utilt: { damage: 6.5, startup: fr(6), active: fr(4), recovery: fr(6), baseKb: 230, growthKb: 2.7, angleDeg: 86, lift: 220, reach: 32, radius: 36 }, // C-2906-NEW248: 木 tier 6.5% に揃えた（旧 7.15 は石 tier）。C-2906-NEW258: 上強 早 86°（遅 98° は段別角度の仕組みがないため未実装）
      dtilt: { damage: 7.2, startup: fr(12), active: fr(28), recovery: fr(12), baseKb: 210, growthKb: 2.5, angleDeg: 54, lift: 80, reach: 42, radius: 30, hits: [{ damage: 0.8, startupF: 12, activeF: 3, indirect: true, angleDeg: 366 }, { damage: 6.4, startupF: 36, activeF: 4, indirect: true, angleDeg: 54, shieldBonus: -3 }] }, // 下強は間接・非飛び道具 (S-PR2b)。138: 最終段 F36-39 (本家は多段 F12-35 リヒット 6F 毎・最終 F36-39。リヒット構造はエンジン未対応のため単発のまま)。C-2906-NEW258: 再ヒット 366°・最終段 54°。総 52F (UFD。196C: 旧 active 11F/recovery 29F)
      dash: {shieldBonus: 1, damage: 10.4, angleDeg: 50, baseKb: 427, growthKb: 3.09, startup: fr(8), active: fr(6), recovery: fr(17), lift: 140, reach: 46, radius: 34, hits: [{ damage: 10.4, startupF: 8, activeF: 3, angleDeg: 50, baseKb: 427, growthKb: 3.09 }, { damage: 8.4, startupF: 11, activeF: 3, angleDeg: 50, baseKb: 408, growthKb: 2.28 }] }, // 前半/後半 (木 10.4/8.4%。素材別は STEVE_TOOL_DAMAGE[_LATE] で切替。S-M7)。196Z3 5-3: 角度 50°/50°・BKB68/KBG66・BKB66/KBG58 → 比率法 427/3.09・408/2.28
      fsmash: { damage: 15.0, baseKb: 360, growthKb: 4.3, angleDeg: 42, reach: 70, radius: 41, startup: fr(13), active: fr(3), recovery: fr(27) }, // CHAR_SIZES_GRABS §4-1/§6: 横スマ最遠端 19.1u (top基準)。19.1×5.83=111px (reach 70 + radius 41)。2026-11-22 P0-5 (旧 60/36=96px は短かった)。C-2906-NEW248: 木 tier 15.0% に揃えた（旧 16.5 は石 tier）。C-2906-NEW258: 横スマ 42°。判定 F13-15・総 43F (UFD。196C: 旧 active 4F/recovery 26F)
      usmash: { damage: 15.4, baseKb: 277, growthKb: 5.44, angleDeg: 80, lift: 270, startup: fr(8), active: fr(43), recovery: fr(25), hits: [ { damage: 1.0, startupF: 8, activeF: 3, indirect: true, fixedKb: 90, angleDeg: 105, lift: 0, carry: true },  { damage: 0.4, startupF: 14, activeF: 3, indirect: true, fixedKb: 60, angleDeg: 113, lift: 0, carry: true }, { shieldBonus: 1, damage: 14.0, startupF: 49, activeF: 2, indirect: true, baseKb: 277, growthKb: 5.44, angleDeg: 80 }] }, // 全段間接 (S-PR2: パリィ時 +2F)。138: 最終段 F49-50 (本家はマグマ F8-48 リヒット・最終 F49-50。リヒット構造はエンジン未対応のため単発のまま)。196Z3 3-1: 初段・マグマ段に固定 KB (本家 FKB 90/60) + carry (リンク上スマ方式) を入れ、相手をその場に留めて〆まで届かせる (旧は初段が吹っ飛ばし実質 1% だった)。総 76F (UFD。196C: 旧 active 15F/recovery 53F)
      dsmash: { damage: 14.6, baseKb: 341, growthKb: 3.75, angleDeg: 27, startup: fr(8), active: fr(10), recovery: fr(33), backDamage: 14, backFrame: 30, hits: [{ damage: 0.6, startupF: 8, activeF: 4, indirect: true, fixedKb: 55 }, { damage: 14.0, startupF: 12, activeF: 6, indirect: true, baseKb: 341, growthKb: 3.75, angleDeg: 27 }, { damage: 0.6, startupF: 26, activeF: 4, indirect: true, hitDir: "back", fixedKb: 55 }, { damage: 14.0, startupF: 30, activeF: 6, indirect: true, hitDir: "back", baseKb: 341, growthKb: 3.75, angleDeg: 27 }] }, // 下スマは間接・非飛び道具 (S-PR2b)。前: 多段 F8-11・最終 F12-17。後ろ: 多段 F26-29・最終 F30-35 (196Z3 3-2: hitDir "back" の段を追加。旧は後ろ側 0% だった。backDamage/backFrame は単発 dsmash 用で多段では読まれないため残置)。総 51F (UFD。196C: 旧 active 9F/recovery 34F・最終段 F14-16)
      // 空中攻撃: ツルハシの振り回し。空下は下向きの振り (メテオではない)。
      nair: { damage: 3.4, baseKb: 279, growthKb: 2.73, angleDeg: 45, startup: fr(4), active: fr(3), recovery: fr(10), landingLagF: 11 }, // 判定 F4-6・総 17F (UFD。196C: 旧 active 8F/recovery 5F)。C-2906-NEW363: 弱と同一技 (UFD「Identical to Jab」)。def の 279/45° は対空版で、対地は 57°・240 にエンジン側で分離 (分割は Dragdown Steve キャラ頁で確認済み。R-NEW268。404 だったのは Frame_Data サブ頁のみ)。総Fは UFD 17 vs Dragdown 16 で 1F不一致のため UFD を維持
      // 空前: 遅い判定 (10-11F) がメテオ 270°。エンジンに判定窓の仕組みが
      // ないため全判定に spike (近似)。
      fair: { damage: 10.5, baseKb: 348, growthKb: 2.97, angleDeg: 361, meteorFrames: [8, 11], tip: 12, tipBaseKb: 162, tipGrowthKb: 3.07, tipFrames: [8, 11], kbFalloff: [{ fromF: 9, baseKb: 293, growthKb: 3.33 }], startup: fr(8), active: fr(5), recovery: fr(18), landingLagF: 12, autocancel: [[1, 2], [20, Infinity]], reach: 48, spike: true, meteorAngleDeg: 275 }, // AC 1-2/20+ (S-M12。本家)。判定 F8 (桜井) / F9-12: 先端スパイク 12%・275°・BKB 25/KBG 58 → 162/3.07 (tipFrames/meteorFrames [8,11] zoneFrame) + 根元桜井 (F10-12 は BKB 48/KBG 63 → 293/3.33、kbFalloff fromF 9)。C-2806-NEW3: スパイク窓を F9・F10-12 に拡張し、後段の桜井同時判定を追加。F9 の根元は本家にない桜井ヒット (F9 はスパイク ID2 のみ) のため近似。剣版 (45°/57°)・素手版 (60°) は未確認のため未実装。meteorDamage/meteorBaseKb/meteorGrowthKb は tip 設定後は到達しない死に値のため除去。C-2806-NEW10: STEVE_TOOL_DAMAGE.fair は Late。Early = Late × 0.875 を attackDefOf で計算して素材別・Early (実F8-9) / Late (実F10-12) に置き換える (tip も同じ Early/Late)。木 10.5/12.0・素手 8.4/9.6 は SW 確認済み、石・鉄・ダイヤ・金の Early は推認 (直接未確認)。素手は spike 無効 (桜井のみ)。(Early テーブルは作らない。assemble.py の EXPORT_MAP に新規 export を追加しないため)総 31F / 着地隙 12F (UFD。196C: 旧 active 4F/recovery 19F) C-2706-NEW13: 非メテオ窓 361° (Dragdown)。
      bair: { damage: 11.5, baseKb: 351, growthKb: 4.33, angleDeg: 50, startup: fr(12), active: fr(5), recovery: fr(30), landingLagF: 12, autocancel: [[1, 4], [22, Infinity]], reach: 52 }, // CHAR_SIZES_GRABS §4-2: 後空ツルハシ 9.8u は前空 9.0u より長い。判定 F12-13 (早) / F14-16 (遅)。AC 1-4/22+。総 47F / 着地隙 12F (UFD。196C: 旧 active 4F/recovery 31F)
      uair: { damage: 6.5, baseKb: 332, growthKb: 2.44, angleDeg: 71, startup: fr(4), active: fr(5), recovery: fr(4), landingLagF: 10, autocancel: [[1, 1], [14, Infinity]], lift: 220 }, // 木 6.5% (旧 7.15 は石の値)。AC 1/14+ (S-0306-NEW2。UFD)
      // 空下: 本家 18.0% / 20F / 59F / 18F。金床 (鉄 1 を消費。鉄がないと 19F の失敗モーション)。
      // 着地した瞬間 (F1) に着地判定が出る (本家 §5)。着地判定は金床の胴体 10.0% とする。近似値（未確認）。
      // F25 から金床を飛び降りられる (ジャンプで技を中断する。エンジン側で実装)。
      dair: {shieldBonus: 2, damage: 18, baseKb: 316, growthKb: 6.35, angleDeg: 70, startup: fr(20), active: fr(4), recovery: fr(35), landingLagF: 18, landingHit: { damage: 10, radius: 60, baseKb: 393, growthKb: 3.54, angleDeg: 58 }, indirect: true }, // 空下は間接・非飛び道具 (S-PR2b)。着地判定の分類は未確認のため本体のみ。対地 70°・対空 58° はエンジン側で被害者の接地により分離 (C-2906-NEW428。Dragdown Steve。KB は出典がないため def 値 316/6.35 のまま両方に使う)
    },
    specials: {
      // 通常必殺: 採掘・クラフト・ブロック (本家 §4)。地上で掘る・作業台の近くで作る・空中で置く。
      // 攻撃判定はない (behavior "mine" はエンジン側で近接ヒットから外す)。所要時間は
      // 地形 × ツールで変わるため、ここの総F (8+2+35=45F) は中立地形・木ツールの代表値
      // (UFD: 総 45F。旧 14F は大幅に速すぎた。ダイヤ 56F は素材別に要検討)。
      neutral: { name: "採掘", desc: "地形を掘って素材を集める。作業台の近くではクラフト、空中ではブロックを置く", behavior: "mine", damage: 0, baseKb: 260, growthKb: 2.5, lift: 100, startup: fr(8), active: fr(2), recovery: fr(35), reach: 52, radius: 40 },
      // 横必殺: トロッコ (本家 §1)。乗って走る独立エンティティ。鉄 1 で出す。
      // damage 15.6%・発生 18F は §18 の回帰ガード用 (実際のダメージは速度依存でエンジン側で計算する)。
      side: { name: "トロッコ", desc: "トロッコに乗って走る。レールの上を高速で進み、ぶつかった相手をふっとばす", behavior: "minecart", damage: 15.6, baseKb: 280, growthKb: 3.2, lift: 140, startup: fr(18), active: fr(16), recovery: fr(24), reach: 40, radius: 42 },
      // 上必殺: エリトラ (本家 §2)。ロケットで加速して滑空する。ロケット中は方向を押し直せる（エンジン実装済み。旧「始動時に固定」は陳腐化。C-2906-NEW239）。
      // 多段ヒットは空中版: 前半 5.0% (F23-32)、後半 3.0% (F33-39)。着地隙 19F (地上版)。角度 70°・BKB 30/KBG 100 → 前半 257/2.64・後半 265/1.89（C-2906-NEW239。旧 300/3.4 は新旧どちらの式とも不一致）。
      up: { name: "エリトラ", desc: "ロケットで加速してエリトラで滑空する。ロケット中は方向を押し直せる", behavior: "elytra", damage: 5.0, baseKb: 257, growthKb: 2.64, angleDeg: 70, lift: 300, startup: fr(23), active: fr(17), recovery: fr(26), landingLagF: 19, reach: 32, radius: 48, hitDir: "aim", hits: [{ damage: 5.0, startupF: 23, activeF: 10, baseKb: 257, growthKb: 2.64, angleDeg: 70 }, { damage: 3.0, startupF: 33, activeF: 7, baseKb: 265, growthKb: 1.89, angleDeg: 70 }] },
      // 下必殺: TNT (本家 §3)。素材 50 ポイント分で設置する。感圧板・攻撃・時間経過で爆発する。
      // damage 28% は感圧板での起爆の近距離ダメージ (時間経過・攻撃での起爆は 20%)。
      down: { name: "TNT", desc: "TNT を設置する。感圧板・攻撃・時間経過で爆発し、自分にも当たる", behavior: "tnt", damage: 28, baseKb: 300, growthKb: 3.4, lift: 200, startup: fr(18), active: fr(1), recovery: fr(7), reach: 50, radius: 44 }, // 196M: 発生 18F・総 26F (Smashboards 暫定フレームデータ: "TNT block begin to exist on f18", "shield as of f26"。旧 22F/総 24F は出典なし)。空中版は真下に置き (placeSteveTnt で分離済み)、設置まで滞空する
    },
  },
  kazuya: {
    id: "kazuya", name: "カズヤ", nameEn: "Kazuya", desc: "鉄拳の格闘家。100%以上でレイジが発動する。",
    // 本家数値 (SmashWiki / UFD): 体重 113、走行 1.55、歩行 0.66、空中速度 0.89、
    // 落下速度 1.7、重力 0.108、フルジャンプ 18 (全キャラ最低) / 二段 49 (全キャラ最高)。
    // 空中加速は本家 Max 0.04 (SmashWiki「Air acceleration」。ガノンと同グループで
    // 最下位級) → エンジン換算 750 (マリオ 1679 ↔ 0.09 の換算で 0.04 × 18655 ≈ 746。
    // 840 はガノンの値 (Max 0.045) だったため訂正。旧は未設定で既定値 1500 ≈ 2 倍
    // になり、空中でふわふわと速く動けた。C-KAZ2)。
    // engine 換算は既存キャラと同じ式 (速度 ×0.85、ジャンプは v^2/(2・2600・重力) で単位換算)。
    // jumpVel は較正済み式値 (def÷0.9219 ≒ -691) に ×0.9219 を掛けて調整済み (C-2906-NEW320。GRAVITY=1683 への 5.375 基準統一に伴う再調整)。doubleJumpVel は S-2911-NEW205: 離散積分込みで本家二段ジャンプ高さ表 (R-NEW387) に一致するよう再較正。
    weight: 113, walkSpeed: 0.563, runSpeed: 1.32, dashSpeed: 1.34, traction: 2120, airSpeed: 0.783, airAccel: 691, dashFrames: 10, fallSpeed: 1.133, jumpVel: -637, doubleJumpVel: -1066, shortJumpMult: 0.816, gravity: 1.26, jumps: 1,
    // ジャンプスクワット 7F (UFD。カズヤだけ全キャラ中最遅) / ヒットラグ 0.4 倍 (本家 §1)。
    jumpSquatF: 7, hitlagMult: 0.4,
    canWallJump: false,
    dodges: { spot: [20, 3, 17], rollFwd: [30, 4, 15], rollBack: [35, 5, 16], air: [47, 3, 30] }, // 前/後ロール総F 29/34→30/35 (S-2606-NEW。SmashWiki「Roll」: カズヤ 前 30・後 35。UFD は 29/34 と書くが wiki 値を採用。陳腐化最大は S-2706-NEW5 でカズヤのみ表値 (前 39・後 52) でキャップ。共有式は前 40・後 53 になるが、ファルコン群は表でも 40/53 のため式は不変)
    airDodgeDirTotals: { down: 64, diagDown: 72, side: 78, diagUp: 90, up: 100 },
    dodgeStale: { spot: 26, rollFwd: 35, rollBack: 41, air: 52 },
    w: 67, h: 86,
    shieldR: 64.6, // 盾半径 11.983u。(11.983-0.45)×5.6 (196Z3 1-1)。
    grabReach: { stand: 89, dash: 83, pivot: 92 },
    // 床起き上がり攻撃 (Dragdown): 仰向け 7% F19-25・総 45F、うつ伏せ 7% F19-25・総 45F。
    getupAttack: { back: { damage: 7, startF: 19, endF: 25, totalF: 45 }, front: { damage: 7, startF: 19, endF: 25, totalF: 45 } },
    getupAttackKb: { baseKb: 489, growthKb: 1.63, angleDeg: 48 }, // C-2906-NEW235: 床起き上がり攻撃 7%・BKB80/KBG48 → 比率法 489/1.63・48°（リンク・DK・フォックスと共通の全キャラ共通値。旧エンジン既定 712/1.08・33.7° は誤り）
    tripAttack: { damage: 5, startF: 19, endF: 25, totalF: 50 }, // C-2906-NEW236: 転倒攻撃 5.0%・Hit 1 F19-20・Hit 2 F24-25・Interruptible 50・361°・BK60/KS50 (SW技術頁。エンジン既定 {5,19,26,49} は誤り。C-2906-NEW314: エンジンで D-1 型 2 窓化 [[19,20],[24,25]])
    // 床起き上がりロールの無敵終了F (Dragdown): 仰向け 前転 21F・後転 22F、うつ伏せ 前転 19F・後転 24F。
    getupRollIntang: { back: { fwd: 21, back: 22 }, front: { fwd: 19, back: 24 } },
    // 弱の連段 (S-M8。UFD §2c): 10連フラッシュパンチ。全段のダメージ・発生・総Fは UFD 通り。
    // 10段目はガード不能 (K-NEW-6。UFD「Unblockable」。エンジンの unblockable 経由)。
    // 各段の chainFromF は UFD の移行フレーム。
    // 11段目は遅延フラッシュパンチコンボの〆 (K-NEW-5。UFD: A,A,遅らせ,A・9.0%・
    // 発生 7F・総 36F。弱2段目の F10 以降の A 押しで分岐する。風圧 F2-6 はエンジン側)。
    jabChain: { stages: [
      // 弱のヒットストゥン補正 (S-HM1。本家 Hitstun 表。地上版の値。1段 8F・2段 11F・
      // 5段 9F・6段 4F・7段 9F・8段 6F。3-4段・9-10段は表に値なし)。
      // 段別角度 (C-2906-NEW247: 弱5 地上 0°/空中 42°・弱6〜8 0°・弱9 53°。弱1〜4 は 361° で弱定義と同じため省略。弱5 の空中 42° は段に地上/空中分割がないため未実装)。
      { damage: 3.0, startupF: 6, activeF: 2, recoveryF: 14, chainFromF: 9, hitstunMod: 8, autoshift: true, shieldstunMult: 1.3 },
      { damage: 3.0, startupF: 7, activeF: 2, recoveryF: 17, chainFromF: 9, hitstunMod: 11, autoshift: true },
      { damage: 2.0, startupF: 7, activeF: 1, recoveryF: 22, chainFromF: 8, autoshift: true },
      { damage: 3.0, startupF: 11, activeF: 2, recoveryF: 26, chainFromF: 12, autoshift: true },
      { damage: 3.0, startupF: 12, activeF: 1, recoveryF: 26, chainFromF: 14, hitstunMod: 9, autoshift: true, angleDeg: 0 },
      { damage: 4.0, startupF: 24, activeF: 2, recoveryF: 26, chainFromF: 24, hitstunMod: 4, autoshift: true, angleDeg: 0 },
      { damage: 1.5, startupF: 14, activeF: 1, recoveryF: 27, chainFromF: 16, hitstunMod: 9, autoshift: true, angleDeg: 0 },
      { damage: 1.5, startupF: 18, activeF: 1, recoveryF: 27, chainFromF: 18, hitstunMod: 6, autoshift: true, angleDeg: 0 },
      { damage: 5.0, startupF: 16, activeF: 1, recoveryF: 31, chainFromF: 17, autoshift: true, angleDeg: 53 },
      { damage: 12.0, startupF: 29, activeF: 1, recoveryF: 40, unblockable: true, baseKb: 383, growthKb: 3.44, angleDeg: 53, autoshift: true },
      { damage: 9.0, startupF: 7, activeF: 2, recoveryF: 27, angleDeg: 43, baseKb: 474, growthKb: 2.91, autoshift: true },
    ] },
    colors: { main: "#5c2d91", dark: "#3a1c5c", light: "#9b7ed9", accent: "#e52521", skin: "#e8c39e" },
    // カラー8色 (196F)。
    palettes: [{ name: "紫", filter: "", main: "#5c2d91" }, { name: "赤", filter: "hue-rotate(93deg)", main: "#e52521" }, { name: "青", filter: "hue-rotate(313deg)", main: "#2563eb" }, { name: "黒", filter: "grayscale(1) brightness(0.45)", main: "#2b2b2b" }, { name: "白", filter: "grayscale(1) brightness(1.6)", main: "#f0f0f0" }, { name: "緑", filter: "hue-rotate(223deg)", main: "#2f9e44" }, { name: "金", filter: "hue-rotate(135deg)", main: "#d4a017" }, { name: "ピンク", filter: "hue-rotate(73deg)", main: "#ff8fb3" }],
    moves: {
      jab: { damage: 3, startup: fr(6), active: fr(2), recovery: fr(14), baseKb: 179, growthKb: 0.19, angleDeg: 361, reach: 40, radius: 32 }, // 本家は10連ジャブ (1段目 3.0%/6F/22F・BKB 30/KBG 10/角度 361°→比率法 179/0.19)。連段は jabChain で実装 (S-M8)。196Z3 追加1
      // 強攻撃: 鬼蹴り。脚無敵はエンジンに部分無敵がないため未実装。
      ftilt: {shieldBonus: 2, shieldstunMult: 0.8, damage: 14.5, startup: fr(12), active: fr(5), recovery: fr(23), baseKb: 214, growthKb: 4.43, angleDeg: 20, lift: 120, reach: 46, radius: 32 }, // 本家: 14.5%・BKB 37・KBG 71・角度 20°。判定 F12-16・総 40F (UFD。196C: 旧 active 3F/recovery 25F)
      // 後ろ強 フラッシュトルネード (C-2906-NEW357。UFD・SmashWiki): 15%・発生 11F・
      // 判定 F11-13・総 34F。身体・脚 intangible F7-13 (zoneFrame [6,12])、シールド削り +2、
      // 前方へ進む (moveScale 0.2 は横強と同じ値で置く。推測)。立ち状態で後ろ＋攻撃。
      // BKB/KBG/角度は UFD に記載なしのため比率法で推定 (未確認。BKB 40/KBG 75/角度 50°)。
      // 「強い斜めの角度で飛ばす」ため角度 50° とした (推測)。実機での目視・撃墜%は未確認。
      btilt: {shieldBonus: 2, damage: 15, startup: fr(11), active: fr(3), recovery: fr(20), baseKb: 227, growthKb: 4.82, angleDeg: 50, lift: 120, reach: 46, radius: 32, moveScale: 0.2, intangible: [{ part: "body", frames: [6, 12] }, { part: "legs", frames: [6, 12] }] },
      // 斜め上後ろ強 ジャンプサイドキック (C-2906-NEW362。UFD・SmashWiki・Dragdown): 13.5%・発生 14F・
      // 判定 F14-17・総 39F。両脚 intangible F7-21 (zoneFrame [6,20]。Dragdown: 前脚 F7-17・後脚 F7-21
      // の合併。エンジンは部位＋1窓しか持てないため統合窓で表現。C-2906-NEW362 コーディネーター裁定)。
      // わずかに後退する。立ち状態で斜め上後ろ＋攻撃。
      // 角度 48° は Dragdown の確認値 (「UBTilt 13.5% 14-17 39 48°」)。BKB/KBG は UFD・SmashWiki 技術頁に
      // 記載なしのため比率法で推定 (未確認。BKB 40/KBG 60 → 237/3.51。btilt と同じ BKB 40、
      // KBG は btilt 75・dbtilt 30 の中間で、対空の間合い取り・押し返し用の技で KO 技ではないため
      // btilt より伸びを弱めにした。推測)。リーチ・半径・リフトは btilt と同じ値で置く (推測)。
      // シールド削りは Shield damage 表に値がないため付けない (SmashWiki「Attacks with extra shield
      // damage」に上後ろ強の頁はなく、btilt/dbtilt の +2 のような記載なし)。
      // 後退移動は moveScale 0.2 で再現する (上＋後ろを押し続ける入力で後方へゆっくり滑る。推測。
      // moveScale に負値は使えない。移動ブロックは moveScale > 0 のときだけ走るため)。
      // なお Dragdown は脚無敵を前脚 F7-17・後脚 F7-21 とし、本 def はその合併窓 F7-21 ([6,20]) を
      // 採用する (C-2906-NEW362 コーディネーター裁定。エンジンは部位＋1窓しか持てないため前脚・後脚の
      // 両立は不可。UFD には ubtilt の無敵注記なし)。
      ubtilt: { damage: 13.5, startup: fr(14), active: fr(4), recovery: fr(21), baseKb: 237, growthKb: 3.51, angleDeg: 48, lift: 120, reach: 46, radius: 32, moveScale: 0.2, intangible: [{ part: "legs", frames: [6, 20] }] },
      utilt: {shieldBonus: 1, damage: 6, startup: fr(9), active: fr(4), recovery: fr(16), baseKb: 405, growthKb: 0.15, angleDeg: 88, lift: 220, reach: 32, radius: 36, hits: [{ damage: 6.0, startupF: 9, activeF: 2, hitstunMod: 1, angleDeg: 88, baseKb: 405, growthKb: 0.15 }, { damage: 10.0, startupF: 14, activeF: 3, requiresPress: true, pressStage: 1, angleDeg: 81, baseKb: 494, growthKb: 3.08 }] }, // 本家は2段 (1段目 6.0% F9-10・総 29F / 2段目 10.0% F14-16・総 52F。UFD)。2段目は再押しで出る。1段目 BKB 71/KBG 5/角度 88°→比率法 405/0.15、2段目 BKB 81/KBG 68/角度 81°→494/3.08 (Dragdown 2026-11-18。196Z3 追加1)。1段目のヒットストゥン補正 +1 (地上。空中 +3 は表現なし)。
      // 斜め上強 ラウンドハウス→トリプルスピンキックス (UFD): 6.0/3.0/3.0/10.5%、
      // F14-16/30-31/50-51/68-70、総 42/64/81/101、角度 0/65/75/53° (地上)。
      // 1-3段目は固定KB 60/40/40・ヒットストゥン補正 +10。4段目は BKB 83/KBG 86
      // → 比率法 512/4.06。UFD と Dragdown の 1F 差 (3段目 49/50、4段目 67/68、
      // 総 100/101) は UFD 値を採用 (C-2906-NEW241: def は hits 49/67・総 100F の UFD 値のまま。UFD Total＝SW Interruptible − 1 の関係から UFD 値が正しい可能性が高いため、コメントを def に合わせて訂正。旧「Dragdown 値を採用」は誤り）。2-4段目は再押しで出る。
      // reach 60 / radius 40 は 3・4段目の接続のための調整 (旧 46/34 では
      // 1・2段目で相手が前に滑り、3段目 F50 で判定円の縁を 4px はみ出して
      // 届かなかった。4段目 F68 ではさらに前に出るため 60/40 まで伸ばした。
      // リーチ・半径はエンジン近似値のため接続に合わせて調整)。
      uftilt: { damage: 10.5, startup: fr(14), active: fr(56), recovery: fr(30), baseKb: 512, growthKb: 4.06, angleDeg: 53, lift: 120, reach: 60, radius: 40, hits: [
        { damage: 6.0, startupF: 14, activeF: 3, fixedKb: 60, angleDeg: 0, hitstunMod: 10 },
        { damage: 3.0, startupF: 30, activeF: 2, fixedKb: 40, angleDeg: 65, hitstunMod: 10, requiresPress: true, pressStage: 1, shieldstunMult: 2 },
        { damage: 3.0, startupF: 49, activeF: 2, fixedKb: 40, angleDeg: 75, hitstunMod: 10, requiresPress: true, pressStage: 2, shieldstunMult: 2 },
        { shieldBonus: 2, damage: 10.5, startupF: 67, activeF: 3, baseKb: 512, growthKb: 4.06, angleDeg: 53, requiresPress: true, pressStage: 3 },
      ] },
      // しゃがみジャブ (UFD): 5.0%、F7-9、総 26F、角度 77°、BKB 40/KBG 12
      // → 比率法 237/0.32。ヒットストゥン補正 +22 (地上。空中 +16 は表現なし)。
      // KBG の 2 値目「12/10」の意味は要確認。F16 から再押し可 (バッファで連打)。
      // ダウン中のみ当たる別判定 (60 FKB/270°) は未実装。
      crouchJab: {shieldBonus: 2, damage: 5, startup: fr(7), active: fr(2), recovery: fr(17), baseKb: 237, growthKb: 0.32, angleDeg: 77, lift: 100, reach: 40, radius: 30, hitstunMod: 22 },
      // しゃがみスピンキック (UFD「しゃがみ下後ろ」): 11.0%、F11-16、総 35F、
      // 角度 55°、BKB 78/KBG 10 → 比率法 445/0.49。
      crouchSpinKick: {shieldBonus: 2, shieldstunMult: 1.5, damage: 11, startup: fr(11), active: fr(6), recovery: fr(18), baseKb: 445, growthKb: 0.49, angleDeg: 55, lift: 100, reach: 44, radius: 32 },
      // トゥームストーンクラッシャー (UFD「しゃがみ下前」): 16.5%、F14-16、総 50F、
      // 角度 48°、BKB 70/KBG 64 → 比率法 383/4.48。ヒットストゥン補正 +11。
      // 前進する (moveScale 0.2 は横強と同じ値で置く。推測)。
      crouchDftilt: {shieldBonus: 4, shieldstunMult: 1.1, damage: 16.5, startup: fr(14), active: fr(3), recovery: fr(33), baseKb: 383, growthKb: 4.48, angleDeg: 48, lift: 140, reach: 48, radius: 34, hitstunMod: 11, moveScale: 0.2 },
      // ツナミキック (C-NEW-23。UFD「斜め下強」): 1段目 7.0% F10-11・総 36F、
      // 再押しで 2段目 10.5% F39-41・総 54F (2段目の判定 13-15F は 2段目開始
      // F26 から。Dragdown)。1段目 90°・FKV 61 (地上。空中は FKV 21・70°で
      // 未表現)、2段目 50°・BKB 78/KBG 67 → 比率法 480/3.0（C-2906-NEW233: 現行式では growthKb 3.16・baseKb 474 になるが def の growthKb 3.0 と食い違うため未変更。要確認）。脚無敵 F8-11/
      // F26-28 は部分無敵のためエンジンでは再現しない。2段目のシールド削り +13
      // (S-2911-NEW131。Shield damage 表「Down-Forward tilt 13 (hit 2)」。表に
      // fast/slow の区別はなく、xcord の 2段目は単一タイミングのため 2段目に付与。
      // 「遅いバリアントのみ」の条件は R-NEW109 で決着済み (表は hit 2 全体に +13)。総Fは 2段目ありの
      // 54F (1段目のみは engine 側 totalOverride で 36F)。
      dftilt: { damage: 10.5, startup: fr(10), active: fr(32), recovery: fr(12), baseKb: 480, growthKb: 3.0, angleDeg: 50, lift: 120, reach: 46, radius: 34, moveScale: 0.2, hits: [{ damage: 7.0, startupF: 10, activeF: 2, fixedKb: 61, angleDeg: 90 }, { damage: 10.5, startupF: 39, activeF: 3, baseKb: 480, growthKb: 3.0, angleDeg: 50, requiresPress: true, pressStage: 1, shieldBonus: 13, shieldstunMult: 1.5 }] },
      dtilt: {shieldBonus: 4, damage: 15, startup: fr(16), active: fr(3), recovery: fr(26), baseKb: 480, growthKb: 0.96, angleDeg: 85, lift: 80, reach: 42, radius: 30, hitstunMod: 17 }, // 本家: 15.0%・BKB 85/KBG 15/角度 85°→比率法 480/0.96 (Dragdown 2026-11-18。196Z3 追加1)。下強のヒットストゥン補正 +17F (S-HM1。本家 Hitstun 表)
      // 下後ろ強 スタチュアスマッシュ (C-2906-NEW356。UFD・SmashWiki): 9%・発生 13F・
      // 判定 F13-15・総 39F。脚 intangible F13-15 (zoneFrame [12,14])、シールド削り +2、
      // 前方へ進む (moveScale 0.2 は横強と同じ値で置く。推測)。立ち状態で斜め下後ろ＋攻撃。
      // 常に転倒させる (本家。tripChance 1)。BKB/KBG/角度は UFD に記載なしのため
      // 比率法で推定 (未確認。BKB 30/KBG 30/角度 30°。「低い角度の蹴り」のため角度 30° とした。推測)。
      // リーチは「他のチルトよりかなり短い」ため reach 40・radius 30 とした (推測)。実機での目視は未確認。
      dbtilt: {shieldBonus: 2, shieldstunMult: 1.7, damage: 9, startup: fr(13), active: fr(3), recovery: fr(23), baseKb: 189, growthKb: 1.25, angleDeg: 30, lift: 80, reach: 40, radius: 30, moveScale: 0.2, tripChance: 1, intangible: [{ part: "legs", frames: [12, 14] }] },
      dash: {damage: 14, angleDeg: 44, baseKb: 375, growthKb: 3.44, startup: fr(15), active: fr(5), recovery: fr(27), lift: 140, reach: 46, radius: 34, hits: [{ damage: 14, startupF: 15, activeF: 2, angleDeg: 44, baseKb: 375, growthKb: 3.44 }, { damage: 16, startupF: 17, activeF: 3, angleDeg: 44, baseKb: 396, growthKb: 4.21 }] }, // 近 14% F15-16 / 遠 16% F17-19 (S-M7。本家。旧 active F15-20 は 1F 長い)。総 47F 維持。196Z3 5-3: 角度 44°・BKB65/KBG57・BKB65/KBG62 → 比率法 375/3.44・396/4.21 (近/遠の距離分割は 2 段 def では表現不可のため段で近似)。C-2906-NEW233: 後半 396 は旧式 407・現行式 360 のどちらとも一致しないため未変更（要確認） S-2911-NEW146: DA の +1 を外す (本家 Shield damage 表では DA は 0)。
      fsmash: {shieldBonus: 5, shieldstunMult: 1.756, damage: 23, tip: 26, tipBaseKb: 146, tipGrowthKb: 7.72, baseKb: 203, growthKb: 5.95, angleDeg: 361, reach: 54, radius: 36, startup: fr(25), active: fr(2), recovery: fr(40) }, // S-2911-NEW180: シールドストゥン倍率 1.756 (SmashWiki Shieldstun 頁 m 一覧)。グリッチ注記: sourspot 0.1×・sweetspot 1.75× だが最高 ID の倍率が全判定に適用され後者が両部位に効くため単一値で正しい (近 15F→25F・遠 17F→28F) // 本家は近 23.0% / 遠 26.0% (K-NEW-14。tip 機構で遠距離を 26% に。遠の KB は BKB 50/KBG 73→146/7.72 (C-2906-NEW257: tipBaseKb/tipGrowthKb で段別 KB を追加。旧コメントの 337 は旧式値）)。判定 F25-26・総 67F (UFD。196C: 旧 active 4F/recovery 38F)。弱 BKB 50/KBG 63/角度 361°→比率法 203/5.95 (Dragdown 2026-11-18。196Z3 追加1)。10%アーマー F7-24 は engine 側。
      usmash: {shieldBonus: 3, damage: 19, baseKb: 332, growthKb: 4.92, angleDeg: 90, lift: 270, startup: fr(12), active: fr(6), recovery: fr(29), hits: [{ damage: 19, startupF: 12, activeF: 3, baseKb: 332, growthKb: 4.92, angleDeg: 90 }, { damage: 15, startupF: 15, activeF: 3, baseKb: 368, growthKb: 3.98, angleDeg: 90 }] }, // 前半 19.0% F12-14 (BKB 65/KBG 62 → 332/4.92) / 後半 15.0% F15-17・90°・BKB 65/KBG 62 → 368/3.98 (K-3。P1 2026-11-24: 旧 368 は比率法と食い違う。同 BKB/KBG の前半 19% も 407 だったが、C-2906-NEW233 で現行式に再換算し 332/368 に。UFD の F14-16 は誤りで DD の F15-17 が正しい。C-2906-NEW242: active を F12-17 に拡張し F17 を窓内に入れた。総F 47 維持のため recovery 30→29)。6%アーマー F7-11 は engine 側。
      dsmash: {shieldBonus: 15, shieldstunMult: 1.2, damage: 17, damageFalloff: [{ damage: 15, fromF: 18 }], baseKb: 562, growthKb: 0.72, startup: fr(17), active: fr(3), recovery: fr(26), spike: true, hitstunMod: 5, meteorAngleDeg: 277 }, // §4: 本家は常時メテオで全スマッシュ中最強のメテオ。判定 F17-19・総 46F (UFD。196C: 旧 active 4F/recovery 25F)。地上 BKB 100/KBG 10/角度 277°(メテオ)→比率法 562/0.72 (K-4。P2 2026-11-24 の「544 が比率法の値」は旧式の値で、現行式（N-2706-NEW3）では 562 が正しい。C-2906-NEW233 で 544→562 に戻した）。ヒットストゥン +5F は本家 Hitstun 表 (P11)。メテオ角度 277° は engine の meteorAngleDeg で再現 (P10)。地上上部は 17.0% F17-18 / 15.0% F19 (fromF は zoneFrame 18。F19 の 13% は誤りで、13% は空中版の下段。K-4)。空中版は attackDefOf で分岐 (BKB 20/KBG 80 → 184/5.74。P3 2026-11-24: 旧 92 は比率法の半分。C-2906-NEW233: 現行式では 92 が正しく 184 が旧式値。空中版はエンジン側のため B班へ申し送り）。6%アーマー F7-15 は engine 側。
      // 空中攻撃: 蹴り中心。空N 前半はメテオ 270°。
      // 空N: 前半のクリーンヒット (本家 6-10F) がメテオ 270°。エンジンに
      // クリーンヒット窓の仕組みがないため全判定窓に spike を載せる (近似)。
      nair: { damage: 11, startup: fr(8), active: fr(9), recovery: fr(11), landingLagF: 7, baseKb: 427, growthKb: 3.44, spike: false, tipFrom: 62, autocancel: [[25, Infinity]], hits: [{ damage: 9, startupF: 8, activeF: 2, tip: 11, spike: false, groundAngleDeg: 285, groundBaseKb: 427, groundGrowthKb: 3.44, airAngleDeg: 300, airBaseKb: 76, airGrowthKb: 3.93, angleDeg: 65, baseKb: 279, growthKb: 3.53 }, { damage: 6, startupF: 10, activeF: 7, baseKb: 240, growthKb: 2.57, angleDeg: 65, spike: false }] }, // 拳 11.0% (先端・tip) F8-9: 地上 285°・BKB 70/KBG 70 → 427/3.44、空中 300°・BKB 7/KBG 80 → 76/3.93。腕 9.0% (根元) F8-9・65°・BKB 40/KBG 85 → 279/3.53 (8% は 9% に統合)。285°/300° はメテオではない (spike:false)。後半 6.0% F10-16・65°・BKB 30/KBG 85 → 240/2.57 (K-1。旧は F15 から 6% で、F10-14 が 9%/8% になっていた)。tipFrom 62 は拳/腕の位置分割の較正値 (到達可能な中心距離 ~57-67 の中央)。総 28F・AC 25+ (UFD) C-2806-NEW7: 地上/空中別角度・KB を再現。
      fair: { damage: 13, damageFalloff: [{ damage: 10, fromF: 9 }], kbFalloff: [{ fromF: 9, baseKb: 269, growthKb: 2.67 }], startup: fr(8), active: fr(7), recovery: fr(15), landingLagF: 10, baseKb: 253, growthKb: 3.62, angleDeg: 45, reach: 50, autocancel: [[25, Infinity]] }, // 本家は前半 13.0% / 後半 10.0% (K-NEW-15: 判定 F8-14 のうち F8-9=13%・F10-14=10%)。判定 F8-9 (早) / F10-14 (遅)。総 30F・AC 25+ (UFD。196C: 旧 active 4F/recovery 18F)。前半 BKB 42/KBG 64/角度 45°→比率法 253/3.62 (Dragdown 2026-11-18。196Z3 追加1) C-2906-NEW243: 後半 10.0% BKB 42/KBG 59 → 比率法 269/2.67 を kbFalloff で追加。
      bair: {shieldBonus: 4, damage: 16, startup: fr(11), active: fr(8), recovery: fr(26), landingLagF: 10, baseKb: 217, growthKb: 5.03, angleDeg: 40, reach: 50, autocancel: [[1, 4], [35, Infinity]], hits: [{ damage: 16, startupF: 11, activeF: 3, baseKb: 217, growthKb: 5.03, angleDeg: 40 }, { damage: 10, startupF: 14, activeF: 5, baseKb: 266, growthKb: 3.35, angleDeg: 40 }] }, // 早・強 16.0% F11-13 (BKB 40/KBG 74 → 217/5.03) / 遅 10.0% F14-18・40°・BKB 40/KBG 74 → 266/3.35 (K-2。旧は F14-15 に 14% があり、遅 10% は F16 からだった。F14-15 に 14% は存在しない)。早・弱 14.0% は位置別ヒットボックスのため未再現。総 45F・AC 1-4/35+ (UFD)
      uair: { damage: 12, damageFalloff: [{ damage: 9, fromF: 6 }], kbFalloff: [{ fromF: 6, baseKb: 326, growthKb: 2.91 }], angleFalloff: [{ angleDeg: 70, fromF: 6 }], startup: fr(4), active: fr(6), recovery: fr(23), landingLagF: 8, baseKb: 393, growthKb: 3.86, angleDeg: 77, lift: 220, autocancel: [[30, Infinity]] }, // 本家は 12.0% (遅い 9.0%。K-NEW-15: 判定 F4-9 のうち F4-6=12%・F7-9=9%)。判定 F4-6 (早) / F7-9 (遅)。総 33F・AC 30+ (UFD。196C: 旧 active 5F/recovery 24F)。早い段 (地上) BKB 65/KBG 73/角度 77°→比率法 393/3.86 (Dragdown 2026-11-18。196Z3 追加1) C-2906-NEW243: 遅い段 9.0% は脚・地上 ID1-2 (70°・BK50/KS70 → 326/2.91) を代表値として kbFalloff＋angleFalloff で追加。つま先 ID0 (77°・BK65/KS75 → 414/3.12)・空中 ID3-4 (70°・BK40/KS70 → 270/2.91) は別値のため未表現。
      dair: { damage: 21, startup: fr(17), active: fr(23), recovery: fr(17), landingLagF: 35, autocancel: [[50, Infinity]], hits: [{ damage: 6.0, startupF: 17, activeF: 2, fixedKb: 80, angleDeg: 300, groundFixedKb: 55, groundAngleDeg: 70, airAngleDeg: 300 }, { damage: 15.0, startupF: 19, activeF: 21, baseKb: 396, growthKb: 3.85, angleDeg: 48 }], landingHit: { damage: 10.0, radius: 60, baseKb: 323, growthKb: 3.40, angleDeg: 50 } }, // 本家は初段 6.0% (F17-18) / 2段目 15.0% (F19-39) / 着地 10.0%。総 57F・AC 50+ (UFD。196C: 旧 active 5F/recovery 35F・2段目 activeF 3)。初段 空中 FKB 80/角度 300° (地上は FKB 55/70°)、落下段 BKB 70/KBG 60/角度 48°→396/3.85、着地 BKB 50/KBG 75/角度 50°→323/3.40 (Dragdown 2026-11-18。196Z3 追加1) C-2806-NEW8: 1段目に地上 70°/FKV55 を追加 (旧は 300°・FKV80 の単一ヒット)。
    },
    specials: {
      // 通常必殺: デビルブラスター (単発レーザー飛び道具。フォックスのブラスターとは別経路)。
      neutral: { name: "デビルブラスター", desc: "デビルアイからレーザーを放つ", behavior: "devilBlaster", damage: 11, baseKb: 468, growthKb: 1.72, angleDeg: 60, lift: 100, startup: fr(27), active: fr(3), recovery: fr(52), reach: 34, radius: 24, projectile: "blaster", projSpeed: 1100, projGravity: 0 }, // 本家は地上 11.0/12.0/10.0% (通常/上/下)・空中 10.0%、単発、総 82F (地上) / 67F (空中)。3方向はエンジン未対応。196Y: フォックスの 3 連ブラスター流用をやめ、専用 behavior (単発・地上 11% / 空中 10%・ひるみあり) に分離。弾の kind は描画のため "blaster" のまま (fix-check §65 が kind を見る)。UI は devil フラグで太い多層ビームを描き分ける。BKB 80/KBG 35/角度 60°→比率法 468/1.72 (Dragdown 2026-11-18。196Z3 追加1)
      // 横必殺: デビルフィスト (S-M10。本家)。旧「地獄門」は横Bではなくコマンドつかみ
      // (↘↓↘ + つかみ) のワザで、横Bボタンに割り当てるのは誤り。地獄門はコマンド入力
      // (engine の ↘↓↘ + つかみ) で出す。デビルフィストは発生 16F・総 66F (地上) /
      // 68F (空中)、無敵 F6-9、近 11% F16 / 遠 6% F17-22。カズヤはこの技で
      // ヒットラグを受けない (シールドラグは受ける。noAttackerHitlag)。
      side: { name: "デビルフィスト", desc: "無敵で突き出すパンチ", behavior: "devilFist", damage: 11, baseKb: 475, growthKb: 2.45, angleDeg: 60, lift: 140, startup: fr(16), active: fr(7), recovery: fr(43), reach: 44, radius: 36, hits: [{ damage: 11, startupF: 16, activeF: 1, baseKb: 475, growthKb: 2.45, angleDeg: 60 }, { damage: 6, startupF: 17, activeF: 6, baseKb: 401, growthKb: 2.27, angleDeg: 100 }], noAttackerHitlag: true }, // 強 11% BKB 80/KBG 50/角度 60°→475/2.45、弱 6% (地上) BKB 60/KBG 75/角度 100°→401/2.27 (Dragdown 2026-11-18。196Z3 追加1)
      // 上必殺: デビルウィングス (天上天下。上昇しながら多段ヒットし、頂点で 18% の〆。発生 12F・総 66F は本家と同じ)。
      up: { name: "デビルウィングス", desc: "上昇アッパーと頂点の〆", behavior: "devilWings", damage: 18, baseKb: 459, growthKb: 4.00, angleDeg: 76, lift: 300, startup: fr(12), active: fr(18), recovery: fr(36), landingLagF: 24, reach: 30, radius: 46, hits: [{ damage: 18, startupF: 12, activeF: 18, group: "devilWings", carry: false }, { damage: 18, startupF: 30, activeF: 2, group: "devilWings", carry: false }, { damage: 16, startupF: 32, activeF: 2, group: "devilWings", carry: false }, { damage: 13, startupF: 34, activeF: 1, group: "devilWings", carry: false }, { damage: 10, startupF: 35, activeF: 2, group: "devilWings", carry: false }, { damage: 7, startupF: 37, activeF: 1, group: "devilWings", carry: false }] }, // U-P0-2: 本家は単発・最大 18% (UFD: 18/16/13/10/7% で減衰)。旧は isMulti チック 5%×約4回＋〆 18%＝約 40% だったため、hits[] の単発多段 (同一 group で 1 回だけ当たる) に変更。段の窓は既存の〆減衰表 (F30-37) に合わせる (C-2906-NEW250: 〆減衰表は hits[] があるためデビルウィングスでは到達不能。共有コードのため除去せず)。active は 18F のまま (上昇量を変えないため)。〆 18% BKB 85/KBG 53/角度 76°→比率法 459/4.00 (Dragdown 2026-11-18。196Z3 追加1)
      // 下必殺: ヘヴンズドア (コマンドつかみ)。掴んで運び、頂点から叩きつける。投げ 17%。
      // 「風神ステップ」は本家ではクロウチダッシュ (→↓↘) の名前 (コマンド入力で出す)。
      down: { name: "ヘヴンズドア", desc: "掴んで運び、頂点から叩きつける", behavior: "heavensDoor", damage: 17, baseKb: 431, growthKb: 5.74, angleDeg: 361, lift: 200, startup: fr(14), active: fr(10), recovery: fr(25), reach: 44, radius: 38 }, // 投げ 17% BKB 80/KBG 80/角度 361°→比率法 431/5.74 (Dragdown 2026-11-18。196Z3 追加1。投げの速度は engine の throwHit が def の KB から計算する)
    },
  },
  bowser: {
    id: "bowser", name: "クッパ", nameEn: "Bowser", desc: "最重量級の大魔王。甲羅の回転上昇とクッパボムの衝撃波を持つ。",
    // 本家数値 (SmashWiki / UFD): 体重 135 (クルールと並び最重)、走行 1.971、歩行 0.901、
    // 空中速度 1.155、落下速度 1.77、重力 0.125、フルジャンプ 33。engine 換算は既存キャラと同じ式。
    // jumpVel は較正済み式値 (def÷0.9219 ≒ -999) に ×0.9219 を掛けて調整済み (C-2906-NEW320。GRAVITY=1683 への 5.375 基準統一に伴う再調整)。doubleJumpVel は S-2911-NEW205: 離散積分込みで本家二段ジャンプ高さ表 (R-NEW387) に一致するよう再較正。
    weight: 135, walkSpeed: 0.77, runSpeed: 1.68, dashSpeed: 1.92, traction: 2397, airSpeed: 1.009, airAccel: 967, dashFrames: 13, crawlFwd: 0.7, crawlBwd: 0.5, fallSpeed: 1.179, jumpVel: -921, doubleJumpVel: -931, gravity: 1.437, jumps: 1,
    canWallJump: false,
    // 回避 (本家 UFD 準拠)。
    dodges: { spot: [23, 3, 18], rollFwd: [32, 4, 16], rollBack: [37, 5, 17], air: [46, 4, 32] },
    airDodgeDirTotals: { down: 63, diagDown: 67, side: 75, diagUp: 88, up: 95 },
    dodgeStale: { spot: 29, rollFwd: 38, rollBack: 43, air: 51 },
    w: 84, h: 112,
    shieldR: 82.4, // 盾半径 15.17u。(15.17-0.45)×5.6 (196Z3 1-1)。
    crouchHeightFactor: 0.78, // 本家通りしゃがみでほとんど低くならない (SmashWiki「Crouching」)。2026-11-22 P1-5。
    grabReach: { stand: 117, dash: 125, pivot: 163 },
    // 床起き上がり攻撃 (Dragdown): 仰向け 7% F19-23・総 45F、うつ伏せ 7% F19-23・総 45F。
    getupAttack: { back: { damage: 7, startF: 19, endF: 23, totalF: 45 }, front: { damage: 7, startF: 19, endF: 23, totalF: 45 } },
    tripAttack: { damage: 5, startF: 19, endF: 24, totalF: 50 }, // C-2906-NEW368: 転倒攻撃 5% (SmashWiki Bowser (SSBU) 頁「Floor attack (trip) | 5%」で再確認)。F19-24・総 50F は Dragdown 単独出典・未確認。
    // 床起き上がりロールの無敵終了F (Dragdown): 仰向け 前転 19F・後転 27F、うつ伏せ 前転 27F・後転 19F。
    getupRollIntang: { back: { fwd: 19, back: 27 }, front: { fwd: 27, back: 19 } },
    // 弱の連段 (S-M8。UFD): 弱1 4.0% F7-8・総 25F (F10 から弱2へ。腕無敵 F7-8)、弱2 7.0% F9-11・総 25F (腕無敵 F9-11)。
    // 腕無敵はエンジンに表現なし (制限事項)。弱2は KB 換算ズレ (C-B13。比率 2.88 → baseKb 371) との記載があるが、371 は現行式 359.2・R.O.B. 式 363.5 のどちらとも一致せず要確認 (C-2906-NEW274)。def 359/3.40 は現行式と一致するため変更しない。
    jabChain: { stages: [{ damage: 4.0, startupF: 7, activeF: 2, recoveryF: 16, chainFromF: 10, baseKb: 243, growthKb: 0.41 }, { damage: 7.0, startupF: 9, activeF: 3, recoveryF: 13, baseKb: 359, growthKb: 3.40 }] },
    colors: { main: "#d9822b", dark: "#8a5a1a", light: "#f5c04e", accent: "#2f9e44", skin: "#f2c14e" },
    // カラー8色 (196F。SmashWiki 準拠: 緑(通常)/赤(トゲゾー)/青(初代)/黒/白(モートン)/茶/黄/橙(ギガクッパ風)。xcord の既定 main は甲羅の橙のため [0] は橙)。
    palettes: [{ name: "オレンジ", filter: "", main: "#d9822b" }, { name: "緑", filter: "hue-rotate(82deg)", main: "#4da53f" }, { name: "赤", filter: "hue-rotate(331deg)", main: "#e52521" }, { name: "青", filter: "hue-rotate(191deg)", main: "#2563eb" }, { name: "黒", filter: "grayscale(1) brightness(0.45)", main: "#2b2b2b" }, { name: "白", filter: "grayscale(1) brightness(1.6)", main: "#f0f0f0" }, { name: "茶", filter: "hue-rotate(358deg)", main: "#8d5524" }, { name: "黄", filter: "hue-rotate(20deg)", main: "#ffd60a" }],
    moves: {
      jab: { damage: 4, baseKb: 243, growthKb: 0.41, angleDeg: 361, startup: fr(7), active: fr(2), recovery: fr(16), reach: 44, radius: 34 }, // 本家は2連 (1段目 4.0%/7F/25F、2段目 7.0%/9F)。連段は jabChain で実装 (S-M8)。
      // 強攻撃: 爪の薙ぎ払い。発生は遅いが威力は最大級。
      ftilt: { damage: 13, startup: fr(10), active: fr(5), recovery: fr(22), baseKb: 320, growthKb: 4.75, angleDeg: 361, lift: 120, reach: 52, radius: 36 }, // 本家: 13%・361°・BKB 45・KBG 83。KB 換算 (C-B13。比率 7.38 → 320/4.75)。タフガイ 4% F7-9 は engine 側 (窓は startupF 基準の近似)。判定 F10-14・総 37F (UFD)。
      utilt: { damage: 11, startup: fr(11), active: fr(6), recovery: fr(23), baseKb: 387, growthKb: 4.81, angleDeg: 100, lift: 230, reach: 36, radius: 40 }, // 本家: 11%・100°。KB 換算 (C-B13。比率 3.60 → 387/4.81)。タフガイ 4% F8-10 は engine 側。判定 F11-16・総 40F (UFD)。
      dtilt: { damage: 15, startup: fr(10), active: fr(8), recovery: fr(27), baseKb: 240, growthKb: 2.8, angleDeg: 361, lift: 90, reach: 48, radius: 32, hits: [{ damage: 7.0, startupF: 10, activeF: 3, fixedKb: 50 }, { damage: 8.0, startupF: 15, activeF: 3, baseKb: 190.7, growthKb: 4.19, angleDeg: 361 }] }, // 本家は 7.0%/8.0% の2段。第1ヒットは固定KB 50 (C-B13。本家 50/30 FKB の代表値)。角度 361° (C-2906-NEW266。第1ヒット内側の 130° は段別角度なしのため未反映)。第2ヒット 8.0%・桜井角度・BKB 20/KBG 111 → 現行式 190.7/4.19 (C-2906-NEW287)。タフガイ 4% F7-9 は engine 側。
      dash: {shieldBonus: 1, damage: 12, startup: fr(11), active: fr(10), recovery: fr(34), baseKb: 621, growthKb: 1.87, angleDeg: 80, lift: 150, reach: 52, radius: 38, hits: [{ damage: 12, startupF: 11, activeF: 4 }, { damage: 10, startupF: 15, activeF: 6, baseKb: 451, growthKb: 1.36 }] }, // 前半 12% F11-14 / 後半 10% F15-20 (S-M7。本家)。KB 換算 (C-B13。前半 621/1.87・後半 451/1.36。後半の growthKb は前半値の流用だった。C-2906-NEW286)。角度 80° (C-B14)。総 55F 維持。
      fsmash: { damage: 23, baseKb: 226, growthKb: 9.36, angleDeg: 361, reach: 58, radius: 40, startup: fr(22), active: fr(4), recovery: fr(43), hits: [{ damage: 20, tip: 23, startupF: 22, activeF: 2 }, { damage: 14, tip: 17, startupF: 24, activeF: 4, baseKb: 138, growthKb: 7.40 }] }, // 本家は前半 23.0/20.0% (遠/近) F22-23、後半 17.0/14.0% F24-27。角度 361° (C-B9)。KB 換算 (C-B13。前半 226/9.36・後半 138/7.40)。タフガイ 10% F17-21 は engine 側。
      usmash: { damage: 22, baseKb: 207, growthKb: 8.25, angleDeg: 90, lift: 280, startup: fr(16), active: fr(8), recovery: fr(33), hits: [{ damage: 16, tip: 22, startupF: 16, activeF: 8, baseKb: 117.4, growthKb: 6.80, tipBaseKb: 207, tipGrowthKb: 8.25 }, { damage: 12, startupF: 37, activeF: 1, baseKb: 228, growthKb: 3.70 }] }, // 本家は強 22.0% / 弱 16.0% F16-23 (90/85°) + 着地 12.0% F37 (70°)。着地ヒットの角度 70° は段別角度なしのため 90° で近似 (C-B10)。KB 換算 (C-B13。207/8.25)。弱 16% は現行式 117.4/6.80 を段別で追加 (C-2906-NEW271。強 22% は tipBaseKb 207/tipGrowthKb 8.25 で維持)。着地ヒットは BKB30/KBG70 → 228/3.70。タフガイ 8% F11-15 (単一窓) は engine 側。
      dsmash: { damage: 16, baseKb: 403, growthKb: 5.91, angleDeg: 40, startup: fr(12), active: fr(3), recovery: fr(57), backDamage: 15, backFrames: [27, 29], backBaseKb: 339.5, backGrowthKb: 5.91 }, // 本家は前 16.0% F12-14 / 後 15.0% F28-30。角度は両方 40° (C-B11・C-B14)。KB 換算 (C-B13。403/5.91)。後ろヒットは現行式 339.5/5.91 を採用 (C-2906-NEW270。R.O.B. 式は 409.2/5.91 で未決着だが、前ヒット用 403/5.91 の流用よりは現行式値がまし、という判断)。タフガイ 8% F5-11 は engine 側。backFrames は zoneFrame [実F-1, 実F-1]。
      // 空中攻撃: 空Nは甲羅スピン 6.0%×3、空下は前半メテオ 275°。威力は最大級だが発生が遅い。
      nair: { damage: 18, startup: fr(8), active: fr(22), recovery: fr(17), landingLagF: 15, autocancel: [[1, 3], [41, Infinity]], angleDeg: 75, hits: [{ damage: 6.0, startupF: 8, activeF: 22, baseKb: 155, growthKb: 1.53 }, { damage: 6.0, startupF: 14, activeF: 16, baseKb: 196, growthKb: 3.02 }, { damage: 6.0, startupF: 18, activeF: 12, baseKb: 415, growthKb: 2.72 }] }, // 本家は 6.0%×3 (ヒット 8/14/18F。各 F29 まで持続)。判定 F8-29・総 47F (UFD)。角度 75° (C-B14)。KB 換算 (C-B13。1段目 155/1.53・2段目 196/3.02・3段目 415/2.72。C-2906-NEW3: 2段目は中期 BK20/KS100 相当、3段目は growthKb 2.72 (baseKb 415 と比率法が一致するのは 2.72)。部位別 KS 3段階 (50→100→90) の完全再現には段の細分化が要るため、2段目の Part 1 (KS100) と 3段目の Part 2/3 (KS90) の区別は未実装。レポート参照)。AC 1-3/41+。
      fair: { damage: 12, tip: 13, rootDamage: 11, rootFrom: 72, tipFrom: 84, baseKb: 290, growthKb: 4.58, angleDeg: 361, startup: fr(11), active: fr(4), recovery: fr(26), landingLagF: 14, reach: 54, autocancel: [[1, 3], [31, Infinity]] }, // 本家は遠 13.0% / 中 12.0% / 近 11.0% (C-B12。C-2906-NEW4: 3区域化。rootFrom 72 / tipFrom 84 はセフィロス空前 reach 56 → 72/84 の較正値流用。KB は全 ID 同一 BK40/KS80 のため tip/root の KB 分割なし)。角度 361°。KB 換算 (C-B13。290/4.58)。AC 1-3/31+。発生は本家 F11・総 41F (UFD。旧 F10・総 40F は誤り)
      bair: { damage: 19, baseKb: 63, growthKb: 6.98, startup: fr(9), active: fr(3), recovery: fr(32), landingLagF: 24, reach: 52, autocancel: [[1, 2], [31, Infinity]], angleDeg: 35 }, // AC 1-2/31+。角度 35° (C-B14)。KB は一致のため変更なし (C-B13)。判定 F9-11・総 44F (UFD)。
      uair: { damage: 15, startup: fr(9), active: fr(5), recovery: fr(30), landingLagF: 17, lift: 230, autocancel: [[1, 2], [40, Infinity]], baseKb: 268, growthKb: 5.52, angleDeg: 85, intangible: [{ part: "head", frames: [2, 12] }] }, // AC 1-2/40+。角度 85° (C-B14)。KB 換算 (C-B13。268/5.52)。C-2906-NEW5: 頭 intangible F3-13 (zoneFrame [2,12]。hurtbox 上部 25%)。体への攻撃は通る (全身無敵ではない)。
      // 空下: クリーンヒット 16% F17-24 がメテオ 275°、遅いヒット 16% F25-49 が角度 56°。
      // C-2906-NEW6: meteorFrames [16,24]→[16,23] (zoneFrame。実F25 は後半 56°。旧は実F25 までメテオだった)。C-2906-NEW7: メテオ角度 275° (meteorAngleDeg)。C-2906-NEW8: 四肢 intangible F14-60 (zoneFrame [13,59]。hurtbox 下部 25%)。着地隙は def 34F (UFD 値。SW 35F との食い違いは未決着のため今回は変えない。レポート参照)。stall-then-fall の落下速度制御はエンジンに未確認 (レポート参照)。
      // meteorFrames でメテオ窓を限定 (C-B7)。着地ヒット 2.0%。総 77F 維持 (17+33+27)。
      dair: { damage: 16, baseKb: 157, growthKb: 6.80, startup: fr(17), active: fr(33), recovery: fr(27), landingLagF: 34, spike: true, meteorFrames: [16, 23], meteorAngleDeg: 275, meteorBaseKb: 157, meteorGrowthKb: 6.80, angleDeg: 56, intangible: [{ part: "limbs", frames: [13, 59] }], autocancel: [[1, 13], [70, Infinity]], landingHit: { damage: 2.0, radius: 60, baseKb: 369, growthKb: 0.45, angleDeg: 20, durationF: 6 } }, // AC 1-13/70+。着地ヒット F1-6 (C-2906-NEW367。KH・SmashWiki・UFD の3出典一致。Dragdown F1-3 は外れ値)。持続は landingHit.durationF: 6 で実装。
    },
    specials: {
      // 通常必殺: ファイアブレス。炎の流れはエンジンに仕組みがないため、近距離
      // 多段ヒットの炎バースト (tornado 挙動) に簡略化。
      // ファイアブレス (C-B15。本家 UFD): 最初の炎は 23F、炎は 7F ごと 1.8%。
      // (発生 23F + 持続 23F + 後隙 31F = 総 77F)。B 押し続けで吐き続け、
      // 300F で劣化・700F 吐かなければ回復。角度は engine 側で入力から傾ける。
      // ※ def の damage 4%・KB 200/2.0・lift 80 は未使用の死に値 (C-2906-NEW282)。エンジンが 7F ごと 1.8%・劣化・回復・傾き 50°/40° を別途実装しており、def の KB・lift はどこからも読まれない。def 値は変えないこと。
      neutral: { effect: "flame", name: "ファイアブレス", desc: "近距離に炎を吐く", behavior: "tornado", damage: 4, baseKb: 200, growthKb: 2.0, lift: 80, startup: fr(23), active: fr(23), recovery: fr(31), reach: 60, radius: 56 },
      // 横必殺: フライングスラム (コマンドつかみ)。運び 0.35 秒で上昇し、
      // 着地で投げる。投げのダメージは落下距離で 18.0〜23.4%。
      // ※ def の baseKb 340/growthKb 3.8・lift 220 は未使用 (C-2906-NEW283)。エンジンは落下距離で 18.0〜23.4%・固定速度 (500,-620)・着地後隙 40F・巻き込み 10% で処理し、def の KB は読まれない (投げの角度・KB は本家でも不適用)。def 値は変えないこと。
      side: { name: "フライングスラム", desc: "突進して掴み、上へ運んで叩きつける", behavior: "flyingSlam", damage: 18, baseKb: 340, growthKb: 3.8, lift: 220, startup: fr(6), active: fr(10), recovery: fr(36), reach: 44, radius: 44 },
      // 上必殺: ワーリングフォートレス (地上はその場で回転、空中は上昇。空中で B 連打するとさらに上昇)。
      up: { name: "ワーリングフォートレス", desc: "甲羅で回転する", behavior: "fortress", damage: 13, baseKb: 320, growthKb: 3.6, lift: 300, startup: fr(6), active: fr(22), recovery: fr(53), landingLagF: 18, reach: 34, radius: 52, hits: [{ damage: 1.0, startupF: 6, activeF: 3, fixedKb: 80, angleDeg: 160 }, { damage: 1.0, startupF: 11, activeF: 3, fixedKb: 80, angleDeg: 160 }, { damage: 1.0, startupF: 16, activeF: 3, fixedKb: 80, angleDeg: 160 }, { damage: 1.0, startupF: 21, activeF: 3, fixedKb: 80, angleDeg: 160 }, { damage: 1.0, startupF: 26, activeF: 3, fixedKb: 80, angleDeg: 160 }, { damage: 1.0, startupF: 31, activeF: 3, fixedKb: 80, angleDeg: 160 }, { damage: 1.0, startupF: 36, activeF: 3, fixedKb: 80, angleDeg: 160 }, { damage: 6.0, startupF: 39, activeF: 3, baseKb: 402, growthKb: 4.23, angleDeg: 55 }] }, // 地上版 1.0%×7+6.0%=13.0%。多段は F6-38 (リヒット 5F)・固定KB 80・角度 160° (C-B16・C-2906-NEW265。本家 160°/165°/165°/240°・FKV 80/120/120/50 のうち ID0 (160°/80) の代表値。165°/240° の ID 別角度と FKV 120/50 は単一ヒットモデルでは未表現)。〆 6.0% は F39 (角度 55°・BKB50/KBG140 → 402/4.23)。各段のフレームは監査に記載がなく 6F 間隔の近似。空中版は 7.0%+1.0%×10+2.0%=19.0% (別値のため未反映)。active は 22F のまま (エンジンが上昇を active 窓に連動させるため、48F にすると復帰で上ブラストを越えて死ぬ。DK のスピニングコングは同じ理由でエンジン側に -550 の特別対応がある)。多段ヒットは active の縛りを受けず recovery 中も出るため、総 81F と各段のフレームは保たれる。総 81F = 6+22+53。
      // 下必殺: クッパボム (stone 挙動)。地上版は上昇 4% F11 → 落下 20% F37〜
      // (メテオ) → 着地 11% 衝撃波。空中版は落下 20% F31〜、総 55F。
      // 体当たり・衝撃波のタイミングはエンジン側で実装 (C-B3/C-B4)。
      down: { name: "クッパボム", desc: "急降下して着地で衝撃波", behavior: "stone", damage: 20, baseKb: 380, growthKb: 4.2, lift: 200, startup: fr(11), active: fr(24), recovery: fr(31), landingLagF: 29, reach: 30, radius: 56, shockwave: 11, shockwaveAngleDeg: 76, shockwaveShieldBonus: 5 }, // 本家は上昇 4.0% (固定KB 60・ヒットストゥン補正 +8F) / 落下 20.0% / 着地 11.0%。着地隙は UFD 29F (Dragdown 56F は未検証)。着地衝撃波の角度 76° (C-2906-NEW266)。落下・衝撃波の KB は両式と不一致のため未修正 (C-2906-NEW288)。
    },
  },
  ganondorf: {
    id: "ganondorf", name: "ガノンドロフ", nameEn: "Ganondorf", desc: "重量級の魔王。魔王拳の一撃は全キャラ最大級。",
    // 本家数値 (SmashWiki / UFD): 体重 118 (旧 135 は誤り。クッパ 135・クルール 133 より軽い)、走行 1.34、
    // 歩行 0.767、空中速度 0.83、落下速度 1.65、重力 0.108、フルジャンプ 25.49。
    // engine 換算は既存キャラと同じ式。
    // jumpVel は較正済み式値 (def÷0.9219 ≒ -816) に ×0.9219 を掛けて調整済み (C-2906-NEW320。GRAVITY=1683 への 5.375 基準統一に伴う再調整)。doubleJumpVel は S-2911-NEW205: 離散積分込みで本家二段ジャンプ高さ表 (R-NEW387) に一致するよう再較正。
    weight: 118, walkSpeed: 0.65, runSpeed: 1.14, dashSpeed: 1.59, traction: 2766, airSpeed: 0.706, airAccel: 774, dashFrames: 15, fallSpeed: 1.099, jumpVel: -752, doubleJumpVel: -773, gravity: 1.241, jumps: 1,
    canWallJump: false,
    dodges: { spot: [23, 3, 18], rollFwd: [32, 4, 16], rollBack: [37, 5, 17], air: [46, 4, 32] },
    airDodgeDirTotals: { down: 66, diagDown: 73, side: 79, diagUp: 91, up: 103 },
    dodgeStale: { spot: 29, rollFwd: 38, rollBack: 43, air: 51 },
    w: 80, h: 114,
    shieldR: 78.1, // 盾半径 14.4u。(14.4-0.45)×5.6 (196Z3 1-1)。
    grabReach: { stand: 82, dash: 87, pivot: 114 }, // 本家 SmashWiki Grabbox Data: 立ち 14.0u / ダッシュ 15.0u / ピボット 19.6u (5.83px/u で換算。2026-11-19 確認。2026-11-22 に 0.625 倍へ是正)
    // 床起き上がり攻撃 (Dragdown): 仰向け 7% F17-22・総 45F、うつ伏せ 7% F16-24・総 45F。
    getupAttack: { back: { damage: 7, startF: 17, endF: 22, totalF: 45 }, front: { damage: 7, startF: 16, endF: 24, totalF: 45 } },
    // 床起き上がりロールの無敵終了F (Dragdown): 仰向け 前転 23F・後転 19F、うつ伏せ 前転 19F・後転 25F。
    getupRollIntang: { back: { fwd: 23, back: 19 }, front: { fwd: 19, back: 25 } },
    colors: { main: "#3d3d5c", dark: "#232338", light: "#6b6b9e", accent: "#e52521", skin: "#d8b48f" },
    // カラー8色 (196F。既定が低彩度のため有彩色は hue-rotate + saturate(2) で彩度を補う)。
    palettes: [{ name: "黒紫", filter: "", main: "#3d3d5c" }, { name: "白", filter: "grayscale(1) brightness(1.6)", main: "#f0f0f0" }, { name: "赤", filter: "hue-rotate(121deg) saturate(2)", main: "#e52521" }, { name: "青", filter: "hue-rotate(341deg) saturate(2)", main: "#2563eb" }, { name: "緑", filter: "hue-rotate(251deg) saturate(2)", main: "#2f9e44" }, { name: "紫", filter: "hue-rotate(22deg) saturate(2)", main: "#7c3aed" }, { name: "茶", filter: "hue-rotate(148deg) saturate(2)", main: "#8d5524" }, { name: "金", filter: "hue-rotate(163deg) saturate(2)", main: "#d4a017" }],
    moves: {
      jab: { damage: 11, startup: fr(7), active: fr(2), recovery: fr(17), reach: 44, radius: 34, electric: true, baseKb: 265, growthKb: 3.63, angleDeg: 361 }, // 本家は電気属性。11%・361°・BKB 41/KBG 74 → 比率法 265/3.63。判定 F7-8・総 26F (UFD。196C: 旧 active 3F/recovery 16F)
      // 強攻撃: 重い一撃。発生は全キャラ最遅級だが威力は最大級。
      ftilt: { damage: 13, tip: 14, startup: fr(10), active: fr(3), recovery: fr(26), baseKb: 195, growthKb: 4.65, angleDeg: 22, lift: 120, reach: 52, radius: 36 }, // 本家: 近 13.0% / 遠 14.0%・BKB 31・KBG 82・角度 22° (resolveZoneHit で angleDeg を反映。プローブで発射角 22.0° を確認。SmashWiki「List of semi-spikes」) → 比率法 195/4.65
      utilt: {shieldBonus: 20, damage: 24, startup: fr(60), active: fr(4), recovery: fr(31), baseKb: 240, growthKb: 6.68, angleDeg: 361, lift: 230, reach: 36, radius: 40, damageFalloff: [{ damage: 13, fromF: 61 }], angleFalloff: [{ angleDeg: 70, fromF: 61 }] }, // 本家はボルケーノキック。フィニッシャー 24.0%・361°/70°・BKB 60/KBG 68 → 比率法 240/6.68 (旧 270/3.1 は growthKb 54% 不足)。角度 361° を追加し、遅い爆発の 70° は angleFalloff で再現 (C-2906-NEW266。fromF 61 = 実F62)。遅い爆発 13.0% F62-63 は damageFalloff で再現 (KB は 24% 用 240/6.68 のままのため高%で約1割弱い。段別 KB 化は hits[]+group 機構待ち。G-2026-11-19)。吸引はエンジン側で実装 (F6-52・6F 毎)
      dtilt: { damage: 14, startup: fr(10), active: fr(3), recovery: fr(22), baseKb: 182, growthKb: 5.68, angleDeg: 60, lift: 90, reach: 48, radius: 32 }, // 14%・60°・BKB 30/KBG 94 → 比率法 182/5.68。本家は 60°/70°/80° の 3判定だが、def 側に ID 別角度の表現手段がないため 60° の代表値のまま (C-2906-NEW292)。
      dash: {shieldBonus: 1, damage: 15, angleDeg: 70, baseKb: 283, growthKb: 5.46, startup: fr(10), active: fr(10), recovery: fr(17), lift: 150, reach: 52, radius: 38, hits: [{ damage: 15, startupF: 10, activeF: 3, angleDeg: 70, baseKb: 283, growthKb: 5.46 }, { damage: 11, startupF: 13, activeF: 7, angleDeg: 80, baseKb: 298, growthKb: 2.95, shieldstunMult: 1.3 }] }, // 前半 15% F10-12 / 後半 11% F13-19 (S-M7。本家)。総 37F 維持。196Z3 5-3: 角度 70°/80°・BKB50/KBG85・BKB45/KBG60 → 前半は比率法 283/5.46・後半は直接較正 (kbDirect) 298/2.95 (前半は hits[] 多段経路の初段で staleKind が付かず非直接較正になるため、直接較正値 349 ではなく比率法値 283 を使う。C-2906-NEW129)。後半のシールドストゥン倍率 1.3 のみ (Dragdown の前半/後半シールドストゥン 14/13 は単一 m では再現不可のため後半だけ補正)
      fsmash: { effect: "darkness", damage: 24, baseKb: 235, growthKb: 7.37, angleDeg: 40, reach: 58, radius: 40, startup: fr(29), active: fr(3), recovery: fr(37) }, // 24.0%・40°・BKB 61/KBG 75 → 比率法 235/7.37 (旧 430/4.7 は baseKb 83% 過大・growthKb 36% 不足)。ため最大 36.0%。判定 F29-31・総 69F (UFD。196C: 旧 active 4F/recovery 36F)
      usmash: { effect: "darkness", damage: 21, tip: 24, tipBaseKb: 122, tipGrowthKb: 6.97, hitDir: "up", tipFrom: 60, baseKb: 162, growthKb: 6.17, angleDeg: 85, lift: 280, startup: fr(20), active: fr(6), recovery: fr(35) }, // 近 21.0%・85°・BKB 40/KBG 71 → 比率法 162/6.17。遠 24.0% (BKB 40/KBG 71 → 122/6.97) は tip で再現。hitDir up + tipFrom 60 なので地上の隣接相手は近 (21%)、頭上の相手は遠 (24%)。旧は全距離 24% だった (旧 390 は baseKb ~3.2 倍で growthKb 欠)。判定 F20-25・総 61F (UFD。196C: 旧 active 5F/recovery 36F)
      dsmash: { effect: "darkness", damage: 5, semiSpike: true, fixedKb: 90, startup: fr(15), active: fr(4), recovery: fr(40), backDamage: 15, backFrames: [34, 37], backBaseKb: 345, backGrowthKb: 5.20, backAngleDeg: 35 }, // 前 5% F15-18 (固定 90/95。代表値 90。セミスパイク) / 後ろ 15% F35-38・35°・BKB 61/KBG 81 → 345/5.20 (本家 F35-38。旧 backFrame 35 は F35 のみで誤り)。backFrames は zoneFrame [実F-1, 実F-1]。総 59F (138: 前を追加。後ろ先端の角度・前 160°の後方送りはエンジンの semiSpike (前方15°) では表現できないため残課題)
      // 空中攻撃: 空Nは2段、空下は脚メテオ 270°。威力は最大級だが発生が遅い。
      nair: { damage: 19, startup: fr(7), active: fr(20), recovery: fr(13), landingLagF: 10, autocancel: [[1, 3], [37, Infinity]], baseKb: 178, growthKb: 5.61, hits: [{ damage: 7.0, startupF: 7, activeF: 6, baseKb: 136, growthKb: 1.02, angleDeg: 55, lift: 0 }, { damage: 12.0, startupF: 17, activeF: 10, baseKb: 178, growthKb: 5.61, angleDeg: 361 }] }, // 1段目 7.0% (BKB 20/KBG 30 → 136/1.02) + 2段目 12.0% (BKB 25/KBG 106 → 178/5.61)。1段目は繋ぎヒットのため lift 0 (汎用 nair の lift 90 だと被害者が浮き上がって 2段目が届かず 8.4% 止まりだった。G-2026-11-19)。遅い判定 5.25% (139/0.82) / 9.0% (208/4.41) は未再現 (hits[] の段内代替には group 機構が必要。レポート参照)。AC 1-3/37+ (UFD。C-2906-NEW296 の [38, Infinity] は誤りで 2026-12-07 blitz 検証で 37+ に差し戻し)。1段目の角度 3種 (55°/70°/100°) と地上限定特殊判定 (ID2・BKB 50/KBG 110・セットウェイト) は def 側に表現手段がないため未再現 (C-2906-NEW293。ground*/air* は被害者の地上/空中による二分のみで位置別 3種角度を表現できない)。総 40F (UFD。196C: 旧 1段目 activeF 3・2段目 activeF 3・active 13F/recovery 20F) C-2706-NEW15: 2段目に桜井 361° を追加 (SmashWiki。旧は角度未指定で既定 33.7°)。
      fair: { damage: 17, tip: 18, tipBaseKb: 75, tipGrowthKb: 7.03, startup: fr(14), active: fr(6), recovery: fr(24), landingLagF: 13, reach: 54, autocancel: [[1, 6], [45, Infinity]], baseKb: 88, growthKb: 6.67, angleDeg: 361 }, // 近 17.0%・361°・BKB 20/KBG 93 → 88/6.67。遠 18.0% (BKB 20/KBG 93 → 75/7.03) は先端で再現 (tipFrom 既定 = reach+radius/2 = 71。G-2026-11-19)。判定 F14-19・総 44F。AC 1-6/45+ (UFD。C-2906-NEW272: 早期窓 [1,7]→[1,6]。C-2906-NEW273 の [44, Infinity] は誤りで 2026-12-07 blitz 検証で 45+ に差し戻し。総F 44F のため F45 は到達不能だが、データとしては本家値 45+ が正しい)(UFD。196C: 旧 active 4F/recovery 26F) C-2706-NEW13: 361° (SmashWiki)。
      bair: { damage: 17, tip: 18.5, tipBaseKb: 184, tipGrowthKb: 6.66, startup: fr(10), active: fr(3), recovery: fr(22), landingLagF: 11, reach: 52, autocancel: [[1, 6], [22, Infinity]], baseKb: 203, growthKb: 6.17, angleDeg: 361 }, // 根元 17.0%・361°・BKB 40/KBG 86 → 203/6.17。先端 18.5% (BKB 40/KBG 86 → 184/6.66) は tip で再現 (tipFrom 既定 = 52+17 = 69。G-2026-11-19)。判定 F10-12・総 35F。AC 1-6/22+ (UFD。196C: 旧 active 4F/recovery 21F) C-2706-NEW13: 361° (SmashWiki)。
      uair: { damage: 13, startup: fr(8), active: fr(9), recovery: fr(16), landingLagF: 11, lift: 230, autocancel: [[25, Infinity]], baseKb: 222, growthKb: 5.67, hits: [{ damage: 13, tip: 12, tipBaseKb: 233, tipGrowthKb: 5.29, startupF: 8, activeF: 3, baseKb: 222, growthKb: 5.67, angleDeg: 361 }, { damage: 12, tip: 10, tipBaseKb: 213, tipGrowthKb: 3.63, startupF: 11, activeF: 3, baseKb: 198, growthKb: 4.23, angleDeg: 30 }, { damage: 8, tip: 6, tipBaseKb: 171, tipGrowthKb: 2.12, startupF: 14, activeF: 3, baseKb: 162, growthKb: 2.64, angleDeg: 0, hitDir: "back" }] }, // 強 13.0% F8-10 (BKB 35/KBG 100 → 222/5.67) / 中 12.0% F11-13・30° (BKB 30/KBG 80 → 198/4.23) / 遅 8.0% F14-16 0° Backward (BKB 20/KBG 70 → 162/2.64。旧 12% は誤り。G-2026-11-19)。C-2806-NEW9: semiSpike 15° を 0° Backward に訂正。120 unit 以上での 32° 変換は applyHit に既存 (fighterEngine.ts:8852)。各窓の遠いほう (弱) は tip で再現: F8-10 12% (BKB 35/KBG 100 → 233/5.29) / F11-13 10% (BKB 30/KBG 80 → 213/3.63) / F14-16 6% (BKB 20/KBG 70 → 171/2.12)。弱判定の BKB/KBG は近判定と同一と仮定し比率法で導出 (C-2606-NEW2。UFD の BKB/KBG 欄は別項目のため読めず)。tipFrom は既定 (reach 28 + radius 38/2 = 47px・垂直距離)。判定 F8-10/11-13/14-16・総 33F。AC 25+ (UFD。196C: 旧 active 5F/recovery 20F) C-2706-NEW15: 1段目に桜井 361° を追加 (SmashWiki。旧は角度未指定で既定 33.7°)。
      dair: { damage: 17, tip: 19, tipBaseKb: 56, tipGrowthKb: 7.93, tipFrom: 10, startup: fr(16), active: fr(3), recovery: fr(25), landingLagF: 16, spike: true, autocancel: [[1, 3], [32, Infinity]], baseKb: 87, growthKb: 7.18, angleDeg: 361 }, // 腰 17.0%・361°・BKB 20/KBG 100 → 87/7.18。脚 19.0%・270°メテオ (BKB 20/KBG 100 → 56/7.93) は tip で再現。tipFrom 10: 既定 47 では落下中の空下が接地の相手に当たる時の中心間距離 (~19-24px) が閾値を超えず脚が出なかった (G-2026-11-19 プローブ確認)。判定 F16-18・総 44F。AC 1-3/32+ (UFD。196C: 旧 active 4F/recovery 24F) C-2806-NEW2: 根元に angleDeg 361 を追加 (コメントは 361° だったが def に angleDeg がなく既定 33.7° になっていた)。
    },
    specials: {
      // 通常必殺: 魔王拳。ため不可、発生 70F / 総 117F。地上 SA 11-67F は engine 側。
      // 反転 (F1-11 入力で +10F、37.0%) と空中版 38.0%・空中反転 40.0% は attackDefOf で動的計算 (F9 確認済み)。
      neutral: { effect: "darkness", name: "魔王拳", desc: "大きく振りかぶる必殺パンチ", behavior: "hammer", damage: 30, baseKb: 549.6, growthKb: 5.56, angleDeg: 50, lift: 220, startup: fr(70), active: fr(4), recovery: fr(43), reach: 56, radius: 44 }, // 地上 30%・50°・BKB 120/KBG 46 → 現行式 549.6/5.56 (C-2906-NEW289。旧 KBG 42 は出典の誤り。旧 561/5.08 は KBG 42 での計算値)。注意: エンジン (attackDefOf の hammer 分岐) が KBG 42 で KB を再計算して def を上書きするため、def だけでは反映されない。F班がエンジン側の kbg 42→46 を行うこと。反転地上 37% (BKB 30/KBG 100 → -301/14.73)・空中 38% (-332/15.11)・空中反転 40% (-339/15.87) は attackDefOf で動的計算する (F9 確認済み。baseKb は負だが kbDamage >= d の範囲では kb は正になるため実害なし。データ側には負値を置かない)。反転は F1-11 の逆はじきで warlockReversed を立てる (エンジン側)。空中版は attack.grounded で切り替わる
      // 横必殺: 炎の獄衣 (コマンドつかみ)。地上版はもがき不可・投げ 12% (受け身可)、
      // 空中版はもがき可・投げ 15% (受け身不可)。
      side: { effect: "darkness", name: "炎の獄衣", desc: "突進して掴み、地面に叩きつける", behavior: "flameChoke", damage: 12, baseKb: 367, growthKb: 4.23, angleDeg: 361, lift: 240, startup: fr(16), active: fr(15), recovery: fr(28), reach: 44, radius: 42 }, // 地上投げ 12%・361°・BKB 60/KBG 80 → 比率法 367/4.23 (G-9)。旧 371/4.76 は KBG 90 に相当し誤り。空中投げ 15% (BKB 40/KBG 82 → 226/5.27・290°) は分岐内に直値で持つ (ファルコンダイブと同じパターン)。投げ自体は executeCommandGrabThrow で処理し、def の KB は地上版の値 (代替案 A で使用。推奨案の地上版は固定スラムのため def の KB は使わない)
      // 上必殺: ダークダイブ (コマンドつかみ。近くの相手を掴んで運び、頂点で爆発させる)。
      up: { effect: "electric", name: "ダークダイブ", desc: "相手を掴んで運び頂点で爆発", behavior: "darkDive", damage: 9, baseKb: 340, growthKb: 3.8, lift: 0, startup: fr(14), active: fr(22), recovery: fr(30), landingLagF: 30, reach: 32, radius: 48 }, // 〆の KB は比率法 (BKB 50／KBG 108／d=9 → 371／4.5。旧 440／3.6 はレガシー)。ループ 1.9%×4 + 〆 9% = 16.6%。 lift 0: 本家の〆は通常の 361° 打ち上げで上昇加算なし。lift 300 は applyHit で +248px/s 上向きを加算し、低% の弧を ~50% 引き上げて終点中央 38% 撃殺していた (本家は中央 ~130% /崖際 ~89%。G-2026-11-20 プローブ確認。角度 361° 修正だけでは直らず)。〆の KB は def 340/3.8 (プローブ較正)。コメント内の 371/4.5 (比率法)・340/4.3・~345/4.5 は分裂しており、プローブ実測での決着が必要 (C-2906-NEW269)。lift 修正後の再測定で判断。 growthKb 3.8: プローブキャリブレーション (復帰あり、マリオ、DIなし)。比率法 4.5 では中央 106% /崖際 81% と早すぎた。本家は中央 ~130% /崖際 ~89% (SmashWiki)。原因はエンジンの飛行物理 (バルーンで高度からの打ち上げが伸びる)で、数値側ではない。3.8 で中央 123% /崖際 93% (プローブ誤差 ±10% 内)。バルーン修正後は比率法 345/4.5 に戻して再測定すること。
      // 下必殺: ウィザードフット (stone 挙動: 空中では急降下の踏みつけ + 着地衝撃波、
      // 地上では即衝撃波。空中版の早いヒットはメテオ 290° (engine で体当たり判定を実装済み)。
      // 地上版総Fは UFD 60F を採用 (Dragdown 41F は未検証)。着地衝撃波 8.0%。
      down: { effect: "darkness", name: "ウィザードフット", desc: "急降下の踏みつけと衝撃波", behavior: "stone", damage: 14, baseKb: 376, growthKb: 3.93, lift: 160, startup: fr(16), active: fr(20), recovery: fr(24), landingLagF: 25, reach: 30, radius: 56, tip: 16, tipFrom: 60, tipBaseKb: 359, tipGrowthKb: 4.42, shockwave: 8, shockwaveBaseKb: 476, shockwaveGrowthKb: 1.32, shockwaveAngleDeg: 80 }, // 地上版は体当たり 14% (膝) / 16% (足)・45°・BKB 65/KBG 65 → 比率法 376/3.93・359/4.42 (G-9b)。地上版に衝撃波は無い (本家。衝撃波は空中版の着地時のみ)。地上版の判定は F16-35 (20F)・総 60F (C-2606-NEW3。UFD 16—35。旧 active 24F/recovery 20F は F16-39 で 4F 長かった)。空中版は attackDefOf で分離 (S-M9。総 57F / 着地隙 44F / 早 15% F16-18 / 遅 14% F19-29)。着地衝撃波 8%・80°・BKB 80/KBG 35 → 476/1.32。
    },
  },
  // ---- 2026-11-15 新キャラ (NEW_CHARS_2026-11-15.md) ----
  // engine 換算は既存キャラと同じ式 (walk = 本家×0.85、run = 本家×0.85、
  // airSpeed = 本家/1.208、fallSpeed = 本家/1.5、gravity = 本家/0.087、
  // jumpVel = √(2×1826×gravity×(単位×5.83))、traction ≈ 本家×24000)。
  // (C-2106-NEW1 付随: 旧コメントの 2600 式は S-M1 で陳腐化。現行は 1826。)
  falcon: {
    id: "falcon", name: "キャプテン・ファルコン", nameEn: "Captain Falcon", desc: "最速の走行と剛腕の一撃。ファルコンパンチとニーのキング。",
    // 本家数値 (SmashWiki / UFD): 体重 104、走行 2.552、歩行 0.987、初速 1.98、
    // 空中速度 1.22、落下速度 1.87、重力 0.12、フルジャンプ 37.31、2段ジャンプ 37.31
    // (C-2106-NEW2。旧コメントの 33.65 は誤った manifest-119 値)。
    // jumpVel は較正済み式値 (def÷0.9219 ≒ -1041) に ×0.9219 を掛けて調整済み (C-2906-NEW320。GRAVITY=1683 への 5.375 基準統一に伴う再調整)。doubleJumpVel は S-2911-NEW205: 離散積分込みで本家二段ジャンプ高さ表 (R-NEW387) に一致するよう再較正。
    weight: 104, walkSpeed: 0.84, runSpeed: 2.17, dashSpeed: 1.68, traction: 2323, airSpeed: 1.04, airAccel: 1451, dashFrames: 15, fallSpeed: 1.24, jumpVel: -960, doubleJumpVel: -975, gravity: 1.38, jumps: 1,
    canWallJump: true,
    dodges: { spot: [21, 3, 17], rollFwd: [30, 4, 15], rollBack: [35, 5, 16], air: [42, 3, 30] },
    // S-M4 (2026-11-17・manifest 136): 方向別空中回避の総F (UFD)。
    airDodgeDirTotals: { down: 62, diagDown: 66, side: 72, diagUp: 85, up: 94 },
    dodgeStale: { spot: 26, rollFwd: 35, rollBack: 40, air: 47 },
    w: 64, h: 101, // h 90→101: Tuen 身長 5.0フィート (マリオ 78 基準)。旧 90 は小さすぎた。w 56→64: 196Z3 項目12 (CHAR_SIZES_GRABS 推奨値。つかみ実効リーチの是正)
    shieldR: 61.6, // 盾半径 11.44u。(11.44-0.45)×5.6 (196Z3 1-1)。
    grabReach: { stand: 76, dash: 83, pivot: 114 }, // 本家 UFD/SmashWiki: 立ち 13.0u / ダッシュ 14.2u / ピボット 19.5u (2026-11-18 調査)
    // 床起き上がり攻撃 (Dragdown): 仰向け 6% F14-21・総 45F、うつ伏せ 7% F14-25・総 45F。
    getupAttack: { back: { damage: 6, startF: 14, endF: 21, totalF: 45 }, front: { damage: 7, startF: 14, endF: 25, totalF: 45 } },
    // 床起き上がりロールの無敵終了F (Dragdown): 仰向け 前転 23F・後転 19F、うつ伏せ 前転 19F・後転 25F。
    getupRollIntang: { back: { fwd: 23, back: 19 }, front: { fwd: 19, back: 25 } },
    // 弱の連段 (S-M8。UFD): 弱1 1.5% F3・総 17F (F5 から弱2へ)、弱2 1.5% F5・総 18F、弱3 5.0% F6-7・総 32F。
    // C-2906-NEW122/443: 弱2から選択式分岐。弱2相対 F7-9 の間に弱1開始から
    // 攻撃ボタン 3回以上押し・2回以上離していれば連打 (0.6%・2F周期・
    // ヒットラグ0.5倍・弱2相対の判定 F5,7,…,19 を2F周期で近似) へ、
    // そうでなければ弱3 (ジェントルマン) へ。連打は保持で継続し (NEW134)、
    // 離すとフィニッシャー (3.0%・F6-7・45°・総49F・ヒットラグ3.0倍)。
    jabChain: { stages: [{ damage: 1.5, startupF: 3, activeF: 1, recoveryF: 13, chainFromF: 5, baseKb: 138, growthKb: 0.33 }, { damage: 1.5, startupF: 5, activeF: 1, recoveryF: 12, chainFromF: 8, hitstunMod: 3, baseKb: 138, growthKb: 0.33, branch: { rapidFromF: 7, rapidToF: 9, rapidStage: 4 } }, { damage: 5.0, startupF: 6, activeF: 2, recoveryF: 24, hitstunMod: 2, baseKb: 674, growthKb: 1.04 }, { damage: 0.6, startupF: 1, activeF: 1, recoveryF: 0, chainFromF: 1, loop: true, baseKb: 60, growthKb: 0.15, angleDeg: 361, hitstunMod: 2, hitlagMult: 0.5 }, { damage: 3.0, startupF: 6, activeF: 2, recoveryF: 41, baseKb: 674, growthKb: 1.04, angleDeg: 45, hitlagMult: 3.0 }] }, // 弱2 +3F・連打 +2F (S-HM1。本家 Hitstun 表)。連打 BKB8/KBG15 → 比率法 60/0.15、〆 BKB110/KBG55 → 674/1.04
    colors: { main: "#2b3a8f", dark: "#1a2460", light: "#6b7fd6", accent: "#ffd60a", skin: "#e8c39e" },
    // カラー8色 (196F。SmashWiki 準拠: 青/赤/緑/黒(ブラッドファルコン)/黄/紫/白/ピンク)。
    palettes: [{ name: "青", filter: "", main: "#2b3a8f" }, { name: "赤", filter: "hue-rotate(130deg)", main: "#e52521" }, { name: "緑", filter: "hue-rotate(260deg)", main: "#2f9e44" }, { name: "黒", filter: "grayscale(1) brightness(0.45)", main: "#2b2b2b" }, { name: "黄", filter: "hue-rotate(179deg)", main: "#ffd60a" }, { name: "紫", filter: "hue-rotate(31deg)", main: "#7c3aed" }, { name: "白", filter: "grayscale(1) brightness(1.6)", main: "#f0f0f0" }, { name: "ピンク", filter: "hue-rotate(110deg)", main: "#ff8fb3" }],
    moves: {
      jab: { damage: 1.5, baseKb: 138, growthKb: 0.33, startup: fr(3), active: fr(1), recovery: fr(13), reach: 36, radius: 30 }, // 3連ジャブ (弱1 1.5% F3・総 17F、弱2 1.5% F5・総 18F、弱3 5.0% F6-7・総 32F)。連段は jabChain で実装 (S-M8)。
      // 強攻撃: 下強はセミスパイク、上強はメテオ (地上の相手は跳ね返る)。
      ftilt: { damage: 8, tip: 9, startup: fr(7), active: fr(4), recovery: fr(18), baseKb: 377, growthKb: 2.19, angleDeg: 361, lift: 120, reach: 44, radius: 32, angleUpDamage: 9, angleDownDamage: 9, angleUpBaseKb: 375, angleUpGrowthKb: 2.41, angleDownBaseKb: 375, angleDownGrowthKb: 2.41, angleTip: 10, angleTipBaseKb: 370, angleTipGrowthKb: 2.63 }, // 本家: 無角度 根元 8%・先端 9% / 角度付き 根元 9%・先端 10%・361°・BKB 60・KBG 58 → 比率法 無角度 377/2.19・角度付き 375/2.41・角度付き先端 370/2.63 (P-1 と共通の角度付き横強機構)。発生 7F・判定 F7-10。総 29F (S-M10。本家。旧 25F は 4F 短い)
      utilt: { damage: 11, startup: fr(14), active: fr(4), recovery: fr(18), baseKb: 250, growthKb: 2.7, lift: 100, spike: true, reach: 34, radius: 40 }, // 発生 14F・メテオ 270°。総Fは近似値（未確認）
      dtilt: { damage: 10, startup: fr(11), active: fr(2), recovery: fr(21), baseKb: 240, growthKb: 3.90, lift: 80, angleDeg: 25, tripChance: 0.5, reach: 46, radius: 32 }, // 発生 11F・判定 F11-12・足/脚 25° (体 155° は単一円のため未再現)・転倒率 50%。C-2906-NEW549: KBG 86 (R-NEW1650) から growthKb のみ比率法換算 3.90 (BKB 未確認のため baseKb 240 は旧値のまま保留)。総 34F (UFD。196C: 旧 active 3F/recovery 20F。recovery 22F は総 35F になるため 21F に修正)
      dash: {shieldBonus: 1, damage: 10, angleDeg: 65, baseKb: 545, growthKb: 3.04, shieldstunMult: 1.5, startup: fr(7), active: fr(10), recovery: fr(17), lift: 150, reach: 48, radius: 34, hits: [{ damage: 10, startupF: 7, activeF: 3, angleDeg: 65, baseKb: 545, growthKb: 3.04, shieldstunMult: 1.5, group: "falconDash" }, { damage: 6, startupF: 10, activeF: 7, angleDeg: 65, baseKb: 545, growthKb: 2.02, shieldstunMult: 1.5, group: "falconDash" }] }, // 前半 10% F7-9 / 後半 6% F10-16。総 34F (S-M7。本家。旧 33F は 1F 短い)。196Z3 5-3: 角度 65°/65°・BKB90/KBG67 → 比率法 545/3.04・545/2.02。シールドストゥン倍率 1.5 (Dragdown。KBG は Dragdown の 67 を使用)。C-2906-NEW547: 前半/後半は同一判定の時間減衰のため group で同一相手への二重ヒット (シールド削り二重含む) を防止
      fsmash: { damage: 19, tip: 20, startup: fr(19), active: fr(4), recovery: fr(36), baseKb: 400, growthKb: 4.4, lift: 200, reach: 58, radius: 38 }, // 発生 19F。総 59F (S-M10。本家。旧 53F は 6F 短い)
      usmash: { damage: 20, startup: fr(22), active: fr(10), recovery: fr(13), baseKb: 380, growthKb: 4.2, lift: 280, hitDir: "up", tipFrom: 60, hits: [{ damage: 7, startupF: 22, activeF: 1, group: "us1" }, { damage: 12, startupF: 23, activeF: 1, group: "us1" }, { damage: 13, tip: 14, startupF: 28, activeF: 2 }] }, // 1段目 すくい 7% F22 + 脚 12% F23（同一ヒット ID のため group "us1" で二重ヒット防止。C-NEW-30）+ 2段目 脚 14% / 尻 13% (F28-29。tip で再現。hitDir up + tipFrom 60 はガノン上スマと同型)。UFD: 22(23) はすくい F22・脚 F23、2段目 F28-29 (C-NEW-19)。総 45F (S-M10。本家。旧 58F は 13F 長い)
      dsmash: { damage: 14, startup: fr(19), active: fr(2), recovery: fr(27), baseKb: 380, growthKb: 4.2, lift: 180, reach: 50, radius: 36, backDamage: 18, backFrames: [28, 29] }, // 前 14% F19-20・後ろ 18% F29-30 (backFrames 窓・zoneFrame [実F-1, 実F-1]。C-NEW-29。旧 [28, 30] は実F31 まで含んでいた)。総 48F (UFD。196C: 旧 active 3F/recovery 26F)
      // 空中攻撃: 空Nは 2 段、空前はニー (スイート 22%・F14 の 1F のみ・電気・セミスパイク)。
      nair: { damage: 10, baseKb: 353, growthKb: 3.63, angleDeg: 361, startup: fr(7), active: fr(9), recovery: fr(23), landingLagF: 7, autocancel: [[1, 3], [32, Infinity]], hits: [{ damage: 4, startupF: 7, activeF: 2, baseKb: 306, growthKb: 0.57, angleDeg: 74 }, { damage: 6, startupF: 13, activeF: 3, baseKb: 353, growthKb: 3.63, angleDeg: 361 }] }, // 1段目 4% (F7-8) + 2段目 6% (F13-15)。着地隙 7F。総 39F (UFD。196C: 旧 1段目 activeF 3)
      fair: { damage: 6, tip: 22, tipFrom: 50, tipTo: 100, tipFrames: [13, 13], electric: true, semiSpike: true, damageFalloff: [{ damage: 3, fromF: 14 }], startup: fr(14), active: fr(17), recovery: fr(14), landingLagF: 18, autocancel: [[1, 4], [42, Infinity]], baseKb: 300, growthKb: 3.4, angleDeg: 32, rootAngleDeg: 361, lift: 120, reach: 28, radius: 22 }, // ニー (2026-11-22 P0-3: 到達 72→50px、本家 8.5u。スイート中心は体中心から約29px): スイート 22% (F14 のみ) / 根元 6% / F15 から 3%。tipFrom 50 は SmashWiki ヒットボックス表からの導出: 根元 (ID1) は top 骨・offset 0・半径 3.0u (=17.5px) で体中心付近にあり、被害者の箱が根元に重なるのは中心間 < 17.5+半幅 ≒45px (マリオ) まで。45px は根元、75px はスイート (§28 検証通り)。旧 60 は保守的すぎて窓が 17px しかなく、タスク案の 30 は根元域 (30〜45px) までスイートにしてしまうため 50 とした。tipTo は 100 のまま (遠方の被害者は膝先だけに触れるためスイートが正しい。55 に切ると 55〜77px が根元になってしまう)。C-NEW-21: tipFrames [13,14]→[13,13] (zoneFrame。実F14 のみ。SmashWiki 技術ページ「sweetspot only lasts one frame」。旧は実F15 も 22% になっていた)。判定 F14-30・総 45F・着地隙 18F (S-M10。本家。旧 判定 F14-25・総 46F・着地隙 10F)。AC 1-4/42+ (S-M12。本家) C-2706-NEW13: 甘い 32°・酸っぱい/遅れ 361° (SmashWiki)。
      bair: { damage: 13, startup: fr(10), active: fr(6), recovery: fr(19), landingLagF: 10, autocancel: [[1, 4], [19, Infinity]], baseKb: 176, growthKb: 5.50, angleDeg: 361, lift: 120, reach: 48, radius: 34, hits: [{ damage: 13, startupF: 10, activeF: 2, baseKb: 176, growthKb: 5.50, angleDeg: 361, group: "falconBair" }, { damage: 8, startupF: 12, activeF: 4, baseKb: 220, growthKb: 3.66, angleDeg: 361, group: "falconBair" }] }, // 発生 10F・判定 F10-11 (早・13%) / F12-15 (遅・8%)。C-2906-NEW546: 本家は時間分割 (R-NEW1657) のため tip 距離分割を廃し hits[] 時間分割化 (近距離早当ても 13%)。C-2906-NEW549: BKB 27/KBG 97 → 比率法 早 176/5.50・遅 220/3.66 (遅段 KB は単一値出典のため同 BKB/KBG で換算)。総 35F (UFD) C-2706-NEW13: 361° (SmashWiki)。
      uair: { damage: 10, tip: 9, startup: fr(7), active: fr(6), recovery: fr(18), landingLagF: 10, autocancel: [[24, Infinity]], baseKb: 250, growthKb: 3.0, angleDeg: 66, angleFalloff: [{ angleDeg: 30, fromF: 10 }], lift: 220, reach: 34, radius: 38, damageFalloff: [{ damage: 9, fromF: 10 }], tipFalloff: [{ damage: 8, fromF: 10 }] }, // 前半 近 10% / 遠 9% (F7-10)・後半 近 9% / 遠 8% (F11-12。R-NEW1657)。C-2906-NEW548: damageFalloff で後半近 9%、tipFalloff で後半遠 8% (旧は近8/遠9と逆転)。fromF 10 は zoneFrame (実F11)。着地隙 10F (S-M10。本家。旧は landingLagF 未指定で 0F だった)。総Fは近似値（未確認）。AC 24+ (S-M12。本家。初期窓は報告書に無しのため後期窓のみ) C-2706-NEW13: クリーン 66°・遅れ 30° (SmashWiki)。
      dair: { damage: 14, tip: 14, tipBaseKb: 280, tipGrowthKb: 3.2, hitDir: "down", tipFrom: 50, angleDeg: 0, startup: fr(16), active: fr(3), recovery: fr(25), landingLagF: 12, autocancel: [[1, 3], [39, Infinity]], baseKb: 280, growthKb: 3.2, lift: 60, spike: true, reach: 34, radius: 36 }, // 発生 16F・判定 F16-18。脚 (被害者の中心がファルコンの足元 = 中心間縦距離 50px 以上) は 14%・270° メテオ、腰 (それ以外) は 14%・横方向 0° (KB≧120 で 32°)。UFD は 14% の 1 行のみで腰のダメージ差の出典なしのため両方 14% (旧コメントの「弱 10%」は出典なしのため撤廃)。tipBaseKb/growthKb を明示し TIPPER_KB.dair の倍率 (20/30・80/70) が脚に掛からないようにする。総 44F・着地隙 12F (UFD。196C: 旧 active 4F/recovery 24F)
    },
    specials: {
      // 通常必殺: ファルコンパンチ。反転版は発生 62F / 総 117F / 地上 28% / 空中 25%。
      // 通常版は発生 53F / 総 103F / 地上 25% / 空中 22% (attackDefOf で切り替える)。
      // ヒット時はスペシャルズーム (N11)。ニーのヒットでは出ない。
      neutral: { effect: "flame", name: "ファルコンパンチ", desc: "溜めて放つ必殺パンチ。ヒット時はズーム演出", behavior: "falconPunch", damage: 25, baseKb: 440, growthKb: 4.6, lift: 220, startup: fr(53), active: fr(5), recovery: fr(45), reach: 58, radius: 44 },
      // 横必殺: ラプターブースト。接触から 6F 後にヒット。地上 10%・BKB 82/KBG 30
      // → 比率法 479/1.36 (C-2906-NEW444。角度は 85°/361° 出典競合のため engine の
      // 361° 維持)。空中は被害者の接地で分岐 (空中相手 270° メテオ 377/3.17・
      // 地上相手 60° 382/3.63。engine 側リテラル)。地上空振り総 72F (NEW448・
      // 本家 FAF72) / 空中空振り総 44F・行動不能。
      // 10% 以下の攻撃に耐えるアーマー (F10–14) は engine 側。
      side: { effect: "flame", name: "ラプターブースト", desc: "突進して相手を打ち上げる", behavior: "raptorBoost", damage: 10, baseKb: 479, growthKb: 1.36, lift: 160, startup: fr(10), active: fr(16), recovery: fr(46), reach: 44, radius: 40 },
      // 上必殺: ファルコンダイブ (コマンドつかみ)。掴みヒット 5% + 投げ 13%。
      // 投げたあとは上Bが回復する (engine 側)。総 54F は近似値（未確認）。
      up: { name: "ファルコンダイブ", desc: "相手を掴んで運び爆発させる", behavior: "falconDive", damage: 5, baseKb: 300, growthKb: 3.2, lift: 200, startup: fr(14), active: fr(17), recovery: fr(23), landingLagF: 24, reach: 32, radius: 52 },
      // 下必殺: ファルコンキック。地上版は発生 13F / 判定 21F / 総 68F (15/11/7%)、
      // 空中版は発生 14F / 判定 14F / 総 56F (15/12/9%)。着地ヒット 9%。
      down: { effect: "flame", name: "ファルコンキック", desc: "炎をまとって滑るキック", behavior: "falconKick", damage: 15, baseKb: 320, growthKb: 3.4, lift: 140, startup: fr(13), active: fr(21), recovery: fr(34), reach: 40, radius: 44, landingLagF: 35, angleDeg: 52, angleFalloff: [{ angleDeg: 46, fromF: 23 }], damageFalloff: [{ damage: 11, fromF: 16 }, { damage: 7, fromF: 23 }], landingHit: { damage: 9, radius: 60, angleDeg: 60 } }, // 着地隙 35F (S-M10。UFD。空中版で着地したときに適用。engine の着地処理で参照)。角度 (C-2906-NEW447): 地上 clean/mid 52°・late (実F24〜) 46°・着地ヒット 60° (本家)。空中角度は出典未確認のため地上値を暫定継承 (段境界のみ engine 空中分岐で fromF24 に揃える)
    },
  },
  samus: {
    id: "samus", name: "サムス", nameEn: "Samus", desc: "唯一の本格ゾーナー。チャージショットとミサイルで遠距離から削る。",
    // 本家数値 (SmashWiki / UFD): 体重 108、走行 1.654、歩行 1.121、初速 1.85、
    // 空中速度 1.103、落下速度 1.33、重力 0.075、フルジャンプ 37.00、2段ジャンプ 37.00
    // (SmashWiki「Jump」Ultimate表。旧 28.44/27.92 は manifest-119 の誤り。2026-11-25 0506 NEW8)。
    // jumpVel は較正済み式値 (def÷0.9219 ≒ -819) に ×0.9219 を掛けて調整済み (C-2906-NEW320。GRAVITY=1683 への 5.375 基準統一に伴う再調整)。doubleJumpVel は S-2911-NEW205: 離散積分込みで本家二段ジャンプ高さ表 (R-NEW387) に一致するよう再較正。
    weight: 108, walkSpeed: 0.95, runSpeed: 1.41, dashSpeed: 1.59, traction: 1816, airSpeed: 0.937, airAccel: 1742, dashFrames: 10, fallSpeed: 0.89, jumpVel: -755, doubleJumpVel: -765, gravity: 0.86, jumps: 1,
    canWallJump: true,
    dodges: { spot: [21, 3, 17], rollFwd: [34, 4, 18], rollBack: [39, 5, 20], air: [56, 3, 29] },
    // S-M4 (2026-11-17・manifest 136): 方向別空中回避の総F (UFD)。
    airDodgeDirTotals: { down: 80, diagDown: 86, side: 96, diagUp: 113, up: 130 },
    dodgeStale: { spot: 26, rollFwd: 39, rollBack: 44, air: 57 },
    w: 67, h: 100, // h 88→100: Tuen 身長 4.925フィート (マリオ 78 基準)。w 56→67: 196Z3 項目12 (CHAR_SIZES_GRABS 推奨値。つかみ実効リーチの是正)
    shieldR: 64.6, // 盾半径 11.99u。(11.99-0.45)×5.6 (196Z3 1-1)。
    grabReach: { stand: 246, dash: 246, pivot: 246 }, // Ultimate ランキング 42.2u (SmashWiki「Grab」)。テザーは立ちと同じ射程と推定。2026-11-22 に 5.83px/u へ是正 (旧 373px は SSB4 の 40.0u 由来)。
    // 床起き上がり攻撃 (Dragdown): 仰向け 7% F17-23・総 45F、うつ伏せ 7% F17-24・総 45F。
    getupAttack: { back: { damage: 7, startF: 17, endF: 23, totalF: 45 }, front: { damage: 7, startF: 17, endF: 24, totalF: 45 } },
    // 転倒攻撃 (C-N6。本家 Dragdown: 5%・F19–36・総 49F)。
    tripAttack: { damage: 5, startF: 19, endF: 36, totalF: 49 },
    // 床起き上がりロールの無敵終了F (Dragdown): 仰向け 前転 14F・後転 20F、うつ伏せ 前転 19F・後転 22F。
    getupRollIntang: { back: { fwd: 14, back: 20 }, front: { fwd: 19, back: 22 } },
    // 弱の連段 (S-M8。UFD): 弱1 3.0% F3-4・総 17F (F15 から弱2へ)、弱2 8.0% F6-9・総 29F。
    jabChain: { stages: [{ damage: 3.0, startupF: 3, activeF: 2, recoveryF: 12, chainFromF: 15, hitstunMod: 4, baseKb: 151, growthKb: 0.19, angleDeg: 361 }, { damage: 8.0, startupF: 6, activeF: 4, recoveryF: 19, baseKb: 236, growthKb: 3.59, angleDeg: 361 }] },
    colors: { main: "#e8701a", dark: "#9a4a10", light: "#ffb27a", accent: "#ffd60a", skin: "#f0c08a" },
    // カラー8色 (196F。SmashWiki 準拠: オレンジ/赤/青/緑(ガンダム)/紫(グラビティスーツ)/白/黒/ピンク)。
    palettes: [{ name: "オレンジ", filter: "", main: "#e8701a" }, { name: "赤", filter: "hue-rotate(336deg)", main: "#e52521" }, { name: "青", filter: "hue-rotate(196deg)", main: "#2563eb" }, { name: "緑", filter: "hue-rotate(106deg)", main: "#2f9e44" }, { name: "紫", filter: "hue-rotate(237deg)", main: "#7c3aed" }, { name: "白", filter: "grayscale(1) brightness(1.6)", main: "#f0f0f0" }, { name: "黒", filter: "grayscale(1) brightness(0.45)", main: "#2b2b2b" }, { name: "ピンク", filter: "hue-rotate(316deg)", main: "#ff8fb3" }],
    moves: {
      jab: { damage: 3, startup: fr(3), active: fr(2), recovery: fr(12), reach: 40, radius: 32, baseKb: 151, growthKb: 0.19, angleDeg: 361 }, // 2連ジャブ (弱1 3.0%・BKB 25/KBG 10 → 151/0.19、弱2 8.0%・BKB 30/KBG 95 → 236/3.59)。連段は jabChain で実装 (S-M8)。
      ftilt: { damage: 9, tip: 10, rootDamage: 8, rootBaseKb: 226, rootGrowthKb: 3.02, rootFrom: 68, tipFrom: 74, tipBaseKb: 224, tipGrowthKb: 4.53, angleUpDamage: 10, angleDownDamage: 10, angleTip: 11, angleRootDamage: 9, startup: fr(8), active: fr(3), recovery: fr(22), baseKb: 257, growthKb: 4.16, angleDeg: 361, lift: 120, reach: 46, radius: 32 }, // 本家: 根元 8%・中間 9%・先端 10%・361°・BKB 30・KBG 根元80/中間・先端100 → 比率法 根元 226/3.02・中間 257/4.16・先端 224/4.53。境界はジョーカー横強と同一形状のため流用 (rootFrom 68/tipFrom 74。較正値)。総 33F (0506 NEW11)。C-2906-NEW561: 角度付き (上下とも) は全ゾーン +1% (根元9/中間10/先端11。UFD「Deals 1.0 more damage when angled」・Dragdown Up/Down 9/10/11)。角度付き KB の変化は出典未確認のためゾーン KB のまま
      utilt: { damage: 13, startup: fr(15), active: fr(4), recovery: fr(20), baseKb: 250, growthKb: 5.67, lift: 200, spike: true, reach: 34, radius: 40 }, // 地上 13%・270°・BKB 40/KBG 100 → 250/5.67 (メテオ。地上の相手は跳ね返る)。空中 12%・361°・BKB 40/KBG 100 → 261/5.29 は attackDefOf で分岐。総 39F
      dtilt: { damage: 12, startup: fr(6), active: fr(3), recovery: fr(35), baseKb: 475, growthKb: 3.44, angleDeg: 75, tripChance: 0.4, lift: 90, reach: 46, radius: 30 }, // つまずき率 40% (本家 T%)。ただし角度 75° は垂直帯のため本家でも転倒しない (エンジン側で角度で弾く。C-N6) // 12%・75°・BKB 80/KBG 65 → 比率法 475/3.44 (旧 240/2.6 は baseKb 半分・growthKb 24% 不足)。発生 6F。総 44F
      dash: {damage: 10, angleDeg: 55, baseKb: 501, growthKb: 4.08, startup: fr(8), active: fr(11), recovery: fr(22), lift: 150, reach: 48, radius: 34, hits: [{ damage: 10, startupF: 8, activeF: 6, angleDeg: 55, baseKb: 501, growthKb: 4.08, group: "samusDash" }, { damage: 6, startupF: 14, activeF: 5, angleDeg: 55, baseKb: 526, growthKb: 2.72, group: "samusDash" }] }, // クリーン 10% F8-13 (BKB 80/KBG 90 → 501/4.08) / 後半 6% F14-18 (BKB 80/KBG 90 → 526/2.72)。総 41F 維持。196Z3 5-3: 角度 55°/55° S-2911-NEW146: DA の +1 を外す (本家 Shield damage 表では DA は 0)。C-2906-NEW566: クリーン/後半は同一判定の時間減衰のため group で同一相手への二重ヒット (シールド削り二重含む) を防止 (ファルコン NEW547 と同型)
      fsmash: { damage: 12, tip: 14, tipBaseKb: 239, tipGrowthKb: 6.04, startup: fr(10), active: fr(2), recovery: fr(36), baseKb: 130, growthKb: 5.92, lift: 200, reach: 56, radius: 36 }, // 近 12%・361°・BKB 16/KBG 112 → 130/5.92。遠 14% (BKB 40/KBG 100 → 239/6.04) は先端で近似 (C-2906-NEW562: tipBaseKb/tipGrowthKb 配線。旧は近判定 130/5.92 のままだった)。上向き 13/15%・下向き 11/13.5% (同 KB。attackDefOf で分岐。0506 NEW11)。発生 10F。判定 F10-11・総 48F (UFD)。
      usmash: { damage: 18, startup: fr(11), active: fr(18), recovery: fr(27), baseKb: 416, growthKb: 4.90, angleDeg: 80, lift: 280, hits: [{ damage: 3, startupF: 11, activeF: 2, baseKb: 368, growthKb: 0.57 }, { damage: 3, startupF: 15, activeF: 2, baseKb: 198, growthKb: 0.57 }, { damage: 3, startupF: 19, activeF: 2, baseKb: 255, growthKb: 0.57 }, { damage: 3, startupF: 23, activeF: 2, baseKb: 198, growthKb: 0.57 }, { damage: 6, startupF: 27, activeF: 2, baseKb: 416, growthKb: 4.90, angleDeg: 80 }] }, // 3%×4 (BKB 60/30/40/30・KBG 30 → 368/198/255/198・growth 0.57。旧 3.8 は 6.7 倍過大) + 〆 6%・80°・BKB 50/KBG 162 → 416/4.90。各段 F11-12/15-16/19-20/23-24/27-28。総 56F
      dsmash: { damage: 10, startup: fr(9), active: fr(2), recovery: fr(33), baseKb: 433, growthKb: 3.17, angleDeg: 30, lift: 180, reach: 50, radius: 34, backDamage: 12, backFrames: [16, 17], backBaseKb: 419, backGrowthKb: 3.60, backAngleDeg: 30 }, // 前 10% F9-10・30°・BKB 70/KBG 70 → 433/3.17 / 後ろ 12% F17-18・30°・BKB 70/KBG 68 → 419/3.60 (本家 F17-18。旧 backFrame 17 は F17 のみで誤り)。backFrames は zoneFrame [実F-1, 実F-1]。総 44F (138: 前後分離。active 11F→2F、recovery 24F→33F で総F維持)。C-2906-NEW563: tip:12 を削除 (前判定に距離ゾーンはなく遠当てでも 10%。旧は前遠当てが 12% になっていた。後ろは backDamage 12% のまま)
      // 空中攻撃: 空Nは減衰 (10/9/8%)、空前・空上は多段、空後はチップ (14%)。
      nair: { damage: 10, damageFalloff: [{ damage: 9, fromF: 13 }, { damage: 8, fromF: 15 }], startup: fr(8), active: fr(15), hitWindow: [fr(8), fr(12)], recovery: fr(22), landingLagF: 9, autocancel: [[1, 7], [35, Infinity]], baseKb: 280, growthKb: 4.53, angleDeg: 32, lift: 120, reach: 40, radius: 36, hitDir: "front", backDamage: 9, backFrames: [13, 21], backAngleDeg: 45, backBaseKb: 288, backGrowthKb: 4.16, backKbFalloff: [{ baseKb: 125, growthKb: 3.70, fromF: 15 }] }, // 前 10%・32°・BKB 40/KBG 100 → 280/4.53。後ろ クリーン 9%・45° (BKB 40/KBG 100 → 288/4.16)・遅れ 8% (BKB 10/KBG 98 → 125/3.70、実F16〜)。後ろ判定は実F14-22 (backFrames zoneFrame [13,21])。後ろのダメージ減衰は前と同じ damageFalloff (9% F14-15・8% F16〜) で出る。判定 F8-11/14-15/16-22・総 45F (C-2906-NEW564: 前判定は hitWindow [F8,F12) で F8-11 のみに絞り、F12-13 の無判定と後ろ判定 F14-22 を分離。旧は前円が F22 まで残っていた)。AC 1-7/35+ (138。MOVE_ASSIGN P0-2。0506 NEW10)。hitDir "front": 汎用空Nの "center" (体中心円・全方位) だと前判定が後ろの相手にも当たり、後ろ判定 (前判定が外れたときだけ見る) が到達不能になるため前方円に変更。後ろ円はその鏡像
      fair: { damage: 12.8, startup: fr(6), active: fr(26), recovery: fr(27), landingLagF: 14, autocancel: [[47, Infinity]], baseKb: 349, growthKb: 3.70, lift: 120, hits: [{ damage: 3, startupF: 6, activeF: 2, fixedKb: 25, angleDeg: 367, carry: true, groundAngleDeg: 18, groundFixedKb: 30 }, { damage: 1.6, startupF: 12, activeF: 2, fixedKb: 35, angleDeg: 367, carry: true, groundAngleDeg: 18, groundFixedKb: 35 }, { damage: 1.6, startupF: 18, activeF: 2, fixedKb: 35, angleDeg: 367, carry: true, groundAngleDeg: 18, groundFixedKb: 40 }, { damage: 1.6, startupF: 24, activeF: 2, fixedKb: 40, angleDeg: 367, carry: true, groundAngleDeg: 18, groundFixedKb: 40 }, { damage: 5, startupF: 30, activeF: 2, baseKb: 349, growthKb: 3.70, angleDeg: 361 }] }, // 初段 3% (固定 25・地上 18°/固定 30) + 多段 1.6%×3 (固定 35/35/40・地上 18°/固定 35/40/40) + 最終 5%・361°・BKB 40/KBG 140 → 349/3.70 = 12.8%。C-2806-NEW4: 各段に地上 18° の第2判定 (ID1) を追加。FKV は段別 ID0 25/35/35/40・ID1 30/35/40/40 (H4 の ID0 を 35→40 に訂正)。地上/空中同時モデルは近似 (本家は地上・空中で ID が分かれる)。総 59F・着地隙 14F。AC 47+ (138。MOVE_ASSIGN P0-2) C-2706-NEW13: 連携 367°+carry・〆 361° (Dragdown)。
      bair: { damage: 12, tip: 14, tipFrames: [8, 9], tipBaseKb: 250, tipGrowthKb: 5.92, kbFalloff: [{ baseKb: 169, growthKb: 3.74, fromF: 10 }], damageFalloff: [{ damage: 9, fromF: 10 }], startup: fr(9), active: fr(6), recovery: fr(26), landingLagF: 14, autocancel: [[1, 8], [42, Infinity]], baseKb: 204, growthKb: 5.18, angleDeg: 361, lift: 120, reach: 50, radius: 34 }, // クリーン 12%・361°・BKB 30/KBG 98 → 204/5.18。足先 14% F9-10 (BKB 42/KBG 98 → 250/5.92)・遅れ 9% F11〜 (BKB 20/KBG 90 → 169/3.74)。tipFrames は zoneFrame [8,9] (実F9-10。旧 [8,10] は実F11 まで先端だった)。総 41F・着地隙 14F。AC 1-8/42+ (138。MOVE_ASSIGN P0-2。0506 NEW10) C-2706-NEW13: 361° (Dragdown)。
      uair: { damage: 10.9, startup: fr(5), active: fr(13), recovery: fr(21), landingLagF: 18, autocancel: [[1, 2], [34, Infinity]], baseKb: 373, growthKb: 3.63, angleDeg: 70, lift: 220, hits: [{ damage: 3, startupF: 5, activeF: 1, fixedKb: 90 }, { damage: 1.3, startupF: 7, activeF: 1, hitstunMod: -102, fixedKb: 90 }, { damage: 1.3, startupF: 10, activeF: 1, hitstunMod: -102, fixedKb: 90 }, { damage: 1.3, startupF: 13, activeF: 1, hitstunMod: -102, fixedKb: 90 }, { damage: 4, startupF: 16, activeF: 2, baseKb: 373, growthKb: 3.63, angleDeg: 70 }] }, // 初段 3% (固定 90) + 多段 1.3%×3 (固定 90) + 最終 4%・70°・BKB 40/KBG 160 → 373/3.63 = 10.9%。多段は 1.3% (SmashWiki・Dragdown・Fandom の 3 出典一致。UFD のみ 1.2%。R-NEW261。C-2906-NEW412)。総 39F・着地隙 18F。AC 1-2/34+ (138。MOVE_ASSIGN P0-2)。C-2906-NEW565: 初段 F5 のみ・多段は再ヒット間隔 3F (F7/10/13 の各 1F。UFD「5/7—14(rehit: 3)/16—17」)。旧は各段 2F 窓で F6・F8・F11・F14 に余分な判定があった。連携段のヒットストゥン補正 −102F (S-HM1。本家 Hitstun 表。連携が途切れないための負の補正)
      dair: { damage: 10, spike: true, meteorFrames: [18, 20], meteorDamage: 14, meteorBaseKb: 152, meteorGrowthKb: 5.14, startup: fr(17), active: fr(7), recovery: fr(24), landingLagF: 12, autocancel: [[1, 3], [34, Infinity]], baseKb: 195, growthKb: 4.53, angleDeg: 361, lift: 60, reach: 34, radius: 38 }, // 序盤/終盤 10%・361°・BKB 25/KBG 100 → 195/4.53 / クリーン 14% メテオ・270°・BKB 25/KBG 85 → 152/5.14。総 48F・着地隙 12F。AC 1-3/34+ (138。MOVE_ASSIGN P0-2)。C-NEW-29 監査: meteorFrames [18, 21]→[18, 20] (zoneFrame。実F19-21 のみ。UFD: メテオ F19-21・遅 10% F22-23。旧は実F22 もメテオになっていた) C-2706-NEW13: 非メテオ窓 361° (Dragdown)。メテオ窓は spike/meteorFrames のまま。
    },
    specials: {
      // 通常必殺: チャージショット。B 長押しでため、離すと発射。
      // フルチャージは 125F / 28%。ダメージは 5%→28% に線形補間 (engine 側)。
      // ため中の被弾でチャージは全損する。フルチャージ時は発生 16F / 総 60F。
      // 無ため総 44F (138。エンジン attackDefOf の上書きも recovery 27F→40F に要変更)。
      neutral: { name: "チャージショット", desc: "ためて撃つ強力な弾。フルチャージは 28%", behavior: "chargeShot", damage: 5, baseKb: 200, growthKb: 2.0, lift: 100, startup: fr(3), active: fr(1), recovery: fr(40), reach: 34, radius: 22, projectile: "chargeShot", projSpeed: 700, projGravity: 0 },
      // 横必殺: ミサイル。チルト入力でホーミングミサイル (8%、85F まで操舵)、
      // スマッシュ入力でスーパーミサイル (12%、直線・シールド削り 15)。
      side: { name: "ミサイル", desc: "追尾するミサイル。スマッシュ入力でスーパーミサイル", behavior: "homingMissile", damage: 8, baseKb: 164, growthKb: 0.94, lift: 120, startup: fr(18), active: fr(1), recovery: fr(35), reach: 34, radius: 22, projectile: "homingMissile", projSpeed: 520, projGravity: 0 },
      // 上必殺: スクリューアタック。地上版は発生 4F / 判定 23F / 総 40F、
      // 空中版は発生 5F / 判定 24F / 総 49F / 12×1%。無敵は engine 側。
      up: {name: "スクリューアタック", desc: "回転しながら上昇する多段攻撃", behavior: "screwAttack", damage: 3, baseKb: 300, growthKb: 3.0, lift: 200, startup: fr(4), active: fr(23), recovery: fr(13), landingLagF: 24, reach: 34, radius: 44, hits: [{ damage: 3, startupF: 4, activeF: 3, fixedKb: 200 }, { damage: 1, startupF: 7, activeF: 5, fixedKb: 180 }, { damage: 1, startupF: 12, activeF: 3, fixedKb: 100 }, { damage: 1, startupF: 15, activeF: 10, fixedKb: 40 }, { damage: 2, startupF: 25, activeF: 2, angleDeg: 70, baseKb: 504, growthKb: 2.87, shieldBonus: 3 }] }, // 地上版は本家の窓表に組み替え (S-RF1。Dragdown: 初段 F4-6・200、2段目 F7-11・180、3段目 F12-14・100、4段目 F15-24・40、〆 F25-26 は通常ふっとび。合計 8%)。空中版は engine 側で 12×1% (初段 115・多段 70)。C-SA13: フィニッシャー 70° (UFD。地上・空中両版。engine 側の空中版ヒットにも 70° を付ける。旧は角度未設定で実効約 40-45°)
      // 下必殺: ボム。発生 11F、信管 83F、爆発 5%。ボムジャンプは engine 側。
      // 爆発 5%・60°・BKB 40/KBG 30 → 比率法 252/0.79。接触 4% (361°・BKB 22/KBG 45
      // → 166/1.02) は engine 側の接触分岐で別判定 (0506 NEW15)。地上総 47F / 空中総 48F。
      down: { name: "ボム", desc: "モーフボールになってボムを置く", behavior: "samusBomb", damage: 5, baseKb: 252, growthKb: 0.79, angleDeg: 60, lift: 120, startup: fr(11), active: fr(1), recovery: fr(35), reach: 34, radius: 22, projectile: "bomb", projSpeed: 0, projGravity: 900 },
    },
  },
  yoshi: {
    id: "yoshi", name: "ヨッシー", nameEn: "Yoshi", desc: "二段ジャンプアーマーとタマゴの万能ファイター。",
    // 本家数値 (SmashWiki / UFD): 体重 104、走行 2.046、歩行 1.208、初速 1.98、
    // 空中速度 1.344、落下速度 1.29、重力 0.08、フルジャンプ 29.43、2段ジャンプ 33.52。
    // jumpVel は較正済み式値 (def÷0.9219 ≒ -836) に ×0.9219 を掛けて調整済み (C-2906-NEW320。GRAVITY=1683 への 5.375 基準統一に伴う再調整)。doubleJumpVel は S-2911-NEW205: 離散積分込みで本家二段ジャンプ高さ表 (R-NEW387) に一致するよう再較正。
    weight: 104, walkSpeed: 1.03, runSpeed: 1.74, dashSpeed: 1.68, traction: 2102, airSpeed: 1.143, airAccel: 1896, dashFrames: 14, crawlFwd: 0.7, crawlBwd: 0.5, fallSpeed: 0.86, jumpVel: -771, doubleJumpVel: -933, shortJumpMult: 0.632, gravity: 0.92, jumps: 1,
    canWallJump: false,
    dodges: { spot: [21, 3, 17], rollFwd: [30, 4, 15], rollBack: [35, 5, 16], air: [58, 3, 30] },
    // S-M4 (2026-11-17・manifest 136): 方向別空中回避の総F (UFD)。スポット回避の
    // 総Fも本家値 21F に訂正 (旧 26F は誤り)。
    airDodgeDirTotals: { down: 79, diagDown: 89, side: 107, diagUp: 116, up: 130 },
    dodgeStale: { spot: 26, rollFwd: 35, rollBack: 40, air: 63 },
    w: 46, h: 89, // h 64→89: Tuen 身長 4.4フィート (マリオ 78 基準)。旧 64 は小さすぎた (当たり判定が本家よりかなり小さい)。ただしヨッシーは姿勢が低いキャラのため、ECB 高さでの再確認が望ましい。w 52→46: 196Z3 項目12 (CHAR_SIZES_GRABS 推奨値の段階的適用。シールド半径が最小で過小評価の疑いのため 42 ではなく 46 で様子を見る)
    shieldR: 39.6, // 盾半径 7.52u。(7.52-0.45)×5.6 (196Z3 1-1)。
    // つかみ (舌。S-M4・MOVE_ASSIGN P1-1): 本家は舌が長く、立ち 26.0u×5.83 = 152px
    // (SmashWiki「Grab」Ultimate射程表、Zeckemyro/CrimsonStarfall 実測。* は拡張つかみの近似値)。
    // ダッシュ／ピボット (C-2906-NEW19): SW「Yoshi (SSBU)/Grab」Grabbox Data の最遠端
    // (立ち ID2 13.0u・ダッシュ 14.5u・ピボット 13.5u) を立ち 152px＝13.0u (1u≒11.69px)
    // で換算した導出値。ダッシュ 14.5u→169.5≒170px、ピボット 13.5u→157.8≒158px。
    // 立ちの射程表 26.0u に対する直接の実測値ではなく参考扱い。発生はダッシュ 16F・
    // ピボット 17F、総Fは 56F/51F で UFD と一致 (GRAB_STARTUP_F/EXTRA_F/WHIFF_F)。
    grabReach: { stand: 152, dash: 170, pivot: 158 },
    // 床起き上がり攻撃 (Dragdown): 仰向け 7% F14-21・総 45F、うつ伏せ 7% F14-25・総 45F。
    getupAttack: { back: { damage: 7, startF: 14, endF: 21, totalF: 45 }, front: { damage: 7, startF: 14, endF: 25, totalF: 45 } },
    // 床起き上がりロールの無敵終了F (Dragdown): 仰向け 前転 19F・後転 24F、うつ伏せ 前転 14F・後転 29F。
    getupRollIntang: { back: { fwd: 19, back: 24 }, front: { fwd: 14, back: 29 } },
    // 弱の連段 (S-M8。UFD): 弱1 3.0% F3・総 17F (F6 から弱2へ)、弱2 4.0% F3-4・総 19F。
    jabChain: { stages: [{ damage: 3.0, startupF: 3, activeF: 1, recoveryF: 13, chainFromF: 6, baseKb: 255, growthKb: 0.57, angleDeg: 361 }, { damage: 4.0, startupF: 3, activeF: 2, recoveryF: 14, baseKb: 381, growthKb: 1.59, angleDeg: 361 }] }, // C-2906-NEW570: 両段361° (Dragdown/SmashWiki。弱1の180°側判定は未表現)
    colors: { main: "#3fae4a", dark: "#237a2e", light: "#8ce99a", accent: "#ff6b35", skin: "#fff3e0" },
    // カラー8色 (196F。SmashWiki 準拠: ヨッシーストーリーの体色バリエーション 緑/赤/青/黄/ピンク/水色/紫/黒)。
    palettes: [{ name: "緑", filter: "", main: "#3fae4a" }, { name: "赤", filter: "hue-rotate(235deg)", main: "#e52521" }, { name: "青", filter: "hue-rotate(95deg)", main: "#2563eb" }, { name: "黄", filter: "hue-rotate(284deg)", main: "#ffd60a" }, { name: "ピンク", filter: "hue-rotate(215deg)", main: "#ff8fb3" }, { name: "水色", filter: "hue-rotate(81deg)", main: "#4dabf7" }, { name: "紫", filter: "hue-rotate(136deg)", main: "#7c3aed" }, { name: "黒", filter: "grayscale(1) brightness(0.45)", main: "#2b2b2b" }],
    moves: {
      jab: { damage: 3, baseKb: 255, growthKb: 0.57, angleDeg: 361, startup: fr(3), active: fr(1), recovery: fr(13), reach: 38, radius: 30 }, // 2連ジャブ (弱1 3.0% F3・総 17F、弱2 4.0% F3-4・総 19F)。連段は jabChain で実装 (S-M8)。
      ftilt: { damage: 8, startup: fr(5), active: fr(3), recovery: fr(21), baseKb: 393, growthKb: 2.83, angleDeg: 88, angleFalloff: [{ angleDeg: 85, fromF: 6 }], lift: 120, reach: 44, radius: 32 }, // 本家: 8%・BKB 60・KBG 75・固定角 88°/85° (クリーン 88° F5-6・遅れ 85° F7〜。遅れの開始Fは推定のため注記。2026-11-25 0506 NEW12) → 比率法 393/2.83。発生 5F。総 29F
      utilt: { damage: 7, startup: fr(8), active: fr(8), recovery: fr(15), baseKb: 441, growthKb: 1.53, angleDeg: 100, lift: 200, reach: 34, radius: 38 }, // Y-2: 持続 4F -> 8F (本家 F8-15)。総 31F 維持 (recovery 19 -> 15)。発生 8F。総 31F
      dtilt: { damage: 4.5, tip: 4, rootDamage: 5, rootFrom: 65, tipFrom: 70, zoneAxis: "x", startup: fr(8), active: fr(3), recovery: fr(12), baseKb: 405, growthKb: 0.79, angleDeg: 28, lift: 80, reach: 44, radius: 30 }, // Y-4: 持続 4F -> 3F (本家 F8-10)。総 23F 維持 (recovery 11 -> 12)。本家 5/4.5/4% (近/中/遠。UFD)。境界は較正値 (rootFrom 65/tipFrom 70。出典なし)。根元・先端の KB は未確認のため中間値 405/0.79 を流用。旧 damageFalloff (実F10〜 4%) は時間減衰ではなく距離分割だったため削除 (0506 NEW14)。zoneAxis "x": hitDir "down" のままだと zoneDist が垂直距離になり同高の相手は常に根元 5% になるため水平測定を指定
      dash: {damage: 11, angleDeg: 65, baseKb: 524, growthKb: 2.21, startup: fr(10), active: fr(11), recovery: fr(19), lift: 150, reach: 48, radius: 34, hits: [{ damage: 11, startupF: 10, activeF: 3, angleDeg: 65, baseKb: 524, growthKb: 2.21, group: "yoshiDash" }, { damage: 8, startupF: 13, activeF: 8, angleDeg: 65, baseKb: 523, growthKb: 1.66, group: "yoshiDash" }] }, // 前半 11% F10-12 / 後半 8% F13-20 (S-M7。本家)。総 40F 維持。196Z3 5-3: 角度 65°・BKB90/KBG45/44 → 比率法 524/2.21・523/1.66 (Dragdown。シールドストゥンは未確認のため m=1.0) S-2911-NEW146: DA の +1 を外す (本家 Shield damage 表では DA は 0)。
      fsmash: { damage: 14, tip: 15.5, startup: fr(14), active: fr(3), recovery: fr(35), baseKb: 182, growthKb: 5.86, angleDeg: 361, lift: 200, reach: 56, radius: 36 }, // Y-4: 持続 4F -> 3F (本家 F14-16)。総 52F 維持 (recovery 34 -> 35)。発生 14F。総 52F
      usmash: { damage: 12, tip: 14, startup: fr(11), active: fr(4), recovery: fr(31), baseKb: 380, growthKb: 4.2, lift: 280, reach: 34, radius: 44 }, // 発生 11F。総 46F
      dsmash: { damage: 12, startup: fr(7), active: fr(2), recovery: fr(40), baseKb: 314, growthKb: 3.97, angleDeg: 26, lift: 180, reach: 50, radius: 34, backDamage: 10, backFrames: [21, 22], backBaseKb: 317, backGrowthKb: 4.39, backAngleDeg: 26 }, // Y-3: 前 12% F7-8 のみ + 後ろ 10% F22-23 (本家)。backFrames は zoneFrame [実F-1, 実F-1]。総 49F 維持 (active 18 -> 2、recovery 24 -> 40)。
      // 空中攻撃: 空Nは減衰、空前はチップメテオ、空後は 3 段、空下は多段 13 ヒット。
      nair: { damage: 10, damageFalloff: [{ damage: 7, fromF: 4 }, { damage: 5, fromF: 11 }], startup: fr(3), active: fr(16), recovery: fr(25), landingLagF: 7, autocancel: [[1, 2], [38, Infinity]], baseKb: 240, growthKb: 2.8, angleDeg: 361, lift: 120, reach: 40, radius: 36 }, // 196A: 10% F3-4 / 7% F5-11 / 5% F12-25 (UFD。旧 fromF 8/14 は誤り)。AC 1-2/38+ (UFD。旧は欠落)。総 44F C-2706-NEW13: 全窓 361° (Dragdown)。
      fair: { damage: 15, tip: 14, spike: true, meteorFrames: [15, 19], meteorDamage: 14, startup: fr(16), active: fr(5), recovery: fr(22), landingLagF: 12, autocancel: [[1, 3], [40, Infinity]], baseKb: 280, growthKb: 3.2, angleDeg: 361, lift: 120, reach: 48, radius: 34 }, // 内側 15%・メテオ 14% (F16–20)。総 43F。着地隙 12F (S-M12。本家。旧 9F は 3F 短い)。AC 1-3/40+ (S-M12。本家)。C-NEW-29 監査: meteorFrames [15, 20]→[15, 19] (zoneFrame。実F16-20 のみ。UFD: 単一窓 F16-20。旧は実F21 もメテオになっていた) C-2706-NEW13: 非メテオ窓 361° (Dragdown)。メテオ窓は spike/meteorFrames のまま。
      bair: { damage: 12.5, startup: fr(11), active: fr(9), recovery: fr(35), landingLagF: 11, autocancel: [[1, 5], [44, Infinity]], baseKb: 240, growthKb: 2.8, lift: 120, hits: [{ damage: 3.5, startupF: 11, activeF: 2, angleDeg: 367, carry: true, baseKb: 207, growthKb: 2.08 }, { damage: 3.5, startupF: 14, activeF: 2, angleDeg: 367, carry: true, baseKb: 207, growthKb: 2.08 }, { damage: 5.5, startupF: 18, activeF: 2, angleDeg: 54, baseKb: 240, growthKb: 2.8 }] }, // 3.5/3.5/5.5% (F11/14/18)。総 55F。着地隙 11F (S-M12。本家。旧 10F は 1F 短い)。AC 1-5/44+ (S-M12。本家) C-2706-NEW13: 多段 367°+carry・〆 54° (Dragdown)。C-2906-NEW575: 運び段BKB20/KBG100→比率法207/2.08を段別配線 (旧は全段240/2.8継承)。〆BKB/KBG未確認のため240/2.8を明示して保留。
      uair: { damage: 12, startup: fr(5), active: fr(2), recovery: fr(29), landingLagF: 8, autocancel: [[1, 4], [31, Infinity]], baseKb: 176, growthKb: 5.29, angleDeg: 90, lift: 240, reach: 34, radius: 38 }, // Y-1: 持続 5F -> 2F (本家 F5-6)。総 36F 維持 (recovery 26 -> 29)。AC 1-4/31+ (S-M12。本家)
      dair: { damage: 25, startup: fr(16), active: fr(26), recovery: fr(14), landingLagF: 17, autocancel: [[1, 13], [50, Infinity]], baseKb: 240, growthKb: 2.8, lift: 120, zoneAxis: "x", landingHit: { damage: 1, radius: 60, angleDeg: 361, baseKb: 468, growthKb: 1.13 }, hits: [{ damage: 2.3, startupF: 16, activeF: 2, angleDeg: 367, carry: true }, { damage: 1.8, startupF: 18, activeF: 2, angleDeg: 367, carry: true }, { damage: 2.3, startupF: 20, activeF: 2, angleDeg: 367, carry: true }, { damage: 1.8, startupF: 22, activeF: 2, angleDeg: 367, carry: true }, { damage: 2.3, startupF: 24, activeF: 2, angleDeg: 367, carry: true }, { damage: 1.8, startupF: 26, activeF: 2, angleDeg: 367, carry: true }, { damage: 1.9, startupF: 28, activeF: 2, angleDeg: 367, carry: true }, { damage: 1.4, startupF: 30, activeF: 2, angleDeg: 367, carry: true }, { damage: 1.9, startupF: 32, activeF: 2, angleDeg: 367, carry: true }, { damage: 1.4, startupF: 34, activeF: 2, angleDeg: 367, carry: true }, { damage: 1.9, startupF: 36, activeF: 2, angleDeg: 367, carry: true }, { damage: 1.4, startupF: 38, activeF: 2, angleDeg: 367, carry: true }, { damage: 2.8, startupF: 41, activeF: 1, angleDeg: 80, tip: 2.8, angleTip: 40, baseKb: 483, growthKb: 3.25 }] }, // 多段 前半 2.3/1.8%×6 + 後半 1.9/1.4%×6 + 最終 2.8% (F41) = 25.0% + 着地 1%。発生フレームは UFD と一致 (F16/18/…/41)。本家は中央 2.3/1.9/2.8% (合計 28.0%)・側面 1.8/1.4% (合計 22.0%) の位置別だが、エンジンに多段ヒットの位置別ダメージ機構がないため現行値 (平均 25.0%) のまま (0506 NEW15)。総 56F。着地隙 17F (S-M12。本家。旧 12F は 5F 短い)。AC 1-13/50+ (C-2806-NEW16。SmashWiki「Yoshi (SSBU)/Down aerial」Timing 欄: Initial autocancel 1-13、Ending autocancel 50-。旧「初期窓は報告書に無しのため後期窓のみ」は誤りのため訂正) C-2706-NEW13: 多段 367°+carry・〆 80°・着地 361° (Dragdown)。C-2806-NEW6: 〆に 40° の第2判定 (tip 2.8・angleTip 40) を追加。C-2906-NEW575: 〆両ID BKB55/KBG179→比率法483/3.25を段別配線 (旧240/2.8継承)。ループ段はKBG100のみ確認・BKB未確認のため継承のまま保留。C-2906-NEW576: 着地1%はBKB65/KBG100 (SmashWiki変更表。固定ふっとびではない)→比率法468/1.13をlandingHitに明示 (旧は本体240/2.8+lift継承)。zoneAxis "x" で水平距離分割 (tipFrom 既定 47px)。
    },
    specials: {
      // 通常必殺: タマゴ産み。発生 19F、接続窓 19–22F、飲み込みダメージ 7%。
      // 成功時は総 62F、空振りは総 41F (engine 側で totalOverride)。
      neutral: { name: "タマゴ産み", desc: "相手をタマゴにしてしまう", behavior: "eggLay", damage: 7, baseKb: 0, growthKb: 0, lift: 0, startup: fr(19), active: fr(4), recovery: fr(19), reach: 70, radius: 40 },
      // 横必殺: タマゴ転がし。発生 32F (MOVE_ASSIGN P1-1・UFD。旧 21F は誤り)、総 191F。接触ダメージ 10+速度。
      // 速度は 0.9 単位/F から +0.05/F、上限 4.0 (engine 側)。
      side: { name: "タマゴ転がし", desc: "タマゴになって転がる", behavior: "eggRoll", damage: 10, baseKb: 424, growthKb: 2.27, angleDeg: 80, lift: 120, startup: fr(32), active: fr(159), recovery: fr(0), reach: 40, radius: 40 }, // C-2906-NEW519: BKB70/KBG50/80° (本家確定) → 比率法 424/2.27 (d=10)。ダメージは 10+速度・丸めなし (engine)。旧 280/3.0・既定角は不一致
      // 上必殺: タマゴ投げ。空中で使うとホップで上昇する (最大 3 回、engine 側)。
      // タマゴの角度は上 90° / 下 18° / それ以外 58°。速度 700 は近似値（未確認）。
      up: { name: "タマゴ投げ", desc: "タマゴを投げてホップで復帰", behavior: "eggThrow", damage: 6, baseKb: 260, growthKb: 2.8, lift: 160, startup: fr(16), active: fr(2), recovery: fr(37), reach: 34, radius: 28, projectile: "egg", projSpeed: 700, projGravity: 900 }, // 発生 16F・総 55F (MOVE_ASSIGN P1-1・UFD。旧 14/42F は誤り)
      // 下必殺: ヨッシーボム。発生 7F、判定 40F、総 77F。跳びヒット 4% (F7)、
      // 落下ヒット 地上 15% (F27〜) / 空中 12% (F19〜)、着地ヒット 4%。
      down: { name: "ヨッシーボム", desc: "跳んで落下する爆発攻撃", behavior: "yoshiBomb", damage: 12, baseKb: 300, growthKb: 3.2, lift: 160, startup: fr(7), active: fr(40), recovery: fr(30), landingLagF: 39, reach: 34, radius: 48, landingHit: { damage: 4, radius: 60 } },
    },
  },
  marth: {
    id: "marth", name: "マルス", nameEn: "Marth", desc: "剣先 (チップ) が命の剣士。遠くから一撃で決める。",
    // 本家数値 (SmashWiki / UFD): 体重 90、走行 1.964、歩行 1.575、初速 2.25、
    // 空中速度 1.08、落下速度 1.58、重力 0.075、フルジャンプ 33.66、2段ジャンプ 33.66
    // (旧コメントの 28.5 は誤った manifest-119 値。コード値 -780 は 1826 式で
    // -1.3% とほぼ正しいため変更なし。2106 決着)。
    // jumpVel は較正済み式値 (def÷0.9219 ≒ -780) に ×0.9219 を掛けて調整済み (C-2906-NEW320。GRAVITY=1683 への 5.375 基準統一に伴う再調整)。doubleJumpVel は S-2911-NEW205: 離散積分込みで本家二段ジャンプ高さ表 (R-NEW387) に一致するよう再較正。
    weight: 90, walkSpeed: 1.34, runSpeed: 1.67, dashSpeed: 1.92, traction: 2526, airSpeed: 0.917, airAccel: 1548, dashFrames: 10, fallSpeed: 1.05, jumpVel: -719, doubleJumpVel: -730, gravity: 0.86, jumps: 1,
    canWallJump: false,
    dodges: { spot: [20, 3, 17], rollFwd: [29, 4, 15], rollBack: [34, 5, 16], air: [52, 3, 29] },
    // S-M4 (2026-11-17・manifest 136): 方向別空中回避の総F (UFD)。スポット回避の
    // 総Fも本家値 20F に訂正 (旧 25F は誤り)。
    airDodgeDirTotals: { down: 69, diagDown: 79, side: 85, diagUp: 99, up: 116 },
    dodgeStale: { spot: 25, rollFwd: 34, rollBack: 39, air: 57 },
    w: 63, h: 95, // h 88→95: Tuen 身長 4.7フィート (マリオ 78 基準)。w 54→63: 196Z3 項目12 (CHAR_SIZES_GRABS 推奨値。つかみ実効リーチの是正。§51 ドルフィンの根元判定にも影響)
    shieldR: 60.8, // 盾半径 11.31u。(11.31-0.45)×5.6 (196Z3 1-1)。
    grabReach: { stand: 85, dash: 72, pivot: 96 }, // 本家 UFD/SmashWiki: 立ち 11.0u / ダッシュ 12.4u (8.0.0 で射程強化) / ピボット 16.5u (2026-11-18 調査)
    // 床起き上がり攻撃 (Dragdown): 仰向け 7% F16-24・総 46F、うつ伏せ 7% F16-23・総 46F (C-N7。本家: 総 46F。旧 45F は 1F 短い)。
    getupAttack: { back: { damage: 7, startF: 16, endF: 24, totalF: 46 }, front: { damage: 7, startF: 16, endF: 23, totalF: 46 } },
    // 転倒攻撃 (C-N6。本家 Dragdown: 5%・F20–30・総 50F)。
    tripAttack: { damage: 5, startF: 20, endF: 30, totalF: 50 },
    // 床起き上がりロールの無敵終了F (Dragdown): 仰向け 前転 19F・後転 19F、うつ伏せ 前転 19F・後転 24F。
    getupRollIntang: { back: { fwd: 19, back: 19 }, front: { fwd: 19, back: 24 } },
    // 弱の連段 (S-M8。UFD): 弱1 3.0% (近) / 5.0% (先端) F5-6・総 25F (F11 から弱2へ)、弱2 4.0% (近) / 6.0% (先端) F4-5・総 28F。
    jabChain: { stages: [{ damage: 3.0, startupF: 5, activeF: 2, recoveryF: 18, chainFromF: 11, tip: 5.0, baseKb: 184, growthKb: 0.28 }, { damage: 4.0, startupF: 4, activeF: 2, recoveryF: 22, tip: 6.0, baseKb: 419, growthKb: 1.70 }] },
    colors: { main: "#2b5f9e", dark: "#1a3a66", light: "#7aa5d6", accent: "#c9a227", skin: "#ffcf9e" },
    // カラー8色 (196F)。
    palettes: [{ name: "青", filter: "", main: "#2b5f9e" }, { name: "赤", filter: "hue-rotate(148deg)", main: "#e52521" }, { name: "緑", filter: "hue-rotate(278deg)", main: "#2f9e44" }, { name: "白", filter: "grayscale(1) brightness(1.6)", main: "#f0f0f0" }, { name: "黒", filter: "grayscale(1) brightness(0.45)", main: "#2b2b2b" }, { name: "紫", filter: "hue-rotate(49deg)", main: "#7c3aed" }, { name: "金", filter: "hue-rotate(191deg)", main: "#d4a017" }, { name: "ピンク", filter: "hue-rotate(128deg)", main: "#ff8fb3" }],
    moves: {
      jab: { effect: "slash", damage: 3, tip: 5, baseKb: 184, growthKb: 0.28, startup: fr(5), active: fr(2), recovery: fr(18), reach: 44, radius: 30 }, // 2連ジャブ (弱1 3/5% F5-6・総 25F、弱2 4/6% F4-5・総 28F)。連段は jabChain で実装 (S-M8)。
      ftilt: { effect: "slash", damage: 9, tip: 12, startup: fr(8), active: fr(4), recovery: fr(21), baseKb: 213, growthKb: 2.91, angleDeg: 361, lift: 120, reach: 50, radius: 32 }, // 本家: 根元 9%・先端 12%・361°・BKB 30/55・KBG 70/85 → 根元基準で比率法 213/2.91（先端は TIPPER_KB 55/30・85/70 が engine 側で適用）。発生 8F・持続 F8-11。総 33F
      utilt: { effect: "slash", damage: 6, tip: 10, startup: fr(6), active: fr(7), recovery: fr(20), baseKb: 450, growthKb: 3.02, lift: 200, reach: 36, radius: 38 }, // 6/10% (12.0.0 で先端 9%→10% に強化。旧 tip 9 は 12.0.0 以前の値で誤り)。根元 BKB 65／KBG 100 → 比率法 450／3.02 (旧 240／2.6 はレガシー)。持続 F6-12 (クリーン F6-8 + 残存 F9-12。後半は BKB 52 でやや弱いが単発モデルのためクリーン値で近似)。体 5% 段は未再現 (3ゾーン非対応。ダッシュ中間 10% と同じ扱い)。総 33F
      dtilt: { effect: "slash", damage: 7, tip: 10, startup: fr(7), active: fr(2), recovery: fr(14), baseKb: 252, growthKb: 1.36, angleDeg: 30, tripChance: 0.35, lift: 80, reach: 52, radius: 30 }, // 角度 30° (本家 Hitbox 表。旧は未指定で既定 ~33.7°)。つまずき率 35% (本家 T%。斜面でのみ転倒するが、エンジンに斜面がないため地上で転倒させる。C-N6) // 根元 BKB 40／KBG 40 → 比率法 252／1.36 (旧 220／2.4 はレガシー)。発生 7F。総 23F
      dash: {effect: "slash", damage: 9, tip: 13, angleDeg: 361, shieldstunMult: 1.5, startup: fr(13), active: fr(4), recovery: fr(32), baseKb: 245, growthKb: 2.49, lift: 150, reach: 50, radius: 32 }, // 9/10/13% (中間 10% は未再現)。剣部分 BKB 35／KBG 60 → 直接較正 (kbDirect) 245／2.49 (旧 280／3.0 はレガシー)。持続 F13-16。総 49F。196Z3 5-3: 角度は体 361° (桜井角度。先端/根元 45° は tip 機構に段別角度がないため未表現) S-2911-NEW146: DA の +1 を外す (本家 Shield damage 表では DA は 0)。
      fsmash: { effect: "slash", damage: 13, tip: 18, startup: fr(10), active: fr(4), recovery: fr(37), baseKb: 289, growthKb: 4.25, lift: 200, reach: 58, radius: 36 }, // 根元 BKB 48／KBG 75 → 比率法 289／4.25 (旧 390／4.3 はレガシー)。発生 10F。総 51F
      usmash: { effect: "slash", damage: 16, startup: fr(13), active: fr(5), recovery: fr(40), baseKb: 327, growthKb: 5.09, lift: 280, upReach: 163, hits: [{ damage: 3, startupF: 13, activeF: 2, indirect: true, angleDeg: 125 }, { damage: 13, startupF: 13, activeF: 5, tip: 17, angleDeg: 89 }] }, // 上スマ縦リーチは upReach: 163 (28.0u。本家通り。2026-11-22 P0-6)。地上すくい 3% + 剣 13/17% (チップ 17%)。剣は F13-17 (5F)。剣 BKB 45／KBG 90 → 比率法 327／5.09 (旧 380／4.2 はレガシー)。総 58F。すくいのみ間接 (S-PR2: パリィ時 +2F)。C-M6: すくい部 125°・ブレード部 89° (UFD。旧は角度未設定で実効約 40-49°)
      dsmash: { effect: "slash", damage: 8, tip: 12, startup: fr(6), active: fr(2), recovery: fr(47), baseKb: 360, growthKb: 4.1, lift: 180, reach: 50, radius: 34, backDamage: 12, backFrames: [20, 22], backTip: 17 }, // 前 8/12% F6-7 / 後ろ 12% F21-23・先端 17% (138: 後ろを追加。後ろ先端は backTip)。backFrames は zoneFrame [実F-1, 実F-1]。総 55F
      // 空中攻撃: 空Nは 2 段、空前・空後・空上はチップ、空下は F11 の 1F だけメテオ。
      nair: { effect: "slash", damage: 10.5, startup: fr(6), active: fr(16), recovery: fr(27), landingLagF: 7, autocancel: [[47, Infinity]], baseKb: 352, growthKb: 3.06, angleDeg: 90, lift: 120, hits: [{ damage: 3.5, startupF: 6, activeF: 2, tip: 5.0, baseKb: 301, growthKb: 1.04, angleDeg: 75 }, { damage: 7, startupF: 15, activeF: 7, tip: 9.5, baseKb: 352, growthKb: 3.06, angleDeg: 90 }] }, // 1段目 3.5/5% F6-7 + 2段目 7/9.5% (F15-21)。判定 F6-21・総 49F・着地隙 7F・AC F47〜 (UFD)。
      fair: { effect: "slash", damage: 8, tip: 11.5, startup: fr(6), active: fr(3), recovery: fr(28), landingLagF: 10, autocancel: [[36, Infinity]], baseKb: 282, growthKb: 3.02, angleDeg: 361, lift: 120, reach: 52, radius: 32 }, // 根元 BKB 40／KBG 80 → 比率法 282／3.02 (旧 250／3.0 はレガシー)。発生 6F・持続 F6-8。総 37F・着地隙 10F・AC F36〜 C-2706-NEW13: 361° (Dragdown)。
      bair: { effect: "slash", damage: 9, tip: 12.5, startup: fr(7), active: fr(5), recovery: fr(27), landingLagF: 10, autocancel: [[1, 2], [32, Infinity]], baseKb: 279, growthKb: 3.53, angleDeg: 361, lift: 120, reach: 50, radius: 32 }, // 根元 BKB 40／KBG 85 → 比率法 296／3.50 (旧 260／3.0 はレガシー)。発生 7F・持続 F7-11。総 39F・着地隙 10F・AC F1-2・F32〜 C-2706-NEW13: 361° (Dragdown)。
      uair: { effect: "slash", damage: 9.5, tip: 13, startup: fr(5), active: fr(5), recovery: fr(35), landingLagF: 8, autocancel: [[1, 2], [38, Infinity]], baseKb: 273, growthKb: 3.48, angleDeg: 90, rootAngleDeg: 80, lift: 240, reach: 34, radius: 38 }, // 根元 BKB 40／KBG 80 → 比率法 291／3.45 (旧 250／3.0 はレガシー)。発生 5F・持続 F5-9。総 45F・着地隙 8F・AC F1-2・F38〜 C-2706-NEW13: 先端 90°・根元 80° (Dragdown)。
      dair: { effect: "slash", damage: 12, tip: 14, spike: true, meteorFrames: [10, 10], meteorDamage: 15, startup: fr(9), active: fr(5), recovery: fr(45), landingLagF: 14, autocancel: [[1, 2], [55, Infinity]], baseKb: 194, growthKb: 3.70, angleDeg: 80, rootAngleDeg: 361, lift: 60, reach: 34, radius: 38 }, // 12/14/15% (メテオ 15% はチップと同窓のため meteorDamage は現行エンジンでは tip に吸収される)。根元 BKB 30／KBG 70 → 比率法 194／3.70 (メテオ 15%・BKB20/KBG80 は単一 baseKb では表現不可。C-2906-NEW129) (旧 280／3.2 はレガシー)。持続 F9-13。総 59F・AC F1-2・F55〜。C-NEW-29 監査: meteorFrames [10, 11]→[10, 10] (zoneFrame。実F11 のみ。KH: F11 のみ 15%・270° メテオ。旧は実F12 もメテオになっていた) C-2706-NEW13: 先端 80°・根元 361° (Dragdown)。メテオ窓は spike/meteorFrames のまま。
    },
    specials: {
      // 通常必殺: シールドブレイカー。B 長押しでため、フルは 60F。
      // 未ため 8/9% → フル直前 17.44/19.62% → フル 22/24%。シールド削り 25→50。
      neutral: { effect: "slash", name: "シールドブレイカー", desc: "ためて放つ剣の一閃。シールドを砕く", behavior: "shieldBreaker", damage: 8, tip: 9, baseKb: 233, growthKb: 3.40, lift: 120, startup: fr(8), active: fr(2), recovery: fr(29), reach: 52, radius: 34, shieldBonus: 25 }, // 根元 BKB 30／KBG 90 → 比率法 233／3.40 (旧 300／3.2 はレガシー)。放した後の持続 F8-9 (2F。本家通り。旧 4F は 2F 長かった)。総 39F
      // 横必殺: ダンシングブレイド。4 段の入力チェーン (各段の分岐・窓は danceStages)。
      // S-2911-NEW135: 段別シールド削り (Shield damage 表: 3段目 +1・4段目上 +1・4段目無角度 +5・4段目下 +1。1段目の誤った +1 は除去)。
      // 1 段目: 2.5/3.0%・発生 9F・総 39F (空中 29F)。移行窓 12–30F。
      side: {
        effect: "slash", name: "ダンシングブレイド", desc: "4 段の連続斬撃。方向で分岐する", behavior: "dancingBlade", damage: 2.5, tip: 3, baseKb: 200, growthKb: 2.0, lift: 60, startup: fr(9), active: fr(3), recovery: fr(27), reach: 56, radius: 34, chainWindow: [12, 30],
        danceStages: [
          // 2 段目 (移行窓 8–29F)。下段はなく、下入力時は中立段になる。
          {
            neutral: { effect: "slash", name: "ダンシングブレイド 2 段目", desc: "中立", behavior: "dancingBlade", damage: 2.5, tip: 3, baseKb: 200, growthKb: 2.0, lift: 60, startup: fr(5), active: fr(3), recovery: fr(30), reach: 56, radius: 34 },
            up: { effect: "slash", name: "ダンシングブレイド 2 段目 (上)", desc: "上", behavior: "dancingBlade", damage: 2.5, tip: 3, baseKb: 200, growthKb: 2.0, lift: 60, startup: fr(4), active: fr(4), recovery: fr(30), reach: 56, radius: 34 },
            chainWindow: [8, 29],
          },
          // 3 段目 (移行窓 7–24F。中立 7F・上/下 8F は近似値（未確認）)。
          {
            neutral: {shieldBonus: 1, effect: "slash", name: "ダンシングブレイド 3 段目", desc: "中立", behavior: "dancingBlade", damage: 3, tip: 4, baseKb: 200, growthKb: 2.0, lift: 60, startup: fr(4), active: fr(3), recovery: fr(36), reach: 56, radius: 34 },
            up: {shieldBonus: 1, effect: "slash", name: "ダンシングブレイド 3 段目 (上)", desc: "上", behavior: "dancingBlade", damage: 3, tip: 4, baseKb: 200, growthKb: 2.0, lift: 60, startup: fr(5), active: fr(3), recovery: fr(35), reach: 56, radius: 34 },
            down: {shieldBonus: 1, effect: "slash", name: "ダンシングブレイド 3 段目 (下)", desc: "下", behavior: "dancingBlade", damage: 3, tip: 4, baseKb: 200, growthKb: 2.0, lift: 60, startup: fr(5), active: fr(3), recovery: fr(35), reach: 56, radius: 34 },
            chainWindow: [7, 24],
          },
          // 4 段目 (最終段)。中立 4/6%・発生 7F・総 55F、上 5/7%・発生 6F・総 44F、
          // 下は多段 2%×4 + 最終 4/5%・発生 7F・総 74F。
          {
            neutral: {shieldBonus: 5, effect: "slash", name: "ダンシングブレイド 4 段目", desc: "中立", behavior: "dancingBlade", damage: 4, tip: 6, baseKb: 495, growthKb: 2.34, lift: 80, startup: fr(7), active: fr(3), recovery: fr(45), reach: 56, radius: 34 }, // 根元 BKB 74／KBG 103 → 比率法 495／2.34 (旧 220／2.2 はレガシー)。
            up: {shieldBonus: 1, effect: "slash", name: "ダンシングブレイド 4 段目 (上)", desc: "上", behavior: "dancingBlade", damage: 5, tip: 7, baseKb: 220, growthKb: 2.2, lift: 80, startup: fr(6), active: fr(5), recovery: fr(33), reach: 56, radius: 34 },
            down: {shieldBonus: 1, effect: "slash", name: "ダンシングブレイド 4 段目 (下)", desc: "下", behavior: "dancingBlade", damage: 2, baseKb: 200, growthKb: 2.0, lift: 60, startup: fr(7), active: fr(15), recovery: fr(52), reach: 56, radius: 34, hits: [{ damage: 2, startupF: 7, activeF: 2, carry: true }, { damage: 2, startupF: 10, activeF: 2, carry: true }, { damage: 2, startupF: 13, activeF: 2, carry: true }, { damage: 2, startupF: 16, activeF: 2, carry: true }, { damage: 4, startupF: 19, activeF: 3, tip: 5 }] }, // 下 4 段目は多段 2%×4 + 最終 4/5%。ループ段は carry で相手を攻撃者中心へ吸着させ、最終段まで届かせる (本家は多段で相手をその場に留める)。
            chainWindow: [0, 0],
          },
        ],
      },
      // 上必殺: ドルフィンスラッシュ。発生 5F / 判定 7F / 総 39F。11% → 7% に減衰。
      // 無敵は engine 側 (地上 4–5F / 空中 1–5F)。総 39F は FightCore・GIF (UFD は総F無し)。
      up: { effect: "slash", name: "ドルフィンスラッシュ", desc: "剣を振り上げて上昇する", behavior: "dolphinSlash", damage: 11, baseKb: 300, growthKb: 3.2, lift: 200, angleDeg: 361, rootAngleDeg: 76, tipFrom: 68, startup: fr(5), active: fr(7), recovery: fr(27), landingLagF: 24, reach: 34, radius: 44, damageFalloff: [{ damage: 7, fromF: 6 }] }, // 先端 361° (桜井角度)・根元 76°。境界は中心間 68px (196Z3 §51。旧 50px は押し出し後の最小隣接 57.5px を下回り根元が到達不能だった)
      // 下必殺: カウンター。構え 6–27F、総 64F。反撃は max(8%, 1.2×相手の技)。
      // 飛び道具には反応しない (engine 側)。反撃の BKB 90 / KBG 60 は
      // engine 換算した近似値（未確認）を使う。
      down: { effect: "slash", name: "カウンター", desc: "相手の攻撃を受けて反撃する", behavior: "counter", damage: 8, baseKb: 539, growthKb: 2.27, angleDeg: 361, lift: 180, startup: fr(6), active: fr(22), recovery: fr(36), reach: 40, radius: 48 }, // 反撃 BKB 90／KBG 60 → 比率法 539／2.27 (旧 380／4.0 はレガシー)。C-2906-NEW244: 反撃は桜井角度 361° (NEW217 の残件。counterPending に angleDeg を渡す経路がエンジン側になかったため今まで既定 33.7° だった)。
    },
  },
  sephiroth: {
    id: "sephiroth", name: "セフィロス", nameEn: "Sephiroth",
    desc: "正宗の長大なリーチと片翼の天使。溜めれば溜めるほど凶悪になるフレアが武器。",
    // 本家数値 (SmashWiki / UFD): 体重 79、歩行 0.9、走行 1.86、初速 1.92、
    // 空中速度 0.95、空中加速 (合計) 0.08、重力 0.108、落下 1.84、急降下 2.944、
    // フルジャンプ 30.5u、2段ジャンプ 34u、短ジャンプ 10u、トラクション 0.11。
    // 換算: 歩行/走行/初速 ×0.853、空中速度 /1.208、落下 /1.5、重力 /0.087、
    // トラクション ×35667、空中加速 ×18800。
    // ジャンプ速度は JUMP_HEIGHTS_2026-11-15 §3 の 1826 式
    // (S-M1 で重力 2600→1826 に変更。旧 2600 式は +42% 過大になる):
    // jumpVel = √(2×1826×重力倍率×(高さu×5.83))。
    // フル 30.5u → -897、2段 34u → -947 (C-2106-NEW1。旧 -1071/-1131
    // は陳腐化した 2600 式の値で、ジャンプが本家より約 42% 高かった)。
    // 較正 (2026-11-25 プローブ): 式値のままでは実測フル 30.91u・2段 34.43u
    // と約 +1.3% 高かったため、√(真値/実測) で -891/-941 に補正。現エンジン
    // は連続式より約 +1.3% 高く出る (離散積分。2026-11-15 文書の「2-3% 低い」
    // は 2600 時代の話で、現行では逆)。親指示の +1〜2% 上乗せは適用しない
    // こと (さらに高くなるため)。サムス -819・マリオ -874 は同量だけ式値より
    // 低く、実測でほぼ真値 (較正済みの前例)。
    // ※ 旧コメントの「マルス/サムスの jumpVel は誤った manifest-119 値」は
    // 陳腐化: 現行のマルス -780・サムス -819 は S-M1 後に 1826 用に再導出
    // されており、式の高さは -1.3%/-1.0% でほぼ正しい (2106 決着)。
    // ※ 実測較正済み (2026-11-25 プローブ。上記の -891/-941)。
    weight: 79, walkSpeed: 0.77, runSpeed: 1.59, dashSpeed: 1.64, traction: 3614,
    airSpeed: 0.79, airAccel: 1383,
    // TODO (未確認): ダッシュ持続F。UFD stats に記載なし。仮置き 12F。
    dashFrames: 12,
    // jumpVel は較正済み式値 (def÷0.9219 ≒ -891) に ×0.9219 を掛けて調整済み (C-2906-NEW320。GRAVITY=1683 への 5.375 基準統一に伴う再調整)。doubleJumpVel は S-2911-NEW205: 離散積分込みで本家二段ジャンプ高さ表 (R-NEW387) に一致するよう再較正。
    fallSpeed: 1.23, jumpVel: -821, doubleJumpVel: -882,
    // 短ジャンプ倍率 = √(短 10u / フル 30.5u) = 0.57 (JUMP_HEIGHTS §2)。
    shortJumpMult: 0.57, gravity: 1.24, jumps: 1, jumpSquatF: 3,
    // 壁ジャンプ不可・壁張り付き不可 (ただし空前の壁張り付きは別仕様)。
    // しゃがみ歩行不可・テザー不可。
    canWallJump: false,
    // 回避 (UFD): その場 20F (陳腐化時 25F)・無敵 3-17F、前転 29F・無敵 4-15F、
    // 後転 34F・無敵 5-16F、空中回避 (無方向) 44F・無敵 3-30F。
    dodges: { spot: [20, 3, 17], rollFwd: [29, 4, 15], rollBack: [34, 5, 16], air: [44, 3, 30]},
    // 方向別空中回避の総F (UFD)。無敵は全方向 3-21F。
    airDodgeDirTotals: { down: 61, diagDown: 69, side: 74, diagUp: 86, up: 97},
    // 回避の陳腐化 (本家 §5 の慣例: 総F +5F)。その場は UFD の 20/25 表記の後者。
    dodgeStale: { spot: 25, rollFwd: 34, rollBack: 39, air: 49},
    // w: シールド半径 13.9u × 5.57 = 77 (CHAR_SIZES_GRABS §2)。
    // h: TODO (未確認): 身長 (Tuen 単位) は DLC のため実測値なし。仮置き 102。
    // (マリオ h78 / 3.85u 基準で 5.0u 相当。統合時に実測で置き換えること)。
    w: 77, h: 102,
    // シールド半径 13.9u。(13.9-0.45)×5.6 = 75.3 (196Z3 1-1)。
    shieldR: 75.3,
    // 重着地 4F (UFD: hard landing 4F。soft landing 2F)。
    heavyLandingF: 4,
    // つかみリーチ (SmashWiki「Sephiroth (SSBU)/Grab」の最遠端 = grabbox Z max + 半径):
    // 立ち 12.0u・ダッシュ 15.0u・ピボット 18.3u。×5.83 (2026-11-22 の
    // 0.625 倍リスケール後の換算。旧 ×9.33 は陳腐化) → 70 / 87 / 107px。
    // (C-2106-NEW3。旧 70/70/70 は立ち以外が本家値の約 6 割だった)。
    grabReach: { stand: 70, dash: 87, pivot: 107 },
    // 床起き上がり攻撃 (Dragdown / SmashWiki Floor attack):
    // 仰向け 7% F19-20・総 45F、うつ伏せ 7% F24-25・総 45F。
    // 角度 48°・BKB 80/KBG 48 → 474/1.63 (R.O.B. 式。現行式は 489。エンジン側で使用。GetupAttackDef には KB 欄なし。C-2906-NEW280)。
    // 無敵 1-25F (床ページ)。シールド削り +8。超越属性。
    getupAttack: { back: { damage: 7, startF: 19, endF: 20, totalF: 45}, front: { damage: 7, startF: 24, endF: 25, totalF: 45}},
    // 床起き上がり攻撃のふっとび (SmashWiki Floor attack): 角度 48°・BKB 80/KBG 48 → 現行式 489/1.63・R.O.B. 式 474/1.63。
    // def は R.O.B. 式値 474 を採用。エンジンコメントの 489 は現行式値。式の裁定待ちのため def は変更しない (C-2906-NEW280)。
    getupAttackKb: { baseKb: 474, growthKb: 1.63, angleDeg: 48 },
    // 床起き上がりロールの無敵終了F (DrakRoar Getup_option_data):
    // 仰向け 前転 21F・後転 22F、うつ伏せ 前転 19F・後転 24F。全体 35F (エンジン側で固定)。
    getupRollIntang: { back: { fwd: 21, back: 22}, front: { fwd: 19, back: 24}},
    // 転倒攻撃 (SEPHIROTH_LEDGE_AND_TRIP): 5%・総 49F。仰向け F19-20。
    // うつ伏せは F31-32 (エンジンは単一窓のため未再現。TODO)。
    tripAttack: { damage: 5, startF: 19, endF: 20, totalF: 49 },
    // 弱の連段 (UFD / KH / Dragdown):
    // 弱1 2.5% F5-7・総 28F (F10 から弱2へ)。361° (遠い 1 段は 180°)。
    // BKB 25/KBG 10 → 143/0.17。ヒットストゥン +2F (Dragdown)。
    // 弱2 2.0% F5-7・総 33F (F10 から弱3へ)。361°。
    // BKB 35/KBG 20 → 206/0.30。ヒットストゥン +3F。
    // 弱3 4.0% F7-9・総 35F。361°。BKB 70/KBG 80 → 451/1.81。
    // ※ 弱1・弱2 の遠い判定 (BKB 25/KBG 15・BKB 25/KBG 15) は段別で未表現。
    jabChain: { stages: [
        { damage: 2.5, startupF: 5, activeF: 3, recoveryF: 20, chainFromF: 10, baseKb: 143, growthKb: 0.17, angleDeg: 361, hitstunMod: 2},
        { damage: 2.0, startupF: 5, activeF: 3, recoveryF: 25, chainFromF: 10, baseKb: 206, growthKb: 0.30, angleDeg: 361, hitstunMod: 3},
        { damage: 4.0, startupF: 7, activeF: 3, recoveryF: 25, baseKb: 451, growthKb: 1.81, angleDeg: 361},
      ]},
    colors: { main: "#1f1f28", dark: "#101014", light: "#d8d8e0", accent: "#7b1e3b", skin: "#f2d5b8"},
    // カラー8色 (Dragdown の画像名に準拠。公式色名は未確認のため色の特徴で命名)。
    // filter は既存キャラと同様の hue-rotate 近似。シャツレス 2 色は肌色ベース。
    palettes: [
      { name: "通常", filter: "", main: "#1f1f28"},
      { name: "紫", filter: "hue-rotate(49deg)", main: "#7c3aed"},
      { name: "緑", filter: "hue-rotate(278deg)", main: "#2f9e44"},
      { name: "赤", filter: "hue-rotate(148deg)", main: "#e52521"},
      { name: "白", filter: "grayscale(1) brightness(1.6)", main: "#f0f0f0"},
      { name: "青", filter: "hue-rotate(191deg)", main: "#2563eb"},
      { name: "シャツレス", filter: "grayscale(0.4) brightness(1.3)", main: "#e8c39a"},
      { name: "シャツレス赤", filter: "hue-rotate(148deg) brightness(1.2)", main: "#c25a4a"},
    ],
    moves: {
      // 弱 (単発定義は jabChain のフォールバック。総 19F は第1段と同じ)。
      jab: { effect: "slash", damage: 2.5, startup: fr(5), active: fr(3), recovery: fr(20), baseKb: 143, growthKb: 0.17, angleDeg: 361, reach: 46, radius: 30},
      // 横強: 柄 7.5% / 刀身 12% / 先端 9%、F14-16・総 37F・361°。
      // 柄 BKB 41/KBG 102 → 317/3.66、刀身 BKB 41/KBG 98 → 313/5.19、
      // 先端 BKB 41/KBG 102 → 317/4.24。
      // ※ 斬撃の甘い部分は刀身 (中間) のため tip = 刀身 12%。3ゾーン (C-2106-NEW11):
      // 根元 7.5% (rootDamage) / 刀身 12% (tip) / 先端 9% (damage)。
      // tipTo の実測値は未確認。
      // ※ 上下に角度可 (エンジン未対応。角度別ダメージは未確認のため未設定)。
      ftilt: { effect: "slash", damage: 9, tip: 12, tipBaseKb: 313, tipGrowthKb: 5.19, tipFrom: 50, tipTo: 76, rootDamage: 7.5, rootBaseKb: 317, rootGrowthKb: 3.66, startup: fr(14), active: fr(3), recovery: fr(20), baseKb: 317, growthKb: 4.24, angleDeg: 361, lift: 120, reach: 58, radius: 32},
      // 上強: すくい 1% F10 + クリーン F13-15 + 後半 F16-25。総 45F (C-2106-NEW2)。
      // すくい: 368° (オートリンク)・BKB 0/KBG 100 → 96/1.13。地上の相手のみ。
      // 超越属性。エンジンに 368° が無いため 90° で近似。
      // クリーン: 柄 11% / 刀身 12.5% / 先端 14%。角度 91° (先端 90°)。
      // 柄 BKB 69/KBG 75 → 441/3.69、刀身 → 441/4.11、先端 BKB 74/KBG 80 → 473/4.84。
      // 後半: 柄 7% / 刀身 8.5% / 先端 10%。角度 96°。
      // 柄 BKB 60/KBG 73 → 391/2.48、刀身 → 391/2.90、先端 → 391/3.31。
      // ※ 突き技のため先端が甘い部分 (tip = 先端 14%)。刀身 12.5% は未再現。
      // ※ 総Fは SmashWiki「Interruptible 45」+ KH FAF 45 を採用 (UFD の 37 は誤り。C-2106-NEW2)。
      // ※ 上半身の無敵 F13-15 は stateHeightFactor 0.45 で近似 (C-2106-NEW12)。
      utilt: { effect: "slash", damage: 11, tip: 14, tipBaseKb: 473, tipGrowthKb: 4.84, tipFrom: 55, startup: fr(10), active: fr(16), recovery: fr(19), baseKb: 441, growthKb: 3.69, angleDeg: 91, lift: 200, reach: 42, radius: 38, hits: [
          { damage: 1, startupF: 10, activeF: 1, baseKb: 96, growthKb: 1.13, angleDeg: 90},
          { damage: 11, startupF: 13, activeF: 3, tip: 14, baseKb: 441, growthKb: 3.69, angleDeg: 91},
          { damage: 7, startupF: 16, activeF: 10, tip: 10, baseKb: 391, growthKb: 2.48, angleDeg: 96},
        ]},
      // 下強: 前半 8% F9-15 (85°・BKB 84/KBG 60 → 507/2.27) +
      // 後半 6% F16-22 (75°・BKB 79/KBG 60 → 480/1.81)。総 42F。
      // ※ 前方へスライドし、被弾判定が低くなる (エンジンで実装、C-2106-NEW16。
      // 発生中 F9-22 に前方 300px/s でスライド。速度は較正値。被弾判定は
      // stateHeightFactor 0.7 で既に対応済み)。
      dtilt: { effect: "slash", damage: 8, startup: fr(9), active: fr(14), recovery: fr(19), baseKb: 507, growthKb: 2.27, angleDeg: 85, lift: 80, reach: 60, radius: 30, hits: [
          { damage: 8, startupF: 9, activeF: 7, baseKb: 507, growthKb: 2.27, angleDeg: 85},
          { damage: 6, startupF: 16, activeF: 7, baseKb: 480, growthKb: 1.81, angleDeg: 75},
        ]},
      // ダッシュ攻撃: クリーン 13% F14-15 (53°・BKB 67/KBG 82 → 437/4.65) +
      // 後半 7% F16-19 (361°・BKB 66/KBG 82 → 432/2.79)。総 46F。
      dash: { effect: "slash", damage: 13, startup: fr(14), active: fr(6), recovery: fr(26), baseKb: 437, growthKb: 4.65, angleDeg: 53, lift: 150, reach: 58, radius: 32, hits: [
          { damage: 13, startupF: 14, activeF: 2, baseKb: 437, growthKb: 4.65, angleDeg: 53},
          { damage: 7, startupF: 16, activeF: 4, baseKb: 432, growthKb: 2.79, angleDeg: 361},
        ]},
      // 横スマッシュ: 柄 13.5% / 刀身 20% / 先端 15%、F24-25・総 67F・361°。
      // 柄 BKB 54/KBG 81 → 367/4.75、刀身 BKB 57/KBG 78 → 380/6.49、
      // 先端 BKB 57/KBG 85 → 386/5.46。
      // ※ 斬撃の甘い部分は刀身のため tip = 刀身 20%。3ゾーン (C-2106-NEW11):
      // 根元 13.5% (rootDamage) / 刀身 20% (tip) / 先端 15% (damage)。
      // ※ tipFrom 50/tipTo 76 を追加 (C-2906-NEW263。横強と同じ値で較正。実測値は未確認)。angleDeg 361 を追加 (C-2906-NEW262)。
      // ※ 溜め保持 F8 (UFD。Winged Form ページは 9 と記載があり不一致。UFD を採用)。
      // ※ 片翼時 F10-23 に 20% 鎧 (armorFor で実装済み。C-2906-NEW279)。
      fsmash: { effect: "slash", damage: 15, tip: 20, tipBaseKb: 380, tipGrowthKb: 6.49, tipFrom: 50, tipTo: 76, rootDamage: 13.5, rootBaseKb: 367, rootGrowthKb: 4.75, startup: fr(24), active: fr(2), recovery: fr(41), baseKb: 386, growthKb: 5.46, angleDeg: 361, lift: 200, reach: 115, radius: 44},
      // 上スマッシュ: 早い段 F23・クリーン F24-26・遅い段 F25-28。総 63F。
      // 早い段: 柄 10.5% / 刀身 15.5% / 先端 11.5%、92°、BKB 62/KBG 79
      // → 柄 407/3.73、刀身 407/5.23、先端 407/4.03。
      // クリーン: 柄 12% / 刀身 17% / 先端 13%、97°。
      // 柄 BKB 62/KBG 79 → 407/4.18、刀身 BKB 67/KBG 79 → 434/5.67、
      // 先端 BKB 67/KBG 79 → 434/4.48。
      // 遅い段: 柄 12% / 刀身 17% / 先端 13%、83°、KB はクリーンと同じ。
      // ※ 単発モデルのためクリーン値で近似。早い段・遅い段の角度差 (92°/83°) は未再現。
      // ※ 斬撃の甘い部分は刀身のため tip = 刀身 17%。
      // ※ 遠 13% を damage で再現 (C-2906-NEW277)。近 12% は rootDamage (rootBaseKb 407/rootGrowthKb 4.18)、遠 13% は baseKb 434/growthKb 4.48。後ろ判定は backDamage 12 のため従来通り 12%/17%。
      // ※ 後ろにも当たる (UFD: シールドストゥン後ろ -23/-25/-24。C-2106-NEW5。
      // backFrames は zoneFrame [22,27] = 実F23-28、後ろ 12% / 先端 17% / 97°)。
      // ※ 溜め保持 F12 (UFD。Winged Form ページは 13 と記載があり不一致。UFD を採用)。
      // ※ 片翼時 F14-22 に 20% 鎧 (armorFor で実装済み。C-2906-NEW279)。
      usmash: { effect: "slash", damage: 13, tip: 17, tipBaseKb: 434, tipGrowthKb: 5.67, tipFrom: 40, tipTo: 60, rootDamage: 12, rootBaseKb: 407, rootGrowthKb: 4.18, startup: fr(23), active: fr(6), recovery: fr(34), baseKb: 434, growthKb: 4.48, angleDeg: 97, lift: 280, reach: 44, radius: 40, backFrames: [22, 27], backDamage: 12, backTip: 17, backBaseKb: 434, backGrowthKb: 5.67, backAngleDeg: 97},
      // 下スマッシュ (地面ヒット時): 剣 柄 10.5% / 刀身 11.5% / 先端 13% +
      // 爆発 甘い 16.5% / 酸っぱい 13.5%。F21-23・総 53F。
      // 剣: 48°、BKB 80/KBG 68 → 柄 493/3.21、刀身 493/3.47、先端 493/3.86。
      // 爆発: 63°、BKB 85/KBG 68 → 甘い 520/4.75、酸っぱい 520/3.98。
      // シールド削り: 爆発の甘い +15・酸っぱい +10 (shieldBonus は甘い側の 15 を採用)。
      // ※ 地面爆発はエンジンで実装済み (C-2106-NEW7。爆発円 半径 50・甘い 16.5% /
      // 酸っぱい 13.5%・シールド +15/+10。def の shieldBonus は爆発側へ移したため剣は 0)。
      // ※ 非地面版 (F21-22): 柄 10.5% / 刀身 11.5% / 先端 13%、48°、
      // BKB 75/KBG 63 → 柄 462/2.98、刀身 462/3.21、先端 462/3.57。爆発なし。
      // 地上/空中の分岐もエンジン TODO。
      // ※ 突き技のため先端が甘い部分 (tip = 先端 13%)。3ゾーン (C-2106-NEW11):
      // 根元 10.5% (rootDamage) / 刀身 11.5% (tip) / 先端 13% (damage)。tipTo 76 は較正値 (未確認)。
      // ※ 溜め保持 F8。片翼時 F10-20 に 20% 鎧 (armorFor で実装済み。C-2906-NEW279)。
      dsmash: { effect: "slash", damage: 13, tip: 11.5, tipBaseKb: 493, tipGrowthKb: 3.47, tipFrom: 55, tipTo: 76, rootDamage: 10.5, rootBaseKb: 493, rootGrowthKb: 3.21, startup: fr(21), active: fr(3), recovery: fr(29), baseKb: 493, growthKb: 3.86, angleDeg: 48, lift: 180, reach: 56, radius: 36},
      // 空N: 8.5% F9-10・総 33F・着地隙 9F・AC 1F・30F〜・60°。
      // BKB 64/KBG 72 → 411/2.86。
      // ※ 短ジャンプ時はダメージ 0.85 倍 (7.225%)。エンジンの shortHopAir で実装
      // (C-2106-NEW13。遅押し・バッファ両対応。フルホップは 1.0 倍)。
      nair: { effect: "slash", damage: 8.5, startup: fr(9), active: fr(2), recovery: fr(22), landingLagF: 9, autocancel: [[1, 1], [30, Infinity]], baseKb: 411, growthKb: 2.86, angleDeg: 60, lift: 120, reach: 40, radius: 36},
      // 空前: クリーン F13-14・後半 F15-18。総 41F・着地隙 14F・AC 1-2F・39F〜・361°。
      // クリーン: 柄 8.5% / 刀身 10% / 先端 11%。BKB 39/KBG 86
      // → 柄 291/3.41、刀身 291/3.90、先端 291/4.23 (C-2906-NEW276: 柄 8%→8.5%、growthKb 3.25→3.41)。
      // 後半: 柄 5.5% / 刀身 7% / 先端 8%。BKB 39/KBG 86
      // → 柄 291/2.44、刀身 291/2.93、先端 291/3.25。
      // ※ 先端が最強 (11%) のため tip = 先端 11%。tipFalloff で後半の先端 8% を再現
      // (C-2106-NEW10。旧 tipFrames [12,14] は実F15 の先端が 11% になる誤り)。
      // ※ 3ゾーン化 (C-2906-NEW275): 柄 8.5% を rootDamage、刀身 10% を damage、先端 11% を tip で再現。
      // rootFrom 100 は較正値 (要プローブ較正)。damageFalloff は中間ゾーン (刀身) の後半値 7% に変更
      // (旧 5.5% は damage=柄 時代の値。後半の刀身 7% はこれで再現)。
      // ※ 副作用: 後半の柄は root 分岐が damageFalloff を受けないため 8.5% のままになる (本家 5.5%)。
      // resolveZoneHit の root 分岐への damageFalloff 適用はエンジン側の対応が必要 (F班へ申し送り)。
      // ※ 壁張り付きはエンジンで実装済み (C-2106-NEW8)。張り付き総 17F・
      // F18 から行動可・F120 で自動行動・落下アニメ 19F・張り付きからの
      // ジャンプは総 22F (F26 から崖つかみ可)・着地までに最大 3 回。
      // 失敗アニメ総 22F (F21 から崖つかみ可)。壁ヒット版は F12 発生・総 29F。
      fair: { effect: "slash", damage: 10, tip: 11, tipBaseKb: 291, tipGrowthKb: 4.23, tipFrom: 150, tipFrames: [12, 17], rootDamage: 8.5, rootBaseKb: 291, rootGrowthKb: 3.41, rootFrom: 100, damageFalloff: [{ damage: 7, fromF: 14}], tipFalloff: [{ damage: 8, fromF: 14, baseKb: 291, growthKb: 3.25 }], startup: fr(13), active: fr(6), recovery: fr(22), landingLagF: 14, autocancel: [[1, 2], [39, Infinity]], baseKb: 291, growthKb: 3.90, angleDeg: 361, lift: 120, reach: 130, radius: 45},
      // 空後: 柄 9.5% / 刀身 14.5% / 先端 11.5%、F15-16・総 46F・着地隙 16F・
      // AC 1-4F・46F〜・42°。
      // 柄 BKB 35/KBG 106 → 289/4.61、刀身 BKB 47/KBG 91 → 339/5.68、
      // 先端 BKB 39/KBG 104 → 309/5.31。
      // ※ 斬撃の甘い部分は刀身のため tip = 刀身 14.5%。3ゾーン (C-2106-NEW11):
      // 根元 9.5% (rootDamage) / 刀身 14.5% (tip) / 先端 11.5% (damage)。
      bair: { effect: "slash", damage: 11.5, tip: 14.5, tipBaseKb: 339, tipGrowthKb: 5.68, tipFrom: 50, tipTo: 76, rootDamage: 9.5, rootBaseKb: 289, rootGrowthKb: 4.61, startup: fr(15), active: fr(2), recovery: fr(29), landingLagF: 16, autocancel: [[1, 4], [46, Infinity]], baseKb: 309, growthKb: 5.31, angleDeg: 42, lift: 120, reach: 60, radius: 32},
      // 空上: 柄 7% / 刀身 11% / 先端 8.5%、F16-21・総 53F・着地隙 21F・AC 1-4F・52F〜。
      // BKB 55/KBG 96 → 柄 386/3.27、刀身 386/4.72、先端 386/3.81。
      // 角度: 早い段 106°・遅い段 74° (単発モデルのため 106° で近似)。
      // ※ 斬撃の甘い部分は刀身のため tip = 刀身 11%。3ゾーン (C-2106-NEW11):
      // 根元 7% (rootDamage) / 刀身 11% (tip) / 先端 8.5% (damage)。
      uair: { effect: "slash", damage: 8.5, tip: 11, tipBaseKb: 386, tipGrowthKb: 4.72, tipFrom: 40, tipTo: 60, rootDamage: 7, rootBaseKb: 386, rootGrowthKb: 3.27, startup: fr(16), active: fr(6), recovery: fr(31), landingLagF: 21, autocancel: [[1, 4], [52, Infinity]], baseKb: 386, growthKb: 3.81, angleDeg: 106, lift: 240, reach: 40, radius: 40},
      // 空下 (ヘルズゲート): クリーン F19-23・後半 F24-39。総 61F・着地隙 26F・AC 1-4F・55F〜 (C-2906-NEW295)。
      // クリーン: 刀身 15% メテオ 270° (空中の相手。BKB 20/KBG 90 → 194/5.78)、
      // 柄 15% 58° (地上の相手。BKB 75/KBG 65 → 現行式 424.1/4.17・R.O.B. 式 463.5/4.18)。
      // def は baseKb 463 (R.O.B. 式相当) / growthKb 4.17 (現行式) の併用 (C-2906-NEW291)。
      // 地上/空中の分岐はエンジン側 (F班)。後半は damageFalloff で 10% を維持 (fromF 23 = 実F24)。
      // 後半の角度 48°・KB 380/3.31 は未再現のまま。
      // 後半: 10%・48°・BKB 58/KBG 73 → 380/3.31 (ダメージ 10% は damageFalloff で再現。KB・角度は未再現)。
      // 着地ヒット: 衝撃波 5% F1-2 (361°・BKB 70/KBG 70 → 442/1.85) +
      // 剣 7% F1 (53°・BKB 58/KBG 73 → 380/2.48。landingHit.second で実装、
      // C-2106-NEW14) + 後半 5% F2 (未再現)。
      // ※ 落下中は急降下 (stall-then-fall)。刀身は地面・台を貫通する。
      // ※ meteorFrames は zoneFrame [18,22] (実F 19-23)。tipFrames も同窓に限定し、
      // 後半の先端は 10% に落ちるようにしている。(C-NEW-26。旧 [18, 23] は実F24 もクリーン 15% になっていた)
      dair: { effect: "slash", damage: 15, tip: 15, tipBaseKb: 194, tipGrowthKb: 5.78, tipFrames: [18, 22], spike: true, meteorFrames: [18, 22], meteorDamage: 15, meteorBaseKb: 194, meteorGrowthKb: 5.78, startup: fr(19), active: fr(21), recovery: fr(21), landingLagF: 26, autocancel: [[1, 4], [55, Infinity]], baseKb: 463, growthKb: 4.17, angleDeg: 58, lift: 60, reach: 42, radius: 40, damageFalloff: [{ damage: 10, fromF: 23 }], landingHit: { damage: 5, baseKb: 442, growthKb: 1.85, angleDeg: 361, second: { damage: 7, baseKb: 380, growthKb: 2.48, angleDeg: 53 } }},
    },
    specials: {
      // 通常必殺: フレア (behavior "flare")。
      // 溜め式 3 段階。溜めは蓄積しない (離すと最初から)。溜め F20-102 で
      // ジャンプ/シールドによるキャンセル可 (シールドは 7F かかる)。
      // 地上キャンセル + 方向入力でその場回避/横回避になる。
      // 発生 41F・総 65F。離した後の発生 22F。
      // 火の玉 3% (82°・BKB 55/KBG 15 → 308/0.28、ヒットラグ ×0.5、SDI ×0、
      // 判定は F28/35/40 で 3.0→4.5 に拡大)。接触から 3F 後に爆発 10.5%
      // (62°・BKB 77/KBG 64 → 473/3.02)。火の玉の移動中は反射・吸収可。
      // 爆発は反射をすり抜ける。
      // 発生 52F・総 73F。離した後の発生 21F。
      // 火の玉 3.5% F21-48。爆発は 3 段: 3.7% F10-12 (366°・FKB 50/KBG 100)、
      // 3.7% F13-18 (FKB 60)、〆 9% F19-20 (58°・BKB 84/KBG 96 → 541/3.99)。
      // 発生 130F・総 181F。
      // 火の玉 6% F130-176。爆発は 3 段: 3.7/2.7/2.0% F7-8 (115°・FKB 50/35/35)、
      // F9-24 (366°・FKB 75/65/65)、〆 11/8/4% F25-26
      // (54°/52°/52°・BKB 105/95/95・KBG 115/115/95 → 11% は 672/5.65)。
      // 吸収もすり抜ける。片翼時は崖際で 0% から撃墜しうる・シールド即割り。
      // ※ 弾速・飛距離は未確認。projSpeed 600 は仮置き。
      // フレアが最も遅く最も遠くまで飛び、メガフレアが速く短く、
      // ギガフレアが最も短い。実測で置き換えること。
      neutral: { effect: "magic", name: "フレア", desc: "ためるほど巨大になる爆発の火の玉。3 段階の溜めがある", behavior: "flare", damage: 3, baseKb: 308, growthKb: 0.28, angleDeg: 82, lift: 60, startup: fr(41), active: fr(2), recovery: fr(22), reach: 34, radius: 22, projectile: "flare", projSpeed: 600, projGravity: 0},
      // 横必殺: シャドウフレア (behavior "shadowFlare")。
      // 溜め式。離してから 8F 後にサージ (闇の波) が出現。
      // 無溜め: 発生 16F・総 38F。フルチャージ: 発生 42F・総 64F。
      // 離した後の発生 8-14F (溜めで変化)。
      // サージ: 1.5-4.5% (無溜め 1.6/2.1%・フル 4.5/5%)・361°・BKB 10/KBG 30
      // → 1.6% は 82/0.41。敵の飛び道具を貫通する。離すときに反対を押すと
      // B リバース可。
      // 溜め 17F〜 でスフィア 2 個、26-34F で 3 個。相手 1 人につき最大 5 個まで周回。
      // 周回ヒット: 7%・50°・BKB 65/KBG 75 → 420/2.55。
      // 爆発: 6.5%・53°・BKB 50/KBG 75 → 339/2.41。
      // スフィアは 4 秒以上で爆発 (再ヒットで最大 7.5 秒まで延長)。約 2 周回。
      // 各スフィアは 2 回まで衝突できる。
      // ※ サージの射程 (溜め段階別) は未確認。reach 60 は仮置き。
      side: { effect: "darkness", name: "シャドウフレア", desc: "闇の波でスフィアを付け、相手の周りを回らせて爆発させる", behavior: "shadowFlare", damage: 1.6, baseKb: 82, growthKb: 0.41, angleDeg: 361, lift: 60, startup: fr(16), active: fr(2), recovery: fr(20), reach: 60, radius: 24, projectile: "shadowFlare", projSpeed: 600, projGravity: 0},
      // 上必殺: ブレードダッシュ / オクタスラッシュ (behavior "bladeDash")。
      // タップ = ブレードダッシュ、18F 以上ホールド = オクタスラッシュ。
      // 方向転換は 19F まで。全方向にエイム可。地上版は端で止まる。
      // 空中版は下を押すと台をすり抜ける。真下に向けると着地隙に移行する。
      // 7% F25-28・総 56F (地上移動を想定)・着地隙 27F。
      // 107°・BKB 70/KBG 60 → 432/2.04。シールドストゥン倍率 0.5。
      // 崖つかみ可。
      // 発生 36F・総 104F (地上移動を想定)・着地隙 56F。
      // 多段 2.3%×7 (F36/38/40/42/44/46/48、FKB 90/KBG 60、60°/368°) +
      // 〆 7% F50 (361°・BKB 68/KBG 104 → 464/3.54) または 2.3% 変種。
      // 初段 F36 (361°/368°・BKB 0/KBG 100)。着地ヒット 2.3% F1
      // (60°・FKB 90/KBG 60)。攻撃終了まで崖つかみ不可。
      // ※ 移動距離は未確認。reach 60 は仮置き。
      // ※ 下の定義はブレードダッシュ (タップ版)。オクタスラッシュの多段・〆・
      // 着地ヒット・着地隙 56F は SEPHIROTH_OCTASLASH_HITS (fighterEngine.ts) に分離し、
      // エンジン側で 18F ホールド時に差し替えること (hits[] をここに置くと
      // ブレードダッシュでも誤って発火するため)。
      up: { effect: "slash", name: "ブレードダッシュ", desc: "正宗を構えて突進する。長押しでオクタスラッシュ", behavior: "bladeDash", damage: 7, baseKb: 432, growthKb: 2.04, angleDeg: 107, lift: 200, shieldstunMult: 0.5, shieldBonus: -3, startup: fr(25), active: fr(4), recovery: fr(27), landingLagF: 27, reach: 60, radius: 30, hitDir: "aim" }, // S-2911-NEW137: ブレードダッシュ -3 (Shield damage 表: Blade Dash / Octaslash -3 (Blade Dash)) // U-P0-3: hitDir "aim" (エイム方向へ判定。旧は前方 60px 固定で真上・後ろが当たらなかった)。
      // 下必殺: シンティラ (behavior "scintilla")。
      //   カウンター。ただしマルスのカウンターとは違い、セフィロス本体ではなく
      //   前方の「壁」に当たった攻撃にだけ反応する。飛び道具には反応しない。
      //   検知 F7-27。反撃の無敵 F1-11 (反撃発動時)。セフィロスはヒットラグを受けない。
      //   【空振り】総 86F。多段 1% F38-52 (366°・FKB 60/KBG 65、再ヒット間隔 5F) +
      //     〆 5% F53 (361°・BKB 66/KBG 75 → 425/1.98)。
      //     ※ 本家 366° はエンジン未対応のため 361° で近似。
      //   【成功】総 51F (最小) / 52F (最大)。反撃ダメージは被弾した技のダメージ DMG に依存
      //     (fighterEngine.ts のシンティラ式参照)。25% を超える攻撃は障壁を破壊する
      //     (無ダメージ。セフィロスがひるみ + 押し出し)。反撃は飛び道具扱い (反射・吸収可)。
      //   ※ 下の定義は空振り版。成功版の式はエンジン側で実装すること
      //     (counterMult では表現できないため、SEPHIROTH_SCINTILLA の式を参照)。
      //   ※ 壁のサイズ・射程は未確認。reach 40 / radius 48 はマルスのカウンターと同値の仮置き。
      down: { effect: "darkness", name: "シンティラ", desc: "前方の壁で攻撃を受け止め、闇で反撃するカウンター", behavior: "scintilla", damage: 1, baseKb: 425, growthKb: 1.98, fixedKb: 60, angleDeg: 361, lift: 120, startup: fr(7), active: fr(21), recovery: fr(58), reach: 40, radius: 48, hits: [
        { damage: 1, startupF: 38, activeF: 15, fixedKb: 60, angleDeg: 361 },
        { damage: 5, startupF: 53, activeF: 1, baseKb: 425, growthKb: 1.98, angleDeg: 361, shieldBonus: -2 }, // S-2911-NEW138: 空振り版の〆 -2 (Shield damage 表: Scintilla -2 (no counter, final hit)。多段 1% は表に記載なしのため 0)
      ] },
    },
  },
  // R.O.B. (ロボット。ファイター番号 45。2026-11-21 新ファイター追加)。
  // 数値出典: UFD ultimateframedata.com/rob (2026-11-21 直接取得で照合済み)、
  // KH kuroganehammer.com/Ultimate/R.O.B [3.1.0]、SmashWiki R.O.B. (SSBU)。
  // KB は比率法で換算 (被害者マリオ基準):
  //   baseKb = round(5.4×(BKB+0.18×KBG)/1.0102)
  //   growthKb = round2(5.4×(0.1+d/20)×(200/198)×1.4×KBG/100/1.0102)
  // 訂正 (ドラフトから。統合時に UFD 直接取得で確認):
  //   - 方向別空中回避の総Fは UFD 値 (下 68/斜め下 75/横 83/斜め上 100/上 111)。
  //     ドラフトの KH 値 (+1F) はエンジンの UFD 準拠ルール (マリオ下 71F) と
  //     合わないため採用しない。
  //   - ジャイロの KB はドラフトの未確認 220/2.0 ではなく UFD の BKB 5–8 /
  //     KBG 2–4 から比率法で換算 (無ため 38/0.11、フル 47/0.19。発射時に
  //     ため量で線形補間する。エンジン側で計算)。
  //   - ジャイロのフルチャージは 92F (ため開始 6F + 92F = 発射まで 98F。UFD)。
  //     ドラフトの 90F は 2F 短い。
  // 床起き上がり攻撃・起き上がりロールの無敵は未確認のため省略 (エンジン既定値を使用)。
  chrom: {
    id: "chrom", name: "クロム", nameEn: "Chrom",
    desc: "ロイのエコーファイター。剣先・根元の区別なく全長均一ダメージで攻める。ソアリングスラッシュで道連れも狙えるが、復帰は最弱クラス。",
    // 本家数値 (SmashWiki / UFD / Dragdown / Kurogane Hammer):
    // 体重 95、歩行 1.208、走行 2.145、初速 2.2、空中速度 1.302、落下速度 1.8、
    // 早落とし 2.88、重力 0.114、フルジャンプ 30.97u、2段ジャンプ 28.0u、
    // 小ジャンプ 13.0u、トラクション 0.107、空中加速 0.02+0.03、ジャンプスクワット 3F。
    // 換算: walk/run/dash = 本家値 × 0.8523、airSpeed = 1.302/1.208、
    // fallSpeed = 1.8/1.5、gravity = 0.114/0.087、traction = 0.107×21000、
    // jumpVel = √(2×1826×gravity×(u×5.83)) (JUMP_HEIGHTS_2026-11-15.md §3 の
    // 1826 式。旧 2600 式は +42% 過大。フル 30.97u → -929、2段 28.0u → -884。
    // 較正 (2026-11-25 プローブ): 式値のままでは実測フル 31.39u・2段 28.44u
    // と約 +1.4〜1.6% 高かったため、√(真値/実測) で -923/-877 に補正。
    // C-2106-NEW1。旧 -1109/-1055 は陳腐化した 2600 式の値)。
    weight: 95, walkSpeed: 1.03, runSpeed: 1.83, dashSpeed: 1.88, traction: 2072,
    // jumpVel は較正済み式値 (def÷0.9219 ≒ -923) に ×0.9219 を掛けて調整済み (C-2906-NEW320。GRAVITY=1683 への 5.375 基準統一に伴う再調整)。doubleJumpVel は S-2911-NEW205: 離散積分込みで本家二段ジャンプ高さ表 (R-NEW387) に一致するよう再較正。
    airSpeed: 1.08, airAccel: 1548, fallSpeed: 1.2, jumpVel: -851, doubleJumpVel: -824,
    shortJumpMult: 0.65, gravity: 1.31, jumps: 1,
    canWallJump: false,
    // 回避 (UFD): その場 20/25F・無敵 3-17F、前転 29F・無敵 4-15F、
    // 後転 34F・無敵 5-16F、空中回避 (無方向) 44F・無敵 3-29F。
    // 方向別空中回避の総F (UFD): 下 62 / 斜め下 68 / 横 74 / 斜め上 87 / 上 97。
    dodges: { spot: [20, 3, 17], rollFwd: [29, 4, 15], rollBack: [34, 5, 16], air: [44, 3, 29] },
    airDodgeDirTotals: { down: 62, diagDown: 68, side: 74, diagUp: 87, up: 97 },
    dodgeStale: { spot: 25, rollFwd: 34, rollBack: 39, air: 49 },
    // TODO(未確認): w/h はマルス流用。クロムの身長 (u) の出典が見つかっていない
    // (Tuen 氏計測はスマブラ4までのためクロムなし)。
    w: 63, h: 95,
    // 盾半径 11.9u (Dragdown 生パラメータ。ロイと同一)。(11.9-0.45)×5.6 = 64.1。
    shieldR: 61.5, // 盾 11.424u (Alex補正値)。(11.424-0.45)×5.6 (2026-11-22 P2-16。旧は Dragdown 生値 11.9u)。
    // つかみリーチ: 立ちつかみ最遠端 10.7u / ダッシュ 12.1u / ピボット 16.1u
    // (SmashWiki「Chrom (SSBU)/Grab」のグラブボックス: オフセット最大 + 半径。
    // マリオ 112px = 12.0u 基準で 9.333px/u に換算。CHAR_SIZES_GRABS §3-3 の方法)。
    grabReach: { stand: 62, dash: 71, pivot: 94 }, // 立ち 10.7u / ダッシュ 12.1u / ピボット 16.1u (SmashWiki「Chrom (SSBU)/Grab」最遠端 ×5.83px/u。旧立ち 83px は換算ミスでダッシュより長くなっていた。NEW11)
    // 床起き上がり攻撃 (Dragdown): 仰向け 7% F16-24・総 46F、うつ伏せ 7% F16-22・総 46F。
    getupAttack: { back: { damage: 7, startF: 16, endF: 24, totalF: 46 }, front: { damage: 7, startF: 16, endF: 22, totalF: 46 } },
    getupAttackKb: { baseKb: 489, growthKb: 1.63, angleDeg: 48 }, // C-2906-NEW298：床起き上がり攻撃の KB。UFD は画像のみで3キャラ分の個別値は未確認のため、他キャラ共通の採用値（BKB80/KBG48）を使用
    // 転倒攻撃 (Dragdown): 5%・F20-31・総 50F・361°・BKB 60/KBG 50・無敵 F1-7。
    tripAttack: { damage: 5, startF: 20, endF: 31, totalF: 50 },
    colors: { main: "#3b6ea5", dark: "#1d3a5f", light: "#8fb4d9", accent: "#c9a227", skin: "#ffcf9e" },
    // カラー8色 (Dragdown: Default / Red / Green / Yellow / Black / Purple / White / Blue)。
    // TODO(未確認): 色は目安。hue-rotate の値はマルスのパレット流用で要実機確認。
    palettes: [
      { name: "青", filter: "", main: "#3b6ea5" },
      { name: "赤", filter: "hue-rotate(148deg)", main: "#e52521" },
      { name: "緑", filter: "hue-rotate(278deg)", main: "#2f9e44" },
      { name: "黄", filter: "hue-rotate(49deg)", main: "#ffd60a" },
      { name: "黒", filter: "grayscale(1) brightness(0.45)", main: "#2b2b2b" },
      { name: "紫", filter: "hue-rotate(250deg)", main: "#7c3aed" },
      { name: "白", filter: "grayscale(1) brightness(1.6)", main: "#f0f0f0" },
      { name: "濃青", filter: "brightness(0.75)", main: "#24476e" },
    ],
    moves: {
      // 弱 (リフトスラッシュ): 6.5%・62°・BKB 40/KBG 60 → 比率法 272/1.93。
      // 発生 5F・持続 F5-7・総 22F。単発 (連段なし)。崖下の相手にも届く。
      jab: { effect: "slash", damage: 6.5, baseKb: 272, growthKb: 1.93, angleDeg: 62, startup: fr(5), active: fr(3), recovery: fr(14), reach: 44, radius: 30 }, // TODO(未確認): reach/radius はマルス流用。ヒットボックス座標の実測が必要
      // 横強 (オーバーバッシュ): 10.925%・361°・BKB 30/KBG 105 → 比率法 261/5.13。
      // 発生 8F・持続 F8-10・総 33F。前方へわずかに移動しながら斬る (エンジン未対応。TODO)。
      ftilt: { effect: "slash", damage: 10.925, baseKb: 261, growthKb: 5.13, angleDeg: 361, lift: 120, startup: fr(8), active: fr(3), recovery: fr(22), reach: 50, radius: 32 }, // TODO(未確認): reach/radius はマルス流用
      // 上強 (アンチエアスラッシュ): 10.45%・98°・BKB 35/KBG 103 → 比率法 286/4.85。
      // 発生 6F・持続 F6-11 (序盤 F6 / 中盤 F7-8 / 終盤 F9-11。ダメージは全区間同一)・総 38F。
      utilt: { effect: "slash", damage: 10.45, baseKb: 286, growthKb: 4.85, angleDeg: 98, lift: 200, startup: fr(6), active: fr(6), recovery: fr(26), reach: 36, radius: 38 }, // TODO(未確認): reach/radius はマルス流用
      // 下強 (ロースラスト): 9.0%・30°・BKB 50/KBG 40 → 比率法 306/1.66。
      // 発生 7F・持続 F7-8・総 21F。
      dtilt: { effect: "slash", damage: 9.0, baseKb: 306, growthKb: 1.66, angleDeg: 30, lift: 80, startup: fr(7), active: fr(2), recovery: fr(12), reach: 52, radius: 30 }, // TODO(未確認): reach/radius はマルス流用
      // ダッシュ攻撃 (レイドダウン): 12.0%・52°・BKB 65/KBG 85 → 比率法 429/4.50。
      // 発生 13F・持続 F13-16・総 45F。
      dash: { effect: "slash", damage: 12.0, baseKb: 429, growthKb: 4.50, angleDeg: 52, lift: 150, startup: fr(13), active: fr(4), recovery: fr(28), reach: 50, radius: 32 }, // TODO(未確認): reach/radius はマルス流用
      // 横スマ (パワースラッシュ): 18.0%・361°・BKB 60/KBG 75 → 比率法 393/5.67。
      // 発生 13F・持続 F13-14・総 53F。ため保持は 6F 目から (UFD)。
      fsmash: { effect: "slash", damage: 18.0, baseKb: 393, growthKb: 5.67, angleDeg: 361, lift: 200, startup: fr(13), active: fr(2), recovery: fr(38), reach: 58, radius: 36 }, // TODO(未確認): reach/radius はマルス流用
      // 上スマ (ウインドミル): すくい 1% (F12) + 遅れ 2% (F13) + 多段 2%×3 (F15/17/19)
      // + 最終 10% (F22-23)。最終段のみ通常ふっとび (BKB 70/KBG 90 → 比率法 461/4.08・90°)。
      // すくい・多段は固定ふっとび (FKB 120/150・85/55)。腕 intangible F10-23
      // (zoneFrame [9,22]。Dragdown Chrom 頁。C-2906-NEW310・NEW321)。
      // 腕帯はハートボックス上部から 25〜50% (肩〜上胴) の近似。本家の腕無敵が
      // 腕全体か前腕のみかは未確認のため、帯の取り方は要実機確認。
      // 発生 12F・総 58F。ため保持は 4F 目から (UFD)。
      usmash: { effect: "slash", damage: 10, baseKb: 461, growthKb: 4.08, angleDeg: 90, lift: 280, startup: fr(12), active: fr(12), recovery: fr(34), intangible: [{ part: "arm", frames: [9, 22] }], hits: [
        { damage: 1, startupF: 12, activeF: 1, fixedKb: 120, angleDeg: 118, indirect: true },
        { damage: 2, startupF: 13, activeF: 1, fixedKb: 85, angleDeg: 98 },
        { damage: 2, startupF: 15, activeF: 1, fixedKb: 85, angleDeg: 98 },
        { damage: 2, startupF: 17, activeF: 1, fixedKb: 85, angleDeg: 98 },
        { damage: 2, startupF: 19, activeF: 1, fixedKb: 85, angleDeg: 98 },
        { damage: 10, startupF: 22, activeF: 2, baseKb: 461, growthKb: 4.08, angleDeg: 90 },
      ] },
      // 下スマ (ワールウインド): 前 12.35% (F6-7・50°・BKB 42/KBG 90 → 比率法 311/4.88)、
      // 後ろ 14.25% (F21-22・47°・BKB 42/KBG 90 → 比率法 311/5.53)。総 62F。
      dsmash: { effect: "slash", damage: 12.35, baseKb: 311, growthKb: 4.88, angleDeg: 50, lift: 180, startup: fr(6), active: fr(2), recovery: fr(54), reach: 50, radius: 34, backDamage: 14.25, backFrames: [20, 21], backAngleDeg: 47, backGrowthKb: 5.53 }, // TODO(未確認): reach/radius はマルス流用
      // 空N (ダブルスラッシュ): 1段目 4.75% (F6-7・80°・BKB 45/KBG 40 → 比率法 279/1.02)
      // + 2段目 6.65% (F15-21・50°・BKB 50/KBG 105 → 比率法 368/3.43)。総 45F・着地隙 9F。
      // TODO(未確認): 1段目は体重依存なしふっとび (Set Weight)。エンジンに仕組みなし。
      nair: { effect: "slash", damage: 4.75, baseKb: 279, growthKb: 1.02, angleDeg: 80, lift: 120, startup: fr(6), active: fr(16), recovery: fr(23), landingLagF: 9, autocancel: [[47, Infinity]], hits: [
        { damage: 4.75, startupF: 6, activeF: 2, baseKb: 279, growthKb: 1.02, angleDeg: 80, setWeight: true },
        { damage: 6.65, startupF: 15, activeF: 7, baseKb: 368, growthKb: 3.43, angleDeg: 50 },
      ] },
      // 空前 (フラッグカット): 9.025%・361°・BKB 53/KBG 80 → 比率法 360/3.33。
      // 発生 10F・持続 F10-12・総 29F・着地隙 8F・AC F31〜 (UFD。総 29F より後だが記載通り)。
      fair: { effect: "slash", damage: 9.025, baseKb: 360, growthKb: 3.33, angleDeg: 361, lift: 120, startup: fr(10), active: fr(3), recovery: fr(16), landingLagF: 8, autocancel: [[31, Infinity]], reach: 52, radius: 32 }, // TODO(未確認): reach/radius はマルス流用
      // 空後 (アッパースイング): 10.925%・361°・BKB 36/KBG 106 → 比率法 294/5.18。
      // 発生 8F・持続 F8-10・総 35F・着地隙 10F・AC F1-2・F32〜。使うと向きが反転する。
      bair: { effect: "slash", damage: 10.925, baseKb: 294, growthKb: 5.18, angleDeg: 361, lift: 120, startup: fr(8), active: fr(3), recovery: fr(24), landingLagF: 10, autocancel: [[1, 2], [32, Infinity]], reach: 50, radius: 32 }, // TODO(未確認): reach/radius はマルス流用
      // 空上 (ルナスラッシュ): 7.6%・80°・BKB 40/KBG 110 → 比率法 320/3.99。
      // 発生 5F・持続 F5-12・総 41F・着地隙 8F・AC F1-2・F38〜。
      uair: { effect: "slash", damage: 7.6, baseKb: 320, growthKb: 3.99, angleDeg: 80, lift: 240, startup: fr(5), active: fr(8), recovery: fr(28), landingLagF: 8, autocancel: [[1, 2], [38, Infinity]], reach: 34, radius: 38 }, // TODO(未確認): reach/radius はマルス流用
      // 空下 (メテオドロップ): 甘 14.25% (メテオ 270°・BKB 20/KBG 90 → 比率法 194/5.53)、
      // 酸 11.875% (80°・BKB 20/KBG 90 → 比率法 194/4.72)。両判定とも F16-17 に
      // 同時存在し、空間で分ける (甘＝先端・メテオ／酸＝それ以外。C-2906-NEW361)。
      // 発生 16F・持続 F16-17・総 51F・着地隙 14F・AC F1-2・F52〜。
      // 総Fは UFD 51 を採用。Dragdown の 52 は FAF 数え (SW「Interruptible 52」と一致)。
      // 甘の 14.25% は SW 生パラメータ表 (ID 0/1)・Dragdown と一致。UFD の 14.2 は
      // 小数第1位への切り捨て表示 (4.75→4.7・12.35→12.3 と同じ)。甘・酸とも
      // BKB 20/KBG 90 が同一のため baseKb は両ゾーン 194。growthKb のみ
      // ダメージ依存で甘 5.53／酸 4.72 (R.O.B.式 7.555×(0.1+d/20)×KBG/100)。
      // 甘は空中相手のみ 270°・地上相手は 80° (SW ID 0/ID 1。エンジンの
      // メテオバウンドで近似)。先端／根元の境界は tip 既定 (reach + radius/2 = 53px)。
      // SW のヒットボックス座標 (甘: 半径 4.4・offset -0.7〜-2.5／酸: 半径 5.4・
      // offset -6.8〜-1.0、骨 top 基準) から xcord の中心間距離への換算は
      // できないため推定。プローブで両ゾーン到達を確認 (C-2906-NEW361)。
      dair: { effect: "slash", damage: 11.875, baseKb: 194, growthKb: 4.72, spike: true, angleDeg: 80, angleTip: 270, tip: 14.25, tipBaseKb: 194, tipGrowthKb: 5.53, hitDir: "down", lift: 60, startup: fr(16), active: fr(2), recovery: fr(33), landingLagF: 14, autocancel: [[1, 2], [52, Infinity]], reach: 34, radius: 38 }, // TODO(未確認): reach/radius はマルス流用
    },
    specials: {
      // 通常必殺: フレアブレード。B 長押しでため、離すと斬撃。ため中は向きを変えられる。
      // 溜め: 11F でため状態に入る (F11-12 からチャージ)。最大ため 240F (8ハーフ秒。
      // SmashWiki「Chrom (SSBU)/Neutral special」Parameters で確認。UFD の "21-260"
      // は総F 260F の表示で、ため上限は 240F)。ダメージ = 8 + ためF/6 (最大 47.83%)、
      // フルチャージは 50% (甘) / 36% (酸) に置き換え。フルチャージ時のみ自傷 10%
      // (離して 10F 目)。フルチャージは全シールドを即破壊する。ため段階は 90F / 150F
      // (見た目のみ)。ためはキャンセル不可 (SmashWiki「Charge」表: Shield-cancellable? No)。
      // 未ため: 8%・49°・BKB 40/KBG 110 → 比率法 320/4.16。離してから発生 10F・
      // 持続 F10-13・総 34F (離した時点基準)。フルチャージ: 50%・361°・BKB 50/KBG 83
      // (甘)、36%・361°・BKB 50/KBG 70 (酸)、持続 F10-14。
      neutral: { effect: "slash", name: "フレアブレード", desc: "ためて放つ衝撃波の斬撃。フルチャージは一撃必殺だが自傷する", behavior: "flareBlade", damage: 8, baseKb: 320, growthKb: 4.16, angleDeg: 49, lift: 120, startup: fr(10), active: fr(4), recovery: fr(20), reach: 52, radius: 34 },
      // 横必殺: ダブルエッジダンス。4 段の入力チェーン (マルスのダンシングブレイドと同型)。
      // S-2911-NEW152: 段別シールド削り (Shield damage 表: 3段目 +1・4段目上 +1・4段目無角度 +5・4段目下 +1。マルスと同一の値)。
      // 1段目: 2.85%・361°・BKB 25/KBG 30 → 比率法 163/0.55。発生 9F・持続 F9-11・
      // 総 39F (地上) / 29F (空中)。移行受付は 12F〜 (終了Fは未確認。マルス流用で 30F)。
      side: {
        effect: "slash", name: "ダブルエッジダンス", desc: "4 段の連続斬撃。方向で分岐する", behavior: "dancingBlade", damage: 2.85, baseKb: 163, growthKb: 0.55, angleDeg: 361, lift: 60, startup: fr(9), active: fr(3), recovery: fr(27), reach: 56, radius: 34, chainWindow: [12, 30], // TODO(未確認): chainWindow の終了Fはマルス流用
        danceStages: [
          // 2 段目 (移行受付 8F〜。下段はなく、下入力時は中立段になる)。
          {
            neutral: { effect: "slash", name: "ダブルエッジダンス 2 段目", desc: "中立", behavior: "dancingBlade", damage: 2.85, baseKb: 184, growthKb: 0.46, angleDeg: 361, lift: 60, startup: fr(5), active: fr(3), recovery: fr(30), reach: 56, radius: 34 },
            up: { effect: "slash", name: "ダブルエッジダンス 2 段目 (上)", desc: "上", behavior: "dancingBlade", damage: 2.85, baseKb: 189, growthKb: 0.55, angleDeg: 80, lift: 60, startup: fr(4), active: fr(3), recovery: fr(31), reach: 56, radius: 34 }, // 検証班: UFD/KH ともに F4-6 (3F)。旧 active 4F は 1F 長い
            chainWindow: [8, 29], // TODO(未確認): 終了Fはマルス流用
          },
          // 3 段目 (移行受付 中立 7F〜 / 上・下 8F〜)。
          {
            neutral: {shieldBonus: 1, effect: "slash", name: "ダブルエッジダンス 3 段目", desc: "中立", behavior: "dancingBlade", damage: 3.8, baseKb: 318, growthKb: 0.55, angleDeg: 50, lift: 60, startup: fr(4), active: fr(3), recovery: fr(36), reach: 56, radius: 34 },
            up: {shieldBonus: 1, effect: "slash", name: "ダブルエッジダンス 3 段目 (上)", desc: "上", behavior: "dancingBlade", damage: 3.8, baseKb: 323, growthKb: 0.66, angleDeg: 65, spike: true, lift: 60, startup: fr(5), active: fr(3), recovery: fr(35), reach: 56, radius: 34 }, // 3段目・上はメテオ (NEW13。空中の相手は 270°、地上の相手はエンジンのメテオバウンドで上に跳ねる。角度・KB の数値は未確認のため現行値のまま)
            down: {shieldBonus: 1, effect: "slash", name: "ダブルエッジダンス 3 段目 (下)", desc: "下", behavior: "dancingBlade", damage: 3.8, baseKb: 243, growthKb: 0.66, angleDeg: 52, lift: 60, startup: fr(5), active: fr(3), recovery: fr(35), reach: 56, radius: 34 },
            chainWindow: [7, 24], chainWindowUp: [8, 24], chainWindowDown: [8, 24], // NEW450: 上・下は8F〜 (UFD)。TODO(未確認): 終了Fはマルス流用
          },
          // 4 段目 (最終段)。中立 5.225%・発生 7F・総 58F、上 6.46%・発生 6F・総 44F、
          // 下は多段 2%×4 + 最終 4.275%・発生 7F・総 71F。
          {
            neutral: {shieldBonus: 5, effect: "slash", name: "ダブルエッジダンス 4 段目", desc: "中立", behavior: "dancingBlade", damage: 5.225, baseKb: 507, growthKb: 3.0, angleDeg: 361, lift: 80, startup: fr(7), active: fr(3), recovery: fr(48), reach: 56, radius: 34 },
            up: {shieldBonus: 1, effect: "slash", name: "ダブルエッジダンス 4 段目 (上)", desc: "上", behavior: "dancingBlade", damage: 6.46, baseKb: 463, growthKb: 1.18, angleDeg: 79, lift: 80, startup: fr(6), active: fr(5), recovery: fr(33), reach: 56, radius: 34 },
            down: {shieldBonus: 1, effect: "slash", name: "ダブルエッジダンス 4 段目 (下)", desc: "下", behavior: "dancingBlade", damage: 2, baseKb: 30, growthKb: 0.3, angleDeg: 80, lift: 60, startup: fr(7), active: fr(15), recovery: fr(49), reach: 56, radius: 34, hits: [
              { damage: 2, startupF: 7, activeF: 1, baseKb: 30, growthKb: 0.3, angleDeg: 80, carry: true },
              { damage: 2, startupF: 10, activeF: 1, baseKb: 30, growthKb: 0.3, angleDeg: 80, carry: true },
              { damage: 2, startupF: 13, activeF: 1, baseKb: 30, growthKb: 0.3, angleDeg: 80, carry: true },
              { damage: 2, startupF: 16, activeF: 1, baseKb: 30, growthKb: 0.3, angleDeg: 80, carry: true },
              { damage: 4.275, startupF: 19, activeF: 3, baseKb: 383, growthKb: 2.85, angleDeg: 361 },
            ] },
            chainWindow: [0, 0],
          },
        ],
      },
      // 上必殺: ソアリングスラッシュ。アイクの天空に似た上昇斬り (ロイのブレイザーとは別物)。
      // 初段 6% (F10-11・91°・FKB 155) + 多段 1.5%×2 (F39・F46・366°・FKB 125)
      // + 下降 6% (F54〜・70°/メテオ 270°・FKB 160/150) + 着地 6% (着地後 F1-4・60°・
      // BKB 70/KBG 115 → 比率法 485/3.48)。合計最大 21%。
      // スーパーアーマー F10-30。上昇中はほぼ横移動なし。崖つかみは F51〜可（前方のみ。後方からは不可。C-2906-NEW306: 旧「下降開始 (F54〜) まで不可」は誤記。エンジンは F51 から可）。
      // 下降のメテオは 2.0.0 で弱体化され、道連れは最終ストック以外では安定しない。
      // 着地隙は UFD の 36F (ドラフトの 37F は誤り。landingLagF = 着地隙の総F)。
      // TODO(未確認): 上昇速度 (本家ではブレイザーより高く上がるが、数値の出典なし)。
      up: { effect: "slash", name: "ソアリングスラッシュ", desc: "剣で斬り上げて上昇し、回転しながら落下する", behavior: "soaringSlash", damage: 6, baseKb: 300, growthKb: 3.2, lift: 200, angleDeg: 91, startup: fr(10), active: fr(2), recovery: fr(42), landingLagF: 36, reach: 34, radius: 44, landingHit: { damage: 6, baseKb: 485, growthKb: 3.48, angleDeg: 60, radius: 60 }, hits: [
        { damage: 6, startupF: 10, activeF: 2, fixedKb: 155, carry: true, angleDeg: 367 }, // U-P1-12: 初段を 367° オートリンク運びに (fixedKb 打ち上げでは重力で 29F 後に被害者が 191px 下に置いていかれ多段が届かない。440/187 でも同じ。運びなら被害者はクロムの上昇速度で一緒に上がる。角度 91° は本家通りだが、エンジンの多段連結は運びで再現する。fixedKb 155 に戻す)。
        { damage: 1.5, startupF: 39, activeF: 2, fixedKb: 125, angleDeg: 366, carry: true },
        { damage: 1.5, startupF: 46, activeF: 2, fixedKb: 125, angleDeg: 366, carry: true },
        { damage: 6, startupF: 54, activeF: 1, fixedKb: 160, carry: true, angleDeg: 367, group: "chromFall" },
        { damage: 6, startupF: 55, activeF: 9, fixedKb: 150, carry: true, angleDeg: 367, group: "chromFall" }, // U-P0 (P1-12): 下降 2 段を同一 group に (本家は下降ヒット 6% が 1 回だけ。旧は両段が当たると 12% になり合計 27% になってしまう)。検証班: 下降後半は F55-63 (SmashWiki "55-63"・UFD "54—**"・KH "54-")。旧 F55-58 は短い
      ] },
      // 下必殺: カウンター。構え F8-29 (無敵 F7-9)、総 67F。反撃は max(8%, 1.35×相手の技)、
      // 上限 50%。反撃の発生 4F・持続 F4-5・総 40F・無敵 F1-5 (反撃中)。
      // 反撃のふっとびは単一 BKB 45/KBG 100 (NEW453訂正: 弱/強の分岐は存在しない。
      // ロイ 60/90 との差で「弱い技には弱く強い技には強い」性質がダメージ連動で出る。
      // SmashWiki「Chrom (SSBU)」/「Counter」。337/3.78 は代表ダメージ8%換算)。
      // 空中カウンターは BKB 45/KBG 95 (NEW23。出典未確認のまま据え置き)。
      // 飛び道具には反応しない (マルスのカウンターと同様、エンジン側の仕様)。
      down: { effect: "slash", name: "カウンター", desc: "相手の攻撃を受けて反撃する", behavior: "counter", damage: 8, baseKb: 337, growthKb: 3.78, angleDeg: 361, lift: 180, startup: fr(8), active: fr(22), recovery: fr(37), reach: 40, radius: 48, counterMult: 1.35 },
    },
  },
  littlemac: {
    id: "littlemac", name: "リトル・マック", nameEn: "Little Mac",
    desc: "ボクシングの天才。地上では全キャラ最速クラスの走行速度と1F弱を持つが、空中戦と復帰は全キャラ中最弱クラス。KOゲージを溜めるとNBがKOアッパーカットに変化。",
    // 本家数値 (UFD / Kurogane Hammer 6.1.0 / SmashWiki。検証班 2026-11-21 照合済み):
    // 体重 87、歩行 1.386、走行 2.464 (全キャラ中 3位。検証 E2: 5位は誤り)、
    // 初速ダッシュ 2.365 (15F持続。3番目に長い)、空中速度 1.208、空中加速度 0.04、
    // 重力 0.09、落下速度 1.95、ジャンプスクワット 3F、フルジャンプ 26u、
    // 小ジャンプ 12.53u、二段ジャンプ 26u、トラクション 0.116。
    // 換算: walk/run/dash = 本家値 × 0.852、airSpeed = 本家 × 0.852、
    // fallSpeed = 1.95/1.5、gravity = 0.09/0.087、traction = 0.116×20988、
    // airAccel = 0.04×20988、jumpVel = √(2×1826×gravity×(u×5.83)) (1826 式。
    // 旧 2600 式は +43% 過大。フル/2段 26u → -755/-755。較正 (2026-11-25
    // プローブ): 式値のままでは実測 26.36u と +1.4% 高かったため、√(真値/実測)
    // で -750/-750 に補正。C-2106-NEW1。旧 -903/-903 は陳腐化した 2600 式の値)。
    // 総Fは KH の FAF を使用 (UFD の Total frames は FAF−1)。例外: 回避の総Fのみ
    // UFD 採用 (検証班の慣例確認。技・投げは KH、回避のみ UFD)。
    weight: 87, walkSpeed: 1.18, runSpeed: 2.10, dashSpeed: 2.02, dashFrames: 15,
    traction: 2245, airSpeed: 1.03, airAccel: 774, fallSpeed: 1.30,
    // jumpVel は較正済み式値 (def÷0.9219 ≒ -750) に ×0.9219 を掛けて調整済み (C-2906-NEW320。GRAVITY=1683 への 5.375 基準統一に伴う再調整)。doubleJumpVel は S-2911-NEW205: 離散積分込みで本家二段ジャンプ高さ表 (R-NEW387) に一致するよう再較正。
    jumpVel: -691, doubleJumpVel: -703, shortJumpMult: 0.69, gravity: 1.03, jumps: 1,
    canWallJump: true, jumpSquatF: 3,
    // 回避 (UFD。KH の FAF と 1F 食い違う箇所あり。回避のみ UFD 採用の慣例)。
    dodges: { spot: [18, 3, 14], rollFwd: [26, 4, 12], rollBack: [32, 4, 14], air: [49, 2, 26] }, // S-2706-NEW8: spot 攻撃可 18F (UFD「18/23」。旧 23 は総Fの読み違え)。
    airDodgeDirTotals: { down: 62, diagDown: 64, side: 72, diagUp: 81, up: 89 },
    dodgeStale: { spot: 28, rollFwd: 31, rollBack: 37, air: 54 },
    // TODO(未確認): w/h は盾半径・Tuen 身長からの換算で確度は中。shieldR も慣例式からの算出。
    w: 70, h: 79, shieldR: 67.1,
    grabReach: { stand: 75, dash: 75, pivot: 75 },
    // 床起き上がり攻撃 (SmashWiki)。totalF はエンジン慣例の 45。
    getupAttack: { back: { damage: 7, startF: 14, endF: 24, totalF: 45 }, front: { damage: 7, startF: 14, endF: 20, totalF: 45 } },
    getupAttackKb: { baseKb: 489, growthKb: 1.63, angleDeg: 48 }, // C-2906-NEW298：床起き上がり攻撃の KB。UFD は画像のみで3キャラ分の個別値は未確認のため、他キャラ共通の採用値（BKB80/KBG48）を使用
    // 転倒攻撃 (SmashWiki): 5%・F18-19 / F22-23・総 50F・361°・BKB 60/KBG 50・無敵 F1-7。
    tripAttack: { damage: 5, startF: 18, endF: 23, totalF: 50 },
    colors: { main: "#2e7d32", dark: "#1b5e20", light: "#81c784", accent: "#e52521", skin: "#ffcf9e" },
    // カラー8色。既定は緑のパーカー。正式な8色の名称は未確認のため hue-rotate 近似で置く。
    palettes: [
      { name: "緑", filter: "", main: "#2e7d32" },
      { name: "赤", filter: "hue-rotate(140deg)", main: "#c62828" },
      { name: "青", filter: "hue-rotate(90deg)", main: "#1565c0" },
      { name: "黄", filter: "hue-rotate(50deg)", main: "#f9a825" },
      { name: "黒", filter: "grayscale(1) brightness(0.45)", main: "#2b2b2b" },
      { name: "白", filter: "grayscale(1) brightness(1.6)", main: "#f0f0f0" },
      { name: "ピンク", filter: "hue-rotate(300deg)", main: "#ec407a" },
      { name: "紫", filter: "hue-rotate(200deg)", main: "#6a1b9a" },
    ],
    moves: {
      // 弱 (jabChain 第1段と同じ 1.5%/1F/16F。フォールバック用)。
      jab: { damage: 1.5, baseKb: 166, growthKb: 0.33, angleDeg: 361, startup: fr(1), active: fr(1), recovery: fr(14), reach: 34, radius: 30 }, // TODO(未確認): reach/radius はパンチ射程の暫定値
      // ダッシュ攻撃: 風判定 F1-4 (0%・FKB 20) あり (NEW5)。本体 10% F7-9・総 33F。
      dash: { damage: 10, baseKb: 490, growthKb: 3.17, angleDeg: 60, startup: fr(7), active: fr(3), recovery: fr(23), reach: 46, radius: 34 }, // TODO(未確認): reach/radius は暫定値
      // 横強: 2段。1段目 F4-5・4%、2段目 F12-13・8%・総 37F。反発無効 (相殺しない。エンジンの clankEligibleAttack／resolveClank で実装済み。C-2906-NEW311)。
      // 検証 E5: 1段目の代表ペアは 60°/FKB 22 (KH の並行リスト。60°は FKB 22 と組む。40°なら 37)。
      ftilt: {
        damage: 8, baseKb: 317, growthKb: 4.91, angleDeg: 361, startup: fr(4), active: fr(10), recovery: fr(23), lift: 120, reach: 42, radius: 32,
        hits: [
          { damage: 4, startupF: 4, activeF: 2, fixedKb: 22, angleDeg: 60 },
          { damage: 8, startupF: 12, activeF: 2, baseKb: 317, growthKb: 4.91, angleDeg: 361 },
        ],
      },
      // 上強: F4-10 (7F)・総 29F。反発無効。13.0.0 でヒットストゥン増加。
      utilt: { damage: 6.5, baseKb: 237, growthKb: 3.85, angleDeg: 96, startup: fr(4), active: fr(7), recovery: fr(18), lift: 220, reach: 30, radius: 38 }, // TODO(未確認): reach/radius は暫定値
      // 下強: F3-4・総 25F。反発無効。
      dtilt: { damage: 8, baseKb: 317, growthKb: 1.89, angleDeg: 80, startup: fr(3), active: fr(2), recovery: fr(20), lift: 80, reach: 40, radius: 32 }, // TODO(未確認): reach/radius は暫定値
      // 横スマッシュ: 発生 14-15F・総 43F・ため保持 4F。スーパーアーマー F8-15 (下角度は F9-15。エンジン armorFor)。
      // 検証 E6: baseKb 101 → 100 (比率法 100.50 → 100)。下角度は 24% (NEW4。エンジンで角度別に実装)。
      fsmash: { damage: 20, baseKb: 100, growthKb: 7.23, angleDeg: 361, startup: fr(14), active: fr(2), recovery: fr(27), reach: 48, radius: 36 }, // TODO(未確認): reach/radius は暫定値
      // 上スマッシュ: 初段 F10・21%、後半 F11-14・16% (検証 E1: UFD の 15% は外れ値。SmashWiki + KH は 16%)、総 47F。
      // スーパーアーマー F8-13・ため保持 6F。炎属性の火花。
      usmash: {
        damage: 21, baseKb: 158, growthKb: 6.6, angleDeg: 86, startup: fr(10), active: fr(5), recovery: fr(32), lift: 280, reach: 30, radius: 46,
        hits: [
          { damage: 21, startupF: 10, activeF: 1, baseKb: 158, growthKb: 6.6, angleDeg: 86 },
          { damage: 16, startupF: 11, activeF: 4, baseKb: 129, growthKb: 6.53, angleDeg: 85 }, // BKB 25 / KBG 96。検証 E1 で 15%・142/6.16 から訂正
        ],
      },
      // 下スマッシュ: 1段目 F10-11・2段目 F17-18・総 42F。両段 13%・角度 30°。セミスパイク。
      // スーパーアーマー F7-10 および F15-17・ため保持 5F。
      dsmash: {
        damage: 13, baseKb: 164, growthKb: 5.33, angleDeg: 30, startup: fr(10), active: fr(9), recovery: fr(23), backFrames: [16, 17], reach: 44, radius: 38,
        hits: [
          { damage: 13, startupF: 10, activeF: 2, baseKb: 164, growthKb: 5.33, angleDeg: 30 },
          { damage: 13, startupF: 17, activeF: 2, baseKb: 164, growthKb: 5.33, angleDeg: 30 },
        ],
      },
      // 空N: 発生 2F (全キャラ最速の空中攻撃)。総 15F・着地隙 10F・AC 16F〜。2%。
      // 前判定 367° (FKV 9) / 後判定 80° (BK 5) は SmashWiki で確認済み (S-1124-NEW1)。
      // ただしエンジンの backAngleDeg は下スマ・上スマ専用 (backHitF) のため空Nには
      // 適用できず、前判定の値 + carry を使用する。
      nair: { damage: 2, fixedKb: 9, angleDeg: 367, carry: true, startup: fr(2), active: fr(1), recovery: fr(12), landingLagF: 10, autocancel: [[16, Infinity]], reach: 26, radius: 36 }, // S-1124-NEW1: 367° に carry: true (オートリンク運び)。C-2906-NEW303: fixedKb 8→9 (SmashWiki「Little Mac (SSBU)/Neutral aerial」前判定 FKV 9)。
      // 空前: F10-12・総 36F・着地隙 13F・AC 35F〜。5% (部位別 5/4/4)。セミスパイク。
      fair: { damage: 5, baseKb: 229, growthKb: 2.64, angleDeg: 30, startup: fr(10), active: fr(3), recovery: fr(23), landingLagF: 13, autocancel: [[35, Infinity]], reach: 40, radius: 32 },
      // 空後: F11-12・総 37F・着地隙 16F・AC 36F〜。6% (部位別 6/4/4)。セミスパイク。
      bair: { damage: 6, baseKb: 224, growthKb: 3.02, angleDeg: 30, startup: fr(11), active: fr(2), recovery: fr(24), landingLagF: 16, autocancel: [[36, Infinity]], reach: 40, radius: 32 },
      // 空上: F5-8・総 41F・着地隙 13F・AC 40F〜。5% (部位別 5/4/4)。フルホップから AC 可。
      uair: { damage: 5, baseKb: 229, growthKb: 2.64, angleDeg: 80, startup: fr(5), active: fr(4), recovery: fr(32), landingLagF: 13, autocancel: [[40, Infinity]], reach: 30, radius: 38 },
      // 空下: F7-10・総 27F・着地隙 18F・AC 25F〜。5% (部位別 5/4/4)。BKB 0 / KBG 80。
      // TODO: メテオはグローブのスイートスポット (270°判定) のみ。本家最弱の通常メテオ。位置別メテオの表現はエンジンになく spike: true で近似。
      dair: { damage: 5, baseKb: 70, growthKb: 2.12, angleDeg: 361, spike: true, startup: fr(7), active: fr(4), recovery: fr(16), landingLagF: 18, autocancel: [[25, Infinity]], reach: 30, radius: 38 },
    },
    // 弱の連段 (UFD・KH): 弱1 1.5% F1・総 16F (F5 から弱2へ)、弱2 1.5% F1・総 16F、弱3 5% F4-5・総 29F。
    // C-2906-NEW443: 弱2から選択式分岐。弱2相対 F5-8 の間に弱1開始から
    // 攻撃ボタン 3回以上押し・2回以上離していれば百裂 (0.5%・2F周期・
    // loop 段) へ直接、そうでなければ弱3 (ジェントルマン) へ。
    // 百裂は保持で継続し (NEW134)、離すと〆 (3%・総 34F) へ。
    jabChain: {
      stages: [
        { damage: 1.5, startupF: 1, activeF: 1, recoveryF: 14, chainFromF: 5, baseKb: 166, growthKb: 0.33, angleDeg: 361 },
        { damage: 1.5, startupF: 1, activeF: 1, recoveryF: 14, chainFromF: 5, baseKb: 166, growthKb: 0.33, angleDeg: 361, branch: { rapidFromF: 5, rapidToF: 8, rapidStage: 4 } },
        { damage: 5, startupF: 4, activeF: 2, recoveryF: 23, baseKb: 370, growthKb: 2.64, angleDeg: 60 },
        // 百裂ループ (NEW3): 0.5%・F1・BKB 14/KBG 8 → 87/0.08・361°。2F周期で連打し、離すと次段 (〆) へ自動移行する。
        { damage: 0.5, startupF: 1, activeF: 1, recoveryF: 0, chainFromF: 1, loop: true, baseKb: 87, growthKb: 0.08, angleDeg: 361 },
        // 百裂〆 (NEW3): 3%・F5・75°・BKB 90/KBG 123 → 626/2.32。総 34F。
        { damage: 3, startupF: 5, activeF: 1, recoveryF: 28, baseKb: 626, growthKb: 2.32, angleDeg: 75 },
      ],
    },
    specials: {
      // NB ストレートラッシュ (Straight Lunge): ため技。最小ため 32F、フルチャージ自動発動 F123。
      // ため中は F1 からダメージ制アーマー (無ため 8% / 1v1 9.6% → フルチャージ 14% / 1v1 16.8%)。
      // シールドキャンセル可・反転可。ためは保持不可。部分ためはダメージ 12.0→28.6% に伸びる
      // (UFD。線形であることの直接の出典はなく UNVERIFIED — 検証班)。
      // 無ため (地上): 初段 F36-37・12% / 中段 F38-41・10% / 後段 F42-49・8%、角度 35°、BKB 50、KBG 70、総 77F。
      // 反転版 (地上): 初段 F40-41・10% / 中段 F42-45・8% / 後段 F46-53・6% (検証 E4: 後段は 6%。反転版の段別タイミングはエンジン TODO)。
      // フルチャージ (地上): F123-142・30% 一律・角度 361°・BKB 50・KBG 77 → 68/9.31、総 232F。
      // 空中版: 無ため 10% (F36-39) / 後半 8% (F40-42)・BKB 25・KBG 85 → 187/3.85、総 84F。
      // C-2906-NEW318: KBG はため量で変わる (本家 Little Mac 本頁の更新履歴。未チャージ地上 70/空中 85、フル地上 77/空中 95。旧 def の 65/80 は誤り)。
      // エンジンが部分ためで KBG(c) = 地上 70+7c / 空中 85+10c に線形補間して各 hit の baseKb/growthKb を再計算する (中間の線形は UNVERIFIED)。
      // フル分岐の値 (地上 68/9.31・空中 72/7.89) は KBG 77/95 と整合するため変更なし。def の baseKb/growthKb は c=0 の値。
      // フルチャージ空中 20% (F122-132)・BKB 25・KBG 95 → 72/7.89、総 232F。反転版フル 18%。
      // 空中では威力・移動距離とも低下。崖つかみ不可 (技終了まで)。
      neutral: {
        name: "ストレートラッシュ", desc: "ためて放つ強烈なストレート。ためるほど威力と移動距離が増す",
        behavior: "straightLunge", damage: 12, baseKb: 307, growthKb: 3.7, angleDeg: 35, lift: 140,
        startup: fr(36), active: fr(14), recovery: fr(27), reach: 52, radius: 44,
        hits: [
          { damage: 12, startupF: 36, activeF: 2, baseKb: 307, growthKb: 3.7, angleDeg: 35 },
          { damage: 10, startupF: 38, activeF: 4, baseKb: 320, growthKb: 3.17, angleDeg: 35 },
          { damage: 8, startupF: 42, activeF: 8, baseKb: 331, growthKb: 2.64, angleDeg: 35 },
        ],
      },
      // 横B ジョルトブロー (Jolt Haymaker): 14%・角度 361°・BKB 75・KBG 63 → 432/3.81。
      // 無敵 F1-3 (エンジン側 invuln)＋脚 intangible F4-17 (下の intangible。C-2906-NEW354。
      // part "legs" は下部 25% の帯)。旧コメントの「脚無敵 F4-17」は誤り (本家は無敵ではなく intangible)。
      // 風判定 F7-17 (0%・FKB 23) はエンジン側で実装済み (旧コメントの「表現なしのため TODO」は陳腐化)。
      // 最速パンチ F8-14 / 最遅パンチ F25-31。総F: 地上 60 (最速) / 77 (最遅)、空中 53 / 70。
      // 下記は最速値 (startup 8F・active 7F・total 60F)。最遅・空中版・風判定はエンジン attackDefOf + ティック側で実装 (NEW6)。
      // 空中版は 1回のみ (着地まで再使用不可)。空中でも威力は落ちない。空中で使用しても行動不能にならない。Bリバース可。
      // 移動距離の数値なし (「fair distance」) = 未確認。突進速度はラプターブースト相当の 780px/s を仮置き (TODO)。
      side: {
        name: "ジョルトブロー", desc: "素早く前進してパンチ。Bを押すタイミングでパンチの出る速さが変わる",
        behavior: "joltHaymaker", damage: 14, baseKb: 432, growthKb: 3.81, angleDeg: 361, lift: 140,
        startup: fr(8), active: fr(7), recovery: fr(45), reach: 40, radius: 44,
        intangible: [{ part: "legs", frames: [3, 16] }],
      },
      // 上B ライジングアッパーカット (Rising Uppercut): 初段 F3 (3%・FKB 155/160・角度 103/95)、
      // 多段 1%×4段 (F6/10/14/18。リヒット間隔 4F、BKB 40、KBG 50、角度 367 → 276/0.57)、最終段 3% (BKB 45、KBG 190、角度 80° → 436/3.59)。
      // 合計 10%。無敵 F1-3。アニメーション長 57F、着地隙 30F (UFD のみ。検証班 UNVERIFIED)。
      // NEW8: 多段は地上・空中とも F6/10/14/18 (UFD。KH の「地上版 1F 遅い」は不採用)。最終段は地上 F27・空中 F26 のまま。
      // 地上版はそこそこ上昇するが空中版は上昇量が非常に小さい (復帰の弱さの主因。上昇量の数値なしのため地上 -800 / 空中 -250 を仮置き。TODO)。
      up: {
        name: "ライジングアッパーカット", desc: "上昇しながらアッパーカットを連打。地上ではそこそこ上がるが空中ではほとんど上がらない",
        behavior: "risingUppercut", damage: 10, baseKb: 436, growthKb: 3.59, angleDeg: 80, lift: 200,
        startup: fr(3), active: fr(25), recovery: fr(29), landingLagF: 30, reach: 30, radius: 44,
        hits: [
          { damage: 3, startupF: 3, activeF: 1, fixedKb: 155, angleDeg: 103 },
          { damage: 1, startupF: 6, activeF: 1, baseKb: 276, growthKb: 0.57, angleDeg: 367 },
          { damage: 1, startupF: 10, activeF: 1, baseKb: 276, growthKb: 0.57, angleDeg: 367 },
          { damage: 1, startupF: 14, activeF: 1, baseKb: 276, growthKb: 0.57, angleDeg: 367 },
          { damage: 1, startupF: 18, activeF: 1, baseKb: 276, growthKb: 0.57, angleDeg: 367 },
          { damage: 3, startupF: 27, activeF: 1, baseKb: 436, growthKb: 3.59, angleDeg: 80 },
        ],
      },
      // 下B スリッピングカウンター (Slip Counter): カウンター受付 F5-27、無敵 F4-5、空振り総 57F (検証 E7: KH FAF 57 に統一)。
      // 反撃: 判定 F16-21、総 49F (UFD。KH は 50F と記載=食い違い)、無敵 F1-18 (UFD。KH は 1-20 と記載=食い違い)。反撃の硬直・無敵は COUNTER_RETALIATION_F で読む (NEW10)。
      // 反撃倍率 1.5倍 (13.0.0 で 1.3→1.5 に強化)、最低 10%、上限 50%、角度 361°、BKB 90、KBG 50 → 536/2.27。
      // 反撃時に前方へスライドする (前進距離の数値なし=未確認)。
      down: {
        name: "スリッピングカウンター", desc: "相手の攻撃を受け流して反撃。受けたダメージの1.5倍で返す",
        behavior: "counter", damage: 10, baseKb: 536, growthKb: 2.27, angleDeg: 361, lift: 140,
        startup: fr(5), active: fr(23), recovery: fr(29), reach: 40, radius: 52, counterMult: 1.5,
      },
    },
  },
  rob: {
    id: "rob", name: "ロボット", nameEn: "R.O.B.", desc: "重量級のゾーナー。ロボビームとジャイロの2つの飛び道具で牽制し、ロボバーナーで自在に復帰する。",
    // 本家数値 (SmashWiki / UFD / KH): 体重 106、走行 1.725、歩行 1.178、初速 2.002、
    // 空中速度 1.134、落下速度 1.6、重力 0.09、フルジャンプ 38、2段ジャンプ 38、小ジャンプ 18.38。
    // 移動系の換算係数は既存キャラからの逆算 (walk ×0.8488、run ×0.851、dash ×0.855、
    // airSpeed ×0.85、airAccel = 総空中加速 0.085×20988、traction = 0.105×18000、
    // gravity = 0.09/0.087、fallSpeed = 1.6/1.5)。jumpVel は JUMP_HEIGHTS §3 の
    // 1826 式 √(2×1826×g×(h×5.83))。フル/2段 38u → -913/-913 (C-2106-NEW1。
    // 旧 -1102/-1102 は陳腐化した 2600 式 (1091) に離散補正 ×1.01 を掛けた値で、
    // ジャンプが本家より約 46% 高かった)。較正 (2026-11-25 プローブ): 式値の
    // ままでは実測 38.45u と +1.2% 高かったため、√(真値/実測) で -908/-908
    // に補正。
    // jumpVel は較正済み式値 (def÷0.9219 ≒ -908) に ×0.9219 を掛けて調整済み (C-2906-NEW320。GRAVITY=1683 への 5.375 基準統一に伴う再調整)。doubleJumpVel は S-2911-NEW205: 離散積分込みで本家二段ジャンプ高さ表 (R-NEW387) に一致するよう再較正。
    weight: 106, walkSpeed: 1.0, runSpeed: 1.47, dashSpeed: 1.71, traction: 1742, airSpeed: 0.96, airAccel: 1645, dashFrames: 10, fallSpeed: 1.07, jumpVel: -837, doubleJumpVel: -849, shortJumpMult: 0.695, gravity: 1.03, jumps: 1,
    canWallJump: false, // KH: Wall Jump No。
    dodges: { spot: [20, 3, 17], rollFwd: [29, 4, 15], rollBack: [34, 5, 16], air: [50, 3, 29] }, // S-2806-NEW1: 空中回避無敵 3-29 (0706 §2.2。wiki＋DrakRoar 一致。旧 [50, 3, 27] は終了 2F 短かった)。
    // 方向別空中回避の総F (UFD。ドラフトの KH 値 +1F は不採用。エンジンは UFD 準拠)。
    airDodgeDirTotals: { down: 68, diagDown: 75, side: 83, diagUp: 100, up: 111 },
    dodgeStale: { spot: 25, rollFwd: 34, rollBack: 39, air: 55 }, // 総F +5F (既存キャラの慣例)。
    w: 75, h: 91, // h: Tuen 身長 4.5フィート (= 91.2)。w 60→75: 盾半径比例 74.6・描画幅 81.9 を踏まえ 75 (2026-11-22 reach-size-stage P1-2)。
    shieldR: 72.5, // 盾半径 13.4u。(13.4-0.45)×5.6 (DrakRoar Shield sizes、SSBU 列)。
    grabReach: { stand: 84, dash: 84, pivot: 117 }, // 立ち 14.4u / ダッシュ 14.4u / ピボット 20.1u (SmashWiki「R.O.B. (SSBU)/Grab」最遠端 ×5.83px/u。NEW12。旧ピボット 84px は立ちと同じ誤値)
    // つかみ (SmashWiki R.O.B. (SSBU)/Grab のグラブボックス最遠端をマリオ 112px = 12.0u 基準で換算。
    // 立ち: Z 11.6 + 半径 2.8 = 14.4u、ダッシュ: Z 12.2 + 半径 2.2 = 14.4u、ピボット: Z 17.3 + 半径 2.8 = 20.1u)。
    // 床起き上がり攻撃 (SmashWiki「R.O.B. (SSBU)/Floor attack (front)/(back)」: 7.0%・48°・BK 80/KS 48、Hit 1 F17-18・Hit 2 F22-23、Interruptible 46、無敵 F1-23。C-2906-NEW299。エンジンは D-1 型で 2窓 [[startF, startF+1], [endF-1, endF]] に分割するため [17,23] → [[17,18],[22,23]] となり SmashWiki 値と一致する。C-2906-NEW315)。
    getupAttack: { back: { damage: 7, startF: 17, endF: 23, totalF: 46 }, front: { damage: 7, startF: 17, endF: 23, totalF: 46 } },
    getupAttackKb: { baseKb: 489, growthKb: 1.63, angleDeg: 48 }, // C-2906-NEW298：床起き上がり攻撃の KB。UFD は画像のみで3キャラ分の個別値は未確認のため、他キャラ共通の採用値（BKB80/KBG48）を使用。なおロボット自身の BK 80/KS 48 は SmashWiki 技術頁で確認済み（NEW299 調査）
    // 転倒攻撃 (SmashWiki「R.O.B. (SSBU)/Floor attack (trip)」: 5.0%・361°・BK 60/KS 50、Hit 1 F20-21・Hit 2 F27-28、Interruptible 50、無敵 F1-7。C-2906-NEW299。KB はエンジン固定 383/1.32・361° で BK 60/KS 50 と一致。C-2906-NEW314: エンジンで D-1 型 2 窓化 [[20,21],[27,28]] のため F22-26 の隙間が空く)。
    tripAttack: { damage: 5, startF: 20, endF: 28, totalF: 50 },
    // 弱の連段 (UFD/KH): 弱1 3.0% F3-4・総 20F (F11 から弱2へ)、弱2 3.0% F3-4・総 20F。
    jabChain: { stages: [{ damage: 3.0, startupF: 3, activeF: 2, recoveryF: 15, chainFromF: 11, baseKb: 111, growthKb: 0.28, angleDeg: 361 }, { damage: 3.0, startupF: 3, activeF: 2, recoveryF: 15, baseKb: 329, growthKb: 2.27, angleDeg: 361 }] },
    colors: { main: "#b9bdc2", dark: "#6b7280", light: "#e5e7eb", accent: "#e52521", skin: "#9ca3af" },
    // カラー8色 (SmashWiki ストックアイコンから色名を確認。filter は近似のため要調整。
    // 既定は言語で切替: 日本語・韓国語・中国語はファミコン色 (赤白)、それ以外は NES 色 (灰)。
    // 8色: NES(既定) / 赤 / 黄 / 紫 / 青 / 緑 / 灰 / シアン。
    palettes: [{ name: "NES", filter: "", main: "#b9bdc2" }, { name: "赤", filter: "hue-rotate(215deg) saturate(2.5)", main: "#e52521" }, { name: "黄", filter: "hue-rotate(284deg) saturate(2.5)", main: "#ffd60a" }, { name: "紫", filter: "hue-rotate(136deg) saturate(2)", main: "#7c3aed" }, { name: "青", filter: "hue-rotate(95deg) saturate(2)", main: "#2563eb" }, { name: "緑", filter: "hue-rotate(106deg) saturate(2)", main: "#2f9e44" }, { name: "灰", filter: "grayscale(1) brightness(0.6)", main: "#6b7280" }, { name: "シアン", filter: "hue-rotate(80deg) saturate(2)", main: "#22d3ee" }],
    moves: {
      // 弱攻撃: 2連ジャブ (弱1 3.0%・361°・BKB 18/KBG 15、弱2 3.0%・361°・BKB 40/KBG 120)。
      // 弱1 は部位別に 361/361/180/361 の角度がある (代表値 361°)。
      jab: { damage: 3, baseKb: 111, growthKb: 0.28, angleDeg: 361, startup: fr(3), active: fr(2), recovery: fr(15) },
      // 横強: 近 7% / 中 8% / 遠 10%・361°・BKB 48/KBG 77 (4判定は角度別ではなく同時存在。ID 0〜3 の半径 2.5／3.8／4.0／4.0。C-2906-NEW432)。
      // 発生 7F・判定 F7-9・総 33F (FAF 34)。近 7% は rootDamage: 7 で実装済み (NEW18 3ゾーン。境界は C-2906-NEW411 で rootFrom 18 / tipFrom 90 に較正)。
      ftilt: { damage: 8, tip: 10, rootDamage: 7, rootBaseKb: 331, rootGrowthKb: 2.91, rootFrom: 18, tipFrom: 90, startup: fr(7), active: fr(3), recovery: fr(23), baseKb: 331, growthKb: 2.91, tipBaseKb: 331, tipGrowthKb: 3.49, angleDeg: 361, lift: 120, reach: 46, radius: 32, backDamage: 7, backFrames: [6, 8], backBaseKb: 331, backGrowthKb: 2.91, backAngleDeg: 361 }, // 根元 7% / 中間 8% / 先端 10% (NEW18 3ゾーン。境界は本家の判定配置からの導出値: rootFrom 18 / tipFrom 90 (SmashWiki R.O.B./Forward tilt。ID0〜ID3 の Z・半径から中心距離で近似。C-2906-NEW411。到達距離はプローブ較正待ち)。根元の KB は中間と同じ値で近似)。後ろ 7% F7-9 は体判定 ID 0 (半径 2.5・中心 Z 0.9) が後方 Z -1.6 まで届くもの (C-2906-NEW432。Dragdown の肩リバース判定の正体とみられる。確度：中。backFrames は zoneFrame [6,8]=実F7-9)
      // 上強: 2段 (1段目 F4-5 3%・90/105/105°・固定KB 60/50/50、2段目 F6-7 5%・90°・BKB 55/KBG 80)。
      // 1段目の角度・固定KBは部位別 (代表値 90°・60)。2段目の近 6% は未再現。総 26F (FAF 27)。
      utilt: { damage: 5, startup: fr(4), active: fr(4), recovery: fr(18), baseKb: 371, growthKb: 2.12, angleDeg: 90, lift: 200, reach: 34, radius: 38, hits: [{ damage: 3, startupF: 4, activeF: 2, fixedKb: 60, angleDeg: 90 }, { damage: 6, tip: 5, startupF: 6, activeF: 2, baseKb: 371, growthKb: 2.12, angleDeg: 90 }] },
      // 下強: 5%・361°・BKB 2/KBG 100。発生 3F・判定 F3 のみ・総 14F (FAF 15)。20% で転倒
      // (C-2906-NEW355: tripChance 0.2。エンジンの転倒機構 C-N6 で処理。旧コメントの
      // 「エンジンに転倒確率の仕組みなし」は陳腐化。転倒率 20% の出典は def コメントのみで UFD 等での裏取りは未確認)。
      dtilt: { damage: 5, startup: fr(3), active: fr(1), recovery: fr(10), baseKb: 107, growthKb: 2.65, angleDeg: 361, lift: 80, reach: 44, radius: 30, tripChance: 0.2 },
      // ダッシュ攻撃: 7%・60°・BKB 70/KBG 70 (WBKB 65 は体重依存分)。発生 7F・判定 F7-8・総 31F (FAF 32)。
      dash: { damage: 7, angleDeg: 60, baseKb: 442, growthKb: 2.38, startup: fr(7), active: fr(2), recovery: fr(22), lift: 150, reach: 48, radius: 34 },
      // 前スマッシュ: 近 15% / 遠 11.5% / 最遠 6%・41°・BKB 32/KBG 105/110/110。
      // 発生 16F・判定 F16-17・総 54F (FAF 55)。ため保持は F6。最遠 6% は tip 機構で表現できないため未再現 (TODO)。
      fsmash: { damage: 11.5, tip: 6, rootDamage: 15, rootBaseKb: 272, rootGrowthKb: 6.75, rootFrom: 72, tipFrom: 84, startup: fr(16), active: fr(2), recovery: fr(36), baseKb: 277, growthKb: 5.61, tipBaseKb: 277, tipGrowthKb: 3.33, angleDeg: 41, lift: 200, reach: 56, radius: 36 }, // 根元 15% / 中間 11.5% / 先端 6% (NEW18 3ゾーン。境界は較正値: rootFrom 72 / tipFrom 84。先端の KB は 6%・BKB 32/KBG 110 → R.O.B.式 277/3.33 (C-2906-NEW308。旧 5.61 は中間段の流用)
      // 上スマッシュ: すくい上げ F10-11 3%・111°・固定KB 135 (地上のみ) +
      // 〆 F14-18 14%・80°・BKB 40/KBG 98。総 48F (FAF 49)。ため保持は F7。
      // C-2906-NEW360: すくい上げ段に groundOnly: true (エンジン MultiHit.groundOnly で
      // 空中の相手に当たらない)。出典は日本語版 SmashWiki「ロボット (3DS/Wii U)」
      // 上スマ節「発生 10F-11F (対地限定)」「1段目は空中の相手にはヒットしない」
      // (スマブラfor版の記述。SP 版での直接の記述は未発見だが、1段目 3%・F10-11 は
      // SP でも同一のため採用)。「リバウンド不可」は KH R.O.B. 頁に
      // 「Grounded Only, Cannot Rebound」と明記あり (R-NEW117、2026-12-09 確認。
      // UFD・英 SmashWiki には記述なし)。すくい上げ段に noRebound: true を付与。
      // 「Cannot Rebound」の意味は「相殺されない」ではなくトランプル: 9%以内の
      // 相殺では両判定は消えるが、R.O.B. はリバウンド硬直に入らず 2 段目へ続行する
      // (SmashWiki「Priority」頁。2026-12-09 調査班で訂正)。なおエンジンの相殺
      // (S-CLANK) は多段技を対象外とし、多段経路には相殺判定自体がないため
      // (resolveClank の呼出は単発経路のみ。clankEligibleAttack は d.hits != null
      // で false)、noRebound は現状では属性の記録に留まり、挙動への追加効果は
      // ない (将来、多段経路に相殺判定が入る場合のトランプル対応の備え)。
      usmash: { damage: 14, startup: fr(10), active: fr(9), recovery: fr(29), baseKb: 308, growthKb: 5.93, angleDeg: 80, lift: 280, hits: [{ damage: 3, startupF: 10, activeF: 2, fixedKb: 135, angleDeg: 111, groundOnly: true, noRebound: true }, { damage: 14, startupF: 14, activeF: 5, baseKb: 308, growthKb: 5.93, angleDeg: 80 }] },
      // 下スマッシュ: 3段 (F7-8 3.5%・F11-12 3%・170°・BKB 20/KBG 20、F16 5%・33°・BKB 37/KBG 160)。
      // 回転斬りのため前後同時に当たる (TODO: エンジンの backDamage は別窓のみ対応のため、
      // ここでは〆のみ backFrames [15, 16] で後ろ判定を付けた。F7-8/F11-12 の後ろ同時ヒットは未再現)。
      // 総 45F (FAF 46)。ため保持は F3。
      dsmash: { damage: 5, startup: fr(7), active: fr(10), recovery: fr(28), baseKb: 352, growthKb: 4.23, angleDeg: 33, lift: 180, reach: 50, radius: 34, backDamage: 5, backFrames: [15, 15], backBaseKb: 352, backGrowthKb: 4.23, backAngleDeg: 33, hits: [{ damage: 3.5, startupF: 7, activeF: 2, baseKb: 126, growthKb: 0.42, angleDeg: 170, group: "robDsmash1" }, { damage: 3.5, startupF: 7, activeF: 2, baseKb: 126, growthKb: 0.42, angleDeg: 170, group: "robDsmash1", hitDir: "back" }, { damage: 3, startupF: 11, activeF: 2, baseKb: 126, growthKb: 0.42, angleDeg: 170, group: "robDsmash2" }, { damage: 3, startupF: 11, activeF: 2, baseKb: 126, growthKb: 0.42, angleDeg: 170, group: "robDsmash2", hitDir: "back" }, { damage: 5, startupF: 16, activeF: 1, baseKb: 352, growthKb: 4.23, angleDeg: 33, group: "robDsmash3" }, { damage: 5, startupF: 16, activeF: 1, baseKb: 352, growthKb: 4.23, angleDeg: 33, group: "robDsmash3", hitDir: "back" }] }, // NEW19: 全段に後ろ段を追加 (同窓・同一 group で二重ヒット防止。backFrames [15,15] は多段では hasMelee=false のため発火しない既知の死に値で残置)
      // 空N: 近 7.5%・70°・BKB 52/KBG 83 / 最終 9.5%・60°・BKB 48/KBG 90。
      // 7.5/9.5 の区切りが時間的か距離的かは未確認のため tip 機構で近似 (要確認)。
      // 発生 14F・判定 F14-32・総 47F (FAF 48)・着地隙 7F・AC 33F〜。
      nair: { damage: 7.5, tip: 9.5, startup: fr(14), active: fr(19), recovery: fr(14), landingLagF: 7, autocancel: [[33, Infinity]], baseKb: 358, growthKb: 2.98, tipBaseKb: 343, tipGrowthKb: 3.91, angleDeg: 70, lift: 120, reach: 40, radius: 36 },
      // 空前: 7%・361°・BKB 30/KBG 90。発生 6F・判定 F6-8・総 35F (FAF 36)・着地隙 9F・AC 25F〜。
      fair: { damage: 7, startup: fr(6), active: fr(3), recovery: fr(26), landingLagF: 9, autocancel: [[25, Infinity]], baseKb: 247, growthKb: 3.06, angleDeg: 361, lift: 120, reach: 40, radius: 34 },
      // 空後: 序盤 F19-23 15%・35°・BKB 41/KBG 87 / 終盤 F24-32 9%・35°・BKB 35/KBG 76。
      // 序盤は近 15%/遠 13% の部位差あり (代表値 15%)。総 52F (FAF 53)・着地隙 13F・AC 46F〜。
      // 空後は R.O.B. を前方へ推進させる (NEW20。エンジン側で実F19 に 1 回加速)。
      bair: { damage: 15, startup: fr(19), active: fr(14), recovery: fr(19), landingLagF: 13, autocancel: [[46, Infinity]], baseKb: 303, growthKb: 5.59, angleDeg: 35, lift: 120, reach: 50, radius: 34, hits: [{ damage: 15, startupF: 19, activeF: 5, baseKb: 303, growthKb: 5.59, angleDeg: 35 }, { damage: 9, startupF: 24, activeF: 9, baseKb: 260, growthKb: 3.16, angleDeg: 35 }] },
      // 空上: 多段 F7/9/13/17 1.5%・120°・固定KB 70 + 〆 F23-24 4%・70°・BKB 45/KBG 180。
      // 多段には外側 240° の判定もあり (C-2906-NEW11: 先端 ID1 は 240°・BK25・KS20・
      // 半径 9.5、根元 ID0 は 120°・BK70・KS20・半径 7.5。SW「R.O.B. (SSBU)/Up aerial」)。
      // 先端は tip 機構で再現 (angleTip 240°・tipFixedKb 25・tipFrom 60 は較正値)。〆は
      // BKB 45/KBG 180 → コード 414/4.08。Game8 はクリーンヒットにメテオ判定があると
      // するが KH/UFD に記載なし (未確認のためメテオ化しない)。
      // 総 51F (FAF 52)・着地隙 13F・AC 40F〜。
      uair: { damage: 4, startup: fr(7), active: fr(18), recovery: fr(26), landingLagF: 13, autocancel: [[40, Infinity]], baseKb: 414, growthKb: 4.08, angleDeg: 70, lift: 220, tipFrom: 60, hits: [{ damage: 1.5, tip: 1.5, angleTip: 240, startupF: 7, activeF: 1, fixedKb: 70, tipFixedKb: 25, angleDeg: 120 }, { damage: 1.5, tip: 1.5, angleTip: 240, startupF: 9, activeF: 1, fixedKb: 70, tipFixedKb: 25, angleDeg: 120 }, { damage: 1.5, tip: 1.5, angleTip: 240, startupF: 13, activeF: 1, fixedKb: 70, tipFixedKb: 25, angleDeg: 120 }, { damage: 1.5, tip: 1.5, angleTip: 240, startupF: 17, activeF: 1, fixedKb: 70, tipFixedKb: 25, angleDeg: 120 }, { damage: 4, startupF: 23, activeF: 2, baseKb: 414, growthKb: 4.08, angleDeg: 70 }] },
      // 空下: 序盤 F20-21 12%・80°・BKB 10/KBG 100 / 終盤 F22-26 8%・361°・BKB 30/KBG 100。
      // (C-2906-NEW305: 終盤の KB・角度を kbFalloff/angleFalloff で追加。遅れ 8%・361°・BKB 30/KBG 100 → R.O.B.式 257/3.78。旧は damageFalloff のみで KB・角度が序盤値のままだった)
      // (C-NEW-28: damageFalloff fromF は zoneFrame のため 21。旧 22 は実F23 から 8% になっていた)
      // 空中の中間部位は 11%・280° のメテオ (序盤・終盤とも)。meteorFrames で近似。
      // 総 69F (FAF 70)・着地隙 12F (UFD。KH は 13F)・AC 45F〜。
      dair: { damage: 12, spike: true, meteorFrames: [20, 26], meteorDamage: 11, meteorBaseKb: 213, meteorGrowthKb: 5.4, startup: fr(20), active: fr(7), recovery: fr(42), landingLagF: 12, autocancel: [[45, Infinity]], baseKb: 150, growthKb: 5.29, angleDeg: 80, lift: 60, reach: 34, radius: 38, damageFalloff: [{ damage: 8, fromF: 21 }], kbFalloff: [{ fromF: 21, baseKb: 257, growthKb: 3.78 }], angleFalloff: [{ fromF: 21, angleDeg: 361 }] },
    },
    specials: {
      // 通常必殺: ロボビーム。エンジン: 新 behavior "roboBeam" + 新 ProjectileKind "roboBeam"。
      // 時間経過で自動チャージ (未使用で放置): 未チャージ (近接のみ) → 160F でロボビーム →
      // 860F でスーパーロボビーム。試合開始時のチャージは KH 曰く 300F (意味は未確認。
      // エンジンでは試合開始時 0F からため始める。発射でリセット)。
      // 未チャージ: 近接 7%・361°・BKB 40/KBG 95、判定 F25-27、総 49F (FAF 50)。
      // ロボビーム: 4.5%・60°・BKB 70/KBG 40、判定 F25-43、近接ヒット込み 11.5%。
      // スーパーロボビーム: 15%・45°・BKB 50/KBG 43、判定 F25-66、近接ヒット込み 22%。
      // ビームは貫通する。リコシェ (壁・床で跳ね返る) はエンジンに壁反射の仕組みがなく未実装 (TODO)。
      // 弾速は未確認のためエンジン側で 800px/s を仮置き (TODO)。
      neutral: { name: "ロボビーム", desc: "目からビームを放つ。放置するとスーパーロボビームに強化", behavior: "roboBeam", damage: 7, baseKb: 305, growthKb: 3.23, angleDeg: 361, lift: 60, startup: fr(25), active: fr(3), recovery: fr(21), reach: 34, radius: 26, projectile: "roboBeam" },
      // 横必殺: アームローター。エンジン: 新 behavior "armRotor"。
      // 多段 1.5%・367°・固定KB 40 (再ヒット間隔 5F、F13/18/23/28/33) + 〆 F44 3%・45°・BKB 40/KBG 210。
      // 最小総 85F (FAF 86)。連打で延長し最大総 107F、反射窓も F13-60 まで延長。
      // 反射窓 F13-35 (最小時)。多段ヒットにヒットラグなし・シールドラグあり (本家)。
      side: { name: "アームローター", desc: "腕を回転させて多段ヒット。飛び道具を反射する", behavior: "armRotor", damage: 3, baseKb: 416, growthKb: 3.97, angleDeg: 45, lift: 120, startup: fr(13), active: fr(32), recovery: fr(40), reach: 40, radius: 40, reflectWindow: [13 / 60, 35 / 60], hits: [{ damage: 1.5, startupF: 13, activeF: 1, fixedKb: 40, carry: true, angleDeg: 367 }, { damage: 1.5, startupF: 18, activeF: 1, fixedKb: 40, carry: true, angleDeg: 367 }, { damage: 1.5, startupF: 23, activeF: 1, fixedKb: 40, carry: true, angleDeg: 367 }, { damage: 1.5, startupF: 28, activeF: 1, fixedKb: 40, carry: true, angleDeg: 367 }, { damage: 1.5, startupF: 33, activeF: 1, fixedKb: 40, carry: true, angleDeg: 367 }, { damage: 3, startupF: 44, activeF: 1, baseKb: 416, growthKb: 3.97, angleDeg: 45 }] }, // S-0306-NEW1: 367°段に carry: true (オートリンク運び)。
      // 上必殺: ロボバーナー。エンジン: 新 behavior "roboBurner"。
      // ダメージなし。燃料最大 143F、地上で約 90F (1.5秒) で全回復。使用後に無力化せず、
      // 空中攻撃・空中回避・再使用 (残燃料あり) が可能。地上発動時 F2-4 無敵、F1-24 つかみ無効、F25 から行動可。
      // 上昇速度は未確認のためエンジン側で -500px/s を仮置き (TODO)。
      up: { name: "ロボバーナー", desc: "燃料で空を飛ぶ。燃料切れで落下する", behavior: "roboBurner", damage: 0, baseKb: 0, growthKb: 0, lift: 0, startup: fr(1), active: fr(143), recovery: fr(0), reach: 0, radius: 0 },
      // 下必殺: ジャイロ。エンジン: 新 behavior "gyro" + 新 ProjectileKind "gyro"。
      // 自動チャージ式: 下Bでチャージ開始 (6Fでチャージ状態へ)、もう一度下Bか攻撃ボタンで発射。
      // フルチャージ 92F (ため開始 6F + 92F = 発射まで 98F。UFD)。シールド・ジャンプ・回避・ロールでチャージ中断して温存可。
      // フルチャージ時は自動でキャンセル。発射: 発生 3F (チャージ状態から)・総 36F (UFD。KH の FAF は 43Fで1F差あり)。
      // 発射ダメージ: 未チャージ 7.4% (SmashWiki 6.1–8.7% の中間) / フルチャージ 10.7% (UFD)。
      // 静止中のジャイロ接触 5%。投げアイテム化し相手も拾える。発射速度は未確認のためエンジン側で 700px/s を仮置き (TODO)。
      // KB は UFD の BKB 5–8 / KBG 2–4 から比率法で換算 (無ため baseKb 38/growthKb 0.11、フル 47/0.19。発射時にため量で補間)。
      // 同時に出せるジャイロは1個まで。2個目は失敗モーション (総 61F)。
      down: { name: "ジャイロ", desc: "ためて撃つコマ。拾って投げることもできる", behavior: "gyro", damage: 10.7, baseKb: 38, growthKb: 0.11, angleDeg: 361, lift: 120, startup: fr(3), active: fr(1), recovery: fr(32), reach: 34, radius: 22, projectile: "gyro" }, // C-2906-NEW309: angleDeg 361 を追加。発射時はエンジン (fighterEngine.ts:19551-19563) が angleDeg: 361 を直値指定するため発射経路と一致。近接判定 (active 1F) の本家角度は未確認のため 361° は発射値の流用
    },
  },
};

/** スティーブの素材別ダメージ (本家 STEVE_SPEC §5。UFD/Dragdown)。
    [木, 石, 鉄, ダイヤ, 素手, 金]。エンジン側の attackDefOf がツールの tier から切り替える。
    ここの値は試合中の実ダメージ。CHARACTERS.steve.moves の値は §18 の回帰ガード用の代表値のまま。
    空前・空後・ダッシュは前半|後半の 2 段があり、代表値として空前・空後・ダッシュは
    後半 (強い方) を使う。空前は後半がメテオ 270° (既定の spike)。
    金は「木並み」とする出典もあるが、仕様書 §5 の「金 3.4」を優先する。近似値（未確認）。
    138: 弱・横強・空Nを UFD 通り [3.4, 3.7, 4.0, 4.5, 2.7, 3.4] に訂正
    (旧 [2.7, 3.4, 3.7, 4.0, 2.72, 3.4] は木・石・鉄・ダイヤが 1 段弱かった。MOVE_ASSIGN P0-1)。 */
export const STEVE_TOOL_DAMAGE: Partial<Record<AttackKind, [number, number, number, number, number, number]>> = {
  jab: [3.4, 3.7, 4.0, 4.5, 2.7, 3.4],
  ftilt: [3.4, 3.7, 4.0, 4.5, 2.7, 3.4],
  nair: [3.4, 3.7, 4.0, 4.5, 2.7, 3.4],
  utilt: [6.5, 7.15, 7.8, 8.775, 5.2, 6.5],
  uair: [6.5, 7.15, 7.8, 8.775, 5.2, 6.5],
  dash: [10.4, 11.44, 12.48, 14.04, 8.32, 10.4],
  fsmash: [15.0, 16.5, 18.0, 20.25, 12.0, 15.0],
  fair: [12.0, 13.2, 14.4, 16.2, 9.6, 12.0],
  bair: [13.0, 14.3, 15.6, 17.55, 10.4, 13.0],
};

/** スティーブの素材別「後半」ダメージ (本家 DATA §6a。ダッシュ攻撃のみ後半が別値)。
    STEVE_TOOL_DAMAGE と同じ [木, 石, 鉄, ダイヤ, 素手, 金] の並び。
    前半に対する比率は全素材で 8.4/10.4 = 0.8077 と一定。 */
export const STEVE_TOOL_DAMAGE_LATE: Partial<Record<AttackKind, [number, number, number, number, number, number]>> = {
  dash: [8.4, 9.24, 10.08, 11.34, 6.72, 8.4],
};

/** スティーブの金のツール使用時のフレーム (本家 STEVE_SPEC):
    { startupF, totalF }。エンジン側の attackDefOf が発生・総Fを上書きする
    (recoveryF は totalF − startupF − activeF で再計算する)。 */
export const STEVE_GOLD_FRAMES: Partial<Record<AttackKind, { startupF: number; totalF: number }>> = {
  jab: { startupF: 3, totalF: 14 },
  ftilt: { startupF: 3, totalF: 14 },
  nair: { startupF: 3, totalF: 14 },
  utilt: { startupF: 4, totalF: 12 },
  uair: { startupF: 4, totalF: 11 },
  dash: { startupF: 8, totalF: 28 },
  fsmash: { startupF: 10, totalF: 35 },
  fair: { startupF: 8, totalF: 28 },
  bair: { startupF: 12, totalF: 41 },
};

export const CHARACTER_LIST: CharacterDef[] = [
  CHARACTERS.mario, CHARACTERS.donkeyKong, CHARACTERS.link,
  CHARACTERS.samus, CHARACTERS.yoshi, CHARACTERS.kirby,
  CHARACTERS.fox, CHARACTERS.pikachu, CHARACTERS.falcon,
  CHARACTERS.bowser, CHARACTERS.marth, CHARACTERS.ganondorf,
  CHARACTERS.chrom, CHARACTERS.rob, CHARACTERS.littlemac, CHARACTERS.joker, CHARACTERS.krool, CHARACTERS.steve, CHARACTERS.sephiroth, CHARACTERS.kazuya,
]; // ファイター番号順 (138。SELECT_AUDIT P0-2。本家: 01 マリオ / 02 DK / 03 リンク / 04 サムス / 06 ヨッシー / 07 カービィ / 08 フォックス / 09 ピカチュウ / 12 ファルコン / 16 クッパ / 23 マルス / 26 ガノン / 29 クロム / 45 R.O.B. / 52 リトル・マック / 71 ジョーカー / 72 クルール / 82 スティーブ / 83 セフィロス / 85 カズヤ)

/** シリーズ (セレクト画面のセル表示用。V-C3)。 */
export const CHAR_SERIES: Record<CharacterId, string> = {
  mario: "マリオ", link: "ゼルダ", pikachu: "ポケモン", kirby: "カービィ",
  donkeyKong: "ドンキーコング", fox: "スターフォックス", krool: "ドンキーコング",
  steve: "マインクラフト", kazuya: "鉄拳", bowser: "マリオ", ganondorf: "ゼルダ",
  samus: "メトロイド", falcon: "F-ZERO", yoshi: "ヨッシー", marth: "ファイアーエムブレム", chrom: "ファイアーエムブレム",
  sephiroth: "ファイナルファンタジー",
  littlemac: "パンチアウト!!",
  joker: "ペルソナ",
  rob: "R.O.B.",
};

/** 勝利ポーズの短いラベル (138。RESULTS_REPLAY §B-3。リザルト画面で勝者のポーズ横に表示する。UI 担当が参照)。
    本家の勝利ポーズ (各キャラ 3 種のうち代表的な 1 つ) を短い日本語で。 */
export const VICTORY_POSES: Record<CharacterId, string> = {
  mario: "帽子を投げてキャッチ",
  donkeyKong: "胸をドンドン叩く",
  link: "剣を振って鞘に収める",
  samus: "アームキャノンを構えて立つ",
  yoshi: "くるくる回って喜ぶ",
  kirby: "くるくる踊る",
  fox: "ブラスターを構えてポーズ",
  pikachu: "飛び跳ねて「ピカ!」",
  falcon: "腕を突き出して決めポーズ",
  bowser: "大きく咆哮する",
  marth: "剣を天に掲げる",
  chrom: "剣を2度振って構え「運命を変える!」", // SmashWiki「List of victory poses (SSBU)」左ポーズ。2026-11-21 確認。
  ganondorf: "腕を組んで不敵に笑う",
  krool: "王冠を直して高笑い",
  steve: "剣を振って構える",
  kazuya: "腕を組んでにらむ",
  sephiroth: "片翼を広げて佇む",
  rob: "目を光らせて回転する",
  littlemac: "ドク・ルイスと腕を上げてポーズ", // SmashWiki「List of victory poses (SSBU)」左ポーズ。2026-11-21 確認。
  joker: "モルガナと一緒にポーズ", // SmashWiki「List of victory poses (SSBU)」3種ともモルガナ登場。2026-11-21 確認。
};

export function getCharacter(id: string | undefined): CharacterDef {
  return (id && Object.hasOwn(CHARACTERS, id) ? CHARACTERS[id as CharacterId] : undefined) ?? CHARACTERS.mario;
}

/** しゃがみ時の実効身長係数 (未指定は 0.6 = 描画 POSE_HEIGHT_FACTOR と統一)。 */
export function crouchHeightFactorOf(id: string | undefined): number {
  const c = id && Object.hasOwn(CHARACTERS, id) ? CHARACTERS[id as CharacterId] : undefined;
  return c?.crouchHeightFactor ?? 0.6;
}

/** 旧3段階 (easy/normal/hard) を 1-9 レベルへ対応付ける。 */
export function cpuLevelToNumber(level: "easy" | "normal" | "hard"): number {
  return level === "easy" ? 1 : level === "hard" ? 9 : 5;
}

export function cpuNumberLabel(level: number): string {
  if (level <= 2) return "よわい";
  if (level <= 4) return "ふつう";
  if (level <= 6) return "つよい";
  if (level <= 8) return "とてもつよい";
  return "最強";
}
