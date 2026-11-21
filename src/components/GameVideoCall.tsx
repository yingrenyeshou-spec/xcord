"use client";
// ゲーム中のフローティングビデオ通話ウィジェット。/games のハブ・各ゲーム共通の入口。
// 通話そのものは既存インフラを再利用し、新しいシグナリングは作らない。
// - ボイスチャンネル：VoiceCallContext（サーバーボイスチャンネル）へ参加。複数人対応。
//   参加はチャンネルをタップするだけ（友達も同じチャンネルに入れば合流できる）。
// - フレンドへの通話：DM の startOutgoingCall で 1:1 ビデオ通話を発信する。
//   通話画面は GlobalCallManager の CallModal（/games ではフローティング表示になる）。
// ウィンドウを閉じてもボイス通話は切れない（Discord と同じく、通話は続いたまま
// フローティングボタンに戻る）。切るのは明示的な終了ボタンのみ。
// ゲームの操作を邪魔しない：ウィンドウ自体だけが pointer-events を持ち、
// キーボードハンドラは持たない。ボタンは FloatingCallWindow 側でクリック後に
// フォーカスを外す。
import { useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import useSWR from "swr";
import { Loader2, Mic, MicOff, Phone, PhoneOff, ScreenShare, ScreenShareOff, Users, Video, VideoOff, Headphones } from "lucide-react";
import { useVoiceCall } from "@/contexts/VoiceCallContext";
import { startOutgoingCall } from "@/components/GlobalCallManager";
import Avatar from "@/components/Avatar";
import FloatingCallWindow from "@/components/FloatingCallWindow";
import ScreenShareView from "@/components/ScreenShareView";
import { useMicLevel, speakingRingStyle } from "@/hooks/useVoiceActivity";
import { formatCallDuration } from "@/lib/voiceFormat";
import VoiceCallEvents from "@/components/VoiceCallEvents";
import type { VoicePeer } from "@/hooks/useVoiceChannel";

const fetcher = async (url: string) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};

function PeerVideoTile({ peer, focused, onFocus }: { peer: VoicePeer; focused?: boolean; onFocus?: () => void }) {
  // 画面共有中の相手の映像は共有画面そのものなので、タイルには映さない
  // （共有画面は ScreenShareView に出す）。video 要素は残して音声を保つ。
  const showVideo = peer.video && !peer.screenSharing && peer.stream;
  // D5: 発言リング（チャンネル画面と同じく声量に比例）。カメラON時はタイル枠を光らせる。
  const level = Math.min(1, Math.max(0, peer.speakingLevel || 0));
  return (
    <div
      onClick={onFocus}
      title={focused ? "クリックでフォーカス解除" : "クリックで大きく表示"}
      className={`relative aspect-video bg-tertiary rounded-lg overflow-hidden flex items-center justify-center animate-fade-up cursor-pointer ${focused ? "col-span-2 ring-2 ring-emerald-500" : ""}`}
      style={level > 0 ? speakingRingStyle(level) : undefined}
    >
      <video
        ref={(el) => {
          if (el) el.srcObject = peer.stream || null;
        }}
        autoPlay
        playsInline
        className="w-full h-full object-cover"
        style={{ display: showVideo ? "block" : "none" }}
      />
      {!showVideo && <Avatar src={peer.avatarUrl} name={peer.displayName || peer.name} size={44} />}
      <span className="absolute bottom-1 left-1 text-[10px] bg-black/60 text-white px-1.5 py-0.5 rounded truncate max-w-[calc(100%-8px)]">
        {peer.displayName || peer.name}
        {peer.screenSharing ? "（共有中）" : ""}
        {focused ? "（フォーカス中）" : ""}
        {level > 0 && <span className="ml-1 inline-block w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" aria-label="発言中" />}
      </span>
      {/* D5: デフン中は赤ヘッドホン（ミュートの赤マイクより優先） */}
      {peer.deafened ? (
        <Headphones size={12} className="absolute top-1 right-1 text-red-400" />
      ) : (
        peer.audio === false && <MicOff size={12} className="absolute top-1 right-1 text-red-400" />
      )}
    </div>
  );
}

