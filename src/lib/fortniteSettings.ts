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
  /** マウス感度 X（0.5〜2倍。基準 0.0025 rad/px に掛ける）。 */
  sensX: number;
  /** マウス感度 Y（0.5〜2倍）。 */
  sensY: number;
  /** ADS（右クリック照準）中の感度倍率（0.1〜2倍）。 */
  adsSensMult: number;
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
 * なお M（マップ）は、対応する機能（マップUI）が存在しないため今回は
 * キー一覧に入れていない。次回班への申し送り。
 */
export const DEFAULT_FORTNITE_SETTINGS: FortniteSettings = {
  sensX: 1,
  sensY: 1,
  adsSensMult: 0.5,
  invertX: false,
  invertY: false,
  autoPickupWeapons: false,
  visualizeSoundEffects: false,
  turboBuilding: true,
  toggleCrouch: false,
  toggleTargeting: false,
  markDangerWhenTargeting: true,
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
    pause: "Escape",
    mute: "KeyM",
  },
};

/** 武器スロット切替（1〜6キー）はキー変更の対象外。予約済みとして拒否する。 */
export const RESERVED_SLOT_KEYS = ["Digit1", "Digit2", "Digit3", "Digit4", "Digit5", "Digit6"];

export const SENS_MIN = 0.5;
export const SENS_MAX = 2;
export const ADS_SENS_MIN = 0.1;
export const ADS_SENS_MAX = 2;
/** 音量スライダーの範囲（0..1）。 */
export const VOL_MIN = 0;
export const VOL_MAX = 1;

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
