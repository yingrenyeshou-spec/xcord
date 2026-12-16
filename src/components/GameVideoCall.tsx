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
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import useSWR from "swr";
import { Loader2, Mic, MicOff, Phone, PhoneOff, ScreenShare, ScreenShareOff, Users, Video, VideoOff, Headphones, Gamepad2, Keyboard } from "lucide-react";
import { useVoiceCall } from "@/contexts/VoiceCallContext";
import { startOutgoingCall } from "@/components/GlobalCallManager";
import Avatar from "@/components/Avatar";
import CallDeviceSettings from "@/components/CallDeviceSettings";
import dynamic from "next/dynamic";

// PERF-1207-A: 通話ウィンドウ・画面共有・通話イベント表示は、ビデオ通話の
// パネルを開くまで読まない。入口ボタンだけは常時表示のため本体は静的のまま、
// 開いたときだけ描画される3点だけ遅延読み込みにする。
const FloatingCallWindow = dynamic(() => import("@/components/FloatingCallWindow"), { ssr: false });
const ScreenShareView = dynamic(() => import("@/components/ScreenShareView"), { ssr: false });
const VoiceCallEvents = dynamic(() => import("@/components/VoiceCallEvents"), { ssr: false });
import { useMicLevel, speakingRingStyle } from "@/hooks/useVoiceActivity";
import { callMediaErrorMessage, isMediaError } from "@/lib/callMediaError";
import { formatCallDuration } from "@/lib/voiceFormat";

const fetcher = async (url: string) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};

// 2026-11-25 サポート対応A: memo 化＋プリミティブ props。
// useVoiceChannel は speakingLevel 更新のたびに該当ピアのオブジェクトを
// 作り直す（{ ...p, speakingLevel }）ため、peer オブジェクトをそのまま
// prop にすると memo が毎ティック無効化される。表示に必要な値を
// プリミティブで渡し、変わったタイルだけ再レンダーさせる。
// myDeafened は自分のデフン状態。デフン中は相手 video を muted にする
// （GroupCallPanel の PeerTile と同じ方式。自分のデフンが効かない不具合の修正）。
const PeerVideoTile = memo(function PeerVideoTile({
  socketId,
  stream,
  video,
  audio,
  screenSharing,
  deafened,
  speakingLevel,
  avatarUrl,
  displayName,
  name,
  myDeafened,
  focused,
  onFocus,
}: {
  socketId: string;
  stream?: MediaStream;
  video: boolean;
  audio?: boolean;
  screenSharing?: boolean;
  deafened?: boolean;
  speakingLevel?: number;
  avatarUrl?: string | null;
  displayName?: string | null;
  name: string;
  myDeafened: boolean;
  focused?: boolean;
  onFocus: (id: string) => void;
}) {
  // 2026-11-25 サポート対応A: srcObject は ScreenShareView と同じ流儀で
  // useRef＋useEffect（stream 依存）で設定する。従来のインライン ref は
  // 毎レンダーで付け直され、speakingLevel 更新のたびに全タイルの
  // srcObject が再代入されてチカチカ＋重さの主因になっていた。
  // stream の同一性は useVoiceChannel 側で維持されるため、この effect は
  // ストリームが本当に変わったときだけ走る。発言リングの再レンダーでは
  // srcObject に触れない（video 要素も作り直されない）。
  const videoRef = useRef<HTMLVideoElement>(null);
  const showVideo = video && !screenSharing && stream;
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    el.srcObject = stream ?? null;
    // 2026-12-15 グループ通話調査: 非表示中に付けた srcObject が
    // autoPlay で始まらず黒いタイルになる場合に備え、表示切替時にも
    // play を試す (muted のため自動再生ポリシーには触れない)。
    if (stream && showVideo) void el.play().catch(() => {});
  }, [stream, showVideo]);
  // 画面共有中の相手の映像は共有画面そのものなので、タイルには映さない
  // （共有画面は ScreenShareView に出す）。video 要素は残して音声を保つ。
  // D5: 発言リング（チャンネル画面と同じく声量に比例）。カメラON時はタイル枠を光らせる。
  const level = Math.min(1, Math.max(0, speakingLevel || 0));
  return (
    <div
      onClick={() => onFocus(socketId)}
      title={focused ? "クリックでフォーカス解除" : "クリックで大きく表示"}
      className={`relative aspect-video bg-tertiary rounded-lg overflow-hidden flex items-center justify-center animate-fade-up cursor-pointer ${focused ? "col-span-2 ring-2 ring-emerald-500" : ""}`}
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
      {!showVideo && <Avatar src={avatarUrl} name={displayName || name} size={44} />}
      <span className="absolute bottom-1 left-1 text-[11px] bg-black/60 text-white px-1.5 py-0.5 rounded truncate max-w-[calc(100%-8px)]">
        {displayName || name}
        {screenSharing ? "（共有中）" : ""}
        {focused ? "（フォーカス中）" : ""}
        {level > 0 && <span className="ml-1 inline-block w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" aria-label="発言中" />}
      </span>
      {/* D5: デフン中は赤ヘッドホン（ミュートの赤マイクより優先） */}
      {deafened ? (
        <Headphones size={12} className="absolute top-1 right-1 text-red-400" />
      ) : (
        audio === false && <MicOff size={12} className="absolute top-1 right-1 text-red-400" />
      )}
    </div>
  );
});

