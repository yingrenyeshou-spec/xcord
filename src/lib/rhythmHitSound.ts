// リズムゲームのヒット音 (タンバリン / シェイカー風の「シャン」)。
// WebAudio で合成する (音源ファイル不要):
//   - シェイカー: ノイズバーストをハイパス (6kHz) で通し 80ms で減衰。
//   - ジングル: 高い金属的な倍音 3 つ (5.2 / 7.1 / 9.3kHz) を 45ms で減衰。
// 音量は控えめ (マスター 0.14 × 曲の音量)。volume が 0 (ミュート) なら
// 何もしない。AudioContext は呼び出し側が用意して使い回す。
export function playRhythmHitSound(ctx: AudioContext, volume: number): void {
  if (!ctx || volume <= 0) return;
  if (ctx.state === "suspended") void ctx.resume();
  const t = ctx.currentTime;
  // マスター (曲を邪魔しない音量)。
  const master = ctx.createGain();
  master.gain.value = 0.14 * volume;
  master.connect(ctx.destination);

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
  ng.connect(master);
  noise.start(t);
  noise.stop(t + 0.09);

  // ジングル: 高い金属的な倍音 3 つ (短い減衰)。
  for (const f of [5230, 7120, 9310]) {
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.value = f;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.5, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.045);
    osc.connect(g);
    g.connect(master);
    osc.start(t);
    osc.stop(t + 0.05);
  }
}
