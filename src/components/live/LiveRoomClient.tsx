"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AudioPresets, DisconnectReason, Room, RoomEvent, Track, type RemoteTrackPublication, type RemoteVideoTrack } from "livekit-client";
import { ArrowLeft, BadgeCheck, Bell, BellOff, Camera, CameraOff, Captions, CaptionsOff, Check, Copy, Eye, Activity, Gauge, Heart, Maximize2, Minimize2, Mic, MicOff, PhoneCall, PictureInPicture2, Radio, SwitchCamera, Volume2, VolumeX, WifiOff, RefreshCw, Send, Settings2, Share2, UserCheck, UserPlus, Users, Monitor, X } from "lucide-react";
import LiveStatsPanel from "./LiveStatsPanel";
import { CaptionOverlay, CaptionStatusChip, clearCaptionInterim, clearCaptionSnapshot, showCaptionSnapshot } from "./LiveCaptionOverlay";
import { LiveElapsed, liveBtnClass, livePrimaryBtnClass } from "./LiveRoomShared";
import LiveModerationList from "./LiveModerationList";
import LiveSettingsForm, { type LiveSettingsValues } from "@/components/live/LiveSettingsForm";
import LiveObsDockPanel from "@/components/live/LiveObsDockPanel";
import { liveNameColor } from "@/lib/liveSettings";
import { CAPTION_SIZES, buildCaptionRecognitionHints, chooseBestCaptionAlternative, cleanCaptionText, dedupeCaptionOverlap, normalizeCaptionNameHints, stabilizeInterim, type CaptionSizeId } from "@/lib/liveCaptions";
import { captionSpeakerKey } from "@/lib/liveCaptionSpeakers";
import { liveSpeakerOrder } from "@/lib/liveCoHosts";
import { CaptionRecognitionController, isTerminalCaptionStatus, type CaptionRecognitionStatus } from "@/lib/liveCaptionRecognition";
import { CallAudioMixer } from "@/lib/callAudioMixer";
import { useVoiceCall } from "@/contexts/VoiceCallContext";
import LiveCoHostPanel, { type LiveCoHost } from "@/components/live/LiveCoHostPanel";
import { cameraFacingFromLabel, cameraFacingText, getCallDeviceId, nextCameraDeviceId, setCallDeviceId } from "@/lib/callDevices";
import { liveSharePath } from "@/lib/liveStreamState";
import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";
import CallDeviceSettings from "@/components/CallDeviceSettings";
import { getSocket } from "@/lib/socket";
import { LIVE_SLOW_MODE_OPTIONS } from "@/lib/liveChatRules";
import {
  bitrateKbps, connectionQualityNotice, liveConnBanner, liveRejoinDelay, packetLossPercent, shouldAutoRejoin,
  type LiveConnState,
} from "@/lib/liveReconnect";
import {
  LIVE_QUALITY_OPTIONS, autoQualityDimensions, formatEffectiveQuality, isConstrainedNetwork,
  isLiveQualityDisabled, isLiveQualityId, liveQualityHeight, manualQualityDimensions, type LiveQualityId,
} from "@/lib/liveQuality";

type Message = { id: string; content: string; createdAt: string; user: { id: string; username: string; displayName: string | null; avatarUrl?: string | null; isVerified?: boolean } };
type FollowEvent = {
  id: string; streamId: string; hostId: string; followerCount?: number; createdAt: string;
  follower: { id: string; username: string; displayName: string | null; avatarUrl?: string | null; isVerified?: boolean };
};
type RelatedStream = { id: string; title: string; category: string; thumbnailUrl: string | null; tags: string[]; likeCount: number; startedAt: string | null; creator: { id: string; username: string; displayName: string | null; avatarUrl: string | null; isVerified: boolean } };
type Stream = {
  id: string; title: string; description: string | null; status: string; viewerCount: number;
  visibility?: string; category?: string; thumbnailUrl?: string | null; tags?: string[];
  chatEnabled?: boolean; chatSlowModeSec?: number; captionsDefault?: boolean; likeCount?: number; likedByMe?: boolean;
  isFollowingCreator?: boolean; followerCount?: number; messageCount?: number;
  startedAt?: string | null; related?: RelatedStream[]; sharePath?: string;
  scheduledAt?: string | null;
  pinnedMessage?: { id: string; content: string; user: { username: string; displayName: string | null } } | null;
  coHosts?: LiveCoHost[]; isCoHost?: boolean; creatorId?: string;
  archiveEnabled?: boolean; archiveStatus?: string; archiveError?: string | null; archiveReadyAt?: string | null;
  creator: { id: string; username: string; displayName: string | null; avatarUrl?: string | null; isVerified?: boolean };
};

// 高画質配信: カメラと画面共有は360/720/1080pの3層を送信し、
// 視聴側は表示サイズ/DPRに応じて必要なレイヤーを選択する。
// カメラ入力が1080p対応なら1080p30、画面共有は1080p60を上限にする。
const CAMERA_CAPTURE = { resolution: { width: 1920, height: 1080, frameRate: 30 } };
const CAMERA_CAPTURE_FALLBACK = { resolution: { width: 1280, height: 720, frameRate: 30 } };
// 外カメ/内カメの選択を覚えておき、次に開始するときも同じカメラで始める。
// 保存したカメラが使えないときは、上の取得失敗→FALLBACK(既定カメラ)に落ちる。
function cameraCapture() {
  const id = getCallDeviceId("videoinput");
  return id ? { ...CAMERA_CAPTURE, deviceId: id } : CAMERA_CAPTURE;
}
const CAMERA_PUBLISH = {
  // 1080p30 の単一エンコードにして、3層同時エンコードによるCPU/GPU負荷を抑える。
  // 視聴側の解像度選択は受信側の設定に任せ、配信元での多重エンコードを避ける。
  simulcast: false,
  videoCodec: "h264" as const,
  videoEncoding: { maxBitrate: 3_500_000, maxFramerate: 30, priority: "high" as const },
  degradationPreference: "balanced" as const,
};
const SCREEN_CAPTURE = {
  resolution: { width: 1920, height: 1080, frameRate: 60 },
  contentHint: "motion" as const,
};
const SCREEN_PUBLISH = {
  // 画面共有も多層同時エンコードをやめ、1080p60の単一ストリームにする。
  // OBS Ingress の画質設定には影響せず、ブラウザ画面共有時だけ適用される。
  simulcast: false,
  videoCodec: "h264" as const,
  screenShareEncoding: { maxBitrate: 6_000_000, maxFramerate: 60, priority: "high" as const },
  degradationPreference: "maintain-resolution" as const,
};

// LiveKitの受信ジッターバッファを短めに固定し、長時間視聴で遅延が
// 積み上がりにくいようにする。非対応ブラウザではSDK側の既定動作を使う。
// 音声・映像に同じ値を適用してA/V同期の崩れを避ける。
const LIVE_PLAYOUT_DELAY_SECONDS = 0.15;
function setLivePlayoutDelay(track: Track | undefined): void {
  if (!track) return;
  const remoteTrack = track as Track & {
    setPlayoutDelay?: (delayInSeconds: number) => void;
  };
  try {
    remoteTrack.setPlayoutDelay?.(LIVE_PLAYOUT_DELAY_SECONDS);
  } catch {
    // ブラウザがプライオラウト遅延ヒントに対応しない場合も視聴を続ける。
  }
}



// 自分の意思で切る (退室・終了・入り直し) Room は印を付けてから切る。
// Disconnected イベントで「勝手に切れた」と見なして自動再接続しないため。
function closeRoom(marks: WeakSet<Room>, room: Room | null) {
  if (!room) return;
  marks.add(room);
  room.disconnect();
}

