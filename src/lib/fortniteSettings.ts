// フォートナイト設定（感度・反転・キー変更）の読み書き・デフォルト定義。
// 操作・設定班（2026-11-25 見回り項目 (10)(11)）が担当。保存先は localStorage。
// FortniteGame.tsx はキーのハードコードではなく、ここから読んだ設定を使う。
// エンジン（fortniteEngine.ts / fortniteTypes.ts）とは独立しており、
// エンジン班が Input / FighterState に aiming・crouchToggle・stamina 等を
// 追加する前でも、コンポーネント側はこのファイルだけで動く。

import type { FortniteLanguage } from "./fortniteI18n";

export const FORTNITE_SETTINGS_KEY = "xcord:fortnite:settings";

/** キー変更できるアクションの一覧。e.code（KeyboardEvent.code）で保持する。 */
export type FortniteActionId =
  | "moveForward"
  | "moveBack"
  | "moveLeft"
  | "moveRight"
  | "jump"
  | "sprint"
  | "autoRun"
  | "crouch"
  | "buildMode"
  | "buildWall"
  | "buildFloor"
  | "buildStair"
  | "buildRoof"
  | "cycleMaterial"
  | "editBuild"
  | "harvest"
  | "reload"
  | "heal"
  | "interact"
  | "dropWeapon"
  | "emote"
  | "joinDance"
  | "spray"
  | "pause"
  | "mute"
  /** マップを開く（B-B7。旧注記では「マップUIがまだ無い」とされていたが
   * FortniteMapOverlay.tsx で実装済みのため、今回からバインド化する）。 */
  | "openMap"
  /** 武器スロット 1〜5（B-B7。従来は予約キーとして割り当て拒否だけだった）。 */
  | "slot1"
  | "slot2"
  | "slot3"
  | "slot4"
  | "slot5"
  /** つるはしスロット（B-B7。6キー）。 */
  | "pickaxeSlot"
  /**
   * 前の武器に戻る（A-11・2026-11-26 Team A。本家の Q＝クイックバー切替に
   * 相当するが、xcord では Q が建築モードのため別キーに割り当てる。
   * 既定は未割り当て（設定で割り当て可）。直前スロットは FortniteGame.tsx が持つ）。
   */
  | "prevWeapon"
  /**
   * 建築エディットのリセット（A-15・2026-11-26 Team A。本家の
   * Reset Building Edit。既定は未割り当て。ホイール上／下への割り当ても可）。
   */
  | "resetEdit"
  /**
   * 車のホーン（B-2・2026-11-27 Team B。運転中に押すとホーンを鳴らす。
   * 既定は Kキー。H は回復・J は武器ドロップで使用中のため空きキーの K を選んだ）。
   */
  | "horn";

/**
 * 1アクションのキー割り当て（A-14・2026-11-26 Team A。本家は
 * 1アクション2キーまで）。primary が主、secondary が副（null＝なし）。
 * 旧セーブは文字列1つ（主として読み込む。移行は loadFortniteSettings 参照）。
 */
export interface FortniteKeyBinding {
  primary: string;
  secondary: string | null;
}

export type FortniteKeyBindings = Record<FortniteActionId, FortniteKeyBinding>;

/** 割り当ての主キーを作る（既定値の記述用）。 */
export function keyBinding(primary: string, secondary: string | null = null): FortniteKeyBinding {
  return { primary, secondary };
}

/** バインディングに含まれるコード一覧（主＋副。未割り当ての "" は除く）。 */
export function bindingCodes(b: FortniteKeyBinding | undefined | null): string[] {
  if (!b) return [];
  const out: string[] = [];
  if (b.primary) out.push(b.primary);
  if (b.secondary) out.push(b.secondary);
  return out;
}

/** バインディングがそのコードに割り当てられているか（主・副のどちらか）。 */
export function bindingHas(b: FortniteKeyBinding | undefined | null, code: string): boolean {
  return bindingCodes(b).includes(code);
}

/** keys のアクションがそのコードに割り当てられているか（主・副のどちらか）。 */
export function actionHasCode(
  keys: FortniteKeyBindings,
  id: FortniteActionId,
  code: string,
): boolean {
  return bindingHas(keys[id], code);
}

/** アクションの主キー（未割り当てなら ""）。表示・比較用。 */
export function primaryCode(keys: FortniteKeyBindings, id: FortniteActionId): string {
  return keys[id]?.primary ?? "";
}

/** バインディングの表示名（主＋副。副があれば「主 / 副」）。 */
export function keyLabelForBinding(b: FortniteKeyBinding | undefined | null): string {
  if (!b) return "未割り当て";
  const codes = bindingCodes(b);
  if (codes.length === 0) return "未割り当て";
  return codes.map((c) => keyLabel(c)).join(" / ");
}

export interface FortniteVolumeSettings {
  /** マスター音量 0..1（0.5 の基準ゲインに掛ける）。 */
  master: number;
  /** 音楽（ロビーBGM・エモート音楽）音量 0..1。 */
  music: number;
  /** 効果音音量 0..1。 */
  sfx: number;
}

/** 音質（2026-11-26 2330 #13。本家の「Sound Quality」Low／High）。 */
export type FortniteSoundQuality = "low" | "high";

export type FortniteColorBlindMode = "off" | "deuteranope" | "protanope" | "tritanope";
export const FORTNITE_COLOR_BLIND_MODES: { id: FortniteColorBlindMode; label: string }[] = [
  { id: "off", label: "オフ" },
  { id: "deuteranope", label: "Deuteranope（緑色覚異常）" },
  { id: "protanope", label: "Protanope（赤色覚異常）" },
  { id: "tritanope", label: "Tritanope（青色覚異常）" },
];
/** HUD 要素の個別表示切替（B-B4）。 */
export interface FortniteHudToggles {
  health: boolean;
  resources: boolean;
  minimap: boolean;
  quickbar: boolean;
  targetInfo: boolean;
  killfeed: boolean;
}
export const DEFAULT_HUD_TOGGLES: FortniteHudToggles = {
  health: true,
  resources: true,
  minimap: true,
  quickbar: true,
  targetInfo: true,
  killfeed: true,
};
export type FortniteDamageNumbersMode = "cumulative" | "list" | "off";
export type FortniteReticleDamageFeedback = "hit-icons" | "hit" | "off";
export type FortniteFpsLimit = 0 | 30 | 60 | 120 | 144;
export const FORTNITE_FPS_LIMITS: FortniteFpsLimit[] = [0, 30, 60, 120, 144];

