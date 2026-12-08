"use client";
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import Link from "next/link";
import PostCard from "@/components/PostCard";
import Avatar from "@/components/Avatar";
import UserBadge from "@/components/UserBadge";
import { useScrollMemory } from "@/hooks/useScrollMemory";
import { useSession } from "next-auth/react";
import { Hash, TrendingUp, Sparkles, Loader2, BookmarkPlus, X } from "lucide-react";

// 2026-11-20 07:41 #4: !r.ok 時に throw する (429 等の {error} を
// 配列として扱ってクラッシュするのを防ぐ。SWR の error で表示する)。
// 2026-11-23 設定班 0741 #8: API の error 文面を拾って throw する。
// 従来は本文を捨てて一律の文面にしていたため、400 の具体的な理由
// (未対応の has: 演算子など) がユーザーに届かなかった。
const fetcher = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) {
    const data = await r.json().catch(() => ({}));
    throw new Error(data?.error || `読み込みに失敗しました (${r.status})`);
  }
  return r.json();
};

export default function ExplorePage() {
  // 2026-11-23 設定班 0741 #13: 未ログイン時は「保存」ボタンを出さない。
  // 従来は未ログインでも出て、押すと 401 で「未認証」アラートになっていた。
  const { status: sessionStatus } = useSession();
  const isLoggedIn = sessionStatus === "authenticated";
  const [q, setQ] = useState("");
  // 2026-11-20 07:41 #13: 検索入力は 300ms デバウンスする (1 キー入力で
  // 2 エンドポイントを叩いて 30回/分制限に自ら到達するのを防ぐ)。
  const [debouncedQ, setDebouncedQ] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q), 300);
    return () => clearTimeout(t);
  }, [q]);
  const [aiMode, setAiMode] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiAnswer, setAiAnswer] = useState("");
  const [aiPosts, setAiPosts] = useState<any[]>([]);
  const [aiError, setAiError] = useState("");
  const [aiQueried, setAiQueried] = useState(false);
  const { data: users, error: usersError, mutate: mutateUsers } = useSWR(
    // 2026-11-28 日次 #12: 空白だけの検索は SWR キーを null にする。
    // 従来は " " が truthy で検索が走り、「見つかりませんでした」が出た。
    debouncedQ.trim() && !aiMode ? `/api/users/search?q=${encodeURIComponent(debouncedQ)}` : null,
    fetcher,
    { shouldRetryOnError: false }
  );
  const { data: searchPosts, error: searchPostsError, mutate: mutateSearchPosts } = useSWR(
    debouncedQ.trim() && !aiMode ? `/api/posts?scope=search&q=${encodeURIComponent(debouncedQ)}` : null,
    fetcher,
    { shouldRetryOnError: false }
  );
  // 2026-11-22 2341 #12: 検索 API は {items, hasMore, nextCursor, nextCursorId} を
  // 返す。旧形式 (配列) が返ってきた場合も読めるよう両対応する。
  const searchItems: any[] = Array.isArray(searchPosts) ? searchPosts : (searchPosts?.items ?? []);
  const searchHasMore = (searchPosts as any)?.hasMore ?? searchItems.length >= 50;
  // 検索結果のページング: 50 件ずつ「もっと見る」で追加する (複合カーソル)。
  const [extraSearchPosts, setExtraSearchPosts] = useState<any[]>([]);
  const [loadingMoreSearch, setLoadingMoreSearch] = useState(false);
  const [hasMoreSearch, setHasMoreSearch] = useState(true);
  const [moreSearchError, setMoreSearchError] = useState(false);
  // 2026-11-29 連続スイープ 2341 #5: 「もっと見る」の世代ガード。クエリ
  // 切替で世代を進め、飛行中の旧クエリの応答は破棄する。検索・最新投稿で別世代。
  const loadMoreSearchSeqRef = useRef(0);
  const loadMorePostsSeqRef = useRef(0);
  useEffect(() => {
    setExtraSearchPosts([]);
    setHasMoreSearch(true);
    setMoreSearchError(false);
    loadMoreSearchSeqRef.current++;
  }, [debouncedQ]);
  useEffect(() => {
    if (searchPosts) setHasMoreSearch(searchHasMore);
  }, [searchPosts]);

  const loadMoreSearch = async () => {
    if (!debouncedQ.trim() || loadingMoreSearch || !hasMoreSearch) return;
    const all = [...searchItems, ...extraSearchPosts];
    const last = all[all.length - 1];
    if (!last?.createdAt) return;
    // 2026-11-29 連続スイープ 2341 #5: 世代を進め、応答時に世代が
    // 変わっていれば旧クエリへの混入として破棄する。
    const seq = ++loadMoreSearchSeqRef.current;
    setLoadingMoreSearch(true);
    setMoreSearchError(false);
    try {
      const data = await fetcher(`/api/posts?scope=search&q=${encodeURIComponent(debouncedQ)}&cursor=${encodeURIComponent(last.createdAt)}&cursorId=${encodeURIComponent(last.id)}`);
      if (seq !== loadMoreSearchSeqRef.current) return;
      const list = Array.isArray(data) ? data : (data?.items ?? []);
      setExtraSearchPosts((prev) => {
        const existing = new Set([...searchItems, ...prev].map((p: any) => p.id));
        return [...prev, ...list.filter((p: any) => !existing.has(p.id))];
      });
      setHasMoreSearch(data?.hasMore ?? list.length >= 50);
    } catch {
      setMoreSearchError(true);
    } finally {
      setLoadingMoreSearch(false);
    }
  };
  // 2026-11-21 B8 #9: 429 等のエラー時は SWR の error を拾って再試行を出す
  // （従来は error を読まず、失敗時にスケルトンのまま止まっていた。
  // 429 時の自動リトライで制限を悪化させないよう shouldRetryOnError は切る）。
  const { data: posts, error: postsError, mutate } = useSWR(!q ? "/api/posts?scope=all" : null, fetcher, { shouldRetryOnError: false });
  // 2026-11-20 11:41 #22: 「最新の投稿」も 50 件ずつ「もっと見る」で追加する
  // (検索結果と同じ複合カーソル cursor=createdAt & cursorId=id)。
  const [extraPosts, setExtraPosts] = useState<any[]>([]);
  const [loadingMorePosts, setLoadingMorePosts] = useState(false);
  const [hasMorePosts, setHasMorePosts] = useState(true);
  const [morePostsError, setMorePostsError] = useState(false);
  useEffect(() => {
    setExtraPosts([]);
    setHasMorePosts(true);
    setMorePostsError(false);
    loadMorePostsSeqRef.current++;
  }, [q]);
  // 2026-11-22 1541 #18: scope=all は { items, hasMore } を返す
  // (サーバー駆動の hasMore)。旧形式の配列のまま返る場合も両対応する。
  const postItems: any[] = Array.isArray(posts) ? posts : (posts?.items ?? []);
  useEffect(() => {
    if (posts) setHasMorePosts(!Array.isArray(posts) ? !!posts.hasMore : posts.length >= 50);
  }, [posts]);
  // 削除後の mutate() で先頭 50 件が再取得されたとき、追加分と重複する
  // 投稿を描画時に除く (検索側と同じく key の重複・二重表示を防ぐ)。
  const allPosts = [...postItems, ...extraPosts.filter((p: any) => !postItems.some((q: any) => q.id === p.id))];

  const loadMorePosts = async () => {
    if (loadingMorePosts || !hasMorePosts) return;
    const last = allPosts[allPosts.length - 1];
    if (!last?.createdAt) return;
    // 2026-11-29 連続スイープ 2341 #5: 世代を進め、応答時に世代が
    // 変わっていれば旧一覧への混入として破棄する。
    const seq = ++loadMorePostsSeqRef.current;
    setLoadingMorePosts(true);
    setMorePostsError(false);
    try {
      const data = await fetcher(`/api/posts?scope=all&cursor=${encodeURIComponent(last.createdAt)}&cursorId=${encodeURIComponent(last.id)}`);
      if (seq !== loadMorePostsSeqRef.current) return;
      const list = Array.isArray(data) ? data : (data?.items ?? []);
      setExtraPosts((prev) => {
        const existing = new Set([...postItems, ...prev].map((p: any) => p.id));
        return [...prev, ...list.filter((p: any) => !existing.has(p.id))];
      });
      // 2026-11-22 1541 #18: scope=all はサーバー返却の hasMore を使う。
      setHasMorePosts(data && !Array.isArray(data) ? !!data.hasMore : list.length >= 50);
    } catch {
      setMorePostsError(true);
    } finally {
      setLoadingMorePosts(false);
    }
  };
  // 2026-12-06 連続スイープ 0741 #7: 429 時に無限リトライしないよう
  // shouldRetryOnError: false を付ける (同ページの検索・フィードキーと同じ方式)。
  const { data: suggested, mutate: mutateSuggested } = useSWR(!q ? "/api/users/suggested?limit=5" : null, fetcher, { shouldRetryOnError: false });
  const { data: trendingData } = useSWR(!q ? "/api/trending/hashtags?limit=8" : null, fetcher, { shouldRetryOnError: false });
  const { data: savedData, mutate: mutateSaved } = useSWR(isLoggedIn ? "/api/me/saved-searches" : null, fetcher, { shouldRetryOnError: false });
  const savedSearches: any[] = savedData?.saved || [];
  // 2026-12-07 連続スイープ 2341 #23: 保存済み判定は内部の空白も潰して
  // 比較する（"a  b" と "a b"・全角スペース違いを同一視する。サーバー側と
  // 同じ正規化。\s には全角スペース U+3000 も含まれる）。
  const normalizeQuery = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
  const isSaved = q.trim() ? savedSearches.some((sv: any) => normalizeQuery(String(sv.query || "")) === normalizeQuery(q)) : false;
  const trending = trendingData?.trending || [];
  const scrollRef = useRef<HTMLDivElement>(null);
  useScrollMemory(scrollRef, "explore", !!posts);

  const saveSearch = async () => {
    if (!q.trim() || saveSearchBusy) return;
    setSaveSearchBusy(true);
    try {
      const res = await fetch("/api/me/saved-searches", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query: q.trim() }) });
      if (res.ok) mutateSaved();
      else {
        const data = await res.json().catch(() => ({}));
        alert(data.error || "保存に失敗しました");
      }
    } catch {
      // 2026-11-28 0741 #12: 従来は try/finally のみで、通信失敗時に
      // 未処理 reject になっていた。
      alert("保存に失敗しました");
    } finally {
      setSaveSearchBusy(false);
    }
  };
  const deleteSaved = async (id: string, query?: string) => {
    // 2026-11-28 0741 #12: busy ガードを付ける (従来は連打で
    // DELETE が二重送信されていた)。
    if (deleteSavedBusy) return;
    // 2026-12-07 blitz C2 (2341 #15): 削除前に確認を入れる。従来は
    // confirm なしで即 DELETE だった（リスト削除と同じ流儀）。
    if (!confirm(query ? `保存済み検索「${query}」を削除しますか?` : "保存済み検索を削除しますか?")) return;
    setDeleteSavedBusy(id);
    try {
      const res = await fetch(`/api/me/saved-searches/${id}`, { method: "DELETE" });
      if (res.ok) mutateSaved();
      else {
        const data = await res.json().catch(() => ({}));
        alert(data.error || "削除に失敗しました");
      }
    } catch {
      // 従来は try/catch が無く、通信失敗時に未処理 reject になっていた。
      alert("削除に失敗しました");
    } finally {
      setDeleteSavedBusy(null);
    }
  };

  const [followBusy, setFollowBusy] = useState<string | null>(null);
  const [saveSearchBusy, setSaveSearchBusy] = useState(false);
  const [deleteSavedBusy, setDeleteSavedBusy] = useState<string | null>(null);
  const follow = async (username: string) => {
    if (followBusy) return;
    setFollowBusy(username);
    try {
      const res = await fetch(`/api/users/${username}/follow`, { method: "POST" });
      if (res.ok) mutateSuggested();
      else {
        const data = await res.json().catch(() => ({}));
        if (data.error) alert(data.error);
      }
    } catch {
      // 2026-11-28 日次 #10: 通信失敗時に無言だった。saveSearch と同じく
      // alert で知らせる（try/finally だけだと未処理 reject になる）。
      alert("フォローに失敗しました");
    } finally {
      setFollowBusy(null);
    }
  };

  const runAiSearch = async () => {
    // B5 (2026-11-18 23:41): Enter 連打で重複リクエストが飛ぶ。ボタンは
    // disabled={aiLoading} 済みだが Enter 経路は素通りしていた。
    if (aiLoading) return;
    if (!q.trim()) return;
    setAiLoading(true);
    setAiError("");
    setAiQueried(true);
    try {
      const res = await fetch("/api/ai/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: q }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "AI検索に失敗しました");
      setAiAnswer(data.answer);
      setAiPosts(data.posts || []);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : "AI検索に失敗しました");
    } finally {
      setAiLoading(false);
    }
  };

  return (
    <div ref={scrollRef} className="flex-1 overflow-y-auto">
      <header className="sticky top-0 z-10 bg-primary/90 backdrop-blur-xl border-b border-app px-4 pt-3.5 pb-3 space-y-3">
        <div className="font-black text-xl tracking-tight">話題を検索</div>
        <div className="flex items-center gap-2">
          <input
            className="input flex-1"
            placeholder={aiMode ? "AIに質問する内容を入力..." : "ユーザー名・投稿を検索..."}
            value={q}
            onChange={(e) => { setQ(e.target.value); setAiQueried(false); }}
            onKeyDown={(e) => { if (e.key === "Enter" && aiMode) runAiSearch(); }}
          />
          <button
            type="button"
            onClick={() => { setAiMode((v) => !v); setAiQueried(false); }}
            title="AI検索モード"
            className={`shrink-0 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-sm font-semibold transition-colors ${aiMode ? "accent-bg text-white" : "bg-tertiary text-muted hover:text-primary hover:bg-secondary"}`}
          >
            <Sparkles size={14} /> AI検索
          </button>
          {q.trim() && !aiMode && !isSaved && isLoggedIn && (
            <button
              type="button"
              onClick={saveSearch}
              disabled={saveSearchBusy}
              title="この検索を保存"
              className="shrink-0 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-sm font-semibold transition-colors bg-tertiary text-muted hover:text-primary hover:bg-secondary"
            >
              <BookmarkPlus size={14} /> 保存
            </button>
          )}
        </div>
      </header>

      <div className="p-4 space-y-4">
      {aiMode && q && (
        <div className="card modal-panel space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="font-bold flex items-center gap-1.5"><Sparkles size={16} className="text-accent" /> AI検索</div>
            <button className="btn text-sm" onClick={runAiSearch} disabled={aiLoading}>
              {aiLoading ? <Loader2 size={14} className="animate-spin" /> : "検索する"}
            </button>
          </div>
          {aiError && <div className="text-sm text-red-400">{aiError}</div>}
          {!aiLoading && aiQueried && aiAnswer && (
            <div className="text-sm whitespace-pre-wrap rounded-lg bg-tertiary/40 border border-app px-3 py-2">{aiAnswer}</div>
          )}
          {!aiLoading && aiQueried && aiPosts.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs text-muted font-bold">参照した投稿</div>
              {aiPosts.map((p: any, i: number) => (
                <Link
                  key={p.id}
                  href={`/post/${p.id}`}
                  className="block p-2 rounded hover:bg-tertiary transition-colors text-sm"
                >
                  <span className="text-muted">[{i + 1}]</span> <span className="font-medium">@{p.author.username}</span>{" "}
                  <span className="text-muted">{p.content.slice(0, 80)}</span>
                </Link>
              ))}
            </div>
          )}
        </div>
      )}

      {!aiMode && q.trim() && q === debouncedQ && usersError && (
        <div className="card modal-panel">
          <div className="font-bold mb-2">ユーザー</div>
          <div className="text-sm text-red-400">
            {usersError.message || "検索に失敗しました"} <button onClick={() => mutateUsers()} className="underline">再試行</button>
          </div>
        </div>
      )}
      {!aiMode && q.trim() && q === debouncedQ && users && (
        <div className="card modal-panel">
          <div className="font-bold mb-2">ユーザー</div>
          {users.length === 0 ? (
            <div className="text-muted text-sm">見つかりませんでした</div>
          ) : (
            users.map((u: any, i: number) => (
              <Link key={u.id} href={`/profile/${u.username}`} className="flex items-center gap-2 p-2 rounded hover:bg-tertiary transition-colors animate-fade-up" style={{ animationDelay: `${i * 30}ms` }}>
                <Avatar src={u.avatarUrl} name={u.displayName} size={36} />
                <div>
                  <div className="inline-flex items-center gap-1">
                    {u.displayName}
                    <UserBadge isPrivate={u.isPrivate} isVerified={u.isVerified} isAdmin={u.isAdmin} size={13} />
                  </div>
                  <div className="text-muted text-xs">@{u.username}</div>
                </div>
              </Link>
            ))
          )}
        </div>
      )}

      {/* 2026-12-06 連続スイープ 0741 #10: デバウンス中 (q !== debouncedQ)
          は前クエリの投稿を表示しない。従来は searchItems が残ったまま
          出ていたため、入力欄の新しい検索語と食い違う旧結果を速くクリック
          すると別クエリの投稿を開けた。ユーザー欄 (2341 #10 と同形) にも
          同じゲートを付けた — 現行コードにユーザー結果のクリア処理は無く、
          同じ陳腐表示が残っていたため。 */}
      {!aiMode && q.trim() && q === debouncedQ && (
        <div>
          <div className="font-bold mb-2">ツイート</div>
          {searchPostsError && (
            <div className="text-sm text-red-400 p-2">
              {/* 2026-11-23 設定班 0741 #8: API の 400 文面 (未対応演算子の
                  案内など) をそのまま出す。一律「検索に失敗しました」では
                  何が悪いのか分からず、再試行も同じ 400 を再発するだけだった。 */}
              {searchPostsError.message || "検索に失敗しました"} <button onClick={() => mutateSearchPosts()} className="underline">再試行</button>
            </div>
          )}
          {!searchPosts && !searchPostsError && (
            <div className="space-y-3">
              {[0, 1].map((i) => (
                <div key={i} className="flex gap-3">
                  <div className="w-10 h-10 rounded-full skeleton shrink-0" />
                  <div className="flex-1 space-y-2 py-1">
                    <div className="h-3 w-32 rounded skeleton" />
                    <div className="h-3 w-full rounded skeleton" />
                  </div>
                </div>
              ))}
            </div>
          )}
          {searchPosts && searchItems.length === 0 && <div className="text-muted text-sm p-2">一致する投稿は見つかりませんでした</div>}
          {/* 2026-11-23 0341 #12: 削除後の再取得による二重表示を防ぐため、
              描画時に id で dedup する (最新の投稿と同じ方式)。 */}
          {[...searchItems, ...extraSearchPosts.filter((p: any) => !searchItems.some((q: any) => q.id === p.id))].map((p: any, i: number) => <PostCard key={p.id} post={p} onDelete={() => mutateSearchPosts()} index={i} />)}
          {searchPosts && hasMoreSearch && (
            <button onClick={loadMoreSearch} disabled={loadingMoreSearch} className="w-full py-3 text-sm text-muted hover:text-primary disabled:opacity-50">
              {loadingMoreSearch ? "読み込み中…" : "もっと見る"}
            </button>
          )}
          {moreSearchError && <div className="text-sm text-red-400 text-center py-2">追加の読み込みに失敗しました</div>}
        </div>
      )}

      {!q.trim() && savedSearches.length > 0 && (
        <div className="card modal-panel">
          <div className="font-bold mb-2 flex items-center gap-1.5">
            <BookmarkPlus size={16} className="text-accent" /> 保存した検索
          </div>
          <div className="flex flex-wrap gap-1.5">
            {savedSearches.map((sv: any) => (
              <span key={sv.id} className="inline-flex items-center gap-1 bg-tertiary rounded-full pl-3 pr-1 py-1 text-sm">
                <button onClick={() => { setQ(sv.query); setAiMode(false); setAiQueried(false); }} className="hover:underline">{sv.query}</button>
                <button onClick={() => deleteSaved(sv.id, sv.query)} disabled={deleteSavedBusy === sv.id} className="text-muted hover:text-primary p-0.5 disabled:opacity-50" title="保存を削除" aria-label="保存を削除"><X size={13} /></button>
              </span>
            ))}
          </div>
        </div>
      )}

      {!q.trim() && trending.length > 0 && (
        <div className="card modal-panel">
          <div className="font-bold mb-2 flex items-center gap-1.5">
            <TrendingUp size={16} className="text-accent" /> トレンド
          </div>
          <div className="space-y-0.5">
            {trending.map((t: any, i: number) => (
              <Link
                key={t.tag}
                href={`/explore/tag/${encodeURIComponent(t.tag)}`}
                className="flex items-center gap-3 p-2 rounded hover:bg-tertiary transition-colors animate-fade-up"
                style={{ animationDelay: `${i * 30}ms` }}
              >
                <div className="text-muted text-sm w-4 shrink-0 text-right">{i + 1}</div>
                <div className="min-w-0 flex-1">
                  <div className="font-medium truncate flex items-center gap-0.5">
                    <Hash size={13} className="text-accent shrink-0" />
                    {t.tag}
                  </div>
                  <div className="text-muted text-xs">{t.postCount}件の投稿</div>
                </div>
              </Link>
            ))}
          </div>
        </div>
      )}

      {!q.trim() && suggested && suggested.length > 0 && (
        <div className="card modal-panel">
          <div className="font-bold mb-2">おすすめユーザー</div>
          <div className="space-y-1">
            {suggested.map((u: any, i: number) => (
              <div key={u.id} className="flex items-center gap-2 p-2 rounded hover:bg-tertiary transition-colors animate-fade-up" style={{ animationDelay: `${i * 30}ms` }}>
                <Link href={`/profile/${u.username}`} className="flex items-center gap-2 min-w-0 flex-1">
                  <Avatar src={u.avatarUrl} name={u.displayName} size={36} />
                  <div className="min-w-0">
                    <div className="truncate inline-flex items-center gap-1">
                      {u.displayName}
                      <UserBadge isPrivate={u.isPrivate} isVerified={u.isVerified} isAdmin={u.isAdmin} size={13} />
                    </div>
                    <div className="text-muted text-xs truncate">@{u.username}</div>
                  </div>
                </Link>
                <button onClick={() => follow(u.username)} disabled={followBusy === u.username} className="btn-ghost border border-app text-xs shrink-0 disabled:opacity-50" title={u.followRequested ? "タップで申請を取り消します" : undefined}>{u.followRequested ? "申請中 (タップで取消)" : "フォロー"}</button>
              </div>
            ))}
          </div>
        </div>
      )}

      {!q.trim() && (
        <div>
          <div className="font-bold mb-2">最新の投稿</div>
          {postsError && (
            <div className="text-sm text-red-400 p-2">
              最新の投稿の読み込みに失敗しました <button onClick={() => mutate()} className="underline">再試行</button>
            </div>
          )}
          {!posts && !postsError && (
            <div className="space-y-3">
              {[0, 1, 2].map((i) => (
                <div key={i} className="flex gap-3">
                  <div className="w-10 h-10 rounded-full skeleton shrink-0" />
                  <div className="flex-1 space-y-2 py-1">
                    <div className="h-3 w-32 rounded skeleton" />
                    <div className="h-3 w-full rounded skeleton" />
                  </div>
                </div>
              ))}
            </div>
          )}
          {allPosts.map((p: any, i: number) => <PostCard key={p.id} post={p} onDelete={() => mutate()} index={i} />)}
          {allPosts.length > 0 && hasMorePosts && (
            <button onClick={loadMorePosts} disabled={loadingMorePosts} className="w-full py-3 text-sm text-muted hover:text-primary disabled:opacity-50">
              {loadingMorePosts ? "読み込み中…" : "もっと見る"}
            </button>
          )}
          {morePostsError && <div className="text-sm text-red-400 text-center py-2">追加の読み込みに失敗しました</div>}
        </div>
      )}
      </div>
    </div>
  );
}
