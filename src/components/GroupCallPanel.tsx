"use client";
// グループ DM の通話パネル（B-32）。サーバーのボイスチャンネルと同じ
// WebRTC メッシュ（useVoiceChannel）を group:<groupId> の仮想ルームで使う。
import { useEffect, useRef, useState } from "react";
import { Mic, MicOff, PhoneOff, ScreenShare, ScreenShareOff, Video, VideoOff, X, AudioLines, Keyboard, Volume2, Headphones, Minus } from "lucide-react";
import { useVoiceCall } from "@/contexts/VoiceCallContext";
import type { VoicePeer } from "@/hooks/useVoiceChannel";
import Avatar from "@/components/Avatar";
import ScreenShareView from "@/components/ScreenShareView";
import { usePeerVolume } from "@/hooks/usePeerVolume";
import { useMicLevel, speakingRingStyle } from "@/hooks/useVoiceActivity";
import { formatCallDuration } from "@/lib/voiceFormat";
import VoiceCallEvents from "@/components/VoiceCallEvents";
import CallDeviceSettings from "@/components/CallDeviceSettings";

function PeerTile({ peer, focused, onFocus }: { peer: VoicePeer; focused?: boolean; onFocus?: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [volume, setVolume] = usePeerVolume(peer.userId);
  const showVideo = peer.video && !peer.screenSharing && peer.stream;
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    el.srcObject = peer.stream || null;
    // 2026-12-15 グループ通話調査: autoPlay 任せだと、非表示 (display:none)
    // の間に srcObject を付けた場合などに再生が始まらず黒いタイルのまま
    // になることがある。表示に切り替わったタイミングでも play を試す
    // (muted のため自動再生ポリシーには触れない)。
    if (peer.stream && showVideo) void el.play().catch(() => {});
  }, [peer.stream, showVideo]);
  // 画面共有中の相手の映像トラックは「共有画面」になっているため、
  // カメラタイルに映してはいけない。共有画面は専用エリア (ScreenShareView) に
  // 映すので、タイルはアバター表示にする。video 要素はマウントしたまま
  // （外すと音声トラックも止まるため）。
  // D5: 発言リング。チャンネル画面と同じく声量に比例させる。
  // カメラON時はタイル枠自体を光らせる（Discordはビデオタイル枠が緑になる）。
  const level = Math.min(1, Math.max(0, peer.speakingLevel || 0));
  return (
    <div
      onClick={onFocus}
      title={focused ? "クリックでフォーカス解除" : "クリックで大きく表示"}
      className={`group relative aspect-video bg-tertiary rounded-lg overflow-hidden flex items-center justify-center animate-fade-up cursor-pointer ${focused ? "col-span-full ring-2 ring-emerald-500" : ""}`}
      style={level > 0 ? speakingRingStyle(level) : undefined}
    >
      {/* 2026-12-07 blitz I班 #2: 音声は常駐層（VoiceResidentAudio）が唯一の
          再生口のため、タイル側の <video> は常に muted にする（二重再生防止）。
          デフンも常駐側の muted で行う。 */}
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        className="w-full h-full object-cover"
        style={{ display: showVideo ? "block" : "none" }}
      />
      {!showVideo && (
        <Avatar src={peer.avatarUrl} name={peer.displayName || peer.name} size={72} />
      )}
      <span className="absolute bottom-2 left-2 text-xs bg-black/60 text-white px-2 py-0.5 rounded flex items-center gap-1">
        {peer.screenSharing && <ScreenShare size={11} />}
        {peer.displayName || peer.name}
        {peer.screenSharing && <span className="text-emerald-300">画面共有中</span>}
        {focused && <span className="text-emerald-300">フォーカス中</span>}
        {level > 0 && <span className="ml-1 inline-block w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" aria-label="発言中" />}
      </span>
      {/* D5: デフン中は赤ヘッドホン（ミュートの赤マイクより優先。デフン時はマイクも連動ミュートされるため） */}
      {peer.deafened ? (
        <Headphones size={14} className="absolute top-2 right-2 text-red-400" />
      ) : (
        peer.audio === false && <MicOff size={14} className="absolute top-2 right-2 text-red-400" />
      )}
      <div className="absolute bottom-2 right-2 flex items-center gap-1 bg-black/60 rounded px-1.5 py-1 opacity-100 lg:opacity-0 lg:group-hover:opacity-100 focus-within:opacity-100 transition-opacity" onClick={(e) => e.stopPropagation()}>
        <Volume2 size={12} className="text-white shrink-0" />
        <input type="range" min={0} max={200} step={10} value={Math.round(volume * 100)} onChange={(e) => setVolume(Number(e.target.value) / 100)} className="w-20 accent-emerald-500" aria-label={`${peer.displayName || peer.name} の音量`} />
      </div>
    </div>
  );
}

