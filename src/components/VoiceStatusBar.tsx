"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Mic, MicOff, Video, VideoOff, PhoneOff, Volume2, Headphones } from "lucide-react";
import { useVoiceCall } from "@/contexts/VoiceCallContext";
import { formatCallDuration } from "@/lib/voiceFormat";
import CallDeviceSettings from "@/components/CallDeviceSettings";

// Discordのように、別のページに移動してもボイスチャット接続中であることが分かるフローティングバー
export default function VoiceStatusBar() {
  const { joined, channelId, channelName, serverId, audioEnabled, videoEnabled, deafened, callElapsedSec, toggleAudio, toggleVideo, toggleDeafen, leave, pttEnabled, pttActive, stageAudience, switchAudioInput, switchVideoInput } = useVoiceCall();
  const pathname = usePathname();

  if (!joined || !channelId) return null;
  // B-41: グループ通話（group:<id>）も表示する。サーバー通話は従来通り。
  const isGroup = channelId.startsWith("group:");
  if (!isGroup && !serverId) return null;

  const channelHref = isGroup ? `/groups/${channelId.slice(6)}` : `/servers/${serverId}/channels/${channelId}`;
  if (pathname === channelHref) return null; // 該当チャンネル表示中はチャンネル画面側のコントロールと重複するため非表示

  return (
    <div className="fixed bottom-20 md:bottom-4 right-3 md:right-4 z-50 animate-fade-up">
      <div className="card flex items-center gap-2 shadow-xl px-3 py-2 max-w-[calc(100vw-1.5rem)]">
        <Volume2 size={18} className="text-emerald-400 shrink-0" />
        <div className="min-w-0 pr-1">
          <div className="text-[11px] text-muted leading-none">ボイス接続中・{formatCallDuration(callElapsedSec)}</div>
          <div className="text-sm font-medium truncate max-w-[120px]">{channelName}</div>
        </div>
        <button onClick={toggleAudio} disabled={deafened || pttEnabled || stageAudience} className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 disabled:opacity-60 ${pttEnabled ? (pttActive ? "bg-emerald-500 text-white" : "bg-red-500 text-white") : (audioEnabled ? "bg-tertiary" : "bg-red-500 text-white")}`} title={stageAudience ? "ステージの聴衆はマイクを使えません" : pttEnabled ? "プッシュトゥトーク中（Vキーで話す）" : (audioEnabled ? "ミュート" : "ミュート解除")}>
          {pttEnabled ? (pttActive ? <Mic size={14} /> : <MicOff size={14} />) : (audioEnabled ? <Mic size={14} /> : <MicOff size={14} />)}
        </button>
        <button onClick={toggleDeafen} className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${deafened ? "bg-red-500 text-white" : "bg-tertiary"}`} title={deafened ? "スピーカーミュートを解除" : "スピーカーをミュート"}>
          <Headphones size={14} className={deafened ? "opacity-70" : ""} />
        </button>
        {/* 2026-11-23 0541 #1: ステージの聴衆にはカメラボタンを出さない
            (チャンネル画面と同じ)。画面共有ボタンはこのバーに無い。 */}
        {!stageAudience && (
          <button onClick={toggleVideo} className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${videoEnabled ? "accent-bg text-white" : "bg-tertiary text-muted"}`} title={videoEnabled ? "カメラをオフ" : "カメラをオン"}>
            {videoEnabled ? <Video size={14} /> : <VideoOff size={14} />}
          </button>
        )}
        {/* 2026-12-10 連続スイープ 0541 通話 #15: デバイス選択。 */}
        <CallDeviceSettings compact onSwitchAudio={switchAudioInput} onSwitchVideo={switchVideoInput} />
        <Link href={channelHref} className="btn-ghost border border-app text-xs px-2 py-1.5 shrink-0 whitespace-nowrap">戻る</Link>
        <button onClick={leave} className="w-8 h-8 rounded-full bg-red-500 text-white flex items-center justify-center shrink-0" title="切断">
          <PhoneOff size={14} />
        </button>
      </div>
    </div>
  );
}
