"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { getSocket } from "@/lib/socket";

// DM用 1対1 WebRTC通話フック
// callId をルームキーとしてP2P接続を確立する(2人専用のシンプルなmesh)

const TURN_URL = process.env.NEXT_PUBLIC_TURN_URL?.trim();
const TURN_USERNAME = process.env.NEXT_PUBLIC_TURN_USERNAME?.trim();
const TURN_CREDENTIAL = process.env.NEXT_PUBLIC_TURN_CREDENTIAL?.trim();

const ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
  ...(TURN_URL
    ? [{ urls: TURN_URL, username: TURN_USERNAME || undefined, credential: TURN_CREDENTIAL || undefined }]
    : []),
];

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
  const pcsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const callIdRef = useRef<string | null>(null);
  const myUserIdRef = useRef<string | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const pendingCandidatesRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  // startCall で登録した call:* リスナーの解除関数。外さないと通話を繰り返す
  // たびに古いハンドラが残り、2回目以降の通話でシグナリングを二重処理する。
  const listenersCleanupRef = useRef<(() => void) | null>(null);

  const cleanup = useCallback(() => {
    listenersCleanupRef.current?.();
    listenersCleanupRef.current = null;
    pcsRef.current.forEach((pc) => pc.close());
    pcsRef.current.clear();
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
  }, []);

  const createPeerConnection = useCallback((targetSocketId: string, callId: string, stream: MediaStream) => {
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    stream.getTracks().forEach((track) => pc.addTrack(track, stream));

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        getSocket().emit("call:signal", {
          callId, targetSocketId, userId: myUserIdRef.current,
          signal: { type: "candidate", candidate: e.candidate },
        });
      }
    };
    pc.ontrack = (e) => {
      setRemotePeers((prev) => {
        const idx = prev.findIndex((p) => p.socketId === targetSocketId);
        const stream = e.streams[0];
        if (idx >= 0) {
          const updated = [...prev];
          updated[idx] = { ...updated[idx], stream };
          return updated;
        }
        return [...prev, { socketId: targetSocketId, userId: "", stream }];
      });
      setConnected(true);
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed" || pc.connectionState === "closed") {
        setRemotePeers((prev) => prev.filter((p) => p.socketId !== targetSocketId));
      }
    };
    pcsRef.current.set(targetSocketId, pc);
    return pc;
  }, []);

  // 通話開始(発信/着信どちらもこれを呼ぶ)
  const startCall = useCallback(async (callId: string, myUserId: string, video: boolean) => {
    callIdRef.current = callId;
    myUserIdRef.current = myUserId;
    const stream = await navigator.mediaDevices.getUserMedia({ video, audio: true });
    localStreamRef.current = stream;
    setLocalStream(stream);
    setVideoEnabled(video);

    const s = getSocket();
    s.emit("call:join", { callId, userId: myUserId });

    const onPeerJoined = async ({ socketId }: { socketId: string }) => {
      const pc = createPeerConnection(socketId, callId, stream);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      s.emit("call:signal", { callId, targetSocketId: socketId, userId: myUserId, signal: { type: "offer", sdp: offer } });
    };

    const onSignal = async ({ fromSocketId, signal }: { fromSocketId: string; signal: any }) => {
      let pc = pcsRef.current.get(fromSocketId);
      if (!pc) pc = createPeerConnection(fromSocketId, callId, stream);
      if (signal.type === "offer") {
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
    };

    const onPeerLeft = ({ socketId }: { socketId: string }) => {
      pcsRef.current.get(socketId)?.close();
      pcsRef.current.delete(socketId);
      setRemotePeers((prev) => prev.filter((p) => p.socketId !== socketId));
    };

    s.on("call:peer-joined", onPeerJoined);
    s.on("call:signal", onSignal);
    s.on("call:peer-left", onPeerLeft);

    // 前の通話のリスナーが残っていたら先に外す (startCall の二重呼び出し対策)。
    listenersCleanupRef.current?.();
    const off = () => {
      s.off("call:peer-joined", onPeerJoined);
      s.off("call:signal", onSignal);
      s.off("call:peer-left", onPeerLeft);
    };
    listenersCleanupRef.current = off;
    return off;
  }, [createPeerConnection]);

  const endCall = useCallback(() => {
    if (callIdRef.current) getSocket().emit("call:leave", { callId: callIdRef.current });
    cleanup();
  }, [cleanup]);

  const toggleVideo = useCallback(async () => {
    const stream = localStreamRef.current;
    if (!stream) return;
    const newState = !videoEnabled;
    let track = stream.getVideoTracks()[0];

    // 音声のみで発信/応答した場合、映像トラックがまだ無いのでカメラを新たに取得して追加する
    if (newState && !track) {
      try {
        const camStream = await navigator.mediaDevices.getUserMedia({ video: true });
        track = camStream.getVideoTracks()[0];
        stream.addTrack(track);
        setLocalStream(new MediaStream(stream.getTracks()));

        const callId = callIdRef.current;
        const userId = myUserIdRef.current;
        if (callId && userId) {
          for (const [socketId, pc] of pcsRef.current.entries()) {
            pc.addTrack(track, stream);
            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);
            getSocket().emit("call:signal", { callId, targetSocketId: socketId, userId, signal: { type: "offer", sdp: offer } });
          }
        }
      } catch {
        return; // カメラへのアクセスを許可できなかった場合は何もしない
      }
    }

    setVideoEnabled(newState);
    if (track) track.enabled = newState;
  }, [videoEnabled]);

  const toggleAudio = useCallback(() => {
    if (!localStream) return;
    const track = localStream.getAudioTracks()[0];
    if (track) { track.enabled = !track.enabled; setAudioEnabled(track.enabled); }
  }, [localStream]);

  useEffect(() => () => cleanup(), []); // eslint-disable-line

  return { localStream, remotePeers, connected, videoEnabled, audioEnabled, startCall, endCall, toggleVideo, toggleAudio };
}
