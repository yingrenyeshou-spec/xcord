"use client";
import { normalizeHandle } from "@/lib/displayName";
import { SAFE_LINK_ATTRS, safeHref } from "@/lib/safeHref";
import { useParams, useRouter } from "next/navigation";
import useSWR from "swr";
import { useSession } from "next-auth/react";
import PostCard from "@/components/PostCard";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { MoreHorizontal, MessageCircle, UserPlus, UserCheck, Clock, Lock, Bell, BellRing, MapPin, Link2, Cake, CalendarDays, Flag, Mic, ArrowLeft } from "lucide-react";
import UserBadge from "@/components/UserBadge";
import ReportModal from "@/components/ReportModal";
import ProfileBadgeShelf from "@/components/ProfileBadgeShelf";
import MentionText from "@/components/MentionText";
import { usePresence } from "@/hooks/usePresence";
import { useActivity } from "@/hooks/useActivity";
import { useMeCached } from "@/hooks/useSharedData";
import { activityText } from "@/lib/activity";
import LoadingScreen from "@/components/LoadingScreen";
import ProfileSocialLinks from "@/components/ProfileSocialLinks";
import { EmptyState, StreakBadge, pickLoadingQuip } from "@/components/SiteCraft";
import ListsSection from "@/components/ListsSection";
import PublicListsSection from "@/components/PublicListsSection";
import HighlightsSection from "@/components/HighlightsSection";
import { optimizedImageUrl, isAllowedPostImageUrl, cssBackgroundUrl } from "@/lib/imagekitUrl";
import { getAttachmentKind } from "@/lib/attachments";
import { findAttachmentMeta } from "@/lib/videoLimits";
import { getSocket } from "@/lib/socket";

const fetcher = async (url: string) => {
  const r = await fetch(url);
  // 2026-11-20 07:41 #5: !r.ok 時に throw し、SWR の error で失敗を表示する。
  // 従来は { error } を返し、投稿タブが「まだ投稿がありません」と誤表示された。
  if (!r.ok) {
    // 2026-12-17 日次 #19: レスポンス本文の error を捨てない。
    // 従来はステータスだけの汎用文言で、429 の理由等が伝わらなかった。
    const data: any = await r.json().catch(() => null);
    const err: any = new Error(data?.error || `読み込みに失敗しました (${r.status})`);
    err.status = r.status;
    throw err;
  }
  return r.json();
};

// 2026-11-28 0341 #20: メディアタイルの動画に再生時間バッジを出すため
// (PostImages.tsx の TimelineVideo と同じ m:ss 形式)。
function formatDuration(sec: number | null | undefined): string | null {
  if (sec === null || sec === undefined || !Number.isFinite(sec) || sec < 0) return null;
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

// URL のユーザー名を正規化する。@付き・大文字・前後空白・URLエンコードのまま
// API に渡すと 404「見つかりません」になるため、保存している username の形（小文字・@なし）に揃える。
function normalizeProfileParam(value: string): string {
  let decoded = value || "";
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    // 壊れた % エンコードはそのまま扱う
  }
  return decoded.trim().replace(/^@+/, "").toLowerCase();
}

function isPlaceholderProfileName(username: string): boolean {
  return !username || username === "undefined" || username === "null" || username === "nan";
}

// /profile/undefined のように名前が欠けたまま遷移してきた場合は、
// 見つかりません画面で止めず /profile（自分のプロフィールへ転送）に戻す。
function ProfilePlaceholderRedirect() {
  const router = useRouter();
  useEffect(() => {
    router.replace("/profile");
  }, [router]);
  return <LoadingScreen />;
}

export default function ProfilePageRoute() {
  const params = useParams();
  const rawUsername = (params?.username as string) ?? "";
  const username = normalizeProfileParam(rawUsername);
  if (isPlaceholderProfileName(username)) return <ProfilePlaceholderRedirect />;
  return <ProfilePageInner username={username} />;
}