function LocalTile({ stream, video, audio, name, avatarUrl, deafened, focused, onFocus }: { stream: MediaStream | null; video: boolean; audio: boolean; name: string; avatarUrl?: string | null; deafened?: boolean; focused?: boolean; onFocus?: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  // D5: 自分の発言リング（チャンネル画面の myMicLevel と同じ）。
  const myLevel = useMicLevel(stream, audio && !deafened);
  const showVideo = video && stream;
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    el.srcObject = stream;
    if (stream && showVideo) void el.play().catch(() => {});
  }, [stream, showVideo]);
  return (
    <div
      onClick={onFocus}
      title={focused ? "クリックでフォーカス解除" : "クリックで大きく表示"}
      className={`relative aspect-video bg-tertiary rounded-lg overflow-hidden flex items-center justify-center animate-fade-up cursor-pointer ${focused ? "col-span-full ring-2 ring-emerald-500" : ""}`}
      style={myLevel > 0 ? speakingRingStyle(myLevel) : undefined}
    >
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        className="w-full h-full object-cover"
        style={{ display: showVideo ? "block" : "none" }}
      />
      {!showVideo && <Avatar src={avatarUrl} name={name} size={72} />}
      <span className="absolute bottom-2 left-2 text-xs bg-black/60 text-white px-2 py-0.5 rounded">{name} (あなた){focused ? "・フォーカス中" : ""}</span>
      {deafened ? (
        <Headphones size={14} className="absolute top-2 right-2 text-red-400" />
      ) : (
        !audio && <MicOff size={14} className="absolute top-2 right-2 text-red-400" />
      )}
    </div>
  );
}

