"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { Track, type Room } from "livekit-client";

type Stats = { source: "browser" | "obs"; kbps: number; fps: number; dropped: number | null; lost: number; limit: string };

/** 配信者向けの状態表示。ブラウザ配信は送信値、OBS配信はこの画面が受信している値。 */
export default function LiveStatsPanel({ roomRef, hostId }: { roomRef: RefObject<Room | null>; hostId: string }) {
  const [stats, setStats] = useState<Stats | null>(null);
  const prev = useRef<{ bytes: number; at: number; key: string } | null>(null);

  useEffect(() => {
    let alive = true;
    const read = async () => {
      const room = roomRef.current;
      const local = room ? [...room.localParticipant.videoTrackPublications.values()].filter((p) => !p.isMuted) : [];
      const obs = room ? [...(room.remoteParticipants.get(`${hostId}:obs`)?.videoTrackPublications.values() ?? [])].filter((p) => !p.isMuted) : [];
      const pub = local.find((p) => p.source === Track.Source.ScreenShare && p.track) ?? local.find((p) => p.track) ?? obs.find((p) => p.track);
      const report = await (pub?.track as any)?.getRTCStatsReport?.().catch(() => undefined);
      if (!alive) return;
      if (!report) { prev.current = null; setStats(null); return; }
      const source = local.some((p) => p.track) ? "browser" : "obs";
      let bytes = 0, fps = 0, lost = 0, dropped = 0, limit = "none";
      report.forEach((r: any) => {
        if (r.type === "outbound-rtp" && source === "browser") {
          bytes += r.bytesSent ?? 0; fps = Math.max(fps, r.framesPerSecond ?? 0);
          if (r.qualityLimitationReason && r.qualityLimitationReason !== "none") limit = r.qualityLimitationReason;
        } else if (r.type === "inbound-rtp" && source === "obs") {
          bytes += r.bytesReceived ?? 0; fps = r.framesPerSecond ?? 0; dropped = r.framesDropped ?? 0; lost += r.packetsLost ?? 0;
        } else if (r.type === "remote-inbound-rtp" && source === "browser") lost += r.packetsLost ?? 0;
      });
      const now = performance.now();
      const key = `${source}:${pub!.trackSid}`;
      const last = prev.current;
      prev.current = { bytes, at: now, key };
      if (!last || last.key !== key) return;
      const kbps = Math.max(0, Math.round(((bytes - last.bytes) * 8) / (now - last.at)));
      setStats({ source, kbps, fps: Math.round(fps), dropped: source === "obs" ? dropped : null, lost, limit });
    };
    const timer = window.setInterval(() => { if (!document.hidden) void read(); }, 5000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [roomRef, hostId]);

  return (
    <div className="mt-4 rounded-2xl border border-app bg-secondary p-4 text-sm">
      <h2 className="font-black text-primary">配信の状態</h2>
      {!stats ? <p className="mt-1 text-muted">映像を送ると表示されます。</p> : (
        <>
          <dl className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {[["ビットレート", `${stats.kbps.toLocaleString()} kbps`], ["フレームレート", `${stats.fps} fps`],
              ["フレーム落ち", stats.dropped === null ? "計測対象外" : `${stats.dropped}`], ["パケット損失", `${stats.lost}`]].map(([k, v]) => (
              <div key={k}><dt className="text-xs text-muted">{k}</dt><dd className="font-bold text-primary">{v}</dd></div>
            ))}
          </dl>
          {stats.limit !== "none" && <p role="status" className="mt-2 font-bold text-amber-500">{stats.limit === "cpu" ? "CPU負荷" : stats.limit === "bandwidth" ? "回線の帯域" : "端末の制限"}で画質が下がっています。</p>}
          {stats.source === "obs" && <p className="mt-2 text-xs text-muted">サーバーで変換した後、この画面が受信している値です。OBSからの送信状況はOBSの画面で確認してください。</p>}
        </>
      )}
    </div>
  );
}
