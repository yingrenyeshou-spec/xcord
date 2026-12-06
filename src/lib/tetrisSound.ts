// テトリス用サウンド (WebAudio シンセのみ。音声ファイル不使用)。
//
// 使い方: イベント発生時に playTetrisSfx("clear") のように呼ぶだけ。
// AudioContext は ensureTetrisAudio() で作る (開始ボタン押下＝ユーザー
// 操作のタイミングで呼ぶこと。自動再生制限のため、操作前に作っても
// suspended のままになる)。ミュートは localStorage に保存。
// Node/SSR (window なし) では全関数が no-op になる。
// 音は 1 音 0.03〜0.5 秒の短いオシレーター＋ノイズだけで、
// 同時発音は最大でも数音・ゲインも小さいため重くならない。

export type TetrisSfxKind =
  | "move" // 左右移動 (短いカチッ音)
  | "rotate" // 回転
  | "lock" // ピース固定
  | "clear" // 1〜3 ライン消去
  | "tetris" // 4 ライン同時消去 (テトリス)
  | "levelup" // レベルアップ
  | "hold" // ホールド
  | "gameover"; // ゲームオーバー

const MUTE_KEY = "xcord:tetris-muted";

// 音量の基準: fighterSounds と同じ 0.05 前後 (VOL_MASTER 2 倍)。
// ピークでも 0.4 未満のためクリッピングしない。
const VOL_BASE = 0.05;
const VOL_MASTER = 2;

let audioCtx: AudioContext | null = null;
let mutedCache: boolean | null = null;
let noiseBuf: AudioBuffer | null = null;
let resumeArmed = false;

export function isTetrisMuted(): boolean {
  if (mutedCache !== null) return mutedCache;
  try {
    mutedCache =
      typeof localStorage !== "undefined" &&
      localStorage.getItem(MUTE_KEY) === "1";
  } catch {
    mutedCache = false;
  }
  return mutedCache;
}

export function setTetrisMuted(muted: boolean): void {
  mutedCache = muted;
  try {
    localStorage.setItem(MUTE_KEY, muted ? "1" : "0");
  } catch {
    /* 保存できなくても動く */
  }
}

function armResumeOnGesture(): void {
  if (resumeArmed || typeof window === "undefined") return;
  resumeArmed = true;
  const resume = () => {
    if (audioCtx && audioCtx.state === "suspended") void audioCtx.resume();
  };
  window.addEventListener("pointerdown", resume);
  window.addEventListener("keydown", resume);
}

/** AudioContext を作る (無ければ)。ユーザー操作の中で呼ぶこと。 */
export function ensureTetrisAudio(): AudioContext | null {
  if (typeof window === "undefined") return null;
  try {
    if (!audioCtx) {
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AC) return null;
      audioCtx = new AC();
      armResumeOnGesture();
    }
    if (audioCtx.state === "suspended") void audioCtx.resume();
    return audioCtx;
  } catch {
    return null;
  }
}

// 1 秒のホワイトノイズを 1 枚だけ作って使い回す (毎回の生成を避ける)。
function getNoiseBuffer(ctx: AudioContext): AudioBuffer {
  if (noiseBuf && noiseBuf.sampleRate === ctx.sampleRate) return noiseBuf;
  const len = Math.floor(ctx.sampleRate * 1);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  noiseBuf = buf;
  return buf;
}

interface ToneOpts {
  type?: OscillatorType;
  vol?: number;
  slideTo?: number;
  delay?: number;
}

// ピッチが滑る短いオシレーター音。delay は現在時刻からの秒数。
function tone(
  ctx: AudioContext,
  freq: number,
  dur: number,
  opts: ToneOpts = {},
): void {
  const t0 = ctx.currentTime + (opts.delay ?? 0);
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = opts.type ?? "square";
  osc.frequency.setValueAtTime(Math.max(20, freq), t0);
  if (opts.slideTo !== undefined) {
    osc.frequency.exponentialRampToValueAtTime(
      Math.max(20, opts.slideTo),
      t0 + dur,
    );
  }
  const vol = (opts.vol ?? VOL_BASE) * VOL_MASTER;
  const attack = Math.min(0.004, dur / 2);
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(vol, t0 + attack);
  gain.gain.setValueAtTime(vol, t0 + Math.max(attack, dur - 0.01));
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.02);
}

// 短いノイズバースト (固定音・消去音の「カシャッ」用)。
function noise(ctx: AudioContext, dur: number, vol: number, delay = 0): void {
  const t0 = ctx.currentTime + delay;
  const src = ctx.createBufferSource();
  src.buffer = getNoiseBuffer(ctx);
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(vol * VOL_MASTER, t0);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  src.connect(gain);
  gain.connect(ctx.destination);
  src.start(t0, Math.random());
  src.stop(t0 + dur + 0.02);
}

/** 効果音を 1 回鳴らす。AudioContext が無ければ (未開始・SSR) no-op。 */
export function playTetrisSfx(kind: TetrisSfxKind): void {
  if (typeof window === "undefined" || isTetrisMuted()) return;
  const ctx = audioCtx ?? ensureTetrisAudio();
  if (!ctx || ctx.state !== "running") return;
  try {
    switch (kind) {
      case "move":
        tone(ctx, 220, 0.03, { vol: 0.03 });
        break;
      case "rotate":
        tone(ctx, 330, 0.05, { slideTo: 440, vol: 0.04 });
        break;
      case "lock":
        noise(ctx, 0.06, 0.06);
        tone(ctx, 140, 0.06, { type: "triangle", slideTo: 90, vol: 0.05 });
        break;
      case "clear":
        tone(ctx, 523, 0.08, { type: "triangle" });
        tone(ctx, 784, 0.12, { type: "triangle", delay: 0.07 });
        break;
      case "tetris":
        // 4 音の上昇アルペジオ (テトリスだけ特別に華やかに)。
        [523, 659, 784, 1046].forEach((f, i) =>
          tone(ctx, f, 0.12, { type: "triangle", delay: i * 0.06 }),
        );
        noise(ctx, 0.15, 0.04, 0.05);
        break;
      case "levelup":
        [440, 554, 659].forEach((f, i) =>
          tone(ctx, f, 0.1, { type: "triangle", delay: i * 0.07 }),
        );
        break;
      case "hold":
        tone(ctx, 330, 0.05, { vol: 0.04 });
        break;
      case "gameover":
        [392, 311, 262].forEach((f, i) =>
          tone(ctx, f, 0.18, { type: "triangle", delay: i * 0.14 }),
        );
        break;
    }
  } catch {
    /* 音が出なくてもゲームは続ける */
  }
}
