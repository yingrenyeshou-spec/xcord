"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import useSWR from "swr";
import { ArrowLeft } from "lucide-react";
import { useSession } from "next-auth/react";
import PostCard from "@/components/PostCard";
import PostComposer from "@/components/PostComposer";
import { mentionsUser } from "@/lib/mentions";
import { getSocket } from "@/lib/socket";

const fetcher = async (url: string) => {
  const r = await fetch(url);
  // 2026-11-22 日次 #5: !r.ok 時に throw し、SWR の error で失敗を表示する。
  // 従来は { error } を返してスケルトンのまま止まっていた。
  if (!r.ok) {
    const err: any = new Error(`読み込みに失敗しました (${r.status})`);
    err.status = r.status;
    throw err;
  }
  return r.json();
};

// 2026-12-09 連続スイープ 1941 #10: ホームの stripHiddenQuote と同型。
// ライブで届いた返信の引用先作者がミュート／ブロック／「興味なし」対象なら、
// 行自体は残して引用枠だけ隠す (REST は詳細 GET の canView で隠すため
// リロードで直るが、ライブ追加分は REST を通らないためここで落とす)。
// 判定に使う ID 集合は詳細ページ側の replyFilter (/api/me/blocks・/api/feed/hide) と同じ。
const stripHiddenQuote = (
  reply: any,
  f: { hiddenPostIds: Set<string>; mutedAuthorIds: Set<string>; blockedAuthorIds: Set<string>; hiddenAuthorIds: Set<string> }
) => {
  const q = reply?.quotePost;
  if (!q) return reply;
  const qAuthorId = q.author?.id || q.authorId;
  if (f.hiddenPostIds.has(q.id) || (qAuthorId && (f.mutedAuthorIds.has(qAuthorId) || f.blockedAuthorIds.has(qAuthorId) || f.hiddenAuthorIds.has(qAuthorId)))) {
    return { ...reply, quotePost: null, quoteHidden: true };
  }
  return reply;
};

