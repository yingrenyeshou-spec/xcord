// N-06: gg sans（ユーザー提供の実ファイル）を base64 経由で読み込むローダー。
// push-files は UTF-8 テキストしか送れないため、.woff2 バイナリは main へ
// 送れない。代わりに public/fonts/*.woff2.b64（base64 テキスト）を送り、
// ランタイムで fetch→デコード→FontFace API で登録する。
// 適用範囲は従来通り：Discord モードと .discord-surface の font-family
// スタック（"gg sans", "Noto Sans", ...）が参照する。Latin のみで、日本語
// グリフは gg sans に無いためスタックの後続フォントへフォールバックする
// （従来の @font-face と同じ挙動。unicode-range は付けない）。

const GG_SANS_WEIGHTS = [400, 500, 600, 700, 800] as const;

let loadPromise: Promise<void> | null = null;

function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const bin = atob(b64.replace(/\s+/g, ""));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

export function loadGgSansFonts(): Promise<void> {
  if (loadPromise) return loadPromise;
  loadPromise = (async () => {
    if (typeof document === "undefined" || typeof FontFace === "undefined") return;
    // 既に登録済みなら何もしない（再マウント時の二重登録を防ぐ）。
    if (document.fonts.check('400 16px "gg sans"') && document.fonts.check('700 16px "gg sans"')) return;
    await Promise.all(
      GG_SANS_WEIGHTS.map(async (weight) => {
        try {
          const res = await fetch(`/fonts/ggsans-normal-${weight}.woff2.b64`, { cache: "force-cache" });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const b64 = await res.text();
          const face = new FontFace("gg sans", base64ToArrayBuffer(b64), {
            weight: String(weight),
            style: "normal",
            display: "swap",
          });
          await face.load();
          document.fonts.add(face);
        } catch (err) {
          // 1ウェイト失敗しても他は続ける。フォールバックフォントで描画される。
          console.warn(`[gg sans] failed to load weight ${weight}:`, err);
        }
      }),
    );
  })();
  return loadPromise;
}
