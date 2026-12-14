"use client";
import { useParams } from "next/navigation";
import { optimizedImageUrl, isAllowedPostImageUrl } from "@/lib/imagekitUrl";
import useSWR from "swr";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, ListPlus, UserPlus, X, Globe, Lock, ImagePlus, Pin } from "lucide-react";
import { compressImage } from "@/lib/upload";
import PostCard from "@/components/PostCard";
import Avatar from "@/components/Avatar";

// 2026-11-22 1541 #7: 失敗時に throw する。従来は {error} が空配列扱いになり、
  // TL取得失敗時に「メンバーの投稿はまだありません」と誤表示された。
const fetcher = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) {
    const err: any = new Error(`読み込みに失敗しました (${r.status})`);
    err.status = r.status;
    throw err;
  }
  return r.json();
};

// P2-3: リストのタイムライン (所有者のみ)。メンバーの投稿を時系列で表示し、
// 所有者はここでメンバーを追加・削除できる。
export default function ListTimelinePage() {
  const params = useParams();
  const id = params?.id as string;
  // 2026-11-22 2341 #16: メンバーは既定 50 件まで表示し、多い場合は
  // 「他 N 人を表示」で全件 (最大 500 件) に広げる。
  const [membersLimit, setMembersLimit] = useState(50);
  // 2026-12-07 blitz C2 (2341 #9): 429 時に無限リトライしないよう
  // shouldRetryOnError: false を付ける (探索ページの検索キーと同じ方式)。
  const { data: list, error: listError, mutate: mutateList } = useSWR(id ? `/api/lists/${id}?membersLimit=${membersLimit}` : null, fetcher, { shouldRetryOnError: false });
  // 2026-12-06 連続スイープ 0741 #7: 429 時に無限リトライしないよう
  // shouldRetryOnError: false を付ける (探索ページの検索キーと同じ方式)。
  const { data: posts, error: postsError, mutate: mutatePosts } = useSWR(id ? `/api/lists/${id}/timeline` : null, fetcher, { shouldRetryOnError: false });
  // 2026-11-21 B2 (daily #16): タイムラインは {items, hasMore,
  // nextCursor, nextCursorId} を返す。旧形式 (配列) も読める。
  const timelinePosts: any[] = Array.isArray(posts) ? posts : (posts?.items ?? []);
  // 2026-12-12 日次 #15: 空の理由に応じた文言。旧形式 (配列・
  // emptyReason 無し) のときは従来の文言にフォールバックする。
  // no_members は所有者にメンバー追加導線の文言を出す。
  const emptyReason: string | undefined = Array.isArray(posts) ? undefined : posts?.emptyReason;
  const emptyTimelineMessage =
    emptyReason === "no_members"
      ? list?.isMine
        ? "メンバーがまだいません。上の入力欄からメンバーを追加すると、その人の投稿がここに表示されます。"
        : "メンバーがまだいません"
      : emptyReason === "all_excluded"
        ? "メンバーの投稿は、ブロックまたはミュートしているため表示できません。"
        : emptyReason === "all_hidden"
          ? "メンバーの投稿は、「興味なし」に設定しているため表示できません。"
          : "メンバーの投稿はまだありません";
  const [timelineNext, setTimelineNext] = useState<{ cursor: string | null; cursorId: string | null } | null>(null);
  // 2026-12-13 連続スイープ 1541 #61: loadMore でカーソルを進めたら、
  // 追加ページが空 (extraPosts 0件) でもページ1再取得の effect が
  // カーソルを1ページ目へ巻き戻さないようにする。従来は空ページのたびに
  // 同じカーソルを無限に再要求していた。
  const timelineCursorAdvancedRef = useRef(false);
  const resetTimelineNext = () => {
    timelineCursorAdvancedRef.current = false;
    setTimelineNext(null);
  };
  // 2026-11-20 07:41 #9: タイムラインのページング。50 件ずつ「もっと見る」で
  // 追加する (複合カーソル。サーバー側は補充ループ付き)。
  const [extraPosts, setExtraPosts] = useState<any[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  // 2026-11-29 連続スイープ 1541 #44: 「もっと見る」の読込失敗表示用。
  const [moreError, setMoreError] = useState<string | null>(null);
  // 2026-11-29 連続スイープ 2341 #5: 「もっと見る」の世代ガード。id 切替で
  // 世代を進め、飛行中の旧リストの応答は破棄する（AbortController なしの
  // 世代チェックのみ。探索・タグページと同じ方式）。
  const loadMoreSeqRef = useRef(0);
  // 2026-12-09 連続スイープ 1541 #10: 読み切りフラグ。loadMore で hasMore
  // が false になった後、ページ1の再取得（mutate・フォーカス再検証）で
  // hasMore が true に戻らないよう、別 state で保持する。
  const exhaustedRef = useRef(false);
  // 2026-12-13 連続スイープ 2341 #43: タイムラインをリセットする
  // ときは飛行中の loadMore も無効化する (世代++＋loading 解除)。
  // 従来はメンバー増減・「興味なし」解除で追加ページだけ消していた
  // ため、飛行中の旧応答がリセット後に混入した。
  const invalidateLoadMore = () => {
    loadMoreSeqRef.current++;
    setLoadingMore(false);
    setMoreError(null);
  };
  useEffect(() => {
    setExtraPosts([]);
    setHasMore(true);
    resetTimelineNext();
    exhaustedRef.current = false;
    invalidateLoadMore();
    // 2026-12-06 連続スイープ 0741 #8: リスト切替時に前リストの状態を
    // 引き継がない。従来はメンバー上限・追加ボックス・編集フォームが残り、
    // B を開いた直後に A の上限 500 人分を読んだり、A の名前で B に追加したり、
    // A の名前の編集フォームが開いたままになった。
    setMembersLimit(50);
    setUsername("");
    setMemberSuggestions([]);
    setMemberSuggestOpen(false);
    setMemberSuggestError(null);
    setEditOpen(false);
    setEditName("");
    setEditDesc("");
  }, [id]);
  useEffect(() => {
    if (posts) {
      // 2026-12-09 連続スイープ 1541 #10: 読み切り後はページ1の再取得で
      // hasMore を true に戻さない（exhaustedRef が立っている間は false のまま）。
      setHasMore(exhaustedRef.current ? false : Array.isArray(posts) ? posts.length >= 50 : !!posts.hasMore);
      // 2026-12-09 連続スイープ 1541 #3: サーバー返却のカーソルは
      // 追加ページを読んだ後に上書きしない（先頭ページの再取得で
      // 1ページ目のカーソルに戻り、2ページ目以降が空振り・重複する）。
      // 追加ページが無いときだけページ1のカーソルを採用する。
      if (!Array.isArray(posts) && extraPosts.length === 0 && !timelineCursorAdvancedRef.current) setTimelineNext({ cursor: posts.nextCursor ?? null, cursorId: posts.nextCursorId ?? null });
    }
  }, [posts, extraPosts]);
  const loadMore = async () => {
    if (!id || loadingMore || !hasMore) return;
    const all = [...timelinePosts, ...extraPosts];
    const last = all[all.length - 1];
    // 2026-12-09 連続スイープ 1541 #3: カーソルは表示順の基準である
    // _sortAt（リポスト行はリポスト時刻）で作る。従来は last.createdAt
    //（元投稿の作成時刻）だったため、ページ末尾が古い投稿のリポスト行だと
    // 次ページのカーソルが1か月前に戻り、その間の投稿が丸ごと消えた。
    // 追加ページを読んだ後はサーバー返却の nextCursor／nextCursorId を
    // 使う（境界時刻の tie-break まで含む正しいカーソル）。
    // cursorId はサーバーと同じ "p:<投稿id>|r:<リポストid>" 符号化。
    // 2026-12-10 連続スイープ 1541 #10: 表示行が 0 件のときはサーバー返却
    // のカーソルを使う。従来は表示行の末尾から作るため last が undefined
    // になり if (!cursor) return で無言リターンし、「もっと見る」が死んで
    // いた。1ページ目の可視投稿が 0 件でも hasMore が true なら
    // timelineNext にはページ1応答の nextCursor が入っている（サーバーは
    // hasMore が true のとき nextCursor を必ず返す）。
    // 2026-12-13 連続スイープ 1541 #61: サーバー返却カーソルがあれば常に
    // それを優先する (追加ページが空でも進んだカーソルを使う)。
    const cursor = timelineNext?.cursor ?? last?._sortAt ?? last?.createdAt;
    const cursorId =
      timelineNext?.cursorId ?? (last ? `p:${last.id}|r:${last.repostId || ""}` : undefined);
    if (!cursor) return;
    // 2026-11-29 連続スイープ 2341 #5: 世代を進め、応答時に世代が
    // 変わっていれば旧リストへの混入として破棄する。
    const seq = ++loadMoreSeqRef.current;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const data = await fetcher(`/api/lists/${id}/timeline?cursor=${encodeURIComponent(cursor)}${cursorId ? `&cursorId=${encodeURIComponent(cursorId)}` : ""}`);
      if (seq !== loadMoreSeqRef.current) return;
      const list = Array.isArray(data) ? data : (data?.items ?? []);
      setExtraPosts((prev) => {
        const existing = new Set([...timelinePosts, ...prev].map((p: any) => p.id));
        return [...prev, ...list.filter((p: any) => !existing.has(p.id))];
      });
      setHasMore(Array.isArray(data) ? list.length >= 50 : !!data.hasMore);
      // 2026-12-09 連続スイープ 1541 #10: 読み切ったら exhausted を立て、
      // ページ1の再取得で hasMore が復活しないようにする。
      if (Array.isArray(data) ? list.length < 50 : !data.hasMore) exhaustedRef.current = true;
      if (!Array.isArray(data)) {
        timelineCursorAdvancedRef.current = true;
        setTimelineNext({ cursor: data.nextCursor ?? null, cursorId: data.nextCursorId ?? null });
      }
      // 2026-11-29 連続スイープ 1541 #44: catch でエラー state を立てる。
      // 従来は try/finally のみで、追加読込の失敗が無言だった (探索・
      // タグページは moreSearchError／morePostsError／moreError で表示する)。
    } catch {
      // 2026-12-13 連続スイープ 2341 #43: 世代が変わっていたら
      // 新しい読み込みの状態を触らない。
      if (seq === loadMoreSeqRef.current) setMoreError("追加の読み込みに失敗しました");
    } finally {
      if (seq === loadMoreSeqRef.current) setLoadingMore(false);
    }
  };
  // ホーム固定 (C-11)。固定中かどうかは /api/me/lists/pinned で見る。
  // 2026-12-06 連続スイープ 0741 #7: 429 時に無限リトライしないよう
  // shouldRetryOnError: false を付ける (タイムラインキーと同じ方式)。
  const { data: pinnedLists, mutate: mutatePinned } = useSWR("/api/me/lists/pinned", fetcher, { shouldRetryOnError: false });
  const isPinned = (Array.isArray(pinnedLists) ? pinnedLists : []).some((l: any) => l.id === id);
  // 2026-12-07 連続スイープ 2341 #33: ピン留めトグルの二重送信ガード。
  // addMember と同じ busy パターン（送信中はボタンを無効化）。
  const [pinBusy, setPinBusy] = useState(false);
  const togglePin = useCallback(async () => {
    if (pinBusy) return;
    setPinBusy(true);
    // 2026-11-29 連続スイープ 1541 #42: try/catch を付け、通信失敗を
    // 未処理 reject にせず setError で表示する。
    try {
      const res = await fetch(`/api/lists/${id}/pin`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pinned: !isPinned }),
      });
      if (res.ok) {
        await mutatePinned();
      } else {
        const data = await res.json().catch(() => ({}));
        setError(data.error || "固定に失敗しました");
      }
    } catch {
      setError("通信に失敗しました。もう一度お試しください");
    } finally {
      setPinBusy(false);
    }
  }, [id, isPinned, mutatePinned, pinBusy]);
  const [username, setUsername] = useState("");
  const [busy, setBusy] = useState(false);
  // 2026-12-08 連続スイープ 0741 #13: 公開切替の二重送信ガード
  // （addMember の busy と同じ方式）。
  const [publicBusy, setPublicBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 2026-11-28 日次 #16: 既存メンバーの再追加を知らせる表示（エラーではない）。
  const [notice, setNotice] = useState<string | null>(null);

  // 2026-11-28 日次 #14: メンバー追加のユーザー名オートコンプリート。
  // 従来は完全一致の手入力だけで、綴りを間違えると 404 になっていた。
  const [memberSuggestions, setMemberSuggestions] = useState<any[]>([]);
  const [memberSuggestOpen, setMemberSuggestOpen] = useState(false);
  // 2026-12-10 連続スイープ 1541 #12: サジェスト取得の失敗表示用。
  // 従来は !res.ok を握りつぶし、429 時に候補が無言で消えていた。
  const [memberSuggestError, setMemberSuggestError] = useState<string | null>(null);
  useEffect(() => {
    const term = username.trim().replace(/^@/, "");
    if (!term) {
      setMemberSuggestions([]);
      setMemberSuggestOpen(false);
      setMemberSuggestError(null);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        setMemberSuggestError(null);
        const res = await fetch(`/api/users/search?q=${encodeURIComponent(term)}`, { signal: controller.signal });
        if (!res.ok) {
          // 2026-12-10 連続スイープ 1541 #12: 失敗を握りつぶさない。
          // 探索のユーザー検索と user-search バケット（30回/分）を共有
          // するため 429 が起きうる。候補が無言で消えると「一致する人が
          // いない」と誤解されるため、小さな表示を出す。
          setMemberSuggestions([]);
          setMemberSuggestOpen(false);
          setMemberSuggestError(res.status === 429 ? "検索が混み合っています。少し待ってください" : "検索できませんでした。少し待ってください");
          return;
        }
        const data = await res.json();
        setMemberSuggestions(Array.isArray(data) ? data.slice(0, 5) : []);
        setMemberSuggestOpen(true);
      } catch (err) {
        // 2026-12-11 連続スイープ 1541 #6: 通信失敗を握りつぶさない。
        // AbortError は無視（入力中の中間リクエストのキャンセル）。
        // QuickSwitcher の 0741 #8 と同形。
        if ((err as any)?.name !== "AbortError") {
          setMemberSuggestions([]);
          setMemberSuggestOpen(false);
          setMemberSuggestError("検索できませんでした。通信を確認してください");
        }
      }
    }, 150);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [username]);

  // 2026-11-21 B2 (daily #14): リスト名・説明文の編集 (所有者のみ)。
  const [editOpen, setEditOpen] = useState(false);
  const [editName, setEditName] = useState("");
  const [editDesc, setEditDesc] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  useEffect(() => {
    if (list && !editOpen) {
      setEditName(list.name || "");
      setEditDesc(list.description || "");
    }
  }, [list, editOpen]);
  const saveListEdit = useCallback(async () => {
    if (!list) return;
    const name = editName.trim();
    if (!name) { setError("リスト名が必要です"); return; }
    setSavingEdit(true);
    setError(null);
    // 2026-11-29 連続スイープ 1541 #42: try/finally 化し、通信失敗でも
    // 保存ボタンが「保存中…」のまま固まらないようにする。
    try {
      const res = await fetch(`/api/lists/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, description: editDesc.trim() || null }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setError(data.error || "保存に失敗しました"); return; }
      setEditOpen(false);
      await mutateList();
    } catch {
      setError("保存に失敗しました。通信を確認してもう一度お試しください");
    } finally {
      setSavingEdit(false);
    }
  }, [id, list, editName, editDesc, mutateList]);

  const addMember = useCallback(async () => {
    const name = username.trim().replace(/^@/, "");
    if (!name || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    // 2026-11-29 連続スイープ 1541 #42: saveListEdit と同じく try/finally 化し、
    // 通信失敗でも追加ボタンが無効のまま固まらないようにする。
    try {
      const res = await fetch(`/api/lists/${id}/members`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: name }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "追加に失敗しました");
        return;
      }
      // 2026-11-28 日次 #16: 既存メンバーの再追加は 201 成功のままだが、
      // その旨を知らせる（無言の成功にしない）。
      if (data.alreadyMember) {
        setNotice("すでに追加されています");
        setUsername("");
        return;
      }
      setUsername("");
      await mutateList();
      await mutatePosts();
      // 2026-12-07 連続スイープ 2341 #29: 追加ページをクリアする。
      // 従来は1ページ目だけ再取得し、既に読んだ追加ページに新メンバーの
      // 古い投稿が出ないまま残っていた。
      invalidateLoadMore();
      setExtraPosts([]);
      setHasMore(true);
      // 2026-12-09 連続スイープ 1541 #10: 追加ページをクリアしたら
      // 読み切りフラグも戻す（新メンバーの投稿でまた読めるようになる）。
      exhaustedRef.current = false;
      resetTimelineNext();
    } catch {
      setError("追加に失敗しました。通信を確認してもう一度お試しください");
    } finally {
      setBusy(false);
    }
  }, [username, busy, id, mutateList, mutatePosts]);

  const removeMember = useCallback(async (userId: string) => {
    // 2026-11-21 B2 (daily #17): 誤タップ防止のため確認を出す
    // (リスト削除と同じく confirm ありにする)。
    if (!confirm("このメンバーをリストから外しますか?")) return;
    // 2026-11-29 連続スイープ 1541 #42: try/catch を付け、通信失敗を
    // 未処理 reject にせず setError で表示する。
    try {
      const res = await fetch(`/api/lists/${id}/members?userId=${encodeURIComponent(userId)}`, { method: "DELETE" });
      if (res.ok) {
        await mutateList();
        await mutatePosts();
        // 2026-12-07 連続スイープ 2341 #29: 追加ページをクリアする。
        // 従来は1ページ目だけ再取得し、既に読んだ追加ページに外した
        // メンバーの投稿が残り続けていた。
        invalidateLoadMore();
        setExtraPosts([]);
        setHasMore(true);
        // 2026-12-09 連続スイープ 1541 #10: 追加ページをクリアしたら
        // 読み切りフラグも戻す。
        exhaustedRef.current = false;
        resetTimelineNext();
      } else {
        const data = await res.json().catch(() => ({}));
        setError(data.error || "削除に失敗しました");
      }
    } catch {
      setError("通信に失敗しました。もう一度お試しください");
    }
  }, [id, mutateList, mutatePosts]);

  // 2026-12-12 日次 #15: all_hidden 時の「興味なし」解除導線。
  // feedHide の DELETE ?authorId= を表示中のメンバー全員分呼ぶ
  // (membersLimit 分まで。解除後に TL を取り直す)。
  const [unhiding, setUnhiding] = useState(false);
  const [unhideError, setUnhideError] = useState<string | null>(null);
  const unhideAllMembers = useCallback(async () => {
    const ids = (list?.members ?? []).map((m: any) => m.userId).filter(Boolean);
    if (ids.length === 0 || unhiding) return;
    setUnhiding(true);
    setUnhideError(null);
    try {
      // 2026-12-13 連続スイープ 1541 #67: 一括解除APIを1回呼ぶ。従来は
      // 最大500件の並行 DELETE で 30回/分制限に当たり、無言で部分解除に
      // なっていた。失敗したら件数と再試行を出す。
      const res = await fetch("/api/feed/hide", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ authorIds: ids }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setUnhideError(data.error || `「興味なし」の解除に失敗しました（${ids.length}人分）。もう一度お試しください`);
        return;
      }
      await mutatePosts();
      invalidateLoadMore();
      setExtraPosts([]);
      setHasMore(true);
      exhaustedRef.current = false;
      resetTimelineNext();
    } catch {
      setUnhideError(`「興味なし」の解除に失敗しました（${ids.length}人分）。通信を確認してもう一度お試しください`);
    } finally {
      setUnhiding(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list, mutatePosts, unhiding]);

  const togglePublic = useCallback(async () => {
    if (!list || publicBusy) return;
    // 2026-12-12 日次 #14: 公開→非公開にするとピンしている人のホームから
    // 外れるため、ピンしている人数を出して確認する。ピン側への通知は作らない
    // (通知種別の新設を避けるため)。
    if (list.isPublic && (list.pinCount ?? 0) > 0) {
      if (!confirm(`${list.pinCount}人がこのリストをピンしています。非公開にすると、ピンしている人のホームから外れます。非公開にしますか?`)) return;
    }
    setPublicBusy(true);
    // 2026-11-29 連続スイープ 1541 #42: try/catch を付け、通信失敗を
    // 未処理 reject にせず setError で表示する。
    try {
      const res = await fetch(`/api/lists/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isPublic: !list.isPublic }),
      });
      if (res.ok) await mutateList();
      else {
        const data = await res.json().catch(() => ({}));
        setError(data.error || "公開設定の変更に失敗しました");
      }
    } catch {
      setError("通信に失敗しました。もう一度お試しください");
    } finally {
      setPublicBusy(false);
    }
  }, [id, list, mutateList, publicBusy]);

  const pickBanner = useCallback(async (file: File) => {
    try {
      const url = await compressImage(file, 1600, 0.9, "posts");
      const res = await fetch(`/api/lists/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bannerUrl: url }),
      });
      if (res.ok) await mutateList();
      else {
        const data = await res.json().catch(() => ({}));
        setError(data.error || "バナーの変更に失敗しました");
      }
    } catch {
      setError("バナー画像のアップロードに失敗しました");
    }
  }, [id, mutateList]);

  const removeBanner = useCallback(async () => {
    // 2026-11-29 連続スイープ 1541 #42: try/catch を付け、通信失敗を
    // 未処理 reject にせず setError で表示する。
    try {
      const res = await fetch(`/api/lists/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bannerUrl: null }),
      });
      if (res.ok) await mutateList();
      else {
        const data = await res.json().catch(() => ({}));
        setError(data.error || "バナーの削除に失敗しました");
      }
    } catch {
      setError("通信に失敗しました。もう一度お試しください");
    }
  }, [id, mutateList]);

  // 2026-12-07 連続スイープ 2341 #5: fetcher は !r.ok で throw するため
  // list?.error 分岐は死コードだった。SWR の error を見て 404／429 等の
  // エラー表示を出す（削除・非公開化されたリストで再試行ループにならない）。
  if (listError) {
    const status = (listError as any)?.status;
    return (
      <div className="flex-1 overflow-y-auto p-6 max-w-5xl mx-auto w-full">
        <Link href="/home" className="text-muted hover:text-primary inline-flex items-center gap-1 text-sm"><ArrowLeft size={16} /> ホームに戻る</Link>
        <div className="mt-6 text-muted">{status === 404 ? "リストが見つかりません。削除されたか、非公開にされた可能性があります。" : "リストの読み込みに失敗しました"}</div>
        <button onClick={() => mutateList()} className="mt-2 text-sm text-[var(--accent)] hover:underline">再試行する</button>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto min-w-0">
      <div className="max-w-5xl mx-auto w-full">
        <header className="sticky top-0 bg-primary/90 backdrop-blur-xl border-b border-app z-10 px-4 py-3 flex items-center gap-3">
          <Link href="/home" className="text-muted hover:text-primary"><ArrowLeft size={20} /></Link>
          <ListPlus size={20} className="text-muted shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="font-bold truncate">{list?.name ?? "リスト"}</div>
            <div className="text-xs text-muted truncate">
              {/* 2026-11-23 設定班 0741 #12: メンバー数は API の総数 (memberCount)
                  を使う。従来は表示中の members.length を使っていたため、
                  51人以上のリストで「メンバー 50人」と出ていた。 */}
              {list?.description || `メンバー ${list?.memberCount ?? list?.members?.length ?? 0}人`}
              {list && (list.isPublic ? " · 公開リスト" : " · 非公開リスト")}
              {list?.owner && !list.isMine && ` · 作成者 @${list.owner.username}`}
            </div>
          </div>
          <button
            onClick={togglePin}
            disabled={pinBusy}
            className="text-muted hover:text-primary p-1.5 shrink-0 disabled:opacity-50"
            title={isPinned ? "ホームの固定を外す" : "ホームに固定する"}
            aria-label={isPinned ? "ホームの固定を外す" : "ホームに固定する"}
          >
            <Pin size={18} className={isPinned ? "text-[var(--accent)] fill-[var(--accent)]" : ""} />
          </button>
        </header>

        {list?.bannerUrl && isAllowedPostImageUrl(list.bannerUrl) && (
          <div className="relative h-32 md:h-40 overflow-hidden border-b border-app">
            <img loading="lazy" src={optimizedImageUrl(list.bannerUrl, 1200)} className="w-full h-full object-cover" alt="" />
          </div>
        )}
        {list?.isMine && (
          <section className="border-b border-app px-4 py-3 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={togglePublic}
              disabled={publicBusy}
              className="inline-flex items-center gap-1.5 text-sm px-3 py-1.5 rounded-full bg-tertiary hover:bg-tertiary/70 disabled:opacity-50"
              title={list.isPublic ? "非公開にする" : "公開する"}
            >
              {list.isPublic ? <Globe size={14} /> : <Lock size={14} />}
              {list.isPublic ? "公開リスト" : "非公開リスト"}
            </button>
            {/* 2026-12-12 日次 #14: 公開リストをピンしている人数を
                所有者に表示する (非公開化の影響が見えるように)。 */}
            {list.isPublic && (list.pinCount ?? 0) > 0 && (
              <span className="text-xs text-muted">{list.pinCount}人がこのリストをピンしています</span>
            )}
            <button
              type="button"
              onClick={() => setEditOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 text-sm px-3 py-1.5 rounded-full bg-tertiary hover:bg-tertiary/70"
            >
              名前・説明を編集
            </button>
            <label className="inline-flex items-center gap-1.5 text-sm px-3 py-1.5 rounded-full bg-tertiary hover:bg-tertiary/70 cursor-pointer">
              <ImagePlus size={14} /> バナー画像
              <input
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => { const f = e.target.files?.[0]; if (f) void pickBanner(f); e.target.value = ""; }}
              />
            </label>
            {list.bannerUrl && (
              <button type="button" onClick={removeBanner} className="text-sm text-muted hover:text-red-400">バナーを外す</button>
            )}
            <span className="text-xs text-muted">公開にすると、誰でもこのリストのタイムラインとメンバーを見られます。</span>
          </section>
        )}

        {list?.isMine && editOpen && (
          <section className="border-b border-app px-4 py-3 space-y-2">
            <input
              className="input w-full"
              placeholder="リスト名"
              value={editName}
              maxLength={50}
              onChange={(e) => setEditName(e.target.value)}
            />
            <textarea
              className="input w-full min-h-[64px]"
              placeholder="説明文 (200字まで)"
              value={editDesc}
              maxLength={200}
              onChange={(e) => setEditDesc(e.target.value)}
            />
            <div className="flex gap-2">
              <button onClick={saveListEdit} disabled={savingEdit || !editName.trim()} className="btn disabled:opacity-50">
                {savingEdit ? "保存中…" : "保存"}
              </button>
              <button onClick={() => setEditOpen(false)} className="text-sm text-muted hover:text-primary px-3 py-1.5">キャンセル</button>
            </div>
          </section>
        )}

        {list && (
          <section className="border-b border-app px-4 py-3">
            {list.isMine && (
              <div className="flex items-start gap-2 mb-2">
                <div className="relative flex-1">
                  <input
                    className="input w-full"
                    placeholder="@ユーザー名でメンバーを追加"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) addMember(); }}
                    onBlur={() => window.setTimeout(() => setMemberSuggestOpen(false), 150)}
                    onFocus={() => { if (memberSuggestions.length > 0) setMemberSuggestOpen(true); }}
                  />
                  {memberSuggestOpen && memberSuggestions.length > 0 && (
                    <div className="absolute left-0 right-0 top-full z-30 mt-1 overflow-hidden rounded-xl border border-app bg-primary shadow-xl">
                      {memberSuggestions.map((u: any) => (
                        <button
                          key={u.id}
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            setUsername(u.username);
                            setMemberSuggestions([]);
                            setMemberSuggestOpen(false);
                          }}
                          className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-secondary/50"
                        >
                          <Avatar src={u.avatarUrl} name={u.displayName} size={24} />
                          <span className="min-w-0 truncate">{u.displayName}</span>
                          <span className="text-xs text-muted truncate">@{u.username}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <button onClick={addMember} disabled={busy || !username.trim()} className="btn inline-flex items-center gap-1 disabled:opacity-50">
                  <UserPlus size={16} /> 追加
                </button>
              </div>
            )}
            {memberSuggestError && <div className="text-xs text-muted mb-2">{memberSuggestError}</div>}
            {error && <div className="text-sm text-red-400 mb-2">{error}</div>}
            {notice && <div className="text-sm text-muted mb-2">{notice}</div>}
            <div className="flex flex-wrap gap-2">
              {list.members?.map((m: any) => (
                <span key={m.userId} className="inline-flex items-center gap-1.5 pl-1 pr-2 py-1 rounded-full bg-tertiary text-sm">
                  <Avatar src={m.user?.avatarUrl} name={m.user?.displayName} size={20} />
                  <Link href={`/profile/${m.user?.username}`} className="hover:underline">@{m.user?.username}</Link>
                  {list.isMine && (
                    <button onClick={() => removeMember(m.userId)} className="text-muted hover:text-red-400" title="リストから外す" aria-label="リストから外す">
                      <X size={14} />
                    </button>
                  )}
                </span>
              ))}
              {/* 2026-11-28 日次 #15: 空リストの案内は所有者と閲覧者で分ける。
                  閲覧者には入力欄が無いため「上の入力欄から追加してください」は誤案内。 */}
              {list.members?.length === 0 && <div className="text-sm text-muted">{list.isMine ? "まだメンバーがいません。上の入力欄から追加してください。" : "まだメンバーがいません"}</div>}
              {/* 2026-11-29 連続スイープ 2341 S2: membersLimit が既に 500 の
                  ときはボタンを隠す（API 側がフィルタ後件数を返す修正と
                  別チームで並行。二重のガード）。従来は memberCount が
                  フィルタ前の総数のため、非所有者でボタンが永久に残った。 */}
              {(list.memberCount ?? list.members?.length ?? 0) > (list.members?.length ?? 0) && membersLimit < 500 && (
                <button onClick={() => setMembersLimit(500)} className="text-sm text-muted hover:text-primary px-2 py-1">
                  他 {(list.memberCount ?? 0) - (list.members?.length ?? 0)} 人を表示
                </button>
              )}
            </div>
          </section>
        )}

        {!posts && !postsError && <div className="p-8 text-center text-muted">読み込み中...</div>}
        {postsError && (
          <div className="p-8 text-center text-muted">
            投稿の読み込みに失敗しました
            <button onClick={() => mutatePosts()} className="block mx-auto mt-2 text-sm text-[var(--accent)] hover:underline">再試行する</button>
          </div>
        )}
        {posts && !postsError && timelinePosts.length === 0 && extraPosts.length === 0 && !hasMore && (
          <div className="p-8 text-center text-muted">
            <div>{emptyTimelineMessage}</div>
            {emptyReason === "all_hidden" && (
              <button onClick={unhideAllMembers} disabled={unhiding} className="mt-3 text-sm text-[var(--accent)] hover:underline disabled:opacity-50">
                {unhiding ? "解除中…" : "「興味なし」を解除して表示する"}
              </button>
            )}
            {unhideError && <div className="mt-2 text-sm text-red-400">{unhideError}</div>}
          </div>
        )}
        {/* 2026-11-29 連続スイープ 1541 #43: 描画時に id で dedup する。
            探索・タグページと同じ形。従来は素通しで、1ページ目の投稿削除後に
            mutatePosts() で詰まった分が追加分と重複表示された。 */}
        {[...timelinePosts, ...extraPosts.filter((p: any) => !timelinePosts.some((q: any) => q.id === p.id))].map((p: any, i: number) => (
          <PostCard key={p.id} post={p} onDelete={() => mutatePosts()} index={i} />
        ))}
        {moreError && <div className="py-3 text-center text-sm text-red-400">{moreError}</div>}
        {posts && hasMore && (
          <button onClick={loadMore} disabled={loadingMore} className="w-full py-3 text-sm text-muted hover:text-primary disabled:opacity-50">
            {loadingMore ? "読み込み中…" : "もっと見る"}
          </button>
        )}
      </div>
    </div>
  );
}
