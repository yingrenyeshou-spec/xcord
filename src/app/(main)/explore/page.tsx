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
import ExperiencePageHeader from "@/components/ExperiencePageHeader";
import { normalizeSavedSearchQuery } from "@/lib/savedSearchQuery";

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
  // 2026-12-13 連続スイープ 2341 #31: 検索中かどうかの判定は trim
  // 基準に統一する。従来は表示側が q.trim()、最新投稿・おすすめ・
  // トレンドの SWR キーが !q だったため、空白1文字で表示は
  // 「最新」なのに取得が走らずスケルトンが永久表示された。
  const hasQuery = q.trim().length > 0;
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
    // 2026-12-12 連続スイープ 1541 #13: 1ページ目も offset=0 付きで
    // 取得し、応答 { users, hasMore } の hasMore で「もっと見る」を
    // 制御する。従来は素の配列で件数しか分からず、ちょうど20件の
    // ときボタンが出て押しても空振りした。
    debouncedQ.trim() && !aiMode ? `/api/users/search?q=${encodeURIComponent(debouncedQ)}&offset=0` : null,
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
  // 2026-12-12 連続スイープ 2341 #35: サーバー返却の生カーソル
  // (nextCursor/nextCursorId) を保持して使う。従来は表示末尾行から
  // カーソルを作っていたため、非表示行が並ぶと再走査が繰り返され
  // 古い一致に到達できなかった。
  const searchCursorRef = useRef<{ cursor: string | null; cursorId: string | null } | null>(null);
  // 2026-12-16 連続スイープ 0741 #14: 「最新の投稿」も検索と同じく
  // サーバー返却の生カーソルを保持する (表示末尾から作るとミュート区間を
  // 再走査し、表示0件では次へ進めなかった)。
  const postsCursorRef = useRef<{ cursor: string | null; cursorId: string | null } | null>(null);
  // 2026-12-12 日次 検索 #10: ユーザー欄の「もっと見る」。API の offset
  // ページング（表示済み件数のオフセット）で 20 件ずつ追加する。
  // 投稿の「もっと見る」と同じく世代ガード＋読み切りフラグを持つ。
  const [extraUsers, setExtraUsers] = useState<any[]>([]);
  const [loadingMoreUsers, setLoadingMoreUsers] = useState(false);
  const [usersExhausted, setUsersExhausted] = useState(false);
  const [moreUsersError, setMoreUsersError] = useState(false);
  const loadMoreUsersSeqRef = useRef(0);
  // 2026-12-13 連続スイープ 2341 #42: サーバー返却の nextCursor
  // (次の offset) を保持して使う。従来は表示件数を offset にして
  // いたため、重複除去で表示が増えないと offset が進まず同じ
  // ページを繰り返し要求した。
  const usersCursorRef = useRef<string | null>(null);
  // 1541 #13: 1ページ目は { users, hasMore } 形式。旧形式 (配列) が
  // 返ってきた場合も読めるよう両対応する (配列時は 20 件で続きありと
  // みなす従来判定)。
  const firstUsers: any[] = Array.isArray(users) ? users : (users?.users ?? []);
  const usersHasMore = Array.isArray(users) ? users.length >= 20 : !!users?.hasMore;
  // SWR の users（1ページ目）＋追加分を合わせた表示用リスト。
  // 2026-12-13 連続スイープ 2341 #42: 描画時に id で dedup する
  // (1ページ目の再取得で追加分と重なっても二重表示しない)。
  const userList: any[] = [
    ...firstUsers,
    ...extraUsers.filter((u: any) => !firstUsers.some((f: any) => f.id === u.id)),
  ];
  // 2026-12-09 連続スイープ 1541 #10: 読み切りフラグ。loadMore で hasMore
  // が false になった後、ページ1の再取得（mutate・フォーカス再検証）で
  // hasMore が true に戻らないよう、検索・最新投稿で別々に保持する。
  const exhaustedSearchRef = useRef(false);
  const exhaustedPostsRef = useRef(false);
  useEffect(() => {
    setExtraSearchPosts([]);
    setHasMoreSearch(true);
    setMoreSearchError(false);
    exhaustedSearchRef.current = false;
    loadMoreSearchSeqRef.current++;
    searchCursorRef.current = null;
    setExtraUsers([]);
    setUsersExhausted(false);
    setMoreUsersError(false);
    loadMoreUsersSeqRef.current++;
    usersCursorRef.current = null;
    // 2026-12-13 連続スイープ 1541 #65: 検索語切替時に loadMore の
    // loading も戻す。世代を進めるだけだと finally が旧世代として
    // loading を戻さず、「もっと見る」が永久に固まっていた。
    setLoadingMoreSearch(false);
    setLoadingMoreUsers(false);
  }, [debouncedQ]);
  useEffect(() => {
    // 2026-12-09 連続スイープ 1541 #10: 読み切り後はページ1の再取得で
    // hasMore を true に戻さない（exhaustedRef が立っている間は false のまま）。
    if (searchPosts) {
      setHasMoreSearch(exhaustedSearchRef.current ? false : searchHasMore);
      // 2026-12-12 連続スイープ 2341 #35: 追加ページが無い間は
      // 1ページ目応答の生カーソルを保持する (追加後は loadMore 側で進める)。
      if (extraSearchPosts.length === 0 && !Array.isArray(searchPosts)) {
        searchCursorRef.current = searchPosts.nextCursor
          ? { cursor: searchPosts.nextCursor, cursorId: searchPosts.nextCursorId ?? null }
          : null;
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchPosts, extraSearchPosts.length]);
  useEffect(() => {
    // 2026-12-13 連続スイープ 2341 #42: 追加ページが無い間は
    // 1ページ目応答の nextCursor を保持する (投稿検索と同じ方式)。
    if (users && extraUsers.length === 0 && !Array.isArray(users)) {
      usersCursorRef.current = users.nextCursor ?? null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [users, extraUsers.length]);

  const loadMoreSearch = async () => {
    if (!debouncedQ.trim() || loadingMoreSearch || !hasMoreSearch) return;
    const all = [...searchItems, ...extraSearchPosts];
    const last = all[all.length - 1];
    // 2026-12-12 連続スイープ 2341 #35: サーバー返却カーソルを優先し、
    // 無い場合 (旧形式) だけ表示末尾行にフォールバックする。
    // 表示が0件でもカーソルがあれば前進できる。
    const cursor = searchCursorRef.current?.cursor ?? last?.createdAt;
    const cursorId = searchCursorRef.current?.cursorId ?? last?.id;
    if (!cursor) return;
    // 2026-11-29 連続スイープ 2341 #5: 世代を進め、応答時に世代が
    // 変わっていれば旧クエリへの混入として破棄する。
    const seq = ++loadMoreSearchSeqRef.current;
    setLoadingMoreSearch(true);
    setMoreSearchError(false);
    try {
      const data = await fetcher(`/api/posts?scope=search&q=${encodeURIComponent(debouncedQ)}&cursor=${encodeURIComponent(cursor)}${cursorId ? `&cursorId=${encodeURIComponent(cursorId)}` : ""}`);
      if (seq !== loadMoreSearchSeqRef.current) return;
      // 2026-12-12 連続スイープ 2341 #35: 次の生カーソルを保持する。
      searchCursorRef.current =
        data && !Array.isArray(data) && data.hasMore && data.nextCursor
          ? { cursor: data.nextCursor, cursorId: data.nextCursorId ?? null }
          : null;
      const list = Array.isArray(data) ? data : (data?.items ?? []);
      setExtraSearchPosts((prev) => {
        const existing = new Set([...searchItems, ...prev].map((p: any) => p.id));
        return [...prev, ...list.filter((p: any) => !existing.has(p.id))];
      });
      setHasMoreSearch(data?.hasMore ?? list.length >= 50);
      // 2026-12-09 連続スイープ 1541 #10: 読み切ったら exhausted を立て、
      // ページ1の再取得で hasMore が復活しないようにする。
      if ((data?.hasMore ?? list.length >= 50) === false) exhaustedSearchRef.current = true;
    } catch {
      if (seq === loadMoreSearchSeqRef.current) setMoreSearchError(true);
    } finally {
      if (seq === loadMoreSearchSeqRef.current) setLoadingMoreSearch(false);
    }
  };
  // 2026-12-12 日次 検索 #10: ユーザー欄の「もっと見る」。表示済み件数を
  // offset にして次の 20 件を取る（投稿の loadMoreSearch と同型の世代ガード）。
  const loadMoreUsers = async () => {
    if (!debouncedQ.trim() || loadingMoreUsers || usersExhausted) return;
    const shown = [...firstUsers, ...extraUsers];
    // 2026-12-13 連続スイープ 2341 #42: offset は表示件数ではなく
    // サーバー返却の nextCursor を使う (重複除去で表示が増えなくても
    // 前進する)。カーソルが無い旧形式応答だけ表示件数にフォールバック。
    const offset = usersCursorRef.current ?? String(shown.length);
    if (!usersCursorRef.current && shown.length < 20) return;
    const seq = ++loadMoreUsersSeqRef.current;
    setLoadingMoreUsers(true);
    setMoreUsersError(false);
    try {
      const data = await fetcher(`/api/users/search?q=${encodeURIComponent(debouncedQ)}&offset=${encodeURIComponent(offset)}`);
      if (seq !== loadMoreUsersSeqRef.current) return;
      if (data && !Array.isArray(data)) {
        usersCursorRef.current = data.hasMore ? data.nextCursor ?? null : null;
      }
      const list = Array.isArray(data) ? data : (data?.users ?? []);
      setExtraUsers((prev) => {
        const existing = new Set([...shown, ...prev].map((u: any) => u.id));
        return [...prev, ...list.filter((u: any) => !existing.has(u.id))];
      });
      // ページング付きの応答は hasMore を返す。配列で返ってきた場合（想定外）は
      // 20 件未満で読み切りとみなす。
      if (Array.isArray(data) ? list.length < 20 : (!data?.hasMore || list.length === 0)) setUsersExhausted(true);
    } catch {
      if (seq === loadMoreUsersSeqRef.current) setMoreUsersError(true);
    } finally {
      if (seq === loadMoreUsersSeqRef.current) setLoadingMoreUsers(false);
    }
  };
  // 2026-11-21 B8 #9: 429 等のエラー時は SWR の error を拾って再試行を出す
  // （従来は error を読まず、失敗時にスケルトンのまま止まっていた。
  // 429 時の自動リトライで制限を悪化させないよう shouldRetryOnError は切る）。
  const { data: posts, error: postsError, mutate } = useSWR(!hasQuery ? "/api/posts?scope=all" : null, fetcher, { shouldRetryOnError: false });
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
    exhaustedPostsRef.current = false;
    postsCursorRef.current = null;
    loadMorePostsSeqRef.current++;
    setLoadingMorePosts(false);
  }, [q]);
  // 2026-11-22 1541 #18: scope=all は { items, hasMore } を返す
  // (サーバー駆動の hasMore)。旧形式の配列のまま返る場合も両対応する。
  const postItems: any[] = Array.isArray(posts) ? posts : (posts?.items ?? []);
  useEffect(() => {
    // 2026-12-09 連続スイープ 1541 #10: 読み切り後はページ1の再取得で
    // hasMore を true に戻さない（exhaustedRef が立っている間は false のまま）。
    if (posts) setHasMorePosts(exhaustedPostsRef.current ? false : !Array.isArray(posts) ? !!posts.hasMore : posts.length >= 50);
    // 0741 #14: 1ページ目応答の生カーソルを保持する (検索と同じ方式)。
    // 追加取得済み (extraPosts あり) のときはページ1再取得で巻き戻さない。
    if (posts && !Array.isArray(posts) && extraPosts.length === 0) {
      postsCursorRef.current = posts.nextCursor
        ? { cursor: posts.nextCursor, cursorId: posts.nextCursorId ?? null }
        : null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [posts]);
  // 削除後の mutate() で先頭 50 件が再取得されたとき、追加分と重複する
  // 投稿を描画時に除く (検索側と同じく key の重複・二重表示を防ぐ)。
  const allPosts = [...postItems, ...extraPosts.filter((p: any) => !postItems.some((q: any) => q.id === p.id))];

  const loadMorePosts = async () => {
    if (loadingMorePosts || !hasMorePosts) return;
    const last = allPosts[allPosts.length - 1];
    // 0741 #14: サーバー返却の生カーソルを優先する (表示0件でも進める)。
    const cursor = postsCursorRef.current?.cursor ?? last?.createdAt;
    const cursorId = postsCursorRef.current?.cursorId ?? last?.id;
    if (!cursor) return;
    // 2026-11-29 連続スイープ 2341 #5: 世代を進め、応答時に世代が
    // 変わっていれば旧一覧への混入として破棄する。
    const seq = ++loadMorePostsSeqRef.current;
    setLoadingMorePosts(true);
    setMorePostsError(false);
    try {
      const data = await fetcher(`/api/posts?scope=all&cursor=${encodeURIComponent(cursor)}${cursorId ? `&cursorId=${encodeURIComponent(cursorId)}` : ""}`);
      if (seq !== loadMorePostsSeqRef.current) return;
      const list = Array.isArray(data) ? data : (data?.items ?? []);
      setExtraPosts((prev) => {
        const existing = new Set([...postItems, ...prev].map((p: any) => p.id));
        return [...prev, ...list.filter((p: any) => !existing.has(p.id))];
      });
      // 2026-11-22 1541 #18: scope=all はサーバー返却の hasMore を使う。
      setHasMorePosts(data && !Array.isArray(data) ? !!data.hasMore : list.length >= 50);
      // 0741 #14: 次の生カーソルを保持する (0件でも前進する)。
      postsCursorRef.current =
        data && !Array.isArray(data) && data.hasMore && data.nextCursor
          ? { cursor: data.nextCursor, cursorId: data.nextCursorId ?? null }
          : null;
      // 2026-12-09 連続スイープ 1541 #10: 読み切ったら exhausted を立て、
      // ページ1の再取得で hasMore が復活しないようにする。
      if ((data && !Array.isArray(data) ? !!data.hasMore : list.length >= 50) === false) exhaustedPostsRef.current = true;
    } catch {
      if (seq === loadMorePostsSeqRef.current) setMorePostsError(true);
    } finally {
      if (seq === loadMorePostsSeqRef.current) setLoadingMorePosts(false);
    }
  };
  // 2026-12-06 連続スイープ 0741 #7: 429 時に無限リトライしないよう
  // shouldRetryOnError: false を付ける (同ページの検索・フィードキーと同じ方式)。
  // 2026-12-11 連続スイープ 0741 #9: 429 等のエラー時は無言でセクションを
  // 消さず、ユーザー欄・投稿欄と同形でエラー文言＋再試行を出す。従来は
  // error を読んでおらず、制限中に「おすすめ／トレンドが無い」と誤解された。
  const { data: suggested, error: suggestedError, mutate: mutateSuggested } = useSWR(!hasQuery ? "/api/users/suggested?limit=5" : null, fetcher, { shouldRetryOnError: false });
  const { data: trendingData, error: trendingError, mutate: mutateTrending } = useSWR(!hasQuery ? "/api/trending/hashtags?limit=8" : null, fetcher, { shouldRetryOnError: false });
  const { data: savedData, error: savedError, mutate: mutateSaved } = useSWR(isLoggedIn ? "/api/me/saved-searches" : null, fetcher, { shouldRetryOnError: false });
  const savedSearches: any[] = savedData?.saved || [];
  // 2026-12-07 連続スイープ 2341 #23: 保存済み判定は内部の空白も潰して
  // 比較する（"a  b" と "a b"・全角スペース違いを同一視する。サーバー側と
  // 同じ正規化。\s には全角スペース U+3000 も含まれる）。
  // 2026-12-15 連続スイープ 0741 #22: 引用符内の空白は保持する
  // (サーバーと共有関数。"a  b" と "a b" は別検索として保存できる)。
  const normalizeQuery = normalizeSavedSearchQuery;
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
  const follow = async (username: string, wasRequested = false) => {
    if (followBusy) return;
    setFollowBusy(username);
    try {
      // 2026-12-10 連続スイープ 1541 #11: 送信直前にフォロー状態を確認する。
      // おすすめ一覧はフォロー済みを除外して作られるが、SWR キャッシュが
      // 陳腐化していると（プロフィール画面や別タブでフォロー済みの相手に）
      // 「フォロー」と表示されたままになる。フォロー API はトグルのため、
      // 確認なしに送ると意図せずフォロー解除になる。解除時は自動フレンド
      // シップ行と投稿通知（ベル）の購読も消え、再フォローしてもベルは
      // 戻らないため、誤解除そのものを防ぐ。既にフォロー中／申請中なら
      // 送らず、一覧を再取得して表示を直す。wasRequested が true の行は
      // 「申請中 (タップで取消)」の意図的な取消のため、申請中の確認は
      // 飛ばして POST する。
      const checkRes = await fetch(`/api/users/${username}`);
      if (checkRes.ok) {
        const checked = await checkRes.json().catch(() => ({}));
        if (checked.isFollowing) {
          await mutateSuggested();
          alert("すでにフォローしています");
          return;
        }
        if (checked.followRequested && !wasRequested) {
          await mutateSuggested();
          alert("フォロー申請中です");
          return;
        }
      } else {
        // 2026-12-10 連続スイープ 2341 #7: 事前確認の失敗時はトグルを
        // 送らない。従来はフォールスルーして確認なしに送っていたため、
        // 429・通信エラー時に 1541 #11 の誤解除ガードが消えていた。
        // 確認できないまま送ると、フォロー解除＋ベルの購読消失になる。
        alert("確認できませんでした。少し待ってください");
        return;
      }
      // 2026-12-13 連続スイープ 2341 #5: 表示状態から desired-state の
      // action を送る (申請中の行は取消 = unfollow、それ以外は follow)。
      // 従来は body なしのトグルだったため、事前確認と送信の間に
      // 別経路で状態が変わると意図と逆に反転した。
      const res = await fetch(`/api/users/${username}/follow`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: wasRequested ? "unfollow" : "follow" }),
      });
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        await mutateSuggested();
        // 直前確認と送信の間に別経路でフォローされた競合では、トグルが
        // 解除側に倒れる。応答の following を見て、解除になった場合は
        // 無言にせず明確に知らせる（ベルの購読も消えているため）。
        if (data.requested) {
          alert("フォロー申請を送りました");
        } else if (data.following === false) {
          alert(wasRequested ? "フォロー申請を取り消しました" : "フォローを外しました");
        }
      } else {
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
    // 2026-12-09 連続スイープ 0741 #7: 新しい検索の開始時に前回の回答・
    // 参照投稿を消す。消さないと再検索が失敗したときに古い回答がエラーと
    // 一緒に表示された。描画条件は `aiAnswer` / `aiPosts.length > 0` のため、
    // 空文字・空配列では「回答なし」表示は出ず、何も表示されない。
    setAiAnswer("");
    setAiPosts([]);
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
      <ExperiencePageHeader
        compact
        eyebrow="DISCOVER"
        title="話題を検索"
        description="ユーザー、投稿、トレンドを見つける。"
        icon={<Sparkles size={19} />}
      />
      <header className="sticky top-0 z-10 bg-primary/90 backdrop-blur-xl border-b border-app px-4 pt-3.5 pb-3 space-y-3">
        <div className="flex items-center gap-2">
          <input
            className="input flex-1"
            placeholder={aiMode ? "AIに質問する内容を入力..." : "ユーザー名・投稿を検索..."}
            value={q}
            onChange={(e) => { setQ(e.target.value); setAiQueried(false); }}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing && aiMode) runAiSearch(); }}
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
      {aiMode && hasQuery && (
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
          {userList.length === 0 ? (
            <div className="text-muted text-sm">見つかりませんでした</div>
          ) : (
            userList.map((u: any, i: number) => (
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
          {/* 2026-12-12 日次 検索 #10: ユーザー欄の「もっと見る」。
              2026-12-12 連続スイープ 1541 #13: 表示条件は件数ではなく
              1ページ目応答の hasMore（ちょうど20件で空振りしない）。
              追加分を読み切ったら usersExhausted で消す。 */}
          {userList.length > 0 && usersHasMore && !usersExhausted && (
            <button onClick={loadMoreUsers} disabled={loadingMoreUsers} className="w-full py-2 text-sm text-muted hover:text-primary disabled:opacity-50">
              {loadingMoreUsers ? "読み込み中…" : "もっと見る"}
            </button>
          )}
          {moreUsersError && <div className="text-sm text-red-400 text-center py-2">追加の読み込みに失敗しました</div>}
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
          {searchPosts && searchItems.length === 0 && extraSearchPosts.length === 0 && !hasMoreSearch && <div className="text-muted text-sm p-2">一致する投稿は見つかりませんでした</div>}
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

      {!q.trim() && savedError && (
        <div className="card modal-panel">
          <div className="text-sm text-red-400 p-2">
            保存した検索の読み込みに失敗しました <button onClick={() => mutateSaved()} className="underline">再試行</button>
          </div>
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

      {!q.trim() && trendingError && (
        <div className="card modal-panel">
          <div className="text-sm text-red-400 p-2">
            トレンドの読み込みに失敗しました <button onClick={() => mutateTrending()} className="underline">再試行</button>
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

      {!q.trim() && suggestedError && (
        <div className="card modal-panel">
          <div className="text-sm text-red-400 p-2">
            おすすめユーザーの読み込みに失敗しました <button onClick={() => mutateSuggested()} className="underline">再試行</button>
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
                <button onClick={() => follow(u.username, u.followRequested)} disabled={followBusy === u.username} className="btn-ghost border border-app text-xs shrink-0 disabled:opacity-50" title={u.followRequested ? "タップで申請を取り消します" : undefined}>{u.followRequested ? "申請中 (タップで取消)" : "フォロー"}</button>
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
          {/* 0741 #14: 表示0件でも未枯渇 (hasMore) なら次へ進めるよう出す。 */}
          {posts && hasMorePosts && (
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