function LocalVideoTile({ stream, video, audio, name, deafened, focused, onFocus }: { stream: MediaStream | null; video: boolean; audio: boolean; name: string; deafened?: boolean; focused?: boolean; onFocus?: () => void }) {
  const showVideo = video && stream;
  const myLevel = useMicLevel(stream, audio && !deafened);
  return (
    <div
      onClick={onFocus}
      title={focused ? "クリックでフォーカス解除" : "クリックで大きく表示"}
      className={`relative aspect-video bg-tertiary rounded-lg overflow-hidden flex items-center justify-center animate-fade-up cursor-pointer ${focused ? "col-span-2 ring-2 ring-emerald-500" : ""}`}
      style={myLevel > 0 ? speakingRingStyle(myLevel) : undefined}
    >
      <video
        ref={(el) => {
          if (el) el.srcObject = stream;
        }}
        autoPlay
        playsInline
        muted
        className="w-full h-full object-cover"
        style={{ display: showVideo ? "block" : "none" }}
      />
      {!showVideo && <Avatar src={null} name={name} size={44} />}
      <span className="absolute bottom-1 left-1 text-[10px] bg-black/60 text-white px-1.5 py-0.5 rounded">{name}（あなた）{focused ? "（フォーカス中）" : ""}</span>
      {deafened ? (
        <Headphones size={12} className="absolute top-1 right-1 text-red-400" />
      ) : (
        !audio && <MicOff size={12} className="absolute top-1 right-1 text-red-400" />
      )}
    </div>
  );
}