function ProfilePageInner({ username }: { username: string }) {
  const router = useRouter();
  const { data: session, status: sessionStatus } = useSession();
  const meId = (session?.user as any)?.id;
  // 2026-12-13 連続スイープ 2341 #1: 閲覧者依存データの SWR キーに
  // 閲覧者 ID を含める。切替直後に旧アカウント基準のキャッシュ
  // (フォロー状態・streak・センシティブ設定等) を表示しない。
  // セッション解決中はキーを止め、未ログインは "anon" で分ける。
  const viewerKey = sessionStatus === "loading" ? null : meId ?? "anon";
  const meName = session?.user?.name || "";
  // 2026-12-08 連続スイープ 0741 #2: 429 時に無限リトライしないよう
  // shouldRetryOnError: false を付ける（探索・リスト画面と同じ方式）。
  const { data: user, error: userError, mutate } = useSWR(
    viewerKey ? [`/api/users/${encodeURIComponent(username)}`, viewerKey] : null,
    fetcher,
    { shouldRetryOnError: false, dedupingInterval: 0 }
  );
  // ユーザー名変更直後など、セッションの name が古い名前のまま残ることがある。
  // 404 でも自分の旧名なら、DB 上の現在の username へ転送して「見つかりません」を防ぐ。
  const { data: meProfile } = useMeCached();
  const currentUsername = typeof meProfile?.username === "string" ? meProfile.username.toLowerCase() : "";
  // 404 でも「URL が自分のセッション名（改名直後の古い名前）」かつ「現在の名前が別にある」ときだけ
  // 自分のプロフィールへ戻す。他人の削除済みプロフィールの 404 はそのままエラー表示にする。
  const staleOwnUsername =
    userError?.status === 404 &&
    !!currentUsername &&
    currentUsername !== username &&
    !!meName &&
    meName.toLowerCase() === username;
  useEffect(() => {
    if (staleOwnUsername) router.replace(`/profile/${encodeURIComponent(currentUsername)}`);
  }, [staleOwnUsername, currentUsername, router]);
  const [tab, setTab] = useState<"posts" | "replies" | "likes" | "media">("posts");
  const [following, setFollowing] = useState<boolean | null>(null);
  // B5: 鍵アカウントへのフォロー申請中かどうか
  const [followRequested, setFollowRequested] = useState<boolean | null>(null);
  const [postNotifySubscribed, setPostNotifySubscribed] = useState<boolean | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  // 2026-12-17 日次 #20: 「…」メニューの外側クリック/Esc 閉じ用。
  const menuRef = useRef<HTMLDivElement>(null);
  const [showReport, setShowReport] = useState(false);
  const [pinLoading, setPinLoading] = useState(false);
  const [friendBusy, setFriendBusy] = useState(false);
  const [followBusy, setFollowBusy] = useState(false);
  // 19:41 #6 (追加): 投稿通知ベルの連打ガード (toggleFollow の followBusy と同じ方式)。
  const [notifyBusy, setNotifyBusy] = useState(false);
  // B2 (2026-11-18 23:41): ブロック／ミュート API はトグル式のため、連打で
  // 反転して終わる。toggleFollow の followBusy と同じ方式でガードする。
  const [blockBusy, setBlockBusy] = useState(false);
  const [muteBusy, setMuteBusy] = useState(false);
  // サイトの工夫 2026-11-26 Team A: フォロー成立の瞬間だけボタンをポップさせる。
  const [followPop, setFollowPop] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  // 2026-11-29 連続スイープ 1541 #6: 別プロフィールへ遷移したらフォロー／
  // 申請中／ベルのローカル状態をリセットする。従来はトグルハンドラ内でしか
  // set されず、A さんの状態が B さんのサーバー値を上書きした。
  // 2026-11-29 連続スイープ 2341 #15: タブ・「…」メニュー・通報モーダルも
  // 遷移時にリセットする。従来は A さんの「いいね」タブや開いたままの
  // メニュー／通報モーダルが B さんのプロフィールに持ち越された。
  useEffect(() => {
    setFollowing(null);
    setFollowRequested(null);
    setPostNotifySubscribed(null);
    // 2026-12-17 日次 #20: タブは URL の ?tab= から復元する
    // (共有・リロード・戻るでタブが残る)。未知値は投稿タブ。
    const tabParam = new URLSearchParams(window.location.search).get("tab");
    setTab(tabParam === "replies" || tabParam === "likes" || tabParam === "media" ? tabParam : "posts");
    setMenuOpen(false);
    setShowReport(false);
  }, [username]);
  // #20: ブラウザの戻る/進むで ?tab= が変わったらタブも合わせる。
  useEffect(() => {
    const onPopState = () => {
      const tabParam = new URLSearchParams(window.location.search).get("tab");
      const next = tabParam === "replies" || tabParam === "likes" || tabParam === "media" ? tabParam : "posts";
      loadGenRef.current++;
      setExtraPosts([]);
      setExtraMedia([]);
      setLoadingMore(false);
      setPostsCursor(null);
      setMediaCursor(null);
      setTab(next);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
    // loadGenRef は下で宣言される ref (同一レンダーで初期化済み)。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // #20: 「…」メニューは外側クリック (pointerdown) と Esc で閉じる。
  // 従来はボタン再タップか項目選択でしか閉じなかった。
  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  const canViewPosts = !!user?.canViewPosts;
  const pinnedIds: string[] = canViewPosts ? user?.pinnedPostIds || [] : [];
  const { data: posts, error: postsError, mutate: mutatePosts } = useSWR(
    user && canViewPosts && tab !== "media" && viewerKey
      ? [`/api/posts?scope=${tab === "likes" ? "likes" : tab === "replies" ? "replies" : "user"}&userId=${user.id}`, viewerKey]
      : null,
    fetcher,
    { shouldRetryOnError: false }
  );
  // P1-13: メディアタブ用 (画像付きの投稿だけ。グリッド表示)。
  const { data: mediaPosts, error: mediaError, mutate: mutateMedia } = useSWR(
    user && canViewPosts && tab === "media" && viewerKey ? [`/api/posts?scope=media&userId=${user.id}`, viewerKey] : null,
    fetcher,
    { shouldRetryOnError: false }
  );
  // 2026-12-13 連続スイープ 1541 #30: メディアタブでもセンシティブ
  // 設定（ぼかし/非表示）を適用するため、自分の設定を読む。
  const { data: meSensitiveData } = useSWR(
    tab === "media" && meId ? ["/api/me", meId] : null,
    fetcher,
    { shouldRetryOnError: false, dedupingInterval: 0 }
  );
  // 旧アカウントの me キャッシュが混ざっても使わない (id 一致時のみ)。
  const sensitiveVisibility =
    meSensitiveData?.id === meId && ["show", "blur", "hide"].includes(meSensitiveData?.sensitiveVisibility)
      ? meSensitiveData.sensitiveVisibility
      : "blur";
  // 2026-12-17 日次 #7: ピン取得の error も受ける。失敗時に欄が無言で
  // 消え、本体一覧からの除外だけが効いて投稿がどこにも出なかった。
  const { data: pinnedPosts, error: pinnedError, mutate: mutatePinned } = useSWR(
    tab === "posts" && canViewPosts && pinnedIds.length > 0 && viewerKey
      ? [`/api/posts?scope=ids&ids=${pinnedIds.join(",")}`, viewerKey]
      : null,
    fetcher,
    { shouldRetryOnError: false }
  );
  // 2026-12-10 日次 #10: 連続投稿日数はサーバー側（日付だけの軽量 API）
  // で計算する。従来は読み込んだ先頭50件だけで数え、1日50件超の投稿で
  // streak が1日になった。投稿タブのときだけ取り、失敗時は StreakBadge
  // が従来の posts 計算にフォールバックする。
  const { data: streakData } = useSWR(
    user && canViewPosts && tab === "posts" && viewerKey ? [`/api/users/${encodeURIComponent(username)}/streak`, viewerKey] : null,
    fetcher,
    { shouldRetryOnError: false, dedupingInterval: 0 }
  );
  // プロフィールタブのページング: 各タブは最新 50 件だけを SWR で取り、
  // 「もっと見る」で複合カーソル (createdAt, id) の次ページを追加する
  // (ホームと同じ方式。投稿タブは _sortAt、いいねタブは likedAt をカーソルにする)。
  const [extraPosts, setExtraPosts] = useState<any[]>([]);
  const [extraMedia, setExtraMedia] = useState<any[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMorePosts, setHasMorePosts] = useState(true);
  // 2026-12-13 連続スイープ 1541 #32: いいねタブはサーバー返却の
  // nextCursor/nextCursorId を保持して使う。表示末尾の likedAt から
  // 作ると、隠れた区間（見られない投稿が続く範囲）で同じカーソルを
  // 無限に再要求した。
  // 2026-12-17 日次 #8: 投稿/返信タブにも同じサーバーカーソルを保持する。
  // ミュートワード等で表示0件の区間が続いても「もっと見る」で続きを
  // 辿れるようにするため (サーバーが nextCursor を返す場合)。
  const [postsCursor, setPostsCursor] = useState<{ cursor: string; cursorId: string | null } | null>(null);
  // #8: メディアタブも同じ (表示0件でも続きを辿れる)。
  const [mediaCursor, setMediaCursor] = useState<{ cursor: string; cursorId: string | null } | null>(null);
  const [hasMoreMedia, setHasMoreMedia] = useState(true);
  // 2026-12-12 連続スイープ 2341 #9: 「もっと見る」の世代トークン
  // (ProfileFollowListPage と同じ方式)。飛行中にタブ／ユーザーが
  // 変わったら旧一覧の応答を破棄する。
  const loadGenRef = useRef(0);
  useEffect(() => {
    loadGenRef.current++;
    setExtraPosts([]);
    setExtraMedia([]);
    setLoadingMore(false);
    setHasMorePosts(true);
    setHasMoreMedia(true);
    setPostsCursor(null);
    setMediaCursor(null);
  }, [tab, username]);
  // 2026-11-29 連続スイープ 2341 #16: タブ切替はクリック時に extras を
  // setTab の前に消す。useEffect（描画後）での消去だけだと、切替直後の
  // 1レンダーだけ前タブの「もっと見る」分が新タブの下にチラついた。
  const switchTab = (next: "posts" | "replies" | "likes" | "media") => {
    loadGenRef.current++;
    setExtraPosts([]);
    setExtraMedia([]);
    setLoadingMore(false);
    setPostsCursor(null);
    setMediaCursor(null);
    setTab(next);
    // 2026-12-17 日次 #20: タブを URL の ?tab= に残す (共有・リロードで
    // 同じタブが開く)。履歴は増やさず replace する (戻るは直前ページへ)。
    router.replace(
      next === "posts" ? `/profile/${encodeURIComponent(username)}` : `/profile/${encodeURIComponent(username)}?tab=${next}`,
      { scroll: false }
    );
  };
  useEffect(() => {
    // 2026-11-28 0341 #18: 投稿・返信タブも { posts, hasMore } を返すため、
    // サーバー駆動の hasMore を使う (件数では判定しない。ちょうど 50 件で
    // 「もっと見る」が空振りするのを防ぐ)。旧形式の配列のまま返る場合も両対応する。
    if (!posts) return;
    if (!Array.isArray(posts)) {
      setHasMorePosts(!!posts?.hasMore);
      // #32/#8: 先頭ページのサーバーカーソルを保持する (全タブ)。
      setPostsCursor(posts?.nextCursor ? { cursor: posts.nextCursor, cursorId: posts.nextCursorId ?? null } : null);
    } else setHasMorePosts(posts.length >= 50);
  }, [posts, tab]);
  useEffect(() => {
    // 2026-11-22 1541 #17: サーバー返却の hasMore を使う (件数では判定しない)。
    if (mediaPosts) {
      setHasMoreMedia(!Array.isArray(mediaPosts) ? !!mediaPosts.hasMore : mediaPosts.length >= 50);
      // #8: メディアもサーバーカーソルを保持する (表示0件の区間用)。
      setMediaCursor(!Array.isArray(mediaPosts) && mediaPosts?.nextCursor ? { cursor: mediaPosts.nextCursor, cursorId: mediaPosts.nextCursorId ?? null } : null);
    }
  }, [mediaPosts]);

  // 2026-11-28 0341 #18: 投稿・返信・いいねタブは { posts, hasMore } を返す
  // (サーバー駆動の hasMore)。旧形式の配列のまま返る場合も両対応する。
  // API エラー時 ({ error }) は空配列にし、スプレッドで落ちないようにする。
  const postsList: any[] = Array.isArray(posts) ? posts : (posts?.posts ?? []);
  // #32/#8: 表示0件でもサーバーカーソルがあれば続きを辿れる (全タブ)。
  // 追加読込分 (extraPosts) がある場合もボタンを残す。
  const showMorePosts = !!posts && hasMorePosts && (postsList.length > 0 || extraPosts.length > 0 || !!postsCursor);
  // 2026-12-12 連続スイープ 2341 #16: 境界ずれで先頭ページと追加ページが
  // 重なっても描画時に dedup する (リポスト行は repostId 単位)。
  const visiblePosts: any[] = (() => {
    const seen = new Set<string>();
    return [...(postsList || []), ...extraPosts].filter((p: any) => {
      const key = p.repostId ? `rp-${p.repostId}` : p.id;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  })();
  // 2026-11-22 1541 #17: メディアタブは { posts, hasMore } を返す
  // (サーバー駆動の hasMore)。旧形式の配列のまま返る場合も両対応する。
  const mediaItems: any[] = Array.isArray(mediaPosts) ? mediaPosts : (mediaPosts?.posts ?? []);
  // 2341 #16: メディアも描画時 dedup (投稿と同じ)。
  const visibleMedia: any[] = (() => {
    const seen = new Set<string>();
    return [...mediaItems, ...extraMedia].filter((p: any) => {
      if (seen.has(p.id)) return false;
      seen.add(p.id);
      return true;
    });
  })();

  // 2026-12-09 連続スイープ 1941 #16: onDeleted / onUpdated の絞り込み用。
  // ソケットハンドラは useEffect([]) で登録されるため、表示中の一覧の投稿 ID と
  // プロフィール作者 ID を ref 経由で読む (一覧 ID にはリポスト行の repostId も入れる)。
  const profileUserIdRef = useRef<string | null>(null);
  const profilePostIdsRef = useRef(new Set<string>());
  // 2026-12-12 連続スイープ 0341 #8: onNew のタブ／作者判定用。
  // ソケットハンドラは useEffect([]) で登録されるため、現在のタブと
  // プロフィールの username を ref 経由で読む。
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const profileUsernameRef = useRef(username);
  // 2026-12-12 連続スイープ 2341 #17: 遷移直後の描画で即座に更新し、
  // 飛行中だった旧ユーザー向け応答の適用判定に使う。
  profileUsernameRef.current = username;
  useEffect(() => {
    profileUserIdRef.current = user?.id ?? null;
  }, [user?.id]);
  useEffect(() => {
    const ids = new Set<string>();
    const add = (p: any) => {
      if (!p?.id) return;
      ids.add(p.id);
      if (p.repostId) ids.add(p.repostId);
      // 2026-12-11 連続スイープ 0341 #9: 引用先の編集もライブ反映するため
      // quotePost.id も入れる (詳細ページの addPost と同型。従来は引用先の編集が
      // relevant=false で再取得されず、引用枠が古いままだった)。
      if (p.quotePost?.id) ids.add(p.quotePost.id);
    };
    [...(postsList || []), ...extraPosts].forEach(add);
    (pinnedPosts || []).forEach(add);
    [...mediaItems, ...extraMedia].forEach(add);
    (pinnedIds || []).forEach((id: string) => ids.add(id));
    profilePostIdsRef.current = ids;
  }, [posts, extraPosts, pinnedPosts, mediaPosts, extraMedia, pinnedIds]);

  const loadMorePosts = async () => {
    if (!user || loadingMore || !hasMorePosts) return;
    const all = [...(postsList || []), ...extraPosts];
    const last = all[all.length - 1];
    // #32/#8: サーバーカーソルを優先する（表示0件の区間も前進できる。
    // 全タブ）。無い場合だけ表示末尾から作る。
    const serverCursor = postsCursor;
    if (!last && !serverCursor) return;
    const cursor = serverCursor?.cursor ?? (tab === "posts" ? last._sortAt || last.createdAt : tab === "likes" ? last.likedAt || last.createdAt : last.createdAt);
    const cursorId = serverCursor ? serverCursor.cursorId : tab === "posts" ? last.repostId || last.id : tab === "likes" ? last.likeReactionId || last.id : last.id;
    if (!cursor) return;
    const gen = loadGenRef.current;
    setLoadingMore(true);
    try {
      const scope = tab === "likes" ? "likes" : tab === "replies" ? "replies" : "user";
      const data = await fetcher(`/api/posts?scope=${scope}&userId=${user.id}&cursor=${encodeURIComponent(cursor)}${cursorId ? `&cursorId=${encodeURIComponent(cursorId)}` : ""}`);
      if (gen !== loadGenRef.current) return;
      const list = Array.isArray(data) ? data : (data?.posts ?? []);
      setExtraPosts((prev) => {
        const existing = new Set([...(postsList || []), ...prev].map((p: any) => (p.repostId ? `rp-${p.repostId}` : p.id)));
        return [...prev, ...list.filter((p: any) => !existing.has(p.repostId ? `rp-${p.repostId}` : p.id))];
      });
      // 2026-11-28 0341 #18: 投稿・返信・いいねタブはサーバー返却の hasMore を使う (件数では判定しない)。
      setHasMorePosts(data && !Array.isArray(data) ? !!data.hasMore : list.length >= 50);
      // #32/#8: 次ページのサーバーカーソルを保持する (全タブ)。
      // 0件ページでもカーソルが進めば「もっと見る」で更に辿れる。
      setPostsCursor(data && !Array.isArray(data) && data.nextCursor ? { cursor: data.nextCursor, cursorId: data.nextCursorId ?? null } : null);
    } catch {
      // 2026-11-20 07:41 #5: 追加読み込みの失敗時は hasMore を変えず、
      // 「もっと見る」を残して再試行できるようにする。
    } finally {
      if (gen === loadGenRef.current) setLoadingMore(false);
    }
  };

  const loadMoreMedia = async () => {
    if (!user || loadingMore || !hasMoreMedia) return;
    const all = [...mediaItems, ...extraMedia];
    const last = all[all.length - 1];
    // #8: サーバーカーソルを優先する (表示0件の区間も前進できる)。
    const cursor = mediaCursor?.cursor ?? last?.createdAt;
    const cursorId = mediaCursor ? mediaCursor.cursorId : last?.id;
    if (!cursor) return;
    const gen = loadGenRef.current;
    setLoadingMore(true);
    try {
      const data = await fetcher(`/api/posts?scope=media&userId=${user.id}&cursor=${encodeURIComponent(cursor)}${cursorId ? `&cursorId=${encodeURIComponent(cursorId)}` : ""}`);
      if (gen !== loadGenRef.current) return;
      const list = Array.isArray(data) ? data : (data?.posts ?? []);
      setExtraMedia((prev) => {
        const existing = new Set([...mediaItems, ...prev].map((p: any) => p.id));
        return [...prev, ...list.filter((p: any) => !existing.has(p.id))];
      });
      // 2026-11-22 1541 #17: メディアタブはサーバー返却の hasMore を使う。
      setHasMoreMedia(data && !Array.isArray(data) ? !!data.hasMore : list.length >= 50);
      // #8: 次ページのサーバーカーソルを保持する。
      setMediaCursor(data && !Array.isArray(data) && data.nextCursor ? { cursor: data.nextCursor, cursorId: data.nextCursorId ?? null } : null);
    } catch {
      // 2026-11-20 07:41 #5: loadMorePosts と同じく、失敗時は再試行可能にする。
    } finally {
      if (gen === loadGenRef.current) setLoadingMore(false);
    }
  };
  const { data: friendStatus, mutate: mutateFriend } = useSWR(
    user && meId && meId !== user.id ? [`/api/friends/status/${encodeURIComponent(username)}`, meId] : null, fetcher,
    { shouldRetryOnError: false }
  );
  // 2026-12-13 連続スイープ 1541 #22: 別タブでアカウント切替され
  // 閲覧者が変わったら、フォロー／ベル等のローカル状態をリセットし
  // 全データを新アカウント基準で取り直す（旧アカウントの状態が
  // 新アカウントの表示・操作に残らないようにする）。
  const prevMeIdRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const prev = prevMeIdRef.current;
    prevMeIdRef.current = meId;
    if (prev === undefined || prev === meId) return;
    setFollowing(null);
    setFollowRequested(null);
    setPostNotifySubscribed(null);
    setMenuOpen(false);
    setShowReport(false);
    loadGenRef.current++;
    setExtraPosts([]);
    setExtraMedia([]);
    setLoadingMore(false);
    setPostsCursor(null);
    setMediaCursor(null);
    mutate();
    mutatePosts();
    mutateMedia();
    mutatePinned();
    mutateFriend();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meId]);
  const presence = usePresence(user?.id ? [user.id] : []);
  // Discord風アクティビティ表示: このユーザーが今していること。
  const activities = useActivity(user?.id ? [user.id] : []);

  // 2026-11-22 1541 #8: try/finally で pinLoading を必ず戻す。従来は
  // fetch・res.json() の例外時に true のまま残り、全てのピン留めボタンが
  // ページ再読込まで押せなくなった (同ファイルの他トグルは try/finally 済み)。
  const togglePin = async (postId: string) => {
    if (pinLoading) return;
    // 2026-12-12 連続スイープ 2341 #17: 応答適用前に遷移していないか確認する。
    const targetUsername = username;
    setPinLoading(true);
    try {
      const res = await fetch(`/api/posts/${postId}/pin`, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (profileUsernameRef.current !== targetUsername) return;
      if (res.ok) {
        mutate();
        mutatePinned();
        // 2026-11-29 連続スイープ 1541 #36: メイン一覧も再取得する。従来は
        // 呼んでおらず、ピン留め欄の再取得が先に解決すると新しくピン留め
        // した投稿が一時的に 2 箇所に表示された。
        mutatePosts();
      } else if (data.error) {
        alert(data.error);
      }
    } catch {
      if (profileUsernameRef.current === targetUsername) alert("ピン留めに失敗しました。通信を確認してもう一度お試しください");
    } finally {
      setPinLoading(false);
    }
  };

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0, behavior: "auto" });
  }, [username]);

  // 他の場所で投稿が削除・更新されたらこのプロフィールも即座に反映する
  // (ホームの post:new と同じ購読)。
  useEffect(() => {
    const s = getSocket();
    const onDeleted = (payload: any) => {
      const deletedId = typeof payload === "string" ? payload : payload?.postId;
      if (!deletedId) return;
      // 2026-12-09 連続スイープ 1941 #16: 削除イベントのペイロードは { postId } のみ
      // (pushPostDeleted) で作者は入らないため、表示中の一覧に含まれる投稿かで絞る。
      // 無関係な投稿の削除では 4 系統の再取得をしない (ローカルの追加分の絞り込みだけ行う)。
      const relevant = profilePostIdsRef.current.has(deletedId);
      setExtraPosts((prev) => prev.filter((p: any) => p.id !== deletedId && p.repostId !== deletedId));
      // 2026-11-23 1141 #17: メディアタブの追加分も絞り、再取得する
      // (従来は投稿タブだけで、メディアタブに削除済み投稿が残り続けた)。
      setExtraMedia((prev) => prev.filter((p: any) => p.id !== deletedId));
      if (!relevant) return;
      mutatePosts();
      mutatePinned();
      mutateMedia();
      // 2026-11-29 連続スイープ 1541 #34: ヘッダーの投稿件数
      // (user._count.posts) も更新する。従来は一覧だけ再取得し、
      // 件数が 1 件多いままになった。
      mutate();
    };
    // 2026-12-09 連続スイープ 1941 #16: onUpdated はペイロード (更新済み投稿全文) を
    // 受け取るようにし、表示中の一覧に含まれる投稿か、このプロフィールの作者の
    // 投稿のときだけ再取得する (従来は引数すら受け取らず毎回 4 系統を再取得した)。
    const onUpdated = (updated: any) => {
      const updatedId = typeof updated === "string" ? updated : updated?.id;
      if (!updatedId) return;
      const authorId = typeof updated === "object" ? updated?.authorId || updated?.author?.id : null;
      const relevant =
        profilePostIdsRef.current.has(updatedId) ||
        (!!authorId && !!profileUserIdRef.current && authorId === profileUserIdRef.current);
      if (!relevant) return;
      mutatePosts();
      mutatePinned();
      // 2026-11-23 1141 #17: メディアタブも再取得する。
      mutateMedia();
      // 2026-11-29 連続スイープ 1541 #34: onDeleted と同じく
      // ヘッダーの投稿件数も更新する。
      mutate();
    };
    // 2026-12-12 連続スイープ 0341 #8: 他タブ／他端末での自分の新規投稿を
    // ライブで反映する (ホームの onNew と同型だが、プロフィール一覧は SWR
    // 駆動のため再取得で先頭へ入れる)。作者一致はプロフィールの username
    // で判定する。表示中のタブに合うものだけ再取得する (いいねタブは対象外)。
    const onNew = (post: any) => {
      if (!post?.id) return;
      const profileUsername = profileUsernameRef.current;
      const isOwnPost = post.author?.username === profileUsername;
      const isOwnRepost = post.repostedBy?.username === profileUsername;
      if (!isOwnPost && !isOwnRepost) return;
      const tabNow = tabRef.current;
      // いいねタブは他人の投稿の集合のため、自分の新規投稿は入らない。
      if (tabNow === "likes") return;
      if (tabNow === "replies") {
        // 返信タブは素の返信だけ (自分のリポスト行は投稿タブの対象)。
        if (!post.parentId || post.repostedBy) return;
        mutatePosts();
        mutate();
        return;
      }
      if (tabNow === "media") {
        // メディアタブは画像付きだけ (scope=media と同じ条件)。
        const hasMedia = (Array.isArray(post.images) && post.images.length > 0) || !!post.imageUrl;
        if (!hasMedia) return;
        mutateMedia();
        mutate();
        return;
      }
      // 投稿タブ: 素の投稿と自分のリポスト行だけ (素の返信は返信タブの対象)。
      if (post.parentId && !post.repostedBy) return;
      mutatePosts();
      mutate();
    };
    // 2026-12-12 連続スイープ 0341 #8: 公開範囲を狭められた投稿を即時反映する
    // (ホームの onVisibilityNarrowed と同型)。表示中の一覧に含まれる投稿だけ
    // 対象にし、単一取得でまだ見られるか確認する。見られなければ追加読込分
    // からも外し、見られるなら一覧の再取得で最新化する。取得失敗時は
    // fail-open で一覧の再取得だけ行う (0341 #5 と同じ流儀)。
    const onVisibilityNarrowed = async (payload: any) => {
      const narrowedId = payload?.postId;
      if (!narrowedId) return;
      if (!profilePostIdsRef.current.has(narrowedId)) return;
      // 2026-12-12 連続スイープ 1941 #8: fetcher は !ok で throw するため
      // 旧 `fresh.error` 分岐は到達不能で、追加読込分が残っていた。
      // 403/404 (見えなくなった) のときだけ行を外し、それ以外 (429/5xx/
      // 通信失敗) は fail-open で残す (ホームの refetchSinglePost と同型)。
      await fetcher(`/api/posts/${encodeURIComponent(narrowedId)}`).catch((err: any) => {
        if (err?.status === 403 || err?.status === 404) {
          setExtraPosts((prev) => prev.filter((p: any) => p.id !== narrowedId));
          setExtraMedia((prev) => prev.filter((p: any) => p.id !== narrowedId));
        }
        return null;
      });
      mutatePosts();
      mutatePinned();
      mutateMedia();
    };
    // 2026-12-12 連続スイープ 0341 #8: 他タブでのリポスト解除を即時反映する
    // (ホームの onRepostRemoved と同型)。一覧にリポスト行として載っている
    // ものだけ対象にする。自分の投稿のリポスト行は素の行に戻し (reposted は
    // false にする)、それ以外のリポスト行は外す。先頭ページは再取得、
    // 追加読込分はその場で直す。
    const onRepostRemoved = (payload: any) => {
      const removedId = typeof payload === "string" ? payload : payload?.repostId;
      if (!removedId) return;
      if (!profilePostIdsRef.current.has(removedId)) return;
      setExtraPosts((prev) =>
        prev.flatMap((p: any) => {
          if (p.repostId !== removedId) return [p];
          if (p.author?.id === profileUserIdRef.current) {
            const { repostedBy, repostId, ...rest } = p;
            return [{ ...rest, reposted: false }];
          }
          return [];
        })
      );
      setExtraMedia((prev) => prev.filter((p: any) => p.repostId !== removedId));
      mutatePosts();
      mutatePinned();
      mutateMedia();
    };
    s.on("post:deleted", onDeleted);
    s.on("post:updated", onUpdated);
    s.on("post:new", onNew);
    s.on("post:visibility-narrowed", onVisibilityNarrowed);
    s.on("post:repost-removed", onRepostRemoved);
    // 2026-12-06 連続スイープ 0741 #6: フォロー申請の承認も即時反映する。
    // サーバーは承認時に type: "follow" の通知を送る (follow-requests/[id]) が、
    // 従来は post:deleted／post:updated しか購読せず、開いているプロフィールは
    // 「申請中」のままだった。通知ページ・DM画面と同じ app:notification 購読で、
    // follow 通知を受けたらユーザー情報とフレンド状態を再取得する
    // (canViewPosts が変わると投稿 SWR のキーも変わり投稿一覧も再取得される)。
    // 2026-12-07 blitz C1 (2341 #6): フレンド申請の承認も同じく即時反映する。
    // サーバーは承認時に type: "friend_accepted" の通知を申請者へ送る
    // (friends/request/by-id/[id]) ため、申請者が相手のプロフィールを開いて
    // いる最中に承認されてもフレンド表示が切り替わる。
    const onNotification = (e: Event) => {
      const detail = (e as CustomEvent<any>).detail;
      if (detail?.type === "follow" || detail?.type === "friend_accepted") {
        mutate();
        mutateFriend();
      }
    };
    window.addEventListener("app:notification", onNotification);
    return () => {
      s.off("post:deleted", onDeleted);
      s.off("post:updated", onUpdated);
      s.off("post:new", onNew);
      s.off("post:visibility-narrowed", onVisibilityNarrowed);
      s.off("post:repost-removed", onRepostRemoved);
      window.removeEventListener("app:notification", onNotification);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const isMe = meId === user?.id;
  const isFollowing = following ?? user?.isFollowing;
  const isFollowRequested = followRequested ?? user?.followRequested;
  const isPostNotifySubscribed = postNotifySubscribed ?? user?.postNotifySubscribed;
  // 2026-11-22 日次 #11: ブロック関係ではフォロー／ベルは API が 403 を返す
  // ため、押せるままにしない。鍵アカ＋未フォローのベルも 403 のため同様。
  const isBlockedRelation = !!(user?.isBlocked || user?.blockedByThem);
  // 2026-11-26 日次 Team C #23: 鍵アカウントをフォローしていない閲覧者や、
  // ブロックされた閲覧者はフォロー一覧が 403 になるため、数リンクを押せなくする
  // (押してから汎用エラーが出るより先に分かるようにする)。
  const followListDisabled = !isMe && !!user && ((user.isPrivate && !isFollowing) || !!user.blockedByThem);
  const bellUnavailable = isBlockedRelation || (!!user?.isPrivate && !isFollowing);
  const isFriend = !!friendStatus?.isFriend;
  const hasMutualFollow = !!friendStatus?.mutual;
  const online = !!(user?.id && presence[user.id]);

  const toggleFollow = async () => {
    if (followBusy) return;
    const targetUsername = username;
    setFollowBusy(true);
    try {
      // 2026-12-13 連続スイープ 2341 #5: 表示状態から desired-state
      // を送る (古い画面のトグル再送で反転しない)。
      const res = await fetch(`/api/users/${encodeURIComponent(targetUsername)}/follow`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: isFollowing || isFollowRequested ? "unfollow" : "follow" }),
      });
      // 2026-11-23 19:41 #12: 非 JSON の 500 でも alert を出さず未処理の
      // reject になっていた (togglePin と同じ .catch 付きにする)。
      const data = await res.json().catch(() => ({}));
      // 2341 #17: 遷移後の新ユーザーに旧応答を適用しない。
      if (profileUsernameRef.current !== targetUsername) return;
      if (res.ok) {
        setFollowing(data.following);
        // サイトの工夫 2026-11-26 Team A: フォローした瞬間だけポップする。
        if (data.following) {
          setFollowPop(true);
          window.setTimeout(() => setFollowPop(false), 400);
        }
        // B5: 鍵アカウントは申請制。申請中は「申請中」表示にし、再度叩くと取消。
        setFollowRequested(!!data.requested);
        // 通知は /api/users/[username]/follow 側(サーバー)で保存 + プッシュ済み
        mutate();
        mutateFriend();
      } else alert(data.error || "フォローに失敗しました");
    } catch {
      if (profileUsernameRef.current === targetUsername) alert("フォローに失敗しました。通信を確認してもう一度お試しください");
    } finally {
      setFollowBusy(false);
    }
  };

  const togglePostNotify = async () => {
    // 19:41 #6 (追加): 通知ベルは購読の有無で反転するトグル式のため、
    // 連打すると購読→解除と反転して終わる。送信中は再入不可にする。
    if (notifyBusy) return;
    const targetUsername = username;
    setNotifyBusy(true);
    try {
      // 2026-12-13 連続スイープ 0741 #15: 現在表示中の状態から
      // desired-state を送る (古い画面のトグル再送で反転しない)。
      const res = await fetch(`/api/users/${encodeURIComponent(targetUsername)}/notify-posts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: isPostNotifySubscribed ? "unsubscribe" : "subscribe" }),
      });
      // 2026-11-23 19:41 #12: 非 JSON の 500 でも alert を出さず未処理の
      // reject になっていた (togglePin と同じ .catch 付きにする)。
      const data = await res.json().catch(() => ({}));
      if (profileUsernameRef.current !== targetUsername) return;
      if (res.ok) setPostNotifySubscribed(data.subscribed);
      else alert(data.error || "通知設定に失敗しました");
    } catch {
      if (profileUsernameRef.current === targetUsername) alert("通知設定の変更に失敗しました。通信を確認してもう一度お試しください");
    } finally {
      setNotifyBusy(false);
    }
  };

  const sendFriendRequest = async () => {
    // 2026-11-23 設定班 0741 #14 / 2341 #2 (同一原因のため1件として修正):
    // try/finally 化し、通信失敗でも friendBusy が戻るようにする。
    if (friendBusy) return;
    const targetUsername = username;
    setFriendBusy(true);
    try {
      const res = await fetch(`/api/friends/request/${encodeURIComponent(targetUsername)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "" }),
      });
      if (profileUsernameRef.current !== targetUsername) return;
      if (res.ok) mutateFriend();
      else alert((await res.json().catch(() => ({}))).error || "送信に失敗しました");
    } catch {
      if (profileUsernameRef.current === targetUsername) alert("通信に失敗しました。もう一度お試しください");
    } finally {
      setFriendBusy(false);
    }
  };

  const removeFriend = async () => {
    // 2026-11-23 設定班 0741 #14 / 2341 #2 (同一原因のため1件として修正):
    // try/finally 化し、通信失敗でも friendBusy が戻るようにする。
    if (friendBusy) return;
    if (!confirm("フレンドを解除しますか?")) return;
    const targetUsername = username;
    const targetId = user.id;
    setFriendBusy(true);
    try {
      const res = await fetch("/api/friends", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ otherId: targetId }),
      });
      const data = await res.json().catch(() => ({}));
      if (profileUsernameRef.current !== targetUsername) return;
      if (!res.ok) alert(data.error || "解除に失敗しました");
      else mutateFriend();
    } catch {
      if (profileUsernameRef.current === targetUsername) alert("通信に失敗しました。もう一度お試しください");
    } finally {
      setFriendBusy(false);
    }
  };

  const toggleBlock = async () => {
    if (blockBusy) return;
    const targetUsername = username;
    setBlockBusy(true);
    try {
      // 2026-12-13 連続スイープ 0741 #3: desired-state で送る
      // (失敗後の再送が解除に反転しない)。
      const res = await fetch(`/api/users/${encodeURIComponent(targetUsername)}/block`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: user?.isBlocked ? "unblock" : "block" }),
      });
      const data = await res.json().catch(() => ({}));
      if (profileUsernameRef.current !== targetUsername) return;
      if (res.ok) {
        mutate();
        // 2026-12-11 連続スイープ 1541 #4: ブロック／ミュート直後に投稿一覧も
        // 再取得する。従来は mutate() (ユーザー情報) だけで、サーバー側は
        // scope=user で除外済みユーザーの投稿を [] で返すのに、投稿 SWR の
        // キーが変わらず再取得が走らなかった (togglePin にはある双子漏れ)。
        mutatePosts();
        mutateMedia();
        mutatePinned();
        // 2026-11-29 連続スイープ 1541 #6: ブロック API はフォロー行と
        // 投稿通知購読を削除するため、ローカルの 3 状態もクリアする。
        // 従来は mutate() だけで、ブロック解除後に「フォロー中」・
        // 購読中の表示が残った。
        setFollowing(null);
        setFollowRequested(null);
        setPostNotifySubscribed(null);
        setMenuOpen(false);
      } else alert(data.error || "ブロックの変更に失敗しました");
    } catch {
      // 2026-12-12 連続スイープ 1541 #16: 通信失敗が無言だった
      // (toggleFollow と同じ文面パターン)。楽観更新はしていないため
      // 戻す状態はない。
      if (profileUsernameRef.current === targetUsername) alert("ブロックの変更に失敗しました。通信を確認してもう一度お試しください");
    } finally {
      setBlockBusy(false);
    }
  };
  const toggleMute = async () => {
    if (muteBusy) return;
    const targetUsername = username;
    setMuteBusy(true);
    try {
      // 2026-12-13 連続スイープ 2341 #5: desired-state で送る。
      const res = await fetch(`/api/users/${encodeURIComponent(targetUsername)}/mute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: user?.isMuted ? "unmute" : "mute" }),
      });
      const data = await res.json().catch(() => ({}));
      if (profileUsernameRef.current !== targetUsername) return;
      if (res.ok) {
        mutate();
        // 2026-12-11 連続スイープ 1541 #4: ミュート直後に投稿一覧も再取得する
        // (toggleBlock と同型。サーバー側は scope=user で除外済みユーザーの
        // 投稿を [] で返すのに、投稿 SWR のキーが変わらず再取得が走らなかった)。
        mutatePosts();
        mutateMedia();
        mutatePinned();
        setMenuOpen(false);
      } else alert(data.error || "ミュートの変更に失敗しました");
    } catch {
      // 2026-12-12 連続スイープ 1541 #16: toggleBlock と同じく
      // 通信失敗を alert で知らせる (楽観更新なし)。
      if (profileUsernameRef.current === targetUsername) alert("ミュートの変更に失敗しました。通信を確認してもう一度お試しください");
    } finally {
      setMuteBusy(false);
    }
  };

  // 2026-11-20 07:41 #5: ユーザー取得の失敗は LoadingScreen のままにしない。
  // 2026-12-10 日次 #20: 失敗画面に再読み込みボタン（mutate）を付ける。
  // 従来は文言だけで再試行がなく、投稿／メディアのエラー分岐にはあった。
  if (userError) {
    // 自分の旧ユーザー名で 404 になった場合は、現在の名前へ転送中なので
    // エラー画面を一瞬も出さない。
    if (staleOwnUsername) return <LoadingScreen />;
    // 2026-12-17 日次 #19: 本文のエラーを表示し、404/403 では再読み込みを
    // 出さず戻る導線にする (再試行しても変わらないため)。
    const noRetry = userError?.status === 404 || userError?.status === 403;
    return (
      <div className="flex-1 flex items-center justify-center text-muted">
        {userError?.message || (userError?.status === 404 ? "ユーザーが見つかりませんでした" : "読み込みに失敗しました")}
        {noRetry ? (
          <Link href="/home" className="underline ml-2">ホームへ戻る</Link>
        ) : (
          <button className="underline ml-2" onClick={() => mutate()}>再読み込み</button>
        )}
      </div>
    );
  }
  if (!user) return <LoadingScreen />;
  if (user.error) {
    return (
      <div className="flex-1 flex items-center justify-center text-muted">
        {user.error}
        <Link href="/home" className="underline ml-2">ホームへ戻る</Link>
      </div>
    );
  }

  // 2026-11-27 AI-UI第2波 2-5 (5-8 / D-U5): フレンド操作は「…」メニューへ移した。
  // 旧 renderFriendButton と同じ4状態・同じハンドラ・同じ無効条件で、見た目だけメニュー項目にする。
  const renderFriendMenuItem = () => {
    const itemClass = "w-full text-left px-3 py-2 text-sm hover:bg-tertiary inline-flex items-center gap-2 disabled:opacity-50";
    if (!friendStatus) return <button disabled className={itemClass}>...</button>;
    if (friendStatus.isFriend) {
      return (
        <button
          onClick={() => { setMenuOpen(false); removeFriend(); }}
          disabled={friendBusy || hasMutualFollow}
          title="フレンド解除"
          className={itemClass}
        >
          <UserCheck size={14} /> フレンド解除
        </button>
      );
    }
    if (friendStatus.state === "request-sent") {
      return (
        <button disabled className={itemClass}>
          <Clock size={14} /> 申請中
        </button>
      );
    }
    if (friendStatus.state === "request-received") {
      return (
        <Link href="/friends" onClick={() => setMenuOpen(false)} className={itemClass}>
          <UserPlus size={14} /> 申請を承認
        </Link>
      );
    }
    return (
      <button onClick={() => { setMenuOpen(false); sendFriendRequest(); }} disabled={friendBusy} className={itemClass}>
        <UserPlus size={14} /> フレンド申請
      </button>
    );
  };

  return (
    <div ref={scrollRef} className="profile-shell flex-1 overflow-y-auto">
      {/* 2026-11-27 Team A: 本家Xと同じ sticky ヘッダー (戻る＋名前＋投稿数)。
          従来はヘッダーが無く戻る手段がブラウザ頼みだった。ホームのヘッダーと
          同じ bg-primary/90 + backdrop-blur-xl、高さはX実寸の 53px。 */}
      <header className="sticky top-0 z-10 flex h-[53px] items-center gap-1 border-b border-app bg-primary/90 px-2 backdrop-blur-xl sm:gap-3 sm:px-4">
        {/* 2026-12-17 日次 #20: 直接開いた場合 (履歴が無い) は router.back()
            が無反応になるため、ホームへ送る。 */}
        <button onClick={() => { if (window.history.length > 1) router.back(); else router.push("/home"); }} aria-label="戻る" className="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-full text-primary transition-colors hover:bg-tertiary/60">
          <ArrowLeft size={20} />
        </button>
        <div className="min-w-0 leading-tight">
          <div className="truncate text-[20px] font-extrabold leading-6">{user.displayName}</div>
          <div className="text-[13px] leading-4 text-muted">{user._count.posts}件の投稿</div>
        </div>
      </header>
      {/* 2026-11-27 AI-UI第2波 2-5 (5-7): 未設定バナーは本家Xと同じ無地グレー。
          画像がある場合は従来どおり表示し、グラデーションは画像の下の予備として残す。 */}
      <div className={`profile-banner ${user.bannerUrl && isAllowedPostImageUrl(user.bannerUrl) ? "bg-tertiary" : "bg-tertiary"}`} style={{ backgroundImage: user.bannerUrl && isAllowedPostImageUrl(user.bannerUrl) ? cssBackgroundUrl(optimizedImageUrl(user.bannerUrl, 1200)) : undefined, backgroundSize: "cover", backgroundPosition: "center" }} />
      {/* 2026-12-14 プロフィール横空白修正: デスクトップは左=プロフィール情報、
          右=タブ+投稿一覧の2カラム。モバイルは従来どおり縦積み600px。 */}
      <div className="profile-body">
      <div className="profile-side">
      <div className="profile-inner">
        <div className="profile-header-row flex items-end justify-between -mt-12 gap-x-4 gap-y-2 flex-wrap md:-mt-[68px]">
          <div className="flex items-end gap-4">
            <div className="relative h-[88px] w-[88px] shrink-0 md:h-[132px] md:w-[132px]">
              {user.avatarDecoration && <span aria-hidden className={`avatar-deco avatar-deco-${user.avatarDecoration}`} />}
              <div className="profile-avatar h-full w-full rounded-full accent-bg flex items-center justify-center text-white text-3xl font-bold overflow-hidden relative md:text-4xl">
                {user.avatarUrl && isAllowedPostImageUrl(user.avatarUrl) ? <img loading="lazy" src={optimizedImageUrl(user.avatarUrl, 256)} className="w-full h-full rounded-full object-cover" alt="" /> : (user.displayName ?? "")[0] ?? ""}
                {!isMe && isFriend && <span className={`absolute right-1 bottom-1 w-4 h-4 rounded-full border-2 border-primary ${online ? "bg-emerald-400" : "bg-slate-500"}`} />}
              </div>
            </div>
            {!isMe && isFriend && <div className="text-xs text-muted pb-2">{online ? "オンライン" : "オフライン"}</div>}
          </div>
          <div className={`profile-top-actions flex items-center gap-2 flex-wrap justify-end ${isMe ? "" : "w-full sm:w-auto"}`}>
            {isMe ? null : (
              <>
                {/* 2026-11-29 連続スイープ 2341 #19: DM ボタンもブロック関係では
                    無効化／グレー表示にする。従来は無条件の Link で、開くと
                    エラー表示だけが出た（ベル・フォローは無効化済み）。 */}
                {isBlockedRelation ? (
                  <span className="btn-ghost inline-flex !h-[34px] w-[34px] items-center justify-center border border-app !p-0 opacity-50 cursor-not-allowed" title="ブロック関係のためDMは送れません" aria-disabled="true" aria-label="ブロック関係のためDMは送れません"><MessageCircle size={16} /></span>
                ) : (
                  <Link href={`/dm/${user.id}`} className="btn-ghost inline-flex !h-[34px] w-[34px] items-center justify-center border border-app !p-0" title="DM" aria-label={`${user.displayName}にDMを送る`}><MessageCircle size={16} /></Link>
                )}
                <button
                  onClick={togglePostNotify}
                  disabled={notifyBusy || bellUnavailable}
                  className={`btn-ghost inline-flex !h-[34px] w-[34px] items-center justify-center border border-app !p-0 ${isPostNotifySubscribed ? "accent" : ""} ${bellUnavailable ? "opacity-50 cursor-not-allowed" : ""}`}
                  title={isBlockedRelation ? "ブロック関係のため投稿通知は購読できません" : user.isPrivate && !isFollowing ? "鍵アカウントの投稿通知はフォロワーのみ購読できます" : isPostNotifySubscribed ? "投稿通知をオフにする" : "新しい投稿を通知で受け取る"}
                  aria-label={isBlockedRelation ? "ブロック関係のため投稿通知は購読できません" : user.isPrivate && !isFollowing ? "鍵アカウントの投稿通知はフォロワーのみ購読できます" : isPostNotifySubscribed ? "投稿通知をオフにする" : "新しい投稿を通知で受け取る"}
                  aria-pressed={!!isPostNotifySubscribed}
                >
                  {isPostNotifySubscribed ? <BellRing size={16} /> : <Bell size={16} />}
                </button>
                <div className="flex items-center gap-1.5">
                  <button onClick={toggleFollow} disabled={followBusy || isBlockedRelation} title={isBlockedRelation ? "ブロック関係のためフォローできません" : undefined} className={`${isFollowing ? "btn-ghost border border-app" : "btn"} ${isBlockedRelation ? "opacity-50 cursor-not-allowed" : ""} ${followPop ? "craft-follow-pop" : ""} !h-8 !py-0 text-[15px]`}>
                    {isFollowing ? "フォロー中" : isFollowRequested ? "申請中 (タップで取消)" : user.isPrivate ? "フォローして閲覧" : "フォロー"}
                  </button>
                  {friendStatus?.theyFollowYou && (
                    <span className="hidden min-[400px]:inline-block text-[11px] text-muted bg-tertiary/60 border border-app rounded-full px-2 py-1 whitespace-nowrap">
                      フォローされています
                    </span>
                  )}
                </div>
                <div className="relative" ref={menuRef}>
                  <button onClick={() => setMenuOpen(!menuOpen)} aria-label="その他の操作" aria-haspopup="menu" aria-expanded={menuOpen} className="btn-ghost inline-flex !h-[34px] w-[34px] items-center justify-center border border-app !p-0"><MoreHorizontal size={16} /></button>
                  {menuOpen && (
                    <div role="menu" className="absolute right-0 mt-1 bg-secondary border border-app rounded-lg shadow-xl z-20 w-40 overflow-hidden">
                      {renderFriendMenuItem()}
                      <button onClick={toggleMute} disabled={muteBusy} className="w-full text-left px-3 py-2 text-sm hover:bg-tertiary disabled:opacity-50">
                        {user.isMuted ? "ミュート解除" : "ミュートする"}
                      </button>
                      <button onClick={toggleBlock} disabled={blockBusy} className="w-full text-left px-3 py-2 text-sm hover:bg-tertiary text-red-400 disabled:opacity-50">
                        {user.isBlocked ? "ブロック解除" : "ブロックする"}
                      </button>
                      <button onClick={() => { setMenuOpen(false); setShowReport(true); }} className="w-full text-left px-3 py-2 text-sm hover:bg-tertiary inline-flex items-center gap-2">
                        <Flag size={15} /> ユーザーを通報する
                      </button>
                    </div>
                  )}
                  {showReport && <ReportModal targetType="user" targetId={user.id} targetLabel={`@${user.username}`} onClose={() => setShowReport(false)} />}
                </div>
              </>
            )}
          </div>
        </div>
        {/* 2026-11-27 Team A: 名前ブロックはアバター直下に詰める (Xは約4px)。
            従来 mt-4 (16px) で間延びしていた。 */}
        <div className="mt-1">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="text-xl font-black tracking-tight inline-flex items-center gap-2 flex-wrap">
              <span>{user.displayName}</span>
              <UserBadge isPrivate={user.isPrivate} isVerified={user.isVerified} isAdmin={user.isAdmin} size={18} />
              <ProfileBadgeShelf user={user} size={20} />
            </div>
            {isMe && (
              <div className="flex gap-2 shrink-0">
                <Link href="/settings?tab=trash" className="btn-ghost border border-app text-sm shrink-0 !h-8 !py-0 !rounded-full">ゴミ箱</Link>
                <Link href="/settings" className="btn-ghost border border-app text-sm shrink-0 !h-8 !py-0 !rounded-full">プロフィール編集</Link>
              </div>
            )}
          </div>
          <div className="text-muted">@{normalizeHandle(user.username)}</div>
          {/* Discord風アクティビティ表示: 今していることを全件出す (最大3件)。
              2026-12-10 連続スイープ 1541 #2: ブロックされた相手・鍵アカの
              非フォロワーには表示しない (API 側でもゲート済みの二重ガード)。 */}
          {user?.id && !user.blockedByThem && canViewPosts && (activities[user.id] || []).length > 0 && (
            <div className="mt-1 space-y-0.5">
              {activities[user.id].map((a, i) => (
                <div key={i} className="text-sm" title={activityText(a)}>{activityText(a)}</div>
              ))}
            </div>
          )}
          {user.isBlocked && <div className="text-xs text-red-400 mt-1">このユーザーをブロック中です</div>}
          {user.blockedByThem && <div className="text-xs text-red-400 mt-1">このユーザーからブロックされています</div>}
          {user.isPrivate && !canViewPosts && (
            <div className="mt-2 text-sm text-muted inline-flex items-center gap-2 bg-tertiary/50 rounded-xl px-3 py-2">
              <Lock size={14} /> {isFollowRequested ? "フォロー申請中です。承認されると投稿を閲覧できます。" : "このアカウントは鍵アカウントです。フォローすると投稿を閲覧できます。"}
            </div>
          )}
          {/* 2026-11-26 日次 Team C #4: ブロックされた相手には bio・SNS・
              場所・誕生日を表示しない (API 側でも null 化済みの二重ガード)。 */}
          {!user.blockedByThem && (
            <>
              {user.bio && <div className="mt-2"><MentionText content={user.bio} /></div>}
              <ProfileSocialLinks xHandle={user.xHandle} instagramHandle={user.instagramHandle} />
              {(user.location || user.website || user.birthday) && (
                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted">
                  {user.location && <span className="inline-flex items-center gap-1"><MapPin size={14} /> {user.location}</span>}
                  {user.website && safeHref(user.website) && (
                    <a href={safeHref(user.website) as string} {...SAFE_LINK_ATTRS} className="inline-flex items-center gap-1 accent hover:underline">
                      <Link2 size={14} /> {user.website.replace(/^https?:\/\//, "")}
                    </a>
                  )}
                  {/* 2026-12-10 日次 #19: 誕生日は UTC で表示する。API は UTC 午前0時の
                      ISO 文字列を返すため、ローカル時刻（getMonth/getDate）では
                      UTC マイナス圏で前日になった。同じページに他の誕生日表示はない。 */}
                  {user.birthday && <span className="inline-flex items-center gap-1"><Cake size={14} /> 誕生日: {new Date(user.birthday).getUTCMonth() + 1}月{new Date(user.birthday).getUTCDate()}日</span>}
                </div>
              )}
            </>
          )}
          <div className="mt-1 flex items-center gap-1 text-sm text-muted"><CalendarDays size={14} /> {new Date(user.createdAt).getFullYear()}年{new Date(user.createdAt).getMonth() + 1}月から利用しています</div>
          {/* 2026-11-27 Team A: Xは bio〜メタ〜フォロー数まで各約12px間隔。
              従来 mt-4 (16px) → mt-3 (12px)、間隔は gap-4 (16px) → gap-5 (20px)。 */}
          <div className="profile-stats flex gap-5 mt-3 text-sm flex-wrap">
            {followListDisabled ? (
              <>
                <span className="opacity-50 cursor-not-allowed" title="フォロー一覧を見ることができません"><strong>{user._count.following}</strong> <span className="text-muted">フォロー中</span></span>
                <span className="opacity-50 cursor-not-allowed" title="フォロー一覧を見ることができません"><strong>{user._count.followers}</strong> <span className="text-muted">フォロワー</span></span>
              </>
            ) : (
              <>
                <Link href={`/profile/${user.username}/following`} className="hover:underline"><strong>{user._count.following}</strong> <span className="text-muted">フォロー中</span></Link>
                <Link href={`/profile/${user.username}/followers`} className="hover:underline"><strong>{user._count.followers}</strong> <span className="text-muted">フォロワー</span></Link>
              </>
            )}
            <span><strong>{user._count.posts}</strong> <span className="text-muted">投稿</span></span>
          </div>
          {/* サイトの工夫 2026-11-26 Team A: 連続投稿日数バッジ。
              2026-12-10 日次 #10: サーバー計算の日数（streak API）を優先し、
              API が取れないときだけ取得済み投稿からの計算にフォールバックする。 */}
          {tab === "posts" && (
            <div className="mt-3">
              <StreakBadge days={streakData?.days} posts={[...(postsList || []), ...extraPosts]} />
            </div>
          )}
        </div>
      </div>
      {/* P2-3: ハイライトは誰のプロフィールでも表示する (中身は閲覧者の可視性で
          フィルタ済み)。リスト管理は自分のプロフィールだけに出す。 */}
      <HighlightsSection user={user} isMe={isMe} />
      {/* 2026-12-12 日次 #12: 自分は管理付きの ListsSection、他人は
          公開リストのみの PublicListsSection。他人欄はプロフィールの
          投稿可視性 (canViewPosts: 鍵アカ非フォロワー・ブロックされた
          閲覧者は false) と同じゲートで出す。 */}
      {isMe ? <ListsSection /> : canViewPosts && <PublicListsSection username={user.username} />}
      </div>
      <div className="profile-maincol">
      {/* 2026-11-27 Team A: タブまでの間隔を mt-5 (20px) → mt-3 (12px) に詰めた。
          タブの下線は従来の全幅 border-b-2 ではなく、ホームの TabBtn と同じ
          X式の中央ピル (h-[3px] w-16 accent-bg) にした。アクティブは太字。
          sticky は globals.css の .profile-tabs (top: 0) が効くため、上の
          sticky ヘッダー (53px) と重ならないよう !top-[53px] で下にずらした。 */}
      <div className="profile-tabs border-t border-app mt-3 !top-[53px]">
        <div className="flex border-b border-app">
          <button onClick={() => switchTab("posts")} aria-pressed={tab === "posts"}
            className={`relative flex-1 py-3 text-[15px] transition-colors press-scale hover:bg-secondary/50 ${tab === "posts" ? "font-bold text-primary" : "font-medium text-muted hover:text-primary"}`}>
            投稿
            {tab === "posts" && <span className="absolute bottom-0 left-1/2 h-[3px] w-16 -translate-x-1/2 rounded-full accent-bg animate-scale-in" />}
          </button>
          <button onClick={() => switchTab("replies")} aria-pressed={tab === "replies"}
            className={`relative flex-1 py-3 text-[15px] transition-colors press-scale hover:bg-secondary/50 ${tab === "replies" ? "font-bold text-primary" : "font-medium text-muted hover:text-primary"}`}>
            返信
            {tab === "replies" && <span className="absolute bottom-0 left-1/2 h-[3px] w-16 -translate-x-1/2 rounded-full accent-bg animate-scale-in" />}
          </button>
          <button onClick={() => switchTab("likes")} aria-pressed={tab === "likes"}
            className={`relative flex-1 py-3 text-[15px] transition-colors press-scale hover:bg-secondary/50 ${tab === "likes" ? "font-bold text-primary" : "font-medium text-muted hover:text-primary"}`}>
            いいね
            {tab === "likes" && <span className="absolute bottom-0 left-1/2 h-[3px] w-16 -translate-x-1/2 rounded-full accent-bg animate-scale-in" />}
          </button>
          <button onClick={() => switchTab("media")} aria-pressed={tab === "media"}
            className={`relative flex-1 py-3 text-[15px] transition-colors press-scale hover:bg-secondary/50 ${tab === "media" ? "font-bold text-primary" : "font-medium text-muted hover:text-primary"}`}>
            メディア
            {tab === "media" && <span className="absolute bottom-0 left-1/2 h-[3px] w-16 -translate-x-1/2 rounded-full accent-bg animate-scale-in" />}
          </button>
        </div>
      </div>
      {/* 2026-11-27 プロフィール密度第2弾: タブバーだけを sticky にするため
          .profile-tabs はボタン行で閉じ、投稿一覧は外の .profile-posts に出す。
          (従来は一覧全体が .profile-tabs 内で、sticky が実質働かなかった) */}
      <div className="profile-posts">
        {!canViewPosts || user.isBlocked || user.isMuted ? (
          user.blockedByThem ? (
            <EmptyState
              art="🚫"
              title="このユーザーからブロックされています"
              sub="ブロックされているため、このアカウントの投稿を表示できません。"
            />
          ) : user.isBlocked ? (
            // 2026-12-12 連続スイープ 2341 #24: 自分がブロック／ミュート
            // した相手は投稿 API が空を返すため、従来は「まだ投稿が
            // ありません」と誤表示された。理由を明示する。
            <EmptyState
              art="🚫"
              title="このユーザーをブロック中です"
              sub="ブロック中はこのアカウントの投稿を表示しません。上のメニューから解除できます。"
            />
          ) : user.isMuted ? (
            <EmptyState
              art="🔇"
              title="このユーザーをミュート中です"
              sub="ミュート中はこのアカウントの投稿を表示しません。上のメニューから解除できます。"
            />
          ) : (
            <EmptyState
              art="🔒"
              title="このアカウントの投稿は非公開です"
              sub="フォローが承認されると、ここに投稿が並びます。"
            />
          )
        ) : tab === "media" ? (
          <div key="media" className="animate-fade-in p-1.5">
            {!mediaPosts && !mediaError && (
              <>
                {/* サイトの工夫 2026-11-26 Team A（再開）: メディア読み込み中にも日替わりの一言を出す。 */}
                <p className="text-center text-sm text-muted animate-fade-in pt-2">{pickLoadingQuip()}</p>
                <div className="p-4 grid grid-cols-3 gap-1.5">
                  {[0, 1, 2, 3, 4, 5].map((i) => (
                    <div key={i} className="aspect-square rounded-lg skeleton" />
                  ))}
                </div>
              </>
            )}
            {mediaError && (
              <div className="p-8 text-center text-muted">
                {(mediaError as any)?.message || "メディアの読み込みに失敗しました"}<button className="underline ml-2" onClick={() => mutateMedia()}>再読み込み</button>
              </div>
            )}
            {!mediaError && mediaPosts !== undefined && mediaItems.length === 0 && extraMedia.length === 0 && !(hasMoreMedia && mediaCursor) && (
              <EmptyState
                art="🖼️"
                title="画像付きの投稿がまだありません"
                sub="写真やイラスト付きの投稿をすると、ここにギャラリーができます。"
              />
            )}
            {/* 2026-11-23 1141 #18: 取得したメディアが全件外部ホスト弾きで
                グリッドが無言の空白になるとき、表示できるものが無いと出す。 */}
            {!mediaError && mediaItems.length > 0 && visibleMedia.every((p: any) => {
              const src = p.images?.[0] || p.imageUrl;
              // #30: センシティブ非表示設定で全件隠れる場合も空表示にする。
              const hiddenSensitive = !!p.isSensitive && !isMe && p.authorId !== meId && sensitiveVisibility === "hide";
              return hiddenSensitive || !src || !isAllowedPostImageUrl(src);
            }) && (
              <div className="p-8 text-center text-muted">表示できるメディアがありません</div>
            )}
            {mediaItems.length > 0 && (
              <div className="grid grid-cols-3 gap-1.5">
                {visibleMedia.map((p: any) => {
                  const src = p.images?.[0] || p.imageUrl;
                  // C1 (2026-11-19): 修正前に保存された外部ホストの画像・動画は表示しない
                  // (生 URL を <img>/<video> に入れると閲覧者の IP・UA が漏れる)。
                  if (!src || !isAllowedPostImageUrl(src)) return null;
                  // 2026-11-25 0341 #4: 拡張子だけの動画判定だと #voice の .webm
                  // (ボイスメッセージ) が「動画」タイルになる。getAttachmentKind
                  // で #voice を音声として扱い、音声タイルにする。
                  // #30: PostCard と同じ判定（自分の投稿は除外）。
                  const isSensitiveTile = !!p.isSensitive && !isMe && p.authorId !== meId;
                  if (isSensitiveTile && sensitiveVisibility === "hide") return null;
                  const sensitiveBlurred = isSensitiveTile && sensitiveVisibility === "blur";
                  const kind = getAttachmentKind(src);
                  const isVideo = kind === "video";
                  const isAudio = kind === "audio";
                  // 2026-11-28 0341 #20: 動画タイルに再生時間バッジを出す
                  // (タイムラインの TimelineVideo と同じ attachmentMeta.durationSec)。
                  const videoDurationLabel = isVideo
                    ? formatDuration(findAttachmentMeta(p.attachmentMeta, src)?.durationSec)
                    : null;
                  return (
                    <Link key={p.id} href={`/post/${p.id}`} aria-label={isVideo ? "動画の投稿を開く" : isAudio ? "音声の投稿を開く" : "画像の投稿を開く"} className="relative aspect-square rounded-lg overflow-hidden bg-tertiary/30 block group">
                      {isVideo ? (
                        <video src={src} preload={sensitiveBlurred ? "none" : "metadata"} className={`w-full h-full object-cover ${sensitiveBlurred ? "blur-xl scale-110" : ""}`} />
                      ) : isAudio ? (
                        <span className="w-full h-full flex flex-col items-center justify-center gap-1 text-muted">
                          <Mic size={22} />
                          <span className="text-[10px]">音声</span>
                        </span>
                      ) : (
                        <img src={optimizedImageUrl(src, 600)} loading="lazy" className={`w-full h-full object-cover transition-transform ${sensitiveBlurred ? "blur-xl scale-110" : "group-hover:scale-[1.03]"}`} alt="" />
                      )}
                      {sensitiveBlurred && (
                        <span className="absolute inset-0 flex items-center justify-center text-white text-[11px] font-bold bg-black/30">センシティブな内容</span>
                      )}
                      {isVideo && (
                        <span className="absolute bottom-1.5 right-1.5 bg-black/70 text-white text-[10px] px-1.5 py-0.5 rounded tabular-nums">{videoDurationLabel ?? "動画"}</span>
                      )}
                      {isAudio && (
                        <span className="absolute bottom-1.5 right-1.5 bg-black/70 text-white text-[10px] px-1.5 py-0.5 rounded">音声</span>
                      )}
                    </Link>
                  );
                })}
              </div>
            )}
            {/* #8: 表示0件でもサーバーカーソルがあれば続きを辿れる。 */}
            {hasMoreMedia && (mediaItems.length > 0 || extraMedia.length > 0 || !!mediaCursor) && (
              <button onClick={loadMoreMedia} disabled={loadingMore} className="w-full py-3 text-sm text-muted hover:text-primary disabled:opacity-50">
                {loadingMore ? "読み込み中…" : mediaItems.length === 0 && extraMedia.length === 0 ? "続きを読み込む" : "もっと見る"}
              </button>
            )}
          </div>
        ) : (
          <div key={tab} className="animate-fade-in">
            {!posts && !postsError && (
              <div className="p-4 space-y-3">
                {/* サイトの工夫 2026-11-26 Team A: 読み込み中に日替わりの一言を出す。 */}
                <p className="text-center text-sm text-muted animate-fade-in">{pickLoadingQuip()}</p>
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
            {postsError && (
              <div className="p-8 text-center text-muted">
                {(postsError as any)?.message || "投稿の読み込みに失敗しました"}<button className="underline ml-2" onClick={() => mutatePosts()}>再読み込み</button>
              </div>
            )}
            {tab === "posts" && pinnedError && pinnedIds.length > 0 && !pinnedPosts?.length && (
              <div className="p-4 text-center text-sm text-muted border-b border-app">
                {(pinnedError as any)?.message || "ピン留め投稿の読み込みに失敗しました"}
                <button className="underline ml-2" onClick={() => mutatePinned()}>再読み込み</button>
              </div>
            )}
            {tab === "posts" && pinnedPosts?.length > 0 && (
              <div className="border-b border-app">
                {pinnedPosts.map((p: any, i: number) => (
                  <PostCard
                    key={`pin-${p.id}`}
                    post={p}
                    onDelete={() => { mutatePosts(); mutatePinned(); }}
                    index={i}
                    pinned
                    compact
                    onTogglePin={isMe ? () => togglePin(p.id) : undefined}
                    pinDisabled={pinLoading}
                  />
                ))}
              </div>
            )}
            {!postsError && posts !== undefined && postsList?.length === 0 && extraPosts.length === 0 && !(hasMorePosts && postsCursor) && !(tab === "posts" && (pinnedError || (pinnedPosts?.length ?? 0) > 0)) && (
              <EmptyState
                art={tab === "likes" ? "💔" : tab === "replies" ? "💬" : "🌱"}
                title={tab === "likes" ? "まだいいねした投稿がありません" : tab === "replies" ? "まだ返信がありません" : "まだ投稿がありません"}
                sub={tab === "likes" ? "気に入った投稿にハートを付けると、ここにコレクションができます。" : tab === "replies" ? "誰かの投稿に返信すると、ここに会話が並びます。" : "最初の投稿は、なにを書いても大歓迎。ここから始まります。"}
              />
            )}
            {visiblePosts
              // #7: ピン取得が成功したときだけ本体から除外する。失敗時は
              // 本体に残し、投稿がどこにも出ない状態を防ぐ。
              .filter((p: any) => tab !== "posts" || pinnedPosts === undefined || !pinnedIds.includes(p.id))
              .map((p: any, i: number) => (
                <PostCard
                  key={p.repostId ? `rp-${p.repostId}` : p.id}
                  post={p}
                  onDelete={() => mutatePosts()}
                  index={i}
                  compact
                  onTogglePin={isMe && tab === "posts" ? () => togglePin(p.id) : undefined}
                  pinDisabled={pinLoading}
                  // 2026-12-08 1141 #4: 「いいね」タブでいいねを外したら行を外す
                  // (ブックマークタブの onBookmarkChange と同型。他タブでは渡さない)。
                  onLikeChange={tab === "likes" ? (next, target) => {
                    if (!next) {
                      setExtraPosts((prev) => prev.filter((x: any) => x.id !== target.id));
                      mutatePosts((current: any) => {
                        if (Array.isArray(current)) return current.filter((x: any) => x.id !== target.id);
                        if (current && Array.isArray(current.posts)) return { ...current, posts: current.posts.filter((x: any) => x.id !== target.id) };
                        return current;
                      }, false);
                    }
                  } : undefined}
                />
              ))}
            {postsList && showMorePosts && (
              <button onClick={loadMorePosts} disabled={loadingMore} className="w-full py-3 text-sm text-muted hover:text-primary border-t border-app disabled:opacity-50">
                {loadingMore ? "読み込み中…" : visiblePosts.length === 0 ? "続きを読み込む" : "もっと見る"}
              </button>
            )}
          </div>
        )}
      </div>
      </div>
      </div>
    </div>
  );
}
