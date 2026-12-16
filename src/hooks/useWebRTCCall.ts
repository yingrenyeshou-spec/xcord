"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { getSocket } from "@/lib/socket";
import { ensureIceServers, getIceServers } from "@/lib/iceServers";
import { captureScreen, captureGameCanvas } from "@/lib/screenCapture";
import { acquireCallWakeLock, releaseCallWakeLock } from "@/lib/callWakeLock";
import { applyVideoSenderBitrate, callAudioConstraints, callVideoConstraints, getUserMediaWithSavedMicFallback, getUserMediaWithSavedVideoFallback, setCallDeviceId } from "@/lib/callDevices";
import { callMediaErrorMessage, isMediaError } from "@/lib/callMediaError";
import { classifyCallQuality, type CallQuality } from "@/lib/callQuality";

// DM用 1対1 WebRTC通話フック
// callId をルームキーとしてP2P接続を確立する(2人専用のシンプルなmesh)

// 2026-12-13 連続スイープ 0541 #28/#30: offer作成等の無限待ち防止と
// 映像ビットレート上限 (ボイス側 useVoiceChannel と同型)。
function withCallTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => window.setTimeout(() => reject(new Error("call-timeout")), ms)),
  ]);
}
// 0541 #22: ビットレート上限は callDevices の共有ヘルパー (ピア数割り) を使う。

export interface RemotePeer {
  socketId: string;
  userId: string;
  stream?: MediaStream;
}

