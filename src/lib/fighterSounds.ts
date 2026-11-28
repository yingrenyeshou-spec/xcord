// ファイター共通サウンドエンジン (WebAudio シンセのみ。音声ファイル不使用)。
//
// 本家スマブラSP (Ultimate) の効果音をシンセで再現する。設計の根拠は
// SmashWiki「Super Smash Bros. Ultimate」: Ultimate では弱い技でも大きく
// 硬いパンチ音が鳴る、飛ばされた相手はジェット機のような笛音を立てる、
// ブラストKOは紙吹雪の爆発、シールドブレイク／必殺の一撃は特別ズームと
// 強い効果音、電気技はアーク放電音、剣の激突は金属のクラン音。
// 音声の実録サンプルは使わず、短いノイズバースト＋ピッチ変化で近づける。
// 創作のメロディは入れない (GAME SET の 3 音も「GAME!」の短い掛け声の
// 雰囲気を出すだけの上昇アルペジオ)。
//
// 使い方: 対戦中のイベント発生時に playFighterSfx("hit-strong") のように
// 呼ぶだけ。AudioContext は初回呼び出しで作り、ユーザー操作後でなければ
// suspended のままになる (ブラウザの仕様)。ミュートは localStorage に保存。
// Node/SSR (window なし) では全関数が no-op になる。

export type FighterSfxKind =
  | "hit-weak" | "hit-mid" | "hit-strong" | "hit-smash"
  | "hit-electric" | "hit-fire" | "hit-sweet" | "hit-sour"
  | "shield-hit" | "shield-break" | "parry"
  | "ko-blast" | "ko-star" | "respawn" | "fly-whistle"
  | "zoom-finish" | "zoom-special"
  | "jump" | "double-jump" | "land" | "land-hard"
  | "grab" | "grab-hit" | "throw" | "pummel"
  | "tech" | "footstool" | "air-dodge" | "roll" | "spot-dodge" | "ledge-grab"
  | "countdown" | "go" | "game" | "game-set"
  | "crowd" | "crowd-cheer" | "crowd-gasp" | "crowd-big" | "select" | "cursor" | "confirm" | "back";

// ファイター内に既存のミュート設定はなかったため (FighterGame /
// FighterOnline に localStorage のミュートキーは存在しない)、新規キーを使う。
// 通話の着信音 (xcord:call-ringtone-muted) とは別物。
const MUTE_KEY = "xcord:fighter-muted";

// 音量の基準: マリオ BGM と同じ 0.05 前後。KO・スマッシュだけ少し大きい。
// VOL_MASTER: 0.05 のままだとノート PC のスピーカーではほぼ聞こえない
// (「サウンドどこだ」報告の主因の 1 つ)。全種を一律 2 倍にして聞こえる
// 音量にする (ピークでも 0.4 未満のためクリッピングしない)。
const VOL_BASE = 0.05;
const VOL_MASTER = 2;

let audioCtx: AudioContext | null = null;
let mutedCache: boolean | null = null;
let noiseBuf: AudioBuffer | null = null;
let resumeArmed = false;

