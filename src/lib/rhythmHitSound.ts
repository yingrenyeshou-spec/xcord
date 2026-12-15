// リズムゲームのヒット音 (タンバリン / シェイカー風の「シャン」)。
// WebAudio で合成する (音源ファイル不要):
//   - 破裂 (トランジェント): 最初の数msに明るいノイズのパチッという破裂音。
//   - シェイカー: ノイズバーストをハイパス (6kHz) で通し 80ms で減衰。
//   - ジングル: 高い金属的な倍音 3 つ (5.2 / 7.1 / 9.3kHz) を 70ms で減衰。
//   - リバーブ: 生成したインパルス応答のコンボルバーで短い残響 (0.35秒)。
// 音量は控えめ (マスター 0.22 × 曲の音量)。volume が 0 (ミュート) なら
// 何もしない。AudioContext は呼び出し側が用意して使い回す。

// リバーブ用のインパルス応答 (指数減衰ノイズ)。毎ヒット生成すると重いため
// 作って使い回す。サンプルレートが違う AudioContext の場合は作り直す。
let reverbIR: AudioBuffer | null = null;
function getReverbIR(ctx: AudioContext): AudioBuffer {
  if (reverbIR && reverbIR.sampleRate === ctx.sampleRate) return reverbIR;
  const dur = 0.35;
  const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) {
      const p = 1 - i / len;
      d[i] = (Math.random() * 2 - 1) * p * p * p;
    }
  }
  reverbIR = buf;
  return buf;
}

export function playRhythmHitSound(ctx: AudioContext, volume: number, power = 1): void {
  if (!ctx || volume <= 0) return;
  if (ctx.state === "suspended") void ctx.resume();
  const t = ctx.currentTime;
  // マスター (曲を邪魔しない音量。2026-11-20 ユーザー要望で 0.14→0.22 に)。
  const master = ctx.createGain();
  master.gain.value = 0.22 * volume * Math.min(1.25, Math.max(0.6, power));
  master.connect(ctx.destination);

  // ヒット音のバス：ドライはそのままマスターへ、ウェットはリバーブ経由。
  const bus = ctx.createGain();
  bus.connect(master);
  const verb = ctx.createConvolver();
  verb.buffer = getReverbIR(ctx);
  const wet = ctx.createGain();
  wet.gain.value = 0.3;
  bus.connect(verb);
  verb.connect(wet);
  wet.connect(master);

  // 破裂：最初の数msの明るいトランジェント (はじける感じ)。
  const clickLen = Math.max(1, Math.floor(ctx.sampleRate * 0.012));
  const clickBuf = ctx.createBuffer(1, clickLen, ctx.sampleRate);
  const clickData = clickBuf.getChannelData(0);
  for (let i = 0; i < clickLen; i++) {
    clickData[i] = (Math.random() * 2 - 1) * (1 - i / clickLen);
  }
  const click = ctx.createBufferSource();
  click.buffer = clickBuf;
  const clickHp = ctx.createBiquadFilter();
  clickHp.type = "highpass";
  clickHp.frequency.value = 8000;
  const clickGain = ctx.createGain();
  clickGain.gain.setValueAtTime(1.4, t);
  clickGain.gain.exponentialRampToValueAtTime(0.001, t + 0.012);
  click.connect(clickHp);
  clickHp.connect(clickGain);
  clickGain.connect(bus);
  click.start(t);
  click.stop(t + 0.012);

  // シェイカー: 短いノイズバースト + ハイパス。
  const len = Math.max(1, Math.floor(ctx.sampleRate * 0.09));
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) {
    data[i] = (Math.random() * 2 - 1) * (1 - i / len);
  }
  const noise = ctx.createBufferSource();
  noise.buffer = buf;
  const hp = ctx.createBiquadFilter();
  hp.type = "highpass";
  hp.frequency.value = 6000;
  const ng = ctx.createGain();
  ng.gain.setValueAtTime(1, t);
  ng.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
  noise.connect(hp);
  hp.connect(ng);
  ng.connect(bus);
  noise.start(t);
  noise.stop(t + 0.09);

  // ジングル: 高い金属的な倍音 3 つ (少し長めに響かせてシャンと鳴らす)。
  for (const f of [5230, 7120, 9310]) {
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.value = f;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.55, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.07);
    osc.connect(g);
    g.connect(bus);
    osc.start(t);
    osc.stop(t + 0.075);
  }
}