export default function GameVideoCall() {
  const { data: session } = useSession();
  const meId = (session?.user as any)?.id as string | undefined;
  const meName = session?.user?.name ?? "あなた";
  const meDisplayName = (session?.user as any)?.displayName ?? meName;
  const meAvatarUrl = (session?.user as any)?.image ?? null;
  const voice = useVoiceCall();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"voice" | "dm">("voice");
  const [error, setError] = useState("");
  const [joiningChannel, setJoiningChannel] = useState<string | null>(null);
  const [callingUserId, setCallingUserId] = useState<string | null>(null);
  // 通話中のチャンネル切替表示。切替中もサーバー一覧を取る。
  const [switching, setSwitching] = useState(false);

  // ピッカーの一覧は開いているときだけ取る（ゲームの読み込みを重くしない）。
  const { data: servers, isLoading: serversLoading } = useSWR<any[]>(
    open && tab === "voice" && (!voice.joined || switching) ? "/api/servers" : null,
    fetcher,
  );
  const { data: dmList, isLoading: dmLoading } = useSWR<any[]>(
    open && tab === "dm" && !voice.joined ? "/api/dm" : null,
    fetcher,
  );

  const voiceChannels: { id: string; name: string; serverId: string; serverName: string }[] = (servers ?? []).flatMap(
    (s: any) =>
      (s.channels ?? [])
        .filter((c: any) => c.type === "voice")
        .map((c: any) => ({ id: c.id, name: c.name, serverId: s.id, serverName: s.name })),
  );

  // DM通話が始まったらこのウィンドウは閉じる（フローティングの CallModal が通話画面になる）。
  useEffect(() => {
    if (voice.dmCallActive) {
      setOpen(false);
      setCallingUserId(null);
    }
  }, [voice.dmCallActive]);

  const joinChannel = async (ch: { id: string; name: string; serverId: string }) => {
    if (!meId || joiningChannel || voice.joining) return;
    setError("");
    setJoiningChannel(ch.id);
    try {
      // カメラ付きで参加する。既に別のチャンネルにいれば VoiceCallContext が
      // そちらを抜けてから参加する。
      await voice.join(
        { channelId: ch.id, channelName: ch.name, serverId: ch.serverId },
        meId,
        meName,
        true,
        { displayName: meDisplayName, avatarUrl: meAvatarUrl },
      );
      setSwitching(false);
    } catch {
      setError("参加できませんでした。マイク・カメラの許可を確認してください");
    } finally {
      setJoiningChannel(null);
    }
  };

  // ボイスチャンネル一覧（参加前ピッカーと通話中の切替で共用）。
  const channelList = (
    <div className="space-y-1 max-h-[300px] overflow-y-auto">
      {serversLoading ? (
        <div className="flex items-center justify-center gap-2 text-sm text-muted py-6">
          <Loader2 size={16} className="animate-spin" /> 読み込み中…
        </div>
      ) : voiceChannels.length === 0 ? (
        <div className="text-xs text-muted text-center py-6">
          参加できるボイスチャンネルがありません。
          <br />
          サーバーでボイスチャンネルを作ってください。
        </div>
      ) : (
        voiceChannels.map((ch) => (
          <button
            key={ch.id}
            type="button"
            disabled={voice.dmCallActive || voice.joining}
            onClick={() => void joinChannel(ch)}
            className="w-full flex items-center gap-2 px-3 py-2 rounded-xl hover:bg-secondary text-left disabled:opacity-50"
          >
            <Video size={15} className="text-muted shrink-0" />
            <span className="flex-1 min-w-0">
              <span className="block text-sm font-bold truncate">{ch.name}</span>
              <span className="block text-[11px] text-muted truncate">{ch.serverName}</span>
            </span>
            {joiningChannel === ch.id ? (
              <Loader2 size={15} className="animate-spin shrink-0" />
            ) : voice.channelId === ch.id ? (
              <span className="text-xs font-bold text-emerald-400 shrink-0">参加中</span>
            ) : (
              <span className="text-xs font-bold accent shrink-0">参加</span>
            )}
          </button>
        ))
      )}
    </div>
  );

  const callFriend = async (partner: any) => {
    if (!meId || callingUserId) return;
    const partnerId = partner?.id;
    const partnerName = partner?.displayName || partner?.username || "フレンド";
    if (!partnerId) return;
    setCallingUserId(partnerId);
    try {
      await startOutgoingCall(partnerId, partnerName, true, meId, meName);
      // 成功すれば GlobalCallManager が CallModal（フローティング）を出す。
      // このウィンドウは dmCallActive の effect で閉じる。
    } catch {
      setCallingUserId(null);
      setError("通話を開始できませんでした");
    }
  };

  // 画面共有の一覧（自分の共有＋相手の共有）。複数人同時共有時はタブで切り替える
  // （グループ通話と同じ。以前は先頭の1件だけ表示だった）。
  const shares: { id: string; name: string; stream: MediaStream | null; isLocal: boolean }[] = [
    ...(voice.screenSharing && voice.localScreenStream
      ? [{ id: "local", name: meDisplayName, stream: voice.localScreenStream as MediaStream, isLocal: true }]
      : []),
    ...voice.peers
      .filter((p) => p.screenSharing && p.stream)
      .map((p) => ({ id: p.socketId, name: p.displayName || p.name, stream: p.stream as MediaStream, isLocal: false })),
  ];
  const [activeShareId, setActiveShareId] = useState<string | null>(null);
  const activeShare = shares.find((s) => s.id === activeShareId) ?? shares[0] ?? null;
  // D5: タイルのフォーカス切替（クリックで大きく表示。もう一度クリックで解除）。
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const toggleFocus = (id: string) => setFocusedId((prev) => (prev === id ? null : id));

  const inCall = voice.joined;
  const memberCount = inCall ? voice.peers.length + 1 : 0;

  return (
    <>
      {/* フローティング入口ボタン。通話中は緑の点＋「通話中」を出す。 */}
      {!open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="fixed right-3 bottom-3 z-[60] w-12 h-12 rounded-full accent-bg text-white shadow-xl flex items-center justify-center hover:scale-105 active:scale-95 transition-transform"
          title={voice.dmCallActive ? "DM通話中" : inCall ? `通話中：${voice.channelName ?? ""}` : "ビデオ通話"}
          aria-label="ビデオ通話を開く"
        >
          {voice.dmCallActive ? <Phone size={20} /> : <Video size={20} />}
          {(inCall || voice.dmCallActive) && (
            <span className="absolute -top-0.5 -right-0.5 w-3.5 h-3.5 rounded-full bg-emerald-400 border-2 border-primary" aria-hidden />
          )}
        </button>
      )}

      {open && (
        <FloatingCallWindow
          title={inCall ? `通話中：${voice.channelName ?? "ボイスチャンネル"}` : "ビデオ通話"}
          subtitle={inCall ? `${memberCount}人参加中・${formatCallDuration(voice.callElapsedSec)}` : "ゲームをしながら通話できます"}
          onClose={() => setOpen(false)}
        >
          {inCall ? (
            <div className="p-3 space-y-3">
              <VoiceCallEvents />
              {activeShare && (
                <div>
                  {shares.length > 1 && (
                    <div className="flex gap-1.5 mb-1.5 overflow-x-auto">
                      {shares.map((s) => (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => setActiveShareId(s.id)}
                          className={`shrink-0 text-[11px] px-2 py-1 rounded-full flex items-center gap-1 ${s.id === activeShare.id ? "accent-bg text-white" : "bg-secondary text-muted"}`}
                        >
                          <ScreenShare size={11} />
                          {s.name} の画面{s.isLocal ? "（あなた）" : ""}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="text-[11px] text-muted font-bold mb-1">{activeShare.name} の画面共有</div>
                  <ScreenShareView stream={activeShare.stream} name={activeShare.name} isLocal={activeShare.isLocal} />
                </div>
              )}
              {/* D5: 参加者3人の上限を撤廃し全員表示する（多い場合はスクロール）。 */}
              <div className="grid grid-cols-2 gap-2 max-h-[300px] overflow-y-auto pr-0.5">
                <LocalVideoTile stream={voice.localStream} video={voice.videoEnabled} audio={voice.audioEnabled} name={meDisplayName} deafened={voice.deafened} focused={focusedId === "local"} onFocus={() => toggleFocus("local")} />
                {voice.peers.map((p) => (
                  <PeerVideoTile key={p.socketId} peer={p} focused={focusedId === p.socketId} onFocus={() => toggleFocus(p.socketId)} />
                ))}
              </div>
              {voice.peers.length === 0 && (
                <div className="text-[11px] text-muted text-center">他のメンバーの参加を待っています…</div>
              )}
              <div className="flex items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={voice.toggleAudio}
                  className={`w-10 h-10 rounded-full flex items-center justify-center ${voice.audioEnabled ? "bg-secondary" : "bg-red-500 text-white"}`}
                  title={voice.audioEnabled ? "マイクをミュート" : "ミュート解除"}
                  aria-label={voice.audioEnabled ? "マイクをミュート" : "ミュート解除"}
                >
                  {voice.audioEnabled ? <Mic size={17} /> : <MicOff size={17} />}
                </button>
                <button
                  type="button"
                  onClick={voice.toggleVideo}
                  className={`w-10 h-10 rounded-full flex items-center justify-center ${voice.videoEnabled ? "bg-secondary" : "bg-tertiary text-muted"}`}
                  title={voice.videoEnabled ? "カメラをオフ" : "カメラをオン"}
                  aria-label={voice.videoEnabled ? "カメラをオフ" : "カメラをオン"}
                >
                  {voice.videoEnabled ? <Video size={17} /> : <VideoOff size={17} />}
                </button>
                <button
                  type="button"
                  onClick={voice.toggleScreenShare}
                  className={`w-10 h-10 rounded-full flex items-center justify-center ${voice.screenSharing ? "accent-bg text-white" : "bg-secondary"}`}
                  title="画面共有"
                  aria-label="画面共有"
                >
                  {voice.screenSharing ? <ScreenShareOff size={17} /> : <ScreenShare size={17} />}
                </button>
                <button
                  type="button"
                  onClick={voice.toggleDeafen}
                  className={`w-10 h-10 rounded-full flex items-center justify-center ${voice.deafened ? "bg-red-500 text-white" : "bg-secondary"}`}
                  title={voice.deafened ? "スピーカーミュートを解除" : "スピーカーをミュート"}
                  aria-label={voice.deafened ? "スピーカーミュートを解除" : "スピーカーをミュート"}
                >
                  <Headphones size={17} className={voice.deafened ? "opacity-70" : ""} />
                </button>
                <button
                  type="button"
                  onClick={() => voice.leave()}
                  className="w-10 h-10 rounded-full bg-red-500 text-white flex items-center justify-center"
                  title="通話を切る"
                  aria-label="通話を切る"
                >
                  <PhoneOff size={17} />
                </button>
              </div>
              {switching ? (
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={() => setSwitching(false)}
                    className="w-full text-xs text-muted hover:text-primary py-1"
                  >
                    通話画面に戻る
                  </button>
                  {channelList}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setSwitching(true)}
                  className="w-full text-xs text-muted hover:text-primary py-1"
                >
                  別のチャンネルに移動する
                </button>
              )}
            </div>
          ) : (
            <div className="p-3">
              <div className="flex rounded-xl border border-app overflow-hidden mb-3">
                <button
                  type="button"
                  onClick={() => setTab("voice")}
                  className={`flex-1 py-1.5 text-xs font-bold inline-flex items-center justify-center gap-1 ${tab === "voice" ? "bg-accent/15" : "text-muted"}`}
                >
                  <Users size={13} /> ボイスチャンネル
                </button>
                <button
                  type="button"
                  onClick={() => setTab("dm")}
                  className={`flex-1 py-1.5 text-xs font-bold inline-flex items-center justify-center gap-1 ${tab === "dm" ? "bg-accent/15" : "text-muted"}`}
                >
                  <Phone size={13} /> フレンドに通話
                </button>
              </div>

              {voice.dmCallActive && (
                <div className="text-xs text-amber-400 bg-amber-500/10 rounded-lg px-3 py-2 mb-3">
                  DM通話中のため、ボイスチャンネルには参加できません。
                </div>
              )}
              {error && <div className="text-xs text-red-400 bg-red-500/10 rounded-lg px-3 py-2 mb-3">{error}</div>}

              {tab === "voice" ? (
                channelList
              ) : (
                <div className="space-y-1 max-h-[300px] overflow-y-auto">
                  {dmLoading ? (
                    <div className="flex items-center justify-center gap-2 text-sm text-muted py-6">
                      <Loader2 size={16} className="animate-spin" /> 読み込み中…
                    </div>
                  ) : !dmList || dmList.length === 0 ? (
                    <div className="text-xs text-muted text-center py-6">DMの相手がいません。</div>
                  ) : (
                    dmList.map((d: any) => {
                      const partner = d.partner ?? {};
                      const partnerName = partner.displayName || partner.username || "フレンド";
                      return (
                        <button
                          key={partner.id ?? d.id}
                          type="button"
                          disabled={callingUserId === partner.id}
                          onClick={() => void callFriend(partner)}
                          className="w-full flex items-center gap-2 px-3 py-2 rounded-xl hover:bg-secondary text-left disabled:opacity-50"
                        >
                          <Avatar src={partner.avatarUrl} name={partnerName} size={32} />
                          <span className="flex-1 min-w-0 text-sm font-bold truncate">{partnerName}</span>
                          {callingUserId === partner.id ? (
                            <span className="text-xs text-muted shrink-0 inline-flex items-center gap-1">
                              <Loader2 size={13} className="animate-spin" /> 呼び出し中…
                            </span>
                          ) : (
                            <span className="text-xs font-bold accent shrink-0 inline-flex items-center gap-1">
                              <Video size={13} /> 通話
                            </span>
                          )}
                        </button>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          )}
        </FloatingCallWindow>
      )}
    </>
  );
}
