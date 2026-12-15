// 対象曲の譜面データ (オンセット文字列 + キーポイント) の遅延取得 (P-01)。
// 全曲分 (rhythmOnsets.ts 約490KB + rhythmKeyPoints.ts 約200KB) を初期
// バンドルに入れず、曲選択後に /api/rhythm-chart からその曲の分だけ
// (平均約1.9KB) を取る。値はサーバー側データと同一で、譜面生成・判定・
// 金ノーツの結果は従来と変わらない。取得に失敗したら例外を投げる
// (呼び出し側がエラー表示 + 再試行を出す。確率配置への無言フォール
// バックは譜面が変わってしまうため、ここでは行わない)。
import type { RhythmKeyPoint } from "./rhythmKeyPointLogic";

export interface RhythmChartData {
  songId: string;
  /** オンセット強度文字列 (0..7)。無い曲は null (従来の確率配置)。 */
  onsets: string | null;
  /** 黄色キーポイント。無い曲は空配列。 */
  keyPoints: RhythmKeyPoint[];
}

const cache = new Map<string, Promise<RhythmChartData>>();

function isKeyPoint(v: unknown): v is RhythmKeyPoint {
  if (!v || typeof v !== "object") return false;
  const p = v as { timeMs?: unknown; label?: unknown };
  return typeof p.timeMs === "number" && Number.isFinite(p.timeMs) && typeof p.label === "string";
}

async function fetchChartData(songId: string): Promise<RhythmChartData> {
  const res = await fetch(`/api/rhythm-chart?songId=${encodeURIComponent(songId)}`, {
    credentials: "same-origin",
  });
  if (!res.ok) throw new Error(`rhythm-chart ${res.status}`);
  const body: unknown = await res.json();
  if (!body || typeof body !== "object") throw new Error("rhythm-chart: 不正な応答");
  const b = body as { songId?: unknown; onsets?: unknown; keyPoints?: unknown };
  if (b.songId !== songId) throw new Error("rhythm-chart: 曲IDが一致しません");
  if (b.onsets !== null && (typeof b.onsets !== "string" || !/^[0-7]*$/.test(b.onsets))) {
    throw new Error("rhythm-chart: オンセットが不正です");
  }
  if (!Array.isArray(b.keyPoints) || !b.keyPoints.every(isKeyPoint)) {
    throw new Error("rhythm-chart: キーポイントが不正です");
  }
  return { songId, onsets: b.onsets as string | null, keyPoints: b.keyPoints };
}

/** 対象曲の譜面データを取得する (曲ごとにセッション内キャッシュ)。
 * 失敗した取得はキャッシュに残さないため、再呼び出しで再試行できる。 */
export function loadRhythmChartData(songId: string): Promise<RhythmChartData> {
  const hit = cache.get(songId);
  if (hit) return hit;
  const p = fetchChartData(songId).catch((e: unknown) => {
    cache.delete(songId);
    throw e;
  });
  cache.set(songId, p);
  return p;
}

let easyCountsCache: Promise<Record<string, number>> | null = null;

/** 全曲の EASY ノーツ数 (ミュージックの EASY シェルフ用)。
 * 全曲の譜面生成はサーバー側で行い、件数だけを受け取る
 * (クライアントで全曲分を取得・生成しないため)。 */
export function loadRhythmEasyNoteCounts(): Promise<Record<string, number>> {
  if (easyCountsCache) return easyCountsCache;
  easyCountsCache = (async () => {
    const res = await fetch("/api/rhythm-chart?easyCounts=1", { credentials: "same-origin" });
    if (!res.ok) throw new Error(`rhythm-chart ${res.status}`);
    const body: unknown = await res.json();
    const counts = (body as { counts?: unknown } | null)?.counts;
    if (!counts || typeof counts !== "object" || Array.isArray(counts)) {
      throw new Error("rhythm-chart: 不正な応答");
    }
    const out: Record<string, number> = {};
    for (const [id, v] of Object.entries(counts as Record<string, unknown>)) {
      if (typeof v === "number" && Number.isFinite(v)) out[id] = v;
    }
    return out;
  })().catch((e: unknown) => {
    easyCountsCache = null;
    throw e;
  });
  return easyCountsCache;
}