export interface FortniteSettings {
  /**
   * マウス感度 X（0.1〜10倍。基準 BASE_SENS_RAD_PER_PX に掛ける。
   * 本家の旧スケール 0.1〜10.0 と同じ範囲。マウス Team A 2026-11-26 で
   * 0.5〜2倍から拡大。旧範囲では本家プロ相当（X/Y 6〜8% ≒ 0.2〜0.3倍）が
   * 下限 0.5倍の下で設定できなかった）。
   */
  sensX: number;
  /** マウス感度 Y（0.1〜10倍。X とは独立。本家も X/Y は別設定）。 */
  sensY: number;
  /**
   * ADS（右クリック照準）中の感度倍率（0.1〜2倍）。
   * 本家の「Targeting Sensitivity」と同じく腰だめ感度への倍率で、別設定。
   * 本家のプロは 40〜50%、既定は 100%。こちらは既定 0.5倍のまま
   * （ADS は FOV 70→55 に狭まるため画面上の速さは約 1.27倍になり、
   * 0.5倍だと画面上は腰だめの約 0.64倍で、プロの体感に近い）。
   */
  adsSensMult: number;
  /**
   * スコープ感度倍率（0702 #6。本家の「Scope Sensitivity」）。
   * スコープ付き武器の ADS 中だけこちらを使う（0.1〜2倍）。
   * 既定 0.25（推定値：スコープ FOV 20 は ADS 55 の約 0.36 倍なので、
   * 同じマウス移動量で同じ画面上の移動量になるよう ADS 既定 0.5 より低くした）。
   */
  scopeSensMult: number;
  /**
   * 建築モード感度倍率（A-5・2026-11-26 Team A。本家の
   * Build Mode Sensitivity Multiplier。既定 1.0倍・範囲 0.1〜5.0倍。
   * 建築モード中のマウス視点に掛ける。Epic 公式の既定も 1x・最大 5x）。
   */
  buildSensMult: number;
  /**
   * エディットモード感度倍率（A-5。同上。本家の Edit Mode Sensitivity
   * Multiplier に相当。エディット中のマウス視点に掛ける）。
   */
  editSensMult: number;
  /**
   * 生入力（Team B 2026-11-26。本家の「Raw Input」に相当）。
   * オン（既定）のときポインターロック取得時に unadjustedMovement:true を
   * 要求し、OS のポインター加速を切った生の movementX を受け取る。
   * オフのときは従来通り OS 加速込みの movementX になる。
   * 未対応ブラウザ（Firefox 等）では自動で通常ロックにフォールバックする。
   */
  rawInput: boolean;
  /** X 軸（左右）の反転。 */
  invertX: boolean;
  /** Y 軸（上下）の反転。 */
  invertY: boolean;
  /** 音量（マスター／音楽／効果音。0..1）。 */
  volume: FortniteVolumeSettings;
  /**
   * 挑発エモートの表示（2026-11-26 2330 #9。本家の「See Confrontational Emotes」）。
   * 既定オン（true＝表示する。本家と同じ既定）。オフにすると他プレイヤー・
   * ボットの挑発エモート（爆笑・挑発ポーズ）が表示されなくなる。
   * 判定は fortniteEmotes.ts の isConfrontationalEmoteHidden() が行う。
   */
  seeConfrontationalEmotes: boolean;
  /**
   * 音質（2026-11-26 2330 #13。本家の「Sound Quality」）。
   * 既定 "high"（現行の音のまま）。"low" にするとシンセの同時発音数と
   * 残響を減らして負荷を下げる（soundQualityMaxSynthVoices()・
   * soundQualityReverbEnabled() を参照）。弱いPC向け。
   */
  soundQuality: FortniteSoundQuality;
  /**
   * バックグラウンド音声（2026-11-26 2330 #13。本家の「Background Audio」）。
   * 既定オン（true＝タブが非表示でも音楽を続ける）。オフにするとタブが
   * 非表示の間は音楽を止める。判定は shouldContinueBackgroundAudio()。
   */
  backgroundAudio: boolean;
  /** アクション -> e.code。 */
  keys: FortniteKeyBindings;
  /**
   * 武器の自動拾得（1502項目7。本家の「Auto Pick Up Weapons」）。
   * 既定オフ（本家と同じ）。オンにすると武器も半径2.5mで自動拾得する。
   * 弾薬・回復・素材の自動拾得は常時オン。
   */
  autoPickupWeapons: boolean;
  /**
   * 音の可視化（1902 #9。本家の「Visualize Sound Effects」）。
   * 既定オフ（本家と同じ）。オンにすると足音・銃声・宝箱・ストーム警告を
   * クロスヘア周りの方向アイコンで表示する。
   */
  visualizeSoundEffects: boolean;
  /**
   * ターボ建築（2102 #1。本家の「Turbo Building」）。
   * 既定オン（本家と同じ）。オンにすると建築モードで左クリックを
   * 押し続けるだけで連続設置できる。オフにすると1クリック1ピース。
   */
  turboBuilding: boolean;
  /**
   * しゃがみトグル（2102 #2。本家の「Toggle Crouch」）。
   * 既定オフ＝長押し（本家の既定と同じ）。オンにすると1回押すごとに
   * しゃがみ／立ちの切替になる。
   */
  toggleCrouch: boolean;
  /**
   * 照準トグル（2102 #2。本家の「Toggle Targeting」）。
   * 既定オフ＝右クリック長押し（本家の既定と同じ）。オンにすると
   * 右クリック1回ごとに照準のオン／オフが切り替わる。
   */
  toggleTargeting: boolean;
  /**
   * ADS中の危険マーカー（2102 #4。本家の「Mark Danger When Targeting」）。
   * 既定オン（本家の推奨と同じ）。オンにすると照準中に置いたマーカーが
   * 位置マーカーではなく危険マーカー（赤）になる。
   */
  markDangerWhenTargeting: boolean;
  /**
   * 素材切れの自動切替（0702 #7。本家の「Auto Material Change」）。
   * 既定オン（本家の推奨設定と同じ）。オンにすると使っている素材が
   * 切れたときに在庫のある次の素材（木→レンガ→金属の循環順）へ自動で
   * 切り替わり、ターボ建築も途切れない。オフにすると素材切れで建築が止まる。
   */
  autoMaterialChange: boolean;
  /**
   * 常時ダッシュ（0702 #3。本家の「Sprint By Default」）。
   * 既定オフ（本家の既定と同じ）。オンにすると既定の移動がダッシュになり、
   * ダッシュキーを押している間だけ歩行になる。
   */
  sprintByDefault: boolean;
  /**
   * ダッシュトグル（0702 #3。本家の「Toggle Sprint」）。
   * 既定オフ＝長押し（本家の既定と同じ）。オンにするとダッシュキーを
   * 1回押すごとにダッシュのオン／オフが切り替わる。
   */
  toggleSprint: boolean;
  /**
   * エディットの自動確定（0702 #4b。本家の「Auto Confirm Edits」。
   * v24.30 で「Confirm Edit on Release」に置き換わった後継設定）。
   * 既定オフ（本家の既定と同じ）。オンにすると、エディット中に狙った
   * タイルが決まった瞬間に確定する（左クリック確定が不要になる）。
   */
  autoConfirmEdits: boolean;
  /**
   * 離したら確定（0702 #4b。本家の「Confirm Edit on Release」）。
   * 既定オフ（本家の既定と同じ）。オンにすると、エディット中の左クリックは
   * 押したときではなく離したときに確定する。オフのときは押した瞬間に確定する。
   * autoConfirmEdits と両方オンのときは autoConfirmEdits を優先する。
   */
  confirmEditOnRelease: boolean;
  /**
   * ドアの自動開放（0702 #8。本家の「Open doors automatically」）。
   * 既定オン（本家の推奨設定と同じ）。オンにすると、閉じたドアに
   * 近づいただけでドアが自動で開く。オフのときは Eキーでの開閉だけになる。
   * ボットは詰まり防止のため設定に関わらず自動で開ける。
   */
  openDoorsAutomatically: boolean;
  /**
   * ゆっくり歩き（1702 #9。本家の「Force Jog」）。
   * 既定オフ（本家と同じくオプトイン。Wiki「Movement」の Jogging 節：
   * 「Jogging is enabled with the "Force Jog" setting」）。
   * オンにするとプレイヤーの移動がジョグ（2m/s）になり、ダッシュしなく
   * なる。足音を立てずにゆっくり動きたいとき用。ボットには適用しない。
   */
  forceJog: boolean;
  /**
   * ダッシュでリロードをキャンセルする（A-12・2026-11-26 Team A。本家の
   * 「Sprint Cancels Reloading」。既定オフ（本家の既定値は未確認のため、
   * 従来の挙動＝リロードが最後まで進む、を既定に残す）。オンのとき
   * ダッシュ開始で現在スロットのリロードをクリアする）。
   */
  sprintCancelsReloading: boolean;
  /**
   * 斜め移動の角度（1702 #9。本家の「Custom Diagonal Movement」）。
   * 既定 45°（Fortnite Wiki「Movement」：
   * 「For Keyboard players the diagonal movement is limited to 45 degrees
   * by default, but can be changed in the game settings」）。
   * 1〜89°。W+D などの斜め入力の向きを前方向からこの角度にする。
   * 前・後・左・右だけの入力は変わらない。ボットには適用しない。
   */
  diagonalAngleDeg: number;
  /** 言語（B-B1。既定は日本語。翻訳テーブルは fortniteI18n.ts）。 */
  language: FortniteLanguage;
  /** FPS上限（B-B2。0＝無制限。描画側の反映は FortniteGame.tsx への編集仕様書）。 */
  fpsLimit: FortniteFpsLimit;
  /** FPS表示（B-B2。オンにすると画面隅にFPSを出す。反映は編集仕様書）。 */
  showFps: boolean;
  /** アンチエイリアス（B-B2。既定オン。低画質では描画側がオフにする。反映は編集仕様書）。 */
  antialias: boolean;
  /** 解像度スケール 0.5〜1（B-B2。1＝フル解像度。学校のゴミPC向けに下げられる。反映は編集仕様書）。 */
  resolutionScale: number;
  /** 明るさ 0.5〜1.5（B-B2／B-B3。既定 1。反映は編集仕様書）。 */
  brightness: number;
  /** モーションブラー（B-B2。既定オフ。描画側のポストプロセスが必要なため
   * 今回は設定項目のみで、反映は次回以降。報告書参照）。 */
  motionBlur: boolean;
  /** 色覚モード（B-B3。本家の Color Blind Mode。既定オフ）。 */
  colorBlindMode: FortniteColorBlindMode;
  /** 色覚モードの強度 0〜10（B-B3。本家の Color Blind Strength。既定 5）。 */
  colorBlindStrength: number;
  /** UIコントラスト 0.5〜1.5（B-B3。既定 1。反映は編集仕様書）。 */
  uiContrast: number;
  /** HUDスケール 50〜150%（B-B4。既定 100。反映は編集仕様書）。 */
  hudScale: number;
  /** HUD要素の個別表示切替（B-B4。反映は編集仕様書）。 */
  hudToggles: FortniteHudToggles;
  /** ダメージ数字の表示方式（B-C7。表示自体は 0502 #13 の対応範囲のため今回は設定項目だけ）。 */
  damageNumbers: FortniteDamageNumbersMode;
  /** レティクルのダメージ表示（B-C7。同上）。 */
  reticleDamageFeedback: FortniteReticleDamageFeedback;
  /** ダメージ数字の大きさ 50〜150%（B-C7。同上）。 */
  damageNumbersScale: number;
  /** 3Dヘッドフォン（B-B8。立体音響。既定オフ。反映はオーディオ班の次回対応）。 */
  headphones3d: boolean;
  /** 字幕を表示（B-B8。既定オフ。表示文言の対応は次回以降）。 */
  subtitles: boolean;
  /** ゲームパッドの視点感度 0.1〜3倍（B-B7。既定 1。反映は編集仕様書）。 */
  padLookSens: number;
  /**
   * ゲームパッドのデッドゾーン（左スティック。A-16・2026-11-26 Team A。
   * 既定 0.06＝ガイド類の推奨 5〜7% に合わせた。旧 padDeadzone（0.18 固定）
   * は廃止し、左右スティック別にした。旧セーブの padDeadzone は両方へ移行する）。
   */
  padDeadzoneLeft: number;
  /**
   * ゲームパッドのデッドゾーン（右スティック。A-16。既定 0.10＝推奨 9〜11%。
   * 左より広いのは視点スティックの微振動を拾わないため）。
   */
  padDeadzoneRight: number;
  /**
   * タッチの仮想ジョイスティックのダッシュしきい値（A-16。0.5〜0.99。
   * 既定 0.92＝従来の固定値と同じ。倒し具合がこの値を超えたらダッシュ）。
   */
  touchDashThreshold: number;
}