// 2026-11-25 サポート対応A: memo 化＋srcObject は useRef＋useEffect
// （stream 依存）。従来のインライン ref は親の speakingLevel 更新による
// 再レンダーで毎回付け直されていた。自分のマイクレベルはこのタイル内部の
// useMicLevel が測るため、親の再レンダーでは memo が再描画を抑える。
// muted は既存のまま（自分の音声のハウリング防止）。
const LocalVideoTile = memo(function LocalVideoTile({ stream, video, audio, name, avatarUrl, deafened, focused, onFocus }: { stream: MediaStream | null; video: boolean; audio: boolean; name: string; avatarUrl?: string | null; deafened?: boolean; focused?: boolean; onFocus: (id: string) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const showVideo = video && stream;
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    el.srcObject = stream;
    if (stream && showVideo) void el.play().catch(() => {});
  }, [stream, showVideo]);
  const myLevel = useMicLevel(stream, audio && !deafened);
  return (
    <div
      onClick={() => onFocus("local")}
      title={focused ? "クリックでフォーカス解除" : "クリックで大きく表示"}
      className={`relative aspect-video bg-tertiary rounded-lg overflow-hidden flex items-center justify-center animate-fade-up cursor-pointer ${focused ? "col-span-2 ring-2 ring-emerald-500" : ""}`}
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
      {!showVideo && <Avatar src={avatarUrl} name={name} size={44} />}
      <span className="absolute bottom-1 left-1 text-[11px] bg-black/60 text-white px-1.5 py-0.5 rounded">{name}（あなた）{focused ? "（フォーカス中）" : ""}</span>
      {deafened ? (
        <Headphones size={12} className="absolute top-1 right-1 text-red-400" />
      ) : (
        !audio && <MicOff size={12} className="absolute top-1 right-1 text-red-400" />
      )}
    </div>
  );
});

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

  // 2026-12-16 日次 #15: ステージチャンネルも一覧に出す (聴衆判定は
  // VoiceCallContext.join が stage API で自動確定する)。
  const voiceChannels: { id: string; name: string; serverId: string; serverName: string; type: string }[] = (servers ?? []).flatMap(
    (s: any) =>
      (s.channels ?? [])
        .filter((c: any) => c.type === "voice" || c.type === "stage")
        .map((c: any) => ({ id: c.id, name: c.name, serverId: s.id, serverName: s.name, type: c.type })),
  );

  // DM通話が始まったらこのウィンドウは閉じる（フローティングの CallModal が通話画面になる）。
  useEffect(() => {
    if (voice.dmCallActive) {
      setOpen(false);
      setCallingUserId(null);
    }
  }, [voice.dmCallActive]);

  // 2026-12-09 日次 #18: 音声のみ参加とビデオ付き参加を選べる。
  // 従来は常に video: true で、声だけのつもりでもカメラ許可が出た。
  // チャンネル画面の handleJoin(false)／handleJoin(true) と同じ2択。
  const joinChannel = async (ch: { id: string; name: string; serverId: string }, withVideo: boolean) => {
    if (!meId || joiningChannel || voice.joining) return;
    setError("");
    setJoiningChannel(ch.id);
    try {
      await voice.join(
        { channelId: ch.id, channelName: ch.name, serverId: ch.serverId },
        meId,
        meName,
        withVideo,
        { displayName: meDisplayName, avatarUrl: meAvatarUrl },
      );
      setSwitching(false);
    } catch (e) {
      // 2026-12-15 グループ通話調査: 権限拒否・デバイス無し等は理由ごとの
      // 案内を出す (汎用文言だけでは直し方が分からなかった)。
      setError(isMediaError(e) ? callMediaErrorMessage(e) : (withVideo ? "参加できませんでした。マイク・カメラの許可を確認してください" : "参加できませんでした。マイクの許可を確認してください"));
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
          <div
            key={ch.id}
            className="w-full flex items-center gap-2 px-3 py-2 rounded-xl hover:bg-secondary text-left"
          >
            <Video size={15} className="text-muted shrink-0" />
            <span className="flex-1 min-w-0">
              <span className="block text-sm font-bold truncate">{ch.name}{ch.type === "stage" && <span className="ml-1.5 text-[11px] font-bold text-amber-400">ステージ</span>}</span>
              <span className="block text-[11px] text-muted truncate">{ch.serverName}</span>
            </span>
            {joiningChannel === ch.id ? (
              <Loader2 size={15} className="animate-spin shrink-0" />
            ) : voice.channelId === ch.id ? (
              <span className="text-xs font-bold text-emerald-400 shrink-0">参加中</span>
            ) : (
              <>
                <button
                  type="button"
                  disabled={voice.dmCallActive || voice.joining}
                  onClick={() => void joinChannel(ch, false)}
                  className="text-xs font-bold shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-secondary hover:bg-tertiary disabled:opacity-50"
                  title="カメラなし・音声のみで参加"
                >
                  <Headphones size={13} /> 音声のみ
                </button>
                {ch.type !== "stage" && (
                <button
                  type="button"
                  disabled={voice.dmCallActive || voice.joining}
                  onClick={() => void joinChannel(ch, true)}
                  className="text-xs font-bold accent shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-secondary hover:bg-tertiary disabled:opacity-50"
                  title="カメラ付きで参加"
                >
                  <Video size={13} /> ビデオ
                </button>
                )}
              </>
            )}
          </div>
        ))
      )}
    </div>
  );

  // 2026-12-16 日次 #15: DM発信も音声のみ/ビデオを選べる (従来は常時ビデオ)。
  const callFriend = async (partner: any, withVideo: boolean) => {
    if (!meId || callingUserId) return;
    // 2026-12-14 連続スイープ 2141 次点: DM通話中に別フレンドへ
    // 発信すると startOutgoingCall は既存 callId を返して正常終了
    // するため callingUserId が永久に残り「呼び出し中…」のまま
    // 全ボタンが死んだ (dmCallActive effect は既に true で再発火
    // しない)。発信前に弾く。
    if (voice.dmCallActive) {
      setError("DM通話中です。現在の通話を終了してから発信してください");
      return;
    }
    const partnerId = partner?.id;
    const partnerName = partner?.displayName || partner?.username || "フレンド";
    if (!partnerId) return;
    setError("");
    setCallingUserId(partnerId);
    try {
      await startOutgoingCall(partnerId, partnerName, withVideo, meId, meName);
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
  // 2026-12-15 グループ通話調査: 表示中の共有が終わったら選択を先頭へ
  // 移す。従来は終わった共有の id が残り、同じ人が後で共有を再開すると
  // 表示中の画面から強制的に切り替わった (GroupCallPanel 0541 #30 の双子)。
  const shareIdsKey = shares.map((s) => s.id).join(",");
  useEffect(() => {
    if (shares.length === 0) {
      if (activeShareId !== null) setActiveShareId(null);
    } else if (!shares.some((s) => s.id === activeShareId)) {
      setActiveShareId(shares[0].id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shareIdsKey]);
  // D5: タイルのフォーカス切替（クリックで大きく表示。もう一度クリックで解除）。
  const [focusedId, setFocusedId] = useState<string | null>(null);
  // 2026-11-25 サポート対応A: useCallback で安定化し、memo 化したタイルの
  // onFocus prop が親の再レンダーで変わらないようにする（変わると memo が無効化される）。
  const toggleFocus = useCallback((id: string) => setFocusedId((prev) => (prev === id ? null : id)), []);

  const inCall = voice.joined;
  const memberCount = inCall ? voice.peers.length + 1 : 0;
  // 入口ボタンはゲーム画面でのみ出す（レイアウト集約で (main) 全体に
  // マウントされるようになったため。開いたウィンドウ自体はページを
  // 移動しても残す＝通話は切れない）。対象：/games 配下とサーバーの
  // チャンネル画面（伝言ゲーム等をチャンネル内で開くため）。
  const pathname = usePathname();
  const showEntryButton =
    (pathname ?? "").startsWith("/games") ||
    /^\/servers\/[^/]+\/channels\/[^/]+/.test(pathname ?? "");

  return (
    <>
      {/* フローティング入口ボタン。通話中は緑の点＋「通話中」を出す。
          2026-12-09 日次 #9: 通話中は VoiceStatusBar（デスクトップでは
          md:bottom-4）の右端＝切断ボタンをこのボタン（z-60）が覆うため、
          通話中は md 幅で上にずらす（bottom-20）。モバイルはバーが
          bottom-20 のためずらさない（bottom-3 のまま重ならない）。 */}
      {!open && showEntryButton && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className={`fixed right-3 bottom-3 ${inCall ? "md:bottom-20" : ""} z-[60] w-12 h-12 rounded-full accent-bg text-white shadow-xl flex items-center justify-center hover:scale-105 active:scale-95 transition-transform`}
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
                <LocalVideoTile stream={voice.localStream} video={voice.videoEnabled} audio={voice.audioEnabled} name={meDisplayName} avatarUrl={meAvatarUrl} deafened={voice.deafened} focused={focusedId === "local"} onFocus={toggleFocus} />
                {voice.peers.map((p) => (
                  <PeerVideoTile
                    key={p.socketId}
                    socketId={p.socketId}
                    stream={p.stream}
                    video={p.video}
                    audio={p.audio}
                    screenSharing={p.screenSharing}
                    deafened={p.deafened}
                    speakingLevel={p.speakingLevel}
                    avatarUrl={p.avatarUrl}
                    displayName={p.displayName}
                    name={p.name}
                    myDeafened={voice.deafened}
                    focused={focusedId === p.socketId}
                    onFocus={toggleFocus}
                  />
                ))}
              </div>
              {voice.peers.length === 0 && (
                <div className="text-[11px] text-muted text-center">他のメンバーの参加を待っています…</div>
              )}
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                {/* 2026-11-27 1341 #13 (D班): GroupCallPanel と同じく PTT 中は
                    マイクボタンを無効化する。toggleAudio は PTT 中 return するだけ
                    なので、押せる見た目のままだと「押しても何も起きない」になる。
                    PTT 中は Vキー押下中だけ Mic が付く表示にする。 */}
                <button
                  type="button"
                  onClick={voice.toggleAudio}
                  disabled={voice.deafened || voice.pttEnabled}
                  className={`w-10 h-10 rounded-full flex items-center justify-center disabled:opacity-60 ${voice.pttEnabled ? (voice.pttActive ? "bg-emerald-500 text-white" : "bg-red-500 text-white") : (voice.audioEnabled ? "bg-secondary" : "bg-red-500 text-white")}`}
                  title={voice.pttEnabled ? "プッシュトゥトーク中（Vキーで話す）" : (voice.audioEnabled ? "マイクをミュート" : "ミュート解除")}
                  aria-label={voice.pttEnabled ? "プッシュトゥトーク中（Vキーで話す）" : (voice.audioEnabled ? "マイクをミュート" : "ミュート解除")}
                >
                  {voice.pttEnabled ? (voice.pttActive ? <Mic size={17} /> : <MicOff size={17} />) : (voice.audioEnabled ? <Mic size={17} /> : <MicOff size={17} />)}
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
                  onClick={voice.shareGameScreen}
                  className={`w-10 h-10 rounded-full flex items-center justify-center ${voice.screenSharing ? "accent-bg text-white" : "bg-secondary"}`}
                  title={voice.screenSharing ? "ゲーム画面の共有を停止" : "ゲーム画面を共有"}
                  aria-label={voice.screenSharing ? "ゲーム画面の共有を停止" : "ゲーム画面を共有"}
                >
                  <Gamepad2 size={17} />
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
                {/* 2026-12-10 連続スイープ 1341 通話 #9: デバイス選択。 */}
                <CallDeviceSettings onSwitchAudio={voice.switchAudioInput} onSwitchVideo={voice.switchVideoInput} />
                {/* 2026-11-27 1341 #13 (D班): PTT の状態表示＋切替。GroupCallPanel
                    と同じ Keyboard ボタン。オン中はアクセント色で分かる。 */}
                <button
                  type="button"
                  onClick={() => voice.setPttEnabled(!voice.pttEnabled)}
                  className={`w-10 h-10 rounded-full flex items-center justify-center ${voice.pttEnabled ? "accent-bg text-white" : "bg-secondary"}`}
                  title={voice.pttEnabled ? "プッシュトゥトークをオフ（Vキーを押している間だけ話す）" : "プッシュトゥトークをオン（Vキーを押している間だけ話す）"}
                  aria-label="プッシュトゥトークの切り替え"
                >
                  <Keyboard size={17} />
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
                        <div
                          key={partner.id ?? d.id}
                          className="w-full flex items-center gap-2 px-3 py-2 rounded-xl hover:bg-secondary text-left"
                        >
                          <Avatar src={partner.avatarUrl} name={partnerName} size={32} />
                          <span className="flex-1 min-w-0 text-sm font-bold truncate">{partnerName}</span>
                          {callingUserId === partner.id ? (
                            <span className="text-xs text-muted shrink-0 inline-flex items-center gap-1">
                              <Loader2 size={13} className="animate-spin" /> 呼び出し中…
                            </span>
                          ) : (
                            <>
                              <button
                                type="button"
                                disabled={voice.dmCallActive}
                                onClick={() => void callFriend(partner, false)}
                                className="text-xs font-bold shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-secondary hover:bg-tertiary disabled:opacity-50"
                                title="音声のみで発信"
                              >
                                <Phone size={13} /> 音声
                              </button>
                              <button
                                type="button"
                                disabled={voice.dmCallActive}
                                onClick={() => void callFriend(partner, true)}
                                className="text-xs font-bold accent shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-secondary hover:bg-tertiary disabled:opacity-50"
                                title="ビデオ付きで発信"
                              >
                                <Video size={13} /> ビデオ
                              </button>
                            </>
                          )}
                        </div>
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
