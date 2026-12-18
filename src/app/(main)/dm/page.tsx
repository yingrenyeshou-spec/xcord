"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Users, Plus, X, Search, MessageSquareText, Pin, PinOff, CheckCheck, Bell, BellOff, Check, LogOut, Phone, Ban, User } from "lucide-react";
import { timeAgo } from "@/lib/utils";
import { getAttachmentKind } from "@/lib/attachments";
import Avatar from "@/components/Avatar";
import NotesBar from "@/components/NotesBar";
import { usePresenceStatus } from "@/hooks/usePresenceStatus";
import { useActivity } from "@/hooks/useActivity";
import { activityText } from "@/lib/activity";

const fetcher = async (url: string) => {
  const r = await fetch(url);
  // 2026-11-22 日次 #10: !r.ok 時に throw し、SWR の error で失敗を表示する。
  // 従来は { error } を空配列扱いにして「会話履歴はまだありません」と誤表示した。
  if (!r.ok) {
    const err: any = new Error(`読み込みに失敗しました (${r.status})`);
    err.status = r.status;
    throw err;
  }
  return r.json();
};

// 2026-11-23 2141 #5: 最終メッセージのプレビュー文言。ボイスメッセージは
// VoiceMessageRecorder が #voice 付き URL を images に入れるため、本文空・
// images ありだけでは「画像を送信しました」と誤表示される。添付の種類を
// 見てボイスメッセージと表示する (グループ一覧のプレビューも同じ方式)。
function previewText(lastMessage: any): string {
  // 2026-12-13 連続スイープ 2141 #20: 消える/スクショ防止メッセージは
  // API 側で定型文に差し替え済みだが、画面側でも hidePreview を見て
  // 本文を出さない (二重の防壁)。
  if (lastMessage?.hidePreview) return "メッセージ";
  if (lastMessage?.content) return lastMessage.content;
  const urls: string[] = [...(lastMessage?.images || []), ...(lastMessage?.imageUrl ? [lastMessage.imageUrl] : [])];
  // 2026-12-13 連続スイープ 0541 #29: 動画・ファイルも一律
  // 「画像を送信しました」になっていたため種類で出し分ける。
  const kinds = new Set(urls.map((u) => getAttachmentKind(u)));
  if (kinds.has("audio")) return "ボイスメッセージ";
  if (kinds.has("video")) return "動画を送信しました";
  if (kinds.has("image")) return "画像を送信しました";
  if (kinds.has("file")) return "ファイルを送信しました";
  return "メッセージ";
}

// 2026-12-09 日次 #14: 名前未設定グループの表示名は自分を除く
// (Discord と同じ。自分入りだと誰とのグループか分かりにくい)。
// 自分しか残らない場合は "グループ" にする。
function groupDisplayName(g: any, meId?: string): string {
  if (g?.name) return g.name;
  const names = (g?.members || [])
    .filter((m: any) => m.user.id !== meId)
    .map((m: any) => m.user.displayName)
    .filter(Boolean);
  return names.join(", ") || "グループ";
}

