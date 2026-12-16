"use client";
import { useEffect, useRef, useState } from "react";
import { Headphones, Mic, MicOff, Phone, PhoneOff, Video, VideoOff } from "lucide-react";
import { useVoiceCall } from "@/contexts/VoiceCallContext";
import { getDmCallInfo } from "@/components/GlobalCallManager";
import { formatCallDuration } from "@/lib/voiceFormat";

// フルスクリーン中の通話ミニバー。TopBannerCenter placement="fullscreen"
// と同じ方式で、フルスクリーン要素内（FighterGame / FighterOnline /
// ClickerGame の wrap 要素直下）に置くホスト。フルスクリーン中で、かつ
// ホストがフルスクリーン要素の中にある時だけ描画する。
// - サーバーボイス参加中: VoiceCallContext から状態を読み、ミュート／
//   デフン／カメラ／切断をこの場で操作できる（VoiceStatusBar の
//   フルスクリーン版。レイアウト層の VoiceStatusBar はフルスクリーン
//   要素の外にあるため表示されない）。
// - DM 1:1 通話中: GlobalCallManager が送る app:dm-call-state で相手名・
//   ミュート状態・通話時間を受け取り、ミュート切替・終了は CallModal / GlobalCallManager へ
//   イベント経由で依頼する（WebRTC の実体はあちらにあるため）。
//   「通話画面」ボタンはフルスクリーンを抜けてフローティングの CallModal
//   を見えるようにする。通話の接続自体はレイアウト層で維持されるため、
//   このバーは表示層だけのもので、通話を切る・繋ぐことはしない
//   （終了ボタンだけが app:call-end-request で終了を依頼する）。
export default function FullscreenCallBar() {
  const voice = useVoiceCall();
  const hostRef = useRef<HTMLDivElement>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [dmCall, setDmCall] = useState<{ active: boolean; partnerName?: string; callId?: string; audioEnabled?: boolean; elapsed?: number; deafened?: boolean }>(() => getDmCallInfo());

  useEffect(() => {
    const updateFs = () => setIsFullscreen(!!document.fullscreenElement);
    updateFs();
    document.addEventListener("fullscreenchange", updateFs);
    const onDmState = (e: Event) => {
      const d = (e as CustomEvent<{ active?: boolean; partnerName?: string; callId?: string; audioEnabled?: boolean; elapsed?: number; deafened?: boolean }>).detail;
      // 2026-12-09 日次 #17: audioEnabled／elapsed が無いイベント
      // （通話の開始・終了時）では直前の値を残す。丸ごと置き換えると
      // ミュート表示が初期値に戻ってしまう。
      // 2026-12-13 連続スイープ 0541 #30: ただし通話終了（active=false）と
      // 別通話への切替では前回値を残さない。従来は次回通話の開始直後に
      // 前回のミュート／デフン／通話時間が一瞬（値が届くまで）表示された。
      setDmCall((prev) => {
        const keepPrev = !!d?.active && (!d?.callId || !prev.callId || d.callId === prev.callId);
        return {
          active: !!d?.active,
          partnerName: d?.partnerName,
          callId: d?.callId,
          audioEnabled: d?.audioEnabled ?? (keepPrev ? prev.audioEnabled : undefined) ?? true,
          elapsed: d?.elapsed ?? (keepPrev ? prev.elapsed : undefined) ?? 0,
          deafened: d?.deafened ?? (keepPrev ? prev.deafened : undefined) ?? false,
        };
      });
    };
    window.addEventListener("app:dm-call-state", onDmState);
    return () => {
      document.removeEventListener("fullscreenchange", updateFs);
      window.removeEventListener("app:dm-call-state", onDmState);
    };
  }, []);

  const shouldRender =
    isFullscreen && !!hostRef.current && !!document.fullscreenElement?.contains(hostRef.current);
  const showVoice = voice.joined && !!voice.channelId;
  const showDm = dmCall.active;

  return (
    <div ref={hostRef} className="contents" data-fullscreen-call-host="">
      {shouldRender && (showVoice || showDm) && (
        <div
          className="fixed bottom-3 right-3 z-[310] flex flex-col items-end gap-2 pointer-events-auto"
          role="region"
          aria-label="フルスクリーン中の通話"
        >
          {showVoice && (
            <div className="flex items-center gap-2 rounded-2xl bg-neutral-900/95 text-white shadow-2xl ring-1 ring-white/10 px-3 py-2 max-w-[calc(100vw-1.5rem)]">
              <div className="min-w-0 pr-1">
                <div className="text-[10px] text-white/60 leading-none">ボイス接続中・{formatCallDuration(voice.callElapsedSec)}</div>
                <div className="text-sm font-medium truncate max-w-[120px]">{voice.channelName}</div>
              </div>
              {/* 2026-12-13 連続スイープ 2141 #47: PTT中は audioEnabled が
                  常時 true のため、pttActive で表示する (VoiceStatusBar と同型)。 */}
              <button
                type="button"
                onClick={voice.toggleAudio}
                disabled={voice.deafened || voice.pttEnabled || voice.stageAudience}
                className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 disabled:opacity-60 ${voice.pttEnabled ? (voice.pttActive ? "bg-emerald-500 text-white" : "bg-red-500 text-white") : (voice.audioEnabled ? "bg-white/10" : "bg-red-500 text-white")}`}
                title={voice.stageAudience ? "ステージの聴衆はマイクを使えません" : voice.pttEnabled ? "プッシュトゥトーク中（Vキーで話す）" : voice.audioEnabled ? "ミュート" : "ミュート解除"}
              >
                {(voice.pttEnabled ? voice.pttActive : voice.audioEnabled) ? <Mic size={14} /> : <MicOff size={14} />}
              </button>
              <button
                type="button"
                onClick={voice.toggleDeafen}
                className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${voice.deafened ? "bg-red-500 text-white" : "bg-white/10"}`}
                title={voice.deafened ? "スピーカーミュートを解除" : "スピーカーをミュート"}
              >
                <Headphones size={14} className={voice.deafened ? "opacity-70" : ""} />
              </button>
              {!voice.stageAudience && (
                <button
                  type="button"
                  onClick={voice.toggleVideo}
                  className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${voice.videoEnabled ? "bg-emerald-500 text-white" : "bg-white/10 text-white/60"}`}
                  title={voice.videoEnabled ? "カメラをオフ" : "カメラをオン"}
                >
                  {voice.videoEnabled ? <Video size={14} /> : <VideoOff size={14} />}
                </button>
              )}
              <button
                type="button"
                onClick={voice.leave}
                className="w-8 h-8 rounded-full bg-red-500 text-white flex items-center justify-center shrink-0"
                title="切断"
              >
                <PhoneOff size={14} />
              </button>
            </div>
          )}
          {showDm && (
            <div className="flex items-center gap-2 rounded-2xl bg-neutral-900/95 text-white shadow-2xl ring-1 ring-white/10 px-3 py-2 max-w-[calc(100vw-1.5rem)]">
              <div className="min-w-0 pr-1">
                {/* 2026-12-09 日次 #17: ボイス欄と同型に通話時間を表示する。 */}
                <div className="text-[10px] text-white/60 leading-none">DM通話中{(dmCall.elapsed ?? 0) > 0 ? `・${formatCallDuration(dmCall.elapsed ?? 0)}` : ""}</div>
                <div className="text-sm font-medium truncate max-w-[120px]">{dmCall.partnerName || "通話相手"}</div>
              </div>
              {/* 2026-12-09 日次 #17: ミュート時は MicOff＋赤背景にする（ボイス欄と同型）。 */}
              {/* 2026-12-11 連続スイープ 2141 通話 #11: デフン中はミュートボタンが
                  handleToggleAudio で弾かれるため、ボイス欄と同型に無効化する。 */}
              <button
                type="button"
                onClick={() => window.dispatchEvent(new CustomEvent("app:call-toggle-mute-request"))}
                disabled={dmCall.deafened === true}
                className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 disabled:opacity-60 ${dmCall.audioEnabled === false ? "bg-red-500 text-white" : "bg-white/10"}`}
                title={dmCall.deafened ? "デフン中です。ヘッドホンボタンで解除してください" : dmCall.audioEnabled === false ? "ミュート解除" : "マイクのミュート切替"}
              >
                {dmCall.audioEnabled === false ? <MicOff size={14} /> : <Mic size={14} />}
              </button>
              {/* 2026-12-11 連続スイープ 2141 通話 #11: デフン切替ボタン（ボイス欄と同型）。
                  デフン中はここで解除する（ミュートボタンは無効化されているため）。 */}
              <button
                type="button"
                onClick={() => window.dispatchEvent(new CustomEvent("app:call-toggle-deafen-request"))}
                className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${dmCall.deafened ? "bg-red-500 text-white" : "bg-white/10"}`}
                title={dmCall.deafened ? "スピーカーミュートを解除" : "スピーカーをミュート"}
              >
                <Headphones size={14} className={dmCall.deafened ? "opacity-70" : ""} />
              </button>
              <button
                type="button"
                onClick={() => {
                  try {
                    if (document.fullscreenElement) void document.exitFullscreen();
                  } catch {}
                }}
                className="h-8 px-2.5 rounded-full bg-white/10 text-xs font-bold flex items-center gap-1 shrink-0"
                title="フルスクリーンを抜けて通話画面を表示"
              >
                <Phone size={13} /> 通話画面
              </button>
              <button
                type="button"
                onClick={() => window.dispatchEvent(new CustomEvent("app:call-end-request"))}
                className="w-8 h-8 rounded-full bg-red-500 text-white flex items-center justify-center shrink-0"
                title="通話終了 (相手にも伝わります)"
              >
                <PhoneOff size={14} />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