export interface FortniteActionDef {
  id: FortniteActionId;
  label: string;
  category: "移動" | "戦闘" | "建築" | "乗り物" | "その他";
  /** 設定UIにだけ出す補足（未実装の機能など）。 */
  note?: string;
}

/** キー変更 UI に出すアクション定義（表示順＝この配列の順）。 */
export const FORTNITE_ACTIONS: FortniteActionDef[] = [
  { id: "moveForward", label: "前に進む", category: "移動" },
  { id: "moveBack", label: "後ろに進む", category: "移動" },
  { id: "moveLeft", label: "左に進む", category: "移動" },
  { id: "moveRight", label: "右に進む", category: "移動" },
  { id: "jump", label: "ジャンプ / 降下", category: "移動" },
  { id: "sprint", label: "ダッシュ", category: "移動" },
  {
    id: "autoRun",
    label: "オートラン（トグル）",
    category: "移動",
    note: "本家PCの既定は「=」キー。Shiftを押し続けずに走り続ける（1102 #12）。もう一度押すと解除。",
  },
  { id: "crouch", label: "しゃがみ", category: "移動", note: "長押し（既定）かトグルかは「操作」設定の「しゃがみトグル」で切り替えられます（2102 #2。本家の既定は長押し）。" },
  { id: "reload", label: "リロード", category: "戦闘" },
  { id: "harvest", label: "つるはし / 収穫", category: "戦闘" },
  { id: "heal", label: "回復", category: "戦闘" },
  {
    id: "interact",
    label: "インタラクト（使う）",
    category: "戦闘",
    note: "Eキー長押しで宝箱などを開ける（2026-11-25 第2弾の前提条件P6で追加。宝箱の開封への接続は次フェーズ）。タップで近くの武器を拾う（1502項目7）。",
  },
  {
    id: "dropWeapon",
    label: "武器をドロップ",
    category: "戦闘",
    note: "現在の武器を地面に落とす（1502項目8）。インベントリ（Tab／I）からも落とせる。",
  },
  {
    id: "emote",
    label: "エモート",
    category: "戦闘",
    note: "Bキーでホイールを開き、試合中にエモートを使えます。トラバーサルエモート（ダンスパーティー・フロスダンス）は踊りながら移動できます。",
  },
  {
    id: "joinDance",
    label: "一緒に踊る（シンクロ参加）",
    category: "戦闘",
    note: "近くで味方ボットが踊っているときに押すと、同じダンスに途中から参加します（1902 #2）。",
  },
  {
    id: "spray",
    label: "スプレーを使う",
    category: "戦闘",
    note: "地面に装備中のスプレーを貼ります（2026-11-26 0502 #3）。3秒のクールダウンあり。貼れるのは地上にいるときだけ。",
  },
  { id: "buildMode", label: "建築モード切替", category: "建築" },
  { id: "buildWall", label: "建築：壁", category: "建築" },
  { id: "buildFloor", label: "建築：床", category: "建築" },
  { id: "buildStair", label: "建築：階段", category: "建築" },
  { id: "buildRoof", label: "建築：屋根", category: "建築" },
  { id: "cycleMaterial", label: "素材切替", category: "建築" },
  {
    id: "editBuild",
    label: "建築エディット",
    category: "建築",
    note: "Gキー。1回目で狙った自分の壁をエディット状態に入り、2回目で穴の開閉を適用する（2026-11-25 第2弾の前提条件P1で追加）。エディット中は撃てない。",
  },
  { id: "pause", label: "ポーズ", category: "その他" },
  { id: "mute", label: "ミュート切替", category: "その他" },
  {
    id: "openMap",
    label: "マップを開く",
    category: "その他",
    note: "Mキー。全体マップ（FortniteMapOverlay）を開く。旧注記では「マップUIがまだ無い」とされていたが、実装済みのため今回から変更できる。",
  },
  { id: "slot1", label: "武器スロット 1", category: "戦闘" },
  { id: "slot2", label: "武器スロット 2", category: "戦闘" },
  { id: "slot3", label: "武器スロット 3", category: "戦闘" },
  { id: "slot4", label: "武器スロット 4", category: "戦闘" },
  { id: "slot5", label: "武器スロット 5", category: "戦闘" },
  { id: "pickaxeSlot", label: "つるはしスロット", category: "戦闘" },
  {
    id: "prevWeapon",
    label: "前の武器に戻る",
    category: "戦闘",
    note: "直前に持っていた武器へ戻る（A-11。本家の Q＝クイックバー切替に相当するが、xcord では Q が建築モードのため別キーに割り当てる。既定は未割り当て。設定で割り当ててください）。",
  },
  {
    id: "resetEdit",
    label: "建築エディットのリセット",
    category: "建築",
    note: "エディット中の壁の穴を元に戻す（A-15。本家の Reset Building Edit。ホイール上／下への割り当ても可。プロの割り当て例はホイール下。既定は未割り当て）。",
  },
  {
    id: "horn",
    label: "車のホーン",
    category: "乗り物",
    note: "Kキー。車の運転中に押すとホーンを鳴らす（B-2・2026-11-27 Team B）。設定で変更可。",
  },
];

