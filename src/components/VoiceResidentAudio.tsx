"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Volume2 } from "lucide-react";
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
  // 2026-12-13 連続スイープ 2141 #45: 自動再生が拒否されると従来は
  // 無音のまま復旧しなかった (DM側 RemoteAudio の双子漏れ)。拒否を
  // 検知したら再生ボタンを出し、次のポインタ／キー操作でも再試行する。
  const [playBlocked, setPlayBlocked] = useState(false);
  const tryPlay = useCallback(() => {
    const el = audioRef.current;
    if (!el || !el.srcObject) return;
    // srcObject 差し替え直後の AbortError で誤表示しないよう、実際に
    // 止まっているときだけブロック表示にする (DM側と同型)。
    void el.play().then(() => setPlayBlocked(false)).catch(() => setPlayBlocked(!!audioRef.current?.paused));
  }, []);
  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.srcObject = stream ?? null;
    el.volume = readPeerVolume(userId);
    el.muted = deafened;
    if (stream) tryPlay();
    else setPlayBlocked(false);
  }, [stream, userId, deafened, tryPlay]);
  useEffect(() => {
    if (!playBlocked) return;
    const retry = () => tryPlay();
    window.addEventListener("pointerdown", retry);
    window.addEventListener("keydown", retry);
    return () => {
      window.removeEventListener("pointerdown", retry);
      window.removeEventListener("keydown", retry);
    };
  }, [playBlocked, tryPlay]);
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
  return (
    <>
      <audio ref={audioRef} autoPlay playsInline aria-hidden="true" className="hidden" />
      {playBlocked && (
        <button
          type="button"
          onClick={tryPlay}
          className="fixed bottom-24 left-1/2 -translate-x-1/2 z-[120] rounded-full bg-red-500 text-white text-sm font-bold px-4 py-2 shadow-2xl flex items-center gap-2"
        >
          <Volume2 size={16} /> 音声が再生されていません。タップして再生
        </button>
      )}
    </>
  );
}

export default function VoiceResidentAudio() {
  const { peers, deafened } = useVoiceCall();
  return (
    // 再生ブロック時のボタンが見えるよう、ラッパーは隠さない
    // (<audio> 自体は hidden。#45)。
    <div>
      {peers
        .filter((p) => p.stream)
        .map((p) => (
          <PeerAudio key={p.socketId} userId={p.userId} stream={p.stream ?? null} deafened={deafened} />
        ))}
    </div>
  );
}
