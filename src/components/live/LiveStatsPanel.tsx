"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { Track, type Room } from "livekit-client";

/**
 * 低帯域ガイドから親（LiveRoomClient）へ依頼する画質の引き下げ。
 * 既存の画質切替は受信側（LiveQualityId: auto/1080/720/480/360/audio）なので、
 * "reduce-resolution" は一段低い受信画質への切替に接続できる。
 * 送信側（ブラウザ配信の解像度/FPS上限）を下げる場合は親側で再publish等が必要。
 */
export type LiveLowBandwidthAction = "reduce-resolution" | "reduce-fps";

type Stats = {
  source: "browser" | "obs";
  kbps: number;
  fps: number;
  /** 直近の計測区間（約5秒）のフレーム落ち。OBS受信時のみ。 */
  droppedDelta: number | null;
  /** 累計パケット損失（参考値）。 */
  lostTotal: number;
  /** 直近の計測区間（約5秒）の差分パケットロス率 %。計測できなければ null。 */
  lossRatePercent: number | null;
  lostDelta: number;
  /** 直近サンプル群の中央値に対するビットレート低下率 %。サンプル不足なら null。 */
  bitrateDropPercent: number | null;
  baselineKbps: number | null;
  limit: string;
};

type Sample = { bytes: number; packets: number; lost: number; dropped: number; at: number; key: string };

