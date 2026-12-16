"use client";
import { useCallback, useState } from "react";

// 相手ごとの音量（0〜2。2026-12-16 日次 #22 で 200% まで）。localStorage（xcord.peerVolumes）にユーザー単位で保存し、
// ボイスチャンネルでもグループ通話でも同じ音量になる。
export function usePeerVolume(userId: string): [number, (v: number) => void] {
  const [volume, setVolumeState] = useState(() => {
    try {
      const map = JSON.parse(localStorage.getItem("xcord.peerVolumes") || "{}");
      const v = map[userId];
      return typeof v === "number" && v >= 0 && v <= 2 ? v : 1;
    } catch {
      return 1;
    }
  });
  const setVolume = useCallback((v: number) => {
    const clamped = Math.min(2, Math.max(0, v));
    setVolumeState(clamped);
    try {
      const map = JSON.parse(localStorage.getItem("xcord.peerVolumes") || "{}");
      map[userId] = clamped;
      localStorage.setItem("xcord.peerVolumes", JSON.stringify(map));
    } catch {}
    // 2026-12-07 blitz I班 #2: 常駐音声層（VoiceResidentAudio）へ即時反映する。
    // タイル側の <video> は muted のため、音量の実体は常駐 <audio> が持つ。
    try {
      window.dispatchEvent(new CustomEvent("xcord:peer-volume-changed", { detail: { userId, volume: clamped } }));
    } catch {}
  }, [userId]);
  return [volume, setVolume];
}
