"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "next/navigation";
import dynamic from "next/dynamic";
import { useSession } from "next-auth/react";
import useSWR from "swr";
import { Send, Phone, Video, Pencil, Trash2, Check, CheckCheck, X, CornerUpLeft, PhoneMissed, PhoneOff, PhoneCall, PhoneIncoming, Bell, BellOff, Shield, ShieldCheck, Timer, ChevronDown, Search, Forward, Ban } from "lucide-react";
import { getSocket } from "@/lib/socket";
import { formatClockTime } from "@/lib/utils";
import Link from "next/link";
import MentionText from "@/components/MentionText";
import MentionInput from "@/components/MentionInput";
import ImageUploadButton from "@/components/ImageUploadButton";
import VoiceMessageRecorder from "@/components/VoiceMessageRecorder";
const GifPicker = dynamic(() => import("@/components/GifPicker"), { ssr: false });
const AttachmentGrid = dynamic(() => import("@/components/AttachmentGrid"), { ssr: false });
import ReactionBar, { aggregateReactions } from "@/components/ReactionBar";
// 2026-12-14: リアクション追加はホバー/タップ時のアクションバー内ピッカーだけ。
const EmojiPicker = dynamic(() => import("@/components/EmojiPicker"), { ssr: false });
import { ReplyComposerBanner, ReplyReference } from "@/components/ChatReply";
import { startOutgoingCall, isCallActive } from "@/components/GlobalCallManager";
import Avatar from "@/components/Avatar";
import { runChatCommand } from "@/lib/chatCommands";
import { getAttachmentKind } from "@/lib/attachments";
import { playUiSound } from "@/lib/uiSounds";
import { usePresenceStatus } from "@/hooks/usePresenceStatus";
import { uploadPastedFiles } from "@/lib/pasteFiles";
import { refreshUnreadSoon } from "@/lib/unreadSync";

const fetcher = async (url: string) => {
  const r = await fetch(url);
  // 2026-11-22 1341 #10: !r.ok 時に throw し、SWR の error で失敗を表示する。
  // 従来は通信障害時に messages が undefined のまま「会話を始めよう」の空表示になった
  // （一覧側 dm/page.tsx と同じ修正）。
  if (!r.ok) {
    const err: any = new Error(`読み込みに失敗しました (${r.status})`);
    err.status = r.status;
    // 2026-12-07 連続スイープ 2141 #3: サーバー側の error 文言も付ける。
    // ブロック 403 と却下 403 を画面で区別するため (fetcher が本文を捨てると
    // どちらも「ブロック中のため表示できません」になってしまう)。
    const data = await r.json().catch(() => ({}));
    if (typeof (data as any)?.error === "string") err.serverError = (data as any).error;
    throw err;
  }
  return r.json();
};
const GROUP_WINDOW_MS = 5 * 60 * 1000;

// 2026-12-09 日次 #7: 転送モーダルは開くときだけ読み込む（チャンネル画面と同じ方式）。
const ForwardMessageModal = dynamic(() => import("@/components/ForwardMessageModal"), { ssr: false });

// 2026-11-24 軽量化: リアクション受信の差分更新。ペイロードは
// pushDmReaction と同じ { messageId, emoji, reacted, userId }。
// チャンネル画面の applyChannelReaction と同じ方式で、該当メッセージの
// reactions だけを書き換える (全件再取得しない)。DM の reactions は
// API が生の { userId, emoji }[] で返すためこの形で扱える。
// 楽観更新とソケット受信の二重適用でも同じ結果になる (冪等)。
function applyDmReaction(list: any[], data: any): any[] {
  if (!Array.isArray(list) || !data?.messageId || !data?.emoji || !data?.userId) return list;
  return list.map((m) => {
    if (m.id !== data.messageId) return m;
    const reactions = Array.isArray(m.reactions) ? [...m.reactions] : [];
    const idx = reactions.findIndex((r: any) => r.userId === data.userId && r.emoji === data.emoji);
    if (data.reacted) {
      if (idx === -1) reactions.push({ userId: data.userId, emoji: data.emoji });
    } else if (idx !== -1) {
      reactions.splice(idx, 1);
    }
    return { ...m, reactions };
  });
}

// 2026-12-10 連続スイープ 0541 #9 [Low]: 会話内検索の結果ラベル。
// #voice 付き添付はボイスメッセージ（従来は添付つき結果を一律「画像」と
// 表示していたため、ボイスがヒットしても「画像」と出ていた）。
function searchResultAttachmentLabel(r: any): string {
  const urls: any[] = [...(Array.isArray(r?.images) ? r.images : []), ...(r?.imageUrl ? [r.imageUrl] : [])];
  if (urls.some((u) => typeof u === "string" && u.includes("#voice"))) return "ボイスメッセージ";
  // 2026-12-13 連続スイープ 2341 #60: 動画・音声・ファイルも一律
  // 「画像」にせず種別で出し分ける (グループ検索と同じ優先順)。
  const kinds = new Set(urls.filter((u) => typeof u === "string").map((u) => getAttachmentKind(u)));
  if (kinds.has("video")) return "動画";
  if (kinds.has("audio")) return "音声";
  if (kinds.has("image")) return "画像";
  if (kinds.has("file")) return "ファイル";
  return "画像";
}

