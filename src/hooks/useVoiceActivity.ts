"use client";
import { useEffect, useRef, useState } from "react";

// 開発者コンソールにメッセージを流す用途で、ビルド時の Tree Shaking で
// 落とされないよう type として import する(ここでは副作用実行は無用)。
//
// マイク音声のRMS (Root Mean Square) を毎フレーム計算する小型フック。
// Discord の「M が光る」インジケータを再現するわけではないが、
// 「話している時はアバター周りが緑に光る」の強度を声量に比例させるために、
// あとは「誰も喋っていない時はゼロにする」の2点だけが必要だった。
// 詳細: ffmpeg-wasm / Web Audio API の AnalyserNode / または単に time domain を
// sqrt(mean(square)) する。最軽量・依存ゼロで動く後者を選択している。
//
// Discord公式クライアントは local mic のレベルを自分側でも可視化しているので、
// 「このサイトだからできること」として喋っている時だけフォーカス枠を強くし、
// 声が小さい時はぼんやり光る UI を被せている(コードでは rgba の alpha として伝搬)。

export function useMicLevel(stream: MediaStream | null | undefined, enabled: boolean = true): number {
  const [level, setLevel] = useState(0);
  const samplingTimerRef = useRef<number | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const bufRef = useRef<Uint8Array | null>(null);
  // 最後に非ゼロだった時間を覚えて、話し終わってから素早く 0 に戻すために使う。
  const lastNonZeroAtRef = useRef<number>(0);
  // 2026-12-13 連続スイープ 0541 #30: 減衰の開始値。従来は話し終わりの
  // 瞬間に level が 1.0 から減衰し始め、発言リングが最大へ跳ねていた。
  const lastLevelRef = useRef<number>(0);
  const startTimeRef = useRef<number>(0);

  useEffect(() => {
    if (!stream || !enabled) {
      setLevel(0);
      return;
    }
    const audioTracks = stream.getAudioTracks();
    if (audioTracks.length === 0) return;
    // 2026-12-15 グループ通話調査: トラックが無効でもここで諦めない。
    // PTT 中は audioEnabled=true のままトラックだけ無効で、Vキー押下で
    // enabled=true になっても enabled prop は変わらず effect が再実行
    // されないため、アナライザが作られず発言リングが一生光らなかった。
    // 無効中は tick 側で 0 に倒す。

    let cancelled = false;
    try {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      const ctx = new AudioCtx();
      if (ctx.state === "suspended") ctx.resume().catch(() => {});
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.6;
      source.connect(analyser);
      const buf: Uint8Array = new Uint8Array(new ArrayBuffer(analyser.fftSize));

      ctxRef.current = ctx;
      sourceRef.current = source;
      analyserRef.current = analyser;
      bufRef.current = buf;
      startTimeRef.current = performance.now();

      const tick = () => {
        if (cancelled) return;
        if (document.hidden) {
          setLevel((prev) => prev === 0 ? prev : 0);
          return;
        }
        const a = analyserRef.current;
        const b = bufRef.current;
        if (a && b) {
          a.getByteTimeDomainData(b as any);
          // time domain は 0..255, 中心が 128。RMSを計算
          let sumSq = 0;
          for (let i = 0; i < b.length; i++) {
            const v = (b[i] - 128) / 128;
            sumSq += v * v;
          }
          const rms = Math.sqrt(sumSq / b.length);
          // ミュート／PTT解放中 (トラック無効・終了) は無音として扱う。
          const micOpen = stream.getAudioTracks().some((t) => t.enabled && t.readyState === "live");
          // 軽い gate: ノイズフロア以下は 0 にする
          const gated = !micOpen || rms < 0.01 ? 0 : Math.min(1, rms * 2.6);
          if (gated > 0) {
            lastNonZeroAtRef.current = performance.now();
            lastLevelRef.current = gated;
          }
          // 話し終わってから約 350ms で 0 に戻す(UI がぱったり消えるのを防ぐ)。
          // 減衰は直前のレベルから始める (1.0 から始めると最大へ跳ねる)。
          const sinceLast = performance.now() - lastNonZeroAtRef.current;
          const decayed = gated > 0 ? gated : lastLevelRef.current * Math.max(0, (350 - sinceLast) / 350);
          // 2026-12-15 グループ通話調査: 毎フレーム setLevel すると無音時も
          // タイルが 60fps で再描画され続ける。0.02 刻みに丸め、変化が
          // 無いときは state を触らない。
          const quantized = Math.round(decayed * 50) / 50;
          setLevel((prev) => (prev === quantized ? prev : quantized));
        }
      };
      // 発言リングは視覚補助なので、60fpsの毎フレーム解析は不要。
      // 20Hzに落としても反応は十分速く、通話中のCPU処理を抑えられる。
      tick();
      samplingTimerRef.current = window.setInterval(tick, 50);
    } catch {
      // ブラウザが Audio API を許可しないケース(SSRや権限不足)はサイレントにフォールバック
      setLevel(0);
    }

    return () => {
      cancelled = true;
      if (samplingTimerRef.current !== null) window.clearInterval(samplingTimerRef.current);
      samplingTimerRef.current = null;
      try { sourceRef.current?.disconnect(); } catch {}
      try { analyserRef.current?.disconnect(); } catch {}
      if (ctxRef.current && ctxRef.current.state !== "closed") {
        ctxRef.current.close().catch(() => {});
      }
      ctxRef.current = null;
      sourceRef.current = null;
      analyserRef.current = null;
      bufRef.current = null;
      setLevel(0);
    };
  }, [stream, enabled]);

  return level;
}

// リングの GIF/Movie は使いませんが、このアプリ独特の機能として
// 「声量に比例してアバターの縁取りが強くなる」インジケータを提供する。
// 値は 0..1 の振れ幅を想定(0 で枠なし、1 で一番強い発光)。
export function speakingRingStyle(level: number): React.CSSProperties | undefined {
  if (!level) return undefined;
  // 緑系 --discord-green を基準に、声量でalphaを 0.35..1.0 に振る。
  // level * 1.6 で quick attack, +0.35 で常時うっすら。max 0.95。
  const alpha = Math.min(0.95, 0.35 + level * 1.4);
  return {
    boxShadow: `0 0 0 ${2 + level * 2}px rgba(35,165,90,${alpha}), 0 0 ${8 + level * 14}px rgba(35,165,90,${alpha * 0.6})`,
  };
}
