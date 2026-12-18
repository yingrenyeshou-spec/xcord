"use client";
import { useCallback, useEffect, useMemo, useRef, useState, Fragment } from "react";
import useSWR from "swr";
import Link from "next/link";
import { Heart, Repeat2, UserPlus, MessageCircle, Mail, AtSign, Smile, Hash, Megaphone, Bell, Gamepad2, Shield, Users, Crown, Flag, ChevronDown, Phone, BadgeCheck, KeyRound, Trash2 } from "lucide-react";
import ExperiencePageHeader from "@/components/ExperiencePageHeader";
import { timeAgo } from "@/lib/utils";
import Avatar from "@/components/Avatar";
import UserBadge from "@/components/UserBadge";
import { refreshUnreadSoon } from "@/lib/unreadSync";

const fetcher = (url: string) =>
  fetch(url).then((r) => {
    if (!r.ok) throw new Error(`通知の取得に失敗しました (${r.status})`);
    return r.json();
  });

// タブごとの種別絞り込み（API の ?type= に渡すカンマ区切り）。
const TYPE_PARAMS: Record<string, string> = {
  mention: "mention",
  like: "like,reaction",
  comment: "comment",
  // 2026-12-07 blitz C1フォローアップ: friend_accepted もフォロー系
  // （follow_request と同じく「フォロー」絞り込みに含める）。
  follow: "follow,follow_request,friend_accepted",
  // 2026-12-13 連続スイープ 0741 #27: リポスト／投稿通知の絞り込み。
  repost: "repost",
  post: "post",
  // 2026-12-08 連続スイープ 0741 #12: グループ通知とお知らせ・その他
  // の絞り込み（TYPE_FILTERS の新項目用）。
  group: "group_invite,group_admin_promoted,group_admin_demoted,group_owner_transferred,group_call_started,group_call_ended",
  other: "announcement,game_hosted,report_resolved,verification_reviewed,report_removed,password_reset",
};
// 2026-11-27 AI-UI第3波 3-4: タブは本家Xと同じ3つ（すべて／メンション／
// 未読のみ）。残りの種類（いいね・返信・フォロー）は下の「種類」
// フィルターメニューへ移し、API の type パラメータで絞り込む機能は残す。
const TABS = [
  { id: "all", label: "すべて" },
  { id: "mention", label: "メンション" },
  { id: "unread", label: "未読のみ" },
] as const;
const TYPE_FILTERS = [
  { id: "all", label: "すべて" },
  { id: "like", label: "いいね" },
  { id: "comment", label: "返信" },
  { id: "follow", label: "フォロー" },
  { id: "repost", label: "リポスト" },
  { id: "post", label: "投稿通知" },
  // 2026-12-08 連続スイープ 0741 #12: 従来は上記4つだけで、グループ・
  // 全体通知・ゲーム開催に絞れなかった。
  { id: "group", label: "グループ" },
  { id: "other", label: "お知らせ・その他" },
] as const;

// 一覧の行を一意に識別するキー（描画の key と同じ考え方。返信グループは
// id が無いので type:postId で代用する）。
const rowKey = (n: any) => n.id || `${n.type}:${n.entityId}`;

