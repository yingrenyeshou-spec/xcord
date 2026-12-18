"use client";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { MessageCircle, Repeat2, Heart, Trash2, Check, Pin, Share2, Quote, Megaphone, Lock, MoreHorizontal, Bookmark, Star, Globe, Users, EyeOff, Image as ImageIcon, Send, Eye, Pencil, VolumeX, Ban, Flag, BarChart3 } from "lucide-react";
import { useSession } from "next-auth/react";
import useSWR, { useSWRConfig } from "swr";
import { formatClockTime, formatCount } from "@/lib/utils";
import LiveTimeAgo from "@/components/LiveTimeAgo";
import dynamic from "next/dynamic";

// 投稿カードの初期表示では使わない操作モーダルを分割する。
// 通報・編集履歴・分析はユーザーが該当操作を開いた時だけチャンクを取得する。
const ReportModal = dynamic(() => import("@/components/ReportModal"), { ssr: false });
const EditHistoryModal = dynamic(() => import("@/components/EditHistoryModal"), { ssr: false });
const PostAnalyticsModal = dynamic(() => import("@/components/PostAnalyticsModal"), { ssr: false });
import { getSocket } from "@/lib/socket";
import MentionText from "./MentionText";
import { toReactionItems, ReactionItem } from "./ReactionBar";
import { useLongPress } from "@/hooks/useLongPress";
import { playUiSound } from "@/lib/uiSounds";
import UserBadge from "./UserBadge";
import MentionInput from "./MentionInput";
import PostImages from "./PostImages";
import ImageUploadButton from "./ImageUploadButton";
import { isAllowedPostImageUrl, optimizedAvatarUrl } from "@/lib/imagekitUrl";
import { type AttachmentMeta } from "@/lib/videoLimits";
import { getAttachmentKind } from "@/lib/attachments";
import CharCountRing from "./CharCountRing";
import VisibilityPicker, { type Visibility } from "./VisibilityPicker";
import PollDisplay from "./PollDisplay";
const SendPostModal = dynamic(() => import("./SendPostModal"), { ssr: false });
import PostAiTools from "./PostAiTools";
import PostTranslation from "./PostTranslation";
import PostEngagementDetails from "./PostEngagementDetails";
import { normalizeHandle } from "@/lib/displayName";
import { forbiddenControlChars } from "@/lib/validation";
import { mentionsUser } from "@/lib/mentions";
import { runChatCommand } from "@/lib/chatCommands";
import { clearClientRequestId, resolveClientRequestId, type ClientRequestIdSlot } from "@/lib/clientRequestId";
import { recordRecentHashtags } from "@/lib/recentHashtags";

const fetcher = (u: string) => fetch(u).then((r) => r.json());

// 2026-11-29 連続スイープ 1941 #2: 制御文字の特定用 (1文字単位の検査)。
// 判定そのものはサーバーと同一の forbiddenControlChars
// (src/lib/validation.ts) で行い、こちらは原因文字を U+XXXX で示すためだけに使う。
const FORBIDDEN_CONTROL_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u0080-\u009F\u202A-\u202E\u2066-\u2069]/u;
const findForbiddenControlChar = (text: string): string | null => {
  for (const ch of text) {
    if (FORBIDDEN_CONTROL_CHAR_RE.test(ch)) {
      return `U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`;
    }
  }
  return null;
};

// 公開範囲バッジの見た目定義
const VISIBILITY_META: Record<string, { label: string; color: string; Icon: any }> = {
  public:    { label: "全体公開",   color: "#3BA55D", Icon: Globe },
  followers: { label: "フォロワーのみ", color: "#5865F2", Icon: Users },
  close:     { label: "親しい友達",   color: "#5865F2", Icon: Star },
  self:      { label: "自分だけ",     color: "#949BA4", Icon: EyeOff },
};

// 2026-12-07 軽量化C班: `post:counts` の購読を全 PostCard で1本の
// ソケットリスナーに集約する。従来は PostCard 1枚ごとに `s.on` して
// いたため、200枚表示で200本のリスナーが立ち、誰かのいいね1件の配信
// で200回ハンドラが走っていた。挙動は同一: postId が一致するカード
// のハンドラだけが呼ばれる (不一致は dispatch 時に弾く)。
type CountsHandler = (payload: any) => void;
const countsHandlers = new Map<string, Set<CountsHandler>>();
function dispatchPostCounts(payload: any) {
  if (!payload || typeof payload.postId !== "string") return;
  const set = countsHandlers.get(payload.postId);
  if (!set || set.size === 0) return;
  set.forEach((fn) => {
    try {
      fn(payload);
    } catch {
      /* 1枚のハンドラ例外で他カードを巻き込まない */
    }
  });
}
let countsListenerAttached = false;
function ensurePostCountsListener() {
  if (countsListenerAttached) return;
  countsListenerAttached = true;
  try {
    getSocket().on("post:counts", dispatchPostCounts);
  } catch {
    countsListenerAttached = false;
  }
}
function subscribePostCounts(postId: string, fn: CountsHandler) {
  let set = countsHandlers.get(postId);
  if (!set) {
    set = new Set();
    countsHandlers.set(postId, set);
  }
  set.add(fn);
  ensurePostCountsListener();
}
function unsubscribePostCounts(postId: string, fn: CountsHandler) {
  const set = countsHandlers.get(postId);
  if (!set) return;
  set.delete(fn);
  if (set.size === 0) countsHandlers.delete(postId);
}

// 2026-12-10 連続スイープ 0341 #4: `poll:updated` の購読も post:counts と
// 同じ流儀で全 PostCard で1本のソケットリスナーに集約する。ペイロードは
// { postId, poll } (poll は shapePoll 形。myVotes はサーバー側で空にしてある)。
type PollUpdatedHandler = (payload: any) => void;
const pollUpdatedHandlers = new Map<string, Set<PollUpdatedHandler>>();
function dispatchPollUpdated(payload: any) {
  if (!payload || typeof payload.postId !== "string") return;
  const set = pollUpdatedHandlers.get(payload.postId);
  if (!set || set.size === 0) return;
  set.forEach((fn) => {
    try {
      fn(payload);
    } catch {
      /* 1枚のハンドラ例外で他カードを巻き込まない */
    }
  });
}
let pollUpdatedListenerAttached = false;
function ensurePollUpdatedListener() {
  if (pollUpdatedListenerAttached) return;
  pollUpdatedListenerAttached = true;
  try {
    getSocket().on("poll:updated", dispatchPollUpdated);
  } catch {
    pollUpdatedListenerAttached = false;
  }
}
function subscribePollUpdated(postId: string, fn: PollUpdatedHandler) {
  let set = pollUpdatedHandlers.get(postId);
  if (!set) {
    set = new Set();
    pollUpdatedHandlers.set(postId, set);
  }
  set.add(fn);
  ensurePollUpdatedListener();
}
function unsubscribePollUpdated(postId: string, fn: PollUpdatedHandler) {
  const set = pollUpdatedHandlers.get(postId);
  if (!set) return;
  set.delete(fn);
  if (set.size === 0) pollUpdatedHandlers.delete(postId);
}

// 2026-12-16 連続スイープ 0341 #16: windowing で画面外に出たカードは
// アンマウントされ、編集・引用の下書きとセンシティブ表示解除が消えていた。
// カード内stateをモジュール側に退避し、再マウント時に復元する
// (windowing範囲を広げる方式は描画枚数が増えて重くなるため採らない)。
// 30分で失効させ、古い下書きが後日突然開かないようにする。
type CardDraft = {
  at: number;
  editing: boolean;
  editContent: string;
  editImages: string[];
  editMeta: AttachmentMeta[];
  editVisibility: string;
  editReplyPolicy: string;
  editIsSensitive: boolean;
  quoteOpen: boolean;
  quoteText: string;
  quoteVisibility: Visibility;
  quoteImages: string[];
  quoteMeta: AttachmentMeta[];
  sensitiveRevealed: boolean;
  quoteSensitiveRevealed: boolean;
};
const cardDrafts = new Map<string, CardDraft>();
function readCardDraft(postId: string): CardDraft | null {
  const d = cardDrafts.get(postId);
  if (!d) return null;
  if (Date.now() - d.at > 30 * 60_000) {
    cardDrafts.delete(postId);
    return null;
  }
  return d;
}