export default function DMChatPage() {
  const params = useParams();
  const otherId = params?.userId as string;
  const { data: session } = useSession();
  const meId = (session?.user as any)?.id;
  const meName = session?.user?.name || "";

  const { data: messages, error: messagesLoadError, mutate, isValidating } = useSWR(otherId ? `/api/dm/${otherId}` : null, fetcher, {
    // Socket.IOを即時更新の主経路にし、HTTPは取りこぼし対策として
    // 表示中だけ30秒間隔で補完する。非表示タブではSWR自体が再検証しない。
    // 再接続時・フォーカス復帰時も mutate するため、常時10秒ポーリングは不要。
    refreshInterval: 30000,
    refreshWhenHidden: false,
    refreshWhenOffline: false,
    revalidateOnFocus: true,
  });
  // 2026-11-22 05:41 #1: 消えるメッセージは開いたままの画面でも期限で消す。
  // サーバーは取得時にしか期限切れを除外しない (notExpiredWhere) ため、
  // 描画側で expiresAt を見て除外し、次に期限が来る時刻までの setTimeout
  // 1 本で nowMs を進める (L-2: 1秒ごとの全体再描画はやめる)。期限が来たら
  // その時刻ちょうどに消える。SWR の refreshInterval も 30秒にし、削除・編集の
  // 取りこぼしも拾う。
  const [nowMs, setNowMs] = useState(() => Date.now());
  const isExpired = useCallback((m: any) => !!m?.expiresAt && new Date(m.expiresAt).getTime() <= nowMs, [nowMs]);
  // I-2: タッチ端末ではホバーが無いため、タップした行だけ操作バーを出す
  // (チャンネル画面の activeActionsId / actions-tapped と同型)。
  const [activeActionsId, setActiveActionsId] = useState<string | null>(null);
  // 403 等で {error} が返った場合（ブロック関係）は一覧を空にして案内を出す。
  const safeMessages = Array.isArray(messages) ? messages : [];
  const messagesError = !Array.isArray(messages) && (messages as any)?.error ? String((messages as any).error) : null;
  // 2026-11-26 0541 #4 [Low]: ブロック時は履歴 GET が 403 になるが、上の
  // fetcher は !ok で throw するため SWR の messages は undefined になり
  // messagesError は立たない（live の信号は messagesLoadError.status===403）。
  // 200 + {error} の経路と throw 経路の両方で通話ログも隠す。通話ログ GET
  // 自体にブロック確認が無い（daily 2026-11-25 #8 の API 角度）ため、画面側
  // で抑制する。403 以外の失敗（通信障害等）では隠さない。
  const messagesBlocked = !!messagesError || (messagesLoadError as any)?.status === 403;
  // 2026-12-07 連続スイープ 2141 #3: 403 の理由で却下とブロックを分ける。
  // 却下 403 は「メッセージ申請が却下されたため表示できません」、
  // ブロック 403 は「ブロック関係のため表示できません」、
  // 承認待ち 403 は「メッセージ申請の承認が必要です」。
  // どれも履歴は読めないため messagesBlocked はそのまま使う。
  const messagesErrorText = messagesError || (messagesLoadError as any)?.serverError || "";
  const messagesDeclined = messagesErrorText.includes("却下");
  // 2026-12-13 1341 #3: 取り消し 403 は却下・ブロックと分けて表示する。
  const messagesCancelled = messagesErrorText.includes("取り消され");
  const messagesPendingApproval = messagesErrorText.includes("承認が必要");
  const blockedDisplayText = messagesCancelled
    ? "メッセージ申請が取り消されたため表示できません"
    : messagesDeclined
      ? "メッセージ申請が却下されたため表示できません"
      : messagesPendingApproval
      ? "メッセージ申請の承認が必要です"
      : "ブロック中のため表示できません";
  // 2026-11-29 2141 #12 [Low] 画面側: 存在しないユーザー ID の DM は履歴 GET が
  // 404 { error: "ユーザーが見つかりません" } を返す（D班・サーバー側）。
  // fetcher が !ok で throw するため SWR の error になる。404 時は汎用の
  // 「読み込みに失敗しました」＋再試行ではなく「ユーザーが見つかりません」を出し、
  // コンポーザー・通話ボタン等を無効化する。
  const userNotFound = (messagesLoadError as any)?.status === 404;
  const { data: conversations } = useSWR("/api/dm", fetcher);
  const { data: targetUser } = useSWR(otherId ? `/api/users/id/${otherId}` : null, fetcher);
  const { data: dmRequest, mutate: mutateDmRequest } = useSWR(otherId ? `/api/dm/${otherId}/request` : null, fetcher);
  // 通知レベル (B-26)。グループ DM のベルと同じ考え方。
  const { data: notif, mutate: mutateNotif } = useSWR(otherId ? `/api/dm/${otherId}/notifications` : null, fetcher);
  const notifyLevel = notif?.level ?? "all";
  // 2026-12-14 連続スイープ 1341 次点: 通知レベルも privacy と
  // 同じく loaded ガードを付ける。従来はロード前に "all" と見え、
  // そのまま変更するとサーバー値を上書きできた。
  const notifyLoaded = notif !== undefined;
  const [showNotifMenu, setShowNotifMenu] = useState(false);
  const NOTIFY_OPTIONS: { value: "all" | "none"; label: string }[] = [
    { value: "all", label: "すべて通知" },
    { value: "none", label: "通知しない" },
  ];
  const setNotifyLevel = async (level: "all" | "none") => {
    if (!notifyLoaded) return;
    mutateNotif({ level }, { revalidate: false });
    setShowNotifMenu(false);
    try {
      const res = await fetch(`/api/dm/${otherId}/notifications`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ level }),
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

  // プライバシー設定 (消えるメッセージ + スクショ防止)。サーバー側
  // (/api/dm/[userId]/privacy) と { disappearSeconds, screenshotProtection } で共有する。
  // 2026-12-14 連続スイープ 2141 #22: 相手がスクショ防止を有効化しても
  // 開いている画面に反映されなかった。privacy POST にソケット通知が
  // 無いため、短い間隔で再取得して相手側の変更を拾う
  // (GET は 30回/分制限のため 10 秒間隔 = 6回/分に収める)。
  const { data: privacy, mutate: mutatePrivacy } = useSWR(otherId ? `/api/dm/${otherId}/privacy` : null, fetcher, { refreshInterval: 10000 });
  const disappearSeconds: number = privacy?.disappearSeconds ?? 0;
  // 2026-12-14 連続スイープ 1341 #6: screenshotProtection は
  // 両方向 OR (有効化した相手の画面でも効く)。トグルは自分の
  // 設定値 ownScreenshotProtection で表示・切り替える。
  const screenshotProtection: boolean = !!privacy?.screenshotProtection;
  const ownScreenshotProtection: boolean = !!privacy?.ownScreenshotProtection;
  const partnerScreenshotProtection: boolean = !!privacy?.partnerScreenshotProtection;
  // 2026-11-29 2141 #5 [Med-Low]: ロード前は privacy が undefined で
  // disappearSeconds / screenshotProtection が両方デフォルト (0 / false) に
  // 見える。読み込み前に片方だけ変えると、もう片方がサーバー値ではなく
  // デフォルトで POST されて上書きされる。SWR のロード完了まで設定 UI を
  // 無効化し、savePrivacy でもガードする (サーバー側は部分更新を受け付ける
  // ことを確認済みだが、仕様変更に依存しない方式を選ぶ)。
  const privacyLoaded = privacy !== undefined;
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
    // 2026-11-29 2141 #5: ロード完了前は next がデフォルト値で組み立てられて
    // もう片方を上書きするため、保存しない (UI 側でも無効化しているが二重の防壁)。
    if (!privacyLoaded) return;
    const next = { disappearSeconds, screenshotProtection: ownScreenshotProtection, ...patch };
    mutatePrivacy(
      {
        ...privacy,
        ...next,
        ownScreenshotProtection: next.screenshotProtection,
        partnerScreenshotProtection,
        screenshotProtection: next.screenshotProtection || partnerScreenshotProtection,
      },
      { revalidate: false }
    );
    // 2026-11-19 13:41 #8: 失敗時は楽観更新をサーバー値へ戻し、無言にしない
    // (隣の setNotifyLevel と同じ方式)。
    try {
      // 2026-12-16 連続スイープ 2141 #24: POST は変更項目 (patch)
      // だけ送る。従来は両項目を手元の古い値で送っていたため、
      // 他タブで変えたもう片方を巻き戻した (サーバーは部分更新対応)。
      // 楽観更新の next は表示用にだけ使う。
      const res = await fetch(`/api/dm/${otherId}/privacy`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch),
      });
      if (res.ok) {
        // サーバー確定値 (他タブの変更を含む) で表示を揃える。
        const data = await res.json().catch(() => null);
        if (data && typeof data === "object") mutatePrivacy(data, { revalidate: false });
      } else {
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
  const isIncomingPending = dmRequest?.status === "pending" && dmRequest?.direction === "incoming";
  const isOutgoingPending = dmRequest?.status === "pending" && dmRequest?.direction === "outgoing";
  // 2026-12-13 連続スイープ 2141 #22: 取消・却下クールダウン中は
  // 送信しても相手に表示されず、再申請・承認後も hiddenBeforeAt の
  // 内側に入って出ない (dmRequests.ts)。バナーが pending のみで
  // 無言だったため「届いたつもり」になった。outgoing の
  // cancelled / declined でも警告バナーを出す。
  const isOutgoingCancelled = dmRequest?.status === "cancelled" && dmRequest?.direction === "outgoing";
  const isOutgoingDeclined = dmRequest?.status === "declined" && dmRequest?.direction === "outgoing";
  // 2026-12-16 日次 次点: 承認→削除連打ガード (一覧側と同型)。
  const respondingRequestRef = useRef(false);
  const [respondingRequest, setRespondingRequest] = useState(false);
  const respondRequest = async (action: "accept" | "decline") => {
    if (respondingRequestRef.current) return;
    respondingRequestRef.current = true;
    setRespondingRequest(true);
    // 2026-11-17 13:41 #3: 失敗時に無言にしない (一覧側と同じ)。
    const notifyFailed = () => {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "申請の処理に失敗しました", kind: "discord" } }));
    };
    try {
      const res = await fetch("/api/dm/requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fromUserId: otherId, action }),
      });
      if (res.ok) {
        mutateDmRequest();
        // 2026-11-23 1341 #6: 承認時にメッセージ一覧も再取得する。従来は
        // mutateDmRequest() だけで、承認前は履歴 GET が 403 で messages が
        // 未定義のままだったため、承認直後に最大30秒 (SWR の再取得間隔)
        // 「会話を始めよう」の空表示になった (一覧側は mutate() も呼んでいた)。
        mutate();
      } else notifyFailed();
    } catch {
      notifyFailed();
    } finally {
      respondingRequestRef.current = false;
      setRespondingRequest(false);
    }
  };
  // 2026-12-16 日次 #12: 申請バナーから直接ブロックできるようにする。
  const blockPartner = async () => {
    const username = partnerUser?.username;
    if (!username) return;
    if (!window.confirm(`${partnerUser?.displayName || username}をブロックしますか?`)) return;
    try {
      const res = await fetch(`/api/users/${encodeURIComponent(username)}/block`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "block" }),
      });
      if (!res.ok) throw new Error("block failed");
      mutate(); mutateDmRequest();
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "ブロックしました", kind: "discord" } }));
    } catch {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "ブロックに失敗しました", kind: "discord" } }));
    }
  };
  // 2026-12-10 連続スイープ 1341 #4: 自分が送った pending 申請を取り消す。
  // 成功したら dmRequest を再取得して「承認待ちです」バナーを即時消す。
  const cancelRequest = async () => {
    const notifyFailed = () => {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "申請の取り消しに失敗しました", kind: "discord" } }));
    };
    try {
      const res = await fetch("/api/dm/requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ toUserId: otherId, action: "cancel" }),
      });
      if (res.ok) {
        mutateDmRequest();
        mutate();
      } else notifyFailed();
    } catch {
      notifyFailed();
    }
  };
  const { data: meData } = useSWR(session?.user ? "/api/me" : null, fetcher);
  const { data: callLogs, mutate: mutateCallLogs } = useSWR(otherId ? `/api/dm/${otherId}/call` : null, fetcher, { refreshInterval: 60000 });
  // API エラー時 ({error}) は配列ではないため、そのまま .find / .map すると
  // クラッシュする。セッション切れ後の再取得で全画面エラーにならないようガードする。
  const partner = (Array.isArray(conversations) ? conversations : []).find((c: any) => c.partner.id === otherId)?.partner;
  const partnerUser = partner || targetUser;
  // 2026-11-24 1341 #2: 通話はフレンド同士のみ (API が非フレンドに 403)。
  // フレンド確認済みの非フレンドには通話ボタンを無効化し、死にボタンにしない。
  // 確認前・失敗時は従来どおり表示し、API の 403 が最終ゲートになる。
  // DM承認済みペアを通話可にする案は、通話ポリシーの変更 (call route の
  // サーバー側ゲート変更) が要るため採らない。今回は許可ファイル2件のみの
  // 範囲で、表示側の無効化で対応する。
  const { data: friendCheck } = useSWR(
    partnerUser?.username ? `/api/friends/check/${encodeURIComponent(partnerUser.username)}` : null,
    fetcher
  );
  const callDisabled = friendCheck?.friend === false;
  const partnerPresence = usePresenceStatus(otherId ? [otherId] : []);

  const [text, setText] = useState("");
  const [images, setImages] = useState<string[]>([]);
  // 2026-12-13 連続スイープ 0541 #11: 画像アップロード飛行中は送信を止める
  // (完了前に送ると添付なしで送信され、完了分が次の添付に残る)。
  const [uploadingImages, setUploadingImages] = useState(false);
  // 2026-12-13 連続スイープ 0541 #10: 下書きは相手ごとに保存・復元する。
  // 従来は切替リセットが text だけ消しておらず、A 宛ての下書きが B の
  // 入力欄に残って誤送信できた。切替 effect で旧相手分を退避し、
  // 切替先の保存分 (無ければ空) を復元する。
  const draftsRef = useRef<Map<string, string>>(new Map());
  const textRef = useRef("");
  textRef.current = text;
  const draftOtherIdRef = useRef<string | undefined>(otherId);
  useEffect(() => {
    if (draftOtherIdRef.current === otherId) return;
    const prevId = draftOtherIdRef.current;
    if (prevId) {
      if (textRef.current) draftsRef.current.set(prevId, textRef.current);
      else draftsRef.current.delete(prevId);
    }
    draftOtherIdRef.current = otherId;
    // 初回に otherId が未確定→確定しただけの遷移では入力を消さない。
    if (prevId !== undefined) setText(otherId ? draftsRef.current.get(otherId) ?? "" : "");
  }, [otherId]);
  // 再読み込みしても下書きを残す。DMの平文なのでタブを閉じると消える sessionStorage を使う。
  // 復元を保存より先に宣言すること (初回の空文字で消す前に読み出す)。
  const draftMeId = (session?.user as any)?.id as string | undefined;
  useEffect(() => {
    if (!draftMeId || !otherId) return;
    try {
      const saved = sessionStorage.getItem(`dm-draft:${draftMeId}:${otherId}`);
      if (saved) setText((prev) => prev || saved);
    } catch {}
  }, [draftMeId, otherId]);
  useEffect(() => {
    const to = draftOtherIdRef.current;
    if (!draftMeId || !to) return;
    try {
      const key = `dm-draft:${draftMeId}:${to}`;
      if (text) sessionStorage.setItem(key, text);
      else sessionStorage.removeItem(key);
    } catch {}
  }, [text, draftMeId]);
  const [showGif, setShowGif] = useState(false);

  // GIF ピッカーで選んだ GIF を画像添付として追加する（最大4件）。
  // 2026-12-09 日次 #11: 上限到達時は画像追加と同じトーストで知らせる。
  // 従来は無言で捨てていたため、選んだつもりのGIFが送られないままになった。
  const addGif = (gif: { url: string; title: string }) => {
    if (images.length >= 4) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "画像は4枚までです。1件は追加しませんでした", kind: "discord" } }));
      setShowGif(false);
      return;
    }
    setImages([...images, gif.url]);
    setShowGif(false);
  };
  // 2026-12-09 日次 #11: ボイス録音の完了時も上限到達時はトーストで知らせる。
  // 従来は .slice(0, 4) で無言切り捨てしていたため、録音した音声が送られないままになった。
  const addRecorded = (url: string) => {
    if (images.length >= 4) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "画像は4枚までです。1件は追加しませんでした", kind: "discord" } }));
      return;
    }
    setImages((current) => [...current, url].slice(0, 4));
  };
  const [typing, setTyping] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const editTextRef = useRef("");
  editTextRef.current = editText;
  // 2026-12-13 連続スイープ 0541 #29: 編集保存の送信中ガード。
  const [savingEdit, setSavingEdit] = useState(false);
  const savingEditRef = useRef(false);
  // 2026-12-09 日次 #7: 転送モーダルに渡すメッセージ（null で閉じる）。
  const [forwardMessage, setForwardMessage] = useState<any>(null);
  const [replyTo, setReplyTo] = useState<any | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const messagesViewportRef = useRef<HTMLDivElement>(null);
  // リアクション連打ガード: 同じメッセージ+絵文字への送信中は2回目を送らない。
  const reactingRef = useRef<Set<string>>(new Set());
  // 2026-12-08 0541 #6: 削除の二重送信ガード (reactingRef と同型)。
  const deletingRef = useRef<Set<string>>(new Set());
  // 送信中ガード: Enter 連打で同じメッセージを 2 通送らない (投稿コンポーザーと同じ方式)。
  const sendingRef = useRef(false);
  // 2026-12-15 連続スイープ 0541 DM #5: 冪等キー。応答喪失時の
  // 再送で同じ内容なら同じキーを使い、二重送信を防ぐ。内容が
  // 変わったら新しいキーにする。成功したら破棄する。
  // 2026-12-16 連続スイープ 2141 #23: 1スロットだと別会話への
  // 送信で上書きされ、応答喪失→別会話送信→同文再送で二重送信に
  // なった。署名 (相手・本文・添付・返信先) ごとの Map にする
  // (失敗分の蓄積を避けるため上限20件で古い順に捨てる)。
  const pendingClientMessageRef = useRef<Map<string, string>>(new Map());
  // 2026-11-24 1341 #5: 送信世代カウンタ。送信成功で進め、録音開始時の世代と
  // 違えばその録音のアップロード完了 (onRecorded) を破棄する。送信後に完了した
  // アップロードが次のメッセージの添付として残るのを防ぐ。
  const sendGenerationRef = useRef(0);
  // 通話開始中ガード: 通話ボタンの連打で DMCallLog が 2 件できないようにする。
  const callingRef = useRef(false);
  const didRestoreScrollRef = useRef(false);
  const wasNearBottomRef = useRef(true);
  // 新着ピル用 (チャンネル画面と同じ仕組み): 最下部から離れている間に届いた
  // 相手からの新着件数と、最下部付近かどうかの表示用 state。
  const [newMessageCount, setNewMessageCount] = useState(0);
  const [isNearBottom, setIsNearBottom] = useState(true);
  const [replyHighlightId, setReplyHighlightId] = useState<string | null>(null);
  // 過去メッセージの読み込み（#10）: 初回は最新50件だけ取り、ボタンを押すたびに
  // さらに古い50件を olderMessages にためる。SWR の再検証は最新50件だけを
  // 返すため、olderMessages を分離しておかないと読み込んだ過去分が消える。
  const [olderMessages, setOlderMessages] = useState<any[]>([]);
  // L-2: 次に期限が来る時刻までの setTimeout 1 本だけを張る。期限付き
  // メッセージが無ければタイマーは走らない。期限が来たら nowMs を進め、
  // isExpired がその行だけ描画から外し、次の期限へ張り直す。
  const nextExpiryMs = useMemo(() => {
    let next = Infinity;
    for (const m of [...safeMessages, ...olderMessages]) {
      const t = m?.expiresAt ? new Date(m.expiresAt).getTime() : NaN;
      if (Number.isFinite(t) && t > nowMs && t < next) next = t;
    }
    return next === Infinity ? null : next;
  }, [safeMessages, olderMessages, nowMs]);
  useEffect(() => {
    if (nextExpiryMs == null) return;
    const t = window.setTimeout(() => setNowMs(Date.now()), Math.max(0, nextExpiryMs - Date.now()));
    return () => window.clearTimeout(t);
  }, [nextExpiryMs]);
  // 2026-12-14 連続スイープ 1341 #15: 返信先が期限切れになったら
  // バナーを解除する (送信のたびに「返信先が見つかりません」に
  // なるのを防ぐ)。期限タイマーは replyTo 分も含めて張る。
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
  const [hasMoreHistory, setHasMoreHistory] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  // 2026-12-13 連続スイープ 0541 #12: 「過去読み込みで末尾まで読み切った」
  // 状態。最新窓が上限件数に戻ったとき hasMore を true へ戻すが、
  // 読み切り済みの会話では戻さない (区別しないと読み切り後も
  // 「さらに古い」ボタンが復活する)。
  const historyExhaustedRef = useRef(false);
  // 2026-11-26 1341 #5: 通話履歴のページング用。最新 30 件は SWR の
  // callLogs、それより古い分を olderCallLogs にためる（メッセージの
  // olderMessages と同じ分離方式。SWR の再取得で古い分が消えないようにする）。
  const [olderCallLogs, setOlderCallLogs] = useState<any[]>([]);
  const [hasMoreCalls, setHasMoreCalls] = useState(true);
  const [loadingMoreCalls, setLoadingMoreCalls] = useState(false);
  const callsExhaustedRef = useRef(false);
  // 2026-11-26 0541 #5: 返信ジャンプでできた未読込ギャップ（around 窓の最新
  // と最新 50 件の最古の間）。boundary は最新 50 件の最古メッセージ。
  const [historyGap, setHistoryGap] = useState<{ boundaryId: string; boundaryCreatedAt: string; targetIds?: string[] } | null>(null);
  const [fillingGap, setFillingGap] = useState(false);
  const fillingGapRef = useRef(false);
  // 2026-11-26 0541 #8: refreshOlderMessages から最新のコピーを読むための
  // ref（useCallback の依存を otherId だけにするため）。下の effect で同期する。
  const olderMessagesRef = useRef<any[]>([]);
  const safeMessagesRef = useRef<any[]>([]);
  // 2026-12-14 連続スイープ 1341 #14: refresh 中にソケットで
  // 削除・編集された行を墓石・編集版として記録し、古い
  // スナップショット着弾で復活・巻き戻ししないようにする。
  const deletedMessageIdsRef = useRef<Set<string>>(new Set());
  const editedMessagesRef = useRef<Map<string, any>>(new Map());
  // 2026-12-14 連続スイープ 2141 #18: 自分の編集は
  // {id, content, editedAt} の部分オブジェクトで記録されるため、
  // editedMessagesRef の値で行を丸ごと置換すると senderId・
  // createdAt・images・reactions が消えて表示・並びが崩れた
  // (グループ版 #6 と同じ)。反映は content・editedAt だけの
  // 選択マージに統一する。
  const mergeEditedMessage = (m: any) => {
    const edited = editedMessagesRef.current.get(m.id);
    if (!edited || !("content" in edited)) return m;
    const editedAt = edited.editedAt ? new Date(edited.editedAt).getTime() : 0;
    const baseAt = m.editedAt ? new Date(m.editedAt).getTime() : 0;
    if (editedAt < baseAt) return m;
    return { ...m, content: edited.content, editedAt: edited.editedAt };
  };
  const lastOlderRefreshRef = useRef(0);
  // 2026-12-10 連続スイープ 0541 #1 [Med-Low]: 通話ログ版の再検証用 ref。
  // callLogs は新しい順（desc）のため窓の最古は末尾ではなく startedAt
  // 最小の行で見る。lastWindowOldestIdRef は SWR 再取得で窓が滑った
  // ことの検出用（変わらなければギャップは生え得ない）。
  const olderCallLogsRef = useRef<any[]>([]);
  const safeCallLogsRef = useRef<any[]>([]);
  const lastOlderCallRefreshRef = useRef(0);
  const lastWindowOldestIdRef = useRef<string | null>(null);
  const lastCallWindowOldestIdRef = useRef<string | null>(null);
  useEffect(() => { olderMessagesRef.current = olderMessages; }, [olderMessages]);
  useEffect(() => { safeMessagesRef.current = safeMessages; }, [safeMessages]);
  useEffect(() => { olderCallLogsRef.current = olderCallLogs; }, [olderCallLogs]);
  useEffect(() => { safeCallLogsRef.current = Array.isArray(callLogs) ? callLogs : []; }, [callLogs]);
  const lastOtherIdRef = useRef<string | null>(null);
  // 2026-12-14 連続スイープ 1341 #17: ポーリング新着の検出用。
  // ソケットで受けた分は onNew が既知として記録し、二重に
  // ピル加算・既読化しない。
  const knownMessageIdsRef = useRef<Set<string>>(new Set());
  const knownMessagesForRef = useRef<string | null>(null);
  // 2026-12-12 連続スイープ 2141 DM #9: 非同期取得の応答時に「まだ同じ
  // 会話か」を照合するための現在値。クロージャの otherId は開始時点の
  // 値のままなので、描画ごとに ref へ写して比較する。
  const currentOtherIdRef = useRef(otherId);
  currentOtherIdRef.current = otherId;
  // 2026-12-13 連続スイープ 0541 #11: アップロード完了時の添付追加を
  // 開始した会話にだけ反映する。key={otherId} で再マウントしても
  // 飛行中の Promise は止まらず、親の setImages を呼んで切替先の
  // 添付に入ってしまうため、開始時点の otherId を捕捉した
  // ラッパーで完了時の追加を破棄する。アップロード中表示も同じく
  // 旧会話の完了通知で切替先の状態を消さない。
  const guardedSetImages = (updater: string[] | ((prev: string[]) => string[])) => {
    if (currentOtherIdRef.current !== otherId) return;
    if (typeof updater === "function") setImages(updater);
    else setImages(updater);
  };
  // 2026-12-16 日次 #11: ペースト/ドロップ添付。完了時の追加は
  // guardedSetImages で開始した会話にだけ反映する。
  const pasteUploadingRef = useRef(false);
  const handlePasteFiles = async (files: File[]) => {
    if (pasteUploadingRef.current) return;
    pasteUploadingRef.current = true;
    handleUploadingChange(true);
    try {
      const urls = await uploadPastedFiles(files, "dm", 4 - images.length);
      if (urls.length > 0) guardedSetImages((prev) => [...prev, ...urls].slice(0, 4));
    } finally {
      pasteUploadingRef.current = false;
      handleUploadingChange(false);
    }
  };
  const handleUploadingChange = (uploading: boolean) => {
    if (currentOtherIdRef.current !== otherId) return;
    setUploadingImages(uploading);
  };
  // 入力中表示の消去タイマー (新しい typing が来たら前のタイマーを消す) と
  // 送信側のスロットル用 (チャンネルと同じ方式)。
  const typingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTypingEmitRef = useRef(0);
  // 2026-11-27 1341 #5 (B班): markRead の送信集約・再送用。サーバーは
  // 相手ごとに 10 回/分までのため、連投のたびに即送ると 429 で捨てられた。
  const markReadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const markReadRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const markReadPendingRef = useRef<string | null>(null);
  // 2026-11-23 RT-P1-4: active:false を送り済みかどうかの記録。
  // 空文字・送信・unmount で false を送るのは「入力中だった時」だけにする。
  const dmTypingActiveRef = useRef(false);

  // この会話の未読(メッセージ・不在着信)を既読にする。画面を開いた時、開いたまま新着を受けた時、
  // タブに戻った時に呼ぶ。サーバーが自分の全端末へ unread:changed を送り、赤バッジが消える。
  // (以前は開いたまま届いたメッセージや不在着信が既読にならず、バッジが残り続けていた)
  // 「ここから新着」の境界。画面を開いた時点で未読だった最初のメッセージを覚えておく。
  // サーバー確定の最初のレスポンスでのみ判定する(キャッシュの古い既読状態では判定しない)。
  const [firstUnreadId, setFirstUnreadId] = useState<string | null>(null);
  const unreadCapturedFor = useRef<string | null>(null);
  useEffect(() => {
    if (unreadCapturedFor.current !== otherId) {
      unreadCapturedFor.current = null;
      setFirstUnreadId(null);
      setOlderMessages([]);
      setHasMoreHistory(true);
      historyExhaustedRef.current = false;
      setLoadingMore(false);
      setHistoryGap(null);
      setFillingGap(false);
      fillingGapRef.current = false;
      setNewMessageCount(0);
      setIsNearBottom(true);
      wasNearBottomRef.current = true;
      // 2026-11-26 1341 #7 (DM側): 会話切替時に添付を残さない。送信時
      // (:690) のクリアだけでは、添付したまま別会話へ移ると画像・ボイスが
      // 残り、誤送信できた。通話ログのページング用 state も一緒に初期化する。
      setImages([]);
      // 2026-12-13 連続スイープ 0541 #11/#23: アップロード中表示と
      // 相手の「入力中...」表示も切替で消す。typing は従来リセット
      // 対象外で、cleanup はタイマー clear のみだったため切替先に
      // 永久に残った。
      setUploadingImages(false);
      setTyping(false);
      if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
      typingTimerRef.current = null;
      // 2026-12-04 1341 #4: 会話切替時に GIF／通知／プライバシーメニューも
      // 閉じる。開いたままだと切替先の画面に前の会話のメニューが残る。
      // 録音中のボイスは VoiceMessageRecorder の resetKey={otherId} で
      // 破棄する (録音を続けると停止時の音声が切替先の添付に入る)。
      setShowGif(false);
      setShowNotifMenu(false);
      setShowPrivacyMenu(false);
      // 2026-11-27 1341 #4 (B班): 会話切替時に返信先・編集中も残さない。
      // 従来は添付だけクリアしていたため、A への返信を選んだまま B を開くと
      // 返信バナーが残り、最初の送信が他ペアの replyToId で 400 になった。
      setReplyTo(null);
      deletedMessageIdsRef.current = new Set();
      editedMessagesRef.current = new Map();
      setEditingId(null);
      setEditText("");
      setForwardMessage(null);
      setOlderCallLogs([]);
      setHasMoreCalls(true);
      callsExhaustedRef.current = false;
      setLoadingMoreCalls(false);
    }
  }, [otherId]);
  useEffect(() => {
    if (!otherId || !Array.isArray(messages) || isValidating || unreadCapturedFor.current === otherId) return;
    unreadCapturedFor.current = otherId;
    const first = messages.find((m: any) => m.senderId === otherId && !m.read);
    setFirstUnreadId(first?.id ?? null);
  }, [messages, otherId, isValidating]);

  // 最新窓が 50 件未満で過去分も未読込なら、それ以上古いメッセージは無い。
  // 2026-12-13 連続スイープ 0541 #12: 逆に窓が 50 件に戻ったら
  // (49 件の会話を開いたまま連投で窓が滑り最古が窓外へ出た場合)
  // hasMore を true へ戻す。従来は一度 false になると切替まで戻らず、
  // 過去分に届かなかった。読み切り済み (historyExhaustedRef) は戻さない。
  useEffect(() => {
    if (!Array.isArray(messages)) return;
    if (messages.length >= 50) {
      if (!historyExhaustedRef.current) setHasMoreHistory(true);
    } else if (olderMessages.length === 0) {
      setHasMoreHistory(false);
    }
  }, [messages, olderMessages.length]);

  // 2026-11-26 1341 #5: 通話ログも同じ (30 件未満なら古い通話は無い)。
  // #12: 窓が 30 件に戻ったら true へ戻す (読み切り済みは除く)。
  useEffect(() => {
    if (!Array.isArray(callLogs)) return;
    if (callLogs.length >= 30) {
      if (!callsExhaustedRef.current) setHasMoreCalls(true);
    } else if (olderCallLogs.length === 0) {
      setHasMoreCalls(false);
    }
  }, [callLogs, olderCallLogs.length]);

  // さらに古いメッセージを読み込む。追加した分だけスクロール位置を補正して、
  // 読んでいた場所が飛ばないようにする（チャンネル画面と同じ仕組み）。
  // 複合カーソル (createdAt, id) で辿る。境界の同一ミリ秒メッセージも
  // id で重複除去する（安全のため残す）。
  const loadMoreHistory = async () => {
    if (!safeMessages.length || loadingMore || !hasMoreHistory) return;
    // 2026-12-12 連続スイープ 2141 DM #9: 取得中に会話を切り替えたら
    // 前の相手の履歴を切替先へ混ぜない。応答・失敗・後始末すべてで
    // 開始時の相手と現在の相手が一致するときだけ反映する。
    const targetOtherId = otherId;
    const stillCurrent = () => currentOtherIdRef.current === targetOtherId;
    setLoadingMore(true);
    const viewport = messagesViewportRef.current;
    const prevHeight = viewport?.scrollHeight || 0;
    const prevTop = viewport?.scrollTop || 0;
    try {
      const merged = [...olderMessages, ...safeMessages];
      const oldest = merged[0];
      const older = await fetcher(`/api/dm/${targetOtherId}?before=${encodeURIComponent(oldest.createdAt)}&beforeId=${encodeURIComponent(oldest.id)}`);
      if (!stillCurrent()) return;
      // 非配列レスポンス（{error} 等）も失敗としてトーストを出す。
      // 無言で return しない（グループ版と同じ）。
      if (!Array.isArray(older)) {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "過去メッセージの読み込みに失敗しました", kind: "discord" } }));
        return;
      }
      if (older.length < 50) { setHasMoreHistory(false); historyExhaustedRef.current = true; }
      if (older.length === 0) return;
      const prevIds = new Set(merged.map((m: any) => m.id));
      const fresh = older
        .filter((m: any) => !prevIds.has(m.id) && !deletedMessageIdsRef.current.has(m.id))
        .map((m: any) => mergeEditedMessage(m));
      if (fresh.length === 0) return;
      setOlderMessages((prev) => [...fresh, ...prev]);
      requestAnimationFrame(() => {
        if (stillCurrent() && viewport) viewport.scrollTop = prevTop + (viewport.scrollHeight - prevHeight);
      });
    } catch {
      // fetcher の throw（通信失敗・!ok）を未処理の rejection にせず、
      // 失敗をトーストで知らせる（グループ版と同じ）。切替後の失敗は
      // 切替先の画面に出さない。
      if (stillCurrent()) {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "過去メッセージの読み込みに失敗しました", kind: "discord" } }));
      }
    } finally {
      // 切替先で始めた読み込みの表示を消さない。
      if (stillCurrent()) setLoadingMore(false);
    }
  };

  // 2026-11-26 1341 #5: さらに古い通話ログを読み込む。メッセージの
  // loadMoreHistory と同じ複合カーソル (startedAt, id) で辿る。返りが
  // 30 件未満なら履歴は尽きたものとする。
  const loadMoreCalls = async () => {
    if (!otherId || loadingMoreCalls || !hasMoreCalls) return;
    // 2026-12-12 連続スイープ 2141 DM #9: loadMoreHistory と同じく、
    // 取得中に会話を切り替えたら前の相手の通話ログを混ぜない。
    const targetOtherId = otherId;
    const stillCurrent = () => currentOtherIdRef.current === targetOtherId;
    const merged = [...olderCallLogs, ...(Array.isArray(callLogs) ? callLogs : [])];
    if (!merged.length) return;
    const oldest = merged.reduce((a: any, b: any) => (new Date(a.startedAt).getTime() <= new Date(b.startedAt).getTime() ? a : b));
    setLoadingMoreCalls(true);
    try {
      const older = await fetcher(`/api/dm/${targetOtherId}/call?before=${encodeURIComponent(oldest.startedAt)}&beforeId=${encodeURIComponent(oldest.id)}`);
      if (!stillCurrent()) return;
      if (!Array.isArray(older)) {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "古い通話の読み込みに失敗しました", kind: "discord" } }));
        return;
      }
      if (older.length < 30) { setHasMoreCalls(false); callsExhaustedRef.current = true; }
      if (older.length === 0) return;
      const prevIds = new Set(merged.map((c: any) => c.id));
      const fresh = older.filter((c: any) => !prevIds.has(c.id));
      if (fresh.length === 0) return;
      setOlderCallLogs((prev) => [...fresh, ...prev]);
    } catch {
      if (stillCurrent()) {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "古い通話の読み込みに失敗しました", kind: "discord" } }));
      }
    } finally {
      if (stillCurrent()) setLoadingMoreCalls(false);
    }
  };

  // 2026-11-26 0541 #5 [Low]: 返信ジャンプのギャップ埋め。jumpToReply の
  // around 窓（前後 25 件）と最新 50 件の間に未読込の区間ができると、
  // loadMoreHistory は merged[0] より前しか読まないため、その区間は二度と
  // 表示されなかった。最新 50 件の最古（boundary）を起点に before ページン
  // グで新しい方から埋め、既知のメッセージ（around 窓）に当たるか履歴が尽
  // きたら完了とする。失敗・20 ページ上限到達時は historyGap を残し、手動
  // ボタンで再試行できる。ギャップが閉じたら true、残ったら false を返す。
  const fillHistoryGap = async (boundary: { id: string; createdAt: string }, knownIds: Set<string>, targetIds?: Set<string>): Promise<boolean> => {
    if (fillingGapRef.current) return false;
    // 2026-12-13 1341 #7: 取得中に会話を切り替えたら、前の相手の
    // メッセージを切替先へ書かない (loadMoreHistory と同じガード)。
    const targetOtherId = otherId;
    const stillCurrent = () => currentOtherIdRef.current === targetOtherId;
    fillingGapRef.current = true;
    setFillingGap(true);
    try {
      let cursor = boundary;
      for (let page = 0; page < 20; page++) {
        let batch: any;
        try {
          batch = await fetcher(`/api/dm/${targetOtherId}?before=${encodeURIComponent(cursor.createdAt)}&beforeId=${encodeURIComponent(cursor.id)}`);
        } catch {
          if (stillCurrent()) {
            window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "間のメッセージの読み込みに失敗しました", kind: "discord" } }));
          }
          return false;
        }
        if (!stillCurrent()) return false;
        if (!Array.isArray(batch) || batch.length === 0) {
          setHasMoreHistory(false);
          historyExhaustedRef.current = true;
          setHistoryGap(null);
          return true;
        }
        const fresh = batch
          .filter((m: any) => !knownIds.has(m.id) && !deletedMessageIdsRef.current.has(m.id))
          .map((m: any) => mergeEditedMessage(m));
        // 2026-12-16 連続スイープ 0541 #17: 閉判定は around 窓 (targetIds)
        // 到達時のみ。既知バッチ (部分補填済み分) は通過させて更に遡る。
        const hitKnown = batch.some((m: any) => (targetIds ? targetIds.has(m.id) : knownIds.has(m.id)));
        if (fresh.length > 0) {
          setOlderMessages((prev: any[]) => {
            // 2026-12-13 連続スイープ 0541 #29: 重なった行は新しく
            // 取得したコピーを優先する (従来は古いコピーが残り
            // 編集・削除が反映されなかった)。
            const byId = new Map<string, any>();
            for (const m of prev) byId.set(m.id, m);
            for (const m of fresh) byId.set(m.id, m);
            const all = Array.from(byId.values());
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
      // #17: 境界を到達地点まで進め、手動再試行が同じ区間を繰り返さない。
      if (stillCurrent()) {
        setHistoryGap((prev) => (prev ? { ...prev, boundaryId: cursor.id, boundaryCreatedAt: cursor.createdAt } : prev));
      }
      return false;
    } finally {
      // 2026-12-13 1341 #7: 切替先で始めたギャップ埋めの表示・フラグを
      // 前の会話の完了で消さない。
      if (stillCurrent()) {
        fillingGapRef.current = false;
        setFillingGap(false);
      }
    }
  };

  // 2026-11-26 0541 #8 [Low]: 読み込み済みの古い履歴の再検証。SWR の 30 秒
  // リフレッシュは最新 50 件だけを再取得し、olderMessages はソケット断中の
  // 編集・削除・リアクションを拾わない。ソケット再接続／ウィンドウフォーカス
  // 時に、読み込み済みの古い範囲も before ページングで再取得し、範囲内のコ
  // ピーを最新版で置き換える（範囲内でサーバーに無くなったもの＝削除・期限
  // 切れは落とす。範囲外＝再取得の下限より古いものは未検証のため残す）。
  // 30 秒のスロットル付き。失敗時は無言で次回に譲る（バックグラウンドの再
  // 検証のためトーストは出さない）。
  const refreshOlderMessages = useCallback(async (opts?: { force?: boolean }) => {
    const older = olderMessagesRef.current;
    const latest = safeMessagesRef.current;
    if (!otherId || older.length === 0 || latest.length === 0) return;
    // 2026-12-10 連続スイープ 0541 #1: force は SWR 再取得での窓スライド
    // 検出からの呼び出し用で、30 秒スロットルを迂回する（再取得自体が
    // 30 秒間隔のため、連打にはならない）。
    if (!opts?.force && Date.now() - lastOlderRefreshRef.current < 30000) return;
    lastOlderRefreshRef.current = Date.now();
    // 2026-12-13 1341 #7: 開始時の相手を捕捉し、切替後は書かない。
    const targetOtherId = otherId;
    const stillCurrent = () => currentOtherIdRef.current === targetOtherId;
    const latestOldest = latest[0];
    const oldestLoadedId = older[0].id;
    const cmpMsg = (a: any, b: any) => {
      const d = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      return d !== 0 ? d : (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    };
    let cursor = { id: latestOldest.id, createdAt: latestOldest.createdAt };
    const fresh: any[] = [];
    // 2026-12-13 1341 #12: force (窓スライド) 時は境界の1ページだけ
    // 取得する。従来はスライドのたび読み込み済み全範囲 (最大20ページ)
    // を再取得し、履歴GETのレート制限 (30回/分) を使い切っていた。
    // 全範囲の再検証はフォーカス／再接続時の非 force 経路が担う。
    // 2026-12-13 連続スイープ 2141 #21: ただし窓が50件超スライド
    // すると1ページでは既知履歴に届かず、間に到達不能なギャップが
    // 残った。force 時も既知 ID を含むページに当たるまで辿る
    // (通常の小さいスライドは1ページ目で当たって終わるため、
    // レート制限への影響は従来通り。上限20ページ)。
    const maxPages = 20;
    const knownOlderIds = new Set(older.map((m: any) => m.id));
    try {
      for (let page = 0; page < maxPages; page++) {
        const batch = await fetcher(`/api/dm/${targetOtherId}?before=${encodeURIComponent(cursor.createdAt)}&beforeId=${encodeURIComponent(cursor.id)}`);
        if (!stillCurrent()) return;
        if (!Array.isArray(batch) || batch.length === 0) break;
        fresh.push(...batch);
        // #21: force 時は既知 ID に当たった時点でギャップが閉じた
        // ため打ち切る (全範囲の再検証は非 force 経路が担う)。
        if (opts?.force && batch.some((m: any) => knownOlderIds.has(m.id))) break;
        // 2026-12-13 連続スイープ 0541 #29: 既知 ID を含む最初の
        // バッチで打ち切ると、それより古い読み込み済み範囲の
        // 編集・削除が再検証されない。読み込み済みの最古に
        // 到達するまで (または履歴が尽きるまで) 辿る。
        if (batch.some((m: any) => m.id === oldestLoadedId)) break;
        if (batch.length < 50) break;
        cursor = { id: batch[0].id, createdAt: batch[0].createdAt };
      }
    } catch {
      return;
    }
    if (!stillCurrent() || fresh.length === 0) return;
    // #14: refresh 中の削除・編集を優先する (墓石マージ)。
    const liveFresh = fresh
      .filter((m: any) => !deletedMessageIdsRef.current.has(m.id))
      .map((m: any) => mergeEditedMessage(m));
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
      // ギャップ等で olderMessages に無かった再取得分も足す（#5 の埋めと同じ）。
      const keptIds = new Set(kept.map((m: any) => m.id));
      const extra = liveFresh.filter((m: any) => !keptIds.has(m.id));
      if (extra.length === 0 && kept.length === prev.length && kept.every((m, i) => m === prev[i])) return prev;
      const all = [...kept, ...extra];
      all.sort(cmpMsg);
      return all;
    });
  }, [otherId]);

  // 2026-12-10 連続スイープ 0541 #1 [Med-Low]: 通話ログ版の再検証。
  // メッセージと同じく SWR は最新 30 件だけを返すため、新着通話で窓が
  // 前へ滑ると olderCallLogs とのあいだにギャップができる。SWR 再取得で
  // 窓の最古が変わったときに最新 30 件の最古より前を再取得し、ギャップ
  // 分を olderCallLogs へ補完する（メッセージ側と同型。通話ログは
  // refreshOlderMessages が対象外だったため、従来はリロードまで戻ら
  // なかった）。call GET は新しい順（desc）を返すため、カーソルの
  // 更新はバッチの末尾（最古）で行う。
  const refreshOlderCallLogs = useCallback(async (opts?: { force?: boolean }) => {
    const older = olderCallLogsRef.current;
    const latest = safeCallLogsRef.current;
    if (!otherId || older.length === 0 || latest.length === 0) return;
    if (!opts?.force && Date.now() - lastOlderCallRefreshRef.current < 30000) return;
    lastOlderCallRefreshRef.current = Date.now();
    // 2026-12-13 1341 #7: 開始時の相手を捕捉し、切替後は書かない。
    const targetOtherId = otherId;
    const stillCurrent = () => currentOtherIdRef.current === targetOtherId;
    const cmpCall = (a: any, b: any) => {
      const d = new Date(a.startedAt).getTime() - new Date(b.startedAt).getTime();
      return d !== 0 ? d : (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    };
    const latestOldest = latest.reduce((a: any, b: any) => (cmpCall(a, b) <= 0 ? a : b));
    const oldestLoaded = older.reduce((a: any, b: any) => (cmpCall(a, b) <= 0 ? a : b));
    const oldestLoadedId = oldestLoaded.id;
    let cursor = { id: latestOldest.id, startedAt: latestOldest.startedAt };
    const fresh: any[] = [];
    try {
      for (let page = 0; page < 20; page++) {
        const batch = await fetcher(`/api/dm/${targetOtherId}/call?before=${encodeURIComponent(cursor.startedAt)}&beforeId=${encodeURIComponent(cursor.id)}`);
        if (!stillCurrent()) return;
        if (!Array.isArray(batch) || batch.length === 0) break;
        fresh.push(...batch);
        // 2026-12-14 連続スイープ 1341 次点: force (窓スライド)
        // 時は既知 ID に当たった時点で打ち切る。従来は毎回最大
        // 20ページ辿っていた (メッセージ側 force と同じ)。
        if (opts?.force && batch.some((c: any) => older.some((o: any) => o.id === c.id))) break;
        // #29: 非 force の全範囲再検証では、既知 ID を含む最初の
        // バッチで打ち切らず読み込み済みの最古まで辿る。
        if (batch.some((c: any) => c.id === oldestLoadedId)) break;
        if (batch.length < 30) break;
        const lastBatch = batch[batch.length - 1];
        cursor = { id: lastBatch.id, startedAt: lastBatch.startedAt };
      }
    } catch {
      return;
    }
    if (!stillCurrent() || fresh.length === 0) return;
    const freshById = new Map<string, any>(fresh.map((c: any) => [c.id, c]));
    const oldestFresh = fresh.reduce((a: any, b: any) => (cmpCall(a, b) <= 0 ? a : b));
    setOlderCallLogs((prev: any[]) => {
      if (prev.length === 0) return prev;
      const kept = prev
        .filter((c: any) => {
          if (freshById.has(c.id)) return true;
          return !(cmpCall(c, oldestFresh) > 0 && cmpCall(c, latestOldest) < 0);
        })
        .map((c: any) => freshById.get(c.id) ?? c);
      const keptIds = new Set(kept.map((c: any) => c.id));
      const extra = fresh.filter((c: any) => !keptIds.has(c.id));
      if (extra.length === 0 && kept.length === prev.length && kept.every((c, i) => c === prev[i])) return prev;
      const all = [...kept, ...extra];
      all.sort(cmpCall);
      return all;
    });
  }, [otherId]);

  // 2026-12-10 連続スイープ 0541 #1: SWR 再取得で最新 50 件の窓が前へ
  // 滑ったときだけ refreshOlderMessages を走らせる。窓の最古が変わらな
  // ければギャップは生え得ないため、ソケットの差分更新や変化のない再
  // 検証では走らない。古い履歴を読んでいる最中の新着で、読み込み済み
  // の古い履歴と最新 50 件のあいだにできた境界メッセージを補完する。
  useEffect(() => {
    if (!Array.isArray(messages) || messages.length === 0) return;
    const oldestId = (messages as any[])[0]?.id;
    if (!oldestId || oldestId === lastWindowOldestIdRef.current) return;
    lastWindowOldestIdRef.current = oldestId;
    void refreshOlderMessages({ force: true });
  }, [messages, refreshOlderMessages]);

  // 2026-12-10 連続スイープ 0541 #1: 通話ログ版。callLogs は新しい順
  // （desc）のため窓の最古は先頭ではなく startedAt 最小の行で見る。
  useEffect(() => {
    if (!Array.isArray(callLogs) || callLogs.length === 0) return;
    const oldest = (callLogs as any[]).reduce((a: any, b: any) => (new Date(a.startedAt).getTime() <= new Date(b.startedAt).getTime() ? a : b));
    if (!oldest?.id || oldest.id === lastCallWindowOldestIdRef.current) return;
    lastCallWindowOldestIdRef.current = oldest.id;
    void refreshOlderCallLogs({ force: true });
  }, [callLogs, refreshOlderCallLogs]);

  // 2026-11-27 1341 #5 (B班): 既読化の実送信。429 なら pending に残し、
  // 60 秒の制限窓が明けてから送り直す（61 秒後に自動リトライ）。次回
  // フォーカス／次新着の markRead() でも再送される。
  const sendMarkRead = useCallback(async (targetId: string) => {
    try {
      const res = await fetch(`/api/dm/${targetId}/read`, { method: "POST" });
      if (res.status === 429) {
        markReadPendingRef.current = targetId;
        if (markReadRetryTimerRef.current) window.clearTimeout(markReadRetryTimerRef.current);
        markReadRetryTimerRef.current = setTimeout(() => {
          markReadRetryTimerRef.current = null;
          if (markReadPendingRef.current === targetId) {
            markReadPendingRef.current = null;
            void sendMarkRead(targetId);
          }
        }, 61_000);
      } else if (res.ok) {
        // 2026-12-18: 既読化できたら、赤バッジ (サイドバー・モバイルナビ・DM一覧)
        // を自分で取り直す。従来はサーバーからのソケット通知 (unread:changed)
        // だけに頼っていたため、ソケットが切れていたりイベントを取りこぼすと、
        // 会話を見ても件数が次のポーリング (最大60秒) まで減らなかった。
        // refreshUnreadSoon は 500ms デバウンス済みで、ソケット通知と重なっても
        // 1回にまとまる。
        refreshUnreadSoon();
      }
    } catch {
      // 通信失敗は pending に残さず、次回 markRead() で送り直す。
    }
  }, []);

  const markRead = useCallback(() => {
    if (!otherId || typeof document === "undefined" || document.visibilityState !== "visible") return;
    // 2026-11-26 0541 #6: 既読化したら読み込み済みの古い履歴側も read:true に
    // 楽観更新する。最新 50 件は SWR 再取得で更新されるが olderMessages は
    // 再取得されないため、古いコピーの read:false が残ると下の #6 補正 effect
    // が「まだ未読」と誤認して区切りを動かしてしまう。
    setOlderMessages((prev) => (prev.some((m: any) => m.senderId === otherId && !m.read) ? prev.map((m: any) => (m.senderId === otherId ? { ...m, read: true } : m)) : prev));
    // 2026-12-10 連続スイープ 0541 #6 [Low]: 最新 50 件の SWR キャッシュ側も
    // read:true に楽観更新する。従来は olderMessages だけ更新し、最新 50 件は
    // SWR 再取得（最大 30 秒）任せだったため、区切り補正 effect が stale な
    // 最新 50 件コピーの read:false を見て setFirstUnreadId(null) を即打ち消し、
    // 既読化直後に「新着メッセージ」区切りが復活していた。送信分（自分の
    // メッセージ）の read は相手の既読状態のため、ここでは相手からの分だけ
    // 更新する（olderMessages 側と同じ条件）。
    mutate((prev: any[] = []) => (Array.isArray(prev) ? prev.map((m: any) => (m.senderId === otherId && !m.read ? { ...m, read: true } : m)) : prev), { revalidate: false });
    // 2026-11-26 1341 #3: 既読化したら「新着メッセージ」区切りも即消す。
    // 従来は会話切替時しか setFirstUnreadId(null) されず、既読化後も区切りが
    // 会話を離れるまで残り続けていた。上の楽観更新で最新 50 件も read:true
    // になるため、補正 effect が区切りを再設定し直すことはない。
    setFirstUnreadId(null);
    window.dispatchEvent(new CustomEvent("app:toast-dismiss", { detail: { tag: `dm-${otherId}` } }));
    window.dispatchEvent(new CustomEvent("app:toast-dismiss", { detail: { tag: `missed-${otherId}` } }));
    // 2026-11-27 1341 #5 (B班): 送信は 1 秒に 1 回へ集約する。従来は新着の
    // たびに即送っていたため、1 分に 11 通以上届くと 429 で黙って捨てられ、
    // 見ているのに未読が残った。タイマー動作中の呼び出しは pending に
    // まとめて 1 秒後に 1 回だけ送る。429 で残った pending は次回フォーカス／
    // 次新着の markRead() か 61 秒後の自動リトライで送り直す。
    markReadPendingRef.current = otherId;
    if (markReadTimerRef.current) return;
    markReadTimerRef.current = setTimeout(() => {
      markReadTimerRef.current = null;
      const target = markReadPendingRef.current;
      markReadPendingRef.current = null;
      if (target) void sendMarkRead(target);
    }, 1000);
  }, [otherId, sendMarkRead, mutate]);

  // 2026-11-27 1341 #5 (B班): 会話切替・離脱時に未送信の既読化があれば
  // 即送る。タイマーを残したままだと古い相手への既読化が遅れる・消える。
  // 制限窓の最中なら即送も 429 になるが、その場合は pending が残り
  // 61 秒後の自動リトライで届く。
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
      if (pending) void sendMarkRead(pending);
    };
  }, [otherId, sendMarkRead]);

  // 2026-11-24 1341 #1: 過去ログを読んでいる最中の新着に既読を付けない。
  // 既読化はビューポートが末尾付近のときだけ行う (グループ版 0541 #6 と同じ
  // nearBottom < 160px 判定)。末尾付近でないときは jumpToLatest() 時に遅延させる。
  const isNearBottomNow = useCallback(() => {
    const el = messagesViewportRef.current;
    if (!el) return true;
    return el.scrollHeight - el.scrollTop - el.clientHeight < 160;
  }, []);

  // 2026-11-24 1341 #1: 初回表示の既読化はスクロール位置の復元後に行う
  // (下の復元 effect 内で末尾付近のときだけ markRead する)。
  // 従来はマウント時に無条件で markRead() していたため、保存された位置から
  // 過去ログの途中を再開した場合も全既読になっていた。
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === "visible" && isNearBottomNow()) markRead(); };
    const onFocus = () => { if (isNearBottomNow()) markRead(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onFocus);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onFocus);
    };
  }, [markRead, isNearBottomNow]);

  useEffect(() => {
    if (!meId || !otherId) return;
    const s = getSocket();
    s.emit("join:dm", { a: meId, b: otherId });
    const onNew = (msg: any) => {
      if ((msg.senderId === meId && msg.receiverId === otherId) || (msg.senderId === otherId && msg.receiverId === meId)) {
        knownMessageIdsRef.current.add(msg.id);
        mutate((prev: any[] = []) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]), { revalidate: false });
        if (msg.senderId === otherId) {
          // 2026-11-24 1341 #1: 最下部付近のときだけ即既読にする。離れている
          // ときはピルにため、jumpToLatest() 時の markRead() に遅延させる。
          if (isNearBottomNow()) markRead();
          // 最下部から離れて過去ログを読んでいる最中の新着はピルにためる
          // (チャンネル画面と同じ仕組み。最下部付近なら自動スクロールが追う)。
          // 2026-11-24 1341 #1: 既読ゲートと同じ isNearBottomNow() (<160px) で
          // 判定する。従来の wasNearBottomRef (<120px) では 120〜160px の帯で
          // 既読化とピル加算が両方起きていた。
          if (!isNearBottomNow()) setNewMessageCount((count) => count + 1);
        }
      }
    };
    // 2026-11-24 軽量化: リアクション受信は全件再取得 (mutate()) せず、
    // チャンネル画面と同じ差分更新にする (該当メッセージの reactions だけ)。
    const onReaction = (data: any) => {
      mutate((prev: any[] = []) => applyDmReaction(prev, data), { revalidate: false });
      setOlderMessages((prev) => applyDmReaction(prev, data));
      // 2026-12-13 連続スイープ 2141 #23: 検索結果 state にも差分を
      // 適用する (従来は編集・削除・期限切れに追随しなかった)。
      setSearchResults((prev) => applyDmReaction(prev, data));
      setSearchExtra((prev) => applyDmReaction(prev, data));
    };
    // 相手がメッセージを編集・削除したら、自分の画面にも即時反映する。
    // (最新 50 件だけでなく、読み込んだ過去分 olderMessages 側も差し替える)
    const onEdited = (msg: any) => {
      if (!msg?.id) return;
      if (!((msg.senderId === meId && msg.receiverId === otherId) || (msg.senderId === otherId && msg.receiverId === meId))) return;
      editedMessagesRef.current.set(msg.id, msg);
      // #15: 返信バナーの対象が編集されたら差し替える。
      // #18: 反映は content・editedAt だけ (裸オブジェクトの丸ごと
      // spread で reactions・replyTo を古い値へ戻さない)。
      setReplyTo((prev: any) => (prev?.id === msg.id ? { ...prev, content: msg.content, editedAt: msg.editedAt } : prev));
      mutate((prev: any[] = []) => (Array.isArray(prev) ? prev.map((m) => (m.id === msg.id ? mergeEditedMessage(m) : m)) : prev), { revalidate: false });
      setOlderMessages((prev) => prev.map((m) => (m.id === msg.id ? mergeEditedMessage(m) : m)));
      // #23: 検索結果の本文も編集に追随させる。
      setSearchResults((prev) => prev.map((m) => (m.id === msg.id ? mergeEditedMessage(m) : m)));
      setSearchExtra((prev) => prev.map((m) => (m.id === msg.id ? mergeEditedMessage(m) : m)));
    };
    const onDeleted = ({ id, senderId, receiverId }: any) => {
      if (!id) return;
      if (!((senderId === meId && receiverId === otherId) || (senderId === otherId && receiverId === meId))) return;
      deletedMessageIdsRef.current.add(id);
      // #15: 削除された返信先のバナーは解除する。
      setReplyTo((prev: any) => (prev?.id === id ? null : prev));
      // 2026-12-07 連続スイープ 0541 #10: 消す行だけでなく、その行を引用して
      // いた返信の replyTo も墓石に差し替える（再取得まで古い引用が残らない）。
      mutate((prev: any[] = []) => (Array.isArray(prev) ? applyReplyTombstone(prev.filter((m) => m.id !== id), id) : prev), { revalidate: false });
      setOlderMessages((prev) => applyReplyTombstone(prev.filter((m) => m.id !== id), id));
      // #23: 削除された行は検索結果からも除く。
      setSearchResults((prev) => prev.filter((m) => m.id !== id));
      setSearchExtra((prev) => prev.filter((m) => m.id !== id));
    };
    const onTyping = ({ from, active }: any) => {
      if (from === otherId) {
        // 2026-11-23 RT-P1-4: active:false は即消去する (2秒タイマー任せをやめる)。
        if (active === false) {
          if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
          typingTimerRef.current = null;
          setTyping(false);
          return;
        }
        setTyping(true);
        // 古いタイマーを消してから消す。消さないと、相手がまだ入力中なのに
        // 古いタイマーで表示が消えてしまう。
        // 2026-12-13 日次 低優先a: 送信側は >2000ms 間隔で送るため消去が
        // 2000ms だと毎回一瞬消えて点滅した。グループと同じ 4000ms にする。
        if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
        typingTimerRef.current = setTimeout(() => setTyping(false), 4000);
      }
    };
    // 2026-11-26 0541 #8: ソケット再接続時に読み込み済みの古い履歴も再検証
    // する。切断中に起きた古いメッセージの編集・削除・リアクションを拾う
    // ため。最新 50 件は SWR の 30 秒リフレッシュが拾う。
    // 2026-12-04 1341 #2: 再接続時に join:dm も再送する。送らないと
    // dm:<pair> 部屋から外れたままになり、dm:new／edited／deleted／
    // reaction／typing 等のライブ更新が一切届かなくなる。
    const onReconnect = () => {
      if (s.connected) s.emit("join:dm", { a: meId, b: otherId });
      // 切断中に届いた最新メッセージを、次の定期同期を待たずに補完する。
      if (document.visibilityState === "visible" && document.hasFocus()) {
        void mutate();
        void refreshOlderMessages();
      }
    };
    // 2026-12-13 連続スイープ 0541 #29: join:dm のレート制限 (10回/分) に
    // 当たると従来は無言で部屋参加が落ちライブ更新が止まった。サーバーが
    // room:denied (rate-limited) を返すようになったため、少し待って再参加する。
    let joinRetryTimer: ReturnType<typeof setTimeout> | null = null;
    let joinRetries = 0;
    const onRoomDenied = (data: any) => {
      if (data?.type !== "dm" || data?.reason !== "rate-limited") return;
      if (data.id !== [meId, otherId].sort().join(":")) return;
      if (joinRetries >= 5 || joinRetryTimer) return;
      joinRetries += 1;
      joinRetryTimer = setTimeout(() => {
        joinRetryTimer = null;
        if (s.connected) s.emit("join:dm", { a: meId, b: otherId });
      }, 7000);
    };
    s.on("connect", onReconnect);
    s.on("room:denied", onRoomDenied);
    s.on("dm:new", onNew);
    s.on("dm:reaction", onReaction);
    s.on("dm:edited", onEdited);
    s.on("dm:deleted", onDeleted);
    s.on("dm:typing", onTyping);
    return () => {
      // 2026-11-23 RT-P1-4: 会話を離れる (unmount / 相手切替) 時は入力中表示を即消す。
      // 切断中は emit がバッファされて古い相手へ誤送されるため、接続中かつ入力中だった時のみ送る。
      if (dmTypingActiveRef.current && s.connected) {
        s.emit("dm:typing", { from: meId, to: otherId, active: false });
      }
      dmTypingActiveRef.current = false;
      if (joinRetryTimer) clearTimeout(joinRetryTimer);
      s.off("connect", onReconnect);
      s.off("room:denied", onRoomDenied);
      s.off("dm:new", onNew);
      s.off("dm:reaction", onReaction);
      s.off("dm:edited", onEdited);
      s.off("dm:deleted", onDeleted);
      s.off("dm:typing", onTyping);
      if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
    };
  }, [meId, otherId, mutate, markRead, isNearBottomNow, refreshOlderMessages]);

  // 2026-11-26 0541 #8: ウィンドウフォーカス／タブ復帰時にも古い履歴を再検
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

  // #17: ポーリング (SWR再取得) で届いた新着も、ソケット新着と
  // 同じく最下部なら既読・追従、離れていればピル加算する。従来は
  // 窓50件満杯のスライドで length 不変のためどれも起きなかった。
  useEffect(() => {
    if (!otherId || !Array.isArray(messages)) return;
    if (knownMessagesForRef.current !== otherId) {
      knownMessagesForRef.current = otherId;
      knownMessageIdsRef.current = new Set((messages as any[]).map((m) => m.id));
      return;
    }
    const freshIncoming = (messages as any[]).filter(
      (m) => m.senderId === otherId && !knownMessageIdsRef.current.has(m.id)
    );
    for (const m of messages as any[]) knownMessageIdsRef.current.add(m.id);
    if (freshIncoming.length === 0) return;
    if (isNearBottomNow()) {
      markRead();
    } else {
      setNewMessageCount((count) => count + freshIncoming.length);
    }
  }, [messages, otherId, isNearBottomNow, markRead]);

  useEffect(() => {
    if (lastOtherIdRef.current !== otherId) {
      lastOtherIdRef.current = otherId;
      didRestoreScrollRef.current = false;
    }
    const el = messagesViewportRef.current;
    if (!el || !otherId) return;
    const key = `scrollpos:dm:${otherId}`;
    const onScroll = () => {
      const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
      // 2026-11-24 1341 #1: 「最下部付近」の判定を既読ゲートと同じ <160px に
      // 統一する。従来の <120px では 120〜160px の帯で既読化とピル加算が
      // 両方起きる矛盾があった。
      const near = distance < 160;
      const wasNear = wasNearBottomRef.current;
      wasNearBottomRef.current = near;
      setIsNearBottom(near);
      // 最下部まで戻ったら新着ピルを消し、未読メッセージも既読化する。
      // 過去位置から手動で最新まで戻った場合、従来はボタン経由でしか
      // markRead() が呼ばれず、画面で読んでも赤バッジが残っていた。
      if (near) {
        setNewMessageCount(0);
        if (!wasNear) markRead();
      }
      // 2026-12-14 連続スイープ 1341 次点: 絶対 scrollTop だけ
      // だと窓・高さの変化で未読より上に着地した。表示中の
      // アンカーメッセージIDとオフセットも保存する。
      const viewportRect = el.getBoundingClientRect();
      let anchorId: string | null = null;
      let anchorOffset = 0;
      for (const node of Array.from(el.querySelectorAll("[data-message-id]"))) {
        const rect = (node as HTMLElement).getBoundingClientRect();
        if (rect.bottom > viewportRect.top) {
          anchorId = (node as HTMLElement).dataset.messageId || null;
          anchorOffset = rect.top - viewportRect.top;
          break;
        }
      }
      sessionStorage.setItem(key, JSON.stringify({ top: el.scrollTop, bottomDistance: distance, anchorId, anchorOffset }));
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    if (!didRestoreScrollRef.current && Array.isArray(messages)) {
      const rawSaved = sessionStorage.getItem(key) || "0";
      let savedTop = Number.parseInt(rawSaved, 10) || 0;
      let savedAnchorId: string | null = null;
      let savedAnchorOffset = 0;
      let savedBottomDistance: number | null = null;
      try {
        const parsed = JSON.parse(rawSaved);
        if (parsed && typeof parsed === "object") {
          savedTop = Number(parsed.top) || 0;
          savedAnchorId = typeof parsed.anchorId === "string" ? parsed.anchorId : null;
          savedAnchorOffset = Number(parsed.anchorOffset) || 0;
          savedBottomDistance = Number.isFinite(Number(parsed.bottomDistance)) ? Number(parsed.bottomDistance) : null;
        }
      } catch {}
      requestAnimationFrame(() => {
        const anchor = savedAnchorId
          ? (el.querySelector(`[data-message-id="${savedAnchorId}"]`) as HTMLElement | null)
          : null;
        if (anchor) {
          const viewportRect = el.getBoundingClientRect();
          el.scrollTop += anchor.getBoundingClientRect().top - viewportRect.top - savedAnchorOffset;
        } else if (savedBottomDistance !== null && savedBottomDistance < 160) {
          el.scrollTop = el.scrollHeight;
        } else if (savedTop > 0) {
          el.scrollTop = savedTop;
        } else {
          el.scrollTop = el.scrollHeight;
        }
        didRestoreScrollRef.current = true;
        // 2026-11-24 1341 #1: 復元位置が末尾付近のときだけ既読化する。
        // 過去ログの途中から再開した場合は jumpToLatest() 時に遅延させる。
        if (isNearBottomNow()) markRead();
      });
    }
    return () => el.removeEventListener("scroll", onScroll);
  }, [messages, otherId, markRead, isNearBottomNow]);

  const latestMessageId = Array.isArray(messages) && messages.length > 0 ? (messages as any[])[messages.length - 1]?.id : null;
  useEffect(() => {
    if (!didRestoreScrollRef.current) return;
    // #17: length ではなく最新IDの変化で追従する (窓スライドでも効く)。
    if (wasNearBottomRef.current) bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [latestMessageId]);

  // 通話の発信/応答/終了(不在着信を含む)をリアルタイムに反映する。
  // 以前は "dm:call-ended" イベントを購読していたが、どこからも発火されておらず、
  // 60秒ポーリング (refreshInterval) が回ってくるまで不在着信がDMに表示されなかった。
  // サーバー側 (pushDmCallUpdate) からのソケット通知を受けて即座に再取得する。
  useEffect(() => {
    if (!otherId) return;
    const onCallLog = (e: any) => {
      const { fromId, toId } = e.detail || {};
      if (fromId === otherId || toId === otherId) {
        mutateCallLogs();
        // 2026-11-24 1341 #1: 不在着信の既読化も末尾付近のときだけにする。
        if (fromId === otherId && isNearBottomNow()) markRead(); // 開いたまま不在着信を受けた場合も既読にする
      }
    };
    window.addEventListener("app:dm-call-log", onCallLog);
    return () => window.removeEventListener("app:dm-call-log", onCallLog);
  }, [otherId, mutateCallLogs, markRead, isNearBottomNow]);

  // 2026-11-26 1341 #4: 相手が自分のメッセージを読んだら、既読表示を即時
  // 更新する。サーバーは既読化時に dm:read を dm 部屋へ送り、
  // RealtimeConnector が app:dm-read として転送する。readerId が相手の
  // ときだけ自分の送信分を read:true に楽観更新する（自分の既読化で届いた
  // 自分宛ての dm:read は無視する）。lastReadMineId は allMessages から
  // 毎描画で計算されるため、ここで read:true にすれば「既読」位置が動く。
  useEffect(() => {
    if (!otherId) return;
    const onDmRead = (e: any) => {
      const { readerId, readAt } = e.detail || {};
      if (readerId !== otherId) return;
      // 2026-12-13 連続スイープ 0541 #29: readAt 以前に送った分だけ
      // 既読化する。従来は全メッセージを無条件に既読化し、既読化と
      // 競合して届いた未読のはずの新着にも「既読」が付いた。
      // readAt が読めない場合は誤表示を避けて何もせず、30 秒
      // ポーリングの再取得に任せる。
      const readAtMs = readAt ? new Date(readAt).getTime() : NaN;
      if (!Number.isFinite(readAtMs)) return;
      const markReadUpTo = (m: any) =>
        m.senderId === meId && !m.read && new Date(m.createdAt).getTime() <= readAtMs ? { ...m, read: true } : m;
      mutate((prev: any[] = []) => (Array.isArray(prev) ? prev.map(markReadUpTo) : prev), { revalidate: false });
      setOlderMessages((prev) => prev.map(markReadUpTo));
    };
    window.addEventListener("app:dm-read", onDmRead);
    return () => window.removeEventListener("app:dm-read", onDmRead);
  }, [otherId, meId, mutate]);

  // 2026-11-24 1341 #3: DM承認の即時反映。相手が承認するとサーバーが
  // pushNotification (type: "dm_request_accepted") を送信者の user 部屋へ送り、
  // RealtimeConnector が app:notification として転送する。受けたら dmRequest
  // 用 SWR を再取得し、「承認待ちです」バナーを即時消す。フォーカス再検証を待たない。
  // 同ファイルに app:notification リスナーは無かったため新規追加する。
  useEffect(() => {
    const onNotification = (e: Event) => {
      const detail = (e as CustomEvent<any>).detail;
      // 2026-12-10 連続スイープ 1341 #4: 相手が申請を取り消したときも
      // バナーを即時消す (送信者側は自分で mutateDmRequest() する)。
      if (detail?.type === "dm_request_accepted" || detail?.type === "dm_request_cancelled") mutateDmRequest();
    };
    window.addEventListener("app:notification", onNotification);
    return () => window.removeEventListener("app:notification", onNotification);
  }, [mutateDmRequest]);

  // 2026-12-12 連続スイープ 0541 DM #1 [Low]: 申請の承認後にソケットの
  // dm:<pair> 部屋へ再参加する。マウント時の join:dm (上の effect 内) は
  // pending 中はサーバー側 canDmTypeBetween (server.js:1517) に拒否される
  // ため、承認後に再 emit しないと dm:new／edited／deleted／reaction／read
  // が 30 秒 SWR ポーリングまで届かない。dmRequest.status が pending →
  // accepted に変わったときだけ再 emit する (初回描画で既に accepted なら
  // マウント時の join が通っているため送らない。受信者側の respondRequest
  // 成功時も、送信者側の dm_request_accepted 受信時も、mutateDmRequest()
  // の再取得が同じ pending → accepted 遷移を通るため二重 emit にならない)。
  // 再接続時は onReconnect が join:dm を再送するため、ここでは接続中
  // (s.connected) のときだけ送る。join:dm は 10回/分の RL 付きだが承認は
  // 1回きりの遷移のため通常は1回しか送らない。
  const prevDmRequestStatusRef = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    const status = dmRequest?.status as string | null | undefined;
    const prev = prevDmRequestStatusRef.current;
    prevDmRequestStatusRef.current = status;
    if (status === "accepted" && prev === "pending" && meId && otherId) {
      const s = getSocket();
      if (s.connected) s.emit("join:dm", { a: meId, b: otherId });
    }
  }, [dmRequest?.status, meId, otherId]);

  const send = async () => {
    // 2026-11-29 2141 #12: 存在しない相手への送信はしない（コンポーザー側でも
    // 無効化しているが二重の防壁）。
    if (userNotFound) return;
    // 2026-12-13 連続スイープ 0541 #11: アップロード飛行中は送らない
    // (送信ボタン無効化だけでは Enter 送信を止められない)。
    if (uploadingImages) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "アップロード中です。完了後に送信してください", kind: "discord" } }));
      return;
    }
    if (!text.trim() && images.length === 0) return;
    if (sendingRef.current) return;
    sendingRef.current = true;
    // 2026-12-12 連続スイープ 2141 DM #12: 送信往復中に入力した次の
    // 本文・添付・返信先を成功時クリアで消さないため、送信時点の
    // 内容を控えておく。
    const sentText = text;
    const sentOtherId = otherId;
    const sentImages = images;
    const sentReplyToId = replyTo?.id ?? null;
    const finalText = runChatCommand(text) ?? text;
    // 2026-12-09 日次 #6: コマンド展開後の長さも送信前に確認する。
    // MentionInput の maxLength は入力時のトリム後長さで切るが、展開で
    // 膨らむ分はここでしか見られない。超過時はサーバーの汎用400ではなく
    // 理由を出して送らない。
    if (finalText.trim().length > 2000) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "2000字を超えています。短くしてから送信してください", kind: "discord" } }));
      sendingRef.current = false;
      return;
    }
    // 2026-11-26 0541 #7 [Low]: 429 以外の失敗もサーバーの理由を出す。
    // 従来は固定文だけで、ブロック直後・タイムアウト中の失敗で原因が分からな
    // かった。429 分岐・saveEdit と同じく msg.error を渡す。msg.error が無
    // ければ従来の固定文にフォールバックする。
    const notifySendFailed = (message?: string) => {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: message || "メッセージの送信に失敗しました", kind: "discord" } }));
    };
    const signature = JSON.stringify([sentOtherId, finalText, sentImages, sentReplyToId]);
    if (!pendingClientMessageRef.current.has(signature)) {
      const key =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID().replace(/-/g, "")
          : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 14)}`;
      pendingClientMessageRef.current.set(signature, key);
      while (pendingClientMessageRef.current.size > 20) {
        const oldest = pendingClientMessageRef.current.keys().next().value;
        if (oldest === undefined) break;
        pendingClientMessageRef.current.delete(oldest);
      }
    }
    const clientMessageId = pendingClientMessageRef.current.get(signature)!;
    try {
      const res = await fetch(`/api/dm/${otherId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: finalText, images, replyToId: replyTo?.id || null, clientMessageId }),
      });
      const msg = await res.json().catch(() => ({}));
      if (res.ok) {
        // 0541 DM #5: 成功したらその署名の冪等キーを破棄する
        // (次の送信は別キー。他署名の保留キーは残す)。
        if (pendingClientMessageRef.current.get(signature) === clientMessageId) {
          pendingClientMessageRef.current.delete(signature);
        }
        // 送信済みの下書きは保存分からも消す (往復中に切替していた
        // 場合、戻ったときに送信済み本文が復元されないように)。
        if (sentOtherId) draftsRef.current.delete(sentOtherId);
        // 送信中に画面を離れても、送った本文が下書きとして復活しないようにする。
        try {
          const key = `dm-draft:${(session?.user as any)?.id}:${sentOtherId}`;
          if (sessionStorage.getItem(key) === sentText) sessionStorage.removeItem(key);
        } catch {}
        // 送信時点から変わっていないものだけクリアする（往復中に
        // 打ち始めた次の本文・追加した添付は残す）。往復中に会話を
        // 切り替えていたら切替先の入力・添付・返信先は触らない。
        if (currentOtherIdRef.current === sentOtherId) {
          setText((prev) => (prev === sentText ? "" : prev));
          setImages((prev) =>
            prev.length === sentImages.length && prev.every((u, i) => u === sentImages[i]) ? [] : prev
          );
        }
        // 2026-11-24 1341 #5: 送信世代を進める。送信前に録音を開始し、送信後に
        // アップロードが完了したボイスは、古い世代として onRecorded を破棄する
        // (VoiceMessageRecorder 側で世代を比較する)。
        sendGenerationRef.current += 1;
        if (currentOtherIdRef.current === sentOtherId) {
          setReplyTo((prev) => ((prev?.id ?? null) === sentReplyToId ? null : prev));
        }
        // 2026-11-23 RT-P1-4: 送信したら入力中表示を即消す。
        if (dmTypingActiveRef.current) {
          dmTypingActiveRef.current = false;
          lastTypingEmitRef.current = 0;
          getSocket().emit("dm:typing", { from: meId, to: otherId, active: false });
        }
        playUiSound("send");
        // 2026-11-19 13:41 #6: サーバーは pushDmMessage を await してから
        // レスポンスを返すため、ソケットの dm:new が先に届くのが通常。
        // onNew と同じく id で重複除去し、2重表示を防ぐ。
        mutate((prev: any[] = []) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]), { revalidate: false });
      } else if (res.status === 429) {
        // 2026-11-22 1341 #17（DM側の同型）: 429 だけネイティブ alert() だったのを
        // 他の失敗と同じトーストに統一する（グループ画面の send() と同じ）。
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: msg.error || "メッセージの送信間隔が短すぎます", kind: "discord" } }));
      } else {
        // 429 以外の失敗も無言にしない (入力は残し、再送できるようにする)。
        // 2026-11-26 0541 #7: サーバーの理由 (msg.error) をトーストに出す。
        notifySendFailed((msg as any)?.error);
      }
    } catch {
      notifySendFailed();
    } finally {
      sendingRef.current = false;
    }
  };

  const startEdit = (m: any) => {
    // 2026-11-22 1341 #8: 画像のみメッセージは本文が空で PATCH が必ず 400 になる
    // ため、編集自体を開かない（ボタン側でも非表示にする）。
    if (!m.content) return;
    setEditingId(m.id);
    setEditText(m.content);
  };

  // ↑キーで直前の自分のメッセージを編集する（チャンネルと同じ）。
  const editLastOwnMessage = () => {
    if (text.trim() || images.length > 0) return;
    // 2026-11-22 1341 #8: 画像のみメッセージは編集できないため飛ばす。
    const mine = [...allMessages].reverse().find((m: any) => m.senderId === meId && m.content);
    if (mine) startEdit(mine);
  };

  const saveEdit = async () => {
    if (!editingId || savingEditRef.current) return;
    // 2026-11-23 2141 #8: 空のまま保存すると API が 400「内容が空です」で
    // 弾くのに、従来は汎用トーストだけで何が悪いか分からなかった。
    // 空なら送らずに理由を出し、400 の文言もそのまま表示する。
    if (!editText.trim()) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "メッセージが空です", kind: "discord" } }));
      return;
    }
    // 2026-12-09 日次 #6: 編集も送信前に 2000 字を確認する（サーバー側
    // dmCreateSchema と同じ上限。超過時は汎用400ではなく理由を出す）。
    if (editText.trim().length > 2000) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "2000字を超えています。短くしてから保存してください", kind: "discord" } }));
      return;
    }
    const notifyEditFailed = (message?: string) => {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: message || "メッセージの編集に失敗しました", kind: "discord" } }));
    };
    const targetId = editingId;
    const sentEditText = editText;
    savingEditRef.current = true;
    setSavingEdit(true);
    try {
      const res = await fetch(`/api/dm/messages/${targetId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: sentEditText }),
      });
      if (res.ok) {
        // 2026-12-14 連続スイープ 1341 次点: 保存往復中に入力した
        // 分を無言で消さない。入力が変わっていたら編集を開いたまま
        // 残し、変わっていないときだけ閉じる。往復中に別の編集を
        // 開いていた場合もそちらは閉じない。
        setEditingId((prev) => (prev === targetId && editTextRef.current === sentEditText ? null : prev));
        // #18: 部分オブジェクトではなく PATCH レスポンス全体を記録する
        // (取れなかった場合だけ部分オブジェクトに落とす。どちらも
        // mergeEditedMessage の選択マージで安全に反映される)。
        const editData = await res.clone().json().catch(() => null);
        editedMessagesRef.current.set(targetId, (editData as any)?.id ? editData : { id: targetId, content: sentEditText, editedAt: new Date().toISOString() });
        mutate();
        // 2026-11-27 1341 #6 (B班): 古い履歴側も同じ編集で更新する。
        // 従来は最新 50 件の SWR だけだったため、ソケット断中は古い
        // メッセージの編集が画面に反映されなかった。PATCH の返り（更新後
        // の表示内容）で olderMessages 側も差し替える（onEdited と同じ形）。
        const data = await res.json().catch(() => ({}));
        if ((data as any)?.id && (data as any)?.receiverId === currentOtherIdRef.current) {
          setOlderMessages((prev) => prev.map((m) => (m.id === (data as any).id ? mergeEditedMessage(m) : m)));
          // #23: 自分の編集も検索結果へ反映する。
          setSearchResults((prev) => prev.map((m) => (m.id === (data as any).id ? mergeEditedMessage(m) : m)));
          setSearchExtra((prev) => prev.map((m) => (m.id === (data as any).id ? mergeEditedMessage(m) : m)));
        }
      } else {
        const data = await res.json().catch(() => ({}));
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
    // 2026-12-08 0541 #6: Shift+クリック連打で2通目が 404 になり失敗
    // トーストが誤表示されるため、メッセージID単位で二重送信を防ぐ。
    if (deletingRef.current.has(msgId)) return;
    deletingRef.current.add(msgId);
    const notifyDeleteFailed = () => {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "メッセージの削除に失敗しました", kind: "discord" } }));
    };
    try {
      const res = await fetch(`/api/dm/messages/${msgId}`, { method: "DELETE" });
      // 404 は既に削除済み (二重送信の2通目) のため成功扱いにする。
      if (res.ok || res.status === 404) {
        deletedMessageIdsRef.current.add(msgId);
        setReplyTo((prev: any) => (prev?.id === msgId ? null : prev));
        mutate((prev: any[] = []) => applyReplyTombstone(prev.filter((m) => m.id !== msgId), msgId), { revalidate: false });
        // 2026-11-27 1341 #6 (B班): 古い履歴側も同じ削除で更新する
        // （onDeleted と同じ形。ソケット断中でも画面から消える）。
        setOlderMessages((prev) => applyReplyTombstone(prev.filter((m) => m.id !== msgId), msgId));
        // #23: 自分の削除も検索結果から除く。
        setSearchResults((prev) => prev.filter((m) => m.id !== msgId));
        setSearchExtra((prev) => prev.filter((m) => m.id !== msgId));
      }
      else notifyDeleteFailed();
    } catch {
      notifyDeleteFailed();
    } finally {
      deletingRef.current.delete(msgId);
    }
  };

  const react = async (messageId: string, emoji: string) => {
    const key = `${messageId}:${emoji}`;
    if (reactingRef.current.has(key)) return;
    reactingRef.current.add(key);
    try {
      const res = await fetch(`/api/dm/${otherId}/reaction`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messageId, emoji }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        // 2026-11-27 1341 #6 (B班): 最新 50 件と古い履歴の両方に同じ
        // リアクション更新を適用する（onReaction と同じ形。applyDmReaction
        // は冪等なのでソケット経由の二重適用でも同じ結果になる）。
        mutate((prev: any[] = []) => applyDmReaction(prev, data), { revalidate: false });
        setOlderMessages((prev) => applyDmReaction(prev, data));
        setSearchResults((prev) => applyDmReaction(prev, data));
        setSearchExtra((prev) => applyDmReaction(prev, data));
      } else {
        // 失敗時も無言にしない (チャンネル側の react() と同じ方式)。
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "リアクションに失敗しました。", kind: "discord" } }));
      }
    } catch {
      // 2026-12-13 連続スイープ 0541 #29: 通信失敗も無言にしない
      // (従来は catch が無く未処理 rejection になっていた)。
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "リアクションに失敗しました。", kind: "discord" } }));
    } finally {
      reactingRef.current.delete(key);
    }
  };

  const beginReply = (m: any) => {
    setReplyTo(m);
    setEditingId(null);
  };

  // 返信元のメッセージへジャンプする。対象が未読込 (最新 50 件より古い) なら
  // around で対象を含む前後 25 件を読み込んでからスクロールする
  // (チャンネル画面と同じ仕組み。2026-11-17 13:41 #2)。
  // 2026-12-14 連続スイープ 1341 次点: 会話ごとに分ける。従来は
  // 共有フラグで、切替先のジャンプが前会話の取得完了まで弾かれた。
  const jumpFetchingRef = useRef<Set<string>>(new Set());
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
    if (jumpFetchingRef.current.has(otherId)) return;
    // 2026-12-13 1341 #7: 取得中に会話を切り替えたら、前の相手の
    // around 窓を切替先へ書かず、トースト・スクロールも出さない。
    const targetOtherId = otherId;
    const stillCurrent = () => currentOtherIdRef.current === targetOtherId;
    jumpFetchingRef.current.add(targetOtherId);
    // 2026-11-24 0541 #4: 対象が無い・読み込めないときに無言で return
    // すると「何も起きない」ように見える。期限切れ・削除済みの返信元は
    // around が [] を返すため、理由をトーストで出す (グループ版 2141 #13 と同じ)。
    const notifyJumpFailed = (text: string) => {
      if (!stillCurrent()) return;
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text, kind: "discord" } }));
    };
    try {
      const res = await fetch(`/api/dm/${targetOtherId}?around=${encodeURIComponent(replyId)}`);
      if (!stillCurrent()) return;
      if (!res.ok) {
        notifyJumpFailed("返信元のメッセージを読み込めませんでした");
        return;
      }
      const around = await res.json().catch(() => []);
      if (!stillCurrent()) return;
      if (!Array.isArray(around) || around.length === 0 || !around.some((m: any) => m.id === replyId)) {
        notifyJumpFailed("返信元のメッセージが見つかりませんでした");
        return;
      }
      setOlderMessages((prev: any[]) => {
        // 2026-12-13 連続スイープ 0541 #29: 重なった行は around の
        // 新しいコピーを優先する (従来は古いコピーが優先され、
        // 編集・削除が反映されなかった)。
        const byId = new Map<string, any>();
        for (const m of prev) if (!deletedMessageIdsRef.current.has(m.id)) byId.set(m.id, m);
        for (const m of around) {
          if (!deletedMessageIdsRef.current.has(m.id)) byId.set(m.id, mergeEditedMessage(m));
        }
        const all = Array.from(byId.values());
        all.sort((a: any, b: any) => {
          const d = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
          return d !== 0 ? d : (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
        });
        return all;
      });
      // 2026-11-26 0541 #5: around 窓の最新が最新 50 件の最古より古ければ、
      // その間が未読込のギャップになる。記録して新しい方から自動で埋める
      // （埋まらなかった場合はギャップ境界に手動ボタンが出る）。
      const aroundNewest = around[around.length - 1];
      const latestOldest = safeMessages[0];
      if (latestOldest && aroundNewest) {
        const aroundTime = new Date(aroundNewest.createdAt).getTime();
        const latestTime = new Date(latestOldest.createdAt).getTime();
        if (aroundTime < latestTime || (aroundTime === latestTime && aroundNewest.id < latestOldest.id)) {
          const knownIds = new Set<string>([...olderMessages.map((m: any) => m.id), ...around.map((m: any) => m.id)]);
          const targetIds = new Set<string>(around.map((m: any) => m.id));
          setHistoryGap({ boundaryId: latestOldest.id, boundaryCreatedAt: latestOldest.createdAt, targetIds: [...targetIds] });
          void fillHistoryGap({ id: latestOldest.id, createdAt: latestOldest.createdAt }, knownIds, targetIds);
        }
      }
      // 描画を待ってからスクロールする (切替後は切替先を動かさない)。
      requestAnimationFrame(() => requestAnimationFrame(() => { if (stillCurrent()) scrollToTarget(); }));
    } catch {
      notifyJumpFailed("返信元のメッセージを読み込めませんでした");
    } finally {
      jumpFetchingRef.current.delete(targetOtherId);
    }
  };

  // 新着ピルのタップで最下部へジャンプする (チャンネル画面の jumpToLatest と同じ)。
  const jumpToLatest = () => {
    setNewMessageCount(0);
    wasNearBottomRef.current = true;
    setIsNearBottom(true);
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
    markRead();
  };

  // 2026-12-07 連続スイープ 2141 #11: 会話内検索 (グループ検索と同じくくり。
  // API は直近 500 件を復号して絞るため、それより古いものは対象外)。
  // 結果タップで jumpToReply (around 窓で読み込んでスクロール) する。
  const [showSearch, setShowSearch] = useState(false);
  const [searchQ, setSearchQ] = useState("");
  const [searchResults, setSearchResults] = useState<any[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  // 2026-12-09 日次 #4: 検索結果のページング（チャンネル内検索と同型）。
  // 先頭 50 件＋「さらに表示」で足した分をため、hasMore が尽きるまで辿る。
  const [searchExtra, setSearchExtra] = useState<any[]>([]);
  const [searchFirstHasMore, setSearchFirstHasMore] = useState(false);
  const [searchExtraHasMore, setSearchExtraHasMore] = useState<boolean | null>(null);
  const [searchLoadingMore, setSearchLoadingMore] = useState(false);
  const [searchWindowLimited, setSearchWindowLimited] = useState(false);
  // 2026-12-12 連続スイープ 0541 DM #3: runSearch と loadMoreSearch で
  // 連番を共有する（グループ版と同じ）。従来は別系統だったため、追加
  // ページ取得中にクエリを打ち直すと旧クエリの結果が新クエリ下に混ざった。
  const searchSeqRef = useRef(0);
  // 2026-12-12 連続スイープ 0541 DM #2: サーバーが返す次窓カーソル
  // (nextCursorCreatedAt / nextCursorId) を保持し、次窓取得に使う。
  // 表示済み最古一致をカーソルにすると新規一致0件の窓で進まないため。
  const searchNextCursorRef = useRef<{ createdAt: string; id: string } | null>(null);
  // 2026-12-12 連続スイープ 2141 DM #10: 会話切替時に検索パネル・
  // クエリ・結果をリセットする。従来は前の相手の検索結果が切替先に
  // 表示されたままだった。searchSeqRef を進めて飛行中の検索・追加
  // ページ取得の応答も破棄する。
  useEffect(() => {
    searchSeqRef.current += 1;
    setShowSearch(false);
    setSearchQ("");
    setSearchResults([]);
    setSearchExtra([]);
    setSearching(false);
    setSearchError(null);
    setSearchFirstHasMore(false);
    setSearchExtraHasMore(null);
    setSearchLoadingMore(false);
    setSearchWindowLimited(false);
    searchNextCursorRef.current = null;
  }, [otherId]);
  // 2026-12-13 連続スイープ 2341 #52: 検索を閉じるときは世代を進めて
  // 飛行中の検索・追加取得の応答を破棄し、全状態をクリアする。従来は
  // 閉じた後に応答が戻ると結果が復活し、開き直したときに旧結果が見えた。
  const closeSearch = () => {
    searchSeqRef.current += 1;
    setShowSearch(false);
    setSearchQ("");
    setSearchResults([]);
    setSearchExtra([]);
    setSearching(false);
    setSearchError(null);
    setSearchFirstHasMore(false);
    setSearchExtraHasMore(null);
    setSearchLoadingMore(false);
    setSearchWindowLimited(false);
    searchNextCursorRef.current = null;
  };
  const searchHasMore = searchExtraHasMore ?? searchFirstHasMore;
  const searchList = useMemo(() => {
    const seen = new Set<string>();
    const out: any[] = [];
    for (const m of [...searchResults, ...searchExtra]) {
      // #23: 期限切れは検索結果の描画からも外す (履歴描画と同じ)。
      if (isExpired(m)) continue;
      if (!seen.has(m.id)) { seen.add(m.id); out.push(m); }
    }
    return out;
  }, [searchResults, searchExtra, isExpired]);
  // #23: 検索結果だけにある消えるメッセージも期限で消えるよう、
  // 次の期限までのタイマーを別に張る (履歴側の nextExpiryMs は
  // 検索 state 宣言より前にあるため含められない)。
  useEffect(() => {
    let next = Infinity;
    for (const m of [...searchResults, ...searchExtra]) {
      const t = m?.expiresAt ? new Date(m.expiresAt).getTime() : NaN;
      if (Number.isFinite(t) && t > nowMs && t < next) next = t;
    }
    if (next === Infinity) return;
    const t = window.setTimeout(() => setNowMs(Date.now()), Math.max(0, next - Date.now()));
    return () => window.clearTimeout(t);
  }, [searchResults, searchExtra, nowMs]);
  const loadMoreSearch = useCallback(async () => {
    if (searchLoadingMore || !searchHasMore) return;
    // 2026-12-11 連続スイープ 2141 #2: 0件の窓でも「さらに表示」を許可する。
    // 2026-12-12 連続スイープ 0541 DM #2: カーソルはサーバーが返した
    // nextCursor を優先する（新規一致0件でも窓末尾まで進む）。保持
    // カーソルが無い場合のみ従来の表示済み最古／履歴最古に落とす。
    const last = searchNextCursorRef.current
      ?? (searchList.length > 0
        ? searchList[searchList.length - 1]
        : (Array.isArray(messages) && messages.length > 0 ? messages[0] : null));
    if (!last) return;
    // runSearch と連番を共有し、取得中にクエリが変わったら応答を破棄する。
    const seq = searchSeqRef.current;
    setSearchLoadingMore(true);
    try {
      const res = await fetch(`/api/dm/${otherId}?q=${encodeURIComponent(searchQ.trim())}&before=${encodeURIComponent(last.createdAt)}&beforeId=${encodeURIComponent(last.id)}`);
      const page = await res.json().catch(() => ({}));
      if (!res.ok || (page as any)?.error) throw new Error(String((page as any)?.error || "検索に失敗しました"));
      if (seq !== searchSeqRef.current) return;
      const items: any[] = Array.isArray((page as any)?.results) ? (page as any).results : [];
      setSearchExtra((prev) => {
        const seen = new Set([...searchResults, ...prev].map((m: any) => m.id));
        return [...prev, ...items.filter((m: any) => !seen.has(m.id))];
      });
      setSearchExtraHasMore(!!(page as any)?.hasMore);
      setSearchWindowLimited(!!(page as any)?.windowLimited);
      searchNextCursorRef.current =
        (page as any)?.nextCursorCreatedAt && (page as any)?.nextCursorId
          ? { createdAt: (page as any).nextCursorCreatedAt, id: (page as any).nextCursorId }
          : null;
    } catch {
      // 失敗時は hasMore を残し、再試行できるようにする。
    } finally {
      if (seq === searchSeqRef.current) setSearchLoadingMore(false);
    }
  }, [otherId, searchQ, searchHasMore, searchList, searchLoadingMore, searchResults, messages]);
  const runSearch = useCallback(async (query: string) => {
    const trimmed = query.trim();
    const seq = ++searchSeqRef.current;
    // 2026-12-12 連続スイープ 0541 DM #3: 開始時に旧結果・追加分・
    // hasMore・保持カーソルを消す（グループ版と同じ開始時クリア）。
    // 連番共有により飛行中の旧追加ページ応答も破棄される。
    setSearchResults([]);
    setSearchExtra([]);
    setSearchExtraHasMore(null);
    setSearchFirstHasMore(false);
    setSearchWindowLimited(false);
    setSearchLoadingMore(false);
    searchNextCursorRef.current = null;
    if (!trimmed) {
      setSearchError(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    setSearchError(null);
    try {
      const res = await fetch(`/api/dm/${otherId}?q=${encodeURIComponent(trimmed)}`);
      const data = await res.json().catch(() => ({}));
      if (seq !== searchSeqRef.current) return;
      if (!res.ok) {
        setSearchError((data as any)?.error || "検索に失敗しました");
        setSearchResults([]);
        return;
      }
      setSearchResults(Array.isArray((data as any)?.results) ? (data as any).results : []);
      setSearchExtra([]);
      setSearchExtraHasMore(null);
      setSearchFirstHasMore(!!(data as any)?.hasMore);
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
  }, [otherId]);
  useEffect(() => {
    if (!showSearch) return;
    const t = window.setTimeout(() => { void runSearch(searchQ); }, 300);
    return () => window.clearTimeout(t);
  }, [searchQ, showSearch, runSearch]);

  const call = async (video: boolean) => {
    // 2026-11-29 2141 #12: 存在しない相手への発信はしない（ヘッダーの通話ボタン
    // 側でも無効化しているが二重の防壁。通話ログの「かけ直す」経路もここを通る）。
    if (userNotFound) return;
    // 通話ボタンの連打で POST が 2 本走り DMCallLog が 2 件できないようにする
    // (送信中ガード sendingRef と同じ方式。POST 完了で解除する)。
    if (callingRef.current) return;
    // 2026-11-22 05:41 #12: 通話中に別の相手へ発信しない。POST を先に行うと
    // 呼び出しログだけ残るため、POST の前に弾く (startOutgoingCall 側にも
    // 同じガードがあるが、こちらはログ作成を防ぐためのもの)。
    if (isCallActive()) {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "通話中です。現在の通話を終了してから発信してください", kind: "discord" } }));
      return;
    }
    callingRef.current = true;
    try {
      const partnerName = partnerUser?.displayName || allMessages.find((m: any) => m.senderId === otherId)?.sender?.displayName || "通話";
      const res = await fetch(`/api/dm/${otherId}/call`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ video }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        // 2026-11-22 1341 #17（DM側の同型）: 通話開始の失敗もネイティブ alert()
        // ではなくトーストに統一する。
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: data.error || "通話を開始できませんでした", kind: "discord" } }));
        return;
      }
      // 2026-11-29 2141 #13 [Low]: 既存の ringing ログを再利用した場合
      // (data.alreadyRinging)、サーバーはそのログの video を返す
      // (call/route.ts が { ok, video: existingRinging.video,
      // callId, alreadyRinging: true } を返すことを確認済み)。
      // 従来は自分のボタンの video をそのまま startOutgoingCall に渡し、
      // ログ (音声) と実際の通話 (ビデオ) が食い違っていた。
      // 既存ログ再利用時はログの種別を優先し、新規作成時のみボタンの種別を使う。
      // 2026-12-14 連続スイープ 1341 #8: 相手が先に発信中
      // (incoming) なら自分も発信者として入室せず、着信として
      // 応答する側に回る (着信バナーは GlobalCallManager が出す)。
      if (data.incoming) {
        mutateCallLogs();
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "相手から着信中です。着信に応答してください", kind: "discord" } }));
        return;
      }
      const effectiveVideo = data.alreadyRinging ? !!data.video : video;
      // data.callId は API 側で生成された DMCallLog の id。ここで生成済みなので
      // GlobalCallManager 側では新たに作成させず、この id をそのまま使わせる。
      startOutgoingCall(otherId, partnerName, effectiveVideo, meId, meName, data.callId);
    } catch {
      // 2026-12-13 連続スイープ 0541 #29: 通信失敗も無言にしない
      // (従来は catch が無く未処理 rejection になっていた)。
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "通話を開始できませんでした", kind: "discord" } }));
    } finally {
      callingRef.current = false;
    }
  };

  const otherState = partnerPresence[otherId];
  const otherStatusLabel = typing
    ? "入力中..."
    : otherState?.online
      ? otherState.status === "idle"
        ? "退席中"
        : otherState.status === "dnd"
          ? "取り込み中"
          : "オンライン"
      : partnerUser?.username
        ? `@${String(partnerUser.username).replace(/^@+/, "")}`
        : "オフライン";

  const uiMode = meData?.uiMode || "hybrid";
  const isXMode = uiMode === "x";

  // 読み込んだ過去分 + 最新 50 件を id 重複なしでつなげる。
  // 承認前の会話 (自分宛ての pending 申請あり) は履歴を描画しない
  // (API 側も 403 を返す。SWR の古いキャッシュが残っていても表示しないための二重の防壁)。
  const allMessages = useMemo(() => {
    // 2026-12-13 1341 #26: ブロック・却下・取消で履歴GETが403になったら、
    // 読み込み済みの古い履歴だけ表示し続けない (通話ログ側と同じ抑制)。
    if (isIncomingPending || messagesBlocked) return [];
    // 2026-11-22 05:41 #1: 取得後に期限を迎えたものも描画から外す。
    const withReplyState = (m: any) => {
      const base = mergeEditedMessage(m);
      // #15: 引用元が期限切れ・削除済みなら墓石表示にする。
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
    const live = (list: any[]) =>
      list.filter((m) => !isExpired(m) && !deletedMessageIdsRef.current.has(m.id)).map(withReplyState);
    if (!olderMessages.length) return live(safeMessages);
    // 2026-12-13 連続スイープ 0541 #29: 窓が滑って重なった行は
    // 最新 50 件側の新しいコピーを優先する (Map の上書きは
    // 挿入位置を変えないため時系列順は保たれる)。
    const byId = new Map<string, any>();
    for (const m of olderMessages) if (!isExpired(m) && !deletedMessageIdsRef.current.has(m.id)) byId.set(m.id, withReplyState(m));
    for (const m of safeMessages) if (!isExpired(m) && !deletedMessageIdsRef.current.has(m.id)) byId.set(m.id, withReplyState(m));
    return Array.from(byId.values()).sort((a: any, b: any) => {
      const d = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      return d !== 0 ? d : (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    });
  }, [olderMessages, safeMessages, isIncomingPending, messagesBlocked, isExpired, nowMs]);

  // 2026-11-26 0541 #6 [Low]: 未読 50 件超のとき「新着メッセージ」区切りが
  // ずれる問題の補正。最初の取得は最新 50 件だけから firstUnreadId を取る
  // ため、未読 60 件だと 11 件目に区切りが付く。loadMoreHistory／jumpToReply
  // で古い履歴が増えたら、allMessages 全体から最古の未読を取り直し、より古
  // い未読が見つかったときだけ区切りを上に動かす（新しい方へは動かさない。
  // markRead が olderMessages も read:true に楽観更新するため、既読済みの
  // 古いコピーを未読と誤認しない）。
  useEffect(() => {
    if (!otherId || unreadCapturedFor.current !== otherId) return;
    const idx = allMessages.findIndex((m: any) => m.senderId === otherId && !m.read);
    // 2026-11-26 1341 #3: 未読 0 件のときは区切りを消す。従来は早期 return
    // するだけで、既読化・30 秒ポーリングで read:true が返った後も区切りが
    // 会話を離れるまで残り続けていた。
    if (idx === -1) {
      if (firstUnreadId !== null) setFirstUnreadId(null);
      return;
    }
    if (firstUnreadId === null) {
      setFirstUnreadId(allMessages[idx].id);
      return;
    }
    const curIdx = allMessages.findIndex((m: any) => m.id === firstUnreadId);
    if (curIdx === -1 || idx < curIdx) setFirstUnreadId(allMessages[idx].id);
  }, [allMessages, otherId, firstUnreadId]);

  // メッセージと通話ログ(不在着信含む)を1つの時系列に統合して表示する
  const timeline = useMemo(() => {
    const msgItems = allMessages.map((m: any) => ({ type: "message" as const, id: m.id, time: m.createdAt, data: m }));
    // 2026-11-24 0541 #2: 承認前の会話では本文と同じく通話ログも描画しない
    // (allMessages が [] を返す二重の防壁と対になる。call GET 側に申請ゲートは
    // 無いためクライアント側で抑制する)。
    // 2026-11-26 0541 #4: ブロック時も同じく通話ログを描画しない。履歴 GET が
    // 403（messagesBlocked）のとき本文は隠れるのに、call GET にブロック確認が
    // 無いため通話ログだけが残ってしまっていた。承認前と同様に画面側で抑制する。
    // 2026-11-26 1341 #5: 最新 30 件 (callLogs) に読み込んだ古い分
    // (olderCallLogs) を足してから時系列に並べる。SWR の再取得で古い分が
    // 消えないよう分離してある。
    // 2026-12-10 連続スイープ 0541 #1: SWR の窓スライドで最新 30 件と
    // olderCallLogs が重なることがあるため id で重複除去する（重なった
    // 行が二重に描画されていた）。
    const callById = new Map<string, any>();
    for (const c of olderCallLogs) callById.set(c.id, c);
    for (const c of Array.isArray(callLogs) ? callLogs : []) callById.set(c.id, c);
    const allCallLogs = Array.from(callById.values());
    const callItems = isIncomingPending || messagesBlocked ? [] : allCallLogs.map((c: any) => ({ type: "call" as const, id: `call-${c.id}`, time: c.startedAt, data: c }));
    return [...msgItems, ...callItems].sort((a, b) => new Date(a.time).getTime() - new Date(b.time).getTime());
  }, [allMessages, callLogs, olderCallLogs, isIncomingPending, messagesBlocked]);

  let lastReadMineId: string | null = null;
  allMessages.forEach((m: any) => {
    if (m.senderId === meId && m.read) lastReadMineId = m.id;
  });

  // 通話時間の表示用 (Duration m:ss)
  function formatDuration(sec: number) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  // 通話履歴をメッセージ一覧に埋め込むためのマーカー
  type CallLogLike = {
    id: string; fromId: string; toId: string; video: boolean;
    status: string; startedAt: string; endedAt?: string | null; durationSec?: number;
  };
  function describeCall(log: CallLogLike): { icon: "missed" | "out" | "in" | "declined" | "cancelled" | "failed"; text: string } {
    const isOutgoing = log.fromId === meId;
    const videoText = log.video ? "ビデオ通話" : "音声通話";
    if (log.status === "ringing") {
      // 呼び出し中はまだ不在着信ではない。応答・切断の結果で missed / completed 等に更新される。
      return isOutgoing
        ? { icon: "out", text: `${videoText} (呼び出し中…)` }
        : { icon: "in", text: `${videoText}の着信…` };
    }
    if (log.status === "missed") {
      // 着信側は着信に出ていない = 「不在着信」
      // 発信側は相手が応答しなかった = 「不在着信 (相手に出られなかった)」
      return isOutgoing
        ? { icon: "missed", text: `${videoText} (相手に出られませんでした)` }
        : { icon: "missed", text: `${videoText}の不在着信` };
    }
    if (log.status === "declined") {
      return isOutgoing
        ? { icon: "declined", text: `${videoText} (相手が拒否しました)` }
        : { icon: "declined", text: `${videoText}を拒否しました` };
    }
    if (log.status === "cancelled") {
      return isOutgoing
        ? { icon: "cancelled", text: `${videoText} (発信をキャンセル)` }
        : { icon: "cancelled", text: `${videoText} (発信側がキャンセル)` };
    }
    if (log.status === "failed") {
      return { icon: "failed", text: `${videoText}に失敗` };
    }
    // completed: どちらかが発信、どちらかが着信、通話時間を表示
    const dur = Math.max(0, Number(log.durationSec || 0));
    const durLabel = dur > 0 ? ` (時間 ${formatDuration(dur)})` : "";
    return isOutgoing
      ? { icon: "out", text: `${videoText}${durLabel}` }
      : { icon: "in", text: `${videoText} (着信)${durLabel}` };
  }
  function callIconFor(icon: string, size: number) {
    if (icon === "missed") return <PhoneMissed size={size} />;
    if (icon === "in") return <PhoneIncoming size={size} />;
    if (icon === "out") return <PhoneCall size={size} />;
    return <PhoneOff size={size} />;
  }

  return (
    <div className="flex-1 flex flex-col overflow-hidden discord-chat-shell relative">
      <header className={`discord-chat-header max-sm:!gap-2 max-sm:!px-2 ${screenshotProtection && windowHidden ? "select-none" : ""}`} style={screenshotProtection && windowHidden ? { filter: "blur(10px)" } : undefined}>
        <Link href="/dm" className="discord-chat-back inline-flex min-w-[44px] min-h-[44px] shrink-0 items-center justify-center gap-1 max-sm:rounded-full max-sm:bg-tertiary" aria-label="DM一覧に戻る" title="DM一覧に戻る">
          <span aria-hidden>←</span>
          <span className="hidden text-sm font-semibold sm:inline">戻る</span>
        </Link>
        {/* 2026-12-16 日次 #12: 相手名・アバターからプロフィールへ行けるようにする。 */}
        {partnerUser?.username ? (
          <Link href={`/profile/${partnerUser.username}`} className="relative shrink-0" title="プロフィールを見る">
            <Avatar src={partnerUser?.avatarUrl} name={partnerUser?.displayName} size={40} />
            <span className={`presence-dot ${otherState?.online ? otherState.status || "online" : ""}`} />
          </Link>
        ) : (
          <div className="relative shrink-0">
            <Avatar src={partnerUser?.avatarUrl} name={partnerUser?.displayName} size={40} />
            <span className={`presence-dot ${otherState?.online ? otherState.status || "online" : ""}`} />
          </div>
        )}
        <div className="flex-1 min-w-0">
          <div className="discord-chat-title">{userNotFound ? "ユーザーが見つかりません" : partnerUser?.username ? <Link href={`/profile/${partnerUser.username}`} className="hover:underline">{partnerUser?.displayName || "会話"}</Link> : (partnerUser?.displayName || "会話")}</div>
          <div className="discord-chat-subtitle">
            {typing ? (
              <span className="inline-flex items-center gap-1.5 accent font-medium">
                <span className="typing-strip-dots">
                  <span />
                  <span />
                  <span />
                </span>
                {otherStatusLabel}
              </span>
            ) : (
              otherStatusLabel
            )}
          </div>
        </div>
        {(disappearSeconds > 0 || screenshotProtection) && (
          <div className="hidden sm:flex items-center gap-1.5 shrink-0">
            {disappearSeconds > 0 && (
              <span className="flex items-center gap-1 rounded-full bg-tertiary px-2 py-1 text-xs text-muted" title={`消えるメッセージ: ${disappearLabel(disappearSeconds)}（自分の送信分のみ）`}>
                <Timer size={13} />{disappearLabel(disappearSeconds)}（自分のみ）
              </span>
            )}
            {screenshotProtection && (
              <span className="flex items-center gap-1 rounded-full bg-tertiary px-2 py-1 text-xs text-muted" title="スクショ防止オン">
                <ShieldCheck size={13} />防止
              </span>
            )}
          </div>
        )}
        <div className="flex items-center gap-1">
          <button onClick={() => (showSearch ? closeSearch() : setShowSearch(true))} disabled={userNotFound || messagesBlocked} className="discord-chat-header-btn min-w-[36px] min-h-[44px] sm:min-w-[44px] disabled:opacity-40 disabled:cursor-not-allowed" title={userNotFound ? "ユーザーが見つかりません" : messagesBlocked ? blockedDisplayText : "会話内を検索"}><Search size={18} /></button>
          <button onClick={() => call(false)} disabled={callDisabled || userNotFound || messagesBlocked} className="discord-chat-header-btn min-w-[36px] min-h-[44px] sm:min-w-[44px] disabled:opacity-40 disabled:cursor-not-allowed" title={userNotFound ? "ユーザーが見つかりません" : messagesBlocked ? blockedDisplayText : (callDisabled ? "フレンド同士のみ通話できます" : "音声通話")}><Phone size={18} /></button>
          <button onClick={() => call(true)} disabled={callDisabled || userNotFound || messagesBlocked} className="discord-chat-header-btn min-w-[36px] min-h-[44px] sm:min-w-[44px] disabled:opacity-40 disabled:cursor-not-allowed" title={userNotFound ? "ユーザーが見つかりません" : messagesBlocked ? blockedDisplayText : (callDisabled ? "フレンド同士のみ通話できます" : "ビデオ通話")}><Video size={18} /></button>
          <div className="relative">
            <button onClick={() => setShowNotifMenu((v) => !v)} disabled={!notifyLoaded || userNotFound || messagesBlocked} className={`discord-chat-header-btn min-w-[36px] min-h-[44px] sm:min-w-[44px] ${showNotifMenu ? "is-active" : ""} disabled:opacity-40 disabled:cursor-not-allowed`} title={userNotFound ? "ユーザーが見つかりません" : messagesBlocked ? blockedDisplayText : "通知設定"}>
              {notifyLevel === "none" ? <BellOff size={18} /> : <Bell size={18} />}
            </button>
            {showNotifMenu && (
              <div className="absolute right-0 top-full mt-2 w-44 rounded-xl border border-app bg-secondary shadow-2xl z-50 py-1">
                {NOTIFY_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => void setNotifyLevel(opt.value)}
                    className="w-full flex items-center justify-between gap-2 px-3 py-2 text-sm text-left hover:bg-tertiary"
                  >
                    <span>{opt.label}</span>
                    {notifyLevel === opt.value && <Check size={14} />}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="relative">
            <button onClick={() => setShowPrivacyMenu((v) => !v)} disabled={!privacyLoaded || userNotFound} className={`discord-chat-header-btn min-w-[36px] min-h-[44px] sm:min-w-[44px] ${showPrivacyMenu ? "is-active" : ""} disabled:opacity-40`} title={userNotFound ? "ユーザーが見つかりません" : (privacyLoaded ? "プライバシー設定" : "プライバシー設定を読み込み中…")}>
              <Shield size={18} />
            </button>
            {showPrivacyMenu && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setShowPrivacyMenu(false)} />
                <div className="absolute right-0 top-full mt-2 w-72 max-w-[calc(100vw-1rem)] max-h-[calc(100dvh-5rem)] overflow-y-auto rounded-xl border border-app bg-secondary shadow-2xl z-50 p-3">
                  <div className="text-xs text-muted uppercase mb-2">プライバシー設定</div>
                  <div className="text-sm font-bold mb-1.5">消えるメッセージ</div>
                  <div className="flex flex-wrap gap-1.5 mb-3">
                    {DISAPPEAR_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        disabled={!privacyLoaded}
                        onClick={() => void savePrivacy({ disappearSeconds: opt.value })}
                        className={`px-2.5 py-1.5 rounded-full text-xs border disabled:opacity-40 ${disappearSeconds === opt.value ? "accent-bg text-white border-transparent" : "border-app hover:bg-tertiary"}`}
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
                      className={`relative w-11 h-6 rounded-full shrink-0 transition-colors disabled:opacity-40 before:absolute before:inset-x-0 before:-inset-y-2.5 before:content-[''] ${ownScreenshotProtection ? "accent-bg" : "bg-tertiary"}`}
                    >
                      <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all ${ownScreenshotProtection ? "left-[22px]" : "left-0.5"}`} />
                    </button>
                  </div>
                  {partnerScreenshotProtection && (
                    <p className="text-xs text-muted leading-relaxed mb-1">相手がスクショ防止をオンにしているため、この会話では有効です。</p>
                  )}
                  <p className="text-xs text-muted leading-relaxed">
                    スクショ防止は抑止のための機能です。画面から離れると内容が隠れ、透かしが入りますが、スクショを完全に防ぐことはできません。
                  </p>
                </div>
              </>
            )}
          </div>
        </div>
      </header>

      {showSearch && !messagesBlocked && !userNotFound && (
        <div className="px-4 py-2 border-b border-app bg-tertiary/40">
          <div className="flex items-center gap-2">
            <Search size={16} className="text-muted shrink-0" />
            <input
              className="input flex-1"
              placeholder={'会話内を検索（from:名前 / 空白入りは from:"名前 苗字" / has:画像・ボイス / since:日付）'}
              value={searchQ}
              onChange={(e) => setSearchQ(e.target.value)}
              autoFocus
            />
            <button onClick={closeSearch} className="text-muted hover:text-primary inline-flex min-w-[44px] min-h-[44px] items-center justify-center" title="検索を閉じる" aria-label="検索を閉じる"><X size={16} /></button>
          </div>
          {searching && <div className="text-xs text-muted mt-2">検索中…</div>}
          {searchError && <div className="text-xs text-red-400 mt-2">{searchError}</div>}
          {!searching && !searchError && searchQ.trim() && searchList.length === 0 && (
            <>
              <div className="text-xs text-muted mt-2">「{searchQ.trim()}」に一致するメッセージが見つかりませんでした</div>
              {/* 2026-12-11 連続スイープ 2141 #2: 0件時にも窓切り注意書きと
                  「さらに表示」を出す（直近500件に一致が無くても古い方に
                  一致があるかもしれないため）。 */}
              {searchWindowLimited && (
                <div className="text-xs text-muted mt-1">直近500件の中から検索しています</div>
              )}
              {searchHasMore && (
                <div className="pt-1">
                  <button type="button" className="btn-ghost border border-app text-xs w-full py-1.5 rounded-lg" onClick={() => void loadMoreSearch()} disabled={searchLoadingMore}>
                    {searchLoadingMore ? "読み込み中…" : "さらに表示"}
                  </button>
                </div>
              )}
            </>
          )}
          {searchList.length > 0 && (
            <div className="mt-2 max-h-64 overflow-y-auto space-y-1">
              {searchList.map((r: any) => (
                <button
                  key={r.id}
                  onClick={() => { closeSearch(); void jumpToReply(r.id); }}
                  className="w-full text-left px-2 py-1.5 rounded-lg hover:bg-tertiary"
                >
                  <span className="block text-xs text-muted">{r.sender?.displayName || r.sender?.username || ""}・{r.createdAt ? new Date(r.createdAt).toLocaleString() : ""}</span>
                  <span className="block text-sm truncate">{r.content || (r.images?.length || r.imageUrl ? searchResultAttachmentLabel(r) : "")}</span>
                </button>
              ))}
              {/* 2026-12-09 日次 #4: 50件で打ち切られることを伝え、「さらに表示」で古い一致へ辿る。 */}
              {searchHasMore && (
                <div className="pt-1">
                  {/* 2026-12-13 1341 #28: hasMore は検索窓500件が満杯でも
                      true になるため、表示済みが50件のときだけ出す。 */}
                  {searchList.length >= 50 && (
                    <div className="text-xs text-muted px-2 pb-1">50件で切れています</div>
                  )}
                  <button type="button" className="btn-ghost border border-app text-xs w-full py-1.5 rounded-lg" onClick={() => void loadMoreSearch()} disabled={searchLoadingMore}>
                    {searchLoadingMore ? "読み込み中…" : "さらに表示"}
                  </button>
                </div>
              )}
              {searchWindowLimited && (
                <div className="text-xs text-muted px-2 pt-1">直近500件の中から検索しています</div>
              )}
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
      {isIncomingPending && (
        <div className="px-4 py-3 border-b border-app bg-tertiary/40 flex items-center gap-3 flex-wrap">
          <div className="flex-1 min-w-0 text-sm">
            <span className="font-bold">{partnerUser?.displayName || "このユーザー"}</span> からのメッセージ申請です。承認すると返信できます。
          </div>
          <button className="btn text-sm disabled:opacity-40" disabled={respondingRequest} onClick={() => respondRequest("accept")}>承認する</button>
          <button className="btn-ghost border border-app text-sm text-red-400 disabled:opacity-40" disabled={respondingRequest} onClick={() => respondRequest("decline")}>削除する</button>
          <button className="btn-ghost border border-app text-sm text-red-400 inline-flex items-center gap-1" onClick={() => void blockPartner()}><Ban size={14} /> ブロック</button>
        </div>
      )}
      {isOutgoingPending && (
        <div className="px-4 py-2 border-b border-app text-sm text-muted flex items-center gap-3 flex-wrap">
          <span className="flex-1 min-w-0">
            承認待ちです。{partnerUser?.displayName || "相手"} が承認するまで、相手にメッセージは表示されません。
          </span>
          <button type="button" className="btn-ghost border border-app text-sm shrink-0" onClick={() => void cancelRequest()}>取り消す</button>
        </div>
      )}
      {(isOutgoingCancelled || isOutgoingDeclined) && (
        <div className="px-4 py-2 border-b border-app bg-tertiary/40 text-sm text-muted">
          {isOutgoingCancelled
            ? "メッセージ申請を取り消したため、しばらくの間は送信しても相手に表示されません。期間が過ぎてから送信すると再び申請になります。"
            : "メッセージ申請が却下されたため、しばらくの間は送信しても相手に表示されません。期間が過ぎてから送信すると再び申請になります。"}
        </div>
      )}

      <div className="flex-1 relative overflow-hidden">
        <div ref={messagesViewportRef} className="h-full overflow-y-auto discord-chat-scroll" onContextMenu={screenshotProtection ? (e) => e.preventDefault() : undefined}>
          <div className={screenshotProtection ? "select-none" : undefined} style={screenshotProtection && windowHidden ? { filter: "blur(10px)" } : undefined}>
        {messagesError && (
          <div className="px-4 py-6 text-center text-sm text-muted">{messagesError}</div>
        )}
        {/* 2026-11-22 1341 #10: 通信障害時は「会話を始めよう」の空表示にせず、
            エラー表示＋再試行ボタンを出す（SWR の error。{error} JSON の
            messagesError とは別経路）。 */}
        {messagesLoadError && !messagesError && (
          <div className="px-4 py-6 text-center">
            {userNotFound ? (
              <div className="text-sm text-muted">ユーザーが見つかりません</div>
            ) : messagesBlocked ? (
              // 2026-12-06 日次 #4: ブロック中の 403 は通信障害ではなく
              // ブロックのため表示できない。汎用エラー＋再試行は出さない。
              // 2026-12-07 2141 #3: 却下 403 は却下の文言で出す。
              <div className="text-sm text-muted">{blockedDisplayText}</div>
            ) : (
              <>
                <div className="text-sm text-muted">メッセージの読み込みに失敗しました</div>
                <button type="button" className="btn text-sm mt-3" onClick={() => mutate()}>再試行する</button>
              </>
            )}
          </div>
        )}
        {!messagesError && !messagesLoadError && safeMessages.length > 0 && hasMoreHistory && (
          <button type="button" className="load-more-history" onClick={loadMoreHistory} disabled={loadingMore}>
            {loadingMore ? "読み込み中…" : "さらに古いメッセージを読み込む"}
          </button>
        )}
        {/* 2026-11-26 1341 #5: 通話履歴も 30 件より古い分を遡れるようにする。
            初回 30 件ちょうど（または読み込み済みの古い分あり）のときだけ出す。 */}
        {!messagesError && !messagesLoadError && hasMoreCalls && ((Array.isArray(callLogs) && callLogs.length >= 30) || olderCallLogs.length > 0) && (
          <button type="button" className="load-more-history" onClick={loadMoreCalls} disabled={loadingMoreCalls}>
            {loadingMoreCalls ? "読み込み中…" : "さらに古い通話を読み込む"}
          </button>
        )}
        {!timeline.length && !messagesError && !messagesLoadError ? (
          <div className="discord-chat-empty">
            <Avatar src={partnerUser?.avatarUrl} name={partnerUser?.displayName} size={84} />
            <h2 className="discord-chat-empty-title">{partnerUser?.displayName || "このユーザー"}との会話を始めよう</h2>
          </div>
        ) : (
          timeline.map((item, idx) => {
            const prevItem = timeline[idx - 1];
            const showDateDivider = !prevItem || !isSameDay(prevItem.time, item.time);

            if (item.type === "call") {
              const log = item.data;
              const { icon, text } = describeCall(log);
              const isMissed = log.status === "missed" && log.toId === meId;
              return (
                <div key={item.id}>
                  {showDateDivider && (
                    <div className="discord-day-divider">
                      <span>{formatDayDivider(item.time)}</span>
                    </div>
                  )}
                  {isXMode ? (
                    <div className="dm-call-chip-wrap">
                      <div className={`dm-call-chip ${isMissed ? "is-missed" : ""}`}>
                        {callIconFor(icon, 13)}
                        <span>{text}</span>
                        <span className="dm-call-chip-time">{formatClockTime(item.time)}</span>
                        {isMissed && (
                          <button onClick={() => call(log.video)} className="dm-call-chip-action">かけ直す</button>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="message-row discord-message-row is-spaced">
                      <div className="discord-message-avatar-slot">
                        <div className={`dm-call-icon-badge dm-call-icon-${icon}`}>{callIconFor(icon, 18)}</div>
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="discord-message-heading">
                          <span className="discord-message-author">通話</span>
                          <span className="discord-message-meta">{formatMetaDate(item.time)}</span>
                        </div>
                        <div className={`discord-message-surface dm-call-surface ${isMissed ? "is-missed" : ""}`}>
                          <span>{text}</span>
                          {isMissed && (
                            <button onClick={() => call(log.video)} className="dm-call-callback-btn">かけ直す</button>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            }

            const m = item.data;
            const prevMsg = prevItem?.type === "message" ? prevItem.data : null;
            const isMine = m.senderId === meId;
            const isEditing = editingId === m.id;
            const reactions = aggregateReactions(m.reactions, meId);
            // 2026-11-22 1341 #11: imageUrl 単体のDM（API直叩き等）も描画する。
            // 従来は m.images しか見ず、imageUrl だけの行が空の吹き出しになった。
            const imageUrls = m.images?.length ? m.images : m.imageUrl ? [m.imageUrl] : [];
            const startsBlock = !prevMsg || prevItem?.type !== "message" || prevMsg.senderId !== m.senderId || !isSameDay(prevMsg.createdAt, m.createdAt) || timeDiff(prevMsg.createdAt, m.createdAt) > GROUP_WINDOW_MS;
            const authorName = isMine ? meData?.displayName || meName || "あなた" : m.sender?.displayName || partnerUser?.displayName || "ユーザー";
            const authorAvatar = isMine ? meData?.avatarUrl || (session?.user as any)?.image || null : m.sender?.avatarUrl || partnerUser?.avatarUrl || null;

            return (
              <div key={m.id}>
                {/* 2026-11-26 0541 #5: ギャップが残っているとき（自動埋めの失敗・
                    上限到達時）は、ギャップ境界（最新 50 件の最古）の直上に手動の
                    読み込みボタンを出す。自動埋めが成功すれば historyGap が消え、
                    このボタンは出ない。 */}
                {historyGap?.boundaryId === m.id && (
                  <button
                    type="button"
                    className="load-more-history"
                    onClick={() => void fillHistoryGap({ id: historyGap.boundaryId, createdAt: historyGap.boundaryCreatedAt }, new Set(olderMessages.map((mm: any) => mm.id)), historyGap.targetIds ? new Set(historyGap.targetIds) : undefined)}
                    disabled={fillingGap}
                  >
                    {fillingGap ? "読み込み中…" : "間のメッセージを読み込む"}
                  </button>
                )}
                {showDateDivider && (
                  <div className="discord-day-divider">
                    <span>{formatDayDivider(m.createdAt)}</span>
                  </div>
                )}
                {firstUnreadId === m.id && (
                  <div className="discord-new-divider" role="separator" aria-label="ここから新着メッセージ">
                    <span>新着メッセージ</span>
                  </div>
                )}

                <div data-message-id={m.id} className={`message-row discord-message-row ${startsBlock ? "is-spaced" : "is-compact"} ${replyHighlightId === m.id ? "is-reply-highlight" : ""} ${activeActionsId === m.id ? "actions-tapped" : ""}`} onClick={(e) => { if ((e.target as HTMLElement).closest("button, a, input, textarea, select")) return; if (typeof window !== "undefined" && window.matchMedia("(hover: none)").matches) { setActiveActionsId((prev) => (prev === m.id ? null : m.id)); } }}>
                  <div className="discord-message-avatar-slot">
                    {startsBlock ? <Avatar src={authorAvatar} name={authorName} size={40} /> : <div className="w-10 h-10" />}
                  </div>

                  <div className="flex-1 min-w-0">
                    {startsBlock ? (
                      <div className="discord-message-heading">
                        <span className="discord-message-author">{authorName}</span>
                        <span className="discord-message-meta">{formatMetaDate(m.createdAt)}</span>
                      </div>
                    ) : null}

                    <div className="relative group/message">
                      {!isEditing && (
                        <div className="message-actions-bar right-0 top-0">
                          <span className="message-action-emoji-picker" onClick={(e) => e.stopPropagation()}>
                            <EmojiPicker align="right" onSelect={(emoji) => react(m.id, emoji)} />
                          </span>
                          <button onClick={() => beginReply(m)} className="message-action-btn" title="返信" aria-label="返信"><CornerUpLeft size={16} /></button>
                          {/* 2026-12-09 日次 #7: DMメッセージの転送（DM・グループDMへ）。 */}
                          <button onClick={() => setForwardMessage(m)} className="message-action-btn" title="転送" aria-label="転送"><Forward size={16} /></button>
                          {isMine && !!m.content && <button onClick={() => startEdit(m)} className="message-action-btn" title="編集" aria-label="編集"><Pencil size={16} /></button>}
                          {isMine && <span className="message-actions-divider" aria-hidden />}
                          {isMine && <button onClick={(e) => deleteMessage(m.id, e.shiftKey)} className="message-action-btn is-danger" title="削除(Shift+クリックで確認なしで削除)" aria-label="削除"><Trash2 size={16} /></button>}
                        </div>
                      )}

                      <div className={`discord-message-surface ${startsBlock ? "is-block-start" : ""} ${isMine ? "is-self" : "is-other"}`}>
                        {isEditing ? (
                          <div className="p-2 rounded-xl bg-black/10">
                            {/* 2026-12-09 日次 #3: 編集UIを単行 input から textarea に替える。
                                従来は <input type=text> が改行を除去し、改行入りDMの編集で
                                全体が1行につながった。Enter＝保存・Shift+Enter＝改行。 */}
                            <textarea
                              className="input flex-1 w-full resize-none"
                              rows={3}
                              value={editText}
                              onChange={(e) => setEditText(e.target.value)}
                              onKeyDown={(e) => {
                                // 2026-12-13 日次 #3: IME 変換確定の Enter で保存しない。
                                if (e.nativeEvent.isComposing) return;
                                if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); saveEdit(); }
                                if (e.key === "Escape") setEditingId(null);
                              }}
                              autoFocus
                            />
                            <div className="flex items-center justify-between gap-2 mt-1">
                              <span className="text-[11px] text-white/60">{editText.trim().length > 0 ? `${editText.trim().length}/2000字` : "Enterで保存・Shift+Enterで改行"}</span>
                              <span className="flex items-center gap-1">
                                <button onClick={saveEdit} disabled={!editText.trim() || savingEdit} title={editText.trim() ? "保存" : "メッセージが空です"} className="text-white disabled:opacity-40"><Check size={16} /></button>
                                <button onClick={() => setEditingId(null)} className="text-white/80"><X size={16} /></button>
                              </span>
                            </div>
                          </div>
                        ) : (
                          <>
                            {/* 2026-12-07 連続スイープ 0541 #10: 墓石 (deleted / expired) のときはジャンプ先が無いため onClick を付けない。ReplyReference 側で文言表示になる。 */}
                            {m.replyTo && <ReplyReference message={m.replyTo} mine={isMine} onClick={m.replyTo.deleted || m.replyTo.expired ? undefined : () => jumpToReply(m.replyTo.id)} />}
                            {m.content && (
                              <div className="discord-message-text">
                                <MentionText content={m.content} edited={!!m.editedAt} />
                              </div>
                            )}
                            <AttachmentGrid urls={imageUrls} maxSize={220} protectedMode={screenshotProtection} watermarkText={watermarkText} allowPrivateFolders={["dm"]} />
                            {!startsBlock && (
                              <div className="discord-message-foot">
                                <span title={new Date(m.createdAt).toLocaleString("ja-JP")}>{formatClockTime(m.createdAt)}</span>
                              </div>
                            )}
                            <ReactionBar reactions={reactions} onToggle={(emoji) => react(m.id, emoji)} dmMessageId={m.id} showAddButton={false} />
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                {isMine && m.id === lastReadMineId && (
                  <div className="text-[11px] text-muted text-right mt-0.5 mr-5 flex items-center justify-end gap-1">
                    <CheckCheck size={11} /> 既読
                  </div>
                )}
              </div>
            );
          })
        )}
          </div>
          <div ref={bottomRef} />
          {newMessageCount > 0 && !isNearBottom && (
            <button type="button" className="new-message-jump new-message-jump-latest" onClick={jumpToLatest}>
              <span className="new-message-jump-dot" />
              {newMessageCount}件の新着メッセージ
              <ChevronDown size={16} />
            </button>
          )}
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

      <div className="chat-composer discord-chat-composer mobile-composer-shell relative" style={screenshotProtection && windowHidden ? { filter: "blur(10px)" } : undefined}>
        {isIncomingPending ? null : userNotFound ? (
          <div className="px-4 py-3 text-center text-sm text-muted">ユーザーが見つかりません</div>
        ) : messagesBlocked ? (
          // 2026-12-06 日次 #4: ブロック中はコンポーザーを出さず、送れない
          // 入力欄で失敗を繰り返させない（userNotFound と同列の扱い）。
          // 2026-12-07 2141 #3: 却下 403 は却下の文言で出す。
          <div className="px-4 py-3 text-center text-sm text-muted">{blockedDisplayText}</div>
        ) : otherId === meId ? (
          // 2026-12-04 1341 #5: 自分宛ての DM は送信できない (検索 API 側で
          // 自分を除外済みだが、直 URL で開けた場合の死にコンポーザー対策)。
          <div className="px-4 py-3 text-center text-sm text-muted">自分自身にはDMを送信できません</div>
        ) : (
          <>
        {replyTo && (
          <div className="chat-composer-reply">
            <ReplyComposerBanner message={replyTo} onClear={() => setReplyTo(null)} />
          </div>
        )}
        {images.length > 0 && (
          <div className="chat-composer-attachments">
            <ImageUploadButton key={otherId} images={images} setImages={guardedSetImages} folder="dm" onUploadingChange={handleUploadingChange} />
          </div>
        )}
        {showGif && <GifPicker onSelect={addGif} onClose={() => setShowGif(false)} />}
        <div className="chat-composer-row">
          {images.length === 0 && <ImageUploadButton key={otherId} images={images} setImages={guardedSetImages} folder="dm" onUploadingChange={handleUploadingChange} />}
          <MentionInput
            className="chat-composer-input"
            placeholder={`@${partnerUser?.username || "相手"} にメッセージを送信`}
            value={text}
            onChange={(value) => {
              setText(value);
              // 2026-11-23 RT-P1-4: 入力が空になったら active:false を即送る。
              if (!value.trim()) {
                if (dmTypingActiveRef.current) {
                  dmTypingActiveRef.current = false;
                  lastTypingEmitRef.current = 0;
                  getSocket().emit("dm:typing", { from: meId, to: otherId, active: false });
                }
                return;
              }
              // キーストロークごとの送信はやめ、2 秒に 1 回までにする。
              const now = Date.now();
              if (now - lastTypingEmitRef.current > 2000) {
                lastTypingEmitRef.current = now;
                dmTypingActiveRef.current = true;
                getSocket().emit("dm:typing", { from: meId, to: otherId, active: true });
              }
            }}
            onSubmit={send}
            mobileEnterCreatesNewLine
            // 2026-12-09 日次 #2・#6: チャンネルと同じく multiline＋2000字上限。
            // multiline だけだと Enter が改行になるため submitOnEnter も渡し、
            // Enter＝送信・Shift+Enter＝改行にする。
            multiline
            submitOnEnter
            maxLength={2000}
            onFiles={(files) => void handlePasteFiles(files)}
            onArrowUp={editLastOwnMessage}
          />
          <button onClick={() => setShowGif((v) => !v)} className="chat-composer-icon-btn" title="GIF" aria-label="GIF">
            <span className="text-[11px] font-extrabold leading-none">GIF</span>
          </button>
          <VoiceMessageRecorder folder="dm" disabled={images.length >= 4} generationRef={sendGenerationRef} resetKey={otherId} onRecorded={addRecorded} />
          <button className="chat-composer-send shrink-0" onClick={send} disabled={uploadingImages || (!text.trim() && images.length === 0)} aria-label="送信"><Send size={16} /></button>
        </div>
        {/* 2026-12-09 日次 #6: 残り字数カウンター（入力があるときだけ表示）。 */}
        {text.trim().length > 0 && (
          <div className="text-right text-[11px] text-muted px-1 pt-1">残り{Math.max(0, 2000 - text.trim().length)}字</div>
        )}
          </>
        )}
      </div>

      {/* 2026-11-26 1341 #6: 黒オーバーレイはメッセージ一覧の内側ではなく
          ルート直下に置き、ヘッダー＋コンポーザー（入力中の下書き・添付サムネイル）
          まで覆う。従来は一覧コンテナの内側だったため、ヘッダー（相手名・
          アバター）とコンポーザーが隠れず、下書きが覗かれた。 */}
      {screenshotProtection && windowHidden && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/70 pointer-events-none">
          <span className="text-white/90 text-sm font-bold px-4 py-2 rounded-full bg-black/50">非表示にしています</span>
        </div>
      )}
      {/* 2026-12-09 日次 #7: DMメッセージからの転送モーダル。 */}
      {forwardMessage && <ForwardMessageModal sourceType="dm" sourceId={otherId} message={forwardMessage} onClose={() => setForwardMessage(null)} />}
    </div>
  );
}

function isSameDay(a: Date | string, b: Date | string) {
  const ad = new Date(a);
  const bd = new Date(b);
  return ad.toDateString() === bd.toDateString();
}

function timeDiff(a: Date | string, b: Date | string) {
  return Math.abs(new Date(b).getTime() - new Date(a).getTime());
}

function formatDayDivider(date: Date | string) {
  return new Date(date).toLocaleDateString("ja-JP", {
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "short",
  });
}

function formatMetaDate(date: Date | string) {
  return new Date(date).toLocaleString("ja-JP", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}
