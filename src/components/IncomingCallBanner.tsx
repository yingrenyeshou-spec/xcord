"use client";
import { Phone, PhoneOff, Volume2, VolumeX } from "lucide-react";
import type { IncomingCallInfo } from "@/lib/bannerBus";

// スマホの着信通知のような画面上部バナー（通話の着信専用）。
// 全画面ゲーム中でも見えるよう、TopBannerCenter が z-[300] で描画する。
// 応答・拒否はバス経由で GlobalCallManager へ送る（フルスクリーン内の
// ホストからでも同じフローで通話に参加できる）。
export default function IncomingCallBanner({
  call,
  ringingSec,
  muted,
  onMuteToggle,
  onAccept,
  onDecline,
}: {
  call: IncomingCallInfo;
  ringingSec: number;
  muted: boolean;
  onMuteToggle: () => void;
  onAccept: () => void;
  onDecline: () => void;
}) {
  return (
    <div
      className="banner-slide-down pointer-events-auto w-[min(480px,calc(100vw-1rem))] rounded-2xl bg-neutral-900/95 text-white shadow-2xl ring-1 ring-white/10 backdrop-blur px-3 py-2.5 flex items-center gap-3"
      role="alert"
      aria-label={`${call.fromName}さんからの着信`}
    >
      <div className="w-11 h-11 shrink-0 rounded-full bg-indigo-500 flex items-center justify-center text-lg font-bold animate-pulse">
        {call.fromName?.[0]?.toUpperCase() || "?"}
      </div>
      <div className="flex-1 min-w-0">
        <div className="font-bold text-[15px] leading-tight truncate">{call.fromName}</div>
        <div className="text-xs text-white/70 leading-tight">
          {call.video ? "ビデオ通話" : "音声通話"}の着信… {ringingSec > 0 ? `${ringingSec}秒` : ""}
        </div>
      </div>
      <button
        type="button"
        onClick={onMuteToggle}
        className="shrink-0 w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center"
        title={muted ? "着信音をオンにする" : "着信音をミュート"}
        aria-label={muted ? "着信音をオンにする" : "着信音をミュート"}
      >
        {muted ? <VolumeX size={17} /> : <Volume2 size={17} />}
      </button>
      <button
        type="button"
        onClick={onDecline}
        className="shrink-0 w-11 h-11 rounded-full bg-red-500 hover:bg-red-600 flex items-center justify-center"
        title="拒否"
        aria-label="拒否"
      >
        <PhoneOff size={19} />
      </button>
      <button
        type="button"
        onClick={onAccept}
        className="shrink-0 w-11 h-11 rounded-full bg-green-500 hover:bg-green-600 flex items-center justify-center"
        title="応答"
        aria-label="応答"
      >
        <Phone size={19} />
      </button>
    </div>
  );
}
