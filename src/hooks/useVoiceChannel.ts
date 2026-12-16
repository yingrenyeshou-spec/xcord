"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { getSocket } from "@/lib/socket";
import { applyCallSpeaker, applyVideoSenderBitrate, CALL_DEVICE_CHANGED_EVENT, callAudioConstraints, callVideoConstraints, getUserMediaWithSavedMicFallback, getUserMediaWithSavedVideoFallback, registerActiveVideoTrack, setCallDeviceId, unregisterActiveVideoTrack } from "@/lib/callDevices";
import { ensureIceServers, getIceServers } from "@/lib/iceServers";
import { captureScreen, captureGameCanvas } from "@/lib/screenCapture";
import { acquireCallWakeLock, releaseCallWakeLock } from "@/lib/callWakeLock";
import { playUiSound } from "@/lib/uiSounds";
import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";
import { callMediaErrorMessage } from "@/lib/callMediaError";

// Discordサーバーの ボイスチャンネル用 mesh WebRTC フック(複数人対応)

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
  /** スピーカーミュート（デフン）中かどうか。サーバー側 voiceRooms から配信される */
  deafened?: boolean;
  /** ステージで発言できるか (2141 #2)。false の相手のトラックは再生しない */
  canSpeak?: boolean;
  /** 0..1 のクライアント計測レベル。直近の声量でアバター枠の発光強度を上げる */
  speakingLevel?: number;
  stream?: MediaStream;
}

// 2026-12-13 連続スイープ 0541 #28/#30: offer作成等の無限待ち防止と、
// メッシュ映像のビットレート上限 (人数分そのまま送ると上りが破綻する)。
function withCallTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => window.setTimeout(() => reject(new Error("call-timeout")), ms)),
  ]);
}
// 0541 #22: ビットレート上限は callDevices の共有ヘルパー (ピア数割り) を使う。

// 2026-12-14 連続スイープ 2141 #2: SDP に送信方向 (sendrecv/sendonly、
// direction 行なしの既定含む) のメディア m-line があるか。非スピーカー
// からの offer/answer 判定に使う (サーバー側の中継ゲートと二重の防壁)。
function sdpHasSendDirection(sdpInit: any): boolean {
  const sdp = typeof sdpInit === "string" ? sdpInit : sdpInit?.sdp;
  if (typeof sdp !== "string" || !sdp) return true;
  let sessionDirection: string | null = null;
  const sections: { media: string; direction: string | null }[] = [];
  let current: { media: string; direction: string | null } | null = null;
  for (const rawLine of sdp.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith("m=")) {
      current = { media: line.slice(2).split(" ")[0], direction: null };
      sections.push(current);
    } else if (line === "a=sendrecv" || line === "a=sendonly" ||
               line === "a=recvonly" || line === "a=inactive") {
      if (current) current.direction = line.slice(2);
      else sessionDirection = line.slice(2);
    }
  }
  if (sections.length === 0) return true;
  return sections.some((section) => {
    if (section.media === "application") return false;
    const direction = section.direction || sessionDirection || "sendrecv";
    return direction === "sendrecv" || direction === "sendonly";
  });
}

function loadVoicePref(key: string, fallback: boolean): boolean {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v === "1";
  } catch {
    return fallback;
  }
}

export interface VoiceCallEvent {
  id: number;
  kind: "join" | "leave";
  name: string;
  at: number;
}

