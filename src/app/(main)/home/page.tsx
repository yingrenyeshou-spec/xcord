"use client";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import Link from "next/link";
import { Sparkles, RefreshCw, Pin, TrendingUp, Hash, Clapperboard, MoreHorizontal, Users, X, BookOpen, ArrowUp } from "lucide-react";
import PostComposer from "@/components/PostComposer";
import ExperiencePageHeader from "@/components/ExperiencePageHeader";
import PostCard from "@/components/PostCard";
import StoriesBar from "@/components/StoriesBar";
import BdrStrip from "@/components/BdrStrip";
import { getSocket } from "@/lib/socket";
import Avatar from "@/components/Avatar";
import { EmptyState } from "@/components/SiteCraft";
import UserBadge from "@/components/UserBadge";
import { useScrollMemory } from "@/hooks/useScrollMemory";
import { useSession } from "next-auth/react";

// API がエラーを返したときは undefined を返す (401 時の .map クラッシュを
// 防ぐ)。呼び出し側は undefined を失敗として扱うこと。
// 03:41 #1: フィード取得の失敗は undefined で返し、呼び出し側で既存の
// 一覧を維持する (空配列にするとタイムラインが丸ごと消える)。
const fetcher = (url: string) => fetch(url).then((r) => (r.ok ? r.json() : undefined));

// 2026-12-15 再修正: 先頭ページ取得が 429 (30回/分) / 5xx で失敗すると
// タイムラインが古いまま・空のまま止まっていたため、短い間隔で
// 最大2回まで自動で取り直す (それでも駄目なら従来どおりエラー表示)。
const fetcherRetry = async (url: string) => {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(url);
      if (r.ok) return r.json();
      if (r.status !== 429 && r.status < 500) return undefined;
    } catch {
      // 通信失敗も同じく取り直す
    }
    if (attempt < 2) await new Promise((res) => window.setTimeout(res, 1500 * (attempt + 1)));
  }
  return undefined;
};

// 2026-12-14 連続スイープ 1941 #11: 補助フィルタ (ミュート／ブロック・
// feedHide・ミュートワード・センシティブ設定) 用の厳密 fetcher。
// 従来は非OKで undefined を返し SWR は成功扱いのため再試行せず、
// 未取得＝空集合としてライブ判定が fail-open になっていた (429/500 や
// 取得完了前に届いた post:new でブロック相手の投稿が挿入された)。
// こちらは throw して SWR のエラー再試行に乗せ、取得できるまで
// ライブ挿入を保留する (fail-closed)。
const fetcherStrict = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
};
const auxSWRConfig = { shouldRetryOnError: true, errorRetryInterval: 5000, errorRetryCount: 12 };

// 2026-12-11 連続スイープ 0341 #5: scope=ids での 1 件再取得。戻り値 null は
// 通信失敗・429・5xx 等の一時的な失敗 (呼び出し側は fail-open で行を残す)。
// 403/404・空配列は「見えなくなった」として扱う (visible: false)。
async function refetchSinglePost(postId: string): Promise<{ visible: boolean; post?: any } | null> {
  let res: Response;
  try {
    res = await fetch(`/api/posts?scope=ids&ids=${encodeURIComponent(postId)}`);
  } catch {
    return null;
  }
  if (!res.ok) {
    if (res.status === 403 || res.status === 404) return { visible: false };
    return null;
  }
  const data = await res.json().catch(() => undefined);
  if (!Array.isArray(data)) return null;
  return data.length > 0 ? { visible: true, post: data[0] } : { visible: false };
}
const PAGE_SIZE = 50;

// 2026-12-14 home/posts: 同じ投稿が素の行とリポスト行 (または別人の
// リポスト行同士) で2行並ぶ重複の防止。API は1レスポンス内では投稿 id
// で畳む (mergeFeedPosts / dedupeIntoCollected) が、ページをまたぐと
// 畳まれない: リポスト行はリポスト時刻で先頭ページ、素の行は投稿時刻で
// 後続ページに出るため、loadMore で同じ投稿が再登場していた。クライアント
// 側の全挿入経路 (先頭ページ・追加ページ・refresh 合流・保留合流) で
// 投稿 id 単位に畳み、リポスト行を優先する (API と同じ規則。先に素の行が
// あって後からリポスト行が来たらその場で置き換える)。
function dedupeFeedRows(rows: any[]): any[] {
  const out: any[] = [];
  const indexById = new Map<string, number>();
  for (const row of rows) {
    if (!row?.id) continue;
    const idx = indexById.get(row.id);
    if (idx === undefined) {
      indexById.set(row.id, out.length);
      out.push(row);
    } else if (row.repostId && !out[idx].repostId) {
      out[idx] = row;
    }
  }
  return out;
}

