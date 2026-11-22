// UI効果音（DiscordのC提案「サウンドエフェクト」に相当）。
// 音声ファイルは使わず、通話の着信音（ringtone.ts）と同じ方式で
// WebAudioのオシレーターで短い音を合成する。重いアセット不要・
// 追加のネットワーク通信なし。設定はこの端末だけ（localStorage）。
// 着信音のミュート（ringtone.ts）とは別設定。

export type UiSoundKind =
  | "send" // 投稿・メッセージ送信
  | "receive" // メッセージ受信
  | "notify" // 通知（いいね・フォロー等）
  | "join" // ボイス参加（自分・他者）
  | "leave" // ボイス退出
  | "react" // リアクション
  | "success" // 達成・完了
  | "error"; // 失敗

export type UiSoundPrefs = { enabled: boolean; volume: number };

const PREF_KEY = "xcord:ui-sounds";
const DEFAULT_PREFS: UiSoundPrefs = { enabled: true, volume: 0.5 };

export function getUiSoundPrefs(): UiSoundPrefs {
  try {
    const raw = localStorage.getItem(PREF_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<UiSoundPrefs>;
    return {
      enabled: typeof parsed.enabled === "boolean" ? parsed.enabled : DEFAULT_PREFS.enabled,
      volume:
        typeof parsed.volume === "number" && Number.isFinite(parsed.volume)
          ? Math.min(1, Math.max(0, parsed.volume))
          : DEFAULT_PREFS.volume,
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function setUiSoundPrefs(patch: Partial<UiSoundPrefs>): UiSoundPrefs {
  const next = { ...getUiSoundPrefs(), ...patch };
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify(next));
  } catch {}
  return next;
}

export function isUiSoundsEnabled(): boolean {
  try {
    return getUiSoundPrefs().enabled;
  } catch {
    return true;
  }
}

let audioCtx: AudioContext | null = null;
let resumeArmed = false;

function getCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  try {
    audioCtx ??= new (window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
    if (audioCtx.state === "suspended") void audioCtx.resume();
    // 通知音はユーザー操作ではないタイミングで鳴るため、最初の操作で
    // resume できるよう一度だけリスナーを付ける（ringtone.ts と同じ考え方）。
    if (!resumeArmed) {
      resumeArmed = true;
      const resume = () => {
        if (audioCtx && audioCtx.state === "suspended") void audioCtx.resume();
      };
      window.addEventListener("pointerdown", resume);
      window.addEventListener("keydown", resume);
    }
    return audioCtx;
  } catch {
    return null;
  }
}

function tone(
  ctx: AudioContext,
  freq: number,
  t0: number,
  durSec: number,
  vol: number,
  type: OscillatorType = "sine"
) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t0 + 0.015);
  gain.gain.setValueAtTime(vol, t0 + Math.max(0.015, durSec - 0.03));
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + durSec);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(t0);
  osc.stop(t0 + durSec + 0.05);
}

// 各音のレシピ：[周波数Hz, 開始オフセット秒, 長さ秒, 音量倍率, 波形]
const RECIPES: Record<UiSoundKind, [number, number, number, number, OscillatorType?][]> = {
  // 送信：軽く上がる「ポッ」
  send: [[660, 0, 0.07, 1], [880, 0.05, 0.09, 0.9]],
  // 受信：やさしい「チッ」
  receive: [[520, 0, 0.06, 0.8]],
  // 通知：2音の「ピンポーン」（着信音より短く控えめに）
  notify: [[880, 0, 0.12, 1], [1318.5, 0.1, 0.16, 0.9]],
  // 参加：上がるチャイム
  join: [[523.25, 0, 0.09, 0.9], [659.25, 0.07, 0.09, 0.9], [783.99, 0.14, 0.14, 1]],
  // 退出：下がるチャイム
  leave: [[783.99, 0, 0.09, 0.9], [659.25, 0.07, 0.09, 0.9], [523.25, 0.14, 0.14, 1]],
  // リアクション：小さな「ポッ」
  react: [[990, 0, 0.05, 0.7]],
  // 達成：明るいアルペジオ
  success: [[523.25, 0, 0.1, 0.9], [659.25, 0.08, 0.1, 0.9], [783.99, 0.16, 0.1, 0.9], [1046.5, 0.24, 0.18, 1]],
  // 失敗：低いブザー
  error: [[180, 0, 0.16, 0.8, "triangle"]],
};

export function playUiSound(kind: UiSoundKind): void {
  if (typeof window === "undefined") return;
  let prefs: UiSoundPrefs;
  try {
    prefs = getUiSoundPrefs();
  } catch {
    prefs = DEFAULT_PREFS;
  }
  if (!prefs.enabled || prefs.volume <= 0) return;
  const ctx = getCtx();
  if (!ctx) return;
  const baseVol = 0.14 * prefs.volume;
  const t0 = ctx.currentTime + 0.02;
  for (const [freq, offset, dur, mult, type] of RECIPES[kind]) {
    tone(ctx, freq, t0 + offset, dur, baseVol * mult, type);
  }
}
