"use client";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useSession } from "next-auth/react";
import { useVoiceChannel, VoicePeer } from "@/hooks/useVoiceChannel";
import { getSocket } from "@/lib/socket";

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
  /** 自分の画面共有トラックだけを入れたストリーム（共有中でなければ null）。 */
  localScreenStream: MediaStream | null;
  peers: VoicePeer[];
  videoEnabled: boolean;
  audioEnabled: boolean;
  screenSharing: boolean;
  deafened: boolean;
  /** DM通話中かどうか (GlobalCallManager が app:dm-call-state で知らせる)。 */
  dmCallActive: boolean;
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
  const { data: session } = useSession();
  const meId = (session?.user as any)?.id as string | undefined;
  const [target, setTarget] = useState<VoiceCallTarget | null>(null);
  const targetRef = useRef<VoiceCallTarget | null>(null);
  const [deafened, setDeafened] = useState(false);
  // #3: 再接続時に voice:join を再送するための直近の参加引数。
  const lastJoinRef = useRef<{
    userId: string;
    name: string;
    video: boolean;
    extras?: { displayName?: string; avatarUrl?: string };
  } | null>(null);
  // #8: DM通話中かどうか。GlobalCallManager が app:dm-call-state で知らせる。
  const [dmCallActive, setDmCallActive] = useState(false);
  // ミュート解除復元用: 「スピーカーをミュート」を押した時点でマイクがONだったかを覚えておく
  const micWasOnBeforeDeafenRef = useRef(false);
  // C-P1-4: 直近の自分のスピーカー状態（stage:speakers 受信時の変化検出用）。
  const prevSpeakerRef = useRef<boolean | null>(null);
  const voiceRef = useRef(voice);
  useEffect(() => { voiceRef.current = voice; });

  // #3: ソケット再接続時に参加中のボイスチャンネルへ voice:join を再送する。
  // ソケットオブジェクトは再接続でも同一のため、useVoiceChannel の
  // リスナー (voice:state 等) は残っている。サーバー側の voiceRooms
  // メンバーシップだけが切断時に消えるため、join の再送だけで復帰できる。
  // 参加中でなければ送らない。video/audio は現在の状態を送る
  // (参加後にカメラを付けた場合でもサーバー側の表示が戻らないようにする)。
  // screenSharing も現在の状態を送る (送らないとサーバー側が false で
  // 上書きし、共有中の画面が他参加者の小さいカメラ枠に押し込まれる)。
  useEffect(() => {
    const s = getSocket();
    const onConnect = () => {
      const t = targetRef.current;
      const v = voiceRef.current;
      const args = lastJoinRef.current;
      if (!t || !v.joined || !args) return;
      s.emit("voice:join", {
        channelId: t.channelId,
        userId: args.userId,
        name: args.name,
        video: v.videoEnabled,
        audio: v.audioEnabled,
        screenSharing: v.screenSharing,
        displayName: args.extras?.displayName,
        avatarUrl: args.extras?.avatarUrl,
      });
    };
    s.on("connect", onConnect);
    return () => {
      s.off("connect", onConnect);
    };
  }, []);

  // #8: DM通話の開始・終了を GlobalCallManager から受け取る。
  useEffect(() => {
    const onDmCallState = (e: Event) => {
      setDmCallActive(!!(e as CustomEvent<{ active?: boolean }>).detail?.active);
    };
    window.addEventListener("app:dm-call-state", onDmCallState);
    return () => window.removeEventListener("app:dm-call-state", onDmCallState);
  }, []);

  // C-P1-4: ステージの昇格・降格を、チャンネルページにいなくても反映する。
  // StagePanel の強制ミュート effect はチャンネルページにいる場合のみ有効で、
  // 別ページ移動中（ボイスはこの context で継続）のユーザーには届かない。
  // この Provider は (main) レイアウトに常駐するため、ここで stage:speakers
  // （voice:<channelId> ルームへ配信される）を購読する。
  // サーバー側の voiceCanSpeak キャッシュは次の toggle-audio まで更新されない
  // ため、クライアント側で次のように補う：
  //  (1) 降格時：聴衆フラグを立て、マイクが生きていれば即ミュートする。
  //      toggleAudio は voice:toggle-audio も送るため、サーバー側の
  //      キャッシュもここで更新され、他参加者に声が届かなくなる。
  //  (2) 昇格時：聴衆フラグを外す。PTTでなければ現在のマイク状態で
  //      toggle-audio を再送し、サーバーのキャッシュを更新する
  //      （PTTの場合は次のVキー押下で toggle-audio が送られる）。
  // 根本修正（promote/demote 時にサーバーが voiceRooms の発言可否を更新する）は
  // server.js 側の変更が必要なため、ここでは行わない。
  useEffect(() => {
    if (!meId) return;
    const s = getSocket();
    const onSpeakers = (payload: any) => {
      const v = voiceRef.current;
      const channelId = targetRef.current?.channelId;
      if (!channelId || !v.joined || payload?.channelId !== channelId) return;
      const speakers: string[] = Array.isArray(payload?.speakers) ? payload.speakers : [];
      const amSpeaker = speakers.includes(meId);
      if (prevSpeakerRef.current === amSpeaker) return;
      prevSpeakerRef.current = amSpeaker;
      if (!amSpeaker) {
        v.setStageAudience(true);
        if (v.audioEnabled && !v.pttEnabled) v.toggleAudio();
        // PTT 中は toggleAudio が return するため、Vキーを押している最中の
        // 1回分だけ音が漏れうる（キー解放で止まる）。残存の既知の穴。
      } else {
        v.setStageAudience(false);
        if (!v.pttEnabled) {
          getSocket().emit("voice:toggle-audio", { channelId, audio: v.audioEnabled });
        }
      }
    };
    s.on("stage:speakers", onSpeakers);
    return () => {
      s.off("stage:speakers", onSpeakers);
    };
  }, [meId]);

  const join = useCallback(async (
    nextTarget: VoiceCallTarget,
    userId: string,
    name: string,
    video: boolean,
    extras?: { displayName?: string; avatarUrl?: string }
  ) => {
    // 参加処理の実行中は二重参加を防ぐため何もしない（対象チャンネルの上書きもしない）。
    if (voice.joining) return;
    // チャンネルが変わるのでスピーカー状態の変化検出をリセットする。
    prevSpeakerRef.current = null;
    // 既に別のボイスチャンネルに参加中の場合は、そちらを離脱してから新しいチャンネルに参加する
    if (voice.joined && targetRef.current && targetRef.current.channelId !== nextTarget.channelId) {
      voice.leave();
    }
    targetRef.current = nextTarget;
    setTarget(nextTarget);
    lastJoinRef.current = { userId, name, video, extras };
    try {
      await voice.join(nextTarget.channelId, userId, name, video, extras);
    } catch (e) {
      // 参加に失敗したら対象を戻す（VoiceStatusBar 等に残らないようにする）。
      targetRef.current = null;
      setTarget(null);
      lastJoinRef.current = null;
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
    lastJoinRef.current = null;
    prevSpeakerRef.current = null;
    // 切断時にスピーカーミュートをリセットする。再参加しても無音のままにならない。
    setDeafened(false);
    micWasOnBeforeDeafenRef.current = false;
  }, [voice]);

  // A1 (2026-11-19): キック／退会されたグループの通話に参加中なら、その場で抜ける。
  // グループ画面を離れた後 (/dm 等) でも VoiceCallContext は生き続けるため、
  // グループ画面側の onMemberRemoved だけでは届かない。ここで leave() しないと
  // マイクと接続が残り、サーバー側で追い出されても画面上は通話中のままになる。
  useEffect(() => {
    const s = getSocket();
    const onMemberRemoved = ({ conversationId }: any) => {
      if (targetRef.current?.channelId === `group:${conversationId}`) leave();
    };
    s.on("group:member-removed", onMemberRemoved);
    return () => {
      s.off("group:member-removed", onMemberRemoved);
    };
  }, [leave]);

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
        localScreenStream: voice.localScreenStream,
        peers: voice.peers,
        videoEnabled: voice.videoEnabled,
        audioEnabled: voice.audioEnabled,
        screenSharing: voice.screenSharing,
        deafened,
        dmCallActive,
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
