"use client";
// サーバー内メッセージ検索モーダル（Discord の検索ボックス相当）。
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Search, X, Hash, Volume2 } from "lucide-react";
import Avatar from "@/components/Avatar";

type Props = {
  serverId: string;
  initialQuery?: string;
  onClose: () => void;
};

export default function ServerSearchModal({ serverId, initialQuery = "", onClose }: Props) {
  const router = useRouter();
  const [query, setQuery] = useState(initialQuery);
  const [debounced, setDebounced] = useState(initialQuery);
  const [results, setResults] = useState<any[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [error, setError] = useState("");
  // 2026-12-07 blitz C2 (2341 #4): 世代ガード。クエリ切替・「さらに
  // 読み込む」で世代を進め、飛行中の旧クエリの応答は破棄する（探索・
  // タグ・リスト詳細ページと同じ方式）。
  const loadSeqRef = useRef(0);
  // 2026-12-13 連続スイープ 0741 #30: サーバー返却の次カーソルを保持する。
  // 一致0件＋hasMore (窓満杯) でも窓末尾から次窓へ進める。
  const nextCursorRef = useRef<{ createdAt: string; id: string } | null>(null);

  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(query), 300);
    return () => window.clearTimeout(t);
  }, [query]);

  const load = async (before?: string | null, beforeId?: string | null) => {
    const seq = ++loadSeqRef.current;
    const q = debounced.trim();
    if (!q) { setResults([]); setHasMore(false); setSearched(false); setError(""); nextCursorRef.current = null; return; }
    // 新しいクエリの検索開始時は旧結果を消す（読み込み中も旧結果が
    // 残り続け、ローディング表示が出ないのを防ぐ）。「さらに読み込む」
    // (before 付き) のときは残す。
    if (!before) { setResults([]); setHasMore(false); nextCursorRef.current = null; }
    setLoading(true);
    setError("");
    try {
      const url = `/api/servers/${serverId}/messages/search?q=${encodeURIComponent(q)}${before ? `&before=${encodeURIComponent(before)}&beforeId=${encodeURIComponent(beforeId || "")}` : ""}`;
      const res = await fetch(url);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(String((data as any)?.error || "検索に失敗しました"));
      if ((data as any)?.error) throw new Error(String((data as any).error));
      if (seq !== loadSeqRef.current) return;
      setResults((prev) => {
        if (!before) return data.results || [];
        const seen = new Set(prev.map((r: any) => r.id));
        return [...prev, ...(data.results || []).filter((r: any) => !seen.has(r.id))];
      });
      setHasMore(!!data.hasMore);
      nextCursorRef.current =
        data.nextCursorCreatedAt && data.nextCursorId
          ? { createdAt: data.nextCursorCreatedAt, id: data.nextCursorId }
          : null;
      setSearched(true);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      // 2026-12-12 日次 検索 #6: API の 400 文言（from: のタイプミス・
      // 未対応演算子・不正日付）をそのまま出す。従来は固定文言に置き換えて
      // いたため、入力ミスが通信障害に見えた（探索ページの fetcher と同型）。
      // 通信障害時（err.message が空・Failed to fetch 等）は従来の文言に落とす。
      const msg = err instanceof Error ? err.message : "";
      setError(msg && !/failed to fetch/i.test(msg) && !/^network ?error/i.test(msg) ? msg : "検索に失敗しました。通信環境を確認してもう一度お試しください。");
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    load(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);

  const openResult = (r: any) => {
    onClose();
    router.push(`/servers/${serverId}/channels/${r.channel.id}?message=${r.id}`);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-16 px-3" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-black/60" onClick={onClose} />
      <div className="relative w-full max-w-2xl bg-secondary border border-app rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[calc(100dvh-5rem)]">
        <div className="flex items-center gap-2 p-3 border-b border-app">
          <Search size={18} className="text-muted shrink-0" />
          <input
            autoFocus
            className="input flex-1"
            placeholder="サーバー内を検索...（from:名前 has:image / voice since:2026-01-01）"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}
          />
          <button onClick={onClose} className="text-muted hover:text-primary" aria-label="閉じる"><X size={18} /></button>
        </div>
        <div className="px-4 py-2 text-xs text-muted border-b border-app">
          演算子: <code>from:ユーザー名</code> <code>has:image / video / file / link / voice</code> <code>before:YYYY-MM-DD</code> <code>after:YYYY-MM-DD</code> <code>since:YYYY-MM-DD</code> <code>until:YYYY-MM-DD</code>
        </div>
        <div className="max-h-[55dvh] min-h-0 overflow-y-auto overscroll-contain p-2">
          {loading && results.length === 0 && <div className="text-sm text-muted text-center py-6">検索中…</div>}
          {/* 2026-12-07 blitz C2 (2341 #14): 「さらに読み込む」の失敗も
              表示する。従来は results.length === 0 のときだけ表示され、
              追加読み込みの失敗は無言でボタンが無反応に見えた。 */}
          {!loading && error && (
            <div className="text-sm text-red-400 text-center py-6">
              {error}
              <button className="underline ml-2" onClick={() => load(null)}>再試行</button>
            </div>
          )}
          {!loading && !error && searched && results.length === 0 && (
            <div className="text-sm text-muted text-center py-6">「{debounced}」に一致するメッセージは見つかりませんでした</div>
          )}
          {results.map((r: any) => (
            <button key={r.id} onClick={() => openResult(r)} className="w-full text-left flex items-start gap-3 px-2 py-2 rounded-lg hover:bg-tertiary">
              <Avatar src={r.user?.avatarUrl} name={r.user?.displayName || r.user?.username} size={32} className="shrink-0" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-sm">
                  <span className="font-semibold truncate">{r.user?.displayName || r.user?.username}</span>
                  <span className="text-muted shrink-0 flex items-center gap-0.5 text-xs">
                    {r.channel?.type === "voice" ? <Volume2 size={12} /> : <Hash size={12} />}
                    {r.channel?.name}
                  </span>
                  <span className="text-muted text-xs shrink-0 ml-auto">{new Date(r.createdAt).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
                </div>
                <div className="text-sm break-words line-clamp-2">{r.content || (r.images?.length ? `添付ファイル ${r.images.length}件` : "（内容なし）")}</div>
              </div>
            </button>
          ))}
          {hasMore && (
            <button
              className="btn-ghost border border-app text-sm w-full mt-2"
              onClick={() => {
                const cursor =
                  nextCursorRef.current ??
                  (results.length > 0
                    ? { createdAt: results[results.length - 1].createdAt, id: results[results.length - 1].id }
                    : null);
                if (cursor) load(cursor.createdAt, cursor.id);
              }}
              disabled={loading}
            >さらに読み込む</button>
          )}
        </div>
      </div>
    </div>
  );
}
