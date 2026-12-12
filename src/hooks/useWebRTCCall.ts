"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { getSocket } from "@/lib/socket";
import { getIceServers } from "@/lib/iceServers";
import { captureScreen, captureGameCanvas } from "@/lib/screenCapture";
import { acquireCallWakeLock, releaseCallWakeLock } from "@/lib/callWakeLock";
import { callAudioConstraints, callVideoConstraints, getUserMediaWithSavedMicFallback, getUserMediaWithSavedVideoFallback, setCallDeviceId } from "@/lib/callDevices";

// DM用 1対1 WebRTC通話フック
// callId をルームキーとしてP2P接続を確立する(2人専用のシンプルなmesh)

export interface RemotePeer {
  socketId: string;
  userId: string;
  stream?: MediaStream;
}

export function useWebRTCCall() {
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
  // 2026-12-11 連続スイープ 0541 通話 #1: デバイス切替の連打ガード
  // （togglingVideoRef と同型）。switchAudioInput／switchVideoInput 共用。
  const switchingDeviceRef = useRef(false);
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
  // ならないため、1秒ごとに canvas の存否を見る。消えたらトラックを止め、
  // onended 経由で stopScreenShare() が走る。
  const gameShareCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const gameShareWatchRef = useRef<number | null>(null);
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
        screenTrackRef.current?.stop();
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
  // #3 フォローアップ (2026-11-21 2141): call:peer-joined の socketId → userId 対応表。
  // remotePeers の userId は常に "" のため、置き換え検出はここで行う。
  const peerUserIdRef = useRef<Map<string, string>>(new Map());
  const callIdRef = useRef<string | null>(null);
  const myUserIdRef = useRef<string | null>(null);
  // 2026-11-22 1341 #2: getUserMedia 待機中の通話開始を取り消すための世代番号。
  // endCall/cleanup で世代を進め、待機から戻った startCall はストリームを即止めて
  // call:join を送らない（許可ダイアログ表示中に切るとゴースト参加になる）。
  const callGenRef = useRef(0);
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
    pcsRef.current.get(socketId)?.close();
    pcsRef.current.delete(socketId);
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
    // 2026-12-07 blitz I班 #15: 通話終了時に WakeLock を解放する
    // （未取得なら何もしない。参照カウントで多重解放を防ぐ）。
    releaseCallWakeLock();
    // 2026-11-22 1341 #2: getUserMedia 待機中の開始試行を取り消す。
    callGenRef.current++;
    // 2026-12-07 blitz #1: 通話先を忘れる。残っていると、取得中の
    // startScreenShareWithTrack が「通話中」と誤認して共有トラックを
    // screenTrackRef に残す（次回通話の createPeerConnection が載せる）。
    callIdRef.current = null;
    myUserIdRef.current = null;
    listenersCleanupRef.current?.();
    listenersCleanupRef.current = null;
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
  }, [stopGameShareWatch]);

  // A2 (2026-11-19): ICE 失敗時の再接続。restartIce() があれば呼び、
  // さらに iceRestart 付き offer を送り直す (restartIce() だけでは
  // 再ネゴシエーションが起きないため)。未対応ブラウザ・例外時は
  // その場で切断扱いにしてトーストを出す (フォールバック)。
  // 2 回試してダメなら諦める (無限リトライしない)。
  const restartIceForPeer = useCallback(async (pc: RTCPeerConnection, targetSocketId: string, callId: string) => {
    const attempts = iceRestartAttemptsRef.current.get(targetSocketId) || 0;
    if (attempts >= 2) {
      dropPeer(targetSocketId);
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "接続が切れました。通話を切り直してください" } }));
      return;
    }
    iceRestartAttemptsRef.current.set(targetSocketId, attempts + 1);
    try {
      const restartIce = (pc as unknown as { restartIce?: unknown }).restartIce;
      if (typeof restartIce === "function") (restartIce as () => void).call(pc);
      const offer = await pc.createOffer({ iceRestart: true });
      await pc.setLocalDescription(offer);
      getSocket().emit("call:signal", {
        callId, targetSocketId, userId: myUserIdRef.current,
        signal: { type: "offer", sdp: offer },
      });
    } catch {
      dropPeer(targetSocketId);
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "接続が切れました。通話を切り直してください" } }));
    }
  }, [dropPeer]);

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

  const createPeerConnection = useCallback((targetSocketId: string, callId: string, stream: MediaStream) => {
    const pc = new RTCPeerConnection({ iceServers: getIceServers() });
    stream.getTracks().forEach((track) => pc.addTrack(track, stream));
    // 2026-11-23 2141 #1: 画面共有中は画面トラックも新規ピア向けの PC に
    // 載せる。画面トラックは localStream には入っておらず
    // screenTrackRef にしか無いため、ここで足さないと共有開始後の途中参加・
    // 再参加で共有画面が届かない (ボイスチャンネル側 useVoiceChannel の
    // createPC と同じ方式)。終了済みのトラックは載せない。
    const screenTrack = screenTrackRef.current;
    if (screenTrack && screenTrack.readyState === "live" && !stream.getTracks().includes(screenTrack)) {
      pc.addTrack(screenTrack, new MediaStream([screenTrack]));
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
      const stream = e.streams[0];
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
        iceRestartAttemptsRef.current.delete(targetSocketId);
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
      stream = await getUserMediaWithSavedMicFallback(() => navigator.mediaDevices.getUserMedia({ video: callVideoConstraints(video), audio: callAudioConstraints() }));
    } catch (e) {
      if (!video) throw e;
      try {
        stream = await getUserMediaWithSavedMicFallback(() => navigator.mediaDevices.getUserMedia({ video: false, audio: callAudioConstraints() }));
      } catch {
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
    stream.getAudioTracks().forEach((t) => { t.onended = () => handleAudioTrackEnded(t, callGen); });
    stream.getVideoTracks().forEach((t) => { t.onended = () => handleVideoTrackEnded(t, callGen); });
    // 2026-12-07 blitz I班 #15: 通話中は画面スリープを防ぐ。
    acquireCallWakeLock();
    setVideoEnabled(actualVideo);
    videoEnabledRef.current = actualVideo;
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
      try {
        const pc = createPeerConnection(socketId, callId, stream);
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        s.emit("call:signal", { callId, targetSocketId: socketId, userId: myUserId, signal: { type: "offer", sdp: offer } });
      } catch {
        dropPeer(socketId);
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "通話の接続に失敗しました" } }));
      }
    };

    const onSignal = async ({ fromSocketId, signal }: { fromSocketId: string; signal: any }) => {
      // #15: setRemoteDescription / createAnswer 等の失敗を握りつぶさない。
      try {
        let pc = pcsRef.current.get(fromSocketId);
        if (!pc) pc = createPeerConnection(fromSocketId, callId, stream);
        if (signal.type === "offer") {
          // 再接続後の再 offer 時に、古い PC に未完了のローカル offer が残って
          // いると setRemoteDescription が InvalidStateError になる。
          // そのままでは復帰できないため作り直す (glare 時は相手の offer を優先)。
          if (pc.signalingState !== "stable") {
            // 2026-11-26 0541 #2 [Med]: close() の connectionstatechange:
            // "closed" は非同期で発火し、古い PC に残ったハンドラが dropPeer を
            // 呼んで作り直したばかりの新 PC を閉じてしまう。close の前に
            // ハンドラを外し、遅延 closed が届いても何も起きないようにする。
            pc.onconnectionstatechange = null;
            pc.close();
            pcsRef.current.delete(fromSocketId);
            pc = createPeerConnection(fromSocketId, callId, stream);
            // 2026-12-08 0541 #8: 作り直した PC は ICE 再試行回数をリセットする
            // (ボイス側 blitz #24(b) と同じ)。
            iceRestartAttemptsRef.current.delete(fromSocketId);
          }
          await pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
          const pending = pendingCandidatesRef.current.get(fromSocketId) || [];
          for (const candidate of pending) {
            try { await pc.addIceCandidate(new RTCIceCandidate(candidate)); } catch {}
          }
          pendingCandidatesRef.current.delete(fromSocketId);
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          s.emit("call:signal", { callId, targetSocketId: fromSocketId, userId: myUserId, signal: { type: "answer", sdp: answer } });
        } else if (signal.type === "answer") {
          // 2026-11-26 1341 #12 (Team C): glare で両側が PC を作り直した直後
          // の古い answer は無視する。signalingState が stable の PC に
          // answer を setRemoteDescription すると InvalidStateError になり、
          // 下の catch が dropPeer＋トーストでピアごと切断してしまう。
          // offer 分岐の !== "stable" ガード (:411) と同じ考え方。
          // 安定済み＝既に有効なリモート記述があるため、この answer は陳腐。
          if (pc.signalingState === "stable") return;
          await pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
          const pending = pendingCandidatesRef.current.get(fromSocketId) || [];
          for (const candidate of pending) {
            try { await pc.addIceCandidate(new RTCIceCandidate(candidate)); } catch {}
          }
          pendingCandidatesRef.current.delete(fromSocketId);
        } else if (signal.type === "candidate") {
          // ICE candidates can arrive before the remote SDP. Queue them until the
          // remote description is installed; otherwise some networks fail with an
          // intermittent "remote description is null" error.
          if (!pc.remoteDescription) {
            const pending = pendingCandidatesRef.current.get(fromSocketId) || [];
            pending.push(signal.candidate);
            pendingCandidatesRef.current.set(fromSocketId, pending);
          } else {
            try { await pc.addIceCandidate(new RTCIceCandidate(signal.candidate)); } catch {}
          }
        }
      } catch {
        dropPeer(fromSocketId);
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "通話の接続に失敗しました" } }));
      }
    };

    const onPeerLeft = ({ socketId }: { socketId: string }) => {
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
  }, [createPeerConnection, dropPeer, handleAudioTrackEnded, handleVideoTrackEnded]);

  const endCall = useCallback(() => {
    if (callIdRef.current) getSocket().emit("call:leave", { callId: callIdRef.current });
    cleanup();
  }, [cleanup]);

  const toggleVideo = useCallback(async () => {
    // 2026-11-29 2141 #3: カメラON連打ガード。1回目の getUserMedia 待機中に
    // 2回目が走ると両方とも track===undefined を見て getUserMedia＋addTrack し、
    // 映像トラックが2本になる。1回目が落ち着くまで2回目は無視する。
    if (togglingVideoRef.current) return;
    const stream = localStreamRef.current;
    if (!stream) return;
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
        // 2026-12-07 blitz I班 #17: 新しく取得したカメラにも onended を付ける。
        if (track) track.onended = () => handleVideoTrackEnded(track as MediaStreamTrack, toggleGen);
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
          for (const [socketId, pc] of pcsRef.current.entries()) {
            pc.addTrack(track, stream);
            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            getSocket().emit("call:signal", { callId, targetSocketId: socketId, userId, signal: { type: "offer", sdp: offer } });
          }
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
      } catch {
        // 2026-12-11 連続スイープ 2141 通話 #3: カメラ取得そのものの失敗
        // （保存カメラの抜去・拒否等）はここまで無言だった。track が無ければ
        // getUserMedia が失敗したということなのでトーストで知らせる。
        // 再ネゴシエーションの失敗時（track あり）は従来どおり無言で戻す。
        if (!track) {
          window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "カメラを取得できませんでした", kind: "discord" } }));
        }
        // #16: 再ネゴシエーション (createOffer 等) の失敗時は、追加済みの
        // トラックを戻さないとカメラが付いたまま UI だけ OFF 表示になる。
        // 取得済みのトラックを各 PC・ローカルストリームから外して止める。
        // (getUserMedia 自体の失敗時は track が無く何もしない)
        if (track) {
          stream.removeTrack(track);
          for (const pc of pcsRef.current.values()) {
            const sender = pc.getSenders().find((s) => s.track === track);
            if (sender) { try { pc.removeTrack(sender); } catch {} }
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

    setVideoEnabled(newState);
    videoEnabledRef.current = newState;
    if (track) track.enabled = newState;
    // 2026-11-24 0541 #13: カメラのON/OFFを相手へ送る。送らないと相手側は
    // 黒い映像のままアバターに戻らない。カメラ取得の失敗時は上の catch で
    // 早期 return するため、ここには成功時しか到達しない。
    if (callIdRef.current) getSocket().emit("call:video", { callId: callIdRef.current, video: newState });
    } finally {
      togglingVideoRef.current = false;
    }
  }, [videoEnabled, handleVideoTrackEnded]);

  const toggleAudio = useCallback(async () => {
    // 2026-12-10 連続スイープ 1341 通話 #14: 連打ガード
    // (toggleVideo の togglingVideoRef と同型)。1回目の getUserMedia
    // 待機中に2回目が走ると両方とも再取得経路に入り、2本目のトラックが
    // localStream に残る。1回目が落ち着くまで2回目は無視する。
    if (togglingAudioRef.current) {
      // 2026-12-12 連続スイープ 2141 通話 #5: 再取得中の押下は無視せず
      // 意図として反転記録する (確定時に反映)。
      if (pendingAudioIntentRef.current !== null) pendingAudioIntentRef.current = !pendingAudioIntentRef.current;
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
          newTrack.onended = () => handleAudioTrackEnded(newTrack, gen);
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
        } catch {
          // 楽観的に ON にした表示を戻す (旧マイクは ended のまま)。
          setAudioEnabled(false);
          audioEnabledRef.current = false;
          window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "マイクを取得できませんでした", kind: "discord" } }));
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
  }, [localStream, handleAudioTrackEnded]);

  // 2026-12-10 連続スイープ 0541 通話 #15: 通話中のデバイス切替。
  // 選択は保存し（次回の取得からも使う）、通話中なら今のトラックを
  // replaceTrack で差し替える。失敗しても通話は続く（false を返す）。
  // カメラOFF中・通話前は保存だけで true を返す。
  const switchAudioInput = useCallback(async (deviceId: string): Promise<boolean> => {
    // 2026-12-11 連続スイープ 0541 通話 #1: 切替の連打ガード
    // （useVoiceChannel と同型）。1回目の getUserMedia 待機中に2回目が
    // 走ると両方とも addTrack し、送信されないマイクが残る。
    if (switchingDeviceRef.current) return false;
    setCallDeviceId("audioinput", deviceId);
    const stream = localStreamRef.current;
    if (!stream) return true;
    switchingDeviceRef.current = true;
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
      newTrack.onended = () => handleAudioTrackEnded(newTrack, gen);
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
            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            getSocket().emit("call:signal", { callId, targetSocketId: socketId, userId, signal: { type: "offer", sdp: offer } });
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
      switchingDeviceRef.current = false;
    }
  }, [handleAudioTrackEnded]);

  const switchVideoInput = useCallback(async (deviceId: string): Promise<boolean> => {
    // 2026-12-11 連続スイープ 0541 通話 #1: 切替の連打ガード
    // （switchAudioInput と共用の switchingDeviceRef）。
    if (switchingDeviceRef.current) return false;
    setCallDeviceId("videoinput", deviceId);
    const stream = localStreamRef.current;
    if (!stream) return true;
    // 2026-12-12 連続スイープ 0541 通話 #4: 画面共有中もここでは return
    // しない。共有中は sender を触らず、ローカルだけ新カメラに差し替えて
    // cameraTrackRef に覚える（共有終了時に stopScreenShare が復帰させる）。
    const oldTrack = stream.getVideoTracks()[0];
    if (!oldTrack) return true; // カメラOFF中は次回ON時から使う
    switchingDeviceRef.current = true;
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
      newTrack.onended = () => handleVideoTrackEnded(newTrack, gen);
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
      switchingDeviceRef.current = false;
    }
  }, [handleVideoTrackEnded]);

  // D5: 1:1通話の画面共有。ボイスチャンネル側の toggleScreenShare と同じ方式
  // （送信中の映像トラックを replaceTrack で差し替え、映像 sender が無い
  // 場合だけ addTrack＋再ネゴシエーション）。終了時はカメラに戻す。
  const stopScreenShare = useCallback(async () => {
    stopGameShareWatch();
    screenTrackRef.current?.stop();
    screenTrackRef.current = null;
    // #12: 画面共有のシステム音声トラックも止め、各 PC から外す。
    const screenAudioTrack = screenAudioTrackRef.current;
    screenAudioTrackRef.current = null;
    if (screenAudioTrack) {
      for (const pc of pcsRef.current.values()) {
        const sender = pc.getSenders().find((s) => s.track === screenAudioTrack);
        if (sender) { try { pc.removeTrack(sender); } catch {} }
      }
      screenAudioTrack.stop();
    }
    setLocalScreenStream(null);
    const camTrack = cameraTrackRef.current;
    for (const pc of pcsRef.current.values()) {
      const sender = pc.getSenders().find((s) => s.track?.kind === "video");
      // 2026-12-07 blitz I班 #22: replaceTrack の例外で後続が止まらないよう
      // try/catch で囲む。失敗しても setScreenSharing(false) と false 送信まで進める。
      try { await sender?.replaceTrack(camTrack || null); } catch {}
    }
    setScreenSharing(false);
    // 2026-11-24 0541 #13: 画面共有の終了を相手へ明示シグナルで送る
    // (共有トラックの onended 経由の停止もここを通る)。
    // 受信側はこのシグナルで再レンダーし、CallModal の表示条件
    // (shouldShowRemoteVideo) が終了した映像トラック (ended／replaceTrack(null))
    // を見てアバター表示に戻す。音声のみ参加時 (camTrack=null) は映像が
    // 残らない。カメラ状態自体は変わらないため call:video の再送はしない。
    if (callIdRef.current) getSocket().emit("call:screen-share", { callId: callIdRef.current, screenSharing: false });
  }, [stopGameShareWatch]);

  // 画面共有トラックの送信開始（toggleScreenShare / shareGameScreen 共通）。
  // 取得元（getDisplayMedia かゲーム canvas か）によらず、送信の流れは同じ：
  // replaceTrack（映像 sender が無い PC だけ addTrack＋再ネゴシエーション）、
  // システム音声があれば別トラックで追加、全再ネゴ失敗時はロールバック。
  // 戻り値：共有が開始できたかどうか。
  const startScreenShareWithTrack = useCallback(async (
    screenTrack: MediaStreamTrack,
    screenAudioTrack: MediaStreamTrack | null,
  ): Promise<boolean> => {
    if (!callIdRef.current) return false;
    // 2026-12-07 blitz #1: この共有試行の世代を取る。replaceTrack／再ネゴの
    // 待機中に endCall されると世代が進むため、確定前に取得したトラックを
    // 止めて共有開始を取りやめる（toggleVideo と同じ方式）。
    const shareGen = callGenRef.current;
    screenTrackRef.current = screenTrack;
    // 2026-11-26 1341 #14 (Team C): onended はトラック取得直後に設定する。
    // 従来は再ネゴシエーション完了後 (:661) だったため、共有開始直後の短い
    // 間にブラウザの「共有を停止」を押すとトラックだけ終わって共有中表示が
    // 残った。ロールバック時 (renegotiated === 0) の screenTrack.stop() で
    // onended が発火しても、stopScreenShare は ref が null 済みで無害
    // (screenSharing はまだ true になっていない)。
    screenTrack.onended = () => { stopScreenShare(); };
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
        const sender = pc.getSenders().find((s) => s.track?.kind === "video");
        if (sender) await sender.replaceTrack(screenTrack);
        else {
          const added = pc.addTrack(screenTrack, localStreamRef.current ?? new MediaStream([screenTrack]));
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
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        getSocket().emit("call:signal", { callId: callIdRef.current, targetSocketId: socketId, userId: myUserIdRef.current, signal: { type: "offer", sdp: offer } });
        renegotiated += 1;
      } catch {
        const added = pc.getSenders().find((s) => s.track === screenTrack);
        if (added) { try { pc.removeTrack(added); } catch {} }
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
    const stoppedDuringStart = screenTrackRef.current !== screenTrack || screenTrack.readyState !== "live";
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
      setScreenSharing(false);
      return false;
    }
    // 2026-11-26 1341 #14: onended は関数冒頭 (トラック取得直後) で設定済み。
    setScreenSharing(true);
    // 2026-11-22 05:41 #16: 画面共有の開始を相手へ明示シグナルで送る
    // (相手は ontrack のトラック ID 推測ではなくこちらで表示を決める)。
    if (callIdRef.current) getSocket().emit("call:screen-share", { callId: callIdRef.current, screenSharing: true });
    return true;
  }, [stopScreenShare]);

  const toggleScreenShare = useCallback(async () => {
    // 2026-12-07 blitz I班 #23: 連打ガード（togglingVideoRef と同型）。
    // ピッカーが2回開き、1枚目の共有トラックが漏れるのを防ぐ。
    if (togglingScreenShareRef.current) return;
    togglingScreenShareRef.current = true;
    try {
    if (!callIdRef.current) return;
    if (screenTrackRef.current) {
      await stopScreenShare();
      return;
    }
    try {
      // #12: システム音声も要求する。取れない環境では映像のみになる
      // （captureScreen がフォールバックする）。
      const { videoTrack: screenTrack, audioTrack: screenAudioTrack } = await captureScreen();
      // 2026-12-07 blitz #1: ピッカー表示中に切られていたら、取得した
      // トラックを即止めて抜ける。startScreenShareWithTrack は通話中で
      // なければ false を返すだけなので、ここで止めないと画面共有中表示が残る。
      if (!callIdRef.current) {
        screenTrack.stop();
        screenAudioTrack?.stop();
        return;
      }
      await startScreenShareWithTrack(screenTrack, screenAudioTrack);
    } catch {
      // 共有がキャンセルされた場合は何もしない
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
      await stopScreenShare();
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

  return { localStream, remotePeers, connected, videoEnabled, audioEnabled, screenSharing, localScreenStream, remoteScreenSharing, remoteVideoEnabled, remoteAudioEnabled, startCall, endCall, toggleVideo, toggleAudio, toggleScreenShare, shareGameScreen, switchAudioInput, switchVideoInput };
}
