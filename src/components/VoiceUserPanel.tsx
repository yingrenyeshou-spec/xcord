"use client";
import Link from "next/link";
import useSWR from "swr";
import { useSession } from "next-auth/react";
import { Mic, MicOff, Headphones, Settings } from "lucide-react";
import Avatar from "./Avatar";
import { useVoiceCall } from "@/contexts/VoiceCallContext";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

// Discordの画面下部に常駐する「自分の状態」パネル。アバター+名前+ミュート/スピーカーミュート/設定。
// ボイスチャンネルに接続していない間はマイク操作の対象がないため、ミュート系ボタンは無効化して
// 誤操作(何もしていないのに反応しない)にならないようにしている。
export default function VoiceUserPanel() {
  const { data: session } = useSession();
  const { data: me } = useSWR(session?.user ? "/api/me" : null, fetcher);
  const { joined, audioEnabled, deafened, channelName, toggleAudio, toggleDeafen } = useVoiceCall();
  const displayName = me?.displayName || session?.user?.name || "";
  const username = me?.username || session?.user?.name || "";

  return (
    <div className="shrink-0 bg-tertiary/70 border-t border-app px-2 py-1.5 flex items-center gap-2">
      <div className="relative shrink-0">
        <Avatar src={me?.avatarUrl || session?.user?.image} name={displayName} size={32} />
        <span className="absolute right-0 bottom-0 w-2.5 h-2.5 rounded-full border-2 border-tertiary bg-emerald-400" />
      </div>
      <div className="min-w-0 flex-1 leading-tight">
        <div className="text-sm font-medium truncate">{displayName}</div>
        <div className="text-[11px] text-muted truncate">
          {joined ? `接続中: ${channelName}` : `@${username}`}
        </div>
      </div>
      <div className="flex items-center gap-0.5 shrink-0">
        <button
          onClick={toggleAudio}
          disabled={!joined || deafened}
          title={!joined ? "ボイスチャンネルに接続していません" : audioEnabled ? "マイクをミュート" : "ミュート解除"}
          className={`w-8 h-8 rounded-full flex items-center justify-center transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${!deafened && audioEnabled ? "text-muted hover:bg-secondary hover:text-primary" : "text-red-400 hover:bg-secondary"}`}
        >
          {audioEnabled && !deafened ? <Mic size={16} /> : <MicOff size={16} />}
        </button>
        <button
          onClick={toggleDeafen}
          disabled={!joined}
          title={!joined ? "ボイスチャンネルに接続していません" : deafened ? "スピーカーミュートを解除" : "スピーカーをミュート"}
          className={`w-8 h-8 rounded-full flex items-center justify-center transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${deafened ? "text-red-400 hover:bg-secondary" : "text-muted hover:bg-secondary hover:text-primary"}`}
        >
          <Headphones size={16} />
        </button>
        <Link href="/settings" title="ユーザー設定" className="w-8 h-8 rounded-full flex items-center justify-center text-muted hover:bg-secondary hover:text-primary transition-colors">
          <Settings size={16} />
        </Link>
      </div>
    </div>
  );
}
