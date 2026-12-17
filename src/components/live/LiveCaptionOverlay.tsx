"use client";

import { memo, useSyncExternalStore } from "react";
import { CAPTION_SIZES, captionDisplayMs, splitCaptionLines, type CaptionSizeId } from "@/lib/liveCaptions";
import {
  applyCaptionPacket, captionSpeakerColor, captionSpeakerLabel, nextCaptionExpiry,
  pruneCaptionSpeakers, visibleCaptionSpeakers, type CaptionSpeaker,
} from "@/lib/liveCaptionSpeakers";

// LiveRoomClient から切り出した字幕表示まわり（挙動は同一）。
// 字幕表示だけを外部ストアで更新し、interimが頻繁に来ても
// ページ全体（コメント・映像まわり）を再描画しない。
let captionSpeakers: readonly CaptionSpeaker[] = [];
const captionListeners = new Set<() => void>();
let captionPruneTimer: number | null = null;
function emitCaption() { captionListeners.forEach((fn) => fn()); }
function subscribeCaption(fn: () => void) {
  captionListeners.add(fn);
  return () => { captionListeners.delete(fn); };
}
function getCaptionSnapshot() { return captionSpeakers; }
function scheduleCaptionPrune() {
  if (captionPruneTimer) window.clearTimeout(captionPruneTimer);
  captionPruneTimer = null;
  const next = nextCaptionExpiry(captionSpeakers);
  if (next === null) return;
  captionPruneTimer = window.setTimeout(() => {
    captionPruneTimer = null;
    const pruned = pruneCaptionSpeakers(captionSpeakers, Date.now());
    if (pruned !== captionSpeakers) { captionSpeakers = pruned; emitCaption(); }
    scheduleCaptionPrune();
  }, Math.max(30, next - Date.now()));
}
export function showCaptionSnapshot(speakerId: string, name: string, finalText: string, interimText: string) {
  const next = applyCaptionPacket(captionSpeakers, { speakerId, name, final: finalText, interim: interimText }, Date.now(), captionDisplayMs);
  if (next !== captionSpeakers) { captionSpeakers = next; emitCaption(); }
  scheduleCaptionPrune();
}
export function clearCaptionInterim(speakerId: string) {
  showCaptionSnapshot(speakerId, "", "", "");
}
export function clearCaptionSnapshot() {
  if (captionPruneTimer) window.clearTimeout(captionPruneTimer);
  captionPruneTimer = null;
  if (!captionSpeakers.length) return;
  captionSpeakers = [];
  emitCaption();
}

export const CaptionOverlay = memo(function CaptionOverlay({ captionsOn, captionSize, order, names }: { captionsOn: boolean; captionSize: CaptionSizeId; order: string[]; names: Record<string, string> }) {
  const speakers = useSyncExternalStore(subscribeCaption, getCaptionSnapshot, getCaptionSnapshot);
  const visible = visibleCaptionSpeakers(speakers, order);
  if (!captionsOn || visible.length === 0) return null;
  const size = CAPTION_SIZES.find((s) => s.id === captionSize) || CAPTION_SIZES[1];
  const multi = order.length > 1; // 共同配信者がいるときだけ名前チップ＋色分け
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-4 z-20 flex flex-col items-center gap-1.5 px-3 sm:bottom-6">
      {visible.map((sp) => {
        const color = captionSpeakerColor(sp.id, order);
        const isInterimOnly = !sp.final;
        const label = captionSpeakerLabel(names[sp.id] || sp.name);
        const textColor = multi ? color.text : isInterimOnly ? "#fef9c3" : "#ffffff";
        return (
          <p key={sp.id} aria-live="polite" className={`flex max-w-[94%] items-start gap-2 rounded-xl bg-black/75 px-4 py-2 font-black leading-snug tracking-wide ${size.className}`}
            style={{ color: textColor, borderLeft: multi ? `6px solid ${color.chip}` : undefined, textShadow: "0 2px 0 #000, 2px 0 0 #000, -2px 0 0 #000, 0 -2px 0 #000, 2px 2px 0 #000, -2px -2px 0 #000, 0 4px 14px rgba(0,0,0,.9)" }}>
            {multi && label && <span className="mt-[0.2em] shrink-0 rounded-md px-1.5 py-0.5 text-[0.5em] font-black leading-none" style={{ background: color.chip, color: color.chipText, textShadow: "none" }}>{label}</span>}
            <span className="min-w-0 text-center">
              {splitCaptionLines(sp.final || sp.interim, size.maxChars).map((line, i) => <span key={i} className="block">{line}</span>)}
              {sp.final && sp.interim && (
                <span className="block text-[0.72em] font-bold opacity-90">{splitCaptionLines(sp.interim, size.maxChars + 6).join(" ")}</span>
              )}
            </span>
          </p>
        );
      })}
    </div>
  );
});

const CAPTION_STATUS_LABEL: Record<string, { text: string; cls: string }> = {
  starting: { text: "字幕: 起動中…", cls: "bg-amber-500/20 text-amber-500" },
  listening: { text: "字幕: 聞き取り中", cls: "bg-emerald-500/20 text-emerald-500" },
  restarting: { text: "字幕: 再開中…", cls: "bg-amber-500/20 text-amber-500" },
  blocked: { text: "字幕: マイクを許可して", cls: "bg-rose-500/20 text-rose-500" },
  network: { text: "字幕: 認識サーバー接続待ち（自動再試行中）", cls: "bg-amber-500/20 text-amber-500" },
  audio: { text: "字幕: マイク待ち（自動再試行中）", cls: "bg-amber-500/20 text-amber-500" },
  unsupported: { text: "字幕: このブラウザは非対応（Chromeで開いて）", cls: "bg-rose-500/20 text-rose-500" },
  error: { text: "字幕: 認識エラー（自動再試行中）", cls: "bg-amber-500/20 text-amber-500" },
  idle: { text: "字幕: 未開始", cls: "bg-amber-500/20 text-amber-500" },
};
export function CaptionStatusChip({ status }: { status: string }) {
  const info = CAPTION_STATUS_LABEL[status];
  if (!info) return null;
  return <span role="status" className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-black ${info.cls}`}><span className="h-2 w-2 rounded-full bg-current" aria-hidden />{info.text}</span>;
}
