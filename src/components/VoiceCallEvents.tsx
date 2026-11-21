"use client";
// D5 (2026-11-21): 通話の参加・退出の視覚フィードバック。
// VoiceCallContext の callEvents（直近3件・6秒で消える）を
// 「○○さんが参加しました／退出しました」の行で出す。
// Discord は参加・退出音で知らせるが、音の追加は別提案（17提案F）と
// 重なるため、ここでは表示だけにする。
import { LogIn, LogOut } from "lucide-react";
import { useVoiceCall } from "@/contexts/VoiceCallContext";

export default function VoiceCallEvents({ className = "" }: { className?: string }) {
  const { callEvents } = useVoiceCall();
  if (callEvents.length === 0) return null;
  return (
    <div className={`space-y-1 ${className}`} aria-live="polite">
      {callEvents.map((e) => (
        <div key={e.id} className="animate-fade-up flex items-center gap-1.5 text-xs text-muted">
          {e.kind === "join" ? (
            <LogIn size={13} className="text-emerald-400 shrink-0" />
          ) : (
            <LogOut size={13} className="text-muted shrink-0" />
          )}
          <span className="truncate">
            <span className="font-bold text-primary">{e.name}</span>
            {e.kind === "join" ? "さんが参加しました" : "さんが退出しました"}
          </span>
        </div>
      ))}
    </div>
  );
}
