"use client";
// Composer: X (Twitter) に近い横並びアバター+入力エリアのレイアウト。
// - アバターが左、テキストエリアが右(Xと同じ構造)
// - ツールバーは入力欄の下に横並び
// - 投票ボタンはラベル付きで視認性向上
// - 公開範囲は「全員」ピルとして控えめに表示
// - 自動下書き(8秒ごと差分保存)継続
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Vote, X, FileText, CalendarClock, Plus } from "lucide-react";
import useSWR from "swr";
import { useSession } from "next-auth/react";
import Avatar from "./Avatar";
import ImageUploadButton from "./ImageUploadButton";
import GifPicker from "./GifPicker";
import MentionInput from "./MentionInput";
import CharCountRing from "./CharCountRing";
import { runChatCommand } from "@/lib/chatCommands";
import { playUiSound } from "@/lib/uiSounds";
import VisibilityPicker, { Visibility } from "./VisibilityPicker";
import ReplyPolicyPicker, { ReplyPolicy } from "./ReplyPolicyPicker";
import PollComposer, { DEFAULT_POLL, PollComposerValue } from "./PollComposer";
import DraftsMenu, { DraftRecord } from "./DraftsMenu";
import { getAttachmentKind, getAttachmentFileName } from "@/lib/attachments";
import { uploadAttachments, fileSignature } from "@/lib/upload";
// 2026-11-29 連続スイープ 1941 #2: サーバーと同じ forbiddenControlChars
// (src/lib/validation.ts:6) を import して使う。正規表現をコピーして別物に
// しない (サーバーと判定がずれないようにするため)。
import { forbiddenControlChars } from "@/lib/validation";
import { recordRecentHashtags } from "@/lib/recentHashtags";
import { clearClientRequestId, resolveClientRequestId, type ClientRequestIdSlot } from "@/lib/clientRequestId";
import { extractMentions } from "@/lib/mentions";
import { type AttachmentMeta } from "@/lib/videoLimits";
// 2026-11-26 アカウント同期 Team C: 投稿下書きを /api/account/draft にも繋ぐ
// (loadDraft で開いた時に復元、saveDraft で入力時にデバウンス保存)。
// 既存の /api/drafts へのリッチ自動保存 (画像・投票・追加分つき、8秒) は
// そのまま残す。アカウント下書きは本文のみの軽い同期で、復元は
// 入力が空のときだけ行い、既存の下書き復元と競合しないようにする。
import { loadDraft, saveDraft, cancelPendingDraftSave } from "@/lib/accountSync";

const fetcher = (u: string) => fetch(u).then(r => r.json());

// ホーム直置きとモーダルなど、トップレベルコンポーザーが同時に複数
// マウントされることがある。自動下書き行は1ユーザー1件のため、
// 最後に操作したインスタンスだけが自動保存する (操作していない側の
// 古い入力・復元直後のタイマーが、操作中の側の下書きを上書きしない)。
let activeComposerId: string | null = null;

// 公開範囲の広い順。返信モードなどで親投稿より広い公開範囲にしないためのクランプ用。
const VISIBILITY_ORDER: Visibility[] = ["public", "followers", "close", "self"];
const clampVisibility = (v: Visibility, max?: Visibility): Visibility => {
  if (!max) return v;
  const i = Math.max(VISIBILITY_ORDER.indexOf(v), VISIBILITY_ORDER.indexOf(max));
  return VISIBILITY_ORDER[i < 0 ? 0 : i];
};