// 投稿詳細 + スレッド(返信)表示ページ
export default function PostThreadPage() {
  const params = useParams();
  const router = useRouter();
  const searchParams = useSearchParams();
  const postId = params?.id as string;
  const { data: session } = useSession();
  const { data: post, error: postError, mutate } = useSWR(postId ? `/api/posts/${postId}` : null, fetcher);
  // 2026-12-08 連続スイープ 0141 #5: 閲覧数は GET ではなく POST /api/posts/[id]/view で
  // 数える (GET での加算は他サイトからの遷移で水増しできた)。表示が成功した
  // 投稿だけ1回呼び、返ってきた最新の閲覧数を表示に反映する。自分の投稿・
  // 同一日の重複はサーバー側 (shouldCountView) が弾く。
  useEffect(() => {
    if (!post?.id) return;
    fetch(`/api/posts/${post.id}/view`, { method: "POST" })
      // 2026-12-09 連続スイープ 1941 #17: カウントされなかった閲覧でも無条件に
      // 詳細全体を再取得していた (mutate() は祖先＋返信 BFS 付きの重い GET)。
      // レスポンスは { ok, counted, viewCount } を返すため、viewCount が
      // 返ってきたらローカルに反映するだけにし、viewCount が無い場合に
      // 限って counted のときだけ mutate() する。
      .then((r) => r.json().catch(() => ({})))
      .then((d: any) => {
        if (typeof d?.viewCount === "number") {
          mutate((cur: any) => (cur ? { ...cur, viewCount: d.viewCount } : cur), false);
        } else if (d?.counted) {
          mutate();
        }
      })
      .catch(() => {});
    // 2026-12-12 連続スイープ 0741 #1: 親投稿を開いたら、その投稿への
    // 返信グループも既読化する。read-states の postIds 分岐はあったが
    // 呼び出し元がどこにも無く、返信を読んでも未読バッジが残り続けた。
    // 自分の投稿でなければ対象行が無いため何も起きない。
    fetch("/api/read-states", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ postIds: [post.id] }),
    }).catch(() => {});
  }, [post?.id]);
  // 2026-11-21 B8 #1: ライブ返信の表示可否判定に使う設定
  // （ホームの newPostFilterRef と同じ SWR キー。キャッシュは共有されるため取得は増えない）。
  const { data: blocksData } = useSWR("/api/me/blocks", fetcher);
  const { data: feedHideData } = useSWR("/api/feed/hide", fetcher);
  const { data: mutedWordsData } = useSWR("/api/me/muted-words", fetcher);
  const { data: meData } = useSWR("/api/me", fetcher);
  // 返信の並び替え（B-44）。X と同じ3種：新しい順・古い順・話題の順。
  const [replySort, setReplySort] = useState<"latest" | "oldest" | "top">("oldest");
  // 返信の追加ページング（#5）。API は先頭ページに repliesNextCursor
  // (`ISO|id`) を返す。追加分は extraReplies に貯めて並び替えに混ぜる。
  const [extraReplies, setExtraReplies] = useState<any[]>([]);
  const [extraCursor, setExtraCursor] = useState<string | null | undefined>(undefined);
  const [loadingMoreReplies, setLoadingMoreReplies] = useState(false);
  // 2026-11-29 連続スイープ 1941 #20: 「話題の順」の入力に使うライブ件数。
  // PostCard 側の楽観更新・post:counts 購読はカードのローカル state だけを
  // 更新するため、詳細ページでも post:counts を購読して並び替えへ反映する。
  const [liveCounts, setLiveCounts] = useState<Record<string, { likes?: number; reposts?: number }>>({});
  // 2026-12-13 連続スイープ 0341 #4: 追加読込の完了時に「まだ同じ投稿を
  // 表示しているか」を判定するための現在 postId (非同期完了時の照合用)。
  const currentPostIdRef = useRef(postId);
  currentPostIdRef.current = postId;
  useEffect(() => { setExtraReplies([]); setExtraCursor(undefined); setLiveCounts({}); }, [postId]);
  // 2026-11-21 B8 #1: ミュート/ブロックした作者、feedHide した作者・投稿、
  // センシティブ非表示、ミュートワード該当（本文・引用・投票文）を弾く
  // 判定（ホームの isHiddenPost と同じ意味論）。ソケットハンドラは
  // 登録時の値を閉じ込めるため、ref 経由で読む。
  const replyFilter = useMemo(() => {
    const mutedWordsLower: string[] = ((mutedWordsData?.words || []).map((w: any) => w.word).filter(Boolean) as string[]).map((w) => w.toLowerCase());
    return {
      mutedAuthorIds: new Set<string>((blocksData?.muted || []).map((u: any) => u.id)),
      blockedAuthorIds: new Set<string>((blocksData?.blocked || []).map((u: any) => u.id)),
      hiddenPostIds: new Set<string>((Array.isArray(feedHideData) ? feedHideData : []).map((h: any) => h.postId).filter(Boolean)),
      hiddenAuthorIds: new Set<string>((Array.isArray(feedHideData) ? feedHideData : []).map((h: any) => h.authorId).filter(Boolean)),
      mutedWordsLower,
      sensitiveHide: meData?.sensitiveVisibility === "hide",
    };
  }, [blocksData, feedHideData, mutedWordsData, meData]);
  const replyFilterRef = useRef(replyFilter);
  useEffect(() => { replyFilterRef.current = replyFilter; }, [replyFilter]);
  const isHiddenReply = (reply: any, f: typeof replyFilter) => {
    if (!reply?.id) return false;
    // 2026-12-13 連続スイープ 0341 #22: 自分の返信・祖先は全フィルタ免除
    // (従来はセンシティブ非表示だけ本人除外で、自分のミュートワードに
    // 当たる自分の返信が詳細ページから消えていた)。
    const replyAuthorId = reply.author?.id || reply.authorId;
    if (replyAuthorId && replyAuthorId === session?.user?.id) return false;
    if (f.mutedAuthorIds.has(reply.author?.id) || f.blockedAuthorIds.has(reply.author?.id)) return true;
    if (f.hiddenPostIds.has(reply.id) || f.hiddenAuthorIds.has(reply.author?.id)) return true;
    if (f.sensitiveHide && reply.isSensitive && reply.author?.id !== session?.user?.id) return true;
    if (f.mutedWordsLower.length > 0) {
      const pollText = reply.poll
        ? `${reply.poll.question || ""} ${(reply.poll.options || []).map((o: any) => o.label || "").join(" ")}`
        : "";
      const text = `${reply.content || ""} ${reply.quotePost?.content || ""} ${pollText}`.toLowerCase();
      if (f.mutedWordsLower.some((w) => w && text.includes(w))) return true;
    }
    return false;
  };
  // 2026-11-21 B8 #5/#14: スレッド内の投稿 ID・作者を引くための ref。
  // onReply の replyToUsername 解決と onUpdated の対象判定に使う。
  const threadPostIdsRef = useRef(new Set<string>());
  const threadAuthorByIdRef = useRef(new Map<string, any>());
  // 2026-12-12 連続スイープ 0341 #7: onRepostRemoved のガード用。
  // 詳細 GET は repostId を返さないため、スレッド内に自分がリポストした
  // 行があるかどうかだけを覚える (下の useEffect で更新)。
  const threadHasRepostedRef = useRef(false);
  useEffect(() => {
    const ids = new Set<string>();
    const authors = new Map<string, any>();
    const addPost = (p: any) => {
      if (!p?.id) return;
      ids.add(p.id);
      if (p.author) authors.set(p.id, p.author);
      if (p.quotePost?.id) ids.add(p.quotePost.id);
    };
    addPost(post);
    for (const a of post?.ancestors || []) addPost(a);
    for (const r of post?.replies || []) addPost(r);
    for (const r of extraReplies) addPost(r);
    threadPostIdsRef.current = ids;
    threadAuthorByIdRef.current = authors;
    // 2026-12-12 連続スイープ 0341 #7: スレッド内のいずれかの行を自分が
    // リポストしているかどうか (onRepostRemoved は repostId しか載らず、
    // 詳細 GET は repostId を返さないため、該当行の特定はできない。
    // 自分のリポスト行が無ければ無関係な解除のため再取得しない)。
    threadHasRepostedRef.current =
      !!post?.reposted ||
      (post?.ancestors || []).some((a: any) => a.reposted) ||
      (post?.replies || []).some((r: any) => r.reposted) ||
      extraReplies.some((r: any) => r.reposted);
  }, [post, extraReplies]);
  // 2026-11-21 B8 #6: 深い階層の返信の追加ページング用。
  // childCursors[親ID] = 次ページのカーソル（`ISO|id`）。null は読み切り。
  const [childCursors, setChildCursors] = useState<Record<string, string | null>>({});
  const [extraCappedIds, setExtraCappedIds] = useState<string[]>([]);
  const [loadingChildId, setLoadingChildId] = useState<string | null>(null);
  useEffect(() => { setChildCursors({}); setExtraCappedIds([]); }, [postId]);
  // 他の場所で投稿が削除・更新されたらこの詳細ページも即座に反映する
  // (ホームの post:new と同じ購読)。
  useEffect(() => {
    const s = getSocket();
    const onDeleted = (payload: any) => {
      const deletedId = typeof payload === "string" ? payload : payload?.postId;
      if (!deletedId) return;
      if (deletedId === postId) {
        router.push("/home");
        return;
      }
      // 2026-12-10 連続スイープ 1141 #10: 表示中のスレッド外の投稿の
      // 削除では再取得しない (onUpdated と同じガード。threadPostIdsRef は
      // 表示中の投稿・祖先・返信・引用先の id 集合)。
      if (!threadPostIdsRef.current.has(deletedId)) return;
      setExtraReplies((prev) => prev.filter((x: any) => x.id !== deletedId));
      mutate();
    };
    // 2026-11-21 B8 #14: 表示中の投稿・祖先・返信・引用先の編集のときだけ
    // 再取得する。無関係な投稿の編集で毎回 API を叩かないようにする。
    const onUpdated = (updated: any) => {
      const updatedId = typeof updated === "string" ? updated : updated?.id;
      if (!updatedId) return;
      if (updatedId === postId || threadPostIdsRef.current.has(updatedId)) mutate();
      // 2026-12-10 連続スイープ 0341 #1: 先頭 100 件超の返信は post.replies
      // ではなく extraReplies にあるため、mutate() の再取得だけでは古いまま残る。
      // 編集された返信が extraReplies にある場合はその場で置き換える
      // (post.replies 側は再取得で更新される)。ホームの onUpdated と同じく
      // 閲覧者別の値 (liked 等) と _count.replies は手元のものを残す。
      // 配信が文字列 (id のみ) のときはマージできないため再取得に任せる。
      if (typeof updated === "object" && updated) {
        setExtraReplies((prev) => {
          if (!prev.some((x: any) => x.id === updatedId)) return prev;
          return prev.map((x: any) => {
            if (x.id !== updatedId) return x;
            const merged = {
              ...x,
              ...updated,
              _count: updated._count
                ? { ...updated._count, replies: updated._count.replies ?? x._count?.replies }
                : x._count,
              reactions: updated.reactions ?? x.reactions,
              liked: updated.liked ?? x.liked,
              reposted: updated.reposted ?? x.reposted,
              bookmarked: updated.bookmarked ?? x.bookmarked,
              poll: updated.poll
                ? { ...updated.poll, myVotes: x.poll?.myVotes ?? updated.poll.myVotes }
                : x.poll,
              replyToUsername: (updated as any).replyToUsername ?? x.replyToUsername,
            };
            return stripHiddenQuote(merged, replyFilterRef.current);
          });
        });
      }
    };
    // 11:41 #2: 他人の新規返信をライブで届ける。サーバー側が
    // 返信作成時に `post:reply` ({ post, rootPostId }、post は整形済み返信投稿で
    // parentId を含む) を配信する。表示中の投稿への返信のときだけ
    // SWR を再取得する (楽観的な prepend はしない)。
    const onReply = (payload: any) => {
      const reply = payload?.post;
      if (!reply?.id || !reply?.parentId) return;
      // 2026-11-21 B8 #1: ブロック／ミュート／ミュートワードに当たる返信は
      // 一覧へ追加しない（ホームの onNew と同じ判定）。
      if (isHiddenReply(reply, replyFilterRef.current)) return;
      const isDirect = reply.parentId === postId;
      // 2026-11-21 B8 #5: ネストした返信（返信への返信）は rootPostId で判定する。
      const isNested = !isDirect && payload?.rootPostId === postId;
      // 2026-12-10 連続スイープ 1941 #4: 表示中の投稿が返信 (X) のとき、X の
      // 子孫への新規返信は rootPostId が真のルートのため従来は破棄されて
      // いた。pushPostReply が載せる祖先チェーン (ancestorIds) に postId が
      // 含まれれば受け取る (無関係なスレッドの返信はチェーンに含まれない)。
      const isDescendant =
        !isDirect &&
        !isNested &&
        Array.isArray(payload?.ancestorIds) &&
        payload.ancestorIds.includes(postId);
      if (!isDirect && !isNested && !isDescendant) return;
      mutate();
      // 2026-11-20 19:41 #3: 101件目以降の返信は先頭ページ (100件) に入らないため
      // mutate() の再取得だけでは表示されない。ライブで届いた返信は extraReplies
      // へ追加する (allReplies の重複排除で、再取得後に先頭ページに入った分は
      // 二重表示にならない)。ネスト返信は replyToUsername を現在の
      // スレッドから引く（無ければ付けない）。
      const withReplyTo = isNested || isDescendant
        ? (() => {
            const parentAuthor = threadAuthorByIdRef.current.get(reply.parentId);
            return parentAuthor?.username ? { ...reply, replyToUsername: parentAuthor.username } : reply;
          })()
        : reply;
      // 2026-12-09 連続スイープ 1941 #10: 引用先作者が除外対象なら引用枠だけ隠す
      // (ホームの stripHiddenQuote と同型。REST 再取得分はサーバー側で既に隠れている)。
      // 2026-12-13 連続スイープ 1941 #20: ライブ追加分に印を付ける
      // (「返信をもっと見る」の初回カーソルを REST 取得分だけから作るため。
      // ライブ新着をカーソルにすると未取得の中間返信が永久に飛ぶ)。
      const stripped = { ...stripHiddenQuote(withReplyTo, replyFilterRef.current), __liveReply: true };
      setExtraReplies((prev) => (prev.some((x: any) => x.id === reply.id) ? prev : [...prev, stripped]));
    };
    // 11:41 #14: 公開範囲を狭められた投稿の即時反映 (ホームの
    // onVisibilityNarrowed と同じペイロード { postId, authorId }、
    // 同じ作者本人は除外する判定)。表示中の投稿なら再取得し、
    // 403 なら post.error 経由で「表示できません」表示へ切り替わる。
    // 返信・祖先のいずれかなら該当行を外して再取得する。
    const onVisibilityNarrowed = (payload: any) => {
      const narrowedId = payload?.postId;
      if (!narrowedId) return;
      if (payload?.authorId && payload.authorId === session?.user?.id) return;
      // 2026-12-10 連続スイープ 1141 #10: 表示中のスレッド外の投稿の
      // 公開範囲変更では再取得しない (onUpdated・onDeleted と同じガード)。
      if (narrowedId !== postId && !threadPostIdsRef.current.has(narrowedId)) return;
      if (narrowedId !== postId) {
        setExtraReplies((prev) => prev.filter((x: any) => x.id !== narrowedId));
      }
      mutate();
    };
    // 2026-12-12 連続スイープ 0341 #7: 他タブでのリポスト解除を反映する。
    // ペイロードは { repostId } のみで、詳細 GET は repostId を返さないため
    // 該当行を特定できない。スレッド内に自分がリポストした行があるときだけ
    // SWR を再取得する (reposted が false に戻り、PostCard の同期 effect で
    // 主投稿・祖先・先頭 100 件の返信の表示が落ちる)。自分のリポスト行が
    // 無ければ無関係な解除のため何もしない (全解除イベントで重い詳細 GET を
    // 叩かないようにする)。リポスト解除は削除より先に DB 反映されてから配信
    // されるため、再取得では新しい reposted が返る。
    // 注意: 先頭 100 件超の返信 (extraReplies) は mutate() では更新されない
    // ため、その中の自分のリポスト行だけは再読込まで残る (repostId が無い
    // ため該当行を特定できない)。
    const onRepostRemoved = (payload: any) => {
      const removedId = typeof payload === "string" ? payload : payload?.repostId;
      if (!removedId) return;
      if (!threadHasRepostedRef.current) return;
      mutate();
    };
    s.on("post:deleted", onDeleted);
    s.on("post:updated", onUpdated);
    s.on("post:reply", onReply);
    s.on("post:visibility-narrowed", onVisibilityNarrowed);
    s.on("post:repost-removed", onRepostRemoved);
    return () => {
      s.off("post:deleted", onDeleted);
      s.off("post:updated", onUpdated);
      s.off("post:reply", onReply);
      s.off("post:visibility-narrowed", onVisibilityNarrowed);
      s.off("post:repost-removed", onRepostRemoved);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [postId, session?.user?.id]);
  // 2026-11-29 連続スイープ 1941 #20: post:counts を詳細ページ側でも購読し、
  // 返信へのいいね直後に「話題の順」の並びへ反映させる (SWR 再取得を待たない)。
  // ペイロードは { postId, likes, reposts, quotes? }。replies は限定返信の作成時に
  // だけ送られ (posts/route.ts:2382-2392)、そのときは下で mutate() する
  // (2026-12-10 連続スイープ 0341 #2)。
  useEffect(() => {
    const s = getSocket();
    const onCounts = (payload: any) => {
      if (!payload?.postId) return;
      // 2026-12-10 連続スイープ 0341 #2: 限定返信の作成時は本文を含まない
      // post:counts { postId, replies } だけが送られる (posts/route.ts:2382-2392)。
      // 表示中の投稿への返信件数なら詳細 SWR を再取得し、限定返信を表示に
      // 反映させる (内容は送られてこないため漏洩はない)。件数以外の
      // post:counts では再取得しない。replies があるときだけ mutate() する。
      if (payload.postId === postId && typeof payload.replies === "number") {
        mutate();
      }
      // 2026-12-15 連続スイープ 0341 #10: スレッド外の投稿の件数まで
      // 無条件に貯めていたため、サイトのどこかでいいねされるたびに
      // 詳細全体が再描画され liveCounts も無限に増えていた。表示中の
      // スレッド内 (threadPostIdsRef) の投稿だけ更新する。件数の無い
      // ペイロード (replies のみ) や同値の再送でも再描画しない。
      if (!threadPostIdsRef.current.has(payload.postId)) return;
      if (typeof payload.likes !== "number" && typeof payload.reposts !== "number") return;
      setLiveCounts((prev) => {
        const cur = prev[payload.postId];
        const next = { ...(cur || {}) };
        if (typeof payload.likes === "number") next.likes = payload.likes;
        if (typeof payload.reposts === "number") next.reposts = payload.reposts;
        if (cur && cur.likes === next.likes && cur.reposts === next.reposts) return prev;
        return { ...prev, [payload.postId]: next };
      });
    };
    s.on("post:counts", onCounts);
    return () => {
      s.off("post:counts", onCounts);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [postId]);
  const nextRepliesCursor = extraCursor === undefined ? (post?.repliesNextCursor ?? null) : extraCursor;
  const loadMoreReplies = async () => {
    if (!nextRepliesCursor || loadingMoreReplies) return;
    // 2026-12-13 連続スイープ 0341 #4: 開始時の postId を保持し、完了時に
    // 別投稿へ遷移していたら結果を捨てる (従来は無条件に set して混入した)。
    const startPostId = postId;
    setLoadingMoreReplies(true);
    try {
      const [iso, id] = String(nextRepliesCursor).split("|");
      const data = await fetcher(`/api/posts/${startPostId}?repliesCursor=${encodeURIComponent(iso)}&repliesCursorId=${encodeURIComponent(id || "")}`);
      if (currentPostIdRef.current !== startPostId) return;
      const seen = new Set([...(post?.replies || []), ...extraReplies].map((x: any) => x.id));
      const fresh = (data?.replies || []).filter((r: any) => !seen.has(r.id));
      setExtraReplies((prev) => [...prev, ...fresh]);
      setExtraCursor(data?.repliesNextCursor ?? null);
    } catch {
      if (currentPostIdRef.current === startPostId) {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "返信の読み込みに失敗しました", kind: "discord" } }));
      }
    } finally {
      setLoadingMoreReplies(false);
    }
  };
  // 2026-11-20 19:41 #3: 先頭ページと extraReplies の重複を除く
  // (ライブ追加分が再取得で先頭ページに入った場合)。
  // 2026-11-21 B8 #1: ライブ追加分はブロック／ミュート／ミュートワードでも
  // 絞る（設定を変えた後に届いた分が残らないように）。
  // 2026-11-24 19:41 #7: 先頭ページ (post?.replies) にも同じ
  // isHiddenReply を掛ける。従来は extraReplies にしか掛かっておらず、
  // ミュートワード／「興味なし」対象の返信が先頭 100 件には素通りしていた。
  const allReplies = useMemo(() => {
    const seen = new Set<string>();
    return [...(post?.replies || []).filter((r: any) => !isHiddenReply(r, replyFilter)).map((r: any) => stripHiddenQuote(r, replyFilter)), ...extraReplies.filter((r: any) => !isHiddenReply(r, replyFilter)).map((r: any) => stripHiddenQuote(r, replyFilter))].filter((r: any) => {
      if (seen.has(r.id)) return false;
      seen.add(r.id);
      return true;
    });
  }, [post?.replies, extraReplies, replyFilter]);
  // 2026-11-29 連続スイープ 1941 #15: 祖先にも返信と同じ isHiddenReply を掛ける。
  // ミュート／ブロック成功時に PostCard が mutate("/api/me/blocks") するため
  // replyFilter が更新され、祖先が即座に消える (詳細ページの SWR 再取得を待たない)。
  const visibleAncestors = useMemo(
    () => (post?.ancestors || []).filter((a: any) => !isHiddenReply(a, replyFilter)),
    [post?.ancestors, replyFilter]
  );
  // 2026-12-06 日次 #19: ミュート／ブロック／ミュートワード等で途中の祖先が
  // 消えた件数。0 より大きいときは注記を出す (12 段打ち切りの
  // ancestorsTruncated と同じ流儀)。黙って消すとスレッドが飛んだように見える。
  const hiddenAncestorCount = (post?.ancestors?.length ?? 0) - visibleAncestors.length;
  const sortedReplies = useMemo(() => {
    const list = [...allReplies];
    const engagement = (r: any) => {
      // 2026-11-29 連続スイープ 1941 #20: いいね・リポスト件数は
      // post:counts のライブ値を優先する (SWR 再取得を待たない)。
      const live = liveCounts[r.id];
      const likes = live?.likes ?? (r.reactions || []).find((x: any) => x.emoji === "❤️")?.count ?? 0;
      const reposts = live?.reposts ?? r._count?.reposts ?? 0;
      return likes + reposts + (r._count?.replies || 0);
    };
    if (replySort === "latest") return list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    if (replySort === "top") {
      return list.sort((a, b) => {
        const d = engagement(b) - engagement(a);
        return d !== 0 ? d : new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      });
    }
    return list.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  }, [allReplies, replySort, liveCounts]);
  // 2026-12-15 連続スイープ 0341 #11: 返信一覧の段階表示。従来は
  // 初回最大100件＋「もっと見る」で読み込んだ全件が DOM 常駐し、
  // 各 PostCard がタイマー・interval・SWR を保持し続けていた。
  // 先頭 30 件だけ描画し、末尾センチネルが見えたら 30 件ずつ増やす
  // (手動ボタンも併設)。投稿・並び順が変わったら先頭に戻す。
  const REPLY_RENDER_CHUNK = 30;
  const [visibleReplyCount, setVisibleReplyCount] = useState(REPLY_RENDER_CHUNK);
  useEffect(() => { setVisibleReplyCount(REPLY_RENDER_CHUNK); }, [postId, replySort]);
  const replySentinelRef = useRef<HTMLDivElement | null>(null);
  const hasHiddenRenderedReplies = visibleReplyCount < sortedReplies.length;
  useEffect(() => {
    const el = replySentinelRef.current;
    if (!el || !hasHiddenRenderedReplies || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) {
          setVisibleReplyCount((c) => c + REPLY_RENDER_CHUNK);
        }
      },
      { rootMargin: "800px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasHiddenRenderedReplies, visibleReplyCount, sortedReplies.length]);
  // 2026-11-21 B8 #6: 深い階層の返信の追加読み込み。API は
  // ?repliesParentId=<親ID> でその親の子返信だけを返す（50件ずつ）。
  const cappedIds = useMemo(
    () => new Set<string>([...(post?.cappedReplyIds || []), ...extraCappedIds]),
    [post?.cappedReplyIds, extraCappedIds]
  );
  const loadMoreChildReplies = async (parentId: string) => {
    if (loadingChildId) return;
    let cursor = childCursors[parentId];
    if (cursor === null) return; // 読み切り
    // 2026-11-29 日次 #16: 初回クリック (カーソル未設定) のとき、既読の子返信の
    // うち最も新しいもの (createdAt|id) からカーソルを作る。API のカーソルは
    // `createdAt gt` (それより後だけ返す) のため、最も古いものから作ると
    // 既読分 (50〜100 件読み込み済みのときは 50 件) を返し直すだけで
    // 新着が 0 件になる (2026-11-23 0341 #11 の修正は 50 件未満の帯だけ有効だった)。
    if (cursor === undefined) {
      // 2026-11-29 連続スイープ 1941 #19: allReplies は isHiddenReply で
      // 絞り済みのため、既読の子が全て非表示対象だとフィルタ後の子は 0 件に
      // なり、カーソル無しで先頭 50 件を再取得して 0 件になる。フィルタ前の
      // 既読子 (post.replies + extraReplies) からも最大 createdAt を見る。
      // 2026-12-13 連続スイープ 1941 #20: ただしライブ追加分 (__liveReply)
      // は除く。REST 取得分は古い順の連続した範囲だが、ライブ新着だけが
      // 先に届くと、その間の未取得の中間返信をカーソルが飛び越えてしまう。
      const allKnownChildren = [...(post?.replies || []), ...extraReplies].filter((r: any) => r.parentId === parentId && !r.__liveReply);
      if (allKnownChildren.length > 0) {
        // API の並び順 (createdAt, id) と同じ複合キーで最新を選ぶ
        // (同ミリ秒の子が複数あるとき小さい id を選ぶと再取得が増える)。
        const newest = allKnownChildren.reduce((a: any, b: any) => {
          const at = new Date(a.createdAt).getTime();
          const bt = new Date(b.createdAt).getTime();
          if (at !== bt) return at > bt ? a : b;
          return String(a.id) >= String(b.id) ? a : b;
        });
        cursor = `${new Date(newest.createdAt).toISOString()}|${newest.id}`;
      }
    }
    // 2026-12-13 連続スイープ 0341 #4: loadMoreReplies と同じく開始時の
    // postId を保持し、別投稿へ遷移後の完了分は捨てる。
    const startPostId = postId;
    setLoadingChildId(parentId);
    try {
      const [iso, id] = cursor ? String(cursor).split("|") : ["", ""];
      const qs = cursor ? `&repliesCursor=${encodeURIComponent(iso)}&repliesCursorId=${encodeURIComponent(id || "")}` : "";
      const data = await fetcher(`/api/posts/${startPostId}?repliesParentId=${encodeURIComponent(parentId)}${qs}`);
      if (currentPostIdRef.current !== startPostId) return;
      const seen = new Set([...(post?.replies || []), ...extraReplies].map((x: any) => x.id));
      const fresh = (data?.replies || []).filter((r: any) => !seen.has(r.id));
      setExtraReplies((prev) => [...prev, ...fresh]);
      setChildCursors((prev) => ({ ...prev, [parentId]: data?.repliesNextCursor ?? null }));
      if (Array.isArray(data?.cappedReplyIds) && data.cappedReplyIds.length > 0) {
        setExtraCappedIds((prev) => Array.from(new Set([...prev, ...data.cappedReplyIds])));
      }
    } catch {
      if (currentPostIdRef.current === startPostId) {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "返信の読み込みに失敗しました", kind: "discord" } }));
      }
    } finally {
      setLoadingChildId(null);
    }
  };
  const autoFocusReply = searchParams?.get("reply") === "1";

  // 返信制限：メンション限定で自分がメンションされていない場合は返信欄を出さない。
  // 2026-12-13 日次 #10: 「フォロー中のアカウントのみ」は詳細 GET の
  // canReply (サーバー判定) を正とする。従来は無条件許可で返信欄を
  // 開かせ、対象外のユーザーは送信時に 403 になっていた。canReply が
  // 無い旧レスポンスでは従来のクライアント判定に落とす。
  const myUsername = (session?.user as any)?.username || "";
  const myId = session?.user?.id;
  const replyPolicy = post?.replyPolicy || "everyone";
  const canReply =
    !post ||
    (typeof post.canReply === "boolean"
      ? post.canReply
      : post.authorId === myId || replyPolicy === "everyone" || replyPolicy === "following" || (replyPolicy === "mentioned" && myUsername !== "" && mentionsUser(post.content || "", myUsername)));
  const replyBlockedReason =
    replyPolicy === "following"
      ? "返信は、投稿者がフォローしているアカウントのみ可能です。"
      : replyPolicy === "mentioned"
        ? "返信は、メンションされたアカウントのみ可能です。"
        : "返信は制限されています。";

  // 2026-11-22 日次 #5: 通信障害などで取得に失敗したときはスケルトンの
  // ままにせず、エラー表示＋再試行ボタンを出す。
  // 2026-11-23 日次 #13: fetcher が付ける err.status で 404/403 を分ける
  // (従来はどちらも同じ文言で、post.error 分岐は fetcher が throw するため到達不能だった)。
  if (postError && !post) {
    const status = (postError as any)?.status as number | undefined;
    const message = status === 404 ? "投稿が見つかりません" : status === 403 ? "この投稿は表示できません" : "投稿の読み込みに失敗しました";
    return (
      <div className="flex-1 overflow-y-auto">
        <header className="sticky top-0 bg-primary/90 backdrop-blur border-b border-app z-10 px-4 py-3 flex items-center gap-3">
          <button onClick={() => router.back()} className="icon-action text-muted hover:text-primary" style={{ "--hover-bg": "rgba(255,255,255,.08)" } as React.CSSProperties}>
            <ArrowLeft size={20} />
          </button>
          <span className="font-bold text-lg">投稿</span>
        </header>
        <div className="p-8 text-center text-muted animate-fade-in">
          <p>{message}</p>
          <button onClick={() => mutate()} className="btn mt-4">再試行</button>
        </div>
      </div>
    );
  }
  if (!post) {
    return (
      <div className="flex-1 overflow-y-auto">
        <header className="sticky top-0 bg-primary/90 backdrop-blur border-b border-app z-10 px-4 py-3 flex items-center gap-3">
          <button onClick={() => router.back()} className="icon-action text-muted hover:text-primary" style={{ "--hover-bg": "rgba(255,255,255,.08)" } as React.CSSProperties}>
            <ArrowLeft size={20} />
          </button>
          <span className="font-bold text-lg">投稿</span>
        </header>
        <div className="border-b border-app px-4 py-3 flex gap-3 animate-fade-in">
          <div className="w-10 h-10 rounded-full skeleton shrink-0" />
          <div className="flex-1 space-y-2 py-1">
            <div className="h-3 w-32 rounded skeleton" />
            <div className="h-3 w-full rounded skeleton" />
            <div className="h-3 w-2/3 rounded skeleton" />
          </div>
        </div>
      </div>
    );
  }
  // 返信の公開範囲は親投稿以下に限定する（親が followers/close/self のとき
  // 返信が全体公開にならないようにする）。親の visibility が取れない場合は public。
  const parentVisibility: "public" | "followers" | "close" | "self" =
    post.visibility === "followers" || post.visibility === "close" || post.visibility === "self" ? post.visibility : "public";

  return (
    <div className="flex-1 overflow-y-auto animate-slide-in-right">
      <header className="sticky top-0 bg-primary/90 backdrop-blur border-b border-app z-10 px-4 py-3 flex items-center gap-3">
        <button onClick={() => router.back()} className="icon-action text-muted hover:text-primary" style={{ "--hover-bg": "rgba(255,255,255,.08)" } as React.CSSProperties}>
          <ArrowLeft size={20} />
        </button>
        <span className="font-bold text-lg">投稿</span>
      </header>

      {visibleAncestors.length > 0 && (
        <section className="ancestor-thread-list" aria-label="返信元スレッド">
          {visibleAncestors.map((a: any) => (
            <div key={a.id} className="ancestor-thread-item">
              <PostCard post={a} onDelete={() => mutate()} />
            </div>
          ))}
        </section>
      )}
      {/* 2026-11-29 日次 #21: 祖先が 12 段で打ち切られたときは、上が切れたことを示す。 */}
      {post.ancestorsTruncated && (
        <p className="px-4 py-2 text-xs text-muted border-b border-app">これより上の返信は表示できません</p>
      )}
      {/* 2026-12-06 日次 #19 + 2026-12-07 日次 #11: 途中の祖先が非表示
          フィルタで消えたとき、または削除済みの祖先でチェーンが途切れた
          (ancestorsGap) ときに注記する。両方が同時に立っても文言が同じ
          ため 1 回だけ出す (重複表示しない)。12 段打ち切りは上の別文言のまま。 */}
      {(hiddenAncestorCount > 0 || post.ancestorsGap) && (
        <p className="px-4 py-2 text-xs text-muted border-b border-app">表示できない返信があります</p>
      )}

      <PostCard key={post.id} post={post} onDelete={() => router.push("/home")} linkToThread={false} size="large" />

      {canReply ? (
      <div className="border-b border-app p-4">
        {/* 返信は PostComposer を返信モードで再利用する。公開範囲ピッカー
            （既定値＝親投稿の公開範囲、上限も親投稿まで）・alt 入力・
            attachmentMeta・GIF ピッカーをすべて備える。 */}
        {/* 2026-12-14 連続スイープ 1941 #14: key で投稿ごとに作り直す。
            無いと SWR キャッシュ済み投稿への遷移で前投稿向けの返信入力
            (本文・画像・公開範囲) が別投稿の返信欄へ持ち越されていた。 */}
        <PostComposer
          key={postId}
          parentId={postId}
          defaultVisibility={parentVisibility}
          maxVisibility={parentVisibility}
          onPosted={() => mutate()}
          compact
          autoFocus={autoFocusReply}
        />
      </div>
      ) : (
      <div className="border-b border-app p-4 text-sm text-muted">
        {replyBlockedReason}
      </div>
      )}

      <section className="reply-scroll-section" aria-label="返信スレッド">
        {/* 2026-11-23 日次 #15/#18: タブと空表示の条件を sortedReplies
            (ライブ追加分を含む) ベースにする。従来は先頭ページの
            post.replies で判定していたため、0 件スレッドへのライブ返信で
            空表示とカードが同時に出たり、全件センシティブ非表示で空白になったりした。 */}
        {sortedReplies.length > 0 && (
          <div className="flex items-center gap-1 px-4 pt-3 pb-1" role="tablist" aria-label="返信の並び替え">
            {(["oldest", "latest", "top"] as const).map((v) => (
              <button
                key={v}
                role="tab"
                aria-selected={replySort === v}
                onClick={() => setReplySort(v)}
                className={`text-xs px-2.5 py-1 rounded-full border ${replySort === v ? "accent-bg text-white border-transparent" : "border-app text-muted hover:text-primary"}`}
              >
                {v === "oldest" ? "古い順" : v === "latest" ? "新しい順" : "話題の順"}
              </button>
            ))}
          </div>
        )}
        {sortedReplies.length === 0 && (
          <div className="p-8 text-center text-muted animate-fade-in">
            {(post.replies?.length || 0) > 0 ? "表示できる返信がありません" : "まだ返信がありません"}
          </div>
        )}
        {sortedReplies.length > 0 && (
          <div className="reply-scroll-list">
            {sortedReplies.slice(0, visibleReplyCount).map((r: any, i: number) => (
              <div key={r.id} className="reply-scroll-item">
                <PostCard post={r} onDelete={() => { setExtraReplies((prev) => prev.filter((x: any) => x.id !== r.id)); mutate(); }} index={i} />
                {cappedIds.has(r.id) && childCursors[r.id] !== null && (
                  <div className="px-4 pb-2">
                    <button onClick={() => loadMoreChildReplies(r.id)} disabled={loadingChildId === r.id} className="text-xs text-muted hover:text-primary disabled:opacity-50">
                      {loadingChildId === r.id ? "読み込み中…" : "返信をもっと見る"}
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
        {hasHiddenRenderedReplies && (
          <div ref={replySentinelRef} className="p-4 text-center">
            <button
              onClick={() => setVisibleReplyCount((c) => c + REPLY_RENDER_CHUNK)}
              className="btn"
            >
              返信をさらに表示（残り{sortedReplies.length - visibleReplyCount}件）
            </button>
          </div>
        )}
        {nextRepliesCursor && (
          <div className="p-4 text-center">
            <button onClick={loadMoreReplies} disabled={loadingMoreReplies} className="btn">
              {loadingMoreReplies ? "読み込み中..." : "もっと見る"}
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
