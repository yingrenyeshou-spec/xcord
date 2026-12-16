// ミニゲーム共通の効果音・振動。音声ファイルは使わず WebAudio で合成するので
// 追加のダウンロードは無い。ミュート設定はこの端末だけ (localStorage)。
// 音はクリック・タップなどの操作に対して鳴らすだけで、自動再生はしない。
// uiSounds.ts (通知音) や各ゲームの専用 BGM/SE とは独立している。

export type GameSfxKind =
  | "tap" // ボタンのやわらかいクリック音
  | "place" // 石・カード・数字などを置く
  | "pop" // 小さな成功 (ペア成立・マス開放など)
  | "bad" // ミス・置けない
  | "bounce" // ボールの反射
  | "break" // ブロック破壊
  | "win"
  | "lose"
  | "draw"
  | "record"; // 自己ベスト更新

const PREF_KEY = "xcord:game-sfx";
const EVENT_NAME = "xcord:game-sfx-changed";

export function isGameSfxEnabled(): boolean {
  try {
    const raw = localStorage.getItem(PREF_KEY);
    return raw === null ? true : raw !== "off";
  } catch {
    return true;
  }
}

export function setGameSfxEnabled(on: boolean): void {
  try {
    localStorage.setItem(PREF_KEY, on ? "on" : "off");
  } catch {
    /* localStorage が使えなくても動く */
  }
  if (typeof window !== "undefined") window.dispatchEvent(new Event(EVENT_NAME));
}

export function subscribeGameSfx(cb: (enabled: boolean) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = () => cb(isGameSfxEnabled());
  window.addEventListener(EVENT_NAME, handler);
  window.addEventListener("storage", handler);
  return () => {
    window.removeEventListener(EVENT_NAME, handler);
    window.removeEventListener("storage", handler);
  };
}

let ctx: AudioContext | null = null;

function getCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  try {
    ctx ??= new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
    if (ctx.state === "suspended") void ctx.resume();
    return ctx;
  } catch {
    return null;
  }
}

type Note = { f: number; at: number; dur: number; type?: OscillatorType; vol?: number; slideTo?: number };

function playNotes(notes: Note[], master = 0.12) {
  const c = getCtx();
  if (!c) return;
  const t0 = c.currentTime + 0.005;
  for (const n of notes) {
    try {
      const osc = c.createOscillator();
      const gain = c.createGain();
      osc.type = n.type ?? "sine";
      const start = t0 + n.at;
      osc.frequency.setValueAtTime(n.f, start);
      if (n.slideTo) osc.frequency.exponentialRampToValueAtTime(n.slideTo, start + n.dur);
      const v = master * (n.vol ?? 1);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(v, start + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + n.dur);
      osc.connect(gain).connect(c.destination);
      osc.start(start);
      osc.stop(start + n.dur + 0.03);
    } catch {
      /* 音が出なくてもゲームは続ける */
    }
  }
}

// 音階 (C 大調ペンタ寄り)。
const C5 = 523.25;
const E5 = 659.25;
const G5 = 783.99;
const C6 = 1046.5;

const SOUNDS: Record<GameSfxKind, Note[]> = {
  tap: [{ f: 880, at: 0, dur: 0.05, type: "triangle", vol: 0.5 }],
  place: [
    { f: 220, at: 0, dur: 0.09, type: "triangle", vol: 1, slideTo: 140 },
    { f: 1200, at: 0, dur: 0.03, type: "square", vol: 0.12 },
  ],
  pop: [
    { f: 660, at: 0, dur: 0.07, type: "sine" },
    { f: 990, at: 0.05, dur: 0.09, type: "sine", vol: 0.8 },
  ],
  bad: [{ f: 180, at: 0, dur: 0.16, type: "sawtooth", vol: 0.55, slideTo: 110 }],
  bounce: [{ f: 520, at: 0, dur: 0.05, type: "square", vol: 0.35, slideTo: 760 }],
  break: [
    { f: 900, at: 0, dur: 0.06, type: "square", vol: 0.35, slideTo: 300 },
    { f: 1400, at: 0.02, dur: 0.05, type: "triangle", vol: 0.4 },
  ],
  win: [
    { f: C5, at: 0, dur: 0.14, type: "triangle" },
    { f: E5, at: 0.12, dur: 0.14, type: "triangle" },
    { f: G5, at: 0.24, dur: 0.14, type: "triangle" },
    { f: C6, at: 0.36, dur: 0.4, type: "triangle", vol: 1.1 },
  ],
  lose: [
    { f: 392, at: 0, dur: 0.2, type: "triangle", vol: 0.8 },
    { f: 330, at: 0.18, dur: 0.2, type: "triangle", vol: 0.8 },
    { f: 262, at: 0.36, dur: 0.38, type: "triangle", vol: 0.8 },
  ],
  draw: [
    { f: 440, at: 0, dur: 0.14, type: "triangle", vol: 0.7 },
    { f: 440, at: 0.18, dur: 0.22, type: "triangle", vol: 0.7 },
  ],
  record: [
    { f: G5, at: 0, dur: 0.1, type: "sine" },
    { f: C6, at: 0.09, dur: 0.1, type: "sine" },
    { f: 1318.5, at: 0.18, dur: 0.1, type: "sine" },
    { f: 1568, at: 0.27, dur: 0.3, type: "sine", vol: 1.1 },
  ],
};

const VIBRATE: Partial<Record<GameSfxKind, number | number[]>> = {
  place: 8,
  bad: [18, 30, 18],
  break: 6,
  win: [30, 40, 60],
  lose: [60],
  record: [20, 30, 20, 30, 40],
};

// 同じ種類の音が一瞬で重なって割れないよう、短い間隔の連打は間引く。
const lastPlayed: Partial<Record<GameSfxKind, number>> = {};
const MIN_GAP_MS: Partial<Record<GameSfxKind, number>> = { tap: 40, bounce: 35, break: 25, place: 40 };

export function playGameSfx(kind: GameSfxKind): void {
  if (typeof window === "undefined") return;
  if (!isGameSfxEnabled()) return;
  const now = performance.now();
  const gap = MIN_GAP_MS[kind] ?? 0;
  if (gap && now - (lastPlayed[kind] ?? -1e9) < gap) return;
  lastPlayed[kind] = now;
  playNotes(SOUNDS[kind]);
  const v = VIBRATE[kind];
  if (v !== undefined) {
    try {
      // prefers-reduced-motion の人には振動させない。
      if (!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) navigator.vibrate?.(v);
    } catch {
      /* 非対応端末は無視 */
    }
  }
}