/**
 * デフォルト配置（2026-11-25 エモート・音班で本家寄りに見直し）。
 * エモートは本家と同じ B キー（progameguides / gamingpicked）。
 * 素材切替は B から N キーへ移した（B との競合整理。N は未使用だった）。
 * E（使う／インタラクト）は 2026-11-25 第2弾の前提条件P6で追加。
 * G（建築編集）は 2026-11-25 第2弾の前提条件P1で追加。
 * ミュートは 2026-11-26 1702 #1 で KeyN から KeyO へ移した
 * （KeyN は素材切替と二重割り当てだった。M はマップで使用中、
 * I はインベントリ、H は回復のため、空きキーの O を選んだ）。
 * M（マップ）は 2026-11-26 2330-controls で openMap としてバインド化した
 * （マップUIは FortniteMapOverlay.tsx で実装済みで、旧注記は古かった）。
 * 武器スロット 1〜6 も slot1〜slot5・pickaxeSlot としてバインド化した。
 * ホーンは 2026-11-27 Team B（B-2）で K キーに割り当てた
 * （H は回復・J は武器ドロップのため、空きキーの K を選んだ）。
 */
export const DEFAULT_FORTNITE_SETTINGS: FortniteSettings = {
  sensX: 1,
  sensY: 1,
  adsSensMult: 0.5,
  scopeSensMult: 0.25,
  buildSensMult: 1,
  editSensMult: 1,
  rawInput: true,
  invertX: false,
  invertY: false,
  autoPickupWeapons: false,
  visualizeSoundEffects: false,
  turboBuilding: true,
  toggleCrouch: false,
  toggleTargeting: false,
  markDangerWhenTargeting: true,
  autoMaterialChange: true,
  sprintByDefault: false,
  toggleSprint: false,
  sprintCancelsReloading: false,
  autoConfirmEdits: false,
  confirmEditOnRelease: false,
  openDoorsAutomatically: true,
  forceJog: false,
  diagonalAngleDeg: 45,
  language: "ja",
  fpsLimit: 0,
  showFps: false,
  antialias: true,
  resolutionScale: 1,
  brightness: 1,
  motionBlur: false,
  colorBlindMode: "off",
  colorBlindStrength: 5,
  uiContrast: 1,
  hudScale: 100,
  hudToggles: { ...DEFAULT_HUD_TOGGLES },
  damageNumbers: "cumulative",
  reticleDamageFeedback: "hit-icons",
  damageNumbersScale: 100,
  headphones3d: false,
  subtitles: false,
  padLookSens: 1,
  padDeadzoneLeft: 0.06,
  padDeadzoneRight: 0.1,
  touchDashThreshold: 0.92,
  seeConfrontationalEmotes: true,
  soundQuality: "high",
  backgroundAudio: true,
  volume: { master: 1, music: 0.8, sfx: 1 },
  keys: {
    moveForward: keyBinding("KeyW"),
    moveBack: keyBinding("KeyS"),
    moveLeft: keyBinding("KeyA"),
    moveRight: keyBinding("KeyD"),
    jump: keyBinding("Space"),
    sprint: keyBinding("ShiftLeft"),
    autoRun: keyBinding("Equal"),
    crouch: keyBinding("ControlLeft"),
    buildMode: keyBinding("KeyQ"),
    buildWall: keyBinding("KeyZ"),
    buildFloor: keyBinding("KeyX"),
    buildStair: keyBinding("KeyC"),
    buildRoof: keyBinding("KeyV"),
    cycleMaterial: keyBinding("KeyN"),
    editBuild: keyBinding("KeyG"),
    harvest: keyBinding("KeyF"),
    reload: keyBinding("KeyR"),
    heal: keyBinding("KeyH"),
    interact: keyBinding("KeyE"),
    dropWeapon: keyBinding("KeyJ"),
    emote: keyBinding("KeyB"),
    joinDance: keyBinding("KeyT"),
    spray: keyBinding("KeyY"),
    pause: keyBinding("Escape"),
    mute: keyBinding("KeyO"),
    openMap: keyBinding("KeyM"),
    slot1: keyBinding("Digit1"),
    slot2: keyBinding("Digit2"),
    slot3: keyBinding("Digit3"),
    slot4: keyBinding("Digit4"),
    slot5: keyBinding("Digit5"),
    pickaxeSlot: keyBinding("Digit6"),
    prevWeapon: keyBinding(""),
    resetEdit: keyBinding(""),
    horn: keyBinding("KeyK"),
  },
};

/** 武器スロット切替（1〜6キー）はキー変更の対象外。予約済みとして拒否する。 */
export const RESERVED_SLOT_KEYS = ["Digit1", "Digit2", "Digit3", "Digit4", "Digit5", "Digit6"];

/**
 * 基本感度の範囲（マウス Team A 2026-11-26：0.5〜2倍 → 0.1〜10倍へ拡大。
 * 本家の旧スケール 0.1〜10.0 と同じ。既定 1.0倍は 360°回転に 2513px
 * （800DPIで約 8.0cm）で、本家 X感度既定 28%（約 8.6cm/360°）に近い速さ。
 * 旧保存値（0.5〜2倍）は新範囲の内側なのでそのまま有効。
 */
export const SENS_MIN = 0.1;
export const SENS_MAX = 10;
export const ADS_SENS_MIN = 0.1;
export const ADS_SENS_MAX = 2;
/** 解像度スケールの範囲（B-B2。0.5〜1）。 */
export const RESOLUTION_SCALE_MIN = 0.5;
export const RESOLUTION_SCALE_MAX = 1;
/** 明るさの範囲（B-B2／B-B3。0.5〜1.5）。 */
export const BRIGHTNESS_MIN = 0.5;
export const BRIGHTNESS_MAX = 1.5;
/** UIコントラストの範囲（B-B3。0.5〜1.5）。 */
export const UI_CONTRAST_MIN = 0.5;
export const UI_CONTRAST_MAX = 1.5;
/** 色覚モードの強度の範囲（B-B3。0〜10）。 */
export const COLOR_BLIND_STRENGTH_MIN = 0;
export const COLOR_BLIND_STRENGTH_MAX = 10;
/** HUDスケールの範囲（B-B4。50〜150%）。 */
export const HUD_SCALE_MIN = 50;
export const HUD_SCALE_MAX = 150;
/** ダメージ数字の大きさの範囲（B-C7。50〜150%）。 */
export const DAMAGE_NUMBERS_SCALE_MIN = 50;
export const DAMAGE_NUMBERS_SCALE_MAX = 150;
/** ゲームパッドの視点感度の範囲（B-B7。0.1〜3倍）。 */
export const PAD_LOOK_SENS_MIN = 0.1;
export const PAD_LOOK_SENS_MAX = 3;
/** ゲームパッドのデッドゾーンの範囲（A-16。0〜0.3。左・右スティック共通の範囲）。 */
export const PAD_DEADZONE_MIN = 0;
export const PAD_DEADZONE_MAX = 0.3;
/** タッチの仮想ジョイスティックのダッシュしきい値の範囲（A-16。0.5〜0.99）。 */
export const TOUCH_DASH_THRESHOLD_MIN = 0.5;
export const TOUCH_DASH_THRESHOLD_MAX = 0.99;
/** パッドの視点の最大角速度（rad/秒。A-16。従来の固定 2.2 を基準値にした）。 */
export const PAD_LOOK_BASE_RAD_PER_SEC = 2.2;
/** タッチの視点スワイプの基準感度（rad/px。A-16。従来の固定 0.005）。 */
export const TOUCH_LOOK_BASE_RAD_PER_PX = 0.005;
/** 武器スロットのアクション id（B-B7。予約キー Digit1〜6 の割り当て拒否から除外する用）。 */
export const SLOT_ACTION_IDS: FortniteActionId[] = ["slot1", "slot2", "slot3", "slot4", "slot5", "pickaxeSlot"];

/** スコープ感度倍率の範囲（ADS 感度と同じ 0.1〜2倍。0702 #6）。 */
export const SCOPE_SENS_MIN = ADS_SENS_MIN;
export const SCOPE_SENS_MAX = ADS_SENS_MAX;
/** 建築・エディット感度倍率の範囲（A-5。Epic 公式：最小 0.1x・既定 1x・最大 5x）。 */
export const BUILD_SENS_MIN = 0.1;
export const BUILD_SENS_MAX = 5;
export const EDIT_SENS_MIN = 0.1;
export const EDIT_SENS_MAX = 5;