export function useWebRTCCall() {
  // TURN 構成 (/api/ice-servers) を通話開始前に先読みしておく。
  useEffect(() => { void ensureIceServers(); }, []);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remotePeers, setRemotePeers] = useState<RemotePeer[]>([]);
  const [connected, setConnected] = useState(false);
  const [videoEnabled, setVideoEnabled] = useState(true);
  const [audioEnabled, setAudioEnabled] = useState(true);
  // D5 (2026-11-21): 1:1通話の画面共有。ボイスチャンネル側と同じ方式
  // （replaceTrack＋必要時のみ再ネゴシエーション）。
  const [screenSharing, setScreenSharing] = useState(false);
  const [localScreenStream, setLocalScreenStream] = useState<MediaStream | null>(null);
  // D5: 相手の画面共有中かどうか（ヒューリスティック。replaceTrack で
  // 映像トラックが差し替わると ontrack が再発火するため、最初の映像
  // トラックをカメラとみなし、それと違うトラックが来たら共有中とみなす）。
  const [remoteScreenSharing, setRemoteScreenSharing] = useState(false);
  // 2026-11-24 0541 #13: 相手のカメラON/OFF。相手からの call:video で更新する。
  // 初期値は true（未対応の古いクライアント相手はシグナルが来ないため、
  // 映像トラックの有無・有効無効で表示を決める。音声のみ通話では映像
  // トラック自体が無いのでアバター表示になる）。
  const [remoteVideoEnabled, setRemoteVideoEnabled] = useState(true);
  // 2026-11-24 0541 #13: 自分のカメラ状態の最新値（onConnect / onPeerJoined
  // のクロージャから読むため state ではなく ref で持つ）。
  const videoEnabledRef = useRef(true);
  // 2026-11-29 2141 #3: カメラ切替の実行中ガード。連打で getUserMedia が
  // 二重に走り映像トラックが2本になるのを防ぐ（1回目が落ち着くまで2回目を無視）。
  const togglingVideoRef = useRef(false);
  // 2026-12-13 1341 #19: デバイス切替とマイク／カメラ再取得は音声・映像
  // ごとに共通ガード (togglingAudioRef／togglingVideoRef) で相互排他に
  // する。従来は切替専用ガード (switchingDeviceRef) と別々だったため、
  // 並走するとライブトラックが2本残った。切替中のトグル押下は意図反転
  // として受け、切替確定時に最新意図を新トラックへ適用する。
  // 2026-12-13 1341 #19: カメラ再取得中の押下意図 (pendingAudioIntentRef
  // と同型。null=再取得中でない)。
  const pendingVideoIntentRef = useRef<boolean | null>(null);
  // 2026-12-10 連続スイープ 1341 通話 #14: マイク切替の実行中ガード
  // (togglingVideoRef と同型)。ended 済みマイクの ON は getUserMedia で
  // 再取得するため、連打で2回とも再取得経路に入ると2本目のトラックが
  // localStream に残る。1回目が落ち着くまで2回目を無視する。
  const togglingAudioRef = useRef(false);
  // 2026-12-12 連続スイープ 2141 通話 #5: ended マイク再取得中の
  // ミュート／デフン押下の意図。再取得中は togglingAudioRef で2回目を
  // 弾くため、そのままでは「再取得中にミュートしたのに新マイクが開く」。
  // 押下のたびに反転し、確定時に最新意図で enabled／state を決める
  // (null=再取得中でない)。デフンは CallModal 側の状態でこのフックには
  // 届かないため、再取得開始時に audioEnabled を楽観的に true にし、
  // デフン開始時の toggleAudio() 呼び出しを意図反転として受ける。
  const pendingAudioIntentRef = useRef<boolean | null>(null);
  // 2026-11-29 2141 #16: 相手のミュート状態。相手からの call:audio で更新する。
  // 初期値は true（未対応の古いクライアント相手はシグナルが来ないため。
  // remoteVideoEnabled と同じ考え方）。
  const [remoteAudioEnabled, setRemoteAudioEnabled] = useState(true);
  // 2026-11-29 2141 #16: 自分のミュート状態の最新値（onConnect / onPeerJoined
  // のクロージャから読むため state ではなく ref で持つ。call:video と同じ方式）。
  const audioEnabledRef = useRef(true);
  const screenTrackRef = useRef<MediaStreamTrack | null>(null);
  // #12 (2026-11-21): 画面共有のシステム音声トラック。マイクとは別トラックで送る。
  const screenAudioTrackRef = useRef<MediaStreamTrack | null>(null);
  // 2026-11-25 班C（チケット cmwvfwz7l）：ゲーム画面共有の離脱検出用。
  // canvas.captureStream のトラックは canvas が DOM から消えても ended に
  // ならないため、1秒ごとに canvas の存否を見る。消えたら
  // stopScreenShare() を直接呼ぶ (track.stop() は ended を発火しない)。
  const gameShareCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const gameShareWatchRef = useRef<number | null>(null);
  const stopScreenShareRef = useRef<(() => Promise<void>) | null>(null);
  const screenShareGenRef = useRef(0);
  const iceRestartInFlightRef = useRef<Map<string, object>>(new Map());
  // 再接続後の状態再送タイマー (#16。join完了イベントが無いため遅延再送)。
  const stateResendTimersRef = useRef<number[]>([]);
  const stopGameShareWatch = useCallback(() => {
    if (gameShareWatchRef.current !== null) {
      window.clearInterval(gameShareWatchRef.current);
      gameShareWatchRef.current = null;
    }
    gameShareCanvasRef.current = null;
  }, []);
  const startGameShareWatch = useCallback((canvas: HTMLCanvasElement) => {
    stopGameShareWatch();
    gameShareCanvasRef.current = canvas;
    gameShareWatchRef.current = window.setInterval(() => {
      const c = gameShareCanvasRef.current;
      if (!c) { stopGameShareWatch(); return; }
      let gone = false;
      try {
        gone = !document.contains(c) || c.getBoundingClientRect().width === 0 || c.getBoundingClientRect().height === 0 || c.style.display === "none";
      } catch {
        gone = true;
      }
      if (gone) {
        stopGameShareWatch();
        // 2026-12-13 連続スイープ 0541 #4: stop() は ended を発火しない。
        const stop = stopScreenShareRef.current;
        if (stop) void stop();
        else screenTrackRef.current?.stop();
      }
    }, 1000);
  }, [stopGameShareWatch]);
  const cameraTrackRef = useRef<MediaStreamTrack | null>(null);
  const remoteCameraTrackIdRef = useRef<string | null>(null);
  // 2026-11-22 05:41 #16: 相手から call:screen-share の明示シグナルを
  // 受け取ったかどうか。受け取った後は ontrack のトラック ID ヒューリスティック
  // より明示シグナルを優先する (カメラOFF開始→画面共有の誤読を防ぐ)。
  const remoteScreenSharingSignaledRef = useRef(false);
  const pcsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  // 2026-12-14 連続スイープ 1341 #9: perfect negotiation 用。
  // makingOffer=自側 offer 作成中、ignoreOffer=impolite 側で衝突した
  // 相手 offer を無視中、pendingReoffer=衝突・処理中で送れなかった
  // 再ネゴの保留 (answer 受信／polite の answer 送信後に送る)、
  // signalChain=相手ごとのシグナル処理と自側 offer 作成の直列化。
  const makingOfferRef = useRef<Map<string, boolean>>(new Map());
  const ignoreOfferRef = useRef<Map<string, boolean>>(new Map());
  const pendingReofferRef = useRef<Map<string, { iceRestart?: boolean }>>(new Map());
  const signalChainRef = useRef<Map<string, Promise<unknown>>>(new Map());
  // #3 フォローアップ (2026-11-21 2141): call:peer-joined の socketId → userId 対応表。
  // remotePeers の userId は常に "" のため、置き換え検出はここで行う。
  const peerUserIdRef = useRef<Map<string, string>>(new Map());
  const callIdRef = useRef<string | null>(null);
  const myUserIdRef = useRef<string | null>(null);
  // 2026-11-22 1341 #2: getUserMedia 待機中の通話開始を取り消すための世代番号。
  // endCall/cleanup で世代を進め、待機から戻った startCall はストリームを即止めて
  // call:join を送らない（許可ダイアログ表示中に切るとゴースト参加になる）。
  const callGenRef = useRef(0);
  // 2026-12-13 連続スイープ 2141 #46: WakeLock をこのフックが取得済みか。
  // cleanup が無条件に release すると、未取得のモーダルを閉じただけで
  // 他保持者（ボイス側）の参照カウントを減らしてしまう。取得した場合
  // だけ1回 release する。
  const wakeLockHeldRef = useRef(false);
  const localStreamRef = useRef<MediaStream | null>(null);
  const pendingCandidatesRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  // A2 (2026-11-19): ICE 失敗時の回復用。ソケットごとの再試行回数と、
  // 再試行までの待機タイマー (disconnected 猶予 / 両側同時再開の衝突回避)。
  const iceRestartAttemptsRef = useRef<Map<string, number>>(new Map());
  const iceRecoveryTimersRef = useRef<Map<string, number>>(new Map());
  const clearIceRecoveryTimer = (socketId: string) => {
    const t = iceRecoveryTimersRef.current.get(socketId);
    if (t !== undefined) {
      window.clearTimeout(t);
      iceRecoveryTimersRef.current.delete(socketId);
    }
  };

  const dropPeer = useCallback((socketId: string) => {
    clearIceRecoveryTimer(socketId);
    iceRestartAttemptsRef.current.delete(socketId);
    const pc = pcsRef.current.get(socketId);
    if (pc) pc.onconnectionstatechange = null;
    pc?.close();
    pcsRef.current.delete(socketId);
    iceRestartInFlightRef.current.delete(socketId);
    makingOfferRef.current.delete(socketId);
    ignoreOfferRef.current.delete(socketId);
    pendingReofferRef.current.delete(socketId);
    // 2026-12-15 DM通話調査: 落とした PC 向けに溜まった ICE candidate を
    // 残すと、同じ socketId で再参加した新 PC へ古い資格情報の候補を
    // 適用してしまう (addIceCandidate が弾くが無駄な失敗を重ねる)。
    pendingCandidatesRef.current.delete(socketId);
    peerUserIdRef.current.delete(socketId);
    setRemotePeers((prev) => prev.filter((p) => p.socketId !== socketId));
    // 他に接続中のピアが無ければ通話中表示も落とす (failed 時に connected が
    // true のままタイマーが動き続ける不具合の修正)。
    if (pcsRef.current.size === 0) {
      setConnected(false);
      // D5: 相手がいなくなったら画面共有の検出状態もリセットする。
      remoteCameraTrackIdRef.current = null;
      remoteScreenSharingSignaledRef.current = false;
      setRemoteScreenSharing(false);
      // 2026-11-24 0541 #13: 相手のカメラ状態もリセットする（次の相手に
      // 前の相手の OFF が残らないように）。
      setRemoteVideoEnabled(true);
      // 2026-11-29 2141 #16: 相手のミュート状態も初期値に戻す。
      setRemoteAudioEnabled(true);
    }
  }, []);
  // 2026-12-07 blitz I班 #23: 画面共有の実行中ガード（togglingVideoRef と同型）。
  const togglingScreenShareRef = useRef(false);
  // 2026-12-07 blitz I班 #17: カメラ／マイクのデバイス切断検知。
  // トラックが ended になったら state を OFF に倒して相手へ送り、トーストで知らせる。
  // endCall・世代切れで止めたトラックの onended は無視する（gen 照合・
  // ストリーム在籍チェックで弾く）。
  const handleAudioTrackEnded = useCallback((track: MediaStreamTrack, gen: number) => {
    if (gen !== callGenRef.current) return;
    if (!localStreamRef.current?.getAudioTracks().includes(track)) return;
    if (!audioEnabledRef.current) return;
    setAudioEnabled(false);
    audioEnabledRef.current = false;
    if (callIdRef.current) getSocket().emit("call:audio", { callId: callIdRef.current, audio: false });
    window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "マイクが切断されました。マイクを接続し直してから、ミュートボタンでオンにし直してください", kind: "discord" } }));
  }, []);
  const handleVideoTrackEnded = useCallback((track: MediaStreamTrack, gen: number) => {
    if (gen !== callGenRef.current) return;
    if (!localStreamRef.current?.getVideoTracks().includes(track)) return;
    if (!videoEnabledRef.current) return;
    setVideoEnabled(false);
    videoEnabledRef.current = false;
    if (callIdRef.current) getSocket().emit("call:video", { callId: callIdRef.current, video: false });
    window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "カメラが切断されました。カメラを接続し直してから、カメラボタンでオンにし直してください", kind: "discord" } }));
  }, []);
  // 2026-12-13 連続スイープ 0541 #28: OS側のマイク／カメラ mute 検知。
  // enabled は true のまま無音／黒画面になるため相手へ OFF を知らせ、
  // unmute で意図どおりに戻す。state (意図) は変えない。
  const handleTrackMuted = useCallback((kind: "audio" | "video", track: MediaStreamTrack, gen: number, muted: boolean) => {
    if (gen !== callGenRef.current) return;
    const stream = localStreamRef.current;
    if (!stream || !stream.getTracks().includes(track)) return;
    if (kind === "audio") {
      if (muted) {
        if (callIdRef.current) getSocket().emit("call:audio", { callId: callIdRef.current, audio: false });
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "マイクがOS側でミュートされています", kind: "discord" } }));
      } else {
        track.enabled = audioEnabledRef.current;
        if (callIdRef.current) getSocket().emit("call:audio", { callId: callIdRef.current, audio: audioEnabledRef.current });
      }
    } else {
      if (screenTrackRef.current && screenTrackRef.current.readyState === "live") return;
      if (muted) {
        if (callIdRef.current) getSocket().emit("call:video", { callId: callIdRef.current, video: false });
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "カメラがOS側でミュートされています", kind: "discord" } }));
      } else if (videoEnabledRef.current) {
        track.enabled = true;
        if (callIdRef.current) getSocket().emit("call:video", { callId: callIdRef.current, video: true });
      }
    }
  }, []);
  const attachTrackMuteHandlers = useCallback((track: MediaStreamTrack, gen: number) => {
    const kind = track.kind === "video" ? "video" : "audio";
    track.onmute = () => handleTrackMuted(kind, track, gen, true);
    track.onunmute = () => handleTrackMuted(kind, track, gen, false);
  }, [handleTrackMuted]);
  // 2026-12-07 blitz I班 #17: デバイスの抜き差し検知（onended の補完）。
  useEffect(() => {
    const onDeviceChange = () => {
      const stream = localStreamRef.current;
      if (!stream) return;
      const gen = callGenRef.current;
      stream.getAudioTracks().forEach((t) => { if (t.readyState === "ended") handleAudioTrackEnded(t, gen); });
      stream.getVideoTracks().forEach((t) => { if (t.readyState === "ended") handleVideoTrackEnded(t, gen); });
    };
    try {
      navigator.mediaDevices?.addEventListener("devicechange", onDeviceChange);
    } catch {}
    return () => {
      try {
        navigator.mediaDevices?.removeEventListener("devicechange", onDeviceChange);
      } catch {}
    };
  }, [handleAudioTrackEnded, handleVideoTrackEnded]);
  // startCall で登録した call:* リスナーの解除関数。外さないと通話を繰り返す
  // たびに古いハンドラが残り、2回目以降の通話でシグナリングを二重処理する。
  const listenersCleanupRef = useRef<(() => void) | null>(null);

  const cleanup = useCallback(() => {
    // 2026-12-07 blitz I班 #15: 通話終了時に WakeLock を解放する。
    // 2026-12-13 連続スイープ 2141 #46: 自分が取得した場合だけ1回解放する
    // （未取得の cleanup で他保持者の参照カウントを減らさない）。
    if (wakeLockHeldRef.current) {
      wakeLockHeldRef.current = false;
      releaseCallWakeLock();
    }
    // 2026-11-22 1341 #2: getUserMedia 待機中の開始試行を取り消す。
    callGenRef.current++;
    // 2026-12-07 blitz #1: 通話先を忘れる。残っていると、取得中の
    // startScreenShareWithTrack が「通話中」と誤認して共有トラックを
    // screenTrackRef に残す（次回通話の createPeerConnection が載せる）。
    callIdRef.current = null;
    myUserIdRef.current = null;
    listenersCleanupRef.current?.();
    listenersCleanupRef.current = null;
    screenShareGenRef.current++;
    stateResendTimersRef.current.forEach((t) => window.clearTimeout(t));
    stateResendTimersRef.current = [];
    iceRestartInFlightRef.current.clear();
    makingOfferRef.current.clear();
    ignoreOfferRef.current.clear();
    pendingReofferRef.current.clear();
    signalChainRef.current.clear();
    iceRecoveryTimersRef.current.forEach((t) => window.clearTimeout(t));
    iceRecoveryTimersRef.current.clear();
    iceRestartAttemptsRef.current.clear();
    pcsRef.current.forEach((pc) => pc.close());
    pcsRef.current.clear();
    peerUserIdRef.current.clear();
    pendingCandidatesRef.current.clear();
    setRemotePeers([]);
    setConnected(false);
    // localStream (state) ではなく localStreamRef を参照する。
    // state はクロージャ経由で古い値(マウント時の null など)を掴んだままになりうるため、
    // 「ボタンを押さず着信拒否/通話キャンセルでモーダルが消える」経路のアンマウント時クリーンアップで
    // マイクが停止されないバグの原因になっていた。ref は常に最新のストリームを指す。
    localStreamRef.current?.getTracks().forEach((t) => t.stop());
    localStreamRef.current = null;
    setLocalStream(null);
    // D5: 共有中の画面トラックも止める（切断後に共有が残らないように）。
    stopGameShareWatch();
    screenTrackRef.current?.stop();
    screenTrackRef.current = null;
    // #12: 画面共有のシステム音声トラックも止める。
    screenAudioTrackRef.current?.stop();
    screenAudioTrackRef.current = null;
    setLocalScreenStream(null);
    setScreenSharing(false);
    // 2026-12-15 DM通話調査: 停止済みカメラへの参照を残さない。
    cameraTrackRef.current = null;
    // 2026-11-22 05:41 #16: 次の通話では明示シグナルを改めて待つ。
    remoteScreenSharingSignaledRef.current = false;
    remoteCameraTrackIdRef.current = null;
    setRemoteScreenSharing(false);
    // 2026-11-24 0541 #13: 相手のカメラ状態も初期値に戻す。
    setRemoteVideoEnabled(true);
    // 2026-11-29 2141 #16: 相手のミュート状態も初期値に戻す。
    setRemoteAudioEnabled(true);
    audioEnabledRef.current = true;
    videoEnabledRef.current = true;
    // 2026-12-12 連続スイープ 2141 通話 #20: 接続前ミュートの意図は
    // 通話ごとにリセットする (state も ref と揃える)。
    setAudioEnabled(true);
    // 2026-12-13 1341 #20: カメラも state を ref (true) と揃える。
    setVideoEnabled(true);
  }, [stopGameShareWatch]);

  // 2026-12-14 連続スイープ 1341 #9: 相手ごとの直列化キュー。
  // onSignal の処理と自側 offer の作成を同じチェーンに載せ、
  // setRemoteDescription／setLocalDescription が並走しないように
  // する。前のタスクが失敗しても次は必ず実行する。
  const enqueuePeerTask = useCallback(<T,>(socketId: string, task: () => Promise<T>): Promise<T> => {
    const prev = signalChainRef.current.get(socketId) ?? Promise.resolve();
    const next = prev.then(task, task);
    signalChainRef.current.set(socketId, next.catch(() => {}));
    return next;
  }, []);

  // 2026-12-14 連続スイープ 1341 #9: polite 判定。両側で必ず逆に
  // なるよう socketId の大小で決める (再接続で socketId が変わって
  // も両側が新しい組で同じ判定をする)。取れない場合は userId。
  const isPolitePeer = useCallback((socketId: string) => {
    const myId = getSocket().id || "";
    if (myId && socketId && myId !== socketId) return myId > socketId;
    const myUserId = myUserIdRef.current || "";
    const peerUserId = peerUserIdRef.current.get(socketId) || "";
    if (myUserId && peerUserId && myUserId !== peerUserId) return myUserId > peerUserId;
    return true;
  }, []);

  // 2026-12-14 連続スイープ 1341 #9: 自側 offer の作成・送信は全て
  // ここを通す。stable でなければ保留 (pendingReoffer) に回し、
  // answer 受信後／polite の answer 送信後に送り直す。従来は各所が
  // 直接 createOffer して glare 時に両側が PC を作り直し、古い
  // offer への answer で ICE/DTLS 資格情報が食い違って映像が止まった。
  // 戻り値: sent=送信済み、deferred=保留 (後で送る)、stale=PC／通話が
  // 置き換わっていたため送らなかった。作成自体の失敗は throw する。
  const sendOffer = useCallback((
    pc: RTCPeerConnection,
    socketId: string,
    callId: string,
    opts?: { iceRestart?: boolean },
  ): Promise<"sent" | "deferred" | "stale"> => enqueuePeerTask(socketId, async () => {
    if (pcsRef.current.get(socketId) !== pc || callIdRef.current !== callId) return "stale" as const;
    if (pc.signalingState === "closed") return "stale" as const;
    if (pc.signalingState !== "stable") {
      const prevPending = pendingReofferRef.current.get(socketId);
      pendingReofferRef.current.set(socketId, { iceRestart: !!(prevPending?.iceRestart || opts?.iceRestart) });
      return "deferred" as const;
    }
    makingOfferRef.current.set(socketId, true);
    try {
      const offer = await withCallTimeout(pc.createOffer(opts?.iceRestart ? { iceRestart: true } : undefined), 10000);
      if (pcsRef.current.get(socketId) !== pc || callIdRef.current !== callId) return "stale" as const;
      await withCallTimeout(pc.setLocalDescription(offer), 10000);
      if (pcsRef.current.get(socketId) !== pc || callIdRef.current !== callId) return "stale" as const;
      getSocket().emit("call:signal", {
        callId, targetSocketId: socketId, userId: myUserIdRef.current,
        signal: { type: "offer", sdp: offer },
      });
      return "sent" as const;
    } finally {
      makingOfferRef.current.set(socketId, false);
    }
  }), [enqueuePeerTask]);

  // 保留中の再ネゴがあれば送る。onSignal のタスク内から呼ぶため
  // await しない (同じチェーンの後ろに積まれ、現在の処理の後に走る)。
  const flushPendingReoffer = useCallback((socketId: string, pc: RTCPeerConnection, callId: string) => {
    const pending = pendingReofferRef.current.get(socketId);
    if (!pending) return;
    pendingReofferRef.current.delete(socketId);
    void sendOffer(pc, socketId, callId, pending).catch(() => {});
  }, [sendOffer]);

  // A2 (2026-11-19): ICE 失敗時の再接続。restartIce() があれば呼び、
  // さらに iceRestart 付き offer を送り直す (restartIce() だけでは
  // 再ネゴシエーションが起きないため)。未対応ブラウザ・例外時は
  // その場で切断扱いにしてトーストを出す (フォールバック)。
  // 2 回試してダメなら諦める (無限リトライしない)。
  const restartIceForPeer = useCallback(async (pc: RTCPeerConnection, targetSocketId: string, callId: string) => {
    // 2026-12-13 連続スイープ 2141 #16: 作り直した新 PC がある場合は
    // 古い PC の回復処理で新 PC を殺さない（catch 側も同じ照合）。
    if (pcsRef.current.get(targetSocketId) !== pc) return;
    if (iceRestartInFlightRef.current.has(targetSocketId)) return;
    const attempts = iceRestartAttemptsRef.current.get(targetSocketId) || 0;
    if (attempts >= 2) {
      dropPeer(targetSocketId);
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "接続が切れました。通話を切り直してください" } }));
      return;
    }
    iceRestartAttemptsRef.current.set(targetSocketId, attempts + 1);
    // 実行中フラグはトークンで持つ (古い処理の finally が新しい
    // 再開のフラグを消さない。ボイス側 1341 #11 と同型)。
    const inFlightToken = {};
    iceRestartInFlightRef.current.set(targetSocketId, inFlightToken);
    try {
      const restartIce = (pc as unknown as { restartIce?: unknown }).restartIce;
      if (typeof restartIce === "function") (restartIce as () => void).call(pc);
      // 2026-12-14 連続スイープ 1341 #9: offer 作成は sendOffer 経由
      // (直列化・glare 時の保留・古い PC への送信防止)。
      const result = await sendOffer(pc, targetSocketId, callId, { iceRestart: true });
      if (result === "stale") {
        if (iceRestartInFlightRef.current.get(targetSocketId) === inFlightToken) {
          iceRestartInFlightRef.current.delete(targetSocketId);
        }
        return;
      }
      // 2026-12-14 連続スイープ 2141 次点: offer 送信直後に inFlight
      // フラグを消すと、回復途中 (checking 中) の failed 再発火で
      // 2回目の試行を消費し、15秒タイマーと合わせて上限2回を
      // 使い切って回復前に諦めた。回復待ちのあいだ inFlight を
      // 保持し、接続成立 (onconnectionstatechange)・dropPeer・
      // 下の15秒タイマーのいずれかでだけ解除する。
      window.setTimeout(() => {
        if (iceRestartInFlightRef.current.get(targetSocketId) === inFlightToken) {
          iceRestartInFlightRef.current.delete(targetSocketId);
        }
        if (pcsRef.current.get(targetSocketId) !== pc || callIdRef.current !== callId) return;
        if (pc.connectionState === "connected" || pc.connectionState === "closed") return;
        void restartIceForPeer(pc, targetSocketId, callId);
      }, 15000);
    } catch {
      if (iceRestartInFlightRef.current.get(targetSocketId) === inFlightToken) {
        iceRestartInFlightRef.current.delete(targetSocketId);
      }
      // 2026-12-13 連続スイープ 2141 #16: 待機中に作り直された新 PC は落とさない。
      if (pcsRef.current.get(targetSocketId) === pc && callIdRef.current === callId) {
        dropPeer(targetSocketId);
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "接続が切れました。通話を切り直してください" } }));
      }
    }
  }, [dropPeer, sendOffer]);

  // A2 (2026-11-19): ICE 失敗の入口。ネットワーク断は両側で同時に起きるため、
  // 両方が即座に offer を送ると衝突 (glare) して両方失敗する。socketId が
  // 小さい側が先に再開し、大きい側は 3 秒だけ相手の offer を待つ。
  // 3 秒経っても failed のままなら大きい側も再開する。
  const handleIceFailure = useCallback((pc: RTCPeerConnection, targetSocketId: string, callId: string) => {
    const myId = getSocket().id || "";
    if (myId && targetSocketId && myId > targetSocketId) {
      clearIceRecoveryTimer(targetSocketId);
      const timer = window.setTimeout(() => {
        iceRecoveryTimersRef.current.delete(targetSocketId);
        if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
          void restartIceForPeer(pc, targetSocketId, callId);
        }
      }, 3000);
      iceRecoveryTimersRef.current.set(targetSocketId, timer);
    } else {
      void restartIceForPeer(pc, targetSocketId, callId);
    }
  }, [restartIceForPeer]);

  // 接続品質の計測 (getStats を4秒おき)。RTT は選択中の candidate-pair、
  // 損失率は受信音声/映像 RTP の packetsLost 差分から求める。
  const [connectionQuality, setConnectionQuality] = useState<CallQuality | null>(null);
  useEffect(() => {
    if (!connected) { setConnectionQuality(null); return; }
    let stopped = false;
    let prevLost = 0;
    let prevRecv = 0;
    const tick = async () => {
      const pc = Array.from(pcsRef.current.values()).find((p) => p.connectionState === "connected");
      if (!pc || typeof pc.getStats !== "function") return;
      try {
        const report = await pc.getStats();
        let rtt: number | null = null;
        let lost = 0;
        let recv = 0;
        report.forEach((r: any) => {
          if (r.type === "candidate-pair" && (r.nominated || r.state === "succeeded") && typeof r.currentRoundTripTime === "number") {
            rtt = r.currentRoundTripTime * 1000;
          } else if (r.type === "inbound-rtp" && !r.isRemote) {
            lost += r.packetsLost || 0;
            recv += r.packetsReceived || 0;
          }
        });
        let lossPct: number | null = null;
        const dLost = lost - prevLost;
        const dRecv = recv - prevRecv;
        if (dRecv + dLost > 20 && dLost >= 0) lossPct = (dLost / (dRecv + dLost)) * 100;
        prevLost = lost;
        prevRecv = recv;
        if (!stopped) setConnectionQuality(classifyCallQuality(rtt, lossPct));
      } catch {}
    };
    const id = window.setInterval(() => { void tick(); }, 4000);
    return () => { stopped = true; window.clearInterval(id); };
  }, [connected]);

  // ネットワーク復帰 (online) で未接続の PC をすぐ ICE 再開する。
  // 長い圏外の間に再試行回数 (上限2回) を使い切ると、復帰しても
  // 通話が二度と戻らなかった。回数と待機をリセットして再開する。
  useEffect(() => {
    const onOnline = () => {
      const callId = callIdRef.current;
      if (!callId) return;
      pcsRef.current.forEach((pc, socketId) => {
        if (pc.connectionState === "connected" || pc.connectionState === "closed" || pc.connectionState === "new") return;
        iceRestartAttemptsRef.current.delete(socketId);
        iceRestartInFlightRef.current.delete(socketId);
        clearIceRecoveryTimer(socketId);
        handleIceFailure(pc, socketId, callId);
      });
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [handleIceFailure]);

  const createPeerConnection = useCallback((targetSocketId: string, callId: string, stream: MediaStream) => {
    const pc = new RTCPeerConnection({ iceServers: getIceServers() });
    const screenTrack = screenTrackRef.current;
    const sharingScreen = !!screenTrack && screenTrack.readyState === "live";
    // 2026-12-13 連続スイープ 0541 #7: 画面共有中はカメラを追加しない
    // (途中参加者へカメラと画面の両方が送られていた)。映像 sender は
    // 画面1本だけにし、共有終了時は stopScreenShare がカメラへ戻す。
    stream.getTracks().forEach((track) => {
      if (sharingScreen && track.kind === "video") return;
      const sender = pc.addTrack(track, stream);
      if (track.kind === "video") applyVideoSenderBitrate(sender, false);
    });
    // 2026-11-23 2141 #1: 画面共有中は画面トラックも新規ピア向けの PC に
    // 載せる。画面トラックは localStream には入っておらず
    // screenTrackRef にしか無いため、ここで足さないと共有開始後の途中参加・
    // 再参加で共有画面が届かない (ボイスチャンネル側 useVoiceChannel の
    // createPC と同じ方式)。終了済みのトラックは載せない。
    if (sharingScreen && screenTrack && !stream.getTracks().includes(screenTrack)) {
      const sender = pc.addTrack(screenTrack, new MediaStream([screenTrack]));
      applyVideoSenderBitrate(sender, true);
    }
    // #12: 画面共有のシステム音声も同じく新規ピア向けに載せる（映像と同じ扱い）。
    const screenAudioTrack = screenAudioTrackRef.current;
    if (screenAudioTrack && screenAudioTrack.readyState === "live") {
      pc.addTrack(screenAudioTrack, new MediaStream([screenAudioTrack]));
    }

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        getSocket().emit("call:signal", {
          callId, targetSocketId, userId: myUserIdRef.current,
          signal: { type: "candidate", candidate: e.candidate },
        });
      }
    };
    pc.ontrack = (e) => {
      // 2026-12-15 DM通話調査: e.streams が空の環境・経路でも相手映像／
      // 音声を捨てないよう、トラック単体からストリームを作る。
      const stream = e.streams[0] ?? new MediaStream([e.track]);
      // 相手カメラの ON/OFF・画面共有の開始／終了は受信トラックの
      // mute/unmute/ended でしか分からないことがある (replaceTrack は
      // ontrack を再発火しない)。表示判定 (shouldShowRemoteVideo) は
      // track.muted を見るため、状態変化で再レンダーさせる。従来は
      // 通話時間の1秒 tick 任せで、相手映像の表示／アバター復帰が
      // 最大1秒遅れた。
      const refreshRemotePeer = () => {
        setRemotePeers((prev) => (prev.some((peer) => peer.socketId === targetSocketId) ? [...prev] : prev));
      };
      e.track.onmute = refreshRemotePeer;
      e.track.onunmute = refreshRemotePeer;
      e.track.onended = refreshRemotePeer;
      // D5: 相手の画面共有の検出（ヒューリスティック）。replaceTrack で
      // 映像トラックが差し替わると ontrack が再発火する。最初の映像
      // トラックをカメラとみなし、それと違うトラックが来たら共有中とみなす。
      // カメラのON/OFFはトラックの enabled 切替だけで ontrack は来ないため、
      // 誤検出しない。未確認の挙動のため、表示はラベル止まりにする。
      const videoTrack = stream?.getVideoTracks?.()[0];
      // 2026-11-22 05:41 #16: 明示シグナル (call:screen-share) を受け取った
      // 後の ontrack ではヒューリスティックで上書きしない。シグナル未対応の
      // 古いクライアント相手のときだけ従来の推測を使う。
      if (videoTrack && !remoteScreenSharingSignaledRef.current) {
        if (!remoteCameraTrackIdRef.current) {
          remoteCameraTrackIdRef.current = videoTrack.id;
          setRemoteScreenSharing(false);
        } else {
          setRemoteScreenSharing(videoTrack.id !== remoteCameraTrackIdRef.current);
        }
      }
      setRemotePeers((prev) => {
        const idx = prev.findIndex((p) => p.socketId === targetSocketId);
        if (idx >= 0) {
          const updated = [...prev];
          // #12: 画面共有のシステム音声は映像なしの別ストリームで届く。
          // 既存ストリームを上書きすると相手のマイク音声が止まるため、
          // 未登録の音声トラックだけ既存ストリームへ足す。
          const existing = updated[idx].stream;
          if (existing && stream && stream.getVideoTracks().length === 0 && stream.getAudioTracks().length > 0) {
            const fresh = stream.getAudioTracks().filter((t) => !existing.getTracks().includes(t));
            if (fresh.length === 0) return prev;
            updated[idx] = { ...updated[idx], stream: new MediaStream([...existing.getTracks(), ...fresh]) };
            return updated;
          }
          // 2026-11-24 1341 #12: 映像ありの ontrack も stream で丸ごと
          // 置き換えると、先に届いてマージされた音声のみトラック（画面共有
          // のシステム音声）が捨てられる。既存ストリームの音声トラックの
          // うち、新ストリームに無い生きているものだけ引き継ぐ。
          if (existing && stream) {
            const carried = existing
              .getAudioTracks()
              .filter((t) => t.readyState === "live" && !stream.getTracks().includes(t));
            updated[idx] = {
              ...updated[idx],
              stream: carried.length > 0 ? new MediaStream([...stream.getTracks(), ...carried]) : stream,
            };
            return updated;
          }
          updated[idx] = { ...updated[idx], stream };
          return updated;
        }
        return [...prev, { socketId: targetSocketId, userId: "", stream }];
      });
      setConnected(true);
    };
    pc.onconnectionstatechange = () => {
      const state = pc.connectionState;
      if (state === "connected") {
        // 回復したので再試行回数と待機タイマーをリセットする。
        // 次点: 回復待ちで保持していた inFlight もここで解除する。
        iceRestartAttemptsRef.current.delete(targetSocketId);
        iceRestartInFlightRef.current.delete(targetSocketId);
        clearIceRecoveryTimer(targetSocketId);
      } else if (state === "failed") {
        clearIceRecoveryTimer(targetSocketId);
        handleIceFailure(pc, targetSocketId, callId);
      } else if (state === "disconnected") {
        // 一時的な途切れはすぐ戻ることが多いので、5 秒様子を見てから再開する。
        if (!iceRecoveryTimersRef.current.has(targetSocketId)) {
          const timer = window.setTimeout(() => {
            iceRecoveryTimersRef.current.delete(targetSocketId);
            if (pc.connectionState === "disconnected" || pc.connectionState === "failed") {
              handleIceFailure(pc, targetSocketId, callId);
            }
          }, 5000);
          iceRecoveryTimersRef.current.set(targetSocketId, timer);
        }
      } else if (state === "closed") {
        // 2026-11-26 0541 #2: 二重の防御。古い PC の遅延 closed が
        // 作り直した新 PC を殺さないよう、pcsRef に入っているのがこの PC の
        // ときだけ落とす。dropPeer 経由の close では同期的に map から
        // 消えているため、ここを素通りしてもクリーンアップは済んでいる。
        if (pcsRef.current.get(targetSocketId) === pc) dropPeer(targetSocketId);
      }
    };
    pcsRef.current.set(targetSocketId, pc);
    // 2026-12-14 連続スイープ 1341 #9: 作り直した PC の衝突フラグは
    // 初期化する (pendingReoffer はトラック変更の保留として残し、
    // answer 送信後に新しい PC から送り直す)。
    makingOfferRef.current.set(targetSocketId, false);
    ignoreOfferRef.current.set(targetSocketId, false);
    // 2026-12-13 連続スイープ 0541 #28: 接続中・answer待ちのタイムアウト。
    window.setTimeout(() => {
      if (pcsRef.current.get(targetSocketId) !== pc) return;
      if (pc.connectionState === "connected" || pc.connectionState === "closed") return;
      if (callIdRef.current !== callId) return;
      handleIceFailure(pc, targetSocketId, callId);
    }, 30000);
    return pc;
  }, [dropPeer, handleIceFailure]);

  // 通話開始(発信/着信どちらもこれを呼ぶ)
  const startCall = useCallback(async (callId: string, myUserId: string, video: boolean) => {
    // 2026-11-22 1341 #2: この開始試行の世代を取る。getUserMedia の待機中に
    // endCall されると世代が進むため、戻った時点で開始を取りやめる。
    const callGen = ++callGenRef.current;
    callIdRef.current = callId;
    myUserIdRef.current = myUserId;
    // 2026-12-04 1341 #11: カメラ付きの取得に失敗したら音声のみで1回だけ
    // 取り直す。カメラ拒否・他アプリ使用中だけで音声通話まで潰さない。
    // video=false での失敗はそのまま throw する (従来どおり)。
    let stream: MediaStream;
    let actualVideo = video;
    try {
      // 2026-12-07 blitz I班 #6: エコーキャンセル・ノイズ抑制・自動ゲインを付ける
      // （ボイスチャンネルと同じ constraints。素の audio: true だと自分の声が相手に返る）。
      // 2026-12-13 1341 #22: 保存済みカメラが抜去されている場合も、
      // 音声のみへ落とす前に既定カメラで取り直す (toggleVideo／
      // switchVideoInput と同じフォールバックを開始時にも付ける)。
      stream = await getUserMediaWithSavedMicFallback(() => getUserMediaWithSavedVideoFallback(() => navigator.mediaDevices.getUserMedia({ video: callVideoConstraints(video), audio: callAudioConstraints() })));
    } catch (e) {
      const clearTargetOnFailure = () => {
        if (callGen === callGenRef.current && callIdRef.current === callId) {
          callIdRef.current = null;
          myUserIdRef.current = null;
          // 2026-12-14 連続スイープ 1341 #1 (DM側の双子): 開始取得中に
          // 始まった画面共有も止める。残すと次回通話の
          // createPeerConnection が生きている画面を無条件で載せる。
          screenShareGenRef.current++;
          screenTrackRef.current?.stop();
          screenTrackRef.current = null;
          screenAudioTrackRef.current?.stop();
          screenAudioTrackRef.current = null;
          setScreenSharing(false);
          setLocalScreenStream(null);
        }
      };
      if (!video) { clearTargetOnFailure(); throw e; }
      try {
        stream = await getUserMediaWithSavedMicFallback(() => navigator.mediaDevices.getUserMedia({ video: false, audio: callAudioConstraints() }));
      } catch {
        clearTargetOnFailure();
        throw e;
      }
      actualVideo = false;
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "カメラが使えないため、音声のみで通話を開始します", kind: "discord" } }));
    }
    // 2026-11-22 1341 #2: 待機中に切られていたら、取得したストリームを即止めて
    // call:join を送らない。止めないと許可後に参加が完了しマイクが生きたまま残る。
    if (callGen !== callGenRef.current) {
      stream.getTracks().forEach((t) => t.stop());
      return () => {};
    }
    localStreamRef.current = stream;
    setLocalStream(stream);
    // 2026-12-12 連続スイープ 2141 通話 #20: 接続前 (getUserMedia 待機中) に
    // 押されたミュート／デフンの意図 (audioEnabledRef) を取得トラックへ
    // 適用する。従来は無条件に ON で開始し、接続前の操作が効かなかった。
    const initialAudio = audioEnabledRef.current;
    stream.getAudioTracks().forEach((t) => { t.enabled = initialAudio; });
    // 2026-12-07 blitz I班 #17: カメラ／マイクのトラックに onended を付ける。
    stream.getAudioTracks().forEach((t) => { t.onended = () => handleAudioTrackEnded(t, callGen); attachTrackMuteHandlers(t, callGen); });
    stream.getVideoTracks().forEach((t) => { t.onended = () => handleVideoTrackEnded(t, callGen); attachTrackMuteHandlers(t, callGen); });
    // 2026-12-07 blitz I班 #15: 通話中は画面スリープを防ぐ。
    // 2026-12-13 連続スイープ 2141 #46: 二重取得しない（cleanup の
    // 1回 release と釣り合わせる）。
    if (!wakeLockHeldRef.current) {
      wakeLockHeldRef.current = true;
      acquireCallWakeLock();
    }
    // 2026-12-13 1341 #20: 接続前 (getUserMedia 待機中) に押された
    // カメラOFFの意図 (videoEnabledRef) を取得トラックへ適用する
    // (マイク側の initialAudio と同型)。音声のみ開始・カメラ取得失敗
    // 時は actualVideo=false のため意図によらず OFF で確定する。
    const initialVideo = actualVideo && videoEnabledRef.current;
    stream.getVideoTracks().forEach((t) => { t.enabled = initialVideo; });
    setVideoEnabled(initialVideo);
    videoEnabledRef.current = initialVideo;
    actualVideo = initialVideo;
    // 2026-12-12 連続スイープ 2141 通話 #20: 開始時のマイク状態は
    // 接続前の意図どおり (既定は ON。接続前にミュートしていれば OFF)。
    setAudioEnabled(initialAudio);
    audioEnabledRef.current = initialAudio;

    const s = getSocket();
    s.emit("call:join", { callId, userId: myUserId });
    // 2026-11-24 0541 #13: 自分のカメラ状態を相手へ明示する（音声のみ開始の
    // video=false も送る。送らないと相手は接続直後に黒い画面になる）。
    // call:screen-share と同じ方式（サーバーが通話部屋の在籍者へだけ中継）。
    // 2026-12-04 1341 #11: 音声のみフォールバック時は actualVideo=false を送る。
    s.emit("call:video", { callId, video: actualVideo });
    // 2026-11-29 2141 #16: 自分のミュート状態も相手へ明示する（call:video と同じ方式）。
    s.emit("call:audio", { callId, audio: initialAudio });

    // #2: ソケットの一瞬の切断で通話が即終了しないよう、再接続時に
    // call:join を再送してルームへ復帰させる。サーバー側は disconnect 時に
    // call:peer-left を8秒遅らせるため、その間に戻れば相手側に終了が
    // 伝わらず通話が続く。通話中でなければ送らない (callIdRef が
    // 立っている間のみ。endCall/cleanup でリスナーごと外れる)。
    // getSocket() は同一ソケットを返すため再接続でもこのハンドラが生きる。
    const onConnect = () => {
      const cid = callIdRef.current;
      const uid = myUserIdRef.current;
      if (!cid || !uid) return;
      s.emit("call:join", { callId: cid, userId: uid });
      // 2026-11-23 2141 #1: 自分のソケットが再接続したときも画面共有の
      // 状態を送り直す。共有中に切断→復帰した場合、相手は新しいピアとして
      // 作り直すため、共有中ラベルが無いと共有画面が表示されない。
      // (トラック自体は createPeerConnection で新 PC に載せる)
      if (screenTrackRef.current && screenTrackRef.current.readyState === "live") {
        s.emit("call:screen-share", { callId: cid, screenSharing: true });
      }
      // 2026-11-24 0541 #13: 再接続時も自分のカメラ状態を送り直す。
      s.emit("call:video", { callId: cid, video: videoEnabledRef.current });
      // 2026-11-29 2141 #16: 再接続時も自分のミュート状態を送り直す。
      s.emit("call:audio", { callId: cid, audio: audioEnabledRef.current });
      // 2026-12-13 連続スイープ 0541 #16: call:join の完了イベントが
      // 無いため、join 直後の状態イベントはサーバーの部屋挿入前に届いて
      // 捨てられうる。少し遅らせて再送する (冪等。サーバー側の保留と
      // 二重の防御)。通話が変わっていたら送らない。
      for (const delay of [1500, 4000]) {
        const timer = window.setTimeout(() => {
          if (callIdRef.current !== cid) return;
          if (screenTrackRef.current && screenTrackRef.current.readyState === "live") {
            s.emit("call:screen-share", { callId: cid, screenSharing: true });
          }
          s.emit("call:video", { callId: cid, video: videoEnabledRef.current });
          s.emit("call:audio", { callId: cid, audio: audioEnabledRef.current });
        }, delay);
        stateResendTimersRef.current.push(timer);
      }
    };
    s.on("connect", onConnect);

    const onPeerJoined = async ({ socketId, userId }: { socketId: string; userId?: string }) => {
      // #3 フォローアップ (2026-11-21 2141): 置き換えられた旧ソケットのピアが
      // 残っていると相手側に古いピアが残る。同じ userId の peer-joined が来たら
      // 古い方を先に外す。サーバーは call:peer-left を送らないため、ここで掃除する。
      if (userId) {
        for (const [oldSocketId, oldUserId] of peerUserIdRef.current.entries()) {
          if (oldUserId === userId && oldSocketId !== socketId) dropPeer(oldSocketId);
        }
        peerUserIdRef.current.set(socketId, userId);
      }
      // 2026-11-22 05:41 #16: 新しく参加したピアへ現在の画面共有状態を
      // 明示する (共有中に参加したピアは ontrack だけでは共有中か分からず、
      // 最初の映像トラックをカメラと誤認するため)。
      s.emit("call:screen-share", { callId, screenSharing: !!screenTrackRef.current });
      // 2026-11-24 0541 #13: 新しく参加したピアへ現在のカメラ状態も明示する。
      s.emit("call:video", { callId, video: videoEnabledRef.current });
      // 2026-11-29 2141 #16: 新しく参加したピアへ現在のミュート状態も明示する。
      s.emit("call:audio", { callId, audio: audioEnabledRef.current });
      // #15: offer 作成・送信の失敗を握りつぶさない。失敗時はピアを外して
      // トーストを出す (無言で接続が止まるのを防ぐ)。
      // 2026-11-27 1341 #11 (D班): 同一ソケットの call:join 再送 (CallModal の
      // レート制限リトライ等) で peer-joined が重なると、既存 PC を閉じずに
      // 作り直して二重化する。offer 分岐と同じく先に閉じる。ハンドラを先に
      // 外すのは遅延 closed が新 PC を殺さないため (2026-11-26 0541 #2)。
      // 既存の ICE 回復タイマーも消す (古い PC のタイマーが新 PC に触れないよう)。
      const existingPc = pcsRef.current.get(socketId);
      if (existingPc) {
        existingPc.onconnectionstatechange = null;
        existingPc.close();
        pcsRef.current.delete(socketId);
        clearIceRecoveryTimer(socketId);
        // 2026-12-08 0541 #8: 作り直した PC は ICE 再試行回数をリセットする
        // (ボイス側 blitz #24(b) と同じ。引き継ぐと新しい PC なのに次の
        // 一失敗で即切断される)。
        iceRestartAttemptsRef.current.delete(socketId);
      }
      let joinedPc: RTCPeerConnection | null = null;
      try {
        const pc = createPeerConnection(socketId, callId, stream);
        joinedPc = pc;
        // 2026-12-14 連続スイープ 1341 #9: offer は sendOffer 経由
        // (相手の offer と衝突しても perfect negotiation で解決する)。
        await sendOffer(pc, socketId, callId);
      } catch {
        // 2026-12-13 連続スイープ 2141 #16: socketId だけで落とすと、
        // 待機中に作り直された新 PC まで殺してしまう。同一 PC のときだけ落とす。
        if (joinedPc && pcsRef.current.get(socketId) === joinedPc) {
          dropPeer(socketId);
          window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "通話の接続に失敗しました" } }));
        }
      }
    };

    // 2026-12-14 連続スイープ 1341 #9: シグナル処理は相手ごとに
    // 直列化する (自側 offer 作成も同じチェーン)。従来は async
    // ハンドラが並走し、glare 時に両側が have-local-offer で相手
    // offer を受けて両側 PC を作り直し、古い offer への answer で
    // ICE/DTLS 資格情報が食い違って映像が止まった。perfect
    // negotiation: polite 側は自分の offer を rollback して相手に
    // answer し、取り下げた変更は保留再offerで送り直す。impolite
    // 側は衝突した相手 offer を無視し、自分の offer への answer を待つ。
    const onSignal = ({ fromSocketId, signal }: { fromSocketId: string; signal: any }) => {
      void enqueuePeerTask(fromSocketId, async () => {
      // 2026-12-13 連続スイープ 0541 #28: PCが無い状態の answer／
      // candidate で孤児PCを作らない。candidate は上限付きでキューする。
      if (!pcsRef.current.has(fromSocketId) && signal?.type === "answer") return;
      if (!pcsRef.current.has(fromSocketId) && signal?.type === "candidate") {
        const pending = pendingCandidatesRef.current.get(fromSocketId) || [];
        if (pending.length < 50) {
          pending.push(signal.candidate);
          pendingCandidatesRef.current.set(fromSocketId, pending);
        }
        return;
      }
      // #15: setRemoteDescription / createAnswer 等の失敗を握りつぶさない。
      let signalPc: RTCPeerConnection | null = null;
      const recreatePc = () => {
        const old = pcsRef.current.get(fromSocketId);
        if (old) {
          // close() の遅延 closed が新 PC を殺さないよう先に外す。
          old.onconnectionstatechange = null;
          old.close();
          pcsRef.current.delete(fromSocketId);
        }
        const fresh = createPeerConnection(fromSocketId, callId, stream);
        signalPc = fresh;
        iceRestartAttemptsRef.current.delete(fromSocketId);
        return fresh;
      };
      try {
        let pc = pcsRef.current.get(fromSocketId);
        if (!pc) pc = createPeerConnection(fromSocketId, callId, stream);
        signalPc = pc;
        if (signal.type === "offer") {
          const collision = !!makingOfferRef.current.get(fromSocketId) || pc.signalingState !== "stable";
          if (collision && pc.signalingState === "have-local-offer") {
            if (!isPolitePeer(fromSocketId)) {
              // impolite: 自分の offer を優先し、相手 offer は無視する。
              // 相手 (polite) は rollback してこちらへ answer してくる。
              // 無視した offer の candidate は ufrag 不一致で
              // addIceCandidate が弾くため、候補側の特別扱いはしない。
              ignoreOfferRef.current.set(fromSocketId, true);
              return;
            }
            // polite: 自分の offer を取り下げて相手 offer を受ける。
            try {
              await withCallTimeout(pc.setLocalDescription({ type: "rollback" }), 10000);
            } catch {
              // rollback 非対応環境では従来どおり作り直して受ける。
              pc = recreatePc();
            }
            ignoreOfferRef.current.set(fromSocketId, false);
            // 取り下げた offer が運ぶはずだった変更 (カメラ追加・
            // 画面共有・ICE restart 等) は answer 送信後に再offerする。
            if (!pendingReofferRef.current.has(fromSocketId)) {
              pendingReofferRef.current.set(fromSocketId, {});
            }
          } else if (pc.signalingState !== "stable") {
            // have-remote-offer で止まった等、衝突以外の非stableは
            // 従来どおり作り直して受ける (復帰不能な状態を残さない)。
            pc = recreatePc();
          }
          await withCallTimeout(pc.setRemoteDescription(new RTCSessionDescription(signal.sdp)), 10000);
          const pending = pendingCandidatesRef.current.get(fromSocketId) || [];
          for (const candidate of pending) {
            try { await pc.addIceCandidate(new RTCIceCandidate(candidate)); } catch {}
          }
          pendingCandidatesRef.current.delete(fromSocketId);
          const answer = await withCallTimeout(pc.createAnswer(), 10000);
          await withCallTimeout(pc.setLocalDescription(answer), 10000);
          s.emit("call:signal", { callId, targetSocketId: fromSocketId, userId: myUserId, signal: { type: "answer", sdp: answer } });
          ignoreOfferRef.current.set(fromSocketId, false);
          flushPendingReoffer(fromSocketId, pc, callId);
        } else if (signal.type === "answer") {
          // 安定済み PC への answer は陳腐 (glare 解決後の古い answer 等)。
          if (pc.signalingState === "stable") return;
          await withCallTimeout(pc.setRemoteDescription(new RTCSessionDescription(signal.sdp)), 10000);
          const pending = pendingCandidatesRef.current.get(fromSocketId) || [];
          for (const candidate of pending) {
            try { await pc.addIceCandidate(new RTCIceCandidate(candidate)); } catch {}
          }
          pendingCandidatesRef.current.delete(fromSocketId);
          ignoreOfferRef.current.set(fromSocketId, false);
          flushPendingReoffer(fromSocketId, pc, callId);
        } else if (signal.type === "candidate") {
          if (!pc.remoteDescription) {
            const pending = pendingCandidatesRef.current.get(fromSocketId) || [];
            if (pending.length < 50) pending.push(signal.candidate);
            pendingCandidatesRef.current.set(fromSocketId, pending);
          } else {
            try { await pc.addIceCandidate(new RTCIceCandidate(signal.candidate)); } catch {}
          }
        }
      } catch {
        // 2026-12-13 連続スイープ 2141 #16: socketId だけで落とすと、
        // 待機中に作り直された新 PC まで殺してしまう。同一 PC のときだけ落とす。
        if (signalPc && pcsRef.current.get(fromSocketId) === signalPc) {
          dropPeer(fromSocketId);
          window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "通話の接続に失敗しました" } }));
        }
      }
      });
    };

    const onPeerLeft = ({ socketId }: { socketId: string }) => {
      pendingCandidatesRef.current.delete(socketId);
      dropPeer(socketId);
    };

    // 2026-11-22 05:41 #16: 相手からの画面共有状態の明示シグナル。
    // ontrack のヒューリスティックよりこちらを優先する (以降の ontrack では
    // remoteScreenSharingSignaledRef を見て上書きしない)。
    const onScreenShare = ({ screenSharing }: { screenSharing?: boolean }) => {
      remoteScreenSharingSignaledRef.current = true;
      setRemoteScreenSharing(!!screenSharing);
    };

    // 2026-11-24 0541 #13: 相手からのカメラON/OFFの明示シグナル。
    // call:screen-share と同じ方式。video=false のとき CallModal は
    // アバター表示にする。サーバー側の中継（A班）は call:screen-share と
    // 同じく通話部屋の在籍者へだけ送る。
    const onVideo = ({ video }: { video?: boolean }) => {
      setRemoteVideoEnabled(!!video);
    };

    // 2026-11-29 2141 #16: 相手からのミュート状態の明示シグナル。
    // call:video と同じ方式。audio=false のとき CallModal はリモートタイルに
    // マイクオフアイコンを出す。サーバー側の中継（B班）は call:video と
    // 同じく通話部屋の在籍者へだけ送る。
    const onAudio = ({ audio }: { audio?: boolean }) => {
      setRemoteAudioEnabled(!!audio);
    };

    s.on("call:peer-joined", onPeerJoined);
    s.on("call:signal", onSignal);
    s.on("call:peer-left", onPeerLeft);
    s.on("call:screen-share", onScreenShare);
    s.on("call:video", onVideo);
    s.on("call:audio", onAudio);

    // 前の通話のリスナーが残っていたら先に外す (startCall の二重呼び出し対策)。
    listenersCleanupRef.current?.();
    const off = () => {
      s.off("call:peer-joined", onPeerJoined);
      s.off("call:signal", onSignal);
      s.off("call:peer-left", onPeerLeft);
      s.off("call:screen-share", onScreenShare);
      s.off("call:video", onVideo);
      s.off("call:audio", onAudio);
      s.off("connect", onConnect);
    };
    listenersCleanupRef.current = off;
    return off;
  }, [createPeerConnection, dropPeer, handleAudioTrackEnded, handleVideoTrackEnded, attachTrackMuteHandlers, sendOffer, enqueuePeerTask, isPolitePeer, flushPendingReoffer]);

  const endCall = useCallback(() => {
    if (callIdRef.current) getSocket().emit("call:leave", { callId: callIdRef.current });
    cleanup();
  }, [cleanup]);

  const toggleVideo = useCallback(async () => {
    // 2026-11-29 2141 #3: カメラON連打ガード。1回目の getUserMedia 待機中に
    // 2回目が走ると両方とも track===undefined を見て getUserMedia＋addTrack し、
    // 映像トラックが2本になる。1回目が落ち着くまで2回目は無視する。
    const stream = localStreamRef.current;
    if (!stream) {
      // 2026-12-13 1341 #20: 接続前 (ストリーム未取得) のカメラON/OFFは
      // 意図として保持し、startCall の確定時に適用する (マイクと同型)。
      const next = !videoEnabledRef.current;
      videoEnabledRef.current = next;
      setVideoEnabled(next);
      return;
    }
    if (togglingVideoRef.current) {
      // 2026-12-13 1341 #19: カメラ再取得中は意図を反転記録し、確定時に
      // 反映する。デバイス切替中は表示・意図を即反転し、切替確定時に
      // 新カメラへ適用される (switchVideoInput が videoEnabledRef を読む)。
      if (pendingVideoIntentRef.current !== null) {
        pendingVideoIntentRef.current = !pendingVideoIntentRef.current;
      } else {
        const next = !videoEnabledRef.current;
        videoEnabledRef.current = next;
        setVideoEnabled(next);
        if (callIdRef.current) getSocket().emit("call:video", { callId: callIdRef.current, video: next });
      }
      return;
    }
    // 2026-12-07 blitz #1: この切替試行の世代を取る。getUserMedia の待機中に
    // endCall されると世代が進むため、戻った時点で取得したカメラを即止めて抜ける
    // (startCall の callGen と同じ方式)。
    const toggleGen = callGenRef.current;
    togglingVideoRef.current = true;
    try {
    const newState = !videoEnabled;
    let track: MediaStreamTrack | undefined = stream.getVideoTracks()[0];

    // 2026-12-07 blitz I班 #17: ended 済みのトラックはストリームに残ったまま
    // なので、ON 時は再取得が走るよう外して止める（無ければ下の getUserMedia 経路へ）。
    if (track && track.readyState === "ended") {
      stream.removeTrack(track);
      if (cameraTrackRef.current === track) cameraTrackRef.current = null;
      try { track.stop(); } catch {}
      track = undefined;
    }

    // 音声のみで発信/応答した場合、映像トラックがまだ無いのでカメラを新たに取得して追加する
    if (newState && !track) {
      // 2026-12-13 1341 #19: 再取得中の押下を意図反転として受けるため、
      // 開始時点で確定予定の意図を記録する。
      pendingVideoIntentRef.current = true;
      try {
        // 2026-12-11 連続スイープ 2141 通話 #3: 保存済みカメラ抜去時の
        // OverconstrainedError は既定カメラで取り直す（マイクと同型）。
        const camStream = await getUserMediaWithSavedVideoFallback(() => navigator.mediaDevices.getUserMedia({ video: callVideoConstraints(true) }));
        // 2026-12-07 blitz #1: 待機中に切られていたら、取得したカメラを即止めて抜ける。
        if (toggleGen !== callGenRef.current) {
          camStream.getTracks().forEach((t) => t.stop());
          return;
        }
        track = camStream.getVideoTracks()[0];
        if (!track) {
          camStream.getTracks().forEach((t) => t.stop());
          throw new Error("camera-track-missing");
        }
        // 2026-12-07 blitz I班 #17: 新しく取得したカメラにも onended を付ける。
        track.onended = () => handleVideoTrackEnded(track as MediaStreamTrack, toggleGen); attachTrackMuteHandlers(track, toggleGen);
        stream.addTrack(track);
        setLocalStream(new MediaStream(stream.getTracks()));

        // 2026-11-22 1341 #3: 画面共有中は映像 sender が画面トラックで
        // 塞がっている。ここでカメラを addTrack すると映像 sender が2本に
        // なり、相手にカメラが「○○の画面」として届く。共有中は sender に
        // 載せず、共有終了時の復帰用に覚えておくだけにする
        // （stopScreenShare が cameraTrackRef を sender へ戻す）。
        const sharingScreen = !!screenTrackRef.current && screenTrackRef.current.readyState === "live";
        if (sharingScreen) cameraTrackRef.current = track;
        const callId = callIdRef.current;
        const userId = myUserIdRef.current;
        if (callId && userId && !sharingScreen) {
          // 2026-12-13 連続スイープ 0541 #28: 切断カメラの古い映像
          // sender が残る場合は replaceTrack で再利用し (sender 2本化と
          // 共有開始後のカメラ漏れを防ぐ)、再ネゴは相手ごとに失敗を
          // 隔離する。全員失敗のときだけ例外で巻き戻す。
          let succeeded = 0;
          let attempted = 0;
          for (const [socketId, pc] of pcsRef.current.entries()) {
            attempted += 1;
            let addedSender: RTCRtpSender | null = null;
            try {
              const videoSenders = pc.getSenders().filter((snd) => snd.track?.kind === "video" || snd.track === null);
              const reusable = videoSenders.find((snd) => !snd.track || snd.track.readyState === "ended");
              if (reusable) {
                await withCallTimeout(reusable.replaceTrack(track), 10000);
                applyVideoSenderBitrate(reusable, false);
                for (const extra of videoSenders) {
                  if (extra !== reusable && extra.track && extra.track !== track) {
                    try { await extra.replaceTrack(null); } catch {}
                  }
                }
              } else {
                addedSender = pc.addTrack(track, stream);
                // 2026-12-14 連続スイープ 1341 #9: sendOffer 経由。
                // deferred (衝突で保留) も成功扱いにする。保留分は
                // answer 受信後に送られ、カメラ追加が届く。
                const result = await sendOffer(pc, socketId, callId);
                if (result === "stale") throw new Error("stale-pc");
              }
              succeeded += 1;
            } catch {
              if (addedSender) { try { pc.removeTrack(addedSender); } catch {} }
            }
          }
          if (attempted > 0 && succeeded === 0) throw new Error("camera-renegotiate-failed");
        }
        // 2026-12-07 blitz #1: 再ネゴシエーションの待機中に切られていたら、
        // 追加したカメラを外して止める（endCall は stream 内のトラックを
        // 止めるが、ここで videoEnabled を true にしてしまうのを防ぐ）。
        if (toggleGen !== callGenRef.current) {
          stream.removeTrack(track);
          track.stop();
          setLocalStream(new MediaStream(stream.getTracks()));
          return;
        }
      } catch (e) {
        // 2026-12-11 連続スイープ 2141 通話 #3: カメラ取得そのものの失敗
        // （保存カメラの抜去・拒否等）はここまで無言だった。track が無ければ
        // getUserMedia が失敗したということなのでトーストで知らせる。
        // 再ネゴシエーションの失敗時（track あり）は従来どおり無言で戻す。
        if (!track) {
          // 2026-12-15 DM通話調査: 拒否・使用中など理由ごとの案内を出す。
          window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: isMediaError(e) ? callMediaErrorMessage(e) : "カメラを取得できませんでした", kind: "discord" } }));
        }
        // #16: 再ネゴシエーション (createOffer 等) の失敗時は、追加済みの
        // トラックを戻さないとカメラが付いたまま UI だけ OFF 表示になる。
        // 取得済みのトラックを各 PC・ローカルストリームから外して止める。
        // (getUserMedia 自体の失敗時は track が無く何もしない)
        if (track) {
          stream.removeTrack(track);
          for (const pc of pcsRef.current.values()) {
            const sender = pc.getSenders().find((s) => s.track === track);
            if (sender) { try { await sender.replaceTrack(null); } catch {} }
          }
          track.stop();
          setLocalStream(new MediaStream(stream.getTracks()));
        }
        return; // カメラへのアクセスを許可できなかった場合も何もしない
      }
    }

    // 2026-11-29 2141 #3: OFF 時は全映像トラックを無効化する。既に重複した
    // 2本目以降があれば止めてストリーム・各 PC から外す（連打で2本になって
    // いた状態の救済。OFF にしても1本が撮り続けるのを防ぐ）。1本目は
    // disabled のまま残し、次回ONは enabled だけで復帰できるようにする。
    if (!newState) {
      const videoTracks = stream.getVideoTracks();
      videoTracks.forEach((t, i) => {
        t.enabled = false;
        if (i > 0) {
          if (cameraTrackRef.current === t) cameraTrackRef.current = videoTracks[0] ?? null;
          t.stop();
          stream.removeTrack(t);
          for (const pc of pcsRef.current.values()) {
            const sender = pc.getSenders().find((s) => s.track === t);
            if (sender) { try { pc.removeTrack(sender); } catch {} }
          }
        }
      });
    }

    // 2026-12-13 1341 #19: 再取得中に反転された意図があればそちらで確定する。
    const desiredVideo = pendingVideoIntentRef.current ?? newState;
    setVideoEnabled(desiredVideo);
    videoEnabledRef.current = desiredVideo;
    if (track) track.enabled = desiredVideo;
    // 2026-11-24 0541 #13: カメラのON/OFFを相手へ送る。送らないと相手側は
    // 黒い映像のままアバターに戻らない。カメラ取得の失敗時は上の catch で
    // 早期 return するため、ここには成功時しか到達しない。
    if (callIdRef.current) getSocket().emit("call:video", { callId: callIdRef.current, video: desiredVideo });
    } finally {
      togglingVideoRef.current = false;
      pendingVideoIntentRef.current = null;
    }
  }, [videoEnabled, handleVideoTrackEnded, attachTrackMuteHandlers, sendOffer]);

  const toggleAudio = useCallback(async () => {
    // 2026-12-10 連続スイープ 1341 通話 #14: 連打ガード
    // (toggleVideo の togglingVideoRef と同型)。1回目の getUserMedia
    // 待機中に2回目が走ると両方とも再取得経路に入り、2本目のトラックが
    // localStream に残る。1回目が落ち着くまで2回目は無視する。
    if (togglingAudioRef.current) {
      if (pendingAudioIntentRef.current !== null) {
        // 2026-12-12 連続スイープ 2141 通話 #5: 再取得中の押下は無視せず
        // 意図として反転記録する (確定時に反映)。
        pendingAudioIntentRef.current = !pendingAudioIntentRef.current;
        // 2026-12-13 1341 #29d: 表示・ref も意図に同期する。従来は
        // audioEnabled が楽観的 true のままだったため、再取得中にデフン
        // 開始→解除しても CallModal が「ミュート解除不要」と判断し、
        // 解除後もミュートのままになった。
        setAudioEnabled(pendingAudioIntentRef.current);
        audioEnabledRef.current = pendingAudioIntentRef.current;
      } else {
        // 2026-12-13 1341 #19: マイクデバイス切替中の押下は表示・意図を
        // 即反転し、切替確定時に新マイクへ適用される
        // (switchAudioInput が audioEnabledRef を読む)。
        const next = !audioEnabledRef.current;
        audioEnabledRef.current = next;
        setAudioEnabled(next);
        if (callIdRef.current) getSocket().emit("call:audio", { callId: callIdRef.current, audio: next });
      }
      return;
    }
    const stream = localStreamRef.current ?? localStream;
    if (!stream) {
      // 2026-12-12 連続スイープ 2141 通話 #20: 接続前 (ストリーム未取得) の
      // ミュート／デフンは意図として保持し、startCall の確定時に適用する。
      // 従来は無言 return で、接続前に押しても ON で始まってしまった。
      const next = !audioEnabledRef.current;
      audioEnabledRef.current = next;
      setAudioEnabled(next);
      return;
    }
    togglingAudioRef.current = true;
    try {
      const track = stream.getAudioTracks()[0];
      // 2026-12-07 blitz I班 #17: ended 済みマイクの ON は再取得する。
      // OFF にするだけなら state だけ倒す（再取得しない）。
      if (track && track.readyState === "ended") {
        const nextOn = !audioEnabledRef.current;
        if (!nextOn) {
          setAudioEnabled(false);
          audioEnabledRef.current = false;
          if (callIdRef.current) getSocket().emit("call:audio", { callId: callIdRef.current, audio: false });
          return;
        }
        pendingAudioIntentRef.current = true;
        // 2026-12-12 連続スイープ 2141 通話 #5: 再取得中は表示を ON にし、
        // この間のミュート／デフン開始 (CallModal が audioEnabled を見て
        // toggleAudio を呼ぶ) を意図反転として受けられるようにする。
        setAudioEnabled(true);
        audioEnabledRef.current = true;
        try {
          // 2026-12-11 連続スイープ 2141 通話 #1: この再取得試行の世代を取る。
          // getUserMedia の待機中に endCall されると世代が進むため、戻った時点で
          // 取得したマイクを即止めて抜ける（toggleVideo と同じ方式）。
          const reGen = callGenRef.current;
          const newStream = await getUserMediaWithSavedMicFallback(() => navigator.mediaDevices.getUserMedia({ audio: callAudioConstraints() }));
          // 2026-12-11 連続スイープ 2141 通話 #1: 待機中に切られていたら、
          // 取得したマイクを即止めて抜ける。
          if (reGen !== callGenRef.current) {
            newStream.getTracks().forEach((t) => t.stop());
            return;
          }
          const newTrack = newStream.getAudioTracks()[0];
          if (!newTrack) {
            newStream.getTracks().forEach((t) => t.stop());
            // 楽観的に ON にした表示を戻す (旧マイクは ended のまま)。
            setAudioEnabled(false);
            audioEnabledRef.current = false;
            return;
          }
          const gen = callGenRef.current;
          newTrack.onended = () => handleAudioTrackEnded(newTrack, gen); attachTrackMuteHandlers(newTrack, gen);
          // 2026-12-12 連続スイープ 2141 通話 #5: 確定までは無効にしておく
          // (旧マイクは ended で元々無音。replaceTrack 待機中にミュート／
          // デフンされても漏れない)。
          newTrack.enabled = false;
          for (const pc of pcsRef.current.values()) {
            const sender = pc.getSenders().find((s) => s.track === track);
            try { await sender?.replaceTrack(newTrack); } catch {}
          }
          // 2026-12-11 連続スイープ 2141 通話 #1: replaceTrack の待機中に
          // 切られていたら、新マイクを止めて抜ける（toggleVideo の2回目照合と同型）。
          if (reGen !== callGenRef.current) {
            newTrack.stop();
            return;
          }
          stream.removeTrack(track);
          try { track.stop(); } catch {}
          stream.addTrack(newTrack);
          setLocalStream(new MediaStream(stream.getTracks()));
          // 2026-12-12 連続スイープ 2141 通話 #5: 無条件に開けない。
          // 再取得中のミュート／デフン押下 (pendingAudioIntentRef) を
          // 確定時点で反映する。
          const desiredAudio = pendingAudioIntentRef.current ?? true;
          newTrack.enabled = desiredAudio;
          setAudioEnabled(desiredAudio);
          audioEnabledRef.current = desiredAudio;
          if (callIdRef.current) getSocket().emit("call:audio", { callId: callIdRef.current, audio: desiredAudio });
        } catch (e) {
          // 楽観的に ON にした表示を戻す (旧マイクは ended のまま)。
          setAudioEnabled(false);
          audioEnabledRef.current = false;
          // 2026-12-15 DM通話調査: 拒否・使用中など理由ごとの案内を出す。
          window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: isMediaError(e) ? callMediaErrorMessage(e) : "マイクを取得できませんでした", kind: "discord" } }));
        }
        return;
      }
      if (track) {
        track.enabled = !track.enabled;
        setAudioEnabled(track.enabled);
        audioEnabledRef.current = track.enabled;
        // 2026-11-29 2141 #16: ミュート状態を相手へ送る (call:video と同じ方式)。
        // サーバー側の中継（B班）は call:video と同じく通話部屋の在籍者へだけ送る。
        if (callIdRef.current) getSocket().emit("call:audio", { callId: callIdRef.current, audio: track.enabled });
      }
    } finally {
      togglingAudioRef.current = false;
      pendingAudioIntentRef.current = null;
    }
  }, [localStream, handleAudioTrackEnded, attachTrackMuteHandlers]);

  // 2026-12-10 連続スイープ 0541 通話 #15: 通話中のデバイス切替。
  // 選択は保存し（次回の取得からも使う）、通話中なら今のトラックを
  // replaceTrack で差し替える。失敗しても通話は続く（false を返す）。
  // カメラOFF中・通話前は保存だけで true を返す。
  const switchAudioInput = useCallback(async (deviceId: string): Promise<boolean> => {
    // 2026-12-13 1341 #19: マイク再取得 (toggleAudio) と共通ガードで
    // 相互排他にする。並走するとライブトラックが2本残るため、実行中は
    // 切替を断る (選択自体は UI 側で保存済みで、次回取得から使われる)。
    if (togglingAudioRef.current) return false;
    setCallDeviceId("audioinput", deviceId);
    const stream = localStreamRef.current;
    if (!stream) return true;
    togglingAudioRef.current = true;
    const oldTrack = stream.getAudioTracks()[0];
    // 2026-12-11 連続スイープ 2141 通話 #1: この切替試行の世代を取る。
    // getUserMedia の待機中に endCall されると世代が進むため、戻った時点で
    // 取得したマイクを即止めて抜ける（toggleVideo と同じ方式）。
    const switchGen = callGenRef.current;
    try {
      const newStream = await getUserMediaWithSavedMicFallback(() => navigator.mediaDevices.getUserMedia({ audio: callAudioConstraints() }));
      // 2026-12-11 連続スイープ 2141 通話 #1: 待機中に切られていたら、
      // 取得したマイクを即止めて抜ける。
      if (switchGen !== callGenRef.current) {
        newStream.getTracks().forEach((t) => t.stop());
        return false;
      }
      const newTrack = newStream.getAudioTracks()[0];
      if (!newTrack) {
        newStream.getTracks().forEach((t) => t.stop());
        return false;
      }
      const gen = callGenRef.current;
      newTrack.onended = () => handleAudioTrackEnded(newTrack, gen); attachTrackMuteHandlers(newTrack, gen);
      newTrack.enabled = audioEnabledRef.current;
      if (oldTrack) {
        for (const pc of pcsRef.current.values()) {
          const sender = pc.getSenders().find((s) => s.track === oldTrack);
          try { await sender?.replaceTrack(newTrack); } catch {}
        }
        stream.removeTrack(oldTrack);
        try { oldTrack.stop(); } catch {}
      } else {
        // 音声トラックが無い状態（通常は起きない）では追加＋再ネゴシエーション。
        stream.addTrack(newTrack);
        setLocalStream(new MediaStream(stream.getTracks()));
        const callId = callIdRef.current;
        const userId = myUserIdRef.current;
        if (callId && userId) {
          for (const [socketId, pc] of pcsRef.current.entries()) {
            pc.addTrack(newTrack, stream);
            // 2026-12-14 連続スイープ 1341 #9: sendOffer 経由 (直列化)。
            await sendOffer(pc, socketId, callId);
          }
        }
        // 2026-12-11 連続スイープ 2141 通話 #1: 再ネゴシエーションの待機中に
        // 切られていたら、追加したマイクを外して止める（toggleVideo の2回目
        // 照合と同型）。true を返すと UI が生きているように見えるため false を返す。
        if (switchGen !== callGenRef.current) {
          stream.removeTrack(newTrack);
          newTrack.stop();
          setLocalStream(new MediaStream(stream.getTracks()));
          return false;
        }
        // 2026-12-12 連続スイープ 2141 通話 #5: 再ネゴ待機中のミュート等も
        // 確定直前に反映する (旧トラック無し経路)。
        newTrack.enabled = audioEnabledRef.current;
        return true;
      }
      // 2026-12-11 連続スイープ 2141 通話 #1: replaceTrack の待機中に
      // 切られていたら、新マイクを止めて抜ける。addTrack する前なので
      // ストリームから外す必要はない。
      if (switchGen !== callGenRef.current) {
        newTrack.stop();
        return false;
      }
      // 2026-12-12 連続スイープ 2141 通話 #5: 差し替え待機中のミュート／
      // デフン (toggleAudio 経由で audioEnabledRef に反映) を確定直前に
      // 新マイクへ反映する (取得時のコピーだけだと新マイクが開いたまま)。
      newTrack.enabled = audioEnabledRef.current;
      stream.addTrack(newTrack);
      setLocalStream(new MediaStream(stream.getTracks()));
      return true;
    } catch {
      return false;
    } finally {
      togglingAudioRef.current = false;
      pendingAudioIntentRef.current = null;
    }
  }, [handleAudioTrackEnded, sendOffer]);

  const switchVideoInput = useCallback(async (deviceId: string): Promise<boolean> => {
    // 2026-12-13 1341 #19: カメラ再取得 (toggleVideo) と共通ガードで
    // 相互排他にする (switchAudioInput と同型)。
    if (togglingVideoRef.current) return false;
    setCallDeviceId("videoinput", deviceId);
    const stream = localStreamRef.current;
    if (!stream) return true;
    // 2026-12-12 連続スイープ 0541 通話 #4: 画面共有中もここでは return
    // しない。共有中は sender を触らず、ローカルだけ新カメラに差し替えて
    // cameraTrackRef に覚える（共有終了時に stopScreenShare が復帰させる）。
    const oldTrack = stream.getVideoTracks()[0];
    if (!oldTrack) return true; // カメラOFF中は次回ON時から使う
    // 2026-12-13 1341 #29c: カメラOFF中 (disabled トラックが残っている
    // 状態) にデバイスを選んでもカメラを開かない。保存だけして旧
    // トラックを外し、次回ON時に保存デバイスで取得させる。sender は
    // ended トラックを掴んだままにし、次回ONの再取得経路が
    // replaceTrack で再利用する (切断カメラ復帰と同じ方式)。
    if (!videoEnabledRef.current) {
      stream.removeTrack(oldTrack);
      if (cameraTrackRef.current === oldTrack) cameraTrackRef.current = null;
      try { oldTrack.stop(); } catch {}
      setLocalStream(new MediaStream(stream.getTracks()));
      return true;
    }
    togglingVideoRef.current = true;
    // 2026-12-11 連続スイープ 2141 通話 #1: この切替試行の世代を取る。
    // getUserMedia の待機中に endCall されると世代が進むため、戻った時点で
    // 取得したカメラを即止めて抜ける（toggleVideo と同じ方式）。
    const switchGen = callGenRef.current;
    try {
      // 2026-12-11 連続スイープ 2141 通話 #3: 保存済みカメラ抜去時の
      // OverconstrainedError は既定カメラで取り直す（マイクと同型）。
      const camStream = await getUserMediaWithSavedVideoFallback(() => navigator.mediaDevices.getUserMedia({ video: callVideoConstraints(true) }));
      // 2026-12-11 連続スイープ 2141 通話 #1: 待機中に切られていたら、
      // 取得したカメラを即止めて抜ける。
      if (switchGen !== callGenRef.current) {
        camStream.getTracks().forEach((t) => t.stop());
        return false;
      }
      const newTrack = camStream.getVideoTracks()[0];
      if (!newTrack) {
        camStream.getTracks().forEach((t) => t.stop());
        return false;
      }
      const gen = callGenRef.current;
      newTrack.onended = () => handleVideoTrackEnded(newTrack, gen); attachTrackMuteHandlers(newTrack, gen);
      newTrack.enabled = videoEnabledRef.current;
      // 2026-12-12 連続スイープ 0541 通話 #4: 画面共有中は映像 sender が
      // 画面トラックで塞がっているため replaceTrack しない。ローカル
      // ストリームだけ差し替え、共有終了時の復帰用（cameraTrackRef）に
      // 新カメラを覚える（stopScreenShare が cameraTrackRef を sender へ
      // 戻す）。共有は取得の待機中に始まる／終わることがあるため、判定は
      // 取得後に行う。
      const sharingScreen = !!screenTrackRef.current && screenTrackRef.current.readyState === "live";
      if (sharingScreen) {
        cameraTrackRef.current = newTrack;
      } else {
        for (const pc of pcsRef.current.values()) {
          const sender = pc.getSenders().find((s) => s.track === oldTrack);
          try { await sender?.replaceTrack(newTrack); } catch {}
        }
        // 2026-12-11 連続スイープ 2141 通話 #1: replaceTrack の待機中に
        // 切られていたら、新カメラを止めて抜ける。
        if (switchGen !== callGenRef.current) {
          newTrack.stop();
          return false;
        }
      }
      // 2026-12-12 連続スイープ 2141 通話 #5: 差し替え待機中のカメラOFFを
      // 確定直前に反映する (取得時のコピーだけだと新カメラが開いたまま)。
      newTrack.enabled = videoEnabledRef.current;
      stream.removeTrack(oldTrack);
      if (!sharingScreen && cameraTrackRef.current === oldTrack) cameraTrackRef.current = newTrack;
      try { oldTrack.stop(); } catch {}
      stream.addTrack(newTrack);
      setLocalStream(new MediaStream(stream.getTracks()));
      return true;
    } catch {
      return false;
    } finally {
      togglingVideoRef.current = false;
    }
  }, [handleVideoTrackEnded]);

  // D5: 1:1通話の画面共有。ボイスチャンネル側の toggleScreenShare と同じ方式
  // （送信中の映像トラックを replaceTrack で差し替え、映像 sender が無い
  // 場合だけ addTrack＋再ネゴシエーション）。終了時はカメラに戻す。
  const stopScreenShareInner = useCallback(async () => {
    stopGameShareWatch();
    // 2026-12-13 連続スイープ 0541 #28: 停止中に再開始されたら古い
    // 停止処理が新しい共有を上書きしないよう世代で守る。
    const stopGen = ++screenShareGenRef.current;
    const stoppingTrack = screenTrackRef.current;
    stoppingTrack?.stop();
    if (screenTrackRef.current === stoppingTrack) screenTrackRef.current = null;
    // #12: 画面共有のシステム音声トラックも止め、各 PC から外す。
    // #30: sender 除去後は m-line 無効化の再ネゴシエーションが要る。
    const screenAudioTrack = screenAudioTrackRef.current;
    screenAudioTrackRef.current = null;
    const renegotiateTargets: string[] = [];
    if (screenAudioTrack) {
      for (const [socketId, pc] of pcsRef.current.entries()) {
        const sender = pc.getSenders().find((s) => s.track === screenAudioTrack);
        if (sender) { try { pc.removeTrack(sender); renegotiateTargets.push(socketId); } catch {} }
      }
      screenAudioTrack.stop();
    }
    setLocalScreenStream(null);
    const camTrack = cameraTrackRef.current;
    for (const pc of pcsRef.current.values()) {
      if (screenShareGenRef.current !== stopGen) return;
      const videoSenders = pc.getSenders().filter((snd) => snd.track?.kind === "video");
      const sender = videoSenders.find((snd) => snd.track === stoppingTrack) || videoSenders[0];
      // 2026-12-07 blitz I班 #22: replaceTrack の例外で後続が止まらないよう
      // try/catch で囲む。失敗しても setScreenSharing(false) と false 送信まで進める。
      try {
        await sender?.replaceTrack(camTrack && camTrack.readyState === "live" ? camTrack : null);
        if (sender) applyVideoSenderBitrate(sender, false);
      } catch {}
      for (const extra of videoSenders) {
        if (extra !== sender) { try { await extra.replaceTrack(null); } catch {} }
      }
    }
    if (screenShareGenRef.current !== stopGen) return;
    setScreenSharing(false);
    // 2026-11-24 0541 #13: 画面共有の終了を相手へ明示シグナルで送る
    // (共有トラックの onended 経由の停止もここを通る)。
    // 受信側はこのシグナルで再レンダーし、CallModal の表示条件
    // (shouldShowRemoteVideo) が終了した映像トラック (ended／replaceTrack(null))
    // を見てアバター表示に戻す。音声のみ参加時 (camTrack=null) は映像が
    // 残らない。カメラ状態自体は変わらないため call:video の再送はしない。
    if (callIdRef.current) getSocket().emit("call:screen-share", { callId: callIdRef.current, screenSharing: false });
    const renegCallId = callIdRef.current;
    if (renegCallId) {
      for (const socketId of renegotiateTargets) {
        if (screenShareGenRef.current !== stopGen) return;
        const pc = pcsRef.current.get(socketId);
        if (!pc) continue;
        // 2026-12-14 連続スイープ 1341 #9: stable でなくても
        // sendOffer が保留して answer 後に送る (従来は skip して
        // m-line 無効化が相手へ伝わらなかった)。
        try { await sendOffer(pc, socketId, renegCallId); } catch {}
      }
    }
  }, [stopGameShareWatch, sendOffer]);

  // 2026-12-13 連続スイープ 2141 #48: stopScreenShare 自体で実行中ガード
  // （togglingScreenShareRef）を取得して直列化する。ブラウザ側「共有を
  // 停止」の onended 経由はガード外だったため、停止中の再開始と
  // replaceTrack が競合し「共有中表示なのに相手にはカメラ」になり得た。
  // toggleScreenShare／shareGameScreen はガード保持中に呼ぶため
  // alreadyGuarded で素通りさせる（自己待ちデッドロック防止）。
  const stopScreenShare = useCallback(async (opts?: { alreadyGuarded?: boolean }) => {
    if (opts?.alreadyGuarded) {
      await stopScreenShareInner();
      return;
    }
    const expectedTrack = screenTrackRef.current;
    if (!expectedTrack) return;
    while (togglingScreenShareRef.current) {
      // 待機中に共有が差し替わった／通話が終わった場合は、古い停止要求で
      // 新しい共有を止めない。
      if (screenTrackRef.current !== expectedTrack) return;
      await new Promise((r) => window.setTimeout(r, 50));
    }
    if (screenTrackRef.current !== expectedTrack) return;
    togglingScreenShareRef.current = true;
    try {
      await stopScreenShareInner();
    } finally {
      togglingScreenShareRef.current = false;
    }
  }, [stopScreenShareInner]);
  useEffect(() => { stopScreenShareRef.current = stopScreenShare; }, [stopScreenShare]);

  // 画面共有トラックの送信開始（toggleScreenShare / shareGameScreen 共通）。
  // 取得元（getDisplayMedia かゲーム canvas か）によらず、送信の流れは同じ：
  // replaceTrack（映像 sender が無い PC だけ addTrack＋再ネゴシエーション）、
  // システム音声があれば別トラックで追加、全再ネゴ失敗時はロールバック。
  // 戻り値：共有が開始できたかどうか。
  const startScreenShareWithTrack = useCallback(async (
    screenTrack: MediaStreamTrack,
    screenAudioTrack: MediaStreamTrack | null,
  ): Promise<boolean> => {
    // 2026-12-14 連続スイープ 1341 #1 (DM側の双子): callIdRef は
    // getUserMedia の前に立つため、ローカルストリーム取得済みを
    // 必須にする。弾く場合は渡されたトラックをここで止める。
    if (!callIdRef.current || !localStreamRef.current) {
      screenTrack.stop();
      screenAudioTrack?.stop();
      if (callIdRef.current) {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "通話が始まってから画面共有してください", kind: "discord" } }));
      }
      return false;
    }
    // 2026-12-07 blitz #1: この共有試行の世代を取る。replaceTrack／再ネゴの
    // 待機中に endCall されると世代が進むため、確定前に取得したトラックを
    // 止めて共有開始を取りやめる（toggleVideo と同じ方式）。
    const shareGen = callGenRef.current;
    const startGen = ++screenShareGenRef.current;
    screenTrackRef.current = screenTrack;
    // 2026-11-26 1341 #14 (Team C): onended はトラック取得直後に設定する。
    // 従来は再ネゴシエーション完了後 (:661) だったため、共有開始直後の短い
    // 間にブラウザの「共有を停止」を押すとトラックだけ終わって共有中表示が
    // 残った。ロールバック時 (renegotiated === 0) の screenTrack.stop() で
    // onended が発火しても、stopScreenShare は ref が null 済みで無害
    // (screenSharing はまだ true になっていない)。
    screenTrack.onended = () => {
      if (screenTrackRef.current === screenTrack) void stopScreenShare();
    };
    setLocalScreenStream(new MediaStream([screenTrack]));
    cameraTrackRef.current = localStreamRef.current?.getVideoTracks()[0] || cameraTrackRef.current;
    // システム音声トラックが取れたら覚えておく（停止時に使う）。
    screenAudioTrackRef.current = screenAudioTrack;
    const renegotiateTargets: string[] = [];
    // 2026-12-08 0541 #4: replaceTrack／addTrack は1台ずつ try/catch する。
    // 失敗 (相手の切断と重なった等) を握りつぶすと、共有トラックだけ生き残って
    // ブラウザの「画面を共有中」表示が残る。失敗したら共有自体を取りやめる。
    const addedVideoSenders: { pc: RTCPeerConnection; sender: RTCRtpSender }[] = [];
    let shareFailed = false;
    for (const [socketId, pc] of pcsRef.current.entries()) {
      try {
        const videoSenders = pc.getSenders().filter((snd) => snd.track?.kind === "video" || snd.track === null);
        const sender = videoSenders.find((snd) => snd.track?.kind === "video") || videoSenders[0];
        if (sender) {
          await withCallTimeout(sender.replaceTrack(screenTrack), 10000);
          applyVideoSenderBitrate(sender, true);
          for (const extra of videoSenders) {
            if (extra !== sender && extra.track) { try { await extra.replaceTrack(null); } catch {} }
          }
        }
        else {
          const added = pc.addTrack(screenTrack, localStreamRef.current ?? new MediaStream([screenTrack]));
          applyVideoSenderBitrate(added, true);
          addedVideoSenders.push({ pc, sender: added });
          renegotiateTargets.push(socketId);
        }
        // #12: システム音声はマイクとは別の音声トラックとして送る
        // （マイクの sender を replaceTrack すると自分の声が消えるため）。
        // addTrack は新しい m-line になるので再ネゴシエーションが必要。
        if (screenAudioTrack && screenAudioTrack.readyState === "live") {
          pc.addTrack(screenAudioTrack, new MediaStream([screenAudioTrack]));
          if (!renegotiateTargets.includes(socketId)) renegotiateTargets.push(socketId);
        }
      } catch {
        shareFailed = true;
        break;
      }
    }
    if (shareFailed) {
      // 追加しただけの sender は外し、差し替え済みの sender はカメラへ戻す。
      // 戻せなくても共有トラックは下で止めるため黒画面は残らない。
      for (const { pc, sender } of addedVideoSenders) { try { pc.removeTrack(sender); } catch {} }
      const cameraTrack = cameraTrackRef.current;
      for (const pc of pcsRef.current.values()) {
        const sender = pc.getSenders().find((s) => s.track === screenTrack);
        if (sender) { try { await sender.replaceTrack(cameraTrack ?? null); } catch {} }
        if (screenAudioTrack) {
          const audioSender = pc.getSenders().find((s) => s.track === screenAudioTrack);
          if (audioSender) { try { pc.removeTrack(audioSender); } catch {} }
        }
      }
      screenTrack.stop();
      screenTrackRef.current = null;
      screenAudioTrack?.stop();
      screenAudioTrackRef.current = null;
      setLocalScreenStream(null);
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "画面共有を開始できませんでした" } }));
      return false;
    }
    let renegotiated = 0;
    for (const socketId of renegotiateTargets) {
      const pc = pcsRef.current.get(socketId);
      if (!pc) continue;
      try {
        // 2026-12-14 連続スイープ 1341 #9: sendOffer 経由。
        // deferred も成功扱い (保留分は answer 後に送られる)。
        const renegCallId = callIdRef.current;
        if (!renegCallId) throw new Error("no-call");
        const result = await sendOffer(pc, socketId, renegCallId);
        if (result === "stale") throw new Error("stale-pc");
        renegotiated += 1;
      } catch {
        // 2026-12-13 1341 #17: 追加した sender か、カメラから差し替えた
        // sender かを区別する。従来は一律 removeTrack していたため、
        // 差し替え sender の場合はカメラ sender ごと消え、カメラを
        // OFF→ON しても二度と送られなかった。差し替えはカメラへ戻す。
        const addedEntry = addedVideoSenders.find((e) => e.pc === pc);
        if (addedEntry) {
          try { pc.removeTrack(addedEntry.sender); } catch {}
        } else {
          const replaced = pc.getSenders().find((s) => s.track === screenTrack);
          if (replaced) { try { await replaced.replaceTrack(cameraTrackRef.current ?? null); } catch {} }
        }
        // #12: 追加したシステム音声の sender も外す。
        if (screenAudioTrack) {
          const addedAudio = pc.getSenders().find((s) => s.track === screenAudioTrack);
          if (addedAudio) { try { pc.removeTrack(addedAudio); } catch {} }
        }
        // 2026-11-24 1341 #13: 再 offer の失敗でピアごと切断しない。
        // 画面共有の開始に失敗しただけなのに通話そのものが切れていた。
        // カメラ追加失敗時の扱いと同じく、追加した sender のロールバック
        // だけにし、共有中止は下の renegotiated === 0 の分岐に任せる。
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "画面共有を開始できませんでした" } }));
      }
    }
    if (renegotiateTargets.length > 0 && renegotiated === 0) {
      // 2026-12-13 1341 #17: 再ネゴ対象でなかった PC (差し替えのみ) の
      // sender もカメラへ戻す。戻さないと停止した共有トラックを掴んだ
      // ままになり、カメラが二度と送られない (shareFailed 経路と同型)。
      for (const pc of pcsRef.current.values()) {
        const sender = pc.getSenders().find((s) => s.track === screenTrack);
        if (sender && !addedVideoSenders.some((e) => e.sender === sender)) {
          try { await sender.replaceTrack(cameraTrackRef.current ?? null); } catch {}
        }
        if (screenAudioTrack) {
          const audioSender = pc.getSenders().find((s) => s.track === screenAudioTrack);
          if (audioSender) { try { pc.removeTrack(audioSender); } catch {} }
        }
      }
      screenTrack.stop();
      screenTrackRef.current = null;
      screenAudioTrack?.stop();
      screenAudioTrackRef.current = null;
      setLocalScreenStream(null);
      return false;
    }
    // 2026-12-07 blitz #1: 確定前に切られていたら共有トラックを止めて
    // 取りやめる。cleanup() は screenTrackRef を止めて null にするが、
    // この関数は冒頭で ref に入れたトラックを掴んだまま進むため、ここで
    // 止めないと screenTrackRef に生きたトラックが残り、次回通話の
    // createPeerConnection が共有していない画面を無条件で載せてしまう。
    // 2026-12-12 連続スイープ 2141 通話 #19: 開始処理中 (replaceTrack／
    // 再ネゴ待機中) にブラウザ側で共有停止されると onended →
    // stopScreenShare が走るが、この関数はそのまま進んで「共有中」表示と
    // 開始シグナルだけが残っていた。確定前に ref 一致と live を確認し、
    // 止まっていたら sender をカメラへ戻して取りやめる。
    const stoppedDuringStart = screenTrackRef.current !== screenTrack || screenTrack.readyState !== "live" || screenShareGenRef.current !== startGen;
    if (shareGen !== callGenRef.current || !callIdRef.current || stoppedDuringStart) {
      for (const pc of pcsRef.current.values()) {
        const sender = pc.getSenders().find((s) => s.track === screenTrack);
        if (sender) { try { await sender.replaceTrack(cameraTrackRef.current ?? null); } catch {} }
        if (screenAudioTrack) {
          const audioSender = pc.getSenders().find((s) => s.track === screenAudioTrack);
          if (audioSender) { try { pc.removeTrack(audioSender); } catch {} }
        }
      }
      screenTrack.stop();
      if (screenTrackRef.current === screenTrack) screenTrackRef.current = null;
      screenAudioTrack?.stop();
      if (screenAudioTrack && screenAudioTrackRef.current === screenAudioTrack) screenAudioTrackRef.current = null;
      if (!screenTrackRef.current) setLocalScreenStream(null);
      if (!screenTrackRef.current) setScreenSharing(false);
      return false;
    }
    // 2026-11-26 1341 #14: onended は関数冒頭 (トラック取得直後) で設定済み。
    setScreenSharing(true);
    // 2026-11-22 05:41 #16: 画面共有の開始を相手へ明示シグナルで送る
    // (相手は ontrack のトラック ID 推測ではなくこちらで表示を決める)。
    if (callIdRef.current) getSocket().emit("call:screen-share", { callId: callIdRef.current, screenSharing: true });
    return true;
  }, [stopScreenShare, sendOffer]);

  const toggleScreenShare = useCallback(async () => {
    // 2026-12-07 blitz I班 #23: 連打ガード（togglingVideoRef と同型）。
    // ピッカーが2回開き、1枚目の共有トラックが漏れるのを防ぐ。
    if (togglingScreenShareRef.current) return;
    togglingScreenShareRef.current = true;
    try {
    if (!callIdRef.current) return;
    if (screenTrackRef.current) {
      await stopScreenShare({ alreadyGuarded: true });
      return;
    }
    // 2026-12-14 連続スイープ 1341 #1 (DM側の双子): 開始取得中は
    // ピッカー自体を開かない。
    if (!localStreamRef.current) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "通話が始まってから画面共有してください", kind: "discord" } }));
      return;
    }
    // 2026-12-13 連続スイープ 2141 #37: ピッカー表示前に callId／世代を
    // 控える。表示中に通話が終わって別通話が始まると、callId の有無だけ
    // では新通話で勝手に共有が始まってしまう。
    const pickerCallId = callIdRef.current;
    const pickerCallGen = callGenRef.current;
    try {
      // #12: システム音声も要求する。取れない環境では映像のみになる
      // （captureScreen がフォールバックする）。
      const { videoTrack: screenTrack, audioTrack: screenAudioTrack } = await captureScreen();
      // 2026-12-07 blitz #1: ピッカー表示中に切られていたら、取得した
      // トラックを即止めて抜ける。startScreenShareWithTrack は通話中で
      // なければ false を返すだけなので、ここで止めないと画面共有中表示が残る。
      // 2026-12-13 連続スイープ 2141 #37: 別通話に変わっていた場合も破棄する。
      if (!callIdRef.current || callIdRef.current !== pickerCallId || callGenRef.current !== pickerCallGen) {
        screenTrack.stop();
        screenAudioTrack?.stop();
        return;
      }
      await startScreenShareWithTrack(screenTrack, screenAudioTrack);
    } catch (e) {
      // 2026-12-15 DM通話調査: ピッカーのキャンセル (NotAllowedError /
      // AbortError) だけ無言にし、それ以外 (共有元が使用中・非対応等) は
      // 知らせる。従来は全失敗が無言で、ボタンが壊れて見えた。
      const name = (e as { name?: string } | null)?.name;
      if (name !== "NotAllowedError" && name !== "AbortError") {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "画面共有を開始できませんでした。ブラウザや共有対象を確認して、もう一度お試しください", kind: "discord" } }));
      }
    }
    } finally {
      togglingScreenShareRef.current = false;
    }
  }, [stopScreenShare, startScreenShareWithTrack]);

  // 2026-11-25 班C（チケット cmwvfwz7l）：ゲーム画面共有（DM通話側）。
  // 同じタブで動いているゲームの canvas を captureStream(30) で直接取り、
  // OS の画面選択ダイアログなしで共有する。送信の流れは toggleScreenShare
  // と同じ（startScreenShareWithTrack＋call:screen-share、サーバー側の
  // 変更なし）。ゲーム音声は付かない（映像のみ）。
  // ゲーム canvas が無い場合は既存の toggleScreenShare（ピッカー）に
  // フォールバックする。canvas が消えたら 1秒以内の監視で共有を止める。
  const shareGameScreen = useCallback(async () => {
    // 2026-12-07 blitz I班 #23: toggleScreenShare と同じガード。
    if (togglingScreenShareRef.current) return;
    togglingScreenShareRef.current = true;
    try {
    if (!callIdRef.current) return;
    if (screenTrackRef.current) {
      await stopScreenShare({ alreadyGuarded: true });
      return;
    }
    // 2026-12-14 連続スイープ 1341 #1 (DM側の双子): 開始取得中は
    // 開始しない (フォールバック先でも弾かれる)。
    if (!localStreamRef.current) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "通話が始まってから画面共有してください", kind: "discord" } }));
      return;
    }
    const game = captureGameCanvas(30);
    if (!game) {
      // ガードを外してから toggleScreenShare へ回す（外さないと
      // toggleScreenShare 側のガードに弾かれる）。
      togglingScreenShareRef.current = false;
      await toggleScreenShare();
      return;
    }
    const started = await startScreenShareWithTrack(game.videoTrack, null);
    if (started) {
      startGameShareWatch(game.canvas);
    } else {
      game.stream.getTracks().forEach((t) => t.stop());
    }
    } finally {
      togglingScreenShareRef.current = false;
    }
  }, [stopScreenShare, startScreenShareWithTrack, toggleScreenShare, startGameShareWatch]);

  useEffect(() => () => cleanup(), []); // eslint-disable-line

  return { connectionQuality, localStream, remotePeers, connected, videoEnabled, audioEnabled, screenSharing, localScreenStream, remoteScreenSharing, remoteVideoEnabled, remoteAudioEnabled, startCall, endCall, toggleVideo, toggleAudio, toggleScreenShare, shareGameScreen, switchAudioInput, switchVideoInput };
}
