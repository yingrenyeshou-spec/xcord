"use client";
import { createContext, useCallback, useContext, useRef, useState } from "react";
import { useVoiceChannel, VoicePeer } from "@/hooks/useVoiceChannel";

interface VoiceCallTarget {
  channelId: string;
  channelName: string;
  // グループ通話では null（仮想ルーム group:<id>）。
  serverId: string | null;
}

interface VoiceCallContextValue {
  joined: boolean;
  joining: boolean;
  localStream: MediaStream | null;
  peers: VoicePeer[];
  videoEnabled: boolean;
  audioEnabled: boolean;
  screenSharing: boolean;
  deafened: boolean;
  noiseSuppression: boolean;
  toggleNoiseSuppression: () => void;
  pttEnabled: boolean;
  setPttEnabled: (next: boolean) => void;
  pttActive: boolean;
  setStageAudience: (next: boolean) => void;
  channelId: string | null;
  channelName: string | null;
  serverId: string | null;
  join: (
    target: VoiceCallTarget,
    userId: string,
    name: string,
    video: boolean,
    extras?: { displayName?: string; avatarUrl?: string }
  ) => Promise<void>;
  leave: () => void;
  toggleVideo: () => void;
  toggleAudio: () => void;
  toggleScreenShare: () => void;
  toggleDeafen: () => void;
}

const VoiceCallContext = createContext<VoiceCallContextValue | null>(null);

// レイアウトに1つだけ配置し、どのページに遷移してもボイスチャット接続が切れないようにする
export function VoiceCallProvider({ children }: { children: React.ReactNode }) {
  const voice = useVoiceChannel();
  const [target, setTarget] = useState<VoiceCallTarget | null>(null);
  const targetRef = useRef<VoiceCallTarget | null>(null);
  const [deafened, setDeafened] = useState(false);
  // ミュート解除復元用: 「スピーカーをミュート」を押した時点でマイクがONだったかを覚えておく
  const micWasOnBeforeDeafenRef = useRef(false);

  const join = useCallback(async (
    nextTarget: VoiceCallTarget,
    userId: string,
    name: string,
    video: boolean,
    extras?: { displayName?: string; avatarUrl?: string }
  ) => {
    // 参加処理の実行中は二重参加を防ぐため何もしない（対象チャンネルの上書きもしない）。
    if (voice.joining) return;
    // 既に別のボイスチャンネルに参加中の場合は、そちらを離脱してから新しいチャンネルに参加する
    if (voice.joined && targetRef.current && targetRef.current.channelId !== nextTarget.channelId) {
      voice.leave();
    }
    targetRef.current = nextTarget;
    setTarget(nextTarget);
    try {
      await voice.join(nextTarget.channelId, userId, name, video, extras);
    } catch (e) {
      // 参加に失敗したら対象を戻す（VoiceStatusBar 等に残らないようにする）。
      targetRef.current = null;
      setTarget(null);
      // マイク／カメラの許可拒否などをトーストで知らせる（CallModal と同じ文言）。
      window.dispatchEvent(new CustomEvent("app:toast", {
        detail: { text: "マイク・カメラへのアクセス、または通信の確立に失敗しました" },
      }));
      throw e;
    }
  }, [voice]);

  const leave = useCallback(() => {
    voice.leave();
    targetRef.current = null;
    setTarget(null);
    // 切断時にスピーカーミュートをリセットする。再参加しても無音のままにならない。
    setDeafened(false);
    micWasOnBeforeDeafenRef.current = false;
  }, [voice]);

  // Discordの「スピーカーをミュート」相当: 相手の音声再生を止めると同時に、
  // 自分のマイクも自動でミュートする(解除時はミュート前のマイク状態に戻す)
  const toggleDeafen = useCallback(() => {
    setDeafened((prev) => {
      const next = !prev;
      if (next) {
        micWasOnBeforeDeafenRef.current = voice.audioEnabled;
        if (voice.audioEnabled) voice.toggleAudio();
      } else if (micWasOnBeforeDeafenRef.current && !voice.audioEnabled) {
        voice.toggleAudio();
      }
      return next;
    });
  }, [voice]);

  return (
    <VoiceCallContext.Provider
      value={{
        joined: voice.joined,
        joining: voice.joining,
        localStream: voice.localStream,
        peers: voice.peers,
        videoEnabled: voice.videoEnabled,
        audioEnabled: voice.audioEnabled,
        screenSharing: voice.screenSharing,
        deafened,
        channelId: target?.channelId || null,
        channelName: target?.channelName || null,
        serverId: target?.serverId || null,
        join,
        leave,
        toggleVideo: voice.toggleVideo,
        toggleAudio: voice.toggleAudio,
        toggleScreenShare: voice.toggleScreenShare,
        toggleDeafen,
        noiseSuppression: voice.noiseSuppression,
        toggleNoiseSuppression: voice.toggleNoiseSuppression,
        pttEnabled: voice.pttEnabled,
        setPttEnabled: voice.setPttEnabled,
        pttActive: voice.pttActive,
        setStageAudience: voice.setStageAudience,
      }}
    >
      {children}
    </VoiceCallContext.Provider>
  );
}

export function useVoiceCall() {
  const ctx = useContext(VoiceCallContext);
  if (!ctx) throw new Error("useVoiceCall must be used within a VoiceCallProvider");
  return ctx;
}
