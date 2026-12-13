"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import useSWR from "swr";
import { useSession } from "next-auth/react";
import { Mic, MicOff, Headphones, Settings, PhoneOff } from "lucide-react";
import Avatar from "./Avatar";
import FloatingPanel from "./FloatingPanel";
import { useVoiceCall } from "@/contexts/VoiceCallContext";
import { publishPresenceStatus } from "@/lib/dndState";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

type Status = "online" | "idle" | "dnd";
const STATUS_OPTIONS: { value: Status; label: string }[] = [
  { value: "online", label: "オンライン" },
  { value: "idle", label: "退席中" },
  { value: "dnd", label: "取り込み中" },
];

// Discordの画面下部に常駐する「自分の状態」パネル。アバター+名前+ミュート/スピーカーミュート/設定。
// アバターをクリックすると、Discordの実際のUIと同じくオンライン状態(オンライン/退席中/
// 取り込み中/オフラインとして表示)とカスタムステータスメッセージを設定できるメニューを開く。
// ボイスチャンネルに接続していない間も、次回参加時に反映されるように
// ミュート/スピーカーミュートの状態を先に切り替えられる。
export default function VoiceUserPanel() {
  const { data: session } = useSession();
  const { data: me, mutate } = useSWR(session?.user ? "/api/me" : null, fetcher);
  const { joined, audioEnabled, deafened, dmCallActive, channelName, toggleAudio, toggleDeafen, leave, pttEnabled, pttActive, stageAudience } = useVoiceCall();
  // 2026-12-13 1341 #29g: PTT中はボタンでマイクを制御できず、ステージ
  // 聴衆はマイクを使えない。どちらも無効表示にして押せないようにする
  // (従来は有効表示のまま押しても何も起きなかった)。
  const micButtonDisabled = deafened || dmCallActive || pttEnabled || stageAudience;
  const micOn = !deafened && !stageAudience && (pttEnabled ? pttActive : audioEnabled);
  const displayName = me?.displayName || session?.user?.name || "";
  const username = me?.username || session?.user?.name || "";

  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const [statusDraft, setStatusDraft] = useState("");

  useEffect(() => {
    setStatusDraft(me?.customStatus || "");
  }, [me?.customStatus]);

  const currentStatus: Status = ["online", "idle", "dnd"].includes(me?.status) ? me.status : "online";
  const isInvisible = !!me?.hideOnlineStatus;
  const dotClass = isInvisible ? "invisible" : currentStatus;

  const patchMe = async (patch: any) => {
    const res = await fetch("/api/me", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (res.ok) mutate();
    return res.ok;
  };

  const applyStatus = async (status: Status) => {
    const ok = await patchMe({ status, hideOnlineStatus: false });
    if (ok) {
      window.dispatchEvent(new CustomEvent("presence:status-changed", { detail: { status } }));
      // 2026-11-29 連続スイープ 1541 #40: 他タブの RealtimeConnector へ
      // storage イベントでステータス変更を伝える (同一タブの CustomEvent
      // だけでは他タブに届かない)。キーは dndState.ts で共有する。
      publishPresenceStatus(status);
      if (isInvisible) window.dispatchEvent(new CustomEvent("presence:visibility-changed", { detail: { hidden: false } }));
    }
  };

  const applyInvisible = async () => {
    const ok = await patchMe({ hideOnlineStatus: true });
    if (ok) window.dispatchEvent(new CustomEvent("presence:visibility-changed", { detail: { hidden: true } }));
  };

  const saveCustomStatus = async () => {
    await patchMe({ customStatus: statusDraft });
  };

  return (
    <>
      {/* ボイス接続パネル（Discord と同じくユーザーパネルの上に表示）。 */}
      {joined && (
        <div className="shrink-0 bg-secondary border-t border-app px-2 py-1.5">
          <div className="flex items-center gap-2">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-emerald-400 shrink-0">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" /> ボイス接続中
            </span>
            <span className="min-w-0 flex-1 truncate text-xs text-muted" title={channelName}>{channelName}</span>
            <button onClick={leave} title="ボイスチャンネルから切断" aria-label="ボイスチャンネルから切断" className="w-7 h-7 rounded-full flex items-center justify-center text-muted hover:bg-tertiary hover:text-red-400 shrink-0">
              <PhoneOff size={14} />
            </button>
          </div>
        </div>
      )}
    <div className="shrink-0 bg-tertiary/70 border-t border-app px-2 py-1.5 flex items-center gap-2">
      <button ref={anchorRef} onClick={() => setOpen((v) => !v)} className="flex items-center gap-2 min-w-0 flex-1 rounded hover:bg-secondary/60 transition-colors py-0.5 pr-1 text-left">
        <div className="relative shrink-0">
          <Avatar src={me?.avatarUrl || session?.user?.image} name={displayName} size={32} />
          <span className={`absolute right-0 bottom-0 w-2.5 h-2.5 rounded-full border-2 border-tertiary presence-dot ${dotClass}`} />
        </div>
        <div className="min-w-0 flex-1 leading-tight">
          <div className="text-sm font-medium truncate">{displayName}</div>
          <div className="text-[11px] text-muted truncate">
            {joined ? `接続中: ${channelName}` : me?.customStatus ? me.customStatus : `@${username}`}
          </div>
        </div>
      </button>
      <div className="flex items-center gap-0.5 shrink-0">
        <button
          onClick={toggleAudio}
          disabled={micButtonDisabled}
          title={dmCallActive ? "DM通話中は通話画面のマイクボタンを使ってください" : stageAudience ? "ステージの聴衆はマイクを使えません" : pttEnabled ? "プッシュトゥトーク中（Vキーで話す）" : (audioEnabled ? "マイクをミュート" : "ミュート解除")}
          className={`w-8 h-8 rounded-full flex items-center justify-center transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${micOn ? "text-muted hover:bg-secondary hover:text-primary" : "text-red-400 hover:bg-secondary"}`}
        >
          {micOn ? <Mic size={16} /> : <MicOff size={16} />}
        </button>
        <button
          onClick={toggleDeafen}
          disabled={dmCallActive}
          title={dmCallActive ? "DM通話中は通話画面のボタンを使ってください" : (deafened ? "スピーカーミュートを解除" : "スピーカーをミュート")}
          className={`w-8 h-8 rounded-full flex items-center justify-center transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${deafened ? "text-red-400 hover:bg-secondary" : "text-muted hover:bg-secondary hover:text-primary"}`}
        >
          <Headphones size={16} />
        </button>
        <Link href="/settings" title="ユーザー設定" className="w-8 h-8 rounded-full flex items-center justify-center text-muted hover:bg-secondary hover:text-primary transition-colors">
          <Settings size={16} />
        </Link>
      </div>

      <FloatingPanel open={open} onClose={() => setOpen(false)} anchorRef={anchorRef} align="start" width={260} className="bg-secondary border border-app rounded-lg shadow-xl p-2">
        <div className="px-1.5 pt-1 pb-2">
          <div className="text-[11px] font-semibold text-muted mb-1">ステータスメッセージ</div>
          <input
            value={statusDraft}
            onChange={(e) => setStatusDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { saveCustomStatus(); (e.target as HTMLInputElement).blur(); } }}
            onBlur={saveCustomStatus}
            maxLength={100}
            placeholder="今何してる?"
            className="w-full bg-tertiary rounded px-2 py-1.5 text-sm outline-none"
          />
        </div>
        <div className="border-t border-app my-1" />
        {STATUS_OPTIONS.map((opt) => (
          <button
            key={opt.value}
            onClick={() => { applyStatus(opt.value); setOpen(false); }}
            className={`status-menu-item ${!isInvisible && currentStatus === opt.value ? "is-active" : ""}`}
          >
            <span className={`status-menu-dot ${opt.value}`} />
            {opt.label}
          </button>
        ))}
        <button
          onClick={() => { applyInvisible(); setOpen(false); }}
          className={`status-menu-item ${isInvisible ? "is-active" : ""}`}
        >
          <span className="status-menu-dot invisible" />
          オフラインとして表示
        </button>
      </FloatingPanel>
    </div>
    </>
  );
}
