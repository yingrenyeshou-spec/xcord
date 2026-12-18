"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import dynamic from "next/dynamic";
import useSWR from "swr";
import Link from "next/link";
import { Send, Users, Pencil, Pin, Trash2, LogOut, UserPlus, CornerUpLeft, Bell, BellOff, Check, Crown, Shield, ShieldCheck, Timer, MoreVertical, UserMinus, Settings, Lock, Phone, Video, Search, X, Forward } from "lucide-react";
import { getSocket } from "@/lib/socket";
import { usePresenceStatus } from "@/hooks/usePresenceStatus";
import { useActivity } from "@/hooks/useActivity";
import { activityText } from "@/lib/activity";
import { formatClockTime } from "@/lib/utils";
import MentionText from "@/components/MentionText";
import MentionInput from "@/components/MentionInput";
import ImageUploadButton from "@/components/ImageUploadButton";
import VoiceMessageRecorder from "@/components/VoiceMessageRecorder";
import GifPicker from "@/components/GifPicker";
import AttachmentGrid from "@/components/AttachmentGrid";
import ReactionBar, { toReactionItems } from "@/components/ReactionBar";
// 2026-12-14: リアクション追加はホバー/タップ時の操作行内ピッカーだけ。
const EmojiPicker = dynamic(() => import("@/components/EmojiPicker"), { ssr: false });
import { ReplyComposerBanner, ReplyReference } from "@/components/ChatReply";
import Avatar from "@/components/Avatar";
import GroupSettingsModal from "@/components/GroupSettingsModal";
import GroupCallPanel from "@/components/GroupCallPanel";
// 2026-12-09 日次 #7: 転送モーダル (チャンネル画面と同じ dynamic 読み込み)。
const ForwardMessageModal = dynamic(() => import("@/components/ForwardMessageModal"), { ssr: false });
import { useVoiceCall } from "@/contexts/VoiceCallContext";
import { runChatCommand } from "@/lib/chatCommands";
import { getAttachmentKind } from "@/lib/attachments";
import { playUiSound } from "@/lib/uiSounds";
import { uploadPastedFiles } from "@/lib/pasteFiles";

// 2026-11-23 1341 #11: DM 会話画面と同じく !r.ok 時に throw し、SWR の
// error で失敗を表示する。従来は通信障害時に messages が undefined のまま
// 「最初のメッセージを送信しよう」の空表示になり、再試行も無かった。
const fetcher = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) {
    const err: any = new Error(`読み込みに失敗しました (${r.status})`);
    err.status = r.status;
    throw err;
  }
  return r.json();
};

// 2026-11-23 RT-P1-5: タイピング表示のラベル (チャンネル画面の formatTypingLabel と同じ書式)。
function formatGroupTypingLabel(names: string[]): string {
  const safe = names.filter(Boolean).slice(0, 3);
  if (safe.length === 0) return "";
  if (safe.length === 1) return `${safe[0]}が入力中...`;
  if (safe.length === 2) return `${safe[0]}、${safe[1]}が入力中...`;
  return `${safe[0]}、${safe[1]}、他${Math.max(1, names.length - 2)}人が入力中...`;
}

// 2026-11-24 軽量化: リアクション受信の差分更新。ペイロードは
// pushGroupReaction と同じ { messageId, emoji, reacted, userId }。
// チャンネル画面の applyChannelReaction と同じ方式で、該当メッセージの
// reactions だけを書き換える (全件再取得しない)。グループの reactions は
// API が生の { userId, emoji }[] で返すためこの形で扱える。
// 楽観更新とソケット受信の二重適用でも同じ結果になる (冪等)。
function applyGroupReaction(list: any[], data: any, meId?: string): any[] {
  if (!Array.isArray(list) || !data?.messageId || !data?.emoji || !data?.userId) return list;
  return list.map((m) => {
    if (m.id !== data.messageId) return m;
    // 2026-12-16 連続スイープ 0541 #3: APIは集計済み {emoji,count,reacted}。
    // 自分の分は reacted フラグで二重適用 (API応答＋ソケット) を弾く。
    const reactions = (Array.isArray(m.reactions) ? m.reactions : []).map((r: any) => ({ ...r }));
    const item = reactions.find((r: any) => r.emoji === data.emoji);
    const isMe = !!meId && data.userId === meId;
    if (data.reacted) {
      if (item) {
        if (!(isMe && item.reacted)) item.count += 1;
        if (isMe) item.reacted = true;
      } else {
        reactions.push({ emoji: data.emoji, count: 1, reacted: isMe });
      }
    } else if (item) {
      if (!(isMe && !item.reacted)) item.count -= 1;
      if (isMe) item.reacted = false;
    }
    return { ...m, reactions: reactions.filter((r: any) => r.count > 0) };
  });
}

// 2026-12-10 連続スイープ 1341 #7 [Low]: 会話内検索の結果ラベル。
// #voice 付き添付はボイスメッセージ（従来は添付つき結果を一律「画像」と
// 表示していたため、ボイスがヒットしても「画像」と出ていた）。
// DM版 2026-12-10 0541 #9 と同じ。
function searchResultAttachmentLabel(r: any): string {
  const urls: any[] = [...(Array.isArray(r?.images) ? r.images : []), ...(r?.imageUrl ? [r.imageUrl] : [])];
  if (urls.some((u) => typeof u === "string" && u.includes("#voice"))) return "ボイスメッセージ";
  // 2026-12-13 連続スイープ 2341 #60: 動画・音声・ファイルも一律
  // 「画像」にせず種別で出し分ける (DM一覧プレビューと同じ優先順)。
  const kinds = new Set(urls.filter((u) => typeof u === "string").map((u) => getAttachmentKind(u)));
  if (kinds.has("video")) return "動画を送信しました";
  if (kinds.has("audio")) return "音声を送信しました";
  if (kinds.has("image")) return "画像を送信しました";
  if (kinds.has("file")) return "ファイルを送信しました";
  return "画像を送信しました";
}