/**
 * 斜め移動の角度の範囲（1702 #9。本家の「Custom Diagonal Movement」）。
 * 既定 45°。0°・90°は前進・横移動そのものになるため、幾何学的に
 * 意味のある 1〜89°に制限する（本家の設定範囲の出典は未確認のため、
 * 範囲は幾何学上の制限であり本家の値ではない）。
 */
export const DIAGONAL_ANGLE_MIN = 1;
export const DIAGONAL_ANGLE_MAX = 89;

/**
 * マウス感度の基準値（rad/px）。FortniteGame.tsx の BASE_SENS をこちらへ移した
 * （マウス Team A 2026-11-26。設定・UI・プローブで共通の真実の源にするため）。
 * 感度 1.0倍で 360°回転に 2π/0.0025 ≒ 2513px。800DPI のマウスでは約 8.0cm/360°で、
 * 本家 X感度既定 28%（約 8.6cm/360°）に近い。
 */
export const BASE_SENS_RAD_PER_PX = 0.0025;

/**
 * マウス移動量 → 視点回転量の純粋関数（マウス Team A 2026-11-26。
 * FortniteGame.tsx の onMouseMove が使うものと同じ写像。プローブからも直接呼べる）。
 * 写像は完全リニア（加速・減速なし。本家と同じくマウス加速なし）。
 * 戻り値は yaw/pitch へ加える rad（yaw は左回りが正のため movementX に - を付ける。
 * pitch はクランプ（±PITCH_LIMIT）を呼出側で行う）。
 */
export function mouseLookDelta(
  s: Pick<
    FortniteSettings,
    | "sensX"
    | "sensY"
    | "adsSensMult"
    | "scopeSensMult"
    | "buildSensMult"
    | "editSensMult"
    | "invertX"
    | "invertY"
  >,
  aiming: boolean,
  scoped: boolean,
  movementX: number,
  movementY: number,
  mode?: { buildMode?: boolean; editing?: boolean },
): { yawDelta: number; pitchDelta: number } {
  const mult =
    aimingSensMult(s, aiming, scoped) *
    (mode?.editing === true
      ? s.editSensMult
      : mode?.buildMode === true
        ? s.buildSensMult
        : 1);
  return {
    yawDelta: -movementX * BASE_SENS_RAD_PER_PX * s.sensX * mult * (s.invertX ? -1 : 1),
    pitchDelta: -movementY * BASE_SENS_RAD_PER_PX * s.sensY * mult * (s.invertY ? -1 : 1),
  };
}

/**
 * ゲームパッドの視点の角速度（rad/秒。A-16・2026-11-26 Team A）。
 * 基準 2.2rad/秒 × padLookSens × ADS/スコープ倍率（aimingSensMult）。
 * 従来は 2.2 固定で感度・ADS倍率を一切無視していた。
 * プローブからも直接呼べる。呼出側はスティック入力（-1..1）を掛ける。
 */
export function padLookSpeedRadPerSec(
  s: Pick<FortniteSettings, "padLookSens" | "adsSensMult" | "scopeSensMult">,
  aiming: boolean,
  scoped: boolean,
): number {
  return PAD_LOOK_BASE_RAD_PER_SEC * s.padLookSens * aimingSensMult(s, aiming, scoped);
}

/**
 * タッチの視点スワイプ → 視点回転量（A-16）。マウスの mouseLookDelta と
 * 同じ写像（ADS・スコープ倍率を通す。従来は sensX/sensY だけで ADS・
 * スコープ倍率を無視していた）。戻り値は yaw/pitch へ加える rad。
 */
export function touchLookDelta(
  s: Pick<
    FortniteSettings,
    "sensX" | "sensY" | "adsSensMult" | "scopeSensMult" | "invertX" | "invertY"
  >,
  aiming: boolean,
  scoped: boolean,
  dx: number,
  dy: number,
): { yawDelta: number; pitchDelta: number } {
  const mult = aimingSensMult(s, aiming, scoped);
  return {
    yawDelta: -dx * TOUCH_LOOK_BASE_RAD_PER_PX * s.sensX * mult * (s.invertX ? -1 : 1),
    pitchDelta: -dy * TOUCH_LOOK_BASE_RAD_PER_PX * s.sensY * mult * (s.invertY ? -1 : 1),
  };
}

/** 感度 sens（倍）で 360°回転するのに必要なマウス移動量（px）。設定UIの目安表示用。 */
export function pxPerFullTurn(sens: number): number {
  if (!(sens > 0)) return Number.POSITIVE_INFINITY;
  return (2 * Math.PI) / (BASE_SENS_RAD_PER_PX * sens);
}

/**
 * ポインターロック再取得直後の視点暴走防止（2026-11-26 マウスC＋A-6）。
 * - POINTER_LOCK_SETTLE_MS: ロック取得からこの時間以内の mousemove は捨てる。
 *   A-6（2026-11-26 Team A）で 100ms → 50ms に短縮した。ロック取得時に
 *   マウス位置の基準をリセットする（FortniteGame.tsx の onLockChange が
 *   lastMousePosRef を捨てる）ため、蓄積分の視点ジャンプは 50ms でも防げる。
 *   Esc→再ロック時など、ロック外れ中に動かしたマウス分が取得直後の
 *   最初のイベントに載って視点が跳ぶのを防ぐ（Chrome で再現する既知の挙動）。
 * - MOUSE_DELTA_CLAMP_PX: 1回の mousemove で受け付ける movement 上限。
 *   ロック外れ中の蓄積などで数千pxの巨大な delta が1イベントに載ったときの
 *   視点の暴走を抑える。既定感度 1倍では 2000px のスパイクが 5.00rad（286°）
 *   になるところを 250px → 0.625rad（36°）に抑える。感度 10倍では
 *   250px でも 6.25rad になるが、251px で 360°回る設定自体がそういう
 *   設定のため、クランプは「異常な1発」を「通常の速いフリック相当」に
 *   落とすことが目的。通常プレイの 1イベントは数px〜数十pxなので体感に影響しない。
 */
export const POINTER_LOCK_SETTLE_MS = 50;
export const MOUSE_DELTA_CLAMP_PX = 250;

/** mousemove の movement を ±MOUSE_DELTA_CLAMP_PX に収める純粋関数（2026-11-26 マウスC）。 */
export function clampMouseDelta(
  movementX: number,
  movementY: number,
): { x: number; y: number } {
  const c = (v: number): number =>
    Math.max(-MOUSE_DELTA_CLAMP_PX, Math.min(MOUSE_DELTA_CLAMP_PX, v));
  return { x: c(movementX), y: c(movementY) };
}

/**
 * 照準中の実効感度倍率（0702 #6）。照準中でなければ 1。
 * スコープ付き武器の ADS 中は scopeSensMult、それ以外の ADS 中は adsSensMult。
 */
export function aimingSensMult(
  s: Pick<FortniteSettings, "adsSensMult" | "scopeSensMult">,
  aiming: boolean,
  scoped: boolean,
): number {
  if (!aiming) return 1;
  return scoped ? s.scopeSensMult : s.adsSensMult;
}

/**
 * ダッシュのレベル入力を決める純粋関数（0702 #3。
 * FortniteGame.tsx の入力組立が使う。プローブからも直接呼べる）。
 *
 * - 既定（両方オフ）：Shift 長押し中だけダッシュ。
 * - sprintByDefault オン：既定でダッシュ。Shift（・パッド・タッチの
 *   ダッシュ要求）を押している間だけ歩行になる。
 * - toggleSprint オン：キーボードのダッシュキーはトグルになる。
 *   toggleOn がトグル状態（FortniteGame.tsx の sprintToggleRef が
 *   Shift の押下エッジで反転させる）。パッド・タッチのダッシュは
 *   トグル対象外で、押している間だけダッシュ要求として扱う。
 * - autoRun は常にダッシュ（1102 #12。オートランは「走り続ける」機能）。
 *
 * 戻り値はエンジンの input.sprint に入るレベル入力。
 * isSprinting（fortniteEngine.ts）はこれを読むだけなので変更不要。
 */
