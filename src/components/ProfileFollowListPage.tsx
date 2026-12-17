"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import useSWR from "swr";
import { ArrowLeft, Search, UserPlus, UserCheck, Loader2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import Avatar from "@/components/Avatar";
import UserBadge from "@/components/UserBadge";
import LoadingScreen from "@/components/LoadingScreen";
import { EmptyState } from "@/components/SiteCraft";
import { normalizeHandle } from "@/lib/displayName";
import { useSession } from "next-auth/react";

type FollowListType = "followers" | "following";
// 2026-11-22 1541 #11: 失敗時に throw する。従来は fetch の reject 時に
// data が undefined のまま LoadingScreen が延々表示された。
// 2026-11-26 日次 Team C #23: 403 等のレスポンス本文の error をそのまま
// エラーとして保持する。従来はステータスだけの汎用文言で、鍵アカウントの
// 403 が通信エラーと区別できなかった。
const fetcher = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) {
    const data: any = await r.json().catch(() => null);
    // 2026-12-17 日次 #19: ステータスも保持し、404/403 では再試行を
    // 出さず戻る導線に切り替える (何度押しても同じ結果のため)。
    const err: any = new Error(data?.error || `読み込みに失敗しました (${r.status})`);
    err.status = r.status;
    throw err;
  }
  return r.json();
};

