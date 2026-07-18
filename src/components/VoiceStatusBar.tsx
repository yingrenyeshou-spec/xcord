"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Mic, MicOff, Video, VideoOff, PhoneOff, Volume2 } from "lucide-react";
import { useVoiceCall } from "@/contexts/VoiceCallContext";

// Discordのように、別のページに移動してもボイスチャット接続中であることが分かるフローティングバー
export default function VoiceStatusBar() {
  const { joined, channelId, channelName, serverId, audioEnabled, videoEnabled, toggleAudio, toggleVideo, leave } = useVoiceCall();
  const pathname = usePathname();

  if (!joined || !channelId || !serverId) return null;

  const channelHref = `/servers/${serverId}/channels/${channelId}`;
  if (pathname === channelHref) return null; // 該当チャンネル表示中はチャンネル画面側のコントロールと重複するため非表示

  return (
    <div className="fixed bottom-20 md:bottom-4 right-3 md:right-4 z-50 animate-fade-up">
      <div className="card flex items-center gap-2 shadow-xl px-3 py-2 max-w-[calc(100vw-1.5rem)]">
        <Volume2 size={18} className="text-emerald-400 shrink-0" />
        <div className="min-w-0 pr-1">
          <div className="text-[10px] text-muted leading-none">ボイス接続中</div>
          <div className="text-sm font-medium truncate max-w-[120px]">{channelName}</div>
        </div>
        <button onClick={toggleAudio} className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${audioEnabled ? "bg-tertiary" : "bg-red-500 text-white"}`} title={audioEnabled ? "ミュート" : "ミュート解除"}>
          {audioEnabled ? <Mic size={14} /> : <MicOff size={14} />}
        </button>
        <button onClick={toggleVideo} className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${videoEnabled ? "accent-bg text-white" : "bg-tertiary text-muted"}`} title={videoEnabled ? "カメラをオフ" : "カメラをオン"}>
          {videoEnabled ? <Video size={14} /> : <VideoOff size={14} />}
        </button>
        <Link href={channelHref} className="btn-ghost border border-app text-xs px-2 py-1.5 shrink-0 whitespace-nowrap">戻る</Link>
        <button onClick={leave} className="w-8 h-8 rounded-full bg-red-500 text-white flex items-center justify-center shrink-0" title="切断">
          <PhoneOff size={14} />
        </button>
      </div>
    </div>
  );
}
