// フォートナイト（3Dバトルロイヤル）の効果音。
// WebAudio API のシンセサイズのみ。音声ファイル・外部音源は使わない。
// 全体音量はマスターゲイン 0.5 に抑え、各音は短くして連射時の重なりでも破綻しない設計。
// initAudio() はユーザー操作（クリック・キー入力）のタイミングで呼ぶこと
// （ブラウザの自動再生制限対策）。AudioContext 未生成時の playSound は無音で無視する。

import type { SoundName } from "./fortniteTypes";

const MUTE_KEY = "xcord:fortnite-muted";
const MASTER_VOLUME = 0.5;

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let noiseBuf: AudioBuffer | null = null;
let muted = false;

// SSR 安全に初期ミュート状態を読む。
try {
  muted =
    typeof window !== "undefined" &&
    window.localStorage.getItem(MUTE_KEY) === "true";
} catch {
  muted = false;
}

function getNoiseBuffer(): AudioBuffer | null {
  if (!ctx) return null;
  if (!noiseBuf) {
    const len = Math.floor(ctx.sampleRate * 1);
    noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  }
  return noiseBuf;
}

/** 短いトーン（エンベロープ付き）。slideTo 指定時は周波数をスライドさせる。 */
function tone(
  freq: number,
  dur: number,
  type: OscillatorType,
  vol: number,
  when = 0,
  slideTo?: number,
): void {
  if (!ctx || !master) return;
  const t0 = ctx.currentTime + when;
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(Math.max(1, freq), t0);
  if (slideTo !== undefined) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(1, slideTo), t0 + dur);
  }
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0001, vol), t0 + 0.005);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(g);
  g.connect(master);
  osc.start(t0);
  osc.stop(t0 + dur + 0.05);
}

/** ノイズバースト（フィルタ付き）。lowpass で低域強調、highpass で風・シャリ感。 */
function noise(
  dur: number,
  vol: number,
  filterType: BiquadFilterType,
  filterFreq: number,
  when = 0,
  q = 1,
): void {
  if (!ctx || !master) return;
  const buf = getNoiseBuffer();
  if (!buf) return;
  const t0 = ctx.currentTime + when;
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.loop = true;
  const filter = ctx.createBiquadFilter();
  filter.type = filterType;
  filter.frequency.setValueAtTime(filterFreq, t0);
  filter.Q.value = q;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0001, vol), t0 + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  src.connect(filter);
  filter.connect(g);
  g.connect(master);
  src.start(t0);
  src.stop(t0 + dur + 0.05);
}

/** クリック系の短い高音（UI・リロードのカチッ音）。 */
function clickAt(freq: number, vol: number, when = 0): void {
  tone(freq, 0.05, "square", vol, when);
  noise(0.03, vol * 0.6, "highpass", 3000, when);
}

/**
 * ユーザー操作のタイミングで AudioContext を生成・再開する。
 * ブラウザの自動再生制限対策のため、ゲーム開始時のクリック等から呼ぶこと。
 */
export function initAudio(): void {
  try {
    if (typeof window === "undefined") return;
    if (!ctx) {
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AC) return;
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = muted ? 0 : MASTER_VOLUME;
      master.connect(ctx.destination);
    }
    if (ctx.state === "suspended") {
      void ctx.resume();
    }
  } catch {
    // 音声が使えない環境では無音で続行する。
    ctx = null;
    master = null;
  }
}

/** ミュート切替。localStorage `xcord:fortnite-muted` に保存する。 */
export function setMuted(m: boolean): void {
  muted = m;
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(MUTE_KEY, m ? "true" : "false");
    }
  } catch {
    // 保存できなくてもミュート状態自体は反映する。
  }
  if (master && ctx) {
    master.gain.setTargetAtTime(
      m ? 0 : MASTER_VOLUME,
      ctx.currentTime,
      0.01,
    );
  }
}