export default function NotificationsPage() {
  const [tab, setTab] = useState<(typeof TABS)[number]["id"]>("all");
  // 「種類」フィルター（すべて／いいね／返信／フォロー）。メンションタブは
  // それ自体が種別絞り込みのため、メンションへ切り替えると「すべて」に戻す。
  const [typeFilter, setTypeFilter] = useState<(typeof TYPE_FILTERS)[number]["id"]>("all");
  const [typeMenuOpen, setTypeMenuOpen] = useState(false);
  const handleTabChange = (id: (typeof TABS)[number]["id"]) => {
    setTab(id);
    if (id === "mention") setTypeFilter("all");
    setTypeMenuOpen(false);
  };
  // 実効する ?type= 値。メンションタブは mention 固定、それ以外は
  // 「種類」フィルターの選択に従う（「すべて」なら絞り込みなし）。
  const typeParam =
    tab === "mention" ? TYPE_PARAMS.mention : typeFilter !== "all" ? TYPE_PARAMS[typeFilter] : null;
  // 2026-11-28 日次 #2: 「未読のみ」タブは ?unread=1 を付けて API 側で
  // 未読だけを取る（最新 200 件の窓の外の未読も拾う）。
  const unreadParam = tab === "unread" ? "unread=1" : null;
  const swrKey = typeParam
    ? `/api/notifications?type=${typeParam}${unreadParam ? `&${unreadParam}` : ""}`
    : unreadParam
      ? `/api/notifications?${unreadParam}`
      : "/api/notifications";
  const { data, error, mutate } = useSWR(swrKey, fetcher, { shouldRetryOnError: false });

  // 2026-11-21 B2 (0741 #3): 一覧 API は {items, nextCursor, nextCursorId} を
  // 返す。旧形式 (配列) が返ってきた場合も読めるよう両対応する。
  // 2026-12-10 連続スイープ 0741 #14: 返信グループ専用カーソル
  // (nextReplyCursor/nextReplyCursorId) も返す。通知行のカーソルとは独立。
  const baseItems: any[] = Array.isArray(data) ? data : (data?.items ?? []);
  const [extraItems, setExtraItems] = useState<any[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  // 2026-12-10 連続スイープ 0741 #14: 返信グループ専用カーソルも保持する。
  // 通知行のカーソルとは独立に進み、どちらか一方が残っていれば「もっと見る」を出す。
  const nextCursorRef = useRef<{ cursor: string | null; cursorId: string | null; replyCursor: string | null; replyCursorId: string | null }>({ cursor: null, cursorId: null, replyCursor: null, replyCursorId: null });
  // タブ切替時は追加分を捨てる。
  useEffect(() => {
    setExtraItems([]);
    setLoadingMore(false);
  }, [swrKey]);
  // 先頭ページの nextCursor を覚えておく。
  // 2026-12-06 日次 #15: リセットは swrKey（タブ／種類フィルター）の変化時に
  // 限定する。従来は [data] 依存で再検証のたびに先頭ページのカーソルへ戻り、
  // loadMore が進めたカーソルが消えて同じページを再取得していた。
  const cursorSyncedKeyRef = useRef<string | null>(null);
  // 2026-12-13 連続スイープ 1541 #15: 先頭行のキーと loadMore 世代。
  // 再検証で先頭が変わるとページ境界の1件が baseItems から押し出され、
  // 進んだカーソルの先にあるため二度と取得できなかった。
  const headKeyRef = useRef<string | null>(null);
  const loadEpochRef = useRef(0);
  // 2026-12-13 連続スイープ 2341 #28: loadMore の開始世代。古い
  // 読み込みの finally が新しい読み込みの loadingMore を消さないため。
  const loadMoreSeqRef = useRef(0);
  // 2026-12-10 連続スイープ 1541 #8: loadMore の世代ガード用に最新の swrKey
  // を ref で保持する (タブ／種類切替時に飛行中の fetch の結果を捨てるため)。
  const swrKeyRef = useRef(swrKey);
  useEffect(() => {
    swrKeyRef.current = swrKey;
  }, [swrKey]);
  useEffect(() => {
    if (!data) return;
    const items: any[] = Array.isArray(data) ? data : ((data as any)?.items ?? []);
    const headKey = items.length > 0 ? `${rowKey(items[0])}:${items[0].createdAt ?? ""}` : "";
    if (cursorSyncedKeyRef.current === swrKey) {
      // 先頭が変わった再検証では追加分とカーソルをリセットし直す。
      // 境界の1件が押し出されて消えるのを防ぐ (追加分は再取得できる)。
      if (headKeyRef.current !== null && headKeyRef.current !== headKey) {
        headKeyRef.current = headKey;
        loadEpochRef.current += 1;
        setExtraItems([]);
        setLoadingMore(false);
        setHasMore(!!((data as any)?.nextCursor || (data as any)?.nextReplyCursor));
        nextCursorRef.current = { cursor: (data as any)?.nextCursor ?? null, cursorId: (data as any)?.nextCursorId ?? null, replyCursor: (data as any)?.nextReplyCursor ?? null, replyCursorId: (data as any)?.nextReplyCursorId ?? null };
      }
      return;
    }
    cursorSyncedKeyRef.current = swrKey;
    headKeyRef.current = headKey;
    setHasMore(!!((data as any)?.nextCursor || (data as any)?.nextReplyCursor));
    nextCursorRef.current = { cursor: (data as any)?.nextCursor ?? null, cursorId: (data as any)?.nextCursorId ?? null, replyCursor: (data as any)?.nextReplyCursor ?? null, replyCursorId: (data as any)?.nextReplyCursorId ?? null };
  }, [data, swrKey]);

  // 「未読のみ」は、取得した一覧から未読のキーを覚えておき、その場で絞る。
  // （開いただけでは既読にしないため、未読キーは「すべて既読」を押すまで
  // 残る。後から届いた未読通知も拾えるよう、未読キーは和集合で増やしていく。）
  // 2026-11-27 AI-UI第3波 3-4: 旧注記にあった「開いた瞬間の既読化 PATCH」
  // は廃止したため、このスナップショットは PATCH との競合回避ではなく
  // 未読タブのローカル絞り込みとして残している。
  const [unreadKeys, setUnreadKeys] = useState<Set<string> | null>(null);
  useEffect(() => {
    if (tab !== "all" && tab !== "unread") return;
    const fresh = baseItems.filter((n: any) => !n.read).map(rowKey);
    setUnreadKeys((prev) => {
      const next = new Set(prev ?? []);
      fresh.forEach((k) => next.add(k));
      return next;
    });
  }, [data, tab]);

  // 2026-12-07 blitz C2 (2341 #3): 描画時に重複除去する。再取得で
  // いいね／リアクショングループの id が変わると、旧 ID の行が
  // extraItems に、新 ID の行が baseItems に残って同じ投稿が2行になる。
  // いいね／リアクションは type:entityId で束ね（id が変わっても同じ
  // グループとみなす）、他は rowKey で弾く。先勝ち（baseItems 優先）。
  const dedupKey = useCallback((n: any) =>
    (n.type === "like" || n.type === "reaction") && n.entityId ? `${n.type}:${n.entityId}` : rowKey(n), []);
  // 2026-12-13 日次 低優先d: 重複するいいね／リアクショングループは
  // 捨てずに束ね直す。従来は先勝ちで後半を捨てていたため、ページ
  // 境界で割れたグループ (先頭ページ末尾＋次ページ先頭) の後半の
  // actors が消え「他N人」が少なく出ていた (loadMore の束ね直しは
  // extraItems 内だけが対象で、先頭ページ側のグループと合わさら
  // なかった)。actors は id で重複除去して和集合にし、再取得で
  // 同じグループが重なった場合も二重に数えない。count は重なった
  // actor 分を差し引いて合算する。
  const dedupList = useCallback((items: any[]) => {
    const out: any[] = [];
    const indexByKey = new Map<string, number>();
    for (const n of items) {
      const k = dedupKey(n);
      const idx = indexByKey.get(k);
      if (idx === undefined) {
        indexByKey.set(k, out.length);
        out.push(n);
        continue;
      }
      if (!((n.type === "like" || n.type === "reaction") && n.entityId)) continue;
      const t = out[idx];
      const seenActorIds = new Set((t.actors || []).map((a: any) => a?.id).filter(Boolean));
      const overlap = (n.actors || []).filter((a: any) => a?.id && seenActorIds.has(a.id)).length;
      const actors = [
        ...(t.actors || []),
        ...(n.actors || []).filter((a: any) => !a?.id || !seenActorIds.has(a.id)),
      ];
      out[idx] = {
        ...t,
        actors,
        count: Math.max(actors.length, (t.count || 1) + (n.count || 1) - overlap),
        read: t.read && n.read,
      };
    }
    return out;
  }, [dedupKey]);
  // 2026-11-21 B2 (daily #6): 「未読のみ」は unreadKeys だけでなく
  // n.read も見る。別タブで既読になった通知が残り続けないようにする。
  // 2026-12-13 連続スイープ 0741 #27: 個別削除した行を楽観的に隠す。
  const [hiddenKeys, setHiddenKeys] = useState<Set<string>>(new Set());
  // 2026-12-13 日次 低優先c: 返信グループは id が無く rowKey が
  // comment:<postId> になるため、そのまま隠すと削除後に同じ投稿へ
  // 新しい返信が来ても同じキーで隠れ続け、一覧に表示されなかった。
  // 隠すキーは削除した時点のグループ (最終返信時刻・件数・既読) に
  // 限定し、新しい返信で作り直されたグループは表示する。
  const hiddenKey = useCallback((n: any) =>
    n._kind === "reply-group"
      ? `${rowKey(n)}:${n.createdAt ?? ""}:${n.count ?? ""}:${n.read ? 1 : 0}`
      : rowKey(n), []);
  const [deletingKeys, setDeletingKeys] = useState<Set<string>>(new Set());
  // 通知データが変わらない状態更新（メニュー開閉・ボタン処理など）では、
  // 重複除去と並び替えをやり直さない。更新対象の入力が変わった場合だけ再計算する。
  const timeOf = useCallback((n: any) => new Date(n.lastSeenAt || n.createdAt).getTime(), []);
  const list = useMemo(() => {
    const deduped = dedupList([...baseItems, ...extraItems]);
    const visible = (tab === "unread"
      ? deduped.filter((n: any) => !n.read && unreadKeys?.has(rowKey(n)))
      : deduped
    ).filter((n: any) => !hiddenKeys.has(hiddenKey(n)));
    return visible.sort((a: any, b: any) => timeOf(b) - timeOf(a));
  }, [tab, baseItems, extraItems, unreadKeys, hiddenKeys, dedupList, hiddenKey, timeOf]);

  // 追加ページの読み込み。窓の境界で割れたいいね/リアクショングループは
  // 同じキー (type:entityId) で束ね直す。重複行は rowKey で弾く。
  // 日付の見出しも、並びが変わったときだけ作り直す。
  const dateHeadings = useMemo(() => {
    const today = new Date().setHours(0, 0, 0, 0);
    let lastBucket = -1;
    return list.map((n: any) => {
      const t = timeOf(n);
      const bucket = t >= today ? 0 : t >= today - 86400000 ? 1 : t >= today - 6 * 86400000 ? 2 : 3;
      if (bucket <= lastBucket) return null;
      lastBucket = bucket;
      return ["今日", "昨日", "過去7日間", "それ以前"][bucket];
    });
  }, [list, timeOf]);
  const loadMore = async () => {
    if (loadingMore || !hasMore) return;
    // 2026-12-10 連続スイープ 1541 #8: 開始時の swrKey を捕捉し、取得中に
    // タブ／種類が切り替わっていたら結果を捨てる (旧タブの行・カーソルが
    // 新タブへ混ざるのを防ぐ)。
    const keyAtStart = swrKey;
    const epochAtStart = loadEpochRef.current;
    const { cursor, cursorId, replyCursor, replyCursorId } = nextCursorRef.current;
    if (!cursor && !replyCursor) return;
    const seqAtStart = ++loadMoreSeqRef.current;
    setLoadingMore(true);
    try {
      const typeQ = typeParam ? `&type=${encodeURIComponent(typeParam)}` : "";
      const unreadQ = tab === "unread" ? "&unread=1" : "";
      // 2026-12-10 0741 #14: 通知行・返信グループの両カーソルを送る。
      // 読み切った側は空文字で送り (サーバーはその側を返さない)、
      // 片方だけ残っている場合も「もっと見る」で続きが読める。
      const res = await fetch(`/api/notifications?cursor=${encodeURIComponent(cursor ?? "")}${cursorId ? `&cursorId=${encodeURIComponent(cursorId)}` : ""}&replyCursor=${encodeURIComponent(replyCursor ?? "")}${replyCursorId ? `&replyCursorId=${encodeURIComponent(replyCursorId)}` : ""}${typeQ}${unreadQ}`);
      if (!res.ok) throw new Error("load more failed");
      const page = await res.json();
      // 2026-12-10 連続スイープ 1541 #8: 切替後の解決は捨てる。
      // swrKey 変化時の effect が extraItems を空にしているため、ここで
      // 適用すると旧タブの行が新タブへ再追加され、カーソルも旧タブの
      // ものに置き換わってしまう。
      if (swrKeyRef.current !== keyAtStart) return;
      // 先頭変化でリセットされていたら旧カーソルの結果を捨てる。
      if (loadEpochRef.current !== epochAtStart) return;
      const items: any[] = Array.isArray(page) ? page : (page?.items ?? []);
      setExtraItems((prev) => {
        const all = [...baseItems, ...prev];
        const seen = new Set(all.map(rowKey));
        const merged = [...prev];
        const indexByKey = new Map<string, number>();
        merged.forEach((g, i) => {
          if ((g.type === "like" || g.type === "reaction") && g.entityId) indexByKey.set(`${g.type}:${g.entityId}`, i);
        });
        for (const g of items) {
          if (seen.has(rowKey(g))) continue;
          seen.add(rowKey(g));
          const key = (g.type === "like" || g.type === "reaction") && g.entityId ? `${g.type}:${g.entityId}` : null;
          if (key && indexByKey.has(key)) {
            const t = merged[indexByKey.get(key)!];
            const seenActorIds = new Set((t.actors || []).map((a: any) => a?.id).filter(Boolean));
            merged[indexByKey.get(key)!] = {
              ...t,
              actors: [...(t.actors || []), ...(g.actors || []).filter((a: any) => !a?.id || !seenActorIds.has(a.id))],
              count: (t.count || 1) + (g.count || 1),
              read: t.read && g.read,
            };
          } else {
            if (key) indexByKey.set(key, merged.length);
            merged.push(g);
          }
        }
        return merged;
      });
      setUnreadKeys((prev) => {
        const next = new Set(prev ?? []);
        items.filter((n: any) => !n.read).forEach((n: any) => next.add(rowKey(n)));
        return next;
      });
      nextCursorRef.current = { cursor: page?.nextCursor ?? null, cursorId: page?.nextCursorId ?? null, replyCursor: page?.nextReplyCursor ?? null, replyCursorId: page?.nextReplyCursorId ?? null };
      setHasMore(!!(page?.nextCursor || page?.nextReplyCursor));
    } catch {
      // 失敗時は hasMore を残し、再試行できるようにする。
    } finally {
      // 2026-12-13 連続スイープ 2341 #28: 自分が最新の読み込みの
      // ときだけフラグを消す (タブ切替・リセット後に始まった新しい
      // 読み込みのフラグを古い finally が消し、二重取得になっていた)。
      if (loadMoreSeqRef.current === seqAtStart) setLoadingMore(false);
    }
  };

  // 2026-11-27 AI-UI第3波 3-4 (D-U2): 開いた瞬間の自動既読は廃止。
  // 既読化は下の「すべて既読」ボタンを押したときだけ行う（PATCH は
  // 全件既読化。成功後に一覧を取り直すと未読タブが空になり、未読行の
  // 青表示も消える）。開くだけでは未読バッジ・未読件数は残る。
  const [markingRead, setMarkingRead] = useState(false);
  const markAllRead = async () => {
    if (markingRead) return;
    setMarkingRead(true);
    try {
      const res = await fetch("/api/notifications", { method: "PATCH" });
      if (!res.ok) throw new Error("mark all read failed");
      // バッジを即更新する (60 秒ポーリング待ちだとバッジが残る)。
      refreshUnreadSoon();
      // 2026-11-29 連続スイープ 2341 N2: 追加ページ分も既読表示にする。
      // 従来は mutate()（先頭ページのみ）だけで、extraItems と unreadKeys
      // が残り 2ページ目以降の行が未読表示・「未読のみ」タブに残った。
      // 追加行を捨て、未読キー集合を空にすることで先頭ページの再取得と整合する。
      setExtraItems([]);
      setUnreadKeys(new Set());
      // 2026-12-06 日次 #15: 追加ページ分を捨てたので、次の再検証で先頭ページの
      // カーソルへ同期し直す（同期済みキーを外さないと hasMore が進んだ先の
      // ままになり「もっと見る」が出なくなる）。
      cursorSyncedKeyRef.current = null;
      headKeyRef.current = null;
      loadEpochRef.current += 1;
      await mutate();
    } catch {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "既読にできませんでした。もう一度お試しください", kind: "discord" } }));
    } finally {
      setMarkingRead(false);
    }
  };

  // 2026-12-18: 一覧を見ている間は自動で既読化する (見てもバッジが減らない不具合の修正)。
  // 2026-11-27 に「開いた瞬間の自動既読」を廃止して以来、通知を開いても
  // 「すべて既読」を押すまでバッジ・タブタイトルの件数が残り続けていた。
  // 画面が見えていて未読があるときだけ、1.2 秒待ってから既読化する
  // (開いてすぐ閉じた場合は既読にしない)。
  // ・「すべて」タブ・種類フィルタなしのときだけ行う。絞り込み中は一部の通知しか
  //   見ていないため。「未読のみ」タブは未読を並べて確認する画面なので対象外。
  // ・未読行の青表示は unreadKeys (開いた時点のスナップショット) で残るため、
  //   既読化後に一覧が再取得されても「何が新着だったか」は見分けられる。
  // ・失敗しても連打しない (PATCH は 30回/分)。次の再検証・新着で再試行する。
  const autoReadAtRef = useRef(0);
  const hasUnreadRows = baseItems.some((n: any) => !n.read);
  useEffect(() => {
    if (!hasUnreadRows || tab !== "all" || typeFilter !== "all") return;
    const timer = setTimeout(async () => {
      if (typeof document === "undefined" || document.visibilityState !== "visible") return;
      if (Date.now() - autoReadAtRef.current < 5000) return;
      autoReadAtRef.current = Date.now();
      try {
        const res = await fetch("/api/notifications", { method: "PATCH" });
        if (res.ok) refreshUnreadSoon();
      } catch {
        // 通信失敗は無視 (次回の再検証で再試行する)。
      }
    }, 1200);
    return () => clearTimeout(timer);
  }, [hasUnreadRows, tab, typeFilter, data]);

  // 2026-12-12 日次 #3 (通知班): 行タップ時にその行だけ既読化する
  // (PATCH /api/notifications/[id])。返信グループは reply:<postId> で
  // PostReplyNotifState の該当行だけ既読化する。遷移先へ行く前に
  // keepalive 付きで送る (遷移で fetch が中断されないように)。
  // 楽観的に未読キーから外し、バッジも即更新する。
  const markOneRead = async (n: any) => {
    if (n.read) return;
    const id = n._kind === "reply-group" ? `reply:${n.entityId}` : n.id;
    if (!id) return;
    setUnreadKeys((prev) => {
      if (!prev) return prev;
      const next = new Set(prev);
      next.delete(rowKey(n));
      return next;
    });
    try {
      const res = await fetch(`/api/notifications/${encodeURIComponent(id)}`, { method: "PATCH", keepalive: true });
      if (!res.ok) throw new Error("mark one read failed");
      refreshUnreadSoon();
      // 行き先の無い行 (div 描画) は遷移しないため一覧を取り直す。
      if (!linkFor(n)) await mutate();
    } catch {
      // 2026-12-13 連続スイープ 2341 #28: 既読化に失敗したら楽観的に
      // 外した未読キーを戻す (従来は「未読のみ」から消えたままだった)。
      // 遷移自体は止めない。
      setUnreadKeys((prev) => {
        const next = new Set(prev ?? []);
        next.add(rowKey(n));
        return next;
      });
    }
  };

  // 2026-12-13 連続スイープ 0741 #27: 個別削除 (DELETE
  // /api/notifications/[id])。従来 API はあったが呼ぶ UI が無かった。
  // 楽観的に行を隠し、失敗したら戻して知らせる。
  const deleteOne = async (n: any) => {
    const id = n._kind === "reply-group" ? `reply:${n.entityId}` : n.id;
    if (!id) return;
    const key = rowKey(n);
    // 2026-12-13 日次 低優先c: 隠すのは削除時点のグループだけ
    // (hiddenKey 参照)。deletingKeys は行単位の rowKey のまま。
    const hKey = hiddenKey(n);
    if (deletingKeys.has(key)) return;
    setDeletingKeys((prev) => new Set(prev).add(key));
    setHiddenKeys((prev) => new Set(prev).add(hKey));
    try {
      const res = await fetch(`/api/notifications/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!res.ok) throw new Error("delete failed");
      refreshUnreadSoon();
      await mutate();
    } catch {
      setHiddenKeys((prev) => {
        const next = new Set(prev);
        next.delete(hKey);
        return next;
      });
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "通知を削除できませんでした。もう一度お試しください", kind: "discord" } }));
    } finally {
      setDeletingKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  };

  // ソケット駆動の再検証は 500ms デバウンスする。バースト時に即 mutate すると
  // 30回/分制限を食い潰して 429 になる。
  const mutateTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const handler = () => {
      if (mutateTimer.current) clearTimeout(mutateTimer.current);
      mutateTimer.current = setTimeout(() => {
        mutateTimer.current = null;
        mutate();
      }, 500);
    };
    window.addEventListener("app:notification", handler);
    return () => {
      window.removeEventListener("app:notification", handler);
      if (mutateTimer.current) clearTimeout(mutateTimer.current);
    };
  }, [mutate]);

  return (
    <div className="notification-center flex-1 overflow-y-auto">
      {/* 2026-11-27 AI-UI第2波 2-5 (3-5): 行ホバーを bg-tertiary 相当の
          明確な変化にする。globals.css は触らない。
          Tailwind の hover:bg-tertiary だけでは効かないことを確認済み:
          (1) tertiary は Tailwind テーマ色に無くビルド済み CSS に
          hover: 規則が生成されない (既存の hover:bg-tertiary 164件も
          同様に無効)、(2) レイヤー済みユーティリティは非レイヤーの
          globals.css (.notif-row:hover、3%) に負ける、(3) 既定の
          hybrid / discord モードでは xcord-ultimate.css に
          !important 付き (0,3,1) の hover 規則がある。inline style は
          :hover を表せず !important にも負けるため、コンポーネント内
          <style> (前例: games 各種) で詳細度を上げた !important 規則
          を置く。2本目の規則は .notif-row を重ねて (0,4,1) にし、
          読み込み順によらず ultimate 側に勝つ。 */}
      <style>{`
        .notif-row:hover { background: var(--bg-tertiary) !important; }
        html[data-ui-mode="discord"] .notif-row.notif-row:hover,
        html[data-ui-mode="hybrid"] .notif-row.notif-row:hover { background: var(--bg-tertiary) !important; }
      `}</style>
      <ExperiencePageHeader
        eyebrow="YOUR ACTIVITY"
        title="通知"
        description="リアクション、返信、フォローなど、コミュニティの最新アクティビティ。"
        icon={<Bell size={21} />}
      >
        <button
          type="button"
          onClick={markAllRead}
          disabled={markingRead || !data}
          className="xc-experience-hero__action"
        >
          {markingRead ? "既読にしています…" : "すべて既読"}
        </button>
      </ExperiencePageHeader>
      {/* 2026-11-27 AI-UI第3波 3-4 (D-U9): タブは3つ（すべて／メンション／
          未読のみ）に集約。種類（いいね・返信・フォロー）の絞り込みは
          右端の「種類」メニューへ移した（第2波の折り返し表示は維持）。
          メンションタブでは種類メニューを出さない（タブ自体が絞り込み）。 */}
      <div className="flex flex-wrap items-center gap-1.5 px-3 pt-2 pb-2 border-b border-app">
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => handleTabChange(t.id)}
            className={`shrink-0 rounded-full px-3 py-1.5 text-sm transition-colors ${
              tab === t.id
                ? "accent-bg text-white font-bold"
                : "text-muted hover:bg-tertiary"
            }`}
          >
            {t.label}
          </button>
        ))}
        {tab !== "mention" && (
          <div className="relative ml-auto">
            <button
              type="button"
              onClick={() => setTypeMenuOpen((v) => !v)}
              aria-haspopup="true"
              aria-expanded={typeMenuOpen}
              className="inline-flex shrink-0 items-center gap-1 rounded-full px-3 py-1.5 text-sm text-muted transition-colors hover:bg-secondary/50 hover:text-primary"
            >
              {typeFilter === "all" ? "種類" : `種類：${TYPE_FILTERS.find((f) => f.id === typeFilter)?.label}`}
              <ChevronDown size={14} />
            </button>
            {typeMenuOpen && (
              <>
                <button
                  aria-hidden
                  tabIndex={-1}
                  className="fixed inset-0 z-20 cursor-default"
                  onClick={() => setTypeMenuOpen(false)}
                />
                <div className="absolute right-0 top-full z-30 mt-1 w-40 overflow-hidden rounded-xl border border-app bg-primary shadow-xl">
                  {TYPE_FILTERS.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      aria-current={typeFilter === f.id ? true : undefined}
                      onClick={() => { setTypeFilter(f.id); setTypeMenuOpen(false); }}
                      className={`flex w-full items-center px-3 py-2 text-left text-sm transition-colors hover:bg-secondary/50 ${typeFilter === f.id ? "font-bold text-primary" : "text-primary"}`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
      </div>
      {!data && !error && (
        <div className="p-5 space-y-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="flex gap-3 animate-fade-in" style={{ animationDelay: `${i * 60}ms` }}>
              <div className="w-9 h-9 rounded-full skeleton shrink-0" />
              <div className="flex-1 space-y-2 py-1">
                <div className="h-3 w-40 rounded skeleton" />
                <div className="h-3 w-24 rounded skeleton" />
              </div>
            </div>
          ))}
        </div>
      )}
      {error && !data && (
        <div className="py-16 px-8 text-center animate-fade-in">
          <Bell size={40} className="mx-auto mb-3 text-muted opacity-50" />
          <div className="font-bold text-lg mb-1">通知の読み込みに失敗しました</div>
          <div className="text-sm text-muted mb-4">通信エラーか、取得回数の制限に達した可能性があります。少し待ってからお試しください。</div>
          <button
            onClick={() => mutate()}
            className="rounded-full px-4 py-2 text-sm accent-bg text-white font-bold"
          >
            再読み込み
          </button>
        </div>
      )}
      {data && list.length === 0 && (
        <div className="py-16 px-8 text-center animate-fade-in">
          <Bell size={40} className="mx-auto mb-3 text-muted opacity-50" />
          <div className="font-bold text-lg mb-1">{tab === "unread" ? "未読の通知はありません" : tab === "mention" ? "メンションはありません" : typeFilter !== "all" ? "この種類の通知はありません" : "まだ通知はありません"}</div>
        </div>
      )}
      {list.map((n: any, i: number) => {
        const heading = dateHeadings[i];
        const actors = n.actors || [n.actor];
        const primaryActor = n.actor || actors[0];
        const others = actors.length - 1;
        const content = (
          <div
            // 2026-12-18: 自動既読化 (上の autoReadAtRef の effect) で n.read が true になっても、
            // この画面を開いた時点で未読だった行 (unreadKeys) は青表示を残す。
            // 画面を離れる／「すべて既読」で消える。
            className={`notif-row ${i < 9 ? "post-enter" : ""} ${!n.read || unreadKeys?.has(rowKey(n)) ? "is-unread" : ""}`}
            style={i < 9 ? ({ "--enter-delay": `${i * 30}ms` } as React.CSSProperties) : undefined}
          >
            <div className={`notif-icon-chip ${n.type}`} aria-hidden>{icon(n.type)}</div>
            <div className="flex-1 min-w-0">
              {actors.length > 1 ? (
                <div className="notif-actor-stack mb-2">
                  {actors.slice(0, 3).map((a: any, idx: number) => (
                    <Avatar key={(a.id || a.displayName || idx) + idx} src={a.avatarUrl} name={a.displayName} size={28} />
                  ))}
                </div>
              ) : primaryActor ? (
                <Avatar src={primaryActor.avatarUrl} name={primaryActor.displayName} size={32} className="mb-2" />
              ) : null}
              <div className="notif-body">
                {primaryActor?.username ? (
                  <Link href={`/profile/${primaryActor.username}`} className="actor-name hover:underline inline-flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                    {primaryActor.displayName}
                    <UserBadge isPrivate={primaryActor.isPrivate} isVerified={primaryActor.isVerified} isAdmin={primaryActor.isAdmin} size={14} />
                  </Link>
                ) : (
                  <span className="actor-name">{primaryActor?.displayName || "システム"}</span>
                )}
                {others > 0 && <span className="text-muted"> 他{others}人</span>}
                <span className="text-muted">{label(n.type, n)}</span>
                {/* 2026-12-06 日次 #6: 返信グループは actors が常に1人のため
                    「他N人」は常に 0 件。件数はここに「返信{n.count}件」と出す。 */}
                {n._kind === "reply-group" && (n.count || 0) > 0 && (
                  <span className="text-muted"> 返信{n.count}件</span>
                )}
                {n.type === "channel_message" && n.contextLabel && (
                  <div className="notif-context">{n.contextLabel}</div>
                )}
                {n.type === "game_hosted" && n.contextLabel && (
                  <div className="notif-context">{n.contextLabel}</div>
                )}
                {/* 2026-11-22 0741 #23: チャンネルメンションもサーバー／
                    チャンネル名 (contextLabel) と本文プレビューを出す。 */}
                {n.type === "mention" && n.contextLabel && (
                  <div className="notif-context">{n.contextLabel}</div>
                )}
                {(n.type === "group_invite" || n.type === "group_admin_promoted" || n.type === "group_admin_demoted" || n.type === "group_owner_transferred" || n.type === "group_call_started" || n.type === "group_call_ended") && n.contextLabel && (
                  <div className="notif-context">{n.contextLabel}</div>
                )}
                {/* 2026-12-07 blitz C2 (2341 #7・ページ側のみ): 全体通知も
                    プレビュー表示対象にする。行への preview 保存は API 側
                    (A班) が対応する。 */}
                {(n.type === "channel_message" || n.type === "dm" || n.type === "like" || n.type === "reaction" || n.type === "repost" || n.type === "comment" || n.type === "post" || n.type === "game_hosted" || n.type === "mention" || n.type === "announcement" || n.type === "group_admin_promoted" || n.type === "group_admin_demoted" || n.type === "group_owner_transferred" || n.type === "group_call_started" || n.type === "group_call_ended" || n.type === "report_resolved" || n.type === "verification_reviewed" || n.type === "report_removed" || n.type === "password_reset") && n.preview && (
                  <div className="notif-preview truncate">{n.preview}</div>
                )}
                <div className="notif-time">{timeAgo(n.createdAt)}</div>
              </div>
            </div>
            {/* 2026-12-13 連続スイープ 0741 #27: 個別削除ボタン。
                行全体が Link のため遷移・既読化を止めてから削除する。 */}
            {(n.id || n._kind === "reply-group") && (
              <button
                type="button"
                aria-label="この通知を削除"
                title="この通知を削除"
                disabled={deletingKeys.has(rowKey(n))}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  void deleteOne(n);
                }}
                className="shrink-0 self-start rounded-full p-1.5 text-muted transition-colors hover:bg-secondary/50 hover:text-primary disabled:opacity-50"
              >
                <Trash2 size={16} />
              </button>
            )}
          </div>
        );
        // 2026-11-28 日次 #4: 行き先の無い通知（report_resolved）は Link にせず
        // div で描画する（タップしても /home へ飛ばない）。
        const href = linkFor(n);
        return (
          <Fragment key={n.id || `${n.type}-${i}`}>
            {heading && <h2 className="px-4 pt-4 pb-1 text-sm font-bold text-muted">{heading}</h2>}
            {href ? (
              <Link href={href} onClick={() => markOneRead(n)}>{content}</Link>
            ) : (
              <div onClick={() => markOneRead(n)}>{content}</div>
            )}
          </Fragment>
        );
      })}
      {data && hasMore && (
        <button onClick={loadMore} disabled={loadingMore} className="w-full py-3 text-sm text-muted hover:text-primary disabled:opacity-50">
          {loadingMore ? "読み込み中…" : "もっと見る"}
        </button>
      )}
    </div>
  );
}

function linkFor(n: any): string | null {
  switch (n.type) {
    case "dm":
      return `/dm/${n.actor.id}`;
    case "channel_message":
      // 2026-12-09 連続スイープ 2341 #1 (1541 #1 の残り): mention 分岐
      // と同じく、messageId がある平文メッセージは該当メッセージへ
      // ?message= で直行する。messageId が無い古い行は従来どおり
      // チャンネル先頭へ。バナー側 (toastMeta) は 1541 #1 で直っているが
      // 一覧側の linkFor だけ漏れていた。
      return n.serverId && n.entityId
        ? n.messageId
          ? `/servers/${n.serverId}/channels/${n.entityId}?message=${n.messageId}`
          : `/servers/${n.serverId}/channels/${n.entityId}`
        : "/home";
    case "mention":
      // 2026-12-09 連続スイープ 0741 #1: messageId があるチャンネル
      // メンションは該当メッセージへ ?message= で直行する (チャンネル
      // ページ側は ?message= ジャンプ対応済み)。messageId が無い古い行は
      // 従来どおりチャンネル先頭へ。投稿メンション (messageId 無し) は
      // 従来どおり /post/${entityId} のまま。
      if (n.serverId && n.entityId) {
        return n.messageId
          ? `/servers/${n.serverId}/channels/${n.entityId}?message=${n.messageId}`
          : `/servers/${n.serverId}/channels/${n.entityId}`;
      }
      return n.entityId ? `/post/${n.entityId}` : "/home";
    case "announcement":
    case "like":
    case "reaction":
    case "repost":
    case "comment":
    case "post":
      return n.entityId ? `/post/${n.entityId}` : "/home";
    case "follow":
      return `/profile/${n.actor.username}`;
    // 2026-12-07 blitz C1フォローアップ: フレンド申請の承認通知は
    // 承認した相手のプロフィールへ。actor が無い場合（通常は無い）は
    // フレンド画面へ逃がす。
    case "friend_accepted":
      return n.actor?.username ? `/profile/${n.actor.username}` : "/friends";
    // B5: フォロー申請の通知は設定画面のプライバシー（申請一覧）へ
    // 2026-11-27 AI-UI第3波 3-4 (D-U3): ?tab=privacy の受け取りは
    // settings 側を別班 (Team B) が実装する。
    case "follow_request":
      return "/settings?tab=privacy";
    // 伝言ゲームの開催通知: チャンネルを開いてゲームパネルを直接開く。
    // channelId は一覧 API が Game から補完して返す (DB 行には無い)。
    case "bdr_post":
      return "/log?tab=bdr";
    case "game_hosted":
      return n.serverId && n.channelId && n.entityId
        ? `/servers/${n.serverId}/channels/${n.channelId}?game=${n.entityId}`
        : "/home";
    // 2026-11-22 2341 #11: グループ招待・管理人任命／解任の行き先はグループ画面。
    case "group_invite":
    case "group_admin_promoted":
    case "group_admin_demoted":
    // 2026-11-23 2141 #11: オーナー譲渡の行き先もグループ画面。
    case "group_owner_transferred":
    // 2026-12-07 blitz J班 #20: グループ通話の開始通知もグループ画面へ。
    // 2026-12-10 連続スイープ 1541 #4: 終了通知もグループ画面へ (グループ自体は
    // 残っているため。バナー側は一覧へ遷移させる)。
    case "group_call_ended":
    case "group_call_started":
      return n.entityId ? `/groups/${n.entityId}` : "/home";
    // 2026-11-22 0741 #24: group_message の DB行は現在作られないが、
    // 将来永続化された場合に備えて行き先を用意する（hardening）。
    case "group_message":
      // 2026-12-16 日次 #9: メンション行は該当メッセージへ直行する。
      return n.entityId ? (n.messageId ? `/groups/${n.entityId}?message=${n.messageId}` : `/groups/${n.entityId}`) : "/home";
    // 2026-11-28 日次 #4: 通報解決の通知に行き先ページは無い（ユーザー向け
    // 通報詳細ページは未実装）。null を返して行をリンクにせず、プレビュー
    // 文面だけで完結させる。詳細ページの新設は申し送り。
    case "report_resolved":
      return null;
    // 2026-12-10 日次 #5・#7・#8: 認証審査結果・通報による削除・パスワード
    // リセットの通知にも行き先ページは無い (report_resolved と同じく null)。
    case "verification_reviewed":
    case "report_removed":
    case "password_reset":
      return null;
    default:
      return "/home";
  }
}

function icon(type: string) {
  const cls = "w-5 h-5";
  switch (type) {
    case "announcement": return <Megaphone className={cls} />;
    case "like": return <Heart className={cls} fill="currentColor" />;
    case "reaction": return <Smile className={cls} />;
    case "repost": return <Repeat2 className={cls} />;
    case "follow": return <UserPlus className={cls} />;
    case "follow_request": return <UserPlus className={cls} />;
    // 2026-12-07 blitz C1フォローアップ: フレンド申請の承認通知。
    case "friend_accepted": return <UserPlus className={cls} />;
    case "comment": return <MessageCircle className={cls} />;
    case "mention": return <AtSign className={cls} />;
    case "post": return <Bell className={cls} />;
    case "dm": return <Mail className={cls} />;
    case "channel_message": return <Hash className={cls} />;
    case "game_hosted": return <Gamepad2 className={cls} />;
    // 2026-11-22 2341 #11: グループ招待・管理人任命／解任のアイコン。
    case "group_invite": return <Users className={cls} />;
    case "group_admin_promoted":
    case "group_admin_demoted": return <Shield className={cls} />;
    // 2026-11-23 2141 #11: オーナー譲渡は王冠アイコン。
    case "group_owner_transferred": return <Crown className={cls} />;
    // 2026-12-07 blitz J班 #20: グループ通話の開始は電話アイコン。
    case "group_call_started": return <Phone className={cls} />;
    // 2026-12-10 連続スイープ 1541 #4: 終了も電話アイコン (開始と同じ)。
    case "group_call_ended": return <Phone className={cls} />;
    // 2026-11-22 0741 #24: group_message の表示対応（現在は到達不能の hardening）。
    case "group_message": return <Users className={cls} />;
    // 2026-11-26 日次 #7: 通報解決の通知アイコン。
    case "report_resolved": return <Flag className={cls} />;
    // 2026-12-10 日次 #5・#7・#8: 認証審査結果・通報による削除・
    // パスワードリセットの通知アイコン。
    case "verification_reviewed": return <BadgeCheck className={cls} />;
    case "report_removed": return <Trash2 className={cls} />;
    case "password_reset": return <KeyRound className={cls} />;
    default: return null;
  }
}

function label(type: string, n?: any) {
  switch (type) {
    case "announcement": return " が全体通知を投稿しました";
    case "like": return " があなたの投稿にいいねしました";
    case "reaction": return " があなたの投稿にリアクションしました";
    // 2026-11-22 0741 #15: 引用は「リポストしました」と誤表示されていた。
    // 一覧 API が付ける isQuote で「引用しました」と表示する。
    case "repost": return n?.isQuote ? " があなたの投稿を引用しました" : " があなたの投稿をリポストしました";
    case "follow": return " があなたをフォローしました";
    case "follow_request": return " がフォローを申請しました";
    // 2026-12-07 blitz C1フォローアップ: フレンド申請の承認通知。
    case "friend_accepted": return " があなたのフレンド申請を承認しました";
    case "comment": return " があなたの投稿に返信しました";
    case "mention": return " があなたをメンションしました";
    case "post": return " が新しい投稿をしました";
    case "dm": return " からメッセージが届きました";
    case "channel_message": return " がチャンネルにメッセージを送信しました";
    case "game_hosted": return " が伝言ゲームを始めました";
    case "bdr_post": return " が今日のBeRealを投稿しました";
    // 2026-11-22 2341 #11: グループ招待・管理人任命／解任の文言。
    case "group_invite": return " があなたをグループに招待しました";
    case "group_admin_promoted": return " があなたをグループの管理人に任命しました";
    case "group_admin_demoted": return " があなたのグループ管理人を解任しました";
    // 2026-11-23 2141 #11: オーナー譲渡の文言 (actor は退出した旧オーナー)。
    case "group_owner_transferred": return " がグループのオーナー権限をあなたに譲渡しました";
    // 2026-12-07 blitz J班 #20: グループ通話の開始文言。
    case "group_call_started": return " がグループ通話を開始しました";
    // 2026-12-10 連続スイープ 1541 #4: 終了文言。終了は部屋が空になった
    // 時点で起きるため、開始者が「終了した」とは限らない書き方にする。
    case "group_call_ended": return " が開始したグループ通話が終了しました";
    // 2026-11-22 0741 #24: group_message の表示対応（hardening）。
    case "group_message": return " がグループにメッセージを送信しました";
    // 2026-11-26 日次 #7: 通報解決の通知文言。
    case "report_resolved": return " があなたの通報に対応しました";
    // 2026-12-10 日次 #5・#7・#8: 認証審査結果・通報による削除・
    // パスワードリセットの通知文言。
    case "verification_reviewed": return " があなたの認証申請を審査しました";
    case "report_removed": return " があなたの投稿／メッセージを削除しました";
    case "password_reset": return " があなたのパスワードをリセットしました";
    default: return "";
  }
}
