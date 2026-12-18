// ライブ視聴画質の選択ロジック（2026-12-15）。
// LiveKit の simulcast レイヤーは配信元によって本数が違うため、
// UI の「1080p」等は上限として扱い、実在するレイヤーのうち
// それ以下で最も高いものへ寄せる。

export type LiveQualityId = "auto" | "1080" | "720" | "480" | "360" | "audio";

export const LIVE_QUALITY_OPTIONS: Array<{
  id: LiveQualityId;
  label: string;
  height: number | null;
}> = [
  { id: "auto", label: "自動", height: null },
  { id: "1080", label: "1080p", height: 1080 },
  { id: "720", label: "720p", height: 720 },
  { id: "480", label: "480p", height: 480 },
  { id: "360", label: "360p", height: 360 },
  { id: "audio", label: "音声のみ", height: null },
];

export function isLiveQualityId(value: string | null | undefined): value is LiveQualityId {
  return LIVE_QUALITY_OPTIONS.some((option) => option.id === value);
}

export function liveQualityHeight(id: LiveQualityId): number | null {
  return LIVE_QUALITY_OPTIONS.find((option) => option.id === id)?.height ?? null;
}

/** 選択できる上限を超える画質かどうか。配信元の最大高さが不明なら選べる。 */
export function isLiveQualityDisabled(id: LiveQualityId, maxHeight: number | null | undefined): boolean {
  const height = liveQualityHeight(id);
  if (!height || !maxHeight) return false;
  return height > maxHeight;
}

/**
 * 手動選択を、実際に配信されているレイヤー高さへ寄せる。
 * 例: レイヤーが 1080/540/270 のとき 480p → 270、720p → 540。
 * どれも上限以下に無ければ最小レイヤーを返す。
 */
export function nearestLayerHeight(requestedHeight: number, availableHeights: number[]): number | null {
  const heights = [...new Set(availableHeights.filter((h) => Number.isFinite(h) && h > 0))]
    .sort((a, b) => a - b);
  if (heights.length === 0) return null;
  const under = heights.filter((h) => h <= requestedHeight);
  return under.length > 0 ? under[under.length - 1] : heights[0];
}

/** 自動画質で要求する寸法。表示領域 × DPR を 1080p で頭打ちにする。 */
export function autoQualityDimensions(
  _containerWidth: number,
  containerHeight: number,
  devicePixelRatio = 1,
): { width: number; height: number } {
  const dpr = Math.min(1.25, Math.max(1, devicePixelRatio || 1));
  const desiredHeight = Math.min(1080, Math.max(180, (containerHeight || 720) * dpr));
  // simulcast層（360/720/1080）へ切り上げる。表示高さそのままを要求すると
  // 例えば506px表示で720層が選ばれず360層に張り付いて画質が悪く見えた。
  const height = desiredHeight <= 450 ? 360 : desiredHeight <= 900 ? 720 : 1080;
  const width = Math.round((height * 16) / 9);
  return { width, height };
}

/** 手動画質で要求する寸法（16:9 前提。縦配信でも高さ上限として働く）。 */
export function manualQualityDimensions(height: number): { width: number; height: number } {
  return { width: Math.round((height * 16) / 9), height };
}

/** 実効画質ラベル。例: 1280x720 / 30fps → "720p・30fps" */
export function formatEffectiveQuality(
  width: number | null | undefined,
  height: number | null | undefined,
  fps: number | null | undefined,
): string {
  if (!width || !height) return "";
  const label = `${Math.round(height)}p`;
  if (!fps || !Number.isFinite(fps) || fps <= 0) return label;
  return `${label}・${Math.round(fps)}fps`;
}

/**
 * 回線が細い・データ通信節約が有効な環境か。自動画質の上限を 360p に抑えて
 * 受信帯域とデコード負荷を下げるために使う（LiveKit の Adaptive Stream と併用）。
 */
export function isConstrainedNetwork(
  connection: { saveData?: boolean; effectiveType?: string | null } | null | undefined,
): boolean {
  if (!connection) return false;
  if (connection.saveData) return true;
  const type = String(connection.effectiveType || "").toLowerCase();
  return type === "slow-2g" || type === "2g" || type === "3g";
}
