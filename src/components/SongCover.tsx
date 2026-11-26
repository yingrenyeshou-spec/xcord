"use client";
// 曲ジャケット画像 (公式MVサムネイル)。
// cover がある曲は画像を表示し、読み込みに失敗したら自動で消えて
// 下のグラデーション＋頭文字 (従来表示) が見える。
//
//
// カバー jpg は push-files が扱える UTF-8 テキストではないため、
// 音源 (.opus.b64)・ファイターフレーム (.webp.b64) と同じ方式で
// public/<group>-audio/<stem>.jpg.b64 (base64 1行) として置く。
// 生の.jpg はローカルにしか無く main には無いので、直接 <img src>
// すると 404 になって何も表示されない (2026-11-19 発覚)。
// このローダーは `<cover>.b64` を fetch して Blob URL に変換する。
// 画像が読み込まれるまでは下のフォールバック (グラデーション＋頭文字)
// が見え、読み込み完了後は画像が上に重なって頭文字を覆う
// (img は absolute のため静的な頭文字より上に描画される)。
import { useEffect, useRef, useState} from "react";
import { versionedAudioUrl } from "../lib/audioCacheVersion";

/** 曲 id から決定的なジャケットのグラデーションを作る (従来の表示)。 */
export function jacketStyle(id: string): React.CSSProperties {
let h = 0;
for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) % 360;
return {
background: `linear-gradient(135deg, hsl(${h} 70% 55%), hsl(${(h + 50) % 360} 70% 38%))`,
};
}

/** cover パス ("/<group>-audio/<stem>.jpg") → 表示用 Blob URL のキャッシュ。 */
const coverUrlCache = new Map<string, string>();
const coverLoadPromises = new Map<string, Promise<string | null>>();

/** カバー画像を Blob URL に変換する (キャッシュ付き)。失敗時は null。 */
export function loadCoverUrl(cover: string): Promise<string | null> {
const cached = coverUrlCache.get(cover);
if (cached) return Promise.resolve(cached);
const inflight = coverLoadPromises.get(cover);
if (inflight) return inflight;
const p = (async (): Promise<string | null> => {
try {
const res = await fetch(versionedAudioUrl(`${cover}.b64`));
if (!res.ok) return null;
const b64 = (await res.text()).trim();
const bin = atob(b64);
const bytes = new Uint8Array(bin.length);
for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
// JPEG マジック (FF D8 FF) を確認。壊れたファイルはフォールバックへ。
if (bytes.length < 3 || bytes[0]!== 0xff || bytes[1]!== 0xd8 || bytes[2]!== 0xff) return null;
const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "image/jpeg"}));
coverUrlCache.set(cover, url);
return url;
} catch {
return null;
}
})();
coverLoadPromises.set(cover, p);
return p;
}

/**
* ジャケット画像。表示領域に入るまで fetch しない (画面外の 95 枚を
* まとめて取らないため)。読み込み完了までは何も描かず、下の
* フォールバック (グラデーション＋頭文字) が見える。失敗時は null。
*/
export function CoverImage({ src, alt, className}: { src: string; alt: string; className?: string}) {
const [url, setUrl] = useState<string | null>(() => coverUrlCache.get(src)?? null);
const [failed, setFailed] = useState(false);
const holderRef = useRef<HTMLSpanElement | null>(null);

// 曲が変わって src が変わったら、前の曲の表示状態を捨てて最初から
// 読み直す。以前は url / failed が前の曲のまま残り、読み込み用の
// useEffect が `if (url || failed) return;` で即 return していたため、
// 曲を変えても前の曲のカバーが表示され続けた
// (ミニプレイヤー・再生バー・フルスクリーン画面すべてで同じ不具合)。
useEffect(() => {
setUrl(coverUrlCache.get(src) ?? null);
setFailed(false);
}, [src]);

useEffect(() => {
if (url || failed) return;
let cancelled = false;
let observer: IntersectionObserver | null = null;
const start = () => {
void loadCoverUrl(src).then((u) => {
if (cancelled) return;
if (u) setUrl(u);
else setFailed(true);
});
};
const el = holderRef.current;
if (!el) return;
if (typeof IntersectionObserver === "undefined") {
start();
return;
}
observer = new IntersectionObserver(
(entries) => {
if (entries.some((e) => e.isIntersecting)) {
observer?.disconnect();
start();
}
},
{ rootMargin: "200px"},
);
observer.observe(el);
return () => {
cancelled = true;
observer?.disconnect();
};
}, [src, url, failed]);

if (failed) return null;
if (!url) return <span ref={holderRef} className={className} aria-hidden="true" />;
return <img loading="lazy" src={url} alt={alt} onError={() => setFailed(true)} className={className} />;
}
