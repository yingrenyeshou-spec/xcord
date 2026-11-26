// フォートナイト設定（感度・反転・キー変更）の読み書き・デフォルト定義。
// 操作・設定班（2026-11-25 見回り項目 (10)(11)）が担当。保存先は localStorage。
// FortniteGame.tsx はキーのハードコードではなく、ここから読んだ設定を使う。
// エンジン（fortniteEngine.ts / fortniteTypes.ts）とは独立しており、
// エンジン班が Input / FighterState に aiming・crouchToggle・stamina 等を
// 追加する前でも、コンポーネント側はこのファイルだけで動く。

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
  | "mute";

export type FortniteKeyBindings = Record<FortniteActionId, string>;

export interface FortniteVolumeSettings {
  /** マスター音量 0..1（0.5 の基準ゲインに掛ける）。 */
  master: number;
  /** 音楽（ロビーBGM・エモート音楽）音量 0..1。 */
  music: number;
  /** 効果音音量 0..1。 */
  sfx: number;
}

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
   * 斜め移動の角度（1702 #9。本家の「Custom Diagonal Movement」）。
   * 既定 45°（Fortnite Wiki「Movement」：
   * 「For Keyboard players the diagonal movement is limited to 45 degrees
   * by default, but can be changed in the game settings」）。
   * 1〜89°。W+D などの斜め入力の向きを前方向からこの角度にする。
   * 前・後・左・右だけの入力は変わらない。ボットには適用しない。
   */
  diagonalAngleDeg: number;
}

export interface FortniteActionDef {
  id: FortniteActionId;
  label: string;
  category: "移動" | "戦闘" | "建築" | "その他";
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
 * なお M（マップ）は、対応する機能（マップUI）が存在しないため今回は
 * キー一覧に入れていない。次回班への申し送り。
 */
export const DEFAULT_FORTNITE_SETTINGS: FortniteSettings = {
  sensX: 1,
  sensY: 1,
  adsSensMult: 0.5,
  scopeSensMult: 0.25,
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
  autoConfirmEdits: false,
  confirmEditOnRelease: false,
  openDoorsAutomatically: true,
  forceJog: false,
  diagonalAngleDeg: 45,
  volume: { master: 1, music: 0.8, sfx: 1 },
  keys: {
    moveForward: "KeyW",
    moveBack: "KeyS",
    moveLeft: "KeyA",
    moveRight: "KeyD",
    jump: "Space",
    sprint: "ShiftLeft",
    autoRun: "Equal",
    crouch: "ControlLeft",
    buildMode: "KeyQ",
    buildWall: "KeyZ",
    buildFloor: "KeyX",
    buildStair: "KeyC",
    buildRoof: "KeyV",
    cycleMaterial: "KeyN",
    editBuild: "KeyG",
    harvest: "KeyF",
    reload: "KeyR",
    heal: "KeyH",
    interact: "KeyE",
    dropWeapon: "KeyJ",
    emote: "KeyB",
    joinDance: "KeyT",
    spray: "KeyY",
    pause: "Escape",
    mute: "KeyO",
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
/** スコープ感度倍率の範囲（ADS 感度と同じ 0.1〜2倍。0702 #6）。 */
export const SCOPE_SENS_MIN = ADS_SENS_MIN;
export const SCOPE_SENS_MAX = ADS_SENS_MAX;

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
    "sensX" | "sensY" | "adsSensMult" | "scopeSensMult" | "invertX" | "invertY"
  >,
  aiming: boolean,
  scoped: boolean,
  movementX: number,
  movementY: number,
): { yawDelta: number; pitchDelta: number } {
  const mult = aimingSensMult(s, aiming, scoped);
  return {
    yawDelta: -movementX * BASE_SENS_RAD_PER_PX * s.sensX * mult * (s.invertX ? -1 : 1),
    pitchDelta: -movementY * BASE_SENS_RAD_PER_PX * s.sensY * mult * (s.invertY ? -1 : 1),
  };
}

/** 感度 sens（倍）で 360°回転するのに必要なマウス移動量（px）。設定UIの目安表示用。 */
export function pxPerFullTurn(sens: number): number {
  if (!(sens > 0)) return Number.POSITIVE_INFINITY;
  return (2 * Math.PI) / (BASE_SENS_RAD_PER_PX * sens);
}

/**
 * ポインターロック再取得直後の視点暴走防止（2026-11-26 マウスC）。
 * - POINTER_LOCK_SETTLE_MS: ロック取得からこの時間以内の mousemove は捨てる。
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
export const POINTER_LOCK_SETTLE_MS = 100;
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
    keys: { ...DEFAULT_FORTNITE_SETTINGS.keys },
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
  };
  try {
    if (typeof localStorage === "undefined") return fallback;
    const raw = localStorage.getItem(FORTNITE_SETTINGS_KEY);
    if (!raw) return fallback;
    const parsed: unknown = JSON.parse(raw);
    if (parsed == null || typeof parsed !== "object") return fallback;
    const p = parsed as Partial<FortniteSettings>;
    const keys: FortniteKeyBindings = { ...DEFAULT_FORTNITE_SETTINGS.keys };
    if (p.keys != null && typeof p.keys === "object") {
      for (const def of FORTNITE_ACTIONS) {
        const v = (p.keys as Partial<FortniteKeyBindings>)[def.id];
        if (isValidCode(v)) keys[def.id] = v;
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
    if (keys.mute === "KeyM") keys.mute = "KeyO";
    else if (keys.mute === "KeyN" && keys.cycleMaterial === "KeyN") {
      keys.mute = "KeyO";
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
      autoConfirmEdits: p.autoConfirmEdits === true,
      confirmEditOnRelease: p.confirmEditOnRelease === true,
      openDoorsAutomatically: p.openDoorsAutomatically !== false,
      forceJog: p.forceJog === true,
      diagonalAngleDeg: clamp(
        typeof p.diagonalAngleDeg === "number"
          ? p.diagonalAngleDeg
          : DEFAULT_FORTNITE_SETTINGS.diagonalAngleDeg,
        DIAGONAL_ANGLE_MIN,
        DIAGONAL_ANGLE_MAX,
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
    keys: { ...DEFAULT_FORTNITE_SETTINGS.keys },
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
  };
  saveFortniteSettings(d);
  return d;
}

/** code がすでに他のアクションに割り当てられていたら、そのアクション id を返す。 */
export function findKeyConflict(
  keys: FortniteKeyBindings,
  code: string,
  exceptAction?: FortniteActionId,
): FortniteActionId | null {
  for (const def of FORTNITE_ACTIONS) {
    if (def.id === exceptAction) continue;
    if (keys[def.id] === code) return def.id;
  }
  return null;
}

/** 武器スロット切替で予約済みのキーか。 */
export function isReservedSlotKey(code: string): boolean {
  return RESERVED_SLOT_KEYS.includes(code);
}

/** e.code を設定UI向けの表示名に変換する。 */
export function keyLabel(code: string): string {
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
