"use client";
// 空チャンネルのウェルカム表示（Discord の「ここが #name の始まりだよ」相当）。
import { Hash, Volume2 } from "lucide-react";

export default function ChannelWelcome({ channel }: { channel: any }) {
  const isVoice = channel?.type === "voice";
  const name = channel?.name || "チャンネル";
  return (
    <div className="px-4 pt-6 pb-4">
      <div className="w-16 h-16 rounded-full bg-tertiary flex items-center justify-center">
        {isVoice ? <Volume2 size={36} className="text-muted" /> : <Hash size={36} className="text-muted" />}
      </div>
      <h3 className="mt-3 text-2xl font-bold">ようこそ、{isVoice ? "" : "#"}{name} へ！</h3>
      <p className="mt-1 text-sm text-muted">ここが {isVoice ? "" : "#"}{name} の始まりだよ。</p>
      {channel?.topic && <p className="mt-1 text-sm">{channel.topic}</p>}
      {channel?.createdAt && (
        <p className="mt-1 text-xs text-muted">
          作成日：{new Date(channel.createdAt).toLocaleDateString("ja-JP")}
        </p>
      )}
    </div>
  );
}
