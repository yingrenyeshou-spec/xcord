"use client";
import { useEffect, useRef } from "react";
import { useVoiceCall } from "@/contexts/VoiceCallContext";
import { applyCallSpeaker, CALL_DEVICE_CHANGED_EVENT } from "@/lib/callDevices";

// 2026-12-07 blitz I班 #2: ボイスチャンネル参加中の常駐・隠し音声層。
// VoiceCallProvider（(main) レイアウト層）に置き、ページを移動しても
// アンマウントされないため、どの画面にいても相手の声が聞こえ続ける。
// これが唯一の再生口：チャンネル画面・グループパネル・GameVideoCall の
// PeerTile 側の <video> は muted にし、二重再生を防ぐ（ScreenShareView は
// 従来から muted）。画面共有のシステム音声も peer.stream にマージ済みの
// ため、ここで一緒に再生される。
// 音量は PeerTile のスライダーと同じ xcord.peerVolumes を読む
// （usePeerVolume の setVolume が xcord:peer-volume-changed を送る）。

function readPeerVolume(userId: string): number {
  try {
    const map = JSON.parse(localStorage.getItem("xcord.peerVolumes") || "{}");
    const v = map[userId];
    return typeof v === "number" && v >= 0 && v <= 1 ? v : 1;
  } catch {
    return 1;
  }
}

function PeerAudio({ userId, stream, deafened }: { userId: string; stream: MediaStream | null; deafened: boolean }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.srcObject = stream ?? null;
    el.volume = readPeerVolume(userId);
    el.muted = deafened;
    if (stream) void el.play().catch(() => {});
  }, [stream, userId, deafened]);
  // 2026-12-10 連続スイープ 0541 通話 #15: 選択した出力先を付ける。
  useEffect(() => {
    const apply = () => { if (audioRef.current) void applyCallSpeaker(audioRef.current); };
    void apply();
    window.addEventListener(CALL_DEVICE_CHANGED_EVENT, apply);
    return () => window.removeEventListener(CALL_DEVICE_CHANGED_EVENT, apply);
  }, [stream]);
  // PeerTile のスライダー操作を即時反映する（usePeerVolume が送るイベント）。
  useEffect(() => {
    const onVolume = (e: Event) => {
      const d = (e as CustomEvent<{ userId?: string; volume?: number }>).detail;
      if (d?.userId !== userId || !audioRef.current) return;
      audioRef.current.volume = Math.min(1, Math.max(0, Number(d.volume) || 0));
    };
    window.addEventListener("xcord:peer-volume-changed", onVolume);
    return () => window.removeEventListener("xcord:peer-volume-changed", onVolume);
  }, [userId]);
  return <audio ref={audioRef} autoPlay playsInline aria-hidden="true" className="hidden" />;
}

export default function VoiceResidentAudio() {
  const { peers, deafened } = useVoiceCall();
  return (
    <div aria-hidden="true" className="hidden">
      {peers
        .filter((p) => p.stream)
        .map((p) => (
          <PeerAudio key={p.socketId} userId={p.userId} stream={p.stream ?? null} deafened={deafened} />
        ))}
    </div>
  );
}
