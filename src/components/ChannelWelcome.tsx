"use client";
// 空チャンネルのウェルカム表示（Discord の「ここが #name の始まりだよ」相当）。
import { Hash, Volume2 } from "lucide-react";

export default function ChannelWelcome({ channel }: { channel: any }) {
  const isVoice = channel?.type === "voice";
  const name = channel?.name || "チャンネル";
  return (
    <div className="px-4 pt-6 pb-4">
      {/* C-C5: 丸の背景にアクセント色を薄く入れる（--accent-soft）。
          ChannelWelcome には channel しか渡されないため、サーバーアイコン色は
          ここからは使えない（次ラウンド送り参照）。文言は本家と同じため残す。 */}
      <div className="w-16 h-16 rounded-full flex items-center justify-center" style={{ background: "var(--accent-soft)" }}>
        {isVoice ? <Volume2 size={36} className="accent" /> : <Hash size={36} className="accent" />}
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