export default function DMListPage() {
  // DM一覧・グループ・申請はソケット (RealtimeConnector の refreshUnreadSoon)
  // で即時更新されるため、ポーリングは取りこぼし対策の保険のみ (10秒→30秒→60秒)。
  const { data, error: dmError, mutate } = useSWR("/api/dm", fetcher, { refreshInterval: 60000 });
  const { data: groups, error: groupsError, mutate: mutateGroups } = useSWR("/api/groups", fetcher, { refreshInterval: 60000 });
  // 2026-11-24 0541 #7: グループ退出時のオーナー判定に自分の ID が要る。
  const { data: meData } = useSWR("/api/me", fetcher, { refreshInterval: 60000 });
  const meId = meData?.id;
  const { data: requestsData, mutate: mutateRequests } = useSWR("/api/dm/requests", fetcher, { refreshInterval: 60000 });
  const requests: any[] = requestsData?.requests || [];
  // 2026-12-10 連続スイープ 0541 #12 [Low]: 申請 101 件目以降。
  // 「さらに表示」で before カーソル付きで次の 100 件を取り、末尾へ足す。
  // SWR の1ページ目と重なった行は fromUser.id で除去する（承認で1ページ目
  // が詰まって次ページの行が上がってきた場合の重複対策）。
  const [extraRequests, setExtraRequests] = useState<any[]>([]);
  // 2026-12-12 連続スイープ 2141 DM #8: 追加取得前は null。取得済みなら
  // 追加分の hasMore が正（1ページ目の hasMore と OR すると、読み切った
  // 後も「さらに表示」が消えず空ページを無限に取得できた）。
  const [extraRequestsHasMore, setExtraRequestsHasMore] = useState<boolean | null>(null);
  const [loadingMoreRequests, setLoadingMoreRequests] = useState(false);
  // 2026-12-14 連続スイープ 1341 次点: 申請ページングの遅延応答が
  // 処理済み申請を復活させないよう世代カウンタと処理済み集合を持つ。
  const requestsGenerationRef = useRef(0);
  const handledRequestIdsRef = useRef<Set<string>>(new Set());
  const allRequests = useMemo(() => {
    const seen = new Set(requests.map((r: any) => r.fromUser.id));
    return [...requests, ...extraRequests.filter((r: any) => !seen.has(r.fromUser.id))];
  }, [requests, extraRequests]);
  const requestsHasMore = extraRequestsHasMore ?? (requestsData?.hasMore ?? false);
  // 2026-12-14 連続スイープ 2141 #17: DM一覧は200件で打ち切られ
  // 201人目以降へ辿れなかった。「さらに表示」で ?offset= 付きの
  // 次ページを取り末尾へ足す (申請ページングと同じ方式)。
  // offset はピン留めを除く読み込み済み件数 (API の窓は非ピン列で
  // 切られ、ピン留めは毎ページ含まれるため partner.id で除去)。
  const [extraDms, setExtraDms] = useState<any[]>([]);
  const [extraDmsHasMore, setExtraDmsHasMore] = useState<boolean | null>(null);
  const [loadingMoreDms, setLoadingMoreDms] = useState(false);
  const dmsGenerationRef = useRef(0);
  const baseDms = useMemo(() => {
    const first = Array.isArray(data) ? data : [];
    const seen = new Set(first.map((c: any) => c.partner.id));
    return [...first, ...extraDms.filter((c: any) => !seen.has(c.partner.id))];
  }, [data, extraDms]);
  // 2026-12-16 連続スイープ 2141 #21: 検索中はサーバー検索
  // (/api/dm?q=) の結果を別枠で合流させる。extraDms に混ぜると
  // 「さらに表示」の offset (読み込み済み件数) がずれてページを
  // 飛ばすため、baseDms と分けて持ち、表示用 allDms でのみ合流。
  const [searchDms, setSearchDms] = useState<any[]>([]);
  const allDms = useMemo(() => {
    const seen = new Set(baseDms.map((c: any) => c.partner.id));
    return [...baseDms, ...searchDms.filter((c: any) => !seen.has(c.partner.id))];
  }, [baseDms, searchDms]);
  const dmHasMore = extraDmsHasMore ?? (baseDms.filter((c: any) => !c.isPinned).length >= 200);
  // 2026-12-16 連続スイープ 0541 #21: 追加ページ分 (extraDms) も
  // ピン・既読操作で更新する (mutate は1ページ目だけのため)。
  const updateExtraDm = (partnerId: string, patch: (c: any) => any) => {
    setExtraDms((prev) => prev.map((c: any) => (c.partner?.id === partnerId ? patch(c) : c)));
    // #21: サーバー検索で合流した行も同じく更新する。
    setSearchDms((prev) => prev.map((c: any) => (c.partner?.id === partnerId ? patch(c) : c)));
  };
  const loadMoreDms = async () => {
    if (loadingMoreDms || !dmHasMore) return;
    const offset = baseDms.filter((c: any) => !c.isPinned).length;
    const generation = dmsGenerationRef.current;
    setLoadingMoreDms(true);
    try {
      const r = await fetch(`/api/dm?limit=200&offset=${offset}`);
      const d = await r.json().catch(() => null);
      if (generation !== dmsGenerationRef.current) return;
      if (!r.ok || !Array.isArray(d)) {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "DM一覧の読み込みに失敗しました", kind: "discord" } }));
        return;
      }
      setExtraDms((prev) => [...prev, ...d]);
      // 2026-12-15 連続スイープ 0541 DM #3: 続きの有無はサーバーの
      // X-Dm-Has-More を優先する (件数判定は旧サーバー向けフォールバック)。
      const hasMoreHeader = r.headers.get("x-dm-has-more");
      setExtraDmsHasMore(
        hasMoreHeader !== null ? hasMoreHeader === "1" : d.filter((c: any) => !c.isPinned).length >= 200
      );
    } catch {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "DM一覧の読み込みに失敗しました", kind: "discord" } }));
    } finally {
      setLoadingMoreDms(false);
    }
  };
  const loadMoreRequests = async () => {
    const last = allRequests[allRequests.length - 1];
    if (!last || loadingMoreRequests || !requestsHasMore) return;
    setLoadingMoreRequests(true);
    const generation = requestsGenerationRef.current;
    try {
      const r = await fetch(`/api/dm/requests?before=${encodeURIComponent(last.createdAt)}&beforeId=${encodeURIComponent(last.id)}`);
      const d = await r.json().catch(() => ({}));
      // 取得中に承認・却下・通知駆動の破棄があったら古い応答を捨てる。
      if (generation !== requestsGenerationRef.current) return;
      if (!r.ok || !Array.isArray(d?.requests)) {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "申請の読み込みに失敗しました", kind: "discord" } }));
        return;
      }
      setExtraRequests((prev) => [
        ...prev,
        ...d.requests.filter((r: any) => !handledRequestIdsRef.current.has(r.fromUser.id)),
      ]);
      setExtraRequestsHasMore(!!d.hasMore);
    } catch {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "申請の読み込みに失敗しました", kind: "discord" } }));
    } finally {
      setLoadingMoreRequests(false);
    }
  };
  // 2026-12-16 日次 次点: 承認→削除の連打で両POSTが飛ばないよう送信中ガード。
  const respondingRequestRef = useRef<Set<string>>(new Set());
  const [respondingRequestIds, setRespondingRequestIds] = useState<Set<string>>(new Set());
  const respondRequest = async (fromUserId: string, action: "accept" | "decline") => {
    if (respondingRequestRef.current.has(fromUserId)) return;
    respondingRequestRef.current.add(fromUserId);
    setRespondingRequestIds(new Set(respondingRequestRef.current));
    // 2026-11-17 13:41 #3: 失敗時に無言にしない (05:41 #4 と同じトースト方式)。
    const notifyFailed = () => {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "申請の処理に失敗しました", kind: "discord" } }));
    };
    try {
      const res = await fetch("/api/dm/requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fromUserId, action }),
      });
      if (res.ok) {
        requestsGenerationRef.current += 1;
        handledRequestIdsRef.current.add(fromUserId);
        // 2026-12-10 連続スイープ 0541 #12: 処理済みの行が「さらに表示」
        // で読んだ古いページに残っていたらそこからも消す（SWR の1ページ目
        // だけ再取得しても古いページは残るため）。
        setExtraRequests((prev) => prev.filter((r: any) => r.fromUser.id !== fromUserId));
        mutateRequests();
        mutate();
      } else {
        notifyFailed();
      }
    } catch {
      notifyFailed();
    } finally {
      respondingRequestRef.current.delete(fromUserId);
      setRespondingRequestIds(new Set(respondingRequestRef.current));
    }
  };
  // 検索欄は既存の会話の絞り込み専用 (D-U4)。新規DMのユーザー検索は
  // 「＋ 新規DM」ボタンから開く NewDmModal が担う。
  const [q, setQ] = useState("");
  // #21: 検索語が入ったら 300ms デバウンスでサーバー検索し、
  // 読み込み済みページ外の相手も候補に入れる。遅延応答は世代で捨てる。
  // 失敗時は読み込み済み分のローカル絞り込みだけにフォールバックする。
  const searchGenerationRef = useRef(0);
  useEffect(() => {
    const needle = q.trim();
    const generation = ++searchGenerationRef.current;
    if (!needle) {
      setSearchDms([]);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const r = await fetch(`/api/dm?limit=200&q=${encodeURIComponent(needle)}`);
        const d = await r.json().catch(() => null);
        if (generation !== searchGenerationRef.current) return;
        if (r.ok && Array.isArray(d)) setSearchDms(d);
      } catch {}
    }, 300);
    return () => clearTimeout(timer);
  }, [q]);
  const [showNewDm, setShowNewDm] = useState(false);
  const [showNewGroup, setShowNewGroup] = useState(false);
  const [pinBusy, setPinBusy] = useState<string | null>(null);

  // 2026-12-07 軽量化C班: 通知バースト時の再取得を 500ms デバウンスする。
  // 従来は通知1件ごとに mutate()＋mutateGroups() が即走り、連投で
  // /api/dm・/api/groups を何度も叩いていた (通知ページと同じ方式)。
  const dmMutateTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const handler = () => {
      if (dmMutateTimer.current) clearTimeout(dmMutateTimer.current);
      dmMutateTimer.current = setTimeout(() => {
        dmMutateTimer.current = null;
        mutate();
        mutateGroups();
        // 2026-12-13 連続スイープ 2141 #24: 申請の追加ページ分は
        // 1ページ目の再取得では検証できないため、取消・他端末での
        // 処理後もプレビューとボタンが残った。通知駆動の更新時に
        // 追加分を破棄し、必要なら「さらに表示」で取り直させる。
        requestsGenerationRef.current += 1;
        setExtraRequests([]);
        setExtraRequestsHasMore(null);
        // #17: 追加ページ分も同じく破棄する (ブロック・削除された
        // 相手が古いページに残り続けないように)。
        dmsGenerationRef.current += 1;
        setExtraDms([]);
        setExtraDmsHasMore(null);
        // 2026-12-07 連続スイープ 2341 #1: dm_request を受けたとき申請
        // 一覧も即時更新する（60秒ポーリング待ちにしない）。
        mutateRequests();
      }, 500);
    };
    // 不在着信などの通話ログが更新されたら、DM一覧の「最新メッセージ」欄をすぐに更新する
    const onCallLog = () => { mutate(); };
    // 2026-12-11 連続スイープ 1341 #5: 相手が最新メッセージを編集・削除
    // したら一覧も即時更新する (RealtimeConnector が dm:edited /
    // dm:deleted を app:dm-message-changed へ転送する)。
    const onDmMessageChanged = () => { mutate(); };
    window.addEventListener("app:notification", handler);
    window.addEventListener("app:dm-call-log", onCallLog);
    window.addEventListener("app:dm-message-changed", onDmMessageChanged);
    return () => {
      if (dmMutateTimer.current) clearTimeout(dmMutateTimer.current);
      window.removeEventListener("app:notification", handler);
      window.removeEventListener("app:dm-call-log", onCallLog);
      window.removeEventListener("app:dm-message-changed", onDmMessageChanged);
    };
  }, [mutate, mutateGroups, mutateRequests]);

  // 2026-12-07 連続スイープ 0541 #7: 通話中のグループ一覧。
  // 初回は /api/groups/active-calls で取得し (ページを開いた時点で
  // 既に始まっていた通話も拾う)、以後は group:call-started /
  // group:call-ended (RealtimeConnector 経由の window イベント) で
  // 即時更新する。L-1: 30 秒ごとの再取得ポーリングはやめ、タブへ戻った
  // ときの 1 回取得で取りこぼしを拾う (表示中の画面はソケットが担う)。
  const [activeGroupCalls, setActiveGroupCalls] = useState<Record<string, { participantCount: number; startedByName?: string | null }>>({});
  // 2026-12-14 連続スイープ 1341 次点: refresh の遅延応答が
  // ソケットで知った開始・終了を上書きしないよう、ソケットイベント
  // 時刻をグループごとに記録する。
  const groupCallSocketEventRef = useRef<Map<string, { at: number; active: boolean }>>(new Map());
  useEffect(() => {
    const refresh = async () => {
      const refreshStartedAt = Date.now();
      try {
        const r = await fetch("/api/groups/active-calls");
        if (!r.ok) return;
        const d = await r.json().catch(() => ({}));
        const next: Record<string, { participantCount: number }> = {};
        for (const c of d?.activeCalls || []) {
          if (c?.groupId) next[c.groupId] = { participantCount: c.participantCount || 0 };
        }
        setActiveGroupCalls((prev) => {
          // ソケットで知った開始者名は API 再取得で消さない。
          const merged: Record<string, { participantCount: number; startedByName?: string | null }> = {};
          for (const [gid, v] of Object.entries(next)) merged[gid] = { ...v, startedByName: prev[gid]?.startedByName ?? null };
          // refresh 開始後にソケットで知った開始・終了を優先する。
          for (const [gid, ev] of groupCallSocketEventRef.current) {
            if (ev.at < refreshStartedAt) continue;
            if (ev.active) {
              if (prev[gid]) merged[gid] = prev[gid];
            } else {
              delete merged[gid];
            }
          }
          return merged;
        });
      } catch {}
    };
    const onStarted = (e: Event) => {
      const d = (e as CustomEvent<any>).detail || {};
      if (!d.groupId) return;
      groupCallSocketEventRef.current.set(d.groupId, { at: Date.now(), active: true });
      setActiveGroupCalls((prev) => ({
        ...prev,
        [d.groupId]: { participantCount: d.participants?.length || 1, startedByName: d.startedByName || prev[d.groupId]?.startedByName || null },
      }));
    };
    const onEnded = (e: Event) => {
      const d = (e as CustomEvent<any>).detail || {};
      if (!d.groupId) return;
      groupCallSocketEventRef.current.set(d.groupId, { at: Date.now(), active: false });
      setActiveGroupCalls((prev) => {
        if (!(d.groupId in prev)) return prev;
        const next = { ...prev };
        delete next[d.groupId];
        return next;
      });
    };
    void refresh();
    // タブへ戻ったときだけ 1 回取り直す (隠れている間に終わった通話の
    // 終了イベントを取りこぼした場合の保険。ポーリングはしない)。
    const onVisible = () => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("app:group-call-started", onStarted);
    window.addEventListener("app:group-call-ended", onEnded);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("app:group-call-started", onStarted);
      window.removeEventListener("app:group-call-ended", onEnded);
    };
  }, []);

  // API エラー時 ({error}) は配列ではないため、そのまま .map すると
  // クラッシュする。セッション切れ後の再取得で全画面エラーにならないようガードする。
  const partnerIds = useMemo(() => allDms.map((c: any) => c.partner.id), [allDms]);
  const presence = usePresenceStatus(partnerIds);
  // 2026-11-23 RT-P1-1: DM一覧にもアクティビティを表示する。
  // 表示形式はチャンネル画面メンバー一覧と同じ (先頭1件を activityText で)。
  const dmActivities = useActivity(partnerIds);

  // DMとグループDMを1つのリストに統合し、ピン留め済み→更新日時の新しい順で並べる
  const items = useMemo(() => {
    const dmItems = allDms.map((c: any) => ({
      kind: "dm" as const,
      key: `dm-${c.partner.id}`,
      id: c.partner.id,
      isPinned: !!c.isPinned,
      time: c.lastMessage.createdAt,
      data: c,
    }));
    const groupItems = (Array.isArray(groups) ? groups : []).map((g: any) => ({
      kind: "group" as const,
      key: `group-${g.id}`,
      id: g.id,
      isPinned: !!g.isPinned,
      time: g.messages?.[0]?.createdAt ?? g.createdAt,
      data: g,
    }));
    return [...dmItems, ...groupItems].sort((a, b) => {
      if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
      return new Date(b.time).getTime() - new Date(a.time).getTime();
    });
  }, [allDms, groups]);

  // 2026-11-23 2141 #6: 検索欄のキーワードで既存の会話も絞り込む。
  // 従来はユーザー検索の結果だけを表示し、過去の会話は探せなかった。
  // DM は相手の表示名・ユーザー名・最終メッセージの本文、グループは名前・メンバー名で絞る。
  // 2026-11-24 1341 #4: DM の絞り込みに lastMessage.content の部分一致を
  // 追加した (一覧 API の lastMessage は復号済みの平文。グループ側は変更なし)。
  const filteredItems = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return items;
    return items.filter((item) => {
      if (item.kind === "dm") {
        const p = item.data.partner;
        // #20: hidePreview の定型文は検索対象にしない。
        const previewContent = item.data.lastMessage?.hidePreview ? "" : item.data.lastMessage?.content || "";
        return (p.displayName || "").toLowerCase().includes(needle) || (p.username || "").toLowerCase().includes(needle) || previewContent.toLowerCase().includes(needle);
      }
      const g = item.data;
      // 2026-12-04 1341 #9: 名前付きグループもメンバー名で絞り込めるように
      // する。従来は名前があるとメンバー名が検索対象に入らず、コメント
      // (「グループは名前・メンバー名で絞る」) と実装が食い違っていた。
      const groupName = (g.name || "").toLowerCase();
      const memberNames = (g.members || []).map((m: any) => m.user?.displayName || "").join(" ").toLowerCase();
      // 2026-12-14 連続スイープ 2141 #5: グループ一覧プレビューも
      // DM と同じく検索対象にするが、スクショ防止等で隠れた
      // hidePreview の定型文は検索対象にしない。
      const previewContent = g.messages?.[0]?.hidePreview ? "" : g.messages?.[0]?.content || "";
      return groupName.includes(needle) || memberNames.includes(needle) || previewContent.toLowerCase().includes(needle);
    });
  }, [items, q]);

  const togglePin = async (kind: "dm" | "group", id: string) => {
    if (pinBusy) return;
    setPinBusy(id);
    // 2026-11-17 13:41 #3: 失敗時に無言にしない (05:41 #4 と同じトースト方式)。
    const notifyFailed = () => {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "ピン留めの変更に失敗しました", kind: "discord" } }));
    };
    try {
      const url = kind === "dm" ? `/api/dm/${id}/pin` : `/api/groups/${id}/pin`;
      const res = await fetch(url, { method: "POST" });
      if (res.ok) {
        if (kind === "dm") {
          const d = await res.json().catch(() => ({}));
          if (typeof d?.pinned === "boolean") updateExtraDm(id, (c) => ({ ...c, isPinned: d.pinned }));
          mutate();
        } else mutateGroups();
      } else {
        notifyFailed();
      }
    } catch {
      notifyFailed();
    } finally {
      setPinBusy(null);
    }
  };

  // 右クリックメニュー（ServerRail のサーバーメニューと同じパターン:
  // fixed 配置＋ビューポート内クランプ、外側クリック／Esc で閉じる）。
  // グループ一覧はこのページ内に統合されているため、DM・グループ両方の行が対象。
  const router = useRouter();
  const [menu, setMenu] = useState<{ x: number; y: number; item: any } | null>(null);
  const [menuDmLevel, setMenuDmLevel] = useState<string | null>(null);
  // 2026-12-11 連続スイープ 2141 グループ #10: 退出の送信中ガード (ID単位の Set)。
  // ガードが無いとダブルクリックで 2回目の DELETE が 403 になり、退出成功なのに
  // 「退出に失敗しました」トーストが出た。メニューはクリックで閉じるため
  // 2回目のクリックはこのガードで止める (ボタン自体はメニューと共に消える)。
  const leavingGroupRef = useRef<Set<string>>(new Set());
  // 2026-11-29 2141 #14 [Low]: 現在開いているメニューの item.id を ref で
  // 追う。fetch の .then は openMenu 呼び出し時の menu state をキャプチャ
  // するため、state だけでは別会話の遅延結果を弾けない。
  const menuItemIdRef = useRef<string | null>(null);
  const longPressTimer = useRef<any>(null);
  const suppressClickUntilRef = useRef(0);

  useEffect(() => {
    if (!menu) {
      // メニューが閉じたら追跡もクリアする (遅れて届いた取得結果が
      // 次に開くメニューに適用されないようにする)。
      menuItemIdRef.current = null;
      return;
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setMenu(null); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [menu]);

  const openMenu = (x: number, y: number, item: any) => {
    setMenu({ x, y, item });
    menuItemIdRef.current = item.id;
    if (item.kind === "dm") {
      // DM のミュート状態は一覧のレスポンスに含まれないため、開くときに取得する。
      // 2026-12-16 連続スイープ 2141 #22: 前回値キャッシュで即時
      // 有効化しない。従来は古いキャッシュ表示のまま早押しでき、
      // 他タブ等で変わっていた場合に逆操作になった。再取得完了
      // (menuDmLevel が非 null) までボタンは無効のままにする。
      setMenuDmLevel(null);
      fetch(`/api/dm/${item.id}/notifications`).then((r) => r.json()).then((d) => {
        const level = typeof d?.level === "string" ? d.level : "all";
        // 2026-11-29 2141 #14: 取得中に別の会話のメニューを開いていたら、
        // 遅れて届いたこの結果を適用しない (A のミュート状態が B の
        // メニューに表示される競合を防ぐ)。
        if (menuItemIdRef.current === item.id) setMenuDmLevel(level);
      }).catch(() => {});
    }
  };

  const cancelLongPress = () => {
    if (longPressTimer.current) { window.clearTimeout(longPressTimer.current); longPressTimer.current = null; }
  };
  const startLongPress = (e: React.TouchEvent, item: any) => {
    const touch = e.touches[0];
    if (!touch) return;
    const { clientX: x, clientY: y } = touch;
    cancelLongPress();
    longPressTimer.current = window.setTimeout(() => {
      // 長押し後に発生する合成クリックで会話が開かないようにする
      suppressClickUntilRef.current = Date.now() + 700;
      openMenu(x, y, item);
    }, 500);
  };

  const markItemRead = async (item: any) => {
    const url = item.kind === "dm" ? `/api/dm/${item.id}/read` : `/api/groups/${item.id}/read`;
    // 2026-11-17 13:41 #3: 失敗時に mutate すると未読バッジが消えたように
    // 見えて 10 秒後のポーリングで復活する。成功時のみ再取得する。
    const notifyFailed = () => {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "既読にできませんでした", kind: "discord" } }));
    };
    try {
      const res = await fetch(url, { method: "POST" });
      if (!res.ok) {
        notifyFailed();
        return;
      }
    } catch {
      notifyFailed();
      return;
    }
    if (item.kind === "dm") {
      updateExtraDm(item.id, (c) => ({ ...c, unreadCount: 0 }));
      mutate();
    } else mutateGroups();
  };

  const toggleDmMute = async (item: any) => {
    // 2026-12-09 日次 #10: ミュート状態の取得前は無操作にする (ボタン側でも
    // 無効化済み。取得前の "all" 決め打ちだと、ミュート済みの早押しが
    // 状態を変えずにラベルだけ変わる)。
    // #22: 判定は今回開いたメニューの再取得結果だけを使う。
    if (menuDmLevel === null || menuItemIdRef.current !== item.id) return;
    const current = menuDmLevel;
    const next = current === "none" ? "all" : "none";
    // 2026-11-17 13:41 #3: 失敗時に無言にしない (05:41 #4 と同じトースト方式)。
    const notifyFailed = () => {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "ミュートの変更に失敗しました", kind: "discord" } }));
    };
    try {
      const res = await fetch(`/api/dm/${item.id}/notifications`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ level: next }),
      });
      if (res.ok) {
        setMenuDmLevel(next);
        if (next === "none") updateExtraDm(item.id, (c) => ({ ...c, unreadCount: 0 }));
        mutate();
      } else {
        notifyFailed();
      }
    } catch {
      notifyFailed();
    }
  };

  const setGroupNotify = async (item: any, level: string) => {
    // 2026-11-17 13:41 #3: 失敗時に無言にしない (05:41 #4 と同じトースト方式)。
    const notifyFailed = () => {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "通知設定の保存に失敗しました", kind: "discord" } }));
    };
    try {
      const res = await fetch(`/api/groups/${item.id}/notifications`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ level }),
      });
      if (res.ok) mutateGroups();
      else notifyFailed();
    } catch {
      notifyFailed();
    }
  };

  const leaveGroup = async (item: any) => {
    // 2026-11-24 0541 #7: オーナー退出時はグループ画面と同じ譲渡警告を出す。
    // 従来は確認文言が1種類だけで、オーナーが譲渡に気づかないまま権限を失った。
    // /api/groups は会話行をそのまま返すため item.data.creatorId が使える。
    const isOwner = item.data.creatorId === meId;
    if (!window.confirm(isOwner
      ? "あなたはこのグループのオーナーです。退出すると、オーナー権限は最古参のメンバーに自動で譲渡されます。退出しますか?"
      : "このグループを退出しますか?")) return;
    if (leavingGroupRef.current.has(item.id)) return;
    leavingGroupRef.current.add(item.id);
    // 2026-11-17 13:41 #3: 失敗時に無言にしない (05:41 #4 と同じトースト方式)。
    const notifyFailed = () => {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "グループの退出に失敗しました", kind: "discord" } }));
    };
    try {
      const res = await fetch(`/api/groups/${item.id}`, { method: "DELETE" });
      if (res.ok) mutateGroups();
      else notifyFailed();
    } catch {
      notifyFailed();
    } finally {
      leavingGroupRef.current.delete(item.id);
    }
  };

  // 2026-12-16 日次 #12: 一覧メニューから直接ブロックできるようにする。
  const blockDmPartner = async (partner: any) => {
    if (!partner?.username) return;
    if (!window.confirm(`${partner.displayName || partner.username}をブロックしますか?`)) return;
    try {
      const res = await fetch(`/api/users/${encodeURIComponent(partner.username)}/block`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "block" }),
      });
      if (!res.ok) throw new Error("block failed");
      mutate(); mutateRequests();
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "ブロックしました", kind: "discord" } }));
    } catch {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "ブロックに失敗しました", kind: "discord" } }));
    }
  };

  const menuItem = menu?.item;
  const menuTitle = menuItem
    ? menuItem.kind === "dm"
      ? menuItem.data.partner.displayName
      : groupDisplayName(menuItem.data, meId)
    : "";
  const menuGroupLevel = menuItem?.kind === "group" ? (menuItem.data.notifyLevel || "all") : null;
  const menuDmMuted = menuDmLevel === "none";

  return (
    <div className="flex-1 flex overflow-hidden discord-dm-shell">
      {/* R-01 (2026-12-15): 一覧は clamp で縮む (768px:240 / 1024px:287 / 1280px以上:320)。
          スマホ (<768px) は一覧が全幅で、会話は別画面 (/dm/[userId]) へ切替わる。 */}
      <aside className="discord-dm-sidebar w-full md:w-[clamp(240px,28vw,320px)] shrink-0 border-r border-app overflow-y-auto">
        <div className="discord-dm-sidebar-top">
          <div className="discord-dm-search-wrap">
            <Search size={16} className="text-muted shrink-0" />
            <input
              className="discord-dm-search"
              placeholder="会話を検索"
              aria-label="会話を検索"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            <button onClick={() => setShowNewGroup(true)} className="discord-dm-top-action min-w-[44px] min-h-[44px]" title="グループDMを作成" aria-label="グループDMを作成">
              <Plus size={16} />
            </button>
          </div>
          <button
            onClick={() => setShowNewDm(true)}
            className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg border border-app px-3 py-2 text-sm font-bold hover:bg-tertiary"
          >
            <Plus size={16} /> 新規DM
          </button>
        </div>

        <NotesBar />

        <div className="px-2 py-2">
          <Link prefetch={false} href="/friends"
            onMouseEnter={() => router.prefetch("/friends")}
            onFocus={() => router.prefetch("/friends")}
            className="discord-dm-home-item">
            <div className="discord-dm-home-icon"><MessageSquareText size={18} /></div>
            <div className="min-w-0 flex-1">
              <div className="font-semibold truncate">フレンド</div>
            </div>
          </Link>
        </div>

        {allRequests.length > 0 && (
          <section className="discord-dm-section">
            <div className="px-3 py-1.5 text-xs font-bold text-muted uppercase">メッセージ申請 ({allRequests.length})</div>
            {allRequests.map((r: any) => (
              <div key={r.fromUser.id} className="discord-dm-item">
                <Avatar src={r.fromUser.avatarUrl} name={r.fromUser.displayName} size={40} className="shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <Link prefetch={false} href={`/dm/${r.fromUser.id}`}
                      onMouseEnter={() => router.prefetch(`/dm/${r.fromUser.id}`)}
                      onFocus={() => router.prefetch(`/dm/${r.fromUser.id}`)}
                      className="font-semibold truncate hover:underline">{r.fromUser.displayName}</Link>
                    <span className="text-xs text-muted shrink-0">@{r.fromUser.username}</span>
                  </div>
                  <div className="text-sm truncate text-muted">{r.preview || "メッセージ申請"}</div>
                </div>
                <div className="flex gap-1 shrink-0">
                  <button className="btn text-xs min-h-[44px] disabled:opacity-40" disabled={respondingRequestIds.has(r.fromUser.id)} onClick={() => respondRequest(r.fromUser.id, "accept")}>承認する</button>
                  <button className="btn-ghost border border-app text-xs text-red-400 min-h-[44px] disabled:opacity-40" disabled={respondingRequestIds.has(r.fromUser.id)} onClick={() => respondRequest(r.fromUser.id, "decline")}>削除する</button>
                </div>
              </div>
            ))}
            {/* 2026-12-10 連続スイープ 0541 #12: 100 件で打ち切られることを伝え、
                「さらに表示」で古い申請へ辿る（API は before カーソル付き）。 */}
            {requestsHasMore && (
              <div className="px-2 pt-1">
                <button type="button" className="btn-ghost border border-app text-xs w-full py-1.5 rounded-lg" onClick={() => void loadMoreRequests()} disabled={loadingMoreRequests}>
                  {loadingMoreRequests ? "読み込み中…" : "さらに表示"}
                </button>
              </div>
            )}
          </section>
        )}

        <section className="discord-dm-section">
          {filteredItems.length ? (
            filteredItems.map((item) => {
              if (item.kind === "group") {
                const g = item.data;
                const groupName = groupDisplayName(g, meId);
                const preview = g.messages?.[0] ? previewText(g.messages[0]) : "グループDM";
                return (
                  <Link prefetch={false} key={item.key} href={`/groups/${g.id}`}
                    onMouseEnter={() => router.prefetch(`/groups/${g.id}`)}
                    onFocus={() => router.prefetch(`/groups/${g.id}`)}
                    className="discord-dm-item group/dmitem relative [content-visibility:auto] [contain-intrinsic-size:auto_64px]"
                    onContextMenu={(e) => { e.preventDefault(); openMenu(e.clientX, e.clientY, item); }}
                    onTouchStart={(e) => startLongPress(e, item)}
                    onTouchMove={cancelLongPress}
                    onTouchEnd={cancelLongPress}
                    onClick={(e) => { if (Date.now() < suppressClickUntilRef.current) e.preventDefault(); }}
                  >
                    {g.iconUrl ? (
                      <Avatar src={g.iconUrl} name={groupName} size={40} className="shrink-0" />
                    ) : (
                      <div className="discord-dm-group-fallback">
                        <Users size={18} />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold truncate flex items-center gap-1">
                          {item.isPinned && <Pin size={11} className="text-muted shrink-0" />}
                          {groupName}
                          {activeGroupCalls[g.id] && (
                            <span
                              className="inline-flex items-center gap-1 rounded-full bg-green-500/15 px-1.5 py-0.5 text-xs font-bold text-green-500 shrink-0"
                              title="通話中です。タップしてグループを開くと参加できます"
                            >
                              <Phone size={11} /> 通話中{activeGroupCalls[g.id].participantCount > 0 ? `・${activeGroupCalls[g.id].participantCount}人` : ""}
                            </span>
                          )}
                        </span>
                        {/* 2026-12-09 日次 #15: グループ行にも最終メッセージ時刻を
                            表示する (DM行と同型)。メンバー数はツールチップへ移す。
                            メッセージが無いグループは作成時刻を使う。 */}
                        <span className="text-xs text-muted shrink-0" title={`${g.members?.length || 0}人のメンバー${g.messages?.[0] ? `・${new Date(g.messages[0].createdAt).toLocaleString("ja-JP")}` : ""}`}>{timeAgo(g.messages?.[0]?.createdAt ?? g.createdAt)}</span>
                      </div>
                      <div className={`text-sm truncate ${g.unreadCount > 0 ? "text-primary font-medium" : "text-muted"}`}>{preview}</div>
                    </div>
                    {g.unreadCount > 0 && (
                      g.notifyLevel === "none"
                        ? <span className="w-2 h-2 rounded-full bg-primary/70 shrink-0" title="新着あり(通知オフ)" />
                        : <span className="discord-dm-unread">{g.unreadCount > 99 ? "99+" : g.unreadCount}</span>
                    )}
                    <button
                      onClick={(e) => { e.preventDefault(); e.stopPropagation(); togglePin("group", g.id); }}
                      disabled={pinBusy === g.id}
                      title={item.isPinned ? "ピン留めを解除" : "ピン留めする"}
                      className="discord-dm-pin-btn relative after:absolute after:-inset-2.5 after:content-[''] opacity-0 group-hover/dmitem:opacity-100 focus:opacity-100 [@media(hover:none)]:opacity-100"
                    >
                      {item.isPinned ? <PinOff size={14} /> : <Pin size={14} />}
                    </button>
                  </Link>
                );
              }
              const c = item.data;
              const state = presence[c.partner.id];
              // チャンネル画面メンバー一覧と同じく、アクティビティがある時は
              // サブ行にアクティビティを出し、無い時だけ最終メッセージを出す。
              const dmActivity = dmActivities[c.partner.id]?.[0] ?? null;
              return (
                <Link prefetch={false} key={item.key} href={`/dm/${c.partner.id}`}
                  onMouseEnter={() => router.prefetch(`/dm/${c.partner.id}`)}
                  onFocus={() => router.prefetch(`/dm/${c.partner.id}`)}
                  className="discord-dm-item group/dmitem relative [content-visibility:auto] [contain-intrinsic-size:auto_64px]"
                  onContextMenu={(e) => { e.preventDefault(); openMenu(e.clientX, e.clientY, item); }}
                  onTouchStart={(e) => startLongPress(e, item)}
                  onTouchMove={cancelLongPress}
                  onTouchEnd={cancelLongPress}
                  onClick={(e) => { if (Date.now() < suppressClickUntilRef.current) e.preventDefault(); }}
                >
                  <div className="relative shrink-0">
                    <Avatar src={c.partner.avatarUrl} name={c.partner.displayName} size={40} />
                    <span className={`presence-dot ${state?.online ? state?.status || "online" : ""}`} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold truncate flex items-center gap-1">
                        {item.isPinned && <Pin size={11} className="text-muted shrink-0" />}
                        {c.partner.displayName}
                      </span>
                      <span className="text-xs text-muted shrink-0" title={new Date(c.lastMessage.createdAt).toLocaleString("ja-JP")}>{timeAgo(c.lastMessage.createdAt)}</span>
                    </div>
                    {/* 2026-12-10 連続スイープ 0541 #11 [Low]: 未読のときプレビューを
                        太字・primary 色にする（グループ行と同型。従来は常に text-muted
                        で、未読の合図が数字バッジだけだった）。不在着信の赤表示より
                        未読を優先する。アクティビティ表示中は従来通り text-muted。 */}
                    <div className={`text-sm truncate ${dmActivity ? "text-muted" : c.unreadCount > 0 ? "text-primary font-medium" : c.lastMessage.isCall && c.lastMessage.callStatus === "missed" ? "discord-dm-preview-missed" : "text-muted"}`} title={dmActivity ? activityText(dmActivity) : undefined}>
                      {/* 2026-11-22 1341 #11: imageUrl 単体のDMも「画像を送信しました」と表示する。 */}
                      {dmActivity
                        ? activityText(dmActivity)
                        : previewText(c.lastMessage)}
                    </div>
                  </div>
                  {c.unreadCount > 0 && <span className="discord-dm-unread">{c.unreadCount > 99 ? "99+" : c.unreadCount}</span>}
                  <button
                    onClick={(e) => { e.preventDefault(); e.stopPropagation(); togglePin("dm", c.partner.id); }}
                    disabled={pinBusy === c.partner.id}
                    title={item.isPinned ? "ピン留めを解除" : "ピン留めする"}
                    className="discord-dm-pin-btn relative after:absolute after:-inset-2.5 after:content-[''] opacity-0 group-hover/dmitem:opacity-100 focus:opacity-100 [@media(hover:none)]:opacity-100"
                  >
                    {item.isPinned ? <PinOff size={14} /> : <Pin size={14} />}
                  </button>
                </Link>
              );
            })
          ) : (dmError || groupsError) ? (
            <div className="discord-dm-empty-row">
              一覧の読み込みに失敗しました{" "}
              <button
                onClick={() => { mutate(); mutateGroups(); mutateRequests(); }}
                className="underline"
              >
                再試行
              </button>
            </div>
          ) : (
            <div className="discord-dm-empty-row">{q.trim() ? `「${q.trim()}」に一致する会話が見つかりませんでした` : "会話履歴はまだありません"}</div>
          )}
          {/* #17: 200件超のDMへ「さらに表示」で辿る。 */}
          {dmHasMore && (
            <div className="px-2 pt-1">
              <button type="button" className="btn-ghost border border-app text-xs w-full py-1.5 rounded-lg" onClick={() => void loadMoreDms()} disabled={loadingMoreDms}>
                {loadingMoreDms ? "読み込み中…" : "さらに表示"}
              </button>
            </div>
          )}
        </section>
      </aside>

      <div className="hidden md:flex flex-1 min-w-0 items-center justify-center overflow-y-auto discord-dm-stage">
        <h1 className="discord-dm-empty-title">会話を選択してください</h1>
      </div>

      {showNewDm && <NewDmModal onClose={() => setShowNewDm(false)} />}
      {showNewGroup && <NewGroupModal onClose={() => setShowNewGroup(false)} onCreated={() => mutateGroups()} />}

      {menu && menuItem && (
        <>
          <button type="button" className="fixed inset-0 z-40 cursor-default" aria-label="メニューを閉じる" onClick={() => setMenu(null)} />
          <div
            className="fixed z-50 min-w-[220px] overflow-hidden rounded-md border border-app bg-secondary shadow-2xl py-1 text-sm"
            style={{
              left: Math.max(12, Math.min(menu.x, typeof window !== "undefined" ? window.innerWidth - 232 : menu.x)),
              top: Math.max(12, Math.min(menu.y, typeof window !== "undefined" ? window.innerHeight - 320 : menu.y)),
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-3 py-1.5 text-xs text-muted truncate">{menuTitle}</div>
            <button className="w-full text-left px-3 py-1.5 min-h-[44px] hover:bg-tertiary flex items-center gap-2" onClick={() => { void markItemRead(menuItem); setMenu(null); }}>
              <CheckCheck size={14} /> すべて既読にする
            </button>
            <button className="w-full text-left px-3 py-1.5 min-h-[44px] hover:bg-tertiary flex items-center gap-2" onClick={() => { const href = menuItem.kind === "dm" ? `/dm/${menuItem.id}` : `/groups/${menuItem.id}`; setMenu(null); router.push(href); }}>
              <MessageSquareText size={14} /> 会話を開く
            </button>
            <button className="w-full text-left px-3 py-1.5 min-h-[44px] hover:bg-tertiary flex items-center gap-2" onClick={() => { void togglePin(menuItem.kind, menuItem.id); setMenu(null); }}>
              {menuItem.isPinned ? <PinOff size={14} /> : <Pin size={14} />} {menuItem.isPinned ? "ピン留めを解除" : "ピン留めする"}
            </button>
            {menuItem.kind === "dm" ? (
              <>
              {/* 2026-12-16 日次 #12: プロフィールとブロックへの導線。 */}
              <button className="w-full text-left px-3 py-1.5 min-h-[44px] hover:bg-tertiary flex items-center gap-2" onClick={() => { const username = menuItem.data.partner.username; setMenu(null); if (username) router.push(`/profile/${username}`); }}>
                <User size={14} /> プロフィールを見る
              </button>
              <button className="w-full text-left px-3 py-1.5 min-h-[44px] hover:bg-red-500/10 text-red-400 flex items-center gap-2" onClick={() => { const partner = menuItem.data.partner; setMenu(null); void blockDmPartner(partner); }}>
                <Ban size={14} /> ブロックする
              </button>
              // 2026-12-09 日次 #10: ミュート状態の取得完了まで無効化し
              // 「読み込み中…」と表示する。取得前は menuDmLevel が null で
              // 常に「ミュートする」と出て、ミュート済みの早押しが無操作に見えた。
              <button className="w-full text-left px-3 py-1.5 min-h-[44px] hover:bg-tertiary flex items-center gap-2 disabled:opacity-40 disabled:cursor-wait" disabled={menuDmLevel === null} onClick={() => { void toggleDmMute(menuItem); setMenu(null); }}>
                {menuDmLevel === null ? null : menuDmMuted ? <Bell size={14} /> : <BellOff size={14} />} {menuDmLevel === null ? "読み込み中…" : menuDmMuted ? "ミュートを解除" : "ミュートする"}
              </button>
              </>
            ) : (
              <>
                <div className="my-1 border-t border-app" />
                <div className="px-3 py-1 text-xs text-muted uppercase">通知</div>
                {([["all", "すべて通知"], ["mentions", "メンションのみ"], ["none", "通知しない"]] as const).map(([value, label]) => (
                  <button key={value} className={`w-full text-left px-3 py-1.5 min-h-[44px] hover:bg-tertiary flex items-center justify-between ${menuGroupLevel === value ? "text-primary font-medium" : ""}`} onClick={() => { void setGroupNotify(menuItem, value); setMenu(null); }}>
                    {label}
                    {menuGroupLevel === value && <Check size={14} />}
                  </button>
                ))}
                <div className="my-1 border-t border-app" />
                <button className="w-full text-left px-3 py-1.5 min-h-[44px] hover:bg-red-500/10 text-red-400 flex items-center gap-2" onClick={() => { setMenu(null); void leaveGroup(menuItem); }}>
                  <LogOut size={14} /> グループから退出
                </button>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/** 新規DMの作成モーダル (D-U4)。ユーザー検索は従来の検索欄と同じ
 * /api/users/search を使う (300ms デバウンス)。ユーザーを選ぶと
 * /dm/<id> へ行き、そこで会話が開く (従来の検索結果リンクと同じ遷移)。 */
function NewDmModal({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQ(q), 300);
    return () => window.clearTimeout(t);
  }, [q]);
  const { data: users, error: usersError } = useSWR(debouncedQ ? `/api/users/search?q=${encodeURIComponent(debouncedQ)}` : null, fetcher);
  const usersList: any[] = Array.isArray(users) ? users : [];

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50" onClick={onClose}>
      <div className="card w-[420px] max-w-[92vw] max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-3">
          <h3 className="font-bold text-lg">新規DM</h3>
          <button onClick={onClose} className="text-muted hover:text-primary inline-flex min-w-[44px] min-h-[44px] items-center justify-center" aria-label="閉じる"><X size={18} /></button>
        </div>
        <div className="relative">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
          <input
            className="input pl-9 w-full"
            placeholder="ユーザーを検索"
            aria-label="DMするユーザーを検索"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            autoFocus
          />
        </div>
        {debouncedQ && (
          <div className="space-y-1 max-h-64 overflow-y-auto mt-2">
            {usersList.map((u: any) => (
              <Link prefetch={false} key={u.id} href={`/dm/${u.id}`}
                onMouseEnter={() => router.prefetch(`/dm/${u.id}`)}
                onFocus={() => router.prefetch(`/dm/${u.id}`)}
                className="flex items-center gap-2 p-2 rounded hover:bg-tertiary">
                <Avatar src={u.avatarUrl} name={u.displayName} size={34} />
                <div className="min-w-0">
                  <div className="font-semibold truncate">{u.displayName}</div>
                  <div className="text-xs text-muted truncate">@{u.username}</div>
                </div>
              </Link>
            ))}
            {usersError?.status === 429 ? (
              <div className="px-3 py-2 text-sm text-muted">検索が多すぎます。少し待ってください</div>
            ) : usersError ? (
              <div className="px-3 py-2 text-sm text-muted">検索に失敗しました</div>
            ) : users !== undefined && usersList.length === 0 ? (
              <div className="px-3 py-2 text-sm text-muted">「{debouncedQ}」に一致するユーザーが見つかりませんでした</div>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}

function NewGroupModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [q, setQ] = useState("");
  // 入力のたびに /api/users/search を叩かないよう、300ms デバウンスした
  // クエリを SWR のキーにする (右レールと同じ方式)。
  const [debouncedQ, setDebouncedQ] = useState("");
  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQ(q), 300);
    return () => window.clearTimeout(t);
  }, [q]);
  const { data: users, error: usersError } = useSWR(debouncedQ ? `/api/users/search?q=${encodeURIComponent(debouncedQ)}` : null, fetcher);
  const [selected, setSelected] = useState<any[]>([]);
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);

  const toggle = (u: any) => {
    setSelected((prev) => (prev.some((s) => s.id === u.id) ? prev.filter((s) => s.id !== u.id) : [...prev, u]));
  };

  const create = async () => {
    if (selected.length < 2) return;
    setCreating(true);
    // 2026-12-12 連続スイープ 0541 DM #10: fetch が reject すると
    // setCreating(false) に到達せず「作成中...」のまま固まっていた。
    // try/catch/finally で必ず解除し、通信失敗もトーストで知らせる。
    try {
    const res = await fetch("/api/groups", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: name.trim() || undefined, memberIds: selected.map((s) => s.id) }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      // 2026-11-23 2141 #9: 同じメンバーのグループが既にあった場合は
      // 新規作成せず既存のものを開く (API が existing: true を返す)。
      if ((data as any)?.existing) {
        window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "同じメンバーのグループがすでにあるため開きました", kind: "discord" } }));
      }
      onCreated();
      onClose();
      window.location.href = `/groups/${data.id}`;
    } else {
      // 失敗時は無言にしない (セッション切れ等に気づけるようにする)。
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "グループの作成に失敗しました", kind: "discord" } }));
    }
    } catch {
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: "グループの作成に失敗しました", kind: "discord" } }));
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50" onClick={onClose}>
      <div className="card w-[420px] max-w-[92vw]" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-3">
          <h3 className="font-bold text-lg">グループDMを作成</h3>
          <button onClick={onClose} className="text-muted hover:text-primary inline-flex min-w-[44px] min-h-[44px] items-center justify-center" aria-label="閉じる"><X size={18} /></button>
        </div>
        <input className="input mb-2" placeholder="グループ名(任意)" value={name} onChange={(e) => setName(e.target.value)} maxLength={50} />
        {selected.length > 0 && (
          <div className="flex flex-wrap gap-1.5 mb-2 max-h-28 overflow-y-auto overscroll-contain">
            {selected.map((s) => (
              <span key={s.id} className="text-xs bg-tertiary px-2 py-1 rounded-full flex items-center gap-1">
                {s.displayName}
                <button type="button" onClick={() => toggle(s)} className="inline-flex min-w-[28px] min-h-[28px] -my-1 -mr-1 items-center justify-center" aria-label={`${s.displayName}を外す`}><X size={13} /></button>
              </span>
            ))}
          </div>
        )}
        <input className="input mb-2" placeholder="参加させたいユーザーを検索(2人以上)" value={q} onChange={(e) => setQ(e.target.value)} />
        {debouncedQ && usersError && (
          <div className="text-sm text-muted mb-2">{usersError?.status === 429 ? "検索が多すぎます。少し待ってください" : "検索に失敗しました"}</div>
        )}
        {debouncedQ && !usersError && users !== undefined && users?.length === 0 && (
          <div className="text-sm text-muted mb-2">「{debouncedQ}」に一致するユーザーが見つかりませんでした</div>
        )}
        {debouncedQ && users?.length > 0 && (
          <div className="space-y-1 max-h-48 overflow-y-auto mb-2">
            {users.map((u: any) => (
              <button
                key={u.id}
                onClick={() => toggle(u)}
                className={`w-full flex items-center gap-2 p-2 rounded text-left ${selected.some((s) => s.id === u.id) ? "bg-tertiary" : "hover:bg-tertiary/60"}`}
              >
                <Avatar src={u.avatarUrl} name={u.displayName} size={28} />
                <div className="text-sm min-w-0">
                  <div className="truncate">{u.displayName}</div>
                  <div className="text-muted text-xs truncate">@{u.username}</div>
                </div>
              </button>
            ))}
          </div>
        )}
        <div className="flex gap-2 justify-end mt-3">
          <button className="btn-ghost" onClick={onClose}>キャンセル</button>
          <button className="btn" onClick={create} disabled={selected.length < 2 || creating}>
            {creating ? "作成中..." : "作成"}
          </button>
        </div>
      </div>
    </div>
  );
}
