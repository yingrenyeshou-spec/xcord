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
// B-2026-12-07 (性能B班): 遅延読み込みの監視を開始したかどうか (二重監視の防止)。
let observerStarted = false;

// gg sans を実際に使うタイポグラフィが画面にあるかどうか。
// 使うのは html[data-ui-mode="discord"] と .discord-surface の内側だけ
// (globals.css の N-06)。X モードのホームやログイン画面では不要。
function discordTypographyNeeded(): boolean {
  if (typeof document === "undefined") return false;
  if (document.documentElement.getAttribute("data-ui-mode") === "discord") return true;
  return !!document.querySelector(".discord-surface");
}

// 必要になるまで待つ (サーバー画面への遷移・モード切替を監視する)。
// 従来はルートレイアウトで常駐し全ページで 5 ウェイト分 (~176KB b64) を
// 先読みしていたが、X モードやログイン画面では一度も使われない。
// font-display: swap のため、遅れて読み込んでも描画はフォールバックから
// 差し替わるだけで壊れない。
function waitForDiscordTypography(): void {
  if (observerStarted || typeof MutationObserver === "undefined") return;
  observerStarted = true;
  const observer = new MutationObserver(() => {
    if (discordTypographyNeeded()) {
      observer.disconnect();
      void loadGgSansFonts();
    }
  });
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-ui-mode"],
    childList: true,
    subtree: true,
  });
}

function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const bin = atob(b64.replace(/\s+/g, ""));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

export function loadGgSansFonts(): Promise<void> {
  if (loadPromise) return loadPromise;
  // Discord 用タイポグラフィがまだ画面に無い場合は、必要になるまで待つ。
  // (loadPromise は立てず、監視だけ開始する。監視中の再呼び出しは無害。)
  if (!discordTypographyNeeded()) {
    waitForDiscordTypography();
    return Promise.resolve();
  }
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