export function playSound(name: SoundName): void {
  if (!ctx || !master || muted) return;
  try {
    switch (name) {
      case "shot-ar":
        // 短いノイズバースト＋矩形波 180Hz のアタック（0.08秒）
        noise(0.08, 0.5, "lowpass", 2500);
        tone(180, 0.08, "square", 0.35, 0, 90);
        break;
      case "shot-shotgun":
        // 大きなノイズバースト（低域強調、0.15秒）
        noise(0.15, 0.7, "lowpass", 900);
        tone(120, 0.15, "square", 0.4, 0, 50);
        break;
      case "shot-smg":
        // 短く高めのノイズ（0.05秒、連射しても重くならないよう音量控えめ）
        noise(0.05, 0.25, "bandpass", 3500, 0, 1.5);
        tone(320, 0.04, "square", 0.12, 0, 180);
        break;
      case "shot-sniper":
        // 鋭いクラック＋残響（0.25秒）
        noise(0.06, 0.7, "highpass", 2000);
        tone(220, 0.25, "sawtooth", 0.3, 0, 60);
        noise(0.22, 0.18, "bandpass", 1200, 0.04, 2);
        break;
      case "shot-pistol":
        // 中程度のノイズバースト（0.07秒）
        noise(0.07, 0.4, "lowpass", 2000);
        tone(220, 0.06, "square", 0.25, 0, 110);
        break;
      case "hit":
        // 短い 800Hz のビープ（命中マーカー）
        tone(800, 0.07, "sine", 0.35);
        break;
      case "kill":
        // 2音の上昇フレーズ（キル確定音）
        tone(660, 0.1, "triangle", 0.4);
        tone(880, 0.18, "triangle", 0.4, 0.09);
        break;
      case "build":
        // 木を叩くような短いパーカッション（300Hz＋ノイズ）
        tone(300, 0.09, "triangle", 0.45, 0, 140);
        noise(0.05, 0.3, "bandpass", 900, 0, 1.5);
        break;
      case "harvest":
        // 金属的なチーン（1200Hz の減衰）
        tone(1200, 0.3, "triangle", 0.35);
        tone(1800, 0.2, "sine", 0.15);
        tone(2400, 0.12, "sine", 0.08);
        break;
      case "pickup":
        // 上昇する 2音（440→660Hz）
        tone(440, 0.09, "sine", 0.35);
        tone(660, 0.14, "sine", 0.35, 0.08);
        break;
      case "chest":
        // キラキラした上昇アルペジオ（3音）
        tone(880, 0.12, "triangle", 0.3);
        tone(1174, 0.12, "triangle", 0.3, 0.08);
        tone(1568, 0.25, "triangle", 0.35, 0.16);
        tone(2093, 0.15, "sine", 0.12, 0.16);
        break;
      case "shield":
        // ふわっとした上昇音（シールド回復）
        tone(300, 0.5, "sine", 0.3, 0, 900);
        tone(600, 0.4, "sine", 0.15, 0.1, 1200);
        break;
      case "heal":
        // やわらかい上昇音（回復）
        tone(440, 0.45, "sine", 0.3, 0, 880);
        tone(660, 0.35, "sine", 0.12, 0.08, 990);
        break;
      case "storm":
        // 低い風のノイズ（1秒、音量控えめ）
        noise(1.0, 0.16, "lowpass", 400);
        noise(1.0, 0.08, "bandpass", 800, 0, 0.7);
        break;
      case "victory":
        // ファンファーレ風の 4音フレーズ（ビクトリーロイヤル）
        tone(523, 0.18, "triangle", 0.4);
        tone(659, 0.18, "triangle", 0.4, 0.16);
        tone(784, 0.18, "triangle", 0.4, 0.32);
        tone(1047, 0.5, "triangle", 0.45, 0.48);
        tone(1319, 0.4, "sine", 0.15, 0.48);
        break;
      case "bus":
        // エンジン音風の低いドローン（0.5秒）
        tone(55, 0.5, "sawtooth", 0.25, 0, 70);
        tone(110, 0.5, "sawtooth", 0.12, 0, 130);
        noise(0.5, 0.06, "lowpass", 300);
        break;
      case "click":
        // UI クリック（短い 1000Hz）
        clickAt(1000, 0.25);
        break;
      case "reload":
        // 2段階のカチッ音（0.3秒間隔）
        clickAt(1400, 0.3);
        clickAt(900, 0.3, 0.3);
        break;
      case "damage":
        // 低いドン＋ノイズ（被弾）
        tone(90, 0.18, "sine", 0.5, 0, 50);
        noise(0.12, 0.3, "lowpass", 600);
        break;
      default: {
        // SoundName に音を追加したらここがコンパイルエラーになる（網羅性チェック）。
        const _exhaustiveCheck: never = name;
        void _exhaustiveCheck;
        break;
      }
    }
  } catch {
    // 再生中のエラーはゲームを止めない（無音で無視）。
  }
}