function PostCard({
  post,
  onDelete,
  linkToThread = true,
  index = 0,
  pinned = false,
  onTogglePin,
  pinDisabled = false,
  size = "default",
  // P2-1: おすすめフィードの「興味なし」。渡された場合だけ、他人の投稿の
  // 「…」メニューに「この投稿に興味なし」「このユーザーをおすすめに表示しない」
  // を出す (自分の投稿には出さない)。一覧側は API 呼び出し後に表示から外す。
  onNotInterested,
  // 11:41 #13: ブックマークの付け外しを親へ通知する (任意)。
  // ブックマークページでは解除時に一覧から外すために使う。
  onBookmarkChange,
  // 2026-12-08 1141 #4: いいねの付け外しを親へ通知する (任意)。
  // プロフィールの「いいね」タブでは解除時に一覧から外すために使う。
  onLikeChange,
  // 2026-12-12 連続スイープ 1941 #1: windowing で画面外に出たカードは
  // アンマウントされ、再マウント時に親の古い post で初期化されて
  // いいね/ブックマーク/投票/リポストが巻き戻っていた。操作成功時に
  // 親へ通知し、親の posts 該当行を更新してもらう (任意コールバック)。
  onReactionChange,
  onRepostChange,
  onPollChange,
  // 2026-11-27 プロフィール密度 Team B: プロフィール専用のコンパクト表示。
  // true のときだけ上下パディングとアクション行の余白を詰める。既定 false
  // では従来の見た目と完全同一 (他ページへの影響ゼロ)。呼び出し側の配線
  // (profile page.tsx からの compact 渡し) は Team A の範囲。
  compact = false,
  // 2026-11-23 0341 #10: 引用リポストの作成を親へ通知する (任意)。
  // ホームでは prependPost に渡し、引用直後にタイムラインへ出す。
  onPosted,
}: {
  post: any;
  onDelete?: () => void;
  linkToThread?: boolean;
  index?: number;
  pinned?: boolean;
  onTogglePin?: () => void;
  pinDisabled?: boolean;
  /** "large" = 投稿詳細で開いている本人のツイートを大きく見やすく表示する */
  size?: "default" | "large";
  onNotInterested?: (kind: "post" | "author", post: any) => void;
  onBookmarkChange?: (bookmarked: boolean, post: any) => void;
  onLikeChange?: (liked: boolean, post: any) => void;
  onReactionChange?: (emoji: string, reacted: boolean, post: any) => void;
  onRepostChange?: (reposted: boolean, post: any) => void;
  onPollChange?: (poll: any, post: any) => void;
  /** プロフィール専用のコンパクト表示 (既定 false = 従来どおり)。true のときだけ上下パディング等を詰める。 */
  compact?: boolean;
  onPosted?: (post: any) => void;
}) {
  const { data: session } = useSession();
  const router = useRouter();
  // 0341 #16: 初回マウント時のみ退避下書きを読む (post.id 変化時は
  // 下の effect がリセットする)。
  const [initialCardDraft] = useState<CardDraft | null>(() => readCardDraft(post.id));
  const meId = session?.user?.id;

  const [reposted, setReposted] = useState<boolean>(!!post.reposted);
  const [rpCount, setRpCount] = useState<number>(post._count?.reposts || 0);
  // 2026-12-08 0341 #6: 返信件数も post:counts でライブ更新できるよう state 化する
  // (従来は post._count?.replies を直接読むだけで、限定返信の件数配信を受けられなかった)。
  const [replyCount, setReplyCount] = useState<number>(post._count?.replies || 0);
  // 2026-11-28 0341 #13: 引用件数も post:counts でライブ更新する
  // (従来は post._count?.quotedBy を読むだけで、引用されても件数が変わらなかった)。
  const [quoteCount, setQuoteCount] = useState<number>(post._count?.quotedBy ?? 0);
  // 2026-12-10 連続スイープ 0341 #4: 投票合計のライブ更新用。PollDisplay は
  // PostCard から poll を prop で受けるため、ここで state 化して
  // poll:updated をマージすれば PollDisplay が再描画される。
  // 引用枠の投票 (post.quotePost.poll) は別ポストの投票のため対象外。
  const [livePoll, setLivePoll] = useState<any>(post.poll ?? null);
  // 2026-12-10 連続スイープ 1941 #10: 引用枠の投票合計のライブ更新用。
  // 引用先への投票は引用先の postId で配信されるため、主投稿の livePoll とは
  // 別 state で持つ (引用枠は readOnly のため投票はできない)。
  const [liveQuotePoll, setLiveQuotePoll] = useState<any>(post.quotePost?.poll ?? null);
  const [bookmarked, setBookmarked] = useState<boolean>(!!post.bookmarked);
  const [justBookmarked, setJustBookmarked] = useState(false);
  const [reactions, setReactions] = useState<ReactionItem[]>(() => toReactionItems(post.reactions, meId));
  const [copied, setCopied] = useState(false);
  const [justLiked, setJustLiked] = useState(false);
  // サイトの工夫 2026-11-26 Team A: リポスト成立の瞬間だけポップさせる。
  const [justReposted, setJustReposted] = useState(false);
  // 19:41 #3: いいねの連打で並行 POST が P2002 → 500 になるのを防ぐ送信中ガード。
  const likeBusyRef = useRef(false);
  // 2026-11-23 1141 #14: リポスト／ブックマークにも同じ ref ロックを付ける
  // (従来は無く、高速ダブルクリックで並行 POST が 2 本飛んでいた)。
  const repostBusyRef = useRef(false);
  const bookmarkBusyRef = useRef(false);
  // 2026-11-23 19:41 #11: 「…」メニューのミュート／ブロックにも同じ
  // ref ロックを付ける (従来は無く、往復時間内のダブルクリックでトグル
  // POST が 2 本飛び、ミュート→解除と反転して終わっていた)。
  const menuBusyRef = useRef(false);
  // 2026-12-16 連続スイープ 0341 #14: menuBusy を state 化し、送信中は
  // ミュート／ブロック両ボタンを無効化する (従来は確認ダイアログの後に
  // 無言returnして何も起きなかった)。
  const [menuBusy, setMenuBusy] = useState(false);
  const setMenuBusyBoth = (v: boolean) => { menuBusyRef.current = v; setMenuBusy(v); };
  // 2026-12-16 連続スイープ 0341 #12: 削除の再入ロック (二重削除で
  // 404アラート・削除中の編集開始を防ぐ)。
  const deleteBusyRef = useRef(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [showRepostMenu, setShowRepostMenu] = useState(false);
  const [showShareMenu, setShowShareMenu] = useState(false);
  const [showSendModal, setShowSendModal] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showReport, setShowReport] = useState(false);
  const [showEditHistory, setShowEditHistory] = useState(false);
  const [showAnalytics, setShowAnalytics] = useState(false);
  const [repostMenuPlacement, setRepostMenuPlacement] = useState<{ vertical: "down" | "up"; horizontal: "left" | "right" }>({ vertical: "down", horizontal: "left" });
  const [shareMenuPlacement, setShareMenuPlacement] = useState<{ vertical: "down" | "up"; horizontal: "left" | "right" }>({ vertical: "down", horizontal: "right" });
  const [moreMenuPlacement, setMoreMenuPlacement] = useState<{ vertical: "down" | "up"; horizontal: "left" | "right" }>({ vertical: "down", horizontal: "right" });
  // 2026-12-13 連続スイープ 0341 #23: メニューの外側クリック判定用 ref
  // (「…」は自分用・他人用で同じ ref を共有し、どちらか一方だけ描画される)。
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const repostMenuRef = useRef<HTMLDivElement>(null);
  const shareMenuRef = useRef<HTMLDivElement>(null);
  const [quoteOpen, setQuoteOpen] = useState(!!initialCardDraft?.quoteOpen);
  const [quoteText, setQuoteText] = useState(initialCardDraft?.quoteText ?? "");
  // 2026-12-15 連続スイープ 0341 #16: 文字数判定をメインコンポーザーと
  // 同じ「展開後トリム長」に統一する (従来は引用・編集だけ生長さで、
  // 末尾改行が多いと理由なく無効／展開後500字超でも有効だった)。
  // ランダム系コマンドが描画ごとに変わらないよう useMemo で固定する。
  const expandedQuoteLength = useMemo(
    () => (runChatCommand(quoteText) ?? quoteText).trim().length,
    [quoteText]
  );
  const [quoteLoading, setQuoteLoading] = useState(false);
  // 2026-11-20 19:41 #8: submitQuote の二重送信ガード用 ref ロック (saveEdit と同じ方式)。
  const quoteLoadingRef = useRef(false);
  // 2026-12-15 連続スイープ 0341 #4: 引用作成の冪等キー保持。
  const quoteRequestIdRef = useRef<ClientRequestIdSlot>(null);
  // 2026-11-17 11:41 #3: 引用の公開範囲。無指定だと全体公開になるため
  // モーダルで選べるようにする (ホームのコンポーザーと同じ)。
  const [quoteVisibility, setQuoteVisibility] = useState<Visibility>(initialCardDraft?.quoteVisibility ?? "public");
  // 2026-12-07 日次 #4: 引用にも画像を付けられるようにする (通常投稿と同じ
  // ImageUploadButton。4枚上限はボタンの既定 max=4。引用に投票は無いため
  // 投票との相互排他は該当なし)。
  const [quoteImages, setQuoteImages] = useState<string[]>(initialCardDraft?.quoteImages ?? []);
  const [quoteMeta, setQuoteMeta] = useState<AttachmentMeta[]>(initialCardDraft?.quoteMeta ?? []);
  // 2026-12-13 連続スイープ 0341 #3: 引用の画像アップロード進行中フラグ
  // (コンポーザーの uploadingCount と同じ流儀。state はボタン無効化用、
  // ref は Enter 送信など再描画前の経路のガード用)。
  const [quoteUploading, setQuoteUploading] = useState(false);
  const quoteUploadingRef = useRef(false);
  // 2026-12-14 連続スイープ 1941 #9: 送信完了時に「送信中に変わった入力」
  // を消さないよう、最新の引用入力を ref でも持つ (async クロージャの
  // state は送信開始時点のままのため)。
  const quoteStateRef = useRef({ text: "", visibility: "public" as Visibility, images: [] as string[], meta: [] as AttachmentMeta[] });
  quoteStateRef.current = { text: quoteText, visibility: quoteVisibility, images: quoteImages, meta: quoteMeta };
  const handleQuoteUploadingChange = (uploading: boolean) => {
    quoteUploadingRef.current = uploading;
    setQuoteUploading(uploading);
  };
  // 「…」メニュー用のミュート/ブロック状態。投稿には含まれていないため、
  // メニューを開いたときにだけ /api/users/[username] から取得する。
  const [menuRelation, setMenuRelation] = useState<{ isMuted: boolean; isBlocked: boolean } | null>(null);
  // 2026-12-07 日次 #13: 取得中はミュート／ブロック項目を無効化し
  // 「読み込み中…」と出す。未取得のまま「ミュート」と出て、押すと
  // 逆に解除になるのを防ぐ (ref は二重取得ガード用)。
  const [menuRelationLoading, setMenuRelationLoading] = useState(false);
  const menuRelationLoadingRef = useRef(false);
  // 2026-11-26 1141 #5: ミュート／ブロック成功時に /api/me/blocks を
  // 再検証する (ホームと SWR キーを共有しているため取得は増えない)。
  const { mutate } = useSWRConfig();

  // 画面の端(下半分/右半分など)でドロップダウンが画面外にはみ出さないよう、
  // ボタンの画面上の位置から開く方向(上下/左右)を判定する
  const computeMenuPlacement = (el: HTMLElement): { vertical: "down" | "up"; horizontal: "left" | "right" } => {
    if (typeof window === "undefined") return { vertical: "down", horizontal: "left" };
    const rect = el.getBoundingClientRect();
    return {
      vertical: rect.top > window.innerHeight / 2 ? "up" : "down",
      horizontal: rect.left > window.innerWidth / 2 ? "right" : "left",
    };
  };

  // 2026-12-13 連続スイープ 0341 #23: メニューは外側クリック / Esc で
  // 閉じる (AccountSwitcher 等の既存メニューと同じ document 購読方式)。
  // 従来は閉じる手段が無く、複数カードのメニューが同時表示できた。
  // 他カードのボタン押下も外側クリックとして先に閉じるため同時表示にならない。
  useEffect(() => {
    if (!showMoreMenu && !showRepostMenu && !showShareMenu) return;
    const onClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (moreMenuRef.current?.contains(target)) return;
      if (repostMenuRef.current?.contains(target)) return;
      if (shareMenuRef.current?.contains(target)) return;
      setShowMoreMenu(false);
      setShowRepostMenu(false);
      setShowShareMenu(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setShowMoreMenu(false);
        setShowRepostMenu(false);
        setShowShareMenu(false);
      }
    };
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [showMoreMenu, showRepostMenu, showShareMenu]);

  const isMine = meId === post.author.id;
  // センシティブ表示設定（閲覧者側）。センシティブな投稿・引用のときだけ /api/me を読む。
  // SWR はキーで共有されるため一覧で何度呼ばれても取得は1回だけ。未取得時は既定の blur。
  const { data: meData } = useSWR((post as any)?.isSensitive || (post as any)?.quotePost?.isSensitive ? "/api/me" : null, fetcher);
  const sensitiveVisibility = ["show", "blur", "hide"].includes(meData?.sensitiveVisibility) ? meData.sensitiveVisibility : "blur";
  // 自分の投稿は常にそのまま表示する。
  const isSensitivePost = !!(post as any)?.isSensitive && !isMine;
  const [sensitiveRevealed, setSensitiveRevealed] = useState(!!initialCardDraft?.sensitiveRevealed);
  const sensitiveBlurred = isSensitivePost && sensitiveVisibility === "blur" && !sensitiveRevealed;
  const hideSensitivePost = isSensitivePost && sensitiveVisibility === "hide";
  // 2026-11-19 03:41 連続スイープ D3: 引用先のセンシティブも主投稿と同じ扱いにする。
  // 引用元が自分の投稿の場合は常にそのまま表示する。
  const isQuoteSensitive = !!(post as any)?.quotePost?.isSensitive && post.quotePost.authorId !== meId;
  const [quoteSensitiveRevealed, setQuoteSensitiveRevealed] = useState(!!initialCardDraft?.quoteSensitiveRevealed);
  const quoteSensitiveBlurred = isQuoteSensitive && sensitiveVisibility === "blur" && !quoteSensitiveRevealed;
  const hideQuoteSensitive = isQuoteSensitive && sensitiveVisibility === "hide";
  // 返信制限：メンション限定で自分がメンションされていない場合は返信ボタンを出さない。
  // 2026-12-13 日次 #10: 「フォロー中のアカウントのみ」はフィードの
  // post だけでは判定できないが、詳細 GET が返す canReply がある場合は
  // それを正としてボタンを無効化する (無い場合は詳細ページで理由表示)。
  const myUsername = (session?.user as any)?.username || "";
  const replyBlocked =
    !isMine &&
    ((post as any).canReply === false ||
      (post.replyPolicy === "mentioned" && myUsername !== "" && !mentionsUser(post.content || "", myUsername)));
  const replyBlockedTitle =
    post.replyPolicy === "following"
      ? "投稿者がフォローしているアカウントのみ返信できます"
      : "メンションされたアカウントのみ返信できます";
  const images: string[] = post.images?.length ? post.images : (post.imageUrl ? [post.imageUrl] : []);
  // P1-9: 編集後の表示はローカルで上書きする (一覧の SWR 再取得を待たずに反映する。
  // 投稿が変わったら上書きを捨てる)。
  const [editOverride, setEditOverride] = useState<null | { content: string; images: string[]; visibility: string; replyPolicy: string; isSensitive: boolean; editedAt: string | null; version?: number; attachmentMeta: AttachmentMeta[] | null }>(null);
  // 2026-11-23 0341 #1: post.id 変化時は編集 state も全て消す。従来は
  // editOverride 等だけを消し、editing/editContent/editImages 等が残ったまま
  // 別投稿へ遷移し、保存すると新投稿が旧内容で上書きされかねなかった。
  const prevCardPostIdRef = useRef(post.id);
  useEffect(() => {
    // 0341 #16: 初回マウントでは退避下書きの復元を消さない。
    if (prevCardPostIdRef.current === post.id) return;
    prevCardPostIdRef.current = post.id;
    setEditOverride(null); setMenuRelation(null); setMenuRelationLoading(false); menuRelationLoadingRef.current = false; setSensitiveRevealed(false); setQuoteSensitiveRevealed(false);
    setMenuBusyBoth(false); deleteBusyRef.current = false; setDeleteBusy(false);
    setEditing(false); setEditContent(""); setEditImages([]); setEditMeta([]);
    setEditVisibility("public"); setEditReplyPolicy("everyone"); setEditIsSensitive(false); setEditError(null); setEditConflict(false);
    setQuoteOpen(false); setQuoteText(""); setQuoteVisibility("public"); setQuoteImages([]); setQuoteMeta([]);
    setQuoteUploading(false); quoteUploadingRef.current = false; setEditUploading(false); editUploadingRef.current = false;
    setShowMoreMenu(false); setShowRepostMenu(false); setShowShareMenu(false);
  }, [post.id]);
  // 2026-11-23 0341 #13: 自分の編集のローカル上書き (editOverride) は、
  // サーバー側の editedAt が上書きより新しい＝他端末・他タブで再度編集された
  // ときは捨てる (開きっぱなしの画面で新しい編集が見えない問題)。
  useEffect(() => {
    setEditOverride((prev) => {
      if (!prev) return prev;
      // 2026-12-08 1141 #3: 公開範囲・返信制限・センシティブだけの他タブ編集は
      // editedAt が変わらないため、値の変化でも上書きを捨てる。
      if (post.visibility !== prev.visibility || post.replyPolicy !== prev.replyPolicy || post.isSensitive !== prev.isSensitive) return null;
      // 2026-12-15 連続スイープ 0341 #1: 版が進んでいたら他タブ編集として捨てる。
      if (typeof post.version === "number" && typeof prev.version === "number" && post.version > prev.version) return null;
      if (!post.editedAt || !prev.editedAt) return prev;
      // 2026-12-08 1141 #2: 画像だけの他タブ編集も拾うため、本文の変化は
      // 要求しない (editedAt が新しければ捨てる)。
      if (new Date(post.editedAt).getTime() > new Date(prev.editedAt).getTime()) return null;
      return prev;
    });
  }, [post.editedAt, post.version, post.content, post.visibility, post.replyPolicy, post.isSensitive]);
  const displayContent = editOverride?.content ?? post.content;
  const displayImages = editOverride?.images ?? images;
  const displayVisibility = editOverride?.visibility ?? post.visibility;
  const displayEditedAt = editOverride?.editedAt !== undefined ? editOverride.editedAt : post.editedAt;
  // 2026-12-15 連続スイープ 0341 #1: 編集競合検出用の版。
  const displayVersion = editOverride?.version !== undefined ? editOverride.version : post.version;
  const displayMeta = editOverride?.attachmentMeta ?? post.attachmentMeta;
  // 11:41 #4: 返信制限・センシティブも編集後にローカル表示へ反映する。
  const displayReplyPolicy = editOverride?.replyPolicy ?? post.replyPolicy;
  const displayIsSensitive = editOverride?.isSensitive !== undefined ? editOverride.isSensitive : (post as any)?.isSensitive;
  // P1-9: 編集モードの作業用 state
  const [editing, setEditing] = useState(!!initialCardDraft?.editing);
  const [editContent, setEditContent] = useState(initialCardDraft?.editContent ?? "");
  // 2026-12-15 0341 #16: 編集も展開後トリム長で判定する
  // (サーバー PATCH も runChatCommand で展開してから保存する)。
  const expandedEditLength = useMemo(
    () => (runChatCommand(editContent) ?? editContent).trim().length,
    [editContent]
  );
  const [editImages, setEditImages] = useState<string[]>(initialCardDraft?.editImages ?? []);
  const [editMeta, setEditMeta] = useState<AttachmentMeta[]>(initialCardDraft?.editMeta ?? []);
  const [editVisibility, setEditVisibility] = useState(initialCardDraft?.editVisibility ?? "public");
  const [editReplyPolicy, setEditReplyPolicy] = useState(initialCardDraft?.editReplyPolicy ?? "everyone");
  const [editIsSensitive, setEditIsSensitive] = useState(!!initialCardDraft?.editIsSensitive);
  const [editSaving, setEditSaving] = useState(false);
  // 2026-12-13 連続スイープ 0341 #3: 編集の画像アップロード進行中フラグ。
  const [editUploading, setEditUploading] = useState(false);
  const editUploadingRef = useRef(false);
  const handleEditUploadingChange = (uploading: boolean) => {
    editUploadingRef.current = uploading;
    setEditUploading(uploading);
  };
  // 11:41 #17: saveEdit の二重送信ガード用 ref ロック
  // (state だけだと再描画前の連打を防げない。いいねの likeBusyRef と同じ方式)。
  const editSavingRef = useRef(false);
  const [editError, setEditError] = useState<string | null>(null);
  // 2026-11-29 連続スイープ 1941 #18: 他タブ・他端末での同時編集と競合したときに立てる。
  const [editConflict, setEditConflict] = useState(false);
  // 2026-12-14 連続スイープ 1941 #9: 引用と同じく最新の編集入力を ref で
  // 持つ (保存完了時に送信中の変更を閉じて消さないため)。
  const editStateRef = useRef({
    content: "",
    images: [] as string[],
    meta: [] as AttachmentMeta[],
    visibility: "public",
    replyPolicy: "everyone",
    isSensitive: false,
  });
  editStateRef.current = {
    content: editContent,
    images: editImages,
    meta: editMeta,
    visibility: editVisibility,
    replyPolicy: editReplyPolicy,
    isSensitive: editIsSensitive,
  };

  // 0341 #16: 編集・引用・表示解除の状態を退避する。全部閉じたら消す
  // (保存・投稿・キャンセルで閉じた下書きが復活しない)。
  useEffect(() => {
    if (!editing && !quoteOpen && !sensitiveRevealed && !quoteSensitiveRevealed) {
      cardDrafts.delete(post.id);
      return;
    }
    cardDrafts.set(post.id, {
      at: Date.now(),
      editing, editContent, editImages, editMeta, editVisibility, editReplyPolicy, editIsSensitive,
      quoteOpen, quoteText, quoteVisibility, quoteImages, quoteMeta,
      sensitiveRevealed, quoteSensitiveRevealed,
    });
    if (cardDrafts.size > 50) {
      const first = cardDrafts.keys().next().value;
      if (first && first !== post.id) cardDrafts.delete(first);
    }
  }, [post.id, editing, editContent, editImages, editMeta, editVisibility, editReplyPolicy, editIsSensitive, quoteOpen, quoteText, quoteVisibility, quoteImages, quoteMeta, sensitiveRevealed, quoteSensitiveRevealed]);

  const startEdit = () => {
    // 0341 #12: 削除中は編集を始めない (削除完了後の保存が404になる)。
    if (deleteBusyRef.current) return;
    setEditContent(displayContent || "");
    setEditImages([...displayImages]);
    setEditMeta(Array.isArray(displayMeta) ? [...displayMeta] : []);
    setEditVisibility(displayVisibility || "public");
    setEditReplyPolicy(displayReplyPolicy || "everyone");
    setEditIsSensitive(!!displayIsSensitive);
    setEditError(null);
    setEditConflict(false);
    setEditing(true);
    setShowMoreMenu(false);
  };

  const saveEdit = async () => {
    // 11:41 #17: ref ロックで再描画前の連打も防ぐ。
    // 成功・失敗いずれでも finally で解除する。
    if (editSavingRef.current) return;
    // 2026-12-13 連続スイープ 0341 #3: アップロード中に保存すると添付が
    // 落ち、完了後に editImages へ残って次回編集に混ざるため弾く。
    if (editUploadingRef.current) return;
    // 2026-12-15 0341 #16: 送信直前にも展開後トリム長を確認する
    // (ランダム系コマンドは描画時と保存時で展開結果が変わりうる)。
    if (((runChatCommand(editContent) ?? editContent).trim().length) > 500) {
      setEditError("展開後の文字数が500字を超えています。短くしてから保存してください。");
      return;
    }
    editSavingRef.current = true;
    setEditSaving(true);
    setEditError(null);
    // 2026-12-14 連続スイープ 1941 #9: 送信スナップショット。成功時に
    // 入力がこれと違っていたら (送信中の変更) 編集画面を閉じずに残す。
    const sentEdit = {
      content: editContent,
      images: [...editImages],
      meta: editMeta.map((m) => ({ ...m })),
      visibility: editVisibility,
      replyPolicy: editReplyPolicy,
      isSensitive: editIsSensitive,
    };
    try {
      const res = await fetch(`/api/posts/${post.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: editContent,
          images: editImages,
          visibility: editVisibility,
          replyPolicy: editReplyPolicy,
          isSensitive: editIsSensitive,
          attachmentMeta: editMeta.filter((m) => editImages.includes(m.url)),
          // 2026-11-29 連続スイープ 1941 #18: 競合検出用に編集開始時点の
          // editedAt を送る (B班が PATCH 側で不一致時に 409 を返す)。
          expectedEditedAt: displayEditedAt ?? null,
          // 2026-12-15 連続スイープ 0341 #1: 公開範囲だけの他タブ編集も
          // 競合として検出できるよう版も送る (無い投稿データでは未指定)。
          ...(typeof displayVersion === "number" ? { expectedVersion: displayVersion } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 409) {
        // 2026-11-29 連続スイープ 1941 #18: 他タブ・他端末で編集されていた。
        // 編集中の内容は残したまま、再読み込みを促す。
        setEditConflict(true);
        setEditError(data.error || "他の場所で編集されました。編集中の内容をコピーしてから再読み込みしてください。");
        return;
      }
      if (!res.ok) {
        setEditError(data.error || "編集に失敗しました");
        return;
      }
      setEditOverride({
        content: data.content ?? sentEdit.content,
        images: data.images ?? sentEdit.images,
        visibility: data.visibility ?? sentEdit.visibility,
        replyPolicy: data.replyPolicy ?? sentEdit.replyPolicy,
        isSensitive: data.isSensitive !== undefined ? data.isSensitive : sentEdit.isSensitive,
        // 2026-12-13 連続スイープ 1941 #10: 公開範囲だけの編集では
        // サーバーが editedAt を進めず null のまま返す。現在時刻で捏造すると
        // 次回編集の expectedEditedAt が実在しない版を指して常時409になる。
        editedAt: data.editedAt ?? null,
        version: typeof data.version === "number" ? data.version : displayVersion,
        attachmentMeta: data.attachmentMeta ?? sentEdit.meta.filter((m) => sentEdit.images.includes(m.url)),
      });
      // 2026-12-14 連続スイープ 1941 #9: 送信中に入力が変わっていたら
      // その分は未保存なので編集画面を開いたまま残す (従来は無条件に
      // 閉じて送信中の入力が消えた)。変わっていなければ従来通り閉じる。
      const curEdit = editStateRef.current;
      const editChangedDuringSave =
        curEdit.content !== sentEdit.content ||
        curEdit.visibility !== sentEdit.visibility ||
        curEdit.replyPolicy !== sentEdit.replyPolicy ||
        curEdit.isSensitive !== sentEdit.isSensitive ||
        JSON.stringify(curEdit.images) !== JSON.stringify(sentEdit.images) ||
        JSON.stringify(curEdit.meta) !== JSON.stringify(sentEdit.meta);
      if (editChangedDuringSave) {
        setEditError("保存しました。送信中に変更した内容はまだ保存されていません。");
      } else {
        setEditing(false);
      }
    } catch {
      // 2026-12-14 連続スイープ 1941 #9: 通信失敗 (fetch throw) が無言
      // だった。入力は残したままエラーを出す。
      setEditError("通信に失敗しました。入力内容は残っているので、もう一度保存してください。");
    } finally {
      editSavingRef.current = false;
      setEditSaving(false);
    }
  };
  const isAiAnswerPost = typeof post.aiAnswer === "string" && post.aiAnswer.trim().length > 0;

  // 引用モードの判定: quoteMode="image-only" のときは元投稿の画像だけを見せる
  const quoteMode: string = post.quoteMode || "normal";
  const isImageOnlyQuote = quoteMode === "image-only" && !!post.quotePost;

  // 公開範囲バッジ (自分の投稿 / リビジョンでは他人にも見える)
  const vMeta = VISIBILITY_META[displayVisibility] || null;

  useEffect(() => {
    // 2026-11-23 日次 #19: いいね送信中は親の再描画でサーバー値を
    // 上書きしない (押したはずのいいね表示が一瞬消える問題)。
    if (likeBusyRef.current) return;
    setReactions(toReactionItems(post.reactions, meId));
  }, [post.id, post.reactions, meId]);

  useEffect(() => {
    if (repostBusyRef.current) return;
    setReposted(!!post.reposted);
    setRpCount(post._count?.reposts || 0);
    setReplyCount(post._count?.replies || 0);
    setQuoteCount(post._count?.quotedBy ?? 0);
  }, [post.id, post.reposted, post._count?.reposts, post._count?.replies, post._count?.quotedBy]);

  // 2026-12-10 連続スイープ 0341 #4: 親の SWR 再取得などで post.poll が
  // 差し替わったら livePoll も追従する (サーバー整形の myVotes を含むため、
  // ここでの置き換えでは自分の投票は消えない)。
  useEffect(() => {
    setLivePoll(post.poll ?? null);
  }, [post.id, post.poll]);

  // 2026-12-10 連続スイープ 1941 #10: 引用枠の投票も同じく、親の再取得などで
  // post.quotePost.poll が差し替わったら追従する。
  useEffect(() => {
    setLiveQuotePoll(post.quotePost?.poll ?? null);
  }, [post.id, post.quotePost?.id, post.quotePost?.poll]);

  // 11:41 #10: いいね/リポスト件数のライブ更新。
  // サーバー側 (reaction / repost ルート) が `post:counts`
  // ({ postId, likes, reposts }) を timeline ルームへ配信する。
  // 件数の state はこのカードが持つローカル state のため、カード自身が
  // 自分の postId のものだけ購読する (ホーム側で親の post を書き換える
  // 方式だと、親の reactions に ❤️ 行がない場合に自分の楽観いいねの
  // reacted が消えてしまうため)。サーバー値をそのまま上書きする
  // (自分の操作直後の楽観値と食い違う場合もサーバー値を優先)。
  // reacted / reposted フラグは触らないため楽観更新と衝突しない。
  // ホーム・詳細・ブックマーク等、PostCard を使う全画面で有効になる。
  // 2026-12-07 軽量化C班: 購読はモジュール集約 (subscribePostCounts)
  // 経由で1本のリスナーにまとめる。ここの postId 照合は二重の安全網。
  useEffect(() => {
    const onCounts = (payload: any) => {
      if (!payload || payload.postId !== post.id) return;
      if (typeof payload.reposts === "number") setRpCount(payload.reposts);
      // 2026-12-08 0341 #6: 限定返信の件数だけの配信 (post:counts { replies }) を受ける。
      if (typeof payload.replies === "number") setReplyCount(payload.replies);
      // 2026-11-28 0341 #13: 引用件数も post:counts で更新する
      // (サーバーは引用作成時に quotes を配信する)。
      if (typeof payload.quotes === "number") setQuoteCount(payload.quotes);
      if (typeof payload.likes === "number") {
        const likes = payload.likes;
        setReactions((prev) => {
          const idx = prev.findIndex((r) => r.emoji === "❤️");
          if (idx >= 0) {
            if (prev[idx].count === likes) return prev;
            const updated = [...prev];
            updated[idx] = { ...updated[idx], count: likes };
            return updated;
          }
          // 2026-12-12 連続スイープ 0341 #2: ❤️行が無いときは likes だけでは
          // 新規追加しない。別タブ／スマホで付けた自分のいいねが reacted: false
          // の行として追加されると、このカードで❤️を押したときにサーバーは
          // トグルで削除してしまう (reaction API は DB の存在有無で反転する)
          // のに楽観表示が残り、表示とサーバーが逆転する。件数の更新は
          // post.reactions の再取得に任せる (既存の❤️行の件数更新は上の分岐で継続)。
          return prev;
        });
      }
      // 2026-12-04 連続スイープ 1141 #15: スーパーいいね件数も post:counts で
      // ライブ更新する (サーバーはリアクション変更時に superLikes を配信する)。
      if (typeof payload.superLikes === "number") {
        const superLikes = payload.superLikes;
        setReactions((prev) => {
          const idx = prev.findIndex((r) => r.emoji === "super:❤️");
          if (idx >= 0) {
            if (prev[idx].count === superLikes) return prev;
            const updated = [...prev];
            updated[idx] = { ...updated[idx], count: superLikes };
            return updated;
          }
          // 2026-12-12 連続スイープ 1941 #20: ❤️ (0341 #2) と同じく
          // superLikes だけでは行を新規追加しない。別タブで付けた自分の
          // スーパーいいねが reacted: false の行として追加されると、
          // 長押しでサーバー側トグル削除になり表示と逆転する。
          return prev;
        });
      }
    };
    subscribePostCounts(post.id, onCounts);
    return () => {
      unsubscribePostCounts(post.id, onCounts);
    };
  }, [post.id]);

  // 2026-12-10 連続スイープ 0341 #4: 投票合計のライブ更新。
  // サーバー (poll vote ルート) が public 投稿の投票時に `poll:updated`
  // ({ postId, poll }) を timeline ルームへ配信する。自分の myVotes は
  // 配信 poll のもの (空) で上書きしない。自分がこのカードで投票した直後
  // は livePoll の myVotes がまだ空のため、PollDisplay 側でも自分の
  // myVotes を温存する (PollDisplay の同期 effect 参照)。
  useEffect(() => {
    const onPollUpdated = (payload: any) => {
      if (!payload || payload.postId !== post.id || !payload.poll) return;
      setLivePoll((prev: any) => {
        const myVotes = prev?.myVotes?.length ? prev.myVotes : payload.poll.myVotes ?? [];
        return { ...payload.poll, myVotes };
      });
    };
    subscribePollUpdated(post.id, onPollUpdated);
    // 2026-12-10 連続スイープ 1941 #10: 引用枠の投票も購読する。引用先への
    // 投票は引用先の postId で配信されるため、自分の post.id だけでは届か
    // ない。引用枠は readOnly だが、引用先に自分が投票済みの場合の myVotes は
    // 主投稿と同じく手元のものを温存する (配信 poll は myVotes: [] 化済み)。
    const quotePostId = post.quotePost?.id;
    const onQuotePollUpdated = (payload: any) => {
      if (!payload || payload.postId !== quotePostId || !payload.poll) return;
      setLiveQuotePoll((prev: any) => {
        const myVotes = prev?.myVotes?.length ? prev.myVotes : payload.poll.myVotes ?? [];
        return { ...payload.poll, myVotes };
      });
    };
    if (quotePostId) subscribePollUpdated(quotePostId, onQuotePollUpdated);
    return () => {
      unsubscribePollUpdated(post.id, onPollUpdated);
      if (quotePostId) unsubscribePollUpdated(quotePostId, onQuotePollUpdated);
    };
  }, [post.id, post.quotePost?.id]);

  useEffect(() => {
    if (bookmarkBusyRef.current) return;
    setBookmarked(!!post.bookmarked);
  }, [post.id, post.bookmarked]);

  const likeReaction = reactions.find((r) => r.emoji === "❤️");
  const isLiked = !!likeReaction?.reacted;
  const likeCount = likeReaction?.count || 0;
  // スーパーいいね（`super:❤️` 行。長押しで付ける。いいね件数には数えない）。
  // 2026-12-04 連続スイープ 1141 #15: 件数は reactions の集計 (count) に
  // あるため、カードにも表示する (従来は isSuperLiked の判定にしか使わず、
  // 件数がどこにも出なかった)。
  const superLikeReaction = reactions.find((r) => r.emoji === "super:❤️");
  const isSuperLiked = !!superLikeReaction?.reacted;
  const superLikeCount = superLikeReaction?.count || 0;
  const postUrl = typeof window !== "undefined" ? `${window.location.origin}/post/${post.id}` : `/post/${post.id}`;

  const repost = async () => {
    // 2026-11-23 1141 #14: 送信中は再入不可にする (toggleLike と同じ方式)。
    if (repostBusyRef.current) return;
    repostBusyRef.current = true;
    const prev = reposted;
    setShowRepostMenu(false);
    setReposted(!prev);
    setRpCount((c: number) => c + (prev ? -1 : 1));
    if (!prev) {
      setJustReposted(true);
      window.setTimeout(() => setJustReposted(false), 500);
    }
    // 2026-12-13 日次 #9: 別タブ・別端末で先に操作されていた場合、
    // サーバーのトグル結果は楽観反転と逆になる。応答の reposted を正とし、
    // 食い違えば表示と件数を実状態へ補正する (応答に件数は無いため差分補正)。
    let actualReposted = !prev;
    // 2026-11-22 日次 #9: 失敗時に無言で戻さない（del() と同じく alert を出す）。
    try {
      const res = await fetch(`/api/posts/${post.id}/repost`, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setReposted(prev);
        setRpCount((c: number) => c + (prev ? 1 : -1));
        alert(data.error || "リポストに失敗しました");
        return;
      }
      if (typeof data?.reposted === "boolean") actualReposted = data.reposted;
      if (actualReposted !== !prev) {
        setReposted(actualReposted);
        setRpCount((c: number) => Math.max(0, c + (prev ? 1 : -1)));
      }
      // 2026-12-06 日次 #3: リポスト成功時に onPosted で行をローカル挿入する。
      // フォロワー限定・close・self のリポストはサーバー配信だけでは自分の
      // 端末に出ない (home の onNew は表示済み原投稿のリポストを弾く) ため、
      // ここでの挿入が主経路になる。サーバー側も配信対象に行為者本人を
      // 含めているが、home の prependPost が repostId で重複除去するため
      // ソケット到着と二重表示にはならない。repostId が無い (旧レスポンス)
      // ときは挿入しない (id が無い行は重複除去できないため)。
      if (!prev && actualReposted && data?.repostId) {
        onPosted?.({
          ...post,
          reposted: true,
          repostedBy:
            data.repostedBy ||
            ({
              id: meId,
              username: (session?.user as any)?.username || (session?.user as any)?.name || "",
              displayName: (session?.user as any)?.name || "",
              avatarUrl: (session?.user as any)?.image || null,
              isPrivate: false,
              isVerified: !!(session?.user as any)?.isVerified,
              isAdmin: !!(session?.user as any)?.isAdmin,
            } as any),
          repostId: data.repostId,
          _count: { ...(post._count || {}), reposts: (post._count?.reposts || 0) + 1 },
          _sortAt: new Date().toISOString(),
        });
      }
    } catch {
      setReposted(prev);
      setRpCount((c: number) => c + (prev ? 1 : -1));
      alert("リポストに失敗しました");
      return;
    } finally {
      repostBusyRef.current = false;
    }
    // 2026-12-12 連続スイープ 1941 #1: 成功時のみ親の posts を更新する。
    // 2026-12-13 日次 #9: 親へも楽観値ではなくサーバーの実状態を渡す。
    onRepostChange?.(actualReposted, post);
    // 通知は /api/posts/[id]/repost 側(サーバー)で保存 + プッシュ済み。
    // 以前はここでも emit しており、二重に通知が届くことがあった。
  };

  const submitQuote = async () => {
    // 2026-11-20 19:41 #8: ref ロックで再描画前の連打も防ぐ (saveEdit と同じ方式)。
    // state だけだと連打で同一引用が2件作られる。成功・失敗いずれでも finally で解除する。
    if (quoteLoadingRef.current) return;
    // 2026-12-13 連続スイープ 0341 #3: アップロード中に送信すると添付が
    // 落ち、完了後に quoteImages へ残って次回の引用に混ざるため弾く
    // (Enter 送信もここを通る)。
    if (quoteUploadingRef.current) return;
    // 2026-11-29 連続スイープ 1941 #13: 引用の引用はサーバーが 400 にする
    // (posts/route.ts:1748-1752) ため、送信側でも先に弾く
    // (ボタン側でも無効化している。念のための二重ガード)。
    if (post.quotePostId) {
      alert("引用付きの投稿は引用できません");
      return;
    }
    // 2026-11-29 連続スイープ 1941 #2: 送信前にサーバーと同じ正規表現
    // (forbiddenControlChars) で制御文字を検査する。PDF 等からのペーストで
    // 混入した不可視文字を、汎用エラーではなく原因文字付きで示す。
    if (!forbiddenControlChars.test(quoteText)) {
      const bad = findForbiddenControlChar(quoteText);
      alert(`制御文字${bad ? ` (${bad})` : ""} が含まれているため投稿できません。見えない文字を削除してから再度お試しください。`);
      return;
    }
    // 2026-12-08 0341 #4: 本文・画像なしの「空の引用」を作れないようにする
    // (従来の `!post.id` は常に偽のデッドコードで、引用件数だけ +1 されていた)。
    if (!quoteText.trim() && quoteImages.length === 0) return;
    // 2026-12-06 日次 #9: 引用でもチャットコマンドを展開する
    // (メインのコンポーザー PostComposer.tsx:676 と同じ流儀。
    // 従来は /tableflip 等が文字通り投稿されていた)。
    // 展開後の 500 字チェックも行う (展開前は 500 字以内でも
    // 展開で超えることがあるため)。
    const expandedQuoteText = runChatCommand(quoteText) ?? quoteText;
    if (expandedQuoteText.trim().length > 500) {
      alert("展開後の文字数が500字を超えています。短くしてから投稿してください。");
      return;
    }
    quoteLoadingRef.current = true;
    setQuoteLoading(true);
    // 2026-12-14 連続スイープ 1941 #9: 送信スナップショット。成功時に
    // 入力がこれと違っていたら (送信中の変更) その分は消さずに残す。
    const sentQuote = {
      text: quoteText,
      visibility: quoteVisibility,
      images: [...quoteImages],
      meta: quoteMeta.map((m) => ({ ...m })),
    };
    const quotePayload = { content: expandedQuoteText, quotePostId: post.id, visibility: sentQuote.visibility, images: sentQuote.images, attachmentMeta: sentQuote.meta.filter((m) => sentQuote.images.includes(m.url)) };
    const quoteSignature = JSON.stringify(quotePayload);
    try {
      const res = await fetch("/api/posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...quotePayload, clientRequestId: resolveClientRequestId(quoteRequestIdRef, quoteSignature) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.error || "引用リツイートに失敗しました");
        return;
      }
      clearClientRequestId(quoteRequestIdRef, quoteSignature);
      const curQuote = quoteStateRef.current;
      const quoteChangedDuringSend =
        curQuote.text !== sentQuote.text ||
        curQuote.visibility !== sentQuote.visibility ||
        JSON.stringify(curQuote.images) !== JSON.stringify(sentQuote.images) ||
        JSON.stringify(curQuote.meta) !== JSON.stringify(sentQuote.meta);
      if (!quoteChangedDuringSend) {
        setQuoteOpen(false);
        setQuoteText("");
        setQuoteVisibility("public");
        setQuoteImages([]);
        setQuoteMeta([]);
      } else {
        // 送信済みの画像だけ外し、送信中に足した入力はモーダルに残す。
        setQuoteImages(curQuote.images.filter((u) => !sentQuote.images.includes(u)));
        setQuoteMeta(curQuote.meta.filter((m) => !sentQuote.images.includes(m.url)));
        alert("引用を投稿しました。送信中に変更した内容は入力欄に残しています。");
      }
      // 2026-12-15 連続スイープ 0341 #20: 引用成功時も最近使った
      // ハッシュタグに記録する (アカウント別)。
      recordRecentHashtags(expandedQuoteText, meId ?? null);
      // 投稿の配信と通知は /api/posts 側で保存完了後に実施する。
      // 2026-11-23 0341 #10: 親へ通知し、自分のタイムラインへ即時反映する
      // (従来は通知が無く、手動更新まで引用が見えなかった)。
      onPosted?.({ ...data, liked: false, reposted: false, bookmarked: false });
    } catch {
      // 2026-12-14 連続スイープ 1941 #9: 通信失敗 (fetch throw) が無言
      // だった。入力は残したまま知らせる。
      alert("通信に失敗しました。入力内容は残っているので、もう一度投稿してください。");
    } finally {
      quoteLoadingRef.current = false;
      setQuoteLoading(false);
    }
  };

  const toggleLike = async () => {
    // 19:41 #3: 送信中は再入不可にする (連打で並行 POST になると片方が 500 になる)。
    if (likeBusyRef.current) return;
    likeBusyRef.current = true;
    const wasLiked = isLiked;
    setReactions((prev) => {
      const idx = prev.findIndex((r) => r.emoji === "❤️");
      if (idx >= 0) {
        const updated = [...prev];
        updated[idx] = { ...updated[idx], count: Math.max(0, updated[idx].count + (wasLiked ? -1 : 1)), reacted: !wasLiked };
        return updated;
      }
      return [...prev, { emoji: "❤️", count: 1, reacted: true }];
    });
    if (!wasLiked) {
      setJustLiked(true);
      window.setTimeout(() => setJustLiked(false), 500);
    }

    try {
      const res = await fetch(`/api/posts/${post.id}/reaction`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ emoji: "❤️" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err: any = new Error(data.error || "いいねに失敗しました");
        err.status = res.status;
        throw err;
      }
      // 2026-12-13 日次 #9: 応答の reacted を正とする。別タブ・別端末で
      // 先に操作されていた場合は楽観反転と逆になるため、表示と件数を
      // 実状態へ補正する (応答に件数は無いため差分補正)。
      const actualLiked = typeof data?.reacted === "boolean" ? data.reacted : !wasLiked;
      if (actualLiked !== !wasLiked) {
        setReactions((prev) => {
          const idx = prev.findIndex((r) => r.emoji === "❤️");
          if (idx < 0) return prev;
          const updated = [...prev];
          updated[idx] = { ...updated[idx], count: Math.max(0, updated[idx].count + (wasLiked ? 1 : -1)), reacted: actualLiked };
          return updated;
        });
      }
      playUiSound("react");
      // 2026-12-08 1141 #4: 成功したときだけ親へ通知する (失敗時はローカルを戻すだけ)。
      onLikeChange?.(actualLiked, post);
      onReactionChange?.("❤️", actualLiked, post);
      // 通知は /api/posts/[id]/reaction 側(サーバー)で保存 + プッシュ済み
    } catch (e: any) {
      // 2026-11-22 日次 #9: 失敗時に無言で戻さない。
      // 2026-11-23 日次 #16: toggleSuperLike と同じくサーバーの理由を出す
      // (レート制限・タイムアウト・403 の理由が従来は固定文言で隠れていた)。
      // 2026-11-29 連続スイープ 1941 #17: 投稿が削除済み (404) のときは
      // カード自体が消えるため「投稿が見つかりません」のアラートは出さない
      // (他タブで削除された場合などの残存レース)。表示だけ元に戻す。
      const gone = e?.status === 404 || /見つかりません/.test(e?.message || "");
      if (!gone) alert(e?.message || "いいねに失敗しました");
      setReactions((prev) => {
        const idx = prev.findIndex((r) => r.emoji === "❤️");
        if (idx < 0) return prev;
        const updated = [...prev];
        updated[idx] = { ...updated[idx], count: Math.max(0, updated[idx].count + (wasLiked ? 1 : -1)), reacted: wasLiked };
        return updated;
      });
    } finally {
      likeBusyRef.current = false;
    }
  };

  // スーパーいいねのトグル（長押し用。toggleLike と同じ楽観更新＋ロールバック）。
  const toggleSuperLike = async () => {
    if (likeBusyRef.current) return;
    likeBusyRef.current = true;
    const wasSuper = isSuperLiked;
    setReactions((prev) => {
      const idx = prev.findIndex((r) => r.emoji === "super:❤️");
      if (idx >= 0) {
        const updated = [...prev];
        updated[idx] = { ...updated[idx], count: Math.max(0, updated[idx].count + (wasSuper ? -1 : 1)), reacted: !wasSuper };
        return updated;
      }
      return [...prev, { emoji: "super:❤️", count: 1, reacted: true }];
    });
    try {
      const res = await fetch(`/api/posts/${post.id}/reaction`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ emoji: "super:❤️" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err: any = new Error(data.error || "スーパーいいねに失敗しました");
        err.status = res.status;
        throw err;
      }
      // 2026-12-13 日次 #9: toggleLike と同じく応答の reacted を正とし、
      // 楽観反転と食い違えば表示と件数を実状態へ補正する。
      const actualSuper = typeof data?.reacted === "boolean" ? data.reacted : !wasSuper;
      if (actualSuper !== !wasSuper) {
        setReactions((prev) => {
          const idx = prev.findIndex((r) => r.emoji === "super:❤️");
          if (idx < 0) return prev;
          const updated = [...prev];
          updated[idx] = { ...updated[idx], count: Math.max(0, updated[idx].count + (wasSuper ? 1 : -1)), reacted: actualSuper };
          return updated;
        });
      }
      playUiSound("react");
      onReactionChange?.("super:❤️", actualSuper, post);
    } catch (e: any) {
      // 2026-11-29 連続スイープ 1941 #17: toggleLike と同じく、投稿が
      // 削除済み (404) のときはアラートを出さず表示だけ元に戻す。
      const gone = e?.status === 404 || /見つかりません/.test(e?.message || "");
      if (!gone) alert(e?.message || "スーパーいいねに失敗しました");
      setReactions((prev) => {
        const idx = prev.findIndex((r) => r.emoji === "super:❤️");
        if (idx < 0) return prev;
        const updated = [...prev];
        updated[idx] = { ...updated[idx], count: Math.max(0, updated[idx].count + (wasSuper ? 1 : -1)), reacted: wasSuper };
        return updated;
      });
    } finally {
      likeBusyRef.current = false;
    }
  };

  // いいねボタンの長押し（550ms）でスーパーいいねに切り替える。
  const lpLike = useLongPress(() => { toggleSuperLike(); });

  const toggleBookmark = async () => {
    // 2026-11-23 1141 #14: 送信中は再入不可にする (toggleLike と同じ方式)。
    if (bookmarkBusyRef.current) return;
    bookmarkBusyRef.current = true;
    const wasBookmarked = bookmarked;
    setBookmarked(!wasBookmarked);
    if (!wasBookmarked) {
      setJustBookmarked(true);
      window.setTimeout(() => setJustBookmarked(false), 400);
    }
    // 2026-12-13 日次 #9: 応答の bookmarked を正とする (別タブ・別端末で
    // 先に操作されていた場合に楽観反転のまま逆転しないように)。
    let actualBookmarked = !wasBookmarked;
    // 2026-11-22 日次 #9: 失敗時に無言で戻さない。
    try {
      // 2026-12-15 連続スイープ 0741 #17: desired-state を送る
      // (並行トグルでも意図した状態に寄る)。
      const res = await fetch(`/api/posts/${post.id}/bookmark`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bookmarked: !wasBookmarked }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBookmarked(wasBookmarked);
        alert(data.error || "ブックマークに失敗しました");
        return;
      }
      if (typeof data?.bookmarked === "boolean") {
        actualBookmarked = data.bookmarked;
        setBookmarked(actualBookmarked);
      }
    } catch {
      setBookmarked(wasBookmarked);
      alert("ブックマークに失敗しました");
      return;
    } finally {
      bookmarkBusyRef.current = false;
    }
    // 11:41 #13: 成功したときだけ親へ通知する (失敗時はローカルを戻すだけ)。
    onBookmarkChange?.(actualBookmarked, post);
  };

  // プロフィール画面の toggleMute / toggleBlock と同じ API を使う。
  // 2026-12-07 日次 #13: 取得した関係を返す。取得中は二重で走らせず、
  // 失敗時は null を返して呼び出し側で再取得・中断を決める (未取得の
  // ままトグルすると反転が逆になるため、取得完了まで押させない)。
  // 2026-12-13 連続スイープ 1941 #18: メニューを開くたびに再取得する
  // (force)。従来は永久キャッシュで、別画面・別タブでミュート済みでも
  // ラベルが旧表示のままになり、押すと意図と逆に解除されていた。
  // 再取得に失敗したら古いキャッシュを捨てる (ラベル既定表示のまま押されても
  // toggle 側が再取得を試み、失敗すれば何もしないため逆転しない)。
  const loadMenuRelation = async (force = false): Promise<{ isMuted: boolean; isBlocked: boolean } | null> => {
    if (menuRelation && !force) return menuRelation;
    if (menuRelationLoadingRef.current) return null;
    menuRelationLoadingRef.current = true;
    setMenuRelationLoading(true);
    try {
      const res = await fetch(`/api/users/${post.author.username}`);
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        const rel = { isMuted: !!data.isMuted, isBlocked: !!data.isBlocked };
        setMenuRelation(rel);
        return rel;
      }
      if (force) setMenuRelation(null);
      return null;
    } catch { if (force) setMenuRelation(null); return null; } finally {
      menuRelationLoadingRef.current = false;
      setMenuRelationLoading(false);
    }
  };

  const toggleMuteAuthor = async () => {
    if (menuBusyRef.current) return;
    // 2026-12-07 日次 #13: 未取得なら先に取得し、取得できなければ
    // 何もしない (取得前の既定値 false を反転すると意図と逆になる)。
    let rel = menuRelation;
    if (!rel) {
      rel = await loadMenuRelation();
      if (!rel) { alert("ミュート状態の取得に失敗しました"); return; }
    }
    if (menuBusyRef.current) return;
    setMenuBusyBoth(true);
    try {
      // 2026-12-13 連続スイープ 1941 #18: ブロック側と同じく desired-state
      // で送る (ラベル表示時点の意図を送るため、状態がずれていても
      // 解除／ミュートが意図と逆転しない)。表示は応答の muted を正とする。
      const desiredMuted = !rel.isMuted;
      const res = await fetch(`/api/users/${post.author.username}/mute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: desiredMuted ? "mute" : "unmute" }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setMenuRelation((prev) => ({ isMuted: typeof data?.muted === "boolean" ? data.muted : desiredMuted, isBlocked: prev?.isBlocked ?? rel!.isBlocked }));
        setShowMoreMenu(false);
        // 2026-11-26 1141 #5: 成功時だけ再検証する (失敗時は呼ばない)。
        mutate("/api/me/blocks");
      } else alert(data.error || "ミュートの変更に失敗しました");
    } catch {
      alert("ミュートの変更に失敗しました");
    } finally {
      setMenuBusyBoth(false);
    }
  };

  const toggleBlockAuthor = async () => {
    // 2026-12-07 日次 #13: ミュートと同じく、未取得なら先に取得する。
    let rel = menuRelation;
    if (!rel) {
      rel = await loadMenuRelation();
      if (!rel) { alert("ブロック状態の取得に失敗しました"); return; }
    }
    // 0341 #14: 確認ダイアログの前に busy を見る (確認後に無言で
    // 何も起きないのを防ぐ)。ボタン無効化と二重の安全網。
    if (menuBusyRef.current) return;
    // ブロックは誤タップの影響が大きいので、ブロックするときだけ確認する。
    if (!rel.isBlocked && !confirm(`@${post.author.username} をブロックしますか？`)) return;
    if (menuBusyRef.current) return;
    setMenuBusyBoth(true);
    try {
      // 2026-12-13 連続スイープ 0741 #3: desired-state で送る
      // (失敗後の再送が解除に反転しない)。
      const res = await fetch(`/api/users/${post.author.username}/block`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: rel.isBlocked ? "unblock" : "block" }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setMenuRelation((prev) => ({ isMuted: prev?.isMuted ?? false, isBlocked: !(prev?.isBlocked ?? false) }));
        setShowMoreMenu(false);
        // 2026-11-26 1141 #5: 成功時だけ再検証する (失敗時は呼ばない)。
        mutate("/api/me/blocks");
      } else alert(data.error || "ブロックの変更に失敗しました");
    } catch {
      alert("ブロックの変更に失敗しました");
    } finally {
      setMenuBusyBoth(false);
    }
  };

  const del = async () => {
    // 0341 #12: 再入ロック。いいね等の送信待ち・DELETE往復中に再度
    // 削除を選ぶと2回目が404で「削除に失敗」アラートになっていた。
    if (deleteBusyRef.current) return;
    // 2026-11-21: 削除はゴミ箱行き (30日以内なら設定の「ゴミ箱」から復元できる)。
    if (!confirm("この投稿をゴミ箱に移動しますか？30日以内なら復元できます。")) return;
    deleteBusyRef.current = true;
    setDeleteBusy(true);
    // 2026-11-29 連続スイープ 1941 #17: いいね／リポスト／ブックマークの
    // 送信中に削除すると、送信中の API が削除済みで 404 になり
    // 「投稿が見つかりません」のアラートが出る。送信が終わるまで削除を
    // 遅らせる (最大 5 秒。それ以上は待たずに削除する)。
    // 2026-12-04 連続スイープ 1141 #21: 引用送信中も待つ (従来は対象外で、
    // 送信中の引用 POST が 404/400 になり失敗アラートが残った)。
    // 2026-12-07 日次 #12: 編集の保存中も待つ (従来は対象外で、保存中の
    // PATCH と DELETE が競合し、PATCH が 404 になって編集エラーが出た)。
    const deleteDeadline = Date.now() + 5000;
    while ((likeBusyRef.current || repostBusyRef.current || bookmarkBusyRef.current || quoteLoadingRef.current || editSavingRef.current) && Date.now() < deleteDeadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
    try {
      const res = await fetch(`/api/posts/${post.id}`, { method: "DELETE" });
      if (res.ok) {
        onDelete?.();
      } else {
        // 2026-11-17 11:41 #5: 失敗時に無言にしない (プロフィール画面と同じ方式)。
        const data = await res.json().catch(() => ({}));
        alert(data.error || "投稿の削除に失敗しました");
      }
    } catch {
      alert("投稿の削除に失敗しました");
    } finally {
      deleteBusyRef.current = false;
      setDeleteBusy(false);
    }
  };

  // 2026-11-24 19:41 #8: 失敗時に無言でメニューを閉じない (/videos の share() と同じ形)。
  // 失敗時はトーストを出してメニューを開いたままにし、成功時だけ「コピー済み」＋閉じる。
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(postUrl);
    } catch {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "リンクのコピーに失敗しました", kind: "discord" } }));
      return false;
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
    setShowShareMenu(false);
    return true;
  };

  const nativeShare = async () => {
    try {
      if (navigator.share) {
        await navigator.share({ title: `${post.author.displayName}さんの投稿`, url: postUrl, text: post.content?.slice(0, 120) || "投稿を共有" });
        setShowShareMenu(false);
      } else await copyLink();
    } catch {
      setShowShareMenu(false);
    }
  };

  const enterDelay = Math.min(index, 8) * 35;
  const quotedImages: string[] = post.quotePost?.images?.length ? post.quotePost.images : (post.quotePost?.imageUrl ? [post.quotePost.imageUrl] : []);
  const closeTone = displayVisibility === "close" ? "border-l-[3px] border-l-[#5865F2]" : "";
  const selfTone  = displayVisibility === "self"  ? "border-l-[3px] border-l-[#949BA4] opacity-90" : "";
  const announcementTone = post.isAnnouncement ? "border-amber-400/30 bg-amber-400/[0.05]" : "";
  const mainPostTimeLabel = linkToThread ? null : formatClockTime(post.createdAt);
  // B-A05: 詳細画面の日時行（Xの「午前9:41 · 2026年11月27日」相当）。
  const detailDateTime = (() => {
    const d = new Date(post.createdAt);
    return `${d.toLocaleTimeString("ja-JP", { hour: "numeric", minute: "2-digit", hour12: true })} · ${d.toLocaleDateString("ja-JP", { year: "numeric", month: "long", day: "numeric" })}`;
  })();
  // B-A05: 詳細画面のアクション行はアイコンを一回り大きくする（Xの詳細画面相当）。
  const actionIconSize = size === "large" ? 20 : 18;
  const actionIconSizeSm = size === "large" ? 18 : 16;
  const quotePostTimeLabel = post.quotePost ? (linkToThread ? null : formatClockTime(post.quotePost.createdAt)) : "";
  const actionMenuOpen = showRepostMenu || showShareMenu || showMoreMenu;

  const getEventElement = (target: EventTarget | null) => {
    if (!target) return null;
    return target instanceof Element
      ? target
      : target instanceof Node && target.parentElement
      ? target.parentElement
      : null;
  };

  const isInteractiveElement = (target: EventTarget | null) => {
    const element = getEventElement(target);
    if (!element) return false;
    return !!element.closest("a,button,input,textarea,select,label,[role='button']");
  };

  const shouldIgnoreThreadNavigation = (target: EventTarget | null) => {
    const element = getEventElement(target);
    if (!element) return false;
    return isInteractiveElement(target) || !!element.closest("[data-no-thread-link]");
  };

  const openThread = () => {
    if (!linkToThread) return;
    router.push(`/post/${post.id}`);
  };

  const handleArticleClick = (event: React.MouseEvent<HTMLElement>) => {
    if (!linkToThread || shouldIgnoreThreadNavigation(event.target)) return;
    openThread();
  };

  const handleArticleKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (!linkToThread || shouldIgnoreThreadNavigation(event.target)) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openThread();
    }
  };

  const openQuotePost = () => {
    if (!post.quotePost?.id) return;
    router.push(`/post/${post.quotePost.id}`);
  };

  const handleQuotePostClick = (event: React.MouseEvent<HTMLElement>) => {
    if (isInteractiveElement(event.target)) return;
    event.stopPropagation();
    openQuotePost();
  };

  const handleQuotePostKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    event.stopPropagation();
    if (event.currentTarget !== event.target) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openQuotePost();
    }
  };

  // 「表示しない」設定のセンシティブ投稿は一覧から隠す。
  // 詳細ページの主投稿は、存在だけ伝える文言を出す（真っ白なページにしないため）。
  if (hideSensitivePost) {
    if (size === "large") {
      return (
        <article className="post-shell py-6 px-4 text-center text-sm text-muted border-b border-app">
          センシティブな内容を含む投稿のため、表示設定により表示していません
        </article>
      );
    }
    return null;
  }

  return (
    <>
      <article
        className={`post-enter post-shell craft-lift relative border-b border-app ${size === "large" ? "py-4 post-shell-featured" : compact ? "py-2.5" : "py-3"} transition-colors hover:bg-[rgba(255,255,255,0.025)] ${announcementTone} ${closeTone} ${selfTone} ${actionMenuOpen ? "z-40 relative" : "z-0"} ${linkToThread ? "cursor-pointer" : ""}`}
        style={{ "--enter-delay": `${enterDelay}ms` } as React.CSSProperties}
        onClick={handleArticleClick}
        onKeyDown={handleArticleKeyDown}
        role={linkToThread ? "link" : undefined}
        tabIndex={linkToThread ? 0 : undefined}
      >
        {post.repostedBy && (
          <div className={`flex items-center gap-2 text-xs text-muted ${compact ? "mb-1" : "mb-1.5"} ml-10`}>
            <Repeat2 size={14} /> {post.repostedBy.displayName}さんがリポスト
          </div>
        )}
        {pinned && !post.repostedBy && (
          <div className={`flex items-center gap-2 text-xs text-muted ${compact ? "mb-1" : "mb-1.5"} ml-10`}>
            <Pin size={14} /> 固定された投稿
          </div>
        )}
        {/* B-A02: ステータス行はリポスト／固定／お知らせの最大2行まで。公開範囲は
            メタ行のバッジ1か所に集約し、上部の公開範囲行は出さない。お知らせと
            リポストが重なる場合はリポスト行を優先する。 */}
        {post.isAnnouncement && !post.repostedBy && (
          <div className={`flex items-center gap-2 text-xs text-amber-300 ${compact ? "mb-1" : "mb-2"} ml-10`}>
            <Megaphone size={14} /> 管理アカウントからの全体通知
          </div>
        )}
        <div className="flex gap-3">
          <Link href={`/profile/${post.author.username}`} className="press-scale shrink-0">
            <div className={`${size === "large" ? "w-14 h-14 text-lg" : "w-10 h-10"} rounded-full accent-bg flex items-center justify-center text-white font-bold overflow-hidden`}>
              {post.author.avatarUrl && isAllowedPostImageUrl(post.author.avatarUrl) ? <img loading="lazy" src={optimizedAvatarUrl(post.author.avatarUrl, size === "large" ? 56 : 40)} className="w-full h-full object-cover" alt="" /> : post.author.displayName?.[0]}
            </div>
          </Link>
          <div className="flex-1 min-w-0">
            <div className={`post-meta flex items-center gap-2 text-sm flex-wrap ${!linkToThread ? "pr-9" : ""}`}>
              <Link href={`/profile/${post.author.username}`} className="font-bold hover:underline inline-flex items-center gap-1.5">
                {post.author.displayName}
                <UserBadge isPrivate={post.author.isPrivate} isVerified={post.author.isVerified} isAdmin={post.author.isAdmin} size={15} />
              </Link>
              <span className="text-muted">@{normalizeHandle(post.author.username)}</span>
              {/* B-A05: 詳細画面では時刻は下の日時行で出すため、メタ行には出さない。 */}
              {size !== "large" && (
                <>
                  <span className="text-muted">·</span>
                  <span className="text-muted" title={formatClockTime(post.createdAt, true)}>{mainPostTimeLabel ?? <LiveTimeAgo date={post.createdAt} />}</span>
                </>
              )}
              {/* B-46: 編集済み表示。タップすると編集履歴モーダルを開く。 */}
              {displayEditedAt && (
                <button type="button" className="text-muted text-xs hover:underline" title={formatClockTime(displayEditedAt, true)} onClick={(e) => { e.preventDefault(); e.stopPropagation(); setShowEditHistory(true); }}>· 編集済み</button>
              )}
              {vMeta && displayVisibility !== "public" && (
                <span
                  className="inline-flex items-center gap-1 text-xs font-semibold rounded-full px-1.5 py-[1px] border"
                  style={{ color: vMeta.color, borderColor: `${vMeta.color}55`, background: `${vMeta.color}12` }}
                  title={vMeta.label}
                >
                  <vMeta.Icon size={12} /> {vMeta.label}
                </span>
              )}
              {isMine && (
                <div ref={moreMenuRef} className="relative ml-auto">
                  <button
                    onClick={(e) => { e.stopPropagation(); const next = !showMoreMenu; if (next) setMoreMenuPlacement(computeMenuPlacement(e.currentTarget)); setShowMoreMenu(next); setShowRepostMenu(false); setShowShareMenu(false); }}
                    className="icon-action icon-action-round text-muted hover:text-primary"
                    style={{ "--hover-bg": "rgba(255,255,255,.08)" } as React.CSSProperties}
                    title="その他"
                  >
                    <MoreHorizontal size={16} />
                  </button>
                  {showMoreMenu && (
                    <div className={`absolute ${moreMenuPlacement.vertical === "up" ? "bottom-full mb-2" : "top-full mt-2"} ${moreMenuPlacement.horizontal === "right" ? "right-0" : "left-0"} w-64 dropdown-menu z-20 max-h-[calc(100dvh-1rem)] !overflow-y-auto overscroll-contain`} data-no-thread-link onClick={(e) => e.stopPropagation()}>
                      {onTogglePin && (
                        <button
                          onClick={() => { onTogglePin(); setShowMoreMenu(false); }}
                          disabled={pinDisabled}
                          className="w-full text-left px-3 py-2 text-sm hover:bg-tertiary inline-flex items-center gap-2 disabled:opacity-50"
                        >
                          <Pin size={15} fill={pinned ? "currentColor" : "none"} className={pinned ? "text-[var(--accent)]" : ""} />
                          {pinned ? "ピン留めを解除" : "プロフィールに固定"}
                        </button>
                      )}
                      {/* P1-9: 投稿の編集 (本文・画像・公開範囲) */}
                      <button onClick={(e) => { e.stopPropagation(); startEdit(); }} disabled={deleteBusy} className="w-full text-left px-3 py-2 text-sm hover:bg-tertiary inline-flex items-center gap-2 disabled:opacity-50">
                        <Pencil size={15} /> 編集
                      </button>
                      {/* B-47: 投稿の分析（投稿者だけ） */}
                      <button onClick={(e) => { e.stopPropagation(); setShowMoreMenu(false); setShowAnalytics(true); }} className="w-full text-left px-3 py-2 text-sm hover:bg-tertiary inline-flex items-center gap-2">
                        <BarChart3 size={15} /> 投稿の分析を見る
                      </button>
                      {/* B-C05: 他人のメニューと同じく、削除の前に区切り線を入れる。幅も w-64 に統一。 */}
                      <div className="border-t border-app" />
                      <button onClick={(e) => { e.stopPropagation(); setShowMoreMenu(false); del(); }} disabled={deleteBusy} className="w-full text-left px-3 py-2 text-sm hover:bg-tertiary inline-flex items-center gap-2 text-red-400 disabled:opacity-50">
                        <Trash2 size={15} /> 削除
                      </button>
                    </div>
                  )}
                </div>
              )}
              {/* P2-1: 他人の投稿の「…」メニュー。ミュート/ブロックは
                  自分の投稿では出さない。「興味なし」はおすすめで渡された
                  ときだけ出す（興味なしはおすすめから外すだけで、ミュート・
                  ブロックとは別。フォローや DM には影響しない）。 */}
              {!isMine && (
                <div ref={moreMenuRef} className="relative ml-auto">
                  <button
                    onClick={(e) => { e.stopPropagation(); const next = !showMoreMenu; if (next) { setMoreMenuPlacement(computeMenuPlacement(e.currentTarget)); loadMenuRelation(true); } setShowMoreMenu(next); setShowRepostMenu(false); setShowShareMenu(false); }}
                    className="icon-action icon-action-round text-muted hover:text-primary"
                    style={{ "--hover-bg": "rgba(255,255,255,.08)" } as React.CSSProperties}
                    title="その他"
                  >
                    <MoreHorizontal size={16} />
                  </button>
                  {showMoreMenu && (
                    <div className={`absolute ${moreMenuPlacement.vertical === "up" ? "bottom-full mb-2" : "top-full mt-2"} ${moreMenuPlacement.horizontal === "right" ? "right-0" : "left-0"} w-64 dropdown-menu z-20 max-h-[calc(100dvh-1rem)] !overflow-y-auto overscroll-contain`} data-no-thread-link onClick={(e) => e.stopPropagation()}>
                      {onNotInterested && (
                        <>
                          <button onClick={(e) => { e.stopPropagation(); setShowMoreMenu(false); onNotInterested("post", post); }} className="w-full text-left px-3 py-2 text-sm hover:bg-tertiary inline-flex items-center gap-2">
                            <EyeOff size={15} /> この投稿に興味なし
                          </button>
                          <button onClick={(e) => { e.stopPropagation(); setShowMoreMenu(false); onNotInterested("author", post); }} className="w-full text-left px-3 py-2 text-sm hover:bg-tertiary inline-flex items-center gap-2">
                            <EyeOff size={15} /> @{post.author?.username} をおすすめに表示しない
                          </button>
                          <div className="border-t border-app" />
                        </>
                      )}
                      {/* B-A12: スーパーいいね（従来は長押し550msの隠し操作のみ）。
                          「…」メニューに置き、画面からたどれる導線にする。長押しも残す。 */}
                      <button onClick={(e) => { e.stopPropagation(); setShowMoreMenu(false); toggleSuperLike(); }} className="w-full text-left px-3 py-2 text-sm hover:bg-tertiary inline-flex items-center gap-2">
                        <Star size={15} className={isSuperLiked ? "text-amber-500" : ""} fill={isSuperLiked ? "currentColor" : "none"} /> {isSuperLiked ? "スーパーいいねを取り消す" : "スーパーいいね"}
                      </button>
                      <button onClick={(e) => { e.stopPropagation(); toggleMuteAuthor(); }} disabled={menuRelationLoading || menuBusy} className="w-full text-left px-3 py-2 text-sm hover:bg-tertiary inline-flex items-center gap-2 disabled:opacity-50">
                        <VolumeX size={15} /> {menuRelationLoading ? "読み込み中…" : menuRelation?.isMuted ? "ミュートを解除" : `@${post.author?.username} をミュート`}
                      </button>
                      <button onClick={(e) => { e.stopPropagation(); toggleBlockAuthor(); }} disabled={menuRelationLoading || menuBusy} className="w-full text-left px-3 py-2 text-sm hover:bg-tertiary inline-flex items-center gap-2 text-red-400 disabled:opacity-50">
                        <Ban size={15} /> {menuRelationLoading ? "読み込み中…" : menuRelation?.isBlocked ? "ブロックを解除" : `@${post.author?.username} をブロック`}
                      </button>
                      <button onClick={(e) => { e.stopPropagation(); setShowMoreMenu(false); setShowReport(true); }} className="w-full text-left px-3 py-2 text-sm hover:bg-tertiary inline-flex items-center gap-2">
                        <Flag size={15} /> 投稿を通報する
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
            {showReport && <ReportModal targetType="post" targetId={post.id} targetLabel={`@${post.author?.username} の投稿`} onClose={() => setShowReport(false)} />}
            {/* 2026-12-13 連続スイープ 0341 #21: 編集直後は post.content が古いため
                ローカル上書き込みの displayContent / displayImages を渡す。 */}
            {showEditHistory && <EditHistoryModal postId={post.id} currentContent={displayContent} currentImages={displayImages} onClose={() => setShowEditHistory(false)} />}
            {showAnalytics && <PostAnalyticsModal postId={post.id} onClose={() => setShowAnalytics(false)} />}
            <div className="relative">
              <div className={sensitiveBlurred ? "blur-md select-none pointer-events-none" : undefined}>
            <div className="mt-1">
              {post.replyToUsername && <div className="text-xs text-muted mb-0.5">@{post.replyToUsername} への返信</div>}
              {post.author.isPrivate && <div className="text-xs text-muted mb-1 inline-flex items-center gap-1"><Lock size={12} /> 鍵アカウント</div>}
              {editing ? (
                // 2026-12-14 連続スイープ 1941 #9: 保存中は入力欄を無効化
                // する (fieldset disabled で配下の textarea 等が止まる)。
                <fieldset disabled={editSaving} className="border-0 p-0 m-0 min-w-0" data-no-thread-link onClick={(e) => e.stopPropagation()}>
                  {/* 2026-12-13 日次 #29: 編集も作成時と同じ MentionInput に
                      する (メンション補完あり。500字超過の切り捨ては
                      MentionInput がトーストで知らせる。従来は素の textarea
                      で無言切り捨てだった)。 */}
                  <MentionInput
                    multiline
                    rows={4}
                    className="input w-full min-h-[90px] resize-y text-[15px] leading-6"
                    placeholder="投稿内容"
                    value={editContent}
                    onChange={setEditContent}
                    maxLength={500}
                    onSubmit={saveEdit}
                  />
                  <div className="mt-1 text-right text-xs text-muted">{expandedEditLength} / 500</div>
                </fieldset>
              ) : isAiAnswerPost ? (
                linkToThread ? (
                  <button
                    type="button"
                    data-no-thread-link
                    onClick={(event) => { event.stopPropagation(); openThread(); }}
                    className="xc-ai-post-block mt-2 w-full max-w-2xl text-left transition-colors"
                    aria-label="投稿を開く"
                  >
                    <div className="text-sm font-semibold text-primary whitespace-pre-wrap break-words">{displayContent}</div>
                  </button>
                ) : (
                  <section className="xc-ai-post-block mt-3">
                    <h1 className="text-base font-semibold text-primary whitespace-pre-wrap break-words">{displayContent}</h1>
                    <div className="mt-3 whitespace-pre-wrap break-words text-[15px] leading-7">
                      <MentionText content={post.aiAnswer} />
                    </div>
                  </section>
                )
              ) : (
                <>
                  <MentionText content={displayContent} />
                  <PostTranslation content={displayContent} />
                  <PostAiTools postId={post.id} content={displayContent} enableSummary={!linkToThread} />
                </>
              )}
            </div>
            {/* 2026-11-23 日次 #17: 引用先が見られない・削除済みのときは
                引用コメントだけが文脈なしで残らないよう専用文言を出す。
                (quoteHidden は API の shape が立てるフラグ)。
                2026-11-28 0341 #16: 画像のみ引用のときも同じ文言を出す
                (従来は !isImageOnlyQuote で弾き、何も表示されなかった)。 */}
            {!post.quotePost && (post as any).quoteHidden && (
              <div className="mt-3 rounded-2xl border border-app p-3 text-sm text-muted">
                引用先の投稿は表示できません
              </div>
            )}
            {post.quotePost && !isImageOnlyQuote && (
              <div
                className="mt-3 quote-post-frame"
                data-no-thread-link
                role="link"
                tabIndex={0}
                aria-label="引用先の投稿を開く"
                onClick={handleQuotePostClick}
                onKeyDown={handleQuotePostKeyDown}
              >
                {hideQuoteSensitive ? (
                  <div className="text-xs text-muted py-1">センシティブな内容を含む引用のため、表示設定により表示していません</div>
                ) : (
                  <div className="relative">
                    <div className={quoteSensitiveBlurred ? "blur-md select-none pointer-events-none" : undefined}>
                      <div className="text-xs text-muted inline-flex items-center gap-1.5 flex-wrap">
                        <span className="font-medium text-primary">{post.quotePost.author.displayName}</span>
                        <UserBadge isPrivate={post.quotePost.author.isPrivate} isVerified={post.quotePost.author.isVerified} isAdmin={post.quotePost.author.isAdmin} size={13} />
                        <span>@{normalizeHandle(post.quotePost.author.username)}</span>
                        <span>·</span>
                        <span title={formatClockTime(post.quotePost.createdAt, true)}>{quotePostTimeLabel ?? <LiveTimeAgo date={post.quotePost.createdAt} />}</span>
                        {post.quotePost.isAnnouncement && <span className="text-amber-300">お知らせ</span>}
                      </div>
                      <div className="mt-1 text-sm">
                        <MentionText content={post.quotePost.content} />
                      </div>
                      {quotedImages.length > 0 && <PostImages images={quotedImages} rounded="rounded-xl" />}
                      {/* 2026-11-23 1141 #13: 引用先の投票は結果表示のみで出す
                          (引用枠からは投票できない)。 */}
                      {liveQuotePoll && <PollDisplay poll={liveQuotePoll} readOnly />}
                    </div>
                    {quoteSensitiveBlurred && (
                      <button
                        type="button"
                        data-no-thread-link
                        onClick={(e) => { e.stopPropagation(); setQuoteSensitiveRevealed(true); }}
                        className="absolute inset-0 flex flex-col items-center justify-center gap-2"
                      >
                        <span className="inline-flex flex-col items-center gap-1 px-3 py-1.5 rounded-full bg-tertiary border border-app text-xs font-semibold">
                          <EyeOff size={14} />
                          センシティブな内容を表示
                        </span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
            {post.quotePost && isImageOnlyQuote && quotedImages.length > 0 && (
              <div
                className="mt-3 rounded-2xl border border-app p-2 hover:bg-secondary/40 transition-colors cursor-pointer image-only-quote"
                data-no-thread-link
                role="link"
                tabIndex={0}
                aria-label="引用元の画像を開く"
                onClick={handleQuotePostClick}
                onKeyDown={handleQuotePostKeyDown}
              >
                {hideQuoteSensitive ? (
                  <div className="text-xs text-muted py-1">センシティブな内容を含む引用のため、表示設定により表示していません</div>
                ) : (
                  <div className="relative">
                    <div className={quoteSensitiveBlurred ? "blur-md select-none pointer-events-none" : undefined}>
                      <div className="mb-1.5 flex items-center gap-1.5 text-xs text-muted">
                        <ImageIcon size={11} /> 画像を引用
                        <span>·</span>
                        <span className="font-medium text-primary">@{normalizeHandle(post.quotePost.author.username)}</span>
                      </div>
                      <PostImages images={quotedImages} rounded="rounded-xl" />
                    </div>
                    {quoteSensitiveBlurred && (
                      <button
                        type="button"
                        data-no-thread-link
                        onClick={(e) => { e.stopPropagation(); setQuoteSensitiveRevealed(true); }}
                        className="absolute inset-0 flex flex-col items-center justify-center gap-2"
                      >
                        <span className="inline-flex flex-col items-center gap-1 px-3 py-1.5 rounded-full bg-tertiary border border-app text-xs font-semibold">
                          <EyeOff size={14} />
                          センシティブな内容を表示
                        </span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
            {/* 2026-11-28 0341 #16: 画像のみ引用の画像が編集で消えたら、
                引用枠ごと無言で消えずにプレースホルダを出す
                (引用先の投稿自体は残っているため、誰の引用かは示す)。 */}
            {post.quotePost && isImageOnlyQuote && quotedImages.length === 0 && (
              <div className="mt-3 rounded-2xl border border-app p-3 text-sm text-muted">
                <span className="font-medium text-primary">@{normalizeHandle(post.quotePost.author.username)}</span>
                <span> の引用：引用先の画像は削除されました</span>
              </div>
            )}
            {livePoll && (
              <PollDisplay
                poll={livePoll}
                onVote={(poll) => {
                  setLivePoll(poll);
                  onPollChange?.(poll, post);
                }}
              />
            )}
            {displayImages.length > 0 && <PostImages images={displayImages} meta={displayMeta} />}
            {/* P1-9: 編集中は画像の追加/削除と公開範囲の変更、保存/キャンセルをここに出す */}
            {editing && (
              // 2026-12-14 連続スイープ 1941 #9: 保存中は画像・公開範囲・
              // alt 等の編集コントロールも無効化する。
              <fieldset disabled={editSaving} className="mt-3 rounded-2xl border border-app p-3 bg-tertiary/20 space-y-3 min-w-0" data-no-thread-link onClick={(e) => e.stopPropagation()}>
                <div>
                  <div className="text-xs text-muted mb-1">画像 (最大4枚)</div>
                  <ImageUploadButton
                    images={editImages}
                    setImages={(updater) => {
                      // 2026-12-16 連続スイープ 0341 #10: 関数型更新は
                      // レンダー時クロージャでなく最新の editStateRef に
                      // 適用する (アップロード中に消した画像が完了時に
                      // 復活していた)。
                      const next = typeof updater === "function" ? (updater as (prev: string[]) => string[])(editStateRef.current.images) : updater;
                      setEditImages(next);
                      // 外した画像のメタデータも一緒に落とす
                      setEditMeta((m) => m.filter((x) => next.includes(x.url)));
                    }}
                    onMeta={(meta) => setEditMeta((prev) => [...prev, ...meta])}
                    onUploadingChange={handleEditUploadingChange}
                  />
                  {/* 2026-12-13 日次 #29: alt テキストも編集できるようにする
                      (作成時 PostComposer と同じ入力欄。編集APIは
                      attachmentMeta の alt 更新を受け付ける)。メタが無い
                      画像は kind だけのメタを合成して alt を持たせる。 */}
                  {editImages.map((src, i) => {
                    const kind = getAttachmentKind(src);
                    if (kind !== "image" && kind !== "video") return null;
                    const meta = editMeta.find((m) => m.url === src);
                    return (
                      <input
                        key={`${src}-${i}`}
                        value={meta?.alt || ""}
                        onChange={(e) => {
                          const alt = e.target.value;
                          setEditMeta((prev) =>
                            prev.some((m) => m.url === src)
                              ? prev.map((m) => (m.url === src ? { ...m, alt } : m))
                              : [...prev, { url: src, kind, alt }]
                          );
                        }}
                        maxLength={200}
                        placeholder={`altテキスト（${i + 1}枚目）`}
                        className="mt-1.5 w-full bg-tertiary rounded px-2 py-1 text-xs outline-none"
                        onClick={(e) => e.stopPropagation()}
                      />
                    );
                  })}
                </div>
                <div>
                  <div className="text-xs text-muted mb-1">公開範囲</div>
                  <select
                    value={editVisibility}
                    onChange={(e) => setEditVisibility(e.target.value)}
                    className="input text-sm"
                  >
                    <option value="public">全体公開</option>
                    <option value="followers">フォロワーのみ</option>
                    <option value="close">親しい友達のみ</option>
                    <option value="self">自分だけ</option>
                  </select>
                </div>
                {/* 11:41 #4: 返信制限・センシティブも編集できる */}
                <div>
                  <div className="text-xs text-muted mb-1">返信できるアカウント</div>
                  <select
                    value={editReplyPolicy}
                    onChange={(e) => setEditReplyPolicy(e.target.value)}
                    className="input text-sm"
                  >
                    <option value="everyone">全員が返信可能</option>
                    <option value="following">フォロー中のアカウント</option>
                    <option value="mentioned">メンションされたアカウント</option>
                  </select>
                </div>
                <label className="inline-flex items-center gap-1.5 text-xs text-muted cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={editIsSensitive}
                    onChange={(e) => setEditIsSensitive(e.target.checked)}
                    className="accent-[var(--accent)]"
                  />
                  センシティブな内容を含む
                </label>
                {editError && <div className="text-xs text-red-400">{editError}</div>}
                {/* 2026-11-29 連続スイープ 1941 #18: 同時編集の競合時は再読み込みを促す。 */}
                {editConflict && (
                  <div>
                    <button type="button" className="btn-ghost text-xs" onClick={() => window.location.reload()}>再読み込みする</button>
                  </div>
                )}
                <div className="flex gap-2 justify-end">
                  <button className="btn-ghost" onClick={() => setEditing(false)} disabled={editSaving || editUploading}>キャンセル</button>
                  <button className="btn" onClick={saveEdit} disabled={editSaving || editUploading || expandedEditLength > 500}>{editSaving ? "保存中…" : editUploading ? "アップロード中…" : "保存"}</button>
                </div>
              </fieldset>
            )}
            {displayReplyPolicy && displayReplyPolicy !== "everyone" && (
              <div className="mt-2 text-xs text-muted inline-flex items-center gap-1">
                <Lock size={12} />
                {displayReplyPolicy === "following" ? "返信：フォロー中のアカウントのみ" : "返信：メンションされたアカウントのみ"}
              </div>
            )}
              </div>
              {sensitiveBlurred && (
                <button
                  type="button"
                  data-no-thread-link
                  onClick={(e) => { e.stopPropagation(); setSensitiveRevealed(true); }}
                  className="absolute inset-0 flex flex-col items-center justify-center gap-2"
                >
                  <span className="inline-flex flex-col items-center gap-1 px-3 py-1.5 rounded-full bg-tertiary border border-app text-xs font-semibold">
                    <EyeOff size={14} />
                    センシティブな内容を表示
                  </span>
                </button>
              )}
            </div>
            {/* B-A05: 詳細画面だけ日時行・件数行を出す（Xの詳細レイアウト相当）。
                件数は PostEngagementDetails と同じ導線で一覧モーダルが開く。 */}
            {size === "large" && (
              <>
                <div className="mt-3 pt-3 border-t border-app text-[15px] text-muted">
                  {detailDateTime}
                </div>
                <div className="mt-3 py-3 border-y border-app flex flex-wrap items-center gap-x-5 gap-y-1 text-[15px]">
                  {/* 2026-12-12 連続スイープ 0341 #9: large の件数行に返信件数を出す
                      (X と同じく返信を先頭に)。replyCount は post._count.replies 由来の
                      state で、post:counts の replies 配信でも更新される。0 件のときは出さない。
                      返信一覧は下に並ぶため件数は数値のみ (一覧モーダルは付けない)。 */}
                  {replyCount > 0 && (
                    <span className="inline-flex items-baseline gap-1">
                      <span className="font-bold text-primary tabular-nums">{formatCount(replyCount)}</span>
                      <span className="text-muted">件の返信</span>
                    </span>
                  )}
                  <span className="inline-flex items-baseline gap-1">
                    <PostEngagementDetails postId={post.id} initialTab="reposts" count={rpCount} className="font-bold text-primary" />
                    <span className="text-muted">件のリポスト</span>
                  </span>
                  <span className="inline-flex items-baseline gap-1">
                    <PostEngagementDetails postId={post.id} initialTab="quotes" count={quoteCount} className="font-bold text-primary" />
                    <span className="text-muted">件の引用</span>
                  </span>
                  <span className="inline-flex items-baseline gap-1">
                    <PostEngagementDetails postId={post.id} initialTab="likes" count={likeCount} className="font-bold text-primary" />
                    <span className="text-muted">件のいいね</span>
                  </span>
                  {/* 2026-12-04 連続スイープ 1141 #15: スーパーいいね件数も出す (0 件のときは隠す)。 */}
                  {superLikeCount > 0 && (
                    <span className="inline-flex items-baseline gap-1">
                      <span className="font-bold text-amber-500 tabular-nums">{formatCount(superLikeCount)}</span>
                      <span className="text-muted">件のスーパーいいね</span>
                    </span>
                  )}
                  {(post.viewCount ?? 0) > 0 && (
                    <span className="inline-flex items-baseline gap-1">
                      <span className="font-bold tabular-nums">{formatCount(post.viewCount)}</span>
                      <span className="text-muted">回表示</span>
                    </span>
                  )}
                </div>
              </>
            )}
            <div className={`post-actions ${compact ? "mt-2" : "mt-3"} text-muted text-sm`} data-no-thread-link onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
              {linkToThread && !replyBlocked ? (
                <Link href={`/post/${post.id}?reply=1`} className="icon-action hover:text-[var(--action-reply)]" style={{ "--hover-bg": "var(--action-reply-bg)" } as React.CSSProperties}>
                  <MessageCircle size={actionIconSize} /> {size !== "large" && (<span key={replyCount} className="count-bump tabular-nums">{formatCount(replyCount)}</span>)}
                </Link>
              ) : replyBlocked ? (
                <span className="icon-action opacity-40" title={replyBlockedTitle} aria-disabled={true}>
                  <MessageCircle size={actionIconSize} /> {size !== "large" && (<span className="tabular-nums">{formatCount(replyCount)}</span>)}
                </span>
              ) : (
                // 2026-12-11 連続スイープ 1941 #12: linkToThread が false の
                // 詳細ページ主カードでも、返信アイコンは ?reply=1 へのリンクにする。
                // 従来は onClick のない素の <span> で、押せる見た目のまま無反応だった。
                // 詳細ページ上では同じ URL への遷移になり、autoFocusReply で
                // 返信コンポーザーへフォーカスする。
                <Link href={`/post/${post.id}?reply=1`} className="icon-action hover:text-[var(--action-reply)]" style={{ "--hover-bg": "var(--action-reply-bg)" } as React.CSSProperties}>
                  <MessageCircle size={actionIconSize} /> {size !== "large" && (<span className="tabular-nums">{formatCount(replyCount)}</span>)}
                </Link>
              )}
              <div ref={repostMenuRef} className={`relative ${showRepostMenu ? "z-30" : ""}`}>
                <button type="button" onClick={(e) => { e.stopPropagation(); const next = !showRepostMenu; if (next) setRepostMenuPlacement(computeMenuPlacement(e.currentTarget)); setShowRepostMenu(next); setShowShareMenu(false); setShowMoreMenu(false); }} className={`repost-btn icon-action hover:text-[var(--action-repost)] ${reposted ? "text-[var(--action-repost)]" : ""} ${justReposted ? "just-reposted" : ""}`} style={{ "--hover-bg": "var(--action-repost-bg)" } as React.CSSProperties}>
                  <span className="repost-icon"><Repeat2 size={actionIconSize} /></span>
                  <span className="burst-ring" />
                  {size !== "large" && (<PostEngagementDetails postId={post.id} initialTab="reposts" count={rpCount} />)}
                </button>
                {showRepostMenu && (
                  <div className={`absolute ${repostMenuPlacement.vertical === "up" ? "bottom-full mb-2" : "top-full mt-2"} ${repostMenuPlacement.horizontal === "right" ? "right-0" : "left-0"} w-48 dropdown-menu z-50 max-h-[calc(100dvh-1rem)] !overflow-y-auto overscroll-contain`} data-no-thread-link onClick={(e) => e.stopPropagation()}>
                    <button type="button" onClick={(e) => { e.stopPropagation(); repost(); }} className="w-full text-left px-3 py-2 text-sm hover:bg-tertiary inline-flex items-center gap-2">
                      <Repeat2 size={15} /> {reposted ? "リポストを取り消す" : "リポスト"}
                    </button>
                    {/* 2026-11-29 連続スイープ 1941 #13: 引用付き投稿
                        (quotePostId あり) は引用の引用になるためボタンを無効化する。 */}
                    <button type="button" disabled={!!post.quotePostId} title={post.quotePostId ? "引用付きの投稿は引用できません" : undefined} onClick={(e) => { e.stopPropagation(); setQuoteOpen(true); setShowRepostMenu(false); }} className="w-full text-left px-3 py-2 text-sm hover:bg-tertiary inline-flex items-center gap-2 disabled:opacity-50">
                      <Quote size={15} /> 引用リポスト
                    </button>
                  </div>
                )}
              </div>
              <button
                onClick={(e) => { e.stopPropagation(); if (lpLike.consumeFired()) return; toggleLike(); }}
                onPointerDown={(e) => lpLike.start(e)}
                onPointerUp={lpLike.cancel}
                onPointerLeave={lpLike.cancel}
                onPointerCancel={lpLike.cancel}
                onContextMenu={(e) => e.preventDefault()}
                title={isSuperLiked ? "スーパーいいね済み（長押しで解除）" : "長押しでスーパーいいね"}
                className={`like-btn icon-action hover:text-[var(--action-like)] ${isSuperLiked ? "text-amber-500 super-liked" : isLiked ? "text-[var(--action-like)]" : ""} ${justLiked ? "just-liked" : ""} ${lpLike.pressing ? "scale-125" : ""}`} style={{ "--hover-bg": "var(--action-like-bg)", "--like-color": "var(--action-like)" } as React.CSSProperties}>
                <span className="relative inline-flex items-center justify-center">
                  <Heart size={actionIconSize} className="like-icon" fill={isLiked || isSuperLiked ? "currentColor" : "none"} />
                  <span className="burst-ring" />
                  <span className="spark" style={{ "--sx": "-10px", "--sy": "-8px" } as React.CSSProperties} />
                  <span className="spark" style={{ "--sx": "10px", "--sy": "-8px" } as React.CSSProperties} />
                  <span className="spark" style={{ "--sx": "-10px", "--sy": "8px" } as React.CSSProperties} />
                  <span className="spark" style={{ "--sx": "10px", "--sy": "8px" } as React.CSSProperties} />
                </span>
                {size !== "large" && (<PostEngagementDetails postId={post.id} initialTab="likes" count={likeCount} />)}
              </button>
              {/* 2026-12-04 連続スイープ 1141 #15: スーパーいいね件数をいいねボタンの
                  横に出す (0 件のときは隠す)。 */}
              {superLikeCount > 0 && (
                <span className="inline-flex items-center gap-1 text-amber-500" title="スーパーいいね">
                  <Star size={actionIconSizeSm} fill="currentColor" />
                  <span className="text-xs tabular-nums">{formatCount(superLikeCount)}</span>
                </span>
              )}
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); toggleBookmark(); }}
                className={`like-btn icon-action icon-action-round hover:text-[var(--accent)] ${bookmarked ? "text-[var(--accent)]" : ""} ${justBookmarked ? "just-liked" : ""}`}
                style={{ "--hover-bg": "rgba(88,101,242,.1)" } as React.CSSProperties}
                title={bookmarked ? "ブックマークを解除" : "ブックマークに追加"}
              >
                <Bookmark size={actionIconSizeSm} className="like-icon" fill={bookmarked ? "currentColor" : "none"} />
              </button>
              <div ref={shareMenuRef} className={`relative ${showShareMenu ? "z-30" : ""}`}>
                <button type="button" onClick={(e) => { e.stopPropagation(); const next = !showShareMenu; if (next) setShareMenuPlacement(computeMenuPlacement(e.currentTarget)); setShowShareMenu(next); setShowRepostMenu(false); setShowMoreMenu(false); }} className="icon-action icon-action-round hover:text-[var(--action-share)]" style={{ "--hover-bg": "var(--action-share-bg)" } as React.CSSProperties} title="共有">
                  {copied ? <Check size={actionIconSizeSm} className="text-green-400" /> : <Share2 size={actionIconSizeSm} />}
                </button>
                {showShareMenu && (
                  <div className={`absolute ${shareMenuPlacement.vertical === "up" ? "bottom-full mb-2" : "top-full mt-2"} ${shareMenuPlacement.horizontal === "right" ? "right-0" : "left-0"} w-56 dropdown-menu z-50 max-h-[calc(100dvh-1rem)] !overflow-y-auto overscroll-contain`} data-no-thread-link onClick={(e) => e.stopPropagation()}>
                    <button type="button" onClick={(e) => { e.stopPropagation(); setShowShareMenu(false); setShowSendModal(true); }} className="w-full text-left px-3 py-2 text-sm hover:bg-tertiary inline-flex items-center gap-2">
                      <Send size={14} /> DM/サーバーに送信
                    </button>
                    <button type="button" onClick={(e) => { e.stopPropagation(); copyLink(); }} className="w-full text-left px-3 py-2 text-sm hover:bg-tertiary">リンクをコピー</button>
                    <button type="button" onClick={(e) => { e.stopPropagation(); nativeShare(); }} className="w-full text-left px-3 py-2 text-sm hover:bg-tertiary">共有シートを開く</button>
                  </div>
                )}
              </div>
              {/* P1-13: 閲覧数 (件数のみ)。詳細表示時に加算される。0 件のときは表示しない。
                  詳細画面では件数行に出すため、アクション行には出さない。 */}
              {(post.viewCount ?? 0) > 0 && size !== "large" && (
                <span className="icon-action" title="閲覧数">
                  <Eye size={actionIconSizeSm} /> <span className="tabular-nums">{formatCount(post.viewCount)}</span>
                </span>
              )}
            </div>
          </div>
        </div>
      </article>

      {quoteOpen && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 overflow-y-auto overscroll-contain p-3" data-no-thread-link onClick={() => { if (!quoteUploading) setQuoteOpen(false); }}>
          <div className="card w-full max-w-xl modal-panel my-auto shrink-0" onClick={(e) => e.stopPropagation()}>
            <div className="font-bold text-lg mb-3">引用</div>
            {/* 2026-12-14 連続スイープ 1941 #9: 送信中は入力欄・ピッカー・
                公開範囲を無効化する (成功時の無条件クリアで送信中の入力が
                消えていた)。 */}
            <fieldset disabled={quoteLoading} className="border-0 p-0 m-0 min-w-0">
            <MentionInput
              multiline
              rows={4}
              className="input min-h-[110px] resize-none"
              placeholder="コメントを追加"
              value={quoteText}
              onChange={setQuoteText}
              maxLength={500}
              onSubmit={submitQuote}
            />
            {/* 2026-12-07 日次 #4: 引用にも画像添付 (通常投稿と同じボタン・4枚上限)。 */}
            <div className="mt-2">
              <ImageUploadButton
                images={quoteImages}
                setImages={(updater) => {
                  // 0341 #10: 編集側と同じく最新の引用画像に適用する。
                  const next = typeof updater === "function" ? (updater as (prev: string[]) => string[])(quoteStateRef.current.images) : updater;
                  setQuoteImages(next);
                  // 外した画像のメタデータも一緒に落とす (編集モードと同じ流儀)。
                  setQuoteMeta((m) => m.filter((x) => next.includes(x.url)));
                }}
                onMeta={(meta) => setQuoteMeta((prev) => [...prev, ...meta])}
                disabled={quoteLoading}
                onUploadingChange={handleQuoteUploadingChange}
              />
            </div>
            <div className="mt-3 rounded-2xl border border-app p-3 bg-tertiary/30">
              <div className="text-xs text-muted inline-flex items-center gap-1.5">
                <span className="font-medium text-primary">{post.author.displayName}</span>
                <UserBadge isPrivate={post.author.isPrivate} isVerified={post.author.isVerified} isAdmin={post.author.isAdmin} size={13} />
                <span>@{normalizeHandle(post.author.username)}</span>
              </div>
              <div className="mt-1 text-sm"><MentionText content={displayContent} /></div>
              {/* 2026-12-07 日次 #5: プレビューにも画像・投票を出す (カード本体の引用枠と同じ構成)。 */}
              {displayImages.length > 0 && <PostImages images={displayImages} rounded="rounded-xl" />}
              {livePoll && <PollDisplay poll={livePoll} readOnly />}
            </div>
            <div className="flex items-center justify-between mt-3">
              <div className="flex items-center gap-2">
                <VisibilityPicker value={quoteVisibility} onChange={setQuoteVisibility} compact />
                <CharCountRing length={expandedQuoteLength} max={500} />
              </div>
              <div className="flex gap-2">
                <button className="btn-ghost" onClick={() => setQuoteOpen(false)} disabled={quoteLoading || quoteUploading}>キャンセル</button>
                <button className="btn" onClick={submitQuote} disabled={quoteLoading || quoteUploading || expandedQuoteLength > 500 || (!quoteText.trim() && quoteImages.length === 0)}>{quoteLoading ? "送信中..." : quoteUploading ? "アップロード中…" : "投稿"}</button>
              </div>
            </div>
            </fieldset>
          </div>
        </div>
      )}
      {showSendModal && (
        <SendPostModal
          postUrl={postUrl}
          postAuthorName={post.author.displayName}
          onClose={() => setShowSendModal(false)}
        />
      )}
    </>
  );
}

type PostCardProps = Parameters<typeof PostCard>[0];

// 2026-12-07 軽量化C班: PostCard をメモ化する。ホーム等でソケット新着・
// いいね等のたびに親が setPosts すると、従来は表示中の全カード
// (50〜数百枚) が再レンダリングされていた。post オブジェクト参照が
// 同じカードは再描画を飛ばす。比較から外すもの:
// - index: 入場アニメーションの遅延 (--enter-delay) にしか使わず、
//   マウント後に変わっても見た目は変わらない。
// - コールバック類 (onDelete/onTogglePin/onNotInterested/
//   onBookmarkChange/onLikeChange/onReactionChange/onRepostChange/
//   onPollChange/onPosted): 呼び出し側は安定した useCallback か
//   `() => mutate()` / `() => handleX(p)` で、意味は post に紐づく。
//   post 参照が変われば再描画するため、置き換わった post に対する
//   新しいクロージャは必ず拾われる。session の変化は useSession 経由
//   でカード内部が再描画するため比較対象外でよい。
function arePostCardPropsEqual(prev: PostCardProps, next: PostCardProps): boolean {
  return (
    prev.post === next.post &&
    prev.linkToThread === next.linkToThread &&
    prev.pinned === next.pinned &&
    prev.pinDisabled === next.pinDisabled &&
    prev.size === next.size &&
    prev.compact === next.compact
  );
}

export default memo(PostCard, arePostCardPropsEqual);