export default function HomePage() {
  // ホーム (時系列・全投稿) タブは廃止。「おすすめ」(重み付きランキング) /
  // 「フォロー中」 (時系列) の2タブ (本家Xと同じ)。
  // 「親しい友達」 (close 限定) はタブから外し、末尾の「…」メニューへ
  // 移した (2026-11-27 AI-UI第3波 3-4: scope=close の切替ロジックは維持)。
  // 既定はおすすめ。ピン留めリストも同じ「…」メニューから選ぶ
  // (2026-11-27 AI-UI第2波 2-5: Xは2タブで、リストがタブとして
  // 増え続けるのをやめる。scope は list:<id> のまま)。
  const [scope, setScope] = useState<string>("recommended");
  // 2026-12-16 連続スイープ 0341 #20: 厳密fetcherでエラー再試行に乗せる
  // (従来は非OKでundefinedを返しSWR成功扱いで「読み込み中…」のまま固まった)。
  const { data: pinnedListsData, error: pinnedListsError, mutate: mutatePinnedLists } = useSWR<any[]>("/api/me/lists/pinned", fetcherStrict, auxSWRConfig);
  // 2026-11-23 日次 #6: ピン留めリストの取得失敗時 (401/通信失敗) に
  // メニューの一覧が無言で消えないよう、前回取得できた値を残す.
  const [pinnedListsKept, setPinnedListsKept] = useState<any[] | undefined>(undefined);
  useEffect(() => {
    if (Array.isArray(pinnedListsData)) setPinnedListsKept(pinnedListsData);
  }, [pinnedListsData]);
  const pinnedLists = pinnedListsData ?? pinnedListsKept;
  const activeList = (Array.isArray(pinnedLists) ? pinnedLists : []).find((l: any) => scope === `list:${l.id}`);
  // 2026-11-28 日次 #18: ピン留めリストメニューから固定解除できるようにする。
  // 従来はメニューに「開く」しか無く、解除はリスト詳細ページのピン釦だけだった。
  const unpinList = useCallback(async (listId: string) => {
    // 0341 #20: 解除失敗を無言にしない (通信例外の未処理rejectも防ぐ)。
    try {
      const res = await fetch(`/api/lists/${listId}/pin`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pinned: false }),
      });
      if (res.ok) {
        await mutatePinnedLists();
        if (scope === `list:${listId}`) setScope("recommended");
      } else {
        const data = await res.json().catch(() => ({}));
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: data?.error || "固定を外せませんでした", kind: "discord" } }));
      }
    } catch {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "固定を外せませんでした。通信状態を確認してください", kind: "discord" } }));
    }
  }, [mutatePinnedLists, scope]);
  const [listsMenuOpen, setListsMenuOpen] = useState(false);
  // 2026-12-16 連続スイープ 0341 #18: 「…」メニューは document の
  // 外側クリック＋Escで閉じる。従来の fixed inset-0 オーバーレイは
  // header の backdrop-blur が包含ブロックになり、タイムライン側の
  // クリックを受け取れなかった。
  const listsMenuRef = useRef<HTMLDivElement>(null);
  const listsMenuButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!listsMenuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (listsMenuRef.current?.contains(target)) return;
      if (listsMenuButtonRef.current?.contains(target)) return;
      setListsMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setListsMenuOpen(false);
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [listsMenuOpen]);
  const [posts, setPosts] = useState<any[] | null>(null);
  const [feedError, setFeedError] = useState(false);
  // ミュートワード：含む投稿をタイムラインから隠す（引用元も対象）。
  const { data: mutedWordsData, mutate: mutateMutedWords } = useSWR("/api/me/muted-words", fetcherStrict, auxSWRConfig);
  const mutedWords: string[] = useMemo(
    () => (mutedWordsData?.words || []).map((w: any) => w.word),
    [mutedWordsData]
  );
  // 03:41 #6/#7: 新着ピルの除外とセンシティブ非表示の判定に使う。
  // /api/me/blocks はミュート・ブロックした相手、/api/feed/hide は
  // 「興味なし」にした投稿・作者、/api/me はセンシティブ表示設定を返す。
  // SWR のキーは他画面・PostCard と共有されるため取得は増えない。
  const { data: blocksData, mutate: mutateBlocks } = useSWR("/api/me/blocks", fetcherStrict, auxSWRConfig);
  const { data: feedHideData, mutate: mutateFeedHide } = useSWR("/api/feed/hide", fetcherStrict, auxSWRConfig);
  const { data: meData, mutate: mutateMe } = useSWR("/api/me", fetcherStrict, auxSWRConfig);
  // 1941 #11: 補助フィルタが全て取得できたか。1つでも未取得・失敗の
  // 間はライブ挿入を保留する (REST の一覧はサーバー側で除外済みの
  // ため表示してよい。ソケット配信は閲覧者中立で未フィルタのため)。
  const auxReady =
    Array.isArray(mutedWordsData?.words) &&
    !!blocksData && typeof blocksData === "object" &&
    (Array.isArray(blocksData.mutedIds) || Array.isArray(blocksData.muted)) &&
    Array.isArray(feedHideData) &&
    !!meData && typeof meData === "object" && !!meData.id;
  const auxReadyRef = useRef(false);
  useEffect(() => {
    auxReadyRef.current = auxReady;
  }, [auxReady]);
  // 1941 #11: 同じ SWR キーを共有する他コンポーネント (PostCard 等) の
  // 通常 fetcher が先に失敗して undefined をキャッシュすると、こちらは
  // エラーにならず SWR 再試行も走らない。その場合に備え、未取得の間は
  // 5秒ごとに明示的に再取得する。2026-12-15: 24回で打ち切ると
  // 補助APIが一時的に落ちただけで他人の新着が二度とライブ反映
  // されなくなるため、打ち切らず24回目以降は30秒間隔で続ける。
  const auxRetryRef = useRef(0);
  useEffect(() => {
    if (auxReady) {
      auxRetryRef.current = 0;
      return;
    }
    const t = window.setTimeout(() => {
      auxRetryRef.current += 1;
      if (!Array.isArray(mutedWordsData?.words)) void mutateMutedWords().catch(() => {});
      if (!blocksData) void mutateBlocks().catch(() => {});
      if (!Array.isArray(feedHideData)) void mutateFeedHide().catch(() => {});
      if (!meData?.id) void mutateMe().catch(() => {});
    }, auxRetryRef.current >= 24 ? 30000 : 5000);
    return () => window.clearTimeout(t);
  }, [auxReady, mutedWordsData, blocksData, feedHideData, meData, mutateMutedWords, mutateBlocks, mutateFeedHide, mutateMe]);
  const sensitiveVisibility = ["show", "blur", "hide"].includes(meData?.sensitiveVisibility) ? meData.sensitiveVisibility : "blur";
  const visiblePosts = useMemo(() => {
    if (!posts || mutedWords.length === 0) return posts;
    const lower = mutedWords.map((w) => w.toLowerCase());
    return posts.filter((p) => {
      // 2026-12-15: 自分の投稿はミュートワードで隠さない。
      if (meData?.id && p.author?.id === meData.id && !p.repostedBy) return true;
      // 11:41 #2: 投票の質問文・選択肢もミュート対象にする。
      const pollText = p.poll
        ? `${p.poll.question || ""} ${(p.poll.options || []).map((o: any) => o.label || "").join(" ")}`
        : "";
      const text = `${p.content || ""} ${p.quotePost?.content || ""} ${pollText}`.toLowerCase();
      return !lower.some((w) => w && text.includes(w));
    });
  }, [posts, mutedWords, meData?.id]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [cursorId, setCursorId] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const { data: session } = useSession();
  const [livePostId, setLivePostId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  // 2026-12-12 連続スイープ 1941 #7: loadMore 失敗後の再試行抑止期限と
  // 期限後の再試行タイマー。失敗時はカーソルが進まず loadingMore が
  // 戻るため、observer の張り直しで即再発火してトースト/API を連打
  // していた。10秒抑止し、期限後にセンチネルがまだ近ければ1回だけ
  // 再試行する (スクロールし直さなくても復旧できるように)。
  const loadMoreRetryAfterRef = useRef(0);
  const loadMoreRetryTimerRef = useRef<number | null>(null);
  const loadMoreRef = useRef<(() => Promise<void>) | null>(null);
  // 2026-12-14 連続スイープ 1941 #22: 描画される行が増えないページ
  // (センシティブ「表示しない」・ミュートワードで全件隠れる等) が
  // 続くとセンチネルが画面内に残り、次ページを自動で読み続けて
  // フィード API の上限 (30回/分) に当たっていた。描画増分ゼロの
  // ページが2回続いたら自動読み込みを止め、手動ボタンに切り替える。
  const [autoLoadPaused, setAutoLoadPaused] = useState(false);
  const autoLoadNoRenderStreakRef = useRef(0);
  // 新着ポストのお知らせピル：post:new で来た未表示の投稿の件数。
  const [newCount, setNewCount] = useState(0);
  // 先頭ページ読み込みの通し番号。タブ切替で先頭ページを読み直すたびに
  // 増え、古いタブの fetch が遅れて返っても、その結果は破棄する
  // (解決時に現在の番号と照合する)。AbortController ではなく番号で
  // 守るのは、fetchFirstPage が共有の fetcher 経由で signal を
  // 受け取れないため。
  const requestIdRef = useRef(0);
  // 表示済み判定用の id 集合（返信・自分の投稿・重複は数えない）。
  const postIdsRef = useRef<Set<string>>(new Set());
  // 2026-12-07 日次 #2: このタブで投稿した投稿のキー集合。PostComposer /
  // モーダル / リポストの onPosted → prependPost で記録し、ソケットの
  // post:new のエコー (別端末・別タブの自分の投稿はここに無い) と区別する。
  // キーは postIdsRef と同じ形 (リポスト行は `rp-${repostId}`、素は id)。
  // 500 件を超えたら古いものから捨てる (無限に増やさない)。
  const ownPostedKeysRef = useRef<Set<string>>(new Set());
  // 2026-12-07 日次 #3: アクティブなリストのメンバー id 集合。ピン留め
  // リスト取得時にはメンバーを持たないため、リストタブに入ったときに
  // /api/lists/[id]?membersLimit=500 で取得する (最大 500 人まで)。
  // loaded が false の間はメンバー判定ができないため prependPost / onNew
  // はリストタブで通さない (取得失敗時も同じ。refresh で一覧は出る)。
  const listMemberIdsRef = useRef<Set<string>>(new Set());
  const listMembersLoadedRef = useRef(false);
  // 2026-12-09 19:41 #3: メンバー取得の再試行タイマー。取得失敗時に
  // 数秒後の再試行を予約する。スコープ切替時に解除する。
  const listMembersRetryRef = useRef<number | null>(null);
  // 2026-12-09 19:41 #3: 今どのリストのメンバーを取得中か。別リストへ
  // 移ったあとに古い取得が返っても、集合を上書きしないための識別子。
  const listMembersListIdRef = useRef<string | null>(null);
  // 2026-12-09 19:41 #3: メンバー総数が 500 件超の場合、API の上限で
  // 501 人目以降は取得できない (memberCount で分かる)。その場合は
  // 501 人目以降のメンバーの新着はライブで届かない (REST の一覧表示は
  // 出る)。ライブ判定を緩めると非メンバーの投稿が入るため、緩めない。
  const listMembersTruncatedRef = useRef(false);
  // 2026-12-09 19:41 #3: リストのメンバー一覧を取得する。fetcher は
  // HTTP エラー時に reject せず undefined を返すため、undefined /
  // members 非配列は取得失敗として扱い、空集合で loaded=true にしない
  // (429 時に空集合で loaded になり、そのタブ滞在中ライブ更新が
  // 止まっていた)。失敗時は 5 秒後に再試行する (最大 5 回)。
  const fetchListMembers = useCallback((listId: string, attempt = 0) => {
    if (listMembersRetryRef.current !== null) {
      window.clearTimeout(listMembersRetryRef.current);
      listMembersRetryRef.current = null;
    }
    fetcher(`/api/lists/${encodeURIComponent(listId)}?membersLimit=500`)
      .then((data: any) => {
        if (listMembersListIdRef.current !== listId) return;
        if (!data || !Array.isArray(data.members)) {
          if (attempt < 5) {
            listMembersRetryRef.current = window.setTimeout(
              () => fetchListMembers(listId, attempt + 1),
              5000
            );
          }
          return;
        }
        const ids = new Set<string>(
          data.members.map((m: any) => m?.user?.id || m?.userId).filter(Boolean)
        );
        listMemberIdsRef.current = ids;
        listMembersTruncatedRef.current =
          typeof data.memberCount === "number" && data.memberCount > ids.size;
        listMembersLoadedRef.current = true;
      })
      .catch(() => {
        if (listMembersListIdRef.current !== listId) return;
        if (attempt < 5) {
          listMembersRetryRef.current = window.setTimeout(
            () => fetchListMembers(listId, attempt + 1),
            5000
          );
        }
      });
  }, []);
  useEffect(() => {
    if (!scope.startsWith("list:")) {
      listMemberIdsRef.current = new Set();
      listMembersLoadedRef.current = false;
      listMembersTruncatedRef.current = false;
      listMembersListIdRef.current = null;
      return;
    }
    const listId = scope.slice(5);
    listMemberIdsRef.current = new Set();
    listMembersLoadedRef.current = false;
    listMembersTruncatedRef.current = false;
    listMembersListIdRef.current = listId;
    fetchListMembers(listId);
    return () => {
      listMembersListIdRef.current = null;
      if (listMembersRetryRef.current !== null) {
        window.clearTimeout(listMembersRetryRef.current);
        listMembersRetryRef.current = null;
      }
    };
  }, [scope, fetchListMembers]);
  // 2026-11-24 19:41 #6: 初回読込中に post:new で数えた投稿のキー集合。
  // postIdsRef は posts の useEffect で同期されるため、読込完了時点では
  // まだ空 (古いタブの値) で照合に使えない。数えた時点でキーをここに
  // 残し、先頭ページの読込完了時に重複分だけ newCount から引く。
  const pendingNewIdsRef = useRef<Set<string>>(new Set());
  // 2026-12-13 連続スイープ 0341 #8: 新着ピルに数えた投稿のキー集合。
  // 従来は件数 (newCount) だけを増やす一方で、数えた投稿が削除・限定化
  // されても減らなかった。キー (素は id、リポスト行は `rp-${repostId}`)
  // ごとに投稿 id・作者・リポスターを控え、newCount は常にこの集合の
  // サイズと一致させる (countNewPost / dropNewPillKeys / resetNewPill
  // 経由でのみ変える)。同じキーの二重カウントもここで弾く。
  const newPillKeysRef = useRef(new Map<string, { postId: string; authorId?: string; reposterId?: string }>());
  const countNewPost = useCallback(
    (key: string, entry: { postId: string; authorId?: string; reposterId?: string }) => {
      if (newPillKeysRef.current.has(key)) return;
      newPillKeysRef.current.set(key, entry);
      setNewCount(newPillKeysRef.current.size);
    },
    []
  );
  const dropNewPillKeys = useCallback(
    (shouldDrop: (key: string, entry: { postId: string; authorId?: string; reposterId?: string }) => boolean) => {
      let changed = false;
      newPillKeysRef.current.forEach((entry, key) => {
        if (shouldDrop(key, entry)) {
          newPillKeysRef.current.delete(key);
          changed = true;
        }
      });
      if (changed) setNewCount(newPillKeysRef.current.size);
    },
    []
  );
  const resetNewPill = useCallback(
    (keep?: Map<string, { postId: string; authorId?: string; reposterId?: string }>) => {
      newPillKeysRef.current = keep ?? new Map();
      setNewCount(newPillKeysRef.current.size);
    },
    []
  );
  // 2026-12-13 連続スイープ 0341 #6: refresh / loadMore の所有者。
  // finally でフラグを解除してよいのは、そのフラグを立てた処理自身だけ
  // (タブ切替後に遅れて終わった旧タブの処理が、新タブで始まった処理の
  // フラグを消して二重実行を許すのを防ぐ)。
  const refreshOwnerRef = useRef(0);
  const loadMoreOwnerRef = useRef(0);
  // 2026-12-13 連続スイープ 1941 #11: refresh／先頭ページ読込の最中は
  // loadMore を始めない。refresh 開始後に始まった loadMore は進んだ後の
  // requestId を捕捉するため無効化されず、旧カーソルのページを新一覧に
  // 継ぎ足して中間の欠落を作っていた。state の refreshing は再描画まで
  // 遅れるため、開始時に同期で立てる ref で判定する (所有者番号付き)。
  const refreshingRef = useRef(0);
  const firstPageLoadingRef = useRef(0);
  // 1941 #4: loadMore 取得中かどうか (件数・投票のライブ更新を
  // スナップショット合流用に控える判定に使う)。
  const loadMoreActiveRef = useRef(false);
  // 2026-12-13 連続スイープ 1941 #22: 先頭ページ読込中 (posts が null) に
  // prependPost された自分の投稿の保留キュー。従来は own キーだけ記録
  // して挿入を捨て、ソケットエコーも弾かれて表示もピルも出なかった。
  // 一覧が入った時点で先頭へ合流させる (スコープが変わっていたら捨てる)。
  const pendingPrependRef = useRef<{ scope: string; post: any }[]>([]);
  // 2026-12-13 連続スイープ 1941 #26: 削除／限定化イベントを受けた投稿
  // id の墓標 (id → 時刻)。フォロー確認の非同期待ち中に削除・限定化
  // された投稿は行が無いためイベントが残らず、確認完了後に挿入されて
  // 復活していた。確認完了時に墓標と照合する。復元・再公開を永久に
  // 弾かないよう 60 秒で失効させる。
  const tombstoneRef = useRef(new Map<string, number>());
  // 2026-12-14 連続スイープ 1941 #4/#10: ライブで受けた編集・いいね等の
  // 最新行 (postId → {at, row}) と、解除されたリポスト id の墓標。
  // スナップショット (初回／refresh／loadMore) の取得開始後に届いた分は
  // スナップショット側が古いため、合流時にこちらを優先する。取得開始前
  // の分はサーバー側に反映済みのため使わない (他端末の変更を巻き戻さ
  // ない)。フォロー確認待ちの配信でも、待ち中の編集／リポスト解除を
  // 検知して再取得するのに使う。どちらも 60 秒で失効。
  const liveUpdatedRef = useRef(new Map<string, { at: number; row: any }>());
  const removedRepostRef = useRef(new Map<string, number>());
  // 1941 #11: 補助フィルタ未取得の間に届いた post:new の保留キュー。
  const pendingLiveRef = useRef<any[]>([]);
  const onNewRef = useRef<((post: any, queuedAt?: number) => void) | null>(null);
  // 03:41 #1/#2: ソケットハンドラや失敗時の復旧から最新の一覧を読む用。
  const postsRef = useRef<any[] | null>(null);
  // 前のタブの投稿を、切り替え先の読み込み失敗時に誤表示しないための識別子。
  const loadedScopeRef = useRef(scope);
  // 2026-11-21 B2: 固定リストの先頭ページが返すページング情報
  // (hasMore/nextCursor/nextCursorId)。fetchFirstPage が埋める。
  const listPageRef = useRef<{ hasMore: boolean; nextCursor: string | null; nextCursorId: string | null }>({
    hasMore: true,
    nextCursor: null,
    nextCursorId: null,
  });
  // 2026-12-06 日次 #18: おすすめ/フォロー中/すべて は API が
  // {items, hasMore} を返す (scope=all と同じ形)。サーバー主導の hasMore
  // はここに保持する (配列のまま返る close 等では null のまま)。
  // 2026-12-13 連続スイープ 1941 #5: nextCursor/nextCursorId も保持する。
  // おすすめはページ内をスコア順に並べ替えるため、表示末尾行から
  // カーソルを作ると時系列末尾とずれ、次ページがほぼ同じ 50 件に
  // なって進まなかった。サーバーは並べ替え前の時系列末尾を返す。
  const feedPageRef = useRef<{ hasMore: boolean | null; nextCursor: string | null; nextCursorId: string | null }>({
    hasMore: null,
    nextCursor: null,
    nextCursorId: null,
  });
  useEffect(() => {
    postsRef.current = posts;
    postIdsRef.current = new Set((posts || []).map((p: any) => (p.repostId ? `rp-${p.repostId}` : p.id)));
  }, [posts]);
  // 1941 #22: 読込中に保留した自分の投稿を、一覧が入った時点で先頭へ
  // 合流させる。先頭ページに既に含まれていれば重複させない。読込中に
  // タブが変わっていた分は捨てる (切替先の一覧に混ぜない。元のタブへ
  // 戻ればサーバー取得で出る)。
  useEffect(() => {
    if (!posts || pendingPrependRef.current.length === 0) return;
    const pending = pendingPrependRef.current;
    pendingPrependRef.current = [];
    const now = Date.now();
    const mine = pending
      .filter((e) => e.scope === scope)
      // 1941 #4: 読込中に削除／限定化された自分の投稿は合流させない。
      .filter((e) => {
        const tombAt = tombstoneRef.current.get(e.post.id);
        if (tombAt && now - tombAt <= 60_000) return false;
        // 1941 #10: 読込中に解除された自分のリポスト行も合流させない。
        if (e.post.repostId) {
          const removedAt = removedRepostRef.current.get(e.post.repostId);
          if (removedAt && now - removedAt <= 60_000) return false;
        }
        return true;
      })
      .map((e) => e.post);
    if (mine.length === 0) return;
    setPosts((prev) => {
      if (!prev) return prev;
      const keyOf = (p: any) => (p.repostId ? `rp-${p.repostId}` : p.id);
      const existingKeys = new Set(prev.map(keyOf));
      const fresh = mine.filter((p: any) => !existingKeys.has(keyOf(p)));
      if (fresh.length === 0) return prev;
      // 0341 #17: 保留していた自分の投稿が先頭に入るので先頭へ合わせる
      // (読込完了時のスクロール復元で深い位置に着地しない)。
      scrollRef.current?.scrollTo({ top: 0 });
      setTimelineScrollTop(0);
      return dedupeFeedRows([...fresh, ...prev]);
    });
  }, [posts, scope]);
  // 03:41 #6: onNew (ソケットハンドラ) は登録時の値を閉じ込めるため、
  // ミュート/ブロック/feedHide/ミュートワード/センシティブ設定は ref 経由で読む。
  const newPostFilterRef = useRef({
    mutedAuthorIds: new Set<string>(),
    blockedAuthorIds: new Set<string>(),
    hiddenPostIds: new Set<string>(),
    hiddenAuthorIds: new Set<string>(),
    mutedWordsLower: [] as string[],
    sensitiveHide: false,
    myId: "" as string,
  });
  // 2026-11-23 リアルタイム投稿: onNew は非同期のフォロー確認を挟むため、
  // イベント到着時のスコープを ref 経由で読む (タブ切替後の誤挿入防止)。
  const scopeRef = useRef(scope);
  useEffect(() => {
    scopeRef.current = scope;
  }, [scope]);
  // 1941 #4/#10: ライブ更新 (編集・いいね・ブックマーク・リポスト・投票・
  // 件数) を控える。表示中の行が無くても控えることで、取得中の
  // スナップショット合流とフォロー確認待ち配信の両方で古い値の
  // 復活を防げる。
  const recordLivePatch = useCallback((postId: string, patch: any) => {
    if (!postId) return;
    const prevEntry = liveUpdatedRef.current.get(postId);
    const current = (postsRef.current || []).find((row: any) => row.id === postId);
    const base = prevEntry?.row ?? current ?? { id: postId };
    const row = typeof patch === "function" ? patch(base) : { ...base, ...patch };
    liveUpdatedRef.current.set(postId, { at: Date.now(), row });
    if (liveUpdatedRef.current.size > 500) {
      const first = liveUpdatedRef.current.keys().next().value;
      if (first) liveUpdatedRef.current.delete(first);
    }
  }, []);
  // 1941 #4: スナップショット (初回／refresh／loadMore) の合流。
  // 取得開始 (startedAt) 後に届いた削除・限定化・リポスト解除の墓標と
  // 現在の除外フィルタ (ミュート／ブロック／feedHide／ミュートワード)
  // で濾し、取得開始後に届いたライブ更新 (編集本文・センシティブ化・
  // いいね等) をスナップショットの古い値より優先する。開始前の
  // ライブ更新はサーバー反映済みのため使わない。
  const mergeSnapshotRows = useCallback(
    (rows: any[], startedAt: number) => {
      const now = Date.now();
      for (const map of [tombstoneRef.current, removedRepostRef.current]) {
        map.forEach((at, key) => {
          if (now - at > 60_000) map.delete(key);
        });
      }
      liveUpdatedRef.current.forEach((entry, key) => {
        if (now - entry.at > 60_000) liveUpdatedRef.current.delete(key);
      });
      const f = newPostFilterRef.current;
      return rows.flatMap((row: any) => {
        if (!row?.id) return [];
        const tombAt = tombstoneRef.current.get(row.id);
        if (tombAt && tombAt > startedAt) return [];
        if (row.repostId) {
          const removedAt = removedRepostRef.current.get(row.repostId);
          if (removedAt && removedAt > startedAt) return [];
        }
        // 2026-12-15: 自分の投稿は自分向け除外で落とさない。
        const isOwnRow = !!f.myId && row.author?.id === f.myId && !row.repostedBy;
        if (!isOwnRow && (f.mutedAuthorIds.has(row.author?.id) || f.blockedAuthorIds.has(row.author?.id))) return [];
        if (!isOwnRow && (f.hiddenPostIds.has(row.id) || f.hiddenAuthorIds.has(row.author?.id))) return [];
        if (
          row.repostedBy?.id &&
          (f.mutedAuthorIds.has(row.repostedBy.id) ||
            f.blockedAuthorIds.has(row.repostedBy.id) ||
            f.hiddenAuthorIds.has(row.repostedBy.id))
        ) {
          return [];
        }
        if (!isOwnRow && f.mutedWordsLower.length > 0) {
          const pollText = row.poll
            ? `${row.poll.question || ""} ${(row.poll.options || []).map((o: any) => o.label || "").join(" ")}`
            : "";
          const text = `${row.content || ""} ${row.quotePost?.content || ""} ${pollText}`.toLowerCase();
          if (f.mutedWordsLower.some((w) => w && text.includes(w))) return [];
        }
        let merged = row;
        const stripQuoteIfHidden = (r: any) => {
          const q = r.quotePost;
          if (!q) return r;
          const qAuthorId = q.author?.id || q.authorId;
          if (
            f.hiddenPostIds.has(q.id) ||
            (qAuthorId &&
              (f.mutedAuthorIds.has(qAuthorId) ||
                f.blockedAuthorIds.has(qAuthorId) ||
                f.hiddenAuthorIds.has(qAuthorId)))
          ) {
            return { ...r, quotePost: null, quoteHidden: true };
          }
          return r;
        };
        merged = stripQuoteIfHidden(merged);
        const live = liveUpdatedRef.current.get(row.id);
        if (live && live.at > startedAt) {
          const lr = live.row;
          const next: any = { ...merged };
          for (const k of ["content", "images", "attachmentMeta", "visibility", "replyPolicy", "isSensitive", "editedAt", "quotePost", "quoteHidden"]) {
            if (k in lr && lr[k] !== undefined) next[k] = lr[k];
          }
          if (lr._count) {
            const counts = { ...(next._count || {}) };
            for (const k of ["replies", "reposts", "quotedBy"]) {
              if (typeof lr._count[k] === "number") counts[k] = lr._count[k];
            }
            next._count = counts;
          }
          if (lr.liked !== undefined) next.liked = lr.liked;
          if (lr.bookmarked !== undefined) next.bookmarked = lr.bookmarked;
          if (lr.reposted !== undefined) next.reposted = lr.reposted;
          if (Array.isArray(lr.reactions) && Array.isArray(next.reactions)) {
            next.reactions = next.reactions.map((r: any) => {
              const mine = lr.reactions.find((e: any) => e.emoji === r.emoji);
              if (!mine) return r;
              // 1941 #4: 自分の reacted がスナップショットと違う場合だけ
              // 件数を ±1 補正する (lr の絶対件数を使うと取得中に付いた
              // 他人のいいねを巻き戻す。補正しないと自分のいいね件数が
              // 巻き戻る)。
              const delta = !!mine.reacted === !!r.reacted ? 0 : mine.reacted ? 1 : -1;
              return {
                ...r,
                reacted: !!mine.reacted,
                ...(typeof r.count === "number" ? { count: Math.max(0, r.count + delta) } : {}),
              };
            });
            for (const e of lr.reactions) {
              if (e.reacted && !next.reactions.some((r: any) => r.emoji === e.emoji)) {
                next.reactions = [...next.reactions, e];
              }
            }
          } else if (Array.isArray(lr.reactions) && lr.reactions.length > 0) {
            next.reactions = lr.reactions;
          }
          if (lr.poll) {
            const snapPoll = next.poll;
            const useLivePoll = !snapPoll || (lr.poll.totalVotes ?? 0) >= (snapPoll.totalVotes ?? 0);
            next.poll = {
              ...(useLivePoll ? lr.poll : snapPoll),
              myVotes: lr.poll.myVotes?.length ? lr.poll.myVotes : snapPoll?.myVotes ?? lr.poll.myVotes,
            };
          }
          merged = stripQuoteIfHidden(next);
        }
        // 1941 #4: 引用先が取得中に削除・限定化・編集された場合も
        // スナップショットの引用枠を古いまま出さない。
        if (merged.quotePost?.id) {
          const qTombAt = tombstoneRef.current.get(merged.quotePost.id);
          if (qTombAt && qTombAt > startedAt) {
            merged = { ...merged, quotePost: null, quoteHidden: true };
          } else {
            const qLive = liveUpdatedRef.current.get(merged.quotePost.id);
            if (qLive && qLive.at > startedAt) {
              const q = { ...merged.quotePost };
              for (const k of ["content", "images", "attachmentMeta", "visibility", "isSensitive", "editedAt"]) {
                if (k in qLive.row && qLive.row[k] !== undefined) q[k] = qLive.row[k];
              }
              merged = stripQuoteIfHidden({ ...merged, quotePost: q });
            }
          }
        }
        return [merged];
      });
    },
    []
  );
  // 2026-12-14 連続スイープ 1941 #13: フォロー中 ID 集合のキャッシュ。
  // 従来は作者ごとに /api/users/:username (30回/分、プロフィール閲覧と
  // 共有) を叩いていた。軽量集合 API (/api/me/following-ids) を
  // 15秒キャッシュ＋同時取得の合流で使い回す。取得失敗時は古い集合が
  // あればそれを使い、無ければ null (呼び出し側は従来どおり
  // fail-open／再取得フォールバックに倒す)。
  const followingIdsCacheRef = useRef<{ ids: Set<string>; at: number } | null>(null);
  const followingIdsPromiseRef = useRef<Promise<Set<string> | null> | null>(null);
  // 1941 #13: 取得失敗の時刻。失敗中は15秒間再取得せず古い集合／
  // null を返し、新着のたびに失敗する API を叩き続けない。
  const followingIdsFailedAtRef = useRef(0);
  const ensureFollowingIds = useCallback(async (): Promise<Set<string> | null> => {
    const cache = followingIdsCacheRef.current;
    if (cache && Date.now() - cache.at < 15_000) return cache.ids;
    if (Date.now() - followingIdsFailedAtRef.current < 15_000) return cache?.ids ?? null;
    if (followingIdsPromiseRef.current) return followingIdsPromiseRef.current;
    let promise: Promise<Set<string> | null>;
    promise = (async () => {
      try {
        const data = await fetcherStrict("/api/me/following-ids");
        if (!Array.isArray(data?.followingIds)) {
          followingIdsFailedAtRef.current = Date.now();
          return cache?.ids ?? null;
        }
        const ids = new Set<string>(data.followingIds.filter((x: any) => typeof x === "string"));
        followingIdsCacheRef.current = { ids, at: Date.now() };
        followingIdsFailedAtRef.current = 0;
        return ids;
      } catch {
        followingIdsFailedAtRef.current = Date.now();
        return cache?.ids ?? null;
      } finally {
        if (followingIdsPromiseRef.current === promise) followingIdsPromiseRef.current = null;
      }
    })();
    followingIdsPromiseRef.current = promise;
    return promise;
  }, []);
  useEffect(() => {
    // 2026-12-13 連続スイープ 1941 #21: /api/me/blocks は先頭 200 件の
    // ユーザー情報に加え、ミュート／ブロック双方向の全件 ID
    // (mutedIds/blockedIds/blockedByIds) を返す。ライブ判定は REST の
    // 除外 (双方向＋全件) と同じ集合を使う (従来は自分をブロックした
    // 相手と 201 件目以降が漏れ、ライブ挿入されてリロードで消えていた)。
    // ID フィールドが無い旧応答では従来の 200 件にフォールバックする。
    newPostFilterRef.current = {
      mutedAuthorIds: new Set(
        Array.isArray(blocksData?.mutedIds) ? blocksData.mutedIds : (blocksData?.muted || []).map((u: any) => u.id)
      ),
      blockedAuthorIds: new Set([
        ...(Array.isArray(blocksData?.blockedIds) ? blocksData.blockedIds : (blocksData?.blocked || []).map((u: any) => u.id)),
        ...(Array.isArray(blocksData?.blockedByIds) ? blocksData.blockedByIds : []),
      ]),
      hiddenPostIds: new Set((Array.isArray(feedHideData) ? feedHideData : []).map((h: any) => h.postId).filter(Boolean)),
      hiddenAuthorIds: new Set((Array.isArray(feedHideData) ? feedHideData : []).map((h: any) => h.authorId).filter(Boolean)),
      mutedWordsLower: mutedWords.map((w) => w.toLowerCase()),
      sensitiveHide: sensitiveVisibility === "hide",
      myId: session?.user?.id || meData?.id || "",
    };
  }, [blocksData, feedHideData, mutedWords, sensitiveVisibility, session?.user?.id, meData?.id]);
  // 2026-11-26 11:41 #5: ミュート／ブロックしたら表示中のその作者の投稿も
  // 即座に一覧から外す。PostCard 側の mutate("/api/me/blocks") だけでは
  // newPostFilterRef（新規到着分の判定用）が更新されるだけで、表示済みの
  // posts は残るため。handleNotInterested と同じく setPosts で除去する
  // （サーバー側も取得時に除外するため、再読込後の状態と一致する）。
  // ミュート／ブロック解除時は除去対象が無いので何もしない。
  useEffect(() => {
    // 1941 #21: 表示済み行の除去もライブ判定と同じ全件＋双方向の集合で
    // 行う (再検証で判明した「自分をブロックした相手」の行も REST と
    // 同じく外す)。
    const muted = new Set<string>(
      Array.isArray(blocksData?.mutedIds) ? blocksData.mutedIds : (blocksData?.muted || []).map((u: any) => u.id)
    );
    const blocked = new Set<string>([
      ...(Array.isArray(blocksData?.blockedIds) ? blocksData.blockedIds : (blocksData?.blocked || []).map((u: any) => u.id)),
      ...(Array.isArray(blocksData?.blockedByIds) ? blocksData.blockedByIds : []),
    ]);
    if (muted.size === 0 && blocked.size === 0) return;
    // 2026-12-13 連続スイープ 0341 #8: ピルに数えた分も、ミュート／
    // ブロックした作者・リポスターのものは減らす (表示済み行の除去と同じ)。
    dropNewPillKeys(
      (_key, entry) =>
        (!!entry.authorId && (muted.has(entry.authorId) || blocked.has(entry.authorId))) ||
        (!!entry.reposterId && (muted.has(entry.reposterId) || blocked.has(entry.reposterId)))
    );
    setPosts((prev) => {
      if (!prev || prev.length === 0) return prev;
      let changed = false;
      const next = prev.flatMap((p: any) => {
        // 2026-12-15 再修正: 自分の投稿は自分のミュート/ブロック行で消さない
        // (visiblePosts / mergeSnapshotRows の免除がこの除去 effect に無く、
        //  補助データ到着時に自分の投稿だけ消えていた)。
        const isOwnRow = !!session?.user?.id && p.author?.id === session.user.id && !p.repostedBy;
        if (!isOwnRow && (muted.has(p.author?.id) || blocked.has(p.author?.id))) { changed = true; return []; }
        if (p.repostedBy?.id && (muted.has(p.repostedBy.id) || blocked.has(p.repostedBy.id))) { changed = true; return []; }
        // 2026-12-08 0341 #5: ミュート／ブロックした作者を引用した行は、
        // 行は残して引用枠だけ隠す (REST の shapePost と同じ表示)。
        const qAuthorId = p.quotePost?.author?.id || p.quotePost?.authorId;
        if (qAuthorId && (muted.has(qAuthorId) || blocked.has(qAuthorId))) {
          changed = true;
          return [{ ...p, quotePost: null, quoteHidden: true }];
        }
        return [p];
      });
      return changed ? next : prev;
    });
  }, [blocksData, dropNewPillKeys, session?.user?.id]);
  // 2026-12-13 連続スイープ 1941 #24: 別タブ／別画面で「興味なし」に
  // した作者・投稿も、ミュート／ブロックと同じく表示済み行を即座に外す。
  // 従来は feedHide の更新が到着判定 ref にしか効かず、表示済み行が
  // リロードまで残っていた (REST は全スコープで feedHide を除外する)。
  useEffect(() => {
    const list = Array.isArray(feedHideData) ? feedHideData : [];
    const hiddenPostIds = new Set<string>(list.map((h: any) => h.postId).filter(Boolean));
    const hiddenAuthorIds = new Set<string>(list.map((h: any) => h.authorId).filter(Boolean));
    if (hiddenPostIds.size === 0 && hiddenAuthorIds.size === 0) return;
    dropNewPillKeys(
      (_key, entry) =>
        hiddenPostIds.has(entry.postId) ||
        (!!entry.authorId && hiddenAuthorIds.has(entry.authorId)) ||
        (!!entry.reposterId && hiddenAuthorIds.has(entry.reposterId))
    );
    setPosts((prev) => {
      if (!prev || prev.length === 0) return prev;
      let changed = false;
      const next = prev.flatMap((p: any) => {
        if (hiddenPostIds.has(p.id)) { changed = true; return []; }
        // 2026-12-15 再修正: 作者単位の「興味なし」に自分が入っていても
        // 自分の投稿は消さない (投稿単位で隠した分は従来どおり消す)。
        const isOwnRow = !!session?.user?.id && p.author?.id === session.user.id && !p.repostedBy;
        if (!isOwnRow && hiddenAuthorIds.has(p.author?.id)) { changed = true; return []; }
        if (p.repostedBy?.id && hiddenAuthorIds.has(p.repostedBy.id)) { changed = true; return []; }
        // 引用先が「興味なし」対象なら行は残して引用枠だけ隠す
        // (ミュート／ブロックの除去・REST の shapePost と同じ表示)。
        const qAuthorId = p.quotePost?.author?.id || p.quotePost?.authorId;
        if ((p.quotePost?.id && hiddenPostIds.has(p.quotePost.id)) || (qAuthorId && hiddenAuthorIds.has(qAuthorId))) {
          if (p.quotePost) { changed = true; return [{ ...p, quotePost: null, quoteHidden: true }]; }
        }
        return [p];
      });
      return changed ? next : prev;
    });
  }, [feedHideData, dropNewPillKeys, session?.user?.id]);
  // 03:41 #7: センシティブ「表示しない」設定で PostCard が null を返す投稿を
  // 除いた、実際に描かれる投稿。visiblePosts があっても描画が 0 件なら
  // 空表示ではなく設定による非表示の注記を出す。
  const renderedPosts = useMemo(() => {
    if (!visiblePosts) return visiblePosts;
    // 1941 #11: センシティブ設定が未取得の間は「表示しない」設定の
    // 可能性を排除できないため、センシティブ行は出さない (fail-closed。
    // 従来は既定 blur で表示されていた)。取得後に設定どおり表示される。
    if (meData?.id && sensitiveVisibility !== "hide") return visiblePosts;
    const myId = session?.user?.id;
    return visiblePosts.filter((p: any) => !(p.isSensitive && p.author?.id !== myId));
  }, [visiblePosts, sensitiveVisibility, session?.user?.id, meData?.id]);
  const renderedCount = renderedPosts?.length ?? 0;
  // 1941 #22: 描画行が増えたら自動読み込みを再開する。タブ切替でも
  // 停止状態を持ち越さない。
  useEffect(() => {
    if (renderedCount > 0) {
      autoLoadNoRenderStreakRef.current = 0;
      setAutoLoadPaused(false);
    }
  }, [renderedCount]);
  useEffect(() => {
    autoLoadNoRenderStreakRef.current = 0;
    setAutoLoadPaused(false);
  }, [scope]);
  // 1941 #22: センチネルは描画行があり自動読み込みが止まっていない
  // ときだけ出す (描画0件では手動ボタン。observer の張り直し判定にも
  // 使うため変数化する)。
  const sentinelVisible = !!posts && (posts.length > 0 || hasMore) && renderedCount > 0 && !autoLoadPaused;

  // 2026-12-07 軽量化C班: タイムラインの windowing (仮想化)。
  // 従来は読み込んだ投稿を全件 DOM に載せていた (50件/ページの無限
  // スクロールで際限なく増え、500件で PostCard 500枚＋画像・タイマー・
  // ソケット購読が常駐)。ビューポート周辺 ±800px だけを描画し、前後は
  // 高さだけのスペーサーで置き換える。行の高さは実測値を投稿キーごとに
  // 覚え、未計測は推定 160px。並び・スクロール位置・追加読み込み・
  // 新着ピル・ライブ表示は従来どおり (見た目・挙動は変えない)。
  const rowHeightsRef = useRef(new Map<string, number>());
  const [heightsVersion, setHeightsVersion] = useState(0);
  const [timelineScrollTop, setTimelineScrollTop] = useState(0);
  const scrollRafRef = useRef(0);
  // 2026-12-14 home/posts: 行の高さはマウント時だけでなく画像読込・
  // 投票/引用枠の展開でも変わるため ResizeObserver で追う (従来は
  // マウント時の実測のみで、スペーサー高さが古いままスクロール位置が
  // ずれていた)。ref コールバックはキーごとに安定化し、再描画のたびに
  // observer を張り替えない。
  const rowRefCallbacksRef = useRef(new Map<string, (el: HTMLDivElement | null) => void>());
  const rowObserversRef = useRef(new Map<string, ResizeObserver>());
  const measureRow = useCallback((key: string) => {
    let cb = rowRefCallbacksRef.current.get(key);
    if (!cb) {
      cb = (el: HTMLDivElement | null) => {
        const prevObserver = rowObserversRef.current.get(key);
        if (prevObserver) {
          prevObserver.disconnect();
          rowObserversRef.current.delete(key);
        }
        if (!el) {
          rowRefCallbacksRef.current.delete(key);
          return;
        }
        const update = () => {
          const h = el.offsetHeight;
          if (h > 0 && rowHeightsRef.current.get(key) !== h) {
            rowHeightsRef.current.set(key, h);
            setHeightsVersion((v) => v + 1);
          }
        };
        update();
        if (typeof ResizeObserver !== "undefined") {
          const observer = new ResizeObserver(update);
          observer.observe(el);
          rowObserversRef.current.set(key, observer);
        }
      };
      rowRefCallbacksRef.current.set(key, cb);
    }
    return cb;
  }, []);
  const timelineWindow = useMemo(() => {
    const list = renderedPosts ?? [];
    const EST_ROW_H = 160;
    const OVERSCAN_PX = 800;
    if (list.length === 0) return { start: 0, end: 0, topPad: 0, bottomPad: 0 };
    const heights = rowHeightsRef.current;
    const keyOf = (p: any) => (p.repostId ? `rp-${p.repostId}` : p.id);
    const tops = new Array<number>(list.length + 1);
    tops[0] = 0;
    for (let i = 0; i < list.length; i++) tops[i + 1] = tops[i] + (heights.get(keyOf(list[i])) ?? EST_ROW_H);
    const totalH = tops[list.length];
    const viewH = scrollRef.current?.clientHeight ?? 800;
    const viewTop = Math.max(0, timelineScrollTop - OVERSCAN_PX);
    const viewBottom = timelineScrollTop + viewH + OVERSCAN_PX;
    let start = 0;
    while (start < list.length && tops[start + 1] <= viewTop) start++;
    let end = start;
    while (end < list.length && tops[end] < viewBottom) end++;
    return { start, end, topPad: tops[start], bottomPad: Math.max(0, totalH - tops[end]) };
  }, [renderedPosts, timelineScrollTop, heightsVersion]);
  // ビューポート高さの変化 (ウィンドウのリサイズ等) で描画範囲を直す。
  useEffect(() => {
    const onResize = () => setHeightsVersion((v) => v + 1);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useScrollMemory(scrollRef, `home:${scope}`, !!posts, posts?.length);

  // scope(タブ)ごとに最初のページを読み込む。以後は下端に到達するたびに
  // 追加ページを読み込み、際限なく遡れるようにする。
  // 全タブが複合カーソル (createdAt, id) の時系列で、追加読み込みが崩れない。
  const fetchFirstPage = useCallback(async () => {
    if (scope.startsWith("list:")) {
      const data = await fetcherRetry(`/api/lists/${scope.slice(5)}/timeline`);
      // 03:41 #1: 取得失敗時は undefined を返す。空配列にすると呼び出し側が
      // タイムラインを空にしてしまう。
      if (!data) return undefined;
      // 2026-11-21 B2 (daily #16): タイムラインは {items, hasMore,
      // nextCursor, nextCursorId} を返す。ページング情報は ref に保持する。
      if (!Array.isArray(data)) {
        listPageRef.current = {
          hasMore: !!data.hasMore,
          nextCursor: data.nextCursor ?? null,
          nextCursorId: data.nextCursorId ?? null,
        };
        return Array.isArray(data.items) ? data.items : undefined;
      }
      listPageRef.current = { hasMore: data.length >= PAGE_SIZE, nextCursor: null, nextCursorId: null };
      return data;
    }
    const data = await fetcherRetry(`/api/posts?scope=${scope}`);
    if (!data) return undefined;
    // 2026-12-06 日次 #18: おすすめ/フォロー中/すべて は {items, hasMore}
    // 形 (scope=all と同じ)。旧形式の配列のまま返るスコープも両対応する。
    // 1941 #5: hasMore と一緒にサーバーの nextCursor/nextCursorId も
    // ref に保持する (おすすめのランキング末尾行をカーソルにしない)。
    if (!Array.isArray(data)) {
      feedPageRef.current = {
        hasMore: !!data.hasMore,
        nextCursor: data.nextCursor ?? null,
        nextCursorId: data.nextCursorId ?? null,
      };
      return Array.isArray(data.items) ? data.items : undefined;
    }
    feedPageRef.current = { hasMore: null, nextCursor: null, nextCursorId: null };
    return data;
  }, [scope]);

  // 先頭ページ読み込み後のカーソル・hasMore 設定。固定リストはサーバーが
  // 返すページング情報 (nextCursor/nextCursorId/hasMore) を使う。
  const applyFirstPageMeta = useCallback((list: any[]) => {
    if (scope.startsWith("list:")) {
      setCursor(listPageRef.current.nextCursor ?? (list.length > 0 ? list[list.length - 1].createdAt : null));
      setCursorId(listPageRef.current.nextCursorId ?? (list.length > 0 ? list[list.length - 1].id : null));
      setHasMore(listPageRef.current.hasMore);
      return;
    }
    // 1941 #5: サーバーの nextCursor/nextCursorId を優先する (リスト分岐
    // と同じ)。refresh の merged (到着行＋先頭ページ) でも、カーソルは
    // 先頭ページの時系列末尾のままで正しい。無い場合だけ表示末尾行から作る。
    setCursor(feedPageRef.current.nextCursor ?? (list.length > 0 ? list[list.length - 1]._sortAt || list[list.length - 1].createdAt : null));
    setCursorId(feedPageRef.current.nextCursorId ?? (list.length > 0 ? list[list.length - 1].repostId || list[list.length - 1].id : null));
    // 2026-12-06 日次 #18: サーバー主導の hasMore があればそれを使う
    // (ちょうど 50 件の境界で空フェッチが 1 回走るのを防ぐ)。無ければ
    // 従来の件数推定。
    setHasMore(feedPageRef.current.hasMore ?? list.length >= PAGE_SIZE);
  }, [scope]);

  const loadFirstPage = useCallback(async () => {
    // 同じタブの再取得失敗では既存一覧を保持する。別タブの投稿は混ぜない。
    const prevPosts = postsRef.current;
    const canRestorePrevious = loadedScopeRef.current === scope && prevPosts !== null;
    setPosts(null);
    setFeedError(false);
    setHasMore(true);
    resetNewPill();
    // 2026-11-29 19:41 #8: 「新しい投稿」バッジも消す (残すとタブ切替後の
    // 新しい一覧で同じ投稿にバッジが付く)。
    setLivePostId(null);
    // 2026-11-24 19:41 #6: この読込中に数える分だけを照合するため、
    // 前の読込で残ったキーを捨てる (タブ切替でもここで捨てられる)。
    pendingNewIdsRef.current.clear();
    const requestId = ++requestIdRef.current;
    firstPageLoadingRef.current = requestId;
    // 1941 #4: 取得開始時刻。開始後に届いた削除・編集等を合流時に優先する。
    const startedAt = Date.now();
    try {
      const list = await fetchFirstPage();
      // タブ切替で新しい読み込みが始まっていたら、この古い結果は破棄する。
      if (requestId !== requestIdRef.current) return;
      if (!list) throw new Error("Timeline request failed");
      setPosts(dedupeFeedRows(mergeSnapshotRows(list, startedAt)));
      loadedScopeRef.current = scope;
      setFeedError(false);
      // 2026-11-24 19:41 #6: 読込中に届いて数えた投稿のうち、先頭ページに
      // 既に含まれている分だけ newCount から引く (表示済みなのにピルが
      // 出る二重カウントを防ぐ)。0 未満にはしない。含まれていない分は
      // ピルに残し、タップ／最上部スクロールで拾う。
      const firstPageKeys = new Set(list.map((p: any) => (p.repostId ? `rp-${p.repostId}` : p.id)));
      pendingNewIdsRef.current.clear();
      // 2026-12-13 連続スイープ 0341 #8: 重複分は件数の引き算ではなく
      // キー集合から外す (残ったキーは後の削除・限定化で減らせる)。
      dropNewPillKeys((k) => firstPageKeys.has(k));
      applyFirstPageMeta(list);
    } catch {
      if (requestId !== requestIdRef.current) return;
      // 読み込みに失敗してもスケルトンのまま止めず、再試行できる状態にする。
      setPosts(canRestorePrevious ? prevPosts : []);
      setFeedError(true);
      // 2026-12-13 連続スイープ 0341 #8: 復元した一覧に既にある投稿は
      // 読込中に数えていてもピルから外す (表示済みなのにピルが残る)。
      if (canRestorePrevious && prevPosts) {
        const restoredKeys = new Set(prevPosts.map((p: any) => (p.repostId ? `rp-${p.repostId}` : p.id)));
        dropNewPillKeys((k) => restoredKeys.has(k));
      }
      if (!canRestorePrevious) {
        setCursor(null);
        setCursorId(null);
        setHasMore(false);
      }
    } finally {
      // 1941 #11: 読込中フラグを解除するのは立てた処理自身だけ。
      if (firstPageLoadingRef.current === requestId) firstPageLoadingRef.current = 0;
    }
  }, [scope, fetchFirstPage, applyFirstPageMeta, resetNewPill, dropNewPillKeys, mergeSnapshotRows]);

  // 手動更新 (今の一覧を消さずに読み直す)。
  const [refreshing, setRefreshing] = useState(false);
  const refresh = useCallback(async (): Promise<boolean> => {
    if (refreshing) return false;
    setRefreshing(true);
    // 2026-12-07 blitz 1941 #4: loadFirstPage と同じく、この読込中に
    // 数える分だけを照合するため、前の読込で残ったキーを捨てる。
    pendingNewIdsRef.current.clear();
    // 取得開始時点の一覧キーも控える。取得中に挿入された行は、post:new
    // 経由でなくても (自分の投稿の onPosted 等) ここで拾える。
    const postKey = (p: any) => (p.repostId ? `rp-${p.repostId}` : p.id);
    const beforeKeys = new Set((postsRef.current || []).map(postKey));
    // 2026-12-13 連続スイープ 0341 #6: requestId は try の外で採番し、
    // catch / finally でも照合できるようにする (従来は try 内宣言で
    // catch から見えず、タブ切替後に遅れた失敗が新タブへ副作用を出した)。
    const requestId = ++requestIdRef.current;
    refreshOwnerRef.current = requestId;
    refreshingRef.current = requestId;
    // 2026-12-13 連続スイープ 0341 #9: リストタブでは手動更新のたびに
    // メンバー集合も取り直す (従来は未取得時のみで、タブ滞在中に
    // メンバーが増減してもライブ判定が古い集合のままだった)。
    // 取得中も loaded は落とさず旧集合で判定を続け、成功時に差し替える
    // (失敗時は旧集合のまま再試行タイマーが回る)。タブ切替後は
    // fetchListMembers 側の listId 照合で旧リストの結果を捨てる。
    if (scope.startsWith("list:")) {
      fetchListMembers(scope.slice(5));
    }
    // 1941 #13: 手動更新時はフォロー集合も取り直す (フォロー／解除の
    // 反映をキャッシュ TTL 待ちにしない)。
    followingIdsCacheRef.current = null;
    followingIdsFailedAtRef.current = 0;
    const startedAt = Date.now();
    try {
      const list = await fetchFirstPage();
      // タブ切替で新しい読み込みが始まっていたら、この古い結果は破棄する。
      if (requestId !== requestIdRef.current) return false;
      if (!list) throw new Error("Timeline refresh failed");
      // 取得中にライブ挿入・カウントされた投稿のうち、先頭ページの
      // スナップショットに含まれていない分を救済する (含まれている分は
      // スナップショット側にあるため数えない)。挿入済みの行は先頭に戻し、
      // スクロール中で件数だけ数えられた分はピルに残す。
      // (従来は setPosts(list) で丸ごと置き換え、ピルも 0 にしていたため、
      //  取得直前に届いた新着1件が手動更新するまで一覧に出なかった)。
      const snapshotKeys = new Set(list.map(postKey));
      const arrived = (postsRef.current || []).filter((p: any) => {
        const k = postKey(p);
        return !beforeKeys.has(k) && !snapshotKeys.has(k);
      });
      // 2026-12-15 再修正: 投稿直後に refresh が走ると、自分の投稿は
      // beforeKeys に入っているため arrived 救済の対象外で、スナップ
      // ショット先頭50件に無い (おすすめの並び替え・取得タイミング) と
      // そのまま消えていた。直近10分の自分の素の投稿は先頭に残す
      // (削除済み墓標がある分は除く)。
      const ownRecent = (postsRef.current || []).filter((p: any) => {
        if (!session?.user?.id || p.author?.id !== session.user.id || p.repostedBy || p.parentId) return false;
        if (snapshotKeys.has(postKey(p))) return false;
        const ageMs = Date.now() - new Date(p.createdAt || 0).getTime();
        if (!(ageMs >= 0 && ageMs < 10 * 60_000)) return false;
        const tombAt = tombstoneRef.current.get(p.id);
        return !(tombAt && Date.now() - tombAt <= 60_000);
      });
      const arrivedKeys = new Set(arrived.map(postKey));
      // 2026-12-13 連続スイープ 0341 #8: ピルに残すのは、取得中に数えて
      // スナップショットにも挿入済み行にも無いキーだけ (キー集合ごと
      // 差し替える。取得中に削除された分はピル集合から外れているため
      // ここでも残らない)。
      const keepPill = new Map<string, { postId: string; authorId?: string; reposterId?: string }>();
      pendingNewIdsRef.current.forEach((k) => {
        if (snapshotKeys.has(k) || arrivedKeys.has(k)) return;
        const entry = newPillKeysRef.current.get(k);
        if (entry) keepPill.set(k, entry);
      });
      pendingNewIdsRef.current.clear();
      // リポスト行が届いた投稿の素の行は、スナップショット側にあっても
      // リポスト行で置き換える (prependPost と同じ規則)。逆に到着分が
      // 素の行でスナップショット側にリポスト行がある場合も含め、投稿 id
      // 単位で畳む (従来は前者しか畳まず2行並んだ)。
      // 1941 #4: 取得中に削除・ミュート・編集・いいねされた分を
      // スナップショットで巻き戻さない (墓標・除外・ライブ更新を合流)。
      const merged = dedupeFeedRows(mergeSnapshotRows([...ownRecent, ...arrived, ...list], startedAt));
      setPosts(merged);
      loadedScopeRef.current = scope;
      setFeedError(false);
      applyFirstPageMeta(merged);
      // 2026-11-23 日次 #5: 新着ピルは fetch 成功後にだけ消す。従来は成功前に
      // 0 にしていたため、通信失敗時にピルが消えたまま新着が反映されなかった。
      // 取得中に届いてスナップショットに無い分は残す (0 にすると再取得の
      // 手がかりが消える。1941 #4)。
      resetNewPill(keepPill);
      return true;
    } catch {
      // 2026-12-13 連続スイープ 0341 #6: タブ切替で新しい読み込みが
      // 始まっていたら、この古い失敗は新タブへ反映しない (従来は
      // 新タブの一覧に feedError が付き、読込中なら空一覧にしていた)。
      if (requestId !== requestIdRef.current) return false;
      // 初回読み込み中に手動更新した場合も、スケルトンだけが残らないようにする。
      // 失敗時はピルを残し、後からタップで再試行できるようにする。
      setPosts((current) => current ?? []);
      setFeedError(true);
      return false;
    } finally {
      // 2026-12-13 連続スイープ 0341 #6: refreshing を解除するのは
      // 立てた処理自身だけ (所有者照合)。
      if (refreshOwnerRef.current === requestId) setRefreshing(false);
      if (refreshingRef.current === requestId) refreshingRef.current = 0;
    }
  }, [fetchFirstPage, refreshing, scope, applyFirstPageMeta, fetchListMembers, resetNewPill, mergeSnapshotRows, session?.user?.id]);

  useEffect(() => {
    loadFirstPage();
  }, [loadFirstPage]);

  // 投稿は post:new をSocket.IOで即時反映する。切断中の取りこぼしや
  // 別タブから戻った際だけ、先頭表示中にフィード先頭ページを同期する。
  // スクロール中は既存の新着ピルを尊重し、一覧を勝手にジャンプさせない。
  const refreshTimelineRef = useRef(refresh);
  const lastTimelineSyncAtRef = useRef(0);
  useEffect(() => {
    refreshTimelineRef.current = refresh;
  }, [refresh]);
  useEffect(() => {
    const syncIfActiveAtTop = () => {
      if (document.visibilityState !== "visible" || !document.hasFocus()) return;
      if ((scrollRef.current?.scrollTop ?? 0) >= 40) return;
      const now = Date.now();
      if (now - lastTimelineSyncAtRef.current < 5000) return;
      lastTimelineSyncAtRef.current = now;
      void refreshTimelineRef.current();
    };
    const socket = getSocket();
    socket.on("connect", syncIfActiveAtTop);
    window.addEventListener("focus", syncIfActiveAtTop);
    document.addEventListener("visibilitychange", syncIfActiveAtTop);
    return () => {
      socket.off("connect", syncIfActiveAtTop);
      window.removeEventListener("focus", syncIfActiveAtTop);
      document.removeEventListener("visibilitychange", syncIfActiveAtTop);
    };
  }, []);

  
  // 2026-12-16 連続スイープ 0341 #17: リスト／親しい友達タブから投稿して
  // おすすめへ切り替えるときは、保存スクロール位置を捨てて先頭へ着地する
  // (従来は深い保存位置が復元され、投稿直後の投稿もバッジも見えなかった)。
  const switchToRecommendedTop = useCallback(() => {
    try { sessionStorage.removeItem("scrollpos:home:recommended"); } catch { /* 無視 */ }
    scrollRef.current?.scrollTo({ top: 0 });
    setTimelineScrollTop(0);
    setScope("recommended");
  }, []);

  const prependPost = useCallback((post: any) => {
    if (!post?.id) return;
    // 2026-12-15: このタブで投稿した自分の素の投稿。スクロール中・
    // 表示中タブの対象外でも必ず見えるようにする。
    const isOwnNewPost = !post.repostId && !post.repostedBy && !!session?.user?.id && post.author?.id === session.user.id;
    // 2026-11-24 19:41 #2: 素の返信は先頭に出さないが、返信のリポスト行
    // (repostedBy 付き) はフィードの取得対象のため受け入れる。
    if (post.parentId && !post.repostedBy) return;
    // 2026-12-07 日次 #3: 固定リストのタブでは、メンバー判定をして通す。
    // リスト TL はメンバーの投稿＋メンバーのリポスト行だけを返すため、
    // 行の主体 (リポスト行は repostedBy、素は author) がメンバーでなければ
    // 先頭に出さない。メンバー情報が未取得 (loaded=false) の間も通さない。
    if (scope.startsWith("list:")) {
      const actorId = post.repostedBy?.id ?? post.author?.id;
      if (!listMembersLoadedRef.current || !actorId || !listMemberIdsRef.current.has(actorId)) {
        if (isOwnNewPost && !post.parentId) {
          // 2026-12-15 再修正: その場で挿入しても scope 切替の
          // loadFirstPage が一覧を置き換えて消えるため、切替先スコープ
          // 向けに保留し、読込完了後に合流させる。
          ownPostedKeysRef.current.add(post.id);
          pendingPrependRef.current = [
            ...pendingPrependRef.current.filter((e) => e.post.id !== post.id),
            { scope: "recommended", post },
          ];
          switchToRecommendedTop();
          return;
        }
        return;
      }
    }
    // 2026-12-11 連続スイープ 1941 #1: 「すべて」／「親しい友達」タブは
    // REST がリポスト行を混ぜないため、ライブのリポスト行も弾く
    // (通すと表示されてリロードで消える)。フォロー中・おすすめ・リストは
    // REST がリポスト行を返すため通す。
    if ((scope === 'all' || scope === 'close') && post.repostedBy) return;
    // 2026-11-29 19:41 #6: 親しい友達タブでは close 限定の投稿だけ先頭に出す
    // (onNew の close 判定と同じ条件。公開投稿が close タブに入るのを防ぐ)。
    if (scope === "close" && post.visibility !== "close") {
      if (isOwnNewPost && !post.parentId) {
        ownPostedKeysRef.current.add(post.id);
        pendingPrependRef.current = [
          ...pendingPrependRef.current.filter((e) => e.post.id !== post.id),
          { scope: "recommended", post },
        ];
        switchToRecommendedTop();
        return;
      }
      return;
    }
    // 2026-12-07 日次 #2: このタブで投稿した投稿のキーを記録する (ソケット
    // の post:new エコーと区別するため。別端末・別タブの自分の投稿は
    // ここに無いので onNew 側で通る)。素は author、リポスト行は
    // repostedBy が自分のときだけ記録する (他人が自分の投稿をリポスト
    // した行は別キーなので弾かれない)。
    if (post.author?.id === session?.user?.id || post.repostedBy?.id === session?.user?.id) {
      const ownKey = post.repostId ? `rp-${post.repostId}` : post.id;
      ownPostedKeysRef.current.add(ownKey);
      if (ownPostedKeysRef.current.size > 500) {
        const first = ownPostedKeysRef.current.values().next().value;
        if (first) ownPostedKeysRef.current.delete(first);
      }
    }
    // 2026-11-28 0341 #5: 深くスクロールしているときは挿入せず件数だけ数える
    // (onNew の deliver() と同じ規則。先頭への挿入で表示中の内容がずれるのを防ぐ)。
    // モーダルからの投稿もここを通る (app:post-created → prependPost)。
    if (!isOwnNewPost && (scrollRef.current?.scrollTop ?? 0) >= 40) {
      // 2026-12-13 連続スイープ 0341 #7: 表示済みの投稿 (素の行・
      // リポスト行のどちらか) のリポストは数えない。ソケット経路
      // (onNew) は表示済み原投稿のリポストをスクロール中に弾くのに、
      // PostCard の onPosted 経由のこちらは無条件に数え、深く
      // スクロール中に表示中投稿をリポストすると自分のリポストで
      // 新着ピルが +1 されていた。
      if ((postsRef.current || []).some((p: any) => p.id === post.id)) return;
      // 2026-12-13 連続スイープ 0341 #8: キー集合で数える。読込・更新の
      // 最中なら pendingNewIdsRef にも残し、完了時の照合で
      // スナップショットに含まれる分をピルから外せるようにする。
      const key = post.repostId ? `rp-${post.repostId}` : post.id;
      pendingNewIdsRef.current.add(key);
      countNewPost(key, { postId: post.id, authorId: post.author?.id, reposterId: post.repostedBy?.id });
      return;
    }
    // 自分の投稿は「新しい投稿」バッジ付きで先頭へ (投稿直後の即時反映用)。
    if (post.author?.id === session?.user?.id) {
      setLivePostId(post.id);
      window.setTimeout(() => setLivePostId((id) => (id === post.id ? null : id)), 5200);
    }
    // 1941 #22: 先頭ページ読込中 (posts が null) は捨てずに保留し、
    // 一覧が入った時点で合流させる (own キーは記録済みのためソケット
    // エコーは弾かれるが、保留分が表示される)。
    if (!postsRef.current) {
      const key = post.repostId ? `rp-${post.repostId}` : post.id;
      pendingPrependRef.current = [
        ...pendingPrependRef.current.filter((e) => (e.post.repostId ? `rp-${e.post.repostId}` : e.post.id) !== key),
        { scope, post },
      ];
      return;
    }
    if (isOwnNewPost) {
      scrollRef.current?.scrollTo({ top: 0 });
      // windowing の描画範囲も即座に先頭へ戻す (scroll イベントの
      // rAF 待ちだと先頭行が描画範囲外のまま一瞬見えない)。
      setTimelineScrollTop(0);
    }
    setPosts((prev) => {
      // 初回読込中はAPIの正規レスポンスを優先し、完了済みの一覧だけを即時更新する。
      if (!prev) return prev;
      // 2026-12-14 home/posts: 素の行の挿入で、表示済みのリポスト行と
      // 同じ投稿が2行並ばないようにする (リポスト行の方が情報が多いため
      // そちらを残す。逆向きのリポスト行挿入は下の除去で素の行を消す)。
      if (!post.repostId && prev.some((item: any) => item.id === post.id && item.repostId)) return prev;
      const postKey = post.repostId ? `rp-${post.repostId}` : post.id;
      const withoutDuplicate = prev.filter((item: any) => {
        const itemKey = item.repostId ? `rp-${item.repostId}` : item.id;
        if (itemKey === postKey) return false;
        // 2026-12-06 日次 #3: リポスト行 (repostId 付き) は素の投稿と
        // 同じ post.id を持つ。REST の mergeFeedPosts と同じく素の行を
        // リポスト行で置き換え、同じ投稿が 2 行並ばないようにする。
        // (PostCard.repost() のローカル挿入とソケット配信の両経路で効く)
        if (post.repostId && item.id === post.id) return false;
        return true;
      });
      // 2026-12-12 連続スイープ 1941 #2: 配信ペイロードは閲覧者中立
      // (reposted:false / reacted:false / myVotes空) のため、受信側で
      // 自分のリポスト行だけ true にし、既存行置換時は手元の
      // liked/bookmarked/reacted/myVotes を温存する。
      const existing = prev.find((item: any) => item.id === post.id);
      const incoming = { ...post };
      if (post.repostedBy?.id && post.repostedBy.id === session?.user?.id) incoming.reposted = true;
      if (existing) {
        if (existing.reposted) incoming.reposted = true;
        if (existing.bookmarked != null) incoming.bookmarked = existing.bookmarked;
        if (existing.liked != null) incoming.liked = existing.liked;
        if (Array.isArray(incoming.reactions) && incoming.reactions.length > 0 && Array.isArray(existing.reactions)) {
          incoming.reactions = incoming.reactions.map((r: any) => {
            const mine = existing.reactions.find((e: any) => e.emoji === r.emoji);
            return mine ? { ...r, reacted: !!mine.reacted } : r;
          });
        } else if (Array.isArray(existing.reactions) && existing.reactions.length > 0) {
          incoming.reactions = existing.reactions;
        }
        if (incoming.poll && existing.poll?.myVotes?.length) {
          incoming.poll = { ...incoming.poll, myVotes: existing.poll.myVotes };
        }
      }
      return [incoming, ...withoutDuplicate];
    });
  }, [session?.user?.id, scope, countNewPost, switchToRecommendedTop]);
  // P2-1: 「興味なし」を送り、表示からも即座に外す (解除は /api/feed/hide の
  // DELETE 経由で後から可能だが、ホーム画面に解除 UI は置かない)。
  const handleNotInterested = useCallback(async (kind: "post" | "author", post: any) => {
    // 2026-12-16 連続スイープ 0341 #19: HTTPエラー (429/500) を成功扱いに
    // しない。失敗時は行も楽観更新も触らずトーストを出す
    // (従来は消えたのに再読込で復活し、失敗通知も無かった)。
    try {
      const res = await fetch("/api/feed/hide", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(kind === "post" ? { postId: post.id } : { authorId: post.author?.id }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: data?.error || "「興味なし」を保存できませんでした", kind: "discord" } }));
        return;
      }
    } catch {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "「興味なし」を保存できませんでした。通信状態を確認してください", kind: "discord" } }));
      return;
    }
    // 2026-11-23 日次 #4: SWR の /api/feed/hide を即座に更新し、
    // 新着判定用の ref にも作者・投稿を追加する。従来は一覧から外すだけで、
    // 再検証までの間にその作者の post:new が先頭に挿入されていた。
    newPostFilterRef.current.hiddenPostIds.add(post.id);
    if (kind === "author" && post.author?.id) newPostFilterRef.current.hiddenAuthorIds.add(post.author.id);
    if (kind === "post") newPostFilterRef.current.hiddenPostIds.add(post.id);
    // 2026-12-13 連続スイープ 0341 #8: ピルに数えた分も外す
    // (投稿単位はその投稿、作者単位はその作者・リポスターの分)。
    dropNewPillKeys((_key, entry) =>
      kind === "post"
        ? entry.postId === post.id
        : !!post.author?.id && (entry.authorId === post.author.id || entry.reposterId === post.author.id)
    );
    mutateFeedHide(
      (current: any) => {
        const list = Array.isArray(current) ? current : [];
        const entry = kind === "post" ? { postId: post.id, authorId: null } : { postId: null, authorId: post.author?.id };
        return [...list, entry];
      },
      { revalidate: true }
    );
    setPosts((prev) => {
      if (!prev) return prev;
      let changed = false;
      const next = prev.flatMap((p: any) => {
        if (kind === "post") {
          if (p.id === post.id) { changed = true; return []; }
          return [p];
        }
        // 2026-11-24 19:41 #4: 作者単位の「興味なし」では、作者本人の投稿
        // だけでなくその作者のリポスト行も外す (サーバー側の
        // getReposterExcludeIds と同じ。リポスターが隠した作者なら行を外す)。
        // 新規到着は isHiddenPost が repostedBy を見るため既に弾かれる。
        const hiddenAuthorId = post.author?.id;
        if (p.author?.id === hiddenAuthorId) { changed = true; return []; }
        if (hiddenAuthorId && p.repostedBy?.id === hiddenAuthorId) { changed = true; return []; }
        // 2026-12-08 0341 #5: その作者を引用した行は、行は残して引用枠だけ隠す。
        if (hiddenAuthorId && (p.quotePost?.author?.id === hiddenAuthorId || p.quotePost?.authorId === hiddenAuthorId)) {
          changed = true;
          return [{ ...p, quotePost: null, quoteHidden: true }];
        }
        return [p];
      });
      return changed ? next : prev;
    });
  }, [mutateFeedHide, dropNewPillKeys]);

  // 投稿の削除：その投稿だけを一覧から外す。loadFirstPage() だと
  // 先頭ページを読み直してスケルトン表示になり、スクロール位置も
  // 先頭へ跳ぶため、削除では使わない (handleNotInterested と同じ方式)。
  const handleDeletePost = useCallback(
    (post: any) => {
      // 2026-12-13 連続スイープ 0341 #8: ピルに数えた分があれば減らす。
      dropNewPillKeys((_key, entry) => entry.postId === post.id);
      // 1941 #4: 自分で削除した投稿も墓標に残し、取得中スナップショット
      // で復活しないようにする。
      tombstoneRef.current.set(post.id, Date.now());
      liveUpdatedRef.current.delete(post.id);
      setPosts((prev) => {
        if (!prev || !prev.some((p: any) => p.id === post.id)) return prev;
        return prev.filter((p: any) => p.id !== post.id);
      });
    },
    [dropNewPillKeys]
  );

  // 2026-12-12 連続スイープ 1941 #1: windowing で画面外に出たカードは
  // アンマウントされ、再マウント時に親 posts の古い値で初期化されて
  // いいね/ブックマーク/投票/リポストが巻き戻り、次の一押しがサーバー
  // 側トグルで逆操作になっていた。操作成功時に同じ投稿 id の全行
  // (素の行+リポスト行) を更新し、再マウントでも巻き戻らないようにする。
  const handleReactionChange = useCallback(
    (emoji: string, reacted: boolean, post: any) => {
      const meId = session?.user?.id;
      // 1941 #4: 取得中スナップショットでいいねが巻き戻らないよう控える。
      recordLivePatch(post.id, (base: any) => {
        const raw = Array.isArray(base.reactions) ? base.reactions : [];
        const likedPatch = emoji === "❤️" ? { liked: reacted } : {};
        if (raw.length > 0 && typeof raw[0]?.count !== "number") return { ...base, ...likedPatch };
        const idx = raw.findIndex((r: any) => r.emoji === emoji);
        if (idx < 0) {
          return reacted
            ? { ...base, ...likedPatch, reactions: [...raw, { emoji, count: 1, reacted: true }] }
            : { ...base, ...likedPatch };
        }
        if (!!raw[idx].reacted === reacted) return { ...base, ...likedPatch };
        const reactions = [...raw];
        reactions[idx] = {
          ...reactions[idx],
          count: Math.max(0, (reactions[idx].count || 0) + (reacted ? 1 : -1)),
          reacted,
        };
        return { ...base, ...likedPatch, reactions };
      });
      setPosts((prev) => {
        if (!prev || !prev.some((p: any) => p.id === post.id)) return prev;
        let changed = false;
        const next = prev.map((p: any) => {
          if (p.id !== post.id) return p;
          const raw = Array.isArray(p.reactions) ? p.reactions : [];
          // 集計形式 [{emoji,count,reacted}] (通常) と旧形式
          // [{userId,emoji}] の両対応 (toReactionItems と同じ判定)。
          if (raw.length === 0 || typeof raw[0]?.count === "number") {
            const idx = raw.findIndex((r: any) => r.emoji === emoji);
            if (idx < 0) {
              if (!reacted) return p;
              changed = true;
              return { ...p, reactions: [...raw, { emoji, count: 1, reacted: true }] };
            }
            if (!!raw[idx].reacted === reacted) return p;
            changed = true;
            const reactions = [...raw];
            reactions[idx] = {
              ...reactions[idx],
              count: Math.max(0, (reactions[idx].count || 0) + (reacted ? 1 : -1)),
              reacted,
            };
            return { ...p, reactions };
          }
          if (!meId) return p;
          const has = raw.some((r: any) => r.emoji === emoji && r.userId === meId);
          if (has === reacted) return p;
          changed = true;
          return {
            ...p,
            reactions: reacted
              ? [...raw, { userId: meId, emoji }]
              : raw.filter((r: any) => !(r.emoji === emoji && r.userId === meId)),
          };
        });
        return changed ? next : prev;
      });
    },
    [session?.user?.id, recordLivePatch]
  );
  const handleBookmarkChange = useCallback((bookmarked: boolean, post: any) => {
    recordLivePatch(post.id, { bookmarked });
    setPosts((prev) => {
      if (!prev || !prev.some((p: any) => p.id === post.id && p.bookmarked !== bookmarked)) return prev;
      return prev.map((p: any) => (p.id === post.id ? { ...p, bookmarked } : p));
    });
  }, [recordLivePatch]);
  const handleRepostChange = useCallback((reposted: boolean, post: any) => {
    recordLivePatch(post.id, (base: any) =>
      !!base.reposted === reposted
        ? { ...base, reposted }
        : {
            ...base,
            reposted,
            _count: {
              ...(base._count || {}),
              reposts: Math.max(0, (base._count?.reposts || 0) + (reposted ? 1 : -1)),
            },
          }
    );
    setPosts((prev) => {
      if (!prev || !prev.some((p: any) => p.id === post.id && !!p.reposted !== reposted)) return prev;
      return prev.map((p: any) => {
        if (p.id !== post.id) return p;
        // onPosted で挿入済みの自分のリポスト行は reposted/count とも
        // 更新済みのため、既に同じ値の行は件数を二重に動かさない。
        if (!!p.reposted === reposted) return p;
        return {
          ...p,
          reposted,
          _count: {
            ...(p._count || {}),
            reposts: Math.max(0, (p._count?.reposts || 0) + (reposted ? 1 : -1)),
          },
        };
      });
    });
  }, [recordLivePatch]);
  const handlePollChange = useCallback((poll: any, post: any) => {
    recordLivePatch(post.id, { poll });
    setPosts((prev) => {
      if (!prev || !prev.some((p: any) => p.id === post.id || p.quotePost?.id === post.id)) return prev;
      let changed = false;
      const next = prev.map((p: any) => {
        if (p.id === post.id) {
          if (p.poll === poll) return p;
          changed = true;
          return { ...p, poll };
        }
        // 同じ投稿を引用した行の投票枠 (readOnly) も myVotes を追従させる。
        if (p.quotePost?.id === post.id) {
          if (p.quotePost.poll === poll) return p;
          changed = true;
          return { ...p, quotePost: { ...p.quotePost, poll } };
        }
        return p;
      });
      return changed ? next : prev;
    });
  }, [recordLivePatch]);

  const loadMore = useCallback(async () => {
    // 1941 #11: refresh／先頭ページ読込中は始めない (旧カーソルの
    // ページを新一覧に継ぎ足す欠落防止)。refresh 終了で refreshing が
    // 変わり loadMore が作り直されるため、センチネル observer も張り
    // 直されて、画面内に残っていればそのまま再発火する。
    if (loadingMore || !hasMore || refreshing || refreshingRef.current !== 0 || firstPageLoadingRef.current !== 0) return;
    if (Date.now() < loadMoreRetryAfterRef.current) return;
    // 2026-12-14 home/posts: カーソルが無いのに hasMore のままでは
    // センチネル observer の張り直し (loadingMore の切替) で無限に
    // 空回りするため、ここで読み切りとして止める。
    if (!cursor) { setHasMore(false); return; }
    setLoadingMore(true);
    loadMoreActiveRef.current = true;
    // 番号は増やさない (先頭ページの読み込みを無効化してはいけない) が、
    // タブ切替で先頭ページが読み直されたらこの古い追加分は破棄する。
    const requestId = requestIdRef.current;
    loadMoreOwnerRef.current = requestId;
    // 1941 #4: 取得開始時刻 (合流時に開始後の削除・編集等を優先)。
    const startedAt = Date.now();
    // 1941 #22: このページで描画行が増えたかを数え、増えないページが
    // 続いたら自動読み込みを止める (手動ボタンへ)。
    const noteLoadedPage = (list: any[]) => {
      const f = newPostFilterRef.current;
      const myId = session?.user?.id;
      const existingIds = new Set((postsRef.current || []).map((row: any) => row.id));
      const added = list.filter((row: any) => {
        if (!row?.id || existingIds.has(row.id)) return false;
        // 1941 #22: 合流 (mergeSnapshotRows) と描画 (renderedPosts /
        // visiblePosts) で落ちる行は「描画が増えた」と数えない。
        // 数えると全件非表示のページでも自動読み込みが止まらない。
        const tombAt = tombstoneRef.current.get(row.id);
        if (tombAt && tombAt > startedAt) return false;
        if (row.repostId) {
          const removedAt = removedRepostRef.current.get(row.repostId);
          if (removedAt && removedAt > startedAt) return false;
        }
        if (f.mutedAuthorIds.has(row.author?.id) || f.blockedAuthorIds.has(row.author?.id)) return false;
        if (f.hiddenPostIds.has(row.id) || f.hiddenAuthorIds.has(row.author?.id)) return false;
        if (
          row.repostedBy?.id &&
          (f.mutedAuthorIds.has(row.repostedBy.id) ||
            f.blockedAuthorIds.has(row.repostedBy.id) ||
            f.hiddenAuthorIds.has(row.repostedBy.id))
        ) {
          return false;
        }
        if (f.sensitiveHide && row.isSensitive && row.author?.id !== myId) return false;
        if (f.mutedWordsLower.length > 0) {
          const pollText = row.poll
            ? `${row.poll.question || ""} ${(row.poll.options || []).map((o: any) => o.label || "").join(" ")}`
            : "";
          const text = `${row.content || ""} ${row.quotePost?.content || ""} ${pollText}`.toLowerCase();
          if (f.mutedWordsLower.some((w) => w && text.includes(w))) return false;
        }
        return true;
      }).length;
      if (added > 0) {
        autoLoadNoRenderStreakRef.current = 0;
        setAutoLoadPaused(false);
      } else {
        autoLoadNoRenderStreakRef.current += 1;
        if (autoLoadNoRenderStreakRef.current >= 2) setAutoLoadPaused(true);
      }
    };
    try {
      if (scope.startsWith("list:")) {
        // 固定リストはタイムライン API の cursor で次の 50 件を足す。
        // 2026-11-21 B2 (daily #15): cursorId も渡す (同一ミリ秒の欠落防止)。
        // (daily #16): hasMore はサーバー判定を使い、件数では決めない。
        const data = await fetcher(`/api/lists/${scope.slice(5)}/timeline?cursor=${encodeURIComponent(cursor)}${cursorId ? `&cursorId=${encodeURIComponent(cursorId)}` : ""}`);
        if (requestId !== requestIdRef.current) return;
        // 取得失敗時はカーソルを進めず、通知して次回の再試行に備える。
        if (!data || (!Array.isArray(data) && !Array.isArray(data.items))) throw new Error("List timeline page request failed");
        const list = Array.isArray(data) ? data : data.items;
        // 2026-12-14 home/posts: 空ページではカーソルが進まないため、
        // hasMore の申告に関わらず読み切りとする (同じページの無限取得防止)。
        if (list.length === 0) { setHasMore(false); return; }
        setPosts((prev) => {
          const merged = dedupeFeedRows([...(prev || []), ...mergeSnapshotRows(list, startedAt)]);
          // 1941 #12: 新規行が無ければ全体再描画しない。
          return prev && merged.length === prev.length && merged.every((r: any, i: number) => r === prev[i]) ? prev : merged;
        });
        noteLoadedPage(list);
        if (!Array.isArray(data)) {
          setCursor(data.nextCursor ?? (list.length > 0 ? list[list.length - 1].createdAt : cursor));
          setCursorId(data.nextCursorId ?? (list.length > 0 ? list[list.length - 1].id : cursorId));
          setHasMore(!!data.hasMore);
        } else {
          setCursor(list.length > 0 ? list[list.length - 1].createdAt : cursor);
          setCursorId(list.length > 0 ? list[list.length - 1].id : cursorId);
          setHasMore(list.length >= PAGE_SIZE);
        }
        return;
      }
      const data = await fetcher(`/api/posts?scope=${scope}&cursor=${encodeURIComponent(cursor)}${cursorId ? `&cursorId=${encodeURIComponent(cursorId)}` : ""}`);
      if (requestId !== requestIdRef.current) return;
      // 取得失敗時はカーソルを進めず、通知して次回の再試行に備える。
      // 2026-12-06 日次 #18: おすすめ/フォロー中/すべて は {items, hasMore}
      // 形。配列のまま返るスコープ (close 等) も両対応する。
      if (!data || (!Array.isArray(data) && !Array.isArray(data.items))) throw new Error("Timeline page request failed");
      const list = Array.isArray(data) ? data : data.items;
      // 2026-12-14 home/posts: 空ページは読み切り (リスト分岐と同じ)。
      if (list.length === 0) { setHasMore(false); return; }
      // ページ跨ぎの素行/リポスト行の重複は投稿 id 単位で畳む。
      setPosts((prev) => {
        const merged = dedupeFeedRows([...(prev || []), ...mergeSnapshotRows(list, startedAt)]);
        return prev && merged.length === prev.length && merged.every((r: any, i: number) => r === prev[i]) ? prev : merged;
      });
      // 1941 #5: 追加ページでもサーバーの nextCursor/nextCursorId を
      // 使う (おすすめの表示末尾行はランキング順で時系列末尾ではない)。
      if (!Array.isArray(data)) {
        setCursor(data.nextCursor ?? (list.length > 0 ? list[list.length - 1]._sortAt || list[list.length - 1].createdAt : cursor));
        setCursorId(data.nextCursorId ?? (list.length > 0 ? list[list.length - 1].repostId || list[list.length - 1].id : cursorId));
      } else {
        setCursor(list.length > 0 ? list[list.length - 1]._sortAt || list[list.length - 1].createdAt : cursor);
        setCursorId(list.length > 0 ? list[list.length - 1].repostId || list[list.length - 1].id : cursorId);
      }
      noteLoadedPage(list);
      setHasMore(!Array.isArray(data) ? !!data.hasMore : list.length >= PAGE_SIZE);
    } catch {
      // 2026-12-13 連続スイープ 0341 #6: タブ切替後に遅れて失敗した
      // 旧タブの追加読込は、新タブに再試行抑止・タイマー・トーストを
      // 持ち込まない (成功経路と同じ requestId 照合)。
      if (requestId !== requestIdRef.current) return;
      loadMoreRetryAfterRef.current = Date.now() + 10_000;
      if (loadMoreRetryTimerRef.current !== null) window.clearTimeout(loadMoreRetryTimerRef.current);
      loadMoreRetryTimerRef.current = window.setTimeout(() => {
        loadMoreRetryTimerRef.current = null;
        const el = sentinelRef.current;
        const root = scrollRef.current;
        if (!el || !root) return;
        const r = el.getBoundingClientRect();
        const rr = root.getBoundingClientRect();
        if (r.bottom >= rr.top - 800 && r.top <= rr.bottom + 800) loadMoreRef.current?.();
      }, 10_000);
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "続きの投稿を読み込めませんでした。もう一度お試しください", kind: "discord" } }));
    } finally {
      // 2026-12-13 連続スイープ 0341 #6: loadingMore を解除するのは
      // 立てた処理自身だけ (所有者照合。catch の早期 return でも通る)。
      if (loadMoreOwnerRef.current === requestId) {
        setLoadingMore(false);
        loadMoreActiveRef.current = false;
      }
    }
  }, [scope, cursor, cursorId, hasMore, loadingMore, refreshing, mergeSnapshotRows, session?.user?.id]);

  useEffect(() => {
    loadMoreRef.current = loadMore;
  }, [loadMore]);
  useEffect(() => {
    // タブ切替で前タブの失敗抑止・再試行タイマーを持ち越さない。
    loadMoreRetryAfterRef.current = 0;
    if (loadMoreRetryTimerRef.current !== null) {
      window.clearTimeout(loadMoreRetryTimerRef.current);
      loadMoreRetryTimerRef.current = null;
    }
  }, [scope]);
  useEffect(
    () => () => {
      if (loadMoreRetryTimerRef.current !== null) window.clearTimeout(loadMoreRetryTimerRef.current);
    },
    []
  );

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) loadMore();
      },
      // 2026-12-12 連続スイープ 1941 #19: センチネルは overflow-y-auto の
      // スクロール容器内にあるため、root 未指定 (ビューポート基準) では
      // 容器でクリップされ rootMargin 800px の先読みが効かなかった。
      { root: scrollRef.current, rootMargin: "800px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
    // 1941 #22: センチネルの表示可否が変わったら張り直す (描画0件から
    // 復帰したときに observer が無いままにならないように)。
  }, [loadMore, sentinelVisible]);

  useEffect(() => {
    const s = getSocket();
    // 11:41 #23: 表示可否の共通判定 (onNew と onUpdated で共用)。
    // ミュート/ブロックした作者、feedHide した作者・投稿、センシティブ
    // 非表示、ミュートワード該当 (本文・引用・投票文) を弾く。
    // ソケットハンドラは登録時の値を閉じ込めるため、設定は ref 経由で読む。
    const isHiddenPost = (post: any) => {
      if (!post?.id) return false;
      const f = newPostFilterRef.current;
      const isOwnPost = !!f.myId && post.author?.id === f.myId && !post.repostedBy;
      if (!isOwnPost && (f.mutedAuthorIds.has(post.author?.id) || f.blockedAuthorIds.has(post.author?.id))) return true;
      if (!isOwnPost && (f.hiddenPostIds.has(post.id) || f.hiddenAuthorIds.has(post.author?.id))) return true;
      // 2026-11-20 19:41 #10: リポスター側も見る。ミュート/ブロック/「興味なし」した
      // ユーザーのリポスト行は、サーバー側の refresh では出てこないためピルでも数えない。
      if (post.repostedBy?.id && (f.mutedAuthorIds.has(post.repostedBy.id) || f.blockedAuthorIds.has(post.repostedBy.id) || f.hiddenAuthorIds.has(post.repostedBy.id))) return true;
      if (f.sensitiveHide && post.isSensitive && post.author?.id !== session?.user?.id) return true;
      if (!isOwnPost && f.mutedWordsLower.length > 0) {
        const pollText = post.poll
          ? `${post.poll.question || ""} ${(post.poll.options || []).map((o: any) => o.label || "").join(" ")}`
          : "";
        const text = `${post.content || ""} ${post.quotePost?.content || ""} ${pollText}`.toLowerCase();
        if (f.mutedWordsLower.some((w) => w && text.includes(w))) return true;
      }
      return false;
    };
    // 2026-12-08 0341 #5: 引用先の作者がミュート／ブロック／「興味なし」
    // 対象なら、行自体は残して引用ブロックだけ隠す (REST の shapePost と同じ表示)。
    // isHiddenPost は行全体の判定のため、こちらは引用枠だけを落とす。
    const stripHiddenQuote = (p: any) => {
      const q = p?.quotePost;
      if (!q) return p;
      const f = newPostFilterRef.current;
      const qAuthorId = q.author?.id || q.authorId;
      if (f.hiddenPostIds.has(q.id) || (qAuthorId && (f.mutedAuthorIds.has(qAuthorId) || f.blockedAuthorIds.has(qAuthorId) || f.hiddenAuthorIds.has(qAuthorId)))) {
        return { ...p, quotePost: null, quoteHidden: true };
      }
      return p;
    };
    const onNew = (post: any, queuedAt?: number) => {
      // 2026-11-23 リアルタイム投稿 (X 風):
      // 先頭にいるときはその場で先頭へ挿入し、スクロール中は件数だけ
      // 数えてピルを出す (タップで先頭へ)。従来は先頭にいても件数を
      // 数えるだけで、投稿が一覧に出てこなかった。
      // 自分の投稿は PostComposer の onPosted → prependPost が即時反映
      // するので数えず、返信と表示済みのものも数えない。
      // 2026-11-24 19:41 #2: 素の返信は数えないが、返信のリポスト行
      // (repostedBy 付き) はフィードの取得対象のため受け入れる。
      if (!post?.id) return;
      // 1941 #11: 補助フィルタ未取得の間は判定できないため保留し、
      // 取得完了後に流し直す (fail-closed。従来は空集合で通していた)。
      if (!auxReadyRef.current) {
        const queueKey = post.repostId ? `rp-${post.repostId}` : post.id;
        pendingLiveRef.current = [
          ...pendingLiveRef.current.filter((q: any) => ((q.post ?? q).repostId ? `rp-${(q.post ?? q).repostId}` : (q.post ?? q).id) !== queueKey),
          { post, queuedAt: Date.now() },
        ].slice(-100);
        return;
      }
      // 1941 #4/#10: 削除・限定化の後に post:new が来た分は復元／
      // 再公開として墓標を解除する。解除済みリポスト行の再配信は落とす。
      // 編集済みの最新値が控えてあれば古いペイロードより優先する。
      // 1941 #11: 補助フィルタ待ちで保留している間に削除・限定化された
      // 投稿は、保留解除時に復活させない (保留前の墓標は復元・再公開の
      // post:new として下で解除する)。
      const queuedTombAt = tombstoneRef.current.get(post.id);
      if (queuedAt && queuedTombAt && queuedTombAt > queuedAt) return;
      tombstoneRef.current.delete(post.id);
      if (post.repostId) {
        const removedAt = removedRepostRef.current.get(post.repostId);
        if (removedAt && Date.now() - removedAt <= 60_000) return;
      }
      const liveEntry = liveUpdatedRef.current.get(post.id);
      if (liveEntry && Date.now() - liveEntry.at <= 60_000) {
        const lr = liveEntry.row;
        post = {
          ...post,
          ...(lr.content !== undefined ? { content: lr.content } : {}),
          ...(lr.images !== undefined ? { images: lr.images } : {}),
          ...(lr.isSensitive !== undefined ? { isSensitive: lr.isSensitive } : {}),
          ...(lr.visibility !== undefined ? { visibility: lr.visibility } : {}),
          ...(lr.editedAt !== undefined ? { editedAt: lr.editedAt } : {}),
        };
      }
      // 2026-12-08 0341 #5: ミュート／ブロックした作者の引用は、行を残して
      // 引用枠だけ隠す (deliver・フォロー確認の両経路に効かせるため先頭で処理)。
      post = stripHiddenQuote(post);
      if (post.parentId && !post.repostedBy) return;
      // 2026-12-07 日次 #2: このタブで投稿したもの (prependPost で記録済み)
      // だけ弾く。別端末・別タブで投稿した自分の投稿はここに無いため通し、
      // prependPost 側のキー重複除去で二重挿入を防ぐ。リポスト行
      // (repostedBy 付き) は別キーのため、他人のリポストも自分のリポストの
      // エコー以外は弾かれない。
      if (!post.repostedBy && post.author?.id === session?.user?.id) {
        if (ownPostedKeysRef.current.has(post.id)) return;
      } else if (post.repostedBy?.id === session?.user?.id) {
        const ownKey = post.repostId ? `rp-${post.repostId}` : post.id;
        if (ownPostedKeysRef.current.has(ownKey)) return;
      }
      const key = post.repostId ? `rp-${post.repostId}` : post.id;
      if (postIdsRef.current.has(key)) return;
      // 2026-12-14 home/posts: 素の投稿が既にリポスト行として表示済みの
      // 場合は数えない・挿入しない (postIdsRef のキーは rp-… のため
      // 上の照合では弾けず、ピル加算と素行の二重表示になっていた)。
      if (!post.repostId && (postsRef.current || []).some((p: any) => p.id === post.id)) return;
      // 2026-12-07 日次 #9: 表示済みの素の投稿のリポストは、スクロール中で
      // 件数だけ数える場合にのみスキップする。先頭にいるときは deliver()
      // → prependPost に渡し、素の行をリポスト行で置き換える (prependPost
      // の `post.repostId && item.id === post.id` による除去が効く)。
      if (post.repostId && postIdsRef.current.has(post.id)) {
        if ((scrollRef.current?.scrollTop ?? 0) >= 40) return;
      }
      // 03:41 #6: 届かない投稿は数えない。isHiddenPost と同じ判定
      // (ミュート/ブロック、feedHide、センシティブ非表示、ミュートワード)。
      // ピルをタップした refresh はフィルタ済みフィードを返すため、これらは
      // 一覧に出てこない。取れない情報は弾かない (ref が未取得なら空集合)。
      if (isHiddenPost(post)) return;
      // 挿入または件数カウント。初回読込中 (posts 未取得) は挿入できない
      // ため件数だけ数える (先頭ページに含まれるか、ピルで拾う)。
      const deliver = () => {
        if (!postsRef.current) {
          // 2026-11-24 19:41 #6: 数えたキーを残す。先頭ページの読込完了時に
          // 含まれている分だけ newCount から引く。同じ投稿の二重配信は
          // ここで弾く (postIdsRef は読込中はまだ空のため)。
          if (pendingNewIdsRef.current.has(key)) return;
          pendingNewIdsRef.current.add(key);
          countNewPost(key, { postId: post.id, authorId: post.author?.id, reposterId: post.repostedBy?.id });
          return;
        }
        // 2026-12-07 blitz 1941 #4: 一覧があるときもキーを残す。refresh()
        // の取得中に挿入・カウントされた投稿を、完了時にスナップショットと
        // 照合して救済するため (loadFirstPage と同じ pendingNewIdsRef)。
        // loadFirstPage / refresh() が開始時に clear するため、ここに残る
        // のは直近の読込中に届いた分だけになる。
        pendingNewIdsRef.current.add(key);
        if ((scrollRef.current?.scrollTop ?? 0) < 40) {
          prependPost(post);
        } else {
          countNewPost(key, { postId: post.id, authorId: post.author?.id, reposterId: post.repostedBy?.id });
        }
      };
      const scopeNow = scopeRef.current;
      // 2026-12-11 連続スイープ 1941 #1: 「すべて」／「親しい友達」タブは
      // REST がリポスト行を混ぜないため、ライブのリポスト行も数えない・挿入しない
      // (通すと表示されてリロードで消える。prependPost 側にも同じゲートあり)。
      if ((scopeNow === 'all' || scopeNow === 'close') && post.repostedBy) return;
      // スコープ外の投稿は数えない・挿入しない。
      // - 固定リスト: 行の主体 (リポスト行は repostedBy、素は author) が
      //   アクティブなリストのメンバーでなければ数えない・挿入しない
      //   (2026-12-07 日次 #3。メンバー情報が未取得の間も通さない)。
      //   メンバーなら prependPost / deliver() を通す。
      if (scopeNow.startsWith("list:")) {
        if (!listMembersLoadedRef.current) return;
        const actorId = post.repostedBy?.id ?? post.author?.id;
        if (!actorId || !listMemberIdsRef.current.has(actorId)) return;
      }
      // 2026-11-23 19:41 #3: 親しい友達投稿は close タブ (と、API が
      // 可視性で返す すべて・おすすめ・フォロー中タブ) にだけ出す。
      // close 以外のタブに close 投稿が入らず、close タブに公開投稿が
      // 入らないようにする (従来はタブに関係なく挿入されていた)。
      if (scopeNow === "close" && post.visibility !== "close") return;
      if (post.visibility === "close" && scopeNow !== "close" && scopeNow !== "all" && scopeNow !== "recommended" && scopeNow !== "following" && !scopeNow.startsWith("list:")) return;
      // 2026-11-28 0341 #2: おすすめも、リポスト行はリポスターのフォロー確認をする
      // (REST の fetchFeedReposts はフォロー中＋自分のリポスターに限定しているため、
      // ライブ側も合わせないとフォロー外のリポストが表示されてリロードで消える)。
      // 素の投稿はおすすめの取得対象 (全公開投稿) のため確認しない。
      if (scopeNow === "following" || (scopeNow === "recommended" && post.repostedBy)) {
        // 2026-12-07 日次 #2: 自分の素の投稿はフォロー確認をしない。
        // /api/users/:username の isFollowing は自分自身だと常に false
        // のため、確認すると別端末で投稿した自分の投稿がフォロー中タブに
        // 永遠に出ない (自分のリポスト行は下の分岐が既に通している)。
        if (!post.repostedBy && post.author?.id === session?.user?.id) {
          deliver();
          return;
        }
        // 2026-11-23 19:41 #2: リポスト行は元作者ではなくリポスターで
        // フォロー確認する (サーバーはリポスターがフォロー中なら行を返す)。
        // 2026-11-25 0341 #2: 自分のリポストはフォロー確認をしない。
        // /api/users/:username の isFollowing は自分自身だと常に false
        // のため、確認すると自分のリポストがフォロー中タブに永遠に出ない。
        if (post.repostedBy?.id && post.repostedBy.id === session?.user?.id) {
          deliver();
          return;
        }
        const authorId = (post.repostedBy?.id ?? post.author?.id) as string | undefined;
        if (!authorId) {
          // 2026-12-04 11:41 #8: フォールバックも deliver() 経由にする
          // (先頭にいれば挿入、読込中は pendingNewIdsRef に残して幽霊ピルにしない)。
          deliver();
          return;
        }
        // 1941 #26 + 2026-12-14 1941 #10: 確認待ち中に削除／限定化・
        // リポスト解除・編集 (センシティブ化含む) があった投稿を、
        // 古いペイロードのまま挿入しない。該当があれば scope=ids で
        // 再取得し、まだ見られる場合だけ最新値で配信する。再取得中に
        // さらに更新されたら最大2回まで取り直す。
        const deliverAfterRecheck = () => {
          if (postIdsRef.current.has(key)) return;
          if (post.repostId && postIdsRef.current.has(post.id) && (scrollRef.current?.scrollTop ?? 0) >= 40) return;
          if (isHiddenPost(post)) return;
          const now = Date.now();
          if (post.repostId) {
            const removedAt = removedRepostRef.current.get(post.repostId);
            if (removedAt && now - removedAt <= 60_000) return;
          }
          const tombAt = tombstoneRef.current.get(post.id);
          const liveAt = liveUpdatedRef.current.get(post.id)?.at;
          const needsRecheck =
            (!!tombAt && now - tombAt <= 60_000) || (!!liveAt && now - liveAt <= 60_000);
          if (!needsRecheck) {
            deliver();
            return;
          }
          const attempt = (n: number) => {
            const tombSnapshot = tombstoneRef.current.get(post.id);
            const liveSnapshot = liveUpdatedRef.current.get(post.id)?.at;
            refetchSinglePost(post.id)
              .then((refetched) => {
                if (scopeRef.current !== scopeNow) return;
                if (
                  tombstoneRef.current.get(post.id) !== tombSnapshot ||
                  liveUpdatedRef.current.get(post.id)?.at !== liveSnapshot
                ) {
                  if (n < 2) attempt(n + 1);
                  return;
                }
                if (post.repostId && removedRepostRef.current.has(post.repostId)) return;
                if (!refetched || !refetched.visible || !refetched.post) return;
                if (postIdsRef.current.has(key)) return;
                const fresh = post.repostId
                  ? { ...refetched.post, repostedBy: post.repostedBy, repostId: post.repostId, _sortAt: post._sortAt }
                  : refetched.post;
                if (isHiddenPost(fresh)) return;
                if (!postsRef.current) {
                  if (pendingNewIdsRef.current.has(key)) return;
                  pendingNewIdsRef.current.add(key);
                  countNewPost(key, { postId: fresh.id, authorId: fresh.author?.id, reposterId: fresh.repostedBy?.id });
                } else {
                  pendingNewIdsRef.current.add(key);
                  if ((scrollRef.current?.scrollTop ?? 0) < 40) prependPost(fresh);
                  else countNewPost(key, { postId: fresh.id, authorId: fresh.author?.id, reposterId: fresh.repostedBy?.id });
                }
              })
              .catch(() => {});
          };
          attempt(0);
        };
        // 1941 #13: 作者ごとのプロフィール API ではなくフォロー中 ID
        // 集合 (15秒キャッシュ) で判定する。集合が取れない場合だけ
        // 従来どおり数える側に倒すが、墓標・編集の再確認は通す。
        ensureFollowingIds()
          .then((ids) => {
            if (scopeRef.current !== scopeNow) return;
            if (ids === null || ids.has(authorId)) deliverAfterRecheck();
          })
          .catch(() => {
            if (scopeRef.current !== scopeNow) return;
            deliverAfterRecheck();
          });
        return;
      }
      deliver();
    };
    onNewRef.current = onNew;
    s.on("post:new", onNew);
    // 2026-11-22 日次 #6: 返信が付いたら親投稿の返信件数を +1 する。
    // サーバーは返信作成時に `post:reply` ({ post, rootPostId }) を配信する
    // が、ホームは購読していなかったため件数が更新されなかった。
    // 直の親 (parentId) が一覧に無ければルート投稿 (rootPostId) を増やす。
    const onReply = (payload: any) => {
      const reply = payload?.post;
      if (!reply?.id || !reply?.parentId) return;
      // 2026-11-23 1141 #4: ミュート／ブロック／feedHide した作者の返信では
      // 親投稿の件数を増やさない (詳細を開いても見えない返信で件数だけ増えていた)。
      if (isHiddenPost(reply)) return;
      const parentId = reply.parentId as string;
      const rootId = payload?.rootPostId as string | undefined;
      // 1941 #12: 対象行が無ければ全体再描画しない。ネスト返信も同様。
      if (rootId && parentId !== rootId) return;
      if (!(postsRef.current || []).some((p: any) => p.id === parentId)) return;
      // 1941 #4: 取得中スナップショットで返信件数が巻き戻らないよう控える。
      recordLivePatch(parentId, (base: any) =>
        base._count
          ? { ...base, _count: { ...base._count, replies: (base._count.replies ?? 0) + 1 } }
          : base
      );
      setPosts((prev) => {
        // 2026-11-29 19:41 #1: 読込中 (posts: null) は null のまま返し、
        // [] に変えない (スケルトン表示を維持する)。
        if (!prev) return prev;
        let changed = false;
        const next = prev.map((p: any) => {
          // 2026-11-23 1141 #3: ネスト返信 (parentId !== rootId) ではルート投稿の
          // 件数を増やさない。Prisma の _count.replies は直下の子だけを数えるため、
          // ルートを増やすと表示だけがリロードまで膨らんでいた。
          if (p.id !== parentId) return p;
          if (rootId && parentId !== rootId) return p;
          const replies = (p._count?.replies ?? 0) + 1;
          changed = true;
          return { ...p, _count: { ...(p._count || {}), replies } };
        });
        return changed ? next : prev;
      });
    };
    s.on("post:reply", onReply);
    // 19:41 #1: 他のユーザーの削除・編集をタイムラインへ即時反映する。
    const onDeleted = (payload: any) => {
      // pushPostDeleted は { postId } を送る (文字列の旧形式も許容)。
      const deletedId = typeof payload === "string" ? payload : payload?.postId;
      if (!deletedId) return;
      // 1941 #26: フォロー確認待ちの投稿が後から復活しないよう墓標を残す。
      tombstoneRef.current.set(deletedId, Date.now());
      // 2026-12-13 連続スイープ 0341 #8: ピルに数えた投稿の削除は
      // 件数からも引く (素の行・リポスト行のどちらのキーでも)。
      dropNewPillKeys((_key, entry) => entry.postId === deletedId);
      liveUpdatedRef.current.delete(deletedId);
      // 1941 #12: 対象行 (本体・引用枠) が無ければ全体再描画しない。
      if (!(postsRef.current || []).some((p: any) => p.id === deletedId || p.quotePost?.id === deletedId)) return;
      setPosts((prev) => {
        // 2026-11-29 19:41 #1: 読込中 (posts: null) は null のまま返す。
        if (!prev) return prev;
        return prev.flatMap((p: any) => {
          if (p.id === deletedId) return [];
          // 03:41 #3: 引用先の削除は、引用ブロックだけ消す (引用した行は残す)。
          // 2026-11-24 19:41 #3: quotePost: null と同時に quoteHidden: true
          // を立てる (立てないと PostCard の専用文言が出ず、引用枠が無言で消える。
          // リロード時の shapePost と同じ表示にする)。
          if (p.quotePost?.id === deletedId) return [{ ...p, quotePost: null, quoteHidden: true }];
          return [p];
        });
      });
    };
    // 2026-11-29 19:41 #9: _sortAt (無ければ createdAt) の降順に並べ直す。
    // リポスト解除で素の行に戻したとき、リポスト時刻の位置に残らないようにする。
    // 2026-12-09 19:41 #7: onVisibilityNarrowed でも使うため、onRepostRemoved
    // の中からここへ引き上げた。
    const sortFeedRows = (list: any[]) => {
      // 2026-12-13 連続スイープ 1941 #23: おすすめはスコア順のため
      // 時系列に並び直さない (他人のリポスト解除／限定化だけで表示中の
      // ランキングが組み替わっていた)。対象行はその場で置換／除去され、
      // 順位は次回取得で再計算される。
      if (scopeRef.current === "recommended") return list;
      // 2026-12-12 連続スイープ 1941 #18: 先頭のブースト済みアナウンス
      // (サーバーが作成時刻より前に置く。_sortAt は持たない) は再ソート
      // 対象から外して先頭ブロックのまま残す。全体を時系列で並べ直すと
      // アナウンスが時系列位置へ落ちていた。先頭でないアナウンス
      // (6件目以降など) は通常どおり時系列で並ぶ。
      let head = 0;
      while (head < list.length && list[head].isAnnouncement && !list[head].repostedBy) head++;
      const rest = list.slice(head).sort((a, b) => {
        const ka = a._sortAt || a.createdAt || "";
        const kb = b._sortAt || b.createdAt || "";
        return kb > ka ? 1 : kb < ka ? -1 : 0;
      });
      return [...list.slice(0, head), ...rest];
    };
    const toPlainRow = (p: any) => {
      const { repostedBy, repostId, ...rest } = p;
      // 2026-12-12 連続スイープ 0341 #1: reposted も false にする。
      // ...rest には reposted: true が残るため、行キーが rp-… から素の
      // id に変わって PostCard が再マウントされると useState(!!post.reposted)
      // が true で初期化され「リポスト済み」表示に戻り、次の一押しが
      // 逆操作 (再リポスト) になっていた。
      return { ...rest, reposted: false, _sortAt: p.createdAt };
    };
    // 2026-11-17 19:41 連続スイープ #2: リポストの解除を即時反映する。
    // リポスト行は repostId 付きで一覧に入っているため、該当行だけ外す。
    // 03:41 #2: ただし作者をフォローしている場合は素の投稿が一覧に残るはず
    // なので、行を残してリポスト情報だけ外す。フォロー中でない場合だけ行を外す。
    const onRepostRemoved = async (payload: any) => {
      const removedId = typeof payload === "string" ? payload : payload?.repostId;
      if (!removedId) return;
      // 2026-12-13 連続スイープ 0341 #8: ピルに数えたリポスト行の
      // 解除は件数からも引く (表示済み行なら数えていないため無効)。
      dropNewPillKeys((key) => key === `rp-${removedId}`);
      // 1941 #10: 行が無くても解除を控える。フォロー確認待ち・取得中
      // スナップショットで解除済みリポスト行が復活しないようにする。
      removedRepostRef.current.set(removedId, Date.now());
      const row = (postsRef.current || []).find((p: any) => p.repostId === removedId);
      // 1941 #12: 対象行が無ければ全体再描画しない。
      if (!row) return;
      // (toPlainRow / sortFeedRows は onVisibilityNarrowed でも使うため、
      //  2026-12-09 19:41 #7 でこの useEffect の先頭側へ引き上げた)
      const removeRow = () =>
        setPosts((prev) => {
          if (!prev || !prev.some((p: any) => p.repostId === removedId)) return prev;
          return prev.filter((p: any) => p.repostId !== removedId);
        });
      const keepAsPlain = () =>
        setPosts((prev) => {
          if (!prev || !prev.some((p: any) => p.repostId === removedId)) return prev;
          return sortFeedRows(prev.map((p: any) => (p.repostId === removedId ? toPlainRow(p) : p)));
        });
      // 2026-12-12 連続スイープ 1941 #17: リストタブでは素の投稿は
      // メンバー作者のものだけが残る (リスト TL REST と同じ)。非メンバー
      // 作者の投稿はメンバーのリポスト行としてだけ入るため、解除後は
      // scope=ids 再取得 (可視性しか見ない) に頼らず行を外す。自分の
      // 投稿でも自分が非メンバーなら同じ。メンバー一覧が未取得/500件超
      // で切り捨てられている間は判定できないため fail-open で従来経路へ。
      const scopeNow = scopeRef.current;
      if (
        scopeNow.startsWith("list:") &&
        listMembersLoadedRef.current &&
        !listMembersTruncatedRef.current &&
        row.author?.id &&
        !listMemberIdsRef.current.has(row.author.id)
      ) {
        removeRow();
        return;
      }
      // 自分の投稿はフォロー関係なく一覧に残る。
      if (row.author?.id && row.author.id === session?.user?.id) {
        keepAsPlain();
        return;
      }
      // 2026-12-10 連続スイープ 1941 #6: おすすめ／すべてタブは公開投稿を
      // フォロー有無に関係なく返すため、リポスト解除でも素の行は残す
      // (フォロー中タブだけがフォロー判定で決まる)。scope は ref 経由で
      // 読む (ソケットハンドラは登録時の値を閉じ込めるため。scopeNow は
      // 上の 1941 #17 判定で取得済み)。
      if (scopeNow === "recommended" || scopeNow === "all") {
        keepAsPlain();
        return;
      }
      // 親しい友達タブはフォロー有無では決まらないため、フォロー判定を
      // 飛ばして下の scope=ids 再取得で判定する (返ってくれば残し、
      // 返ってこなければ外す)。
      // 2026-12-11 連続スイープ 1941 #2: リストタブも同じ。リスト TL は
      // フォロー有無に関係なくメンバー投稿を返すため、フォロー判定を飛ばし、
      // 下の scope=ids 再取得で判定する。
      if (scopeNow !== "close" && !scopeNow.startsWith("list:")) {
        // 1941 #13: フォロー状態は作者ごとのプロフィール API ではなく
        // フォロー中 ID 集合で判定する。
        if (row.author?.id) {
          const followingIds = await ensureFollowingIds().catch(() => null);
          // 2026-12-13 連続スイープ 0341 #6: 確認中にタブが切り替わって
          // いたら、旧タブの判定 (フォロー中タブ基準) を新タブの一覧へ
          // 適用しない (おすすめ等では素の行が残るはずの行を消していた)。
          if (scopeRef.current !== scopeNow) return;
          if (followingIds) {
            if (followingIds.has(row.author.id)) keepAsPlain();
            else removeRow();
            return;
          }
        }
      }
      // フォロー状態が取れない場合のフォールバック: 投稿1件を再取得し、
      // 返ってくれば素の行として残し、返ってこなければ外す。
      // 2026-12-11 連続スイープ 0341 #5: 再取得の一時的な失敗時は素の行を残す
      // (fail-open)。従来は失敗時に removeRow() し、まだ見られるはずの行を消していた。
      const refetched = await refetchSinglePost(row.id);
      // 2026-12-13 連続スイープ 0341 #6: 再取得中にタブが切り替わって
      // いたら旧タブの判定を新タブの一覧へ適用しない (上のフォロー
      // 確認と同じ照合)。
      if (scopeRef.current !== scopeNow) return;
      if (refetched === null) {
        keepAsPlain();
      } else if (refetched.visible) {
        const plain = refetched.post;
        setPosts((prev) => {
          if (!prev || !prev.some((p: any) => p.repostId === removedId)) return prev;
          return sortFeedRows(prev.map((p: any) => (p.repostId === removedId ? plain : p)));
        });
      } else {
        removeRow();
      }
    };
    // 2026-11-17 11:41 #1: 公開→限定へ狭めた編集。限定化した投稿は
    // 他人の一覧から外す (投稿者本人は自分の限定投稿を今も見られるので外さない)。
    const onVisibilityNarrowed = async (payload: any) => {
      const narrowedId = payload?.postId;
      if (!narrowedId) return;
      // 1941 #26: フォロー確認待ちの投稿が限定化前の内容で挿入されない
      // よう墓標を残す (まだ見られる場合は確認側の再取得で最新値を出す)。
      tombstoneRef.current.set(narrowedId, Date.now());
      // 1941 #12: 表示行にも新着ピルにも無い投稿は再取得しない
      // (墓標だけで、確認待ち・取得中スナップショットの復活は防げる)。
      const displayedNow = (postsRef.current || []).some(
        (p: any) => p.id === narrowedId || p.quotePost?.id === narrowedId
      );
      const pillCounted = Array.from(newPillKeysRef.current.values()).some((e) => e.postId === narrowedId);
      if (!displayedNow && !pillCounted) return;
      // 2026-12-08 1141 #3: 作者本人も早期 return しない。公開→限定へ
      // 狭めた本人の他タブは、scope=ids で再取得して行を残したまま最新値へ
      // 更新する (従来は return し、何も届かなかった)。
      // 2026-11-23 日次 #2: 公開→限定への編集でも、まだ見られる範囲
      // (公開→フォロワー限定でフォロワー等) なら行を残す。無条件で外していた
      // ため、見られるはずのフォロワー一覧からも消えていた。
      // scope=ids は可視性で弾かれる投稿を返さないため、返ってくれば残し、
      // 返ってこなければ外す (フォロー／親しい友達の判定をクライアントで
      // 持つ必要がない)。
      // 2026-12-11 連続スイープ 0341 #5: 再取得の一時的な失敗時 (429 等) は
      // 行を残す (fail-open)。従来は失敗を「見えなくなった」と扱い、まだ見られる
      // はずの行を手動更新まで消していた。
      const refetched = await refetchSinglePost(narrowedId);
      if (refetched === null) return;
      const stillVisible = refetched.visible;
      // 2026-12-13 連続スイープ 0341 #8: 見られなくなった投稿はピルの
      // 件数からも引く (まだ見られる場合は数えたまま残す)。
      if (!stillVisible) dropNewPillKeys((_key, entry) => entry.postId === narrowedId);
      const freshPost = stillVisible ? refetched.post : null;
      // 1941 #23: 対象行 (本体・引用枠とも) が無ければ一覧に触らない
      // (全体の再ソートで無関係な行まで並び替えていた)。
      const current = postsRef.current;
      if (current && !current.some((p: any) => p.id === narrowedId || p.quotePost?.id === narrowedId)) return;
      setPosts((prev) => {
        // 2026-11-29 19:41 #1: 読込中 (posts: null) は null のまま返す。
        if (!prev) return prev;
        // 2026-12-09 19:41 #7: 置き換え後に _sortAt 降順へ並べ直す。
        return sortFeedRows(prev.flatMap((p: any) => {
          if (p.id === narrowedId) {
            if (!stillVisible) return [];
            // リポスト行だった場合はリポスト情報を引き継ぐ (素の投稿に
            // 化けてリポスト時刻の位置に残るのを防ぐ。_sortAt は
            // リポスト時刻のままなので位置も変わらない)。
            if (p.repostId) {
              return [{ ...freshPost, repostedBy: p.repostedBy, repostId: p.repostId, _sortAt: p._sortAt }];
            }
            return [freshPost];
          }
          // 03:41 #3: 引用先の限定化は、見られなくなった引用ブロックだけ隠す。
          // 見られる場合は引用ブロックを最新化する。
          // 2026-11-24 19:41 #3: 見られなくなった場合は quoteHidden: true
          // も立てる (onDeleted と同じく PostCard の専用文言を出すため)。
          if (p.quotePost?.id === narrowedId) {
            return stillVisible ? [{ ...p, quotePost: freshPost }] : [{ ...p, quotePost: null, quoteHidden: true }];
          }
          return [p];
        }));
      });
    };
    const onUpdated = (updated: any) => {
      if (!updated?.id) return;
      // 1941 #4/#10: 表示中の行が無くても編集を控える。取得中
      // スナップショット・フォロー確認待ち配信が編集前本文や
      // センシティブ化前の状態で復活しないようにする。再公開・
      // 限定解除の編集では墓標も解除する。
      tombstoneRef.current.delete(updated.id);
      recordLivePatch(updated.id, (base: any) => ({
        ...base,
        ...updated,
        _count: updated._count
          ? { ...updated._count, replies: updated._count.replies ?? base._count?.replies }
          : base._count,
        reactions: base.reactions,
        liked: base.liked,
        reposted: base.reposted ?? updated.reposted,
        bookmarked: base.bookmarked ?? updated.bookmarked,
        poll: updated.poll
          ? { ...updated.poll, myVotes: base.poll?.myVotes ?? updated.poll.myVotes }
          : base.poll,
      }));
      // 2026-12-13 連続スイープ 0341 #8: 編集でミュートワード等に
      // 該当するようになった投稿は、ピルに数えた分も引く (表示済み行は
      // 下の flatMap が外す)。
      if (isHiddenPost(updated)) dropNewPillKeys((_key, entry) => entry.postId === updated.id);
      // 1941 #12: 対象行 (本体・引用枠) が無ければ全体再描画しない。
      if (!(postsRef.current || []).some((p: any) => p.id === updated.id || p.quotePost?.id === updated.id)) return;
      setPosts((prev) => {
        // 2026-11-29 19:41 #1: 読込中 (posts: null) は null のまま返す。
        if (!prev) return prev;
        return prev.flatMap((p: any) => {
          if (p.id === updated.id) {
            const merged = {
              ...p,
              ...updated,
              // 2026-12-08 0341 #2: 編集配信は _count.replies を載せない
              // (生件数のため)。配信に replies が無いときは手元の可視件数を
              // 残す。返信削除時も 2026-12-11 連続スイープ 0341 #4 で replies を
              // 載せなくなったため、削除直後は手元の件数のまま次回取得で直る。
              _count: updated._count
                ? { ...updated._count, replies: updated._count.replies ?? p._count?.replies }
                : p._count,
              // 2026-12-10 連続スイープ 1941 #1: 編集配信の reactions /
              // liked は編集者のもので、閲覧者の reacted を上書きしては
              // いけない。編集でリアクションは変わらないため手元のものを
              // 常に残す (0341 #5 の poll.myVotes 温存と同型。配信側でも
              // 除去済みだが、他経路の pushPostUpdated に備えた両面修正)。
              reactions: p.reactions,
              liked: p.liked,
              // 1941 #2: 配信は閲覧者中立 (false) のため手元の値を優先する。
              reposted: p.reposted ?? updated.reposted,
              bookmarked: p.bookmarked ?? updated.bookmarked,
              // 2026-12-09 19:41 #5: 配信される poll は配信側で myVotes が
              // 空にされているため、手元の自分の票を残す (丸ごと上書きすると
              // 投票済みの閲覧者の票表示が消え、投票フォームに戻ってしまう)。
              poll: updated.poll
                ? { ...updated.poll, myVotes: p.poll?.myVotes ?? updated.poll.myVotes }
                : p.poll,
            };
            // 11:41 #23: 編集でミュートワード等を含むようになったら行を外す
            // (onNew と同じ isHiddenPost 判定。本文・引用・投票文が対象)。
            // 逆にミュートワードが消えた投稿を再表示はしない (除去のみ)。
            if (isHiddenPost(merged)) return [];
            // 2026-12-08 0341 #5: 引用先作者がミュート／ブロック対象なら引用枠だけ隠す。
            return [stripHiddenQuote(merged)];
          }
          // 03:41 #3: 引用先の編集は引用ブロックにも反映する。
          if (p.quotePost?.id === updated.id) {
            const mergedQuote = {
              ...p.quotePost,
              ...updated,
              // 2026-12-10 連続スイープ 1941 #1: 引用先の編集配信もトップと
              // 同じく編集者の reactions / liked を含むため、手元のものを残す。
              reactions: p.quotePost?.reactions,
              liked: p.quotePost?.liked,
              // 2026-12-08 0341 #2: 編集配信は _count.replies を載せないため、
              // 無いときは引用元の手元の可視件数を残す (上と同じ)。
              _count: updated._count
                ? { ...updated._count, replies: updated._count.replies ?? p.quotePost?._count?.replies }
                : p.quotePost?._count,
              // 2026-12-09 19:41 #5: 引用先の投票もトップと同じく手元の
              // 自分の票を残す (配信側で myVotes が空にされているため)。
              poll: updated.poll
                ? { ...updated.poll, myVotes: p.quotePost?.poll?.myVotes ?? updated.poll.myVotes }
                : p.quotePost?.poll,
            };
            // 11:41 #23: 引用先の編集で引用文がミュートワード等を含む
            // ようになった場合も、その引用を含む行を外す。
            if (isHiddenPost({ ...p, quotePost: mergedQuote })) return [];
            // 2026-12-08 0341 #5: 引用先作者がミュート／ブロック対象なら引用枠だけ隠す。
            return [stripHiddenQuote({ ...p, quotePost: mergedQuote })];
          }
          return [p];
        });
      });
    };
    // 2026-12-13 連続スイープ 0341 #5: windowing で画面外に出たカードは
    // アンマウントされ、カード内の post:counts / poll:updated 購読
    // (PostCard) が止まるため、他人のいいね件数・投票結果が親 posts の
    // 古い値のまま再マウント時に戻っていた。ホーム側でも同じイベントを
    // 購読して親 posts の該当行 (素の行・リポスト行・引用枠) を更新し、
    // 再マウント時の初期値を最新にする。表示中カードは従来どおり
    // カード内購読でも更新される (同じサーバー絶対値のため二重加算に
    // ならない。reactions の reacted / poll の myVotes は手元のものを
    // 温存し、❤️・スーパーいいね行が無い場合は新規追加しない
    // (PostCard の 0341 #2 / 1941 #20 と同じ理由)。
    const applyCountsToRow = (p: any, payload: any) => {
      let next = p;
      const countPatch: any = {};
      if (typeof payload.reposts === "number" && p._count?.reposts !== payload.reposts) countPatch.reposts = payload.reposts;
      if (typeof payload.replies === "number" && p._count?.replies !== payload.replies) countPatch.replies = payload.replies;
      if (typeof payload.quotes === "number" && p._count?.quotedBy !== payload.quotes) countPatch.quotedBy = payload.quotes;
      if (Object.keys(countPatch).length > 0) {
        next = { ...next, _count: { ...(p._count || {}), ...countPatch } };
      }
      const raw = Array.isArray(p.reactions) ? p.reactions : null;
      if (raw && (typeof payload.likes === "number" || typeof payload.superLikes === "number")) {
        let reactions = raw;
        let reactionsChanged = false;
        const patchReactionCount = (emoji: string, count: number) => {
          const idx = reactions.findIndex((r: any) => r.emoji === emoji && typeof r.count === "number");
          if (idx < 0 || reactions[idx].count === count) return;
          reactions = [...reactions];
          reactions[idx] = { ...reactions[idx], count };
          reactionsChanged = true;
        };
        if (typeof payload.likes === "number") patchReactionCount("❤️", payload.likes);
        if (typeof payload.superLikes === "number") patchReactionCount("super:❤️", payload.superLikes);
        if (reactionsChanged) next = { ...next, reactions };
      }
      return next;
    };
    const onCounts = (payload: any) => {
      if (!payload?.postId) return;
      const rows = postsRef.current;
      const present = !!rows && rows.some((p: any) => p.id === payload.postId || p.quotePost?.id === payload.postId);
      // 1941 #4: 取得中スナップショットで件数が巻き戻らないよう控える
      // (表示中か取得中のときだけ。全投稿分は控えない)。
      if (present || refreshingRef.current !== 0 || firstPageLoadingRef.current !== 0 || loadMoreActiveRef.current) {
        recordLivePatch(payload.postId, (base: any) => ({
          ...base,
          _count: {
            ...(base._count || {}),
            ...(typeof payload.reposts === "number" ? { reposts: payload.reposts } : {}),
            ...(typeof payload.replies === "number" ? { replies: payload.replies } : {}),
            ...(typeof payload.quotes === "number" ? { quotedBy: payload.quotes } : {}),
          },
        }));
      }
      if (!present) return;
      setPosts((prev) => {
        if (!prev) return prev;
        let changed = false;
        const next = prev.map((p: any) => {
          let row = p;
          if (p.id === payload.postId) row = applyCountsToRow(row, payload);
          if (row.quotePost?.id === payload.postId) {
            const quote = applyCountsToRow(row.quotePost, payload);
            if (quote !== row.quotePost) row = { ...row, quotePost: quote };
          }
          if (row !== p) changed = true;
          return row;
        });
        return changed ? next : prev;
      });
    };
    const mergePollIntoRow = (p: any, poll: any) => {
      if (!p.poll) return p;
      const myVotes = p.poll.myVotes?.length ? p.poll.myVotes : poll.myVotes ?? [];
      const sameTotals =
        p.poll.totalVotes === poll.totalVotes &&
        Array.isArray(p.poll.options) &&
        Array.isArray(poll.options) &&
        p.poll.options.length === poll.options.length &&
        p.poll.options.every((o: any, i: number) => o.id === poll.options[i].id && o.count === poll.options[i].count);
      if (sameTotals && myVotes === p.poll.myVotes) return p;
      return { ...p, poll: { ...poll, myVotes } };
    };
    const onPollUpdated = (payload: any) => {
      if (!payload?.postId || !payload.poll) return;
      const rows = postsRef.current;
      const present = !!rows && rows.some((p: any) => p.id === payload.postId || p.quotePost?.id === payload.postId);
      if (present || refreshingRef.current !== 0 || firstPageLoadingRef.current !== 0 || loadMoreActiveRef.current) {
        recordLivePatch(payload.postId, (base: any) => ({
          ...base,
          poll: { ...payload.poll, myVotes: base.poll?.myVotes?.length ? base.poll.myVotes : payload.poll.myVotes ?? [] },
        }));
      }
      if (!present) return;
      setPosts((prev) => {
        if (!prev) return prev;
        let changed = false;
        const next = prev.map((p: any) => {
          let row = p;
          if (p.id === payload.postId) row = mergePollIntoRow(row, payload.poll);
          if (row.quotePost?.id === payload.postId) {
            const quote = mergePollIntoRow(row.quotePost, payload.poll);
            if (quote !== row.quotePost) row = { ...row, quotePost: quote };
          }
          if (row !== p) changed = true;
          return row;
        });
        return changed ? next : prev;
      });
    };
    s.on("post:deleted", onDeleted);
    s.on("post:updated", onUpdated);
    s.on("post:repost-removed", onRepostRemoved);
    s.on("post:visibility-narrowed", onVisibilityNarrowed);
    s.on("post:counts", onCounts);
    s.on("poll:updated", onPollUpdated);
    return () => {
      s.off("post:new", onNew);
      s.off("post:reply", onReply);
      s.off("post:deleted", onDeleted);
      s.off("post:updated", onUpdated);
      s.off("post:repost-removed", onRepostRemoved);
      s.off("post:visibility-narrowed", onVisibilityNarrowed);
      s.off("post:counts", onCounts);
      s.off("poll:updated", onPollUpdated);
    };
    // prependPost は scope を閉じ込めるため deps に入れる (タブ切替で
    // ハンドラを登録し直し、古いスコープへの誤挿入を防ぐ)。
  }, [session?.user?.id, prependPost, countNewPost, dropNewPillKeys, ensureFollowingIds, recordLivePatch]);

  // 2026-12-15 再修正: 補助フィルタが揃わない間 post:new は保留されるが、
  // 補助APIが落ち続けると他人の新着が一切反映されなかった。保留分が
  // ある間は30秒ごとにサーバー側で除外済みの一覧を取り直し、ライブ
  // 判定を緩めずに新着を反映する。
  useEffect(() => {
    if (auxReady) return;
    const t = window.setInterval(() => {
      if (pendingLiveRef.current.length > 0) void refresh();
    }, 30000);
    return () => window.clearInterval(t);
  }, [auxReady, refresh]);

  // 1941 #11: 補助フィルタが揃ったら、保留していた post:new を
  // 通常判定で流し直す。
  useEffect(() => {
    if (!auxReady) return;
    const queued = pendingLiveRef.current;
    if (queued.length === 0) return;
    pendingLiveRef.current = [];
    queued.forEach((entry: any) => onNewRef.current?.(entry.post ?? entry, entry.queuedAt));
  }, [auxReady]);

  // 2026-11-28 0341 #1: モーダルコンポーザーからの投稿を即時反映する
  // (ComposePostModal が app:post-created で投稿を渡す。ホームの
  // inline コンポーザーは onPosted={prependPost} で直接渡すが、モーダルは
  // 画面を跨いで使われるため window イベント経由にする)。
  // 自分の投稿は onNew のソケット経路では弾かれるため二重反映しない。
  useEffect(() => {
    const onPostCreated = (e: Event) => {
      const post = (e as CustomEvent).detail?.post;
      if (post) prependPost(post);
    };
    window.addEventListener("app:post-created", onPostCreated);
    return () => window.removeEventListener("app:post-created", onPostCreated);
  }, [prependPost]);

  // ピルをタップしたときだけ新着を先頭へ反映し、最上部へスクロールする。
  const showNewPosts = useCallback(async () => {
    // 2026-11-23 日次 #5: ピルは refresh の成功時に消える (失敗時は残す)。
    // 2026-12-09 19:41 #12: refresh の失敗時はスクロールしない (失敗した
    // のに古い一覧の先頭へ飛ぶとスクロール位置を失う。ピルは残るため再試行できる)。
    const ok = await refresh();
    if (ok) scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  }, [refresh]);

  // 2026-12-07 日次 #10: 既にアクティブなタブを再タップしたら、先頭へ
  // 戻して更新する (X と同じ)。別タブへの切替は従来通り setScope のみ。
  // おすすめ／フォロー中／親しい友達／ピン留めリストの全タブで同じ挙動。
  // 「すべて」スコープはホームにタブ UI が無いため対象外。
  const handleScopeTab = useCallback((target: string) => {
    if (scope === target) {
      scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
      void refresh();
    } else {
      setScope(target);
    }
  }, [scope, refresh]);

  return (
    <div className="relative flex-1 overflow-hidden flex justify-center bg-primary min-w-0">
      {timelineScrollTop > 1200 && (
        <button type="button" aria-label="一番上へ戻る" title="一番上へ戻る"
          onClick={() => scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" })}
          className="absolute bottom-24 md:bottom-6 left-4 z-20 rounded-full border border-app bg-secondary p-3 text-primary shadow-lg">
          <ArrowUp size={18} aria-hidden />
        </button>
      )}
      <div
        ref={scrollRef}
        className="timeline-shell flex-1 overflow-y-auto min-w-0"
        aria-busy={!posts}
        onScroll={() => {
          // 2026-11-23 リアルタイム投稿: 自分で最上部まで戻ったら、
          // 溜まっていた新着を読み込んで反映する (ピルのタップと同じ)。
          // 従来はピルを消すだけで投稿が一覧に出てこなかった。
          // refresh() が newCount を 0 にする。読込中は refresh が
          // 何もしないためピルは残り、後からタップで拾える。
          if ((scrollRef.current?.scrollTop ?? 0) < 40 && newCount > 0) refresh();
          // 2026-12-07 軽量化C班: windowing 用のスクロール位置を
          // rAF で間引いて追う (毎スクロールイベントの setState を避ける)。
          if (scrollRafRef.current) return;
          scrollRafRef.current = requestAnimationFrame(() => {
            scrollRafRef.current = 0;
            setTimelineScrollTop(scrollRef.current?.scrollTop ?? 0);
          });
        }}
      >
        <ExperiencePageHeader
          compact
          eyebrow="YOUR SPACE"
          title="ホーム"
          description="おすすめとフォロー中の最新ポスト"
          icon={<Sparkles size={19} />}
        />
        <header className="sticky top-0 bg-primary/90 backdrop-blur-xl border-b border-app z-10">
          <div className="flex relative overflow-x-auto">
            <TabBtn active={scope === "recommended"} onClick={() => handleScopeTab("recommended")}>おすすめ</TabBtn>
            <TabBtn active={scope === "following"} onClick={() => handleScopeTab("following")}>フォロー中</TabBtn>
            {/* ショート動画フィードは専用ページ (/videos) の縦スワイプ表示のため、
                タブはリンクにする。既存タブの scope 切替は変えない。 */}
            <Link
              href="/videos"
              className="flex min-w-0 flex-1 items-center justify-center py-4 text-[15px] font-medium text-muted transition-colors hover:bg-secondary/50 focus-visible:outline-none"
            >
              <span className="inline-flex items-center gap-1"><Clapperboard size={14} className="opacity-70" />動画</span>
            </Link>
            {/* 2026-11-27 AI-UI第3波 3-4: 「親しい友達」(scope=close) と
                ピン留めリストを1つの末尾「…」メニューに統合 (タブ行は
                おすすめ／フォロー中の2つに。2026-11-24 19:41 #1 の
                close 入口はこのメニュー項目が引き継ぐ)。 */}
            <button
              ref={listsMenuButtonRef}
              type="button"
              onClick={() => setListsMenuOpen((v) => !v)}
              aria-label="その他"
              aria-haspopup="true"
              aria-expanded={listsMenuOpen}
              title={activeList ? `リスト: ${activeList.name}` : scope === "close" ? "親しい友達" : "その他"}
              className={`shrink-0 min-w-[44px] min-h-[44px] px-3 text-muted hover:text-primary transition-colors focus-visible:outline-none ${scope.startsWith("list:") || scope === "close" ? "text-primary" : ""}`}
            >
              <MoreHorizontal size={18} className={scope.startsWith("list:") || scope === "close" ? "text-[var(--accent)]" : ""} />
            </button>
            <button
              onClick={() => { scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" }); void refresh(); }}
              disabled={refreshing}
              className="shrink-0 min-w-[44px] min-h-[44px] px-3 text-muted hover:text-primary transition-colors disabled:opacity-50"
              title="フィードを更新"
              aria-label="フィードを更新"
            >
              <RefreshCw size={18} className={refreshing ? "animate-spin" : ""} />
            </button>
            {/* 0341 #15: Studioは通常フロー内 (旧absolute重なりは解消済み)。
                タブ側を min-w-0 にしてモバイル幅でも「…」・更新・Studioが
                横スクロールなしで収まるようにする。 */}
            <Link
              href="/studio"
              className="md:hidden shrink-0 min-w-[44px] min-h-[44px] inline-flex items-center justify-center text-muted hover:text-[var(--accent)] transition-colors press-scale"
              aria-label="Xcord AI Studio"
              title="Xcord AI Studio"
            >
              <Sparkles size={22} />
            </Link>
          </div>
          {(scope === "close" || scope.startsWith("list:")) && (
            <div className="flex items-center gap-2 border-t border-app px-4 py-2 text-sm">
              {scope === "close" ? <Users size={14} className="shrink-0 text-[var(--accent)]" /> : <Pin size={14} className="shrink-0 text-[var(--accent)]" />}
              <span className="min-w-0 truncate font-bold text-primary">
                {scope === "close" ? "親しい友達" : activeList ? activeList.name : "リスト"}
              </span>
              <button
                type="button"
                onClick={() => handleScopeTab("recommended")}
                className="ml-auto inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-full px-2 text-xs text-muted hover:text-primary"
                aria-label="おすすめに戻る"
              >
                <X size={14} /> おすすめに戻る
              </button>
            </div>
          )}
          {listsMenuOpen && (
            <>
              <div ref={listsMenuRef} className="absolute right-2 top-full z-30 mt-1 w-64 overflow-hidden rounded-xl border border-app bg-primary shadow-xl">
                <button
                  type="button"
                  aria-current={scope === "close" ? true : undefined}
                  onClick={() => { handleScopeTab("close"); setListsMenuOpen(false); }}
                  className={`flex w-full min-h-[44px] items-center gap-2 px-3 py-2 text-left text-sm transition-colors hover:bg-secondary/50 ${scope === "close" ? "font-bold text-primary" : "text-primary"}`}
                >
                  <Users size={14} className="shrink-0 opacity-70" />
                  <span className="min-w-0 truncate">親しい友達</span>
                </button>
                <div className="px-3 pt-2.5 pb-1 text-xs font-bold text-muted">ピン留めリスト</div>
                {(Array.isArray(pinnedLists) ? pinnedLists : []).map((l: any) => (
                  <div key={l.id} className="flex items-center">
                    <button
                      type="button"
                      aria-current={scope === `list:${l.id}` ? true : undefined}
                      onClick={() => { handleScopeTab(`list:${l.id}`); setListsMenuOpen(false); }}
                      className={`flex min-w-0 flex-1 min-h-[44px] items-center gap-2 px-3 py-2 text-left text-sm transition-colors hover:bg-secondary/50 ${scope === `list:${l.id}` ? "font-bold text-primary" : "text-primary"}`}
                    >
                      <Pin size={14} className="shrink-0 opacity-70" />
                      <span className="min-w-0 truncate">{l.name}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void unpinList(l.id)}
                      className="shrink-0 inline-flex min-w-[44px] min-h-[44px] items-center justify-center p-2 text-muted hover:text-red-400"
                      title="固定を外す"
                      aria-label={`${l.name} の固定を外す`}
                    >
                      <X size={14} />
                    </button>
                  </div>
                ))}
                {!Array.isArray(pinnedLists) && !pinnedListsError && (
                  <div className="px-3 py-2 text-sm text-muted">読み込み中…</div>
                )}
                {!Array.isArray(pinnedLists) && !!pinnedListsError && (
                  <div className="px-3 py-2 text-sm text-muted">
                    リストを読み込めませんでした
                    <button type="button" onClick={() => void mutatePinnedLists()} className="ml-2 font-medium text-primary hover:underline">再試行</button>
                  </div>
                )}
                {Array.isArray(pinnedLists) && pinnedLists.length === 0 && (
                  <div className="px-3 py-2 text-sm text-muted">ピン留めしたリストはありません</div>
                )}
                <Link
                  href="/lists"
                  onClick={() => setListsMenuOpen(false)}
                  className="flex min-h-[44px] items-center border-t border-app px-3 py-2 text-sm font-medium text-primary transition-colors hover:bg-secondary/50"
                >
                  すべてのリスト
                </Link>
              </div>
            </>
          )}
        </header>

        {newCount > 0 && (
          <div className="sticky top-14 z-20 h-0 flex justify-center pointer-events-none">
            <button
              onClick={showNewPosts}
              className="pointer-events-auto mt-2 px-4 py-2 rounded-full accent-bg text-white text-sm font-bold shadow-lg press-scale animate-fade-in craft-new-posts"
            >
              ↑ {newCount}件の新しいポストを表示
            </button>
          </div>
        )}


        <BdrStrip />
        <div id="mobile-compose-anchor" className="hidden md:block">
          <PostComposer onPosted={prependPost} />
        </div>

        {feedError && (
          <div role="alert" className="mx-4 my-4 rounded-xl border border-app bg-secondary/70 px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-primary">タイムラインを読み込めませんでした</p>
              <p className="text-xs text-muted mt-1">{posts && posts.length > 0 ? "表示中の投稿はそのまま保持しています。" : "通信状態を確認して、もう一度お試しください。"}</p>
            </div>
            <button type="button" onClick={refresh} disabled={refreshing} className="btn-ghost shrink-0 px-3 py-2 text-sm disabled:opacity-50">
              {refreshing ? "再試行中…" : "再試行"}
            </button>
          </div>
        )}
        {!posts && <TimelineSkeleton />}
        {/* 2026-11-23 1141 #6: 投稿はあるが全件ミュートワード等で弾かれた
            ときは、下の注記だけを出し「まだ投稿がありません」は出さない。 */}
        {/* 2026-12-09 19:41 #14: hasMore が true のときは空表示を出さず、
            下のセンチネルで続きを読み込む (1 ページ目が 0 件でも奥に投稿がある)。 */}
        {visiblePosts?.length === 0 && !feedError && (!posts || posts.length === 0) && !hasMore && (
          <EmptyState
            art="🐳"
            title="まだ投稿がありません"
            sub=""
            action={
              <Link href="/explore" className="inline-flex items-center justify-center rounded-full px-4 py-2 text-sm font-semibold accent-bg text-white hover:brightness-110 transition">
                話題を探す
              </Link>
            }
          />
        )}
        {/* 03:41 #7 / 2026-11-23 1141 #6: 投稿はあるが全件非表示の
            ときの注記。2か所に分かれていた表示を1か所にまとめた。 */}
        {posts && posts.length > 0 && visiblePosts && (visiblePosts.length === 0 || renderedPosts?.length === 0) && (
          <div className="p-8 text-center text-muted animate-fade-in">非表示の投稿があります</div>
        )}
        {/* 2026-12-07 軽量化C班: windowing — ビューポート周辺だけ描画し、
            前後は高さスペーサーで置き換える (並び・キーは従来どおり)。 */}
        {timelineWindow.topPad > 0 && <div aria-hidden style={{ height: timelineWindow.topPad }} />}
        {(renderedPosts ?? []).slice(timelineWindow.start, timelineWindow.end).map((p: any, j: number) => {
          const i = timelineWindow.start + j;
          const rowKey = p.repostId ? `rp-${p.repostId}` : p.id;
          return (
            <div key={rowKey} ref={measureRow(rowKey)} className={livePostId === p.id ? "post-live-in" : ""}>
              {livePostId === p.id && p.author?.id === session?.user?.id && (
                <div className="px-4 pt-2"><span className="live-post-badge">新しい投稿</span></div>
              )}
              <PostCard post={p} onDelete={() => handleDeletePost(p)} index={i} onNotInterested={handleNotInterested} onPosted={prependPost} onReactionChange={handleReactionChange} onBookmarkChange={handleBookmarkChange} onRepostChange={handleRepostChange} onPollChange={handlePollChange} />
            </div>
          );
        })}
        {timelineWindow.bottomPad > 0 && <div aria-hidden style={{ height: timelineWindow.bottomPad }} />}

        {/* 2026-12-09 19:41 #14: 1 ページ目が 0 件でも hasMore が true なら
            センチネルを出す (0 件＋hasMore のまま「まだ投稿がありません」
            だけが出て「もっと見る」の手段が無くなっていた)。 */}
        {sentinelVisible && (
          <div ref={sentinelRef} className="py-6 flex items-center justify-center text-sm text-muted" aria-live="polite">
            {loadingMore ? "読み込み中…" : ""}
          </div>
        )}
        {/* 1941 #22: 描画0件 (全件非表示) や自動読み込み停止中は、
            センチネルで読み続けず手動ボタンで1ページずつ読む。 */}
        {posts && hasMore && (renderedCount === 0 || autoLoadPaused) && (
          <div className="py-6 flex items-center justify-center">
            <button
              type="button"
              onClick={() => void loadMore()}
              disabled={loadingMore}
              className="btn-ghost px-4 py-2 text-sm disabled:opacity-50"
            >
              {loadingMore ? "読み込み中…" : "さらに読み込む"}
            </button>
          </div>
        )}
      </div>

      <RightSidebar />
    </div>
  );
}

function TimelineSkeleton() {
  return (
    <div aria-hidden="true">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="border-b border-app px-4 py-3 flex gap-3 animate-fade-in" style={{ animationDelay: `${i * 60}ms` }}>
          <div className="w-10 h-10 rounded-full skeleton shrink-0" />
          <div className="flex-1 space-y-2 py-1">
            <div className="h-3 w-32 rounded skeleton" />
            <div className="h-3 w-full rounded skeleton" />
            <div className="h-3 w-2/3 rounded skeleton" />
          </div>
        </div>
      ))}
    </div>
  );
}

