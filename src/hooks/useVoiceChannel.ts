"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { getSocket } from "@/lib/socket";

// Discordサーバーの ボイスチャンネル用 mesh WebRTC フック(複数人対応)
const ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
];

export interface VoicePeer {
  socketId: string;
  userId: string;
  name: string;
  /** サーバ側に渡される表示名(プロフィール表示名)。無ければ username にフォールバック */
  displayName?: string | null;
  /** アバター画像の URL。ヘッダで許可されたホスト(Next.js images.remotePatterns=https://**)であればそのまま表示 */
  avatarUrl?: string | null;
  video: boolean;
  audio?: boolean;
  screenSharing?: boolean;
  /** 0..1 のクライアント計測レベル。直近の声量でアバター枠の発光強度を上げる */
  speakingLevel?: number;
  stream?: MediaStream;
}

function loadVoicePref(key: string, fallback: boolean): boolean {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v === "1";
  } catch {
    return fallback;
  }
}

export function useVoiceChannel() {
  const [joined, setJoined] = useState(false);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [peers, setPeers] = useState<VoicePeer[]>([]);
  const [videoEnabled, setVideoEnabled] = useState(false);
  const [audioEnabled, setAudioEnabled] = useState(true);
  const [screenSharing, setScreenSharing] = useState(false);
  // 画面共有の表示用: 自分の共有画面トラックだけを入れたストリーム。
  // localStream はカメラのまま (replaceTrack は送信用トラックだけ差し替える) ので、
  // 自分の共有画面を専用エリアに映すには別ストリームが必要。共有終了時は null に戻す。
  const [localScreenStream, setLocalScreenStream] = useState<MediaStream | null>(null);
  // B-38: ノイズ抑制（既定オン）とプッシュトゥトーク（既定オフ）。localStorage に保存。
  const [noiseSuppression, setNoiseSuppressionState] = useState(() => loadVoicePref("xcord.voice.noiseSuppression", true));
  const noiseSuppressionRef = useRef(loadVoicePref("xcord.voice.noiseSuppression", true));
  const [pttEnabled, setPttEnabledState] = useState(() => loadVoicePref("xcord.voice.ptt", false));
  const pttEnabledRef = useRef(loadVoicePref("xcord.voice.ptt", false));
  const [pttActive, setPttActive] = useState(false);
  const pcsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  // offer／answer 適用前に届いた ICE 候補の一時置き場（DM通話と同じ方式）。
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
    setPeers((prev) => prev.filter((p) => p.socketId !== socketId));
  }, []);
  // ステージの聴衆かどうか（StagePanel が設定）。聴衆の間は PTT でもマイクを有効化しない。
  const stageAudienceRef = useRef(false);
  // 参加処理の実行中フラグ（二重参加ガード用）。
  const joiningRef = useRef(false);
  const [joining, setJoining] = useState(false);
  const channelIdRef = useRef<string | null>(null);
  const userIdRef = useRef<string | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const cameraTrackRef = useRef<MediaStreamTrack | null>(null);
  const screenTrackRef = useRef<MediaStreamTrack | null>(null);
  const voiceStateHandlerRef = useRef<((payload: any) => void) | null>(null);
  const joinDeniedHandlerRef = useRef<((payload: any) => void) | null>(null);
  const peerJoinedHandlerRef = useRef<((payload: any) => void) | null>(null);
  const signalHandlerRef = useRef<((payload: any) => void) | null>(null);
  const peerLeftHandlerRef = useRef<((payload: any) => void) | null>(null);
  const soundboardHandlerRef = useRef<((payload: any) => void) | null>(null);

  // #5: ソケットリスナーの共通解除。cleanup() と leave() の両方から使う。
  // 以前は leave() だけが ref 経由で外しており、参加拒否 (onJoinDenied) の
  // 経路では cleanup() が s.off() をしなかったため、次回参加時に
  // シグナリングが二重処理されるリークがあった。
  const detachListeners = useCallback(() => {
    const s = getSocket();
    if (voiceStateHandlerRef.current) s.off("voice:state", voiceStateHandlerRef.current);
    if (peerJoinedHandlerRef.current) s.off("voice:peer-joined", peerJoinedHandlerRef.current);
    if (signalHandlerRef.current) s.off("voice:signal", signalHandlerRef.current);
    if (peerLeftHandlerRef.current) s.off("voice:peer-left", peerLeftHandlerRef.current);
    if (joinDeniedHandlerRef.current) s.off("voice:join-denied", joinDeniedHandlerRef.current);
    if (soundboardHandlerRef.current) s.off("soundboard:played", soundboardHandlerRef.current);
    s.off("voice:audio-changed");
    s.off("voice:audio-level");
  }, []);

  const cleanup = useCallback(() => {
    detachListeners();
    iceRecoveryTimersRef.current.forEach((t) => window.clearTimeout(t));
    iceRecoveryTimersRef.current.clear();
    iceRestartAttemptsRef.current.clear();
    pcsRef.current.forEach((pc) => pc.close());
    pcsRef.current.clear();
    pendingCandidatesRef.current.clear();
    setPeers([]);
    setJoined(false);
    setLocalScreenStream(null);
  }, [detachListeners]);

  // A2 (2026-11-19): ICE 失敗時の再接続。restartIce() があれば呼び、
  // さらに iceRestart 付き offer を送り直す (restartIce() だけでは
  // 再ネゴシエーションが起きないため)。未対応ブラウザ・例外時は
  // その場で切断扱いにしてトーストを出す (フォールバック)。
  // 2 回試してダメなら諦める (無限リトライしない)。
  const restartIceForPeer = useCallback(async (pc: RTCPeerConnection, targetSocketId: string, channelId: string) => {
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
      getSocket().emit("voice:signal", { channelId, targetSocketId, signal: { type: "offer", sdp: offer } });
    } catch {
      dropPeer(targetSocketId);
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "接続が切れました。通話を切り直してください" } }));
    }
  }, [dropPeer]);

  // A2 (2026-11-19): ICE 失敗の入口。ネットワーク断は両側で同時に起きるため、
  // 両方が即座に offer を送ると衝突 (glare) して両方失敗する。socketId が
  // 小さい側が先に再開し、大きい側は 3 秒だけ相手の offer を待つ。
  // 3 秒経っても failed のままなら大きい側も再開する。
  const handleIceFailure = useCallback((pc: RTCPeerConnection, targetSocketId: string, channelId: string) => {
    const myId = getSocket().id || "";
    if (myId && targetSocketId && myId > targetSocketId) {
      clearIceRecoveryTimer(targetSocketId);
      const timer = window.setTimeout(() => {
        iceRecoveryTimersRef.current.delete(targetSocketId);
        if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
          void restartIceForPeer(pc, targetSocketId, channelId);
        }
      }, 3000);
      iceRecoveryTimersRef.current.set(targetSocketId, timer);
    } else {
      void restartIceForPeer(pc, targetSocketId, channelId);
    }
  }, [restartIceForPeer]);

  const createPC = useCallback((targetSocketId: string, channelId: string, stream: MediaStream, userId: string) => {
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    stream.getTracks().forEach((t) => pc.addTrack(t, stream));
    // 画面共有中は画面トラックも新規参加者向けの PC に載せる。画面トラックは
    // localStream には入っておらず localScreenStream にしか無いため、ここで
    // 足さないと共有開始後の途中参加者・再接続後の作り直しで共有画面が届かない。
    // 終了済みのトラックは載せない (ref の掃除より onended が先に来る場合がある)。
    const screenTrack = screenTrackRef.current;
    if (screenTrack && screenTrack.readyState === "live" && !stream.getTracks().includes(screenTrack)) {
      pc.addTrack(screenTrack, new MediaStream([screenTrack]));
    }
    pc.onicecandidate = (e) => {
      if (e.candidate) {
        getSocket().emit("voice:signal", { channelId, targetSocketId, signal: { type: "candidate", candidate: e.candidate } });
      }
    };
    pc.ontrack = (e) => {
      // #1(b): ストリーム無しで追加されたトラックは e.streams が空になる。
      // その場合に既存の peer.stream を undefined で上書きすると、その人の
      // 音声再生 (<video srcObject>) まで止まってしまうため上書きしない。
      const incoming = e.streams[0];
      setPeers((prev) => prev.map((p) => p.socketId === targetSocketId ? { ...p, stream: incoming ?? p.stream } : p));
    };
    // A2 (2026-11-19): 以前は onconnectionstatechange が無く、ICE 失敗時に
    // 古いストリームのままタイルが残っていた。failed/disconnected 時に再接続を
    // 試み、回復しなければトーストを出してピアを外す。
    pc.onconnectionstatechange = () => {
      const state = pc.connectionState;
      if (state === "connected") {
        // 回復したので再試行回数と待機タイマーをリセットする。
        iceRestartAttemptsRef.current.delete(targetSocketId);
        clearIceRecoveryTimer(targetSocketId);
      } else if (state === "failed") {
        clearIceRecoveryTimer(targetSocketId);
        handleIceFailure(pc, targetSocketId, channelId);
      } else if (state === "disconnected") {
        // 一時的な途切れはすぐ戻ることが多いので、5 秒様子を見てから再開する。
        if (!iceRecoveryTimersRef.current.has(targetSocketId)) {
          const timer = window.setTimeout(() => {
            iceRecoveryTimersRef.current.delete(targetSocketId);
            if (pc.connectionState === "disconnected" || pc.connectionState === "failed") {
              handleIceFailure(pc, targetSocketId, channelId);
            }
          }, 5000);
          iceRecoveryTimersRef.current.set(targetSocketId, timer);
        }
      } else if (state === "closed") {
        dropPeer(targetSocketId);
      }
    };
    pcsRef.current.set(targetSocketId, pc);
    return pc;
  }, [dropPeer, handleIceFailure]);

  const joinInner = useCallback(async (
    channelId: string,
    userId: string,
    name: string,
    video: boolean,
    extras?: { displayName?: string; avatarUrl?: string }
  ) => {
    channelIdRef.current = channelId;
    userIdRef.current = userId;
    const stream = await navigator.mediaDevices.getUserMedia({
      video,
      audio: { echoCancellation: true, noiseSuppression: noiseSuppressionRef.current, autoGainControl: true },
    });
    const audioTrack = stream.getAudioTracks()[0];
    // PTT 中は参加直後から無音（Vキーを押すまで話せない）。
    const initialAudio = pttEnabledRef.current ? false : audioEnabled;
    if (audioTrack) audioTrack.enabled = initialAudio;
    localStreamRef.current = stream;
    setLocalStream(stream);
    setVideoEnabled(video);
    setJoined(true);

    const s = getSocket();
    s.emit("voice:join", {
      channelId,
      userId,
      name,
      video,
      audio: initialAudio,
      displayName: extras?.displayName,
      avatarUrl: extras?.avatarUrl,
    });

    const onVoiceState = ({ channelId: cid, participants }: any) => {
      if (cid !== channelId) return;
      setPeers((prev) => {
        const selfSocketId = s.id;
        return participants
          .filter((p: any) => p.socketId !== selfSocketId)
          .map((p: any) => {
            const existing = prev.find((e) => e.socketId === p.socketId);
            return { ...p, speakingLevel: existing?.speakingLevel ?? 0, stream: existing?.stream };
          });
      });
    };
    const onAudioChanged = ({ socketId, audio }: any) => {
      setPeers((prev) => prev.map((p) => (p.socketId === socketId ? { ...p, audio: !!audio, speakingLevel: audio ? p.speakingLevel : 0 } : p)));
    };
    const onAudioLevel = ({ socketId, level }: any) => {
      setPeers((prev) => prev.map((p) => (p.socketId === socketId ? { ...p, speakingLevel: Math.min(1, Math.max(0, Number(level) || 0)) } : p)));
    };
    const onPeerJoined = async ({ socketId, userId: peerUserId }: any) => {
      // #15: offer 作成・送信の失敗を握りつぶさない。未処理の rejected promise
      // になると無言で接続が止まるため、失敗時はピアを外してトーストを出す。
      try {
        const pc = createPC(socketId, channelId, stream, userId);
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        s.emit("voice:signal", { channelId, targetSocketId: socketId, signal: { type: "offer", sdp: offer } });
      } catch {
        dropPeer(socketId);
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "通話の接続に失敗しました" } }));
      }
    };
    const onSignal = async ({ fromSocketId, signal }: any) => {
      // #15: setRemoteDescription / createAnswer 等の失敗を握りつぶさない。
      try {
        let pc = pcsRef.current.get(fromSocketId);
        if (!pc) pc = createPC(fromSocketId, channelId, stream, userId);
        // 先に届いた ICE 候補を offer／answer 適用後に流し込む（DM通話と同じ方式）。
        const flushPendingCandidates = async () => {
          const pending = pendingCandidatesRef.current.get(fromSocketId) || [];
          for (const candidate of pending) {
            try { await pc.addIceCandidate(new RTCIceCandidate(candidate)); } catch {}
          }
          pendingCandidatesRef.current.delete(fromSocketId);
        };
        if (signal.type === "offer") {
          // 再接続後の再 offer 時に、古い PC に未完了のローカル offer が残って
          // いると setRemoteDescription が InvalidStateError になる。
          // そのままでは復帰できないため作り直す (glare 時は相手の offer を優先)。
          if (pc.signalingState !== "stable") {
            pc.close();
            pcsRef.current.delete(fromSocketId);
            pc = createPC(fromSocketId, channelId, stream, userId);
          }
          await pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
          await flushPendingCandidates();
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          s.emit("voice:signal", { channelId, targetSocketId: fromSocketId, signal: { type: "answer", sdp: answer } });
        } else if (signal.type === "answer") {
          await pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
          await flushPendingCandidates();
        } else if (signal.type === "candidate") {
          // ICE 候補が remote SDP より先に届くことがある。未設定時はキューし、
          // offer／answer 適用後に流し込む。黙って捨てると接続が間欠的に失敗する。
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
    const onPeerLeft = ({ socketId }: any) => {
      dropPeer(socketId);
    };
    // B-39: 参加を拒否された（満員・タイムアウト）。取得済みのマイク／カメラを止め、
    // 参加前の状態に戻す。leave() は voice:leave を送るので使わない
    // （サーバー側は一度も部屋に入れていないため）。
    const onJoinDenied = ({ channelId: cid, reason }: any) => {
      if (cid !== channelId) return;
      localStreamRef.current?.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
      setLocalStream(null);
      cleanup();
      const text = reason === "full"
        ? "このボイスチャンネルは満員です"
        : reason === "timeout"
          ? "タイムアウト中はボイスチャンネルに参加できません"
          : "ボイスチャンネルに参加できませんでした";
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text } }));
    };

    voiceStateHandlerRef.current = onVoiceState;
    peerJoinedHandlerRef.current = onPeerJoined;
    signalHandlerRef.current = onSignal;
    peerLeftHandlerRef.current = onPeerLeft;
    joinDeniedHandlerRef.current = onJoinDenied;
    s.on("voice:state", onVoiceState);
    s.on("voice:peer-joined", onPeerJoined);
    s.on("voice:join-denied", onJoinDenied);
    s.on("voice:signal", onSignal);
    s.on("voice:peer-left", onPeerLeft);
    s.on("voice:audio-changed", onAudioChanged);
    s.on("voice:audio-level", onAudioLevel);
    // サウンドボード: 同じボイスチャンネルの誰かが効果音を鳴らした。
    // <audio> 要素 (HTMLAudioElement) で再生する。ブラウザの自動再生制限で
    // 弾かれた場合は無音でスキップする (参加時のクリック操作があれば通常は鳴る)。
    const onSoundboardPlayed = ({ audioUrl }: any) => {
      if (!audioUrl) return;
      try {
        const audio = new Audio(audioUrl);
        audio.volume = 0.8;
        void audio.play().catch(() => {});
      } catch {}
    };
    soundboardHandlerRef.current = onSoundboardPlayed;
    s.on("soundboard:played", onSoundboardPlayed);
  }, [createPC, audioEnabled, dropPeer]);

  // 二重参加ガード付きの参加処理。連打・二重実行で getUserMedia と
  // ソケットハンドラが重複登録されるのを防ぐ。参加ボタン側は joining で無効化する。
  const join = useCallback(async (
    channelId: string,
    userId: string,
    name: string,
    video: boolean,
    extras?: { displayName?: string; avatarUrl?: string }
  ) => {
    if (joiningRef.current) return;
    // 既に同じチャンネルに参加済み（ストリーム取得済み）なら何もしない。
    if (channelIdRef.current === channelId && localStreamRef.current) return;
    joiningRef.current = true;
    setJoining(true);
    try {
      await joinInner(channelId, userId, name, video, extras);
    } finally {
      joiningRef.current = false;
      setJoining(false);
    }
  }, [joinInner]);

  const leave = useCallback(() => {
    const s = getSocket();
    if (channelIdRef.current) s.emit("voice:leave", { channelId: channelIdRef.current });
    detachListeners();
    // localStream (state) ではなく localStreamRef を参照する。state はクロージャ経由で
    // 古い値を掴んだままになりうるため、明示的に leave() を呼ばない経路(アンマウント等)で
    // マイクが停止されないバグの原因になっていた。ref は常に最新のストリームを指す。
    localStreamRef.current?.getTracks().forEach((t) => t.stop());
    screenTrackRef.current?.stop();
    screenTrackRef.current = null;
    setScreenSharing(false);
    localStreamRef.current = null;
    setLocalStream(null);
    cleanup();
  }, [cleanup, detachListeners]);

  const toggleVideo = useCallback(async () => {
    const stream = localStreamRef.current;
    if (!stream) return;
    const newState = !videoEnabled;
    let track = stream.getVideoTracks()[0];

    // 音声のみで参加した場合、映像トラックがまだ無いのでカメラを新たに取得して追加する
    if (newState && !track) {
      try {
        const camStream = await navigator.mediaDevices.getUserMedia({ video: true });
        track = camStream.getVideoTracks()[0];
        stream.addTrack(track);
        setLocalStream(new MediaStream(stream.getTracks()));

        const channelId = channelIdRef.current;
        const userId = userIdRef.current;
        if (channelId && userId) {
          for (const [socketId, pc] of pcsRef.current.entries()) {
            pc.addTrack(track, stream);
            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            getSocket().emit("voice:signal", { channelId, targetSocketId: socketId, signal: { type: "offer", sdp: offer } });
          }
        }
      } catch {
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

    setVideoEnabled(newState);
    if (channelIdRef.current) getSocket().emit("voice:toggle-video", { channelId: channelIdRef.current, video: newState });
    if (track) track.enabled = newState;
  }, [videoEnabled]);

  const toggleAudio = useCallback(() => {
    // PTT 中はボタン操作を無視し、Vキーだけがマイクを制御する。
    if (pttEnabledRef.current) return;
    const stream = localStreamRef.current;
    const nextAudioEnabled = !audioEnabled;
    const track = stream?.getAudioTracks()[0];
    if (track) track.enabled = nextAudioEnabled;
    setAudioEnabled(nextAudioEnabled);
    if (channelIdRef.current) getSocket().emit("voice:toggle-audio", { channelId: channelIdRef.current, audio: nextAudioEnabled });
  }, [audioEnabled]);

  // 画面共有: getDisplayMediaで取得したトラックに、送信中の映像トラックを差し替える(replaceTrack)
  const stopScreenShare = useCallback(async () => {
    const channelId = channelIdRef.current;
    screenTrackRef.current?.stop();
    screenTrackRef.current = null;
    setLocalScreenStream(null);
    const camTrack = cameraTrackRef.current;
    for (const pc of pcsRef.current.values()) {
      const sender = pc.getSenders().find((s) => s.track?.kind === "video");
      await sender?.replaceTrack(camTrack || null);
    }
    setScreenSharing(false);
    if (channelId) getSocket().emit("voice:toggle-screenshare", { channelId, screenSharing: false });
  }, []);

  const toggleScreenShare = useCallback(async () => {
    const channelId = channelIdRef.current;
    if (!channelId) return;

    if (screenTrackRef.current) {
      await stopScreenShare();
      return;
    }

    try {
      const display = await navigator.mediaDevices.getDisplayMedia({ video: true });
      const screenTrack = display.getVideoTracks()[0];
      screenTrackRef.current = screenTrack;
      // 自分の共有画面を専用エリアに映すためのストリーム (localStream はカメラのまま)。
      setLocalScreenStream(new MediaStream([screenTrack]));
      // 現在のカメラ映像トラックを覚えておく(共有終了時に戻すため)
      cameraTrackRef.current = localStreamRef.current?.getVideoTracks()[0] || cameraTrackRef.current;

      // 音声のみ参加時は映像 sender が無く addTrack しただけでは相手に届かない
      // (m-line の追加には再ネゴシエーションが必要)。addTrack した PC は
      // 覚えておき、後で再 offer する (toggleVideo と同じ方式)。
      const renegotiateTargets: string[] = [];
      for (const [socketId, pc] of pcsRef.current.entries()) {
        const sender = pc.getSenders().find((s) => s.track?.kind === "video");
        if (sender) await sender.replaceTrack(screenTrack);
        // #1(a): ストリーム無しで addTrack すると受信側の ontrack で
        // e.streams が空になり、既存ストリーム (音声含む) が undefined で
        // 上書きされて共有者の声が止まる。ローカルストリームを渡すことで
        // 受信側は音声＋画面の入ったストリームを受け取る。
        else {
          pc.addTrack(screenTrack, localStreamRef.current ?? new MediaStream([screenTrack]));
          renegotiateTargets.push(socketId);
        }
      }
      // 再ネゴシエーション (addTrack した PC だけ)。失敗した PC は追加した
      // トラックを外してピアを外す (#15・#16 と同じ方針)。
      let renegotiated = 0;
      for (const socketId of renegotiateTargets) {
        const pc = pcsRef.current.get(socketId);
        if (!pc) continue;
        try {
          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          getSocket().emit("voice:signal", { channelId, targetSocketId: socketId, signal: { type: "offer", sdp: offer } });
          renegotiated += 1;
        } catch {
          const added = pc.getSenders().find((s) => s.track === screenTrack);
          if (added) { try { pc.removeTrack(added); } catch {} }
          dropPeer(socketId);
          window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "通話の接続に失敗しました" } }));
        }
      }
      // 再ネゴが必要だったのに全て失敗した場合、共有トラックだけが残ると
      // UI は共有中なのに誰にも画面が届かないため、取得したトラックを止めて
      // 共有開始自体を取りやめる (#16 のロールバックと同じ考え方)。
      if (renegotiateTargets.length > 0 && renegotiated === 0) {
        screenTrack.stop();
        screenTrackRef.current = null;
        setLocalScreenStream(null);
        return;
      }
      // ブラウザ標準の「共有を停止」ボタンが押された場合にも追従する
      screenTrack.onended = () => { stopScreenShare(); };
      setScreenSharing(true);
      getSocket().emit("voice:toggle-screenshare", { channelId, screenSharing: true });
    } catch {
      // 共有がキャンセルされた場合は何もしない
    }
  }, [stopScreenShare, dropPeer]);

  useEffect(() => () => { localStreamRef.current?.getTracks().forEach((t) => t.stop()); }, []); // eslint-disable-line

  // ジョイン中はローカルのマイクレベルを計測し ~10fps でサーバに転送、
  // サーバ側 room の speakingLevel を更新してブロードキャストする。
  // これで「ボイス未参加でサーバー画面を見ているブラウザ」でも参加者のアイコンが喋ると緑に光る。
  const levelTimerRef = useRef<number | null>(null);
  useEffect(() => {
    if (!joined) return;
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    let stream = localStreamRef.current;
    let cancelled = false;
    let ctx: AudioContext | null = null;
    let analyser: AnalyserNode | null = null;
    let source: MediaStreamAudioSourceNode | null = null;
    let buf: Uint8Array | null = null;
    let lastNonZeroAt = performance.now();
    let startedAt = performance.now();

    try {
      ctx = new AudioCtx();
      // ブラウザの自動再生ポリシーにより、join() の非同期処理(getUserMedia待ち→
      // state更新→この effect 発火)を経由すると AudioContext が "suspended" の
      // まま生成されることがある。suspended のままだと解析結果が常に無音相当になり、
      // 誰の speakingLevel も 0 のまま = アイコンが一切光らない不具合の原因になるため、
      // 明示的に resume() する。
      if (ctx.state === "suspended") ctx.resume().catch(() => {});
      stream = localStreamRef.current || stream;
      if (!stream) {
        return;
      }
      source = ctx.createMediaStreamSource(stream);
      analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.6;
      source.connect(analyser);
      buf = new Uint8Array(new ArrayBuffer(analyser.fftSize));
      startedAt = performance.now();
      const send = () => {
        if (cancelled || !analyser || !buf) return;
        analyser.getByteTimeDomainData(buf as any);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) {
          const v = (buf[i] - 128) / 128;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / buf.length);
        const gated = rms < 0.01 ? 0 : Math.min(1, rms * 2.6);
        if (gated > 0) lastNonZeroAt = performance.now();
        const since = performance.now() - lastNonZeroAt;
        const decayed = gated > 0 ? gated : Math.max(0, (350 - since) / 350);
        const channelId = channelIdRef.current;
        const uid = userIdRef.current;
        if (channelId && uid && performance.now() - startedAt > 200) {
          if (decayed > 0 || performance.now() - lastNonZeroAt < 600) {
            getSocket().emit("voice:audio-level", { channelId, userId: uid, level: decayed });
          }
        }
      };
      levelTimerRef.current = window.setInterval(send, 100);
      return () => {
        cancelled = true;
        if (levelTimerRef.current) window.clearInterval(levelTimerRef.current);
        levelTimerRef.current = null;
        try { source?.disconnect(); } catch {}
        try { analyser?.disconnect(); } catch {}
        if (ctx && ctx.state !== "closed") ctx.close().catch(() => {});
      };
    } catch {
      return;
    }
  }, [joined]);

  // ノイズ抑制の切替。通話中は音声トラックだけ取り直して差し替える
  // （replaceTrack。映像や接続はそのまま）。
  const toggleNoiseSuppression = useCallback(async () => {
    const next = !noiseSuppressionRef.current;
    noiseSuppressionRef.current = next;
    setNoiseSuppressionState(next);
    try { localStorage.setItem("xcord.voice.noiseSuppression", next ? "1" : "0"); } catch {}
    const stream = localStreamRef.current;
    const oldTrack = stream?.getAudioTracks()[0];
    if (!stream || !oldTrack) return;
    try {
      const newStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: next, autoGainControl: true },
      });
      const newTrack = newStream.getAudioTracks()[0];
      if (!newTrack) return;
      newTrack.enabled = oldTrack.enabled;
      for (const pc of pcsRef.current.values()) {
        const sender = pc.getSenders().find((s) => s.track?.kind === "audio");
        await sender?.replaceTrack(newTrack);
      }
      oldTrack.stop();
      stream.removeTrack(oldTrack);
      stream.addTrack(newTrack);
    } catch {
      // 取得に失敗した場合は元のトラックのまま（設定だけ次回参加時に反映）。
    }
  }, []);

  // ステージの聴衆かどうかを StagePanel から設定する。聴衆の間は PTT でも
  // マイクを有効化しない（サーバー側の拒否は別途。ここはクライアント側ゲート）。
  const setStageAudience = useCallback((next: boolean) => {
    stageAudienceRef.current = next;
  }, []);

  // プッシュトゥトークの切替。オンにするとキーが押されるまで無音になる。
  const setPttEnabled = useCallback((next: boolean) => {
    setPttEnabledState(next);
    pttEnabledRef.current = next;
    try { localStorage.setItem("xcord.voice.ptt", next ? "1" : "0"); } catch {}
    const track = localStreamRef.current?.getAudioTracks()[0];
    if (!track) {
      setPttActive(false);
      return;
    }
    if (next) {
      track.enabled = false;
      if (channelIdRef.current) getSocket().emit("voice:toggle-audio", { channelId: channelIdRef.current, audio: false });
    } else {
      // 聴衆のまま PTT を切った場合はマイクを戻さない（戻すと聴衆が話せてしまう）。
      const restore = stageAudienceRef.current ? false : audioEnabled;
      track.enabled = restore;
      if (channelIdRef.current) getSocket().emit("voice:toggle-audio", { channelId: channelIdRef.current, audio: restore });
    }
    setPttActive(false);
  }, [audioEnabled]);

  // PTT: V キーを押している間だけマイクをオンにする（入力欄では発火しない）。
  useEffect(() => {
    if (!joined || !pttEnabled) return;
    const isTypingTarget = (t: EventTarget | null) => {
      const el = t as HTMLElement | null;
      return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
    };
    const down = (e: KeyboardEvent) => {
      if (e.code !== "KeyV" || e.repeat || isTypingTarget(e.target)) return;
      // ステージの聴衆は V キーでも話せない。toggleAudio は PTT 中 return するため
      // このハンドラが唯一の抜け道だった（サーバー側の拒否は別ラウンドで対応）。
      if (stageAudienceRef.current) return;
      const track = localStreamRef.current?.getAudioTracks()[0];
      if (track) track.enabled = true;
      if (channelIdRef.current) getSocket().emit("voice:toggle-audio", { channelId: channelIdRef.current, audio: true });
      setPttActive(true);
    };
    const up = (e: KeyboardEvent) => {
      if (e.code !== "KeyV") return;
      const track = localStreamRef.current?.getAudioTracks()[0];
      if (track) track.enabled = false;
      if (channelIdRef.current) getSocket().emit("voice:toggle-audio", { channelId: channelIdRef.current, audio: false });
      setPttActive(false);
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      setPttActive(false);
    };
  }, [joined, pttEnabled]);

  return { joined, joining, localStream, localScreenStream, peers, videoEnabled, audioEnabled, screenSharing, join, leave, toggleVideo, toggleAudio, toggleScreenShare, noiseSuppression, toggleNoiseSuppression, pttEnabled, setPttEnabled, pttActive, setStageAudience };
}
