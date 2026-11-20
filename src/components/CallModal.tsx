"use client";
import { useEffect, useRef, useState } from "react";
import { Phone, PhoneOff, Video, VideoOff, Mic, MicOff } from "lucide-react";
import { useWebRTCCall } from "@/hooks/useWebRTCCall";
import { getSocket } from "@/lib/socket";
import FloatingCallWindow from "@/components/FloatingCallWindow";

interface CallModalProps {
  callId: string;
  myUserId: string;
  partnerName: string;
  video: boolean;
  isIncoming?: boolean;
  onAccept?: () => void;
  onDecline?: () => void;
  onEnd: () => void;
  autoStart?: boolean;
  partnerUserId?: string;
  /** ゲーム中など：全画面モーダルではなくドラッグできるフローティング窓で表示する。
      最小化してもマウントは維持されるため通話は止まらない。閉じるボタンは出さず、
      終了は赤い受話器ボタンだけ（閉じる＝切断の挙動を変えないため）。 */
  floating?: boolean;
}

// 通話時間を mm:ss で表示
function formatDuration(sec: number) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

// 1:1 通話モーダル。通話時間の表示 / 切断時の DB ログ保存 / 「不在着信」「何分電話したか」の記録を行う
export default function CallModal({ callId, myUserId, partnerName, video, isIncoming, onAccept, onDecline, onEnd, autoStart, partnerUserId, floating }: CallModalProps) {
  const { localStream, remotePeers, connected, videoEnabled, audioEnabled, startCall, endCall, toggleVideo, toggleAudio } = useWebRTCCall();
  const localVideoRef = useRef<HTMLVideoElement>(null);
  const remoteVideoRef = useRef<HTMLVideoElement>(null);
  const started = useRef(false);
  const answeredRef = useRef<boolean>(false);
  const [elapsed, setElapsed] = useState(0);
  const [callError, setCallError] = useState("");
  const endingRef = useRef(false);
  // startCall が返す call:* リスナーの解除関数。終了時・アンマウント時に呼ぶ。
  const callListenersCleanupRef = useRef<(() => void) | null>(null);
  // 呼び出しタイムアウト用の effect から最新の handleEnd を呼ぶための ref
  const handleEndRef = useRef<(status?: "completed" | "cancelled" | "declined" | "failed") => Promise<void>>(() => Promise.resolve());

  useEffect(() => {
    if (autoStart && !started.current) {
      started.current = true;
      answeredRef.current = true;
      startCall(callId, myUserId, video)
        .then((off) => { callListenersCleanupRef.current = off; })
        .catch(() => { setCallError("マイク・カメラへのアクセス、または通信の確立に失敗しました"); });
    }
  }, [autoStart, callId, myUserId, video, startCall]);

  // アンマウント時 (handleEnd を経ずにモーダルが消える経路) にもリスナーを外す。
  useEffect(() => () => {
    callListenersCleanupRef.current?.();
    callListenersCleanupRef.current = null;
  }, []);

  useEffect(() => {
    if (localVideoRef.current && localStream) localVideoRef.current.srcObject = localStream;
  }, [localStream]);
  useEffect(() => {
    if (remoteVideoRef.current && remotePeers[0]?.stream) remoteVideoRef.current.srcObject = remotePeers[0].stream;
  }, [remotePeers]);

  // WebRTC 接続が完了した時に "answeredAt" を記録
  useEffect(() => {
    if (connected && !answeredRef.current && partnerUserId) {
      answeredRef.current = true;
      fetch(`/api/dm/${partnerUserId}/call`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ callId, action: "answer" }),
      }).catch(() => {});
    }
  }, [connected, callId, partnerUserId]);

  // 通話タイマー
  useEffect(() => {
    if (!connected) return;
    const t = setInterval(() => setElapsed((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [connected]);

  const handleEnd = async (status: "completed" | "cancelled" | "declined" | "failed" = "completed") => {
    if (endingRef.current) return;
    endingRef.current = true;
    callListenersCleanupRef.current?.();
    callListenersCleanupRef.current = null;
    // まだ繋がっていない（呼び出し中）に切った場合、相手の着信画面を消す。
    // call:leave は通話ルーム内の相手にしか届かず、未応答の相手には届かないため、
    // ここで明示的に call:cancel を送る必要がある。繋がった後の切断は call:leave で十分。
    if (!connected && partnerUserId) {
      getSocket().emit("call:cancel", { to: partnerUserId, callId });
    }
    endCall();
    if (partnerUserId) {
      // 通話を切断したらサーバーに記録 (自分が発信側 = from, 着信側 = to)。
      // ログは相互に作成しどちらの DM ページにも表示する。
      try {
        await fetch(`/api/dm/${partnerUserId}/call`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ callId, action: "end", status, durationSec: elapsed }),
        });
      } catch {}
    }
    onEnd();
  };

  // 「どちらか切ったら両方切れる」: 私が受身で切っても、両方のメディアストリームを完全に閉じ、
  // パートナー側にも call:leave を伝えて双方の通話を終了させる。
  // handleEndRef.current (毎レンダー更新) を使う。生の handleEnd だと
  // マウント時のクロージャ (elapsed=0) のままになり、相手が切ったときに
  // durationSec: 0 で PATCH して正しい通話時間を上書きしてしまう。
  useEffect(() => {
    if (!partnerUserId) return;
    const s = getSocket();
    const onEnded = ({ callId: id }: any) => {
      if (id === callId) void handleEndRef.current("completed");
    };
    // 2026-11-19: サーバーが call:join を拒否した場合 (期限切れの通話・
    // レート制限など) は、無言で「呼び出し中…」のまま60秒固まらず、
    // トーストを出してモーダルを閉じる。
    const onJoinDenied = ({ callId: id }: any) => {
      if (id === callId) {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "通話に参加できませんでした" } }));
        void handleEndRef.current("failed");
      }
    };
    s.on("call:peer-left", onEnded);
    s.on("call:join-denied", onJoinDenied);
    return () => { s.off("call:peer-left", onEnded); s.off("call:join-denied", onJoinDenied); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [partnerUserId, callId]);

  handleEndRef.current = handleEnd;

  // アンマウント時 (画面遷移など handleEnd を経ずにモーダルが消える経路) は
  // 通話を明示的に切る。何もしないと WebRTC は useWebRTCCall の
  // アンマウント処理で止まるのに、GlobalCallManager の activeCall が残り、
  // 以後の着信が全て「話し中」で自動拒否される (相手に呼び出されない不具合)。
  // handleEnd 経由の通常終了では endingRef が立っているため何もしない。
  // PATCH は送らない (拒否・不在着信の記録を上書きしないため)。
  useEffect(() => {
    return () => {
      if (!started.current || endingRef.current) return;
      endCall();
      onEnd();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 発信側の呼び出し中: 招待を繰り返し送り、60秒応答がなければ自動で切る。
  // call:incoming は一度きりの socket イベントで、相手の接続が一瞬切れていたり
  // 画面の読み込み中だったりすると着信画面が一生出ないため、5秒おきに再送する。
  // 以前は呼び出しに上限がなく、相手に届かないまま発信側が無限に呼び出し続けていた。
  useEffect(() => {
    if (!autoStart || connected || !partnerUserId) return;
    const RING_TIMEOUT_MS = 60_000;
    const startedAt = Date.now();
    const sendInvite = () => getSocket().emit("call:invite", { to: partnerUserId, callId, video });
    sendInvite();
    const t = window.setInterval(() => {
      if (Date.now() - startedAt >= RING_TIMEOUT_MS) {
        window.clearInterval(t);
        void handleEndRef.current("cancelled");
        return;
      }
      sendInvite();
    }, 5000);
    return () => window.clearInterval(t);
  }, [autoStart, connected, partnerUserId, callId, video]);

  const handleDecline = async () => {
    if (!isIncoming) { onDecline?.(); return; }
    if (partnerUserId) {
      try { await fetch(`/api/dm/${partnerUserId}/call`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ callId, action: "end", status: "declined" }) }); } catch {}
    }
    onDecline?.();
  };

  const handleAccept = async () => {
    // 応答ボタンの連打で startCall が二重実行されるのを防ぐ。
    // 発信側の autoStart 経路と同じガード。フラグは await の前に
    // 同期的に立てる (PATCH の完了待ちの間に2回目のクリックが来ても弾ける)。
    if (started.current) return;
    started.current = true;
    answeredRef.current = true;
    if (partnerUserId) {
      try { await fetch(`/api/dm/${partnerUserId}/call`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ callId, action: "answer" }) }); } catch {}
    }
    startCall(callId, myUserId, video)
      .then((off) => { callListenersCleanupRef.current = off; })
      .catch(() => { setCallError("マイク・カメラへのアクセス、または通信の確立に失敗しました"); });
    onAccept?.();
  };

  if (isIncoming && !started.current) {
    return (
      <div className="modal-overlay fixed inset-0 bg-black/70 flex items-center justify-center z-[100]">
        <div className="modal-panel card w-80 text-center space-y-4">
          <div className="w-20 h-20 rounded-full accent-bg flex items-center justify-center text-white text-3xl font-bold mx-auto animate-pulse">
            {partnerName?.[0]?.toUpperCase()}
          </div>
          <div>
            <div className="font-bold text-lg">{partnerName}</div>
            <div className="text-muted text-sm">{video ? "ビデオ通話" : "音声通話"}の着信...</div>
          </div>
          <div className="flex gap-3 justify-center">
            <button onClick={handleDecline} className="w-12 h-12 rounded-full bg-red-500 text-white flex items-center justify-center hover:bg-red-600" title="拒否">
              <PhoneOff size={20} />
            </button>
            <button onClick={handleAccept} className="w-12 h-12 rounded-full bg-green-500 text-white flex items-center justify-center hover:bg-green-600" title="応答">
              <Phone size={20} />
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ゲーム中（floating）：全画面ではなくドラッグできる小さい窓で表示する。
  // 中身は同じ（相手映像・自分の PiP・ミュート／カメラ／終了）。最小化しても
  // マウントは維持されるため通話は止まらない。終了ボタンだけが通話を切る。
  if (floating) {
    return (
      <FloatingCallWindow
        title={partnerName}
        subtitle={connected ? `通話中 ${formatDuration(elapsed)}` : "呼び出し中…"}
      >
        <div className="p-3 space-y-3">
          <div className="relative w-full aspect-video bg-black rounded-lg overflow-hidden">
            {callError && !connected && (
              <div className="absolute top-2 left-2 right-2 z-10 bg-red-500/90 text-white px-2 py-1.5 rounded-lg text-[11px] text-center">{callError}</div>
            )}
            {remotePeers[0]?.stream ? (
              <video ref={remoteVideoRef} autoPlay playsInline className="w-full h-full object-cover" />
            ) : (
              <div className="w-full h-full flex flex-col items-center justify-center text-white">
                <div className="w-14 h-14 rounded-full accent-bg flex items-center justify-center text-xl font-bold mb-2">
                  {partnerName?.[0]?.toUpperCase()}
                </div>
                <div className="text-sm">{connected ? partnerName : `${partnerName} を呼び出し中...`}</div>
              </div>
            )}
            {videoEnabled && localStream && (
              <video ref={localVideoRef} autoPlay playsInline muted
                className="absolute bottom-2 right-2 w-20 h-14 rounded-lg object-cover border-2 border-white/20" />
            )}
          </div>
          <div className="flex gap-3 justify-center">
            <button onClick={toggleAudio} className={`w-10 h-10 rounded-full flex items-center justify-center ${audioEnabled ? "bg-secondary text-white" : "bg-red-500 text-white"}`} title={audioEnabled ? "ミュート" : "ミュート解除"}>
              {audioEnabled ? <Mic size={17} /> : <MicOff size={17} />}
            </button>
            <button onClick={toggleVideo} className={`w-10 h-10 rounded-full flex items-center justify-center ${videoEnabled ? "bg-secondary text-white" : "bg-red-500 text-white"}`} title={videoEnabled ? "カメラOFF" : "カメラON"}>
              {videoEnabled ? <Video size={17} /> : <VideoOff size={17} />}
            </button>
            <button onClick={() => handleEnd("completed")} className="w-10 h-10 rounded-full bg-red-500 text-white flex items-center justify-center hover:bg-red-600" title="通話終了 (相手にも伝わります)">
              <PhoneOff size={17} />
            </button>
          </div>
        </div>
      </FloatingCallWindow>
    );
  }

  return (
    <div className="modal-overlay fixed inset-0 bg-black/90 flex flex-col items-center justify-center z-[100]">
      <div className="relative w-full max-w-4xl aspect-video bg-black rounded-lg overflow-hidden mx-4">
        {/* 接続確立後は通話時間カウンターを表示 (リクエスト: 「どのくらい電話したか」) */}
        {callError && !connected && (
          <div className="absolute top-3 left-3 right-3 z-10 bg-red-500/90 text-white px-3 py-2 rounded-xl text-xs text-center">{callError}</div>
        )}
        {connected && (
          <div className="absolute top-3 left-3 z-10 bg-black/50 backdrop-blur px-2.5 py-1 rounded-full text-white text-xs flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-green-500 animate-pulse" />
            {formatDuration(elapsed)}
          </div>
        )}
        {remotePeers[0]?.stream ? (
          <video ref={remoteVideoRef} autoPlay playsInline className="w-full h-full object-cover" />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center text-white">
            <div className="w-20 h-20 rounded-full accent-bg flex items-center justify-center text-2xl font-bold mb-3">
              {partnerName?.[0]?.toUpperCase()}
            </div>
            <div>{connected ? partnerName : `${partnerName} を呼び出し中...`}</div>
          </div>
        )}
        {videoEnabled && localStream && (
          <video ref={localVideoRef} autoPlay playsInline muted
            className="absolute bottom-3 right-3 w-32 h-24 rounded-lg object-cover border-2 border-white/20" />
        )}
      </div>
      <div className="flex gap-4 mt-6">
        <button onClick={toggleAudio} className={`w-12 h-12 rounded-full flex items-center justify-center ${audioEnabled ? "bg-secondary text-white" : "bg-red-500 text-white"}`} title={audioEnabled ? "ミュート" : "ミュート解除"}>
          {audioEnabled ? <Mic size={20} /> : <MicOff size={20} />}
        </button>
        <button onClick={toggleVideo} className={`w-12 h-12 rounded-full flex items-center justify-center ${videoEnabled ? "bg-secondary text-white" : "bg-red-500 text-white"}`} title={videoEnabled ? "カメラOFF" : "カメラON"}>
          {videoEnabled ? <Video size={20} /> : <VideoOff size={20} />}
        </button>
        <button onClick={() => handleEnd("completed")} className="w-12 h-12 rounded-full bg-red-500 text-white flex items-center justify-center hover:bg-red-600" title="通話終了 (相手にも伝わります)">
          <PhoneOff size={20} />
        </button>
      </div>
    </div>
  );
}