export function isFighterMuted(): boolean {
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

export function setFighterMuted(muted: boolean): void {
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

export function ensureFighterAudio(): AudioContext | null {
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

// 2 秒のホワイトノイズを 1 枚だけ作って使い回す (毎回の生成を避ける)。
function getNoiseBuffer(ctx: AudioContext): AudioBuffer {
  if (noiseBuf && noiseBuf.sampleRate === ctx.sampleRate) return noiseBuf;
  const len = Math.floor(ctx.sampleRate * 2);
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
  attack?: number;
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
  const attack = Math.min(opts.attack ?? 0.004, dur / 2);
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(vol, t0 + attack);
  gain.gain.setValueAtTime(vol, t0 + Math.max(attack, dur - 0.01));
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.05);
}

interface NoiseOpts {
  vol?: number;
  cutoff?: number;
  sweepTo?: number;
  delay?: number;
  // 減衰なし (一定音量で鳴らす)。マリオのドラムと同じ本家方式。
  flat?: boolean;
}

// 短いノイズバースト。cutoff はローパスの周波数、sweepTo で帯域を滑らせる。
function noise(ctx: AudioContext, dur: number, opts: NoiseOpts = {}): void {
  const t0 = ctx.currentTime + (opts.delay ?? 0);
  const src = ctx.createBufferSource();
  src.buffer = getNoiseBuffer(ctx);
  src.loop = true;
  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.setValueAtTime(opts.cutoff ?? 2000, t0);
  if (opts.sweepTo !== undefined) {
    filter.frequency.exponentialRampToValueAtTime(
      Math.max(40, opts.sweepTo),
      t0 + dur,
    );
  }
  const gain = ctx.createGain();
  const vol = (opts.vol ?? VOL_BASE) * VOL_MASTER;
  if (opts.flat) {
    gain.gain.setValueAtTime(vol, t0);
    gain.gain.setValueAtTime(vol, t0 + Math.max(0, dur - 0.003));
    gain.gain.linearRampToValueAtTime(0.0001, t0 + dur);
  } else {
    gain.gain.setValueAtTime(vol, t0);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  }
  src.connect(filter);
  filter.connect(gain);
  gain.connect(ctx.destination);
  src.start(t0, Math.random());
  src.stop(t0 + dur + 0.05);
}

// ヒット音の基本形: ピッチが落ちるドン (低音の胴鳴り)＋ノイズのバシッ。
// 強さでピッチ・長さ・音量を変える (弱=短く高め、強=長く低め)。
function hitCore(
  ctx: AudioContext,
  bodyFreq: number,
  bodySlide: number,
  dur: number,
  vol: number,
  noiseCutoff: number,
): void {
  tone(ctx, bodyFreq, dur, { type: "square", vol, slideTo: bodySlide });
  tone(ctx, bodyFreq / 2, dur * 1.1, { type: "sine", vol: vol * 0.9, slideTo: bodySlide / 2 });
  noise(ctx, dur * 0.9, { vol: vol * 0.9, cutoff: noiseCutoff });
}

// UI の短いビープ列 ([周波数, 長さ, 遅延] の並び)。
function beeps(
  ctx: AudioContext,
  seq: Array<[number, number, number]>,
  type: OscillatorType = "sine",
  vol: number = VOL_BASE,
): void {
  for (const [freq, dur, delay] of seq) {
    tone(ctx, freq, dur, { type, vol, delay });
  }
}

export function fighterTone(
  freq: number,
  dur: number,
  type: OscillatorType = "square",
  vol: number = VOL_BASE,
  slideTo?: number,
): void {
  if (isFighterMuted()) return;
  const ctx = ensureFighterAudio();
  if (!ctx) return;
  try {
    tone(ctx, freq, dur, { type, vol, slideTo });
  } catch {
    /* 音が出なくても遊べる */
  }
}

export function fighterNoise(
  dur: number,
  vol: number = VOL_BASE,
  cutoff: number = 2000,
): void {
  if (isFighterMuted()) return;
  const ctx = ensureFighterAudio();
  if (!ctx) return;
  try {
    noise(ctx, dur, { vol, cutoff });
  } catch {
    /* 音が出なくても遊べる */
  }
}

export function playFighterSfx(kind: FighterSfxKind): void {
  if (isFighterMuted()) return;
  const ctx = ensureFighterAudio();
  if (!ctx) return;
  try {
    playSfx(ctx, kind);
  } catch {
    /* 音が出なくても遊べる */
  }
}

function playSfx(ctx: AudioContext, kind: FighterSfxKind): void {
  switch (kind) {
    // ---- ヒット (弱→強でピッチを下げ、長さ・音量を上げる) ----
    case "hit-weak":
      hitCore(ctx, 220, 140, 0.06, 0.05, 3000);
      break;
    case "hit-mid":
      hitCore(ctx, 180, 110, 0.09, 0.06, 2500);
      break;
    case "hit-strong":
      hitCore(ctx, 140, 70, 0.13, 0.07, 2000);
      break;
    case "hit-smash":
      // スマッシュ: 長く低いドン＋大きなノイズ。特別ズーム級の一撃。
      hitCore(ctx, 120, 55, 0.18, 0.09, 1600);
      tone(ctx, 80, 0.22, { type: "sine", vol: 0.08, slideTo: 38 });
      break;
    case "hit-electric": {
      // 電気: 高周波のバチバチ (短い矩形波の連続＋アーク放電ノイズ)。
      // soundeffects wiki: Ultimate の電気技は "Electricity Arcing" 系。
      const steps = [1900, 1400, 2100, 1500, 1800];
      steps.forEach((f, i) => {
        tone(ctx, f, 0.025, { type: "square", vol: 0.045, delay: i * 0.024 });
      });
      noise(ctx, 0.13, { vol: 0.05, cutoff: 6000 });
      break;
    }
    case "hit-fire":
      // 火: ノイズのうなり (帯域が下がる)＋低音のゴォー。
      noise(ctx, 0.25, { vol: 0.06, cutoff: 3000, sweepTo: 400 });
      tone(ctx, 90, 0.22, { type: "sine", vol: 0.06, slideTo: 55 });
      break;
    case "hit-sweet":
      // スイートスポット: 鋭い高めのキン＋パンチ (クリーンヒットの響き)。
      tone(ctx, 1200, 0.08, { type: "triangle", vol: 0.05, slideTo: 1800 });
      hitCore(ctx, 200, 130, 0.07, 0.05, 4000);
      break;
    case "hit-sour":
      // サワースポット: 鈍い低いドスッ。
      tone(ctx, 160, 0.07, { type: "sine", vol: 0.04, slideTo: 100 });
      noise(ctx, 0.05, { vol: 0.03, cutoff: 1200 });
      break;

    // ---- シールド ----
    case "shield-hit":
      // 金属的なカン (剣の激突のクラン音に近い短い金属音＋ノイズ)。
      tone(ctx, 620, 0.05, { type: "square", vol: 0.05 });
      tone(ctx, 930, 0.04, { type: "triangle", vol: 0.03, delay: 0.005 });
      noise(ctx, 0.04, { vol: 0.04, cutoff: 4000 });
      break;
    case "shield-break":
      // シールドブレイク: 砕ける音 (下降アルペジオ＋ガラスの破砕ノイズ＋低音)。
      tone(ctx, 1400, 0.06, { type: "square", vol: 0.05, slideTo: 1200 });
      tone(ctx, 900, 0.06, { type: "square", vol: 0.05, delay: 0.06, slideTo: 700 });
      tone(ctx, 500, 0.08, { type: "square", vol: 0.05, delay: 0.12, slideTo: 350 });
      noise(ctx, 0.3, { vol: 0.07, cutoff: 5000, sweepTo: 1500 });
      tone(ctx, 100, 0.25, { type: "sine", vol: 0.06, slideTo: 50 });
      break;
    case "parry":
      // パリィ (ジャストシールド): 高めのキン。短く澄んだ金属音。
      tone(ctx, 2400, 0.12, { type: "sine", vol: 0.05, slideTo: 3200 });
      tone(ctx, 3600, 0.06, { type: "triangle", vol: 0.025, delay: 0.01 });
      break;

    // ---- KO ----
    case "ko-blast":
      // ブラストKO: 爆発的なノイズ＋低音のドン (紙吹雪の爆発)。
      noise(ctx, 0.5, { vol: 0.1, cutoff: 4000, sweepTo: 200, flat: true });
      tone(ctx, 70, 0.5, { type: "sine", vol: 0.1, slideTo: 30 });
      noise(ctx, 0.05, { vol: 0.09, cutoff: 6000 });
      break;
    case "ko-star":
      // スターKO: 飛んでいく笛音 (上昇するホイッスル。本家は
      // "Ascending Whistles" 系の音で、吹っ飛び中はジェット機のような音)。
      tone(ctx, 900, 0.7, { type: "sine", vol: 0.05, slideTo: 2400 });
      noise(ctx, 0.5, { vol: 0.02, cutoff: 2500, sweepTo: 4000 });
      break;
    case "fly-whistle":
      // V-2806-NEW1: ふっとび中の口笛音 (本家 SmashWiki「Super Smash Bros.
      // Ultimate」: "If dealt enough knockback, they will also play a
      // whistling sound while flying, akin to a jet plane")。ko-star の
      // 0.7秒より長く (1.2秒)、低めからゆっくり上昇するホイッスル＋風切り音。
      // エンジンの flyWhistleT (タンブル開始で 1.2秒立つ) の立ち上がりで
      // UI 側が鳴らす (Game 側の配線は 3人目への申し送り。レポート参照)。
      tone(ctx, 700, 1.2, { type: "sine", vol: 0.04, slideTo: 2200 });
      noise(ctx, 1.0, { vol: 0.02, cutoff: 1800, sweepTo: 3500 });
      break;
    case "respawn":
      // 復活: 復活台が現れるポン＋柔らかい着地。
      tone(ctx, 300, 0.12, { type: "triangle", vol: 0.05, slideTo: 600 });
      noise(ctx, 0.06, { vol: 0.03, cutoff: 900, delay: 0.1 });
      break;
    case "zoom-finish":
      // フィニッシュズーム (赤): 本家は「ピン＋剣の斬撃の音」
      // (SmashWiki "Special Zoom": "akin to a ping hit combined with
      // the sound of slashing swords")。高めのピン＋帯域が下がる斬撃ノイズ。
      tone(ctx, 2500, 0.12, { type: "sine", vol: 0.06, slideTo: 3200 });
      tone(ctx, 3600, 0.06, { type: "triangle", vol: 0.025, delay: 0.01 });
      noise(ctx, 0.18, { vol: 0.06, cutoff: 4000, sweepTo: 800 });
      break;
    case "zoom-special":
      // スペシャルズーム (青): 本家は KO アッパーカットの音
      // (Smash 4 ではリトル・マックの KO アッパーカット専用だった音)。
      // 低いドン＋金属的なキン。
      tone(ctx, 200, 0.2, { type: "sine", vol: 0.07, slideTo: 60 });
      tone(ctx, 1800, 0.1, { type: "triangle", vol: 0.04, slideTo: 2400 });
      noise(ctx, 0.12, { vol: 0.05, cutoff: 5000 });
      break;

    // ---- 移動・着地 ----
    case "jump":
      tone(ctx, 300, 0.08, { type: "sine", vol: 0.03, slideTo: 500 });
      break;
    case "double-jump":
      tone(ctx, 400, 0.1, { type: "sine", vol: 0.035, slideTo: 700 });
      noise(ctx, 0.08, { vol: 0.02, cutoff: 1500, sweepTo: 3000 });
      break;
    case "land":
      tone(ctx, 140, 0.06, { type: "sine", vol: 0.04, slideTo: 80 });
      noise(ctx, 0.04, { vol: 0.025, cutoff: 800 });
      break;
    case "land-hard":
      tone(ctx, 110, 0.1, { type: "sine", vol: 0.06, slideTo: 55 });
      noise(ctx, 0.08, { vol: 0.04, cutoff: 1000 });
      break;

    // ---- 掴み・投げ ----
    case "grab":
      noise(ctx, 0.05, { vol: 0.05, cutoff: 2000 });
      tone(ctx, 180, 0.04, { type: "square", vol: 0.04 });
      break;
    case "grab-hit":
      hitCore(ctx, 220, 150, 0.05, 0.04, 3000);
      break;
    case "throw":
      // 投げの風切り音 (帯域が上がるノイズ)。
      noise(ctx, 0.12, { vol: 0.04, cutoff: 800, sweepTo: 3000 });
      break;
    case "pummel":
      hitCore(ctx, 220, 150, 0.05, 0.04, 3000);
      break;

    // ---- 回避・受け身 ----
    case "tech":
      noise(ctx, 0.05, { vol: 0.05, cutoff: 3500 });
      tone(ctx, 500, 0.05, { type: "square", vol: 0.04, slideTo: 300 });
      break;
    case "footstool":
      // ふみつけ: バネのようなポヨン (上昇して戻る)。
      tone(ctx, 400, 0.09, { type: "triangle", vol: 0.05, slideTo: 800 });
      break;
    case "ledge-grab":
      // 崖つかみ: 崖に手を掛けるカチッという短い金属音＋布の擦れ。
      tone(ctx, 1400, 0.05, { type: "triangle", vol: 0.05, slideTo: 1800 });
      noise(ctx, 0.04, { vol: 0.03, cutoff: 2500 });
      break;
    case "air-dodge":
      noise(ctx, 0.12, { vol: 0.035, cutoff: 1200, sweepTo: 2500 });
      break;
    case "roll":
      noise(ctx, 0.15, { vol: 0.03, cutoff: 600, sweepTo: 1800 });
      break;
    case "spot-dodge":
      noise(ctx, 0.09, { vol: 0.035, cutoff: 1000, sweepTo: 2200 });
      break;

    // ---- 試合の流れ ----
    case "countdown":
      // 3・2・1 は同じ短いビープ。本家のカウントと同じ高さの目安。
      tone(ctx, 880, 0.12, { type: "sine", vol: 0.06 });
      break;
    case "go":
      // GO!: 高めの長いチャイム＋倍音。
      tone(ctx, 1320, 0.35, { type: "sine", vol: 0.07 });
      tone(ctx, 1760, 0.2, { type: "triangle", vol: 0.03, delay: 0.02 });
      break;
    case "game":
      // 「GAME!」の短い 2 音。
      beeps(ctx, [[660, 0.15, 0], [990, 0.2, 0.15]], "square", 0.05);
      break;
    case "game-set":
      // 「GAME SET!」の短い上昇 3 音 (ドミソのアルペジオ)。
      // 本家のジングルの旋律の転写ではなく、掛け声の雰囲気だけの短い音。
      beeps(ctx, [[523, 0.12, 0], [659, 0.12, 0.12], [784, 0.22, 0.24]], "square", 0.05);
      break;

    // ---- 観客 ----
    case "crowd":
      // ざわめき: 帯域の違うノイズを 2 層重ねる (0.8 秒)。
      noise(ctx, 0.8, { vol: 0.025, cutoff: 600, flat: true });
      noise(ctx, 0.8, { vol: 0.02, cutoff: 1200, flat: true, delay: 0.05 });
      break;
    case "crowd-cheer":
      // 大歓声: ざわめき＋高めのノイズ＋3 段の盛り上がり。
      // soundeffects wiki: Ultimate の歓声は "Crowd Reaction Shock" 系。
      noise(ctx, 1.2, { vol: 0.05, cutoff: 1500, flat: true });
      noise(ctx, 0.5, { vol: 0.04, cutoff: 2500, delay: 0.1 });
      noise(ctx, 0.5, { vol: 0.04, cutoff: 2500, delay: 0.5 });
      break;
    case "crowd-gasp":
      // R-1706-NEW2: どよめき (吹っ飛ばされて崖際へ生還した瞬間の「おおっ」)。
      // 短く鋭い盛り上がり: 帯域が上がるノイズのひと息 (0.45 秒)。
      noise(ctx, 0.45, { vol: 0.045, cutoff: 500, sweepTo: 2600, flat: true });
      noise(ctx, 0.3, { vol: 0.025, cutoff: 1800, delay: 0.05 });
      break;
    case "crowd-big":
      // R-1706-NEW2: 大歓声 (1 撃で複数人に大ダメージ・複数人同時 KO)。
      // crowd-cheer より長く (2.2 秒) 大きく、層を重ねる。
      noise(ctx, 2.2, { vol: 0.07, cutoff: 1500, flat: true });
      noise(ctx, 0.8, { vol: 0.05, cutoff: 2600, delay: 0.08 });
      noise(ctx, 0.8, { vol: 0.05, cutoff: 2600, delay: 0.6 });
      noise(ctx, 0.8, { vol: 0.045, cutoff: 2600, delay: 1.2 });
      break;

    // ---- UI ----
    case "select":
      tone(ctx, 1000, 0.05, { type: "sine", vol: 0.04 });
      break;
    case "cursor":
      tone(ctx, 1200, 0.03, { type: "square", vol: 0.03 });
      break;
    case "confirm":
      beeps(ctx, [[880, 0.06, 0], [1320, 0.08, 0.06]], "sine", 0.045);
      break;
    case "back":
      beeps(ctx, [[660, 0.06, 0], [440, 0.08, 0.06]], "sine", 0.04);
      break;
  }
}
