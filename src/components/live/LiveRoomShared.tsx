"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { Track, type RemoteTrackPublication, type RemoteVideoTrack } from "livekit-client";
import { formatLiveElapsed } from "@/lib/liveSettings";
import { formatEffectiveQuality, type LiveQualityId } from "@/lib/liveQuality";
import { bitrateKbps, packetLossPercent } from "@/lib/liveReconnect";

// LiveRoomClient から切り出した共通部品（挙動は同一）。
// 色は明示指定（shadcn系ユーティリティは無く、bg-primaryは背景色を指すため同化する）
export const liveBtnClass = "inline-flex items-center gap-2 rounded-xl border-2 border-[color-mix(in_srgb,var(--text-primary)_28%,transparent)] bg-[var(--bg-secondary)] px-3.5 py-2 text-sm font-bold text-[var(--text-primary)] transition hover:border-rose-500";
export const livePrimaryBtnClass = "inline-flex items-center gap-2 rounded-xl bg-rose-600 px-5 py-2.5 font-extrabold text-white shadow-lg shadow-rose-600/30 transition hover:bg-rose-500 disabled:opacity-50";

export type LiveRemoteVideoPub = { pub: RemoteTrackPublication; identity: string };
export type LiveRemoteVideoPubsRef = RefObject<Map<string, LiveRemoteVideoPub>>;

function liveVideoLayerZ(pub: RemoteTrackPublication, identity: string): number {
  if (identity.endsWith(":obs")) return 10;
  if (pub.source === Track.Source.ScreenShare) return 30;
  if (pub.source === Track.Source.Camera) return 20;
  return 15;
}

// 実際に最前面で受信している映像だけを統計対象にする。非表示映像は
// LiveRoomClient 側で setEnabled(false) されているため、ここでも除外する。
export function pickTopLiveVideoPub(
  entries: readonly LiveRemoteVideoPub[],
): LiveRemoteVideoPub | null {
  const visible = entries.filter(({ pub }) => !pub.isMuted && pub.isEnabled);
  if (visible.length === 0) return null;
  return visible.reduce((top, entry) =>
    liveVideoLayerZ(entry.pub, entry.identity) > liveVideoLayerZ(top.pub, top.identity)
      ? entry
      : top,
  );
}