// 2026-11-24 1941 #11: 予約パネルの datetime-local 用ローカル時刻変換。
// toISOString() はUTCのため JST では約9時間ずれる。scheduled/page.tsx の
// toLocalInputValue と同じくローカル getters で組み立てる。
const toLocalInputValue = (d: Date): string => {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

type QuoteTarget = {
  id: string;
  content: string;
  images: string[];
  imageUrl?: string | null;
  author: { username: string; displayName: string; avatarUrl?: string | null };
};

// スレッド追加分（2件目以降）の1件。
// 2026-12-13 連続スイープ 1941 #4/#14: index ではなく安定 ID で同一性を
// 追う (送信中・アップロード中に追加分を消す／足すと index がずれ、
// 別の追加分に画像が付いたり送信済み分と取り違えたりしていた)。
// ID はクライアント内のみ (下書き保存時はサーバー sanitize で落ちる)。
type ExtraPost = {
  id: string;
  content: string;
  images: string[];
  attachmentMeta: AttachmentMeta[];
  altByUrl: Record<string, string>;
};

// 2026-12-12 連続スイープ 1941 #12: 送信時の attachmentMeta を組み立てる。
// 既存メタには alt を混ぜ、メタの無い URL (GIF・メタなし復元画像) で alt が
// 入力されているものには { url, kind, alt } のメタを合成する。従来は既存
// メタへ混ぜるだけだったため、GIF の alt が無言で落ちていた。
const newExtraId = (): string =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `ex-${Date.now()}-${Math.random().toString(36).slice(2)}`;

const buildAttachmentMetaWithAlt = (
  imgs: string[],
  metas: AttachmentMeta[],
  altMap: Record<string, string>
): AttachmentMeta[] => {
  const byUrl = new Map<string, AttachmentMeta>();
  for (const m of metas) {
    if (!imgs.includes(m.url) || byUrl.has(m.url)) continue;
    byUrl.set(m.url, altMap[m.url] ? { ...m, alt: altMap[m.url] } : m);
  }
  for (const url of imgs) {
    const alt = altMap[url];
    if (!alt || byUrl.has(url)) continue;
    const kind = getAttachmentKind(url);
    if (kind !== "image" && kind !== "video") continue;
    byUrl.set(url, { url, kind, alt });
  }
  const result: AttachmentMeta[] = [];
  for (const url of imgs) {
    const m = byUrl.get(url);
    if (m) result.push(m);
  }
  return result;
};

// 2026-12-14 連続スイープ 1941 #3: 同時マウントするトップレベル
// コンポーザー (ホーム欄と投稿モーダル) の入力同期バス。従来は所有権
// ガードが自動保存を止めるだけで入力同期が無く、モーダルで「AB」と
// 編集して閉じた後ホーム欄の古い「A」に「C」を足すと「AC」が保存され
// 「B」が消えていた。操作中インスタンスの変更を他インスタンスへ即時
// 反映し、新規マウント時は直近の共有状態を引き継ぐ。
type ComposerSyncState = {
  seq: number;
  sourceId: string;
  userId: string | null;
  content: string;
  images: string[];
  attachmentMeta: AttachmentMeta[];
  altByUrl: Record<string, string>;
  visibility: Visibility;
  replyPolicy: ReplyPolicy;
  isSensitive: boolean;
  poll: PollComposerValue | null;
  quoteDraft: QuoteTarget | null;
  quoteMode: "normal" | "image-only";
  extras: ExtraPost[];
  resumeThreadId: string | null;
  consumeDraftId: string | null;
  scheduleDate: string;
  scheduleTime: string;
  showSchedule: boolean;
  autoDraftId: string | null;
  lastSaved: string;
  baseline: {
    snapshot: string;
    content: string;
    visibility: Visibility;
    replyPolicy: ReplyPolicy;
    isSensitive: boolean;
  } | null;
};
let composerSyncSeq = 0;
let latestComposerSync: ComposerSyncState | null = null;
const composerSyncListeners = new Set<(sync: ComposerSyncState) => void>();
// マウント中のトップレベルインスタンス (id -> 同期済み seq)。
// 操作中インスタンスが閉じたら、最新状態を持つ側へ所有権を引き継ぐ。
const mountedComposerSeq = new Map<string, () => number>();
const cloneSyncValue = <T,>(v: T): T => {
  try {
    return JSON.parse(JSON.stringify(v)) as T;
  } catch {
    return v;
  }
};

export default function PostComposer({
  onPosted,
  parentId,
  quote,
  defaultVisibility = "public",
  maxVisibility,
  compact = false,
  autoFocus = false,
  registerFlushDraft,
  onBusyChange,
}: {
  // 2026-12-06 日次 #11: 第2引数でスレッド追加の部分失敗を伝える。
  // 失敗時はモーダル版コンポーザーが閉じずに残りを再試行できるようにする。
  onPosted: (p: any, opts?: { partialFailure?: boolean }) => void;
  parentId?: string;
  quote?: QuoteTarget | null;
  defaultVisibility?: Visibility;
  // 返信モードで親投稿より広い公開範囲を選ばせないための上限。
  maxVisibility?: Visibility;
  compact?: boolean;
  autoFocus?: boolean;
  // 2026-12-13 日次 #11: モーダルを閉じる前に自動下書きを即時保存する
  // ための関数を親へ登録する (true=保存済み/入力なし、false=保存不可)。
  registerFlushDraft?: (fn: (() => Promise<boolean>) | null) => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const { data: session } = useSession();
  const { data: me } = useSWR(session?.user ? "/api/me" : null, fetcher);
  // 2026-12-13 連続スイープ 1941 #6: アカウント下書きのキャッシュを
  // アカウント別に引くための userId (セッション由来)。
  const userId: string | null = session?.user?.id ?? null;
  // 公開範囲・返信制限・センシティブを手で変えたら、アカウント下書きの
  // 非同期復元で上書きしないための印。
  const settingsTouchedRef = useRef(false);
  // 同時マウント時の自動保存の所有権 (モジュール冒頭の activeComposerId)。
  const instanceId = useId();
  // フォーカス／ポインタで所有権を取る直前に、他インスタンスの最新
  // 入力を取り込む (下の同期ブロックが実体を登録する)。
  const adoptLatestSyncRef = useRef<(() => void) | null>(null);
  const claimActiveComposer = () => {
    adoptLatestSyncRef.current?.();
    activeComposerId = instanceId;
  };
  const isActiveComposer = () => activeComposerId === null || activeComposerId === instanceId;
  useEffect(() => {
    claimActiveComposer();
    // アンマウント時に所有権を空に戻さない。戻すと、モーダルを閉じた直後に
    // ホーム側の古い自動保存タイマーが「所有者なし」として発火し、
    // モーダルで保存した下書きを上書きしてしまう。次に操作する
    // インスタンスが focus / pointerdown で所有権を取り直す。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // 下書きから復元した直後の状態 (ベースライン)。復元しただけでは
  // 自動保存しない。本文だけ復元するアカウント下書き経路で、復元直後の
  // 本文のみ保存が自動下書き行の画像・投票・追加分・引用を消していたため。
  // ユーザーが編集してベースラインと変わったら通常どおり保存する。
  const draftBaselineRef = useRef<{
    snapshot: string;
    content: string;
    visibility: Visibility;
    replyPolicy: ReplyPolicy;
    isSensitive: boolean;
  } | null>(null);

  const [content, setContent] = useState("");
  const [images, setImages] = useState<string[]>([]);
  // P1-2: 添付の動画メタデータ (アップロード時の事前チェックで取得)。
  // 投稿作成時に attachmentMeta としてサーバーへ送る。画像を外したら対応する
  // メタデータも一緒になくす (removeImage を参照)。
  const [attachmentMeta, setAttachmentMeta] = useState<AttachmentMeta[]>([]);
  // 画像ごとのaltテキスト（url → alt）。投稿時に attachmentMeta へ混ぜる。
  const [altByUrl, setAltByUrl] = useState<Record<string, string>>({});
  const [videoWarning, setVideoWarning] = useState<string | null>(null);
  // 2026-11-26 1141 #8: 警告は .mov 動画があるときだけ出す
  // (uploadAttachments の warnings は videoLimits.videoWarning 由来で
  // .mov 限定)。添付を外した後は .mov 動画が残っているかで消すかを決める。
  // メタの kind が video でも mp4 等なら警告の対象外なので、mime か
  // 拡張子で .mov かを見る。メタが無い URL は拡張子だけで判定する。
  const MOV_WARNING_TEXT = ".mov (HEVC) 形式の動画は一部のブラウザで再生できない場合があります。mp4 への変換をおすすめします。";
  const isMovAttachment = (url: string, metas: AttachmentMeta[]) => {
    const m = metas.find((x) => x.url === url);
    if (m) return m.kind === "video" && (m.mime === "video/quicktime" || /\.mov$/i.test(url));
    return /\.mov$/i.test(url) && getAttachmentKind(url) === "video";
  };
  const hasMovVideo = (imgs: string[], metas: AttachmentMeta[], exs: ExtraPost[]) =>
    imgs.some((u) => isMovAttachment(u, metas)) ||
    exs.some((ex) => ex.images.some((u) => isMovAttachment(u, ex.attachmentMeta || [])));
  const [visibility, setVisibility] = useState<Visibility>(defaultVisibility);
  // 返信モードでは親投稿より広い公開範囲にしない（親が followers/close/self
  // なら返信もそれ以下にクランプする）。送信・下書き保存はこの値を使う。
  const effectiveVisibility = clampVisibility(visibility, maxVisibility);
  const [replyPolicy, setReplyPolicy] = useState<ReplyPolicy>("everyone");
  // センシティブな内容を含む投稿（引用付きでは出さない。返信でも出せる：2026-11-19 03:41 連続スイープ D2）。
  const [isSensitive, setIsSensitive] = useState(false);
  const [showSchedule, setShowSchedule] = useState(false);
  const [showGif, setShowGif] = useState(false);
  // 2026-12-08 1141 #10: スレッド追加分の GIF ピッカーを開いている追加分の index (null = 閉)。
  const [extraGifIndex, setExtraGifIndex] = useState<number | null>(null);
  // 2026-11-27 AI-UI 第3波 B-C08: 予約日時は日付と時刻を分けて入力する。
  // scheduledAt は導出値（"YYYY-MM-DDTHH:mm"、どちらか空なら ""）。
  // カスタムカレンダーピッカーは作らない（別ラウンド）。
  const [scheduleDate, setScheduleDate] = useState("");
  const [scheduleTime, setScheduleTime] = useState("");
  const scheduledAt = scheduleDate && scheduleTime ? `${scheduleDate}T${scheduleTime}` : "";
  // 「予約する」の有効条件：組み立てた日時が有効で、現在＋1分〜30日後の範囲内。
  const scheduleDateTime = scheduledAt ? new Date(scheduledAt) : null;
  const scheduleInRange =
    scheduleDateTime !== null &&
    !Number.isNaN(scheduleDateTime.getTime()) &&
    scheduleDateTime.getTime() >= Date.now() + 60_000 &&
    scheduleDateTime.getTime() <= Date.now() + 30 * 24 * 60 * 60 * 1000;
  // スレッド追加：2件目以降の投稿（最大5件まで追加、合計6件）。
  // 2026-11-19 03:41 連続スイープ D4: 追加分も下書きに含める (extrasDraft)。
  // 2026-11-17 19:41 連続スイープ #3: 追加分にも動画メタと alt を持たせる
  // (メイン投稿と同じ形で送信するため)。
  const [extras, setExtras] = useState<ExtraPost[]>([]);
  const updateExtra = (i: number, patch: Partial<ExtraPost>) => {
    setExtras((prev) => prev.map((ex, j) => (j === i ? { ...ex, ...patch } : ex)));
  };
  // 2026-11-26 1141 #3: 追加分のパッチを最新の prev から組み立てるための
  // ヘルパー。updateExtra(i, patch) は patch 自体を呼び出し時のクロージャ
  // から作るため、アップロード中に2回ペーストすると後勝ちで先の画像・
  // メタが消える。こちらは prev を受け取って次の追加分を返す。
  const updateExtraWith = (i: number, fn: (ex: ExtraPost) => ExtraPost) => {
    setExtras((prev) => prev.map((ex, j) => (j === i ? fn(ex) : ex)));
  };
  const [poll, setPoll] = useState<PollComposerValue | null>(null);
  const [quoteMode, setQuoteMode] = useState<"normal" | "image-only">("normal");
  const [loading, setLoading] = useState(false);
  const [consumeDraftId, setConsumeDraftId] = useState<string | null>(null);
  const [quoteDraft, setQuoteDraft] = useState<QuoteTarget | null>(quote ?? null);
  const activeQuote = quoteDraft;
  // 2026-12-13 連続スイープ 0341 #12: 下書き復元時の引用取得 (非同期) が
  // 終わるまで投稿・予約・手動保存を無効化するためのフラグと世代番号
  // (復元を続けて行ったとき、遅れた前回の取得結果で上書きしないため)。
  const [quoteRestoring, setQuoteRestoring] = useState(false);
  const quoteRestoreGenRef = useRef(0);
  const autoDraftIdRef = useRef<string | null>(null);
  const lastSavedRef = useRef<string>("");
  // 2026-11-23 1141 #7: 自動下書きのタイマー／世代管理。投稿成功時に
  // タイマーを破棄し世代を進めることで、投稿済み内容が下書きとして復活しないようにする。
  const autoDraftTimerRef = useRef<number | null>(null);
  // 2026-12-14 連続スイープ 1941 #2: 未保存変更の最初の時刻。
  // 8秒デバウンスは入力のたび張り直されるため、書き続けると保存が
  // 無限に延びていた。最初の変更から最大8秒で必ず保存する
  // (スロットル上限付きデバウンス)。
  const firstUnsavedAtRef = useRef<number | null>(null);
  const draftGenRef = useRef(0);
  // 2026-12-13 連続スイープ 1941 #4: 送信成功した内容の下書きスナップ
  // ショット。送信中に打った分を含む自動保存が世代不一致で来たとき、
  // 投稿済み内容そのものなら行を消し、追記分を含むなら行を残す判定用。
  const submittedDraftSnapshotRef = useRef<string | null>(null);
  // 2026-12-13 日次 #23: 引用を×で外した直後は自動下書きを即時保存し、
  // 下書き側の引用状態も消す (8秒待つと閉じたときに引用が復活する)。
  const quoteRemovedRef = useRef(false);
  // 2026-11-24 1941 #14: 添付済みファイルの署名 (name+size+lastModified)
  // →URL の対応表。同じファイルを2回選ぶ／貼る重複添付を弾く。
  // ImageUploadButton と handlePastedFiles で共有する (URL は毎回変わるため
  // 比較に使えない)。添付を外したら対応する署名も消す (選び直せるように)。
  const mainSignatureMapRef = useRef<Map<string, string>>(new Map());
  // 2026-12-13 連続スイープ 1941 #14: 追加分の署名表は index でなく
  // 追加分 ID で引く (削除で index がずれても表が追従する)。
  const extraSignatureMapsRef = useRef<Map<string, Map<string, string>>>(new Map());
  const getExtraSignatureMap = (extraId: string): Map<string, string> => {
    let m = extraSignatureMapsRef.current.get(extraId);
    if (!m) { m = new Map(); extraSignatureMapsRef.current.set(extraId, m); }
    return m;
  };
  const forgetUrlsFromMap = (map: Map<string, string>, urls: string[]) => {
    for (const [sig, url] of Array.from(map.entries())) {
      if (urls.includes(url)) map.delete(sig);
    }
  };
  // 追加分を消すとき、その追加分の添付署名表も一緒に消す。
  const forgetExtraSignatureMap = (extraId: string) => {
    extraSignatureMapsRef.current.delete(extraId);
  };
  const clearSignatureMaps = () => {
    mainSignatureMapRef.current.clear();
    extraSignatureMapsRef.current.clear();
  };
  // 2026-11-23 日次 #9: スレッド追加の途中失敗後、再試行で連鎖が切れないよう
  // 最後に成功した投稿 ID を保持する (次の送信で残りの追加分はここへの返信になる)。
  const [resumeThreadId, setResumeThreadId] = useState<string | null>(null);
  // 2026-12-13 連続スイープ 1941 #33: 投稿と予約で共通の送信ロック。
  // 従来は別々の ref + loading state 頼みで、同 tick の連打
  // (予約確定直後の Ctrl+Enter 等) で通常投稿と予約が両方送れた。
  const sendLockRef = useRef(false);
  // 2026-12-15 連続スイープ 0341 #4: 作成の冪等キー保持。応答が届かず
  // 再送しても同じキーで二重投稿にならない。成功したら捨てる。
  const mainRequestIdRef = useRef<ClientRequestIdSlot>(null);
  const extraRequestIdRefs = useRef(new Map<string, { current: ClientRequestIdSlot }>());
  const scheduleRequestIdRef = useRef<ClientRequestIdSlot>(null);
  const extraRequestIdSlot = (extraId: string) => {
    let slot = extraRequestIdRefs.current.get(extraId);
    if (!slot) {
      slot = { current: null };
      extraRequestIdRefs.current.set(extraId, slot);
    }
    return slot;
  };
  // 2026-12-14 連続スイープ 1941 #3: 同時マウント同期の実体。
  // トップレベル (返信・引用でない) インスタンス同士だけが対象。
  const syncSeqRef = useRef(0);
  const applyingSyncRef = useRef(false);
  const prevSyncSnapshotRef = useRef<string | null>(null);
  const syncUserIdRef = useRef<string | null>(userId);
  syncUserIdRef.current = userId;
  const applyComposerSync = (sync: ComposerSyncState) => {
    // 2026-12-16 連続スイープ 0341 #13: 適用結果が現在stateと同一だと
    // 同期effectの依存が変わらず実行されず、applyingSyncRef が残って
    // 直後の編集1回分が配信されなかった。同一スナップショットなら
    // フラグを立てない (effect側の payload と同じキー順で比較する)。
    const incomingSnapshot = JSON.stringify({
      userId: sync.userId,
      content: sync.content,
      images: sync.images,
      attachmentMeta: sync.attachmentMeta,
      altByUrl: sync.altByUrl,
      visibility: sync.visibility,
      replyPolicy: sync.replyPolicy,
      isSensitive: sync.isSensitive,
      poll: sync.poll,
      quoteDraft: sync.quoteDraft,
      quoteMode: sync.quoteMode,
      extras: sync.extras,
      resumeThreadId: sync.resumeThreadId,
      consumeDraftId: sync.consumeDraftId,
      scheduleDate: sync.scheduleDate,
      scheduleTime: sync.scheduleTime,
      showSchedule: sync.showSchedule,
      autoDraftId: sync.autoDraftId,
      lastSaved: sync.lastSaved,
      baseline: sync.baseline,
    });
    applyingSyncRef.current = incomingSnapshot !== prevSyncSnapshotRef.current;
    syncSeqRef.current = sync.seq;
    settingsTouchedRef.current = true;
    setContent(sync.content);
    setImages([...sync.images]);
    setAttachmentMeta(cloneSyncValue(sync.attachmentMeta));
    setAltByUrl({ ...sync.altByUrl });
    setVisibility(sync.visibility);
    setReplyPolicy(sync.replyPolicy);
    setIsSensitive(sync.isSensitive);
    setPoll(cloneSyncValue(sync.poll));
    setQuoteDraft(cloneSyncValue(sync.quoteDraft));
    setQuoteMode(sync.quoteMode);
    setExtras(cloneSyncValue(sync.extras));
    setResumeThreadId(sync.resumeThreadId);
    setConsumeDraftId(sync.consumeDraftId);
    setScheduleDate(sync.scheduleDate);
    setScheduleTime(sync.scheduleTime);
    setShowSchedule(sync.showSchedule);
    autoDraftIdRef.current = sync.autoDraftId;
    lastSavedRef.current = sync.lastSaved;
    draftBaselineRef.current = cloneSyncValue(sync.baseline);
  };
  const adoptLatestComposerSync = () => {
    if (parentId || quote) return;
    const latest = latestComposerSync;
    if (!latest || latest.sourceId === instanceId) return;
    if (latest.seq <= syncSeqRef.current) return;
    if (latest.userId !== syncUserIdRef.current) return;
    applyComposerSync(latest);
  };
  adoptLatestSyncRef.current = adoptLatestComposerSync;
  useEffect(() => {
    if (parentId || quote) return;
    const listener = (sync: ComposerSyncState) => {
      if (sync.sourceId === instanceId || sync.seq <= syncSeqRef.current) return;
      if (sync.userId !== syncUserIdRef.current) return;
      applyComposerSync(sync);
    };
    composerSyncListeners.add(listener);
    mountedComposerSeq.set(instanceId, () => syncSeqRef.current);
    return () => {
      composerSyncListeners.delete(listener);
      mountedComposerSeq.delete(instanceId);
      // 自分が操作中で閉じる場合、同期済みの最新状態を持つ他
      // インスタンスへ所有権を渡す (その側の自動保存タイマーが
      // 発火できるように。古い入力の側へは渡さない)。
      if (activeComposerId === instanceId && latestComposerSync) {
        for (const [id, getSeq] of mountedComposerSeq) {
          if (getSeq() === latestComposerSync.seq) {
            activeComposerId = id;
            break;
          }
        }
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // userId が後から取れた場合も共有状態を引き継ぐ。
  useEffect(() => {
    adoptLatestComposerSync();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);
  useEffect(() => {
    if (parentId || quote) return;
    const payload = {
      userId,
      content,
      images,
      attachmentMeta,
      altByUrl,
      visibility,
      replyPolicy,
      isSensitive,
      poll,
      quoteDraft,
      quoteMode,
      extras,
      resumeThreadId,
      consumeDraftId,
      scheduleDate,
      scheduleTime,
      showSchedule,
      autoDraftId: autoDraftIdRef.current,
      lastSaved: lastSavedRef.current,
      baseline: draftBaselineRef.current,
    };
    const snapshot = JSON.stringify(payload);
    if (applyingSyncRef.current) {
      applyingSyncRef.current = false;
      prevSyncSnapshotRef.current = snapshot;
      return;
    }
    if (prevSyncSnapshotRef.current === null) {
      prevSyncSnapshotRef.current = snapshot;
      return;
    }
    if (snapshot === prevSyncSnapshotRef.current) return;
    prevSyncSnapshotRef.current = snapshot;
    // 非操作インスタンスの変更 (復元等) は配信しない。
    if (!isActiveComposer()) return;
    const sync: ComposerSyncState = {
      ...cloneSyncValue(payload),
      seq: ++composerSyncSeq,
      sourceId: instanceId,
    };
    syncSeqRef.current = sync.seq;
    latestComposerSync = sync;
    for (const listener of [...composerSyncListeners]) listener(sync);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, content, images, attachmentMeta, altByUrl, visibility, replyPolicy, isSensitive, poll, quoteDraft, quoteMode, extras, resumeThreadId, consumeDraftId, scheduleDate, scheduleTime, showSchedule]);

  // 2026-12-12 連続スイープ 1941 #5/#10: 全経路 (ボタン／ペースト／ドロップ、
  // メイン・追加分) で共有するアップロード進行中カウンタ。進行中は投稿・
  // 予約を無効化し (canSubmit／schedulePost)、別経路の添付開始も断る。
  // mainUploadingCount は投票との排他判定用 (追加分のアップロード中は
  // メインへ投票を付けても排他は崩れないため分ける)。
  const [uploadingCount, setUploadingCount] = useState(0);
  const [mainUploadingCount, setMainUploadingCount] = useState(0);
  const uploadingCountRef = useRef(0);
  const changeUploading = (isMain: boolean, delta: number) => {
    uploadingCountRef.current = Math.max(0, uploadingCountRef.current + delta);
    setUploadingCount((c) => Math.max(0, c + delta));
    if (isMain) setMainUploadingCount((c) => Math.max(0, c + delta));
    onBusyChange?.(sendLockRef.current || uploadingCountRef.current > 0);
  };
  const handleMainUploadingChange = (uploading: boolean) => changeUploading(true, uploading ? 1 : -1);
  const handleExtraUploadingChange = (uploading: boolean) => changeUploading(false, uploading ? 1 : -1);
  // 日次 11-16 #2: 手動下書き保存の連打ガード (ref + ボタンの disabled)。
  const savingDraftRef = useRef(false);
  const [savingManualDraft, setSavingManualDraft] = useState(false);

  useEffect(() => {
    setQuoteDraft(quote ?? null);
    // 2026-11-28 0341 #3: 引用先が変わったときに quoteMode を見直す。
    // 画像なしの引用に "image-only" が残ると、PostCard の通常引用・画像のみ引用の
    // どちらの分岐も描画せず引用が不可視になる。画像がない引用は normal に戻す。
    const nextImages = quote?.images?.length ? quote.images : quote?.imageUrl ? [quote.imageUrl] : [];
    if (!quote || nextImages.length === 0) setQuoteMode("normal");
  }, [quote?.id]);

  // 2026-11-26 アカウント同期 Team C: 入力内容の最新値を ref で追う
  // (下書き復元の非同期コールバックが入力中の内容を上書きしないため)。
  const contentRef = useRef("");
  useEffect(() => {
    contentRef.current = content;
  }, [content]);

  // 2026-11-28 0341 #8: スレッド追加分の最新状態を ref で追う
  // (handlePastedFiles のアップロード完了時に、対象の追加分がまだ
  // 存在するか確認するため)。
  const extrasRef = useRef<ExtraPost[]>([]);
  useEffect(() => {
    extrasRef.current = extras;
  }, [extras]);

  // 2026-12-12 連続スイープ 0341 #4: メイン添付の最新状態を ref で追う
  // (handlePastedFiles のアップロード完了時に、残り枠を最新状態から計算するため)。
  const imagesRef = useRef<string[]>([]);
  useEffect(() => {
    imagesRef.current = images;
  }, [images]);

  // 2026-12-13 連続スイープ 1941 #4: 送信成功時のクリアで .mov 警告を
  // 最新状態から判定し直すため、メタも ref で追う。
  const attachmentMetaRef = useRef<AttachmentMeta[]>([]);
  useEffect(() => {
    attachmentMetaRef.current = attachmentMeta;
  }, [attachmentMeta]);

  // 2026-12-13 連続スイープ 1941 #4: 送信中に変更されたかを成功時に
  // 判定するため、投票・引用・予約日時も ref で追う。
  const pollRef = useRef<PollComposerValue | null>(null);
  useEffect(() => {
    pollRef.current = poll;
  }, [poll]);
  const quoteIdRef = useRef<string | null>(null);
  useEffect(() => {
    quoteIdRef.current = activeQuote?.id ?? null;
  }, [activeQuote?.id]);
  const scheduleDateRef = useRef("");
  useEffect(() => {
    scheduleDateRef.current = scheduleDate;
  }, [scheduleDate]);
  const scheduleTimeRef = useRef("");
  useEffect(() => {
    scheduleTimeRef.current = scheduleTime;
  }, [scheduleTime]);

  // 設定系の最新値を ref で追う (下書き復元の非同期コールバックと
  // ベースライン構築が古いクロージャの値を使わないため)。
  const visibilityRef = useRef(visibility);
  useEffect(() => { visibilityRef.current = visibility; }, [visibility]);
  const replyPolicyRef = useRef(replyPolicy);
  useEffect(() => { replyPolicyRef.current = replyPolicy; }, [replyPolicy]);
  const isSensitiveRef = useRef(isSensitive);
  useEffect(() => { isSensitiveRef.current = isSensitive; }, [isSensitive]);
  const quoteModeRef = useRef(quoteMode);
  useEffect(() => { quoteModeRef.current = quoteMode; }, [quoteMode]);
  const resumeThreadIdRef = useRef(resumeThreadId);
  useEffect(() => { resumeThreadIdRef.current = resumeThreadId; }, [resumeThreadId]);

  // 自動下書きのスナップショット文字列。自動保存・即時保存・ベースライン・
  // 送信済み判定で形を揃えるため一箇所で組み立てる。
  const buildDraftSnapshot = (st: {
    content: string;
    images: string[];
    visibility: Visibility;
    poll: PollComposerValue | null;
    quoteMode: "normal" | "image-only";
    quoteId: string | null;
    attachmentMeta: AttachmentMeta[];
    altByUrl: Record<string, string>;
    replyPolicy: ReplyPolicy;
    isSensitive: boolean;
    extras: ExtraPost[];
    resumeThreadId: string | null;
  }): string =>
    JSON.stringify({
      content: st.content,
      images: st.images,
      visibility: st.visibility,
      poll: st.poll,
      quoteMode: st.quoteMode,
      quoteId: st.quoteId,
      parentId: parentId ?? null,
      attachmentMeta: st.attachmentMeta,
      altByUrl: st.altByUrl,
      replyPolicy: st.replyPolicy,
      isSensitive: st.isSensitive,
      extras: st.extras,
      resumeThreadId: st.resumeThreadId,
    });

  // 2026-11-26 アカウント同期 Team C: 開いた時にサーバーの下書きを復元する。
  // トップレベル投稿のみ。入力が空のときだけ復元し、既存の /api/drafts 経由の
  // 復元 (DraftsMenu) や入力中の内容を上書きしない。サーバー未実装・失敗時は
  // loadDraft が localStorage キャッシュを返す (無ければ何もしない)。
  // 2026-12-13 連続スイープ 1941 #1/#6: 復元は userId が取れてから
  // アカウントごとに1回だけ行い、本文と一緒に公開範囲・返信制限・
  // センシティブも戻す (従来は本文のみで、設定が既定の public に
  // 戻ったまま復元されていた)。入力中・設定を手で変えた後は上書きしない。
  const accountDraftRestoredForRef = useRef<string | null>(null);
  useEffect(() => {
    if (parentId || !userId || accountDraftRestoredForRef.current === userId) return;
    // 同時マウント同期で他インスタンスの入力を引き継いだ場合は、
    // サーバー下書きの復元で上書きしない (未保存の編集分が正)。
    if (
      syncSeqRef.current > 0 &&
      latestComposerSync &&
      latestComposerSync.sourceId !== instanceId &&
      latestComposerSync.userId === userId
    ) {
      accountDraftRestoredForRef.current = userId;
      return;
    }
    accountDraftRestoredForRef.current = userId;
    loadDraft(userId)
      .then(async (draft) => {
        // 本文が空でも画像・投票・追加分・引用・再試行先がある入力へは
        // 復元しない (作りかけへ別下書きの本文と設定が混ざるため)。
        const composerIsEmpty = () =>
          contentRef.current.trim() === "" &&
          imagesRef.current.length === 0 && !pollRef.current && !quoteIdRef.current &&
          !resumeThreadIdRef.current &&
          !extrasRef.current.some((ex) => ex.content.trim() || ex.images.length > 0);
        if (!draft || !composerIsEmpty()) return;
        // 自動下書き行に画像・投票・追加分・引用がある場合は丸ごと復元する。
        // 本文だけ復元すると、編集を始めた時点の自動保存で添付等が
        // 自動下書き行から消えてしまうため。本文がアカウント下書きと
        // 食い違う場合 (未送信の新しい本文がある等) は本文を優先し、
        // リッチ復元はしない。
        try {
          const res = await fetch("/api/drafts");
          const rows = await res.json().catch(() => null);
          const auto = Array.isArray(rows) ? rows.find((d: any) => d?.isAuto) : null;
          const autoIsRich = !!auto && (
            (auto.images?.length ?? 0) > 0 || !!auto.pollDraft || !!auto.quotePostId ||
            (Array.isArray(auto.extrasDraft) && auto.extrasDraft.length > 0)
          );
          if (autoIsRich && (auto.content || "") === (draft.content || "") && composerIsEmpty() && !settingsTouchedRef.current) {
            await restoreDraft(auto as DraftRecord);
            return;
          }
        } catch { /* リッチ復元に失敗したら本文のみ復元へ落とす */ }
        if (!draft.content || !composerIsEmpty()) return;
        const restoredVisibility =
          !settingsTouchedRef.current && draft.visibility && VISIBILITY_ORDER.includes(draft.visibility as Visibility)
            ? (draft.visibility as Visibility)
            : visibilityRef.current;
        const restoredReplyPolicy =
          !settingsTouchedRef.current && draft.replyPolicy && ["everyone", "following", "mentioned"].includes(draft.replyPolicy)
            ? (draft.replyPolicy as ReplyPolicy)
            : replyPolicyRef.current;
        const restoredIsSensitive =
          !settingsTouchedRef.current && typeof draft.isSensitive === "boolean"
            ? draft.isSensitive
            : isSensitiveRef.current;
        // 復元直後の状態をベースラインにし、編集されるまで自動保存しない
        // (本文のみの復元保存が自動下書き行の添付等を消さないため)。
        draftBaselineRef.current = {
          snapshot: buildDraftSnapshot({
            content: draft.content,
            images: [],
            visibility: clampVisibility(restoredVisibility, maxVisibility),
            poll: null,
            quoteMode: quoteModeRef.current,
            quoteId: null,
            attachmentMeta: [],
            altByUrl: {},
            replyPolicy: restoredReplyPolicy,
            isSensitive: restoredIsSensitive,
            extras: [],
            resumeThreadId: null,
          }),
          content: draft.content,
          visibility: clampVisibility(restoredVisibility, maxVisibility),
          replyPolicy: restoredReplyPolicy,
          isSensitive: restoredIsSensitive,
        };
        setContent(draft.content);
        if (!settingsTouchedRef.current) {
          setVisibility(restoredVisibility);
          setReplyPolicy(restoredReplyPolicy);
          setIsSensitive(restoredIsSensitive);
        }
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  // 2026-11-26 アカウント同期 Team C: 入力時にアカウント下書きへデバウンス保存
  // (saveDraft 内で1秒デバウンス + キャッシュ即時更新。返信モードは対象外)。
  // 投稿成功で content が空になれば saveDraft("") がサーバー下書きも消す。
  // 2026-12-13 連続スイープ 0341 #2: アカウント下書きは本文のみで、PUT は
  // 行全体を本文のみの下書きに置き換える (account/draft route 参照)。
  // そのため (a) マウント直後の空文字では送らない (ホームとモーダルが
  // 同時マウントすると、空のモーダル側が既存下書きを消していた。
  // 一度でも本文が入った後の空文字=削除・投稿完了は従来通り送る)、
  // (b) 画像・投票・引用・スレッド追加分がある間は送らない (その間は
  // リッチ自動保存が正で、本文のみ PUT が添付等を消してしまうため。
  // 引用の復元取得中も同様)。
  // 2026-12-13 連続スイープ 1941 #1: PUT には公開範囲・返信制限・
  // センシティブも含める (従来は本文のみで、サーバー側で行全体が
  // public/everyone/false に戻っていた)。設定だけの変更でも送る。
  const accountDraftHadContentRef = useRef(false);
  useEffect(() => {
    if (parentId || !userId) return;
    if (content) accountDraftHadContentRef.current = true;
    if (content === "" && !accountDraftHadContentRef.current) return;
    if (
      quoteRestoring ||
      images.length > 0 ||
      poll ||
      activeQuote?.id ||
      extras.some((ex) => ex.content.trim() || ex.images.length > 0)
    ) {
      // 添付等が付く前にデバウンス中の本文のみ PUT が残っていると、
      // 後から届いてリッチ自動下書き (画像・投票・追加分) を消すため止める。
      cancelPendingDraftSave(userId);
      return;
    }
    // 復元直後 (ベースラインと同一) は保存しない。本文のみ PUT が
    // 自動下書き行の添付等を消すため。編集されれば通常どおり保存する。
    const baseline = draftBaselineRef.current;
    if (
      baseline &&
      content === baseline.content &&
      effectiveVisibility === baseline.visibility &&
      replyPolicy === baseline.replyPolicy &&
      isSensitive === baseline.isSensitive
    ) {
      return;
    }
    // 同時マウント中の非操作インスタンスは保存しない (古い入力で
    // 操作中インスタンスの下書きを上書きしないため)。
    if (!isActiveComposer()) return;
    saveDraft(userId, {
      content,
      visibility: effectiveVisibility,
      replyPolicy,
      isSensitive,
    });
  }, [content, quoteRestoring, images.length, poll, activeQuote?.id, extras, userId, effectiveVisibility, replyPolicy, isSensitive]);

  // 2026-11-23 日次 #11: 引用を付けるとセンシティブ切替は隠れるが設定値が
  // 残ったまま送られていたため、引用が付いた時点で false にリセットする。
  useEffect(() => {
    if (activeQuote) setIsSensitive(false);
  }, [activeQuote?.id]);

  const quotedImages = useMemo(() => {
    if (!activeQuote) return [] as string[];
    return activeQuote.images?.length ? activeQuote.images : (activeQuote.imageUrl ? [activeQuote.imageUrl] : []);
  }, [activeQuote]);

  // 2026-11-20 11:41 連続スイープ #21: 送信可否・文字数表示は展開後の文字数で判定する。
  // /tableflip 等のマクロ展開で 500 字を超えることがあるため、展開前の content.length
  // だけでは足りない。ランダム系コマンド (/roll 等) は呼び出しごとに結果が変わるため
  // useMemo で内容ごとに固定し、送信時にも改めて確認する (submit 参照)。
  const expandedContent = useMemo(() => runChatCommand(content) ?? content, [content]);

  // 2026-12-07 日次 #1: スレッド追加分も展開後の文字数で判定する。
  // 従来はメイン本文の展開後長さしか見ず、追加分の展開後 500 字超は
  // メイン POST 成功後のループ内でしか検出されなかったため、メインだけ
  // 投稿されてスレッドが切れていた。ランダム系コマンドは呼び出しごとに
  // 結果が変わるため、メインと同じく useMemo で内容ごとに固定し、送信時
  // にも改めて確認する (submit 参照)。
  const expandedExtras = useMemo(
    () => extras.map((ex) => runChatCommand(ex.content) ?? ex.content),
    [extras]
  );
  // 展開後 500 字超の追加分の index。無ければ -1。
  const extrasExpandedTooLongIndex = expandedExtras.findIndex((ex) => ex.trim().length > 500);

  // 2026-11-23 日次 #10: 投票の有効な選択肢が 2 つ未満のときは投稿ボタンを
  // 無効にする (従来は有効で、押して初めて alert だった)。
  // 2026-11-23 19:41 #17: 重複した選択肢は 1 つと数える (従来は重複でも
  // 通り、サーバー 400 のアラートになっていた)。
  // 2026-12-07 日次 #6: サーバー (src/app/api/posts/route.ts:1762) は
  // 小文字化して重複判定するため、クライアントも小文字化して数える
  // (従来は「Yes」「yes」が 2 選択肢として通り、サーバー 400 になっていた)。
  const pollValidOptions = poll
    ? new Set(poll.options.map((o) => o.trim().toLowerCase()).filter(Boolean)).size
    : 0;
  const pollValid = !poll || pollValidOptions >= 2;

  // 2026-11-29 連続スイープ 1941 #2: 制御文字の検査。サーバーと同じ
  // forbiddenControlChars (アンカー付き `^[^...]*$`) を1文字ずつ当て、
  // 弾かれる文字を特定する (正規表現をコピーせず、import したものをそのまま使う)。
  // 対象は本文 (展開後)・投票の質問と選択肢・スレッド追加分・altテキスト。
  const CONTROL_CHAR_LABELS: Record<number, string> = {
    0x202a: "左から右への埋め込み",
    0x202b: "右から左への埋め込み",
    0x202c: "方向制御の終了",
    0x202d: "左から右への上書き",
    0x202e: "右から左への上書き",
    0x2066: "左から右への分離",
    0x2067: "右から左への分離",
    0x2068: "最初の強い文字による分離",
    0x2069: "分離の終了",
  };
  const describeControlChar = (ch: string): string => {
    const cp = ch.codePointAt(0) ?? 0;
    const hex = `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;
    const label = CONTROL_CHAR_LABELS[cp];
    return label ? `${hex}（${label}）` : `${hex}の制御文字`;
  };
  const findControlChar = (s: string): string | null => {
    for (const ch of s) {
      if (!forbiddenControlChars.test(ch)) return ch;
    }
    return null;
  };
  // 最初に見つかった制御文字の問題を具体的なメッセージで返す (無ければ null)。
  // 方式: 除去ではなく具体的なエラーを出す (見えない文字を黙って消すと、
  // 投稿内容が変わったことに気づけないため)。
  const findControlCharProblem = (): string | null => {
    const check = (label: string, value: string): string | null => {
      const ch = findControlChar(value);
      return ch
        ? `${label}に${describeControlChar(ch)}が含まれています。見えない文字を削除してから投稿してください。`
        : null;
    };
    let problem = check("本文", expandedContent);
    if (problem) return problem;
    if (poll) {
      problem = check("投票の質問", poll.question);
      if (problem) return problem;
      for (let i = 0; i < poll.options.length; i++) {
        problem = check(`投票の選択肢${i + 1}`, poll.options[i]);
        if (problem) return problem;
      }
    }
    for (let i = 0; i < extras.length; i++) {
      problem = check(`スレッドの${i + 2}件目`, extras[i].content);
      if (problem) return problem;
    }
    for (const [url, alt] of Object.entries(altByUrl)) {
      if (!images.includes(url)) continue;
      problem = check("altテキスト", alt);
      if (problem) return problem;
    }
    for (let i = 0; i < extras.length; i++) {
      for (const [url, alt] of Object.entries(extras[i].altByUrl || {})) {
        if (!extras[i].images.includes(url)) continue;
        problem = check(`スレッドの${i + 2}件目のaltテキスト`, alt);
        if (problem) return problem;
      }
    }
    return null;
  };
  const controlCharError = findControlCharProblem();
  // 1件目の投稿として送れる内容があるか (本文・画像・投票のいずれか)。
  // 2026-12-10 連続スイープ 1141 #7: 引用だけはサーバーが 400 にするため
  // 内容扱いしない (引用プレビュー表示自体は残す。下の activeQuote 描画は変更なし)。
  const hasMainContent = content.trim().length > 0 || images.length > 0 || !!poll;
  // 2026-11-29 連続スイープ 1941 #11: 本文が空のまま追加分だけ作った状態では
  // 投稿ボタンが理由無しに無効になるため、理由を投稿ボタン横に出す
  // (+ ボタン自体も本文が空のとき無効化する。下のツールバー参照)。
  const submitBlockReason =
    controlCharError ??
    // 2026-12-12 連続スイープ 1941 #5: アップロード中は投稿ボタンを無効に
    // する理由を出す (完了前に投稿すると添付が次の入力欄に残っていた)。
    (uploadingCount > 0 ? "画像をアップロード中です。完了後に投稿できます" : null) ??
    // 2026-12-13 連続スイープ 0341 #12: 引用の復元取得中は理由を出して無効化。
    (quoteRestoring ? "引用元の投稿を読み込んでいます。完了後に投稿できます" : null) ??
    // 2026-12-09 連続スイープ 1941 #11: 投票の選択肢が 2 つ未満でも
    // pollValid でボタンが無効になるのに理由が出なかった (重複警告は
    // PollComposer 側にあるが、未入力の選択肢には何も出ない)。
    // 投稿ボタン横に表示される (下のツールバー参照)。
    (poll && pollValidOptions < 2
      ? "投票には選択肢が 2 つ以上必要です"
      : null) ??
    // 2026-12-07 日次 #1: 追加分の展開後 500 字超もボタンを無効にする
    // (有効に見えて押すと中止、にならないよう canSubmit と同じ判定)。
    (extrasExpandedTooLongIndex >= 0
      ? `スレッドの${extrasExpandedTooLongIndex + 2}件目の展開後の文字数が500字を超えています。`
      : null) ??
    // 2026-12-10 連続スイープ 1141 #7: 引用だけはサーバーが 400
    // (「引用にはコメントまたは画像が必要です」) のため、理由を出して無効化する。
    (!!activeQuote && !content.trim() && images.length === 0 && !poll
      ? "引用にはコメントまたは画像が必要です"
      : null) ??
    (!hasMainContent && extras.length > 0 && !resumeThreadId
      ? "1件目の本文が空のため投稿できません。本文を入力してください。"
      : null);
  const canSubmit =
    !loading &&
    // 2026-12-12 連続スイープ 1941 #5: アップロード進行中は投稿できない。
    uploadingCount === 0 &&
    // 2026-12-13 連続スイープ 0341 #12: 引用の復元取得が終わるまでは
    // 投稿できない (完了前に投稿すると引用なしで投稿されていた)。
    !quoteRestoring &&
    // 2026-11-29 連続スイープ 1941 #7: 文字数はトリム後の長さで判定する
    // (サーバーは z.string().trim().max(500))。末尾の空白・改行が多い本文
    // (495字＋改行10個) はサーバーでは有効なため、クライアントでも通す。
    expandedContent.trim().length <= 500 &&
    // 2026-12-07 日次 #1: 追加分の展開後長さも見る (メインだけでは
    // スレッドが途中で切れるため)。
    extrasExpandedTooLongIndex === -1 &&
    pollValid &&
    !controlCharError &&
    (content.trim().length > 0 || images.length > 0 || !!poll ||
      // 2026-11-23 日次 #9: スレッド追加の再試行 (本文なし・追加分のみ) も送れるようにする。
      (extras.some((ex) => ex.content.trim() || ex.images.length > 0) && !!resumeThreadId));

  // 2026-12-15 連続スイープ 0341 #17: 返信制限「メンションされた
  // アカウント」なのに本文にメンションが無いと、サーバーは
  // PostMention 行のある人だけ返信可のため誰も返信できない。
  // @everyone/@here は PostMention にならないので除外して数える。
  const mentionedReplyNoMention =
    replyPolicy === "mentioned" &&
    extractMentions(expandedContent, { specialMentionsEnabled: true }).length === 0;

  // 2026-12-15 連続スイープ 0341 #19: 投票削除は入力がある場合だけ
  // 確認する (誤タップ1回で質問・選択肢が消え、自動下書きにも
  // 上書き保存されて復旧できなかった。空の投票はそのまま消す)。
  const pollHasInput =
    !!poll &&
    (poll.question.trim().length > 0 ||
      poll.options.some((o) => o.trim().length > 0) ||
      poll.options.length > DEFAULT_POLL.options.length ||
      poll.durationHours !== DEFAULT_POLL.durationHours ||
      poll.multiSelect !== DEFAULT_POLL.multiSelect);
  const removePollWithConfirm = () => {
    // 2026-12-15 0341 #14: 送信中は投票削除も止める (削除しても
    // スナップショットの投票が投稿されるため)。
    if (loading) return;
    if (pollHasInput && !window.confirm("投票を削除しますか？入力した質問・選択肢は消えます。")) return;
    setPoll(null);
  };

  // GIF ピッカーで選んだ GIF を画像添付として追加する（最大4件）。
  // 2026-12-08 1141 #10: target.index 付きならスレッド追加分へ付ける。
  const addGif = (gif: { url: string; title: string }, target?: { index: number }) => {
    // 2026-12-15 連続スイープ 0341 #14: 送信中は添付開始を断る
    // (完了が typedDuringSend 判定の後だとモーダルが閉じて添付が消える)。
    if (sendLockRef.current) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "送信中です。完了後に再度お試しください", kind: "discord" } }));
      setShowGif(false);
      setExtraGifIndex(null);
      return;
    }
    // 2026-12-12 連続スイープ 1941 #10: アップロード中は GIF 追加を断る
    // (先に枠を埋めるとアップロード完了分が切り捨てられるため。ボタン側の
    // 完了時残り枠チェックと二重に守る)。
    if (uploadingCountRef.current > 0) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "画像をアップロード中です。完了後に再度お試しください", kind: "discord" } }));
      setShowGif(false);
      setExtraGifIndex(null);
      return;
    }
    // 日次 11-16 #4: 投票と画像は同時に付けられない。
    // 2026-11-24 1941 #12: 投票がある状態で GIF を選んでも投票を無言で
    // 消さない (トーストで断る)。
    // 2026-12-09 連続スイープ 1941 #13: 投票ガードはメインへの添付だけに限定する。
    // 追加分は投票のない別投稿として送られるため、ペースト経路 (handlePastedFiles
    // の `if (poll && !target)`) と同型にする。target なし (メイン) は従来通り断る。
    if (poll && !target) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "投票付きの投稿にGIFは付けられません", kind: "discord" } }));
      setShowGif(false);
      setExtraGifIndex(null);
      return;
    }
    // 2026-11-23 1141 #11: 同じ GIF を 2 回選んでも重複して添付しない。
    // 2026-11-23 0341 #19: 4 件の状態で選んでも無言で消えないよう知らせる。
    const targetImages = target ? extras[target.index]?.images ?? [] : images;
    if (targetImages.includes(gif.url)) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "このGIFは既に追加されています", kind: "discord" } }));
      setShowGif(false);
      setExtraGifIndex(null);
      return;
    }
    if (targetImages.length >= 4) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "画像は4枚までです", kind: "discord" } }));
      setShowGif(false);
      setExtraGifIndex(null);
      return;
    }
    if (target) {
      setExtras((prev) =>
        prev.map((ex, j) => {
          if (j !== target.index) return ex;
          if (ex.images.includes(gif.url) || ex.images.length >= 4) return ex;
          return { ...ex, images: [...ex.images, gif.url] };
        })
      );
      setExtraGifIndex(null);
      return;
    }
    setImages((prev) => (prev.length >= 4 ? prev : [...prev, gif.url]));
    setShowGif(false);
  };

  // 2026-11-23 日次 #8: 画像ペースト／ドラッグ＆ドロップで添付する
  // (MentionInput の onFiles から呼ばれる。ImageUploadButton と同じ経路)。
  const handlePastedFiles = async (files: File[], target?: { index: number } | null) => {
    // 2026-12-15 連続スイープ 0341 #14: 送信中のペースト／ドロップも
    // 断る (アップロード完了が送信完了判定の後だと添付が消えるため)。
    if (sendLockRef.current) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "送信中です。完了後に再度お試しください", kind: "discord" } }));
      return;
    }
    // 2026-12-12 連続スイープ 0341 #4: アップロード中のペースト／ドロップは
    // 断る (ImageUploadButton の uploadingRef／loading disabled と同型)。
    // 2回目が1回目と同じ古い images を見て各4枚まで上げ、完了時の
    // slice(0, 4) で無言で捨てられるのを防ぐ。
    // 2026-12-12 連続スイープ 1941 #10: ボタン経路のアップロード中も断る
    // (共有カウンタで経路間競合を防ぐ)。
    if (uploadingCountRef.current > 0) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "画像をアップロード中です。完了後に再度お試しください", kind: "discord" } }));
      return;
    }
    // 2026-11-23 19:41 #14: 投票チェックはメインへの添付だけに限定する。
    // 追加分は投票のない別投稿 (返信) として送られるため、ボタン経由では
    // 添付できていたのにペーストだけ弾かれていた。
    if (poll && !target) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "投票付きの投稿に画像は付けられません", kind: "discord" } }));
      return;
    }
    const currentImages = target ? extras[target.index]?.images ?? [] : images;
    const slots = Math.max(0, 4 - currentImages.length);
    // 2026-11-23 19:41 #13: 追加枠が 0 のときは無言で終わらず知らせる
    // (GIF 経路・画像ボタンは 4 枚時にトースト／disabled があるのに、
    // ペースト／ドロップだけ無言だった)。
    if (slots === 0) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "画像は4枚までです", kind: "discord" } }));
      return;
    }
    // 2026-11-24 1941 #14: 同じファイルを2回貼る／選ぶ重複を弾く。署名は
    // name+size+lastModified (URL は毎回変わるため比較に使えない)。
    // ボタン経路と署名表を共有するため、ボタンで付けたファイルもここで弾ける。
    const targetExtraId = target ? extras[target.index]?.id : undefined;
    const sigMap = target ? getExtraSignatureMap(targetExtraId ?? "") : mainSignatureMapRef.current;
    const newFiles: File[] = [];
    const seenInBatch = new Set<string>();
    let dupCount = 0;
    for (const f of files) {
      const sig = fileSignature(f);
      if (sigMap.has(sig) || seenInBatch.has(sig)) { dupCount++; continue; }
      seenInBatch.add(sig);
      newFiles.push(f);
    }
    if (newFiles.length === 0) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "このファイルは既に追加されています", kind: "discord" } }));
      return;
    }
    if (dupCount > 0) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "重複するファイルは追加しませんでした", kind: "discord" } }));
    }
    // 2026-12-12 連続スイープ 0341 #4: 完了マージまでロックを保持する。
    // uploadAttachments の throw・途中 return でも finally で解除する。
    changeUploading(!target, 1);
    try {
      const { urls, errors, meta, warnings, succeededFiles, dropped } = await uploadAttachments(newFiles, "posts", slots);
      if (warnings.length > 0) setVideoWarning(warnings[0]);
      // 2026-11-29 連続スイープ 1941 #10: 上限で切り捨てた分をトーストで知らせる。
      if (dropped > 0) {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: `画像は4枚までです。${dropped}件は追加しませんでした`, kind: "discord" } }));
      }
      if (errors.length > 0) {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: errors[0], kind: "discord" } }));
      }
      if (urls.length > 0) {
        // 2026-11-28 0341 #8: アップロード中に対象の追加分が削除されていたら、
        // 画像を無言で捨てずに知らせる (updateExtraWith は存在しない追加分に
        // 対して何もしないため、従来はアップロード済みの画像が消えていた)。
        // 追加分の削除時は署名表も一緒に消える (forgetExtraSignatureMap)
        // ため、署名表の有無で対象の追加分の存否が分かる。手前の追加分が
        // 削除されて index がずれていても、ID で引くため正しい追加分に
        // 付く。extrasRef でも存在を二重確認する (送信済みで追加分が
        // 空になった場合など、署名表だけでは分からないため)。
        let targetIndex = target ? target.index : -1;
        if (target) {
          const found = Array.from(extraSignatureMapsRef.current.entries()).find(([, m]) => m === sigMap);
          const idx = found ? extrasRef.current.findIndex((ex) => ex.id === found[0]) : -1;
          if (!found || idx < 0) {
            window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "追加分が削除されたため画像を添付できませんでした", kind: "discord" } }));
            return;
          }
          targetIndex = idx;
        }
        // 2026-12-12 連続スイープ 0341 #4: 完了時の残り枠は ref の最新状態から
        // 計算する (開始時の slots は古いクロージャのため、GIF・ボタン経路で
        // 増えた分を考慮できない)。実際に残る URL だけを付け、署名登録も
        // 残った分だけにする。切り捨てられた URL の署名を登録しないため、
        // 同じファイルを選び直しても「既に追加されています」と誤って弾かれない。
        const currentCount = target
          ? (extrasRef.current[targetIndex]?.images.length ?? 0)
          : imagesRef.current.length;
        const room = Math.max(0, 4 - currentCount);
        const keptUrls = urls.slice(0, room);
        const keptMeta = meta.slice(0, room);
        if (keptUrls.length < urls.length) {
          window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: `画像は4枚までです。${urls.length - keptUrls.length}件は追加しませんでした`, kind: "discord" } }));
        }
        // 2026-11-24 1941 #14: 成功したファイルだけ署名を登録する
        // (失敗したものは選び直せる)。urls と succeededFiles は同順。
        // 2026-12-12 0341 #4: 残った URL に対応する分だけ登録する。
        succeededFiles.slice(0, keptUrls.length).forEach((f, i) => {
          const url = keptUrls[i];
          if (url) sigMap.set(fileSignature(f), url);
        });
        if (target) {
          const i = targetIndex;
          // 2026-11-26 1141 #3: 呼び出し時のクロージャの extras[i] から
          // パッチを作ると、アップロード中に2回ペーストしたときに後勝ちで
          // 先の画像・メタが消える。最新の prev から合成する。
          updateExtraWith(i, (ex) => ({
            ...ex,
            images: [...ex.images, ...keptUrls].slice(0, 4),
            attachmentMeta: [...(ex.attachmentMeta ?? []), ...keptMeta],
          }));
        } else {
          setImages((prev) => [...prev, ...keptUrls].slice(0, 4));
          setAttachmentMeta((prev) => [...prev, ...keptMeta]);
        }
      }
    } finally {
      changeUploading(!target, -1);
    }
  };

  // 2026-12-13 連続スイープ 1941 #16: スレッド部分失敗の再試行先
  // (resumeThreadId) を追加分の先頭要素に載せて下書きへ保存する
  // (サーバー側 sanitizeExtrasDraft が付け直して保持する)。リロード後に
  // 下書き復元しても残り追加分をそのまま送信できるようにするため。
  const buildExtrasDraftPayload = (exs: ExtraPost[], resume: string | null) =>
    exs.map((ex, i) => (resume && i === 0 ? { ...ex, resumeThreadId: resume } : ex));

  // --------- 自動下書き ---------
  useEffect(() => {
    // 返信モードでは下書きを作らない。復元時に返信先 (parentId) が戻らず
    // トップレベルの投稿になってしまうため (restoreDraft は replyToId を戻さない)。
    if (parentId) return;
    // 2026-12-13 連続スイープ 0341 #12: 引用の復元取得中は自動保存しない
    // (引用なしの状態で保存され、復元元の自動下書きから引用が消えるため。
    // 取得完了後に quote が入って effect が再実行され保存される)。
    if (quoteRestoring) return;
    // 日次 11-16 #1: 自動下書きにも動画メタ・alt を含める (復元時に失われないように)。
    // 19:41 #4: 返信ポリシー・センシティブも含める (変更だけでも再保存されるように)。
    // 2026-11-19 03:41 連続スイープ D4: スレッド追加分 (extras) も含める。
    const hasExtras = extras.some((ex) => ex.content.trim() || ex.images.length > 0);
    const snapshot = buildDraftSnapshot({ content, images, visibility: effectiveVisibility, poll, quoteMode, quoteId: activeQuote?.id ?? null, attachmentMeta, altByUrl, replyPolicy, isSensitive, extras, resumeThreadId });
    // 2026-12-13 日次 #23: 引用を外した直後の1回だけ即時保存する。
    // 入力が引用だけだった場合は自動下書き行自体を消す (残すと復元時に
    // 外したはずの引用が戻る)。
    const quoteJustRemoved = quoteRemovedRef.current;
    quoteRemovedRef.current = false;
    if (!content.trim() && images.length === 0 && !poll && !activeQuote && !hasExtras) {
      firstUnsavedAtRef.current = null;
      // 空になったらベースラインも捨てる (同じ文を打ち直したときに
      // 保存が止まったままにならないため)。
      draftBaselineRef.current = null;
      if (quoteJustRemoved && autoDraftIdRef.current) {
        fetch(`/api/drafts/${autoDraftIdRef.current}`, { method: "DELETE" }).catch(() => {});
        autoDraftIdRef.current = null;
        lastSavedRef.current = "";
      }
      return;
    }
    if (snapshot === lastSavedRef.current) {
      firstUnsavedAtRef.current = null;
      return;
    }
    // 復元直後 (ベースラインと同一) は保存しない。本文だけ復元した
    // 状態で保存すると自動下書き行の画像・投票・追加分・引用が消える。
    if (snapshot === draftBaselineRef.current?.snapshot) {
      firstUnsavedAtRef.current = null;
      return;
    }
    if (firstUnsavedAtRef.current === null) firstUnsavedAtRef.current = Date.now();
    const autosaveDelay = quoteJustRemoved
      ? 0
      : Math.max(0, Math.min(8000, 8000 - (Date.now() - firstUnsavedAtRef.current)));
    // 2026-11-23 1141 #7: 投稿直後に自動下書きの送信が走ると、投稿済みの
    // 内容が下書きとして復活していた。タイマー ID と世代を記録し、投稿成功時
    // (世代が進んだとき) は応答を破棄し、作られた下書き行があれば削除する。
    const genAtSchedule = draftGenRef.current;
    const t = window.setTimeout(async () => {
      // 同時マウント中の非操作インスタンスのタイマーは発火させない
      // (モーダルで編集した下書きをホーム側の古い入力が上書きしないため)。
      if (!isActiveComposer()) return;
      // 保存試行の開始で未保存起点をリセットする (送信中の追記は
      // 次の8秒窓で保存され、キー入力ごとの連打にならない)。
      firstUnsavedAtRef.current = null;
      try {
        const res = await fetch("/api/drafts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content, images, visibility: effectiveVisibility, quotePostId: activeQuote?.id || null, quoteMode: activeQuote ? quoteMode : "none", replyToId: parentId || null, pollDraft: poll, isAuto: true, attachmentMeta: attachmentMeta.filter((m) => images.includes(m.url)), altByUrl: Object.fromEntries(Object.entries(altByUrl).filter(([url]) => images.includes(url))), replyPolicy, isSensitive, extrasDraft: buildExtrasDraftPayload(extras, resumeThreadId) }),
        });
        if (res.ok) {
          const data = await res.json();
          if (genAtSchedule !== draftGenRef.current) {
            // 送信が走っている間に投稿が成功していた。
            // 2026-12-13 連続スイープ 1941 #4: 投稿済み内容そのものの
            // 下書きなら消すが、送信中に打った追記分を含むなら行を残して
            // 追記分を失わない (次の自動保存で残り分だけに上書きされる)。
            if (snapshot !== submittedDraftSnapshotRef.current && data?.id) {
              autoDraftIdRef.current = data.id;
              lastSavedRef.current = snapshot;
            } else if (data?.id) {
              fetch(`/api/drafts/${data.id}`, { method: "DELETE" }).catch(() => {});
            }
            return;
          }
          autoDraftIdRef.current = data?.id ?? autoDraftIdRef.current;
          lastSavedRef.current = snapshot;
        }
      } catch { /* 無視 */ }
    }, autosaveDelay);
    autoDraftTimerRef.current = t;
    return () => {
      window.clearTimeout(t);
      if (autoDraftTimerRef.current === t) autoDraftTimerRef.current = null;
    };
  }, [content, images, effectiveVisibility, poll, quoteMode, activeQuote?.id, parentId, attachmentMeta, altByUrl, replyPolicy, isSensitive, extras, quoteRestoring, resumeThreadId]);

  // 2026-12-13 日次 #11: 自動下書きの即時保存。モーダルを閉じる直前に
  // 親 (ComposePostModal) から呼ばれる。従来は8秒タイマーだけだったため、
  // 8秒未満の書きかけ (画像・投票・スレッド追加分) が閉じると消えていた。
  // 保存できない場合 (アップロード中・引用復元中・通信失敗) は false を
  // 返し、親が確認ダイアログを出す。
  const flushAutoDraftNow = async (opts?: { keepalive?: boolean }): Promise<boolean> => {
    if (parentId) return true;
    // 2026-12-16 連続スイープ 0341 #9: 送信中にモーダルを閉じると、
    // 投稿済み内容が自動下書きとして復活していた (flush が sendLock を
    // 見ずに新規下書き行を作り、投稿POSTの consumeDraftId が null の
    // ため消えなかった)。送信完了まで待ってから最新stateで判定し直す
    // (成功時は入力が消えているので保存せず、失敗時は下書き保存して
    // 閉じられる)。最大30秒で打ち切り、false で親の確認に委ねる。
    // pagehide (keepalive) は待てないため従来どおり即時保存する。
    if (sendLockRef.current && !opts?.keepalive) {
      const deadline = Date.now() + 30_000;
      while (sendLockRef.current && Date.now() < deadline) {
        await new Promise((r) => window.setTimeout(r, 100));
      }
      if (sendLockRef.current) return false;
      return flushAutoDraftRef.current(opts);
    }
    const hasExtras = extras.some((ex) => ex.content.trim() || ex.images.length > 0);
    if (!content.trim() && images.length === 0 && !poll && !activeQuote && !hasExtras) return true;
    // pagehide 時 (keepalive) はアップロード中でも既知の状態を保存する
    // (閉じれば進行中アップロードは失われるが、本文・投票等は残せる)。
    // 引用復元中は引用なしで上書きしてしまうため保存しない。
    if ((uploadingCount > 0 && !opts?.keepalive) || quoteRestoring) return false;
    const snapshot = buildDraftSnapshot({ content, images, visibility: effectiveVisibility, poll, quoteMode, quoteId: activeQuote?.id ?? null, attachmentMeta, altByUrl, replyPolicy, isSensitive, extras, resumeThreadId });
    if (snapshot === lastSavedRef.current) return true;
    // 復元直後で未編集なら、既存の自動下書き行がそのまま正なので保存しない
    // (開いてすぐ閉じただけで添付付き下書きが本文のみに潰れないため)。
    if (snapshot === draftBaselineRef.current?.snapshot) return true;
    const genAtFlush = draftGenRef.current;
    const flushBody = JSON.stringify({ content, images, visibility: effectiveVisibility, quotePostId: activeQuote?.id || null, quoteMode: activeQuote ? quoteMode : "none", replyToId: parentId || null, pollDraft: poll, isAuto: true, attachmentMeta: attachmentMeta.filter((m) => images.includes(m.url)), altByUrl: Object.fromEntries(Object.entries(altByUrl).filter(([url]) => images.includes(url))), replyPolicy, isSensitive, extrasDraft: buildExtrasDraftPayload(extras, resumeThreadId) });
    try {
      let res: Response;
      try {
        res = await fetch("/api/drafts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: flushBody,
          // 2026-12-14 連続スイープ 1941 #2: pagehide 中でも届くように。
          keepalive: opts?.keepalive === true,
        });
      } catch (e) {
        // keepalive は本文64KB上限で即時 throw することがある。
        // その場合は通常 fetch で一度だけ試す (自動下書きは upsert 相当
        // のため二重送信でも行は増えない)。
        if (!opts?.keepalive) throw e;
        res = await fetch("/api/drafts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: flushBody,
        });
      }
      if (!res.ok) return false;
      const data = await res.json().catch(() => ({}));
      if (genAtFlush !== draftGenRef.current) {
        // 2026-12-13 連続スイープ 1941 #4: 自動保存タイマー側と同じ判定。
        if (snapshot !== submittedDraftSnapshotRef.current && data?.id) {
          autoDraftIdRef.current = data.id;
          lastSavedRef.current = snapshot;
        } else if (data?.id) {
          fetch(`/api/drafts/${data.id}`, { method: "DELETE" }).catch(() => {});
        }
        return true;
      }
      autoDraftIdRef.current = data?.id ?? autoDraftIdRef.current;
      lastSavedRef.current = snapshot;
      firstUnsavedAtRef.current = null;
      return true;
    } catch {
      return false;
    }
  };
  const flushAutoDraftRef = useRef(flushAutoDraftNow);
  flushAutoDraftRef.current = flushAutoDraftNow;
  useEffect(() => {
    if (!registerFlushDraft) return;
    registerFlushDraft(() => flushAutoDraftRef.current());
    return () => registerFlushDraft(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 2026-12-14 連続スイープ 1941 #2: タブを閉じる・隠す直前にリッチ
  // 自動下書きを keepalive で即時保存する。従来は即時 flush がモーダル
  // 閉鎖時のみで、画像・投票・引用・スレッド付き下書きは書き続けて
  // 閉じると最大8秒分 (デバウンス張り直し次第ではそれ以上) 消えていた。
  // 操作中インスタンス、または同期済みで最新状態を持つインスタンスだけ
  // が送る (古い入力の同時マウント側が上書きしないため)。
  useEffect(() => {
    if (parentId) return;
    const flushOnHide = () => {
      const holdsLatest =
        latestComposerSync !== null &&
        syncSeqRef.current === latestComposerSync.seq &&
        latestComposerSync.userId === syncUserIdRef.current;
      if (!isActiveComposer() && !holdsLatest) return;
      void flushAutoDraftRef.current({ keepalive: true });
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flushOnHide();
    };
    window.addEventListener("pagehide", flushOnHide);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", flushOnHide);
      document.removeEventListener("visibilitychange", onVisibility);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 下書きメニューで自動/復元元下書きを削除されたら、保存済み扱いを解く。
  // そのままだと「保存済み」と誤認して閉じたときに書きかけが消えるため、
  // 次の自動保存・即時保存で作り直せるようにする。
  useEffect(() => {
    const onDraftDeleted = (e: Event) => {
      const id = (e as CustomEvent<{ id?: string }>).detail?.id;
      if (!id) return;
      if (id === autoDraftIdRef.current) {
        autoDraftIdRef.current = null;
        lastSavedRef.current = "";
        draftBaselineRef.current = null;
      }
      setConsumeDraftId((prev) => (prev === id ? null : prev));
    };
    window.addEventListener("app:draft-deleted", onDraftDeleted);
    return () => window.removeEventListener("app:draft-deleted", onDraftDeleted);
  }, []);

  const saveManualDraft = async () => {
    // 日次 11-16 #2: 連打で同じ下書きが重複しないよう、保存中は再入不可にする。
    if (savingDraftRef.current) return;
    // 2026-12-13 連続スイープ 1941 #13: アップロード中・送信中に手動保存
    // すると添付なしの下書きが無言で保存されるため、完了まで受け付けない。
    if (uploadingCountRef.current > 0 || sendLockRef.current) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "アップロード中・送信中は下書きを保存できません。完了後に保存してください", kind: "discord" } }));
      return;
    }
    // 2026-12-13 連続スイープ 0341 #12: 引用の復元取得中に手動保存すると
    // 引用なしで上書きされるため、完了まで受け付けない。
    if (quoteRestoring) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "引用元の投稿を読み込んでいます。完了後に保存してください", kind: "discord" } }));
      return;
    }
    // 2026-11-19 03:41 連続スイープ D4: 追加分だけ入っている場合も保存対象にする。
    const hasExtras = extras.some((ex) => ex.content.trim() || ex.images.length > 0);
    if (!content.trim() && images.length === 0 && !poll && !activeQuote && !hasExtras) return;
    savingDraftRef.current = true;
    setSavingManualDraft(true);
    try {
      // 2026-11-28 0341 #6: 下書きを復元して手動保存するときは、復元した
      // 行を PATCH で更新する (従来は常に POST で新規行を作り、復元元と
      // 重複していた)。復元元が既に消えていた場合 (404) は新規作成に落とす。
      // PATCH 成功後も consumeDraftId は残し、次回以降の保存も同じ行を更新する。
      const draftBody = { content, images, visibility: effectiveVisibility, quotePostId: activeQuote?.id || null, quoteMode: activeQuote ? quoteMode : "none", replyToId: parentId || null, pollDraft: poll, isAuto: false, attachmentMeta: attachmentMeta.filter((m) => images.includes(m.url)), altByUrl: Object.fromEntries(Object.entries(altByUrl).filter(([url]) => images.includes(url))), replyPolicy, isSensitive, extrasDraft: buildExtrasDraftPayload(extras, resumeThreadId) };
      let res = await fetch(consumeDraftId ? `/api/drafts/${consumeDraftId}` : "/api/drafts", {
        method: consumeDraftId ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draftBody),
      });
      if (!res.ok && consumeDraftId && res.status === 404) {
        res = await fetch("/api/drafts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(draftBody),
        });
      }
      // 2026-11-17 11:41 #4: 明示的に押した保存の失敗は無言にしない。
      // (自動下書きの無言 catch は設計通りだが、こちらはユーザー操作)。
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "下書きの保存に失敗しました", kind: "discord" } }));
      }
    } catch {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "下書きの保存に失敗しました", kind: "discord" } }));
    } finally {
      savingDraftRef.current = false;
      setSavingManualDraft(false);
    }
  };

  const restoreDraft = async (d: DraftRecord) => {
    // 2026-12-13 連続スイープ 1941 #13: アップロード中・送信中に復元
    // すると、完了した添付が復元した下書きへ混入したり、送信成功時の
    // クリアで復元内容が消えたりするため、完了まで受け付けない。
    if (uploadingCountRef.current > 0 || sendLockRef.current) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "アップロード中・送信中は下書きを復元できません。完了後に再度お試しください", kind: "discord" } }));
      return;
    }
    settingsTouchedRef.current = true;
    // 開いているポップオーバーは復元で対象が変わるため閉じる
    // (追加分 GIF は index 参照のため、復元後の別追加分に付いてしまう)。
    setShowGif(false);
    setExtraGifIndex(null);
    setShowSchedule(false);
    // 2026-11-20 11:41 連続スイープ #20: 入力中の内容がある状態で下書きを復元すると
    // 今の入力が無確認で上書きされるため、確認を挟む。入力が空の場合は確認なしで復元する。
    // DraftsMenu 側に確認はなく、ここに集約する (二重ダイアログなし)。
    const hasUnsavedInput =
      content.trim().length > 0 ||
      images.length > 0 ||
      !!poll ||
      !!activeQuote ||
      extras.some((ex) => ex.content.trim() || ex.images.length > 0);
    if (hasUnsavedInput && !window.confirm("入力中の内容があります。下書きを復元すると今の入力が上書きされます。復元しますか？")) {
      return;
    }
    // 2026-12-13 連続スイープ 0341 #12: 引用は取得完了を待たず即座に消し、
    // 取得中フラグを立てる (従来は取得完了まで前の引用が残り、完了前に
    // 投稿すると前の引用のまま／引用なしで投稿されていた)。
    const quoteGen = ++quoteRestoreGenRef.current;
    setQuoteDraft(null);
    setQuoteRestoring(!!d.quotePostId);
    setContent(d.content || "");
    setImages(d.images || []);
    // 2026-11-24 1941 #14: 復元した画像は URL のみで元ファイルの署名が分から
    // ないため署名表を空にする (復元画像と同一ファイルの再添付は検出できない
    // が、誤って弾くよりまし。復元後の新規添付同士の重複は引き続き防ぐ)。
    clearSignatureMaps();
    // 日次 11-16 #1: 動画メタデータと alt テキストも復元する。
    // DraftRecord の型にはまだ無いため any で読む。
    const draftMeta = (d as any).attachmentMeta;
    // 2026-11-26 1141 #8: 復元後の警告判定にも使うため、絞ったメタを変数に残す。
    const restoredMainMeta: AttachmentMeta[] = Array.isArray(draftMeta) ? draftMeta.filter((m: any) => m && typeof m.url === "string" && (d.images || []).includes(m.url)) : [];
    setAttachmentMeta(restoredMainMeta);
    const draftAlt = (d as any).altByUrl;
    setAltByUrl(draftAlt && typeof draftAlt === "object" ? draftAlt : {});
    // 19:41 #4: 返信ポリシーとセンシティブ設定も復元する。
    // DraftRecord の型にはまだ無いため any で読む。
    const draftReplyPolicy = (d as any).replyPolicy;
    if (["everyone", "following", "mentioned"].includes(draftReplyPolicy)) setReplyPolicy(draftReplyPolicy as ReplyPolicy);
    setIsSensitive(!!(d as any).isSensitive);
    // 2026-11-19 03:41 連続スイープ D4: スレッド追加分 (extras) も復元する。
    // extrasDraft は { content, images, attachmentMeta, altByUrl }[]。
    // 壊れた要素 (content・images の型が違うもの) は落とし、添付メタ・alt は
    // 対応する画像にだけ絞る (サーバー側 sanitizeExtrasDraft と同じ形)。
    const draftExtras = (d as any).extrasDraft;
    // 2026-12-13 連続スイープ 1941 #16: 下書きに保存された再試行先。
    const draftResumeThreadId: string | null = Array.isArray(draftExtras)
      ? (draftExtras.find((ex: any) => ex && typeof ex.resumeThreadId === "string" && ex.resumeThreadId)?.resumeThreadId ?? null)
      : null;
    // 2026-11-26 1141 #8: 復元後の警告判定にも使うため、絞った追加分を変数に残す。
    let restoredExtras: ExtraPost[] = [];
    if (Array.isArray(draftExtras)) {
      restoredExtras =
        draftExtras
          .slice(0, 5)
          .filter((ex: any) => ex && typeof ex === "object" && !Array.isArray(ex))
          .map((ex: any) => {
            const exImages: string[] = Array.isArray(ex.images) ? ex.images.filter((u: any) => typeof u === "string").slice(0, 4) : [];
            const exMeta = Array.isArray(ex.attachmentMeta) ? ex.attachmentMeta.filter((m: any) => m && typeof m.url === "string" && exImages.includes(m.url)) : [];
            const exAlt: Record<string, string> =
              ex.altByUrl && typeof ex.altByUrl === "object" && !Array.isArray(ex.altByUrl)
                ? (Object.fromEntries(Object.entries(ex.altByUrl).filter(([url, v]) => typeof url === "string" && typeof v === "string" && exImages.includes(url))) as Record<string, string>)
                : {};
            return { id: newExtraId(), content: typeof ex.content === "string" ? ex.content.slice(0, 500) : "", images: exImages, attachmentMeta: exMeta, altByUrl: exAlt };
          })
          .filter((ex: { content: string; images: string[] }) => ex.content.trim() || ex.images.length > 0);
    }
    setExtras(restoredExtras);
    // 2026-11-26 1141 #8: 復元した下書きに .mov 動画が無ければ古い警告を
    // 消し、あれば出し直す (復元前の警告が残る／消えるのを防ぐ)。
    // 動画があっても mp4 等なら警告は出さない (出す条件と整合させる)。
    setVideoWarning(hasMovVideo(d.images || [], restoredMainMeta, restoredExtras) ? MOV_WARNING_TEXT : null);
    // 不正な公開範囲が入っているとピッカー表示 (public) と送信値がずれるため検証する。
    const restoredVisibility: Visibility = VISIBILITY_ORDER.includes(d.visibility as Visibility)
      ? (d.visibility as Visibility)
      : "public";
    setVisibility(restoredVisibility);
    const restoredQuoteMode: "normal" | "image-only" = d.quoteMode === "image-only" ? "image-only" : "normal";
    setQuoteMode(restoredQuoteMode);
    const restoredPoll: PollComposerValue | null =
      d.pollDraft && Array.isArray(d.pollDraft.options) ? (d.pollDraft as PollComposerValue) : null;
    setPoll(restoredPoll);
    setConsumeDraftId(d.id);
    // 2026-12-09 連続スイープ 1941 #15: 復元した下書きと無関係なスレッド再試行 ID
    // (resumeThreadId) を残さない。復元は DraftsMenu からの明示操作のみで、
    // スレッド部分失敗の再試行フローからは呼ばれないため、本文ありの下書きを
    // 復元したら消してよい。ただし追加分だけの下書きは本文なしでは新規投稿に
    // ならず、再試行 ID が無いと送れないため残す (自動下書きが失敗直後の
    // 残り追加分を復元する経路を壊さないため)。
    const draftHasMainContent =
      (d.content || "").trim().length > 0 ||
      (d.images || []).length > 0 ||
      !!(d as any).quotePostId ||
      !!(d as any).pollDraft;
    // 2026-12-13 連続スイープ 1941 #16: 下書き側に再試行先があれば
    // それを復元する (リロード後でも残り追加分を送信できる)。
    if (draftResumeThreadId) setResumeThreadId(draftResumeThreadId);
    else if (draftHasMainContent) setResumeThreadId(null);
    // 復元直後の状態をベースラインにし、編集されるまで自動保存しない
    // (手動下書きを開いただけで自動下書き行がその内容に潰れないため)。
    draftBaselineRef.current = {
      snapshot: buildDraftSnapshot({
        content: d.content || "",
        images: d.images || [],
        visibility: clampVisibility(restoredVisibility, maxVisibility),
        poll: restoredPoll,
        quoteMode: restoredQuoteMode,
        quoteId: d.quotePostId || null,
        attachmentMeta: restoredMainMeta,
        altByUrl: draftAlt && typeof draftAlt === "object" ? draftAlt : {},
        replyPolicy: ["everyone", "following", "mentioned"].includes(draftReplyPolicy)
          ? (draftReplyPolicy as ReplyPolicy)
          : replyPolicyRef.current,
        isSensitive: !!(d as any).isSensitive,
        extras: restoredExtras,
        resumeThreadId: draftResumeThreadId || (draftHasMainContent ? null : resumeThreadIdRef.current),
      }),
      content: d.content || "",
      visibility: clampVisibility(restoredVisibility, maxVisibility),
      replyPolicy: ["everyone", "following", "mentioned"].includes(draftReplyPolicy)
        ? (draftReplyPolicy as ReplyPolicy)
        : replyPolicyRef.current,
      isSensitive: !!(d as any).isSensitive,
    };
    if (d.quotePostId) {
      try {
        const res = await fetch(`/api/posts?scope=ids&ids=${encodeURIComponent(d.quotePostId)}`);
        const rows = await res.json();
        // 取得中に別の復元が始まっていたら、この結果は捨てる。
        if (quoteGen !== quoteRestoreGenRef.current) return;
        const p = Array.isArray(rows) ? rows[0] : null;
        if (res.ok && p) {
          setQuoteDraft({
            id: p.id,
            content: p.content || "",
            images: p.images || (p.imageUrl ? [p.imageUrl] : []),
            imageUrl: p.imageUrl,
            author: {
              username: p.author?.username || "",
              displayName: p.author?.displayName || "ユーザー",
              avatarUrl: p.author?.avatarUrl || null,
            },
          });
          // 2026-11-28 0341 #3: 復元した引用に画像が無ければ image-only を
          // normal に戻す (上の effect は prop 経由の変更しか見ないためここで直す)。
          if (!(p.images?.length) && !p.imageUrl) setQuoteMode("normal");
        } else {
          setQuoteDraft(null);
          setQuoteMode("normal");
          alert("引用元の投稿を読み込めませんでした。公開範囲や削除状態を確認してください。");
        }
      } catch {
        if (quoteGen !== quoteRestoreGenRef.current) return;
        setQuoteDraft(null);
        setQuoteMode("normal");
        alert("引用元の投稿を読み込めませんでした。通信状態を確認してください。");
      } finally {
        if (quoteGen === quoteRestoreGenRef.current) setQuoteRestoring(false);
      }
    }
  };

  // 2026-12-13 連続スイープ 1941 #4: 送信開始時のスナップショット。
  // 成功時はスナップショットと一致する分だけクリアし、通信中に入力・
  // 添付・変更した分は残す (従来は無条件クリアで消えていた)。
  type SubmitSnapshot = {
    content: string;
    images: string[];
    attachmentMeta: AttachmentMeta[];
    altByUrl: Record<string, string>;
    poll: PollComposerValue | null;
    quoteId: string | null;
    quoteMode: "normal" | "image-only";
    visibility: Visibility;
    replyPolicy: ReplyPolicy;
    isSensitive: boolean;
    extras: ExtraPost[];
    consumeDraftId: string | null;
    autoDraftId: string | null;
    resumeThreadId: string | null;
    scheduleDate: string;
    scheduleTime: string;
    scheduledAt: string;
  };
  const captureSubmitSnapshot = (): SubmitSnapshot => ({
    content,
    images,
    attachmentMeta,
    altByUrl,
    poll,
    quoteId: activeQuote?.id ?? null,
    quoteMode,
    visibility,
    replyPolicy,
    isSensitive,
    extras,
    consumeDraftId,
    autoDraftId: autoDraftIdRef.current,
    resumeThreadId,
    scheduleDate,
    scheduleTime,
    scheduledAt,
  });
  // 自動下書きの snapshot と同じ形 (世代不一致時の判定用)。
  const draftSnapshotOf = (snap: SubmitSnapshot): string =>
    buildDraftSnapshot({
      content: snap.content,
      images: snap.images,
      visibility: clampVisibility(snap.visibility, maxVisibility),
      poll: snap.poll,
      quoteMode: snap.quoteMode,
      quoteId: snap.quoteId,
      attachmentMeta: snap.attachmentMeta,
      altByUrl: snap.altByUrl,
      replyPolicy: snap.replyPolicy,
      isSensitive: snap.isSensitive,
      extras: snap.extras,
      resumeThreadId: snap.resumeThreadId,
    });
  const resetSubmittedSettings = (snap: SubmitSnapshot) => {
    setVisibility((prev) => (prev === snap.visibility ? defaultVisibility : prev));
    setReplyPolicy((prev) => (prev === snap.replyPolicy ? "everyone" : prev));
    setIsSensitive((prev) => (prev === snap.isSensitive ? false : prev));
  };
  const clearSubmittedMain = (snap: SubmitSnapshot, resetSettings: boolean) => {
    // 投稿済み内容と同じ文を打ち直しても保存できるようベースラインを捨てる。
    draftBaselineRef.current = null;
    setContent((prev) => (prev === snap.content ? "" : prev));
    const snapImageCounts = new Map<string, number>();
    for (const url of snap.images) snapImageCounts.set(url, (snapImageCounts.get(url) ?? 0) + 1);
    setImages((prev) =>
      prev.filter((url) => {
        const n = snapImageCounts.get(url) ?? 0;
        if (n <= 0) return true;
        snapImageCounts.set(url, n - 1);
        return false;
      })
    );
    const snapMetaUrls = new Set(snap.attachmentMeta.map((m) => m.url));
    setAttachmentMeta((prev) => prev.filter((m) => !snapMetaUrls.has(m.url)));
    setAltByUrl((prev) => {
      const next = { ...prev };
      for (const [url, alt] of Object.entries(snap.altByUrl)) {
        if (next[url] === alt) delete next[url];
      }
      return next;
    });
    setPoll((prev) => (prev === snap.poll ? null : prev));
    // 2026-11-25 0341 #1: 引用も消す。無いと次投稿に同じ引用が黙って付く。
    setQuoteDraft((prev) => ((prev?.id ?? null) === snap.quoteId ? null : prev));
    setQuoteMode((prev) => (prev === snap.quoteMode ? "normal" : prev));
    setConsumeDraftId((prev) => (prev === snap.consumeDraftId ? null : prev));
    // 送信済みの添付の署名だけ消す (通信中に足した添付の署名は残す)。
    forgetUrlsFromMap(mainSignatureMapRef.current, snap.images);
    // .mov 警告は残っている添付から判定し直す。
    const remainingImages = imagesRef.current.filter((url) => !snap.images.includes(url));
    setVideoWarning(
      hasMovVideo(remainingImages, attachmentMetaRef.current, extrasRef.current)
        ? MOV_WARNING_TEXT
        : null
    );
    // 予約パネルは通信中に日時を変えていなければ閉じて消す。
    if (scheduleDateRef.current === snap.scheduleDate && scheduleTimeRef.current === snap.scheduleTime) {
      setShowSchedule(false);
      setScheduleDate("");
      setScheduleTime("");
    }
    if (resetSettings) resetSubmittedSettings(snap);
  };

  const submit = async () => {
    // React stateの反映前に連打されても二重投稿しないようrefでもロックする。
    // 2026-12-13 連続スイープ 1941 #33: 予約と共通のロックで相互排他する。
    if (!canSubmit || sendLockRef.current || uploadingCountRef.current > 0) return;
    sendLockRef.current = true;
    onBusyChange?.(true);
    setLoading(true);
    const snap = captureSubmitSnapshot();
    try {
      // 2026-11-29 連続スイープ 1941 #2: 送信前に制御文字を検査し、具体的な
      // エラーで止める (サーバーの汎用 400「入力内容が不正です」にしない)。
      // canSubmit でも弾いているが、送信直前の再確認 (ランダム系コマンドの
      // 展開結果が描画時と変わりうるため)。
      const controlProblem = findControlCharProblem();
      if (controlProblem) {
        alert(controlProblem);
        return;
      }
      const finalContent = runChatCommand(content) ?? content;
      // 2026-11-20 11:41 連続スイープ #21: 展開後の文字数で 500 字制限を判定する
      // (canSubmit も展開後で判定しているが、ランダム系コマンドは描画時と送信時で
      // 展開結果が変わりうるため送信時にも確認する)。ここでの return は finally で
      // sendLockRef を解除する。
      // 2026-11-29 連続スイープ 1941 #7: 判定はトリム後の長さで行う。
      if (finalContent.trim().length > 500) {
        alert("展開後の文字数が500字を超えています。短くしてから投稿してください。");
        return;
      }
      // 2026-12-07 日次 #1: 追加分の展開後 500 字超をメイン POST の前に
      // 検証する。従来はメイン POST 成功後のループ内でしか検出されず、
      // メインだけ投稿されてスレッドが切れていた。ランダム系コマンドは
      // 描画時と送信時で展開結果が変わりうるため、ここでも改めて展開する。
      // ループ内のチェックはそのまま残す (送信直前の再確認)。
      for (let i = 0; i < snap.extras.length; i++) {
        const exContent = runChatCommand(snap.extras[i].content) ?? snap.extras[i].content;
        if (exContent.trim().length > 500) {
          alert(`スレッドの${i + 2}件目の展開後の文字数が500字を超えています。短くしてから投稿してください。`);
          return;
        }
      }
      let pollPayload: any = null;
      if (poll) {
        const cleaned = poll.options.map((s) => s.trim()).filter(Boolean);
        if (cleaned.length < 2) {
          alert("投票には選択肢が2つ以上必要です");
          return;
        }
        pollPayload = { ...poll, options: cleaned };
      }
      // 2026-11-23 日次 #9: スレッド追加の再試行 (本文なし・追加分のみ) は
      // 新規トップ投稿を作らず、前回成功した投稿への返信として送る。
      const isThreadResume = !finalContent.trim() && snap.images.length === 0 && !snap.quoteId && !pollPayload && !!snap.resumeThreadId;
      let data: any = {};
      if (isThreadResume) {
        data = { id: snap.resumeThreadId };
      } else {
        const mainPayload = { content: finalContent, images: snap.images, visibility: effectiveVisibility, replyPolicy: snap.replyPolicy, isSensitive: snap.isSensitive, parentId: parentId || null, quotePostId: snap.quoteId, quoteMode: snap.quoteId ? snap.quoteMode : "none", poll: pollPayload, consumeDraftId: snap.consumeDraftId || snap.autoDraftId, attachmentMeta: buildAttachmentMetaWithAlt(snap.images, snap.attachmentMeta, snap.altByUrl) };
        const mainSignature = JSON.stringify(mainPayload);
        const res = await fetch("/api/posts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...mainPayload, clientRequestId: resolveClientRequestId(mainRequestIdRef, mainSignature) }),
        });
        data = await res.json().catch(() => ({}));
        if (!res.ok) {
          alert(data.error || "投稿に失敗しました。時間をおいて再度お試しください");
          return;
        }
        clearClientRequestId(mainRequestIdRef, mainSignature);
      }
      // 2026-11-24 1941 #13: 投稿成功が確定したここで初めて自動保存タイマーを
      // 破棄し世代を進める (1141 #7 の意図はそのまま)。失敗時の return では
      // タイマーが残るため、自動下書きは次回入力を待たず 8 秒後に再保存される。
      // スレッド追加分の失敗はメイン投稿の成功に含めない (残り分は入力欄に残る)。
      if (autoDraftTimerRef.current !== null) {
        window.clearTimeout(autoDraftTimerRef.current);
        autoDraftTimerRef.current = null;
      }
      submittedDraftSnapshotRef.current = draftSnapshotOf(snap);
      draftGenRef.current += 1;
      // 投稿APIは consumeDraftId 1件だけを削除する。復元した下書きを投稿した
      // 場合、別行の自動下書きが残るため、異なるIDがあればここで一緒に消す。
      // 2026-12-13 連続スイープ 1941 #4: 判定は送信開始時の ID で行う
      // (通信中に自動保存が作った行は追記分を含むため消さない)。
      const leftoverDraftId = snap.consumeDraftId && snap.autoDraftId && snap.consumeDraftId !== snap.autoDraftId ? snap.autoDraftId : null;
      // 2026-12-13 連続スイープ 1941 #4: スナップショット一致分だけ消す。
      // 公開範囲等の設定は追加分にも使うため、全件成功後に戻す (下記)。
      clearSubmittedMain(snap, false);
      if (autoDraftIdRef.current === snap.autoDraftId) autoDraftIdRef.current = null;
      lastSavedRef.current = "";
      if (leftoverDraftId) {
        fetch(`/api/drafts?ids=${encodeURIComponent(leftoverDraftId)}`, { method: "DELETE" }).catch(() => {});
      }
      // 2026-12-15 連続スイープ 0341 #2: サーバーは _notif を返さない。
      const post = data;
      // スレッド追加：2件目以降を前の投稿への返信として順に投稿する。
      // 途中で失敗した場合はそこで止め（それまでの投稿は残る）、投稿できな
      // かった分は入力欄に残して再試行できるようにする。成功した分だけ消す。
      let threadParentId: string | null = (post as any)?.id || null;
      let failedIndex = -1;
      for (let i = 0; i < snap.extras.length; i++) {
        const ex = snap.extras[i];
        if ((!ex.content.trim() && ex.images.length === 0) || !threadParentId) continue;
        // 2026-11-20 19:41 #12: スレッド追加分もチャットコマンドを展開する
        // (通常投稿と同じ)。展開後の 500 字超はその場で止める。
        const exContent = runChatCommand(ex.content.trim()) ?? ex.content.trim();
        // 2026-11-29 連続スイープ 1941 #7: 判定はトリム後の長さで行う。
        if (exContent.trim().length > 500) {
          window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "スレッドの続きの展開後の文字数が500字を超えています。", kind: "discord" } }));
          failedIndex = i;
          break;
        }
        try {
          const extraPayload = { content: exContent, images: ex.images, visibility: effectiveVisibility, replyPolicy: snap.replyPolicy, isSensitive: snap.isSensitive, parentId: threadParentId, attachmentMeta: buildAttachmentMetaWithAlt(ex.images, ex.attachmentMeta || [], ex.altByUrl || {}) };
          const extraSignature = JSON.stringify(extraPayload);
          const extraSlot = extraRequestIdSlot(ex.id);
          const r = await fetch("/api/posts", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            // 2026-11-17 19:41 連続スイープ #3: 追加分にもセンシティブと
            // 添付メタ (alt 混ぜ済み) を送る。メイン送信と同じ形。
            body: JSON.stringify({ ...extraPayload, clientRequestId: resolveClientRequestId(extraSlot, extraSignature) }),
          });
          const d = await r.json().catch(() => ({}));
          if (!r.ok) {
            window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: d.error || "スレッドの続きの投稿に失敗しました。", kind: "discord" } }));
            failedIndex = i;
            break;
          }
          clearClientRequestId(extraSlot, extraSignature);
          threadParentId = d.id;
        } catch {
          window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "スレッドの続きの投稿に失敗しました。", kind: "discord" } }));
          failedIndex = i;
          break;
        }
      }
      // 2026-12-13 連続スイープ 1941 #4: 投稿済みの追加分は、通信中に
      // 編集されていないものだけ消す。編集した分・通信中に足した分・
      // 失敗以降の分は残す (従来は開始時クロージャで上書きしていた)。
      const snapExtraById = new Map(snap.extras.map((ex) => [ex.id, ex]));
      const consumedExtraIds = new Set(
        snap.extras.slice(0, failedIndex === -1 ? snap.extras.length : failedIndex).map((ex) => ex.id)
      );
      const typedDuringSend =
        contentRef.current !== snap.content ||
        imagesRef.current.length !== snap.images.length ||
        imagesRef.current.some((url, i) => url !== snap.images[i]) ||
        pollRef.current !== snap.poll ||
        quoteIdRef.current !== snap.quoteId ||
        extrasRef.current.some((ex) => {
          const before = snapExtraById.get(ex.id);
          return !before || JSON.stringify(ex) !== JSON.stringify(before);
        });
      setExtras((prev) =>
        prev.filter((ex) => {
          if (!consumedExtraIds.has(ex.id)) return true;
          const before = snapExtraById.get(ex.id);
          return !before || JSON.stringify(ex) !== JSON.stringify(before);
        })
      );
      // .mov 警告は残っている添付から判定し直す。
      const survivingExtras = extrasRef.current.filter((ex) => {
        if (!consumedExtraIds.has(ex.id)) return true;
        const before = snapExtraById.get(ex.id);
        return !before || JSON.stringify(ex) !== JSON.stringify(before);
      });
      setVideoWarning(
        hasMovVideo(
          imagesRef.current.filter((url) => !snap.images.includes(url)),
          attachmentMetaRef.current,
          survivingExtras
        )
          ? MOV_WARNING_TEXT
          : null
      );
      // 投稿済みで未編集の追加分の署名表だけ消す。
      for (const ex of extrasRef.current) {
        if (!consumedExtraIds.has(ex.id)) continue;
        const before = snapExtraById.get(ex.id);
        if (before && JSON.stringify(ex) === JSON.stringify(before)) {
          forgetExtraSignatureMap(ex.id);
        }
      }
      // 2026-11-23 日次 #9: 途中で失敗したら最後の成功投稿 ID を保持し、
      // 再試行時に残りをその返信として送れるようにする。全て成功したら消す。
      // 設定 (公開範囲等) は全件成功したときだけ既定に戻す。部分失敗時は
      // 残りの再試行でも同じ設定で送れるよう残す。
      if (failedIndex === -1) {
        setResumeThreadId((prev) => (prev === snap.resumeThreadId ? null : prev));
        resetSubmittedSettings(snap);
      } else {
        setResumeThreadId(threadParentId);
      }
      // 2026-12-07 日次 #7: 投稿に成功した分のハッシュタグを最近使った
      // タグとして記録する (ハッシュタグ補完の候補元)。失敗した追加分の
      // タグは投稿されていないため記録しない。
      recordRecentHashtags(finalContent, userId);
      for (let i = 0; i < snap.extras.length; i++) {
        if (failedIndex !== -1 && i >= failedIndex) break;
        recordRecentHashtags(snap.extras[i].content, userId);
      }
      playUiSound("send");
      // 2026-12-04 1141 #11: スレッド再試行の成功時も onPosted を呼ぶ
      // (従来は呼ばず、ComposePostModal が閉じなかった)。
      // 再試行モードは新規トップ投稿を作らないため渡せる実体がなく、
      // data は { id: resumeThreadId } のスタブだけである点に注意:
      // スタブをそのまま渡すとホームの prependPost が内容のない行を
      // 先頭に挿してしまう (既存行をスタブで置き換える) ため null を渡す。
      // prependPost(null) は早期 return し、モーダル側は onPosted 呼び出しで
      // 閉じる。追加分は既存投稿への返信のため先頭への挿入は不要。
      // 一部失敗時 (failedIndex !== -1) は残りを再試行できるよう開いたままにする。
      // 2026-12-06 日次 #11: onPosted に部分失敗フラグを渡す。モーダル側は
      // 失敗時は閉じず、ホーム側はメイン投稿だけ先頭へ挿入する (ホーム直置き
      // の onPosted=prependPost は閉じるものがないため第2引数を無視する)。
      // 2026-12-13 連続スイープ 1941 #4: 通信中に打った分があるときは
      // モーダルを閉じない (閉じると追記分が見えなくなる)。
      if (!isThreadResume) onPosted({ ...post, liked: false, reposted: false, bookmarked: false }, { partialFailure: failedIndex !== -1 || typedDuringSend });
      else if (failedIndex === -1 && !typedDuringSend) onPosted(null);
    } catch (error) {
      console.error("[PostComposer] submit failed", error);
      alert("通信に失敗しました。入力内容は残しているので、接続を確認して再度お試しください。");
    } finally {
      sendLockRef.current = false;
      setLoading(false);
      onBusyChange?.(uploadingCountRef.current > 0);
    }
  };

  const schedulePost = async () => {
    // 2026-11-20 11:41 連続スイープ #15: submit と同じく ref ロックで二重送信を防ぐ
    // (loading は state のため再描画前の連打を防げない)。成功・失敗いずれも finally で解除する。
    // 2026-12-13 連続スイープ 1941 #33: 通常投稿と共通ロックで相互排他する
    // (同 tick の連打で通常＋予約が両方作られるのを防ぐ)。
    if (sendLockRef.current) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "送信中です。完了後に再度お試しください", kind: "discord" } }));
      return;
    }
    // 2026-12-12 連続スイープ 1941 #5: アップロード中は予約しない
    // (完了前に予約すると添付が予約に入らず入力欄に残っていた)。
    if (uploadingCountRef.current > 0) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "画像をアップロード中です。完了後に予約してください", kind: "discord" } }));
      return;
    }
    // 2026-12-13 連続スイープ 0341 #12: 引用の復元取得中は予約しない
    // (完了前に予約すると引用なしで予約されていた)。
    if (quoteRestoring) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "引用元の投稿を読み込んでいます。完了後に予約してください", kind: "discord" } }));
      return;
    }
    if (!scheduledAt || loading) return;
    // パネルを開いたまま時刻が過ぎた場合など、送信時点でも範囲を再確認する
    // (scheduleInRange は再描画時にしか更新されないため)。
    if (!scheduleInRange) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "現在より後の日時を選んでください (1分後〜30日後の範囲)。", kind: "discord" } }));
      return;
    }
    if (!content.trim() && images.length === 0) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "引用にはコメントまたは画像が必要です", kind: "discord" } }));
      return;
    }
    // 2026-11-20 11:41 連続スイープ #16: 投票・スレッド追加は予約に含まれないため、
    // それらがある状態では予約しない (UI でも「予約する」ボタンを disabled にしている)。
    // ここは念のためのガードで、extras が残ったまま予約される経路を断つ。
    if (poll || extras.length > 0) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "投票・スレッド追加があるときは予約できません。", kind: "discord" } }));
      return;
    }
    sendLockRef.current = true;
    onBusyChange?.(true);
    setLoading(true);
    // 2026-12-13 連続スイープ 1941 #4: 成功時はスナップショット一致分
    // だけクリアし、通信中の追記・添付・変更は残す。
    const snap = captureSubmitSnapshot();
    try {
      // 2026-11-29 連続スイープ 1941 #2: 予約送信も通常投稿と同じく制御文字を
      // 送信前に検査し、具体的なエラーで止める。
      const controlProblem = findControlCharProblem();
      if (controlProblem) {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: controlProblem, kind: "discord" } }));
        return;
      }
      // 2026-11-20 19:41 #12: 予約投稿もチャットコマンドを展開する (通常投稿と同じ)。
      // 展開後の 500 字チェックも行う。
      const finalContent = runChatCommand(content) ?? content;
      // 2026-11-29 連続スイープ 1941 #7: 判定はトリム後の長さで行う。
      if (finalContent.trim().length > 500) {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "展開後の文字数が500字を超えています。短くしてから予約してください。", kind: "discord" } }));
        return;
      }
      const schedulePayload = { content: finalContent, images: snap.images, visibility: effectiveVisibility, replyPolicy: snap.replyPolicy, isSensitive: snap.isSensitive, quotePostId: snap.quoteId, quoteMode: snap.quoteId ? snap.quoteMode : "none", scheduledAt: new Date(snap.scheduledAt).toISOString(), attachmentMeta: buildAttachmentMetaWithAlt(snap.images, snap.attachmentMeta, snap.altByUrl) };
      const scheduleSignature = JSON.stringify(schedulePayload);
      const res = await fetch("/api/scheduled-posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...schedulePayload, clientRequestId: resolveClientRequestId(scheduleRequestIdRef, scheduleSignature) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: data.error || "予約に失敗しました。", kind: "discord" } }));
        return;
      }
      clearClientRequestId(scheduleRequestIdRef, scheduleSignature);
      // 2026-11-24 1941 #13: 予約成功が確定したここで初めて自動保存タイマーを
      // 破棄し世代を進める (1141 #7 の意図はそのまま)。失敗時の return では
      // タイマーが残るため、自動下書きは次回入力を待たず 8 秒後に再保存される。
      if (autoDraftTimerRef.current !== null) {
        window.clearTimeout(autoDraftTimerRef.current);
        autoDraftTimerRef.current = null;
      }
      submittedDraftSnapshotRef.current = draftSnapshotOf(snap);
      draftGenRef.current += 1;
      // 予約は consumeDraftId を送らないため、復元分・自動分とも残る。両方消す。
      // 2026-12-13 連続スイープ 1941 #4: 判定は送信開始時の ID で行う
      // (通信中に自動保存が作った行は追記分を含むため消さない)。
      const draftIdsToDelete = [snap.consumeDraftId, snap.autoDraftId].filter(Boolean) as string[];
      clearSubmittedMain(snap, true);
      // 2026-11-26 1141 #4: 予約成功で入力が空になるので、古いスレッドへの
      // 再試行 ID も消す (残っていると次の新規スレッドが古いスレッドへの
      // 返信になる。予約は extras があると弾かれるため追加分は空)。
      setResumeThreadId((prev) => (prev === snap.resumeThreadId ? null : prev));
      if (autoDraftIdRef.current === snap.autoDraftId) autoDraftIdRef.current = null;
      lastSavedRef.current = "";
      if (draftIdsToDelete.length > 0) {
        fetch(`/api/drafts?ids=${encodeURIComponent(draftIdsToDelete.join(","))}`, { method: "DELETE" }).catch(() => {});
      }
      // 2026-12-15 連続スイープ 0341 #20: 予約成功時も最近使った
      // ハッシュタグに記録する (従来は通常投稿だけだった)。
      recordRecentHashtags(finalContent, userId);
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: `予約しました（${new Date(snap.scheduledAt).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}）`, kind: "discord" } }));
    } catch (error) {
      console.error("[PostComposer] schedule failed", error);
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "通信に失敗しました。", kind: "discord" } }));
    } finally {
      sendLockRef.current = false;
      setLoading(false);
      onBusyChange?.(uploadingCountRef.current > 0);
    }
  };

  const placeholder = parentId
    ? "返信をポスト"
    : visibility === "close" ? "親しい友達だけに共有..."
    : visibility === "self" ? "自分だけのメモ..."
    : "いまどうしてる？";

  return (
    <div
      className={`x-composer ${compact ? "x-composer-compact" : ""}`}
      onFocusCapture={claimActiveComposer}
      onPointerDownCapture={claimActiveComposer}
      // 2026-12-15 連続スイープ 0341 #18: ドロップ受け付けを
      // textarea だけでなくコンポーザー全体にする (外すとブラウザが
      // ファイルを開いてしまう)。textarea・追加分カード上の
      // ドロップはそちらで stopPropagation して対象を分ける。
      onDragOver={(e) => {
        if (Array.from(e.dataTransfer?.types || []).includes("Files")) e.preventDefault();
      }}
      onDrop={(e) => {
        const files = Array.from(e.dataTransfer?.files || []);
        if (files.length > 0) {
          e.preventDefault();
          void handlePastedFiles(files);
        }
      }}
    >
      {/* ===== 左: アバター ===== */}
      <div className="x-composer-avatar">
        <Avatar
          src={me?.avatarUrl || session?.user?.image}
          name={me?.displayName || session?.user?.name}
          size={compact ? 36 : 40}
        />
        {/* 返信スレッドのとき縦線 */}
        {parentId && <span className="x-composer-thread-line" />}
      </div>

      {/* ===== 右: 入力エリア + ツールバー ===== */}
      <div className="x-composer-body">

        {/* 公開範囲ピル(Xの「全員が返信できます」相当。常時表示) */}
        {/* 2026-12-15 連続スイープ 0341 #14: 送信中は公開範囲・返信制限・
            センシティブ・下書き操作を止める (送信は開始時スナップショット
            のため、変えても今の投稿には反映されず誤解を招く。本文入力は
            typedDuringSend で保持されるため止めない)。 */}
        <fieldset disabled={loading} className="contents border-0 p-0 m-0 min-w-0">
        <div className="x-composer-audience flex-wrap">
          <VisibilityPicker value={effectiveVisibility} onChange={(v) => { settingsTouchedRef.current = true; setVisibility(v); }} compact maxVisibility={maxVisibility} />
          <ReplyPolicyPicker value={replyPolicy} onChange={(v) => { settingsTouchedRef.current = true; setReplyPolicy(v); }} compact />
          {!activeQuote && (
            <label className="inline-flex items-center gap-1.5 text-xs text-muted cursor-pointer select-none">
              <input type="checkbox" checked={isSensitive} onChange={(e) => { settingsTouchedRef.current = true; setIsSensitive(e.target.checked); }} className="accent-[var(--accent)]" />
              センシティブな内容を含む
            </label>
          )}
          {!parentId && (
            <DraftsMenu
              onRestore={restoreDraft}
              // 2026-11-27 AI-UI 第3波 B-C02: 手動保存はツールバーから下書きメニューへ移行。
              // disabled 条件は旧ツールバーの Save ボタンと同じ（saveManualDraft のガードと一致）。
              onSave={saveManualDraft}
              onSaveDisabled={(!content.trim() && images.length === 0 && !poll && !activeQuote && !extras.some((ex) => ex.content.trim() || ex.images.length > 0)) || savingManualDraft || quoteRestoring || uploadingCount > 0 || loading}
              restoreDisabled={uploadingCount > 0 || loading}
              compact
            />
          )}
        </div>
        </fieldset>
        {/* 2026-12-15 連続スイープ 0341 #17: メンション無しの
            「メンションされたアカウント」制限は誰も返信できないため警告。 */}
        {mentionedReplyNoMention && (
          <div className="mt-1 text-xs text-amber-400">
            返信できるのはメンションされたアカウントだけですが、本文にメンションがありません。このままだと誰も返信できません。
          </div>
        )}

        {/* テキスト入力 */}
        <MentionInput
          multiline
          rows={compact ? 2 : 3}
          className="x-composer-input"
          placeholder={placeholder}
          value={content}
          onChange={setContent}
          maxLength={500}
          autoFocus={autoFocus}
          onSubmit={submit}
          // 2026-11-23 日次 #8: 画像ペースト／ドラッグ＆ドロップで添付する。
          onFiles={(files) => void handlePastedFiles(files)}
        />

        {/* 画像プレビュー */}
        {images.length > 0 && (
          <div className={`x-composer-images grid gap-2 mt-2 ${images.length === 1 ? "grid-cols-1" : "grid-cols-2"}`}>
            {images.map((src, i) => {
              const kind = getAttachmentKind(src);
              return (
                <div key={`${src}-${i}`} className="space-y-1">
                <div className="relative group rounded-2xl overflow-hidden min-h-16 bg-tertiary">
                  {kind === "image" ? (
                    <img src={src} className="w-full max-h-64 object-contain" alt="添付画像" />
                  ) : kind === "video" ? (
                    <video src={src} controls preload="metadata" className="w-full max-h-64 bg-black" />
                  ) : (
                    <div className="flex items-center gap-2 p-3 text-sm text-primary">
                      <FileText size={20} className="shrink-0" />
                      <span className="truncate">{getAttachmentFileName(src)}</span>
                    </div>
                  )}
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => {
                      const removed = images[i];
                      // 2026-11-24 1941 #14: 外した添付の署名も消す (選び直せるように)。
                      forgetUrlsFromMap(mainSignatureMapRef.current, [removed]);
                      setImages(prev => prev.filter((_, j) => j !== i));
                      setAttachmentMeta(prev => prev.filter((m) => m.url !== removed));
                      setAltByUrl((prev) => { const next = { ...prev }; delete next[removed]; return next; });
                      // 2026-11-26 1141 #8: 残りに .mov 動画が無くなったら警告を消す。
                      // mp4 等の動画だけ残っても警告は消える (出す条件と整合させる)。
                      const remainingImages = images.filter((_, j) => j !== i);
                      const remainingMeta = attachmentMeta.filter((m) => m.url !== removed);
                      if (!hasMovVideo(remainingImages, remainingMeta, extras)) setVideoWarning(null);
                    }}
                    className="absolute top-2 right-2 w-7 h-7 rounded-full bg-black/70 text-white flex items-center justify-center opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity disabled:opacity-40"
                    aria-label="添付ファイルを削除"
                  >
                    <X size={14} />
                  </button>
                </div>
                {/* 2026-11-29 連続スイープ 1941 #14: alt入力は画像だけでなく
                    動画にも出す (サーバーの attachmentMetaSchema は動画メタにも
                    alt (最大200字) を許可している)。 */}
                {(kind === "image" || kind === "video") && (
                  <input
                    value={altByUrl[src] || ""}
                    onChange={(e) => setAltByUrl((prev) => ({ ...prev, [src]: e.target.value }))}
                    maxLength={200}
                    placeholder="altテキスト"
                    className="w-full bg-tertiary rounded px-2 py-1 text-xs outline-none"
                    onClick={(e) => e.stopPropagation()}
                  />
                )}
                </div>
              );
            })}
          </div>
        )}

        {/* 引用プレビュー */}
        {activeQuote && (
          <div className="mt-2 rounded-2xl border border-app p-3 bg-tertiary/20 text-sm">
            <div className="flex items-center gap-1.5 text-muted text-xs mb-1">
              <Avatar src={activeQuote.author.avatarUrl} name={activeQuote.author.displayName} size={16} />
              <span className="font-semibold text-primary">{activeQuote.author.displayName}</span>
              <span>@{activeQuote.author.username}</span>
              {/* 2026-12-13 日次 #23: 引用を外す×ボタン (従来は下書き復元で
                  付いた引用を外す手段が無かった)。外したら自動下書きも
                  即時保存して下書き側の引用状態を消す。 */}
              <button
                type="button"
                disabled={loading}
                onClick={() => {
                  quoteRemovedRef.current = true;
                  setQuoteDraft(null);
                  setQuoteMode("normal");
                }}
                className="ml-auto text-muted hover:text-primary p-1 rounded-full hover:bg-tertiary transition-colors"
                aria-label="引用を外す"
                title="引用を外す"
              >
                <X size={14} />
              </button>
            </div>
            {quoteMode === "normal" && (
              <p className="line-clamp-2 text-primary/90">{activeQuote.content}</p>
            )}
            {quotedImages.length > 0 && (
              <div className="mt-1.5 grid grid-cols-2 gap-1 max-w-[200px]">
                {quotedImages.slice(0, 4).map((src, i) => (
                  <img key={i} src={src} className="rounded-lg object-cover w-full aspect-square" alt="" />
                ))}
              </div>
            )}
            {quotedImages.length > 0 && (
              <div className="mt-1.5 flex gap-1">
                {["normal","image-only"].map(m => (
                  <button key={m} type="button" disabled={loading} onClick={() => setQuoteMode(m as any)}
                    className={`text-xs min-h-[44px] px-2.5 py-1 rounded-full border transition-colors ${quoteMode === m ? "border-[var(--accent)] text-[var(--accent)]" : "border-app text-muted hover:text-primary"}`}>
                    {m === "normal" ? "通常引用" : "画像のみ"}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 投票エディタ */}
        {poll && (
          <div className="mt-2">
            <PollComposer value={poll} onChange={setPoll} onClose={removePollWithConfirm} />
          </div>
        )}

        {/* スレッド追加の投稿（2件目以降） */}
        {extras.map((ex, i) => (
          <div
            key={ex.id}
            className="mt-2 rounded-2xl border border-app p-3"
            // 2026-12-15 0341 #18: 追加分カード全体もドロップ先にする
            // (textarea 外に落としてもブラウザがファイルを開かない)。
            onDragOver={(e) => {
              if (Array.from(e.dataTransfer?.types || []).includes("Files")) {
                e.preventDefault();
                e.stopPropagation();
              }
            }}
            onDrop={(e) => {
              const files = Array.from(e.dataTransfer?.files || []);
              if (files.length > 0) {
                e.preventDefault();
                e.stopPropagation();
                void handlePastedFiles(files, { index: i });
              }
            }}
          >
            <div className="flex items-center justify-between mb-1">
              <span className="text-xs text-muted">{i + 2}件目</span>
              <span className="flex items-center gap-1">
              {/* 2026-12-15 連続スイープ 0341 #16: 追加分にも文字数リング
                  (メインと同じ展開後トリム長)。 */}
              <CharCountRing length={(expandedExtras[i] ?? ex.content).trim().length} max={500} />
              <button type="button" disabled={loading} onClick={() => {
                // O-7: 書きかけがある追加分は確認なしに消さない (空の追加分は
                // 失うものがないためそのまま消す)。
                if ((ex.content.trim() || ex.images.length > 0) && !window.confirm("この投稿を削除しますか？書いた内容は消えます。")) return;
                // 2026-12-08 1141 #10: 追加分を消すときは GIF ピッカーも閉じる
                // (index がずれて別の追加分に付くのを防ぐ)。
                setExtraGifIndex(null);
                // 消す (残っていると次が古いスレッドへの返信になる)。
                // 2026-11-26 1141 #8: .mov 動画が無くなったら警告も消す。
                // prev ベースで判定する (直前のペースト完了と競合しないよう)。
                // 中の setState は同じ値の冪等な呼び出しのため、二重実行でも安全。
                setExtras((prev) => {
                  const next = prev.filter((_, j) => j !== i);
                  if (!next.some((ex) => ex.content.trim() || ex.images.length > 0)) setResumeThreadId(null);
                  if (!hasMovVideo(images, attachmentMeta, next)) setVideoWarning(null);
                  return next;
                });
                forgetExtraSignatureMap(ex.id);
              }} className="text-muted hover:text-primary flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full disabled:opacity-40" title="この投稿を削除" aria-label="この投稿を削除">
                <X size={14} />
              </button>
              </span>
            </div>
            <MentionInput
              multiline
              rows={2}
              className="input min-h-[50px] resize-none"
              placeholder="つづきを書く"
              value={ex.content}
              onChange={(v) => updateExtra(i, { content: v })}
              maxLength={500}
              // 2026-11-28 0341 #9: 追加分もメイン欄と同じく Ctrl/Cmd+Enter で
              // 送信できるようにする (従来はメイン欄にしか onSubmit が無かった)。
              onSubmit={submit}
              // 2026-11-23 日次 #8: 追加分も画像ペースト／ドロップで添付する。
              onFiles={(files) => void handlePastedFiles(files, { index: i })}
            />
            <div className="mt-2">
              <ImageUploadButton
                images={ex.images}
                setImages={(action: any) => {
                  // 2026-12-13 連続スイープ 1941 #14: アップロード中に
                  // その追加分が削除されていたら、index のずれた別の
                  // 追加分に付けずに知らせる (ペースト経路と同型)。
                  if (!extrasRef.current.some((cur) => cur.id === ex.id)) {
                    window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "追加分が削除されたため画像を添付できませんでした", kind: "discord" } }));
                    return;
                  }
                  // 2026-11-26 1141 #3: クロージャの ex.images ではなく最新の
                  // prev から次の画像一覧を組み立てる (ボタン経由の追加・削除が
                  // ペースト完了と競合して先の画像を消すのを防ぐ)。
                  // 2026-11-26 1141 #8: .mov 動画が無くなったら警告も消す。
                  // 中の setState は同じ値の冪等な呼び出しのため、二重実行でも安全。
                  setExtras((prev) =>
                    prev.map((cur) => {
                      if (cur.id !== ex.id) return cur;
                      const next: string[] = typeof action === "function" ? action(cur.images) : action;
                      // 画像を外した分はメタ・alt も一緒に消す (メインの削除ボタンと同じ)。
                      // 2026-11-24 1941 #14: 外された添付の署名も消す。
                      forgetUrlsFromMap(getExtraSignatureMap(ex.id), cur.images.filter((u) => !next.includes(u)));
                      const nextMeta = (cur.attachmentMeta || []).filter((m) => next.includes(m.url));
                      const movLeft =
                        images.some((u) => isMovAttachment(u, attachmentMeta)) ||
                        prev.some((o) => o.id !== ex.id && o.images.some((u) => isMovAttachment(u, o.attachmentMeta || []))) ||
                        next.some((u) => isMovAttachment(u, nextMeta));
                      if (!movLeft) setVideoWarning(null);
                      return {
                        ...cur,
                        images: next,
                        attachmentMeta: nextMeta,
                        altByUrl: Object.fromEntries(Object.entries(cur.altByUrl || {}).filter(([url]) => next.includes(url))),
                      };
                    })
                  );
                }}
                signatureMap={getExtraSignatureMap(ex.id)}
                disabled={uploadingCount > 0 || loading}
                onUploadingChange={handleExtraUploadingChange}
                onMeta={(meta) => {
                  // 2026-12-13 連続スイープ 1941 #14: 削除済みの追加分の
                  // メタを別の追加分に付けない (ID で引く)。
                  setExtras((prev) =>
                    prev.map((cur) =>
                      cur.id === ex.id
                        ? { ...cur, attachmentMeta: [...(cur.attachmentMeta || []), ...meta] }
                        : cur
                    )
                  );
                }}
                onVideoWarning={(w) => setVideoWarning(w)}
              />
            </div>
            {/* 2026-12-08 1141 #10: 追加分にも GIF ピッカーを付ける (メインと同型)。 */}
            <div className="mt-2 relative">
              <button
                type="button"
                onClick={() => setExtraGifIndex(extraGifIndex === i ? null : i)}
                disabled={ex.images.length >= 4 || uploadingCount > 0 || loading}
                className="x-tool-btn"
                title={ex.images.length >= 4 ? "画像は4枚までです" : "GIFを追加"}
                aria-label="GIFを追加"
              >
                <span className="text-xs font-extrabold leading-none">GIF</span>
              </button>
              {extraGifIndex === i && <GifPicker onSelect={(gif) => addGif(gif, { index: i })} onClose={() => setExtraGifIndex(null)} />}
            </div>
            {/* 2026-11-17 19:41 連続スイープ #3: 追加分の alt 入力 (メインと同じ)。
                2026-11-29 連続スイープ 1941 #14: 動画にも出す (メインと同じ)。 */}
            {ex.images.length > 0 && (
              <div className="mt-2 space-y-1">
                {ex.images.filter((src) => getAttachmentKind(src) === "image" || getAttachmentKind(src) === "video").map((src) => (
                  <input
                    key={src}
                    value={ex.altByUrl?.[src] || ""}
                    onChange={(e) => updateExtra(i, { altByUrl: { ...(ex.altByUrl || {}), [src]: e.target.value } })}
                    maxLength={200}
                    placeholder="altテキスト"
                    className="w-full bg-tertiary rounded px-2 py-1 text-xs outline-none"
                    onClick={(e) => e.stopPropagation()}
                  />
                ))}
              </div>
            )}
          </div>
        ))}

        {/* ===== ツールバー ===== */}
        <div className="x-composer-toolbar max-sm:flex-wrap">
          <div className="x-composer-tools">
            {/* 画像 */}
            <ImageUploadButton
              images={images}
              setImages={(action: any) => {
                // 2026-11-26 1141 #3 (同型): クロージャの images ではなく
                // 最新の prev から次の画像一覧を組み立てる (ペースト完了との
                // 競合で先の画像を消すのを防ぐ)。中の setState は冪等なため
                // 二重実行でも安全。
                setImages((prev) => {
                  const next: string[] = typeof action === "function" ? action(prev) : action;
                  // 日次 11-16 #4: 投票と画像は同時に付けられない。画像追加時は投票を外す。
                  if (next.length > 0) setPoll(null);
                  // 2026-11-24 1941 #14: 外された添付の署名も消す (選び直せるように)。
                  forgetUrlsFromMap(mainSignatureMapRef.current, prev.filter((u) => !next.includes(u)));
                  return next;
                });
              }}
              className="x-tool-btn"
              signatureMap={mainSignatureMapRef.current}
              // 2026-11-23 日次 #7: 本体の大きなプレビューと 2 重になるため、
              // ツールバー側の 80px サムネイル列は出さない。
              showPreview={false}
              disabled={!!poll || uploadingCount > 0 || loading}
              onUploadingChange={handleMainUploadingChange}
              title={poll ? "投票付きの投稿に画像は付けられません" : undefined}
              onMeta={(meta) => setAttachmentMeta((prev) => [...prev, ...meta])}
              onVideoWarning={(w) => setVideoWarning(w)}
            />
            {videoWarning && <span className="text-xs text-amber-300 self-center px-1">{videoWarning}</span>}

            {/* GIF ピッカー */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowGif((v) => !v)}
                disabled={!!poll || images.length >= 4 || uploadingCount > 0 || loading}
                className="x-tool-btn"
                title={poll ? "投票付きの投稿にGIFは付けられません" : images.length >= 4 ? "画像は4枚までです" : "GIFを追加"}
                aria-label="GIFを追加"
              >
                <span className="text-xs font-extrabold leading-none">GIF</span>
              </button>
              {showGif && <GifPicker onSelect={addGif} onClose={() => setShowGif(false)} />}
            </div>

            {/* 投票 — アイコン+テキストで分かりやすく */}
            {!parentId && (
              <button
                type="button"
                // 2026-11-24 1941 #12: 投票を追加するとき開いている GIF ピッカーを
                // 閉じる (開いたまま投票→GIF選択で作りかけの投票が消えるのを防ぐ)。
                // GIF ボタンは投票があると disabled なので、閉じておけば addGif に
                // 投票付きで到達する経路は残らない。addGif 側のトースト拒否はガード。
                onClick={() => { setShowGif(false); if (poll) removePollWithConfirm(); else setPoll({ ...DEFAULT_POLL }); }}
                disabled={images.length > 0 || mainUploadingCount > 0 || loading}
                className={`x-tool-btn x-tool-poll ${poll ? "active" : ""}`}
                title={mainUploadingCount > 0 ? "アップロード中は投票を追加できません" : images.length > 0 ? "画像付きの投稿に投票は付けられません" : poll ? "投票を削除" : "投票を追加"}
              >
                {poll ? <X size={18} /> : <Vote size={18} />}
              </button>
            )}

            {/* スレッド追加 — X の投稿欄の「+」。返信には使えない */}
            {/* 2026-11-29 連続スイープ 1941 #11: 1件目の本文が空のときは無効化する
                (追加分だけ作っても投稿ボタンが理由無しに無効になるため)。
                再試行中 (resumeThreadId あり) は追加分のみの投稿が送れるため有効のまま。 */}
            {!parentId && extras.length < 5 && (
              <button
                type="button"
                onClick={() => setExtras((prev) => [...prev, { id: newExtraId(), content: "", images: [], attachmentMeta: [], altByUrl: {} }])}
                disabled={!hasMainContent && !resumeThreadId}
                className="x-tool-btn disabled:opacity-40"
                title={!hasMainContent && !resumeThreadId ? "本文を入力してから追加できます" : "スレッドに追加"}
              >
                <Plus size={18} />
              </button>
            )}

            {/* 2026-11-27 AI-UI 第3波 B-C02: 下書き手動保存ボタンはツールバーから外し、
                下書きメニュー（DraftsMenu）に移した。saveManualDraft 自体は残す。
                自動下書き（8秒ごと）はそのまま。 */}

            {/* 予約投稿（トップレベルの投稿のみ。投票付きは予約できない） */}
            {!parentId && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setShowSchedule((v) => !v)}
                  disabled={(!content.trim() && images.length === 0) || !!poll || extras.length > 0 || uploadingCount > 0 || loading}
                  className="x-tool-btn"
                  title={poll ? "投票付きの投稿は予約できません" : extras.length > 0 ? "スレッド追加中は予約できません" : "予約投稿"}
                >
                  <CalendarClock size={17} />
                </button>
                {showSchedule && (
                  <div className="absolute left-0 top-full mt-2 w-72 max-w-[85vw] rounded-2xl border border-app bg-secondary shadow-2xl p-3 z-50 space-y-2 max-h-[70dvh] overflow-y-auto overscroll-contain" onClick={(e) => e.stopPropagation()}>
                    <div className="text-sm font-bold">予約投稿</div>
                    {/* 2026-11-27 AI-UI 第3波 B-C08: 日付と時刻を分けて入力する
                        （ネイティブ入力のまま。カスタムピッカーは別ラウンド）。 */}
                    <div className="flex gap-2">
                      <input
                        type="date"
                        className="input flex-1 min-w-0 text-sm"
                        style={{ colorScheme: "dark" }}
                        value={scheduleDate}
                        min={toLocalInputValue(new Date()).slice(0, 10)}
                        max={toLocalInputValue(new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)).slice(0, 10)}
                        onChange={(e) => setScheduleDate(e.target.value)}
                        aria-label="予約する日付"
                      />
                      <input
                        type="time"
                        className="input flex-1 min-w-0 text-sm"
                        style={{ colorScheme: "dark" }}
                        value={scheduleTime}
                        onChange={(e) => setScheduleTime(e.target.value)}
                        aria-label="予約する時刻"
                      />
                    </div>
                    <div className="flex justify-end gap-2">
                      <button className="px-3 py-1.5 text-sm rounded hover:bg-tertiary" onClick={() => setShowSchedule(false)}>キャンセル</button>
                      <button className="px-3 py-1.5 text-sm rounded accent-bg text-white disabled:opacity-50" disabled={!scheduleInRange || loading || !!poll || extras.length > 0 || uploadingCount > 0 || quoteRestoring || (!content.trim() && images.length === 0)} onClick={schedulePost}>予約する</button>
                    </div>
                    {/* 2026-12-08 1141 #8: 範囲外のときは理由を表示する (従来はボタンが無言で無効だった)。 */}
                    {(scheduleDate || scheduleTime) && !scheduleInRange && (
                      <div className="text-xs text-red-400">現在より後の日時を選んでください (1分後〜30日後の範囲)。</div>
                    )}
                    {/* 2026-12-10 連続スイープ 1141 #7: 引用だけでは予約ボタンが無効になるため理由を出す。 */}
                    {!!activeQuote && !content.trim() && images.length === 0 && !poll && (
                      <div className="text-xs text-red-400">引用にはコメントまたは画像が必要です</div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 右: 文字カウント + 投稿ボタン。モバイルでツールバーが2段になるとき、送信欄は右寄せにする。 */}
          <div className="x-composer-send max-sm:ml-auto">
            {/* B-A10: 文字数リングは入力開始時から常時表示する（X準拠）。
                CharCountRing は length===0 のとき null を返すため、条件分岐は要らない。
                2026-11-29 連続スイープ 1941 #7: 表示もトリム後の長さで行う
                (canSubmit の判定と一致させる)。 */}
            <CharCountRing length={expandedContent.trim().length} max={500} />
            {/* 2026-11-29 連続スイープ 1941 #2/#11: 投稿ボタンが無効な理由を出す
                (制御文字・1件目の本文が空のとき)。 */}
            {submitBlockReason && (
              <span className="text-xs text-red-400 self-center text-right max-w-[240px]">{submitBlockReason}</span>
            )}
            <button
              onClick={submit}
              disabled={!canSubmit}
              className="x-post-btn press-scale"
              // B-C03: globals.css の .x-post-btn（8px 20px / 14px）より一回り大きくする。
              // globals.css は別班の担当のため、コンポーネント側のインライン指定で寄せる。
              style={{ padding: "10px 24px", fontSize: 15 }}
            >
              {loading ? "送信中…" : uploadingCount > 0 ? "アップロード中…" : parentId ? "返信" : extras.length > 0 ? `すべて投稿（${extras.length + 1}件）` : "投稿する"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