// 2026-12-11 連続スイープ 1341 #9: ピン留めされたメッセージの一覧
// (チャンネル画面の PinnedMessagesModal と同型)。行クリックで該当メッセージへ
// ジャンプし、×ボタンでピン留めを外す。
function PinnedMessagesModal({ groupId, meId, isGroupAdmin, onClose, onJump, onUnpin, screenshotProtection, windowHidden }: { groupId: string; meId?: string; isGroupAdmin?: boolean; onClose: () => void; onJump?: (messageId: string) => void; onUnpin?: (message: any) => Promise<void> | void; screenshotProtection?: boolean; windowHidden?: boolean }) {
  const { data: pinned, error: pinnedLoadError, mutate } = useSWR(`/api/groups/${groupId}/messages/pinned`, fetcher);
  // 2026-12-13 日次 低優先c: fetcher は !ok で throw するためエラーは
  // SWR の error に入る。読み込み中 (pinned undefined) と合わせて表示し、
  // 真っ白なモーダルにしない。
  const pinnedError = pinnedLoadError
    ? "ピン留めの読み込みに失敗しました"
    : !Array.isArray(pinned) && (pinned as any)?.error
      ? String((pinned as any).error)
      : null;
  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50" onClick={onClose}>
      <div className="card w-[420px] max-w-[calc(100vw-2rem)] max-h-[70dvh] flex flex-col" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-3">
          <h3 className="font-bold flex items-center gap-2"><Pin size={16} /> ピン留めされたメッセージ</h3>
          <button onClick={onClose} className="text-muted hover:text-primary"><X size={18} /></button>
        </div>
        {/* 2026-12-14 連続スイープ 2141 #5: ピン一覧も保護モード
            (誰か1人でもON) では選択・右クリックを止める。 */}
        {/* 2026-12-15 連続スイープ 0541 #10: 本体と同じくウィンドウ非表示時はぼかす。 */}
        <div className={`overflow-y-auto flex-1 space-y-3 ${screenshotProtection ? "select-none" : ""}`} style={screenshotProtection && windowHidden ? { filter: "blur(10px)" } : undefined} onContextMenu={screenshotProtection ? (e) => e.preventDefault() : undefined}>
          {pinnedError && <div className="text-sm text-red-400">{pinnedError}</div>}
          {!pinnedError && pinned === undefined && <div className="text-sm text-muted">読み込み中…</div>}
          {!pinnedError && pinned?.length === 0 && <div className="text-sm text-muted">ピン留めされたメッセージはありません</div>}
          {Array.isArray(pinned) && pinned.map((m: any) => (
            <div key={m.id} className="flex gap-2 rounded-lg p-1 cursor-pointer hover:bg-tertiary" onClick={() => onJump?.(m.id)}>
              <Avatar src={m.sender.avatarUrl} name={m.sender.displayName} size={28} />
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium">{m.sender.displayName} <span className="text-xs text-muted font-normal" title={new Date(m.createdAt).toLocaleString("ja-JP")}>{formatClockTime(m.createdAt)}</span></div>
                {m.replyTo && <ReplyReference message={m.replyTo} className="mb-2" />}
                {m.content && <div className="text-sm break-words">{m.content}</div>}
                {/* 2026-12-12 連続スイープ 0541 グループ #11: 添付のみのピンは
                    本文が空で空欄になっていたため、本体行と同じ AttachmentGrid
                    で添付も描画する (ピン一覧 API は images / imageUrl を含む)。
                    添付クリック (拡大・再生) で行ジャンプが発火しないよう
                    バブリングを止める。 */}
                <div onClick={(e) => e.stopPropagation()}>
                  <AttachmentGrid urls={m.images?.length ? m.images : m.imageUrl ? [m.imageUrl] : []} maxSize={180} allowPrivateFolders={["dm"]} />
                </div>
              </div>
              {/* 2026-12-12 連続スイープ 0541 グループ #11: 解除ボタンは
                  API の canPin (送信者本人・管理人・オーナー) と同じ範囲
                  だけに出す。従来は全行に出て、権限のないメンバーが押すと
                  403 トーストになるだけだった。isGroupAdmin はオーナーを
                  含む (親の定義)。 */}
              {(isGroupAdmin || m.senderId === meId) && (
                <button type="button" title="ピン留めを外す" aria-label="ピン留めを外す" className="shrink-0 self-start text-muted hover:text-primary p-1" onClick={async (e) => { e.stopPropagation(); await onUnpin?.(m); void mutate(); }}>
                  <X size={14} />
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// 2026-12-13 連続スイープ 0541 #27/#29: グループ切替時は key で再マウントする。
// 同じ [id] ルートでは再マウントされず、進行中の非同期処理 (送信・検索・
// 過去読み込み・返信ジャンプ) の完了が切替先の画面 state を汚したり、
// 通話パネル (callVideo) が残って切替先グループの通話へ自動参加したり
// していた。再マウントなら旧インスタンスの setState は破棄され、SWR の
// bound mutate は旧キー側だけを更新する。下書きは sessionStorage から
// 復元されるため失われない。通話自体は VoiceCallContext 側で継続し、
// パネルだけ閉じる (切替先へは参加しない)。
export default function GroupChatPage() {
  const params = useParams();
  const groupId = params?.id as string;
  return <GroupChatPageInner key={groupId || "none"} />;
}

function GroupChatPageInner() {
  const params = useParams();
  const router = useRouter();
  const groupId = params?.id as string;
  const { data: session } = useSession();
  const meId = (session?.user as any)?.id;
  const meName = session?.user?.name || "";

  const { data: group, mutate: mutateGroup } = useSWR(groupId ? `/api/groups/${groupId}` : null, fetcher);
  const { data: messages, error: messagesLoadError, mutate, isValidating } = useSWR(groupId ? `/api/groups/${groupId}/messages` : null, fetcher, {
    // グループの新着はSocket.IOで即時反映。HTTPは表示中のみ10秒間隔で補完。
    refreshInterval: () => (typeof document !== "undefined" && document.visibilityState === "visible" && document.hasFocus() ? 10000 : 0),
    refreshWhenHidden: false,
    refreshWhenOffline: false,
    revalidateOnFocus: true,
  });
  // 2026-11-22 05:41 #1 (DM と同じ問題がグループにもあるため同様に修正):
  // 消えるメッセージは開いたままの画面でも期限で消す。サーバーは取得時にしか
  // 期限切れを除外しないため、描画側で expiresAt を見て除外し、次に期限が来る
  // 時刻までの setTimeout 1 本で nowMs を進める (L-2: 1秒ごとの全体再描画はやめる)。
  const [nowMs, setNowMs] = useState(() => Date.now());
  const isExpired = useCallback((m: any) => !!m?.expiresAt && new Date(m.expiresAt).getTime() <= nowMs, [nowMs]);
  // I-2: タッチ端末ではホバーが無いため、タップした行だけ操作バーを出す
  // (チャンネル画面の activeActionsId / actions-tapped と同型)。
  const [activeActionsId, setActiveActionsId] = useState<string | null>(null);
  // 403 等で {error} が返った場合（非メンバー）は一覧を空にして案内を出す。
  const safeMessages = Array.isArray(messages) ? messages : [];
  const messagesError = !Array.isArray(messages) && (messages as any)?.error ? String((messages as any).error) : null;
  // 2026-12-10 連続スイープ 1341 #6 [Low]: fetcher は !ok で throw するため
  // 403 のとき SWR の data は undefined のままで messagesError には入らない。
  // キックされて開き直した場合は汎用の読み込み失敗＋再試行ではなく、
  // 削除された旨と DM への導線を出す (再試しても同じ 403 になるため) 。
  const messagesForbidden = (messagesLoadError as any)?.status === 403;
  const { data: notifData, mutate: mutateNotif } = useSWR(groupId ? `/api/groups/${groupId}/notifications` : null, fetcher);
  const [text, setText] = useState("");
  const [images, setImages] = useState<string[]>([]);
  // 2026-12-16 連続スイープ 0541 #6: 添付アップロード中は送信を止める (DM版と同じ)。
  // 2026-12-16 連続スイープ 2141 #15: ペースト経路とボタン経路で
  // フラグを分ける。単一フラグだと先に終わった側が false に戻し、
  // もう片方のアップロード中でも送信できて添付が取り残された。
  const [pasteUploading, setPasteUploading] = useState(false);
  const [buttonUploading, setButtonUploading] = useState(false);
  const uploadingImages = pasteUploading || buttonUploading;
  const [showGif, setShowGif] = useState(false);

  // GIF ピッカーで選んだ GIF を画像添付として追加する（最大4件）。
  const addGif = (gif: { url: string; title: string }) => {
    setImages((prev) => (prev.length >= 4 ? prev : [...prev, gif.url]));
    setShowGif(false);
  };
  // 2026-12-16 日次 #11 (DMと同型): ペースト/ドロップ添付。
  const pasteUploadingRef = useRef(false);
  const handlePasteFiles = async (files: File[]) => {
    if (pasteUploadingRef.current) return;
    pasteUploadingRef.current = true;
    setPasteUploading(true);
    try {
      const urls = await uploadPastedFiles(files, "dm", 4 - images.length);
      if (urls.length > 0) setImages((prev) => [...prev, ...urls].slice(0, 4));
    } finally {
      pasteUploadingRef.current = false;
      setPasteUploading(false);
    }
  };
  const [showMembers, setShowMembers] = useState(false);
  // 2026-12-11 連続スイープ 1341 #11: メンバー一覧の絞り込み入力
  // (表示名・ユーザー名で部分一致。空のときは全員表示)。
  const [memberFilter, setMemberFilter] = useState("");
  const filteredMembers = useMemo(() => {
    const q = memberFilter.trim().toLowerCase();
    if (!q) return group?.members || [];
    return (group?.members || []).filter((m: any) =>
      (m.user?.displayName || "").toLowerCase().includes(q) ||
      (m.user?.username || "").toLowerCase().includes(q)
    );
  }, [group?.members, memberFilter]);
  const [showSettings, setShowSettings] = useState(false);
  // 2026-12-09 日次 #7: 転送モーダルに渡すメッセージ (null で閉じる)。
  const [forwardMessage, setForwardMessage] = useState<any>(null);
  const [showNotifMenu, setShowNotifMenu] = useState(false);
  // 2026-11-23 2141 #12: グループ内のメッセージ検索 (チャンネル検索と同じ
  // くくり。API は直近 500 件を復号して絞るため、それより古いものは対象外)。
  const [showSearch, setShowSearch] = useState(false);
  // 2026-12-11 連続スイープ 1341 #9: ピン留めされたメッセージの一覧モーダル。
  const [showPinned, setShowPinned] = useState(false);
  const [searchQ, setSearchQ] = useState("");
  const [searchResults, setSearchResults] = useState<any[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchWindowLimited, setSearchWindowLimited] = useState(false);
  const [searchHasMore, setSearchHasMore] = useState(false);
  const [searchLoadingMore, setSearchLoadingMore] = useState(false);
  // 2026-12-04 1341 #8: 検索の連番ガード。先行クエリの fetch が後続より
  // 遅く返ったときに古い結果で新しい検索を上書きしないためのもの。
  const searchSeqRef = useRef(0);
  // 2026-12-12 連続スイープ 0541 グループ #2: サーバーが返す次窓カーソル
  // (nextCursorCreatedAt / nextCursorId) を保持し、次窓取得に使う
  // (DM検索 0541 #2 と同型)。表示済み最古一致をカーソルにすると
  // 新規一致0件の窓で進まないため。
  const searchNextCursorRef = useRef<{ createdAt: string; id: string } | null>(null);
  // 2026-12-13 連続スイープ 2341 #52: 検索を閉じるときは世代を進めて
  // 飛行中の検索・追加取得の応答を破棄し、全状態をクリアする。従来は
  // 閉じた後に応答が戻ると結果が復活し、開き直したときに旧結果が見えた。
  const closeSearch = () => {
    searchSeqRef.current += 1;
    setShowSearch(false);
    setSearchQ("");
    setSearchResults([]);
    setSearching(false);
    setSearchError(null);
    setSearchHasMore(false);
    setSearchLoadingMore(false);
    setSearchWindowLimited(false);
    searchNextCursorRef.current = null;
  };
  const runSearch = useCallback(async (query: string) => {
    const trimmed = query.trim();
    const seq = ++searchSeqRef.current;
    // 検索開始時に保持カーソルをリセットする (旧クエリのカーソルで
    // 新クエリの次窓を取らない)。
    searchNextCursorRef.current = null;
    setSearchLoadingMore(false);
    if (!trimmed) {
      setSearchResults([]);
      setSearchError(null);
      setSearchHasMore(false);
      setSearchWindowLimited(false);
      setSearching(false);
      return;
    }
    setSearching(true);
    setSearchError(null);
    // 2026-12-07 連続スイープ 1541 #8: 新クエリの開始時に旧結果を消す。
    // 従来は読み込み中に前クエリの結果が表示され続け、速くタップすると
    // 別クエリのメッセージを開けた (ServerSearchModal と同じ方式)。
    setSearchResults([]);
    setSearchHasMore(false);
    try {
      const res = await fetch(`/api/groups/${groupId}/messages/search?q=${encodeURIComponent(trimmed)}`);
      const data = await res.json().catch(() => ({}));
      // 最新のクエリ以外は破棄する (先行クエリの遅延応答)。
      if (seq !== searchSeqRef.current) return;
      if (!res.ok) {
        setSearchError((data as any)?.error || "検索に失敗しました");
        setSearchResults([]);
        return;
      }
      setSearchResults(Array.isArray((data as any)?.results) ? (data as any).results : []);
      setSearchHasMore(!!(data as any)?.hasMore);
      setSearchWindowLimited(!!(data as any)?.windowLimited);
      searchNextCursorRef.current =
        (data as any)?.nextCursorCreatedAt && (data as any)?.nextCursorId
          ? { createdAt: (data as any).nextCursorCreatedAt, id: (data as any).nextCursorId }
          : null;
    } catch {
      if (seq !== searchSeqRef.current) return;
      setSearchError("検索に失敗しました");
      setSearchResults([]);
    } finally {
      if (seq === searchSeqRef.current) setSearching(false);
    }
  }, [groupId]);
  // 2026-11-29 2141 #8 [Low]: 検索結果のページング。サーバーは
  // before / beforeId / limit に対応し hasMore を返すことを確認済み
  // (messages/search/route.ts)。最後の結果をカーソルにして次の 25 件を
  // 追加する。従来は hasMore のときに「さらに結果があります。キーワードを
  // 絞ってください」と出すだけで、最初の 25 件より先に到達できなかった。
  const loadMoreSearchResults = async () => {
    const trimmed = searchQ.trim();
    // 2026-12-12 連続スイープ 0541 グループ #2: 0件の窓でも「もっと見る」
    // を許可する。カーソルはサーバーが返した nextCursor を優先する
    // (新規一致0件でも窓末尾まで進む。DM検索 0541 #2 と同型)。保持
    // カーソルが無い場合のみ従来の表示済み最古一致／読み込み済み履歴の
    // 最古に落とす (重なり分は下の dedupe で除く)。
    const last = searchNextCursorRef.current
      ?? searchResults[searchResults.length - 1]
      ?? (olderMessages.length > 0 ? olderMessages[0] : safeMessages[0]);
    if (!trimmed || !last || searching || searchLoadingMore || !searchHasMore) return;
    // 2026-12-07 blitz #5: runSearch と同じ連番ガード。取得中に新しい
    // クエリを打つと searchSeqRef が進むため、戻った時点で古いページング応答を破棄する。
    const seq = searchSeqRef.current;
    setSearchLoadingMore(true);
    try {
      const res = await fetch(`/api/groups/${groupId}/messages/search?q=${encodeURIComponent(trimmed)}&before=${encodeURIComponent(last.createdAt)}&beforeId=${encodeURIComponent(last.id)}&limit=25`);
      const data = await res.json().catch(() => ({}));
      // 最新のクエリ以外は破棄する (先行ページングの遅延応答)。
      if (seq !== searchSeqRef.current) return;
      if (!res.ok) {
        setSearchError((data as any)?.error || "検索に失敗しました");
        return;
      }
      const more = Array.isArray((data as any)?.results) ? (data as any).results : [];
      const seen = new Set(searchResults.map((r: any) => r.id));
      setSearchResults([...searchResults, ...more.filter((r: any) => !seen.has(r.id))]);
      setSearchHasMore(!!(data as any)?.hasMore);
      setSearchWindowLimited(!!(data as any)?.windowLimited);
      // 追加取得成功時に保持カーソルを次窓へ更新する (失敗時は旧
      // カーソルを残し、同じ窓を再試行できるようにする)。
      searchNextCursorRef.current =
        (data as any)?.nextCursorCreatedAt && (data as any)?.nextCursorId
          ? { createdAt: (data as any).nextCursorCreatedAt, id: (data as any).nextCursorId }
          : null;
    } catch {
      if (seq !== searchSeqRef.current) return;
      setSearchError("検索に失敗しました");
    } finally {
      if (seq === searchSeqRef.current) setSearchLoadingMore(false);
    }
  };
  // 2026-12-13 連続スイープ 2341 #35: 期限切れは検索結果の描画からも
  // 外す (履歴描画・DM検索と同じ)。期限タイマーは下の nextExpiryMs が
  // 検索結果分も含めて張る。
  const visibleSearchResults = searchResults.filter((r: any) => !isExpired(r));
  // 入力のたびに叩かないよう 300ms デバウンスする (DM 一覧の検索と同じ方式)。
  useEffect(() => {
    if (!showSearch) return;
    const t = window.setTimeout(() => { void runSearch(searchQ); }, 300);
    return () => window.clearTimeout(t);
  }, [searchQ, showSearch, runSearch]);
  const [editingId, setEditingId] = useState<string | null>(null);
  // 過去メッセージの読み込み（#10）: 初回は最新50件だけ取り、ボタンを押すたびに
  // さらに古い50件を olderMessages にためる。SWR の再検証は最新50件だけを
  // 返すため、olderMessages を分離しておかないと読み込んだ過去分が消える。
  const [olderMessages, setOlderMessages] = useState<any[]>([]);
  // L-2: 次に期限が来る時刻までの setTimeout 1 本だけを張る。期限付き
  // メッセージが無ければタイマーは走らない。期限が来たら nowMs を進め、
  // isExpired がその行だけ描画から外し、次の期限へ張り直す。
  const nextExpiryMs = useMemo(() => {
    let next = Infinity;
    for (const m of [...safeMessages, ...olderMessages, ...searchResults]) {
      const t = m?.expiresAt ? new Date(m.expiresAt).getTime() : NaN;
      if (Number.isFinite(t) && t > nowMs && t < next) next = t;
    }
    return next === Infinity ? null : next;
  }, [safeMessages, olderMessages, searchResults, nowMs]);
  useEffect(() => {
    if (nextExpiryMs == null) return;
    const t = window.setTimeout(() => setNowMs(Date.now()), Math.max(0, nextExpiryMs - Date.now()));
    return () => window.clearTimeout(t);
  }, [nextExpiryMs]);
  // 2026-11-27 1341 #8: refreshOlderMessages から最新のコピーを読むための
  // ref（useCallback の依存を groupId だけにするため）。下の effect で同期する。
  const olderMessagesRef = useRef<any[]>([]);
  const safeMessagesRef = useRef<any[]>([]);
  // 2026-12-14 連続スイープ 1341 #14 双子: refresh 中の削除・編集を
  // 墓石・編集版として記録し、古いスナップショットで復活させない。
  const deletedMessageIdsRef = useRef<Set<string>>(new Set());
  const editedMessagesRef = useRef<Map<string, any>>(new Map());
  // 2026-12-14 連続スイープ 2141 #6: 編集・ピンの応答／配信は
  // sender・reactions・replyTo を含まない裸オブジェクトのため、
  // editedMessagesRef の値で行を丸ごと置換すると描画が
  // m.sender.avatarUrl で落ちる（引用・リアクションも消える）。
  // 反映するのは content・editedAt・pinned だけに絞り、既存行へ
  // マージする。pinned には時刻が無いため、再取得開始より前に
  // 受けた古いピン状態でサーバーの最新行を巻き戻さないよう
  // 受信時刻 (_receivedAt) と取得開始時刻を比べる。
  const mergeEditedMessage = (m: any, fetchStartedAt?: number) => {
    const edited = editedMessagesRef.current.get(m.id);
    if (!edited) return m;
    const out = { ...m };
    const editedAt = edited.editedAt ? new Date(edited.editedAt).getTime() : 0;
    const baseAt = m.editedAt ? new Date(m.editedAt).getTime() : 0;
    if ("content" in edited && editedAt >= baseAt) {
      out.content = edited.content;
      out.editedAt = edited.editedAt;
    }
    if ("pinned" in edited && (fetchStartedAt === undefined || (edited._receivedAt ?? 0) >= fetchStartedAt)) {
      out.pinned = edited.pinned;
    }
    return out;
  };
  const lastOlderRefreshRef = useRef(0);
  // 2026-12-10 連続スイープ 1341 #3: SWR 再取得で窓が滑ったことの検出用
  // (DM版 2026-12-10 0541 #1 と同じ)。窓の最古が変わらなければ
  // ギャップは生え得ない。
  const lastWindowOldestIdRef = useRef<string | null>(null);
  useEffect(() => { olderMessagesRef.current = olderMessages; }, [olderMessages]);
  useEffect(() => { safeMessagesRef.current = safeMessages; }, [safeMessages]);
  // 返信ジャンプ時の一時ハイライト対象 (DM 画面と同じ)。
  const [replyHighlightId, setReplyHighlightId] = useState<string | null>(null);
  const [hasMoreHistory, setHasMoreHistory] = useState(true);
  // 2026-12-13 1341 #10: 読み切り済み (最古まで取得済み) を記録する。
  // 最新窓が50件に戻っても読み切り済みなら hasMoreHistory を戻さない
  // (DM版 0541 #12 と同じ区別)。
  const historyExhaustedRef = useRef(false);
  const [loadingMore, setLoadingMore] = useState(false);
  // 2026-11-27 2141 #2 [Low]: 返信ジャンプのギャップ埋め（DM版 2026-11-26 0541 #5 と同じ）。
  // jumpToReply の around 窓と最新 50 件の間に未読込の区間ができたとき、その境界を記録する。
  // 自動埋め（fillHistoryGap）が失敗・上限到達した場合は、境界の直上に手動ボタンが出る。
  const [historyGap, setHistoryGap] = useState<{ boundaryId: string; boundaryCreatedAt: string } | null>(null);
  const [fillingGap, setFillingGap] = useState(false);
  const fillingGapRef = useRef(false);
  // グループ通話 (B-32)。callVideo: null = 通話に参加していない。
  const [callVideo, setCallVideo] = useState<boolean | null>(null);
  const [callParticipants, setCallParticipants] = useState<any[]>([]);
  // A1 (2026-11-19): キック／退会時に通話中なら leave() を呼ぶため、
  // VoiceCallContext の最新値を ref 経由で読む (effect の依存配列を
  // 増やすとソケット購読が張り直されるため ref にする)。
  const voiceCall = useVoiceCall();
  const voiceCallRef = useRef(voiceCall);
  voiceCallRef.current = voiceCall;
  const [editText, setEditText] = useState("");
  const editTextRef = useRef("");
  editTextRef.current = editText;
  // 2026-12-14 連続スイープ 1341 #27: 編集保存の送信中ガード。
  const savingEditRef = useRef(false);
  const [savingEdit, setSavingEdit] = useState(false);
  const [replyTo, setReplyTo] = useState<any | null>(null);
  // 2026-12-14 連続スイープ 1341 #22: 返信先が期限切れになったら
  // バナーを解除する (送信のたびにエラーになるのを防ぐ)。
  useEffect(() => {
    if (!replyTo?.expiresAt) return;
    const at = new Date(replyTo.expiresAt).getTime();
    if (!Number.isFinite(at)) return;
    if (at <= Date.now()) {
      setReplyTo(null);
      return;
    }
    const t = window.setTimeout(() => setReplyTo((prev: any) => (prev?.id === replyTo.id ? null : prev)), at - Date.now());
    return () => window.clearTimeout(t);
  }, [replyTo]);


  // 2026-11-26 0541 #10: グループごとの下書き (本文＋返信先) を
  // sessionStorage に保存し、グループ切替時に復元する (DM画面の
  // スクロール位置 `scrollpos:dm:<id>` と同じ方式・同じ保存先)。
  // キーは下の #28 の通りユーザー ID 付き。本文・返信先の変化で即保存し、
  // groupId / アカウントの変化で直前の分を保存してから次を復元する。
  // 送信成功時は setText("") / setReplyTo(null) が走り、保存 effect が
  // キーを消す (送信済み下書きが残らない)。
  const textRef = useRef(text);
  textRef.current = text;
  const replyToRef = useRef(replyTo);
  replyToRef.current = replyTo;
  // 2026-12-13 連続スイープ 2141 #28: 下書きキーはユーザー ID 付きに
  // する。従来はグループ ID のみで、アカウント切替後に前アカウントの
  // 下書き本文と返信引用がそのまま復元された。返信先はオブジェクト
  // 全体ではなく ID のみ保存し、復元時に around 取得で再検証する
  // (メンバー資格・期限切れ・自分がブロックした送信者は API 側で
  // 除外されるため、検証を通った行だけを引用表示する)。
  // キー: `draft:group:<meId>:<groupId>` (本文)、
  //       `draft:group:<meId>:<groupId>:replyToId` (返信先 ID)。
  const draftKeyRef = useRef<string | null>(null);
  const draftRestoreSeqRef = useRef(0);
  // 復元直後の保存 effect はスキップする (復元前の古い本文で新グループの
  // キーを上書きしないため。復元した値は既に保存済みと等しい)。
  const skipNextDraftSaveRef = useRef(false);
  const saveGroupDraft = useCallback((key: string, t: string, r: any | null) => {
    try {
      if (t) sessionStorage.setItem(key, t);
      else sessionStorage.removeItem(key);
      const replyKey = `${key}:replyToId`;
      if (r?.id) sessionStorage.setItem(replyKey, String(r.id));
      else sessionStorage.removeItem(replyKey);
    } catch {}
  }, []);
  useEffect(() => {
    if (!groupId || !meId) return;
    const key = `draft:group:${meId}:${groupId}`;
    if (draftKeyRef.current === key) return;
    if (draftKeyRef.current) {
      saveGroupDraft(draftKeyRef.current, textRef.current, replyToRef.current);
    }
    const hadPreviousKey = draftKeyRef.current !== null;
    draftKeyRef.current = key;
    skipNextDraftSaveRef.current = true;
    const seq = ++draftRestoreSeqRef.current;
    try {
      // 旧キー (ユーザー ID なし) は前アカウントのものかもしれない
      // ため読まずに消す。
      sessionStorage.removeItem(`draft:group:${groupId}`);
      sessionStorage.removeItem(`draft:group:${groupId}:replyTo`);
      // セッション確定前に打ち始めた本文は上書きしない。
      if (hadPreviousKey || !textRef.current) {
        setText(sessionStorage.getItem(key) || "");
      }
      const savedReplyId = sessionStorage.getItem(`${key}:replyToId`);
      setReplyTo(null);
      if (savedReplyId) {
        void (async () => {
          try {
            const res = await fetch(`/api/groups/${groupId}/messages?around=${encodeURIComponent(savedReplyId)}`);
            if (!res.ok) throw new Error("reply restore failed");
            const rows = await res.json().catch(() => []);
            if (seq !== draftRestoreSeqRef.current || draftKeyRef.current !== key) return;
            const target = Array.isArray(rows) ? rows.find((m: any) => m.id === savedReplyId) : null;
            if (target && !target.isSystem && !(target.expiresAt && new Date(target.expiresAt).getTime() <= Date.now())) {
              setReplyTo(target);
            } else {
              // 期限切れ・削除・ブロック・資格喪失で検証を通らない
              // 返信先は保存分も消す。
              try { sessionStorage.removeItem(`${key}:replyToId`); } catch {}
            }
          } catch {
            if (seq === draftRestoreSeqRef.current && draftKeyRef.current === key) {
              try { sessionStorage.removeItem(`${key}:replyToId`); } catch {}
            }
          }
        })();
      }
    } catch {
      setText("");
      setReplyTo(null);
    }
  }, [groupId, meId, saveGroupDraft]);
  useEffect(() => {
    if (!groupId || !meId) return;
    const key = `draft:group:${meId}:${groupId}`;
    if (draftKeyRef.current !== key) return;
    if (skipNextDraftSaveRef.current) {
      skipNextDraftSaveRef.current = false;
      return;
    }
    saveGroupDraft(key, text, replyTo);
  }, [groupId, meId, text, replyTo, saveGroupDraft]);
  const bottomRef = useRef<HTMLDivElement>(null);
  const messagesViewportRef = useRef<HTMLDivElement>(null);
  // リアクション連打ガード: 同じメッセージ+絵文字への送信中は2回目を送らない。
  const reactingRef = useRef<Set<string>>(new Set());
  // 2026-12-07 連続スイープ 2141 #9: 削除の送信中ガード用 (reactingRef と同じ)。
  const deletingRef = useRef<Set<string>>(new Set());
  // 2026-12-12 連続スイープ 0541 グループ #7: ピン留めの送信中ガード用
  // (deletingRef と同じメッセージID単位)。連打で 2 回目が逆の値を送り、
  // ピン留め直後に解除されるのを防ぐ。
  const pinningRef = useRef<Set<string>>(new Set());
  // 送信中ガード: Enter 連打で同じメッセージを 2 通送らない (投稿コンポーザーと同じ方式)。
  const sendingRef = useRef(false);
  // 2026-12-11 連続スイープ 2141 グループ #10: 退出の送信中ガード (sendingRef と同じ方式)。
  // ガードが無いとダブルクリックで 2回目の DELETE が 403 になり、退出成功なのに
  // 「退出に失敗しました」トーストが出た。state はボタン無効化用。
  const leavingRef = useRef(false);
  const [leaving, setLeaving] = useState(false);

  // 2026-11-23 RT-P1-5: グループDMのタイピング表示 (DM・チャンネルと同じ仕組み)。
  // サーバー側の group:typing ハンドラは未実装のため、サーバーパッチ適用までは
  // emit しても中継されない (レポート参照)。クライアント側は先に実装しておく。
  const [typingUsers, setTypingUsers] = useState<{ userId: string; name: string }[]>([]);
  const typingTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const typingStopTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const typingHeartbeatTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const typingActiveRef = useRef(false);
  const lastTypingEmitRef = useRef(0);
  const stopGroupTyping = () => {
    typingActiveRef.current = false;
    if (typingStopTimer.current) { clearTimeout(typingStopTimer.current); typingStopTimer.current = null; }
    if (typingHeartbeatTimer.current) { clearInterval(typingHeartbeatTimer.current); typingHeartbeatTimer.current = null; }
    const sock = getSocket();
    if (sock.connected) sock.emit("group:typing", { groupId, active: false });
  };
  const startGroupTyping = () => {
    const sock = getSocket();
    if (!sock.connected || !meId) return;
    if (!typingActiveRef.current) {
      typingActiveRef.current = true;
      sock.emit("group:typing", { groupId, active: true });
    }
    if (typingStopTimer.current) clearTimeout(typingStopTimer.current);
    typingStopTimer.current = setTimeout(stopGroupTyping, 3500);
    if (!typingHeartbeatTimer.current) {
      typingHeartbeatTimer.current = setInterval(() => {
        if (!typingActiveRef.current || !text.trim()) return;
        const socket = getSocket();
        if (socket.connected) socket.emit("group:typing", { groupId, active: true });
      }, 2500);
    }
  };
  const handleGroupTextChange = (v: string) => {
    setText(v);
    if (!v.trim()) stopGroupTyping();
    else startGroupTyping();
  };

  const notifyLevel: "all" | "mentions" | "none" = notifData?.level || "all";
  const setNotifyLevel = async (level: "all" | "mentions" | "none") => {
    mutateNotif({ level }, { revalidate: false });
    setShowNotifMenu(false);
    try {
      const res = await fetch(`/api/groups/${groupId}/notifications`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ level }),
      });
      // 2026-11-17 13:41 #1: 失敗時は楽観更新をサーバー値へ戻し、無言にしない。
      // (savePrivacy と同じく mutateNotif() で再取得する)。
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        mutateNotif();
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "通知設定の保存に失敗しました", kind: "discord" } }));
      }
    } catch {
      mutateNotif();
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "通知設定の保存に失敗しました", kind: "discord" } }));
    }
  };
  const NOTIFY_OPTIONS: { value: "all" | "mentions" | "none"; label: string }[] = [
    { value: "all", label: "すべて通知" },
    { value: "mentions", label: "メンションのみ" },
    { value: "none", label: "通知しない" },
  ];

  // プライバシー設定 (消えるメッセージ + スクショ防止)。サーバー側
  // (/api/groups/[id]/privacy) と { disappearSeconds, screenshotProtection } で共有する。
  const { data: privacy, mutate: mutatePrivacy } = useSWR(groupId ? `/api/groups/${groupId}/privacy` : null, fetcher);
  // 2026-12-14 連続スイープ 2141 #14: 読込前は既定値 (0 / false) が
  // 表示されるため、そのまま操作すると他方設定を既定値で上書きした。
  // 読込完了まで操作を無効化し、送信も変更フィールドだけにする
  // (API は部分更新対応。DM版 privacyLoaded と同じ方式)。
  const privacyLoaded = privacy !== undefined && !(privacy as any)?.error;
  const disappearSeconds: number = privacy?.disappearSeconds ?? 0;
  // 2026-12-14 連続スイープ 2141 #5: screenshotProtection は
  // 「誰か1人でもON」の有効値 (全員画面に効く)。トグルは自分の
  // 設定値 ownScreenshotProtection で表示・切り替える (DM画面と同型)。
  const screenshotProtection: boolean = !!privacy?.screenshotProtection;
  const ownScreenshotProtection: boolean = !!privacy?.ownScreenshotProtection;
  const anyScreenshotProtection: boolean = !!privacy?.anyScreenshotProtection;
  const [showPrivacyMenu, setShowPrivacyMenu] = useState(false);
  const DISAPPEAR_OPTIONS: { value: number; label: string }[] = [
    { value: 0, label: "オフ" },
    { value: 10, label: "10秒" },
    { value: 60, label: "1分" },
    { value: 3600, label: "1時間" },
    { value: 86400, label: "24時間" },
    { value: 604800, label: "7日" },
  ];
  const disappearLabel = (sec: number) => DISAPPEAR_OPTIONS.find((o) => o.value === sec)?.label ?? "オフ";
  const savePrivacy = async (patch: { disappearSeconds?: number; screenshotProtection?: boolean }) => {
    if (!privacyLoaded) return;
    const next = { disappearSeconds, screenshotProtection: ownScreenshotProtection, ...patch };
    // 他メンバーがONなら自分のトグルを切っても保護は残る。
    const otherScreenshotProtection = anyScreenshotProtection && !ownScreenshotProtection;
    mutatePrivacy(
      {
        ...privacy,
        ...next,
        ownScreenshotProtection: next.screenshotProtection,
        anyScreenshotProtection: next.screenshotProtection || otherScreenshotProtection,
        screenshotProtection: next.screenshotProtection || otherScreenshotProtection,
      },
      { revalidate: false }
    );
    // 2026-11-18 日次 #14: 失敗時は楽観更新をサーバー値へ戻し、無言にしない
    // (setNotifyLevel と同じ方式)。
    try {
      const res = await fetch(`/api/groups/${groupId}/privacy`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        mutatePrivacy();
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "プライバシー設定の保存に失敗しました", kind: "discord" } }));
      }
    } catch {
      mutatePrivacy();
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "プライバシー設定の保存に失敗しました", kind: "discord" } }));
    }
  };

  // スクショ防止がオンの間は、ウィンドウからフォーカスが外れたりタブが
  // 隠れたりしたらメッセージ一覧をぼかして隠す。フォーカスが戻れば解除。
  const [windowHidden, setWindowHidden] = useState(false);
  useEffect(() => {
    if (!screenshotProtection) { setWindowHidden(false); return; }
    const update = () => setWindowHidden(document.hidden || !document.hasFocus());
    update();
    window.addEventListener("blur", update);
    window.addEventListener("focus", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.removeEventListener("blur", update);
      window.removeEventListener("focus", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, [screenshotProtection]);
  // 透かし用の表示名と日付 (自分の名前がスクショに残る抑止)。
  const watermarkText = `${meName || "あなた"} · ${new Date().toLocaleDateString("ja-JP")}`;

  const memberIds = useMemo(() => (group?.members || []).map((m: any) => m.user.id), [group?.members]);
  const presence = usePresenceStatus(memberIds);
  // 2026-11-23 RT-P1-1 (一部): グループ画面のメンバー一覧にもアクティビティを表示する。
  // useActivity.ts 自体は編集しない (B班が編集中のため、フックは読むだけ)。
  const memberActivities = useActivity(memberIds);
  const onlineCount = memberIds.filter((id: string) => presence[id]?.online).length;

  const isOwner = !!group && group.creatorId === meId;
  const myMembership = group?.members?.find((m: any) => m.user.id === meId);
  const isGroupAdmin = isOwner || !!myMembership?.isAdmin;

  // 2026-12-10 連続スイープ 0541 #4 (DM版 2026-11-27 1341 #5 と同じ方式):
  // markRead の送信集約・再送用。既読 API は 10回/分のため、活発なグループで
  // 新着のたびに即送ると 429 で黙って捨てられ、開いているのに未読バッジが
  // 残った。1 秒に 1 回へ集約し、429 なら pending に残して 61 秒後に送り直す。
  const markReadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const markReadRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 2026-12-16 連続スイープ 2141 #11: pending には既読上限 (upTo) も
  // 保持する。429 リトライで上限なしに再送すると、その間に届いた未見の
  // 新着まで既読化してしまうため。
  const markReadPendingRef = useRef<{ id: string; upTo: string } | null>(null);

  // 2026-12-10 連続スイープ 0541 #8: 「ここから新着」の境界。画面を開いた
  // 時点で未読だった最初のメッセージを覚えておく。サーバー確定の最初の
  // レスポンスでのみ判定する (キャッシュの古い既読状態では判定しない)。
  const [firstUnreadId, setFirstUnreadId] = useState<string | null>(null);
  const unreadCapturedFor = useRef<string | null>(null);

  // このグループの未読を既読にする(開いた時・開いたまま新着を受けた時・タブに戻った時)。
  // 以前はグループ画面から既読APIが一度も呼ばれず、赤バッジが消えなかった。
  const sendMarkRead = useCallback(async (targetId: string, upTo: string) => {
    try {
      const res = await fetch(`/api/groups/${targetId}/read`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ upToCreatedAt: upTo }),
      });
      if (res.status === 429) {
        // #11: リトライでも同じ upTo を保持する。ただし待機中に新しい
        // markRead() が来ていればそちらの上限が新しいので上書きしない。
        if (!markReadPendingRef.current || markReadPendingRef.current.id !== targetId) {
          markReadPendingRef.current = { id: targetId, upTo };
        }
        if (markReadRetryTimerRef.current) window.clearTimeout(markReadRetryTimerRef.current);
        markReadRetryTimerRef.current = setTimeout(() => {
          markReadRetryTimerRef.current = null;
          const pending = markReadPendingRef.current;
          if (pending && pending.id === targetId) {
            markReadPendingRef.current = null;
            void sendMarkRead(pending.id, pending.upTo);
          }
        }, 61_000);
      }
    } catch {
      // 通信失敗は pending に残さず、次回 markRead() で送り直す。
    }
  }, []);

  const markRead = useCallback(() => {
    if (!groupId || typeof document === "undefined" || document.visibilityState !== "visible") return;
    // 2026-12-10 連続スイープ 0541 #8: 既読化したら読み込み済みの履歴側も
    // read:true に楽観更新する。最新 50 件は SWR キャッシュ側もここで更新
    // する (DM版 2026-11-26 0541 #6 の stale 問題と同じ罠。SWR 再取得任せ
    // だけだと古いコピーの read:false が残り、区切り補正 effect が「まだ
    // 未読」と誤認して区切りを復活させてしまう)。
    setOlderMessages((prev) => (prev.some((m: any) => m.senderId !== meId && !m.read) ? prev.map((m: any) => (m.senderId !== meId ? { ...m, read: true } : m)) : prev));
    mutate((prev: any) => (Array.isArray(prev) ? prev.map((m: any) => (m.senderId !== meId && !m.read ? { ...m, read: true } : m)) : prev), false);
    // 既読化したら「新着メッセージ」区切りも即消す。
    setFirstUnreadId(null);
    window.dispatchEvent(new CustomEvent("app:toast-dismiss", { detail: { tag: `grp-${groupId}` } }));
    // 送信は 1 秒に 1 回へ集約する。タイマー動作中の呼び出しは pending に
    // まとめて 1 秒後に 1 回だけ送る。429 で残った pending は次回フォーカス／
    // 次新着の markRead() か 61 秒後の自動リトライで送り直す。
    // #11: 上限は markRead した時点の時刻。新着のたびに markRead が
    // 呼ばれるため集約中は上限も進むが、送信・リトライ時点の時刻では
    // 既読化しない。
    markReadPendingRef.current = { id: groupId, upTo: new Date().toISOString() };
    if (markReadTimerRef.current) return;
    markReadTimerRef.current = setTimeout(() => {
      markReadTimerRef.current = null;
      const target = markReadPendingRef.current;
      markReadPendingRef.current = null;
      if (target) void sendMarkRead(target.id, target.upTo);
    }, 1000);
  }, [groupId, meId, mutate, sendMarkRead]);

  // 2026-12-10 連続スイープ 0541 #4 (DM版と同じ): グループ切替・離脱時に
  // 未送信の既読化があれば即送る。タイマーを残したままだと古いグループへの
  // 既読化が遅れる・消える。制限窓の最中なら即送も 429 になるが、その場合は
  // pending が残り 61 秒後の自動リトライで届く。
  useEffect(() => {
    return () => {
      if (markReadTimerRef.current) {
        window.clearTimeout(markReadTimerRef.current);
        markReadTimerRef.current = null;
      }
      if (markReadRetryTimerRef.current) {
        window.clearTimeout(markReadRetryTimerRef.current);
        markReadRetryTimerRef.current = null;
      }
      const pending = markReadPendingRef.current;
      markReadPendingRef.current = null;
      if (pending) void sendMarkRead(pending.id, pending.upTo);
    };
  }, [groupId, sendMarkRead]);

  // 2026-11-24 1341 #7: フォーカス／タブ復帰時の既読化も、0541 #6 の
  // onNew 経路と同じ nearBottom (<160px) 判定でゲートする。過去ログを
  // 読んでいる最中に別タブへ行き戻っても、末尾付近でなければ既読にしない。
  // (onNew 経路と自動スクロール判定と同じ式を使う)
  const isNearBottom = useCallback(() => {
    const el = bottomRef.current?.parentElement;
    return !el || el.scrollHeight - el.scrollTop - el.clientHeight < 160;
  }, []);

  useEffect(() => {
    markRead();
    const onVisible = () => { if (document.visibilityState === "visible" && isNearBottom()) markRead(); };
    const onFocus = () => { if (isNearBottom()) markRead(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onFocus);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onFocus);
    };
  }, [markRead, isNearBottom]);

  // グループ切替時は読み込んだ過去分を捨てる。
  // 2026-11-26 1341 #7/#8: 同じ [id] ルートのため再マウントされず、
  // 添付画像・「入力中…」・通話中バナーが前のグループのまま残る。
  // 送信時クリアだけでは別グループへ誤送信・誤表示になるため、ここで全て捨てる。
  useEffect(() => {
    setOlderMessages([]);
    setHasMoreHistory(true);
    historyExhaustedRef.current = false;
    setLoadingMore(false);
    // 2026-11-27 2141 #2: ギャップ埋めの状態も前のグループのものは捨てる。
    setHistoryGap(null);
    setFillingGap(false);
    fillingGapRef.current = false;
    setImages([]);
    setTypingUsers([]);
    setCallParticipants([]);
    // 2026-12-13 連続スイープ 0541 #29: 通話パネルも閉じる (残すと
    // 切替先グループの通話へ自動参加する)。key 再マウントでも初期化
    // されるが、意図を明示するためここでも落とす。
    setCallVideo(null);
    // 2026-12-13 連続スイープ 2341 #52: グループ切替時も検索を閉じて
    // 世代を進める (前のグループの検索結果・飛行中応答を持ち込まない)。
    searchSeqRef.current += 1;
    setShowSearch(false);
    setSearchQ("");
    setSearchResults([]);
    setSearching(false);
    setSearchError(null);
    setSearchHasMore(false);
    setSearchLoadingMore(false);
    setSearchWindowLimited(false);
    searchNextCursorRef.current = null;
    // 2026-12-10 連続スイープ 0541 #8: 新着区切りも前のグループのものは捨てる。
    unreadCapturedFor.current = null;
    setFirstUnreadId(null);
  }, [groupId]);

  // 最新窓が 50 件未満で過去分も未読込なら、それ以上古いメッセージは無い。
  // 2026-12-13 1341 #10: 逆に窓が 50 件に戻ったら (49 件のグループを
  // 開いたまま連投で窓が滑り最古が窓外へ出た場合) hasMoreHistory を
  // true へ戻す。従来は一度 false になると切替まで戻らなかった。
  // 読み切り済み (historyExhaustedRef) は戻さない。
  useEffect(() => {
    if (!Array.isArray(messages)) return;
    if (messages.length >= 50) {
      if (!historyExhaustedRef.current) setHasMoreHistory(true);
    } else if (olderMessages.length === 0) {
      setHasMoreHistory(false);
    }
  }, [messages, olderMessages.length]);

  // 2026-12-10 連続スイープ 0541 #8: 新着区切りの最初の取得。サーバー確定の
  // 最初のレスポンスでのみ、最新 50 件から最初の未読 (自分以外・read:false)
  // を取る。システムメッセージ行は区切りの対象外。
  useEffect(() => {
    if (!groupId || !Array.isArray(messages) || isValidating || unreadCapturedFor.current === groupId) return;
    unreadCapturedFor.current = groupId;
    const first = messages.find((m: any) => m.senderId !== meId && !m.read && !m.isSystem);
    setFirstUnreadId(first?.id ?? null);
  }, [messages, groupId, isValidating, meId]);

  // さらに古いメッセージを読み込む。追加した分だけスクロール位置を補正して、
  // 読んでいた場所が飛ばないようにする（チャンネル画面と同じ仕組み）。
  // 複合カーソル (createdAt, id) で辿る。境界の同一ミリ秒メッセージも
  // id で重複除去する（安全のため残す）。
  const loadMoreHistory = async () => {
    if (!safeMessages.length || loadingMore || !hasMoreHistory) return;
    setLoadingMore(true);
    const viewport = messagesViewportRef.current;
    const prevHeight = viewport?.scrollHeight || 0;
    const prevTop = viewport?.scrollTop || 0;
    try {
      const merged = [...olderMessages, ...safeMessages];
      const oldest = merged[0];
      const older = await fetcher(`/api/groups/${groupId}/messages?before=${encodeURIComponent(oldest.createdAt)}&beforeId=${encodeURIComponent(oldest.id)}`);
      // 2026-11-19 13:41 #13: 非配列レスポンス（{error} 等）も失敗として
      // トーストを出す。無言で return しない。
      if (!Array.isArray(older)) {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "過去メッセージの読み込みに失敗しました", kind: "discord" } }));
        return;
      }
      if (older.length < 50) { setHasMoreHistory(false); historyExhaustedRef.current = true; }
      if (older.length === 0) return;
      const prevIds = new Set(merged.map((m: any) => m.id));
      const fresh = older.filter((m: any) => !prevIds.has(m.id));
      if (fresh.length === 0) return;
      setOlderMessages((prev) => [...fresh, ...prev]);
      requestAnimationFrame(() => {
        if (viewport) viewport.scrollTop = prevTop + (viewport.scrollHeight - prevHeight);
      });
    } catch {
      // 2026-11-19 13:41 #13: fetcher の throw（通信失敗・!ok）を
      // 未処理の rejection にせず、失敗をトーストで知らせる。
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "過去メッセージの読み込みに失敗しました", kind: "discord" } }));
    } finally {
      setLoadingMore(false);
    }
  };

  // 2026-11-27 2141 #2 [Low]: 返信ジャンプのギャップ埋め。jumpToReply の
  // around 窓（前後 25 件）と最新 50 件の間に未読込の区間ができると、
  // loadMoreHistory は merged[0] より前しか読まないため、その区間は二度と
  // 表示されなかった。最新 50 件の最古（boundary）を起点に before ページン
  // グで新しい方から埋め、既知のメッセージ（around 窓）に当たるか履歴が尽
  // きたら完了とする。失敗・20 ページ上限到達時は historyGap を残し、手動
  // ボタンで再試行できる。ギャップが閉じたら true、残ったら false を返す。
  // DM版 2026-11-26 0541 #5 と同じ方式で、取得先だけグループの
  // /api/groups/${groupId}/messages に変えている。
  const fillHistoryGap = async (boundary: { id: string; createdAt: string }, knownIds: Set<string>): Promise<boolean> => {
    if (fillingGapRef.current) return false;
    fillingGapRef.current = true;
    setFillingGap(true);
    try {
      let cursor = boundary;
      for (let page = 0; page < 20; page++) {
        let batch: any;
        try {
          batch = await fetcher(`/api/groups/${groupId}/messages?before=${encodeURIComponent(cursor.createdAt)}&beforeId=${encodeURIComponent(cursor.id)}`);
        } catch {
          window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "間のメッセージの読み込みに失敗しました", kind: "discord" } }));
          return false;
        }
        if (!Array.isArray(batch) || batch.length === 0) {
          setHasMoreHistory(false);
          historyExhaustedRef.current = true;
          setHistoryGap(null);
          return true;
        }
        const fresh = batch.filter((m: any) => !knownIds.has(m.id));
        const hitKnown = batch.some((m: any) => knownIds.has(m.id));
        if (fresh.length > 0) {
          setOlderMessages((prev: any[]) => {
            const seen = new Set<string>();
            const all = [...prev, ...fresh].filter((m: any) => (seen.has(m.id) ? false : (seen.add(m.id), true)));
            all.sort((a: any, b: any) => {
              const d = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
              return d !== 0 ? d : (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
            });
            return all;
          });
          fresh.forEach((m: any) => knownIds.add(m.id));
        }
        // 既知のメッセージに当たった＝around 窓に到達したのでギャップは閉じた。
        // 50 件未満＝それより古い履歴は無いので同じく閉じた。
        if (hitKnown || batch.length < 50) {
          if (batch.length < 50) { setHasMoreHistory(false); historyExhaustedRef.current = true; }
          setHistoryGap(null);
          return true;
        }
        // batch は時系列昇順（API が反転して返す）なので先頭が最古。
        cursor = { id: batch[0].id, createdAt: batch[0].createdAt };
      }
      // 20 ページ（1000 件）でも埋まらない巨大なギャップは手動再試行に残す。
      return false;
    } finally {
      fillingGapRef.current = false;
      setFillingGap(false);
    }
  };

  // 読み込んだ過去分 + 最新 50 件を id 重複なしでつなげる。
  // 2026-11-22 05:41 #1: 取得後に期限を迎えたものも描画から外す。
  const displayMessages = useMemo(() => {
    // 2026-12-14 連続スイープ 1341 #18: around 窓を olderMessages
    // へ入れるため、連結順のままだと新しい塊が先に来て表示順が
    // 崩れた。(createdAt, id) でソートし、重複は safeMessages
    // (最新窓) の新しいコピーを優先する。
    const withReplyState = (m: any) => {
      // #6: 裸オブジェクトの丸ごと spread はやめ、選択マージにする。
      const base = mergeEditedMessage(m);
      if (base.replyTo && !base.replyTo.deleted && !base.replyTo.expired) {
        if (deletedMessageIdsRef.current.has(base.replyTo.id)) {
          return { ...base, replyTo: { id: base.replyTo.id, deleted: true } };
        }
        if (base.replyTo.expiresAt && new Date(base.replyTo.expiresAt).getTime() <= nowMs) {
          return { ...base, replyTo: { id: base.replyTo.id, expired: true } };
        }
      }
      return base;
    };
    const byId = new Map<string, any>();
    for (const m of olderMessages) {
      if (!isExpired(m) && !deletedMessageIdsRef.current.has(m.id)) byId.set(m.id, withReplyState(m));
    }
    for (const m of safeMessages) {
      if (!isExpired(m) && !deletedMessageIdsRef.current.has(m.id)) byId.set(m.id, withReplyState(m));
    }
    return Array.from(byId.values()).sort((a: any, b: any) => {
      const d = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      return d !== 0 ? d : (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    });
  }, [olderMessages, safeMessages, isExpired, nowMs]);

  // 2026-12-10 連続スイープ 0541 #8 (DM版 2026-11-26 0541 #6 と同じ補正):
  // 未読 50 件超のとき区切りがずれる問題。loadMoreHistory／jumpToReply で
  // 古い履歴が増えたら、displayMessages 全体から最古の未読を取り直し、
  // より古い未読が見つかったときだけ区切りを上に動かす (新しい方へは
  // 動かさない。markRead が read:true に楽観更新するため、既読済みのコピーを
  // 未読と誤認しない)。未読 0 件のときは区切りを消す。
  useEffect(() => {
    if (!groupId || unreadCapturedFor.current !== groupId) return;
    const idx = displayMessages.findIndex((m: any) => m.senderId !== meId && !m.read && !m.isSystem);
    if (idx === -1) {
      if (firstUnreadId !== null) setFirstUnreadId(null);
      return;
    }
    if (firstUnreadId === null) {
      setFirstUnreadId(displayMessages[idx].id);
      return;
    }
    const curIdx = displayMessages.findIndex((m: any) => m.id === firstUnreadId);
    if (curIdx === -1 || idx < curIdx) setFirstUnreadId(displayMessages[idx].id);
  }, [displayMessages, groupId, firstUnreadId, meId]);

  // 2026-11-27 1341 #8 [Low]: 読み込み済みの古い履歴の再検証。SWR の 30 秒
  // リフレッシュは最新 50 件だけを再取得し、olderMessages はソケット断中の
  // 編集・削除・リアクションを拾わない。ソケット再接続／ウィンドウフォーカス
  // 時に、読み込み済みの古い範囲も before ページングで再取得し、範囲内のコ
  // ピーを最新版で置き換える（範囲内でサーバーに無くなったもの＝削除・期限
  // 切れは落とす。範囲外＝再取得の下限より古いものは未検証のため残す）。
  // 30 秒のスロットル付き。失敗時は無言で次回に譲る（バックグラウンドの再
  // 検証のためトーストは出さない）。DM版 2026-11-26 0541 #8 と同じ方式で、
  // 取得先だけグループの /api/groups/${groupId}/messages に変えている。
  const refreshOlderMessages = useCallback(async (opts?: { force?: boolean }) => {
    const older = olderMessagesRef.current;
    const latest = safeMessagesRef.current;
    if (!groupId || older.length === 0 || latest.length === 0) return;
    // 2026-12-10 連続スイープ 1341 #3: force は SWR 再取得での窓スライド
    // 検出からの呼び出し用で、30 秒スロットルを迦回する (DM版 0541 #1 と同じ) 。
    if (!opts?.force && Date.now() - lastOlderRefreshRef.current < 30000) return;
    lastOlderRefreshRef.current = Date.now();
    const refreshStartedAt = Date.now();
    const latestOldest = latest[0];
    const knownIds = new Set<string>(older.map((m: any) => m.id));
    const oldestLoadedId = older[0].id;
    const cmpMsg = (a: any, b: any) => {
      const d = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      return d !== 0 ? d : (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    };
    let cursor = { id: latestOldest.id, createdAt: latestOldest.createdAt };
    const fresh: any[] = [];
    try {
      for (let page = 0; page < 20; page++) {
        const batch = await fetcher(`/api/groups/${groupId}/messages?before=${encodeURIComponent(cursor.createdAt)}&beforeId=${encodeURIComponent(cursor.id)}`);
        if (!Array.isArray(batch) || batch.length === 0) break;
        fresh.push(...batch);
        if (batch.some((m: any) => m.id === oldestLoadedId) || batch.some((m: any) => knownIds.has(m.id))) break;
        if (batch.length < 50) break;
        cursor = { id: batch[0].id, createdAt: batch[0].createdAt };
      }
    } catch {
      return;
    }
    if (fresh.length === 0) return;
    const liveFresh = fresh
      .filter((m: any) => !deletedMessageIdsRef.current.has(m.id))
      .map((m: any) => mergeEditedMessage(m, refreshStartedAt));
    const freshById = new Map<string, any>(liveFresh.map((m: any) => [m.id, m]));
    // 再取得した範囲の最古（＝再検証の下限）。
    const oldestFresh = fresh.reduce((a: any, b: any) => (cmpMsg(a, b) <= 0 ? a : b));
    setOlderMessages((prev: any[]) => {
      if (prev.length === 0) return prev;
      const kept = prev
        .filter((m: any) => {
          if (deletedMessageIdsRef.current.has(m.id)) return false;
          if (freshById.has(m.id)) return true;
          // 範囲内（再取得の下限より新しく、最新 50 件の最古より古い）のに再
          // 取得に無い＝削除・期限切れになったものとして落とす。
          return !(cmpMsg(m, oldestFresh) > 0 && cmpMsg(m, latestOldest) < 0);
        })
        .map((m: any) => freshById.get(m.id) ?? mergeEditedMessage(m));
      // ギャップ等で olderMessages に無かった再取得分も足す（jumpToReply の埋めと同じ）。
      const keptIds = new Set(kept.map((m: any) => m.id));
      const extra = liveFresh.filter((m: any) => !keptIds.has(m.id));
      if (extra.length === 0 && kept.length === prev.length && kept.every((m, i) => m === prev[i])) return prev;
      const all = [...kept, ...extra];
      all.sort(cmpMsg);
      return all;
    });
  }, [groupId]);

  // 2026-12-10 連続スイープ 1341 #3 [Med-Low]: SWR 再取得で最新 50 件の窓が前へ
  // 滑ったときだけ refreshOlderMessages を走らせる。窓の最古が変わらな
  // ければギャップは生え得ないため、ソケットの差分更新や変化のない再
  // 検証では走らない。古い履歴を読んでいる最中の新着で、読み込み済み
  // の古い履歴と最新 50 件のあいだにできた境界メッセージを補完する
  // (DM版 2026-12-10 0541 #1 と同じ方式) 。
  useEffect(() => {
    if (!Array.isArray(messages) || messages.length === 0) return;
    const oldestId = (messages as any[])[0]?.id;
    if (!oldestId || oldestId === lastWindowOldestIdRef.current) return;
    lastWindowOldestIdRef.current = oldestId;
    void refreshOlderMessages({ force: true });
  }, [messages, refreshOlderMessages]);

  useEffect(() => {
    if (!groupId) return;
    const s = getSocket();
    s.emit("join:group", groupId);
    const onNew = ({ conversationId, message }: any) => {
      if (conversationId !== groupId) return;
      mutate((prev: any[] = []) => (prev.some((m) => m.id === message.id) ? prev : [...prev, message]), { revalidate: false });
      // 2026-11-24 0541 #6: 過去ログを読んでいる最中の新着に既読を付けない。
      // 既読化はビューポートが末尾付近のときだけ行う (自動スクロールと同じ
      // nearBottom < 160 判定を流用)。末尾付近でないときに届いた新着は未読の
      // まま残り、末尾までスクロールして戻れば次の新着で既読化される。
      if (message?.senderId !== meId) {
        const el = bottomRef.current?.parentElement;
        const nearBottom = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 160;
        if (nearBottom) markRead();
      }
    };
    // 2026-11-24 軽量化: リアクション受信は全件再取得 (mutate()) せず、
    // チャンネル画面と同じ差分更新にする (該当メッセージの reactions だけ)。
    const onReaction = (data: any) => {
      mutate((prev: any[] = []) => applyGroupReaction(prev, data, meId), { revalidate: false });
      setOlderMessages((prev) => applyGroupReaction(prev, data, meId));
      // 2026-12-13 連続スイープ 2341 #35: 検索結果にも差分を適用する。
      setSearchResults((prev) => applyGroupReaction(prev, data, meId));
    };
    // 他のメンバーがメッセージを編集・削除したら、自分の画面にも即時反映する。
    // (最新 50 件だけでなく、読み込んだ過去分 olderMessages 側も差し替える)
    const onEdited = ({ conversationId, message }: any) => {
      if (conversationId !== groupId || !message?.id) return;
      editedMessagesRef.current.set(message.id, { ...message, _receivedAt: Date.now() });
      // #22: 返信バナーの対象が編集されたら差し替える。
      setReplyTo((prev: any) => (prev?.id === message.id ? { ...prev, ...message } : prev));
      mutate((prev: any[] = []) => (Array.isArray(prev) ? prev.map((m) => (m.id === message.id ? { ...m, ...message } : m)) : prev), { revalidate: false });
      setOlderMessages((prev) => prev.map((m) => (m.id === message.id ? { ...m, ...message } : m)));
      // 2026-12-13 連続スイープ 2341 #35: 編集を検索結果にも反映する
      // (従来は検索表示だけ旧本文のまま残った)。
      setSearchResults((prev) => prev.map((m) => (m.id === message.id ? { ...m, ...message } : m)));
    };
    const onDeleted = ({ conversationId, id }: any) => {
      if (conversationId !== groupId || !id) return;
      deletedMessageIdsRef.current.add(id);
      // #22: 削除された返信先のバナーは解除する。
      setReplyTo((prev: any) => (prev?.id === id ? null : prev));
      // 2026-12-07 連続スイープ 0541 #10: 消す行だけでなく、その行を引用して
      // いた返信の replyTo も墓石に差し替える（再取得まで古い引用が残らない）。
      mutate((prev: any[] = []) => (Array.isArray(prev) ? applyReplyTombstone(prev.filter((m) => m.id !== id), id) : prev), { revalidate: false });
      setOlderMessages((prev) => applyReplyTombstone(prev.filter((m) => m.id !== id), id));
      // 2026-12-13 連続スイープ 2341 #35: 削除を検索結果にも反映する。
      setSearchResults((prev) => applyReplyTombstone(prev.filter((m) => m.id !== id), id));
    };
    // 自分がこのグループから削除されたら、部屋を抜けて案内を出す。
    // (サーバー側でもソケット部屋から外されるが、クライアント側でも確実に抜ける)
    // サーバー側 (pushGroupMemberRemoved) は user:<removedUserId> にのみ
    // { conversationId, userId } を送るため、受信自体が「自分が外された」ことを
    // 意味する。将来ペイロードに userId が付いた場合に備え、付いていれば
    // 自分かどうかを確認する（他人がキックされても遷移しない）。
    // 2026-11-21 21:41 #5: 他人のキック／退出でもメンバーリストと人数を
    // 更新するため、userId が自分以外なら mutateGroup() だけして返す
    // (退出・遷移・トーストは自分の場合のみ)。
    const onMemberRemoved = ({ conversationId, userId, reason }: any) => {
      if (conversationId !== groupId) return;
      if (userId && userId !== meId) {
        mutateGroup();
        // #5: スクショ防止ONだったメンバーが抜けると有効値が変わる。
        mutatePrivacy();
        return;
      }
      s.emit("leave:group", groupId);
      // A1 (2026-11-19): そのグループの通話に参加中なら通話からも抜ける。
      // VoiceCallContext はレイアウト共有のため、パネルを閉じるだけでは
      // マイクと接続が残る。leave() は voice:leave 送信 + トラック停止まで行う。
      const vc = voiceCallRef.current;
      if (vc.joined && vc.channelId === `group:${groupId}`) {
        vc.leave();
        setCallVideo(null);
      }
      // 2026-12-13 日次 低優先e: 自分で退出した場合 (reason: "left") は
      // 「削除されました」ではなく退出として表示する。
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: reason === "left" ? "グループを退出しました" : "グループから削除されました", kind: "discord" } }));
      mutate();
      mutateGroup();
      // 2026-11-19 13:41 #10: キックされた本人が使えない画面に残らないよう、
      // 退出フロー (leaveGroup) と同じく /dm へ遷移する。
      router.push("/dm");
    };
    const onCallState = (payload: any) => {
      if (payload?.groupId !== groupId) return;
      setCallParticipants(payload.participants || []);
    };
    // 2026-11-19 13:41 #12: グループ名・アイコン・onlyAdminsInvite・
    // プライバシー変更はサーバーが group:updated ({ groupId }) を emit する。
    // group:edited と同じ方式で mutateGroup() する。
    const onGroupUpdated = (payload: any) => {
      if (payload?.groupId !== groupId) return;
      mutateGroup();
      // 2026-12-14 連続スイープ 2141 #5: プライバシー変更 (スクショ
      // 防止の誰か1人ON) も group:updated で届くため、開いている
      // 全員の画面で privacy を再取得して即時反映する (従来は
      // mutateGroup のみで再読込まで反映されなかった)。
      mutatePrivacy();
    };
    // 2026-11-19 13:41 #4: 招待時にサーバーが group:member-added
    // ({ groupId, userId }) を emit する。メンバーリストと人数を更新し、
    // 自分が招待された場合はトーストで知らせる。
    const onMemberAdded = (payload: any) => {
      if (payload?.groupId !== groupId) return;
      mutateGroup();
      // 2026-12-13 1341 #24: グループ作成時は userIds に全員が入る。
      if (payload?.userId === meId || (Array.isArray(payload?.userIds) && payload.userIds.includes(meId))) {
        // 2026-12-13 日次 #18: 非メンバーで開いていた画面は join:group が
        // 拒否され履歴も403のままだった。招待されたら部屋へ入り直し、
        // 履歴・通知設定も再取得して復旧させる。
        if (s.connected) s.emit("join:group", groupId);
        mutate();
        mutateNotif();
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "グループに追加されました", kind: "discord" } }));
      }
    };
    // 2026-11-23 RT-P1-5: 他メンバーの入力中表示。active:false は即消去する。
    // サーバーが送るのは { groupId, userId, name, active } (パッチ案はレポート参照)。
    const onTyping = (data: { groupId?: string; conversationId?: string; userId?: string; from?: string; name?: string; active?: boolean }) => {
      const gid = data.groupId || data.conversationId;
      if (gid !== groupId) return;
      const fromId = data.userId || data.from;
      if (!fromId || fromId === meId) return;
      const timers = typingTimers.current;
      if (data.active === false) {
        if (timers.has(fromId)) clearTimeout(timers.get(fromId)!);
        timers.delete(fromId);
        setTypingUsers((prev) => prev.filter((u) => u.userId !== fromId));
        return;
      }
      const name = data.name || group?.members?.find((m: any) => m.user.id === fromId)?.user?.displayName || "メンバー";
      setTypingUsers((prev) => (prev.some((u) => u.userId === fromId) ? prev.map((u) => (u.userId === fromId ? { userId: fromId, name } : u)) : [...prev, { userId: fromId, name }]));
      if (timers.has(fromId)) clearTimeout(timers.get(fromId)!);
      timers.set(fromId, setTimeout(() => {
        setTypingUsers((prev) => prev.filter((u) => u.userId !== fromId));
        timers.delete(fromId);
      }, 4000));
    };
    // 2026-11-27 1341 #8: ソケット再接続時に読み込み済みの古い履歴も再検証
    // する。切断中に起きた古いメッセージの編集・削除・リアクションを拾う
    // ため。最新 50 件は SWR の 30 秒リフレッシュが拾う。
    // 2026-12-04 1341 #1: 再接続時に join:group も再送する。送らないと
    // group:<id> 部屋から外れたままになり、group:new／edited／deleted／
    // reaction／typing／call-state 等のライブ更新が一切届かなくなる。
    const onReconnect = () => {
      if (s.connected) s.emit("join:group", groupId);
      // 再参加と同時に最新50件・過去ログの補助情報を同期する。
      if (document.visibilityState === "visible" && document.hasFocus()) {
        void mutate();
        void refreshOlderMessages();
      }
    };
    // 2026-12-13 連続スイープ 0541 #29: join:group のレート制限超過時は
    // サーバーが room:denied (rate-limited) を返す。少し待って再参加する
    // (従来は無言でライブ更新が止まったままだった)。
    let joinRetryTimer: ReturnType<typeof setTimeout> | null = null;
    let joinRetries = 0;
    const onRoomDenied = (data: any) => {
      if (data?.type !== "group" || data?.reason !== "rate-limited" || data?.id !== groupId) return;
      // 2026-12-16 連続スイープ 0541 #5: サーバー制限は10回/分のため、
      // 合計65秒以上リトライする (7+14+21+28=70秒で窓を跨ぐ)。
      if (joinRetries >= 10 || joinRetryTimer) return;
      joinRetries += 1;
      joinRetryTimer = setTimeout(() => {
        joinRetryTimer = null;
        if (s.connected) s.emit("join:group", groupId);
      }, Math.min(7000 * joinRetries, 30000));
    };
    s.on("connect", onReconnect);
    s.on("room:denied", onRoomDenied);
    s.on("group:new", onNew);
    s.on("group:typing", onTyping);
    s.on("group:reaction", onReaction);
    s.on("group:edited", onEdited);
    s.on("group:deleted", onDeleted);
    s.on("group:member-removed", onMemberRemoved);
    s.on("group:call-state", onCallState);
    s.on("group:updated", onGroupUpdated);
    s.on("group:member-added", onMemberAdded);
    return () => {
      // グループを離れる時は入力中表示を即消す (DM・チャンネルと同じ)。
      if (typingActiveRef.current && s.connected) s.emit("group:typing", { groupId, active: false });
      typingActiveRef.current = false;
      typingTimers.current.forEach((t) => clearTimeout(t));
      typingTimers.current.clear();
      if (joinRetryTimer) clearTimeout(joinRetryTimer);
      s.emit("leave:group", groupId); s.off("connect", onReconnect); s.off("room:denied", onRoomDenied); s.off("group:new", onNew); s.off("group:typing", onTyping); s.off("group:reaction", onReaction); s.off("group:edited", onEdited); s.off("group:deleted", onDeleted); s.off("group:member-removed", onMemberRemoved); s.off("group:call-state", onCallState); s.off("group:updated", onGroupUpdated); s.off("group:member-added", onMemberAdded); };
  }, [groupId, mutate, mutateGroup, markRead, meId, router, refreshOlderMessages]);

  // 2026-11-27 1341 #8: ウィンドウフォーカス／タブ復帰時にも古い履歴を再検
  // 証する。ソケット再接続だけでは、接続が切れずにフォーカスだけ外れていた
  // 場合の編集・削除を取りこぼすため。30 秒スロットルは関数内で行う。
  useEffect(() => {
    const onFocus = () => {
      if (!document.hasFocus()) return;
      void mutate();
      void refreshOlderMessages();
    };
    const onVisible = () => {
      if (document.visibilityState !== "visible" || !document.hasFocus()) return;
      void mutate();
      void refreshOlderMessages();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refreshOlderMessages]);

  // グループDMのリアクション（1:1 DM と同じトグルAPI）。
  const react = async (messageId: string, emoji: string) => {
    const key = `${messageId}:${emoji}`;
    if (reactingRef.current.has(key)) return;
    reactingRef.current.add(key);
    try {
      const res = await fetch(`/api/groups/${groupId}/reaction`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messageId, emoji }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        // 2026-11-27 2141 #1 [Low]: 最新 50 件と古い履歴の両方に同じリアク
        // ション更新を適用する（onReaction と同じ形。applyGroupReaction は冪等
        // なのでソケット経由の二重適用でも同じ結果になる。API の返りは
        // { messageId, emoji, reacted, userId } で applyGroupReaction の
        // 期待する形と一致する。DM版 2026-11-27 1341 #6 と同じ）。
        mutate((prev: any[] = []) => applyGroupReaction(prev, data, meId), { revalidate: false });
        setOlderMessages((prev) => applyGroupReaction(prev, data, meId));
        setSearchResults((prev) => applyGroupReaction(prev, data, meId));
      } else {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "リアクションに失敗しました。", kind: "discord" } }));
      }
    } catch {
      // 2026-12-13 連続スイープ 0541 #29: 通信失敗 (fetch の reject) も
      // 無言の未処理 rejection にせず、失敗をトーストで知らせる。
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "リアクションに失敗しました。", kind: "discord" } }));
    } finally {
      reactingRef.current.delete(key);
    }
  };

  // 末尾へのスクロールは「メッセージが増えた時」だけ、かつ読んでいる位置が末尾付近の時だけ行う。
  // (以前は編集・削除・再取得のたびに最下部へ飛び、過去ログを読んでいる途中で引き戻されていた)
  const lastCountRef = useRef(0);
  useEffect(() => {
    const count = Array.isArray(messages) ? messages.length : 0;
    const grew = count > lastCountRef.current;
    const first = lastCountRef.current === 0;
    lastCountRef.current = count;
    if (!grew) return;
    const el = bottomRef.current?.parentElement;
    const nearBottom = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 160;
    if (first || nearBottom) bottomRef.current?.scrollIntoView({ behavior: first ? "auto" : "smooth" });
  }, [messages]);

  const send = async () => {
    if (uploadingImages) return;
    if (!text.trim() && images.length === 0) return;
    if (sendingRef.current) return;
    sendingRef.current = true;
    const finalText = runChatCommand(text) ?? text;
    // 2026-12-13 1341 #11: 送信時点の内容を控える。往復中に入力した
    // 次の本文・添付・返信先を送信成功クリアで消さないため、成功時は
    // 現在値が送信時点と一致するときだけクリアする (DM版 2141 #12)。
    const sentText = text;
    const sentImages = images;
    const sentReplyToId = replyTo?.id ?? null;
    // 2026-12-09 連続スイープ 2141 #2 [Low]: コマンド展開後の長さも送信前に確認する。
    // MentionInput の maxLength は入力時の長さで切るが、展開で膨らむ分はここでしか見られない。
    // 超過時はサーバーの汎用400ではなく理由を出して送らない (DM版 日次 #6 と同じ)。
    if (finalText.trim().length > 2000) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "2000字を超えています。短くしてから送信してください", kind: "discord" } }));
      sendingRef.current = false;
      return;
    }
    // 2026-11-27 1341 #9 [Low]: 429 以外の失敗もサーバーの理由を出す。
    // 従来は固定文だけで、タイムアウト中・ブロック直後の失敗で原因が分からな
    // かった。429 分岐・saveEdit と同じく msg.error を渡す。msg.error が無
    // ければ従来の固定文にフォールバックする (DM版 2026-11-26 0541 #7 と同じ)。
    const notifySendFailed = (message?: string) => {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: message || "メッセージの送信に失敗しました", kind: "discord" } }));
    };
    try {
      const res = await fetch(`/api/groups/${groupId}/messages`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: finalText, images, replyToId: replyTo?.id || null }),
      });
      const msg = await res.json().catch(() => ({}));
      if (res.ok) {
        setText((prev) => (prev === sentText ? "" : prev));
        setImages((prev) => (prev.length === sentImages.length && prev.every((u, i) => u === sentImages[i]) ? [] : prev));
        setReplyTo((prev: any) => ((prev?.id ?? null) === sentReplyToId ? null : prev));
        stopGroupTyping();
        playUiSound("send");
        // サーバーは pushGroupMessage を呼んでからレスポンスを返すため、
        // ソケットの group:new が先に届くのが通常。onNew と同じく
        // id で重複除去し、2重表示を防ぐ。
        mutate((prev: any[] = []) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]), { revalidate: false });
      } else if (res.status === 429) {
        // 2026-11-22 1341 #17: 429 だけネイティブ alert() だったのを、他の失敗と
        // 同じトーストに統一する（連打でモーダルダイアログが出て操作が止まるのを防ぐ）。
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: msg.error || "メッセージの送信間隔が短すぎます", kind: "discord" } }));
      } else {
        // 429 以外の失敗も無言にしない (入力は残し、再送できるようにする)。
        // 2026-11-27 1341 #9: サーバーの理由 (msg.error) をトーストに出す。
        notifySendFailed((msg as any)?.error);
      }
    } catch {
      notifySendFailed();
    } finally {
      sendingRef.current = false;
    }
  };

  // 2026-11-29 2141 #9: 画像のみメッセージも編集可能にする。content が
  // null/空でも editText を "" で開く (input の value が null だと
  // 非制御になり React 警告が出るため)。saveEdit は画像が残る場合の
  // 空 content 保存に対応済み (2026-11-24 1341 #9)。
  const startEdit = (m: any) => { setEditingId(m.id); setEditText(m.content ?? ""); };
  // 2026-12-11 連続スイープ 1341 #9: ピン留めの切り替え (チャンネル画面の
  // togglePin と同型)。権限は送信者本人または管理人・オーナー (API 側で判定)。
  const togglePin = async (m: any) => {
    if (pinningRef.current.has(m.id)) return;
    pinningRef.current.add(m.id);
    try {
      const res = await fetch(`/api/groups/${groupId}/messages/${m.id}/pin`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pinned: !m.pinned }),
      });
      if (res.ok) {
        // 全件再取得せず、ピン留め結果を局所更新する (channel:edit エコーも同じ置換)。
        const updated = await res.json().catch(() => null);
        if ((updated as any)?.id) {
          // #6: 自分のピンも editedMessagesRef へ記録する。記録しないと
          // 古い編集エントリの pinned=false が表示マージで勝ち、
          // ピンしたはずの行が未ピン表示へ戻った。
          editedMessagesRef.current.set((updated as any).id, { ...(updated as any), _receivedAt: Date.now() });
          mutate((prev: any[] = []) => (Array.isArray(prev) ? prev.map((msg) => (msg.id === (updated as any).id ? { ...msg, pinned: (updated as any).pinned } : msg)) : prev), { revalidate: false });
          setOlderMessages((prev: any[]) => prev.map((msg) => (msg.id === (updated as any).id ? { ...msg, pinned: (updated as any).pinned } : msg)));
        } else { mutate(); }
      } else {
        const data = await res.json().catch(() => ({}));
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "ピン留めの変更に失敗しました", kind: "discord" } }));
      }
    } catch {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "ピン留めの変更に失敗しました", kind: "discord" } }));
    } finally {
      pinningRef.current.delete(m.id);
    }
  };
  const saveEdit = async () => {
    if (!editingId || savingEditRef.current) return;
    // 2026-11-24 0541 #11: 空のまま保存すると API が 400「内容が空です」で
    // 弾くのに、従来は汎用トーストだけで何が悪いか分からなかった。
    // 空なら送らずに理由を出し、400 の文言もそのまま表示する (DM版 2141 #8 と同じ)。
    // 2026-11-24 1341 #9 (C班 API 対応分): 画像が残るメッセージは本文だけ
    // 消せるようになったため、images がある場合は空保存を許可する。
    // 画像も本文も無い状態になる編集は引き続き止める。
    // 2026-12-07 連続スイープ 0541 #9: imageUrl だけのメッセージも画像扱い
    // する (blitz #4 の描画フォールバックと同じ判定)。
    const editingMessage = displayMessages.find((m: any) => m.id === editingId);
    const editingHasImages = (editingMessage?.images?.length ?? 0) > 0 || !!editingMessage?.imageUrl;
    if (!editText.trim() && !editingHasImages) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "メッセージが空です", kind: "discord" } }));
      return;
    }
    // 2026-12-09 連続スイープ 2141 #2 [Low]: 編集も送信前に 2000 字を確認する (DM版 日次 #6 と同じ)。
    if (editText.trim().length > 2000) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "2000字を超えています。短くしてから保存してください", kind: "discord" } }));
      return;
    }
    const notifyEditFailed = (message?: string) => {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: message || "メッセージの編集に失敗しました", kind: "discord" } }));
    };
    // #27: 対象IDと送信本文を控え、完了時に一致するときだけ閉じる。
    // 往復中に別編集を開いた・入力を続けた場合は下書きを消さない。
    const targetId = editingId;
    const sentEditText = editText;
    savingEditRef.current = true;
    setSavingEdit(true);
    try {
      const res = await fetch(`/api/groups/${groupId}/messages/${targetId}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: sentEditText }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setEditingId((prev) => (prev === targetId && editTextRef.current === sentEditText ? null : prev));
        if ((data as any)?.id) editedMessagesRef.current.set((data as any).id, { ...(data as any), _receivedAt: Date.now() });
        mutate();
        // 2026-11-27 2141 #1 [Low]: 古い履歴側も同じ編集で更新する。
        // PATCH の返り（更新後の表示内容）で olderMessages 側も差し替える
        // （onEdited と同じ形。ソケット断中でも画面に反映される。
        // DM版 2026-11-27 1341 #6 と同じ）。
        if ((data as any)?.id) {
          setOlderMessages((prev) => prev.map((m) => (m.id === (data as any).id ? mergeEditedMessage(m) : m)));
          setSearchResults((prev) => prev.map((m) => (m.id === (data as any).id ? mergeEditedMessage(m) : m)));
        }
      }
      else {
        notifyEditFailed((data as any)?.error);
      }
    } catch {
      notifyEditFailed();
    } finally {
      savingEditRef.current = false;
      setSavingEdit(false);
    }
  };
  // 2026-12-07 連続スイープ 0541 #10: ライブ削除で返信に墓石を付ける。
  // 削除された行を引用していた返信の replyTo を { deleted: true } に
  // 差し替える。onDeleted / deleteMessage の両方から使う（関数宣言のため
  // コンポーネント内のどこからでも参照できる）。
  function applyReplyTombstone(list: any[], deletedId: string) {
    return Array.isArray(list)
      ? list.map((m) => (m.replyTo?.id === deletedId ? { ...m, replyTo: { id: deletedId, deleted: true } } : m))
      : list;
  }
  const deleteMessage = async (msgId: string, skipConfirm = false) => {
    if (!skipConfirm && !confirm("このメッセージを削除しますか?")) return;
    // 2026-12-07 連続スイープ 2141 #9: メッセージID単位の送信中ガード
    // (react の reactingRef と同じ方式)。Shift+クリック連打で2通目が 404 に
    // なり、削除成功なのに失敗トーストが出るのを防ぐ。
    if (deletingRef.current.has(msgId)) return;
    deletingRef.current.add(msgId);
    const notifyDeleteFailed = () => {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "メッセージの削除に失敗しました", kind: "discord" } }));
    };
    try {
      const res = await fetch(`/api/groups/${groupId}/messages/${msgId}`, { method: "DELETE" });
      // 404 は既に削除済み (他端末・連打の2通目) のため成功扱いにする。
      if (res.ok || res.status === 404) {
        deletedMessageIdsRef.current.add(msgId);
        setReplyTo((prev: any) => (prev?.id === msgId ? null : prev));
        mutate((prev: any[] = []) => applyReplyTombstone(prev.filter((m) => m.id !== msgId), msgId), { revalidate: false });
        setSearchResults((prev) => applyReplyTombstone(prev.filter((m) => m.id !== msgId), msgId));
        // 2026-11-27 2141 #1 [Low]: 古い履歴側も同じ削除で更新する
        // （onDeleted と同じ形。ソケット断中でも画面から消える。
        // DM版 2026-11-27 1341 #6 と同じ）。
        setOlderMessages((prev) => applyReplyTombstone(prev.filter((m) => m.id !== msgId), msgId));
      }
      else notifyDeleteFailed();
    } catch {
      notifyDeleteFailed();
    } finally {
      deletingRef.current.delete(msgId);
    }
  };

  const leaveGroup = async () => {
    // オーナー退出時は最古参メンバー(管理人優先)へオーナー権限が自動譲渡される旨を警告する。
    if (!confirm(isOwner
      ? "あなたはこのグループのオーナーです。退出すると、オーナー権限は最古参のメンバーに自動で譲渡されます。退出しますか?"
      : "このグループを退出しますか?")) return;
    if (leavingRef.current) return;
    leavingRef.current = true;
    setLeaving(true);
    const notifyLeaveFailed = () => {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "グループの退出に失敗しました", kind: "discord" } }));
    };
    try {
      const res = await fetch(`/api/groups/${groupId}`, { method: "DELETE" });
      if (res.ok) router.push("/dm");
      else notifyLeaveFailed();
    } catch {
      notifyLeaveFailed();
    } finally {
      leavingRef.current = false;
      setLeaving(false);
    }
  };

  const beginReply = (m: any) => {
    setReplyTo(m);
    setEditingId(null);
  };

  // 返信元のメッセージへジャンプする。対象が未読込 (最新 50 件より古い) なら
  // around で対象を含む前後 25 件を読み込んでからスクロールする
  // (DM・チャンネル画面と同じ仕組み。2026-11-17 13:41 #2)。
  const jumpFetchingRef = useRef(false);
  const jumpToReply = async (replyId: string) => {
    const scrollToTarget = () => {
      const target = messagesViewportRef.current?.querySelector(`[data-message-id="${replyId}"]`) as HTMLElement | null;
      if (!target) return false;
      target.scrollIntoView({ behavior: "smooth", block: "center" });
      setReplyHighlightId(replyId);
      window.setTimeout(() => setReplyHighlightId((current) => current === replyId ? null : current), 1500);
      return true;
    };
    if (scrollToTarget()) return;
    if (jumpFetchingRef.current) return;
    jumpFetchingRef.current = true;
    // 2026-11-23 2141 #13: 対象が無い・読み込めないときに無言で return
    // すると「何も起きない」ように見える。期限切れ・削除済みの返信元は
    // around が [] を返すため、理由をトーストで出す。
    const notifyJumpFailed = (text: string) => {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text, kind: "discord" } }));
    };
    try {
      const res = await fetch(`/api/groups/${groupId}/messages?around=${encodeURIComponent(replyId)}`);
      if (!res.ok) {
        notifyJumpFailed("返信元のメッセージを読み込めませんでした");
        return;
      }
      const around = await res.json().catch(() => []);
      if (!Array.isArray(around) || around.length === 0 || !around.some((m: any) => m.id === replyId)) {
        notifyJumpFailed("返信元のメッセージが見つかりませんでした");
        return;
      }
      setOlderMessages((prev: any[]) => {
        const seen = new Set<string>();
        const all = [...prev, ...around].filter((m: any) => (seen.has(m.id) ? false : (seen.add(m.id), true)));
        all.sort((a: any, b: any) => {
          const d = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
          return d !== 0 ? d : (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
        });
        return all;
      });
      // 2026-11-27 2141 #2 [Low]: around 窓の最新が最新 50 件の最古より古ければ、
      // その間が未読込のギャップになる。記録して新しい方から自動で埋める
      // （埋まらなかった場合はギャップ境界に手動ボタンが出る。DM版 2026-11-26 0541 #5 と同じ）。
      const aroundNewest = around[around.length - 1];
      const latestOldest = safeMessages[0];
      if (latestOldest && aroundNewest) {
        const aroundTime = new Date(aroundNewest.createdAt).getTime();
        const latestTime = new Date(latestOldest.createdAt).getTime();
        if (aroundTime < latestTime || (aroundTime === latestTime && aroundNewest.id < latestOldest.id)) {
          const knownIds = new Set<string>([...olderMessages.map((m: any) => m.id), ...around.map((m: any) => m.id)]);
          setHistoryGap({ boundaryId: latestOldest.id, boundaryCreatedAt: latestOldest.createdAt });
          void fillHistoryGap({ id: latestOldest.id, createdAt: latestOldest.createdAt }, knownIds);
        }
      }
      // 描画を待ってからスクロールする。
      requestAnimationFrame(() => requestAnimationFrame(() => { scrollToTarget(); }));
    } catch {
      notifyJumpFailed("返信元のメッセージを読み込めませんでした");
    } finally {
      jumpFetchingRef.current = false;
    }
  };

  // 2026-12-09 日次 #14: 名前未設定グループの表示名は自分を除く
  // (Discord と同じ。自分入りだと誰とのグループか分かりにくい)。
  // 全員が自分だけの場合は "グループ" にフォールバックする。
  const groupName = group?.name || group?.members?.filter((m: any) => m.user.id !== meId).map((m: any) => m.user.displayName).join(", ") || "グループ";
  // 2026-12-16 日次 #18: 別ボイス参加中のグループ通話開始は確認を挟む。
  const inOtherVoice = voiceCall.joined && voiceCall.channelId !== `group:${groupId}`;
  const startGroupCall = (video: boolean) => {
    if (inOtherVoice && !window.confirm(`現在「${voiceCall.channelName || "別のボイスチャンネル"}」に参加中です。そちらの接続は切断されます。グループ通話を開始しますか?`)) return;
    setCallVideo(video);
  };
  // 2026-12-16 日次 #9: 通知の ?message= から該当メッセージへジャンプする。
  const jumpedMessageRef = useRef<string | null>(null);
  useEffect(() => {
    const messageId = new URLSearchParams(window.location.search).get("message");
    if (!messageId || jumpedMessageRef.current === messageId || !Array.isArray(messages)) return;
    jumpedMessageRef.current = messageId;
    void jumpToReply(messageId);
    // jumpToReply は毎描画で作り直されるため依存に入れない (一度だけ実行)。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, groupId]);

  return (
    <div className="flex-1 flex overflow-hidden">
      <div className="flex-1 flex flex-col overflow-hidden relative">
        <header className={`border-b border-app p-2 sm:p-3 flex flex-wrap sm:flex-nowrap items-center gap-1 sm:gap-3 ${screenshotProtection && windowHidden ? "select-none" : ""}`} style={screenshotProtection && windowHidden ? { filter: "blur(10px)" } : undefined}>
          <Link href="/dm" className="text-muted hover:text-primary">←</Link>
          {group?.iconUrl ? (
            <Avatar src={group.iconUrl} name={groupName} size={36} className="shrink-0" />
          ) : (
            <div className="w-9 h-9 rounded-full accent-bg flex items-center justify-center text-white shrink-0">
              <Users size={16} />
            </div>
          )}
          <div className="flex-1 min-w-[120px]">
            <div className="font-bold truncate">{groupName}</div>
            <div className="text-xs text-muted flex items-center gap-1">
              {group?.members?.length || 0}人のメンバー{onlineCount > 0 ? ` ・ ${onlineCount}人オンライン` : ""}
              {group?.onlyAdminsInvite && <Lock size={10} aria-label="招待は管理人限定" />}
            </div>
          </div>
          {(disappearSeconds > 0 || screenshotProtection) && (
            <div className="hidden sm:flex items-center gap-1.5 shrink-0">
              {disappearSeconds > 0 && (
                <span className="flex items-center gap-1 rounded-full bg-tertiary px-2 py-1 text-xs text-muted" title={`消えるメッセージ: ${disappearLabel(disappearSeconds)}`}>
                  <Timer size={13} />{disappearLabel(disappearSeconds)}
                </span>
              )}
              {screenshotProtection && (
                <span className="flex items-center gap-1 rounded-full bg-tertiary px-2 py-1 text-xs text-muted" title="スクショ防止オン">
                  <ShieldCheck size={13} />防止
                </span>
              )}
            </div>
          )}
          <button onClick={() => (showSearch ? closeSearch() : setShowSearch(true))} className="text-muted hover:text-primary p-2 shrink-0" title="メッセージを検索"><Search size={18} /></button>
          <button onClick={() => setShowPinned((v) => !v)} className="text-muted hover:text-primary p-2 shrink-0" title="ピン留めされたメッセージ"><Pin size={18} /></button>
          {/* 2026-11-26 1341 #11: DM通話中はグループ通話に入れない (join() 側でも
              throw してパネルを閉じる)。ボタン側でも無効化し、押せないことを示す。 */}
          {/* 2026-12-16 日次 #18: 別ボイス参加中は無言で抜けないよう確認する。 */}
          <button onClick={() => startGroupCall(false)} disabled={voiceCall.dmCallActive} className="text-muted hover:text-primary p-2 shrink-0 disabled:opacity-40 disabled:cursor-not-allowed" title={voiceCall.dmCallActive ? "DM通話中です" : inOtherVoice ? "参加中のボイスから抜けて音声通話を開始" : "音声通話を開始"}><Phone size={18} /></button>
          <button onClick={() => startGroupCall(true)} disabled={voiceCall.dmCallActive} className="text-muted hover:text-primary p-2 shrink-0 disabled:opacity-40 disabled:cursor-not-allowed" title={voiceCall.dmCallActive ? "DM通話中です" : inOtherVoice ? "参加中のボイスから抜けてビデオ通話を開始" : "ビデオ通話を開始"}><Video size={18} /></button>
          <button onClick={() => setShowSettings(true)} className="text-muted hover:text-primary p-2 shrink-0" title="グループ設定"><Settings size={18} /></button>
          <div className="relative">
            <button onClick={() => setShowPrivacyMenu((v) => !v)} className="text-muted hover:text-primary p-2 shrink-0" title="プライバシー設定"><Shield size={18} /></button>
            {showPrivacyMenu && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setShowPrivacyMenu(false)} />
                <div className="absolute right-0 top-full mt-1 z-50 w-72 max-w-[calc(100vw-1rem)] max-h-[calc(100dvh-5rem)] overflow-y-auto bg-secondary border border-app rounded-lg shadow-xl p-3">
                  <div className="text-xs text-muted uppercase mb-2">プライバシー設定</div>
                  <div className="text-sm font-bold mb-1.5">消えるメッセージ</div>
                  <div className="flex flex-wrap gap-1.5 mb-3">
                    {DISAPPEAR_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        disabled={!privacyLoaded}
                        onClick={() => void savePrivacy({ disappearSeconds: opt.value })}
                        className={`px-2.5 py-1.5 rounded-full text-xs border ${disappearSeconds === opt.value ? "accent-bg text-white border-transparent" : "border-app hover:bg-tertiary"}`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <span className="text-sm font-bold">スクショ防止</span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={ownScreenshotProtection}
                      aria-label="スクショ防止"
                      disabled={!privacyLoaded}
                      onClick={() => void savePrivacy({ screenshotProtection: !ownScreenshotProtection })}
                      className={`relative w-11 h-6 rounded-full shrink-0 transition-colors ${ownScreenshotProtection ? "accent-bg" : "bg-tertiary"}`}
                    >
                      <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all ${ownScreenshotProtection ? "left-[22px]" : "left-0.5"}`} />
                    </button>
                  </div>
                  <p className="text-[11px] text-muted leading-relaxed">
                    スクショ防止は抑止のための機能です。画面から離れると内容が隠れ、透かしが入りますが、スクショを完全に防ぐことはできません。
                  </p>
                </div>
              </>
            )}
          </div>
          <button onClick={() => setShowMembers(!showMembers)} className="text-muted hover:text-primary p-2 shrink-0" title="メンバー"><Users size={18} /></button>
          <div className="relative">
            <button onClick={() => setShowNotifMenu((v) => !v)} className={`header-icon-btn ${showNotifMenu ? "is-active" : ""}`} title="通知設定">
              {notifyLevel === "none" ? <BellOff size={18} /> : <Bell size={18} />}
            </button>
            {showNotifMenu && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setShowNotifMenu(false)} />
                <div className="absolute right-0 top-full mt-1 z-50 w-48 bg-secondary border border-app rounded-lg max-h-[calc(100dvh-5rem)] overflow-y-auto shadow-xl py-1 text-sm">
                  <div className="px-3 py-1.5 text-xs text-muted uppercase">このグループの通知</div>
                  {NOTIFY_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      onClick={() => setNotifyLevel(opt.value)}
                      className={`w-full text-left px-3 py-1.5 hover:bg-tertiary flex items-center justify-between ${notifyLevel === opt.value ? "text-primary font-medium" : "text-muted"}`}
                    >
                      {opt.label}
                      {notifyLevel === opt.value && <Check size={14} />}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        </header>
        {showSearch && (
          <div className="px-4 py-2 border-b border-app bg-tertiary/40" onContextMenu={screenshotProtection ? (e) => e.preventDefault() : undefined}>
            <div className="flex items-center gap-2">
              <Search size={16} className="text-muted shrink-0" />
              <input
                className="input flex-1"
                placeholder={'メッセージを検索（from:名前 / 空白入りは from:"名前 苗字" / has:image / since:2026-01-01）'}
                value={searchQ}
                onChange={(e) => setSearchQ(e.target.value)}
                autoFocus
              />
              <button onClick={closeSearch} className="text-muted hover:text-primary p-1" title="検索を閉じる"><X size={16} /></button>
            </div>
            {searching && <div className="text-xs text-muted mt-2">検索中…</div>}
            {searchError && <div className="text-xs text-red-400 mt-2">{searchError}</div>}
            {!searching && !searchError && searchQ.trim() && visibleSearchResults.length === 0 && (
              <>
                <div className="text-xs text-muted mt-2">「{searchQ.trim()}」に一致するメッセージが見つかりませんでした</div>
                {/* 2026-12-12 連続スイープ 0541 グループ #2: 0件時にも窓切り
                    注意書きと「もっと見る」を出す (DM版 2141 #2 と同型。直近
                    500件に一致が無くても古い方に一致があるかもしれないため)。 */}
                {searchWindowLimited && (
                  <div className="text-xs text-muted mt-1">直近 500 件の中から検索しています</div>
                )}
                {searchHasMore && (
                  <button onClick={() => void loadMoreSearchResults()} disabled={searchLoadingMore} className="w-full text-left text-xs text-primary px-2 py-1.5 rounded hover:bg-tertiary disabled:opacity-40">
                    {searchLoadingMore ? "読み込み中…" : "もっと見る"}
                  </button>
                )}
              </>
            )}
            {visibleSearchResults.length > 0 && (
              <div className={`mt-2 max-h-64 overflow-y-auto space-y-1 ${screenshotProtection ? "select-none" : ""}`} style={screenshotProtection && windowHidden ? { filter: "blur(10px)" } : undefined}>
                {visibleSearchResults.map((r: any) => (
                  <button
                    key={r.id}
                    onClick={() => { closeSearch(); void jumpToReply(r.id); }}
                    className="w-full text-left px-2 py-1.5 rounded hover:bg-tertiary"
                  >
                    <div className="text-xs text-muted">{r.sender?.displayName} · {formatClockTime(r.createdAt)}</div>
                    <div className="text-sm truncate">{r.content || (r.images?.length || r.imageUrl ? searchResultAttachmentLabel(r) : "メッセージ")}</div>
                  </button>
                ))}
                {searchHasMore && (
                  <button onClick={() => void loadMoreSearchResults()} disabled={searchLoadingMore} className="w-full text-left text-xs text-primary px-2 py-1.5 rounded hover:bg-tertiary disabled:opacity-40">
                    {searchLoadingMore ? "読み込み中…" : "もっと見る"}
                  </button>
                )}
                {searchWindowLimited && <div className="text-xs text-muted px-2 py-1">直近 500 件の中から検索しています</div>}
              </div>
            )}
          </div>
        )}
        {screenshotProtection && (
          <div className="px-4 py-2 border-b border-app bg-tertiary/40 text-xs text-muted flex items-center gap-2">
            <Shield size={13} className="shrink-0" />
            スクショ防止モード：画面から離れると内容が隠れます。スクショはお控えください。
          </div>
        )}
        {callParticipants.length > 0 && callVideo === null && (
          <div className="px-4 py-2 border-b border-app bg-tertiary/40 flex items-center gap-3" style={screenshotProtection && windowHidden ? { filter: "blur(10px)" } : undefined}>
            <span className="text-sm">
              📞 通話中 · {callParticipants.length}人
              {callParticipants.length > 0 && `（${callParticipants.map((p: any) => p.displayName).filter(Boolean).join("、")}）`}
            </span>
            {/* 2026-12-04 1341 #7: DM通話中は参加できない (ヘッダーの通話
                ボタンと同じく無効化する。従来は押せてパネルが一瞬開いて即
                閉じるだけだった)。 */}
            <button onClick={() => setCallVideo(false)} disabled={voiceCall.dmCallActive} className="btn text-sm ml-auto disabled:opacity-40 disabled:cursor-not-allowed" title={voiceCall.dmCallActive ? "DM通話中です" : undefined}>参加する</button>
          </div>
        )}
        <div className="flex-1 relative overflow-hidden">
          <div ref={messagesViewportRef} className="h-full overflow-y-auto p-4" onContextMenu={screenshotProtection ? (e) => e.preventDefault() : undefined}>
            <div className={screenshotProtection ? "select-none" : undefined} style={screenshotProtection && windowHidden ? { filter: "blur(10px)" } : undefined}>
          {messagesError && (
            <div className="px-4 py-6 text-center text-sm text-muted">{messagesError}</div>
          )}
          {/* 2026-11-23 1341 #11: 通信障害時は空表示にせず、エラー表示＋
              再試行ボタンを出す (SWR の error。{error} JSON の messagesError
              とは別経路。DM 会話画面と同じ方式)。 */}
          {messagesLoadError && !messagesError && messagesForbidden && (
            <div className="px-4 py-6 text-center">
              <div className="text-sm text-muted">このグループから削除されました</div>
              <Link href="/dm" className="btn text-sm mt-3 inline-block">DM一覧へ戻る</Link>
            </div>
          )}
          {messagesLoadError && !messagesError && !messagesForbidden && (
            <div className="px-4 py-6 text-center">
              <div className="text-sm text-muted">メッセージの読み込みに失敗しました</div>
              <button type="button" className="btn text-sm mt-3" onClick={() => mutate()}>再試行する</button>
            </div>
          )}
          {!messagesError && !messagesLoadError && safeMessages.length > 0 && hasMoreHistory && (
            <button type="button" className="load-more-history" onClick={loadMoreHistory} disabled={loadingMore}>
              {loadingMore ? "読み込み中…" : "さらに古いメッセージを読み込む"}
            </button>
          )}
          {displayMessages.length === 0 && !messagesError && !messagesLoadError && <div className="text-muted text-center">最初のメッセージを送信しよう</div>}
          {displayMessages.map((m: any, idx: number) => {
            const isMine = m.senderId === meId;
            const isEditing = editingId === m.id;
            const prevMsg = displayMessages[idx - 1];
            // 2026-12-09 日次 #5: システムメッセージ行はグルーピングの対象外
            // (直前の通常メッセージと同一送信者でもアバター省略にしない)。
            const grouped = !!prevMsg && !prevMsg.isSystem && !m.isSystem && prevMsg.senderId === m.senderId &&
              new Date(m.createdAt).getTime() - new Date(prevMsg.createdAt).getTime() < 5 * 60 * 1000;
            // 2026-12-09 日次 #5: システムメッセージ行は吹き出しにせず、
            // 中央寄せのグレー行で表示する (Discord のシステムメッセージと同型)。
            if (m.isSystem) {
              // 2026-12-12 連続スイープ 2141 #15: 検索はシステムメッセージも
              // ヒットさせる (加入・退出等の履歴検索として有用) のに、行に
              // data-message-id が無くクリックしてもジャンプできなかった。
              // 通常行と同じ data-message-id とハイライトを付ける。
              return (
                <div key={m.id} data-message-id={m.id} className={`group-message-row flex justify-center mt-2 ${replyHighlightId === m.id ? "is-reply-highlight" : ""}`}>
                  <div className="text-xs text-muted bg-tertiary/50 rounded-full px-3 py-1 text-center max-w-full">
                    {m.content}
                    <span className="ml-2 opacity-70">{formatClockTime(m.createdAt)}</span>
                  </div>
                </div>
              );
            }
            return (
              <div key={m.id}>
                {/* 2026-12-10 連続スイープ 0541 #8: 「新着メッセージ」区切り
                    (DM版 2026-11-26 0541 #5 と同じ表示)。 */}
                {firstUnreadId === m.id && (
                  <div className="discord-new-divider" role="separator" aria-label="ここから新着メッセージ">
                    <span>新着メッセージ</span>
                  </div>
                )}
                {/* 2026-11-27 2141 #2: ギャップが残っているとき（自動埋めの失敗・
                    上限到達時）は、ギャップ境界（最新 50 件の最古）の直上に手動の
                    読み込みボタンを出す。自動埋めが成功すれば historyGap が消え、
                    このボタンは出ない（DM版 2026-11-26 0541 #5 と同じ）。 */}
                {historyGap?.boundaryId === m.id && (
                  <button
                    type="button"
                    className="load-more-history"
                    onClick={() => void fillHistoryGap({ id: historyGap.boundaryId, createdAt: historyGap.boundaryCreatedAt }, new Set(olderMessages.map((mm: any) => mm.id)))}
                    disabled={fillingGap}
                  >
                    {fillingGap ? "読み込み中…" : "間のメッセージを読み込む"}
                  </button>
                )}
                <div data-message-id={m.id} className={`group-message-row flex gap-2 group ${isMine ? "justify-end" : "justify-start"} ${grouped ? "mt-0.5" : "mt-2"} ${replyHighlightId === m.id ? "is-reply-highlight" : ""} ${activeActionsId === m.id ? "actions-tapped" : ""}`} onClick={(e) => { if ((e.target as HTMLElement).closest("button, a, input, textarea, select")) return; if (typeof window !== "undefined" && window.matchMedia("(hover: none)").matches) { setActiveActionsId((prev) => (prev === m.id ? null : m.id)); } }}>
                {!isMine && (
                  grouped ? (
                    <div className="w-7 shrink-0 flex items-end justify-center">
                      <span className="text-[11px] text-muted opacity-0 group-hover:opacity-100 select-none">
                        {formatClockTime(m.createdAt)}
                      </span>
                    </div>
                  ) : (
                    <Avatar src={m.sender.avatarUrl} name={m.sender.displayName} size={28} />
                  )
                )}
                <div className="max-w-[70%]">
                  {!isMine && !grouped && <div className="text-xs text-muted mb-0.5">{m.sender.displayName}</div>}
                  <div className={`flex items-center gap-1 ${isMine ? "flex-row-reverse" : ""}`}>
                    <div className={`px-3 py-2 rounded-2xl ${isMine ? "accent-bg text-white" : "bg-secondary"}`}>
                      {isEditing ? (
                        <div className="flex flex-col gap-1">
                          {/* 2026-12-09 連続スイープ 2141 #1 [Med-Low]: 編集UIを単行 input から textarea に替える。
                              従来は <input type=text> が改行を除去し、改行入りグループメッセージの編集で
                              全体が1行につながった。Enter＝保存・Shift+Enter＝改行 (DM版 日次 #3 と同じ)。 */}
                          <textarea
                            className="input flex-1 w-full resize-none"
                            rows={3}
                            value={editText}
                            onChange={(e) => setEditText(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); saveEdit(); }
                              if (e.key === "Escape") setEditingId(null);
                            }}
                            autoFocus
                          />
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-[11px] text-white/60">{editText.trim().length > 0 ? `${editText.trim().length}/2000字` : "Enterで保存・Shift+Enterで改行"}</span>
                            <span className="flex items-center gap-1">
                              {/* 2026-11-24 0541 #11: 空のまま保存できないよう、空のとき保存ボタンを無効化する (DM版と同じ)。1341 #9: 画像が残るメッセージは本文だけ消せるため、images がある場合は有効のままにする。2026-12-07 連続スイープ 0541 #9: imageUrl だけのメッセージも画像扱いにする。 */}
                              <button onClick={saveEdit} disabled={savingEdit || (!editText.trim() && (m.images?.length ?? 0) === 0 && !m.imageUrl)} title={editText.trim() || (m.images?.length ?? 0) > 0 || !!m.imageUrl ? "保存" : "メッセージが空です"} className="text-white disabled:opacity-40"><Check size={16} /></button>
                              <button onClick={() => setEditingId(null)} className="text-white/80"><X size={16} /></button>
                            </span>
                          </div>
                        </div>
                      ) : (
                        <>
                          {/* 2026-12-07 連続スイープ 0541 #10: 墓石 (deleted / expired) のときはジャンプ先が無いため onClick を付けない。ReplyReference 側で文言表示になる。 */}
                          {m.replyTo && <ReplyReference message={m.replyTo} mine={isMine} onClick={m.replyTo.deleted || m.replyTo.expired ? undefined : () => jumpToReply(m.replyTo.id)} />}
                          {m.content && <div className="message-content"><MentionText content={m.content} edited={!!m.editedAt} /></div>}
                          {/* 2026-12-07 blitz #4: imageUrl 単体のメッセージ（API直叩き等）も描画する。DM画面と同じフォールバック。 */}
                          <AttachmentGrid urls={m.images?.length ? m.images : m.imageUrl ? [m.imageUrl] : []} maxSize={180} allowPrivateFolders={["dm"]} />
                          <div className={`text-[11px] mt-1 ${isMine ? "text-white/70" : "text-muted"}`}>
                            {formatClockTime(m.createdAt)}
                          </div>
                          <ReactionBar reactions={toReactionItems(m.reactions, meId)} onToggle={(emoji) => react(m.id, emoji)} groupMessageId={m.id} showAddButton={false} />
                        </>
                      )}
                    </div>
                    {!isEditing && (
                      <div className={activeActionsId === m.id ? "flex items-center gap-1" : "hidden group-hover:flex items-center gap-1"}>
                        <span className="message-action-emoji-picker is-compact" onClick={(e) => e.stopPropagation()}>
                          <EmojiPicker align={isMine ? "right" : "left"} onSelect={(emoji) => react(m.id, emoji)} />
                        </span>
                        <button onClick={() => beginReply(m)} className="text-muted hover:text-primary p-1" title="返信"><CornerUpLeft size={12} /></button>
                        {/* 2026-12-09 日次 #7: 転送 (チャンネル画面のコンテキストメニューと同型)。 */}
                        <button onClick={() => setForwardMessage(m)} className="text-muted hover:text-primary p-1" title="転送する"><Forward size={12} /></button>
                        {/* 2026-12-11 連続スイープ 1341 #9: ピン留め (チャンネル画面と同型)。
                            送信者本人または管理人・オーナーが付け外しできる。システム行は対象外。 */}
                        {!m.isSystem && (isMine || isGroupAdmin) && <button onClick={() => togglePin(m)} className="text-muted hover:text-primary p-1" title={m.pinned ? "ピン留めを外す" : "ピン留めする"}><Pin size={12} /></button>}
                        {/* 2026-11-29 2141 #9: 画像を持つ自分のメッセージにも
                            編集ボタンを出す。旧コメントの「空 content の編集は
                            PATCH が 400 で弾く」は 2026-11-24 1341 #9 で解消済み
                            (画像が残るメッセージへの空 content 編集を許可)。
                            画像の有無は saveEdit / 編集保存ボタンと同じ
                            m.images?.length で判定する。2026-12-07 連続スイープ
                            0541 #9: imageUrl だけのメッセージも画像扱いにする。 */}
                        {isMine && (!!m.content || (m.images?.length ?? 0) > 0 || !!m.imageUrl) && <button onClick={() => startEdit(m)} className="text-muted hover:text-primary p-1"><Pencil size={12} /></button>}
                        {/* 2026-12-12 連続スイープ 2141 #7: 削除 API は送信者・管理人・
                            オーナーを許可するのに、画面のボタンは isMine のみで
                            モデレーション削除が画面から実行できなかった。ピン留めと
                            同じ (isMine || isGroupAdmin) にする (isGroupAdmin は
                            isOwner || isAdmin でオーナーを含む)。 */}
                        {(isMine || isGroupAdmin) && <button onClick={(e) => deleteMessage(m.id, e.shiftKey)} className="text-muted hover:text-red-400 p-1" title="削除(Shift+クリックで確認なしで削除)"><Trash2 size={12} /></button>}
                      </div>
                    )}
                  </div>
                </div>
              </div>
              </div>
            );
          })}
            </div>
            <div ref={bottomRef} />
          </div>
          {screenshotProtection && (
            <div className="absolute inset-0 z-10 overflow-hidden pointer-events-none select-none" aria-hidden="true">
              <div className="absolute -inset-8 flex flex-col justify-around -rotate-12 opacity-[0.06]">
                {Array.from({ length: 6 }).map((_, i) => (
                  <div key={i} className="whitespace-nowrap text-center text-sm font-bold tracking-wide">
                    {`${watermarkText}　　`.repeat(4)}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
        <div className="typing-strip min-h-[24px] px-4 flex items-center" aria-live="polite" aria-atomic="true" style={screenshotProtection && windowHidden ? { filter: "blur(10px)" } : undefined}>
          {typingUsers.length > 0 && (
            <span className="typing-strip-pill">
              <span className="typing-strip-dots">
                <span />
                <span />
                <span />
              </span>
              <span>{formatGroupTypingLabel(typingUsers.map((u) => u.name))}</span>
            </span>
          )}
        </div>
        <div className="border-t border-app p-3 space-y-2 relative mobile-composer-shell" style={screenshotProtection && windowHidden ? { filter: "blur(10px)" } : undefined}>
          {replyTo && <ReplyComposerBanner message={replyTo} onClear={() => setReplyTo(null)} />}
          <ImageUploadButton images={images} setImages={setImages} folder="dm" onUploadingChange={setButtonUploading} />
          {showGif && <GifPicker onSelect={addGif} onClose={() => setShowGif(false)} />}
          {/* 2026-12-09 日次 #6: 残り字数カウンター (チャンネル画面と同じ書式)。 */}
          {text.trim().length > 0 && (
            <div className="flex items-center justify-end text-[11px] text-muted">
              <span>{`${text.trim().length} / 2000`}</span>
            </div>
          )}
          <div className="flex gap-2">
            {/* 2026-12-09 日次 #2/#6: multiline 化 (Enter＝送信・Shift+Enter＝改行。
                multiline だけだと Enter は改行になり送信できなくなるため、
                チャンネル画面と同じく submitOnEnter も渡す)＋2000字上限。 */}
            {/* 2026-12-13 連続スイープ 0541 #29: メンション候補はグループメンバー内に限定する (serverMembers を渡さないと全ユーザー検索になる)。 */}
            <MentionInput className="input flex-1" placeholder="メッセージを入力... (@でメンション)" value={text} onChange={handleGroupTextChange} onSubmit={send} multiline submitOnEnter mobileEnterCreatesNewLine maxLength={2000} serverMembers={group?.members || []} onFiles={(files) => void handlePasteFiles(files)} />
            <button type="button" onClick={() => setShowGif((v) => !v)} className="btn" title="GIF" aria-label="GIF">
              <span className="text-[11px] font-extrabold leading-none">GIF</span>
            </button>
            <VoiceMessageRecorder folder="dm" disabled={images.length >= 4} onRecorded={(url) => setImages((current) => [...current, url].slice(0, 4))} className="btn" />
            <button className="btn" onClick={send} disabled={uploadingImages}><Send size={16} /></button>
          </div>
        </div>
        {/* 2026-11-27 1341 #7: 黒オーバーレイはメッセージ一覧の内側ではなく
            カラム直下に置き、ヘッダー＋通話バナー＋入力中表示＋コンポーザー
            （下書き本文・添付サムネイル）まで覆う。DM版 2026-11-26 1341 #6
            と同じ方式。従来は一覧コンテナの内側だったため、ヘッダーとコン
            ポーザーが隠れず下書きが覗かれた。 */}
        {screenshotProtection && windowHidden && (
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/70 pointer-events-none">
            <span className="text-white/90 text-sm font-bold px-4 py-2 rounded-full bg-black/50">非表示にしています</span>
          </div>
        )}
      </div>

      {/* 0541 #10: メンバー欄も本体カラム外のため個別にぼかす。 */}
      {showMembers && (
        <>
        {/* 2026-12-16 日次 #3: モバイルではオーバーレイにしてチャットを圧殺しない。 */}
        <div className="fixed inset-0 z-30 bg-black/50 md:hidden" onClick={() => setShowMembers(false)} aria-hidden />
        <aside className={`fixed right-0 top-0 bottom-0 z-40 w-[88vw] max-w-[320px] md:static md:z-auto md:w-64 md:max-w-none shrink-0 bg-secondary border-l border-app p-3 overflow-y-auto ${screenshotProtection ? "select-none" : ""}`} style={screenshotProtection && windowHidden ? { filter: "blur(10px)" } : undefined} onContextMenu={screenshotProtection ? (e) => e.preventDefault() : undefined}>
          <div className="flex items-center justify-between mb-2">
            <div className="text-xs text-muted uppercase">メンバー — {group?.members?.length || 0}</div>
            <button type="button" onClick={() => setShowMembers(false)} className="text-muted hover:text-primary inline-flex min-w-[36px] min-h-[36px] items-center justify-center md:hidden" aria-label="メンバー欄を閉じる"><X size={16} /></button>
          </div>
          <div className="relative mb-2">
            <Search size={14} className="absolute left-2 top-1/2 -translate-y-1/2 text-muted pointer-events-none" />
            <input
              className="input w-full text-sm"
              style={{ paddingLeft: "1.75rem", paddingRight: memberFilter ? "1.75rem" : undefined }}
              value={memberFilter}
              onChange={(e) => setMemberFilter(e.target.value)}
              placeholder="メンバーを検索"
              aria-label="メンバーを検索"
            />
            {memberFilter && (
              <button onClick={() => setMemberFilter("")} className="absolute right-1.5 top-1/2 -translate-y-1/2 text-muted hover:text-primary p-0.5" title="検索をクリア"><X size={14} /></button>
            )}
          </div>
          {filteredMembers.length === 0 && memberFilter.trim() ? (
            <div className="text-sm text-muted py-2">該当するメンバーがいません</div>
          ) : filteredMembers.map((m: any) => (
            <GroupMemberRow
              // 2026-12-13 日次 低優先b: API のメンバー select に id が無く
              // 全員 key=undefined だった。グループ内で一意な userId を使う。
              key={m.userId}
              member={m}
              groupId={groupId}
              isSelf={m.user.id === meId}
              presence={presence[m.user.id]}
              activity={memberActivities[m.user.id]?.[0]}
              isTargetOwner={m.user.id === group.creatorId}
              viewerIsOwner={isOwner}
              viewerIsAdmin={isGroupAdmin}
              onChanged={() => mutateGroup()}
            />
          ))}
          <AddMemberBox
            groupId={groupId}
            memberIds={memberIds}
            onAdded={() => mutateGroup()}
            canInvite={isGroupAdmin || !group?.onlyAdminsInvite}
          />
          <button onClick={leaveGroup} disabled={leaving} className="w-full mt-3 text-sm text-red-400 hover:bg-red-500/10 rounded p-2 flex items-center gap-2 disabled:opacity-40 disabled:cursor-wait">
            <LogOut size={14} /> グループを退出
          </button>
        </aside>
        </>
      )}

      {showSettings && group && (
        <GroupSettingsModal
          group={group}
          isOwner={isOwner}
          canEditProfile={isGroupAdmin}
          onClose={() => setShowSettings(false)}
          onSaved={(updated) => mutateGroup({ ...group, ...updated }, { revalidate: false })}
        />
      )}

      {showPinned && (
        <PinnedMessagesModal
          groupId={groupId}
          meId={meId}
          isGroupAdmin={isGroupAdmin}
          onClose={() => setShowPinned(false)}
          onJump={(messageId) => { setShowPinned(false); void jumpToReply(messageId); }}
          onUnpin={(m) => togglePin(m)}
          screenshotProtection={screenshotProtection}
          windowHidden={windowHidden}
        />
      )}

      {callVideo !== null && (
        <GroupCallPanel
          groupId={groupId}
          groupName={group?.name || "グループ"}
          meId={meId}
          meName={session?.user?.name || ""}
          meDisplayName={group?.members?.find((m: any) => m.user.id === meId)?.user?.displayName || session?.user?.name || ""}
          meAvatarUrl={group?.members?.find((m: any) => m.user.id === meId)?.user?.avatarUrl || (session?.user as any)?.image || null}
          video={callVideo}
          onClose={() => setCallVideo(null)}
          screenshotProtection={screenshotProtection}
          windowHidden={windowHidden}
        />
      )}

      {/* 2026-12-09 日次 #7: 転送モーダル (チャンネル画面のマウントと同型)。
          モーダル本体は別班が sourceType/sourceId 対応に拡張済みで、
          グループ画面は { sourceType: "group", sourceId: 会話ID } を渡す
          (モーダル本体のコメント参照)。serverId はグループには無いため渡さない。 */}
      {forwardMessage && (
        <ForwardMessageModal
          sourceType="group"
          sourceId={groupId}
          message={forwardMessage}
          onClose={() => setForwardMessage(null)}
          screenshotProtection={screenshotProtection}
          windowHidden={windowHidden}
        />
      )}
    </div>
  );
}

function GroupMemberRow({
  member, groupId, isSelf, presence, activity, isTargetOwner, viewerIsOwner, viewerIsAdmin, onChanged,
}: {
  member: any; groupId: string; isSelf: boolean; presence?: { online: boolean; status: string }; activity?: any; isTargetOwner: boolean;
  viewerIsOwner: boolean; viewerIsAdmin: boolean; onChanged: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  // 2026-12-12 連続スイープ 0541 グループ #9: キックの送信中ガード
  // (二重送信を防ぐ。別タブ並走は下の 404 成功扱いで吸収する)。
  const kickingRef = useRef(false);
  // 2026-12-12 連続スイープ 0541 グループ #7: 管理人任命・解任の送信中
  // ガード (kickingRef / pinningRef と同型)。二重送信を防ぐ。別タブ並走は
  // サーバー側の updateMany 件数判定で吸収する。
  const togglingAdminRef = useRef(false);
  // 管理人の任命/解任はオーナーのみ。キックはオーナーは誰でも、副管理人は一般メンバーのみ可能。
  const canToggleAdmin = viewerIsOwner && !isSelf && !isTargetOwner;
  const canKick = !isSelf && !isTargetOwner && (viewerIsOwner || (viewerIsAdmin && !member.isAdmin));
  const canManage = canToggleAdmin || canKick;

  const toggleAdmin = async () => {
    if (togglingAdminRef.current) return;
    togglingAdminRef.current = true;
    setMenuOpen(false);
    // 2026-11-17 13:41 #4: 失敗時に無言にしない (AddMemberBox と同じ方式)。
    const notifyFailed = (text: string) => {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text, kind: "discord" } }));
    };
    try {
      const res = await fetch(`/api/groups/${groupId}/members/${member.user.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ isAdmin: !member.isAdmin }),
      });
      if (res.ok) onChanged();
      else {
        const data = await res.json().catch(() => ({}));
        notifyFailed((data as any)?.error || "管理人の変更に失敗しました");
      }
    } catch {
      notifyFailed("管理人の変更に失敗しました");
    } finally {
      togglingAdminRef.current = false;
    }
  };
  const kick = async () => {
    setMenuOpen(false);
    if (!confirm(`${member.user.displayName} をグループから削除しますか?`)) return;
    if (kickingRef.current) return;
    kickingRef.current = true;
    // 2026-11-17 13:41 #4: 失敗時に無言にしない (AddMemberBox と同じ方式)。
    const notifyFailed = (text: string) => {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text, kind: "discord" } }));
    };
    try {
      const res = await fetch(`/api/groups/${groupId}/members/${member.user.id}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      // 404 でも「対象のユーザーはメンバーではありません」なら既にキック
      // 済み (別タブ並走の 2 回目) のため成功扱いにする (deleteMessage と
      // 同型)。グループ自体が無い 404 (「見つかりません」) は失敗のまま。
      if (res.ok || (res.status === 404 && (data as any)?.error === "対象のユーザーはメンバーではありません")) onChanged();
      else notifyFailed((data as any)?.error || "グループからの削除に失敗しました");
    } catch {
      notifyFailed("グループからの削除に失敗しました");
    } finally {
      kickingRef.current = false;
    }
  };

  return (
    <div className="relative flex items-center gap-2 p-1.5 rounded hover:bg-tertiary text-sm group/member">
      <div className="relative shrink-0">
        <Avatar src={member.user.avatarUrl} name={member.user.displayName} size={28} />
        <span className={`presence-dot ${presence?.online ? presence.status || "online" : ""}`} />
      </div>
      <div className="flex-1 min-w-0">
        <div className={`truncate flex items-center gap-1 text-sm ${presence?.online ? "" : "text-muted"}`}>
          <span className="truncate">{member.user.displayName}</span>
          {isTargetOwner && <Crown size={12} className="text-amber-400 shrink-0" aria-label="オーナー" />}
          {!isTargetOwner && member.isAdmin && <ShieldCheck size={12} className="accent shrink-0" aria-label="管理人" />}
        </div>
        {/* 2026-11-23 RT-P1-1 (一部): チャンネル画面のメンバー一覧と同じく
            アクティビティを名前の下に表示する (先頭1件)。無い時は在席状態を出す。 */}
        <div className="text-xs text-muted truncate">{activity ? activityText(activity) : presence?.online ? (presence.status === "idle" ? "退席中" : presence.status === "dnd" ? "取り込み中" : "オンライン") : "オフライン"}</div>
      </div>
      {canManage && (
        <>
          <button
            onClick={() => setMenuOpen((v) => !v)}
            className="text-muted hover:text-primary p-1 opacity-0 group-hover/member:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100 shrink-0"
            title="メンバーを管理"
          >
            <MoreVertical size={14} />
          </button>
          {menuOpen && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setMenuOpen(false)} />
              <div className="absolute right-0 top-full mt-1 z-50 w-44 bg-secondary border border-app rounded-lg max-h-[calc(100dvh-5rem)] overflow-y-auto shadow-xl py-1 text-sm">
                {canToggleAdmin && (
                  <button onClick={toggleAdmin} className="w-full text-left px-3 py-1.5 hover:bg-tertiary flex items-center gap-2">
                    <ShieldCheck size={14} /> {member.isAdmin ? "管理人を解除" : "管理人にする"}
                  </button>
                )}
                {canKick && (
                  <button onClick={kick} className="w-full text-left px-3 py-1.5 hover:bg-tertiary text-red-400 flex items-center gap-2">
                    <UserMinus size={14} /> グループから削除
                  </button>
                )}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

function AddMemberBox({ groupId, memberIds, onAdded, canInvite }: { groupId: string; memberIds: string[]; onAdded: () => void; canInvite: boolean }) {
  // 2026-12-11 連続スイープ 2141 グループ #9: 招待の送信中ガード (同ファイルの sendingRef と同じ方式)。
  // ガードが無いと confirm を 2回通した POST が 2回飛び、2回目はサーバーが
  // { alreadyMember: true } を返すため「すでにメンバーです」と誤表示された。
  // state はボタン無効化用。
  const addingRef = useRef(false);
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState("");
  // 入力のたびに /api/users/search を叩かないよう、300ms デバウンスした
  // クエリを SWR のキーにする (右レールと同じ方式)。
  const [debouncedQ, setDebouncedQ] = useState("");
  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQ(q), 300);
    return () => window.clearTimeout(t);
  }, [q]);
  const { data: users, error: searchError, isLoading: searchLoading } = useSWR(debouncedQ ? `/api/users/search?q=${encodeURIComponent(debouncedQ)}` : null, fetcher);
  // 2026-11-19 13:41 #14: 検索結果から現メンバーを除く。追加済みの人を
  // 招待しようとしても一覧に出ないため「成功」に見えない。
  const memberIdSet = useMemo(() => new Set(memberIds || []), [memberIds]);
  const visibleUsers = (Array.isArray(users) ? users : []).filter((u: any) => !memberIdSet.has(u.id));

  const add = async (user: { id: string; displayName?: string; username?: string }) => {
    // 2026-11-22 05:41 #11: 招待はワンクリックで即 POST だったため、
    // 誤クリックで間違った人を即招待してしまっていた (取り消しはキックのみ)。
    // キックと同じく confirm() で確認してから送る。
    const label = user.displayName || user.username || user.id;
    if (!window.confirm(`${label} をこのグループに招待しますか？`)) return;
    if (addingRef.current) return;
    addingRef.current = true;
    setAdding(true);
    const userId = user.id;
    const notifyFailed = (text: string) => {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text, kind: "discord" } }));
    };
    try {
      const res = await fetch(`/api/groups/${groupId}/members`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ userId }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        // 2026-11-19 13:41 #14: サーバーが既存メンバーに
        // { ok: true, alreadyMember: true } を返す場合は、追加できたように
        // 見せないよう「すでにメンバーです」と知らせる。
        if ((data as any)?.alreadyMember) {
          notifyFailed("すでにメンバーです");
          return;
        }
        setQ(""); onAdded();
      } else {
        // 失敗時は無言にしない (セッション切れ等に気づけるようにする)。
        notifyFailed((data as any)?.error || "メンバーの追加に失敗しました");
      }
    } catch {
      notifyFailed("メンバーの追加に失敗しました");
    } finally {
      addingRef.current = false;
      setAdding(false);
    }
  };

  if (!canInvite) {
    return (
      <div className="mt-3 border-t border-app pt-3 text-xs text-muted flex items-center gap-1.5">
        <Lock size={12} /> このグループではメンバーの招待は管理人のみ行えます
      </div>
    );
  }

  return (
    <div className="mt-3 border-t border-app pt-3">
      <div className="text-xs text-muted uppercase mb-1.5 flex items-center gap-1"><UserPlus size={12} /> メンバーを追加</div>
      <input className="input text-sm" placeholder="ユーザーを検索" value={q} onChange={(e) => setQ(e.target.value)} />
      {/* 2026-12-16 日次 追加所見: 検索の失敗・0件・全員既メンバーを表示する。 */}
      {debouncedQ && searchError && (
        <div className="mt-1.5 text-xs text-red-400">検索に失敗しました。少し待ってからもう一度試してください</div>
      )}
      {debouncedQ && !searchError && !searchLoading && Array.isArray(users) && visibleUsers.length === 0 && (
        <div className="mt-1.5 text-xs text-muted">{users.length > 0 ? "全員すでにメンバーです" : "該当するユーザーがいません"}</div>
      )}
      {debouncedQ && visibleUsers.length > 0 && (
        <div className="mt-1.5 space-y-1 max-h-32 overflow-y-auto">
          {visibleUsers.map((u: any) => (
            <button key={u.id} onClick={() => add(u)} disabled={adding} className="w-full flex items-center gap-2 p-1.5 rounded hover:bg-tertiary text-left text-sm disabled:opacity-40 disabled:cursor-wait">
              <Avatar src={u.avatarUrl} name={u.displayName} size={24} />
              {u.displayName}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
