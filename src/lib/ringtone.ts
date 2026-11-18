// 通話の呼び出し音（WebAudio の短いツートーンを繰り返す）。
// FighterOnline の通知ビープと同じ方式（ユーザー操作済みのページでは
// AudioContext が running になる。suspended なら resume を試み、
// 次のポインタ操作・キー操作でも resume する）。
// ミュート設定はサイト内に存在しないため、バナー上のボタンで切り替える
// ローカル設定（localStorage）にした。着信音だけのミュートで、他の音には影響しない。

const MUTE_KEY = "xcord:call-ringtone-muted";

let audioCtx: AudioContext | null = null;
let ringTimer: number | null = null;
let ringingCallId: string | null = null;

export function isRingtoneMuted(): boolean {
  try {
    return localStorage.getItem(MUTE_KEY) === "1";
  } catch {
    return false;
  }
}

export function setRingtoneMuted(muted: boolean): void {
  try {
    localStorage.setItem(MUTE_KEY, muted ? "1" : "0");
  } catch {}
  if (muted) stopRingtone();
}

function getCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  try {
    audioCtx ??= new (window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
    if (audioCtx.state === "suspended") void audioCtx.resume();
    return audioCtx;
  } catch {
    return null;
  }
}

// resume の再試行（着信イベントはユーザー操作ではないため、
// AudioContext が suspended のままになる場合に備える）
function armResumeOnGesture() {
  const resume = () => {
    if (audioCtx && audioCtx.state === "suspended") void audioCtx.resume();
  };
  window.addEventListener("pointerdown", resume, { once: true });
  window.addEventListener("keydown", resume, { once: true });
}

function beep(ctx: AudioContext, freq: number, t0: number, durSec: number, vol = 0.12) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(freq, t0);
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(vol, t0 + 0.02);
  gain.gain.setValueAtTime(vol, t0 + durSec - 0.03);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + durSec);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(t0);
  osc.stop(t0 + durSec + 0.05);
}

// 1サイクル 2.4s: 「プルルッ（880Hz×2 → 1175Hz×2）」→ 1.2s 休み、の繰り返し
function playCycle(ctx: AudioContext) {
  const t0 = ctx.currentTime + 0.05;
  beep(ctx, 880, t0, 0.22);
  beep(ctx, 880, t0 + 0.32, 0.22);
  beep(ctx, 1174.66, t0 + 0.64, 0.22);
  beep(ctx, 1174.66, t0 + 0.96, 0.3);
}

export function startRingtone(callId: string): void {
  if (ringingCallId === callId && ringTimer !== null) return;
  if (isRingtoneMuted()) return;
  stopRingtone();
  const ctx = getCtx();
  if (!ctx) return;
  ringingCallId = callId;
  armResumeOnGesture();
  playCycle(ctx);
  ringTimer = window.setInterval(() => {
    const c = audioCtx;
    if (!c) return;
    if (c.state === "suspended") void c.resume();
    playCycle(c);
  }, 2400);
}

export function stopRingtone(): void {
  if (ringTimer !== null) {
    window.clearInterval(ringTimer);
    ringTimer = null;
  }
  ringingCallId = null;
}
