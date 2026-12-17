// ミュージック再生設定 (クロスフェード / 音質 / イコライザー / 音量均一化)。
//
// 設定はここに集約し、localStorage (xcord:music:playback-settings) に
// 保存する。再生エンジン (illitBgm.ts) と設定 UI
// (MusicPlaybackSettings.tsx) はどちらもこのモジュールだけを見る。
//
// 音源の実態 (2026-12-17 確認):
// - MEGA FLAC (ロスレス): megaFlac.ts 対応表の 288 曲
//   (16/44.1 が 166 曲、24/48 が 71 曲、24/96 が 50 曲)。
//   1 曲 20〜124MB。プレフィックス再生 + 先読みあり。
// - Git Opus: public/*-audio/*.opus.b64、約 141kbps
//   (Magnetic 2.83MB / 158 秒で実測)。base64 化で転送量は +33%。
// - 中間音質は無い。よって音質選択は「FLAC を使うか Opus に落とすか」
//   の選択になる。既定は従来通りロスレス優先で、音質が落ちるのは
//   ユーザーが auto / data-saver を選んだときだけ。

export const MUSIC_PLAYBACK_SETTINGS_KEY = "xcord:music:playback-settings";
export const MUSIC_PLAYBACK_SETTINGS_EVENT = "xcord:music-playback-settings-changed";

/**
 * 音質モード。
 * - "lossless": MEGA FLAC があれば FLAC、無ければ Opus (従来動作・既定)。
 * - "auto": 回線が細いとき (Save-Data / 2g・3g) だけ Opus、それ以外は FLAC。
 *   回線情報が取れない環境 (Safari 等) は FLAC 優先。
 * - "data-saver": 常に Opus。FLAC のダウンロードを一切しない。
 */
export type MusicQualityMode = "lossless" | "auto" | "data-saver";

/** イコライザーのプリセット名。"custom" はバンドを手で動かした状態。 */
export type MusicEqPreset = "flat" | "bass" | "vocal" | "treble" | "custom";

/** EQ バンドの中心周波数 (Hz)。低域・中低域・中域・中高域・高域の 5 バンド。 */
export const MUSIC_EQ_BAND_FREQS = [60, 230, 910, 3600, 14000] as const;
/** EQ バンドの表示ラベル。 */
export const MUSIC_EQ_BAND_LABELS = ["60", "230", "910", "3.6k", "14k"] as const;
/** EQ バンドの可変範囲 (dB)。 */
export const MUSIC_EQ_BAND_MIN_DB = -12;
export const MUSIC_EQ_BAND_MAX_DB = 12;

/** プリセットごとのバンド値 (dB)。MUSIC_EQ_BAND_FREQS と同じ並び。 */
export const MUSIC_EQ_PRESETS: Record<Exclude<MusicEqPreset, "custom">, number[]> = {
  flat: [0, 0, 0, 0, 0],
  bass: [6, 4, 0, -1, 0],
  vocal: [-2, 0, 4, 3, 0],
  treble: [0, -1, 0, 4, 6],
};

/** クロスフェード秒数の上限。 */
export const MUSIC_CROSSFADE_MAX_SEC = 12;

export interface MusicPlaybackSettings {
  /** クロスフェード秒数。0 = オフ (先読みによるギャップレスのみ)。1〜12。 */
  crossfadeSec: number;
  /** 音質モード。 */
  quality: MusicQualityMode;
  /** EQ プリセット。 */
  eqPreset: MusicEqPreset;
  /** EQ バンド値 (dB、5 バンド、-12〜+12)。 */
  eqBands: number[];
  /** 音量均一化 (コンプレッサー方式) のオン/オフ。 */
  normalize: boolean;
}

/** 既定値。すべて「従来動作のまま」になる値にしてある。 */
export const MUSIC_PLAYBACK_SETTINGS_DEFAULTS: MusicPlaybackSettings = {
  crossfadeSec: 0,
  quality: "lossless",
  eqPreset: "flat",
  eqBands: [0, 0, 0, 0, 0],
  normalize: false,
};

function clampBand(v: unknown): number {
  const n = typeof v === "number" && Number.isFinite(v) ? v : 0;
  return Math.min(MUSIC_EQ_BAND_MAX_DB, Math.max(MUSIC_EQ_BAND_MIN_DB, Math.round(n)));
}

/** 保存値・部分更新を検証して完全な設定にする (不正値は既定値へ)。 */
export function sanitizeMusicPlaybackSettings(
  raw: Partial<MusicPlaybackSettings> | null | undefined,
): MusicPlaybackSettings {
  const d = MUSIC_PLAYBACK_SETTINGS_DEFAULTS;
  if (!raw || typeof raw !== "object") return { ...d, eqBands: [...d.eqBands] };
  const crossfadeSec =
    typeof raw.crossfadeSec === "number" && Number.isFinite(raw.crossfadeSec)
      ? Math.min(MUSIC_CROSSFADE_MAX_SEC, Math.max(0, Math.round(raw.crossfadeSec)))
      : d.crossfadeSec;
  const quality: MusicQualityMode =
    raw.quality === "auto" || raw.quality === "data-saver" || raw.quality === "lossless"
      ? raw.quality
      : d.quality;
  const eqPreset: MusicEqPreset =
    raw.eqPreset === "bass" ||
    raw.eqPreset === "vocal" ||
    raw.eqPreset === "treble" ||
    raw.eqPreset === "custom" ||
    raw.eqPreset === "flat"
      ? raw.eqPreset
      : d.eqPreset;
  const eqBands = MUSIC_EQ_BAND_FREQS.map((_, i) =>
    Array.isArray(raw.eqBands) ? clampBand(raw.eqBands[i]) : 0,
  );
  return {
    crossfadeSec,
    quality,
    eqPreset,
    eqBands,
    normalize: raw.normalize === true,
  };
}

