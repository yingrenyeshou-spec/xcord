"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { PhoneOff, Video, VideoOff, Mic, MicOff, ScreenShare, ScreenShareOff, Headphones, Minus, Maximize2, Volume2 } from "lucide-react";
import { useWebRTCCall } from "@/hooks/useWebRTCCall";
import { shouldShowRemoteVideo } from "@/lib/remoteVideo";
import { getSocket } from "@/lib/socket";
import FloatingCallWindow from "@/components/FloatingCallWindow";
import { usePeerVolume } from "@/hooks/usePeerVolume";
import { callMediaErrorMessage } from "@/lib/callMediaError";
import { setDmCallAudioState, setDmCallDeafenedState } from "@/components/GlobalCallManager";
import CallDeviceSettings from "@/components/CallDeviceSettings";
import { applyCallSpeaker, CALL_DEVICE_CHANGED_EVENT } from "@/lib/callDevices";

interface CallModalProps {
  callId: string;
  myUserId: string;
  partnerName: string;
  video: boolean;
  onEnd: () => void;
  autoStart?: boolean;
  partnerUserId?: string;
  /** 2026-11-25 サポート対応A: この通話の発信側かどうか。call:invite の
      5秒おき再送は発信側だけが行う。着信側（応答して入った側）も
      autoStart=true でマウントされるため、区別しないと着信側まで再招待を
      送り、発信者が切った直後に着信側が応答すると着信バナーが復活する。 */
  isCaller?: boolean;
  /** ゲーム中など：全画面モーダルではなくドラッグできるフローティング窓で表示する。
      最小化してもマウントは維持されるため通話は止まらない。閉じるボタンは出さず、
      終了は赤い受話器ボタンだけ（閉じる＝切断の挙動を変えないため）。 */
  floating?: boolean;
  /** 2026-12-07 blitz I班 #3: 全画面モーダルの最小化ボタン（通話は継続し、
      フローティング窓になる）。ゲーム中（floating）は出さない。 */
  onMinimize?: () => void;
  /** 2026-12-07 blitz I班 #3: 最小化した通話を全画面に戻すボタン。 */
  onRestoreFullscreen?: () => void;
}

// 2026-12-07 blitz I班 #1: 相手音声の常駐・隠し再生口。
// 相手の <video> は showRemoteVideo の三項で DOM から消えるため、音声のみ通話・
// 相手カメラOFF時に音が聞こえなくなっていた。この <audio> は常にマウントされ、
// remotePeers[0].stream を常時割り当てる。表示側の <video> は muted にし、
// 二重再生を防ぐ（ボイスチャンネルの PeerTile と同じ方式）。
function RemoteAudio({ stream, volume, deafened }: { stream: MediaStream | null; volume: number; deafened: boolean }) {
  const ref = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.srcObject = stream ?? null;
    if (stream) void el.play().catch(() => {});
  }, [stream]);
  useEffect(() => {
    if (ref.current) ref.current.volume = volume;
  }, [volume]);
  useEffect(() => {
    if (ref.current) ref.current.muted = deafened;
  }, [deafened]);
  // 2026-12-10 連続スイープ 0541 通話 #15: 選択した出力先を付ける。
  // setSinkId 非対応ブラウザでは何もしない（OS 既定のまま）。
  useEffect(() => {
    const apply = () => { if (ref.current) void applyCallSpeaker(ref.current); };
    void apply();
    window.addEventListener(CALL_DEVICE_CHANGED_EVENT, apply);
    return () => window.removeEventListener(CALL_DEVICE_CHANGED_EVENT, apply);
  }, [stream]);
  return <audio ref={ref} autoPlay playsInline className="hidden" aria-hidden="true" />;
}

// 通話時間を mm:ss で表示
function formatDuration(sec: number) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