// 経過時間だけを毎秒更新する。以前はページ全体が毎秒再描画され、
// コメント一覧まで描き直されてカクつきの一因になっていた。
export function LiveElapsed({ startedAt }: { startedAt: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => {
      if (!document.hidden) setNow(Date.now());
    };
    const timer = window.setInterval(tick, 1000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);
  return <span className="tabular-nums">{formatLiveElapsed(startedAt, now)}</span>;
}

// 実効画質（受信解像度とfps）の5秒更新をこの小さな表示だけに閉じ込める。
// 親へは解像度部分が変わったときだけ通知し、fpsの揺れで親を再描画しない。
export function LiveEffectiveQuality({
  pubsRef,
  connected,
  quality,
  hasRemoteVideo,
  onResolutionLabel,
}: {
  pubsRef: LiveRemoteVideoPubsRef;
  connected: boolean;
  quality: LiveQualityId;
  hasRemoteVideo: boolean;
  onResolutionLabel?: (label: string) => void;
}) {
  const [label, setLabel] = useState("");
  const prevRef = useRef<{ sid: string; framesDecoded: number; at: number } | null>(null);
  const inFlightRef = useRef(false);
  const resolutionRef = useRef("");

  useEffect(() => {
    if (!connected || quality === "audio" || !hasRemoteVideo) {
      setLabel("");
      prevRef.current = null;
      if (resolutionRef.current) {
        resolutionRef.current = "";
        onResolutionLabel?.("");
      }
      return;
    }
    let alive = true;
    const update = async () => {
      if (document.hidden || inFlightRef.current) return;
      const entry = pickTopLiveVideoPub([...(pubsRef.current?.values() ?? [])]);
      const pub = entry?.pub;
      const track = pub?.videoTrack as RemoteVideoTrack | undefined;
      if (!pub || !track) return;
      inFlightRef.current = true;
      try {
        const stats = await track.getReceiverStats();
        if (!alive || !stats) return;
        const nowMs = Date.now();
        const prev = prevRef.current;
        let fps: number | null = null;
        if (prev && prev.sid === pub.trackSid && nowMs > prev.at) {
          fps = ((stats.framesDecoded - prev.framesDecoded) * 1000) / (nowMs - prev.at);
        }
        prevRef.current = { sid: pub.trackSid, framesDecoded: stats.framesDecoded, at: nowMs };
        const next = formatEffectiveQuality(stats.frameWidth, stats.frameHeight, fps);
        if (next) setLabel((cur) => (cur === next ? cur : next));
        const resolution = formatEffectiveQuality(stats.frameWidth, stats.frameHeight, null);
        if (resolution && resolution !== resolutionRef.current) {
          resolutionRef.current = resolution;
          onResolutionLabel?.(resolution);
        }
      } catch {
        // 統計が取れない環境では表示しない。
      } finally {
        inFlightRef.current = false;
      }
    };
    void update();
    const timer = window.setInterval(() => void update(), 5000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [connected, quality, hasRemoteVideo, pubsRef, onResolutionLabel]);

  if (!label || quality === "audio") return null;
  return <span className="font-bold text-white/70">{label}</span>;
}

// 統計オーバーレイの1秒更新も子コンポーネント内に閉じ込める。
// 開いている間だけ動き、非表示タブと取得中は追加取得しない。
export function LiveStatsOverlay({
  pubsRef,
  connected,
  open,
  hasRemoteVideo,
}: {
  pubsRef: LiveRemoteVideoPubsRef;
  connected: boolean;
  open: boolean;
  hasRemoteVideo: boolean;
}) {
  const [lines, setLines] = useState<string[]>([]);
  const prevRef = useRef<{ sid: string; bytes: number; recv: number; lost: number; at: number } | null>(null);
  const inFlightRef = useRef(false);

  useEffect(() => {
    if (!open || !connected || !hasRemoteVideo) {
      prevRef.current = null;
      setLines([]);
      return;
    }
    let alive = true;
    const tick = async () => {
      if (document.hidden || inFlightRef.current) return;
      const entry = pickTopLiveVideoPub([...(pubsRef.current?.values() ?? [])]);
      const pub = entry?.pub;
      const track = pub?.videoTrack as RemoteVideoTrack | undefined;
      if (!pub || !track) {
        if (alive) setLines(["映像を受信していません"]);
        return;
      }
      inFlightRef.current = true;
      try {
        const st: any = await track.getReceiverStats();
        if (!alive || !st) return;
        const now = Date.now();
        const prev = prevRef.current;
        const same = prev && prev.sid === pub.trackSid;
        const kbps = same ? bitrateKbps(prev.bytes, st.bytesReceived ?? 0, now - prev.at) : null;
        const loss = same
          ? packetLossPercent(
              { received: prev.recv, lost: prev.lost },
              { received: st.packetsReceived ?? 0, lost: st.packetsLost ?? 0 },
            )
          : null;
        prevRef.current = {
          sid: pub.trackSid,
          bytes: st.bytesReceived ?? 0,
          recv: st.packetsReceived ?? 0,
          lost: st.packetsLost ?? 0,
          at: now,
        };
        setLines([
          `解像度 ${st.frameWidth ?? "?"}×${st.frameHeight ?? "?"}${st.framesPerSecond ? `・${Math.round(st.framesPerSecond)}fps` : ""}`,
          `ビットレート ${kbps === null ? "計測中" : `${kbps} kbps`}`,
          `パケット損失 ${loss === null ? "計測中" : `${loss}%`}${typeof st.jitter === "number" ? `・ジッター ${Math.round(st.jitter * 1000)}ms` : ""}`,
          `コーデック ${st.mimeType ?? st.codecId ?? "不明"}`,
        ]);
      } catch {
        if (alive) setLines(["統計を取得できませんでした"]);
      } finally {
        inFlightRef.current = false;
      }
    };
    void tick();
    const timer = window.setInterval(() => void tick(), 1000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [open, connected, hasRemoteVideo, pubsRef]);

  if (!open || !connected || lines.length === 0) return null;
  return (
    <div className="pointer-events-none absolute bottom-16 left-3 z-40 rounded-lg bg-black/80 px-3 py-2 text-left font-mono text-[11px] leading-relaxed text-white ring-1 ring-white/20" aria-live="off">
      {lines.map((line) => <div key={line}>{line}</div>)}
    </div>
  );
}