export default function LiveRoomClient({ streamId }: { streamId: string }) {
  const videoRef = useRef<HTMLDivElement>(null);
  const [videoFullscreen, setVideoFullscreen] = useState(false);
  const roomRef = useRef<Room | null>(null);
  const [stream, setStream] = useState<Stream | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [chat, setChat] = useState("");
  const [isHost, setIsHost] = useState(false);
  const [isCoHost, setIsCoHost] = useState(false);
  const voiceCall = useVoiceCall();
  const [callMixOn, setCallMixOn] = useState(false);
  const [flipBusy, setFlipBusy] = useState(false);
  const [cameraFacingNote, setCameraFacingNote] = useState("");
  const [callMixVolume, setCallMixVolume] = useState(1);
  const mixerRef = useRef<CallAudioMixer | null>(null);
  const callPubRef = useRef<{ track?: unknown } | null>(null);
  const callPublishingRef = useRef(false);
  const canBroadcast = isHost || isCoHost;
  const [captionStatus, setCaptionStatus] = useState<CaptionRecognitionStatus | "idle">("off");
  const captionAutoStartedRef = useRef(false);
  const captionIntentRef = useRef(false);
  const reconnectBannerTimerRef = useRef<number | null>(null);
  const toggleCaptionsRef = useRef<() => Promise<void>>(async () => undefined);
  const speakerTextRef = useRef<Map<string, { final: string; interim: string }>>(new Map());
  const speakerSeqRef = useRef<Map<string, number>>(new Map());
  const speakerOrderRef = useRef<string[]>([]);
  const [connected, setConnected] = useState(false);
  const [cameraOn, setCameraOn] = useState(false);
  const [micOn, setMicOn] = useState(false);
  const [screenShareOn, setScreenShareOn] = useState(false);
  const [obsPresent, setObsPresent] = useState(false);
  const [error, setError] = useState("");
  const [loadSlow, setLoadSlow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [archiveRetryBusy, setArchiveRetryBusy] = useState(false);
  const [captionsOn, setCaptionsOn] = useState(true);
  const [captionSize, setCaptionSize] = useState<CaptionSizeId>("m");
  const [captioning, setCaptioning] = useState(false);
  const [captionHintCount, setCaptionHintCount] = useState(0);
  const [obs, setObs] = useState<{ url: string | null; streamKey: string | null } | null>(null);
  const [obsBusy, setObsBusy] = useState(false);
  // 2026-12-18 軽量化: 未保存のときの既定をバランス (720p60・2層) にした。
  const [obsPreset, setObsPreset] = useState<"high" | "balanced" | "light">("balanced");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [likeBusy, setLikeBusy] = useState(false);
  const [followBusy, setFollowBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [shareUrl, setShareUrl] = useState("");
  const [shareCopied, setShareCopied] = useState(false);
  const [followEvents, setFollowEvents] = useState<FollowEvent[]>([]);
  const [followAlertQueue, setFollowAlertQueue] = useState<FollowEvent[]>([]);
  const [followSoundOn, setFollowSoundOn] = useState(true);
  const seenFollowEventIdsRef = useRef<Set<string>>(new Set());
  const isHostRef = useRef(false);
  const hostMonitorRef = useRef(false);
  const [hostMonitor, setHostMonitor] = useState(false);
  const followSoundOnRef = useRef(true);
  const followAudioRef = useRef<AudioContext | null>(null);
  const chatScrollRef = useRef<HTMLDivElement>(null);
  const chatPinnedRef = useRef(true);
  const captionsDefaultAppliedRef = useRef(false);
  const captionControllerRef = useRef<CaptionRecognitionController | null>(null);
  const captionStartingRef = useRef(false);
  const captionPreferredTermsRef = useRef<string[]>([]);
  const lastCaptionFinalRef = useRef("");
  const lastCaptionInterimRef = useRef("");
  const captionSeqRef = useRef(0);
  const captionSessionRef = useRef(Math.random().toString(36).slice(2));
  const speakerSessionRef = useRef(new Map<string, string>());
  const autoJoinAttemptedRef = useRef(false);
  const lastInterimSentRef = useRef(0);
  const captionWorkerRef = useRef<Worker | null>(null);
  const interimFlushTimerRef = useRef<number | null>(null);
  const pendingInterimRef = useRef("");
  const captionHeartbeatRef = useRef<number | null>(null);
  const lastCaptionResultAtRef = useRef(0);
  const [quality, setQuality] = useState<LiveQualityId>("auto");
  const [qualityMenuOpen, setQualityMenuOpen] = useState(false);
  const [hasRemoteVideo, setHasRemoteVideo] = useState(false);
  const [remoteMaxHeight, setRemoteMaxHeight] = useState<number | null>(null);
  const [effectiveQuality, setEffectiveQuality] = useState("");
  const qualityRef = useRef<LiveQualityId>("auto");
  const qualityLoadedRef = useRef(false);
  const remoteVideoPubsRef = useRef<Map<string, { pub: RemoteTrackPublication; identity: string }>>(new Map());
  const statsPrevRef = useRef<{ sid: string; framesDecoded: number; at: number } | null>(null);
  const pollStreamKeyRef = useRef("");
  const pollChatKeyRef = useRef("");
  // 接続の健全性 (2026-12-16): 切断→自動再接続、回線品質、オフライン検知。
  const [connState, setConnState] = useState<LiveConnState>("ok");
  const [rejoinAttempt, setRejoinAttempt] = useState(0);
  const [connNotice, setConnNotice] = useState<string | null>(null);
  const intentionalRef = useRef<WeakSet<Room>>(new WeakSet());
  const rejoinTimerRef = useRef<number | null>(null);
  const rejoinAttemptRef = useRef(0);
  const lastJoinModeRef = useRef<"browser" | "obs">("browser");
  const joinRef = useRef<(mode?: "browser" | "obs") => Promise<void>>(async () => {});
  const scheduleRejoinRef = useRef<() => void>(() => {});
  // 再生コントロール (音量の記憶・PiP・統計)
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [pipOn, setPipOn] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);
  const [statsText, setStatsText] = useState<string[]>([]);
  const statsBytesRef = useRef<{ sid: string; bytes: number; recv: number; lost: number; at: number } | null>(null);

  useEffect(() => {
    const syncFullscreen = () => {
      const doc = document as Document & { webkitFullscreenElement?: Element | null };
      setVideoFullscreen(doc.fullscreenElement === videoRef.current || doc.webkitFullscreenElement === videoRef.current);
    };
    document.addEventListener("fullscreenchange", syncFullscreen);
    document.addEventListener("webkitfullscreenchange", syncFullscreen as EventListener);
    return () => {
      document.removeEventListener("fullscreenchange", syncFullscreen);
      document.removeEventListener("webkitfullscreenchange", syncFullscreen as EventListener);
    };
  }, []);

  // iOS Safariなど要素Fullscreenが使えない環境ではCSS全画面へフォールバック。
  useEffect(() => {
    if (!videoFullscreen) return;
    const doc = document as Document & { fullscreenElement?: Element | null; webkitFullscreenElement?: Element | null };
    const nativeFullscreen = doc.fullscreenElement === videoRef.current || doc.webkitFullscreenElement === videoRef.current;
    const previousOverflow = document.body.style.overflow;
    if (!nativeFullscreen) document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !doc.fullscreenElement && !doc.webkitFullscreenElement) {
        setVideoFullscreen(false);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      if (!nativeFullscreen) document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [videoFullscreen]);

  useEffect(() => { isHostRef.current = isHost; }, [isHost]);
  const speakerOrder = useMemo(
    () => (stream ? liveSpeakerOrder(stream.creator.id, (stream.coHosts ?? []).map((c) => c.id)) : []),
    [stream],
  );
  useEffect(() => { speakerOrderRef.current = speakerOrder; }, [speakerOrder]);
  // 通話音声を配信に入れる（配信者のみ）。通話の相手の声だけをミックスして
  // 「xcord-call」音声トラックとして publish する。自分のマイクは別トラックで送るので混ぜない。
  const callPeerSources = useMemo(
    () => voiceCall.peers.filter(p => p.canSpeak !== false).map(p => ({ id: p.socketId, stream: p.stream })),
    [voiceCall.peers],
  );
  const callMixActive = callMixOn && connected && isHost && voiceCall.joined;
  useEffect(() => {
    const room = roomRef.current;
    if (!callMixActive || !room) return;
    const mixer = mixerRef.current ?? new CallAudioMixer();
    mixerRef.current = mixer;
    const track = mixer.ensure();
    if (!track) { setError("このブラウザでは通話音声のミックスに対応していません。"); setCallMixOn(false); return; }
    let cancelled = false;
    if (!callPubRef.current && !callPublishingRef.current) {
      callPublishingRef.current = true;
      room.localParticipant.publishTrack(track, { name: "xcord-call", source: Track.Source.Unknown, dtx: false, red: true, audioPreset: AudioPresets.musicHighQualityStereo })
        .then(pub => { if (cancelled) { void room.localParticipant.unpublishTrack(track, false).catch(() => undefined); } else callPubRef.current = pub; })
        .catch(() => { if (!cancelled) { setError("通話音声を配信に流せませんでした。"); setCallMixOn(false); } })
        .finally(() => { callPublishingRef.current = false; });
    }
    return () => {
      cancelled = true;
      const pub = callPubRef.current;
      callPubRef.current = null;
      if (pub) void room.localParticipant.unpublishTrack(track, false).catch(() => undefined);
      mixer.dispose();
      mixerRef.current = null;
    };
  }, [callMixActive]);
  useEffect(() => {
    if (!callMixActive) return;
    mixerRef.current?.sync(callPeerSources);
    mixerRef.current?.setVolume(callMixVolume);
  }, [callMixActive, callPeerSources, callMixVolume]);

  // 配信者・共同配信者は接続したら字幕を自動で開始する（従来は毎回ボタンを押さないと
  // 字幕が一切出ず、「字幕がない」と見えていた）。字幕既定OFFの配信では自動開始しない。
  const captionsDefaultOn = stream?.captionsDefault !== false;
  // OBS配信中、配信者がページを開いただけで字幕が始まるよう自動接続する
  // （カメラ・マイクはpublishしない監視接続）。未接続のままでは字幕が一切出なかった。
  useEffect(() => {
    if (!isHost || connected || busy || autoJoinAttemptedRef.current) return;
    if (!stream || (stream.status !== "live" && stream.status !== "starting")) return;
    autoJoinAttemptedRef.current = true;
    void joinRef.current("obs");
  }, [isHost, connected, busy, stream]);
  useEffect(() => {
    if (!connected || !canBroadcast || !captionsDefaultOn || captionAutoStartedRef.current) return;
    if (!((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition)) { setCaptionStatus("unsupported"); return; }
    captionAutoStartedRef.current = true;
    void toggleCaptionsRef.current();
  }, [connected, canBroadcast, captionsDefaultOn]);
  // タブが表に戻った・回線が戻った瞬間に字幕認識を前倒し再試行する。
  // バックグラウンドではタイマーが間引かれ、再開待ちのまま止まって見える。
  useEffect(() => {
    const poke = () => { if (captionIntentRef.current) captionControllerRef.current?.poke(); };
    const onVisible = () => { if (document.visibilityState === "visible") poke(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", poke);
    window.addEventListener("online", poke);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", poke);
      window.removeEventListener("online", poke);
    };
  }, []);
  const speakerNames = useMemo(() => {
    const names: Record<string, string> = {};
    if (stream) {
      names[stream.creator.id] = stream.creator.displayName || stream.creator.username;
      for (const c of stream.coHosts ?? []) names[c.id] = c.displayName || c.username;
    }
    return names;
  }, [stream]);
  useEffect(() => {
    followSoundOnRef.current = followSoundOn;
    window.localStorage.setItem("xcord-live-follow-sound", followSoundOn ? "on" : "off");
  }, [followSoundOn]);

  useEffect(() => {
    if (window.localStorage.getItem("xcord-live-follow-sound") === "off") setFollowSoundOn(false);
    const savedPreset = window.localStorage.getItem("xcord-live-obs-preset");
    if (savedPreset === "high" || savedPreset === "balanced" || savedPreset === "light") setObsPreset(savedPreset);
    const saved = window.localStorage.getItem("xcord-live-caption-size");
    if (saved && CAPTION_SIZES.some(s => s.id === saved)) setCaptionSize(saved as CaptionSizeId);
    const savedQuality = window.localStorage.getItem("xcord-live-quality");
    if (isLiveQualityId(savedQuality)) { setQuality(savedQuality); qualityRef.current = savedQuality; }
    qualityLoadedRef.current = true;
  }, []);

  // 配信者本人・最近のチャット参加者・フォロー通知・現在のLiveKit参加者を
  // 字幕の固有名詞候補にする。新しいコメントや参加者が来たら認識中のヒントも更新する。
  useEffect(() => {
    const room = roomRef.current;
    const participantNames = room
      ? [...room.remoteParticipants.values()].map((participant) => participant.name)
      : [];
    const ownName = room?.localParticipant?.name;
    const names = normalizeCaptionNameHints([
      stream?.creator.displayName,
      stream?.creator.username,
      ownName,
      ...participantNames,
      ...messages.slice(-30).flatMap((message) => [message.user.displayName, message.user.username]),
      ...followEvents.slice(-12).flatMap((event) => [event.follower.displayName, event.follower.username]),
    ]);
    captionPreferredTermsRef.current = names;

    // phrases は認識開始時に付ける（実験的APIのため、失敗したら phrases 無しで再試行する）。
    // ここでは補助語彙の件数だけ更新する。
    const allTerms = normalizeCaptionNameHints([
      ...names,
      stream?.title,
      stream?.category,
      ...(stream?.tags || []),
    ]);
    setCaptionHintCount(buildCaptionRecognitionHints(allTerms, 260).length);
  }, [stream, messages, followEvents, connected]);

  // コメントは下に張り付いているときだけ自動スクロール（読み返し中は邪魔しない）
  useEffect(() => {
    const el = chatScrollRef.current;
    if (el && chatPinnedRef.current) el.scrollTop = el.scrollHeight;
  }, [messages, followEvents]);

  // 話者ごとに重複除去・途中字幕の安定化を行う。自分の認識結果は従来の
  // lastCaption*Ref にも反映する（候補選択の文脈に使うため）。
  const showCaption = useCallback((speakerId: string, name: string, finalText: string, interimText: string) => {
    const key = captionSpeakerKey(speakerId);
    const mem = speakerTextRef.current.get(key) ?? { final: "", interim: "" };
    const dedupedFinal = finalText ? dedupeCaptionOverlap(mem.final, finalText) : "";
    if (dedupedFinal) mem.final = (mem.final + dedupedFinal).slice(-160);
    // interim が空のパケットは「途中字幕は終わった」意味。直前の途中字幕を
    // 残すと、確定字幕の下に古い途中字幕が張り付いて見える。
    const stableInterim = interimText ? stabilizeInterim(mem.interim, interimText) : "";
    mem.interim = stableInterim;
    speakerTextRef.current.set(key, mem);
    if (key === captionSpeakerKey(roomRef.current?.localParticipant.identity ?? "")) {
      lastCaptionFinalRef.current = mem.final;
      lastCaptionInterimRef.current = mem.interim;
    }
    showCaptionSnapshot(key, name, dedupedFinal, stableInterim);
  }, []);

  const playFollowSound = useCallback(() => {
    if (!followSoundOnRef.current) return;
    try {
      const Ctor = window.AudioContext || (window as any).webkitAudioContext;
      if (!Ctor) return;
      const ctx = followAudioRef.current ?? new Ctor();
      followAudioRef.current = ctx;
      void ctx.resume().catch(() => undefined);
      // 短く静かな2音（うるさくならない音量）。
      [880, 1318].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const start = ctx.currentTime + i * 0.12;
        osc.type = "sine";
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(0.06, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.22);
        osc.connect(gain).connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.25);
      });
    } catch { /* 音が出なくても通知表示は続ける */ }
  }, []);

  // 配信中フォロー通知（2026-12-15）。配信者本人は user 部屋から、
  // 視聴者は live 部屋から同じイベントを受ける。表示は配信者だけ
  // 大きなバナー＋音、視聴者はコメント欄のシステム行のみ。
  useEffect(() => {
    const socket = getSocket();
    const joinLive = () => socket.emit("join:live", streamId);
    const onFollow = (event: FollowEvent) => {
      if (!event || event.streamId !== streamId || !event.follower?.id) return;
      if (seenFollowEventIdsRef.current.has(event.id)) return;
      seenFollowEventIdsRef.current.add(event.id);
      setFollowEvents(prev => [...prev, event].slice(-30));
      if (typeof event.followerCount === "number") {
        setStream(prev => prev ? { ...prev, followerCount: event.followerCount } : prev);
      }
      if (isHostRef.current) {
        setFollowAlertQueue(prev => [...prev, event].slice(-10));
        playFollowSound();
        // ブラウザ通知は許可済みのときだけ補助的に使う（許可は求めない）。
        try {
          if (document.hidden && "Notification" in window && Notification.permission === "granted") {
            new Notification(`${event.follower.displayName || event.follower.username}さんがフォローしました`, {
              body: "配信中に新しいフォロワーが増えました",
              tag: `live-follow-${streamId}`,
            });
          }
        } catch { /* noop */ }
      }
    };
    joinLive();
    socket.on("connect", joinLive);
    socket.on("live:follow", onFollow);
    return () => {
      socket.off("connect", joinLive);
      socket.off("live:follow", onFollow);
      socket.emit("leave:live", streamId);
    };
  }, [streamId, playFollowSound]);

  // フォロー通知バナーは1件ずつ6秒表示して次へ（複数来ても見失わない）。
  useEffect(() => {
    if (followAlertQueue.length === 0) return;
    const timer = window.setTimeout(() => {
      setFollowAlertQueue(prev => prev.slice(1));
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [followAlertQueue]);

  // 読み込みが長引いたら再試行ボタンを出す（固まった画面に見せない）。
  useEffect(() => {
    if (stream) { setLoadSlow(false); return; }
    const timer = window.setTimeout(() => setLoadSlow(true), 8000);
    return () => window.clearTimeout(timer);
  }, [stream]);

  const applyQualityToPublication = useCallback((pub: RemoteTrackPublication, selected: LiveQualityId, identity = "", isTopTrack = true) => {
    try {
      // 全映像が画面いっぱいに重なる表示なので、最前面以外は受信自体を止める。
      // 見えていない映像のデコード（最大19Mbps級）が重さと遅延の原因だった。
      if (!isTopTrack && !(isHostRef.current && identity.endsWith(":obs"))) { pub.setEnabled(false); return; }
      // 配信者本人のタブは、OBSと同じPCで自分の1080p60映像をデコードしてしまい、
      // 配信が進むほどPCが重くなる原因になる。既定ではOBS映像の受信を止め、
      // モニターONのときだけ 360p/30fps の軽い映像を受ける。
      if (isHostRef.current && identity.endsWith(":obs")) {
        if (!hostMonitorRef.current) { pub.setEnabled(false); return; }
        pub.setEnabled(true);
        pub.setVideoDimensions({ width: 640, height: 360 });
        pub.setVideoFPS(30);
        return;
      }
      if (isHostRef.current && !identity.endsWith(":obs")) {
        // 配信者タブでは共同配信者の映像を軽量に保つ（OBS+ゲームと同じPCのため）
        pub.setEnabled(true);
        pub.setVideoDimensions({ width: 640, height: 360 });
        pub.setVideoFPS(30);
        return;
      }
      if (selected === "audio") {
        // 音声のみ: 映像データ自体を止めて帯域とCPUを下げる。
        pub.setEnabled(false);
        return;
      }
      pub.setEnabled(true);
      const height = liveQualityHeight(selected);
      if (height) {
        pub.setVideoDimensions(manualQualityDimensions(height));
      } else {
        const el = videoRef.current;
        // 自動はCSS上の見た目サイズではなく最大2倍のピクセル密度で要求する。
        // 例: 506px高のプレイヤーでも1080pレイヤーを要求し、回線が厳しい時だけ
        // LiveKitのAdaptive Stream / congestion controlに下げてもらう。
        // ただし 2G/3G やデータ通信節約 (saveData) の環境では上限を 360p にする。
        const connection = (navigator as Navigator & {
          connection?: { saveData?: boolean; effectiveType?: string | null };
        }).connection;
        const containerHeight = el?.clientHeight || 720;
        const targetHeight = isConstrainedNetwork(connection) ? Math.min(containerHeight, 360) : containerHeight;
        pub.setVideoDimensions(autoQualityDimensions(
          el?.clientWidth || 1280,
          targetHeight,
          window.devicePixelRatio || 1,
        ));
      }
      pub.setVideoFPS(60); // OBS 1080p60入力を視聴側で潰さない
    } catch { /* 画質指定に失敗しても視聴は続ける */ }
  }, []);

  const applyQualityToAll = useCallback((selected: LiveQualityId) => {
    const entries = [...remoteVideoPubsRef.current.values()];
    const zOf = (pub: RemoteTrackPublication, identity: string) =>
      identity.endsWith(":obs") ? 10 : pub.source === Track.Source.ScreenShare ? 30 : pub.source === Track.Source.Camera ? 20 : 15;
    const visible = entries.filter(({ pub }) => !pub.isMuted);
    const topZ = visible.length ? Math.max(...visible.map(({ pub, identity }) => zOf(pub, identity))) : -1;
    let topSid = "";
    for (const { pub, identity } of visible) if (zOf(pub, identity) === topZ) { topSid = pub.trackSid; break; }
    entries.forEach(({ pub, identity }) => applyQualityToPublication(pub, selected, identity, pub.trackSid === topSid));
  }, [applyQualityToPublication]);

  const refreshRemoteVideoInfo = useCallback(() => {
    const pubs = [...remoteVideoPubsRef.current.values()];
    setHasRemoteVideo(pubs.length > 0);
    const heights = pubs.map(({ pub }) => pub.dimensions?.height || 0).filter(h => h > 0);
    setRemoteMaxHeight(heights.length ? Math.max(...heights) : null);
  }, []);

  const registerRemotePublication = useCallback((pub: RemoteTrackPublication, identity: string) => {
    if (pub.kind !== Track.Kind.Video) return;
    remoteVideoPubsRef.current.set(pub.trackSid, { pub, identity });
    refreshRemoteVideoInfo();
    applyQualityToAll(qualityRef.current);
  }, [applyQualityToAll, refreshRemoteVideoInfo]);

  useEffect(() => {
    qualityRef.current = quality;
    if (qualityLoadedRef.current) window.localStorage.setItem("xcord-live-quality", quality);
    applyQualityToAll(quality);
    if (quality === "audio") setEffectiveQuality("音声のみ");
  }, [quality, applyQualityToAll]);

  useEffect(() => {
    hostMonitorRef.current = hostMonitor;
    applyQualityToAll(qualityRef.current);
  }, [hostMonitor, applyQualityToAll]);

  // 自動画質は表示領域の大きさに追従する（全画面化・リサイズ含む）。
  useEffect(() => {
    const el = videoRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let timer: number | null = null;
    const observer = new ResizeObserver(() => {
      if (qualityRef.current !== "auto") return;
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => applyQualityToAll("auto"), 250);
    });
    observer.observe(el);
    return () => { observer.disconnect(); if (timer) window.clearTimeout(timer); };
  }, [applyQualityToAll, stream?.id]);

  // 実効画質（受信している解像度とfps）を小さく表示する。
  useEffect(() => {
    if (!connected || quality === "audio") return;
    let alive = true;
    const update = async () => {
      const pubs = [...remoteVideoPubsRef.current.values()].map(v => v.pub);
      const pub = pubs.find(p => p.source === Track.Source.ScreenShare) || pubs[0];
      const track = pub?.videoTrack as RemoteVideoTrack | undefined;
      if (!pub || !track) return;
      try {
        const stats = await track.getReceiverStats();
        if (!alive || !stats) return;
        const nowMs = Date.now();
        const prev = statsPrevRef.current;
        let fps: number | null = null;
        if (prev && prev.sid === pub.trackSid && nowMs > prev.at) {
          fps = ((stats.framesDecoded - prev.framesDecoded) * 1000) / (nowMs - prev.at);
        }
        statsPrevRef.current = { sid: pub.trackSid, framesDecoded: stats.framesDecoded, at: nowMs };
        const label = formatEffectiveQuality(stats.frameWidth, stats.frameHeight, fps);
        if (label) setEffectiveQuality(prevLabel => prevLabel === label ? prevLabel : label);
      } catch { /* 統計が取れない環境では表示しない */ }
    };
    void update();
    const timer = window.setInterval(() => { if (!document.hidden) void update(); }, 5000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [connected, quality, hasRemoteVideo]);


  // 映像ソースの重なり順と表示切替（2026-12-15 OBSへ戻れない不具合）。
  // LiveKitのカメラOFFはunpublishではなくmuteで、要素を消さないと
  // 止まったカメラ映像がOBS映像の上に残り続ける。muteされた映像は
  // 要素ごと隠し、下のOBS映像を見せる。要素は付けたまま残すので
  // 再度ONにしたとき（unmute）そのまま再表示できる。
  const videoLayerZ = useCallback((source: Track.Source, identity: string) => {
    // OBS(Ingress)の映像もsourceはCameraで届くため、identity判定を先にする。
    if (identity.endsWith(":obs")) return 10;
    if (source === Track.Source.ScreenShare) return 30;
    if (source === Track.Source.Camera) return 20;
    return 15;
  }, []);

  const setTrackElementMuted = useCallback((trackSid: string, muted: boolean) => {
    videoRef.current?.querySelectorAll<HTMLElement>("[data-live-track-sid]").forEach(el => {
      if (el.dataset.liveTrackSid !== trackSid) return;
      el.dataset.liveMuted = muted ? "1" : "0";
      if (el instanceof HTMLVideoElement) el.style.display = muted ? "none" : "";
    });
  }, []);

  const removeTrackElements = useCallback((match: (el: HTMLElement) => boolean) => {
    videoRef.current?.querySelectorAll<HTMLElement>("[data-live-track-sid]").forEach(el => {
      if (match(el)) el.remove();
    });
  }, []);

  const attachTrackElement = useCallback((track: { kind: string; source: Track.Source; attach: () => HTMLElement }, trackSid: string, identity: string, muted: boolean) => {
    const container = videoRef.current;
    if (!container) return;
    // 同じtrackの要素が既にあれば二重に付けない（音声の二重再生防止）。
    const existing = [...container.querySelectorAll<HTMLElement>("[data-live-track-sid]")]
      .find(el => el.dataset.liveTrackSid === trackSid);
    if (existing) { setTrackElementMuted(trackSid, muted); return; }
    const element = track.attach();
    element.dataset.liveTrackSid = trackSid;
    element.dataset.liveIdentity = identity;
    element.dataset.liveSource = track.source;
    element.className = track.kind === "video"
      ? "absolute inset-0 h-full w-full object-contain"
      : "sr-only";
    if (element instanceof HTMLVideoElement) {
      element.playsInline = true;
      element.muted = true;
      element.autoplay = true;
      element.style.zIndex = String(videoLayerZ(track.source, identity));
      element.style.display = muted ? "none" : "";
    }
    element.dataset.liveMuted = muted ? "1" : "0";
    container.appendChild(element);
    applyVolumeRef.current();
  }, [setTrackElementMuted, videoLayerZ]);

  const refreshObsPresent = useCallback((room: Room) => {
    let present = false;
    room.remoteParticipants.forEach(participant => {
      if (!participant.identity.endsWith(":obs")) return;
      participant.trackPublications.forEach(pub => {
        if (pub.kind === Track.Kind.Video) present = true;
      });
    });
    setObsPresent(present);
  }, []);

  const load = useCallback(async () => {
    const res = await fetch(`/api/live/rooms/${streamId}`, { cache: "no-store" });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "配信を取得できませんでした");
    const key = JSON.stringify(data);
    if (key !== pollStreamKeyRef.current) {
      pollStreamKeyRef.current = key;
      setStream(data);
    }
    setIsHost(Boolean(data.isHost));
    setIsCoHost(Boolean(data.isCoHost));
    if (!captionsDefaultAppliedRef.current) {
      captionsDefaultAppliedRef.current = true;
      if (data.captionsDefault === false) setCaptionsOn(false);
    }
    return data as Stream;
  }, [streamId]);

  const loadChat = useCallback(async () => {
    const res = await fetch(`/api/live/rooms/${streamId}/chat`, { cache: "no-store" });
    const data = await res.json();
    if (res.ok) {
      const messages = data.messages || [];
      const key = JSON.stringify(messages);
      if (key !== pollChatKeyRef.current) {
        pollChatKeyRef.current = key;
        setMessages(messages);
      }
    }
  }, [streamId]);

  useEffect(() => {
    let alive = true;
    // 開始前 (starting) のあいだは短い間隔で確認し、配信が始まったらすぐ「視聴する」を出す。
    let seenStatus = "";
    let lastRun = Date.now();
    void (async () => { try { const s = await load(); seenStatus = s.status; if (alive && s.status === "live") await loadChat(); } catch (e) { if (alive) setError(e instanceof Error ? e.message : "読み込みに失敗しました"); } })();
    // 状態（開始前→配信中→終了）・視聴者数・関連配信を定期的に合わせる。
    // 開いたまま放置しても「表示されない/終了後も残る」にならないようにする。
    const poll = window.setInterval(() => {
      if (document.hidden) return;
      if (Date.now() - lastRun < (seenStatus === "starting" ? 8_000 : 30_000)) return;
      lastRun = Date.now();
      void (async () => {
        try {
          const s = await load();
          seenStatus = s.status;
          if (alive && s.status === "live") await loadChat();
        } catch {
          // 終了済み配信は視聴者には404になる。画面も終了表示に合わせる。
          if (alive) setStream(prev => prev && prev.status !== "ended" ? { ...prev, status: "ended" } : prev);
        }
      })();
    }, 4000);
    return () => { alive = false; window.clearInterval(poll); clearCaptionSnapshot(); speakerTextRef.current.clear(); speakerSeqRef.current.clear(); captionControllerRef.current?.stop(); captionControllerRef.current = null; captionWorkerRef.current?.terminate(); captionWorkerRef.current = null; if (captionHeartbeatRef.current) window.clearInterval(captionHeartbeatRef.current); if (interimFlushTimerRef.current) window.clearTimeout(interimFlushTimerRef.current); if (rejoinTimerRef.current) { window.clearTimeout(rejoinTimerRef.current); rejoinTimerRef.current = null; } closeRoom(intentionalRef.current, roomRef.current); roomRef.current = null; };
  }, [load, loadChat]);

  // ネットワークの出入り: オフラインを知らせ、戻ったら待たずに再接続する。
  // タブが前面に戻ったときもチャット/状態をすぐ取り直す (バックグラウンド中は
  // 30秒ポーリングを止めているため、戻った直後に古い表示が残らないように)。
  useEffect(() => {
    const onOffline = () => { if (roomRef.current || rejoinTimerRef.current) setConnState("offline"); };
    const onOnline = () => {
      setConnState((cur) => (cur === "offline" ? "reconnecting" : cur));
      if (!roomRef.current && (rejoinTimerRef.current || rejoinAttemptRef.current > 0)) {
        rejoinAttemptRef.current = 0; setRejoinAttempt(0);
        if (rejoinTimerRef.current) { window.clearTimeout(rejoinTimerRef.current); rejoinTimerRef.current = null; }
        scheduleRejoinRef.current();
      } else if (roomRef.current) {
        // LiveKit 側が自力で戻す。戻らなければ Disconnected 経由で自動再接続に入る。
        window.setTimeout(() => setConnState((cur) => (cur === "reconnecting" && roomRef.current?.state === "connected" ? "ok" : cur)), 4000);
      }
    };
    const onVisible = () => {
      if (document.hidden) return;
      void load().then((st) => { if (st.status === "live") return loadChat(); }).catch(() => {});
    };
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load, loadChat]);

  // 音量・ミュートは端末に記憶し、新しく付いた音声要素にも適用する。
  useEffect(() => {
    try {
      const v = Number(window.localStorage.getItem("xcord-live-volume"));
      if (Number.isFinite(v) && window.localStorage.getItem("xcord-live-volume") !== null) setVolume(Math.min(1, Math.max(0, v)));
      if (window.localStorage.getItem("xcord-live-muted") === "1") setMuted(true);
    } catch { /* 保存できない環境では既定値 */ }
  }, []);
  const applyVolumeRef = useRef<() => void>(() => {});
  applyVolumeRef.current = () => {
    videoRef.current?.querySelectorAll<HTMLMediaElement>("audio").forEach((el) => {
      el.volume = volume;
      el.muted = muted;
    });
  };
  useEffect(() => {
    applyVolumeRef.current();
    try {
      window.localStorage.setItem("xcord-live-volume", String(volume));
      window.localStorage.setItem("xcord-live-muted", muted ? "1" : "0");
    } catch { /* ignore */ }
  }, [volume, muted, connected, hasRemoteVideo]);

  // ピクチャーインピクチャー: 今映っている映像 (重なり順が最上位) を小窓にする。
  const pipSupported = typeof document !== "undefined" && "pictureInPictureEnabled" in document && (document as Document & { pictureInPictureEnabled?: boolean }).pictureInPictureEnabled === true;
  async function togglePip() {
    try {
      if (document.pictureInPictureElement) { await document.exitPictureInPicture(); return; }
      const videos = [...(videoRef.current?.querySelectorAll<HTMLVideoElement>("video[data-live-track-sid]") ?? [])]
        .filter((v) => v.style.display !== "none" && v.readyState >= 2)
        .sort((a, b) => Number(b.style.zIndex || 0) - Number(a.style.zIndex || 0));
      if (!videos[0]) { setError("小窓にできる映像がまだありません"); return; }
      await videos[0].requestPictureInPicture();
    } catch { setError("この環境では小窓表示を開始できませんでした"); }
  }
  useEffect(() => {
    const on = () => setPipOn(true);
    const off = () => setPipOn(false);
    document.addEventListener("enterpictureinpicture", on);
    document.addEventListener("leavepictureinpicture", off);
    return () => { document.removeEventListener("enterpictureinpicture", on); document.removeEventListener("leavepictureinpicture", off); };
  }, []);

  // 統計オーバーレイ (視聴者向け): 解像度・fps・ビットレート・損失率・遅延。1秒ごと。
  useEffect(() => {
    if (!statsOpen || !connected) { statsBytesRef.current = null; setStatsText([]); return; }
    let alive = true;
    const tick = async () => {
      const pubs = [...remoteVideoPubsRef.current.values()].map(v => v.pub);
      const pub = pubs.find(p => p.source === Track.Source.ScreenShare) || pubs[0];
      const track = pub?.videoTrack as RemoteVideoTrack | undefined;
      if (!pub || !track) { if (alive) setStatsText(["映像を受信していません"]); return; }
      try {
        const st: any = await track.getReceiverStats();
        if (!alive || !st) return;
        const now = Date.now();
        const prev = statsBytesRef.current;
        const same = prev && prev.sid === pub.trackSid;
        const kbps = same ? bitrateKbps(prev.bytes, st.bytesReceived ?? 0, now - prev.at) : null;
        const loss = same ? packetLossPercent({ received: prev.recv, lost: prev.lost }, { received: st.packetsReceived ?? 0, lost: st.packetsLost ?? 0 }) : null;
        statsBytesRef.current = { sid: pub.trackSid, bytes: st.bytesReceived ?? 0, recv: st.packetsReceived ?? 0, lost: st.packetsLost ?? 0, at: now };
        const lines = [
          `解像度 ${st.frameWidth ?? "?"}×${st.frameHeight ?? "?"}${st.framesPerSecond ? `・${Math.round(st.framesPerSecond)}fps` : ""}`,
          `ビットレート ${kbps === null ? "計測中" : `${kbps} kbps`}`,
          `パケット損失 ${loss === null ? "計測中" : `${loss}%`}${typeof st.jitter === "number" ? `・ジッター ${Math.round(st.jitter * 1000)}ms` : ""}`,
          `コーデック ${st.mimeType ?? st.codecId ?? "不明"}`,
        ];
        setStatsText(lines);
      } catch { if (alive) setStatsText(["統計を取得できませんでした"]); }
    };
    void tick();
    const timer = window.setInterval(() => { void tick(); }, 1000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [statsOpen, connected, hasRemoteVideo]);

  // 切断後の自動再接続 (指数バックオフ)。成功すれば回数をリセット、
  // 上限まで失敗したら「接続が切れました」＋手動ボタンにする。
  function scheduleRejoin() {
    if (rejoinTimerRef.current) window.clearTimeout(rejoinTimerRef.current);
    const attempt = rejoinAttemptRef.current;
    const delay = liveRejoinDelay(attempt);
    if (delay === null) { setConnState("lost"); return; }
    rejoinTimerRef.current = window.setTimeout(async () => {
      rejoinTimerRef.current = null;
      if (navigator.onLine === false) { setConnState("offline"); return; }
      rejoinAttemptRef.current = attempt + 1; setRejoinAttempt(attempt + 1);
      setConnState("reconnecting");
      await joinRef.current(lastJoinModeRef.current);
      const r = roomRef.current;
      if (r && r.state === "connected") { rejoinAttemptRef.current = 0; setRejoinAttempt(0); setConnState("ok"); setError(""); }
      else scheduleRejoin();
    }, delay);
  }

  scheduleRejoinRef.current = scheduleRejoin;

  async function join(mode: "browser" | "obs" = "browser") {
    if (busy) return;
    lastJoinModeRef.current = mode;
    if (rejoinTimerRef.current) { window.clearTimeout(rejoinTimerRef.current); rejoinTimerRef.current = null; }
    setBusy(true); setError("");
    try {
      const tokenResponse = await fetch(`/api/live/rooms/${streamId}/token`, { method: "POST" });
      const tokenData = await tokenResponse.json();
      if (!tokenResponse.ok) throw new Error(tokenData.error || "配信に接続できませんでした");
      // 再接続時に古い映像要素が残って二重表示・固まった画面にならないようにする
      closeRoom(intentionalRef.current, roomRef.current); roomRef.current = null;
      videoRef.current?.querySelectorAll("video, audio").forEach(el => el.remove());
      const room = new Room({
        // 端末のDPRに合わせて必要な解像度を要求し、回線が厳しい場合は適応的に下げる。
        adaptiveStream: { pixelDensity: Math.min(1.25, window.devicePixelRatio || 1), pauseVideoInBackground: true },
        dynacast: true,
        videoCaptureDefaults: CAMERA_CAPTURE,
        // ブラウザマイクにも勝手なノイズキャンセル・自動音量調整をかけない
        // （LiveKit既定は両方ONで、こもった音になる）。エコー除去だけ残す。
        audioCaptureDefaults: {
          echoCancellation: true,
          noiseSuppression: false,
          autoGainControl: false,
        },
        publishDefaults: {
          simulcast: true,
          videoCodec: "h264",
          // DTX（無音圧縮）は声の頭が欠けてノイズキャンセル風になるため無効。
          dtx: false,
          red: true,
          audioPreset: AudioPresets.musicHighQualityStereo,
        },
      });
      roomRef.current = room;
      // --- 接続ライフサイクル ---
      const cleanupRemoteElements = () => {
        remoteVideoPubsRef.current.clear();
        removeTrackElements(() => true);
        setHasRemoteVideo(false);
      };
      // 一瞬の信号再接続で「再接続中」が出て消える誤表示を防ぐ（1.5秒続いたら出す）
      const showReconnecting = () => {
        if (roomRef.current !== room || reconnectBannerTimerRef.current) return;
        reconnectBannerTimerRef.current = window.setTimeout(() => {
          reconnectBannerTimerRef.current = null;
          if (roomRef.current === room && room.state !== "connected") setConnState("reconnecting");
        }, 1500);
      };
      room.on(RoomEvent.Reconnecting, showReconnecting);
      room.on(RoomEvent.SignalReconnecting, showReconnecting);
      room.on(RoomEvent.Reconnected, () => {
        if (roomRef.current !== room) return;
        if (reconnectBannerTimerRef.current) { window.clearTimeout(reconnectBannerTimerRef.current); reconnectBannerTimerRef.current = null; }
        setConnState("ok"); setConnNotice(null);
        // 字幕を使っていたら再接続後も続ける（認識が止まっていたら再開）
        if (captionIntentRef.current && !captionControllerRef.current?.active) void toggleCaptionsRef.current();
        rejoinAttemptRef.current = 0; setRejoinAttempt(0);
        // 戻った直後にチャットと配信状態を取り直す (切れていた間の取りこぼし対策)
        void load().then((st) => { if (st.status === "live") return loadChat(); }).catch(() => {});
      });
      room.on(RoomEvent.ConnectionQualityChanged, (quality, participant) => {
        if (roomRef.current !== room || participant !== room.localParticipant) return;
        setConnNotice(connectionQualityNotice(String(quality)));
      });
      room.on(RoomEvent.MediaDevicesError, () => {
        if (roomRef.current === room) setError("カメラ/マイクにアクセスできません。ブラウザの許可と接続を確認してください。");
      });
      room.on(RoomEvent.Disconnected, (reason) => {
        // 自分で切った / 入り直しで置き換えた Room は何もしない。
        if (intentionalRef.current.has(room) || roomRef.current !== room) return;
        roomRef.current = null;
        setConnected(false);
        cleanupRemoteElements();
        const name = reason === undefined ? undefined : DisconnectReason[reason];
        const autoMode = lastJoinModeRef.current;
        // 配信者のブラウザ配信は、自動で入り直すとカメラ/マイクを勝手に再取得してしまうので手動にする。
        const canAuto = shouldAutoRejoin(name) && !(isHostRef.current && autoMode === "browser");
        if (!canAuto) { setConnState("lost"); return; }
        setConnState("reconnecting");
        scheduleRejoin();
      });
      room.on(RoomEvent.TrackPublished, (publication, participant) => {
        registerRemotePublication(publication, participant.identity);
        refreshObsPresent(room);
      });
      room.on(RoomEvent.TrackSubscribed, (track, publication, participant) => {
        // 配信者タブで自分のOBS音声（遅延音）を受信・再生しない。回り込みと負荷防止。
        if (isHostRef.current && participant.identity.endsWith(":obs") && track.kind === "audio") {
          publication.setSubscribed(false);
          return;
        }
        // LiveKit receiverのジッターバッファを短く保ち、音声・映像の遅延を抑える。
        setLivePlayoutDelay(track);
        registerRemotePublication(publication, participant.identity);
        attachTrackElement(track, publication.trackSid, participant.identity, publication.isMuted);
        refreshObsPresent(room);
      });
      room.on(RoomEvent.TrackUnpublished, (publication) => {
        remoteVideoPubsRef.current.delete(publication.trackSid);
        removeTrackElements(el => el.dataset.liveTrackSid === publication.trackSid);
        refreshRemoteVideoInfo();
        refreshObsPresent(room);
      });
      room.on(RoomEvent.LocalTrackPublished, (publication) => {
        const track = publication.track;
        // Do not play the host's microphone back locally; attach only camera or shared screen.
        if (!track || track.kind !== "video" || !videoRef.current) return;
        attachTrackElement(track, publication.trackSid, room.localParticipant.identity, publication.isMuted);
      });
      // カメラOFFはmuteであり要素は残る。隠さないと止まった映像が
      // OBSの上に残るため、配信者・視聴者どちらでもmuteで隠し、
      // unmuteで戻す。デバイス切断等でmuteされた場合も同じ経路。
      room.on(RoomEvent.TrackMuted, (publication, participant) => {
        setTrackElementMuted(publication.trackSid, true);
        applyQualityToAll(qualityRef.current);
        if (participant.isLocal) {
          if (publication.source === Track.Source.Camera) setCameraOn(false);
          if (publication.source === Track.Source.ScreenShare) setScreenShareOn(false);
          if (publication.source === Track.Source.Microphone) setMicOn(false);
        }
      });
      room.on(RoomEvent.TrackUnmuted, (publication, participant) => {
        setTrackElementMuted(publication.trackSid, false);
        applyQualityToAll(qualityRef.current);
        if (participant.isLocal) {
          if (publication.source === Track.Source.Camera) setCameraOn(true);
          if (publication.source === Track.Source.ScreenShare) setScreenShareOn(true);
          if (publication.source === Track.Source.Microphone) setMicOn(true);
        }
      });
      room.on(RoomEvent.TrackUnsubscribed, (track, publication) => {
        track.detach().forEach(element => element.remove());
        removeTrackElements(el => el.dataset.liveTrackSid === publication.trackSid);
      });
      room.on(RoomEvent.LocalTrackUnpublished, (publication) => {
        publication.track?.detach().forEach(element => element.remove());
        removeTrackElements(el => el.dataset.liveTrackSid === publication.trackSid);
        if (publication.source === Track.Source.ScreenShare) setScreenShareOn(false);
        if (publication.source === Track.Source.Camera) setCameraOn(false);
        if (publication.source === Track.Source.Microphone) setMicOn(false);
      });
      room.on(RoomEvent.DataReceived, (payload, participant) => {
        try {
          const event = JSON.parse(new TextDecoder().decode(payload));
          if (event.type === "chat" && event.message?.deleted) setMessages(prev => prev.filter(m => m.id !== event.message.id));
          else if (event.type === "chat" && event.message) setMessages(prev => prev.some(m => m.id === event.message.id) ? prev : [...prev, event.message].slice(-100));
          if (event.type === "delete" && event.messageId) setMessages(prev => prev.filter(m => m.id !== event.messageId));
          if (event.type === "pin") setStream(prev => prev ? { ...prev, pinnedMessage: event.message } : prev);
          if (event.type === "settings" && event.settings) setStream(prev => prev ? { ...prev, ...event.settings } : prev);
          if (event.type === "like" && typeof event.likeCount === "number") setStream(prev => prev ? { ...prev, likeCount: event.likeCount } : prev);
          if (event.type === "caption") {
            // 話者は送信者の identity で決める（パケット内の自己申告は信用しない）。
            // 配信者・共同配信者以外からの字幕は捨てる。
            if (!participant) return;
            const speakerId = captionSpeakerKey(participant.identity);
            if (!speakerOrderRef.current.includes(speakerId)) return;
            // 順序が入れ替わった古い字幕は捨てる（seq は話者ごとに独立）
            const seq = typeof event.seq === "number" ? event.seq : 0;
            // 配信者がリロードするとseqが0に戻る。セッションが変わったら破棄判定をリセット
            const session = typeof event.session === "string" ? event.session : "";
            if (session && speakerSessionRef.current.get(speakerId) !== session) {
              speakerSessionRef.current.set(speakerId, session);
              speakerSeqRef.current.delete(speakerId);
            }
            const lastSeq = speakerSeqRef.current.get(speakerId) ?? 0;
            if (seq && seq < lastSeq) return;
            if (seq) speakerSeqRef.current.set(speakerId, seq);
            const finalText = typeof event.final === "string" ? event.final.slice(0, 200) : (typeof event.text === "string" ? event.text.slice(0, 200) : "");
            const interimText = typeof event.interim === "string" ? event.interim.slice(0, 200) : "";
            showCaption(speakerId, participant.name || "", finalText, interimText);
          }
        } catch { /* ignore malformed realtime packet */ }
      });
      const recountViewers = () => setStream(s => {
        if (!s) return s;
        const hostId = s.creator.id;
        const coIds = (s.coHosts ?? []).map(c => c.id);
        const remotes = [...room.remoteParticipants.values()].filter(p => p.identity !== hostId && p.identity !== `${hostId}:obs` && !coIds.includes(p.identity)).length;
        // 自分が視聴者なら自分の分を足す（remoteParticipants には自分が入らない）
        return { ...s, viewerCount: remotes + (isHost || isCoHost ? 0 : 1) };
      });
      room.on(RoomEvent.ParticipantConnected, () => { recountViewers(); refreshObsPresent(room); });
      room.on(RoomEvent.ParticipantDisconnected, (participant) => {
        recountViewers();
        remoteVideoPubsRef.current.forEach((value, sid) => {
          if (value.identity === participant.identity) remoteVideoPubsRef.current.delete(sid);
        });
        removeTrackElements(el => el.dataset.liveIdentity === participant.identity);
        refreshRemoteVideoInfo();
        refreshObsPresent(room);
      });
      await room.connect(tokenData.url, tokenData.token);
      room.remoteParticipants.forEach(participant => {
        participant.trackPublications.forEach(publication => {
          setLivePlayoutDelay(publication.track);
          registerRemotePublication(publication, participant.identity);
        });
      });
      refreshObsPresent(room);
      setConnected(true);
      setConnState("ok"); setConnNotice(null);
      if (isHost && mode === "browser") {
        // Camera/mic denial must not kill the stream: fall back step by step.
        let cam = false, mic = false; const notes: string[] = [];
        try {
          try { await room.localParticipant.setCameraEnabled(true, cameraCapture(), CAMERA_PUBLISH); }
          catch { await room.localParticipant.setCameraEnabled(true, CAMERA_CAPTURE_FALLBACK, CAMERA_PUBLISH); }
          cam = true;
        } catch { notes.push("カメラを使えませんでした"); }
        // 2026-12-15 外部マイク対応: 保存済みマイク選択で開始し、
        // 抜去等で失敗したら既定マイクへ落とす。
        try {
          const savedMic = getCallDeviceId("audioinput");
          try {
            await room.localParticipant.setMicrophoneEnabled(true, savedMic ? { deviceId: { exact: savedMic } } : undefined);
          } catch (e) {
            if (!savedMic) throw e;
            setCallDeviceId("audioinput", null);
            await room.localParticipant.setMicrophoneEnabled(true);
            notes.push("選んでいたマイクが使えなかったので既定マイクにしました");
          }
          mic = true;
        } catch { notes.push("マイクを使えませんでした"); }
        setCameraOn(cam); setMicOn(mic);
        if (notes.length) setError(`${notes.join("・")}。画面共有やOBS配信はそのまま使えます。カメラ/マイクの許可を確認してください。`);
        // 通信の一瞬の失敗・混雑 (429/5xx) で starting のまま取り残され「他の人に見えない」配信に
        // ならないよう、一時的な失敗は間隔を空けて数回やり直す。4xx の明確な拒否は即エラー。
        let statusResponse: Response | null = null;
        let statusData: { error?: string } = {};
        for (let attempt = 0; attempt < 4; attempt++) {
          try {
            statusResponse = await fetch(`/api/live/rooms/${streamId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: "live" }) });
            statusData = await statusResponse.json().catch(() => ({}));
            const retryable = statusResponse.status === 429 || statusResponse.status >= 500;
            if (statusResponse.ok || !retryable) break;
          } catch { statusResponse = null; }
          await new Promise((resolve) => window.setTimeout(resolve, 800 * (attempt + 1)));
        }
        if (!statusResponse || !statusResponse.ok) throw new Error(statusData.error || "配信を開始できませんでした。通信状況を確認してもう一度お試しください");
        setStream(s => s ? { ...s, status: "live" } : s);
      }
      if (isCoHost && !isHost) {
        // 共同配信者: マイクだけ開始（カメラ・配信状態の変更は配信者のみ）
        try {
          const savedMic = getCallDeviceId("audioinput");
          try { await room.localParticipant.setMicrophoneEnabled(true, savedMic ? { deviceId: { exact: savedMic } } : undefined); }
          catch (e) { if (!savedMic) throw e; setCallDeviceId("audioinput", null); await room.localParticipant.setMicrophoneEnabled(true); }
          setMicOn(true);
        } catch { setError("マイクを使えませんでした。ブラウザのマイク許可を確認してください。"); }
      }
      if (!isHost) { try { await room.startAudio(); } catch { /* button remains */ } }
    } catch (e) { closeRoom(intentionalRef.current, roomRef.current); roomRef.current = null; setConnected(false); setError(e instanceof Error ? e.message : "接続に失敗しました"); }
    finally { setBusy(false); }
  }

  joinRef.current = join;

  // カメラON/OFF。OFFはmuteなので、イベント待ちにせず要素を即座に
  // 隠してOBS映像へ戻す。ONで要素が無ければ付け直す。
  async function toggleCamera() {
    const room = roomRef.current;
    if (!room) return;
    const next = !cameraOn;
    try {
      if (next) {
        try { await room.localParticipant.setCameraEnabled(true, cameraCapture(), CAMERA_PUBLISH); }
        catch { await room.localParticipant.setCameraEnabled(true, CAMERA_CAPTURE_FALLBACK, CAMERA_PUBLISH); }
        const pub = room.localParticipant.getTrackPublication(Track.Source.Camera);
        if (pub?.track) attachTrackElement(pub.track, pub.trackSid, room.localParticipant.identity, pub.isMuted);
        if (pub) setTrackElementMuted(pub.trackSid, false);
      } else {
        await room.localParticipant.setCameraEnabled(false);
        const pub = room.localParticipant.getTrackPublication(Track.Source.Camera);
        if (pub) setTrackElementMuted(pub.trackSid, true);
      }
      setCameraOn(next);
      setError("");
    } catch { setError("カメラを使えませんでした。OBS映像はそのまま出ています。"); }
  }

  // カメラ・画面共有を止めてOBS映像へ戻す。マイクとOBS音声は触らない。
  async function returnToObs() {
    const room = roomRef.current;
    if (!room) return;
    try {
      if (screenShareOn) {
        await room.localParticipant.setScreenShareEnabled(false);
        const pub = room.localParticipant.getTrackPublication(Track.Source.ScreenShare);
        if (pub) setTrackElementMuted(pub.trackSid, true);
        setScreenShareOn(false);
      }
      if (cameraOn) {
        await room.localParticipant.setCameraEnabled(false);
        const pub = room.localParticipant.getTrackPublication(Track.Source.Camera);
        if (pub) setTrackElementMuted(pub.trackSid, true);
        setCameraOn(false);
      }
      setError("");
    } catch { setError("OBS映像へ戻せませんでした。カメラをもう一度OFFにしてみてください。"); }
  }

  async function fetchObsKey(regenerate = false) {
    setObsBusy(true); setError("");
    try {
      const res = await fetch(`/api/live/rooms/${streamId}/ingress`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ regenerate, preset: obsPreset || undefined }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "OBS用配信キーを発行できませんでした");
      setObs({ url: data.url, streamKey: data.streamKey });
      if (data.presetApplied === false) setError("OBSが配信中のため、画質・音質設定は反映できませんでした。OBSの配信を止めてから、もう一度「OBS接続情報を取得」を押してください（キーの再発行は不要です）。");
    } catch (e) { setError(e instanceof Error ? e.message : "OBS用配信キーを発行できませんでした"); }
    finally { setObsBusy(false); }
  }

  function publishCaption(finalText: string, interimText: string, reliable: boolean) {
    const seq = ++captionSeqRef.current;
    const payload = new TextEncoder().encode(JSON.stringify({ type: "caption", final: finalText, interim: interimText, seq, session: captionSessionRef.current }));
    void roomRef.current?.localParticipant.publishData(payload, { reliable, topic: "xcord-live-caption" }).catch(() => undefined);
  }

  function stopCaptions() {
    captionIntentRef.current = false;
    captionControllerRef.current?.stop();
    captionControllerRef.current = null;
    captionWorkerRef.current?.terminate();
    captionWorkerRef.current = null;
    if (captionHeartbeatRef.current) { window.clearInterval(captionHeartbeatRef.current); captionHeartbeatRef.current = null; }
    if (interimFlushTimerRef.current) { window.clearTimeout(interimFlushTimerRef.current); interimFlushTimerRef.current = null; }
    pendingInterimRef.current = "";
    setCaptioning(false); setCaptionHintCount(0); setCaptionStatus("off"); lastCaptionInterimRef.current = "";
    clearCaptionInterim(captionSpeakerKey(roomRef.current?.localParticipant.identity ?? ""));
    // 視聴者側に残った途中字幕も消す。確定字幕は表示時間が終わるまで残す。
    publishCaption("", "", true);
  }

  async function toggleCaptions() {
    captionAutoStartedRef.current = true; // 手動操作後は自動開始しない
    if (captioning || captionControllerRef.current?.active) { stopCaptions(); return; }
    if (captionStartingRef.current) return; // 接続待ち中の二重開始を防ぐ
    const Ctor = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!Ctor) {
      setCaptionStatus("unsupported");
      setError("このブラウザは音声認識（リアルタイム字幕）に対応していません。Chromeで開いてください。");
      return;
    }
    captionStartingRef.current = true;
    try {
      // OBS配信でも字幕を出せるよう、未接続なら字幕送信用に接続する
      if (!roomRef.current) await join("obs");
      if (!roomRef.current) { setError("字幕を送るための接続ができませんでした。先に配信へ接続してください。"); return; }
      const selfId = () => captionSpeakerKey(roomRef.current?.localParticipant.identity ?? "");
      const selfName = () => roomRef.current?.localParticipant.name || "";
      const room = roomRef.current;
      const participantNames = room
        ? [...room.remoteParticipants.values()].map((participant) => participant.name)
        : [];
      const preferredNames = normalizeCaptionNameHints([
        stream?.creator.displayName,
        stream?.creator.username,
        room?.localParticipant?.name,
        ...participantNames,
        ...messages.slice(-30).flatMap((message) => [message.user.displayName, message.user.username]),
        ...followEvents.slice(-12).flatMap((event) => [event.follower.displayName, event.follower.username]),
      ]);
      captionPreferredTermsRef.current = preferredNames;
      const contextualTerms = normalizeCaptionNameHints([
        ...preferredNames,
        stream?.title,
        stream?.category,
        ...(stream?.tags || []),
      ]);
      const recognitionHints = buildCaptionRecognitionHints(contextualTerms, 260);
      setCaptionHintCount(recognitionHints.length);
      const PhraseCtor = (window as any).SpeechRecognitionPhrase;

      // 再開タイマーは Worker で回す。配信中はゲーム画面に切り替えて
      // xcord のタブが裏に回ることが多く、メインスレッドのタイマーは
      // 強く間引かれて再開が何十秒も遅れ、字幕が止まって見える。
      let captionTimers: { setTimer: (fn: () => void, ms: number) => number; clearTimer: (id: number) => void } | undefined;
      try {
        const workerSrc = "const t=new Map();onmessage=(e)=>{const d=e.data;if(d.cancel){clearTimeout(t.get(d.cancel));t.delete(d.cancel);return;}t.set(d.id,setTimeout(()=>{t.delete(d.id);postMessage(d.id);},d.ms));};";
        const worker = new Worker(URL.createObjectURL(new Blob([workerSrc], { type: "text/javascript" })));
        captionWorkerRef.current = worker;
        let timerSeq = 0;
        const pending = new Map<number, () => void>();
        worker.onmessage = (e) => { const fn = pending.get(e.data as number); pending.delete(e.data as number); fn?.(); };
        captionTimers = {
          setTimer: (fn, ms) => { const id = ++timerSeq; pending.set(id, fn); worker.postMessage({ id, ms }); return id; },
          clearTimer: (id) => { pending.delete(id); worker.postMessage({ cancel: id }); },
        };
      } catch {
        captionTimers = undefined; // Worker が使えなければ通常タイマー
      }
      const controller = new CaptionRecognitionController({
        ...(captionTimers ?? {}),
        createRecognition: (usePhrases) => {
          const rec = new Ctor();
          rec.lang = "ja-JP"; rec.continuous = true; rec.interimResults = true; rec.maxAlternatives = 2;
          if (usePhrases && PhraseCtor && "phrases" in rec) {
            try {
              rec.phrases = recognitionHints.map((hint: { phrase: string; boost: number }) => new PhraseCtor(hint.phrase, hint.boost));
            } catch {
              // Web Speech contextual phrases非対応でも、候補再順位付けはそのまま動作する。
            }
          }
          return rec;
        },
        onStatus: (status) => { setCaptionStatus(status); },
        onGiveUp: (status, code) => {
          // ここに来るのはマイク許可なし・言語非対応など再試行で直らない
          // ものだけ。一時的エラーはコントローラが自動で再試行し続ける。
          captionIntentRef.current = false;
          captionWorkerRef.current?.terminate();
          captionWorkerRef.current = null;
          if (captionHeartbeatRef.current) { window.clearInterval(captionHeartbeatRef.current); captionHeartbeatRef.current = null; }
          setCaptioning(false);
          setCaptionStatus(status);
          setError(
            status === "blocked"
              ? "マイク許可がないため字幕を出せません。ブラウザのアドレスバーのマイク許可を確認して、「字幕を再開」を押してください。字幕はOSの既定マイクを使います。"
              : status === "unsupported"
                ? "このブラウザ・言語では音声認識が使えません。Chromeで開いて「字幕を再開」を押してください。"
                : `字幕の音声認識が止まりました（${code}）。「字幕を再開」を押してください。`,
          );
        },
        onResult: (ev: any) => {
          lastCaptionResultAtRef.current = Date.now();
          let finalRaw = ""; let interimRaw = ""; let confidence: number | undefined;
          let finalCount = 0;
          for (let i = ev.resultIndex; i < ev.results.length; i++) {
            const result = ev.results[i];
            // 信頼度だけでなく、既知用語・直前の文脈・ノイズらしさで候補を選ぶ
            const alternatives = Array.from({ length: result.length }, (_, j) => ({
              transcript: result[j].transcript as string,
              confidence: result[j].confidence as number | undefined,
            }));
            const best = chooseBestCaptionAlternative(
              alternatives,
              lastCaptionFinalRef.current,
              captionPreferredTermsRef.current,
            );
            if (result.isFinal) { finalRaw += best.transcript; confidence = best.confidence; finalCount++; }
            else interimRaw += best.transcript;
          }
          // 複数の確定結果を結合した場合、最後の断片の信頼度を文全体に適用しない。
          const cleanedFinal = cleanCaptionText(finalRaw, { final: true, confidence: finalCount === 1 ? confidence : undefined });
          const finalText = cleanedFinal ? dedupeCaptionOverlap(lastCaptionFinalRef.current, cleanedFinal) : "";
          // 確定が来て途中結果が無いときは途中字幕を消す（古い途中字幕を残さない）。
          const cleanedInterim = cleanCaptionText(interimRaw, { final: false });
          const interimText = cleanedInterim
            ? stabilizeInterim(lastCaptionInterimRef.current, cleanedInterim)
            : "";
          if (!finalText && !interimText) return;
          const interimChanged = interimText !== lastCaptionInterimRef.current;
          showCaption(selfId(), selfName(), finalText, interimText);
          if (finalText) {
            if (interimFlushTimerRef.current) { window.clearTimeout(interimFlushTimerRef.current); interimFlushTimerRef.current = null; }
            pendingInterimRef.current = "";
            lastInterimSentRef.current = Date.now();
            publishCaption(finalText, interimText, true);
          } else if (interimChanged) {
            // 途中結果は100ms間隔に間引くが、最後の1件は必ず送る
            // （間引きで落ちたまま次の結果が来ないと視聴側だけ古い字幕になる）。
            const now = Date.now();
            const wait = 100 - (now - lastInterimSentRef.current);
            if (wait <= 0) {
              lastInterimSentRef.current = now;
              publishCaption("", interimText, false);
            } else {
              pendingInterimRef.current = interimText;
              if (!interimFlushTimerRef.current) {
                interimFlushTimerRef.current = window.setTimeout(() => {
                  interimFlushTimerRef.current = null;
                  if (!captionIntentRef.current || !pendingInterimRef.current) return;
                  lastInterimSentRef.current = Date.now();
                  publishCaption("", pendingInterimRef.current, false);
                  pendingInterimRef.current = "";
                }, wait);
              }
            }
          }
        },
      });
      captionControllerRef.current = controller;
      captionIntentRef.current = true;
      setCaptioning(true);
      setError("");
      controller.start();
      // 表示中の途中字幕を定期再送する。発話の切れ目や認識の再開中でも
      // 視聴側で途中字幕が期限切れで消えたり点滅したりしないようにする。
      if (captionHeartbeatRef.current) window.clearInterval(captionHeartbeatRef.current);
      captionHeartbeatRef.current = window.setInterval(() => {
        if (!captionIntentRef.current) return;
        // 認識結果が6秒以上来ていなければ再送を止める（古い途中字幕を
        // 永久に張り付けない。視聴側の期限で自然に消える）。
        if (Date.now() - lastCaptionResultAtRef.current > 6000) return;
        const interim = lastCaptionInterimRef.current;
        if (interim) publishCaption("", interim, false);
      }, 1500);
    } finally {
      captionStartingRef.current = false;
    }
  }

  toggleCaptionsRef.current = toggleCaptions;

  // 外カメ/内カメの切替（配信中のカメラトラックを差し替える）。
  async function flipCamera() {
    const room = roomRef.current;
    if (!room || flipBusy) return;
    setFlipBusy(true);
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      const cams = all.filter(d => d.kind === "videoinput" && d.deviceId);
      const active = room.getActiveDevice("videoinput") || getCallDeviceId("videoinput");
      const next = nextCameraDeviceId(cams, active);
      if (!next) { setError("切り替えられるカメラが見つかりません。"); return; }
      await room.switchActiveDevice("videoinput", next);
      setCallDeviceId("videoinput", next);
      const label = cams.find(c => c.deviceId === next)?.label;
      setCameraFacingNote(cameraFacingText(cameraFacingFromLabel(label)));
      setError("");
    } catch { setError("カメラを切り替えられませんでした。カメラの許可と接続を確認してください。"); }
    finally { setFlipBusy(false); }
  }

  async function toggleMic() {
    const room = roomRef.current;
    if (!room) return;
    const next = !micOn;
    const savedMic = getCallDeviceId("audioinput");
    try {
      await room.localParticipant.setMicrophoneEnabled(next, next && savedMic ? { deviceId: { exact: savedMic } } : undefined);
      setMicOn(next);
    } catch { setError("マイクを切り替えられませんでした。ブラウザのマイク許可を確認してください。"); }
  }

  async function toggleVideoFullscreen() {
    const element = videoRef.current;
    if (!element) return;
    if (videoFullscreen) {
      const doc = document as Document & { webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => void };
      try {
        if (document.fullscreenElement && document.exitFullscreen) await document.exitFullscreen();
        else if (doc.webkitFullscreenElement && doc.webkitExitFullscreen) doc.webkitExitFullscreen();
        else setVideoFullscreen(false);
      } catch {
        setVideoFullscreen(false);
      }
      return;
    }

    try {
      const target = element as HTMLDivElement & { webkitRequestFullscreen?: () => void };
      if (element.requestFullscreen) {
        await element.requestFullscreen();
        return;
      }
      if (target.webkitRequestFullscreen) {
        target.webkitRequestFullscreen();
        return;
      }
    } catch {
      // Safariの制約などでネイティブFullscreenに失敗した場合はCSS方式へ。
    }
    setVideoFullscreen(true);
  }

  async function endStream() {
    setBusy(true);
    try {
      const response = await fetch(`/api/live/rooms/${streamId}`, { method: "DELETE" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "配信を終了できませんでした");
      closeRoom(intentionalRef.current, roomRef.current); roomRef.current = null; setConnected(false); setConnState("ok"); setObsPresent(false); setCameraOn(false); setScreenShareOn(false); setStream(s => s ? { ...s, status: "ended" } : s);
    } catch (e) { setError(e instanceof Error ? e.message : "配信を終了できませんでした"); }
    finally { setBusy(false); }
  }

  async function retryArchive() {
    if (archiveRetryBusy) return;
    setArchiveRetryBusy(true);
    try {
      const response = await fetch(`/api/live/rooms/${streamId}/archive/retry`, { method: "POST" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "アーカイブを再試行できませんでした");
      setStream(current => current ? { ...current, archiveStatus: data.archiveStatus, archiveError: data.archiveError } : current);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "アーカイブを再試行できませんでした");
    } finally {
      setArchiveRetryBusy(false);
    }
  }

  async function toggleLike() {
    if (likeBusy || !stream) return;
    setLikeBusy(true);
    const nextLiked = !stream.likedByMe;
    setStream(s => s ? { ...s, likedByMe: nextLiked, likeCount: Math.max(0, (s.likeCount || 0) + (nextLiked ? 1 : -1)) } : s);
    try {
      const res = await fetch(`/api/live/rooms/${streamId}/like`, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "いいねできませんでした");
      setStream(s => s ? { ...s, likedByMe: Boolean(data.liked), likeCount: data.likeCount } : s);
    } catch (e) {
      setStream(s => s ? { ...s, likedByMe: !nextLiked, likeCount: Math.max(0, (s.likeCount || 0) + (nextLiked ? -1 : 1)) } : s);
      setError(e instanceof Error ? e.message : "いいねできませんでした");
    } finally { setLikeBusy(false); }
  }

  async function toggleFollow() {
    if (followBusy || !stream || isHost) return;
    setFollowBusy(true);
    const next = !stream.isFollowingCreator;
    try {
      const res = await fetch(`/api/users/${encodeURIComponent(stream.creator.username)}/follow`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: next ? "follow" : "unfollow" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "フォローできませんでした");
      setStream(s => s ? {
        ...s, isFollowingCreator: next,
        followerCount: Math.max(0, (s.followerCount || 0) + (next ? 1 : -1)),
      } : s);
    } catch (e) { setError(e instanceof Error ? e.message : "フォローできませんでした"); }
    finally { setFollowBusy(false); }
  }

  function issueShareLink() {
    const url = `${window.location.origin}${stream?.sharePath || liveSharePath(streamId)}`;
    setShareUrl(url);
    return url;
  }

  async function shareStream() {
    const url = issueShareLink();
    try {
      if (navigator.share) { await navigator.share({ title: stream?.title || "ライブ配信", url }); return; }
      throw new Error("no-share");
    } catch {
      try {
        await navigator.clipboard.writeText(url);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2000);
      } catch { setError("リンクをコピーできませんでした"); }
    }
  }

  async function saveSettings(values: LiveSettingsValues) {
    setSettingsBusy(true); setError("");
    try {
      const res = await fetch(`/api/live/rooms/${streamId}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ settings: values }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "設定を保存できませんでした");
      setStream(s => s ? { ...s, ...data } : s);
      setSettingsOpen(false);
    } catch (e) { setError(e instanceof Error ? e.message : "設定を保存できませんでした"); }
    finally { setSettingsBusy(false); }
  }

  // スローモード中の待ち秒数 (視聴者のみ)。0 なら送れる。
  const [chatCooldown, setChatCooldown] = useState(0);
  useEffect(() => {
    if (chatCooldown <= 0) return;
    const t = window.setTimeout(() => setChatCooldown((n) => Math.max(0, n - 1)), 1000);
    return () => window.clearTimeout(t);
  }, [chatCooldown]);
  const chatSendingRef = useRef(false);

  async function sendChat(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = chat.trim();
    // 二重送信 (Enter連打) と待機中の送信を止める。
    if (!body || chatSendingRef.current || (chatCooldown > 0 && !isHost)) return;
    chatSendingRef.current = true;
    try {
      const res = await fetch(`/api/live/rooms/${streamId}/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: body }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 429 && typeof data.retryAfter === "number") setChatCooldown(data.retryAfter);
        setError(data.error || "コメントを送信できませんでした");
        return;
      }
      setMessages(prev => prev.some(m => m.id === data.message.id) ? prev : [...prev, data.message].slice(-100));
      setChat("");
      setError("");
      if (!isHost && (stream?.chatSlowModeSec ?? 0) > 0) setChatCooldown(stream?.chatSlowModeSec ?? 0);
    } catch {
      setError("コメントを送信できませんでした。通信を確認してください");
    } finally {
      chatSendingRef.current = false;
    }
  }

  async function changeSlowMode(sec: number) {
    try {
      const res = await fetch(`/api/live/rooms/${streamId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatSlowModeSec: sec }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "スローモードを変更できませんでした");
      setStream(s => s ? { ...s, chatSlowModeSec: sec } : s);
    } catch (e) { setError(e instanceof Error ? e.message : "スローモードを変更できませんでした"); }
  }

  // hooksは早期returnより前で毎回同じ順序で呼ぶこと。
  // 以前は読み込み中の早期returnの後にuseMemoがあり、stream取得後に
  // hooks数が増えてReact error #310で配信画面が落ちていた。
  const chatItems = useMemo<Array<{ kind: "message"; at: string; message: Message } | { kind: "follow"; at: string; event: FollowEvent }>>(() => [
    ...messages.map(message => ({ kind: "message" as const, at: message.createdAt, message })),
    ...followEvents.map(event => ({ kind: "follow" as const, at: event.createdAt, event })),
  ].sort((a, b) => a.at.localeCompare(b.at)), [messages, followEvents]);

  async function hostAction(path: string, method: string, body: unknown) {
    try {
      const res = await fetch(`/api/live/rooms/${streamId}${path}`, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "操作できませんでした");
      setError("");
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : "通信に失敗しました"); }
  }
  async function retryLoad() {
    setError(""); setLoadSlow(false);
    try {
      const s = await load();
      if (s.status === "live") await loadChat();
    } catch (e) { setError(e instanceof Error ? e.message : "読み込みに失敗しました"); }
  }

  if (!stream) return (
    <main className="xcord-live-room mx-auto max-w-7xl px-4 py-6">
      <Link href="/live" className="mb-5 inline-flex items-center gap-2 rounded-full border-2 border-[color-mix(in_srgb,var(--text-primary)_25%,transparent)] bg-[var(--bg-secondary)] px-3.5 py-1.5 text-sm font-extrabold text-[var(--text-primary)] transition hover:border-rose-500"><ArrowLeft size={16}/>配信一覧</Link>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
        <section className="min-w-0">
          <div className="relative flex aspect-video items-center justify-center overflow-hidden rounded-2xl bg-black text-center text-white shadow-2xl ring-1 ring-white/10" role="status" aria-live="polite">
            <div className="px-6 py-5">
              <Radio className="mx-auto mb-3 animate-pulse text-rose-500" size={40}/>
              <p className="font-extrabold">{error ? "配信を読み込めませんでした" : "配信を読み込み中…"}</p>
              {error && <p role="alert" className="mt-2 text-sm font-semibold text-white/75">{error}</p>}
              {(error || loadSlow) && (
                <button type="button" onClick={() => void retryLoad()} className="mt-4 inline-flex items-center gap-2 rounded-xl bg-rose-600 px-5 py-2.5 font-extrabold text-white shadow-lg shadow-rose-600/30 transition hover:bg-rose-500">
                  <RefreshCw size={16}/>再試行
                </button>
              )}
            </div>
          </div>
          <div className="mt-5 space-y-3" aria-hidden="true">
            <div className="h-7 w-2/3 animate-pulse rounded-lg bg-[var(--bg-secondary)]"/>
            <div className="h-4 w-1/3 animate-pulse rounded-lg bg-[var(--bg-secondary)]"/>
          </div>
        </section>
        <aside className="flex min-h-[320px] flex-col rounded-2xl border border-[color-mix(in_srgb,var(--text-primary)_14%,transparent)] bg-[var(--bg-secondary)] p-4 lg:min-h-[520px]" aria-hidden="true">
          <div className="h-5 w-24 animate-pulse rounded bg-[color-mix(in_srgb,var(--text-primary)_12%,transparent)]"/>
          <div className="mt-4 flex-1 space-y-3">
            <div className="h-4 w-5/6 animate-pulse rounded bg-[color-mix(in_srgb,var(--text-primary)_10%,transparent)]"/>
            <div className="h-4 w-2/3 animate-pulse rounded bg-[color-mix(in_srgb,var(--text-primary)_10%,transparent)]"/>
            <div className="h-4 w-3/4 animate-pulse rounded bg-[color-mix(in_srgb,var(--text-primary)_10%,transparent)]"/>
          </div>
        </aside>
      </div>
    </main>
  );

  const chatEnabled = stream.chatEnabled !== false;
  const currentFollowAlert = followAlertQueue[0] || null;
  return <main className="xcord-live-room mx-auto max-w-7xl px-4 py-6">
    <style>{`
      @keyframes liveFollowPop {
        0% { opacity: 0; transform: translateY(-14px) scale(.94); }
        12% { opacity: 1; transform: translateY(0) scale(1.03); }
        20% { transform: translateY(0) scale(1); }
        88% { opacity: 1; }
        100% { opacity: 0; transform: translateY(-6px) scale(.98); }
      }
      .live-follow-alert { animation: liveFollowPop 6s ease both; }
      @media (prefers-reduced-motion: reduce) {
        .live-follow-alert { animation: none; }
      }
    `}</style>
    <Link href="/live" className="mb-5 inline-flex items-center gap-2 rounded-full border-2 border-[color-mix(in_srgb,var(--text-primary)_25%,transparent)] bg-[var(--bg-secondary)] px-3.5 py-1.5 text-sm font-extrabold text-[var(--text-primary)] transition hover:border-rose-500"><ArrowLeft size={16}/>配信一覧</Link>
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
      <section className="min-w-0">
        <div ref={videoRef} className={`xcord-live-stage relative flex items-center justify-center overflow-hidden bg-black text-center text-white shadow-2xl ring-1 ring-white/10 ${videoFullscreen ? "!fixed !inset-0 !z-[9999] !h-[100dvh] !w-screen !max-w-none !aspect-auto !rounded-none" : "aspect-video rounded-2xl"}`}>
          {!connected && stream.thumbnailUrl && isAllowedPostImageUrl(stream.thumbnailUrl, { requireImageExtension: true }) && stream.status !== "ended" && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={stream.thumbnailUrl} alt="" className="absolute inset-0 h-full w-full object-cover opacity-60" />
          )}
          {!connected && stream.status === "ended" && stream.archiveStatus === "ready" && (
            <video
              controls
              playsInline
              preload="metadata"
              src={`/api/live/rooms/${encodeURIComponent(streamId)}/archive`}
              className="absolute inset-0 z-10 h-full w-full bg-black object-contain"
              aria-label={`${stream.title} の配信アーカイブ`}
            />
          )}
          {!connected && !(stream.status === "ended" && stream.archiveStatus === "ready") && (
            <div className="relative z-10 rounded-2xl bg-black/70 px-6 py-5 backdrop-blur-sm">
              <Radio className="mx-auto mb-3 text-rose-500" size={40}/>
              <p className="font-extrabold">{stream.status === "ended" ? "この配信は終了しました" : stream.status === "starting" && !isHost ? "まもなく開始します。このまま待ってね" : "ライブ映像は接続後に表示されます"}</p>
            </div>
          )}
          {stream.status === "live" && <span className="absolute left-3 top-3 z-20 inline-flex items-center gap-1.5 rounded-md bg-rose-600 px-2.5 py-1 text-xs font-black tracking-wider text-white shadow-lg"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-white"/>LIVE</span>}
          {stream.status === "live" && <span className="absolute right-3 top-3 z-20 inline-flex items-center gap-3 rounded-md bg-black/75 px-2.5 py-1 text-xs font-extrabold text-white"><span className="inline-flex items-center gap-1"><Eye size={13}/>{stream.viewerCount}</span>{stream.startedAt && <LiveElapsed startedAt={stream.startedAt} />}</span>}
          {(liveConnBanner(connState, rejoinAttempt) || (connected && connNotice)) && (
            <div role="status" aria-live="polite" className="absolute inset-x-0 top-14 z-40 flex justify-center px-3">
              <div className={`flex max-w-full items-center gap-2 rounded-full px-4 py-2 text-xs font-extrabold text-white shadow-lg ring-1 ring-white/25 ${connState === "lost" ? "bg-rose-700/95" : "bg-amber-600/95"}`}>
                {connState === "ok" ? <Activity size={14} /> : <WifiOff size={14} />}
                <span className="truncate">{liveConnBanner(connState, rejoinAttempt) ?? connNotice}</span>
                {(connState === "lost" || connState === "offline") && (
                  <button type="button" disabled={busy}
                    onClick={() => { rejoinAttemptRef.current = 0; setRejoinAttempt(0); void joinRef.current(lastJoinModeRef.current); }}
                    className="shrink-0 rounded-full bg-white px-3 py-1 text-[11px] font-black text-rose-700 disabled:opacity-60">再接続</button>
                )}
              </div>
            </div>
          )}
          {statsOpen && connected && statsText.length > 0 && (
            <div className="pointer-events-none absolute bottom-16 left-3 z-40 rounded-lg bg-black/80 px-3 py-2 text-left font-mono text-[11px] leading-relaxed text-white ring-1 ring-white/20" aria-live="off">
              {statsText.map((line) => <div key={line}>{line}</div>)}
            </div>
          )}
          <div className="absolute bottom-3 right-3 z-40 flex items-center gap-2">
            {connected && !isHost && (
              <div className="inline-flex min-h-11 items-center gap-1 rounded-xl border border-white/30 bg-black/85 px-2 text-white shadow-lg backdrop-blur-sm">
                <button type="button" onClick={() => setMuted(m => !m)} aria-label={muted || volume === 0 ? "ミュート解除" : "ミュート"} aria-pressed={muted}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400">
                  {muted || volume === 0 ? <VolumeX size={20}/> : <Volume2 size={20}/>}
                </button>
                <input type="range" min={0} max={1} step={0.05} value={muted ? 0 : volume} aria-label="音量"
                  onChange={(e) => { const v = Number(e.target.value); setVolume(v); setMuted(v === 0); }}
                  className="hidden w-24 accent-rose-500 sm:block" />
              </div>
            )}
            {connected && hasRemoteVideo && (
              <button type="button" onClick={() => setStatsOpen(v => !v)} aria-pressed={statsOpen} aria-label="配信の統計情報" title="配信の統計情報"
                className={`inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-white/30 px-3 text-white shadow-lg backdrop-blur-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 ${statsOpen ? "bg-rose-600" : "bg-black/85 hover:bg-black"}`}>
                <Activity size={20}/>
              </button>
            )}
            {pipSupported && connected && hasRemoteVideo && (
              <button type="button" onClick={() => void togglePip()} aria-pressed={pipOn} aria-label={pipOn ? "小窓表示を終了" : "小窓で見る"} title={pipOn ? "小窓表示を終了" : "小窓で見る (ピクチャーインピクチャー)"}
                className={`inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-white/30 px-3 text-white shadow-lg backdrop-blur-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 ${pipOn ? "bg-rose-600" : "bg-black/85 hover:bg-black"}`}>
                <PictureInPicture2 size={20}/>
              </button>
            )}
            <button type="button" onClick={() => void toggleVideoFullscreen()}
              aria-label={videoFullscreen ? "全画面表示を終了" : "全画面表示"}
              aria-pressed={videoFullscreen}
              title={videoFullscreen ? "全画面表示を終了（Esc）" : "全画面表示"}
              className="inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-xl border border-white/30 bg-black/85 px-3 py-2.5 text-white shadow-lg backdrop-blur-sm transition hover:bg-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400">
              {videoFullscreen ? <Minimize2 size={20}/> : <Maximize2 size={20}/>}
              <span className="text-xs font-extrabold">{videoFullscreen ? "閉じる" : "全画面"}</span>
            </button>
          </div>
          {isHost && currentFollowAlert && (
            <div key={currentFollowAlert.id} role="status" aria-live="polite"
              className="live-follow-alert pointer-events-none absolute inset-x-0 top-12 z-30 flex justify-center px-3 sm:top-14">
              <div className="flex max-w-[94%] items-center gap-3 rounded-2xl bg-gradient-to-r from-rose-600 via-pink-600 to-indigo-600 px-4 py-3 text-left text-white shadow-2xl ring-2 ring-white/70"
                style={{ textShadow: "0 1px 3px rgba(0,0,0,.55)" }}>
                {currentFollowAlert.follower.avatarUrl && isAllowedPostImageUrl(currentFollowAlert.follower.avatarUrl, { requireImageExtension: true }) ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={currentFollowAlert.follower.avatarUrl} alt="" className="h-11 w-11 shrink-0 rounded-full object-cover ring-2 ring-white" />
                ) : (
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white text-lg font-black text-rose-600 ring-2 ring-white">
                    {(currentFollowAlert.follower.displayName || currentFollowAlert.follower.username).slice(0, 1)}
                  </span>
                )}
                <span className="min-w-0">
                  <span className="flex items-center gap-1.5 text-base font-black leading-tight sm:text-lg">
                    <UserPlus size={19} className="shrink-0" />
                    <span className="truncate">{currentFollowAlert.follower.displayName || currentFollowAlert.follower.username}さんがフォローしました</span>
                    {currentFollowAlert.follower.isVerified && <BadgeCheck size={17} className="shrink-0 text-sky-200" />}
                  </span>
                  <span className="block truncate text-xs font-extrabold text-white/90">
                    @{currentFollowAlert.follower.username}
                    {typeof currentFollowAlert.followerCount === "number" && <>・フォロワー {currentFollowAlert.followerCount}人</>}
                    {followAlertQueue.length > 1 && <>・ほか {followAlertQueue.length - 1}件</>}
                  </span>
                </span>
              </div>
            </div>
          )}
          {connected && hasRemoteVideo && (
            <div className="absolute right-3 top-12 z-30 flex flex-col items-end gap-1.5">
              <button type="button" aria-haspopup="menu" aria-expanded={qualityMenuOpen}
                onClick={() => setQualityMenuOpen(v => !v)}
                className="inline-flex items-center gap-1.5 rounded-md bg-black/75 px-2.5 py-1.5 text-xs font-extrabold text-white shadow-lg ring-1 ring-white/25 transition hover:bg-black/90">
                <Gauge size={14} className="text-rose-400" />
                画質 {LIVE_QUALITY_OPTIONS.find(o => o.id === quality)?.label}
                {effectiveQuality && quality !== "audio" && <span className="font-bold text-white/70">{effectiveQuality}</span>}
              </button>
              {qualityMenuOpen && (
                <div role="menu" aria-label="画質" className="w-40 overflow-hidden rounded-xl bg-black/90 p-1.5 text-left shadow-2xl ring-1 ring-white/25 backdrop-blur-sm">
                  {LIVE_QUALITY_OPTIONS.map(option => {
                    const disabled = isLiveQualityDisabled(option.id, remoteMaxHeight);
                    return (
                      <button key={option.id} type="button" role="menuitemradio" aria-checked={quality === option.id}
                        disabled={disabled}
                        onClick={() => { setQuality(option.id); setQualityMenuOpen(false); }}
                        className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-sm font-extrabold transition ${quality === option.id ? "bg-rose-600 text-white" : "text-white hover:bg-white/15"} disabled:cursor-not-allowed disabled:opacity-35`}>
                        <span>{option.label}</span>
                        {quality === option.id && <Check size={15} />}
                      </button>
                    );
                  })}
                  {remoteMaxHeight && remoteMaxHeight < 1080 && (
                    <p className="px-3 pb-1.5 pt-1 text-[11px] font-semibold leading-snug text-white/55">
                      この配信は最大{remoteMaxHeight}pです
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
          {connected && hasRemoteVideo && quality === "audio" && (
            <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
              <p className="rounded-2xl bg-black/70 px-6 py-5 font-extrabold text-white backdrop-blur-sm">音声のみで視聴中</p>
            </div>
          )}
          {isHost && connected && obsPresent && !hostMonitor && !cameraOn && !screenShareOn && (
            <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center p-4">
              <p className="rounded-2xl bg-black/70 px-5 py-4 text-center text-sm font-extrabold text-white backdrop-blur-sm">OBSから配信中です。PCを軽くするため、この画面ではOBS映像を受信していません（映像はOBSのプレビューで確認／下の「OBSモニター」で軽量表示）</p>
            </div>
          )}
          <CaptionOverlay captionsOn={captionsOn} captionSize={captionSize} order={speakerOrder} names={speakerNames} />
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-1.5">
          {stream.category && <span className="rounded-full bg-rose-600 px-3 py-1 text-xs font-black text-white shadow-md shadow-rose-600/30">{stream.category}</span>}
          {(stream.tags || []).map(t => <span key={t} className="rounded-full bg-[color-mix(in_srgb,var(--text-primary)_12%,transparent)] px-3 py-1 text-xs font-extrabold text-[var(--text-primary)]">#{t}</span>)}
          {stream.visibility === "followers" && <span className="rounded-full bg-indigo-600 px-3 py-1 text-xs font-black text-white">フォロワー限定</span>}
          {!chatEnabled && <span className="rounded-full bg-neutral-700 px-3 py-1 text-xs font-black text-white">コメントOFF</span>}
        </div>
        <h1 className="mt-2.5 text-2xl font-black leading-tight text-[var(--text-primary)] sm:text-3xl">{stream.title}</h1>
        <div className="mt-4 flex flex-wrap items-center gap-3 rounded-2xl border-2 border-[color-mix(in_srgb,var(--text-primary)_16%,transparent)] bg-[var(--bg-secondary)] p-4 shadow-xl">
          <Link href={`/profile/${stream.creator.username}`} className="flex min-w-0 items-center gap-3">
            {stream.creator.avatarUrl && isAllowedPostImageUrl(stream.creator.avatarUrl, { requireImageExtension: true }) ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={stream.creator.avatarUrl} alt="" className="h-12 w-12 rounded-full object-cover ring-2 ring-rose-500" />
            ) : (
              <span className="flex h-12 w-12 items-center justify-center rounded-full bg-rose-600 text-lg font-black text-white ring-2 ring-rose-500">{(stream.creator.displayName || stream.creator.username).slice(0, 1)}</span>
            )}
            <span className="min-w-0">
              <span className="flex items-center gap-1 truncate text-base font-black text-[var(--text-primary)]">
                {stream.creator.displayName || stream.creator.username}
                {stream.creator.isVerified && <BadgeCheck size={17} className="shrink-0 text-sky-500" />}
              </span>
              <span className="block text-xs font-bold text-[color-mix(in_srgb,var(--text-primary)_65%,transparent)]">
                @{stream.creator.username}・フォロワー {stream.followerCount ?? 0}人
              </span>
            </span>
          </Link>
          <span className="ml-auto flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[color-mix(in_srgb,var(--text-primary)_10%,transparent)] px-3 py-1.5 text-sm font-extrabold text-[var(--text-primary)]"><Users size={15} className="text-rose-500"/>{stream.viewerCount} 人視聴中</span>
            <button onClick={() => void toggleLike()} disabled={likeBusy || stream.status === "ended"} aria-pressed={Boolean(stream.likedByMe)}
              className={`inline-flex items-center gap-1.5 rounded-full border-2 px-3.5 py-1.5 text-sm font-extrabold transition disabled:opacity-50 ${stream.likedByMe ? "border-rose-600 bg-rose-600 text-white shadow-md shadow-rose-600/30" : "border-[color-mix(in_srgb,var(--text-primary)_28%,transparent)] bg-[var(--bg-primary)] text-[var(--text-primary)] hover:border-rose-500"}`}>
              <Heart size={15} fill={stream.likedByMe ? "currentColor" : "none"}/>{stream.likeCount ?? 0}
            </button>
            <button onClick={() => void shareStream()} className="inline-flex items-center gap-1.5 rounded-full border-2 border-[color-mix(in_srgb,var(--text-primary)_28%,transparent)] bg-[var(--bg-primary)] px-3.5 py-1.5 text-sm font-extrabold text-[var(--text-primary)] transition hover:border-rose-500">
              {copied ? <Check size={15} className="text-emerald-500"/> : <Share2 size={15}/>}{copied ? "コピーした" : "共有"}
            </button>
            {!isHost && (
              <button onClick={() => void toggleFollow()} disabled={followBusy} aria-pressed={Boolean(stream.isFollowingCreator)}
                className={`inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-sm font-extrabold transition disabled:opacity-50 ${stream.isFollowingCreator ? "bg-[color-mix(in_srgb,var(--text-primary)_14%,transparent)] text-[var(--text-primary)]" : "bg-rose-600 text-white shadow-md shadow-rose-600/30 hover:bg-rose-500"}`}>
                {stream.isFollowingCreator ? <UserCheck size={15}/> : <UserPlus size={15}/>}{stream.isFollowingCreator ? "フォロー中" : "フォロー"}
              </button>
            )}
            {isHost && stream.status !== "ended" && (
              <button onClick={() => setSettingsOpen(v => !v)} aria-expanded={settingsOpen}
                className="inline-flex items-center gap-1.5 rounded-full bg-rose-600 px-4 py-1.5 text-sm font-extrabold text-white shadow-md shadow-rose-600/30 transition hover:bg-rose-500">
                <Settings2 size={15}/>配信設定
              </button>
            )}
          </span>
        </div>
        {stream.description && <p className="mt-3 whitespace-pre-wrap rounded-2xl border-2 border-[color-mix(in_srgb,var(--text-primary)_12%,transparent)] bg-[var(--bg-secondary)] p-4 text-sm font-medium leading-relaxed text-[var(--text-primary)]">{stream.description}</p>}
        {isHost && settingsOpen && stream.status !== "ended" && (
          <section className="mt-4 rounded-2xl border-2 border-rose-500/50 bg-[var(--bg-secondary)] p-5 shadow-xl" aria-label="ライブ詳細設定">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-base font-black text-[var(--text-primary)]"><Settings2 size={18} className="text-rose-500"/>ライブ詳細設定</h2>
              <button onClick={() => setSettingsOpen(false)} aria-label="設定を閉じる" className="rounded-full bg-[color-mix(in_srgb,var(--text-primary)_12%,transparent)] p-1.5 text-[var(--text-primary)]"><X size={16}/></button>
            </div>
            <LiveSettingsForm
              key={`${stream.title}-${stream.category}-${stream.chatEnabled}-${stream.archiveEnabled}`}
              initial={{
                title: stream.title, description: stream.description || "",
                category: stream.category || "雑談", thumbnailUrl: stream.thumbnailUrl || null,
                tags: stream.tags || [], visibility: stream.visibility === "followers" ? "followers" : "public",
                chatEnabled, captionsDefault: stream.captionsDefault !== false,
                archiveEnabled: stream.archiveEnabled !== false,
              }}
              submitLabel="設定を保存"
              busy={settingsBusy}
              archiveEditable={stream.status === "starting" || stream.status === "scheduled"}
              onSubmit={(v) => void saveSettings(v)}
            />
            <LiveCoHostPanel streamId={streamId} hostId={stream.creator.id} coHosts={stream.coHosts ?? []}
              onChange={(next) => setStream(prev => prev ? { ...prev, coHosts: next } : prev)} />
          </section>
        )}
        {error && <p role="alert" className="mt-3 text-sm font-bold text-rose-500">{error}</p>}
        {callMixActive && <p className="mt-2 text-xs font-bold text-amber-500">通話の相手の声を配信に流しています（あなたのマイクは別に送られます）。通話の相手がこの配信も見ていると、声が二重に聞こえます。相手には配信の音を消してもらってください。</p>}
        {isHost && (
          <section className="mt-4 rounded-2xl border border-app bg-[var(--bg-secondary)] p-4 shadow-sm" aria-label="配信アーカイブ">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <h2 className="font-black text-[var(--text-primary)]">配信アーカイブ</h2>
                <p className="mt-1 text-sm font-semibold text-[color-mix(in_srgb,var(--text-primary)_70%,transparent)]">
                  {stream.status === "ended"
                    ? stream.archiveStatus === "ready"
                      ? "保存完了。自分のアーカイブ一覧から再生できます。"
                      : stream.archiveStatus === "processing"
                        ? "動画を作成中です。完了するとアーカイブ一覧に表示されます。"
                        : stream.archiveStatus === "failed"
                          ? "録画に失敗し、この配信のアーカイブは作成されませんでした。"
                          : stream.archiveStatus === "unavailable"
                            ? "録画保存先が未設定だったため、この配信は保存されていません。"
                            : "アーカイブの状態を確認中です。"
                    : !stream.archiveEnabled || stream.archiveStatus === "disabled"
                      ? "この配信ではアーカイブを保存しない設定です。"
                      : stream.archiveStatus === "recording"
                      ? "自動録画中です。配信終了後にMP4として保存します。"
                      : stream.archiveStatus === "starting"
                        ? "アーカイブ録画を準備しています。"
                        : stream.archiveStatus === "unavailable"
                          ? "保存先が未設定です。管理者によるアーカイブストレージ設定が必要です。"
                          : stream.archiveStatus === "failed"
                            ? "自動録画に失敗しました。配信中なら再試行できます。"
                            : "配信がLIVEになると自動で録画を開始します。"}
                </p>
                {stream.archiveError && stream.archiveStatus !== "unavailable" && (
                  <p className="mt-1 break-words text-xs font-semibold text-rose-500">{stream.archiveError}</p>
                )}
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                {stream.archiveStatus === "recording" && stream.status !== "ended" && (
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-3 py-1.5 text-xs font-extrabold text-emerald-600">
                    <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-500" />録画中
                  </span>
                )}
                {stream.archiveStatus === "ready" && (
                  <>
                    <Link href="/live/archives" className="inline-flex min-h-10 items-center rounded-xl bg-rose-600 px-3.5 py-2 text-sm font-extrabold text-white hover:bg-rose-500">
                      アーカイブを再生
                    </Link>
                    <a href={`/api/live/rooms/${encodeURIComponent(streamId)}/archive?download=1`} download={`live-${streamId}.mp4`}
                      className="inline-flex min-h-10 items-center rounded-xl border border-app bg-[var(--bg-primary)] px-3.5 py-2 text-sm font-extrabold text-[var(--text-primary)] hover:border-rose-500">
                      ダウンロード
                    </a>
                  </>
                )}
                {(stream.archiveStatus === "failed" || stream.archiveStatus === "unavailable") && stream.status !== "ended" && (
                  <button type="button" disabled={archiveRetryBusy} onClick={() => void retryArchive()}
                    className="inline-flex min-h-10 items-center rounded-xl border border-app bg-[var(--bg-primary)] px-3.5 py-2 text-sm font-extrabold text-[var(--text-primary)] disabled:opacity-50">
                    {archiveRetryBusy ? "再試行中…" : "録画を再試行"}
                  </button>
                )}
                <Link href="/live/archives" className="inline-flex min-h-10 items-center rounded-xl border border-app bg-[var(--bg-primary)] px-3.5 py-2 text-sm font-extrabold text-[var(--text-primary)] hover:border-rose-500">
                  アーカイブ一覧
                </Link>
              </div>
            </div>
          </section>
        )}
        {stream.status !== "ended" && stream.status !== "scheduled" && (
          <div className="live-room-guide" role="status">
            <span className={`live-room-guide-dot ${connected ? "is-connected" : ""}`} aria-hidden="true" />
            <div><strong>{isHost ? (connected ? "配信コントロール" : "配信の準備") : isCoHost ? (connected ? "共同配信中" : "共同配信の準備") : (connected ? "視聴中" : "視聴の準備")}</strong>
              <p>{isHost ? (connected ? "カメラ・マイク・画面共有の状態をここで操作できます。" : "マイクを確認し、カメラまたはOBSを選んで接続してください。") : isCoHost ? (connected ? "マイクや字幕は下のコントロールで操作できます。" : "共同配信者として参加し、マイクを確認してください。") : (connected ? "音が聞こえない場合は「音声を有効にする」を押してください。" : "「視聴する」を押すと配信に接続します。")}</p></div>
          </div>
        )}
        <div className="mt-5 flex flex-wrap gap-2">
          {!connected && stream.status !== "ended" && stream.status !== "scheduled" && (isHost || isCoHost || stream.status === "live") && <button disabled={busy} onClick={() => void join()} className={livePrimaryBtnClass}>{busy ? "接続中…" : isHost ? "カメラとマイクを開始" : isCoHost ? "共同配信者として参加（マイク）" : "視聴する"}</button>}
          <button onClick={() => { issueShareLink(); }} className={liveBtnClass}><Share2 size={16}/>配信リンクを発行</button>
          {!connected && stream.status !== "ended" && stream.status !== "scheduled" && isHost && <button disabled={busy} onClick={() => void join("obs")} className={livePrimaryBtnClass}><Captions size={16}/>OBSで配信する（字幕は自動開始）</button>}
          {!connected && stream.status !== "ended" && stream.status !== "scheduled" && isHost && <CallDeviceSettings micOnly micTest />}
          <button onClick={() => setCaptionsOn(v => !v)} aria-pressed={captionsOn} className={liveBtnClass}>{captionsOn ? <Captions size={16}/> : <CaptionsOff size={16}/>}字幕表示{captionsOn ? "ON" : "OFF"}</button>
          {captionsOn && <span className="inline-flex items-center gap-1" role="group" aria-label="字幕の文字サイズ">
            {CAPTION_SIZES.map(s => <button key={s.id} aria-pressed={captionSize === s.id} onClick={() => { setCaptionSize(s.id); window.localStorage.setItem("xcord-live-caption-size", s.id); }} className={`rounded-lg border-2 px-2.5 py-2 text-sm font-bold ${captionSize === s.id ? "border-rose-600 bg-rose-600 text-white" : "border-[color-mix(in_srgb,var(--text-primary)_28%,transparent)] bg-[var(--bg-secondary)] text-[var(--text-primary)]"}`}>{s.label}</button>)}
          </span>}
          {isHost && stream.status !== "ended" && stream.status !== "scheduled" && !connected && <button onClick={() => void toggleCaptions()} aria-pressed={captioning} className={liveBtnClass}><Captions size={16}/>{captioning ? "字幕を止める" : "リアルタイム字幕（OBSでも可）"}</button>}
          {canBroadcast && <CaptionStatusChip status={captioning ? captionStatus : captionStatus === "off" ? "idle" : captionStatus} />}
          {canBroadcast && !captioning && isTerminalCaptionStatus(captionStatus as CaptionRecognitionStatus) && captionStatus !== "unsupported" && <button onClick={() => void toggleCaptions()} className={liveBtnClass}><Captions size={16}/>字幕を再開</button>}
          {captioning && <span role="status" className="inline-flex items-center rounded-lg border border-[color-mix(in_srgb,var(--text-primary)_18%,transparent)] bg-[var(--bg-secondary)] px-2.5 py-2 text-xs font-bold text-[color-mix(in_srgb,var(--text-primary)_78%,transparent)]">認識補助語彙 {captionHintCount}件</span>}
          {connected && isHost && <>
            <button onClick={() => setCallMixOn(v => !v)} aria-pressed={callMixOn} disabled={!voiceCall.joined && !callMixOn} title={voiceCall.joined ? "通話相手の声を配信に流す" : "先にxcordの通話に参加してください"} className={`${liveBtnClass} disabled:opacity-50`}><PhoneCall size={16}/>通話音声を配信に{callMixActive ? "入れている" : callMixOn ? "（通話待ち）" : voiceCall.joined ? "入れる" : "（通話に参加すると使える）"}</button>
            {callMixOn && <label className="inline-flex items-center gap-2 text-sm font-bold text-[var(--text-primary)]">通話の音量
              <input type="range" min={0} max={2} step={0.05} value={callMixVolume} onChange={(e) => setCallMixVolume(Number(e.target.value))} aria-label="配信に流す通話音声の音量" className="w-28 accent-rose-600"/></label>}
            {cameraOn && <button onClick={() => void flipCamera()} disabled={flipBusy} className={`${liveBtnClass} disabled:opacity-50`} aria-label="外カメと内カメを切り替える"><SwitchCamera size={16}/>外カメ/内カメ{cameraFacingNote ? `（${cameraFacingNote}）` : ""}</button>}
            {obsPresent && <button onClick={() => setHostMonitor(v => !v)} aria-pressed={hostMonitor} className={liveBtnClass}><Gauge size={16}/>OBSモニター{hostMonitor ? "ON（360p軽量）" : "OFF"}</button>}
            <button onClick={() => void toggleCamera()} aria-pressed={cameraOn} className={liveBtnClass}>{cameraOn ? <Camera size={16}/> : <CameraOff size={16}/>}カメラ{cameraOn ? "ON" : "OFF"}</button>
            {obsPresent && (cameraOn || screenShareOn) && (
              <button onClick={() => void returnToObs()} className={livePrimaryBtnClass}><Radio size={16}/>OBS映像に戻す</button>
            )}
            <button onClick={() => void toggleMic()} aria-pressed={micOn} className={liveBtnClass}>{micOn ? <Mic size={16}/> : <MicOff size={16}/>}マイク</button>
            <CallDeviceSettings micOnly micTest onSwitchAudio={async (deviceId) => {
              const room = roomRef.current;
              if (!room || !micOn) return true;
              try { await room.switchActiveDevice("audioinput", deviceId); return true; } catch { return false; }
            }} />
            <button onClick={async () => {
              try {
                const next = !screenShareOn;
                if (next) {
                  try { await roomRef.current?.localParticipant.setScreenShareEnabled(true, SCREEN_CAPTURE, SCREEN_PUBLISH); }
                  catch (e) {
                    // 解像度指定だけが原因なら既定で再試行する。共有キャンセル時は再表示しない。
                    if ((e as { name?: string })?.name !== "OverconstrainedError") throw e;
                    await roomRef.current?.localParticipant.setScreenShareEnabled(true, undefined, SCREEN_PUBLISH);
                  }
                } else {
                  await roomRef.current?.localParticipant.setScreenShareEnabled(false);
                  const pub = roomRef.current?.localParticipant.getTrackPublication(Track.Source.ScreenShare);
                  if (pub) setTrackElementMuted(pub.trackSid, true);
                }
                setScreenShareOn(next);
                setError("");
              } catch (e) {
                setError(e instanceof Error ? e.message : "画面共有を開始できませんでした");
              }
            }} className={liveBtnClass}><Monitor size={16}/>{screenShareOn ? "画面共有を停止" : "画面を共有"}</button>
            <button onClick={toggleCaptions} aria-pressed={captioning} className={liveBtnClass}><Captions size={16}/>{captioning ? "字幕を止める" : "リアルタイム字幕"}</button>
            <button disabled={busy} onClick={() => void endStream()} className="rounded-xl bg-rose-600 px-5 py-2.5 font-extrabold text-white shadow-lg shadow-rose-600/30 transition hover:bg-rose-500 disabled:opacity-50">配信を終了</button>
          </>}
          {connected && isCoHost && !isHost && <>
            <button onClick={() => void toggleMic()} aria-pressed={micOn} className={liveBtnClass}>{micOn ? <Mic size={16}/> : <MicOff size={16}/>}マイク</button>
            <CallDeviceSettings micOnly micTest onSwitchAudio={async (deviceId) => {
              const room = roomRef.current;
              if (!room || !micOn) return true;
              try { await room.switchActiveDevice("audioinput", deviceId); return true; } catch { return false; }
            }} />
            <button onClick={() => void toggleCaptions()} aria-pressed={captioning} className={liveBtnClass}><Captions size={16}/>{captioning ? "字幕を止める" : "リアルタイム字幕"}</button>
          </>}
          {connected && !isHost && <button onClick={() => { roomRef.current?.startAudio(); }} className={liveBtnClass}>音声を有効にする</button>}
        </div>
        {shareUrl && (
          <div className="mt-5 rounded-2xl border-2 border-rose-500/50 bg-[var(--bg-secondary)] p-5 shadow-xl">
            <h2 className="flex items-center gap-2 text-base font-black text-[var(--text-primary)]"><Share2 size={18} className="text-rose-500"/>配信リンク</h2>
            <p className="mt-1 text-sm font-semibold text-[color-mix(in_srgb,var(--text-primary)_75%,transparent)]">このリンクを開くと、この配信に直接来られます。SNSに貼るとタイトルとサムネイルのカードも出ます。</p>
            <div className="mt-3 flex gap-2">
              <input readOnly value={shareUrl} onFocus={e => e.currentTarget.select()} aria-label="配信リンク"
                className="min-w-0 flex-1 rounded-lg border-2 border-[color-mix(in_srgb,var(--text-primary)_30%,transparent)] bg-[var(--bg-primary)] px-3 py-2 font-mono text-xs font-semibold text-[var(--text-primary)]" />
              <button onClick={async () => { try { await navigator.clipboard.writeText(shareUrl); setShareCopied(true); window.setTimeout(() => setShareCopied(false), 2000); } catch { setError("リンクをコピーできませんでした"); } }}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-2 text-sm font-extrabold text-white shadow-md shadow-rose-600/30 transition hover:bg-rose-500">
                {shareCopied ? <Check size={15}/> : <Copy size={15}/>}{shareCopied ? "コピーした" : "コピー"}
              </button>
            </div>
          </div>
        )}
        {stream.status === "scheduled" && (
          <div className="mt-4 rounded-2xl border border-app bg-secondary p-4 text-primary">
            <p className="font-black">配信予約: {stream.scheduledAt ? new Date(stream.scheduledAt).toLocaleString() : ""}</p>
            {isHost && <div className="mt-2 flex gap-2">
              <button type="button" className={livePrimaryBtnClass} onClick={() => void hostAction("", "PATCH", { status: "starting" })}>配信準備を始める</button>
              <button type="button" className="btn-ghost border border-app" onClick={() => void hostAction("", "PATCH", { status: "ended" })}>予約を取り消す</button>
            </div>}
          </div>
        )}
        {isHost && connected && <LiveStatsPanel roomRef={roomRef} hostId={stream.creator.id}
          currentQualityLabel={effectiveQuality || undefined}
          lowBandwidthActionDisabled={quality === "360" || quality === "audio"}
          onLowBandwidthAction={() => {
            // 低帯域ガイド: 受信画質を1段下げる（FPSも画質段に連動する）。
            const order: LiveQualityId[] = ["1080", "720", "480", "360"];
            const idx = order.indexOf(quality);
            setQuality(idx >= 0 && idx < order.length - 1 ? order[idx + 1] : "720");
          }} />}
        {isHost && <LiveModerationList streamId={streamId} />}
        {isHost && stream.status !== "ended" && stream.status !== "scheduled" && <div className="mt-5 rounded-2xl border-2 border-[color-mix(in_srgb,var(--text-primary)_16%,transparent)] bg-[var(--bg-secondary)] p-5 shadow-xl">
          <h2 className="text-base font-black text-[var(--text-primary)]">OBSから配信</h2>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm font-semibold text-[color-mix(in_srgb,var(--text-primary)_80%,transparent)]">
            <li>下のボタンでOBS接続情報を取得する（初回だけキーを発行。次回以降も同じキーを使います）</li>
            <li>OBSの「設定 → 配信」でサービスを「カスタム」にし、サーバーとストリームキーを一度だけ保存する</li>
            <li>OBSで「配信開始」を押す（映像が届くと自動でLIVEになります）</li>
            <li>次の配信に切り替えるときは、先にOBSの「配信終了」を押して接続を切ってください。アプリ側の配信終了後もIngressは削除せず、同じキーを次の配信ルームへ付け替えます</li>
            <li>画質のおすすめ：OBS出力1920×1080・60fps・映像ビットレート9000kbps前後・キーフレーム間隔2秒。LiveKit側は1080p60（8Mbps）を上限に3層で配信します。OBS側の出力が画質の上限です</li>
            <li>音質のおすすめ：OBSの「設定 → 出力」で音声ビットレート320kbps、「設定 → 音声」でサンプルレート48kHz・ステレオ。マイクのノイズ抑制フィルタは切るか弱くしてください（強いと声がこもります）。配信側はOpusステレオ256kbps・無音圧縮なしで流します</li>
            <li>字幕はこの画面で「リアルタイム字幕」を押すと、OBS配信中でもあなたのマイクの声が字幕になります（Chrome推奨）。字幕の音声認識はOSの既定マイクを使うため、外部マイクを使う場合はOS側の既定マイクも合わせてね</li>
          </ol>
          <div className="mt-3 rounded-xl border-2 border-[color-mix(in_srgb,var(--text-primary)_16%,transparent)] bg-[var(--bg-primary)] p-3">
            <label className="block text-sm font-black text-[var(--text-primary)]">LiveKit側の画質（重い・カクつくときは軽くする）
              <select value={obsPreset} onChange={(e) => { const v = e.target.value as typeof obsPreset; setObsPreset(v); try { window.localStorage.setItem("xcord-live-obs-preset", v); } catch { /* 保存できなくても動く */ } }}
                className="mt-1.5 w-full rounded-lg border-2 border-[color-mix(in_srgb,var(--text-primary)_30%,transparent)] bg-[var(--bg-secondary)] px-3 py-2 text-sm font-bold text-[var(--text-primary)]">
                <option value="high">高画質 1080p60（3層・負荷 大）</option>
                <option value="balanced">バランス 720p60（2層・負荷 中・おすすめ）</option>
                <option value="light">軽量 720p30（2層・負荷 小）</option>
              </select>
            </label>
            <p className="mt-2 text-xs font-semibold text-[color-mix(in_srgb,var(--text-primary)_70%,transparent)]">選んだ画質は「OBS接続情報を取得」を押したときに反映されます（OBSの配信を止めた状態で）。OBS側の出力をそれ以上にしても画質は上がりません。</p>
            <details className="mt-2 text-xs font-semibold text-[var(--text-primary)]">
              <summary className="cursor-pointer font-black">長時間配信で重くなるときのOBS設定</summary>
              <ul className="mt-1.5 list-disc space-y-1 pl-5">
                <li>出力 → エンコーダ: GPUエンコーダ（NVENC / AMF / QuickSync）。x264なら「veryfast」以上に軽く</li>
                <li>レート制御CBR・キーフレーム間隔2秒・Bフレーム0（LiveKit側の再エンコードと相性が良い）</li>
                <li>OBSの「統計」でフレーム落ち・描画遅延が出ていたらPC側が限界。上の画質を「バランス」「軽量」へ</li>
                <li>この配信ページをOBSと同じPCで開くときは「OBSモニター」をOFFのままに（映像のデコードでPCが重くなります）</li>
                <li>ブラウザ・ゲーム・OBSを同時に動かすなら、OBSのプレビューを閉じるのも有効です</li>
              </ul>
            </details>
          </div>
          <LiveObsDockPanel streamId={streamId} />
          {!obs ? <button disabled={obsBusy} onClick={() => void fetchObsKey()} className={`mt-3 ${livePrimaryBtnClass}`}>{obsBusy ? "取得中…" : "OBS接続情報を取得"}</button> :
          <div className="mt-3 space-y-2 text-sm">
            <label className="block font-bold text-[var(--text-primary)]">サーバー<span className="mt-1 flex gap-2"><input readOnly value={obs.url || ""} className="min-w-0 flex-1 rounded-lg border-2 border-[color-mix(in_srgb,var(--text-primary)_30%,transparent)] bg-[var(--bg-primary)] px-3 py-2 font-mono text-xs font-semibold text-[var(--text-primary)]"/><button aria-label="サーバーをコピー" onClick={() => void navigator.clipboard?.writeText(obs.url || "")} className="rounded-lg border-2 border-[color-mix(in_srgb,var(--text-primary)_28%,transparent)] bg-[var(--bg-secondary)] p-2 text-[var(--text-primary)]"><Copy size={15}/></button></span></label>
            <label className="block font-bold text-[var(--text-primary)]">ストリームキー（配信をまたいで同じキーを使います）<span className="mt-1 flex gap-2"><input readOnly value={obs.streamKey || "キーを取得できませんでした"} className="min-w-0 flex-1 rounded-lg border-2 border-[color-mix(in_srgb,var(--text-primary)_30%,transparent)] bg-[var(--bg-primary)] px-3 py-2 font-mono text-xs font-semibold text-[var(--text-primary)]"/><button aria-label="ストリームキーをコピー" disabled={!obs.streamKey} onClick={() => void navigator.clipboard?.writeText(obs.streamKey || "")} className="rounded-lg border-2 border-[color-mix(in_srgb,var(--text-primary)_28%,transparent)] bg-[var(--bg-secondary)] p-2 text-[var(--text-primary)] disabled:opacity-50"><Copy size={15}/></button></span></label>
            <button disabled={obsBusy} onClick={() => { if (window.confirm("再発行するとOBSに保存済みの古いキーは使えなくなります。本当に再発行しますか？")) void fetchObsKey(true); }} className={`${liveBtnClass} disabled:opacity-50`}>キーを再発行（通常は不要）</button>
          </div>}
        </div>}
        {(stream.related || []).length > 0 && (
          <section className="mt-8" aria-label="関連配信">
            <h2 className="mb-3 flex items-center gap-2 text-lg font-black text-[var(--text-primary)]"><Radio size={19} className="text-rose-500"/>ほかの配信中</h2>
            <div className="grid gap-3 sm:grid-cols-2">
              {(stream.related || []).map(r => (
                <Link key={r.id} href={`/live/${r.id}`} className="group flex gap-3 rounded-2xl border-2 border-[color-mix(in_srgb,var(--text-primary)_16%,transparent)] bg-[var(--bg-secondary)] p-3 shadow transition hover:border-rose-500/70">
                  <span className="relative aspect-video w-32 shrink-0 overflow-hidden rounded-lg bg-black">
                    {r.thumbnailUrl && isAllowedPostImageUrl(r.thumbnailUrl, { requireImageExtension: true }) ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={r.thumbnailUrl} alt="" className="h-full w-full object-cover" />
                    ) : (
                      <span className="flex h-full items-center justify-center bg-gradient-to-br from-rose-900 to-indigo-950"><Radio size={22} className="text-rose-400"/></span>
                    )}
                    <span className="absolute left-1.5 top-1.5 rounded bg-rose-600 px-1.5 py-px text-[11px] font-black text-white">LIVE</span>
                  </span>
                  <span className="min-w-0">
                    <span className="line-clamp-2 text-sm font-extrabold leading-snug text-[var(--text-primary)]">{r.title}</span>
                    <span className="mt-1 flex items-center gap-1 truncate text-xs font-bold text-[color-mix(in_srgb,var(--text-primary)_65%,transparent)]">
                      {r.creator.displayName || r.creator.username}
                      {r.creator.isVerified && <BadgeCheck size={13} className="shrink-0 text-sky-500"/>}
                    </span>
                    <span className="mt-1.5 inline-flex items-center gap-2 text-xs font-extrabold text-[color-mix(in_srgb,var(--text-primary)_65%,transparent)]">
                      <span className="rounded-full bg-rose-600/15 px-2 py-px text-rose-500">{r.category}</span>
                      <span className="inline-flex items-center gap-1"><Heart size={12} className="text-rose-500"/>{r.likeCount}</span>
                    </span>
                  </span>
                </Link>
              ))}
            </div>
          </section>
        )}
      </section>
      <aside className="xcord-live-chat flex min-h-[480px] flex-col overflow-hidden rounded-2xl bg-[#0b0f17] text-white shadow-2xl ring-1 ring-white/15 lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)]">
        <h2 className="flex items-center gap-2 border-b border-white/15 bg-white/[0.04] px-4 py-3.5 text-[15px] font-black">
          ライブチャット
          <span className="rounded-full bg-rose-600 px-2 py-px text-xs font-black">{messages.length}</span>
          {!chatEnabled && <span className="ml-auto rounded-full bg-white/15 px-2.5 py-0.5 text-xs font-extrabold text-white/85">コメントOFF</span>}
        </h2>
        {isHost && stream.status !== "ended" && (
          <section aria-label="最近のフォロー" className="border-b border-white/15 bg-rose-600/[0.14] px-4 py-3">
            <div className="flex items-center gap-2">
              <h3 className="flex items-center gap-1.5 text-sm font-black text-rose-200">
                <UserPlus size={15} />最近のフォロー
                {followEvents.length > 0 && <span className="rounded-full bg-rose-600 px-2 py-px text-xs font-black text-white">{followEvents.length}</span>}
              </h3>
              <button onClick={() => setFollowSoundOn(v => !v)} aria-pressed={followSoundOn}
                className="ml-auto inline-flex items-center gap-1 rounded-full border border-white/30 bg-white/10 px-2.5 py-1 text-xs font-extrabold text-white transition hover:bg-white/20">
                {followSoundOn ? <Bell size={13} /> : <BellOff size={13} />}
                通知音{followSoundOn ? "ON" : "OFF"}
              </button>
            </div>
            {followEvents.length === 0 ? (
              <p className="mt-1.5 text-xs font-semibold text-white/60">配信中にフォローされると、ここに残ります</p>
            ) : (
              <ul className="mt-2 space-y-1.5">
                {[...followEvents].reverse().slice(0, 5).map(event => (
                  <li key={event.id} className="flex items-center gap-2 text-sm">
                    {event.follower.avatarUrl && isAllowedPostImageUrl(event.follower.avatarUrl, { requireImageExtension: true }) ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={event.follower.avatarUrl} alt="" className="h-6 w-6 shrink-0 rounded-full object-cover ring-1 ring-rose-400" />
                    ) : (
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-rose-600 text-[11px] font-black text-white">
                        {(event.follower.displayName || event.follower.username).slice(0, 1)}
                      </span>
                    )}
                    <span className="min-w-0 flex-1 truncate font-extrabold text-white">
                      {event.follower.displayName || event.follower.username}
                      <span className="ml-1 text-xs font-bold text-white/55">@{event.follower.username}</span>
                    </span>
                    {event.follower.isVerified && <BadgeCheck size={14} className="shrink-0 text-sky-400" />}
                    <span className="shrink-0 text-[11px] font-semibold text-white/45">
                      {new Date(event.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
        {stream.pinnedMessage && (
          <div className="flex items-start gap-2 border-b border-white/10 bg-amber-500/15 px-3 py-2 text-sm text-white">
            <p className="min-w-0 flex-1 break-words"><span className="font-black text-amber-300">固定 · {stream.pinnedMessage.user.displayName || stream.pinnedMessage.user.username}</span><br />{stream.pinnedMessage.content}</p>
            {isHost && <button type="button" className="rounded bg-white/10 px-2 py-1 text-xs font-bold" onClick={() => void hostAction("/pin", "PUT", { messageId: null })}>解除</button>}
          </div>
        )}
        <div ref={chatScrollRef}
          onScroll={(e) => { const el = e.currentTarget; chatPinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}
          className="flex-1 space-y-1 overflow-y-auto px-3 py-3" aria-live="polite">
          {chatItems.map(item => {
            if (item.kind === "follow") {
              const event = item.event;
              return (
                <article key={event.id} className="flex items-center gap-2.5 rounded-xl bg-gradient-to-r from-rose-600/35 to-indigo-600/25 px-2.5 py-2 ring-1 ring-rose-400/50">
                  {event.follower.avatarUrl && isAllowedPostImageUrl(event.follower.avatarUrl, { requireImageExtension: true }) ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={event.follower.avatarUrl} alt="" className="h-7 w-7 shrink-0 rounded-full object-cover ring-2 ring-rose-400" />
                  ) : (
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-rose-600 text-xs font-black text-white ring-2 ring-rose-400">
                      {(event.follower.displayName || event.follower.username).slice(0, 1)}
                    </span>
                  )}
                  <p className="min-w-0 flex-1 text-sm leading-snug" style={{ textShadow: "0 1px 2px rgba(0,0,0,.7)" }}>
                    <UserPlus size={14} className="mr-1 inline text-rose-300" />
                    <strong className="font-black text-rose-100">{event.follower.displayName || event.follower.username}</strong>
                    {event.follower.isVerified && <BadgeCheck size={13} className="ml-0.5 inline text-sky-400" />}
                    <span className="font-extrabold text-white"> さんがフォローしました</span>
                    <span className="ml-1.5 text-[11px] font-semibold text-white/50">
                      {new Date(event.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                    </span>
                  </p>
                </article>
              );
            }
            const m = item.message;
            const isStreamer = m.user.id === stream.creator.id;
            return (
              <article key={m.id} className="flex items-start gap-2.5 rounded-xl px-2 py-1.5 transition hover:bg-white/[0.06]">
                {m.user.avatarUrl && isAllowedPostImageUrl(m.user.avatarUrl, { requireImageExtension: true }) ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={m.user.avatarUrl} alt="" className={`mt-0.5 h-7 w-7 shrink-0 rounded-full object-cover ${isStreamer ? "ring-2 ring-rose-500" : "ring-1 ring-white/25"}`} />
                ) : (
                  <span className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-black text-white ${isStreamer ? "bg-rose-600 ring-2 ring-rose-400" : "bg-neutral-600 ring-1 ring-white/25"}`}>
                    {(m.user.displayName || m.user.username).slice(0, 1)}
                  </span>
                )}
                <p className="min-w-0 flex-1 text-[15px] leading-relaxed">
                  <span className="mr-1.5 inline-flex items-center gap-1 align-middle">
                    {isStreamer && <span className="rounded bg-rose-600 px-1.5 py-px text-[11px] font-black tracking-wide text-white">配信者</span>}
                    <strong className="font-extrabold" style={{ color: isStreamer ? "#fda4af" : liveNameColor(m.user.username), textShadow: "0 1px 2px rgba(0,0,0,.8)" }}>
                      {m.user.displayName || m.user.username}
                    </strong>
                    {m.user.isVerified && <BadgeCheck size={14} className="text-sky-400" />}
                    <span className="text-[11px] font-semibold text-white/45">{new Date(m.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
                  </span>
                  <span className="break-words font-semibold text-white" style={{ textShadow: "0 1px 2px rgba(0,0,0,.7)" }}>{m.content}</span>
                    {isHost && (
                      <span className="mt-1 flex flex-wrap gap-1 text-[11px] font-bold text-white/80">
                        <button type="button" className="rounded bg-white/10 px-2 py-1" onClick={() => void hostAction("/pin", "PUT", { messageId: m.id })}>固定</button>
                        {!isStreamer && <>
                          <button type="button" className="rounded bg-white/10 px-2 py-1" onClick={() => void hostAction("/moderate", "POST", { userId: m.user.id, action: "timeout", minutes: 10 })}>10分停止</button>
                          <button type="button" className="rounded bg-rose-600/60 px-2 py-1" onClick={(e) => {
                            const b = e.currentTarget;
                            if (b.dataset.armed) void hostAction("/moderate", "POST", { userId: m.user.id, action: "ban" });
                            else { b.dataset.armed = "1"; b.textContent = "もう一度押すとBAN"; window.setTimeout(() => { delete b.dataset.armed; b.textContent = "BAN"; }, 3000); }
                          }}>BAN</button>
                        </>}
                      </span>
                    )}
                </p>
              </article>
            );
          })}
          {chatItems.length === 0 && (
            <div className="px-2 py-10 text-center">
              <Radio size={30} className="mx-auto mb-2 text-rose-400" />
              <p className="text-sm font-extrabold text-white/90">コメントはまだありません</p>
              <p className="mt-1 text-xs font-semibold text-white/55">最初のコメントを送って盛り上げよう</p>
            </div>
          )}
        </div>
        {chatEnabled || isHost ? (
          <form onSubmit={sendChat} className="border-t border-white/15 bg-white/[0.04] p-3">
            <div className="flex items-center gap-2">
              <input value={chat} onChange={e => setChat(e.target.value)} maxLength={500}
                className="min-w-0 flex-1 rounded-full border-2 border-white/30 bg-white/10 px-4 py-2.5 text-[15px] font-semibold text-white outline-none transition placeholder:font-semibold placeholder:text-white/55 focus:border-rose-400 focus:bg-white/[0.14] focus:ring-4 focus:ring-rose-500/25"
                placeholder={stream.status === "live" ? "コメントを書く…" : "配信が始まるとコメントできます"} aria-label="コメント" />
              <button disabled={!chat.trim() || (!isHost && chatCooldown > 0)} aria-label="送信"
                className="shrink-0 rounded-full bg-rose-600 p-3 text-white shadow-lg shadow-rose-600/40 transition hover:bg-rose-500 disabled:opacity-40">
                <Send size={17} />
              </button>
            </div>
            <div className="mt-1.5 flex items-center gap-2 px-1 text-[11px] font-semibold text-white/50">
              {isHost ? (
                <label className="flex items-center gap-1.5">
                  スローモード
                  <select value={stream.chatSlowModeSec ?? 0} onChange={(e) => void changeSlowMode(Number(e.target.value))}
                    aria-label="スローモード"
                    className="rounded-md border border-white/25 bg-black/50 px-1.5 py-0.5 text-[11px] font-bold text-white">
                    {LIVE_SLOW_MODE_OPTIONS.map((sec) => <option key={sec} value={sec}>{sec === 0 ? "オフ" : `${sec}秒`}</option>)}
                  </select>
                </label>
              ) : (stream.chatSlowModeSec ?? 0) > 0 ? (
                <span aria-live="polite">{chatCooldown > 0 ? `スローモード: あと${chatCooldown}秒` : `スローモード ${stream.chatSlowModeSec}秒`}</span>
              ) : null}
              <span className="ml-auto text-white/40">{chat.length}/500</span>
            </div>
          </form>
        ) : (
          <p className="border-t border-white/15 bg-white/[0.04] px-4 py-4 text-center text-sm font-extrabold text-white/75">
            この配信はコメントがオフになっています
          </p>
        )}
      </aside>
    </div>
  </main>;
}