// 1:1 通話モーダル。通話時間の表示 / 切断時の DB ログ保存 / 「不在着信」「何分電話したか」の記録を行う
export default function CallModal({ callId, myUserId, partnerName, video, onEnd, autoStart, partnerUserId, isCaller, floating, onMinimize, onRestoreFullscreen }: CallModalProps) {
  const { localStream, remotePeers, connected, videoEnabled, audioEnabled, screenSharing, localScreenStream, remoteScreenSharing, remoteVideoEnabled, remoteAudioEnabled, startCall, endCall, toggleVideo, toggleAudio, toggleScreenShare, switchAudioInput, switchVideoInput } = useWebRTCCall();
  // 2026-11-24 0541 #13: 相手映像の表示条件。ストリームの有無だけでは
  // 足りない（音声のみ通話では映像トラックが無く、カメラOFFではトラックが
  // muted、画面共有終了では ended になる。いずれも黒画面・最終フレームに
  // なるためアバター表示にする）。画面共有中は映像トラックが画面内容なので
  // カメラOFFでも表示する。
  const showRemoteVideo = shouldShowRemoteVideo({
    stream: remotePeers[0]?.stream,
    remoteVideoEnabled,
    remoteScreenSharing,
  });
  // 2026-11-23 ビデオ通話修正: <video> への srcObject 割当てはコールバック ref
  // で行う。useEffect + 依存配列では直せない理由が 2 つある。
  // (1) CallModal は floating (ゲーム中) と全画面で描画ルートが別れており、
  // /games を出入りするたび・画面共有の切替のたび・カメラの ON/OFF のたびに
  // <video> 要素が作り直される。effect はストリームが変わらないと再実行されない。
  // (2) FloatingCallWindow は初期位置 pos が決まるまで子要素を描画しない
  // (if (!pos) return null)。floating への切替直後は ref がまだ null で、
  // effect が走っても割当てがスキップされ、子要素が後からマウントされても
  // effect は再実行されない。コールバック ref は要素のマウント時に必ず呼ばれ、
  // ストリームが変われば React が付け直すため、どちらの経路でも映る。
  // 音声チャンネル側 (GameVideoCall の LocalVideoTile) と同じ方式。
  // (#11 の muted と同じ系統の不具合。)
  const localVideoRef = useCallback((el: HTMLVideoElement | null) => {
    if (el && localStream) el.srcObject = localStream;
  }, [localStream]);
  const remoteVideoRef = useCallback((el: HTMLVideoElement | null) => {
    if (el && remotePeers[0]?.stream) el.srcObject = remotePeers[0].stream;
  }, [remotePeers]);
  // D5: 自分の共有画面の表示用。
  const localScreenVideoRef = useCallback((el: HTMLVideoElement | null) => {
    if (el) el.srcObject = localScreenStream;
  }, [localScreenStream]);
  // D5: 1:1通話のスピーカーミュート（デフン）。DM通話はボイスチャンネルの
  // サーバー部屋を使わないためローカルのみ：相手の音声（remote video 要素）を
  // ミュートし、自分のマイクも連動ミュートする（解除時はミュート前の状態に戻す）。
  // #11 (2026-11-21): 相手映像のデフンは muted JSX prop で付ける。
  // 従来は [deafened] の effect で remoteVideoRef.current.muted を設定する
  // だけだったため、画面共有の切替で <video> が再マウントされると muted が
  // 外れていた。GroupCallPanel の PeerTile と同じ方式。prop があれば
  // 再マウント時も React が muted を付け直すため effect は不要。
  const [deafened, setDeafened] = useState(false);
  const micWasOnBeforeDeafenRef = useRef(false);
  // 2026-12-07 blitz I班 #11: 相手ごとの音量（ボイスチャンネルと同じ
  // usePeerVolume・localStorage 永続化）。常駐 <audio> に適用する。
  const [partnerVolume, setPartnerVolume] = usePeerVolume(partnerUserId ?? "");
  const toggleDeafen = () => {
    const next = !deafened;
    setDeafened(next);
    if (next) {
      micWasOnBeforeDeafenRef.current = audioEnabled;
      if (audioEnabled) toggleAudio();
    } else if (micWasOnBeforeDeafenRef.current && !audioEnabled) {
      toggleAudio();
    }
  };
  // 2026-12-07 blitz I班 #9 → 2026-12-10 連続スイープ 1341 通話 #8:
  // デフン中はマイクボタンが無効化され、ここでも弾くため、デフン中の
  // 手動ミュート操作は発生しない。デフン解除時の復帰はデフン開始時に
  // toggleDeafen が記録した値を使う (calls-hunt #9)。toggleDeafen 自身は
  // 生の toggleAudio を呼ぶため、デフン開始時の記録は上書きされない。
  const handleToggleAudio = () => {
    // 2026-12-10 連続スイープ 1341 通話 #8: デフン中はマイクボタンを
    // 無効化する (上の2ボタンに disabled={deafened}) が、フルスクリーン内
    // バーからの app:call-toggle-mute-request はボタンを経由しないため
    // ここでも弾く。記録はしない: デフン解除時の復帰はデフン開始時に
    // 記録した値を使う (calls-hunt #9)。toggleDeafen 自身は生の
    // toggleAudio を呼ぶため、デフン開始時の記録は上書きされない。
    if (deafened) return;
    toggleAudio();
  };
  const started = useRef(false);
  const answeredRef = useRef<boolean>(false);
  // 2026-11-24 calls-persist C-2: 一度でも WebRTC 接続が確立した通話か。
  // 確立後に connected が false に戻った場合、呼び出しタイムアウト effect
  // が再発火して再招待ループに入るのを防ぐ（再招待ではなく終了する）。
  const everConnectedRef = useRef(false);
  const [elapsed, setElapsed] = useState(0);
  const [callError, setCallError] = useState("");
  // #14 (2026-11-21): startCall が失敗したかどうか。再招待インターバルは
  // このフラグで止める（失敗したまま 60 秒呼び出し続けると、相手が応答しても
  // 誰もいない通話に入ってしまうため）。
  const [startFailed, setStartFailed] = useState(false);
  // 2026-12-07 blitz I班 #14(b): 失敗フラグの ref 版（handleEnd の
  // クロージャから最新の値を読むため）。
  const startFailedRef = useRef(false);
  // #14: startCall の失敗時の共通処理。エラーを表示し、再招待を止め、
  // 相手の着信画面を消すために call:cancel を送る。
  // 2026-12-07 blitz I班 #14: (a) エラー種別ごとの文言＋設定案内にする
  // （callMediaErrorMessage）。(b) 失敗した発信を「完了 0:00」で残さない
  // よう、PATCH end status:"failed" で記録する。モーダルはエラー表示のまま
  // 残し、後から赤い受話器で切るときも handleEnd が failed を使う。
  const handleStartCallError = useCallback((e?: unknown) => {
    setCallError(callMediaErrorMessage(e));
    setStartFailed(true);
    startFailedRef.current = true;
    if (partnerUserId) getSocket().emit("call:cancel", { to: partnerUserId, callId });
    if (partnerUserId) {
      fetch(`/api/dm/${partnerUserId}/call`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ callId, action: "end", status: "failed", durationSec: 0 }),
      }).catch(() => {});
    }
  }, [partnerUserId, callId]);
  const endingRef = useRef(false);
  // 2026-11-26 1341 #10 (Team C): call:join-denied (rate-limited) 時の
  // 再 join リトライ用。回線フラップで 5回/分の制限に当たっても即終了せず、
  // バックオフ付きで call:join を送り直す。制限は 60 秒のスライディング
  // ウィンドウで、拒否された試行はカウンタを進めない (server.js の
  // gameRateLimited は制限到達時に stamp を積まない) ため送り直しは安全。
  // 遅延は 5s/10s/20s/30s (累計 65s でウィンドウを抜ける)。接続が確立
  // したらリトライは止める。グループ通話 (voice:join) にはレート制限が
  // 無い (server.js:31577 以降に gameRateLimited は無い) ため同型の
  // 対応は不要。
  const joinRetryTimersRef = useRef<number[]>([]);
  const connectedRef = useRef(false);
  connectedRef.current = connected;
  const clearJoinRetries = () => {
    joinRetryTimersRef.current.forEach((t) => window.clearTimeout(t));
    joinRetryTimersRef.current = [];
  };
  // startCall が返す call:* リスナーの解除関数。終了時・アンマウント時に呼ぶ。
  const callListenersCleanupRef = useRef<(() => void) | null>(null);
  // 呼び出しタイムアウト用の effect から最新の handleEnd を呼ぶための ref
  const handleEndRef = useRef<(status?: "completed" | "cancelled" | "declined" | "failed", opts?: { silent?: boolean }) => Promise<void>>(() => Promise.resolve());
  // B1 (2026-11-21 01:41 #7): call:peer-left の socketId 照合用。
  // remotePeers は useWebRTCCall が実際に PeerConnection を張った相手の
  // socketId だけを持つ。レンダーごとに ref へ写し、onEnded から読む
  // (effect のクロージャは古い remotePeers を掴むため)。
  const remotePeerSocketIdsRef = useRef<Set<string>>(new Set());
  remotePeerSocketIdsRef.current = new Set(remotePeers.map((p) => p.socketId));

  useEffect(() => {
    if (autoStart && !started.current) {
      started.current = true;
      // 2026-12-07 連続スイープ 2141 #4: answeredRef は発信側のときだけ
      // ここで立てる。着信側は GlobalCallManager の acceptCall が answer
      // PATCH を送るが、失敗時の保険として接続時の PATCH (下の effect) を
      // 生かすため、着信側はここでは立てない。従来は無条件に立てていたため
      // 接続時 PATCH がデッドコードになっていた。
      if (isCaller) answeredRef.current = true;
      startCall(callId, myUserId, video)
        .then((off) => { callListenersCleanupRef.current = off; })
        .catch((e) => { handleStartCallError(e); });
    }
  }, [autoStart, callId, myUserId, video, startCall, handleStartCallError]);

  // アンマウント時 (handleEnd を経ずにモーダルが消える経路) にもリスナーを外す。
  useEffect(() => () => {
    callListenersCleanupRef.current?.();
    callListenersCleanupRef.current = null;
  }, []);

  // WebRTC 接続が完了した時に "answeredAt" を記録
  useEffect(() => {
    if (connected) everConnectedRef.current = true;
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

  // opts.silent: 置き換えられた旧タブの終了 (#3 フォローアップ)。メディア停止と
  // モーダルを閉じるだけ行い、call:cancel と PATCH end は送らない。
  // call:cancel は相手の GlobalCallManager が callId 一致でモーダルを閉じるため、
  // 新タブで継続中の通話まで閉じてしまう。PATCH end status=failed は通話ログの
  // status を failed にし durationSec を短く固定してしまう (後の正常終了 PATCH
  // では上書きされない)。
  const handleEnd = async (status: "completed" | "cancelled" | "declined" | "failed" = "completed", opts?: { silent?: boolean }) => {
    if (endingRef.current) return;
    endingRef.current = true;
    clearJoinRetries();
    callListenersCleanupRef.current?.();
    callListenersCleanupRef.current = null;
    // まだ繋がっていない（呼び出し中）に切った場合、相手の着信画面を消す。
    // call:leave は通話ルーム内の相手にしか届かず、未応答の相手には届かないため、
    // ここで明示的に call:cancel を送る必要がある。繋がった後の切断は call:leave で十分。
    if (!connected && partnerUserId && !opts?.silent) {
      getSocket().emit("call:cancel", { to: partnerUserId, callId });
    }
    endCall();
    if (partnerUserId && !opts?.silent) {
      // 通話を切断したらサーバーに記録 (自分が発信側 = from, 着信側 = to)。
      // ログは相互に作成しどちらの DM ページにも表示する。
      // 2026-12-07 blitz I班 #14(b): マイク拒否等で startCall が失敗した
      // 通話は status:"failed" で記録する（既定の completed だと履歴に
      // 「通話完了 0:00」として残る）。
      const finalStatus = startFailedRef.current && status === "completed" ? "failed" : status;
      try {
        await fetch(`/api/dm/${partnerUserId}/call`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ callId, action: "end", status: finalStatus, durationSec: elapsed }),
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
    const onEnded = ({ callId: id, socketId }: any) => {
      if (id !== callId) return;
      // B1 (2026-11-21 01:41 #7): 既知の相手の socketId と一致するか確認する。
      // 相手ピアがまだ WebRTC 接続前 (remotePeers が空) の場合は callId だけで
      // 判断する (着信直後の切断を逃さないため)。未知の socketId 付きの
      // peer-left は無視する。サーバー側も call:leave で部屋在籍を確認する。
      if (socketId && remotePeerSocketIdsRef.current.size > 0 && !remotePeerSocketIdsRef.current.has(socketId)) return;
      void handleEndRef.current("completed");
    };
    // 2026-11-19: サーバーが call:join を拒否した場合 (期限切れの通話・
    // レート制限など) は、無言で「呼び出し中…」のまま60秒固まらず、
    // トーストを出してモーダルを閉じる。
    const onJoinDenied = ({ callId: id, reason }: any) => {
      if (id !== callId) return;
      // #3 フォローアップ (2026-11-21 2141): reason=replaced は別タブに置き換えられた
      // 旧タブ。メディア停止とモーダルを閉じるだけにし、PATCH end と call:cancel
      // は送らない (送ると継続中の新タブ側の通話ログ・相手モーダルを壊す)。
      if (reason === "replaced") {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "別のタブで通話に参加したため、このタブの通話を終了しました" } }));
        void handleEndRef.current("completed", { silent: true });
      } else if (reason === "rate-limited") {
        // 2026-11-26 1341 #10 (Team C): 回線フラップ時の再 join が 5回/分
        // の制限に当たったもの。ここで即 handleEnd("failed") すると回線が
        // 回復済みなのに通話が終わるため、バックオフ付きで call:join を
        // 送り直す。4 回送り直しても通らない場合だけ終了する。なお発信側の
        // 60 秒呼び出しタイムアウトとは別経路のため、呼び出し中の拒否は
        // そちらが先に切る場合がある (サーバー側の在籍履歴による免除が
        // 本来の修正。報告書参照)。
        if (joinRetryTimersRef.current.length > 0) return; // リトライ連鎖は1本だけ
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "回線が不安定です。通話に再接続しています…" } }));
        const delays = [5000, 10000, 20000, 30000];
        const scheduleNext = (idx: number) => {
          if (idx >= delays.length) {
            window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "通話に参加できませんでした" } }));
            void handleEndRef.current("failed");
            return;
          }
          const t = window.setTimeout(() => {
            joinRetryTimersRef.current = joinRetryTimersRef.current.filter((x) => x !== t);
            if (endingRef.current || connectedRef.current) return;
            getSocket().emit("call:join", { callId, userId: myUserId });
            scheduleNext(idx + 1);
          }, delays[idx]);
          joinRetryTimersRef.current.push(t);
        };
        scheduleNext(0);
      } else if (reason === "voice-active") {
        // 2026-12-11 連続スイープ 0541 通話 #5: ボイスチャンネルに参加中の
        // ため DM通話への参加をサーバーが拒否した。理由を伝えて閉じる。
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "ボイスチャンネルに参加中のため、DM通話には参加できません。ボイスチャンネルから抜けてから応答してください" } }));
        void handleEndRef.current("failed");
      } else if (reason === "dm-call-active") {
        // 2026-12-11 連続スイープ 0541 通話 #5: 別の DM通話に参加中の
        // ためサーバーが拒否した。理由を伝えて閉じる。
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "他のDM通話に参加中のため、この通話には参加できません" } }));
        void handleEndRef.current("failed");
      } else {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "通話に参加できませんでした" } }));
        void handleEndRef.current("failed");
      }
    };
    s.on("call:peer-left", onEnded);
    s.on("call:join-denied", onJoinDenied);
    return () => { s.off("call:peer-left", onEnded); s.off("call:join-denied", onJoinDenied); clearJoinRetries(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [partnerUserId, callId]);

  handleEndRef.current = handleEnd;

  // 2026-11-26 1341 #10 (Team C): 接続が確立したら join リトライ連鎖は
  // 止める。タイマーのコールバック側でも connectedRef を見る二重の防御。
  useEffect(() => {
    if (connected) clearJoinRetries();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected]);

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

  // 2026-11-24 calls-persist C-2: ソケット切断の検知。従来は socket.on
  // ("disconnect") の購読が無く、回線瞬断・サーバー再起動・JWT期限切れ
  // (auth:expired での s.disconnect()) でもモーダルが「通話中」のまま残った。
  // 15秒の復帰猶予を置き、その間に再接続すればタイマーを解除する（サーバー側
  // の call:peer-left 8秒猶予＋useWebRTCCall の再 join と整合させる）。
  useEffect(() => {
    const s = getSocket();
    let timer: number | undefined;
    const onDisconnect = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        void handleEndRef.current("failed");
      }, 15_000);
    };
    const onConnect = () => {
      window.clearTimeout(timer);
    };
    s.on("disconnect", onDisconnect);
    s.on("connect", onConnect);
    return () => {
      window.clearTimeout(timer);
      s.off("disconnect", onDisconnect);
      s.off("connect", onConnect);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 2026-11-24 calls-persist C-2: 一度繋がった通話が ICE 切断等で
  // connected=false に戻った場合も、15秒の復帰猶予の後に終了する。
  // useWebRTCCall は回復失敗時に connected を false にするだけでモーダルを
  // 閉じないため、ここで拾う。復帰すればタイマーを解除する。
  useEffect(() => {
    if (!everConnectedRef.current || connected) return;
    const t = window.setTimeout(() => {
      void handleEndRef.current("failed");
    }, 15_000);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected]);

  // 2026-12-10 連続スイープ 0541 通話 #7: フルスクリーン内バーからの
  // ミュート切替も handleToggleAudio 経由にする。素の toggleAudio()
  // だとデフン中の手動ミュートが記録されず、デフン解除時にマイクが
  // 勝手にONへ戻る（calls-hunt #9 と同じ症状の別経路）。
  useEffect(() => {
    const onMuteReq = () => {
      if (endingRef.current) return;
      handleToggleAudio();
    };
    window.addEventListener("app:call-toggle-mute-request", onMuteReq);
    return () => window.removeEventListener("app:call-toggle-mute-request", onMuteReq);
  }, [handleToggleAudio]);

  // 2026-12-09 日次 #17: ミュート状態・通話時間を GlobalCallManager 経由で
  // フルスクリーン内バー（FullscreenCallBar）へ送る。toggleAudio 時の変化は
  // もちろん、デフン連動・バーからの切替要求による変化も audioEnabled の
  // 変化としてここで拾う（ボタン経路だけを追うと漏れるため effect で送る）。
  useEffect(() => {
    setDmCallAudioState(audioEnabled, elapsed);
  }, [audioEnabled, elapsed]);

  // 2026-12-11 連続スイープ 2141 通話 #11: デフン状態も同じくモジュール変数へ
  // 同期する（上の audioEnabled effect と対）。バー側はこれを読んでミュート
  // ボタンを無効化し、デフン解除ボタンを出す。
  useEffect(() => {
    setDmCallDeafenedState(deafened);
  }, [deafened]);

  // 2026-12-11 連続スイープ 2141 通話 #11: フルスクリーン内バーからの
  // デフン切替も toggleDeafen 経由にする（ミュート切替の
  // app:call-toggle-mute-request と同型）。バーは CallModal のボタンを
  // 経由しないため、ここで受けないとデフン解除ができない。
  useEffect(() => {
    const onDeafenReq = () => {
      if (endingRef.current) return;
      toggleDeafen();
    };
    window.addEventListener("app:call-toggle-deafen-request", onDeafenReq);
    return () => window.removeEventListener("app:call-toggle-deafen-request", onDeafenReq);
  }, [toggleDeafen]);

  // 2026-12-07 blitz I班 #12: 呼び出し中に発信側がタブを閉じる／リロードすると
  // 相手の着信バナーが70秒残る。beforeunload／pagehide で call:cancel を送る。
  // PATCH end は送らない（リロード時の誤記録になるため）。接続済み通話の切断は
  // サーバーの peer-left 猶予が扱うため、呼び出し中（未接続）の発信側のみ送る。
  // ソケットの emit はページ破棄時に届かない場合があるベストエフォートである
  // （確実な送出にはサーバー側の切断時処理が必要で、ここでは行わない）。
  useEffect(() => {
    const sendCancel = () => {
      if (connectedRef.current || !isCaller || !partnerUserId) return;
      try { getSocket().emit("call:cancel", { to: partnerUserId, callId }); } catch {}
    };
    window.addEventListener("beforeunload", sendCancel);
    window.addEventListener("pagehide", sendCancel);
    return () => {
      window.removeEventListener("beforeunload", sendCancel);
      window.removeEventListener("pagehide", sendCancel);
    };
  }, [isCaller, partnerUserId, callId]);

  // 発信側の呼び出し中: 招待を繰り返し送り、60秒応答がなければ自動で切る。
  // call:incoming は一度きりの socket イベントで、相手の接続が一瞬切れていたり
  // 画面の読み込み中だったりすると着信画面が一生出ないため、5秒おきに再送する。
  // 以前は呼び出しに上限がなく、相手に届かないまま発信側が無限に呼び出し続けていた。
  // 2026-11-25 サポート対応A: 再招待は発信側（isCaller）だけが行う。
  // 着信側も autoStart=true でマウントされるが、こちらが call:invite を
  // 送ると発信者が切った直後に着信側が応答した際、相手の着信バナーが復活する。
  useEffect(() => {
    if (!autoStart || !isCaller || connected || !partnerUserId || startFailed) return;
    // 2026-11-24 calls-persist C-2: 一度でも繋がった通話では再招待しない。
    // ICE 切断で connected が false に戻るとこの effect が再発火し、
    // startedAt をリセットして新たに60秒間 5秒おきの再招待を始めてしまう
    // （相手が既に切っているのに発信側だけ「呼び出し中…」が延長される）。
    // 確立後の切断は上の猶予付き終了 effect が扱う。
    if (everConnectedRef.current) return;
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
  }, [autoStart, isCaller, connected, partnerUserId, callId, video, startFailed]);

  // 2026-11-24 calls-persist D-16: 以前ここにあった isIncoming && !started
  // の着信モーダル分岐（応答／拒否ボタン付き）は到達不能なデッドコードだった
  // ため削除した。描画元は GlobalCallManager のみで isIncoming を渡さず、
  // 着信は TopBannerCenter のバナー経由で表示される。handleAccept /
  // handleDecline も同分岐専用だったため一緒に削除した。

  // ゲーム中（floating）：全画面ではなくドラッグできる小さい窓で表示する。
  // 中身は同じ（相手映像・自分の PiP・ミュート／カメラ／終了）。最小化しても
  // マウントは維持されるため通話は止まらない。終了ボタンだけが通話を切る。
  if (floating) {
    return (
      <FloatingCallWindow
        title={partnerName}
        subtitle={connected ? `通話中 ${formatDuration(elapsed)}` : "呼び出し中…"}
      >
        {/* #1: 相手音声の常駐・隠し再生口（音声のみ通話・相手カメラOFFでも聞こえる）。 */}
        <RemoteAudio stream={remotePeers[0]?.stream ?? null} volume={partnerVolume} deafened={deafened} />
        <div className="p-3 space-y-3">
          <div className="relative w-full aspect-video bg-black rounded-lg overflow-hidden">
            {callError && !connected && (
              <div className="absolute top-2 left-2 right-2 z-10 bg-red-500/90 text-white px-2 py-1.5 rounded-lg text-[11px] text-center">{callError}</div>
            )}
            {/* D5: 自分が共有中は自分の画面をメインに、相手が共有中は相手の映像
                （共有画面そのもの）がそのままメインに出る。 */}
            {screenSharing && localScreenStream ? (
              // 2026-12-07 連続スイープ 2141 #2: 画面共有は object-contain
              // (object-cover だと縦長・ウルトラワイド画面の端が切れる。
              // ScreenShareView と同じ)。
              <video ref={localScreenVideoRef} autoPlay playsInline muted className="w-full h-full object-contain" />
            ) : showRemoteVideo ? (
              // #1: 音声は常駐 <audio> が再生するため、表示側の <video> は常に muted
              // （二重再生防止。デフンは <audio> 側の muted で行う）。
              <video ref={remoteVideoRef} autoPlay playsInline muted className={remoteScreenSharing ? "w-full h-full object-contain" : "w-full h-full object-cover"} />
            ) : (
              <div className="w-full h-full flex flex-col items-center justify-center text-white">
                <div className="w-14 h-14 rounded-full accent-bg flex items-center justify-center text-xl font-bold mb-2">
                  {partnerName?.[0]?.toUpperCase()}
                </div>
                <div className="text-sm">{connected ? partnerName : `${partnerName} を呼び出し中...`}</div>
              </div>
            )}
            {screenSharing && (
              <div className="absolute top-2 left-2 z-10 bg-black/50 backdrop-blur px-2 py-0.5 rounded-full text-white text-[11px] flex items-center gap-1"><ScreenShare size={11} /> あなたの画面を共有中</div>
            )}
            {!screenSharing && remoteScreenSharing && showRemoteVideo && (
              <div className="absolute top-2 left-2 z-10 bg-black/50 backdrop-blur px-2 py-0.5 rounded-full text-white text-[11px] flex items-center gap-1"><ScreenShare size={11} /> 相手が画面を共有中</div>
            )}
            {/* 2026-11-29 2141 #16: 相手のミュート表示。call:audio で受信した
                remoteAudioEnabled が false のときにマイクオフアイコンを出す。
                自分の画面共有中はメインが自分の画面のため出さない。 */}
            {!remoteAudioEnabled && !screenSharing && (
              <div className="absolute top-2 right-2 z-10 bg-black/50 backdrop-blur px-2 py-0.5 rounded-full text-white text-[11px] flex items-center gap-1" title="相手はミュート中です"><MicOff size={11} /> ミュート中</div>
            )}
            {videoEnabled && localStream && (
              <video ref={localVideoRef} autoPlay playsInline muted
                className="absolute bottom-2 right-2 w-20 h-14 rounded-lg object-cover border-2 border-white/20" />
            )}
          </div>
          <div className="flex gap-3 justify-center">
            <button onClick={handleToggleAudio} disabled={deafened} className={`w-10 h-10 rounded-full flex items-center justify-center disabled:opacity-60 ${audioEnabled ? "bg-secondary text-white" : "bg-red-500 text-white"}`} title={audioEnabled ? "ミュート" : "ミュート解除"}>
              {audioEnabled ? <Mic size={17} /> : <MicOff size={17} />}
            </button>
            <button onClick={toggleVideo} className={`w-10 h-10 rounded-full flex items-center justify-center ${videoEnabled ? "bg-secondary text-white" : "bg-red-500 text-white"}`} title={videoEnabled ? "カメラOFF" : "カメラON"}>
              {videoEnabled ? <Video size={17} /> : <VideoOff size={17} />}
            </button>
            <button onClick={toggleScreenShare} className={`w-10 h-10 rounded-full flex items-center justify-center ${screenSharing ? "accent-bg text-white" : "bg-secondary text-white"}`} title="画面共有">
              {screenSharing ? <ScreenShareOff size={17} /> : <ScreenShare size={17} />}
            </button>
            <button onClick={toggleDeafen} className={`w-10 h-10 rounded-full flex items-center justify-center ${deafened ? "bg-red-500 text-white" : "bg-secondary text-white"}`} title={deafened ? "スピーカーミュートを解除" : "スピーカーをミュート"}>
              <Headphones size={17} className={deafened ? "opacity-70" : ""} />
            </button>
            {/* 2026-12-10 連続スイープ 0541 通話 #15: デバイス選択。 */}
            <CallDeviceSettings onSwitchAudio={switchAudioInput} onSwitchVideo={switchVideoInput} />
            {/* #3: 最小化した通話を全画面に戻す（ゲーム中は出さない）。 */}
            {onRestoreFullscreen && (
              <button onClick={onRestoreFullscreen} className="w-10 h-10 rounded-full flex items-center justify-center bg-secondary text-white" title="全画面に戻す">
                <Maximize2 size={17} />
              </button>
            )}
            <button onClick={() => handleEnd("completed")} className="w-10 h-10 rounded-full bg-red-500 text-white flex items-center justify-center hover:bg-red-600" title="通話終了 (相手にも伝わります)">
              <PhoneOff size={17} />
            </button>
          </div>
          {/* #11: 相手の音量（ボイスチャンネルと同じ usePeerVolume）。 */}
          <div className="flex items-center justify-center gap-1.5" title="相手の音量">
            <Volume2 size={14} className="text-muted shrink-0" />
            <input type="range" min={0} max={100} step={10} value={Math.round(partnerVolume * 100)} onChange={(e) => setPartnerVolume(Number(e.target.value) / 100)} className="w-28 accent-emerald-500" aria-label="相手の音量" />
          </div>
        </div>
      </FloatingCallWindow>
    );
  }

  return (
    <div className="modal-overlay fixed inset-0 bg-black/90 flex flex-col items-center justify-center z-[100]">
      {/* #1: 相手音声の常駐・隠し再生口（音声のみ通話・相手カメラOFFでも聞こえる）。 */}
      <RemoteAudio stream={remotePeers[0]?.stream ?? null} volume={partnerVolume} deafened={deafened} />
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
        {screenSharing && (
          <div className="absolute top-3 left-3 z-10 bg-black/50 backdrop-blur px-2.5 py-1 rounded-full text-white text-xs flex items-center gap-2" style={{ top: connected ? 52 : 12 }}>
            <ScreenShare size={12} /> あなたの画面を共有中
          </div>
        )}
        {!screenSharing && remoteScreenSharing && showRemoteVideo && (
          <div className="absolute top-3 left-3 z-10 bg-black/50 backdrop-blur px-2.5 py-1 rounded-full text-white text-xs flex items-center gap-2" style={{ top: connected ? 52 : 12 }}>
            <ScreenShare size={12} /> 相手が画面を共有中
          </div>
        )}
        {/* 2026-11-29 2141 #16: 相手のミュート表示（floating 版と同じ条件）。 */}
        {!remoteAudioEnabled && !screenSharing && (
          <div className="absolute top-3 right-3 z-10 bg-black/50 backdrop-blur px-2.5 py-1 rounded-full text-white text-xs flex items-center gap-2" title="相手はミュート中です">
            <MicOff size={12} /> ミュート中
          </div>
        )}
        {/* D5: 自分が共有中は自分の画面をメインに表示する。 */}
        {screenSharing && localScreenStream ? (
          // 2026-12-07 連続スイープ 2141 #2: 画面共有は object-contain
          // (object-cover だと縦長・ウルトラワイド画面の端が切れる)。
          <video ref={localScreenVideoRef} autoPlay playsInline muted className="w-full h-full object-contain" />
        ) : showRemoteVideo ? (
          // #1: 音声は常駐 <audio> が再生するため、表示側の <video> は常に muted
          // （二重再生防止。デフンは <audio> 側の muted で行う）。
          <video ref={remoteVideoRef} autoPlay playsInline muted className={remoteScreenSharing ? "w-full h-full object-contain" : "w-full h-full object-cover"} />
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
      <div className="flex gap-4 mt-6 items-center">
        <button onClick={handleToggleAudio} disabled={deafened} className={`w-12 h-12 rounded-full flex items-center justify-center disabled:opacity-60 ${audioEnabled ? "bg-secondary text-white" : "bg-red-500 text-white"}`} title={audioEnabled ? "ミュート" : "ミュート解除"}>
          {audioEnabled ? <Mic size={20} /> : <MicOff size={20} />}
        </button>
        <button onClick={toggleVideo} className={`w-12 h-12 rounded-full flex items-center justify-center ${videoEnabled ? "bg-secondary text-white" : "bg-red-500 text-white"}`} title={videoEnabled ? "カメラOFF" : "カメラON"}>
          {videoEnabled ? <Video size={20} /> : <VideoOff size={20} />}
        </button>
        <button onClick={toggleScreenShare} className={`w-12 h-12 rounded-full flex items-center justify-center ${screenSharing ? "accent-bg text-white" : "bg-secondary text-white"}`} title="画面共有">
          {screenSharing ? <ScreenShareOff size={20} /> : <ScreenShare size={20} />}
        </button>
        <button onClick={toggleDeafen} className={`w-12 h-12 rounded-full flex items-center justify-center ${deafened ? "bg-red-500 text-white" : "bg-secondary text-white"}`} title={deafened ? "スピーカーミュートを解除" : "スピーカーをミュート"}>
          <Headphones size={20} className={deafened ? "opacity-70" : ""} />
        </button>
        {/* 2026-12-10 連続スイープ 0541 通話 #15: デバイス選択。 */}
        <CallDeviceSettings onSwitchAudio={switchAudioInput} onSwitchVideo={switchVideoInput} />
        {/* #11: 相手の音量（ボイスチャンネルと同じ usePeerVolume）。 */}
        <div className="flex items-center gap-1.5" title="相手の音量">
          <Volume2 size={18} className="text-white/70 shrink-0" />
          <input type="range" min={0} max={100} step={10} value={Math.round(partnerVolume * 100)} onChange={(e) => setPartnerVolume(Number(e.target.value) / 100)} className="w-20 accent-emerald-500" aria-label="相手の音量" />
        </div>
        {/* #3: 最小化（通話は続き、フローティング窓になる）。 */}
        {onMinimize && (
          <button onClick={onMinimize} className="w-12 h-12 rounded-full flex items-center justify-center bg-secondary text-white" title="最小化（通話は続きます）">
            <Minus size={20} />
          </button>
        )}
        <button onClick={() => handleEnd("completed")} className="w-12 h-12 rounded-full bg-red-500 text-white flex items-center justify-center hover:bg-red-600" title="通話終了 (相手にも伝わります)">
          <PhoneOff size={20} />
        </button>
      </div>
    </div>
  );
}