export interface SprintInputState {
  /** キーボードのダッシュキー（Shift）の押下状態。 */
  shiftHeld: boolean;
  /** トグル方式の現在の状態（true = ダッシュ要求オン）。 */
  toggleOn: boolean;
  /** オートラン（=キー）のトグル状態。 */
  autoRun: boolean;
  /** ゲームパッドのダッシュ（左スティック押し込み）の押下状態。 */
  padSprint: boolean;
  /** タッチの仮想ジョイスティックのダッシュ（大きく倒す）の状態。 */
  touchSprint: boolean;
}
export function resolveSprintInput(
  s: Pick<FortniteSettings, "sprintByDefault" | "toggleSprint">,
  st: SprintInputState,
): boolean {
  // キーボードのダッシュ要求：トグル方式ならトグル状態、長押し方式なら押下状態。
  const keyReq = s.toggleSprint ? st.toggleOn : st.shiftHeld;
  // パッド・タッチは押している間だけのダッシュ要求（トグル対象外）。
  const held = keyReq || st.padSprint || st.touchSprint;
  // 常時ダッシュなら要求を反転する（押す＝歩行）。オートランは常にダッシュ。
  return (s.sprintByDefault ? !held : held) || st.autoRun;
}
/** 音量スライダーの範囲（0..1）。 */
export const VOL_MIN = 0;
export const VOL_MAX = 1;

// ---- 音質・バックグラウンド音声（2026-11-26 2330 #13） ----
// Low の負荷下げは「同時に鳴らすシンセの声の数」と「残響の有無」で決める。
// シンセ音は1音あたりオシレーター数個＋ゲインで作られており、同時発音数を
// 8→4に半分にし、残響（ディレイ／リバーブのテール）を切ることで、
// 弱いPCでの WebAudio の負荷を下げる。音量そのものは変えない。
// 反映先は fortniteAudio.ts の playSound／エモート音楽（Team B の管轄の
// ためこのラウンドでは触れない）。このファイルは設定値と判定だけを持ち、
// Team B はここから読むこと。

/** 音質ごとのシンセ同時発音数の上限（High 8・Low 4＝半分）。 */
export const SOUND_QUALITY_MAX_SYNTH_VOICES: Record<FortniteSoundQuality, number> = {
  high: 8,
  low: 4,
};

/** 音質ごとのシンセ同時発音数の上限を返す（不明な値は High 扱い）。 */
export function soundQualityMaxSynthVoices(soundQuality: FortniteSoundQuality): number {
  return SOUND_QUALITY_MAX_SYNTH_VOICES[soundQuality] ?? SOUND_QUALITY_MAX_SYNTH_VOICES.high;
}

/**
 * 音質ごとの残響（リバーブ／ディレイのテール）の有無。
 * High はあり、Low はなし（残響はオシレーターを追加で回し続けるため、
 * 切ることで負荷が下がる）。不明な値は High 扱い。
 */
export function soundQualityReverbEnabled(soundQuality: FortniteSoundQuality): boolean {
  return soundQuality !== "low";
}

/**
 * タブが非表示のときに音楽を続けるか。
 * 表示中は常に true。非表示のときは backgroundAudio 設定に従う
 * （オン＝続ける、オフ＝止める）。呼ぶ側は visibilitychange で
 * この戻り値を見てロビーBGM・エモート音楽の停止／再開を決めること。
 */
export function shouldContinueBackgroundAudio(
  settings: Pick<FortniteSettings, "backgroundAudio">,
  documentHidden: boolean,
): boolean {
  if (!documentHidden) return true;
  return settings.backgroundAudio === true;
}

/**
 * 斜め移動の向きを変える純粋関数（1702 #9。本家の「Custom Diagonal Movement」。
 * fortniteEngine.ts の移動正規化の直前で使う。プローブからも直接呼べる）。
 *
 * - 前後・左右どちらか一方だけの入力（moveX == 0 または moveZ == 0）は
 *   変えない。両方ある斜め入力だけ向きを変える。
 * - 角度は前方向から測る（45°が既定で無変換。W+D なら右前 45°）。
 *   横成分を tan(angle) 倍してから、長さが 1 を超えたら正規化する。
 *   45°なら tan = 1 で入力がそのまま返る（浮動小数点誤差を避けるため
 *   45°は早期 return する）。
 * - 角度は DIAGONAL_ANGLE_MIN〜MAX にクランプする。
 * - 戻り値の長さは最大 1（フルティルトの斜め入力は角度を変えても長さ 1）。
 */
export function applyDiagonalAngle(
  moveX: number,
  moveZ: number,
  angleDeg: number,
): { x: number; z: number } {
  if (moveX === 0 || moveZ === 0) return { x: moveX, z: moveZ };
  const angle = clamp(angleDeg, DIAGONAL_ANGLE_MIN, DIAGONAL_ANGLE_MAX);
  if (angle === 45) return { x: moveX, z: moveZ };
  const tan = Math.tan((angle * Math.PI) / 180);
  let x = moveX * tan;
  let z = moveZ;
  const len = Math.hypot(x, z);
  if (len > 1) {
    x /= len;
    z /= len;
  }
  return { x, z };
}

function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

function isValidCode(code: unknown): code is string {
  return typeof code === "string" && code.length > 0;
}

