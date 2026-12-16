// ライブ視聴の再接続ロジック (2026-12-16)。
// LiveKit が自力で戻せない切断 (トークン失効・サーバー移動・長い圏外) のあと、
// 視聴者が手動でリロードしなくても戻れるようにする。純関数だけをここに置く。

/** 再接続の待ち時間 (ミリ秒)。1回目から順に伸ばし、最後は30秒間隔で打ち切る。 */
export const LIVE_REJOIN_DELAYS_MS = [1000, 2000, 4000, 8000, 15000, 30000] as const;

/** attempt は 0 始まり。上限を超えたら null (自動再接続をあきらめて手動ボタンを出す)。 */
export function liveRejoinDelay(attempt: number): number | null {
  if (!Number.isInteger(attempt) || attempt < 0) return null;
  return LIVE_REJOIN_DELAYS_MS[attempt] ?? null;
}

// 自分で切った・同じ人が別タブで入った・配信者に外された・ルームが消えた場合は
// 再接続しても意味がない (むしろ迷惑) ので自動では戻らない。
const NO_REJOIN = new Set([
  "CLIENT_INITIATED",
  "DUPLICATE_IDENTITY",
  "PARTICIPANT_REMOVED",
  "ROOM_DELETED",
  "ROOM_CLOSED",
  "USER_REJECTED",
]);

/** LiveKit の DisconnectReason の名前 (例 "SERVER_SHUTDOWN") から自動再接続すべきか判定。 */
export function shouldAutoRejoin(reasonName: string | undefined | null): boolean {
  if (!reasonName) return true; // 理由不明 (回線断など) は戻る
  return !NO_REJOIN.has(reasonName);
}

export type LiveConnState = "ok" | "reconnecting" | "offline" | "lost";

/** 画面上部に出す接続状態の文言。正常時は null。 */
export function liveConnBanner(state: LiveConnState, attempt = 0): string | null {
  switch (state) {
    case "ok": return null;
    case "reconnecting": return attempt > 0 ? `再接続中… (${attempt}回目)` : "再接続中…";
    case "offline": return "オフラインです。ネットワークが戻ったら自動で再接続します";
    case "lost": return "接続が切れました";
  }
}

/** LiveKit の ConnectionQuality ("excellent" | "good" | "poor" | "lost" | "unknown") → 表示。
 *  良好 (excellent/good/unknown) は null (出さない)。 */
export function connectionQualityNotice(q: string | undefined | null): string | null {
  if (q === "poor") return "回線が不安定です。画質を下げると安定します";
  if (q === "lost") return "回線が途切れています";
  return null;
}

/** 受信バイト差分とミリ秒からビットレート (kbps)。計算できなければ null。 */
export function bitrateKbps(prevBytes: number, curBytes: number, elapsedMs: number): number | null {
  if (!Number.isFinite(prevBytes) || !Number.isFinite(curBytes) || !(elapsedMs > 0)) return null;
  const delta = curBytes - prevBytes;
  if (delta < 0) return null; // カウンタが巻き戻った (トラック切替) ときは捨てる
  return Math.round((delta * 8) / elapsedMs);
}

/** パケット損失率 (%)。受信+損失が0なら null。 */
export function packetLossPercent(prev: { received: number; lost: number }, cur: { received: number; lost: number }): number | null {
  const received = cur.received - prev.received;
  const lost = cur.lost - prev.lost;
  if (received < 0 || lost < 0) return null;
  const total = received + lost;
  if (total <= 0) return null;
  return Math.round((lost / total) * 1000) / 10;
}
