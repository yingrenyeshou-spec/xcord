"use client";
import { getCallDeviceId } from "./callDevices";

// 2026-12-16 日次 #22: 相手ごとの音量を 200% まで上げられるようにする。
// HTMLMediaElement.volume は 1 が上限のため、1 を超える分は
// WebAudio の GainNode 経由で増幅する。1 以下で GainNode 未作成なら
// 従来通り element.volume だけを使う (出力先 setSinkId を壊さない)。
type GainEntry = { ctx: AudioContext; gain: GainNode };
const entries = new WeakMap<HTMLMediaElement, GainEntry>();

export function applyPeerVolume(el: HTMLMediaElement | null, volume: number): void {
  if (!el || !Number.isFinite(volume)) return;
  const v = Math.min(2, Math.max(0, volume));
  const existing = entries.get(el);
  if (!existing && v <= 1) {
    el.volume = v;
    return;
  }
  try {
    let entry = existing;
    if (!entry) {
      const ctx = new AudioContext();
      const source = ctx.createMediaElementSource(el);
      const gain = ctx.createGain();
      source.connect(gain);
      gain.connect(ctx.destination);
      entry = { ctx, gain };
      entries.set(el, entry);
      // 選択済みスピーカーがあれば AudioContext 側にも付ける (対応ブラウザのみ)。
      applyPeerVolumeSink(el);
    }
    el.volume = 1;
    entry.gain.gain.value = v;
    if (entry.ctx.state === "suspended") void entry.ctx.resume().catch(() => {});
  } catch {
    // WebAudio が使えない環境では 100% までに倒す。
    el.volume = Math.min(1, v);
  }
}

// 2026-12-16 連続スイープ 2141 通話 #4: 一度 100% 超にして GainNode
// 経由になると、要素側 applyCallSpeaker (el.setSinkId) では出力先が
// 変わらなかった (実際の出力は AudioContext 側)。デバイス変更時は
// 常駐音声層がこちらも呼んで ctx.setSinkId を付け直す。GainNode 未作成
// の要素では何もしない (要素側 setSinkId が効く)。既定へ戻す選択
// (保存IDなし) は setSinkId("") で反映する。
export function applyPeerVolumeSink(el: HTMLMediaElement | null): void {
  if (!el) return;
  const entry = entries.get(el);
  if (!entry) return;
  const ctxWithSink = entry.ctx as AudioContext & { setSinkId?: (id: string) => Promise<void> };
  if (typeof ctxWithSink.setSinkId !== "function") return;
  void ctxWithSink.setSinkId(getCallDeviceId("audiooutput") || "").catch(() => {});
}