export function useVoiceChannel(options?: { deafened?: boolean; blockedUserIds?: Set<string> }) {
  // TURN 構成 (/api/ice-servers) を通話開始前に先読みしておく。
  useEffect(() => { void ensureIceServers(); }, []);
  // #13 (2026-11-21): サウンドボードは <video> 経由ではないため、デフン
  // （PeerTile の muted）では止まらない。呼び出し側（VoiceCallContext）
  // からデフン状態を受け取り、ref 経由で最新の値を読む（joinInner の
  // クロージャが古い値を掴まないように）。
  const deafenedRef = useRef(!!options?.deafened);
  // 2026-12-16 日次 #13: ブロック相手のサウンドボードを鳴らさない。
  const blockedUserIdsRef = useRef<Set<string>>(options?.blockedUserIds ?? new Set());
  useEffect(() => { blockedUserIdsRef.current = options?.blockedUserIds ?? new Set(); }, [options?.blockedUserIds]);
  // 2026-12-16 連続スイープ 2141 通話 #1: サーバーミュート中フラグ。
  // サーバー側でも強制されるが、正規クライアントはマイクを閉じ音声
  // トランシーバーを recvonly にして SDP 音声方向ゲートに合わせる。
  const serverMutedRef = useRef(false);
  const serverMuteTimerRef = useRef<number | null>(null);
  // 2026-12-14 連続スイープ 1341 #13: デフン解除の遷移検出用。
  const prevDeafenedRef = useRef(!!options?.deafened);
  // 2026-11-22 05:41 #13: デフン中は PTT (Vキー) でもマイクが開かないよう、
  // デフンへの遷移時にトラックを強制的に止める。Vキーを押しながらデフン
  // したケース (keydown が先に track.enabled=true にしている) もここで塞ぐ。
  // toggleDeafen は PTT 中は toggleAudio() が早期 return するため、デフン開始
  // 時にすらトラックが止まらなかった。解除時の復帰は Vキー操作に任せる
  // (PTT ではボタン経由の復帰は無いのが既存の挙動)。
  useEffect(() => {
    const wasDeafened = prevDeafenedRef.current;
    const nowDeafened = !!options?.deafened;
    prevDeafenedRef.current = nowDeafened;
    deafenedRef.current = nowDeafened;
    if (nowDeafened) {
      // 2026-12-13 連続スイープ 2141 #9: ミュートは全音声トラックへ適用する
      // ([0] だけだと重複した2本目が開いたまま残りうる)。
      localStreamRef.current?.getAudioTracks().forEach((t) => { t.enabled = false; });
      // 2026-12-13 連続スイープ 0541 #28: 再生中のサウンドボードも止める。
      stopSoundboardAudios();
    } else if (wasDeafened) {
      // 2026-12-14 連続スイープ 1341 #13: デフン解除時にトラックと
      // サーバー申告を最新 ref 群 (audioEnabled 意図・PTT・聴衆) で
      // 復元する。従来は VoiceCallContext.toggleDeafen の
      // 「micWasOn && !audioEnabled のときだけ toggleAudio」に頼って
      // いたため、デフン中に PTT を切ると audioEnabled=true のまま
      // トラック無効・audio:false が残り、解除後もマイク表示ONの
      // まま無音になった (PTT 中は toggleAudio が早期 return する
      // ためデフン開始時も audioEnabled が true のまま残る)。
      // 通常経路 (PTTなし) では toggleDeafen の toggleAudio が先に
      // audioEnabledRef を確定させているため、ここは同じ値の再適用
      // になる。参加前・退出後は localStream が無いため何もしない。
      const stream = localStreamRef.current;
      const channelId = channelIdRef.current;
      if (stream && channelId) {
        const hasLiveMic = stream.getAudioTracks().some((t) => t.readyState === "live");
        const open = hasLiveMic && micTrackEnabledFromRefs();
        stream.getAudioTracks().forEach((t) => { t.enabled = open; });
        // デフン中にマイクが切断されていた場合は表示も OFF に倒す
        // (PTT 中は Vキー再取得で復旧するため意図を残す)。
        if (!hasLiveMic && audioEnabledRef.current && !pttEnabledRef.current) {
          setAudioEnabled(false);
          audioEnabledRef.current = false;
        }
        getSocket().emit("voice:toggle-audio", { channelId, audio: open });
      }
    }
  }, [options?.deafened]); // eslint-disable-line react-hooks/exhaustive-deps
  const [joined, setJoined] = useState(false);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  // 2141 通話 #7: 外カメ/内カメ切替が現在トラック基準で選べるよう登録する。
  useEffect(() => {
    const track = localStream?.getVideoTracks()[0] ?? null;
    registerActiveVideoTrack(track);
    return () => unregisterActiveVideoTrack(track);
  }, [localStream]);
  const [peers, setPeers] = useState<VoicePeer[]>([]);
  // D5 (2026-11-21): 参加・退出の視覚フィードバック用。直近の参加／退出を
  // 最大3件・6秒だけ保持し、表示側で「○○さんが参加しました」と出す。
  const [callEvents, setCallEvents] = useState<VoiceCallEvent[]>([]);
  const callEventIdRef = useRef(0);
  const peersRef = useRef<VoicePeer[]>([]);
  useEffect(() => { peersRef.current = peers; }, [peers]);
  const pushCallEvent = useCallback((kind: "join" | "leave", name: string) => {
    const id = ++callEventIdRef.current;
    setCallEvents((prev) => [...prev.slice(-2), { id, kind, name, at: Date.now() }]);
    window.setTimeout(() => {
      setCallEvents((prev) => prev.filter((e) => e.id !== id));
    }, 6000);
  }, []);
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
  // 2026-12-13 連続スイープ 0541 #6/#28: ICE失敗で落としたピアの再offer用。
  // droppedPeersRef = 一度PCがあったのに落とした相手 (初回参加者は相手が
  // offer する側なので含めない)。knownPeerIdsRef = voice:state／
  // peer-joined で在籍が確認できた相手 (未知シグナルの孤児PC防止)。
  const droppedPeersRef = useRef<Set<string>>(new Set());
  const knownPeerIdsRef = useRef<Set<string>>(new Set());
  // 2026-12-15 ボイス班: 参加者の表示情報キャッシュ。dropPeer でタイルを
  // 消した後の再offer／相手からの再offerでは voice:state が再送されない
  // ため、ontrack が来ても peers に相手がおらずストリームが捨てられ、
  // 再接続できてもタイル・映像・音声が戻らなかった。メタ情報を保持し、
  // ontrack／再offer時にタイルを復元する (退出・一覧消失で消す)。
  const peerMetaRef = useRef<Map<string, VoicePeer>>(new Map());
  const voiceStateReceivedRef = useRef(false);
  const reofferTimersRef = useRef<Map<string, number>>(new Map());
  const reofferCooldownRef = useRef<Map<string, number>>(new Map());
  const reofferAttemptsRef = useRef<Map<string, number>>(new Map());
  const reofferInFlightRef = useRef<Set<string>>(new Set());
  const iceRestartInFlightRef = useRef<Map<string, object>>(new Map());
  // 2026-12-16 連続スイープ 0541 #10: 再ネゴ中に必要になった offer の保留キュー (socketId→channelId)。
  const pendingReofferRef = useRef<Map<string, string>>(new Map());
  const attemptReofferRef = useRef<((socketId: string) => void) | null>(null);
  const clearReofferTimer = (socketId: string) => {
    const t = reofferTimersRef.current.get(socketId);
    if (t !== undefined) { window.clearTimeout(t); reofferTimersRef.current.delete(socketId); }
  };
  // 2026-12-13 連続スイープ 0541 #28: 再生中サウンドボード (デフン／退出で止める)。
  const soundboardAudiosRef = useRef<Set<HTMLAudioElement>>(new Set());
  // 2026-12-14 連続スイープ 2141 次点: 再生側でも5秒で打ち切るための
  // タイマー (登録時の durationSec 自己申告だけでは長尺音声を止められない)。
  const soundboardTimersRef = useRef<Map<HTMLAudioElement, number>>(new Map());
  const stopSoundboardAudios = useCallback(() => {
    soundboardTimersRef.current.forEach((t) => window.clearTimeout(t));
    soundboardTimersRef.current.clear();
    soundboardAudiosRef.current.forEach((a) => { try { a.pause(); } catch {} });
    soundboardAudiosRef.current.clear();
  }, []);
  // 2026-12-13 連続スイープ 0541 #30: サウンドボードの出力先切替競合。
  // setSinkId 完了前に play() すると旧出力先で鳴り、再生中の切替も
  // 効かなかった。切替イベントで再生中要素へ付け直し、再生開始側は
  // 世代が安定するまで apply を繰り返してから play する。
  const soundboardSpeakerGenRef = useRef(0);
  useEffect(() => {
    const onDeviceChanged = (e: Event) => {
      const kind = (e as CustomEvent<{ kind?: string }>).detail?.kind;
      if (kind && kind !== "audiooutput") return;
      soundboardSpeakerGenRef.current++;
      soundboardAudiosRef.current.forEach((a) => { void applyCallSpeaker(a); });
    };
    window.addEventListener(CALL_DEVICE_CHANGED_EVENT, onDeviceChanged);
    return () => window.removeEventListener(CALL_DEVICE_CHANGED_EVENT, onDeviceChanged);
  }, []);
  // PTT: Vキー押下中かどうか。
  const pttKeyHeldRef = useRef(false);
  // ゲーム画面共有の監視から stopScreenShare を呼ぶための前方参照。
  const stopScreenShareRef = useRef<(() => Promise<void>) | null>(null);
  // 画面共有の開始／停止の世代 (ブラウザ側停止と再開始の競合防止)。
  const screenShareGenRef = useRef(0);
  const clearIceRecoveryTimer = (socketId: string) => {
    const t = iceRecoveryTimersRef.current.get(socketId);
    if (t !== undefined) {
      window.clearTimeout(t);
      iceRecoveryTimersRef.current.delete(socketId);
    }
  };

  // 0541 #22: ピア数変化時に全映像 sender の上限を割り直す前方参照
  // (実体は screenTrackRef 定義後に代入する)。
  const refreshVideoBitratesRef = useRef<(() => void) | null>(null);
  const dropPeer = useCallback((socketId: string, rememberForReoffer = true) => {
    clearIceRecoveryTimer(socketId);
    iceRestartAttemptsRef.current.delete(socketId);
    iceRestartInFlightRef.current.delete(socketId);
    pendingReofferRef.current.delete(socketId);
    const pc = pcsRef.current.get(socketId);
    if (pc) pc.onconnectionstatechange = null;
    pc?.close();
    pcsRef.current.delete(socketId);
    // 0541 #22: ピアが減ったら残りの上限を割り直す (画質を戻す)。
    refreshVideoBitratesRef.current?.();
    setPeers((prev) => prev.filter((p) => p.socketId !== socketId));
    // 2026-12-13 連続スイープ 0541 #6: サーバー上は参加者のままなので、
    // 落としただけだと次の voice:state でタイルだけ復活するゾンビになる。
    // 明示的な退出・一覧からの消失 (rememberForReoffer=false) 以外は
    // 少し待って再offerを試みる (voice:state が来なくても復帰できるよう
    // タイマーでも駆動する。クールダウン／回数上限は attemptReoffer 側)。
    if (rememberForReoffer && channelIdRef.current && knownPeerIdsRef.current.has(socketId)) {
      droppedPeersRef.current.add(socketId);
      clearReofferTimer(socketId);
      const timer = window.setTimeout(() => {
        reofferTimersRef.current.delete(socketId);
        attemptReofferRef.current?.(socketId);
      }, 4000);
      reofferTimersRef.current.set(socketId, timer);
    } else {
      droppedPeersRef.current.delete(socketId);
      clearReofferTimer(socketId);
      pendingCandidatesRef.current.delete(socketId);
      peerMetaRef.current.delete(socketId);
    }
  }, []);
  // 2141 通話 #2: ブロック相手との PC だけを閉じる (タイル・メタ情報は
  // 残し、voice:state の参加者表示は維持する。再offer 対象にもしない)。
  const closePeerConnectionOnly = useCallback((socketId: string) => {
    clearIceRecoveryTimer(socketId);
    iceRestartAttemptsRef.current.delete(socketId);
    iceRestartInFlightRef.current.delete(socketId);
    pendingReofferRef.current.delete(socketId);
    pendingCandidatesRef.current.delete(socketId);
    droppedPeersRef.current.delete(socketId);
    clearReofferTimer(socketId);
    const pc = pcsRef.current.get(socketId);
    if (pc) pc.onconnectionstatechange = null;
    pc?.close();
    pcsRef.current.delete(socketId);
    setPeers((prev) => prev.map((peer) => (peer.socketId === socketId ? { ...peer, stream: undefined } : peer)));
  }, []);
  // 2141 通話 #2: 通話中にブロック関係が判明したら既存 PC も即閉じる
  // (従来は自動ミュートだけで映像・画面共有・IP候補が渡り続けた)。
  useEffect(() => {
    const blocked = options?.blockedUserIds;
    if (!blocked || blocked.size === 0) return;
    for (const [socketId, meta] of Array.from(peerMetaRef.current.entries())) {
      if (meta.userId && blocked.has(meta.userId) && pcsRef.current.has(socketId)) {
        closePeerConnectionOnly(socketId);
      }
    }
  }, [options?.blockedUserIds, closePeerConnectionOnly]);
  // ステージの聴衆かどうか（StagePanel が設定）。聴衆の間は PTT でもマイクを有効化しない。
  const stageAudienceRef = useRef(false);
  // 2026-12-15 連続スイープ 0541 #17: マイク無しで聞くだけ参加中か。
  // ステージ聴衆は参加時にマイクを取得せず、通常参加でマイク取得に
  // 失敗した場合も空ストリームの recvonly 参加にする。マイクを
  // 取得できたら (昇格時・ミュートボタン) false に戻す。
  const listenOnlyRef = useRef(false);
  // 2026-11-23 0541 #1: 上記フラグの state 版。チャンネル画面・常駐バーが
  // カメラ／画面共有ボタンを隠すために読む (ref だけだと再描画されない)。
  const [stageAudience, setStageAudienceState] = useState(false);
  // 参加処理の実行中フラグ（二重参加ガード用）。
  const joiningRef = useRef(false);
  // 2026-12-13 連続スイープ 2141 #9: マイク／カメラ差し替えの共有ガード。
  // 従来は操作ごとに別ガード (カメラ切替・マイク再取得・デバイス切替・
  // NS切替・PTT再取得) で、切替＋NS切替の並走でトラックが2本残り、
  // ミュートが送信中トラックに効かなくなった。全差し替え経路で1本を共有し、
  // 実行中は後発の差し替えを無視する (同期の enabled 切替は対象外で、
  // 確定時に最新 ref 群から enabled を決めるため競合しない)。
  const deviceReplacementRef = useRef(false);
  // 2026-12-13 連続スイープ 2141 #46: WakeLock をこのフックが取得済みか。
  // 取得は参加確定時のみだが解放は cleanup 無条件だったため、未取得の
  // cleanup が他保持者 (DM通話) の参照カウントを減らしていた。
  const wakeLockHeldRef = useRef(false);
  // 2026-12-12 連続スイープ 2141 通話 #5: ended マイク再取得中の
  // ミュート押下の意図。再取得中は共有ガードで2回目を弾くため、
  // そのままでは「再取得中にミュートしたのに新マイクが開く」。押下のたびに
  // 反転し、確定時に最新意図で enabled／state を決める (null=再取得中でない)。
  const pendingAudioIntentRef = useRef<boolean | null>(null);
  // 2026-12-14 連続スイープ 2141 #9: カメラ取得中の再クリック
  // (キャンセル意図) の記録。従来は共有ガードで2回目が捨てられ、
  // 許可待ち中に押しても取得完了でカメラが開いた。マイク側
  // pendingAudioIntentRef と同型に押下のたび反転し、確定時に
  // 最新意図で enabled／state を決める (null=取得中でない)。
  const pendingVideoIntentRef = useRef<boolean | null>(null);
  // デバイス切替・NS切替のガードは上の deviceReplacementRef を共有する (#9)。
  // 2026-12-07 blitz I班 #23: 画面共有の実行中ガード。
  const togglingScreenShareRef = useRef(false);
  // 2026-12-07 blitz I班 #17: マイク／カメラ状態の最新値（onended・
  // devicechange ハンドラから読むため ref で持つ。state だけだと
  // クロージャが古い値を掴む）。
  const audioEnabledRef = useRef(true);
  const videoEnabledRef = useRef(false);
  useEffect(() => { audioEnabledRef.current = audioEnabled; }, [audioEnabled]);
  useEffect(() => { videoEnabledRef.current = videoEnabled; }, [videoEnabled]);
  // 2026-12-13 1341 #8: マイクトラックを開けてよいかは旧トラックの
  // enabled ではなく最新 ref 群で決める。切断済み (ended) トラックは
  // enabled=true のまま残るため、それを新トラックへコピーすると
  // ミュート表示のまま新マイクが開いてしまう。
  const micTrackEnabledFromRefs = useCallback(() => (
    audioEnabledRef.current && !deafenedRef.current && !stageAudienceRef.current
      && !serverMutedRef.current
      && (!pttEnabledRef.current || pttKeyHeldRef.current)
  ), []);
  // 2026-12-07 blitz I班 #17: カメラ／マイクのデバイス切断検知。
  // トラックが ended になったら state を OFF に倒して相手へ送り、トーストで知らせる。
  // leave()・世代切れで止めたトラックの onended は無視する（gen 照合・
  // ストリーム在籍チェックで弾く）。通常の OFF 操作は enabled 切替だけで
  // ended にならないため誤発火しない。
  const handleAudioTrackEnded = useCallback((track: MediaStreamTrack, gen: number) => {
    if (gen !== joinGenRef.current) return;
    if (!localStreamRef.current?.getAudioTracks().includes(track)) return;
    if (!audioEnabledRef.current) return;
    // 2026-12-13 連続スイープ 0541 #28: PTT中はミュートボタンが無効
    // (toggleAudio が早期 return) なため、案内どおり操作しても復旧できなかった。
    // 意図 (audioEnabled) は残し、次回Vキー押下で再取得する。
    if (pttEnabledRef.current) {
      pttKeyHeldRef.current = false;
      setPttActive(false);
      if (channelIdRef.current) getSocket().emit("voice:toggle-audio", { channelId: channelIdRef.current, audio: false });
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "マイクが切断されました。マイクを接続し直してから、Vキーを押し直してください", kind: "discord" } }));
      return;
    }
    setAudioEnabled(false);
    audioEnabledRef.current = false;
    if (channelIdRef.current) getSocket().emit("voice:toggle-audio", { channelId: channelIdRef.current, audio: false });
    window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "マイクが切断されました。マイクを接続し直してから、ミュートボタンでオンにし直してください", kind: "discord" } }));
  }, []);
  const handleVideoTrackEnded = useCallback((track: MediaStreamTrack, gen: number) => {
    if (gen !== joinGenRef.current) return;
    if (!localStreamRef.current?.getVideoTracks().includes(track)) return;
    if (!videoEnabledRef.current) return;
    setVideoEnabled(false);
    videoEnabledRef.current = false;
    if (channelIdRef.current) getSocket().emit("voice:toggle-video", { channelId: channelIdRef.current, video: false });
    window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "カメラが切断されました。カメラを接続し直してから、カメラボタンでオンにし直してください", kind: "discord" } }));
  }, []);
  // 2026-12-13 連続スイープ 0541 #28: OS側のマイク／カメラ mute 検知。
  // track.enabled は true のまま無音／黒画面が送られるため、相手へ OFF を
  // 知らせ、unmute で意図どおりに戻す。state (意図) 自体は変えない。
  const handleTrackMuted = useCallback((kind: "audio" | "video", track: MediaStreamTrack, gen: number, muted: boolean) => {
    if (gen !== joinGenRef.current) return;
    const stream = localStreamRef.current;
    if (!stream || !stream.getTracks().includes(track)) return;
    if (kind === "audio") {
      if (muted) {
        if (channelIdRef.current) getSocket().emit("voice:toggle-audio", { channelId: channelIdRef.current, audio: false });
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "マイクがOS側でミュートされています", kind: "discord" } }));
      } else {
        const audible = audioEnabledRef.current && !deafenedRef.current && !stageAudienceRef.current
          && (!pttEnabledRef.current || pttKeyHeldRef.current);
        track.enabled = audible;
        if (channelIdRef.current) getSocket().emit("voice:toggle-audio", { channelId: channelIdRef.current, audio: audible });
      }
    } else {
      // 画面共有中はカメラではなく画面が送られているため通知しない。
      if (screenTrackRef.current && screenTrackRef.current.readyState === "live") return;
      if (muted) {
        if (channelIdRef.current) getSocket().emit("voice:toggle-video", { channelId: channelIdRef.current, video: false });
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "カメラがOS側でミュートされています", kind: "discord" } }));
      } else if (videoEnabledRef.current) {
        track.enabled = true;
        if (channelIdRef.current) getSocket().emit("voice:toggle-video", { channelId: channelIdRef.current, video: true });
      }
    }
  }, []);
  const attachTrackMuteHandlers = useCallback((track: MediaStreamTrack, gen: number) => {
    const kind = track.kind === "video" ? "video" : "audio";
    track.onmute = () => handleTrackMuted(kind, track, gen, true);
    track.onunmute = () => handleTrackMuted(kind, track, gen, false);
  }, [handleTrackMuted]);
  // 2026-11-29 2141 #15: 参加判定の verdict（承諾／拒否／5秒タイムアウト）が
  // 解決済みかどうか。解決後に遅れて voice:join-denied が届いた場合だけ
  // app:voice-join-denied を送る（解決前は join() が throw してコンテキストの
  // catch が target を消すため送らない）。
  const joinVerdictResolvedRef = useRef(false);
  // 2026-11-22 1341 #2: getUserMedia 待機中の参加を取り消すための世代番号。
  // leave() で世代を進め、待機から戻った joinInner はストリームを即止めて
  // voice:join を送らない（許可ダイアログ表示中に抜けるとゴースト参加になる）。
  const joinGenRef = useRef(0);
  // 2026-12-07 blitz I班 #17: デバイスの抜き差し検知（onended の補完）。
  // onended が発火しなかった環境でも、devicechange 時に ended 済みトラックを
  // 見つけて state を OFF に倒す。既に OFF ならハンドラ側で何もしない。
  useEffect(() => {
    const onDeviceChange = () => {
      const stream = localStreamRef.current;
      if (!stream) return;
      const gen = joinGenRef.current;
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
  const [joining, setJoining] = useState(false);
  const channelIdRef = useRef<string | null>(null);
  // #10: signalingState が stable でなければ offer を保留し、stable 復帰
  // (onsignalingstatechange / ポーリング) で flush する。従来は無言で落ち、
  // UIはONなのに声・映像が届かなかった。戻り値 true=送信済み or 保留済み。
  const sendVoiceOfferOrQueue = useCallback(async (socketId: string, channelId: string): Promise<boolean> => {
    const pc = pcsRef.current.get(socketId);
    if (!pc || channelIdRef.current !== channelId) return false;
    if (pc.signalingState !== "stable") {
      pendingReofferRef.current.set(socketId, channelId);
      return true;
    }
    try {
      const offer = await withCallTimeout(pc.createOffer(), 10000);
      if (pcsRef.current.get(socketId) !== pc || channelIdRef.current !== channelId) return false;
      if (pc.signalingState !== "stable") {
        pendingReofferRef.current.set(socketId, channelId);
        return true;
      }
      await withCallTimeout(pc.setLocalDescription(offer), 10000);
      if (pcsRef.current.get(socketId) !== pc || channelIdRef.current !== channelId) return false;
      getSocket().emit("voice:signal", { channelId, targetSocketId: socketId, signal: { type: "offer", sdp: offer } });
      return true;
    } catch {
      if (pcsRef.current.get(socketId) === pc && pc.signalingState !== "stable") {
        pendingReofferRef.current.set(socketId, channelId);
        return true;
      }
      return false;
    }
  }, []);
  const flushPendingReoffer = useCallback((socketId: string) => {
    const channelId = pendingReofferRef.current.get(socketId);
    if (!channelId) return;
    const pc = pcsRef.current.get(socketId);
    if (!pc || channelIdRef.current !== channelId) { pendingReofferRef.current.delete(socketId); return; }
    if (pc.signalingState !== "stable") return;
    pendingReofferRef.current.delete(socketId);
    void sendVoiceOfferOrQueue(socketId, channelId);
  }, [sendVoiceOfferOrQueue]);
  const userIdRef = useRef<string | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const cameraTrackRef = useRef<MediaStreamTrack | null>(null);
  const screenTrackRef = useRef<MediaStreamTrack | null>(null);
  // 0541 #22: 全 PC の映像 sender へ現在のピア数で割った上限を適用する。
  // 画面共有トラックかどうかは screenTrackRef との同一性で判定する。
  const refreshVideoBitrates = useCallback(() => {
    const peerCount = Math.max(1, pcsRef.current.size);
    for (const pc of pcsRef.current.values()) {
      for (const sender of pc.getSenders()) {
        if (sender.track?.kind !== "video") continue;
        applyVideoSenderBitrate(sender, sender.track === screenTrackRef.current, peerCount);
      }
    }
  }, []);
  useEffect(() => { refreshVideoBitratesRef.current = refreshVideoBitrates; }, [refreshVideoBitrates]);
  // #12 (2026-11-21): 画面共有のシステム音声トラック。マイクとは別トラックで
  // 送る（マイクを replaceTrack すると自分の声が消えるため）。
  const screenAudioTrackRef = useRef<MediaStreamTrack | null>(null);
  // 2026-11-25 班C（チケット cmwvfwz7l）：ゲーム画面共有の離脱検出用。
  // canvas.captureStream のトラックは canvas が DOM から消えても ended に
  // ならない（最後のフレームを出し続ける）ため、1秒ごとに canvas の存否を
  // 見る。消えたら stopScreenShare() を直接呼ぶ (track.stop() は
  // ended を発火しないため、止めるだけでは「共有中」表示が残る)。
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
        // 2026-12-13 連続スイープ 0541 #4: MediaStreamTrack.stop() は
        // ended を発火しない。直接停止処理を呼ぶ。
        const stop = stopScreenShareRef.current;
        if (stop) void stop();
        else screenTrackRef.current?.stop();
      }
    }, 1000);
  }, [stopGameShareWatch]);
  const voiceStateHandlerRef = useRef<((payload: any) => void) | null>(null);
  const joinDeniedHandlerRef = useRef<((payload: any) => void) | null>(null);
  const peerJoinedHandlerRef = useRef<((payload: any) => void) | null>(null);
  const signalHandlerRef = useRef<((payload: any) => void) | null>(null);
  const peerLeftHandlerRef = useRef<((payload: any) => void) | null>(null);
  const soundboardHandlerRef = useRef<((payload: any) => void) | null>(null);
  // D5: デフン状態の変更通知用。
  const deafenChangedHandlerRef = useRef<((payload: any) => void) | null>(null);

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
    if (deafenChangedHandlerRef.current) s.off("voice:deafen-changed", deafenChangedHandlerRef.current);
    s.off("voice:audio-changed");
    s.off("voice:audio-level");
  }, []);

  const cleanup = useCallback(() => {
    // 2026-12-13 連続スイープ 2141 #1 [High]: 参加拒否・別タブ置き換え・
    // キック (onJoinDenied 経由) でも世代を進める。従来は leave() のみで、
    // 取得中 (許可待ち) のカメラ／マイク差し替えが cleanup 後も確定して
    // 誰にも止められないトラックが漏れた。
    joinGenRef.current++;
    // 2026-12-13 連続スイープ 2141 #46: WakeLock は取得した場合だけ1回解放する。
    if (wakeLockHeldRef.current) {
      wakeLockHeldRef.current = false;
      releaseCallWakeLock();
    }
    detachListeners();
    stopGameShareWatch();
    iceRecoveryTimersRef.current.forEach((t) => window.clearTimeout(t));
    iceRecoveryTimersRef.current.clear();
    iceRestartAttemptsRef.current.clear();
    pcsRef.current.forEach((pc) => { pc.onconnectionstatechange = null; pc.close(); });
    pcsRef.current.clear();
    pendingCandidatesRef.current.clear();
    pendingReofferRef.current.clear();
    // 2026-12-13 連続スイープ 0541 #3: 参加拒否・別タブ置き換えでも
    // 画面／画面音声トラックを必ず止め、共有状態を初期化する。止めないと
    // 次回参加時の createPC が生きている画面を無条件で載せてしまう。
    screenShareGenRef.current++;
    screenTrackRef.current?.stop();
    screenTrackRef.current = null;
    screenAudioTrackRef.current?.stop();
    screenAudioTrackRef.current = null;
    cameraTrackRef.current = null;
    setScreenSharing(false);
    stopSoundboardAudios();
    droppedPeersRef.current.clear();
    knownPeerIdsRef.current.clear();
    peerMetaRef.current.clear();
    voiceStateReceivedRef.current = false;
    reofferTimersRef.current.forEach((t) => window.clearTimeout(t));
    reofferTimersRef.current.clear();
    reofferCooldownRef.current.clear();
    reofferAttemptsRef.current.clear();
    reofferInFlightRef.current.clear();
    iceRestartInFlightRef.current.clear();
    pttKeyHeldRef.current = false;
    setPttActive(false);
    setPeers([]);
    setJoined(false);
    setLocalScreenStream(null);
    // 2026-12-12 連続スイープ 2141 通話 #1: 聴衆フラグは参加中保持し
    // (StagePanel の cleanup では落とさない)、退出・参加拒否のここで落とす。
    // 落とさないと次に通常ボイスへ参加してもマイク／カメラが使えない。
    stageAudienceRef.current = false;
    setStageAudienceState(false);
    listenOnlyRef.current = false;
    // 2141 通話 #1: 退出・拒否でサーバーミュート表示状態を落とす
    // (再参加時はサーバーが voice:moderation で知らせ直す)。
    serverMutedRef.current = false;
    if (serverMuteTimerRef.current !== null) {
      window.clearTimeout(serverMuteTimerRef.current);
      serverMuteTimerRef.current = null;
    }
    // 2026-12-07 blitz #1: 参加先を忘れる。残っていると、取得中の
    // startScreenShareWithTrack が「参加中」と誤認して共有トラックを
    // screenTrackRef に残し、次回参加時の createPC が無条件で載せる。
    channelIdRef.current = null;
    userIdRef.current = null;
  }, [detachListeners, stopGameShareWatch, stopSoundboardAudios]);

  // A2 (2026-11-19): ICE 失敗時の再接続。restartIce() があれば呼び、
  // さらに iceRestart 付き offer を送り直す (restartIce() だけでは
  // 再ネゴシエーションが起きないため)。未対応ブラウザ・例外時は
  // その場で切断扱いにしてトーストを出す (フォールバック)。
  // 2 回試してダメなら諦める (無限リトライしない)。
  const restartIceForPeer = useCallback(async (pc: RTCPeerConnection, targetSocketId: string, channelId: string) => {
    // 2026-12-13 1341 #18: 作り直された後の古い PC への再開・切断は
    // 新しい PC を巻き込むため、現在の PC でなければ何もしない。
    // 2026-12-14 連続スイープ 1341 #11: 入口だけでなく await の後・
    // catch・タイマーでも PC 同一性と参加中チャンネルを再確認する。
    // 従来は createOffer／setLocalDescription の待機中に leave・
    // チャンネル移動・PC作り直しが起きても古い offer を送り、
    // 失敗時は無条件 dropPeer＋トーストで、回復済み／置換済みの
    // 新しい PC (同一相手・新チャンネル含む) まで落としていた。
    const isCurrent = () => pcsRef.current.get(targetSocketId) === pc && channelIdRef.current === channelId;
    if (!isCurrent()) return;
    // 2026-12-13 連続スイープ 0541 #28: 再試行の実行中ガード。failed の
    // 連発で offer が何本も飛ぶのを防ぐ。
    if (iceRestartInFlightRef.current.has(targetSocketId)) return;
    const attempts = iceRestartAttemptsRef.current.get(targetSocketId) || 0;
    if (attempts >= 2) {
      dropPeer(targetSocketId);
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "接続が切れました。通話を切り直してください" } }));
      return;
    }
    iceRestartAttemptsRef.current.set(targetSocketId, attempts + 1);
    // 実行中フラグはトークンで持つ。古い処理の finally が、同一
    // socketId で始まった新しい再開のフラグを消さないようにする。
    const inFlightToken = {};
    iceRestartInFlightRef.current.set(targetSocketId, inFlightToken);
    try {
      const restartIce = (pc as unknown as { restartIce?: unknown }).restartIce;
      if (typeof restartIce === "function") (restartIce as () => void).call(pc);
      const offer = await withCallTimeout(pc.createOffer({ iceRestart: true }), 10000);
      if (!isCurrent()) {
        if (iceRestartInFlightRef.current.get(targetSocketId) === inFlightToken) iceRestartInFlightRef.current.delete(targetSocketId);
        return;
      }
      await withCallTimeout(pc.setLocalDescription(offer), 10000);
      if (!isCurrent()) {
        if (iceRestartInFlightRef.current.get(targetSocketId) === inFlightToken) iceRestartInFlightRef.current.delete(targetSocketId);
        return;
      }
      getSocket().emit("voice:signal", { channelId, targetSocketId, signal: { type: "offer", sdp: offer } });
      // answer が返らない場合も期限を切って次回再試行／切断へ進める。
      // 2026-12-16 連続スイープ 0541 #12: inFlight は offer 送信直後に
      // 消さず、接続成立・drop・15秒タイマーまで保持する。checking 中の
      // failed 連発で試行回数を早く使い切らないため。
      window.setTimeout(() => {
        if (iceRestartInFlightRef.current.get(targetSocketId) === inFlightToken) {
          iceRestartInFlightRef.current.delete(targetSocketId);
        }
        if (!isCurrent()) return;
        if (pc.connectionState === "connected" || pc.connectionState === "closed") return;
        void restartIceForPeer(pc, targetSocketId, channelId);
      }, 15000);
    } catch {
      if (iceRestartInFlightRef.current.get(targetSocketId) === inFlightToken) {
        iceRestartInFlightRef.current.delete(targetSocketId);
      }
      if (!isCurrent()) return;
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
        // 2026-12-14 連続スイープ 1341 #11: 待機中に退出・移動・
        // 作り直しされていたら古い PC の再開を始めない。
        if (pcsRef.current.get(targetSocketId) !== pc || channelIdRef.current !== channelId) return;
        if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
          void restartIceForPeer(pc, targetSocketId, channelId);
        }
      }, 3000);
      iceRecoveryTimersRef.current.set(targetSocketId, timer);
    } else {
      void restartIceForPeer(pc, targetSocketId, channelId);
    }
  }, [restartIceForPeer]);

  // ネットワーク復帰 (online) で未接続の PC をすぐ ICE 再開する。
  // 長い圏外の間に再試行回数 (上限2回) を使い切ると、復帰しても
  // 通話が二度と戻らなかった。回数と待機をリセットして再開する。
  useEffect(() => {
    const onOnline = () => {
      const channelId = channelIdRef.current;
      if (!channelId) return;
      pcsRef.current.forEach((pc, socketId) => {
        if (pc.connectionState === "connected" || pc.connectionState === "closed" || pc.connectionState === "new") return;
        iceRestartAttemptsRef.current.delete(socketId);
        iceRestartInFlightRef.current.delete(socketId);
        clearIceRecoveryTimer(socketId);
        handleIceFailure(pc, socketId, channelId);
      });
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [handleIceFailure]);

  const createPC = useCallback((targetSocketId: string, channelId: string, stream: MediaStream, userId: string) => {
    // 2141 通話 #2: ブロック関係の相手とは PC を張らない (呼び出し側の
    // catch で握りつぶされる。映像・画面共有・IP候補を渡さない)。
    const targetMeta = peerMetaRef.current.get(targetSocketId);
    if (targetMeta?.userId && blockedUserIdsRef.current.has(targetMeta.userId)) {
      throw new Error("blocked-peer");
    }
    const pc = new RTCPeerConnection({ iceServers: getIceServers() });
    // 2026-12-14 連続スイープ 2141 #2: ステージ聴衆はローカルトラックを
    // 載せず recvonly トランシーバーだけ作る。従来は無効化したマイクを
    // addTrack していたため offer/answer が sendrecv になり、サーバー側の
    // 「非スピーカーは recvonly/inactive のみ中継」と両立しなかった
    // (改変クライアントが有効なマイクを載せても同じ形で通っていた)。
    if (stageAudienceRef.current) {
      pc.addTransceiver("audio", { direction: "recvonly" });
      pc.addTransceiver("video", { direction: "recvonly" });
    } else {
    // 0541 #17: マイク無し (聞くだけ) でも音声 m-line は recvonly で
    // 用意する。無いと自分から offer したときに相手の声を受ける
    // m-line が無く、無音になる。映像も同様 (カメラ後付け・画面共有の
    // replaceTrack 先になる)。
    const hasAudioTrack = stream.getAudioTracks().some((tr) => tr.readyState === "live");
    const hasVideoTrack = stream.getVideoTracks().some((tr) => tr.readyState === "live")
      || (!!screenTrackRef.current && screenTrackRef.current.readyState === "live");
    // 2141 通話 #1: サーバーミュート中は音声を載せず recvonly にする
    // (画面共有のシステム音声も含む。サーバーの SDP 音声方向ゲート対応)。
    if (!hasAudioTrack || serverMutedRef.current) pc.addTransceiver("audio", { direction: "recvonly" });
    if (!hasVideoTrack) pc.addTransceiver("video", { direction: "recvonly" });
    const screenTrack = screenTrackRef.current;
    const sharingScreen = !!screenTrack && screenTrack.readyState === "live";
    // 2026-12-13 連続スイープ 0541 #7: 画面共有中はカメラを追加しない。
    // 既存参加者向けは replaceTrack で1本だが、新規参加・PC作り直しでは
    // カメラ＋画面の2 sender になりカメラ映像まで届いていた。映像 sender
    // は画面1本だけにし、共有終了時は stopScreenShare がカメラへ戻す。
    stream.getTracks().forEach((t) => {
      if (sharingScreen && t.kind === "video") return;
      if (serverMutedRef.current && t.kind === "audio") return;
      const sender = pc.addTrack(t, stream);
      if (t.kind === "video") applyVideoSenderBitrate(sender, false, pcsRef.current.size + 1);
    });
    // 画面共有中は画面トラックも新規参加者向けの PC に載せる。画面トラックは
    // localStream には入っておらず localScreenStream にしか無いため、ここで
    // 足さないと共有開始後の途中参加者・再接続後の作り直しで共有画面が届かない。
    // 終了済みのトラックは載せない (ref の掃除より onended が先に来る場合がある)。
    if (sharingScreen && screenTrack && !stream.getTracks().includes(screenTrack)) {
      const sender = pc.addTrack(screenTrack, new MediaStream([screenTrack]));
      applyVideoSenderBitrate(sender, true, pcsRef.current.size + 1);
    }
    // #12: 画面共有のシステム音声も同じく新規参加者向けに載せる（映像と同じ扱い）。
    const screenAudioTrack = screenAudioTrackRef.current;
    if (!serverMutedRef.current && screenAudioTrack && screenAudioTrack.readyState === "live" && !pc.getSenders().some((snd) => snd.track === screenAudioTrack)) {
      pc.addTrack(screenAudioTrack, new MediaStream([screenAudioTrack]));
    }
    }
    pc.onsignalingstatechange = () => {
      if (pc.signalingState === "stable") flushPendingReoffer(targetSocketId);
    };
    pc.onicecandidate = (e) => {
      if (e.candidate) {
        getSocket().emit("voice:signal", { channelId, targetSocketId, signal: { type: "candidate", candidate: e.candidate } });
      }
    };
    pc.ontrack = (e) => {
      // 2141 #2: 非スピーカー (ステージ聴衆・タイムアウト中) のトラックは
      // 再生しない。ストリーム自体は保持し、昇格時に voice:state 側で
      // enabled を戻す (onVoiceState)。サーバー側の中継ゲートが主で、
      // ここは降格直後・既存PC経由の漏れへの防壁。
      const senderPeer = peersRef.current.find((p) => p.socketId === targetSocketId) ?? peerMetaRef.current.get(targetSocketId);
      // 2026-12-16 連続スイープ 0541 #13: 表示状態 (audio/video/
      // screenSharing) が false の相手のトラックは再生しない
      // (ミュート表示のまま声を届ける改変クライアント対策)。
      if (senderPeer) {
        const allowed = senderPeer.canSpeak !== false && (e.track.kind === "audio"
          ? !!(senderPeer.audio || senderPeer.screenSharing)
          : !!(senderPeer.video || senderPeer.screenSharing));
        try { e.track.enabled = allowed; } catch {}
      }
      // #1(b): ストリーム無しで追加されたトラックは e.streams が空になる。
      // その場合に既存の peer.stream を undefined で上書きすると、その人の
      // 音声再生 (<video srcObject>) まで止まってしまうため上書きしない。
      const incoming = e.streams[0];
      if (!incoming) return;
      setPeers((prev) => {
        const existingPeer = prev.find((p) => p.socketId === targetSocketId);
        const existing = existingPeer?.stream;
        let stream: MediaStream;
        // #12: 画面共有のシステム音声は映像なしの別ストリームで届く。
        // 既存ストリームを上書きするとマイク音声まで止まるため、未登録の
        // 音声トラックだけ既存ストリームへ足して一つの要素で再生する。
        // 終了済みトラックは持ち越さない (共有の開始／停止のたびに
        // ended トラックがストリームへ積み上がっていた)。
        if (existing && incoming.getVideoTracks().length === 0 && incoming.getAudioTracks().length > 0) {
          const fresh = incoming.getAudioTracks().filter((t) => t.readyState === "live" && !existing.getTracks().includes(t));
          stream = fresh.length === 0
            ? existing
            : new MediaStream([...existing.getTracks().filter((t) => t.readyState === "live"), ...fresh]);
        } else if (existing) {
          // 2026-11-24 1341 #12: 映像ありの ontrack も stream で丸ごと
          // 置き換えると、先に届いてマージされた音声のみトラック（画面共有
          // のシステム音声）が捨てられる。既存ストリームの音声トラックの
          // うち、新ストリームに無い生きているものだけ引き継ぐ。
          const carried = existing
            .getAudioTracks()
            .filter((t) => t.readyState === "live" && !incoming.getTracks().includes(t));
          stream = carried.length > 0
            ? new MediaStream([...incoming.getTracks(), ...carried])
            : incoming;
        } else {
          stream = incoming;
        }
        if (existingPeer) {
          if (existingPeer.stream === stream) return prev;
          return prev.map((p) => (p.socketId === targetSocketId ? { ...p, stream } : p));
        }
        // 2026-12-15 ボイス班: dropPeer 後・voice:state 前に ontrack が
        // 来ると、従来は peers に相手がおらずストリームが捨てられた。
        // 在籍が確認できている相手ならキャッシュの表示情報でタイルを戻す。
        const meta = peerMetaRef.current.get(targetSocketId);
        if (!meta || !knownPeerIdsRef.current.has(targetSocketId)) return prev;
        return [...prev, { ...meta, speakingLevel: meta.speakingLevel ?? 0, stream }];
      });
    };
    // A2 (2026-11-19): 以前は onconnectionstatechange が無く、ICE 失敗時に
    // 古いストリームのままタイルが残っていた。failed/disconnected 時に再接続を
    // 試み、回復しなければトーストを出してピアを外す。
    pc.onconnectionstatechange = () => {
      const state = pc.connectionState;
      if (state === "connected") {
        // 回復したので再試行回数と待機タイマーをリセットする。
        iceRestartAttemptsRef.current.delete(targetSocketId);
        iceRestartInFlightRef.current.delete(targetSocketId);
        clearIceRecoveryTimer(targetSocketId);
        droppedPeersRef.current.delete(targetSocketId);
        reofferAttemptsRef.current.delete(targetSocketId);
        reofferCooldownRef.current.delete(targetSocketId);
        clearReofferTimer(targetSocketId);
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
        // 2026-11-26 0541 #2: 二重の防御。古い PC の遅延 closed が
        // 作り直した新 PC を殺さないよう、pcsRef に入っているのがこの PC の
        // ときだけ落とす。dropPeer 経由の close では同期的に map から
        // 消えているため、ここを素通りしてもクリーンアップは済んでいる。
        if (pcsRef.current.get(targetSocketId) === pc) dropPeer(targetSocketId);
      }
    };
    pcsRef.current.set(targetSocketId, pc);
    // 0541 #22: ピアが増えたら既存 sender の上限も割り直す。
    refreshVideoBitrates();
    // 2026-12-13 連続スイープ 0541 #28: 接続中・answer待ち・ICE再開待ちに
    // タイムアウトが無く、相手が応答しないと永遠に「接続中」のままだった。
    // 30秒で接続できなければ ICE 再開 (上限到達時は dropPeer→再offer) へ回す。
    window.setTimeout(() => {
      if (pcsRef.current.get(targetSocketId) !== pc) return;
      if (pc.connectionState === "connected" || pc.connectionState === "closed") return;
      if (channelIdRef.current !== channelId) return;
      handleIceFailure(pc, targetSocketId, channelId);
    }, 30000);
    return pc;
  }, [dropPeer, handleIceFailure, refreshVideoBitrates]);

  // 2026-12-13 連続スイープ 0541 #6: 落としたピアへの再offer。
  // クールダウン15秒・最大5回・実行中ガード付きで無限ループを防ぐ。
  const attemptReoffer = useCallback(async (socketId: string) => {
    const channelId = channelIdRef.current;
    const stream = localStreamRef.current;
    const userId = userIdRef.current;
    if (!channelId || !stream || !userId) return;
    if (!knownPeerIdsRef.current.has(socketId)) return;
    // 2141 通話 #2: ブロック相手へ再offer しない。
    const reofferMeta = peerMetaRef.current.get(socketId);
    if (reofferMeta?.userId && blockedUserIdsRef.current.has(reofferMeta.userId)) return;
    // 2026-12-15 ボイス班: 再offerの成否によらず、在籍中の参加者の
    // タイルは表示する (dropPeer で消えたまま voice:state が来ないと
    // 戻らなかった)。ストリームは ontrack で後から入る。
    const meta = peerMetaRef.current.get(socketId);
    if (meta) {
      setPeers((prev) => prev.some((p) => p.socketId === socketId)
        ? prev
        : [...prev, { ...meta, speakingLevel: 0, stream: undefined }]);
    }
    if (pcsRef.current.has(socketId) || reofferInFlightRef.current.has(socketId)) return;
    const attempts = reofferAttemptsRef.current.get(socketId) || 0;
    if (attempts >= 5) return;
    const last = reofferCooldownRef.current.get(socketId) || 0;
    const wait = 15000 - (Date.now() - last);
    if (last && wait > 0) {
      clearReofferTimer(socketId);
      const timer = window.setTimeout(() => {
        reofferTimersRef.current.delete(socketId);
        attemptReofferRef.current?.(socketId);
      }, wait);
      reofferTimersRef.current.set(socketId, timer);
      return;
    }
    reofferCooldownRef.current.set(socketId, Date.now());
    reofferAttemptsRef.current.set(socketId, attempts + 1);
    reofferInFlightRef.current.add(socketId);
    let pc: RTCPeerConnection | null = null;
    try {
      pc = createPC(socketId, channelId, stream, userId);
      const offer = await withCallTimeout(pc.createOffer(), 10000);
      await withCallTimeout(pc.setLocalDescription(offer), 10000);
      if (channelIdRef.current !== channelId || pcsRef.current.get(socketId) !== pc) return;
      getSocket().emit("voice:signal", { channelId, targetSocketId: socketId, signal: { type: "offer", sdp: offer } });
    } catch {
      // 2026-12-13 1341 #18: 失敗した PC が現在の PC のときだけ落とす
      // (作り直した新しい PC を古い処理の失敗で切断しない)。
      if (pc && pcsRef.current.get(socketId) === pc) dropPeer(socketId);
    } finally {
      reofferInFlightRef.current.delete(socketId);
    }
  }, [createPC, dropPeer]);
  useEffect(() => { attemptReofferRef.current = attemptReoffer; }, [attemptReoffer]);

  const joinInner = useCallback(async (
    channelId: string,
    userId: string,
    name: string,
    video: boolean,
    extras?: { displayName?: string; avatarUrl?: string; stageAudience?: boolean; blockedUserIds?: Set<string> }
  ) => {
    // 2141 通話 #2: 参加前に取得したブロック一覧を即時反映する。
    if (extras?.blockedUserIds) blockedUserIdsRef.current = extras.blockedUserIds;
    // 2026-11-22 1341 #2: この参加試行の世代を取る。getUserMedia の待機中に
    // leave() されると世代が進むため、戻った時点で参加を取りやめる。
    const joinGen = ++joinGenRef.current;
    channelIdRef.current = channelId;
    userIdRef.current = userId;
    // 2026-12-12 連続スイープ 2141 通話 #1: 前チャンネルの聴衆フラグを
    // 持ち越さない。
    // 2026-12-13 1341 #5: ステージ可否は参加前に確定して extras で受け取る。
    // StagePanel の effect だけに頼ると、参加処理中に別画面へ移動した場合に
    // フラグが立たず聴衆が話せてしまう。初期マイク／カメラもこの値で閉じる。
    const initialStageAudience = !!extras?.stageAudience;
    stageAudienceRef.current = initialStageAudience;
    setStageAudienceState(initialStageAudience);
    // 2026-12-15 連続スイープ 0541 #17: 聴衆はマイク許可なしで参加する。
    // 従来は聞くだけでも getUserMedia が必須で、拒否すると参加自体
    // できなかった。聴衆は空ストリームで入り、昇格時にマイクを取得する。
    // 通常参加でマイク取得に失敗した場合も、参加を潰さず聞くだけ
    // (recvonly) で入る。カメラ付き取得の失敗は従来どおり音声のみで
    // 1回取り直してから判定する (1341 #11)。
    let stream: MediaStream;
    let listenOnly = false;
    if (initialStageAudience) {
      stream = new MediaStream();
      listenOnly = true;
      video = false;
    } else {
      try {
        // 2026-12-13 連続スイープ 2141 #39: 保存済みカメラ抜去時の
        // フォールバックも付ける (DM側と同型の二重フォールバック)。
        stream = await getUserMediaWithSavedMicFallback(() => getUserMediaWithSavedVideoFallback(() => navigator.mediaDevices.getUserMedia({
          video: callVideoConstraints(video),
          audio: callAudioConstraints({ noiseSuppression: noiseSuppressionRef.current }),
        })));
      } catch (e) {
        let audioOnly: MediaStream | null = null;
        // 案内文言はマイク側のエラーで決める (初回エラーはカメラ側の
        // 場合があるため、音声のみ再取得のエラーを優先する)。
        let micError: unknown = e;
        if (video) {
          audioOnly = await getUserMediaWithSavedMicFallback(() => navigator.mediaDevices.getUserMedia({
            video: false,
            audio: callAudioConstraints({ noiseSuppression: noiseSuppressionRef.current }),
          })).catch((err) => { micError = err; return null; });
        }
        if (audioOnly) {
          stream = audioOnly;
          video = false;
          window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "カメラが使えないため、音声のみで参加します", kind: "discord" } }));
        } else {
          // 2026-12-15 ボイス班: マイクだけ拒否／故障でも、カメラ参加を
          // 希望していた場合は映像のみで参加する (従来はカメラまで
          // 落ちて聞くだけになった)。listenOnly は「マイク無し」の
          // 意味で付け、映像は effectiveVideo 側で生かす。
          const videoOnly = video
            ? await getUserMediaWithSavedVideoFallback(() => navigator.mediaDevices.getUserMedia({
                video: callVideoConstraints(true),
                audio: false,
              })).catch(() => null)
            : null;
          stream = videoOnly ?? new MediaStream();
          listenOnly = true;
          if (!videoOnly) video = false;
          // 権限拒否時は再試行の道筋まで案内する (汎用文言だけでは
          // 学校PC等で許可設定を直せなかった)。
          const micReason = (micError as { name?: string })?.name === "NotAllowedError"
            ? "ブラウザのサイト設定でマイクを許可してから、ミュートボタンでオンにしてください"
            : (micError as { name?: string })?.name === "NotFoundError"
              ? "マイクが見つかりません。接続を確認してから、ミュートボタンでオンにしてください"
              : (micError as { name?: string })?.name === "NotReadableError"
                ? "マイクが他のアプリで使われています。他のアプリを閉じてから、ミュートボタンでオンにしてください"
                : "ミュートボタンでマイクをオンにできます";
          window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: `マイクが使えないため、${videoOnly ? "カメラのみで" : "聞くだけで"}参加します。${micReason}`, kind: "discord" } }));
        }
      }
    }
    listenOnlyRef.current = listenOnly;
    // 2026-11-22 1341 #2: 待機中に抜けていたら、取得したストリームを即止めて
    // 参加しない。止めないと許可後に voice:join が送られマイクが生きたまま残る。
    if (joinGen !== joinGenRef.current) {
      stream.getTracks().forEach((t) => t.stop());
      return false;
    }
    // 2026-12-13 連続スイープ 0541 #5: 取得完了時点で最新の ref 群から
    // 初期状態を決める。許可待ちの間にデフン／ミュート／聴衆化／PTT切替
    // されても、参加開始時点の古い audioEnabled でマイクが開かない。
    // audioEnabled (意図) 自体は最新値を保ち、トラックとサーバー申告だけ
    // デフン・聴衆・PTT で閉じる。
    const audioIntent = audioEnabledRef.current;
    const initialAudio = audioIntent && !listenOnly && !deafenedRef.current && !stageAudienceRef.current && !pttEnabledRef.current;
    stream.getAudioTracks().forEach((t) => { t.enabled = initialAudio; });
    const effectiveVideo = video && !stageAudienceRef.current && stream.getVideoTracks().some((t) => t.readyState === "live");
    stream.getVideoTracks().forEach((t) => { t.enabled = effectiveVideo; });
    localStreamRef.current = stream;
    setLocalStream(stream);
    // 2026-12-07 blitz I班 #17: カメラ／マイクのトラックに onended を付ける。
    // デバイスを抜くとトラックが ended になり、state を OFF に倒してトーストを出す。
    stream.getAudioTracks().forEach((t) => { t.onended = () => handleAudioTrackEnded(t, joinGen); attachTrackMuteHandlers(t, joinGen); });
    stream.getVideoTracks().forEach((t) => { t.onended = () => handleVideoTrackEnded(t, joinGen); attachTrackMuteHandlers(t, joinGen); });
    setVideoEnabled(effectiveVideo);
    videoEnabledRef.current = effectiveVideo;
    // 0541 #17: 聞くだけ参加 (聴衆以外) はマイクOFF表示にし、
    // ミュートボタンの押下で取得経路に入れる。聴衆は昇格時の
    // 復帰のため意図を残す。
    const shownAudioIntent = listenOnly && !initialStageAudience ? false : audioIntent;
    setAudioEnabled(shownAudioIntent);
    audioEnabledRef.current = shownAudioIntent;
    setJoined(true);

    const s = getSocket();
    // 2026-11-27 2141 #3 [Low]: 承諾／拒否の判定用リスナー。emit の前に登録する
    // （emit 後に登録するとサーバーの即時応答を取りこぼす）。永続ハンドラ
    // （onVoiceState／onJoinDenied）とは別の一時リスナーで、判定後に外す。
    let resolveVerdict: (v: "accepted" | "denied") => void = () => {};
    const verdictPromise = new Promise<"accepted" | "denied">((resolve) => { resolveVerdict = resolve; });
    // 2026-12-04 1341 #12: voice:state は他人の出入りでも届くため、参加者
    // 一覧に自分の socketId が含まれるときだけ承諾とみなす。従来は到着
    // だけで承諾し、直後に拒否されても参加音が鳴って一瞬「参加中」になった。
    const onVerdictState = ({ channelId: cid, participants }: any) => {
      if (cid !== channelId) return;
      if (Array.isArray(participants) && !participants.some((p: any) => p?.socketId === s.id)) return;
      resolveVerdict("accepted");
    };
    const onVerdictDenied = ({ channelId: cid }: any) => { if (cid === channelId) resolveVerdict("denied"); };
    s.on("voice:state", onVerdictState);
    s.on("voice:join-denied", onVerdictDenied);
    s.emit("voice:join", {
      channelId,
      userId,
      name,
      video: effectiveVideo,
      audio: initialAudio,
      displayName: extras?.displayName,
      avatarUrl: extras?.avatarUrl,
    });

    const onVoiceState = ({ channelId: cid, participants }: any) => {
      if (cid !== channelId) return;
      // 2026-12-07 blitz I班 #24(a): 参加者一覧に無い socketId の PC は
      // dropPeer する。voice:peer-left の取りこぼしで画面から消えた相手の
      // PC が残り続け、マイク送信・受信を続けるのを防ぐ。
      const liveIds = new Set(((participants as any[]) || []).map((p: any) => p?.socketId).filter(Boolean));
      voiceStateReceivedRef.current = true;
      knownPeerIdsRef.current = new Set(Array.from(liveIds).filter((id) => id !== s.id));
      // 2026-12-15 ボイス班: 表示情報キャッシュを最新化し、一覧から
      // 消えた相手分は捨てる (タイル復元用。stream は保持しない)。
      for (const p of ((participants as any[]) || [])) {
        if (p?.socketId && p.socketId !== s.id) {
          const prevMeta = peerMetaRef.current.get(p.socketId);
          peerMetaRef.current.set(p.socketId, { ...p, speakingLevel: prevMeta?.speakingLevel ?? 0, stream: undefined });
        }
      }
      for (const sid of Array.from(peerMetaRef.current.keys())) {
        if (!liveIds.has(sid)) peerMetaRef.current.delete(sid);
      }
      for (const sid of Array.from(pcsRef.current.keys())) {
        if (!liveIds.has(sid)) dropPeer(sid, false);
      }
      for (const sid of Array.from(droppedPeersRef.current)) {
        if (!liveIds.has(sid)) { droppedPeersRef.current.delete(sid); clearReofferTimer(sid); }
      }
      for (const sid of Array.from(pendingCandidatesRef.current.keys())) {
        if (!liveIds.has(sid)) pendingCandidatesRef.current.delete(sid);
      }
      // 2026-12-13 連続スイープ 0541 #6: 一覧にいるのに PC が無い相手
      // (ICE失敗で落としたゾンビ) へ再offerする。初回参加者は
      // droppedPeersRef に無いため対象外 (相手が offer する)。
      for (const sid of knownPeerIdsRef.current) {
        if (pcsRef.current.has(sid)) continue;
        if (droppedPeersRef.current.has(sid)) {
          attemptReofferRef.current?.(sid);
        } else if (!reofferTimersRef.current.has(sid)) {
          // 再接続直後など、相手の offer を取りこぼした場合の救済。
          // 通常は相手が offer して PC ができるため、6秒待って
          // まだ無ければこちらから offer する (glare は onSignal 側で解消)。
          const timer = window.setTimeout(() => {
            reofferTimersRef.current.delete(sid);
            if (knownPeerIdsRef.current.has(sid) && !pcsRef.current.has(sid)) {
              attemptReofferRef.current?.(sid);
            }
          }, 6000);
          reofferTimersRef.current.set(sid, timer);
        }
      }
      setPeers((prev) => {
        const selfSocketId = s.id;
        const next = participants
          .filter((p: any) => p.socketId !== selfSocketId)
          .map((p: any) => {
            const existing = prev.find((e) => e.socketId === p.socketId);
            // 2141 #2: 非スピーカーの既存ストリームはトラックを無効化して
            // 再生を止め、スピーカーへ戻ったら有効化し直す。
            if (existing?.stream) {
              existing.stream.getTracks().forEach((t) => {
                const shouldEnable = p.canSpeak !== false && (t.kind === "audio"
                  ? !!(p.audio || p.screenSharing)
                  : !!(p.video || p.screenSharing));
                if (t.enabled !== shouldEnable) t.enabled = shouldEnable;
              });
            }
            return { ...p, speakingLevel: existing?.speakingLevel ?? 0, stream: existing?.stream };
          });
        // 2026-12-13 連続スイープ 0541 #30: 内容が同じなら配列を作り直さない。
        const unchanged = prev.length === next.length && prev.every((e, i) => {
          const n = next[i];
          return e.socketId === n.socketId && e.userId === n.userId && e.name === n.name
            && e.displayName === n.displayName && e.avatarUrl === n.avatarUrl
            && e.video === n.video && e.audio === n.audio
            && e.screenSharing === n.screenSharing && e.deafened === n.deafened
            && e.canSpeak === n.canSpeak
            && e.stream === n.stream;
        });
        return unchanged ? prev : next;
      });
    };
    const onAudioChanged = ({ socketId, audio }: any) => {
      const meta = peerMetaRef.current.get(socketId);
      if (meta) peerMetaRef.current.set(socketId, { ...meta, audio: !!audio });
      // #13: ミュート表示になったら受信音声トラックも即止める
      // (画面共有中はシステム音声があるため止めない)。
      const peerNow = peersRef.current.find((p) => p.socketId === socketId);
      if (!audio && peerNow?.stream && !peerNow.screenSharing) {
        peerNow.stream.getAudioTracks().forEach((t) => { try { t.enabled = false; } catch {} });
      }
      setPeers((prev) => {
        const peer = prev.find((p) => p.socketId === socketId);
        if (!peer || peer.audio === !!audio) return prev;
        return prev.map((p) => (p.socketId === socketId ? { ...p, audio: !!audio, speakingLevel: audio ? p.speakingLevel : 0 } : p));
      });
    };
    const onAudioLevel = ({ socketId, level }: any) => {
      // 2026-12-13 連続スイープ 0541 #30: 受信のたび全ピア配列を再生成
      // しない。0.05刻みに丸め、変化が無ければ prev をそのまま返す。
      const quantized = Math.round(Math.min(1, Math.max(0, Number(level) || 0)) * 20) / 20;
      setPeers((prev) => {
        const peer = prev.find((p) => p.socketId === socketId);
        if (!peer || peer.speakingLevel === quantized) return prev;
        return prev.map((p) => (p.socketId === socketId ? { ...p, speakingLevel: quantized } : p));
      });
    };
    // D5: 他人のデフン状態の変更。voice:state でも流れるが、こちらで即時反映する。
    const onDeafenChanged = ({ socketId, deafened }: any) => {
      const meta = peerMetaRef.current.get(socketId);
      if (meta) peerMetaRef.current.set(socketId, { ...meta, deafened: !!deafened });
      setPeers((prev) => {
        const peer = prev.find((p) => p.socketId === socketId);
        if (!peer || peer.deafened === !!deafened) return prev;
        return prev.map((p) => (p.socketId === socketId ? { ...p, deafened: !!deafened } : p));
      });
    };
    const onPeerJoined = async ({ socketId, userId: peerUserId, displayName, name, avatarUrl, video: peerVideo, audio: peerAudio, screenSharing: peerScreenSharing, deafened: peerDeafened, canSpeak: peerCanSpeak }: any) => {
      // D5: 参加の視覚フィードバック用に名前付きで記録する。
      // voice:peer-joined は他参加者にだけ届く（自分には voice:state が来る）。
      pushCallEvent("join", displayName || name || "参加者");
      knownPeerIdsRef.current.add(socketId);
      peerMetaRef.current.set(socketId, {
        socketId,
        userId: peerUserId,
        name: name || "",
        displayName: displayName ?? null,
        avatarUrl: avatarUrl ?? null,
        video: !!peerVideo,
        audio: peerAudio,
        screenSharing: !!peerScreenSharing,
        deafened: !!peerDeafened,
        canSpeak: peerCanSpeak,
        speakingLevel: 0,
      });
      droppedPeersRef.current.delete(socketId);
      reofferAttemptsRef.current.delete(socketId);
      reofferCooldownRef.current.delete(socketId);
      // 2141 通話 #2: ブロック相手とは PC を張らない (参加音も鳴らさない)。
      if (peerUserId && blockedUserIdsRef.current.has(peerUserId)) {
        closePeerConnectionOnly(socketId);
        return;
      }
      // 2026-12-13 連続スイープ 0541 #28: デフン中は参加音も鳴らさない。
      if (!deafenedRef.current) playUiSound("join");
      // 2026-12-07 blitz I班 #4: 既存PCを閉じてから作り直す。
      // voice:peer-joined の二重到着で孤児PCが残ると、古いマイク／カメラを
      // 送り続ける（DM側 2026-11-27 1341 #11 と同型。ハンドラを先に外すのは
      // 遅延 closed が新 PC を殺さないため）。
      const existingPc = pcsRef.current.get(socketId);
      if (existingPc) {
        existingPc.onconnectionstatechange = null;
        existingPc.close();
        pcsRef.current.delete(socketId);
        clearIceRecoveryTimer(socketId);
        iceRestartAttemptsRef.current.delete(socketId);
      }
      // #15: offer 作成・送信の失敗を握りつぶさない。未処理の rejected promise
      // になると無言で接続が止まるため、失敗時はピアを外してトーストを出す。
      let pc: RTCPeerConnection | null = null;
      try {
        pc = createPC(socketId, channelId, stream, userId);
        const offer = await withCallTimeout(pc.createOffer(), 10000);
        await withCallTimeout(pc.setLocalDescription(offer), 10000);
        s.emit("voice:signal", { channelId, targetSocketId: socketId, signal: { type: "offer", sdp: offer } });
      } catch {
        // 2026-12-13 1341 #18: 失敗した PC が現在の PC のときだけ落とす。
        if (pc && pcsRef.current.get(socketId) === pc) {
          dropPeer(socketId);
          window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "通話の接続に失敗しました" } }));
        }
      }
    };
    const onSignal = async ({ fromSocketId, signal }: any) => {
      // 2141 通話 #2: ブロック相手からのシグナルには応答しない
      // (サーバー側中継停止と二重の防壁。candidate も含む)。
      const senderMeta = peerMetaRef.current.get(fromSocketId)
        ?? peersRef.current.find((peer) => peer.socketId === fromSocketId);
      if (senderMeta?.userId && blockedUserIdsRef.current.has(senderMeta.userId)) {
        closePeerConnectionOnly(fromSocketId);
        return;
      }
      // 2141 #2: 非スピーカーからの送信方向付き offer/answer には応答しない
      // (サーバー側で中継が止まるはずだが、既存PC・競合への二重の防壁)。
      if (signal?.type === "offer" || signal?.type === "answer") {
        const senderPeer = peersRef.current.find((p) => p.socketId === fromSocketId);
        if (senderPeer?.canSpeak === false && sdpHasSendDirection(signal.sdp)) return;
      }
      // 2026-12-13 連続スイープ 0541 #28: 未知・退出済みピアからの
      // シグナルで孤児PCを作らない。voice:state 受信後は在籍確認できた
      // 相手だけ受ける (state 前は従来どおり受ける。順序競合で正規の
      // offer を落とさないため)。answer／candidate は PC が無ければ
      // 作らず、candidate は上限付きでキューだけする。
      const known = knownPeerIdsRef.current.has(fromSocketId);
      if (voiceStateReceivedRef.current && !known) return;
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
      // 2026-12-13 1341 #18: catch で同一性を確認するため、処理中の PC を
      // 外側にも記録する (glare で作り直したら記録も更新する)。
      let signalPc: RTCPeerConnection | null = null;
      try {
        let pc = pcsRef.current.get(fromSocketId);
        if (!pc) pc = createPC(fromSocketId, channelId, stream, userId);
        signalPc = pc;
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
            // 2026-11-26 0541 #2 [Med]: close() の connectionstatechange:
            // "closed" は非同期で発火し、古い PC に残ったハンドラが dropPeer を
            // 呼んで作り直したばかりの新 PC を閉じてしまう。close の前に
            // ハンドラを外し、遅延 closed が届いても何も起きないようにする。
            pc.onconnectionstatechange = null;
            pc.close();
            pcsRef.current.delete(fromSocketId);
            pc = createPC(fromSocketId, channelId, stream, userId);
            signalPc = pc;
            // 2026-12-07 blitz I班 #24(b): 作り直した PC は ICE 再試行回数を
            // リセットする。引き継ぐと、2回失敗した直後の作り直しが次の一失敗で
            // 即切断される。
            iceRestartAttemptsRef.current.delete(fromSocketId);
          }
          await withCallTimeout(pc.setRemoteDescription(new RTCSessionDescription(signal.sdp)), 10000);
          await flushPendingCandidates();
          // 2141 #2: 聴衆の answer は全 m-line recvonly にする (相手の
          // 画面共有音声など、こちらに無いトランシーバーが setRemote で
          // 増えた場合も送信方向にしない)。
          if (stageAudienceRef.current) {
            pc.getTransceivers().forEach((tr) => { try { tr.direction = "recvonly"; } catch {} });
          } else if (serverMutedRef.current) {
            // 2141 通話 #1: サーバーミュート中の answer は音声 recvonly。
            pc.getTransceivers().forEach((tr) => {
              const kind = tr.receiver.track?.kind || tr.sender.track?.kind;
              if (kind === "audio") {
                try { tr.direction = "recvonly"; } catch {}
              }
            });
          } else if (listenOnlyRef.current) {
            // 0541 #17: マイク無し参加は音声だけ recvonly にする
            // (カメラ・画面共有の映像は送れる)。
            pc.getTransceivers().forEach((tr) => {
              const kind = tr.receiver.track?.kind || tr.sender.track?.kind;
              if (kind === "audio" && !tr.sender.track) {
                try { tr.direction = "recvonly"; } catch {}
              }
            });
          }
          const answer = await withCallTimeout(pc.createAnswer(), 10000);
          await withCallTimeout(pc.setLocalDescription(answer), 10000);
          s.emit("voice:signal", { channelId, targetSocketId: fromSocketId, signal: { type: "answer", sdp: answer } });
        } else if (signal.type === "answer") {
          // 2026-11-26 1341 #12 (Team C): glare で両側が PC を作り直した直後
          // の古い answer は無視する。signalingState が stable の PC に
          // answer を setRemoteDescription すると InvalidStateError になり、
          // 下の catch が dropPeer＋トーストでピアごと切断してしまう。
          // offer 分岐の !== "stable" ガードと同じ考え方。安定済み＝既に
          // 有効なリモート記述があるため、この answer は陳腐。
          if (pc.signalingState === "stable") return;
          await withCallTimeout(pc.setRemoteDescription(new RTCSessionDescription(signal.sdp)), 10000);
          await flushPendingCandidates();
        } else if (signal.type === "candidate") {
          // ICE 候補が remote SDP より先に届くことがある。未設定時はキューし、
          // offer／answer 適用後に流し込む。黙って捨てると接続が間欠的に失敗する。
          if (!pc.remoteDescription) {
            const pending = pendingCandidatesRef.current.get(fromSocketId) || [];
            if (pending.length < 50) pending.push(signal.candidate);
            pendingCandidatesRef.current.set(fromSocketId, pending);
          } else {
            try { await pc.addIceCandidate(new RTCIceCandidate(signal.candidate)); } catch {}
          }
        }
      } catch {
        // 2026-12-13 1341 #18: 失敗した PC が現在の PC のときだけ落とす
        // (古い offer 処理の遅延失敗が作り直した新しい PC を切断しない)。
        if (signalPc && pcsRef.current.get(fromSocketId) === signalPc) {
          dropPeer(fromSocketId);
          window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "通話の接続に失敗しました" } }));
        }
      }
    };
    const onPeerLeft = ({ socketId }: any) => {
      // D5: 退出の視覚フィードバック用。名前は消す前の peers から引く。
      // （接続失敗時の dropPeer 経路では出さない。あくまで明示的な退出のみ）
      const leaving = peersRef.current.find((p) => p.socketId === socketId);
      if (leaving) pushCallEvent("leave", leaving.displayName || leaving.name || "参加者");
      if (!deafenedRef.current) playUiSound("leave");
      knownPeerIdsRef.current.delete(socketId);
      reofferAttemptsRef.current.delete(socketId);
      reofferCooldownRef.current.delete(socketId);
      dropPeer(socketId, false);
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
      // 2026-11-29 2141 #15: 5秒フォールバックで参加済み扱いになった後の遅延拒否。
      // join() は既に true を返し VoiceCallContext が target を保持したままの
      // ため、ここで app:voice-join-denied を送り、コンテキスト側で target を
      // 消して「通話中」パネル／「参加中」バッジを落とす。verdict 解決前
      // （5秒以内の拒否）は join() が throw してコンテキストの catch が
      // target を消すため送らない。
      if (joinVerdictResolvedRef.current) {
        window.dispatchEvent(new CustomEvent("app:voice-join-denied", { detail: { channelId: cid, reason } }));
      }
      // 2026-11-22 1341 #6: reason=replaced は別タブで参加し直した旧タブ。
      // エラーではないため「参加できませんでした」は出さず、DM側と同じ文言で
      // 静かに抜ける（CallModal の call:join-denied replaced と同じ扱い）。
      if (reason === "replaced") {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "別のタブで通話に参加したため、このタブの通話を終了しました" } }));
        return;
      }
      const text = reason === "full"
        ? "このボイスチャンネルは満員です"
        : reason === "timeout"
          ? "タイムアウト中はボイスチャンネルに参加できません"
          : reason === "channel-deleted"
            ? "チャンネルが削除されたため、通話を終了しました"
            : reason === "removed"
              ? "権限が無くなったため、通話を終了しました"
              : reason === "blocked"
                ? "ブロック関係のため、通話を終了しました"
                : reason === "moderation"
                  ? "モデレーターによりボイスチャンネルから切断されました"
                  : reason === "moderation-cooldown"
                    ? "モデレーターにより切断されたため、しばらく参加できません"
                    : reason === "in-other-call"
                      ? "別の通話に参加中のため、参加できません"
                // 2026-12-15 グループ通話調査: サーバーが返す
                // rate-limited / dm-call-active が汎用文言に落ちていた。
                : reason === "rate-limited"
                  ? "参加が短時間に集中しています。少し待ってからもう一度お試しください"
                  : reason === "dm-call-active"
                    ? "DM通話中です。DM通話を終了してから参加してください"
                    : "通話に参加できませんでした";
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text } }));
    };

    voiceStateHandlerRef.current = onVoiceState;
    peerJoinedHandlerRef.current = onPeerJoined;
    signalHandlerRef.current = onSignal;
    peerLeftHandlerRef.current = onPeerLeft;
    joinDeniedHandlerRef.current = onJoinDenied;
    deafenChangedHandlerRef.current = onDeafenChanged;
    s.on("voice:state", onVoiceState);
    s.on("voice:peer-joined", onPeerJoined);
    s.on("voice:join-denied", onJoinDenied);
    s.on("voice:signal", onSignal);
    s.on("voice:peer-left", onPeerLeft);
    s.on("voice:audio-changed", onAudioChanged);
    s.on("voice:audio-level", onAudioLevel);
    s.on("voice:deafen-changed", onDeafenChanged);
    // サウンドボード: 同じボイスチャンネルの誰かが効果音を鳴らした。
    // <audio> 要素 (HTMLAudioElement) で再生する。ブラウザの自動再生制限で
    // 弾かれた場合は無音でスキップする (参加時のクリック操作があれば通常は鳴る)。
    const onSoundboardPlayed = ({ audioUrl, userId }: any) => {
      if (!audioUrl) return;
      // 1741 #1: 修正前に登録された任意ホストの URL が残っていても再生しない
      // (POST 側の allowlist と二重の防御。new Audio() の時点で取得が走るため、
      // 再生前に弾く必要がある)。
      if (!isAllowedPostImageUrl(audioUrl)) return;
      // #13: デフン中はサウンドボードも聞こえない（Discord と同じ）。
      // <video> の muted では止まらないため、ここで再生自体をスキップする。
      if (deafenedRef.current) return;
      // 2026-12-16 日次 #13: ブロック相手のサウンドボードは鳴らさない。
      if (userId && blockedUserIdsRef.current.has(userId)) return;
      // 2026-12-13 1341 #16: 同時再生は1本まで。長尺音声を3秒ごとに
      // 重ねて鳴らせないよう、既存の再生（開始待ち含む）を止めてから鳴らす。
      stopSoundboardAudios();
      try {
        const audio = new Audio(audioUrl);
        // #13: 鳴らした相手の音量設定（PeerTile のスライダーと同じ
        // xcord.peerVolumes）を適用する。設定が無ければ 1（= 従来の 0.8）。
        let peerVolume = 1;
        if (userId) {
          try {
            const map = JSON.parse(localStorage.getItem("xcord.peerVolumes") || "{}");
            const v = map[userId];
            if (typeof v === "number" && v >= 0 && v <= 2) peerVolume = v;
          } catch {}
        }
        audio.volume = Math.min(1, 0.8 * peerVolume);
        soundboardAudiosRef.current.add(audio);
        const clearSoundboardTimer = () => {
          const t = soundboardTimersRef.current.get(audio);
          if (t !== undefined) { window.clearTimeout(t); soundboardTimersRef.current.delete(audio); }
        };
        audio.onended = () => { clearSoundboardTimer(); soundboardAudiosRef.current.delete(audio); };
        // 2141 次点: 再生位置でも5秒で打ち切る (タイマーと二重の防壁)。
        audio.ontimeupdate = () => {
          if (audio.currentTime >= 5) {
            clearSoundboardTimer();
            try { audio.pause(); } catch {}
            soundboardAudiosRef.current.delete(audio);
          }
        };
        // 2026-12-12 連続スイープ 通話 #9: 選択済みスピーカーへ出す
        // （付けないと OS 既定から鳴り、通話音声と出力先が食い違う）。
        // 2026-12-13 連続スイープ 0541 #30: setSinkId 完了を待ってから
        // 再生する。待機中に出力先が切り替わったら最新で付け直す。
        // 待機中にデフン／退出したら鳴らさない。
        void (async () => {
          let gen = soundboardSpeakerGenRef.current;
          await applyCallSpeaker(audio);
          while (gen !== soundboardSpeakerGenRef.current) {
            gen = soundboardSpeakerGenRef.current;
            await applyCallSpeaker(audio);
          }
          if (deafenedRef.current || channelIdRef.current !== channelId || !soundboardAudiosRef.current.has(audio)) {
            soundboardAudiosRef.current.delete(audio);
            return;
          }
          try {
            await audio.play();
          } catch {
            soundboardAudiosRef.current.delete(audio);
            return;
          }
          // 2141 次点: 再生開始から5秒で打ち切る (登録時の自己申告
          // durationSec が嘘でも長尺音声が鳴り続けない)。
          if (soundboardAudiosRef.current.has(audio)) {
            const timer = window.setTimeout(() => {
              soundboardTimersRef.current.delete(audio);
              try { audio.pause(); } catch {}
              soundboardAudiosRef.current.delete(audio);
            }, 5000);
            soundboardTimersRef.current.set(audio, timer);
          }
        })();
      } catch {}
    };
    soundboardHandlerRef.current = onSoundboardPlayed;
    s.on("soundboard:played", onSoundboardPlayed);
    // 2026-11-27 2141 #3 [Low]: サーバーの承諾／拒否を待ってから参加を完了する。
    // 従来は voice:join の emit 直後に return true していたため、拒否
    // （満員・DM通話中・タイムアウト）が届いても join() は正常終了し、
    // VoiceCallContext.join() も throw せず、GroupCallPanel の .catch が
    // 発火しないまま「通話中」パネルが残った。承諾はサーバーが join 成功時に
    // 必ず送る voice:state、拒否は voice:join-denied で判定する。
    // 5 秒以内に応答が無ければ従来通り参加したものとして進む（サーバー遅延時の後方互換）。
    joinVerdictResolvedRef.current = false;
    const verdict = await Promise.race([
      verdictPromise,
      new Promise<"accepted">((resolve) => window.setTimeout(() => resolve("accepted"), 5000)),
    ]);
    // 2026-11-29 2141 #15: verdict が解決した時点でフラグを立てる。これ以降に
    // 遅れて voice:join-denied が届いたら onJoinDenied が app:voice-join-denied
    // を送り、コンテキスト側で target を消す。
    joinVerdictResolvedRef.current = true;
    s.off("voice:state", onVerdictState);
    s.off("voice:join-denied", onVerdictDenied);
    if (verdict === "denied") {
      // onJoinDenied が既に cleanup＋理由トースト済み（登録順で先に走る）。
      throw new Error("voice-join-denied");
    }
    // 2026-12-07 blitz I班 #21: 5秒待ちの間に leave() されていたら参加しない。
    // verdict 解決後に世代を再確認し、変わっていれば取得済みストリームを止めて
    // false を返す（join() が参加音を鳴らさず、VoiceCallContext も target を
    // 確定しないため、「通話中」パネル・参加中バッジが復活しない）。
    if (joinGen !== joinGenRef.current || channelIdRef.current !== channelId) {
      stream.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
      setLocalStream(null);
      cleanup();
      return false;
    }
    // 2026-12-07 blitz I班 #15: 通話中は画面スリープを防ぐ（参加が確定した時点で取得）。
    // 2026-12-13 連続スイープ 2141 #46: 取得済みなら二重取得しない。
    if (!wakeLockHeldRef.current) {
      wakeLockHeldRef.current = true;
      acquireCallWakeLock();
    }
    return true;
  }, [createPC, dropPeer, pushCallEvent, handleAudioTrackEnded, handleVideoTrackEnded, attachTrackMuteHandlers, cleanup, stopSoundboardAudios]);

  // 二重参加ガード付きの参加処理。連打・二重実行で getUserMedia と
  // ソケットハンドラが重複登録されるのを防ぐ。参加ボタン側は joining で無効化する。
  // 2026-12-04 1341 #10: 参加できたかどうかを boolean で返す。参加処理の
  // 実行中に呼ばれたら false を返し (従来は無言の undefined)、呼び出し元
  // (VoiceCallContext) が対象チャンネルの書き換えをしないようにする。
  // 既に同じチャンネルに参加済みの場合は true (参加状態は成立している)。
  const join = useCallback(async (
    channelId: string,
    userId: string,
    name: string,
    video: boolean,
    extras?: { displayName?: string; avatarUrl?: string; stageAudience?: boolean; blockedUserIds?: Set<string> }
  ): Promise<boolean> => {
    if (joiningRef.current) return false;
    // 既に同じチャンネルに参加済み（ストリーム取得済み）なら何もしない。
    if (channelIdRef.current === channelId && localStreamRef.current) return true;
    joiningRef.current = true;
    setJoining(true);
    try {
      // 2026-11-22 1341 #2: 待機中に抜けて参加が取りやめになった場合は、
      // 参加音・カメラ再送をしない。
      const joinedOk = await joinInner(channelId, userId, name, video, extras);
      if (!joinedOk) return false;
      if (!deafenedRef.current) playUiSound("join");
      // #15 フォローアップ (2026-11-21 2141): サーバーは join 時の申告フラグを
      // 無視して video=false で初期化するため、カメラONで参加した場合は
      // join 直後に toggle で送り直す。同じソケットからの emit は順序通りに
      // 処理されるため join の後になる。
      // 2026-12-04 1341 #11: カメラ取得に失敗して音声のみで参加した場合は
      // ビデオトラックが無いため再送しない (送ると相手にカメラONと誤表示される)。
      if (videoEnabledRef.current && localStreamRef.current?.getVideoTracks().some((t) => t.enabled)) {
        getSocket().emit("voice:toggle-video", { channelId, video: true });
      }
      // 2026-12-13 連続スイープ 2141 #13: verdict 待ち中 (setJoined 済みだが
      // サーバー部屋へ未挿入) のミュート／画面共有トグルは部屋挿入前で
      // 捨てられるため、参加成功直後に現在の音声状態と画面共有も再送する
      // (映像・デフンだけ再送していた双子漏れ)。音声は最新 ref 群で決める。
      getSocket().emit("voice:toggle-audio", { channelId, audio: micTrackEnabledFromRefs() });
      if (screenTrackRef.current && screenTrackRef.current.readyState === "live") {
        getSocket().emit("voice:toggle-screenshare", { channelId, screenSharing: true });
      }
      return true;
    } finally {
      joiningRef.current = false;
      setJoining(false);
    }
  }, [joinInner, micTrackEnabledFromRefs]);

  const leave = useCallback(() => {
    // 2026-11-22 1341 #2: getUserMedia 待機中の参加試行を取り消す。
    // 世代を進めないと、許可後に joinInner が参加を完了してしまう。
    joinGenRef.current++;
    // 参加していない状態での leave（アンマウント時の掃除など）では音も鳴らさない。
    if (channelIdRef.current && !deafenedRef.current) {
      playUiSound("leave");
    }
    const s = getSocket();
    if (channelIdRef.current) s.emit("voice:leave", { channelId: channelIdRef.current });
    detachListeners();
    // localStream (state) ではなく localStreamRef を参照する。state はクロージャ経由で
    // 古い値を掴んだままになりうるため、明示的に leave() を呼ばない経路(アンマウント等)で
    // マイクが停止されないバグの原因になっていた。ref は常に最新のストリームを指す。
    localStreamRef.current?.getTracks().forEach((t) => t.stop());
    screenTrackRef.current?.stop();
    screenTrackRef.current = null;
    // #12: 画面共有のシステム音声トラックも止める。
    screenAudioTrackRef.current?.stop();
    screenAudioTrackRef.current = null;
    setScreenSharing(false);
    localStreamRef.current = null;
    setLocalStream(null);
    cleanup();
  }, [cleanup, detachListeners]);

  const toggleVideo = useCallback(async () => {
    const stream = localStreamRef.current;
    if (!stream) return;
    // 2026-12-07 blitz #1: この切替試行の世代を取る。getUserMedia の待機中に
    // leave() されると世代が進むため、戻った時点で取得したカメラを即止めて抜ける
    // (joinInner の joinGen と同じ方式)。ガード無しだと許可後に addTrack され、
    // ブラウザのカメラ表示が残り続ける。
    // 2026-12-13 連続スイープ 2141 #9: 共有ガードは再取得経路だけが取る。
    // 同期の ON／OFF は差し替え実行中でも通し、確定側が最新 ref 群で
    // enabled を決める (OFF を弾くと差し替え完了でカメラが開いたままになる)。
    const toggleGen = joinGenRef.current;
    let replacementGuardHeld = false;
    try {
    // #9: カメラ取得中 (許可待ち・再ネゴ中) の再クリックは捨てず
    // 意図を反転する。確定側が pendingVideoIntentRef を読む。
    if (pendingVideoIntentRef.current !== null) {
      pendingVideoIntentRef.current = !pendingVideoIntentRef.current;
      return;
    }
    const newState = !videoEnabled;
    // 2026-11-23 0541 #1: ステージの聴衆はカメラを出せない。OFF にする分
    // (newState=false) は通す (降格時に残った映像を消せるように)。
    if (stageAudienceRef.current && newState) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "ステージの聴衆はカメラを使えません", kind: "discord" } }));
      return;
    }
    let track: MediaStreamTrack | undefined = stream.getVideoTracks()[0];

    // 2026-12-07 blitz I班 #17: ended 済みのトラックはストリームに残ったまま
    // なので、ON 時は再取得が走るよう外して止める（無ければ下の getUserMedia 経路へ）。
    if (track && track.readyState === "ended") {
      stream.removeTrack(track);
      if (cameraTrackRef.current === track) cameraTrackRef.current = null;
      try { track.stop(); } catch {}
      track = undefined;
    }

    // 音声のみで参加した場合、映像トラックがまだ無いのでカメラを新たに取得して追加する
    if (newState && !track) {
      if (deviceReplacementRef.current) return;
      deviceReplacementRef.current = true;
      replacementGuardHeld = true;
      pendingVideoIntentRef.current = true;
      try {
        // 2026-12-11 連続スイープ 2141 通話 #3: 保存済みカメラ抜去時の
        // OverconstrainedError は既定カメラで取り直す（マイクと同型）。
        const camStream = await getUserMediaWithSavedVideoFallback(() => navigator.mediaDevices.getUserMedia({ video: callVideoConstraints(true) }));
        // 2026-12-07 blitz #1: 待機中に抜けていたら、取得したカメラを即止めて抜ける。
        if (toggleGen !== joinGenRef.current || localStreamRef.current !== stream) {
          camStream.getTracks().forEach((t) => t.stop());
          return;
        }
        track = camStream.getVideoTracks()[0];
        // #9: 確定までは無効にしておく。取得直後から enabled のまま
        // addTrack／再ネゴすると、キャンセル意図・降格が確定するまで
        // フレームが相手へ漏れた (マイク再取得の newTrack.enabled=false
        // と同型)。確定時に最新意図で開ける。
        if (track) track.enabled = false;
        // 2026-12-07 blitz I班 #17: 新しく取得したカメラにも onended を付ける。
        if (track) { track.onended = () => handleVideoTrackEnded(track as MediaStreamTrack, toggleGen); attachTrackMuteHandlers(track, toggleGen); }
        stream.addTrack(track);
        setLocalStream(new MediaStream(stream.getTracks()));

        // 2026-11-22 1341 #3: 画面共有中は映像 sender が画面トラックで
        // 塞がっている。ここでカメラを addTrack すると映像 sender が2本に
        // なり、相手にカメラが「○○の画面」として届く。共有中は sender に
        // 載せず、共有終了時の復帰用に覚えておくだけにする
        // （stopScreenShare が cameraTrackRef を sender へ戻す）。
        const sharingScreen = !!screenTrackRef.current && screenTrackRef.current.readyState === "live";
        if (sharingScreen) cameraTrackRef.current = track;
        const channelId = channelIdRef.current;
        const userId = userIdRef.current;
        if (channelId && userId && !sharingScreen) {
          // 2026-12-13 連続スイープ 0541 #28: カメラ切断後の再取得では
          // 古い映像 sender (ended／null) が残っている。addTrack すると
          // sender が2本になり、共有開始後もカメラが送られうるため、
          // 既存 sender へ replaceTrack する (再ネゴ不要)。sender が
          // 無い相手だけ addTrack＋再ネゴし、1人失敗しても成功した
          // 相手の分は巻き戻さない (全員失敗のときだけ例外で戻す)。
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
                applyVideoSenderBitrate(reusable, false, pcsRef.current.size);
                // 2141 #2: 聴衆時代の recvonly トランシーバーを再利用した
                // 場合は sendrecv へ戻して再ネゴする (戻さないとカメラが
                // 送信方向にならず相手に届かない)。
                const reusableTransceiver = pc.getTransceivers().find((tr) => tr.sender === reusable);
                if (reusableTransceiver && reusableTransceiver.direction === "recvonly") {
                  reusableTransceiver.direction = "sendrecv";
                  if (!(await sendVoiceOfferOrQueue(socketId, channelId))) throw new Error("camera-offer-failed");
                }
                for (const extra of videoSenders) {
                  if (extra !== reusable && extra.track && extra.track !== track) {
                    try { await extra.replaceTrack(null); } catch {}
                  }
                }
              } else {
                addedSender = pc.addTrack(track, stream);
                if (!(await sendVoiceOfferOrQueue(socketId, channelId))) throw new Error("camera-offer-failed");
              }
              succeeded += 1;
            } catch {
              // 追加しただけの sender は外す。既存 sender の差し替え失敗時は
              // sender 自体を残し、次回ONで再利用できるようにする。
              if (addedSender) { try { pc.removeTrack(addedSender); } catch {} }
            }
          }
          if (attempted > 0 && succeeded === 0) throw new Error("camera-renegotiate-failed");
          if (attempted > succeeded) {
            window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "一部の参加者へカメラ映像を送れませんでした" } }));
          }
        }
        // 2026-12-07 blitz #1: 再ネゴシエーションの待機中に抜けていたら、
        // 追加したカメラを外して止める（leave() は stream 内のトラックを
        // 止めるが、ここで videoEnabled を true にしてしまうのを防ぐ）。
        if (toggleGen !== joinGenRef.current) {
          stream.removeTrack(track);
          track.stop();
          setLocalStream(new MediaStream(stream.getTracks()));
          return;
        }
      } catch (mediaError) {
        // 2026-12-11 連続スイープ 2141 通話 #3: カメラ取得そのものの失敗
        // （保存カメラの抜去・拒否等）はここまで無言だった。track が無ければ
        // getUserMedia が失敗したということなのでトーストで知らせる。
        // 再ネゴシエーションの失敗時（track あり）は従来どおり無言で戻す。
        if (!track) {
          window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: callMediaErrorMessage(mediaError), kind: "discord" } }));
        }
        // #16: 再ネゴシエーション (createOffer 等) の失敗時は、追加済みの
        // トラックを戻さないとカメラが付いたまま UI だけ OFF 表示になる。
        // 取得済みのトラックを各 PC・ローカルストリームから外して止める。
        // (getUserMedia 自体の失敗時は track が無く何もしない)
        if (track) {
          stream.removeTrack(track);
          for (const pc of pcsRef.current.values()) {
            const sender = pc.getSenders().find((s) => s.track === track);
            // removeTrack すると sender が再利用できなくなるため null 差し替え。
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

    // 2026-12-12 連続スイープ 2141 通話 #5: カメラ取得中に降格して聴衆に
    // なっていたら、確定時にカメラを開けない (取得開始時のガードだけでは
    // 待機中の降格を拾えない)。
    const effectiveVideo = (pendingVideoIntentRef.current ?? newState) && !stageAudienceRef.current;
    setVideoEnabled(effectiveVideo);
    videoEnabledRef.current = effectiveVideo;
    if (channelIdRef.current) getSocket().emit("voice:toggle-video", { channelId: channelIdRef.current, video: effectiveVideo });
    // 2026-12-13 連続スイープ 2141 #9: OFF／ON は全映像トラックへ適用する。
    stream.getVideoTracks().forEach((t) => { t.enabled = effectiveVideo; });
    } finally {
      if (replacementGuardHeld) {
        deviceReplacementRef.current = false;
        pendingVideoIntentRef.current = null;
      }
    }
  }, [videoEnabled, handleVideoTrackEnded, attachTrackMuteHandlers]);

  const toggleAudio = useCallback(async () => {
    // PTT 中はボタン操作を無視し、Vキーだけがマイクを制御する。
    if (pttEnabledRef.current) return;
    const stream = localStreamRef.current;
    const nextAudioEnabled = !audioEnabled;
    // 2026-12-12 連続スイープ 2141 通話 #1: ステージの聴衆はマイクを
    // 開けられない（toggleVideo のカメラガードと同型。OFF 方向は通す）。
    // 従来は StagePanel の強制ミュート effect だけが防壁で、別画面へ
    // 移動すると cleanup で聴衆フラグが消えて常駐バーから話せてしまった。
    if (stageAudienceRef.current && nextAudioEnabled) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "ステージの聴衆はマイクを使えません", kind: "discord" } }));
      return;
    }
    // 2141 通話 #1: サーバーミュート中は自己解除できない。
    if (serverMutedRef.current && nextAudioEnabled) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "モデレーターによりミュートされています", kind: "discord" } }));
      return;
    }
    const track = stream?.getAudioTracks()[0];
    // 2026-12-07 blitz I班 #17: ended 済みマイクの ON は再取得する。
    // 0541 #17: マイク無し聞くだけ参加からの ON も同じ取得経路を使う。
    // OFF にするだけなら state だけ倒す（再取得しない）。
    if (stream && (!track || track.readyState === "ended")) {
      if (!nextAudioEnabled) {
        stream?.getAudioTracks().forEach((t) => { t.enabled = false; });
        setAudioEnabled(false);
        audioEnabledRef.current = false;
        if (channelIdRef.current) getSocket().emit("voice:toggle-audio", { channelId: channelIdRef.current, audio: false });
        return;
      }
      // 2026-12-11 連続スイープ 0541 通話 #6: 連打ガード。1回目の
      // getUserMedia 待機中に2回目が走ると両方とも再取得経路に入り、
      // 2本目のトラックが localStream に残る。1回目が落ち着くまで
      // 2回目は無視する（同期の enabled 切替だけの経路は await が
      // 無いためガード不要で、再取得経路だけを守る）。
      if (deviceReplacementRef.current) {
        // 2026-12-12 連続スイープ 2141 通話 #5: 再取得中の押下は無視せず
        // 意図として反転記録する (確定時に反映)。
        if (pendingAudioIntentRef.current !== null) pendingAudioIntentRef.current = !pendingAudioIntentRef.current;
        return;
      }
      deviceReplacementRef.current = true;
      pendingAudioIntentRef.current = true;
      try {
        // 2026-12-11 連続スイープ 2141 通話 #1: この再取得試行の世代を取る。
        // getUserMedia の待機中に leave() されると世代が進むため、戻った時点で
        // 取得したマイクを即止めて抜ける（toggleVideo と同じ方式）。
        const reGen = joinGenRef.current;
        const newStream = await getUserMediaWithSavedMicFallback(() => navigator.mediaDevices.getUserMedia({
          audio: callAudioConstraints({ noiseSuppression: noiseSuppressionRef.current }),
        }));
        // 2026-12-11 連続スイープ 2141 通話 #1: 待機中に抜けていたら、
        // 取得したマイクを即止めて抜ける。
        if (reGen !== joinGenRef.current) {
          newStream.getTracks().forEach((t) => t.stop());
          return;
        }
        const newTrack = newStream.getAudioTracks()[0];
        if (!newTrack) {
          newStream.getTracks().forEach((t) => t.stop());
          return;
        }
        // 2026-12-13 連続スイープ 2141 #9: 旧トラックが既にストリームから
        // 外れていたら確定しない (別経路の差し替えと競合した残骸を残さない)。
        if (track && !stream.getAudioTracks().includes(track)) {
          newTrack.stop();
          return;
        }
        const gen = joinGenRef.current;
        newTrack.onended = () => handleAudioTrackEnded(newTrack, gen); attachTrackMuteHandlers(newTrack, gen);
        // 2026-12-12 連続スイープ 2141 通話 #5: 確定までは無効にしておく
        // (旧マイクは ended で元々無音のため、開けたまま差し替える理由が無い。
        // replaceTrack 待機中にミュート／デフン／降格されても漏れない)。
        newTrack.enabled = false;
        // 0541 #17: 聞くだけ参加では音声 sender が recvonly
        // トランシーバー (track=null) のため、そこへ載せて sendrecv に
        // 戻し再ネゴする。sender 自体が無ければ addTrack＋再ネゴ。
        const renegotiateTargets: string[] = [];
        for (const [socketId, pc] of pcsRef.current.entries()) {
          try {
            let sender = track
              ? pc.getSenders().find((s) => s.track === track)
              : undefined;
            if (!sender) {
              const audioTransceiver = pc.getTransceivers().find((tr) => {
                const kind = tr.receiver.track?.kind || tr.sender.track?.kind;
                return kind === "audio" && tr.sender.track !== screenAudioTrackRef.current;
              });
              if (audioTransceiver) {
                sender = audioTransceiver.sender;
                if (audioTransceiver.direction === "recvonly") {
                  audioTransceiver.direction = "sendrecv";
                  renegotiateTargets.push(socketId);
                }
              }
            }
            if (sender) await sender.replaceTrack(newTrack);
            else {
              pc.addTrack(newTrack, stream);
              renegotiateTargets.push(socketId);
            }
          } catch {}
        }
        for (const socketId of renegotiateTargets) {
          const channelId = channelIdRef.current;
          if (!channelId) continue;
          await sendVoiceOfferOrQueue(socketId, channelId);
        }
        // 2026-12-11 連続スイープ 2141 通話 #1: replaceTrack の待機中に
        // 抜けていたら、新マイクを止めて抜ける（toggleVideo の2回目照合と同型）。
        if (reGen !== joinGenRef.current) {
          newTrack.stop();
          return;
        }
        if (track) {
          stream.removeTrack(track);
          try { track.stop(); } catch {}
        }
        stream.addTrack(newTrack);
        listenOnlyRef.current = false;
        // 2026-12-13 連続スイープ 2141 #9: 重複した旧音声トラックが残って
        // いたら止めて外す (ミュートが効かない2本目を残さない)。
        stream.getAudioTracks().filter((t) => t !== newTrack).forEach((t) => {
          stream.removeTrack(t);
          try { t.stop(); } catch {}
          for (const pc of pcsRef.current.values()) {
            const sender = pc.getSenders().find((s) => s.track === t);
            if (sender) { try { pc.removeTrack(sender); } catch {} }
          }
        });
        setLocalStream(new MediaStream(stream.getTracks()));
        // 2026-12-12 連続スイープ 2141 通話 #5: 無条件に開けない。再取得中の
        // ミュート押下 (pendingAudioIntentRef)・デフン・聴衆化を確定時点で
        // 反映する。PTT 中は state は意図どおりでもトラックは閉じたまま
        // (Vキーで開く。PTT を切った時の復元は audioEnabled を見る)。
        const desiredAudio = (pendingAudioIntentRef.current ?? true) && !deafenedRef.current && !stageAudienceRef.current;
        const trackEnabled = desiredAudio && !pttEnabledRef.current;
        newTrack.enabled = trackEnabled;
        setAudioEnabled(desiredAudio);
        audioEnabledRef.current = desiredAudio;
        if (channelIdRef.current) getSocket().emit("voice:toggle-audio", { channelId: channelIdRef.current, audio: trackEnabled });
      } catch (mediaError) {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: callMediaErrorMessage(mediaError), kind: "discord" } }));
      } finally {
        deviceReplacementRef.current = false;
        pendingAudioIntentRef.current = null;
      }
      return;
    }
    // 2026-12-13 連続スイープ 2141 #9: ミュート／解除は全音声トラックへ
    // 適用する ([0] のみだと未送信の2本目が開いたまま、表示と食い違う)。
    stream?.getAudioTracks().forEach((t) => { t.enabled = nextAudioEnabled; });
    setAudioEnabled(nextAudioEnabled);
    audioEnabledRef.current = nextAudioEnabled;
    if (channelIdRef.current) getSocket().emit("voice:toggle-audio", { channelId: channelIdRef.current, audio: nextAudioEnabled });
  }, [audioEnabled, handleAudioTrackEnded, attachTrackMuteHandlers]);

  // 画面共有: getDisplayMediaで取得したトラックに、送信中の映像トラックを差し替える(replaceTrack)
  const stopScreenShare = useCallback(async () => {
    stopGameShareWatch();
    const channelId = channelIdRef.current;
    // 2026-12-13 連続スイープ 0541 #28: 停止処理中に再開始されたら、
    // 古い停止処理が新しい共有の sender／表示を上書きしないよう世代で守る。
    const stopGen = ++screenShareGenRef.current;
    const stoppingTrack = screenTrackRef.current;
    stoppingTrack?.stop();
    if (screenTrackRef.current === stoppingTrack) screenTrackRef.current = null;
    // #12: 画面共有のシステム音声トラックも止め、各 PC から外す。
    // 2026-12-13 連続スイープ 0541 #30: sender 除去は m-line の無効化を
    // 相手へ伝える再ネゴシエーションが要る (止めるだけでは相手側に
    // ミュート済みトラックが残る)。除去した PC を覚えて後で offer する。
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
        if (sender) applyVideoSenderBitrate(sender, false, pcsRef.current.size);
      } catch {}
      for (const extra of videoSenders) {
        if (extra !== sender) { try { await extra.replaceTrack(null); } catch {} }
      }
    }
    if (screenShareGenRef.current !== stopGen) return;
    setScreenSharing(false);
    if (channelId) getSocket().emit("voice:toggle-screenshare", { channelId, screenSharing: false });
    if (channelId) {
      for (const socketId of renegotiateTargets) {
        if (screenShareGenRef.current !== stopGen) return;
        await sendVoiceOfferOrQueue(socketId, channelId);
      }
    }
  }, [stopGameShareWatch]);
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
    const channelId = channelIdRef.current;
    // 2026-12-14 連続スイープ 1341 #1: channelIdRef は getUserMedia
    // の前に立つため、それだけでは「参加取得中」でも共有を開始
    // できてしまい、参加失敗後も画面トラックが残って次回参加で
    // 勝手に配信された。ローカルストリーム取得済みを必須とし、
    // 弾く場合は渡されたトラックをここで止める (所有権はこの関数)。
    if (!channelId || !localStreamRef.current) {
      screenTrack.stop();
      screenAudioTrack?.stop();
      if (channelId) {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "参加が完了してから画面共有してください", kind: "discord" } }));
      }
      return false;
    }
    // 2026-12-13 1341 #9: ピッカー表示中に降格された場合に備え、取得後に
    // 聴衆かどうかを再確認する。聴衆ならトラックを止めて中止する
    // (開始前チェックだけではピッカー表示中の降格を拾えない)。
    if (stageAudienceRef.current) {
      screenTrack.stop();
      screenAudioTrack?.stop();
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "ステージの聴衆は画面共有できません", kind: "discord" } }));
      return false;
    }
    // 2026-12-07 blitz #1: この共有試行の世代を取る。replaceTrack／再ネゴの
    // 待機中に leave() されると世代が進むため、確定前に取得したトラックを
    // 止めて共有開始を取りやめる（toggleVideo と同じ方式）。
    const shareGen = joinGenRef.current;
    const startGen = ++screenShareGenRef.current;
    screenTrackRef.current = screenTrack;
    // 2026-11-26 1341 #14 (Team C): onended はトラック取得直後に設定する。
    // 従来は再ネゴシエーション完了後 (:785) だったため、共有開始直後の短い
    // 間にブラウザの「共有を停止」を押すとトラックだけ終わって共有中表示が
    // 残った。ロールバック時 (renegotiated === 0) の screenTrack.stop() で
    // onended が発火しても、stopScreenShare は ref が null 済みで無害
    // (screenSharing はまだ true になっていない)。
    screenTrack.onended = () => {
      // 再開始済みの新しい共有を古いトラックの ended で止めない。
      if (screenTrackRef.current === screenTrack) void stopScreenShare();
    };
    // 自分の共有画面を専用エリアに映すためのストリーム (localStream はカメラのまま)。
    setLocalScreenStream(new MediaStream([screenTrack]));
    // 現在のカメラ映像トラックを覚えておく(共有終了時に戻すため)
    cameraTrackRef.current = localStreamRef.current?.getVideoTracks()[0] || cameraTrackRef.current;
    // システム音声トラックが取れたら覚えておく（途中参加者向け・停止時に使う）。
    screenAudioTrackRef.current = screenAudioTrack;

    // 音声のみ参加時は映像 sender が無く addTrack しただけでは相手に届かない
    // (m-line の追加には再ネゴシエーションが必要)。addTrack した PC は
    // 覚えておき、後で再 offer する (toggleVideo と同じ方式)。
    const renegotiateTargets: string[] = [];
    // 2026-12-08 0541 #4: replaceTrack／addTrack は1台ずつ try/catch する。
    // 失敗 (相手の切断と重なった等) を握りつぶすと、共有トラックだけ生き残って
    // ブラウザの「画面を共有中」表示が残る。失敗したら共有自体を取りやめる。
    const addedVideoSenders: { pc: RTCPeerConnection; sender: RTCRtpSender }[] = [];
    let shareFailed = false;
    // 2026-12-13 1341 #17: 共有開始のロールバック。追加しただけの sender は
    // 外し、カメラから差し替えた sender はカメラへ戻す。区別せず
    // removeTrack するとカメラ sender まで壊れ、以後カメラを送れなくなる。
    const rollbackShareSenders = async (onlyPc?: RTCPeerConnection) => {
      for (const pc of pcsRef.current.values()) {
        if (onlyPc && pc !== onlyPc) continue;
        const sender = pc.getSenders().find((snd) => snd.track === screenTrack);
        if (sender) {
          if (addedVideoSenders.some((a) => a.pc === pc && a.sender === sender)) {
            try { pc.removeTrack(sender); } catch {}
          } else {
            try { await sender.replaceTrack(cameraTrackRef.current ?? null); } catch {}
          }
        }
        if (screenAudioTrack) {
          const audioSender = pc.getSenders().find((snd) => snd.track === screenAudioTrack);
          if (audioSender) { try { pc.removeTrack(audioSender); } catch {} }
        }
      }
    };
    for (const [socketId, pc] of pcsRef.current.entries()) {
      try {
        const videoSenders = pc.getSenders().filter((snd) => snd.track?.kind === "video" || snd.track === null);
        const sender = videoSenders.find((snd) => snd.track?.kind === "video") || videoSenders[0];
        if (sender) {
          await withCallTimeout(sender.replaceTrack(screenTrack), 10000);
          applyVideoSenderBitrate(sender, true, pcsRef.current.size);
          // 2141 #2: 聴衆時代の recvonly トランシーバーなら sendrecv へ
          // 戻し、再ネゴ対象に含める。
          const senderTransceiver = pc.getTransceivers().find((tr) => tr.sender === sender);
          if (senderTransceiver && senderTransceiver.direction === "recvonly") {
            senderTransceiver.direction = "sendrecv";
            if (!renegotiateTargets.includes(socketId)) renegotiateTargets.push(socketId);
          }
          // 映像 sender が複数残っていたら画面以外は止める (カメラ漏れ防止)。
          for (const extra of videoSenders) {
            if (extra !== sender && extra.track) { try { await extra.replaceTrack(null); } catch {} }
          }
        }
        // #1(a): ストリーム無しで addTrack すると受信側の ontrack で
        // e.streams が空になり、既存ストリーム (音声含む) が undefined で
        // 上書きされて共有者の声が止まる。ローカルストリームを渡すことで
        // 受信側は音声＋画面の入ったストリームを受け取る。
        else {
          const added = pc.addTrack(screenTrack, localStreamRef.current ?? new MediaStream([screenTrack]));
          applyVideoSenderBitrate(added, true, pcsRef.current.size);
          addedVideoSenders.push({ pc, sender: added });
          renegotiateTargets.push(socketId);
        }
        // #12: システム音声はマイクとは別の音声トラックとして送る
        // （マイクの sender を replaceTrack すると自分の声が消えるため）。
        // addTrack は新しい m-line になるので再ネゴシエーションが必要。
        if (screenAudioTrack && screenAudioTrack.readyState === "live") {
          // 2026-12-16 連続スイープ 0541 #11: 開始処理中に参加したピアは
          // createPC で既に画面音声を載せている。二重 sender を作らない。
          if (!pc.getSenders().some((snd) => snd.track === screenAudioTrack)) {
            pc.addTrack(screenAudioTrack, new MediaStream([screenAudioTrack]));
            if (!renegotiateTargets.includes(socketId)) renegotiateTargets.push(socketId);
          }
        }
      } catch {
        shareFailed = true;
        break;
      }
    }
    if (shareFailed) {
      // 追加しただけの sender は外し、差し替え済みの sender はカメラへ戻す。
      // 戻せなくても共有トラックは下で止めるため黒画面は残らない。
      await rollbackShareSenders();
      screenTrack.stop();
      screenTrackRef.current = null;
      screenAudioTrack?.stop();
      screenAudioTrackRef.current = null;
      setLocalScreenStream(null);
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "画面共有を開始できませんでした" } }));
      return false;
    }
    // 再ネゴシエーション (addTrack した PC だけ)。失敗した PC は追加した
    // トラックを外すだけにし、ピアは外さない（D-13 と同じ方針。画面共有の
    // 開始失敗で通話ごと切れると再参加が必要になるため）。
    let renegotiated = 0;
    for (const socketId of renegotiateTargets) {
      const pc = pcsRef.current.get(socketId);
      if (!pc) continue;
      try {
        if (!(await sendVoiceOfferOrQueue(socketId, channelId))) throw new Error("share-offer-failed");
        renegotiated += 1;
      } catch {
        // 2026-12-13 1341 #17: この PC だけ通常経路と同じロールバックを
        // する。カメラから差し替えた sender を removeTrack すると
        // カメラ sender まで壊れるため、追加 sender と区別する。
        await rollbackShareSenders(pc);
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "画面共有を開始できませんでした" } }));
      }
    }
    // 再ネゴが必要だったのに全て失敗した場合、共有トラックだけが残ると
    // UI は共有中なのに誰にも画面が届かないため、取得したトラックを止めて
    // 共有開始自体を取りやめる (#16 のロールバックと同じ考え方)。
    if (renegotiateTargets.length > 0 && renegotiated === 0) {
      // 2026-12-13 1341 #17: 再ネゴ対象でなかった PC (カメラから差し替え
      // 済み) も含め全 PC を戻す。共有トラックを止めるだけだと差し替え
      // 済み sender が止まった画面を指したままカメラへ戻らない。
      await rollbackShareSenders();
      screenTrack.stop();
      screenTrackRef.current = null;
      screenAudioTrack?.stop();
      screenAudioTrackRef.current = null;
      setLocalScreenStream(null);
      return false;
    }
    // 2026-12-07 blitz #1: 確定前に抜けていたら共有トラックを止めて
    // 取りやめる。leave() は screenTrackRef を止めて null にするが、
    // この関数は冒頭で ref に入れたトラックを掴んだまま進むため、ここで
    // 止めないと screenTrackRef に生きたトラックが残り、次回参加時の
    // createPC が共有していない画面を無条件で載せてしまう。
    // 2026-12-12 連続スイープ 2141 通話 #19: 開始処理中 (replaceTrack／
    // 再ネゴ待機中) にブラウザ側で共有停止されると onended →
    // stopScreenShare が走るが、この関数はそのまま進んで「共有中」表示と
    // 開始シグナルだけが残っていた。確定前に ref 一致と live を確認し、
    // 止まっていたら sender をカメラへ戻して取りやめる。
    // 2026-12-13 1341 #9: 開始処理中に聴衆になった場合も確定前に中止する。
    const stoppedDuringStart = screenTrackRef.current !== screenTrack || screenTrack.readyState !== "live" || screenShareGenRef.current !== startGen || stageAudienceRef.current;
    if (shareGen !== joinGenRef.current || channelIdRef.current !== channelId || stoppedDuringStart) {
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
    // ブラウザ標準の「共有を停止」ボタンが押された場合にも追従する
    setScreenSharing(true);
    getSocket().emit("voice:toggle-screenshare", { channelId, screenSharing: true });
    return true;
  }, [stopScreenShare]);

  const toggleScreenShare = useCallback(async () => {
    // 2026-12-07 blitz I班 #23: 連打ガード。
    // ピッカーが2回開き、1枚目の共有トラックが漏れるのを防ぐ。
    if (togglingScreenShareRef.current) return;
    togglingScreenShareRef.current = true;
    try {
    const channelId = channelIdRef.current;
    if (!channelId) return;
    // 2026-11-23 0541 #1: ステージの聴衆は画面共有を出せない。共有中
    // (screenTrackRef あり) の停止は通す。
    if (stageAudienceRef.current && !screenTrackRef.current) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "ステージの聴衆は画面共有できません", kind: "discord" } }));
      return;
    }

    if (screenTrackRef.current) {
      await stopScreenShare();
      return;
    }
    // 2026-12-14 連続スイープ 1341 #1: 参加取得中 (マイク許可待ち等)
    // はピッカー自体を開かない。開始側の必須チェックと二重の防壁。
    if (!localStreamRef.current) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "参加が完了してから画面共有してください", kind: "discord" } }));
      return;
    }

    try {
      // #12: システム音声も要求する。取れない環境では映像のみになる
      // （captureScreen がフォールバックする）。
      const { videoTrack: screenTrack, audioTrack: screenAudioTrack } = await captureScreen();
      // 2026-12-07 blitz #1: ピッカー表示中に抜けていたら、取得した
      // トラックを即止めて抜ける。startScreenShareWithTrack は参加中で
      // なければ false を返すだけなので、ここで止めないと画面共有中表示が残る。
      if (!channelIdRef.current) {
        screenTrack.stop();
        screenAudioTrack?.stop();
        return;
      }
      await startScreenShareWithTrack(screenTrack, screenAudioTrack);
    } catch (e: any) {
      // 2026-12-14 連続スイープ 2141 次点: ピッカーのキャンセル
      // (NotAllowedError / AbortError) 以外の失敗 (共有元が他アプリに
      // 掴まれている NotReadableError 等) が無言だったため知らせる。
      if (e?.name !== "NotAllowedError" && e?.name !== "AbortError") {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "画面共有を開始できませんでした", kind: "discord" } }));
      }
    }
    } finally {
      togglingScreenShareRef.current = false;
    }
  }, [stopScreenShare, startScreenShareWithTrack]);

  // 2026-11-25 班C（チケット cmwvfwz7l）：ゲーム画面共有。
  // 同じタブで動いているゲームの canvas を captureStream(30) で直接取り、
  // OS の画面選択ダイアログなしで共有する。送信の流れは toggleScreenShare
  // と同じ（startScreenShareWithTrack＋voice:toggle-screenshare、サーバー
  // 側の変更なし）。ゲーム音声は付かない（映像のみ。captureStream は映像
  // トラックしか出さないため）。
  // - 共有中にもう一度呼ぶと toggle と同じく共有を止める。
  // - ゲーム canvas が無い場合（ゲームを開いていない等）は既存の
  //   toggleScreenShare（ピッカー）にフォールバックする。
  // - ゲームを離れるなどで canvas が消えたら 1秒以内の監視で共有を止める。
  const shareGameScreen = useCallback(async () => {
    // 2026-12-07 blitz I班 #23: toggleScreenShare と同じガード。
    // 連打でゲーム画面共有が2重に走るのを防ぐ。
    if (togglingScreenShareRef.current) return;
    togglingScreenShareRef.current = true;
    try {
    const channelId = channelIdRef.current;
    if (!channelId) return;
    if (stageAudienceRef.current && !screenTrackRef.current) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "ステージの聴衆は画面共有できません", kind: "discord" } }));
      return;
    }
    if (screenTrackRef.current) {
      await stopScreenShare();
      return;
    }
    // 2026-12-14 連続スイープ 1341 #1: 参加取得中は開始しない
    // (toggleScreenShare と同じ。フォールバック先でも弾かれる)。
    if (!localStreamRef.current) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "参加が完了してから画面共有してください", kind: "discord" } }));
      return;
    }
    const game = captureGameCanvas(30);
    if (!game) {
      // ゲーム画面が見つからない場合は従来の画面共有（ピッカー）に回す。
      // ガードを外してから回す（外さないと toggleScreenShare 側のガードに弾かれる）。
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

  // 2026-12-13 連続スイープ 0541 #9: アンマウント時は leave() 相当の
  // 後始末を一度だけ実行する (世代を進め、voice:leave 送信、PC・画面共有・
  // リスナー・WakeLock・サウンドボードを全て落とす)。従来はローカル
  // トラック停止だけで、参加取得中なら取得後に参加が継続しうる状態だった。
  const leaveRef = useRef(leave);
  leaveRef.current = leave;
  useEffect(() => () => { leaveRef.current(); }, []);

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
    // 2026-12-13 連続スイープ 0541 #28: 参加直後は lastNonZeroAt が
    // 「今」だったため、話していなくても減衰式でほぼ最大レベルが送られた。
    let lastNonZeroAt = performance.now() - 1000;
    let startedAt = performance.now();
    let hasSpoken = false;
    let lastLevel = 0;
    let lastSentLevel = 0;

    // 2026-12-15 ボイス班: マイク無し (聞くだけ・聴衆) では
    // AudioContext を作らない。空ストリームの createMediaStreamSource は
    // 例外になり、catch で ctx が閉じられずリークしていた (ブラウザの
    // AudioContext 数上限に当たると以後レベル計測が死ぬ)。
    if (!stream?.getAudioTracks().some((t) => t.readyState === "live")) return;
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
        ctx.close().catch(() => {});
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
        // マイクが閉じている (ミュート／デフン／PTT解放／聴衆) 間は送らない。
        const micOpen = (localStreamRef.current?.getAudioTracks() ?? []).some((t) => t.enabled && t.readyState === "live");
        const gated = !micOpen || rms < 0.01 ? 0 : Math.min(1, rms * 2.6);
        if (gated > 0) { lastNonZeroAt = performance.now(); hasSpoken = true; lastLevel = gated; }
        const since = performance.now() - lastNonZeroAt;
        // 2026-12-15 グループ通話調査: 減衰は直前のレベルから始める。
        // 従来は (350-since)/350 でほぼ 1.0 から減衰し、小さい声の
        // 直後でも発言リングが最大へ跳ねていた (useVoiceActivity の双子)。
        const decayed = gated > 0 ? gated : hasSpoken ? lastLevel * Math.max(0, (350 - since) / 350) : 0;
        const channelId = channelIdRef.current;
        const uid = userIdRef.current;
        if (channelId && uid && performance.now() - startedAt > 200) {
          if (decayed > 0 || lastSentLevel > 0) {
            getSocket().emit("voice:audio-level", { channelId, userId: uid, level: decayed });
            lastSentLevel = decayed;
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
      if (ctx && ctx.state !== "closed") ctx.close().catch(() => {});
      return;
    }
  // 2026-12-13 連続スイープ 2141 #12: マイク差し替え (切替・NS・再取得) で
  // localStream が作り直されたらアナライザも作り直す。従来は [joined] のみで
  // 旧トラック固定になり、差し替え後はレベルが常に0だった。
  }, [joined, localStream, localStream?.getAudioTracks()[0]?.id]);

  // ノイズ抑制の切替。通話中は音声トラックだけ取り直して差し替える
  // （replaceTrack。映像や接続はそのまま）。
  const toggleNoiseSuppression = useCallback(async () => {
    // 2026-12-07 blitz I班 #5: 連打ガード。
    // 1回目の getUserMedia 待機中に2回目が走るとマイクが2本生き、
    // ミュートボタンが送信中のマイクを制御しなくなる。
    if (deviceReplacementRef.current) return;
    deviceReplacementRef.current = true;
    try {
    const next = !noiseSuppressionRef.current;
    noiseSuppressionRef.current = next;
    setNoiseSuppressionState(next);
    try { localStorage.setItem("xcord.voice.noiseSuppression", next ? "1" : "0"); } catch {}
    const stream = localStreamRef.current;
    const oldTrack = stream?.getAudioTracks()[0];
    if (!stream || !oldTrack) return;
    // 2026-12-07 blitz #1: この取直し試行の世代を取る。getUserMedia の待機中に
    // leave() されると世代が進むため、戻った時点で取得した新マイクを即止めて抜ける。
    const nsGen = joinGenRef.current;
    try {
      // 2026-12-12 連続スイープ 0541 通話 #3: 保存済みマイクを使う
      // （素の getUserMedia だと OS 既定マイクへ無言で切り替わる）。
      // callAudioConstraints は保存デバイスID＋NS指定を付ける。
      const newStream = await getUserMediaWithSavedMicFallback(() => navigator.mediaDevices.getUserMedia({
        audio: callAudioConstraints({ noiseSuppression: next }),
      }));
      // 2026-12-07 blitz #1: 待機中に抜けていたら新マイクを即止める。
      // そのまま replaceTrack／addTrack すると、誰にも止められないマイクが残る。
      if (nsGen !== joinGenRef.current) {
        newStream.getTracks().forEach((t) => t.stop());
        return;
      }
      const newTrack = newStream.getAudioTracks()[0];
      // 2026-12-13 連続スイープ 2141 #9: 旧トラックが既に外れていたら
      // 確定せず表示を戻す (別経路の差し替えと競合した残骸を残さない)。
      if (newTrack && !stream.getAudioTracks().includes(oldTrack)) {
        newTrack.stop();
        noiseSuppressionRef.current = !next;
        setNoiseSuppressionState(!next);
        try { localStorage.setItem("xcord.voice.noiseSuppression", !next ? "1" : "0"); } catch {}
        return;
      }
      if (!newTrack) {
        newStream.getTracks().forEach((t) => t.stop());
        noiseSuppressionRef.current = !next;
        setNoiseSuppressionState(!next);
        try { localStorage.setItem("xcord.voice.noiseSuppression", !next ? "1" : "0"); } catch {}
        return;
      }
      // 2026-12-13 1341 #8: 旧トラックの enabled ではなく最新 ref 群で決める。
      newTrack.enabled = micTrackEnabledFromRefs();
      // 2026-12-12 連続スイープ 0541 通話 #3: 新トラックにも onended を付ける
      // （toggleAudio の再取得経路と同型。デバイス抜去時に state を OFF へ倒す）。
      newTrack.onended = () => handleAudioTrackEnded(newTrack, nsGen); attachTrackMuteHandlers(newTrack, nsGen);
      // 2026-12-08 0541 #9: replaceTrack は1台ずつ try/catch する
      // (toggleAudio の再取得と同じ方式)。失敗した PC があるまま進むと
      // 新マイクが誰にも止められず残る。全台失敗なら新マイクを止めて
      // 旧トラックのままにし、表示も元に戻す。
      let replaced = 0;
      let attempted = 0;
      // 2026-12-08 日次 #25: 「最初の音声 sender」ではなく、交換対象の旧マイク
      // トラックそのものを指定する。画面共有中はシステム音声が 2 本目の音声
      // sender として存在し、kind 判定だと並び次第でシステム音声をマイクに
      // 置き換えてしまう（toggleAudio の再取得経路と同じ方式）。
      for (const pc of pcsRef.current.values()) {
        const sender = pc.getSenders().find((s) => s.track === oldTrack);
        if (!sender) continue;
        attempted += 1;
        try { await sender.replaceTrack(newTrack); replaced += 1; } catch {}
      }
      // 2026-12-12 連続スイープ 2141 通話 #6: replaceTrack 待機中に退出
      // していたら新マイクを止めて抜ける。取得直後の照合だけでは、ループ
      // 中の退出で新マイクが誰にも止められず生き残る (switchAudioInput の
      // 2回目照合と同型)。NS の保存値自体はユーザーの切替意図として残す。
      if (nsGen !== joinGenRef.current) {
        newTrack.stop();
        return;
      }
      // 2026-12-12 連続スイープ 2141 通話 #5: 差し替え待機中のミュート／
      // デフン／PTT／降格を確定直前に反映する (取得時のコピーだけだと
      // 待機中のミュートが新マイクに効かない)。
      // 2026-12-13 1341 #8: 切断済み旧トラックの enabled=true を引き継が
      // ないよう、最新 ref 群で決める。
      newTrack.enabled = micTrackEnabledFromRefs();
      if (attempted > 0 && replaced === 0) {
        newTrack.stop();
        noiseSuppressionRef.current = !next;
        setNoiseSuppressionState(!next);
        try { localStorage.setItem("xcord.voice.noiseSuppression", !next ? "1" : "0"); } catch {}
        return;
      }
      oldTrack.stop();
      stream.removeTrack(oldTrack);
      stream.addTrack(newTrack);
      // 2026-12-13 連続スイープ 2141 #9: 重複した旧音声トラックを残さない。
      stream.getAudioTracks().filter((t) => t !== newTrack).forEach((t) => {
        stream.removeTrack(t);
        try { t.stop(); } catch {}
        for (const pc of pcsRef.current.values()) {
          const sender = pc.getSenders().find((s) => s.track === t);
          if (sender) { try { pc.removeTrack(sender); } catch {} }
        }
      });
      // 2026-11-29 2141 #17: トラック交換後に state のストリームも更新する。
      // toggleVideo は setLocalStream(new MediaStream(...)) で state をコピーに
      // するため、ref 側の元オブジェクトでだけ removeTrack/addTrack しても
      // state 側は止まった旧マイクを指したままになり、LocalTile の useMicLevel
      // が旧トラックを読み続けて発話リングが 0 のままになる。
      setLocalStream(new MediaStream(stream.getTracks()));
      // 2026-12-13 1341 #8: 確定後のマイク状態をサーバーへ再送する
      // (切断時に audio:false が送られたまま等、表示とずれたままにしない)。
      if (channelIdRef.current) getSocket().emit("voice:toggle-audio", { channelId: channelIdRef.current, audio: newTrack.enabled });
    } catch {
      // 2026-12-12 連続スイープ 0541 通話 #3: 取得に失敗した場合は
      // 元のトラックのままにし、表示も元に戻す（全台 replaceTrack 失敗時の
      // 復帰処理と同型。戻さないと表示だけ NS オンに見える）。
      noiseSuppressionRef.current = !next;
      setNoiseSuppressionState(!next);
      try { localStorage.setItem("xcord.voice.noiseSuppression", !next ? "1" : "0"); } catch {}
    }
    } finally {
      deviceReplacementRef.current = false;
    }
  }, [handleAudioTrackEnded, attachTrackMuteHandlers]);

  // ステージの聴衆かどうかを StagePanel から設定する。聴衆の間は PTT でも
  // マイクを有効化しない（サーバー側の拒否は別途。ここはクライアント側ゲート）。
  const setStageAudience = useCallback((next: boolean) => {
    const wasAudience = stageAudienceRef.current;
    stageAudienceRef.current = next;
    setStageAudienceState(next);
    // 2026-11-23 0541 #1: 聴衆になった瞬間に、出しっぱなしの映像を止める。
    // toggle のガードだけだと、発言者だった間に付けたカメラ／画面共有が降格後も
    // 流れ続ける (サーバーは toggle イベントでしか止められないため)。参加前に
    // フラグが立つことは無い (StagePanel は参加中の場合のみ設定する) ため、
    // ここで止めるのは参加中の降格・参加直後の聴衆判明のどちらも正しい。
    // 昇格時 (false) は何もしない (カメラは本人が付け直す)。
    if (next && !wasAudience && channelIdRef.current) {
      if (screenTrackRef.current) void stopScreenShare();
      // #9: カメラ取得中の降格も確定時に開けないよう意図を落とす
      // (取得中トラックは enabled=false で確定待ちのため、下の
      // some(enabled) では拾えない)。
      if (pendingVideoIntentRef.current !== null) pendingVideoIntentRef.current = false;
      const videoTracks = localStreamRef.current?.getVideoTracks() ?? [];
      if (videoTracks.some((t) => t.enabled)) {
        videoTracks.forEach((t) => { t.enabled = false; });
        setVideoEnabled(false);
        videoEnabledRef.current = false;
        getSocket().emit("voice:toggle-video", { channelId: channelIdRef.current, video: false });
      }
    }
    // 2026-12-13 1341 #5: 聴衆からスピーカーへ戻ったとき、マイク意図
    // (audioEnabled) が残っていればトラックを開け直す。参加前確定で
    // 聴衆として入った場合は意図が残ったままトラックだけ閉じているため、
    // ここで戻さないと表示はマイクONなのに声が届かない。強制ミュート
    // 済み (意図 false) の場合は micTrackEnabledFromRefs が false を返す。
    if (!next && wasAudience && channelIdRef.current) {
      const audioTrack = localStreamRef.current?.getAudioTracks()[0];
      if (audioTrack && audioTrack.readyState === "live") {
        audioTrack.enabled = micTrackEnabledFromRefs();
        getSocket().emit("voice:toggle-audio", { channelId: channelIdRef.current, audio: audioTrack.enabled });
      }
    }
    // 2026-12-14 連続スイープ 2141 #2: 昇格・降格時は既存PCの
    // トランシーバー方向を切り替えて再ネゴする。降格時は全 m-line を
    // recvonly にし (サーバーも非スピーカーの送信方向SDPを中継しない)、
    // 昇格時はマイク/カメラの先頭トランシーバーを sendrecv に戻して
    // トラックを載せ直す (聴衆時代のPCはトラック無し recvonly のため)。
    if (wasAudience !== next && channelIdRef.current) {
      const channelId = channelIdRef.current;
      void (async () => {
        // 0541 #17: 聴衆参加時はマイク未取得のため、昇格時にここで
        // 取得する (ピア0人でも取得しておく)。失敗したら聞くだけの
        // ままにし、ミュートボタンから再試行できる表示にする。
        if (!next && listenOnlyRef.current && localStreamRef.current
            && !deviceReplacementRef.current) {
          const stream = localStreamRef.current;
          const gen = joinGenRef.current;
          deviceReplacementRef.current = true;
          try {
            const micStream = await getUserMediaWithSavedMicFallback(() =>
              navigator.mediaDevices.getUserMedia({
                audio: callAudioConstraints({ noiseSuppression: noiseSuppressionRef.current }),
              }));
            const mic = micStream.getAudioTracks()[0];
            if (!mic || gen !== joinGenRef.current
                || channelIdRef.current !== channelId
                || stageAudienceRef.current) {
              micStream.getTracks().forEach((tr) => tr.stop());
            } else {
              mic.onended = () => handleAudioTrackEnded(mic, gen);
              attachTrackMuteHandlers(mic, gen);
              mic.enabled = micTrackEnabledFromRefs();
              stream.addTrack(mic);
              setLocalStream(new MediaStream(stream.getTracks()));
              listenOnlyRef.current = false;
              getSocket().emit("voice:toggle-audio", { channelId, audio: mic.enabled });
            }
          } catch {
            setAudioEnabled(false);
            audioEnabledRef.current = false;
            window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "マイクを取得できませんでした。聞くだけで参加しています。ミュートボタンで再試行できます", kind: "discord" } }));
          } finally {
            deviceReplacementRef.current = false;
          }
        }
        for (const [socketId, pc] of Array.from(pcsRef.current.entries())) {
          try {
            let audioDone = false;
            let videoDone = false;
            for (const tr of pc.getTransceivers()) {
              const kind = tr.receiver.track?.kind || tr.sender.track?.kind;
              if (next) {
                try { tr.direction = "recvonly"; } catch {}
                continue;
              }
              if (kind === "audio" && !audioDone) {
                audioDone = true;
                const mic = localStreamRef.current?.getAudioTracks()[0];
                if (mic && tr.sender.track !== mic) {
                  await withCallTimeout(tr.sender.replaceTrack(mic), 10000);
                }
                // 0541 #17: マイク取得失敗時は recvonly のままにする。
                try { tr.direction = mic ? "sendrecv" : "recvonly"; } catch {}
              } else if (kind === "video" && !videoDone) {
                videoDone = true;
                const cam = localStreamRef.current?.getVideoTracks()[0];
                if (cam && tr.sender.track !== cam && !screenTrackRef.current) {
                  await withCallTimeout(tr.sender.replaceTrack(cam), 10000);
                }
                try { tr.direction = cam || tr.sender.track ? "sendrecv" : "recvonly"; } catch {}
              } else {
                try { tr.direction = "recvonly"; } catch {}
              }
            }
            if (!next && !audioDone) {
              const mic = localStreamRef.current?.getAudioTracks()[0];
              const stream = localStreamRef.current;
              if (mic && stream) pc.addTrack(mic, stream);
            }
            // 交渉中 (glare) は方向だけ確定させ、相手の offer への
            // answer / 次の再ネゴで反映させる。
            if (pc.signalingState !== "stable") { pendingReofferRef.current.set(socketId, channelId); continue; }
            const offer = await withCallTimeout(pc.createOffer(), 10000);
            await withCallTimeout(pc.setLocalDescription(offer), 10000);
            if (pcsRef.current.get(socketId) !== pc || channelIdRef.current !== channelId) continue;
            if (stageAudienceRef.current !== next) continue;
            getSocket().emit("voice:signal", { channelId, targetSocketId: socketId, signal: { type: "offer", sdp: offer } });
          } catch {
            // 失敗時は既存の ICE 再開・再offer 経路に任せる。
          }
        }
      })();
    }
  }, [stopScreenShare, handleAudioTrackEnded, attachTrackMuteHandlers, micTrackEnabledFromRefs]);

  // 2026-11-23 1341 #4: 降格時の強制ミュート。toggleAudio 経由だと PTT 中は
  // 早期 return して voice:toggle-audio が送られず、Vキー解放まで音が漏れる。
  // トラックを直接 off にし、audio:false を送る。audioEnabled も false にする
  // (toggleAudio でミュートしたときと同じ見た目・復元挙動にする。PTT を切った
  // 時の復元も audioEnabled=false のままになるため、降格中の誤復元が無い)。
  const forceMuteAudio = useCallback(() => {
    // 2026-12-13 連続スイープ 2141 #9: 強制ミュートも全音声トラックへ。
    localStreamRef.current?.getAudioTracks().forEach((t) => { t.enabled = false; });
    setAudioEnabled(false);
    audioEnabledRef.current = false;
    pttKeyHeldRef.current = false;
    setPttActive(false);
    if (channelIdRef.current) getSocket().emit("voice:toggle-audio", { channelId: channelIdRef.current, audio: false });
  }, []);

  // 2026-12-16 連続スイープ 2141 通話 #1: サーバーミュートの適用/解除。
  // 適用時はマイクを閉じ、全 PC の音声トランシーバーを recvonly にして
  // 再offer する (サーバーの SDP 音声方向ゲートに合わせ、映像・画面
  // 共有の再ネゴを止めないため)。期限切れ・unmute で方向を戻す
  // (マイク自体はミュートのまま。解除後は手動でオンにできる)。
  const applyServerMuteRef = useRef<((untilMs: number | null) => void) | null>(null);
  const applyServerMute = useCallback((untilMs: number | null) => {
    if (serverMuteTimerRef.current !== null) {
      window.clearTimeout(serverMuteTimerRef.current);
      serverMuteTimerRef.current = null;
    }
    const channelId = channelIdRef.current;
    if (!untilMs || untilMs <= Date.now()) {
      const wasMuted = serverMutedRef.current;
      serverMutedRef.current = false;
      if (wasMuted && channelId) {
        const micTracks = localStreamRef.current?.getAudioTracks() ?? [];
        for (const [socketId, pc] of Array.from(pcsRef.current.entries())) {
          let changed = false;
          pc.getTransceivers().forEach((tr) => {
            if (tr.sender.track && micTracks.includes(tr.sender.track) && tr.direction !== "sendrecv") {
              try { tr.direction = "sendrecv"; changed = true; } catch {}
            }
          });
          if (changed) void sendVoiceOfferOrQueue(socketId, channelId);
        }
      }
      return;
    }
    serverMutedRef.current = true;
    forceMuteAudio();
    if (channelId) {
      for (const [socketId, pc] of Array.from(pcsRef.current.entries())) {
        let changed = false;
        pc.getTransceivers().forEach((tr) => {
          const kind = tr.receiver.track?.kind || tr.sender.track?.kind;
          if (kind === "audio" && tr.direction !== "recvonly") {
            try { tr.direction = "recvonly"; changed = true; } catch {}
          }
        });
        if (changed) void sendVoiceOfferOrQueue(socketId, channelId);
      }
    }
    serverMuteTimerRef.current = window.setTimeout(() => {
      serverMuteTimerRef.current = null;
      applyServerMuteRef.current?.(null);
    }, Math.min(untilMs - Date.now(), 2_147_483_647));
  }, [forceMuteAudio, sendVoiceOfferOrQueue]);
  useEffect(() => { applyServerMuteRef.current = applyServerMute; }, [applyServerMute]);

  // プッシュトゥトークの切替。オンにするとキーが押されるまで無音になる。
  const setPttEnabled = useCallback((next: boolean) => {
    setPttEnabledState(next);
    pttEnabledRef.current = next;
    try { localStorage.setItem("xcord.voice.ptt", next ? "1" : "0"); } catch {}
    const tracks = localStreamRef.current?.getAudioTracks() ?? [];
    if (tracks.length === 0) {
      setPttActive(false);
      return;
    }
    if (next) {
      tracks.forEach((t) => { t.enabled = false; });
      if (channelIdRef.current) getSocket().emit("voice:toggle-audio", { channelId: channelIdRef.current, audio: false });
    } else {
      // 聴衆のまま PTT を切った場合はマイクを戻さない（戻すと聴衆が話せてしまう）。
      // 2026-11-27 1341 #2 (D班): デフン中も戻さない。audioEnabled は PTT 中も
      // true のままのため、デフンを見ないと PTTオン→デフン→PTTオフで
      // track.enabled=true + voice:toggle-audio(audio:true) になり声が漏れる。
      const restore = stageAudienceRef.current || deafenedRef.current ? false : audioEnabled;
      tracks.forEach((t) => { t.enabled = restore; });
      if (channelIdRef.current) getSocket().emit("voice:toggle-audio", { channelId: channelIdRef.current, audio: restore });
    }
    pttKeyHeldRef.current = false;
    setPttActive(false);
  }, [audioEnabled]);

  // 2026-12-13 連続スイープ 0541 #28: PTT中に切断されたマイクの再取得。
  // 次回Vキー押下で呼び、押下が続いていればそのまま開く。
  const reacquirePttMic = useCallback(async () => {
    if (deviceReplacementRef.current) return;
    const stream = localStreamRef.current;
    if (!stream) return;
    deviceReplacementRef.current = true;
    const reGen = joinGenRef.current;
    try {
      const newStream = await getUserMediaWithSavedMicFallback(() => navigator.mediaDevices.getUserMedia({
        audio: callAudioConstraints({ noiseSuppression: noiseSuppressionRef.current }),
      }));
      if (reGen !== joinGenRef.current) { newStream.getTracks().forEach((t) => t.stop()); return; }
      const newTrack = newStream.getAudioTracks()[0];
      if (!newTrack) { newStream.getTracks().forEach((t) => t.stop()); return; }
      newTrack.onended = () => handleAudioTrackEnded(newTrack, reGen);
      attachTrackMuteHandlers(newTrack, reGen);
      newTrack.enabled = false;
      const oldTrack = stream.getAudioTracks()[0];
      // 2026-12-13 連続スイープ 2141 #9: 旧トラックが既に外れていたら確定しない。
      if (oldTrack && !stream.getAudioTracks().includes(oldTrack)) { newTrack.stop(); return; }
      for (const pc of pcsRef.current.values()) {
        const sender = pc.getSenders().find((snd) => snd.track === oldTrack)
          || pc.getSenders().find((snd) => snd.track?.kind === "audio" && snd.track !== screenAudioTrackRef.current);
        try { await sender?.replaceTrack(newTrack); } catch {}
      }
      if (reGen !== joinGenRef.current) { newTrack.stop(); return; }
      if (oldTrack) { stream.removeTrack(oldTrack); try { oldTrack.stop(); } catch {} }
      stream.addTrack(newTrack);
      // 2026-12-13 連続スイープ 2141 #9: 重複した旧音声トラックを残さない。
      stream.getAudioTracks().filter((t) => t !== newTrack).forEach((t) => {
        stream.removeTrack(t);
        try { t.stop(); } catch {}
        for (const pc of pcsRef.current.values()) {
          const sender = pc.getSenders().find((s) => s.track === t);
          if (sender) { try { pc.removeTrack(sender); } catch {} }
        }
      });
      setLocalStream(new MediaStream(stream.getTracks()));
      // 2026-12-14 連続スイープ 1341 #12: ミュート意図
      // (audioEnabled=false) のままでは再取得後も開けない。
      const open = audioEnabledRef.current && pttKeyHeldRef.current && !deafenedRef.current && !stageAudienceRef.current;
      newTrack.enabled = open;
      setPttActive(open);
      if (channelIdRef.current) getSocket().emit("voice:toggle-audio", { channelId: channelIdRef.current, audio: open });
    } catch {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "マイクを取得できませんでした", kind: "discord" } }));
    } finally {
      deviceReplacementRef.current = false;
    }
  }, [handleAudioTrackEnded, attachTrackMuteHandlers]);

  // PTT: V キーを押している間だけマイクをオンにする（入力欄では発火しない）。
  useEffect(() => {
    if (!joined || !pttEnabled) return;
    const isTypingTarget = (t: EventTarget | null) => {
      const el = t as HTMLElement | null;
      // 2026-12-16 連続スイープ 2141 通話 #8: <select> フォーカス中も
      // Vキーでマイクが開いていた。フォーム要素・編集可能要素は除外する。
      return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" ||
        el.tagName === "SELECT" || el.isContentEditable);
    };
    const down = (e: KeyboardEvent) => {
      if (e.code !== "KeyV" || e.repeat || isTypingTarget(e.target)) return;
      // 2026-12-13 連続スイープ 0541 #28: Ctrl+V (貼り付け)／Alt+V／
      // Cmd+V ではマイクを開かない。
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      // 2026-12-09 日次 #19: /games 配下では PTT を一時停止する。Vキーは
      // Fortnite の屋根建築キー（src/lib/fortniteSettings.ts:863 の
      // buildRoof 既定 KeyV）と衝突し、建築するたびに声が漏れるため。
      // keyup 側は塞がない（ゲーム外で開いたマイクが開きっぱなしに
      // ならないよう、閉じる側は残す）。
      if (typeof window !== "undefined" && window.location.pathname.startsWith("/games")) return;
      // ステージの聴衆は V キーでも話せない。toggleAudio は PTT 中 return するため
      // このハンドラが唯一の抜け道だった（サーバー側の拒否は別ラウンドで対応）。
      if (stageAudienceRef.current) return;
      // 2141 通話 #1: サーバーミュート中は V キーでも開かない。
      if (serverMutedRef.current) return;
      // 2026-11-22 05:41 #13: デフン中は V キーでもマイクを開かない。
      // 従来は deafenedRef を見ず、デフン表示のまま V を押すと声が流れた。
      // 念のためトラックが開いていたらここで閉じる (デフンへの遷移時に
      // 止める effect と二重の防壁)。
      if (deafenedRef.current) {
        localStreamRef.current?.getAudioTracks().forEach((t) => { t.enabled = false; });
        return;
      }
      // 2026-12-14 連続スイープ 1341 #12: ミュート意図
      // (audioEnabled=false) を Vキーが迂回しない。ミュートした
      // まま PTT を有効化しても、V長押しで声が流れてはいけない
      // (micTrackEnabledFromRefs 経路には既にこのゲートがある)。
      if (!audioEnabledRef.current) {
        localStreamRef.current?.getAudioTracks().forEach((t) => { t.enabled = false; });
        return;
      }
      pttKeyHeldRef.current = true;
      const track = localStreamRef.current?.getAudioTracks()[0];
      if (!track || track.readyState === "ended") {
        // 切断済みマイクは押し直しで再取得する (案内どおりで復旧できる)。
        void reacquirePttMic();
        return;
      }
      localStreamRef.current?.getAudioTracks().forEach((t) => { t.enabled = true; });
      if (channelIdRef.current) getSocket().emit("voice:toggle-audio", { channelId: channelIdRef.current, audio: true });
      setPttActive(true);
    };
    const up = (e: KeyboardEvent) => {
      if (e.code !== "KeyV") return;
      pttKeyHeldRef.current = false;
      localStreamRef.current?.getAudioTracks().forEach((t) => { t.enabled = false; });
      if (channelIdRef.current) getSocket().emit("voice:toggle-audio", { channelId: channelIdRef.current, audio: false });
      setPttActive(false);
    };
    // 2026-11-22 1341 #5: Vキーを押したまま Alt+Tab すると keyup が別アプリへ
    // 行き、マイクが開いたままになる。フォーカスを失った時点でマイクを閉じる。
    const onBlur = () => {
      pttKeyHeldRef.current = false;
      localStreamRef.current?.getAudioTracks().forEach((t) => { t.enabled = false; });
      if (channelIdRef.current) getSocket().emit("voice:toggle-audio", { channelId: channelIdRef.current, audio: false });
      setPttActive(false);
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", onBlur);
      pttKeyHeldRef.current = false;
      setPttActive(false);
    };
  }, [joined, pttEnabled, reacquirePttMic]);

  // 2026-12-10 連続スイープ 0541 通話 #15: 通話中のデバイス切替
  // （useWebRTCCall と同型。replaceTrack で差し替え、失敗しても通話は
  // 続く。ミュート／PTT 状態は旧トラックの enabled を引き継ぐ）。
  const switchAudioInput = useCallback(async (deviceId: string): Promise<boolean> => {
    // 2026-12-11 連続スイープ 0541 通話 #1: 切替の連打ガード
    // （共有ガード deviceReplacementRef）。1回目の getUserMedia 待機中に2回目が
    // 走ると両方とも addTrack し、古いトラックの replaceTrack は片方だけが
    // 勝って送信されないマイクが残る。1回目が落ち着くまで2回目は無視する。
    // 保存デバイスIDの書き換えもガードの後にし、無視された切替が保存だけ
    // 進むのを防ぐ。
    if (deviceReplacementRef.current) return false;
    setCallDeviceId("audioinput", deviceId);
    const stream = localStreamRef.current;
    if (!stream) return true;
    // 2026-12-15 ボイス班: ステージ聴衆はデバイス切替でもマイクを
    // 取得しない (選択の保存だけ。昇格時の取得で使う)。従来は常駐バーの
    // デバイス設定から聴衆でもマイクが開き、sendrecv offer が飛んだ。
    if (stageAudienceRef.current) return true;
    deviceReplacementRef.current = true;
    const oldTrack = stream.getAudioTracks()[0];
    // 2026-12-11 連続スイープ 2141 通話 #1: この切替試行の世代を取る。
    // getUserMedia の待機中に leave() されると世代が進むため、戻った時点で
    // 取得したマイクを即止めて抜ける（toggleVideo と同じ方式）。
    const switchGen = joinGenRef.current;
    try {
      const newStream = await getUserMediaWithSavedMicFallback(() => navigator.mediaDevices.getUserMedia({
        audio: callAudioConstraints({ noiseSuppression: noiseSuppressionRef.current }),
      }));
      // 2026-12-11 連続スイープ 2141 通話 #1: 待機中に抜けていたら、
      // 取得したマイクを即止めて抜ける。
      if (switchGen !== joinGenRef.current) {
        newStream.getTracks().forEach((t) => t.stop());
        return false;
      }
      const newTrack = newStream.getAudioTracks()[0];
      if (!newTrack) {
        newStream.getTracks().forEach((t) => t.stop());
        return false;
      }
      // 2026-12-13 連続スイープ 2141 #9: 旧トラックが既に外れていたら確定しない。
      if (oldTrack && !stream.getAudioTracks().includes(oldTrack)) {
        newTrack.stop();
        return false;
      }
      const gen = joinGenRef.current;
      newTrack.onended = () => handleAudioTrackEnded(newTrack, gen); attachTrackMuteHandlers(newTrack, gen);
      // 2026-12-13 1341 #8: 旧トラックの enabled ではなく最新 ref 群で決める。
      newTrack.enabled = micTrackEnabledFromRefs();
      if (oldTrack) {
        // 2026-12-15 グループ通話調査: 全台 replaceTrack が失敗したら
        // 旧マイクを残して失敗を返す (toggleNoiseSuppression と同型)。
        // 従来は失敗を握りつぶして旧トラックを止め、送信先が止まった
        // 旧マイクのまま「切替成功」表示で声が届かなくなった。
        let attempted = 0;
        let replaced = 0;
        for (const pc of pcsRef.current.values()) {
          const sender = pc.getSenders().find((s) => s.track === oldTrack);
          if (!sender) continue;
          attempted += 1;
          try { await sender.replaceTrack(newTrack); replaced += 1; } catch {}
        }
        if (attempted > 0 && replaced === 0) {
          newTrack.stop();
          return false;
        }
        stream.removeTrack(oldTrack);
        try { oldTrack.stop(); } catch {}
      }
      // 2026-12-11 連続スイープ 2141 通話 #1: replaceTrack の待機中に
      // 抜けていたら、新マイクを止めて抜ける。addTrack する前なので
      // ストリームから外す必要はない。
      if (switchGen !== joinGenRef.current) {
        newTrack.stop();
        return false;
      }
      // 2026-12-12 連続スイープ 2141 通話 #5: 差し替え待機中のミュート／
      // デフン／PTT／降格を確定直前に反映する。
      // 2026-12-13 1341 #8: 切断済み旧トラックの enabled=true を引き継が
      // ないよう、旧トラックの有無によらず最新 ref 群で決める。
      newTrack.enabled = micTrackEnabledFromRefs();
      stream.addTrack(newTrack);
      // マイクが載ったので「聞くだけ」状態を解く (残すと昇格時の
      // 再取得や answer の recvonly 化が古い前提で走る)。
      listenOnlyRef.current = false;
      // 2026-12-13 連続スイープ 2141 #9: 重複した旧音声トラックを残さない。
      stream.getAudioTracks().filter((t) => t !== newTrack).forEach((t) => {
        stream.removeTrack(t);
        try { t.stop(); } catch {}
        for (const pc of pcsRef.current.values()) {
          const sender = pc.getSenders().find((s) => s.track === t);
          if (sender) { try { pc.removeTrack(sender); } catch {} }
        }
      });
      setLocalStream(new MediaStream(stream.getTracks()));
      if (!oldTrack) {
        // 音声トラックが無い状態では追加＋再ネゴシエーションが必要。
        const channelId = channelIdRef.current;
        const userId = userIdRef.current;
        if (channelId && userId) {
          for (const [socketId, pc] of pcsRef.current.entries()) {
            // 2026-12-15 ボイス班: 1台の失敗で残り全員へマイクが
            // 届かなくならないよう台ごとに守る。聞くだけ参加時の
            // recvonly 音声トランシーバーがあれば再利用し、m-line を
            // 増やさない (toggleAudio 再取得経路と同型)。
            try {
              const audioTransceiver = pc.getTransceivers().find((tr) => {
                const kind = tr.receiver.track?.kind || tr.sender.track?.kind;
                return kind === "audio" && !tr.sender.track;
              });
              if (audioTransceiver) {
                await withCallTimeout(audioTransceiver.sender.replaceTrack(newTrack), 10000);
                try { audioTransceiver.direction = "sendrecv"; } catch {}
              } else {
                pc.addTrack(newTrack, stream);
              }
              await sendVoiceOfferOrQueue(socketId, channelId);
            } catch {}
          }
        }
        // 2026-12-11 連続スイープ 2141 通話 #1: 再ネゴシエーションの待機中に
        // 抜けていたら、追加したマイクを外して止める（toggleVideo の2回目
        // 照合と同型）。true を返すと UI が生きているように見えるため false を返す。
        if (switchGen !== joinGenRef.current) {
          stream.removeTrack(newTrack);
          newTrack.stop();
          setLocalStream(new MediaStream(stream.getTracks()));
          return false;
        }
        // 2026-12-12 連続スイープ 2141 通話 #5: 再ネゴ待機中のミュート等も
        // 確定直前に反映する (旧トラック無し経路)。
        // 2026-12-13 1341 #8: 最新 ref 群で決める。
        newTrack.enabled = micTrackEnabledFromRefs();
      }
      // 2026-12-13 1341 #8: 確定後のマイク状態をサーバーへ再送する。
      if (channelIdRef.current) getSocket().emit("voice:toggle-audio", { channelId: channelIdRef.current, audio: newTrack.enabled });
      return true;
    } catch {
      return false;
    } finally {
      deviceReplacementRef.current = false;
    }
  }, [handleAudioTrackEnded]);

  const switchVideoInput = useCallback(async (deviceId: string): Promise<boolean> => {
    // 2026-12-11 連続スイープ 0541 通話 #1: 切替の連打ガード
    // （2026-12-13 2141 #9 で全差し替え経路と共有する deviceReplacementRef）。
    if (deviceReplacementRef.current) return false;
    setCallDeviceId("videoinput", deviceId);
    const stream = localStreamRef.current;
    if (!stream) return true;
    // 2026-12-12 連続スイープ 0541 通話 #4: 画面共有中もここでは return
    // しない。共有中は sender を触らず、ローカルだけ新カメラに差し替えて
    // cameraTrackRef に覚える（共有終了時に stopScreenShare が復帰させる）。
    const oldTrack = stream.getVideoTracks()[0];
    if (!oldTrack) return true; // カメラOFF中は次回ON時から使う
    deviceReplacementRef.current = true;
    // 2026-12-11 連続スイープ 2141 通話 #1: この切替試行の世代を取る。
    // getUserMedia の待機中に leave() されると世代が進むため、戻った時点で
    // 取得したカメラを即止めて抜ける（toggleVideo と同じ方式）。
    const switchGen = joinGenRef.current;
    try {
      // 2026-12-11 連続スイープ 2141 通話 #3: 保存済みカメラ抜去時の
      // OverconstrainedError は既定カメラで取り直す（マイクと同型）。
      const camStream = await getUserMediaWithSavedVideoFallback(() => navigator.mediaDevices.getUserMedia({ video: callVideoConstraints(true) }));
      // 2026-12-11 連続スイープ 2141 通話 #1: 待機中に抜けていたら、
      // 取得したカメラを即止めて抜ける。
      if (switchGen !== joinGenRef.current) {
        camStream.getTracks().forEach((t) => t.stop());
        return false;
      }
      const newTrack = camStream.getVideoTracks()[0];
      if (!newTrack) {
        camStream.getTracks().forEach((t) => t.stop());
        return false;
      }
      // 2026-12-13 連続スイープ 2141 #9: 旧トラックが既に外れていたら確定しない。
      if (!stream.getVideoTracks().includes(oldTrack)) {
        newTrack.stop();
        return false;
      }
      const gen = joinGenRef.current;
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
        // 2026-12-15 グループ通話調査: 全台 replaceTrack が失敗したら
        // 旧カメラを残して失敗を返す (マイク切替と同型)。従来は
        // ローカル表示だけ新カメラになり、相手には止まった旧カメラが
        // 送られ続けた。
        let attempted = 0;
        let replaced = 0;
        for (const pc of pcsRef.current.values()) {
          const sender = pc.getSenders().find((s) => s.track === oldTrack);
          if (!sender) continue;
          attempted += 1;
          try { await sender.replaceTrack(newTrack); replaced += 1; } catch {}
        }
        if (attempted > 0 && replaced === 0) {
          newTrack.stop();
          return false;
        }
        // 2026-12-11 連続スイープ 2141 通話 #1: replaceTrack の待機中に
        // 抜けていたら、新カメラを止めて抜ける。
        if (switchGen !== joinGenRef.current) {
          newTrack.stop();
          return false;
        }
      }
      // 2026-12-12 連続スイープ 2141 通話 #5: 差し替え待機中のカメラOFF／
      // 降格を確定直前に反映する (取得時のコピーだけだと新カメラが開いたまま)。
      newTrack.enabled = videoEnabledRef.current;
      stream.removeTrack(oldTrack);
      if (!sharingScreen && cameraTrackRef.current === oldTrack) cameraTrackRef.current = newTrack;
      try { oldTrack.stop(); } catch {}
      stream.addTrack(newTrack);
      // 2026-12-13 連続スイープ 2141 #9: 重複した旧映像トラックを残さない
      // (OFF でも撮り続ける2本目を防ぐ。画面共有トラックは localStream 外)。
      stream.getVideoTracks().filter((t) => t !== newTrack).forEach((t) => {
        stream.removeTrack(t);
        try { t.stop(); } catch {}
        for (const pc of pcsRef.current.values()) {
          const sender = pc.getSenders().find((s) => s.track === t);
          if (sender) { try { pc.removeTrack(sender); } catch {} }
        }
      });
      setLocalStream(new MediaStream(stream.getTracks()));
      return true;
    } catch {
      return false;
    } finally {
      deviceReplacementRef.current = false;
    }
  }, [handleVideoTrackEnded]);

  return { joined, joining, localStream, localScreenStream, peers, callEvents, videoEnabled, audioEnabled, screenSharing, join, leave, toggleVideo, toggleAudio, toggleScreenShare, shareGameScreen, noiseSuppression, toggleNoiseSuppression, pttEnabled, setPttEnabled, pttActive, setStageAudience, stageAudience, forceMuteAudio, applyServerMute, switchAudioInput, switchVideoInput };
}