function TabBtn({ active, children, onClick }: any) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`flex-1 min-w-0 py-4 text-[15px] font-medium hover:bg-secondary/50 transition-colors relative focus-visible:outline-none
        ${active ? "text-primary font-bold" : "text-muted"}`}
    >
      {children}
      {active && (
        <span className="absolute bottom-0 left-1/2 -translate-x-1/2 h-[3px] w-16 accent-bg rounded-full animate-scale-in" />
      )}
    </button>
  );
}

const RightSidebar = memo(function RightSidebar() {
  const [q, setQ] = useState("");
  // 入力のたびに /api/users/search を叩かないよう、300ms デバウンスした
  // クエリを SWR のキーにする。
  const [debouncedQ, setDebouncedQ] = useState("");
  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQ(q), 300);
    return () => window.clearTimeout(t);
  }, [q]);
  // 2026-12-16 連続スイープ 0341 #22: 厳密fetcherでエラーを拾う
  // (従来は429・100字超400で無表示だった)。
  const { data, error: searchError } = useSWR(debouncedQ.length > 0 ? `/api/users/search?q=${encodeURIComponent(debouncedQ)}` : null, fetcherStrict);
  // L-4/R-02 (2026-12-15): 右レールは lg (1024px) 以上で表示する (1024-1279 は
  // 細い 248px レール)。それ未満の幅では
  // 右レール用の取得を走らせない。幅の判定は MentionInput と同じ matchMedia の
  // やり方に揃える。初回は投稿の表示を優先し、ブラウザが空いてから取得を始める。
  const [isWideRail, setIsWideRail] = useState(false);
  const [railReady, setRailReady] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(min-width: 1024px)");
    const update = () => setIsWideRail(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(() => setRailReady(true), { timeout: 2000 });
      return () => window.cancelIdleCallback(id);
    }
    const t = window.setTimeout(() => setRailReady(true), 500);
    return () => window.clearTimeout(t);
  }, []);
  const railEnabled = isWideRail && railReady;
  // B-45: ホーム右レールにもトレンド（話題の検索ページと同じ API）。
  const { data: trendingData } = useSWR(railEnabled ? "/api/trending/hashtags?limit=8" : null, fetcher);
  const trending = trendingData?.trending || [];
  // Wiki ピックアップ: Team A の /api/wiki/top (記事スコア順)。
  const { data: wikiTopData } = useSWR(railEnabled ? "/api/wiki/top?limit=5" : null, fetcher);
  const wikiTop = wikiTopData?.articles || [];

  return (
    // R-02: 1024-1279 は細レール (検索・トレンド・Wiki への導線を消さない)。
    // タイムライン最大幅 640px (globals .timeline-shell) は維持。
    <aside className="right-rail hidden lg:block w-[248px] xl:w-[320px] min-[1440px]:w-[360px] shrink-0 p-4 space-y-3 overflow-y-auto">
      <div className="card right-rail-card">
        {/* 2026-11-27 AI-UI第2波 2-5 (2-4): 見出しとサブ文を削り検索欄だけに
            (Xの右レールは検索欄だけ。placeholder と aria-label が役割を示す)。 */}
        <input className="input" aria-label="ユーザーを検索" placeholder="ユーザーを検索…" value={q} maxLength={100} onChange={(e) => setQ(e.target.value)} />
        {/* 0341 #22: デバウンス中は前クエリの結果を出さない。 */}
        {q.trim() && q !== debouncedQ && (
          <div className="mt-3 px-1 text-sm text-muted">検索中…</div>
        )}
        {q.trim() && q === debouncedQ && !!searchError && (
          <div className="mt-3 px-1 text-sm text-muted">検索できませんでした。少し待ってから再度お試しください</div>
        )}
        {q === debouncedQ && data && data.length === 0 && q.trim() && (
          <EmptyState
            size="sm"
            art="🔍"
            title="ユーザーが見つかりません"
            sub="別の名前や @ユーザー名で試してみてください。"
          />
        )}
        {q === debouncedQ && data && data.length > 0 && (
          <div className="mt-3 space-y-1">
            {data.map((u: any, i: number) => (
              <Link
                key={u.id}
                href={`/profile/${u.username}`}
                className="flex items-center gap-3 p-3 rounded-2xl hover:bg-tertiary transition-colors animate-fade-up"
                style={{ animationDelay: `${i * 30}ms` }}
              >
                <Avatar src={u.avatarUrl} name={u.displayName} size={40} />
                <div className="text-sm min-w-0">
                  <div className="inline-flex items-center gap-1.5 font-medium truncate">
                    {u.displayName}
                    <UserBadge isPrivate={u.isPrivate} isVerified={u.isVerified} isAdmin={u.isAdmin} size={13} />
                  </div>
                  <div className="text-muted text-xs truncate">@{u.username}</div>
                </div>
              </Link>
            ))}
          </div>
        )}
      </div>
      {trending.length > 0 && (
        <div className="card right-rail-card">
          <div className="font-bold mb-2 flex items-center gap-1.5">
            <TrendingUp size={16} className="text-accent" /> トレンド
          </div>
          <div className="space-y-0.5">
            {trending.map((t: any, i: number) => (
              <Link
                key={t.tag}
                href={`/explore/tag/${encodeURIComponent(t.tag)}`}
                className="craft-trend-row flex items-center gap-3 p-2 rounded hover:bg-tertiary transition-colors"
              >
                {/* 2026-11-27 AI-UI第2波 2-5 (2-5): メダル絵文字をやめ、
                    4位以下と同じ順位数字に統一 (Xは順位数字なしだが、
                    現行の4位以下の数字表示と揃える方を選んだ)。 */}
                <div className="text-muted text-sm w-4 shrink-0 text-right">
                  {i + 1}
                </div>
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
      {wikiTop.length > 0 && (
        <div className="card right-rail-card">
          <div className="font-bold mb-2 flex items-center gap-1.5">
            <BookOpen size={16} className="text-accent" />
            <Link href="/wiki" className="hover:underline">
              Wikiピックアップ
            </Link>
          </div>
          <div className="space-y-0.5">
            {wikiTop.map((a: any) => (
              <Link
                key={a.slug}
                href={`/wiki/${encodeURIComponent(a.slug)}`}
                className="block p-2 rounded hover:bg-tertiary transition-colors"
              >
                <div className="font-medium truncate text-sm">{a.title}</div>
                {a.summary && <div className="text-muted text-xs truncate">{a.summary}</div>}
                <div className="text-muted text-xs tabular-nums">{Number(a.viewCount || 0).toLocaleString()}回表示</div>
              </Link>
            ))}
          </div>
        </div>
      )}
    </aside>
  );
});