"use client";
// GIF/ステッカーピッカー (Giphy)。コンポーザーの上に開くポップオーバー。
// 検索は /api/gifs へサーバー経由で行う。API キーはクライアントに一切出ない。
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Search, X } from "lucide-react";

export type GifItem = { id: string; title: string; url: string; thumb: string };

const LIMIT = 25;

export default function GifPicker({
  onSelect,
  onClose,
}: {
  onSelect: (gif: { url: string; title: string }) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [type, setType] = useState<"gif" | "sticker">("gif");
  const [gifs, setGifs] = useState<GifItem[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true); // 初回はトレンド読み込み中
  const [error, setError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  // 2026-11-29 連続スイープ 1941 #12: 検索の競合対策。新しい検索が始まったら
  // 前の fetch を Abort し、応答時にも最新のリクエストかを確認する。
  // デバウンスで連発した検索のうち遅れて届いた古い応答が setGifs で一覧を
  // 上書きするのを防ぐ。
  const loadControllerRef = useRef<AbortController | null>(null);
  const loadSeqRef = useRef(0);

  // アンマウント時に進行中の検索を止める (破棄された応答の setState を防ぐ)。
  useEffect(() => {
    return () => {
      loadControllerRef.current?.abort();
    };
  }, []);

  // ポップオーバーがビューポートからはみ出さないよう、アンカー（= このパネルを
  // 直接包む relative な親要素。PostComposer では GIF ボタン直上の小さなラッパー、
  // チャンネル/DM/グループではコンポーザー全体）の rect を測って位置を決める。
  // - 横: 幅は min(360, 92vw)。left-0 固定だとボタンが右寄りのとき右端をはみ出す
  //   ので、右端がビューポート内に収まるよう left をクランプする。
  // - 縦: 既定はアンカーの上に開くが、上の余白が足りないとき（ホーム上部の
  //   PostComposer など）は下に反転する。maxHeight も開く方向の余白に合わせる。
  // absolute 配置のままなのでスクロールには追従し、リサイズ時だけ測り直す。
  const [pos, setPos] = useState<{ left: number; width: number; maxHeight: number; below: boolean } | null>(null);
  useLayoutEffect(() => {
    const update = () => {
      const anchor = panelRef.current?.parentElement;
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const width = Math.min(360, Math.floor(vw * 0.92));
      // left-0 を起点に、左右 8px のマージンを残してクランプする。
      const minLeft = 8 - rect.left;
      const maxLeft = vw - 8 - width - rect.left;
      const left = Math.max(minLeft, Math.min(0, maxLeft));
      const above = rect.top - 16;
      const below = vh - rect.bottom - 16;
      const openBelow = below > above;
      const space = openBelow ? below : above;
      setPos({ left, width, maxHeight: Math.min(420, Math.max(96, space)), below: openBelow });
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  const load = async (q: string, t: "gif" | "sticker", off: number, append: boolean) => {
    const seq = ++loadSeqRef.current;
    loadControllerRef.current?.abort();
    const controller = new AbortController();
    loadControllerRef.current = controller;
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ q, type: t, limit: String(LIMIT), offset: String(off) });
      const res = await fetch(`/api/gifs?${params}`, { signal: controller.signal });
      // 開始後に新しい検索が始まっていたら、この応答は破棄する。
      if (controller.signal.aborted) return;
      const data = await res.json().catch(() => ({}));
      if (controller.signal.aborted) return;
      if (res.status === 503) {
        setUnavailable(true);
        setGifs([]);
        setTotal(0);
        return;
      }
      if (!res.ok) {
        setError((data as any)?.error || "GIFを取得できませんでした");
        return;
      }
      setUnavailable(false);
      const rows = Array.isArray((data as any)?.gifs) ? (data as any).gifs : [];
      setGifs((prev) => (append ? [...prev, ...rows] : rows));
      setTotal(typeof (data as any)?.total === "number" ? (data as any).total : rows.length);
      setOffset(off);
    } catch (e) {
      // Abort された古い検索はエラー表示しない (新しい検索が進行中)。
      if (e instanceof DOMException && e.name === "AbortError") return;
      setError("通信に失敗しました");
    } finally {
      // 最新のリクエストだけが loading を落とす (古い応答が新しい検索の
      // 読み込み中表示を消さないようにする)。
      if (loadSeqRef.current === seq) setLoading(false);
    }
  };

  // 検索語・種類が変わったら 300ms デバウンスで取り直す（空文字 = トレンド）。
  useEffect(() => {
    const t = window.setTimeout(() => {
      void load(query.trim(), type, 0, false);
    }, 300);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, type]);

  // Esc / パネル外クリックで閉じる。外側クリックは click で拾う
  // （mousedown だと開くボタンの onClick と競合してすぐ開き直すため）。
  // クリックリスナーの登録は 1 フレーム遅らせる。開くボタンのクリックが
  // document までバブリングする前に登録されると、開いた瞬間にその
  // クリックで閉じてしまうため。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // ピッカーだけ閉じる (投稿モーダルまで閉じない)。
        e.stopPropagation();
        onClose();
      }
    };
    const onClick = (e: MouseEvent) => {
      const t = e.target as Node;
      // クリックで消えるボタン（「もっと見る」は押すと読み込み中に切り替わり
      // 消える）の場合、e.target は既に DOM から外れており contains が false
      // になるため、外側クリックと誤判定して閉じてしまう。外れたものは無視する。
      if (!t.isConnected) return;
      if (panelRef.current && !panelRef.current.contains(t)) onClose();
    };
    document.addEventListener("keydown", onKey);
    const timer = window.setTimeout(() => document.addEventListener("click", onClick), 0);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("click", onClick);
    };
  }, [onClose]);

  useEffect(() => {
    setTimeout(() => searchRef.current?.focus(), 30);
  }, []);

  const loadMore = () => {
    void load(query.trim(), type, offset + LIMIT, true);
  };

  return (
    <div
      ref={panelRef}
      className="modal-panel absolute bottom-[calc(100%+8px)] left-0 bg-secondary border border-app rounded-xl shadow-2xl z-[80] w-[360px] max-w-[min(92vw,360px)] flex flex-col overflow-hidden"
      style={
        pos
          ? {
              left: pos.left,
              width: pos.width,
              maxHeight: pos.maxHeight,
              // 下に開くときは bottom を auto にしないと top と両方指定され
              // パネルが引き伸ばされるため、必ず片方だけを指定する。
              top: pos.below ? "calc(100% + 8px)" : "auto",
              bottom: pos.below ? "auto" : "calc(100% + 8px)",
            }
          : { maxHeight: 420 }
      }
      role="dialog"
      aria-label="GIFピッカー"
    >
      {/* 検索バー */}
      <div className="p-2 border-b border-app flex items-center gap-2">
        <Search size={14} className="text-muted shrink-0" />
        <input
          ref={searchRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="GIFを検索"
          className="flex-1 bg-transparent outline-none text-sm text-primary placeholder:text-muted"
        />
        {query && (
          <button
            type="button"
            onClick={() => setQuery("")}
            className="text-muted hover:text-primary"
            aria-label="検索をクリア"
          >
            <X size={14} />
          </button>
        )}
      </div>

      {/* GIF / ステッカー タブ */}
      <div className="flex items-center gap-1 px-2 py-1 border-b border-app">
        {(["gif", "sticker"] as const).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setType(t)}
            className={`text-xs font-bold px-3 py-1.5 rounded-full transition-colors ${
              type === t ? "bg-tertiary text-primary" : "text-muted hover:text-primary"
            }`}
          >
            {t === "gif" ? "GIF" : "ステッカー"}
          </button>
        ))}
      </div>

      {/* 結果 */}
      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-2">
        {unavailable ? (
          <p className="text-sm text-muted text-center py-8">GIF検索は現在利用できません</p>
        ) : error ? (
          <p className="text-sm text-muted text-center py-8">{error}</p>
        ) : gifs.length === 0 && !loading ? (
          <p className="text-sm text-muted text-center py-8">
            {query ? "見つかりませんでした" : "トレンドのGIFがありません"}
          </p>
        ) : (
          <>
            <div className="grid grid-cols-3 gap-1">
              {gifs.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => onSelect({ url: g.url, title: g.title })}
                  className="rounded-lg overflow-hidden bg-tertiary hover:opacity-80 transition-opacity"
                  title={g.title || "GIF"}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={g.thumb} alt={g.title || "GIF"} className="w-full aspect-square object-cover" loading="lazy" />
                </button>
              ))}
            </div>
            {loading && <p className="text-xs text-muted text-center py-3">読み込み中…</p>}
            {!loading && gifs.length < total && (
              <button
                type="button"
                onClick={loadMore}
                className="w-full mt-2 py-2 text-sm font-bold rounded-lg bg-tertiary hover:bg-tertiary/70 text-primary"
              >
                もっと見る
              </button>
            )}
          </>
        )}
        {loading && gifs.length === 0 && !error && !unavailable && (
          <p className="text-sm text-muted text-center py-8">読み込み中…</p>
        )}
      </div>

      <div className="px-3 py-1.5 border-t border-app text-[10px] text-muted">Powered by GIPHY</div>
    </div>
  );
}