/** 保存された設定を読み、欠けた項目はデフォルトで補って返す。壊れていればデフォルト。 */
export function loadFortniteSettings(): FortniteSettings {
  const fallback: FortniteSettings = {
    ...DEFAULT_FORTNITE_SETTINGS,
    keys: Object.fromEntries(
      (Object.keys(DEFAULT_FORTNITE_SETTINGS.keys) as FortniteActionId[]).map((id) => [
        id,
        { ...DEFAULT_FORTNITE_SETTINGS.keys[id] },
      ]),
    ) as FortniteKeyBindings,
    autoPickupWeapons: false,
    visualizeSoundEffects: false,
    turboBuilding: true,
    toggleCrouch: false,
    toggleTargeting: false,
    markDangerWhenTargeting: true,
    autoMaterialChange: true,
    sprintByDefault: false,
    toggleSprint: false,
    autoConfirmEdits: false,
    confirmEditOnRelease: false,
    openDoorsAutomatically: true,
    forceJog: false,
    diagonalAngleDeg: 45,
  language: "ja",
    fpsLimit: 0,
    showFps: false,
    antialias: true,
    resolutionScale: 1,
    brightness: 1,
    motionBlur: false,
    colorBlindMode: "off",
    colorBlindStrength: 5,
    uiContrast: 1,
    hudScale: 100,
    hudToggles: { ...DEFAULT_HUD_TOGGLES },
    damageNumbers: "cumulative",
    reticleDamageFeedback: "hit-icons",
    damageNumbersScale: 100,
    headphones3d: false,
    subtitles: false,
    padLookSens: 1,
    padDeadzoneLeft: 0.06,
    padDeadzoneRight: 0.1,
    touchDashThreshold: 0.92,
    seeConfrontationalEmotes: true,
    soundQuality: "high",
    backgroundAudio: true,
  };
  try {
    if (typeof localStorage === "undefined") return fallback;
    const raw = localStorage.getItem(FORTNITE_SETTINGS_KEY);
    if (!raw) return fallback;
    const parsed: unknown = JSON.parse(raw);
    if (parsed == null || typeof parsed !== "object") return fallback;
    const p = parsed as Partial<FortniteSettings>;
    // A-14：キー割り当ては主・副の2本立て。旧セーブは文字列1つで、
    // それを主として読み込み、副は null にする（移行）。
    // 新セーブは { primary, secondary } のオブジェクト。
    const keys: FortniteKeyBindings = Object.fromEntries(
      (Object.keys(DEFAULT_FORTNITE_SETTINGS.keys) as FortniteActionId[]).map((id) => [
        id,
        { ...DEFAULT_FORTNITE_SETTINGS.keys[id] },
      ]),
    ) as FortniteKeyBindings;
    if (p.keys != null && typeof p.keys === "object") {
      for (const def of FORTNITE_ACTIONS) {
        const v = (p.keys as Record<string, unknown>)[def.id];
        if (typeof v === "string") {
          if (isValidCode(v)) keys[def.id] = { primary: v, secondary: null };
        } else if (v != null && typeof v === "object") {
          const o = v as Partial<FortniteKeyBinding>;
          const primary = typeof o.primary === "string" ? o.primary : "";
          const secondary =
            typeof o.secondary === "string" && o.secondary.length > 0 ? o.secondary : null;
          if (isValidCode(primary) || secondary != null) {
            keys[def.id] = { primary, secondary };
          }
        }
      }
    }
    // 2026-11-26 1702 #1：ミュートの既定を KeyN → KeyO に移した
    // （KeyN は素材切替と二重割り当てだったため。KeyM はマップで使用中）。
    // 保存済み設定の移行（どちらも「既定のまま」だった場合だけ移す）：
    // ・ミュートが旧既定 KeyM のまま → KeyO へ（旧移行処理が KeyN へ
    //   移していたのが衝突の原因。M はマップのため KeyN にはしない）。
    // ・ミュートが KeyN で素材切替も KeyN（＝1702 修正前の既定のまま
    //   衝突している）→ ミュートを KeyO へ移す（素材切替の N を優先）。
    // ・ユーザーが意図的にミュートを KeyN にし、素材切替を別キーに
    //   している場合はそのまま残す。
    if (primaryCode(keys, "mute") === "KeyM") keys.mute = { primary: "KeyO", secondary: keys.mute.secondary };
    else if (
      primaryCode(keys, "mute") === "KeyN" &&
      primaryCode(keys, "cycleMaterial") === "KeyN"
    ) {
      keys.mute = { primary: "KeyO", secondary: keys.mute.secondary };
    }
    const vol = p.volume as Partial<FortniteVolumeSettings> | undefined;
    const volume: FortniteVolumeSettings = {
      master: clamp(typeof vol?.master === "number" ? vol.master : 1, VOL_MIN, VOL_MAX),
      music: clamp(typeof vol?.music === "number" ? vol.music : 0.8, VOL_MIN, VOL_MAX),
      sfx: clamp(typeof vol?.sfx === "number" ? vol.sfx : 1, VOL_MIN, VOL_MAX),
    };
    return {
      sensX: clamp(typeof p.sensX === "number" ? p.sensX : 1, SENS_MIN, SENS_MAX),
      sensY: clamp(typeof p.sensY === "number" ? p.sensY : 1, SENS_MIN, SENS_MAX),
      adsSensMult: clamp(
        typeof p.adsSensMult === "number" ? p.adsSensMult : DEFAULT_FORTNITE_SETTINGS.adsSensMult,
        ADS_SENS_MIN,
        ADS_SENS_MAX,
      ),
      scopeSensMult: clamp(
        typeof p.scopeSensMult === "number" ? p.scopeSensMult : DEFAULT_FORTNITE_SETTINGS.scopeSensMult,
        SCOPE_SENS_MIN,
        SCOPE_SENS_MAX,
      ),
      buildSensMult: clamp(
        typeof p.buildSensMult === "number" ? p.buildSensMult : DEFAULT_FORTNITE_SETTINGS.buildSensMult,
        BUILD_SENS_MIN,
        BUILD_SENS_MAX,
      ),
      editSensMult: clamp(
        typeof p.editSensMult === "number" ? p.editSensMult : DEFAULT_FORTNITE_SETTINGS.editSensMult,
        EDIT_SENS_MIN,
        EDIT_SENS_MAX,
      ),
      // 旧セーブには無い項目なので、未定義なら既定オン（!== false）。
      rawInput: p.rawInput !== false,
      invertX: p.invertX === true,
      invertY: p.invertY === true,
      volume,
      keys,
      autoPickupWeapons: p.autoPickupWeapons === true,
      visualizeSoundEffects: p.visualizeSoundEffects === true,
      turboBuilding: p.turboBuilding !== false,
      toggleCrouch: p.toggleCrouch === true,
      toggleTargeting: p.toggleTargeting === true,
      markDangerWhenTargeting: p.markDangerWhenTargeting !== false,
      autoMaterialChange: p.autoMaterialChange !== false,
      sprintByDefault: p.sprintByDefault === true,
      toggleSprint: p.toggleSprint === true,
      sprintCancelsReloading: p.sprintCancelsReloading === true,
      autoConfirmEdits: p.autoConfirmEdits === true,
      confirmEditOnRelease: p.confirmEditOnRelease === true,
      openDoorsAutomatically: p.openDoorsAutomatically !== false,
      forceJog: p.forceJog === true,
      seeConfrontationalEmotes: p.seeConfrontationalEmotes !== false,
      // 旧セーブには無い・壊れた値は既定 "high"（現行の音のまま）。
      soundQuality: p.soundQuality === "low" ? "low" : "high",
      backgroundAudio: p.backgroundAudio !== false,
      diagonalAngleDeg: clamp(
        typeof p.diagonalAngleDeg === "number"
          ? p.diagonalAngleDeg
          : DEFAULT_FORTNITE_SETTINGS.diagonalAngleDeg,
        DIAGONAL_ANGLE_MIN,
        DIAGONAL_ANGLE_MAX,
      ),
      language: p.language === "en" ? "en" : "ja",
      fpsLimit: ([0, 30, 60, 120, 144] as const).includes(p.fpsLimit as FortniteFpsLimit)
        ? (p.fpsLimit as FortniteFpsLimit)
        : 0,
      showFps: p.showFps === true,
      antialias: p.antialias !== false,
      resolutionScale: clamp(
        typeof p.resolutionScale === "number" ? p.resolutionScale : 1,
        RESOLUTION_SCALE_MIN,
        RESOLUTION_SCALE_MAX,
      ),
      brightness: clamp(
        typeof p.brightness === "number" ? p.brightness : 1,
        BRIGHTNESS_MIN,
        BRIGHTNESS_MAX,
      ),
      motionBlur: p.motionBlur === true,
      colorBlindMode: (["off", "deuteranope", "protanope", "tritanope"] as const).includes(
        p.colorBlindMode as FortniteColorBlindMode,
      )
        ? (p.colorBlindMode as FortniteColorBlindMode)
        : "off",
      colorBlindStrength: clamp(
        typeof p.colorBlindStrength === "number" ? p.colorBlindStrength : 5,
        COLOR_BLIND_STRENGTH_MIN,
        COLOR_BLIND_STRENGTH_MAX,
      ),
      uiContrast: clamp(
        typeof p.uiContrast === "number" ? p.uiContrast : 1,
        UI_CONTRAST_MIN,
        UI_CONTRAST_MAX,
      ),
      hudScale: clamp(
        typeof p.hudScale === "number" ? p.hudScale : 100,
        HUD_SCALE_MIN,
        HUD_SCALE_MAX,
      ),
      hudToggles: {
        health: (p.hudToggles as Partial<FortniteHudToggles> | undefined)?.health !== false,
        resources: (p.hudToggles as Partial<FortniteHudToggles> | undefined)?.resources !== false,
        minimap: (p.hudToggles as Partial<FortniteHudToggles> | undefined)?.minimap !== false,
        quickbar: (p.hudToggles as Partial<FortniteHudToggles> | undefined)?.quickbar !== false,
        targetInfo: (p.hudToggles as Partial<FortniteHudToggles> | undefined)?.targetInfo !== false,
        killfeed: (p.hudToggles as Partial<FortniteHudToggles> | undefined)?.killfeed !== false,
      },
      damageNumbers: (["cumulative", "list", "off"] as const).includes(
        p.damageNumbers as FortniteDamageNumbersMode,
      )
        ? (p.damageNumbers as FortniteDamageNumbersMode)
        : "cumulative",
      reticleDamageFeedback: (["hit-icons", "hit", "off"] as const).includes(
        p.reticleDamageFeedback as FortniteReticleDamageFeedback,
      )
        ? (p.reticleDamageFeedback as FortniteReticleDamageFeedback)
        : "hit-icons",
      damageNumbersScale: clamp(
        typeof p.damageNumbersScale === "number" ? p.damageNumbersScale : 100,
        DAMAGE_NUMBERS_SCALE_MIN,
        DAMAGE_NUMBERS_SCALE_MAX,
      ),
      headphones3d: p.headphones3d === true,
      subtitles: p.subtitles === true,
      padLookSens: clamp(
        typeof p.padLookSens === "number" ? p.padLookSens : 1,
        PAD_LOOK_SENS_MIN,
        PAD_LOOK_SENS_MAX,
      ),
      // A-16：旧 padDeadzone（左右共通・既定 0.18）が残っていたら両方へ移行する。
      padDeadzoneLeft: clamp(
        typeof p.padDeadzoneLeft === "number"
          ? p.padDeadzoneLeft
          : typeof (p as { padDeadzone?: unknown }).padDeadzone === "number"
            ? (p as { padDeadzone: number }).padDeadzone
            : 0.06,
        PAD_DEADZONE_MIN,
        PAD_DEADZONE_MAX,
      ),
      padDeadzoneRight: clamp(
        typeof p.padDeadzoneRight === "number"
          ? p.padDeadzoneRight
          : typeof (p as { padDeadzone?: unknown }).padDeadzone === "number"
            ? (p as { padDeadzone: number }).padDeadzone
            : 0.1,
        PAD_DEADZONE_MIN,
        PAD_DEADZONE_MAX,
      ),
      touchDashThreshold: clamp(
        typeof p.touchDashThreshold === "number" ? p.touchDashThreshold : 0.92,
        TOUCH_DASH_THRESHOLD_MIN,
        TOUCH_DASH_THRESHOLD_MAX,
      ),
    };
  } catch {
    return fallback;
  }
}