let cached: MusicPlaybackSettings | null = null;
const listeners = new Set<(s: MusicPlaybackSettings) => void>();
let storageListenerInstalled = false;

function loadFromStorage(): MusicPlaybackSettings {
  try {
    if (typeof window === "undefined" || typeof localStorage === "undefined") {
      return sanitizeMusicPlaybackSettings(null);
    }
    const raw = localStorage.getItem(MUSIC_PLAYBACK_SETTINGS_KEY);
    if (!raw) return sanitizeMusicPlaybackSettings(null);
    return sanitizeMusicPlaybackSettings(JSON.parse(raw) as Partial<MusicPlaybackSettings>);
  } catch {
    return sanitizeMusicPlaybackSettings(null);
  }
}

function notify(): void {
  const s = getMusicPlaybackSettings();
  for (const cb of [...listeners]) {
    try {
      cb(s);
    } catch {
      /* 購読側の失敗で設定変更を止めない */
    }
  }
  try {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(MUSIC_PLAYBACK_SETTINGS_EVENT, { detail: s }));
    }
  } catch {
    /* なくても動く */
  }
}

/** 現在の設定 (キャッシュあり)。SSR / Node では既定値を返す。 */
export function getMusicPlaybackSettings(): MusicPlaybackSettings {
  if (!cached) cached = loadFromStorage();
  return cached;
}

/** 設定を部分更新して保存し、購読者へ通知する。更新後の設定を返す。 */
export function setMusicPlaybackSettings(
  patch: Partial<MusicPlaybackSettings>,
): MusicPlaybackSettings {
  const next = sanitizeMusicPlaybackSettings({ ...getMusicPlaybackSettings(), ...patch });
  cached = next;
  try {
    if (typeof window !== "undefined" && typeof localStorage !== "undefined") {
      localStorage.setItem(MUSIC_PLAYBACK_SETTINGS_KEY, JSON.stringify(next));
    }
  } catch {
    /* 保存できなくても今回のセッションでは効く */
  }
  notify();
  return next;
}

/** EQ プリセットを選ぶ (バンド値もプリセットの値に置き換える)。 */
export function setMusicEqPreset(preset: Exclude<MusicEqPreset, "custom">): MusicPlaybackSettings {
  return setMusicPlaybackSettings({ eqPreset: preset, eqBands: [...MUSIC_EQ_PRESETS[preset]] });
}

/** EQ バンドを 1 本だけ動かす (プリセットは "custom" になる)。 */
export function setMusicEqBand(index: number, db: number): MusicPlaybackSettings {
  const bands = [...getMusicPlaybackSettings().eqBands];
  if (index < 0 || index >= bands.length) return getMusicPlaybackSettings();
  bands[index] = clampBand(db);
  const isFlat = bands.every((v) => v === 0);
  return setMusicPlaybackSettings({ eqBands: bands, eqPreset: isFlat ? "flat" : "custom" });
}

/**
 * 設定変更の購読。別タブでの変更 (storage イベント) も拾う。
 * 戻り値は購読解除関数。
 */
export function subscribeMusicPlaybackSettings(
  cb: (s: MusicPlaybackSettings) => void,
): () => void {
  listeners.add(cb);
  if (!storageListenerInstalled && typeof window !== "undefined") {
    storageListenerInstalled = true;
    window.addEventListener("storage", (e) => {
      if (e.key !== MUSIC_PLAYBACK_SETTINGS_KEY) return;
      cached = loadFromStorage();
      notify();
    });
  }
  return () => {
    listeners.delete(cb);
  };
}

/** EQ / 均一化のどちらかが有効か (WebAudio チェーンを通す必要があるか)。 */
export function isMusicFxEnabled(s: MusicPlaybackSettings = getMusicPlaybackSettings()): boolean {
  return s.normalize || s.eqBands.some((v) => v !== 0);
}

interface NetworkInformationLike {
  saveData?: boolean;
  effectiveType?: string;
}

/**
 * 今の音質モードで MEGA FLAC を使ってよいか。
 * - lossless: 常に true (従来動作)。
 * - data-saver: 常に false (Opus のみ)。
 * - auto: Save-Data 有効、または effectiveType が slow-2g / 2g / 3g の
 *   ときだけ false。回線情報が取れない環境は true (音質優先)。
 */
export function shouldUseMegaFlac(
  s: MusicPlaybackSettings = getMusicPlaybackSettings(),
): boolean {
  if (s.quality === "lossless") return true;
  if (s.quality === "data-saver") return false;
  try {
    if (typeof navigator === "undefined") return true;
    const conn = (navigator as Navigator & { connection?: NetworkInformationLike }).connection;
    if (!conn) return true;
    if (conn.saveData) return false;
    const t = conn.effectiveType;
    if (t === "slow-2g" || t === "2g" || t === "3g") return false;
    return true;
  } catch {
    return true;
  }
}

/** 音質モードの表示ラベル。 */
export function musicQualityModeLabel(mode: MusicQualityMode): string {
  switch (mode) {
    case "lossless":
      return "ロスレス優先";
    case "auto":
      return "自動";
    case "data-saver":
      return "データセーバー";
  }
}