export default function GroupCallPanel({
  groupId,
  groupName,
  meId,
  meName,
  meDisplayName,
  meAvatarUrl,
  video: initialVideo,
  onClose,
  screenshotProtection,
  windowHidden,
}: {
  groupId: string;
  groupName: string;
  meId: string;
  meName: string;
  meDisplayName: string;
  meAvatarUrl?: string | null;
  video: boolean;
  onClose: () => void;
  // 2026-12-07 連続スイープ 2141 #7: スクショ防止オン＋ウィンドウ非表示のとき、
  // 全画面の通話パネルもメッセージ欄と同じく隠す。
  screenshotProtection?: boolean;
  windowHidden?: boolean;
}) {
  // B-41: 独自の useVoiceChannel ではなくレイアウト全体で共有する
  // VoiceCallContext を使う。こうして初めて、グループ通話中も
  // ページ移動後に VoiceStatusBar が接続を表示できる。
  const {
    joined, joining, localStream, localScreenStream, peers, videoEnabled, audioEnabled, screenSharing,
    deafened, callElapsedSec,
    join, leave, toggleVideo, toggleAudio, toggleScreenShare, toggleDeafen,
    noiseSuppression, toggleNoiseSuppression, pttEnabled, setPttEnabled, pttActive,
    switchAudioInput, switchVideoInput,
    channelId: activeChannelId,
  } = useVoiceCall();
  // D5: タイルのフォーカス切替（Discord同様、タイルをクリックで大きく表示）。
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const toggleFocus = (id: string) => setFocusedId((prev) => (prev === id ? null : id));

  // 画面共有はカメラタイルとは別の専用エリアに大きく表示する（Discord と同じ配置）。
  // 共有者の映像トラックは共有画面そのものなので、タイル側はアバター表示になる。
  // 複数人が同時に共有している場合はタブで切り替える。
  const shares: { id: string; name: string; stream: MediaStream | null; isLocal: boolean }[] = [
    ...(screenSharing && localScreenStream
      ? [{ id: "local", name: meDisplayName || meName, stream: localScreenStream as MediaStream, isLocal: true }]
      : []),
    ...peers
      .filter((p) => p.screenSharing && p.stream)
      .map((p) => ({ id: p.socketId, name: p.displayName || p.name, stream: p.stream as MediaStream, isLocal: false })),
  ];
  const [activeShareId, setActiveShareId] = useState<string | null>(null);
  const activeShare = shares.find((s) => s.id === activeShareId) ?? shares[0] ?? null;
  // 2026-12-13 連続スイープ 0541 #30: 新しい共有が始まっても表示中の画面を
  // 強制切替しない。表示中が消えたときだけ先頭へ移る。
  const shareIdsKey = shares.map((s) => s.id).join(",");
  useEffect(() => {
    if (shares.length === 0) {
      if (activeShareId !== null) setActiveShareId(null);
    } else if (!shares.some((s) => s.id === activeShareId)) {
      setActiveShareId(shares[0].id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shareIdsKey]);

  // 2026-12-13 連続スイープ 0541 #29: 自動参加はマウント時のグループ
  // だけにする。通話中に別グループへ移動して groupId prop が変わっても、
  // そのグループの通話へ勝手に参加しない (参加は明示操作で開き直す)。
  const mountGroupIdRef = useRef(groupId);
  useEffect(() => {
    if (groupId !== mountGroupIdRef.current) return;
    let cancelled = false;
    // 既にこのグループの通話に参加済み（別ページから戻ってきた等）の場合は
    // 参加し直さない。ページを離れても切断しない（close() だけが切断する）。
    if (!(joined && activeChannelId === `group:${groupId}`)) {
      void join({ channelId: `group:${groupId}`, channelName: groupName, serverId: null }, meId, meName, initialVideo, { displayName: meDisplayName, avatarUrl: meAvatarUrl })
        .catch(() => {
          if (!cancelled) onClose();
        });
    }
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupId]);

  const close = () => {
    leave();
    onClose();
  };

  // 2026-12-15 グループ通話調査: 参加後に外部要因 (別タブ置き換え・
  // キック・切断タイムアウト・DM通話応答) で通話が終わっても、パネルが
  // 「通話中」のまま残り、操作しても何も起きなかった。一度参加できて
  // から未参加に戻ったらパネルを閉じる (参加処理中は閉じない)。
  const joinedOnceRef = useRef(false);
  useEffect(() => {
    if (joined && activeChannelId === `group:${groupId}`) joinedOnceRef.current = true;
    else if (joinedOnceRef.current && !joined && !joining) onClose();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [joined, joining, activeChannelId, groupId]);

  // 2026-12-07 blitz I班 #3: 最小化。パネルを閉じるだけで通話は継続する
  // （leave() しない）。再表示はグループ画面の「📞 通話中」バナーの
  // 「参加する」ボタンから行う（参加済みなら join し直さない）。
  const minimize = () => {
    onClose();
  };

  const hidden = !!screenshotProtection && !!windowHidden;
  return (
    <div className="fixed inset-0 z-50 bg-black/80 flex flex-col" role="dialog" aria-modal="true">
      <div className="flex flex-col flex-1 min-h-0" style={hidden ? { filter: "blur(10px)" } : undefined}>
      <div className="flex items-center justify-between px-4 py-3 border-b border-app bg-primary">
        <div className="font-bold">📞 {groupName} の通話中 <span className="text-sm font-normal text-muted tabular-nums">{formatCallDuration(callElapsedSec)}</span></div>
        <div className="flex items-center gap-1">
          <button onClick={minimize} className="text-muted hover:text-primary p-1" aria-label="最小化（通話は続きます）" title="最小化（通話は続きます）"><Minus size={20} /></button>
          <button onClick={close} className="text-muted hover:text-primary p-1" aria-label="通話を切る"><X size={20} /></button>
        </div>
      </div>
      <div className="px-4 pt-2 bg-primary"><VoiceCallEvents /></div>
      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-4">
        {activeShare && (
          <div className="max-w-5xl mx-auto mb-3">
            {shares.length > 1 && (
              <div className="flex gap-2 mb-2 overflow-x-auto">
                {shares.map((s) => (
                  <button
                    key={s.id}
                    onClick={() => setActiveShareId(s.id)}
                    className={`shrink-0 text-xs px-2.5 py-1 rounded-full flex items-center gap-1 ${s.id === activeShare.id ? "accent-bg text-white" : "bg-secondary text-muted"}`}
                  >
                    <ScreenShare size={12} />
                    {s.name} の画面{s.isLocal ? "（あなた）" : ""}
                  </button>
                ))}
              </div>
            )}
            <ScreenShareView stream={activeShare.stream} name={activeShare.name} isLocal={activeShare.isLocal} />
          </div>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 max-w-5xl mx-auto">
          <LocalTile stream={localStream} video={videoEnabled} audio={audioEnabled} name={meDisplayName || meName} avatarUrl={meAvatarUrl} deafened={deafened} focused={focusedId === "local"} onFocus={() => toggleFocus("local")} />
          {peers.map((p) => <PeerTile key={p.socketId} peer={p} focused={focusedId === p.socketId} onFocus={() => toggleFocus(p.socketId)} />)}
          {/* 2026-12-07 blitz I班 #8: 参加処理中（マイク／カメラ許可待ち）も
              「参加中です…」を出す。従来は join 完了前は何も表示されなかった。 */}
          {!joined && joining && (
            <div className="text-center text-muted col-span-full mt-8">通話に参加中です…</div>
          )}
          {joined && peers.length === 0 && (
            <div className="text-center text-muted col-span-full mt-8">他のメンバーの参加を待っています…</div>
          )}
        </div>
      </div>
      <div className="p-4 border-t border-app bg-primary flex flex-wrap items-center justify-center gap-3 shrink-0">
        <button onClick={toggleAudio} disabled={deafened || pttEnabled} className={`w-11 h-11 rounded-full flex items-center justify-center disabled:opacity-60 ${pttEnabled ? (pttActive ? "bg-emerald-500 text-white" : "bg-red-500 text-white") : (audioEnabled ? "bg-secondary" : "bg-red-500 text-white")}`} title={pttEnabled ? "プッシュトゥトーク中（Vキーで話す）" : (audioEnabled ? "マイクをミュート" : "ミュート解除")} aria-label={pttEnabled ? "プッシュトゥトーク中（Vキーで話す）" : (audioEnabled ? "マイクをミュート" : "ミュート解除")}>
          {pttEnabled ? (pttActive ? <Mic size={18} /> : <MicOff size={18} />) : (audioEnabled ? <Mic size={18} /> : <MicOff size={18} />)}
        </button>
        <button onClick={() => void toggleNoiseSuppression()} className={`w-11 h-11 rounded-full flex items-center justify-center ${noiseSuppression ? "bg-secondary" : "bg-tertiary text-muted"}`} title={noiseSuppression ? "ノイズ抑制：オン" : "ノイズ抑制：オフ"} aria-label={noiseSuppression ? "ノイズ抑制：オン" : "ノイズ抑制：オフ"} aria-pressed={noiseSuppression}>
          <AudioLines size={18} />
        </button>
        <button onClick={toggleDeafen} className={`w-11 h-11 rounded-full flex items-center justify-center ${deafened ? "bg-red-500 text-white" : "bg-secondary"}`} title={deafened ? "スピーカーミュートを解除" : "スピーカーをミュート"} aria-label={deafened ? "スピーカーミュートを解除" : "スピーカーをミュート"} aria-pressed={deafened}>
          <Headphones size={18} className={deafened ? "opacity-70" : ""} />
        </button>
        <button onClick={() => setPttEnabled(!pttEnabled)} className={`w-11 h-11 rounded-full flex items-center justify-center ${pttEnabled ? "accent-bg text-white" : "bg-secondary"}`} title="プッシュトゥトーク（Vキーを押している間だけ話す）" aria-label="プッシュトゥトークの切り替え" aria-pressed={pttEnabled}>
          <Keyboard size={18} />
        </button>
        {/* 2026-12-10 連続スイープ 0541 通話 #15: デバイス選択。 */}
        <span className={!joined ? "opacity-60 pointer-events-none" : undefined} aria-hidden={!joined || undefined}><CallDeviceSettings onSwitchAudio={switchAudioInput} onSwitchVideo={switchVideoInput} /></span>
        <button onClick={toggleVideo} disabled={!joined} className={`w-11 h-11 rounded-full flex items-center justify-center disabled:opacity-60 ${videoEnabled ? "bg-secondary" : "bg-tertiary text-muted"}`} title={videoEnabled ? "カメラをオフ" : "カメラをオン"} aria-label={videoEnabled ? "カメラをオフ" : "カメラをオン"}>
          {videoEnabled ? <Video size={18} /> : <VideoOff size={18} />}
        </button>
        <button onClick={toggleScreenShare} disabled={!joined} className={`w-11 h-11 rounded-full flex items-center justify-center disabled:opacity-60 ${screenSharing ? "accent-bg text-white" : "bg-secondary"}`} title="画面共有" aria-label="画面共有">
          {screenSharing ? <ScreenShareOff size={18} /> : <ScreenShare size={18} />}
        </button>
        <button onClick={close} className="w-11 h-11 rounded-full bg-red-500 text-white flex items-center justify-center" title="通話を切る" aria-label="通話を切る">
          <PhoneOff size={18} />
        </button>
      </div>
      </div>
      {hidden && (
        <div className="absolute inset-0 z-10 flex items-center justify-center bg-black/70 pointer-events-none">
          <span className="text-white/90 text-sm font-bold px-4 py-2 rounded-full bg-black/50">非表示にしています</span>
        </div>
      )}
    </div>
  );
}