export function saveFortniteSettings(s: FortniteSettings): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(FORTNITE_SETTINGS_KEY, JSON.stringify(s));
  } catch {
    // 保存できなくても遊べる
  }
}

/** デフォルトに戻す（保存も同時に行う）。 */
export function resetFortniteSettings(): FortniteSettings {
  const d: FortniteSettings = {
    ...DEFAULT_FORTNITE_SETTINGS,
    volume: { ...DEFAULT_FORTNITE_SETTINGS.volume },
    keys: Object.fromEntries(
      (Object.keys(DEFAULT_FORTNITE_SETTINGS.keys) as FortniteActionId[]).map((id) => [
        id,
        { ...DEFAULT_FORTNITE_SETTINGS.keys[id] },
      ]),
    ) as FortniteKeyBindings,
    autoPickupWeapons: false,
    visualizeSoundEffects: false,
    turboBuilding: true,
    toggleCrouch: false,
    toggleTargeting: false,
    markDangerWhenTargeting: true,
    autoMaterialChange: true,
    sprintByDefault: false,
    toggleSprint: false,
    sprintCancelsReloading: false,
    autoConfirmEdits: false,
    confirmEditOnRelease: false,
    openDoorsAutomatically: true,
    forceJog: false,
    diagonalAngleDeg: 45,
  language: "ja",
    fpsLimit: 0,
    showFps: false,
    antialias: true,
    resolutionScale: 1,
    brightness: 1,
    motionBlur: false,
    colorBlindMode: "off",
    colorBlindStrength: 5,
    uiContrast: 1,
    hudScale: 100,
    hudToggles: { ...DEFAULT_HUD_TOGGLES },
    damageNumbers: "cumulative",
    reticleDamageFeedback: "hit-icons",
    damageNumbersScale: 100,
    headphones3d: false,
    subtitles: false,
    padLookSens: 1,
    padDeadzoneLeft: 0.06,
    padDeadzoneRight: 0.1,
    touchDashThreshold: 0.92,
    seeConfrontationalEmotes: true,
    soundQuality: "high",
    backgroundAudio: true,
  };
  saveFortniteSettings(d);
  return d;
}

/** code がすでに他のアクションに割り当てられていたら、そのアクション id を返す。
 * 主・副の両方を見る（A-14）。ホイール（WheelUp／WheelDown）もコードとして扱う。 */
export function findKeyConflict(
  keys: FortniteKeyBindings,
  code: string,
  exceptAction?: FortniteActionId,
): FortniteActionId | null {
  if (!code) return null;
  for (const def of FORTNITE_ACTIONS) {
    if (def.id === exceptAction) continue;
    if (bindingHas(keys[def.id], code)) return def.id;
  }
  return null;
}

/** ホイール方向のコード（A-15。キー割り当てのコードとして扱う）。 */
export const WHEEL_UP_CODE = "WheelUp";
export const WHEEL_DOWN_CODE = "WheelDown";
/** ホイール方向のコードか。 */
export function isWheelCode(code: string): boolean {
  return code === WHEEL_UP_CODE || code === WHEEL_DOWN_CODE;
}

/** 武器スロット切替で予約済みのキーか。 */
export function isReservedSlotKey(code: string): boolean {
  return RESERVED_SLOT_KEYS.includes(code);
}

/**
 * 色覚モード＋強度＋明るさ＋UIコントラストから HUD ルートに掛ける
 * CSS filter を作る純粋関数（B-B3。FortniteGame.tsx の HUD ルートで使う。
 * プローブからも直接呼べる）。
 * - 色覚モードは hue-rotate で近似する（本格的な行列変換ではなく、
 *   軽さを落とさないための簡易対応。強度 0〜10 を 0〜60°に写像）。
 *   deuteranope：緑→赤方向へ +40°、protanope：赤→緑方向へ -40°、
 *   tritanope：青→黄方向へ +120°を基準に、強度で 0〜1.5 倍する。
 * - 明るさは brightness()、UIコントラストは contrast() にそのまま渡す。
 * - すべて既定値（off・強度5・明るさ1・コントラスト1）のときは "" を返す
 *   （filter を付けない＝従来の見た目と同一）。
 */
export function colorBlindCssFilter(
  s: Pick<FortniteSettings, "colorBlindMode" | "colorBlindStrength" | "brightness" | "uiContrast">,
): string {
  const parts: string[] = [];
  if (s.colorBlindMode !== "off") {
    const base = s.colorBlindMode === "tritanope" ? 120 : s.colorBlindMode === "deuteranope" ? 40 : -40;
    const deg = Math.round(base * (s.colorBlindStrength / 5));
    if (deg !== 0) parts.push(`hue-rotate(${deg}deg)`);
  }
  if (s.brightness !== 1) parts.push(`brightness(${s.brightness})`);
  if (s.uiContrast !== 1) parts.push(`contrast(${s.uiContrast})`);
  return parts.join(" ");
}

/** e.code を設定UI向けの表示名に変換する。 */
export function keyLabel(code: string): string {
  if (code === WHEEL_UP_CODE) return "ホイール上";
  if (code === WHEEL_DOWN_CODE) return "ホイール下";
  if (code.startsWith("Key")) return code.slice(3);
  if (code.startsWith("Digit")) return code.slice(5);
  // マウスボタン（1102 #11）：Mouse0=左・Mouse1=中・Mouse2=右・Mouse3/4=サイド。
  const mouseLabels: Record<string, string> = {
    Mouse0: "左クリック",
    Mouse1: "中クリック",
    Mouse2: "右クリック",
    Mouse3: "サイドボタン1",
    Mouse4: "サイドボタン2",
  };
  if (mouseLabels[code] !== undefined) return mouseLabels[code];
  const map: Record<string, string> = {
    Space: "Space",
    ShiftLeft: "左Shift",
    ShiftRight: "右Shift",
    ControlLeft: "左Ctrl",
    ControlRight: "右Ctrl",
    AltLeft: "左Alt",
    AltRight: "右Alt",
    Escape: "Esc",
    ArrowUp: "↑",
    ArrowDown: "↓",
    ArrowLeft: "←",
    ArrowRight: "→",
    CapsLock: "CapsLock",
    Tab: "Tab",
    Enter: "Enter",
    Backspace: "Backspace",
    Numpad0: "テンキー0",
    Numpad1: "テンキー1",
    Numpad2: "テンキー2",
    Numpad3: "テンキー3",
    Numpad4: "テンキー4",
    Numpad5: "テンキー5",
    Numpad6: "テンキー6",
    Numpad7: "テンキー7",
    Numpad8: "テンキー8",
    Numpad9: "テンキー9",
  };
  return map[code] ?? code;
}

/**
 * マウスボタン番号 → 設定で使うコード（1102 #11）。
 * Mouse0=左・Mouse1=中・Mouse2=右・Mouse3/4=サイドボタン。
 */
export function mouseButtonCode(button: number): string {
  return `Mouse${button}`;
}

/** 設定コード → マウスボタン番号。マウスボタンでなければ null。 */
export function mouseButtonOf(code: string): number | null {
  const m = /^Mouse([0-4])$/.exec(code);
  return m ? Number(m[1]) : null;
}
