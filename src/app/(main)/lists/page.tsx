"use client";
import useSWR from "swr";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Globe, ListPlus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import ListsSection from "@/components/ListsSection";
import Avatar from "@/components/Avatar";

// 2026-11-23 設定班 2341 #11: !r.ok 時に throw する strict fetcher。
// 従来は 401/500 時に {error} を返して公開リストが空配列扱いになり、
// 「公開リストはまだありません」と誤表示されていた。
const fetcher = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) {
    const data = await r.json().catch(() => ({}));
    throw new Error(data?.error || `読み込みに失敗しました (${r.status})`);
  }
  return r.json();
};

// リストのトップ: 自分のリスト（作成・管理）と公開リストの発見。
export default function ListsPage() {
  const router = useRouter();
  // 2026-12-12 日次 #11: 公開リストの名前・説明文検索。入力は 300ms
  // デバウンスし、確定した語で SWR キーを変える。語が変わると
  // カーソル・追加ページ・読み切りをリセットする (下の effect)。
  const [publicQuery, setPublicQuery] = useState("");
  const [debouncedPublicQuery, setDebouncedPublicQuery] = useState("");
  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedPublicQuery(publicQuery.trim()), 300);
    return () => window.clearTimeout(t);
  }, [publicQuery]);
  const publicListsKey = debouncedPublicQuery
    ? `/api/lists/public?q=${encodeURIComponent(debouncedPublicQuery)}`
    : "/api/lists/public";
  // 2026-12-07 blitz C2 (2341 #9): 429 時に無限リトライしないよう
  // shouldRetryOnError: false を付ける (探索ページの検索キーと同じ方式)。
  const { data: publicLists, error: publicListsError, mutate: mutatePublicLists } = useSWR(publicListsKey, fetcher, { shouldRetryOnError: false });
  // 2026-11-20 07:41 #20: 公開リストのページング。20 件ずつ「もっと見る」で
  // 追加する (複合カーソル)。
  const [extraLists, setExtraLists] = useState<any[]>([]);
  const [loadingMoreLists, setLoadingMoreLists] = useState(false);
  const [loadMoreListsError, setLoadMoreListsError] = useState(false);
  const [hasMoreLists, setHasMoreLists] = useState(true);
  // 2026-12-09 連続スイープ 0741 #3: サーバー返却の nextCursor／
  // nextCursorId を ref に保持して使う (DevicesTab と同じ方式)。
  // 従来は末尾行の updatedAt をカーソルに送っていたが、API は
  // createdAt 順のため、編集で updatedAt が進んだリストがあると
  // 重複再取得で「もっと見る」が空振りした。items に createdAt は
  // 含まれるが、サーバーが ordering から直接算出したカーソルを使う
  // 方が、将来の並び順・項目形状の変化にも影響されないため堅い。
  // 旧形式の配列レスポンス (nextCursor なし) のときだけ末尾行の
  // createdAt にフォールバックする。
  const listCursorRef = useRef<{ cursor: string | null; cursorId: string | null } | null>(null);
  // 2026-12-10 連続スイープ 0741 #15: 読み切りフラグ。loadMore で hasMore
  // が false になった後、ページ1の再取得（mutate・フォーカス再検証）で
  // hasMore が true に戻らないよう、探索ページと同じ exhaustedRef で保持する。
  const exhaustedListsRef = useRef(false);
  // 2026-12-12 連続スイープ 2341 #41: loadMore の世代ガード。
  // 検索語の変更で世代を進め、旧条件の応答は破棄する。
  const loadMoreListsSeqRef = useRef(0);
  // 先頭リストの id。公開リストの先頭が変わったときだけ読み切りを解除する
  // （新しい公開リストが増えた場合。編集だけでは先頭 id は変わらない）。
  const firstListIdRef = useRef<string | null>(null);
  // 2026-12-12 日次 #11: 検索語が変わったら追加ページ・カーソル・
  // 読み切りを捨てる。従来のままでは前検索の追加ページが混ざった。
  useEffect(() => {
    setExtraLists([]);
    listCursorRef.current = null;
    exhaustedListsRef.current = false;
    setHasMoreLists(true);
    firstListIdRef.current = null;
    loadMoreListsSeqRef.current++;
    setLoadingMoreLists(false);
    setLoadMoreListsError(false);
  }, [debouncedPublicQuery]);
  const serverListCursor = Array.isArray(publicLists) ? null : (publicLists?.nextCursor ?? null);
  const serverListCursorId = Array.isArray(publicLists) ? null : (publicLists?.nextCursorId ?? null);
  // 2026-11-22 1541 #18: /api/lists/public は { items, hasMore } を返す
  // (サーバー駆動の hasMore)。旧形式の配列のまま返る場合も両対応する。
  const publicListItems: any[] = Array.isArray(publicLists) ? publicLists : (publicLists?.items ?? []);
  // 2026-11-29 連続スイープ 2341 S3: 描画時に id で dedup する（探索・タグと
  // 同じ方式）。従来は素通しで、1ページ目取得と再検証の間に updatedAt が
  // 動くと重複行・重複 key になった。
  const allPublicLists = [...publicListItems, ...extraLists.filter((l: any) => !publicListItems.some((q: any) => q.id === l.id))];
  useEffect(() => {
    if (publicLists) {
      // 2026-12-10 連続スイープ 0741 #15: 読み切り後はページ1の再取得で
      // hasMore を true に戻さない（exhaustedListsRef が立っている間は false のまま）。
      setHasMoreLists(exhaustedListsRef.current ? false : !Array.isArray(publicLists) ? !!publicLists.hasMore : publicLists.length >= 20);
      // 先頭リストが変わった＝公開リストの集合が変わったので読み切りを解除する。
      // カーソルと追加ページも陳腐化しているため一緒に捨てる。
      const firstId = publicListItems[0]?.id ?? null;
      if (firstListIdRef.current !== null && firstId !== firstListIdRef.current) {
        exhaustedListsRef.current = false;
        listCursorRef.current = null;
        setExtraLists([]);
        setHasMoreLists(!Array.isArray(publicLists) ? !!publicLists.hasMore : publicLists.length >= 20);
      }
      firstListIdRef.current = firstId;
    }
  }, [publicLists]);
  const loadMoreLists = async () => {
    if (loadingMoreLists || !hasMoreLists) return;
    const last = allPublicLists[allPublicLists.length - 1];
    // 2026-12-09 連続スイープ 0741 #3: updatedAt ではなくサーバー返却の
    // nextCursor (＝末尾行の createdAt) を使う。API は createdAt 順。
    const cursor = listCursorRef.current?.cursor ?? serverListCursor ?? last?.createdAt;
    const cursorId = listCursorRef.current?.cursorId ?? serverListCursorId ?? last?.id;
    if (!cursor) return;
    const seq = ++loadMoreListsSeqRef.current;
    setLoadingMoreLists(true);
    setLoadMoreListsError(false);
    try {
      // 2026-12-12 日次 #11: 検索中は q を引き継いで次ページを読む。
      const qParam = debouncedPublicQuery ? `&q=${encodeURIComponent(debouncedPublicQuery)}` : "";
      const data = await fetcher(`/api/lists/public?cursor=${encodeURIComponent(cursor)}&cursorId=${encodeURIComponent(cursorId)}${qParam}`);
      if (seq !== loadMoreListsSeqRef.current) return;
      const list = Array.isArray(data) ? data : (data?.items ?? []);
      setExtraLists((prev) => {
        const existing = new Set([...publicListItems, ...prev].map((l: any) => l.id));
        return [...prev, ...list.filter((l: any) => !existing.has(l.id))];
      });
      // 2026-11-22 1541 #18: サーバー返却の hasMore を使う。
      setHasMoreLists(data && !Array.isArray(data) ? !!data.hasMore : list.length >= 20);
      // 2026-12-10 連続スイープ 0741 #15: 読み切ったら exhausted を立て、
      // ページ1の再取得で hasMore が復活しないようにする。
      if (Array.isArray(data) ? list.length < 20 : !data.hasMore) exhaustedListsRef.current = true;
      if (data && !Array.isArray(data) && data.hasMore && data.nextCursor) {
        listCursorRef.current = { cursor: data.nextCursor, cursorId: data.nextCursorId ?? null };
      } else {
        listCursorRef.current = null;
      }
    } catch {
      // 2026-11-23 設定班 2341 #11: 「もっと見る」の失敗も無言で終わらせない。
      if (seq === loadMoreListsSeqRef.current) setLoadMoreListsError(true);
    } finally {
      if (seq === loadMoreListsSeqRef.current) setLoadingMoreLists(false);
    }
  };
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [isPublic, setIsPublic] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const createList = async () => {
    const trimmed = name.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError(null);
    // 2026-11-29 連続スイープ 2341 S1: try/catch＋finally 化。従来は素の
    // await fetch で、通信失敗時に busy=true のまま固まり未処理 reject になった。
    try {
      const res = await fetch("/api/lists", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: trimmed, description: description.trim() || null, isPublic }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "作成に失敗しました");
        return;
      }
      setName("");
      setDescription("");
      setIsPublic(false);
      // 2026-11-28 日次 #22: フルリロードではなく router.push で遷移する。
      router.push(`/lists/${data.id}`);
    } catch {
      setError("作成に失敗しました。通信を確認してもう一度お試しください");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto min-w-0">
      <div className="max-w-4xl mx-auto w-full">
        <header className="sticky top-0 bg-primary/90 backdrop-blur-xl border-b border-app z-10 px-4 py-3 flex items-center gap-3">
          <Link href="/home" className="text-muted hover:text-primary"><ArrowLeft size={20} /></Link>
          <ListPlus size={20} className="text-muted shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="font-bold">リスト</div>
            <div className="text-xs text-muted">気になるユーザーをまとめてタイムラインで見られます</div>
          </div>
        </header>

        <section className="px-4 py-3 border-b border-app">
          <div className="flex items-center gap-2">
            <input
              className="input flex-1"
              placeholder="リスト名 (例: 仲のいい友達)"
              value={name}
              maxLength={50}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) void createList(); }}
            />
            <label className="inline-flex items-center gap-1.5 text-sm shrink-0 cursor-pointer">
              <input type="checkbox" checked={isPublic} onChange={(e) => setIsPublic(e.target.checked)} />
              公開
            </label>
            <button onClick={() => void createList()} disabled={busy || !name.trim()} className="btn disabled:opacity-50">作成</button>
          </div>
          <input
            className="input w-full mt-2"
            placeholder="説明文 (任意・200字まで)"
            value={description}
            maxLength={200}
            onChange={(e) => setDescription(e.target.value)}
          />
          {error && <div className="text-sm text-red-400 mt-2">{error}</div>}
        </section>

        <ListsSection hideForm />

        <section className="px-4 py-4">
          <h2 className="font-bold flex items-center gap-1.5 mb-3"><Globe size={16} /> 公開リスト</h2>
          {/* 2026-12-12 日次 #11: 公開リストの検索ボックス (名前・説明文の部分一致)。 */}
          <input
            className="input w-full mb-3"
            placeholder="公開リストを検索 (名前・説明文)"
            value={publicQuery}
            maxLength={50}
            onChange={(e) => setPublicQuery(e.target.value)}
          />
          {!publicLists && !publicListsError && <div className="text-sm text-muted">読み込み中...</div>}
          {publicListsError && <div className="text-sm text-red-400">公開リストの読み込みに失敗しました<button className="underline ml-2" onClick={() => mutatePublicLists()}>再読み込み</button></div>}
          {!publicListsError && publicListItems.length === 0 && publicLists && <div className="text-sm text-muted">{debouncedPublicQuery ? `「${debouncedPublicQuery}」に一致する公開リストはありません。` : "公開リストはまだありません。"}</div>}
          {loadMoreListsError && <div className="text-sm text-red-400">追加の読み込みに失敗しました<button className="underline ml-2" onClick={() => loadMoreLists()}>再試行</button></div>}
          <div className="space-y-1">
            {allPublicLists?.map((l: any) => (
              <Link key={l.id} href={`/lists/${l.id}`} className="flex items-center gap-3 px-3 py-2 rounded-2xl hover:bg-tertiary">
                <Avatar src={l.owner?.avatarUrl} name={l.owner?.displayName} size={36} className="shrink-0" />
                <span className="flex-1 min-w-0">
                  <span className="font-medium truncate block">{l.name}</span>
                  <span className="text-xs text-muted truncate block">
                    @{l.owner?.username} · メンバー {(l.memberCount ?? l._count?.members) ?? 0}人
                    {l.description ? ` · ${l.description}` : ""}
                  </span>
                </span>
              </Link>
            ))}
          </div>
          {publicListItems.length > 0 && hasMoreLists && (
            <button onClick={loadMoreLists} disabled={loadingMoreLists} className="w-full py-3 text-sm text-muted hover:text-primary disabled:opacity-50">
              {loadingMoreLists ? "読み込み中…" : "もっと見る"}
            </button>
          )}
        </section>
      </div>
    </div>
  );
}
