// 通話の接続品質判定（純関数）。getStats の RTT(ms)・パケット損失率(%) から
// 3段階に分類する。useWebRTCCall が数秒おきに計測して CallModal に出す。

export type CallQuality = "good" | "fair" | "poor";

export function classifyCallQuality(rttMs: number | null, lossPct: number | null): CallQuality | null {
  if (rttMs == null && lossPct == null) return null;
  const rtt = rttMs ?? 0;
  const loss = lossPct ?? 0;
  if (rtt > 400 || loss > 10) return "poor";
  if (rtt > 200 || loss > 3) return "fair";
  return "good";
}

export const CALL_QUALITY_LABEL: Record<CallQuality, string> = {
  good: "通信状態: 良好",
  fair: "通信状態: やや不安定",
  poor: "通信状態: 不安定",
};
