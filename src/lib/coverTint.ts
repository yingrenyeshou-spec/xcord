"use client";
// ジャケット画像から「その曲を代表する色」を取り出す (Apple Music の
// 再生画面のように、画面全体の色が曲ごとに変わる演出に使う)。
// 24x24 に縮小して画素を数え、彩度が高く明るすぎ/暗すぎない色を優先する。
// 結果はキャッシュ。失敗しても例外は出さず null (= 既存の見た目のまま)。
import { useEffect, useState } from "react";
import { loadCoverUrl } from "@/components/SongCover";

export interface CoverTint { r: number; g: number; b: number }

const cache = new Map<string, CoverTint | null>();
const inflight = new Map<string, Promise<CoverTint | null>>();

function pickTint(data: Uint8ClampedArray): CoverTint | null {
  // 色相を12分割して、彩度×(明るさの適正度)で重み付け投票する。
  const buckets = Array.from({ length: 12 }, () => ({ w: 0, r: 0, g: 0, b: 0 }));
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const l = (max + min) / 510;
    const d = max - min;
    if (d < 12) continue; // ほぼ無彩色は除外
    const s = d / (255 - Math.abs(max + min - 255) || 1);
    const lightFit = 1 - Math.abs(l - 0.5) * 1.6; // 中間の明るさを優先
    const weight = Math.max(0, s) * Math.max(0.05, lightFit);
    let h = 0;
    if (max === r) h = ((g - b) / d + 6) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    const k = Math.min(11, Math.floor((h / 6) * 12));
    const bk = buckets[k];
    bk.w += weight; bk.r += r * weight; bk.g += g * weight; bk.b += b * weight;
  }
  let best = buckets[0];
  for (const bk of buckets) if (bk.w > best.w) best = bk;
  if (best.w <= 0) return null;
  return { r: Math.round(best.r / best.w), g: Math.round(best.g / best.w), b: Math.round(best.b / best.w) };
}

export function getCoverTint(cover: string): Promise<CoverTint | null> {
  if (cache.has(cover)) return Promise.resolve(cache.get(cover) ?? null);
  const running = inflight.get(cover);
  if (running) return running;
  const p = (async (): Promise<CoverTint | null> => {
    try {
      const url = await loadCoverUrl(cover);
      if (!url) return null;
      const img = new Image();
      img.src = url;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = 24; c.height = 24;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      if (!ctx) return null;
      ctx.drawImage(img, 0, 0, 24, 24);
      return pickTint(ctx.getImageData(0, 0, 24, 24).data);
    } catch {
      return null;
    }
  })().then((t) => { cache.set(cover, t); inflight.delete(cover); return t; });
  inflight.set(cover, p);
  return p;
}

/** cover パスから代表色を返すフック。未取得・失敗時は null。 */
export function useCoverTint(cover: string | undefined | null): CoverTint | null {
  const [tint, setTint] = useState<CoverTint | null>(() => (cover ? cache.get(cover) ?? null : null));
  useEffect(() => {
    if (!cover) { setTint(null); return; }
    let alive = true;
    setTint(cache.get(cover) ?? null);
    void getCoverTint(cover).then((t) => { if (alive) setTint(t); });
    return () => { alive = false; };
  }, [cover]);
  return tint;
}
