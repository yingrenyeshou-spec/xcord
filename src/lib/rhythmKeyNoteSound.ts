// 黄色いキーポイントノーツのヒット音。通常のシャン音 (playRhythmHitSound)
// を少し大きく鳴らし、明るいキラキラ (高い倍音のアルペジオ) を重ねる
// ことで、通常ノーツより強く・明るくシャンと鳴る。
// rhythmHitSound.ts には触らず、ここから呼ぶだけ。
import { playRhythmHitSound } from "./rhythmHitSound";

/** キーポイントノーツを叩いたときの音。volume は曲の音量 (0..1)。 */
export function playRhythmKeyNoteSound(ctx: AudioContext, volume: number): void {
  if (!ctx || volume <= 0) return;
  // 通常のシャン音を 1.5 倍 (上限 1.0) で鳴らす。
  playRhythmHitSound(ctx, Math.min(1, volume * 1.5));
  // 明るいキラキラ: 高い倍音 3 つを少しずつずらして鳴らす。
  const t = ctx.currentTime;
  const parts: { freq: number; gain: number; decay: number; delay: number }[] = [
    { freq: 11750, gain: 0.32, decay: 0.09, delay: 0 },
    { freq: 14100, gain: 0.24, decay: 0.07, delay: 0.008 },
    { freq: 16480, gain: 0.16, decay: 0.05, delay: 0.016 },
  ];
  for (const p of parts) {
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.value = p.freq;
    const g = ctx.createGain();
    const start = t + p.delay;
    g.gain.setValueAtTime(p.gain * volume, start);
    g.gain.exponentialRampToValueAtTime(0.001, start + p.decay);
    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(start);
    osc.stop(start + p.decay + 0.01);
  }
}