export default function ProfileFollowListPage({ type }: { type: FollowListType }) {
  const params = useParams();
  const username = params?.username as string;
  const [query, setQuery] = useState("");
  // 2026-11-26 日次 Team C #22: 検索はサーバー側 (?q=) に一本化する。
  // 従来のクライアント側フィルタは読み込み済み 50 件しか探せなかった。
  // 入力のたびに API を叩かないよう 300ms デバウンスする。
  const [debouncedQuery, setDebouncedQuery] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(query.trim()), 300);
    return () => clearTimeout(t);
  }, [query]);
  const qParam = debouncedQuery ? `&q=${encodeURIComponent(debouncedQuery)}` : "";
  // 2026-12-14 連続スイープ 2341 #5: SWR キーに閲覧者 ID を含める。
  // isFollowing・viewerId は閲覧者依存のため、切替直後に旧アカウント
  // のフォロー状態を表示・操作させない。
  const { data: session, status: sessionStatus } = useSession();
  const viewerKey = sessionStatus === "loading" ? null : ((session?.user as any)?.id as string | undefined) ?? "anon";
  // 2026-11-29 連続スイープ 2341 #3: keepPreviousData を付け、デバウンスで
  // SWR キーが変わっても前データを保つ。従来はキー変化のたびに data が
  // undefined になり `if (!data) return <LoadingScreen />` でページ全体
  // （検索 input を含む）がアンマウントされ、1文字打つたびにフォーカスが外れた。
  const { data, error, mutate } = useSWR(
    username && viewerKey ? [`/api/users/${username}/follows?type=${type}${qParam}`, viewerKey] : null,
    fetcher,
    { keepPreviousData: true, shouldRetryOnError: false }
  );
  // 2026-11-22 1541 #10: サーバー駆動のページング (50 件ずつ)。
  const [extraItems, setExtraItems] = useState<any[]>([]);
  // #5: 追加ページの所有 (対象, 種別, 検索語, 閲覧者) を記録し、切替
  // 直後の1描画でも旧追加分を出さない (effect のリセットは描画後)。
  const extraOwner = `${username ?? ""}:${type}:${debouncedQuery}:${viewerKey ?? ""}`;
  const [extraOwnerTag, setExtraOwnerTag] = useState(extraOwner);
  const visibleExtraItems = extraOwnerTag === extraOwner ? extraItems : [];
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const baseItems: any[] = Array.isArray(data?.items) ? data.items : [];
  // 2026-12-12 連続スイープ 1541 #15: 世代ガード。loadMore の飛行中に
  // 検索語・タブ・ユーザーが変わると、旧クエリの応答が新しい一覧へ
  // 混ざっていた (クリア effect は追加分を捨てるだけで、後から届く
  // 旧応答は止められなかった)。切替で世代を進め、古い世代の応答は
  // extraItems・hasMore・loadingMore のどれも触らない。
  const loadSeqRef = useRef(0);
  // 初回取得側: keepPreviousData で切替直後は旧 data が残るため、その
  // オブジェクトを記録し、hasMore 反映から除外する (新クエリの応答が
  // 届くまで旧 hasMore で「もっと見る」を出し入れしない)。
  const staleDataRef = useRef<any>(null);
  // 直前コミットの data。切替レンダーで data がこれと同じなら
  // keepPreviousData の旧データ、違えば新クエリのキャッシュ即時表示。
  const lastDataRef = useRef<any>(null);
  useEffect(() => {
    // タブ切替・ユーザー切替・検索語切替時は追加分を捨てる。
    loadSeqRef.current++;
    staleDataRef.current = data === lastDataRef.current ? data : null;
    setExtraItems([]);
    setExtraOwnerTag(extraOwner);
    setLoadingMore(false);
    setHasMore(true);
    // data は切替直前の旧データを記録するためだけに読む。
    // extraOwner は username/type/debouncedQuery/viewerKey から決まる。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [username, type, debouncedQuery, viewerKey]);
  useEffect(() => {
    if (data && data !== staleDataRef.current) setHasMore(!!(data as any).hasMore);
  }, [data]);
  // 上の2 effect の後に宣言し、切替レンダーでは直前コミットの値を保つ。
  useEffect(() => {
    lastDataRef.current = data;
  }, [data]);
  const loadMore = async () => {
    if (loadingMore || !hasMore) return;
    const all = [...baseItems, ...visibleExtraItems];
    const last = all[all.length - 1];
    if (!last?.followedAt) return;
    // 1541 #15: 開始時の世代を捕まえ、応答時に世代が変わっていれば
    // 旧クエリへの混入として破棄する。
    const seq = loadSeqRef.current;
    setLoadingMore(true);
    try {
      const page = await fetcher(
        `/api/users/${encodeURIComponent(username)}/follows?type=${type}${qParam}&cursor=${encodeURIComponent(new Date(last.followedAt).toISOString())}${last.followId ? `&cursorId=${encodeURIComponent(last.followId)}` : ""}`
      );
      if (seq !== loadSeqRef.current) return;
      const list: any[] = Array.isArray(page?.items) ? page.items : [];
      setExtraItems((prev) => {
        const existing = new Set([...baseItems, ...prev].map((i: any) => i.id));
        return [...prev, ...list.filter((i: any) => !existing.has(i.id))];
      });
      setHasMore(!!page?.hasMore);
    } catch {
      // 失敗時は hasMore を変えず、「もっと見る」を残して再試行できるようにする。
    } finally {
      // 1541 #15: 古い世代の完了で、新クエリ側の読み込み中表示を消さない。
      if (seq === loadSeqRef.current) setLoadingMore(false);
    }
  };

  // 2026-11-26 日次 Team C #22: 検索はサーバー側で済んでいるため、
  // クライアント側フィルタはしない (読み込み済み分だけの絞り込みに戻るため)。
  // 2026-12-12 連続スイープ 2341 #16: 境界ずれで先頭ページと追加ページが
  // 重なっても描画時に id で dedup する。
  const items = useMemo(() => {
    const seen = new Set<string>();
    return [...baseItems, ...visibleExtraItems].filter((i: any) => {
      if (seen.has(i.id)) return false;
      seen.add(i.id);
      return true;
    });
  }, [baseItems, visibleExtraItems]);

  if (error) {
    // 2026-12-17 日次 #19: 404 (存在しない) / 403 (鍵・ブロック等) は
    // 再試行しても変わらないため再試行を出さず、プロフィールへ戻る
    // 導線を出す (従来は再試行のみの行き止まりだった)。
    const status = (error as any)?.status;
    const noRetry = status === 404 || status === 403;
    return (
      <div className="flex-1 p-6 text-center text-muted">
        {error instanceof Error ? error.message : "フォロー一覧の読み込みに失敗しました"}
        {noRetry ? (
          <Link href={username ? `/profile/${encodeURIComponent(username)}` : "/home"} className="block mx-auto mt-2 text-sm text-[var(--accent)] hover:underline">プロフィールへ戻る</Link>
        ) : (
          <button onClick={() => mutate()} className="block mx-auto mt-2 text-sm text-[var(--accent)] hover:underline">再試行する</button>
        )}
      </div>
    );
  }
  if (!data) return <LoadingScreen />;
  // #5: keepPreviousData で旧閲覧者の data が残っている間は描画しない
  // (旧 isFollowing のボタン操作が新アカウントへ向くのを防ぐ)。
  const expectedViewerId = viewerKey === "anon" ? null : viewerKey;
  if ((data.viewerId ?? null) !== expectedViewerId) return <LoadingScreen />;
  if (data.error) {
    return (
      <div className="flex-1 p-6 text-center text-muted">
        {data.error}
        <Link href={username ? `/profile/${encodeURIComponent(username)}` : "/home"} className="block mx-auto mt-2 text-sm text-[var(--accent)] hover:underline">プロフィールへ戻る</Link>
      </div>
    );
  }

  const title = type === "following" ? "フォロー中" : "フォロワー";
  const followerCount = Number(data.user?._count?.followers ?? 0);
  const followingCount = Number(data.user?._count?.following ?? 0);

  return (
    <div className="flex-1 overflow-y-auto xc-follow-page">
      <div className="xc-follow-wrap">
        <header className="xc-follow-header">
          <div className="xc-follow-top">
            <Link href={`/profile/${data.user.username}`} className="xc-follow-back" aria-label="プロフィールへ戻る" title="プロフィールへ戻る">
              <ArrowLeft size={19} />
            </Link>
            <div className="min-w-0">
              <div className="xc-follow-title truncate">{data.user.displayName}</div>
              <div className="xc-follow-sub truncate">@{normalizeHandle(data.user.username)} · {title}</div>
            </div>
          </div>
          <nav className="xc-follow-tabs" aria-label="フォロー関係">
            <Link href={`/profile/${data.user.username}/followers`} className={type === "followers" ? "is-active" : ""}>
              フォロワー <span className="ml-1 text-xs opacity-70">{followerCount}</span>
            </Link>
            <Link href={`/profile/${data.user.username}/following`} className={type === "following" ? "is-active" : ""}>
              フォロー中 <span className="ml-1 text-xs opacity-70">{followingCount}</span>
            </Link>
          </nav>
        </header>

        <div className="relative mb-2">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted pointer-events-none" />
          <input
            className="input w-full pl-9 h-9 rounded-lg"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={`${title}を検索`}
            aria-label={`${title}を検索`}
          />
        </div>

        {items.length === 0 ? (
          <EmptyState
            art={query ? "🔍" : type === "followers" ? "🫂" : "🌱"}
            title={query ? "条件に一致するユーザーがいません" : type === "followers" ? "まだフォロワーはいません" : "まだフォロー中のユーザーはいません"}
            sub={query ? "別のキーワードで探してみてください。" : ""}
          />
        ) : (
          <div className="xc-follow-list">
            {items.map((item: any) => (
              <FollowUserRow
                key={`${viewerKey}:${item.id}`}
                item={item}
                viewerId={data.viewerId || null}
                onMutated={() => mutate()}
              />
            ))}
          </div>
        )}
        {/* 2026-11-26 日次 Team C #22: 検索中も「もっと見る」を残す。
            従来は !query 条件で消え、未読込ページへ進めなかった。 */}
        {hasMore && items.length > 0 && (
          <button onClick={loadMore} disabled={loadingMore} className="w-full py-2.5 text-sm text-muted hover:text-primary disabled:opacity-50">
            {loadingMore ? "読み込み中…" : "もっと見る"}
          </button>
        )}
      </div>
    </div>
  );
}

function FollowUserRow({ item, viewerId, onMutated }: { item: any; viewerId?: string | null; onMutated?: () => void }) {
  const [following, setFollowing] = useState(Boolean(item.isFollowing));
  // 2026-11-29 連続スイープ 1541 #11: 鍵アカへのフォロー申請中かどうか。
  // 一覧 API は isFollowing しか返さないため初期値はトグル応答で知る
  // (item.requested 等が付いていればそれを使う)。申請中は「申請中」と
  // 表示し、タップで申請取消になることが分かるようにする。
  const [requested, setRequested] = useState(Boolean(item.requested ?? item.isRequested ?? item.followRequested));
  const [busy, setBusy] = useState(false);
  // 2026-11-29 連続スイープ 1541 #35: 行 state を prop 更新に同期する。
  // 従来は useState の初期値きりで、SWR の再検証でフォロー状態が変わっても
  // 行は古いボタンラベルを保った。
  useEffect(() => {
    setFollowing(Boolean(item.isFollowing));
  }, [item.isFollowing]);
  useEffect(() => {
    setRequested(Boolean(item.requested ?? item.isRequested ?? item.followRequested));
  }, [item.requested, item.isRequested, item.followRequested]);
  // サイトの工夫 2026-11-26 Team A（再開）: 一覧内のフォロー成立時だけポップさせる。
  const [followPop, setFollowPop] = useState(false);

  const toggle = async (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (!viewerId || viewerId === item.id || busy) return;
    setBusy(true);
    const previous = following;
    const previousRequested = requested;
    // 申請中のタップは申請取消 (フォローにはならない) のため楽観更新しない。
    if (previousRequested) setRequested(false);
    else setFollowing(!previous);
    try {
      // 2026-12-13 連続スイープ 2341 #5: 表示状態から desired-state
      // を送る (申請中のタップは申請取消 = unfollow)。
      const res = await fetch(`/api/users/${encodeURIComponent(item.username)}/follow`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: previous || previousRequested ? "unfollow" : "follow" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "変更できませんでした");
      setFollowing(Boolean(data.following));
      // 2026-11-29 連続スイープ 1541 #11: 鍵アカは { following:false,
      // requested:true } が返る。従来は requested を読まずボタンが即
      // 「フォロー」に戻り、2回目のタップで申請が黙って取消された。
      setRequested(Boolean(data.requested));
      if (data.following) {
        setFollowPop(true);
        window.setTimeout(() => setFollowPop(false), 400);
      }
      // 2026-11-29 連続スイープ 1541 #12: 一覧を再取得してヘッダーの
      // フォロワー数／フォロー中件数を更新する。従来は行のローカル state
      // だけ更新し、件数がトグル前のままになった。
      onMutated?.();
    } catch (e) {
      // 2026-11-23 設定班 0741 #17: 失敗時は楽観更新を戻すだけでなく、
      // 理由を alert で出す。従来は無言で元に戻るだけだった。
      setFollowing(previous);
      setRequested(previousRequested);
      alert(e instanceof Error ? e.message : "フォローの変更に失敗しました");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="xc-follow-row">
      <Link href={`/profile/${item.username}`} className="xc-follow-row-link">
        <Avatar src={item.avatarUrl} name={item.displayName} size={40} />
        <div className="xc-follow-row-main">
          <div className="xc-follow-row-name inline-flex items-center gap-1.5 max-w-full">
            <span className="truncate">{item.displayName}</span>
            <UserBadge isVerified={item.isVerified} isAdmin={item.isAdmin} isPrivate={item.isPrivate} size={14} />
          </div>
          <div className="xc-follow-row-handle truncate">@{normalizeHandle(item.username)}</div>
          {item.bio && <div className="xc-follow-row-bio line-clamp-2 break-words" style={{ marginTop: 4 }}>{item.bio}</div>}
          <div className="xc-follow-row-meta" style={{ marginTop: 5 }}>
            投稿 {item._count?.posts || 0} · フォロー中 {item._count?.following || 0} · フォロワー {item._count?.followers || 0}
          </div>
        </div>
      </Link>
      {viewerId && viewerId !== item.id ? (
        <button
          type="button"
          onClick={toggle}
          className={`xc-follow-row-action ${following ? "is-following" : ""} ${followPop ? "craft-follow-pop" : ""}`}
          style={{ minHeight: 32 }}
          disabled={busy}
          title={following ? "フォローを外す" : requested ? "申請中 (タップで申請を取り消す)" : "フォローする"}
          aria-label={following ? `${item.displayName}のフォローを外す` : requested ? `${item.displayName}へのフォロー申請を取り消す` : `${item.displayName}をフォローする`}
        >
          {busy ? <Loader2 size={14} className="animate-spin" /> : following ? <UserCheck size={14} /> : <UserPlus size={14} />}
          <span>{following ? "フォロー中" : requested ? "申請中 (タップで取消)" : "フォロー"}</span>
        </button>
      ) : (
        <div className="xc-follow-row-stats">
          <div>{item.isPrivate ? "鍵" : "公開"}</div>
        </div>
      )}
    </div>
  );
}
