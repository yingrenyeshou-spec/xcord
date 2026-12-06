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
  // BGM のゲインもミュートに追従させる (後方で定義。関数宣言のため巻き上げられる)。
  applyBgmGain();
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

// ---- BGM (チップチューン風ループ。WebAudio 合成のみ。音源ファイル不使用) ----
// オリジナルの軽快なメロディ (A マイナー)。コロブチカの引用ではない。
// 32 ステップ (8 分音符 x 32 = 4 小節) のループ。リード (square)＋
// ベース (triangle)＋ハット (ノイズ)。レベルが上がるとテンポが上がる。
// スケジューラは 40ms 間隔の setInterval で 0.18 秒先まで音符を予約する
// (setInterval 1 本だけで、ゲームの rAF とは別系統。軽い)。
// 音量は効果音と別 (localStorage に保存)。ミュートは共通 (setTetrisMuted)。
// Node/SSR (window なし) では全関数が no-op になる。
export const TETRIS_BGM_LEAD: readonly (number | null)[] = [
  69, 72, 76, 81, 79, 76, 72, 76,
  74, 76, 77, 76, 74, 72, 74, 71,
  72, 76, 81, 79, 77, 76, 74, 76,
  77, 76, 74, 72, 71, 72, 74, 76,
];
export const TETRIS_BGM_BASS: readonly (number | null)[] = [
  45, null, 52, null, 45, null, 52, null,
  38, null, 45, null, 38, null, 45, null,
  41, null, 48, null, 41, null, 48, null,
  40, null, 47, null, 40, null, 47, null,
];
const BGM_STEPS = 32;
const BGM_VOL_KEY = "xcord:tetris-bgm-volume";

export function tetrisBgmBpm(level: number): number {
  return Math.min(176, 126 + (Math.max(1, Math.floor(level)) - 1) * 6);
}

let bgmTimer: ReturnType<typeof setInterval> | null = null;
let bgmGain: GainNode | null = null;
let bgmStep = 0;
let bgmNextTime = 0;
let bgmLevel = 1;
let bgmVolumeCache: number | null = null;

export function getTetrisBgmVolume(): number {
  if (bgmVolumeCache !== null) return bgmVolumeCache;
  let v = 0.5;
  try {
    if (typeof localStorage !== "undefined") {
      const raw = localStorage.getItem(BGM_VOL_KEY);
      if (raw !== null) {
        const n = Number(raw);
        if (Number.isFinite(n)) v = Math.min(1, Math.max(0, n));
      }
    }
  } catch {
    /* 読めなくても既定値で動く */
  }
  bgmVolumeCache = v;
  return v;
}

export function setTetrisBgmVolume(v: number): void {
  const clamped = Math.min(1, Math.max(0, v));
  bgmVolumeCache = clamped;
  try {
    localStorage.setItem(BGM_VOL_KEY, String(clamped));
  } catch {
    /* 保存できなくても動く */
  }
  applyBgmGain();
}

export function isTetrisBgmPlaying(): boolean {
  return bgmTimer !== null;
}

function midiFreq(m: number): number {
  return 440 * Math.pow(2, (m - 69) / 12);
}

// BGM の実効ゲイン (ミュート時は 0、そうでなければ BGM 音量)。
function applyBgmGain(): void {
  if (!bgmGain || !audioCtx) return;
  const target = isTetrisMuted() ? 0 : getTetrisBgmVolume();
  bgmGain.gain.setTargetAtTime(target * 0.9, audioCtx.currentTime, 0.05);
}

function scheduleBgmStep(step: number, t0: number): void {
  const ctx = audioCtx;
  if (!ctx || !bgmGain) return;
  const stepDur = 60 / tetrisBgmBpm(bgmLevel) / 2; // 8 分音符
  const lead = TETRIS_BGM_LEAD[step];
  if (lead !== null && lead !== undefined) {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "square";
    osc.frequency.setValueAtTime(midiFreq(lead), t0);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(0.045, t0 + 0.01);
    g.gain.setValueAtTime(0.045, t0 + Math.max(0.01, stepDur - 0.02));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + stepDur);
    osc.connect(g);
    g.connect(bgmGain);
    osc.start(t0);
    osc.stop(t0 + stepDur + 0.02);
  }
  const bass = TETRIS_BGM_BASS[step];
  if (bass !== null && bass !== undefined) {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(midiFreq(bass), t0);
    const dur = stepDur * 2;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(0.07, t0 + 0.01);
    g.gain.setValueAtTime(0.07, t0 + Math.max(0.01, dur - 0.02));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g);
    g.connect(bgmGain);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }
  // ハット (裏拍のノイズ。ごく小さい音量)。
  if (step % 2 === 1) {
    const src = ctx.createBufferSource();
    src.buffer = getNoiseBuffer(ctx);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.012, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.03);
    src.connect(g);
    g.connect(bgmGain);
    src.start(t0, Math.random());
    src.stop(t0 + 0.05);
  }
}

function bgmTick(): void {
  const ctx = audioCtx;
  if (!ctx) return;
  const stepDur = 60 / tetrisBgmBpm(bgmLevel) / 2;
  while (bgmNextTime < ctx.currentTime + 0.18) {
    scheduleBgmStep(bgmStep, Math.max(bgmNextTime, ctx.currentTime));
    bgmNextTime += stepDur;
    bgmStep = (bgmStep + 1) % BGM_STEPS;
  }
}

/** BGM を再生する (既に再生中ならレベルだけ更新)。開始ボタン押下などユーザー操作の中で呼ぶこと。 */
export function startTetrisBgm(level = 1): void {
  if (typeof window === "undefined") return;
  const ctx = ensureTetrisAudio();
  if (!ctx) return;
  bgmLevel = Math.max(1, Math.floor(level));
  if (!bgmGain) {
    bgmGain = ctx.createGain();
    bgmGain.gain.value = 0;
    bgmGain.connect(ctx.destination);
  }
  applyBgmGain();
  if (bgmTimer !== null) return; // 既に再生中
  bgmStep = 0;
  bgmNextTime = ctx.currentTime + 0.06;
  bgmTimer = setInterval(bgmTick, 40);
}

/** BGM を止める (予約済みの 0.18 秒分だけ鳴ってすぐ消える)。 */
export function stopTetrisBgm(): void {
  if (bgmTimer !== null) {
    clearInterval(bgmTimer);
    bgmTimer = null;
  }
  if (bgmGain && audioCtx) {
    bgmGain.gain.setTargetAtTime(0, audioCtx.currentTime, 0.03);
  }
}

/** BGM のテンポを今のレベルに合わせる (レベルアップ時に呼ぶ)。 */
export function setTetrisBgmLevel(level: number): void {
  bgmLevel = Math.max(1, Math.floor(level));
}