const SAMPLE_MS = 5000;
/** 急落判定に使う直近サンプル数（5秒×6＝30秒分の中央値を基準にする）。 */
const BASELINE_SAMPLES = 6;
const LOSS_WARN_PERCENT = 2;
const LOSS_SEVERE_PERCENT = 5;
const DROP_WARN_PERCENT = 40;
const DROP_SEVERE_PERCENT = 60;
/** 基準がこれ未満だと低下率がノイズになるため急落判定しない。 */
const DROP_MIN_BASELINE_KBPS = 800;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** 配信者向けの状態表示。ブラウザ配信は送信値、OBS配信はこの画面が受信している値。 */
export default function LiveStatsPanel({
  roomRef, hostId, onLowBandwidthAction, lowBandwidthActionDisabled = false, currentQualityLabel,
}: {
  roomRef: RefObject<Room | null>;
  hostId: string;
  /** 低帯域ガイドの「解像度を下げる / FPSを下げる」ボタン。未指定ならガイド文だけ出す。 */
  onLowBandwidthAction?: (action: LiveLowBandwidthAction) => void;
  /** 既に最低画質などでこれ以上下げられないとき true。 */
  lowBandwidthActionDisabled?: boolean;
  /** 現在の画質ラベル（例: "720p"）。ガイド内に表示する。 */
  currentQualityLabel?: string;
}) {
  const [stats, setStats] = useState<Stats | null>(null);
  const prev = useRef<Sample | null>(null);
  const inFlight = useRef(false);
  const kbpsHistory = useRef<number[]>([]);

  useEffect(() => {
    let alive = true;
    const read = async () => {
      if (inFlight.current) return;
      inFlight.current = true;
      try {
      const room = roomRef.current;
      const local = room ? [...room.localParticipant.videoTrackPublications.values()].filter((p) => !p.isMuted) : [];
      const obs = room ? [...(room.remoteParticipants.get(`${hostId}:obs`)?.videoTrackPublications.values() ?? [])].filter((p) => !p.isMuted) : [];
      const pub = local.find((p) => p.source === Track.Source.ScreenShare && p.track) ?? local.find((p) => p.track) ?? obs.find((p) => p.track);
      const report = await (pub?.track as any)?.getRTCStatsReport?.().catch(() => undefined);
      if (!alive) return;
      if (!report) { prev.current = null; kbpsHistory.current = []; setStats(null); return; }
      const source = local.some((p) => p.track) ? "browser" : "obs";
      let bytes = 0, fps = 0, lost = 0, dropped = 0, packets = 0, limit = "none";
      report.forEach((r: any) => {
        if (r.type === "outbound-rtp" && source === "browser") {
          bytes += r.bytesSent ?? 0; packets += r.packetsSent ?? 0;
          fps = Math.max(fps, r.framesPerSecond ?? 0);
          if (r.qualityLimitationReason && r.qualityLimitationReason !== "none") limit = r.qualityLimitationReason;
        } else if (r.type === "inbound-rtp" && source === "obs") {
          bytes += r.bytesReceived ?? 0; packets += r.packetsReceived ?? 0;
          fps = r.framesPerSecond ?? 0; dropped = r.framesDropped ?? 0; lost += r.packetsLost ?? 0;
        } else if (r.type === "remote-inbound-rtp" && source === "browser") lost += r.packetsLost ?? 0;
      });
      const now = performance.now();
      const key = `${source}:${pub!.trackSid}`;
      const last = prev.current;
      prev.current = { bytes, packets, lost, dropped, at: now, key };
      if (!last || last.key !== key) { kbpsHistory.current = []; return; }
      const bytesDelta = bytes - last.bytes;
      const packetsDelta = packets - last.packets;
      const lostDelta = lost - last.lost;
      // カウンタ巻き戻り（トラック切替・再接続）はこの区間を捨てて基準を取り直す
      if (bytesDelta < 0 || packetsDelta < 0 || lostDelta < 0) { kbpsHistory.current = []; return; }
      const kbps = Math.max(0, Math.round((bytesDelta * 8) / (now - last.at)));
      // 差分ロス率: 送信側は packetsSent に損失分も含まれるため分母は送信数、
      // 受信側は packetsReceived に損失分が含まれないため分母に損失を足す。
      const lossDenominator = source === "browser" ? packetsDelta : packetsDelta + lostDelta;
      const lossRatePercent = lossDenominator > 0
        ? Math.round((lostDelta / lossDenominator) * 1000) / 10
        : null;
      // ビットレート急落: 直近サンプル（最大6件＝30秒）の中央値と比べる
      const history = kbpsHistory.current;
      let baselineKbps: number | null = null;
      let bitrateDropPercent: number | null = null;
      if (history.length >= 3) {
        baselineKbps = Math.round(median(history.slice(-BASELINE_SAMPLES)));
        if (baselineKbps >= DROP_MIN_BASELINE_KBPS && kbps < baselineKbps) {
          bitrateDropPercent = Math.round(((baselineKbps - kbps) / baselineKbps) * 100);
        }
      }
      kbpsHistory.current = [...history, kbps].slice(-BASELINE_SAMPLES);
      setStats({
        source, kbps, fps: Math.round(fps),
        droppedDelta: source === "obs" ? Math.max(0, dropped - last.dropped) : null,
        lostTotal: lost, lossRatePercent, lostDelta,
        bitrateDropPercent, baselineKbps, limit,
      });
      } finally {
        inFlight.current = false;
      }
    };
    const timer = window.setInterval(() => { if (!document.hidden) void read(); }, SAMPLE_MS);
    return () => { alive = false; window.clearInterval(timer); };
  }, [roomRef, hostId]);

  const lossRate = stats?.lossRatePercent ?? null;
  const drop = stats?.bitrateDropPercent ?? null;
  const severe = (lossRate !== null && lossRate >= LOSS_SEVERE_PERCENT) || (drop !== null && drop >= DROP_SEVERE_PERCENT);
  const warn = severe || (lossRate !== null && lossRate >= LOSS_WARN_PERCENT) || (drop !== null && drop >= DROP_WARN_PERCENT);

  return (
    <div className="mt-4 rounded-2xl border border-app bg-secondary p-4 text-sm">
      <h2 className="font-black text-primary">配信の状態</h2>
      {!stats ? <p className="mt-1 text-muted">映像を送ると表示されます。</p> : (
        <>
          <dl className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {([
              ["ビットレート", `${stats.kbps.toLocaleString()} kbps`],
              ["フレームレート", `${stats.fps} fps`],
              ["フレーム落ち（直近5秒）", stats.droppedDelta === null ? "計測対象外" : `${stats.droppedDelta}`],
              ["パケットロス率（直近5秒）", lossRate === null ? "計測中…" : `${lossRate.toFixed(1)}%（${stats.lostDelta}件）`],
            ] as Array<[string, string]>).map(([k, v]) => (
              <div key={k}><dt className="text-xs text-muted">{k}</dt><dd className="font-bold text-primary">{v}</dd></div>
            ))}
          </dl>
          <p className="mt-1 text-xs text-muted">パケット損失の累計: {stats.lostTotal.toLocaleString()}件</p>
          {stats.limit !== "none" && <p role="status" className="mt-2 font-bold text-amber-500">{stats.limit === "cpu" ? "CPU負荷" : stats.limit === "bandwidth" ? "回線の帯域" : "端末の制限"}で画質が下がっています。</p>}
          {warn && (
            <div role="alert" className={`mt-3 rounded-xl border-2 p-3 ${severe ? "border-rose-500/70 bg-rose-500/10" : "border-amber-500/60 bg-amber-500/10"}`}>
              <p className={`font-black ${severe ? "text-rose-500" : "text-amber-600"}`}>
                {severe ? "回線がかなり不安定です" : "回線が不安定になっています"}
                {lossRate !== null && lossRate >= LOSS_WARN_PERCENT && `（直近5秒のロス率 ${lossRate.toFixed(1)}%）`}
                {drop !== null && drop >= DROP_WARN_PERCENT && `（ビットレートが直近の基準 ${stats.baselineKbps?.toLocaleString()} kbps から ${drop}% 低下）`}
              </p>
              <ul className="mt-1.5 list-disc space-y-0.5 pl-5 font-semibold text-primary">
                <li>解像度やFPSを下げると、必要な帯域が減って安定しやすくなります{currentQualityLabel ? `（現在: ${currentQualityLabel}）` : ""}。</li>
                {stats.source === "obs"
                  ? <li>OBSの出力ビットレートを下げる（例: 9000 → 6000 → 4500 kbps）と、送信側の詰まりが解消しやすくなります。</li>
                  : <li>画面共有中は共有する画面・ウィンドウの解像度を下げるのも有効です。</li>}
                <li>Wi-Fiの場合はルーターに近づく・有線接続にする、他のダウンロードやアップロードを止めるのも効きます。</li>
              </ul>
              {onLowBandwidthAction && (
                <div className="mt-2.5 flex flex-wrap gap-2">
                  <button type="button" disabled={lowBandwidthActionDisabled}
                    onClick={() => onLowBandwidthAction("reduce-resolution")}
                    className="rounded-lg bg-rose-600 px-3.5 py-2 text-sm font-extrabold text-white shadow transition hover:bg-rose-500 disabled:cursor-not-allowed disabled:opacity-50">
                    解像度を下げて安定させる
                  </button>
                  <button type="button" disabled={lowBandwidthActionDisabled}
                    onClick={() => onLowBandwidthAction("reduce-fps")}
                    className="rounded-lg border-2 border-rose-500/60 px-3.5 py-2 text-sm font-extrabold text-rose-500 transition hover:bg-rose-500/10 disabled:cursor-not-allowed disabled:opacity-50">
                    FPSを下げて安定させる
                  </button>
                  {lowBandwidthActionDisabled && <span className="self-center text-xs font-bold text-muted">これ以上は下げられません</span>}
                </div>
              )}
            </div>
          )}
          {stats.source === "obs" && <p className="mt-2 text-xs text-muted">サーバーで変換した後、この画面が受信している値です。OBSからの送信状況はOBSの画面で確認してください。</p>}
        </>
      )}
    </div>
  );
}
