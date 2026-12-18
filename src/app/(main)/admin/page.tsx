"use client";
import { useSession } from "next-auth/react";
import useSWR from "swr";
import { useEffect, useRef, useState } from "react";
import { Megaphone, Search, Sparkles, Trash2, Flag, BadgeCheck } from "lucide-react";
import Avatar from "@/components/Avatar";
import UserBadge from "@/components/UserBadge";
import AiUsagePanel from "@/components/admin/AiUsagePanel";
import SiteRedirectPanel from "@/components/admin/SiteRedirectPanel";
import TetrisGuestRecoveryPanel from "@/components/admin/TetrisGuestRecoveryPanel";

// API が { error } を返したら throw する。返された { error } オブジェクトを
// そのまま data にすると、描画側の .map/.filter が TypeError でページ全体が
// クラッシュするため (SWR の error として扱い、data は undefined のままにする)。
const fetcher = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) {
    const body = await r.json().catch(() => ({}));
    const err: any = new Error(body?.error || `読み込みに失敗しました (${r.status})`);
    err.status = r.status;
    throw err;
  }
  return r.json();
};

export default function AdminPage() {
  const { data: session, status } = useSession();
  const { data: ticketsData, error: ticketsError, mutate } = useSWR("/api/support", fetcher);
  const [extraTickets, setExtraTickets] = useState<any[]>([]);
  const [ticketsNextCursor, setTicketsNextCursor] = useState<string | null | undefined>(undefined);
  const [loadingMoreTickets, setLoadingMoreTickets] = useState(false);
  // 2026-12-10 日次 #6: GET は { tickets, nextCursor } を返す。50 件を超えた分は
  // 「もっと見る」でカーソルを辿って読む (更新ノートの extraNotes と同じ流儀)。
  const ticketList: any[] = [...(ticketsData?.tickets || []), ...extraTickets];
  const ticketsNextCursorValue = ticketsNextCursor !== undefined ? ticketsNextCursor : ticketsData?.nextCursor ?? null;
  const loadMoreTickets = async () => {
    if (!ticketsNextCursorValue || loadingMoreTickets) return;
    setLoadingMoreTickets(true);
    try {
      const r = await fetch(`/api/support?cursor=${encodeURIComponent(ticketsNextCursorValue)}`);
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || "読み込みに失敗しました");
      setExtraTickets((prev) => [...prev, ...(data.tickets || [])]);
      setTicketsNextCursor(data.nextCursor ?? null);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "読み込みに失敗しました");
    } finally {
      setLoadingMoreTickets(false);
    }
  };
  const [expanded, setExpanded] = useState<string | null>(null);
  // 2026-11-26 日次 #10: 一時パスワードはチケット ID ごとに持つ (単一 state
  // では別チケットを開いたときにも入力値が残り、誤ったチケットでリセットする恐れがある)。
  const [newPwByTicket, setNewPwByTicket] = useState<Record<string, string>>({});
  // 2026-11-26 日次 #13: 審査・通報解決の処理中ガード (連打で成功メッセージが
  // 2回目の 400 エラーで上書きされるのを防ぐ。同ページの broadcasting /
  // publishingNow と同じパターン)。
  const [reviewingId, setReviewingId] = useState<string | null>(null);
  const [resolvingReportId, setResolvingReportId] = useState<string | null>(null);
  // 2026-12-17 日次 #20: 更新ノート削除・チケットclose/リセット・バッジ切替の処理中ガード。
  const [deletingNoteId, setDeletingNoteId] = useState<string | null>(null);
  const [closingTicketId, setClosingTicketId] = useState<string | null>(null);
  const [resolvingTicketId, setResolvingTicketId] = useState<string | null>(null);
  const [togglingVerifyId, setTogglingVerifyId] = useState<string | null>(null);
  // 2026-11-26 日次 #6: 却下理由の入力欄。却下ボタンを押した申請の ID を保持し、
  // 理由を note として API へ送る (API は body.note を adminNote に保存済み)。
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectNote, setRejectNote] = useState("");
  const [msg, setMsg] = useState("");
  const [q, setQ] = useState("");
  // 2026-12-17 日次 #1: 検索はデバウンスし、keepPreviousData で前回結果を
  // 保持する。従来は1文字ごとに SWR キーが変わって data が undefined に
  // なり、入場ゲートの早期 return で入力欄ごとアンマウントされていた。
  const [debouncedQ, setDebouncedQ] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q), 300);
    return () => clearTimeout(t);
  }, [q]);
  const { data: usersData, error: usersError, mutate: mutateUsers } = useSWR(
    `/api/admin/users${debouncedQ ? `?q=${encodeURIComponent(debouncedQ)}` : ""}`,
    fetcher,
    { keepPreviousData: true }
  );
  // 2026-12-10 日次 #6・#13: チケット／ユーザー／通報の「もっと見る」用追加分
  // (更新ノートの extraNotes と同じ流儀。検索 q が変わったらユーザー追加分を捨てる)。
  const [extraUsers, setExtraUsers] = useState<any[]>([]);
  const [usersNextCursor, setUsersNextCursor] = useState<string | null | undefined>(undefined);
  const [loadingMoreUsers, setLoadingMoreUsers] = useState(false);
  const [extraReports, setExtraReports] = useState<any[]>([]);
  const [reportsNextCursor, setReportsNextCursor] = useState<string | null | undefined>(undefined);
  const [loadingMoreReports, setLoadingMoreReports] = useState(false);
  useEffect(() => {
    setExtraUsers([]);
    setUsersNextCursor(undefined);
  }, [debouncedQ]);
  const allUsers: any[] = [...(usersData?.users || []), ...extraUsers];
  const usersNextCursorValue = usersNextCursor !== undefined ? usersNextCursor : usersData?.nextCursor ?? null;
  const loadMoreUsers = async () => {
    if (!usersNextCursorValue || loadingMoreUsers) return;
    setLoadingMoreUsers(true);
    try {
      const r = await fetch(`/api/admin/users?${debouncedQ ? `q=${encodeURIComponent(debouncedQ)}&` : ""}cursor=${encodeURIComponent(usersNextCursorValue)}`);
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || "読み込みに失敗しました");
      setExtraUsers((prev) => [...prev, ...(data.users || [])]);
      setUsersNextCursor(data.nextCursor ?? null);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "読み込みに失敗しました");
    } finally {
      setLoadingMoreUsers(false);
    }
  };
  const [broadcastText, setBroadcastText] = useState("");
  // #10: 下書きごとの冪等キー。送信失敗後に同じ本文で再送しても
  // サーバー側で既存投稿に寄せられ、二重投稿・通知二重にならない。
  // 本文を変えたら新しいキーにする。
  const broadcastKeyRef = useRef<{ text: string; key: string } | null>(null);
  const [broadcasting, setBroadcasting] = useState(false);
  const { data: updateNotes, error: updateNotesError, mutate: mutateUpdateNotes } = useSWR("/api/admin/update-notes", fetcher);
  const { data: reportsData, error: reportsError, mutate: mutateReports } = useSWR("/api/admin/reports", fetcher);
  // 2026-12-10 日次 #13: GET は { reports, nextCursor, total } を返す。
  const openReports: any[] = [...(reportsData?.reports || []), ...extraReports];
  const reportsNextCursorValue = reportsNextCursor !== undefined ? reportsNextCursor : reportsData?.nextCursor ?? null;
  const loadMoreReports = async () => {
    if (!reportsNextCursorValue || loadingMoreReports) return;
    setLoadingMoreReports(true);
    try {
      const r = await fetch(`/api/admin/reports?cursor=${encodeURIComponent(reportsNextCursorValue)}`);
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || "読み込みに失敗しました");
      setExtraReports((prev) => [...prev, ...(data.reports || [])]);
      setReportsNextCursor(data.nextCursor ?? null);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "読み込みに失敗しました");
    } finally {
      setLoadingMoreReports(false);
    }
  };
  const { data: verificationData, error: verificationError, mutate: mutateVerification } = useSWR("/api/admin/verification-requests", fetcher);
  // 2026-12-17 日次 #6: API は pending を別取得して { pending, reviewed,
  // pendingTotal, pendingNextCursor } を返す。pending の続きはカーソルで辿る。
  const [extraPending, setExtraPending] = useState<any[]>([]);
  const [pendingNextCursor, setPendingNextCursor] = useState<string | null | undefined>(undefined);
  const [loadingMorePending, setLoadingMorePending] = useState(false);
  const pendingVerification: any[] = [...(verificationData?.pending || []), ...extraPending];
  const pendingVerificationTotal: number = verificationData?.pendingTotal ?? pendingVerification.length;
  const reviewedVerification: any[] = verificationData?.reviewed || [];
  const pendingNextCursorValue = pendingNextCursor !== undefined ? pendingNextCursor : verificationData?.pendingNextCursor ?? null;
  const loadMorePending = async () => {
    if (!pendingNextCursorValue || loadingMorePending) return;
    setLoadingMorePending(true);
    try {
      const r = await fetch(`/api/admin/verification-requests?pendingCursor=${encodeURIComponent(pendingNextCursorValue)}`);
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || "読み込みに失敗しました");
      setExtraPending((prev) => [...prev, ...(data.pending || [])]);
      setPendingNextCursor(data.pendingNextCursor ?? null);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "読み込みに失敗しました");
    } finally {
      setLoadingMorePending(false);
    }
  };
  const reviewVerification = async (id: string, action: "approve" | "reject", note?: string) => {
    if (reviewingId) return;
    setReviewingId(id);
    try {
      const res = await fetch(`/api/admin/verification-requests/${id}/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...(note !== undefined ? { note } : {}) }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setMsg(action === "approve" ? "認証バッジを付与しました。" : "申請を却下しました。");
        setExtraPending([]);
        setPendingNextCursor(undefined);
        mutateVerification();
      } else setMsg(data.error || "審査に失敗しました");
    } finally {
      setReviewingId(null);
    }
  };
  const resolveReport = async (id: string, action: "dismiss" | "remove") => {
    if (resolvingReportId) return;
    setResolvingReportId(id);
    try {
      const res = await fetch(`/api/admin/reports/${id}/resolve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setMsg(action === "remove" ? "通報対象を削除しました。" : "通報を対応済みにしました。");
        setExtraReports([]);
        setReportsNextCursor(undefined);
        mutateReports();
      } else setMsg(data.error || "対応に失敗しました");
    } finally {
      setResolvingReportId(null);
    }
  };
  const [updateNoteText, setUpdateNoteText] = useState("");
  const [publishingNow, setPublishingNow] = useState(false);
  const [addingNote, setAddingNote] = useState(false);
  // 早期return (読み込み中/管理者ゲート) より前に置く。後ろにあると
  // 読み込み完了の瞬間にhooks数が増えてReact error #310で落ちる。
  const [extraNotes, setExtraNotes] = useState<any[]>([]);
  const [notesNextCursor, setNotesNextCursor] = useState<string | null | undefined>(undefined);
  const [loadingMoreNotes, setLoadingMoreNotes] = useState(false);

  // 入場ゲートは JWT の isAdmin クレームでは判定しない。あれはログイン時の値が
  // 最大 30 日残るため、昇格した管理者が入れず、剥奪された管理者が見続ける。
  // 代わりに DB 確認済みの管理者 API (/api/admin/users) の成否で判定する
  // (requireAdminSession が毎回 DB の isAdmin を読み直す)。
  // セッション読込中や API 読込中はゲートを出さず、読込中表示にする
  // (本物の管理者に一瞬「管理者専用ページです」を見せない)。
  const usersDenied = (usersError as any)?.status === 403;
  // #1: 入場ゲートは一度確認できたら固定する。検索キー変更や一時的な
  // 取得失敗でゲートが閉じ、入力欄ごと消えるのを防ぐ (403 の場合は
  // usersDenied 側で管理者専用表示に切り替わる)。
  const [adminConfirmedOnce, setAdminConfirmedOnce] = useState(false);
  useEffect(() => {
    if (Array.isArray(usersData?.users)) setAdminConfirmedOnce(true);
  }, [usersData]);
  const adminConfirmed = adminConfirmedOnce || Array.isArray(usersData?.users);
  const loadError = usersError || ticketsError || updateNotesError || reportsError || verificationError;
  const retryAll = () => {
    mutate();
    mutateUsers();
    mutateUpdateNotes();
    mutateReports();
    mutateVerification();
  };

  if (status === "loading" || (!adminConfirmed && !loadError && !usersDenied)) {
    return <div className="p-8 text-muted">読み込み中...</div>;
  }
  if (!session?.user || usersDenied) {
    return <div className="p-8 text-red-400">管理者専用ページです</div>;
  }
  if (!adminConfirmed) {
    return (
      <div className="p-8 space-y-3">
        <div className="text-red-400">管理者データの読み込みに失敗しました。{loadError?.message || ""}</div>
        <button className="btn" onClick={retryAll}>再読み込み</button>
      </div>
    );
  }

  const resolve = async (id: string) => {
    if (resolvingTicketId) return;
    const pw = newPwByTicket[id] || "";
    if (pw.length < 6) {
      setMsg("6文字以上");
      return;
    }
    // 2026-12-10 日次 #7: 誤タップで全セッションから追い出す事故を防ぐため確認を挟む。
    if (!confirm("パスワードをリセットしますか？対象ユーザーは全ての端末からログアウトされます。")) return;
    setResolvingTicketId(id);
    let res: Response;
    let data: any;
    try {
      res = await fetch(`/api/support/${id}/resolve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ newPassword: pw }),
      });
      data = await res.json().catch(() => ({}));
    } catch {
      setMsg("リセットに失敗しました。通信環境を確認してください");
      return;
    } finally {
      setResolvingTicketId(null);
    }
    if (res.ok) {
      // C1: API は平文パスワードを返さなくなった。入力した一時パスワードは
      // この画面にしかないため、チケットの連絡先情報の手段でユーザーへ伝える。
      setMsg("パスワードをリセットしました。入力した一時パスワードをユーザーへお伝えください。");
      setNewPwByTicket((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setExtraTickets([]);
      setTicketsNextCursor(undefined);
      mutate();
    } else setMsg(data.error);
  };

  // バグ報告・要望・問い合わせチケットを対応済みにする (パスワード不要)。
  const closeTicket = async (id: string) => {
    // #20: 確認と処理中ガード (誤タップ・連打防止)。
    if (closingTicketId) return;
    if (!confirm("このチケットを対応済みにしますか？")) return;
    setClosingTicketId(id);
    try {
      const res = await fetch(`/api/support/${id}/close`, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setMsg("チケットを対応済みにしました。");
        setExtraTickets([]);
        setTicketsNextCursor(undefined);
        mutate();
      } else setMsg(data.error || "対応に失敗しました");
    } catch {
      setMsg("対応に失敗しました。通信環境を確認してください");
    } finally {
      setClosingTicketId(null);
    }
  };

  const kindLabel = (k: string) =>
    k === "bug" ? "バグ報告" : k === "feature" ? "要望" : k === "inquiry" ? "問い合わせ" : "パスワード復旧";

  const toggleVerify = async (userId: string, value: boolean) => {
    if (togglingVerifyId) return;
    setTogglingVerifyId(userId);
    // 2026-12-17 日次 #14: 「もっと見る」分の extraUsers も含めて楽観更新する。
    // 従来は SWR 再取得分しか変わらず、51件目以降は古い表示のまま
    // 同じ値を送り続けていた。失敗時は再取得で戻す。
    setExtraUsers((prev) => prev.map((u) => (u.id === userId ? { ...u, isVerified: value } : u)));
    mutateUsers(
      (current: any) =>
        current?.users
          ? { ...current, users: current.users.map((u: any) => (u.id === userId ? { ...u, isVerified: value } : u)) }
          : current,
      { revalidate: false }
    );
    try {
      const res = await fetch(`/api/admin/users/${userId}/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMsg(data.error || "更新に失敗しました");
        setExtraUsers((prev) => prev.map((u) => (u.id === userId ? { ...u, isVerified: !value } : u)));
        mutateUsers();
        return;
      }
      setMsg(value ? "青い認証マークを付与しました" : "青い認証マークを解除しました");
      mutateUsers();
    } catch {
      setMsg("更新に失敗しました。通信環境を確認してください");
      setExtraUsers((prev) => prev.map((u) => (u.id === userId ? { ...u, isVerified: !value } : u)));
      mutateUsers();
    } finally {
      setTogglingVerifyId(null);
    }
  };

  const broadcast = async () => {
    const text = broadcastText.trim();
    if (!text || broadcasting) return;
    if (!confirm("全ユーザーへ全体通知を送信しますか？")) return;
    if (!broadcastKeyRef.current || broadcastKeyRef.current.text !== text) {
      const key =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
      broadcastKeyRef.current = { text, key };
    }
    setBroadcasting(true);
    try {
      const res = await fetch("/api/admin/broadcast", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: text, idempotencyKey: broadcastKeyRef.current.key }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMsg(data.error || "送信に失敗しました");
        return;
      }
      broadcastKeyRef.current = null;
      setBroadcastText("");
      setMsg(data.deduplicated ? "送信済みでした（再送のため二重送信はしていません）" : "全ユーザー向け通知ツイートを送信しました");
    } catch {
      setMsg("送信に失敗しました。同じ内容で再送しても二重送信にはなりません");
    } finally {
      setBroadcasting(false);
    }
  };

  const addUpdateNote = async () => {
    if (!updateNoteText.trim() || addingNote) return;
    setAddingNote(true);
    const res = await fetch("/api/admin/update-notes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: updateNoteText.trim() }),
    });
    const data = await res.json().catch(() => ({}));
    setAddingNote(false);
    if (!res.ok) {
      setMsg(data.error || "追加に失敗しました");
      return;
    }
    setUpdateNoteText("");
    setExtraNotes([]);
    setNotesNextCursor(undefined);
    mutateUpdateNotes();
  };

  const deleteUpdateNote = async (id: string) => {
    // #20: 確認と処理中ガード (誤タップ・連打防止)。
    if (deletingNoteId) return;
    if (!confirm("この更新ノートを削除しますか？")) return;
    setDeletingNoteId(id);
    try {
      const res = await fetch(`/api/admin/update-notes/${id}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMsg(data.error || "削除に失敗しました");
        return;
      }
      setExtraNotes([]);
      setNotesNextCursor(undefined);
      mutateUpdateNotes();
    } catch {
      setMsg("削除に失敗しました。通信環境を確認してください");
    } finally {
      setDeletingNoteId(null);
    }
  };

  // 2026-11-26 日次 #11: GET は { notes, nextCursor } を返す。未投稿メモが
  // 先に並ぶため、50 件を超えた分は「もっと見る」でカーソルを辿って読む。
  const notesList: any[] = updateNotes?.notes || [];
  const allUpdateNotes = [...notesList, ...extraNotes];
  const updateNotesNextCursor = notesNextCursor !== undefined ? notesNextCursor : updateNotes?.nextCursor ?? null;
  const loadMoreNotes = async () => {
    if (!updateNotesNextCursor || loadingMoreNotes) return;
    setLoadingMoreNotes(true);
    try {
      const r = await fetch(`/api/admin/update-notes?cursor=${encodeURIComponent(updateNotesNextCursor)}`);
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || "読み込みに失敗しました");
      setExtraNotes((prev) => [...prev, ...(data.notes || [])]);
      setNotesNextCursor(data.nextCursor ?? null);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "読み込みに失敗しました");
    } finally {
      setLoadingMoreNotes(false);
    }
  };

  const pendingUpdateNotes = allUpdateNotes.filter((n: any) => !n.postedAt);
  // #4: 投稿済み最新5件は API の postedNotes (postedAt desc) を使う。
  // 一覧先頭から slice すると最古5件になっていた。
  const postedUpdateNotes: any[] =
    updateNotes?.postedNotes ??
    allUpdateNotes
      .filter((n: any) => n.postedAt)
      .sort((a: any, b: any) => new Date(b.postedAt).getTime() - new Date(a.postedAt).getTime())
      .slice(0, 5);

  return (
    <div className="flex-1 overflow-y-auto p-6 max-w-5xl mx-auto w-full space-y-6">
      <div>
        <h1 className="text-2xl font-bold">管理画面</h1>
        <p className="text-sm text-muted mt-1">認証バッジの付与、全体通知ツイート、サポート対応、AIプロバイダの使用量・切替設定を行えます。</p>
      </div>
      {msg && <div className="p-2 rounded bg-yellow-500/20 text-yellow-300 text-sm">{msg}</div>}
      {loadError && (
        <div className="p-2 rounded bg-red-500/20 text-red-300 text-sm flex items-center justify-between gap-3 flex-wrap">
          <span>一部のデータの読み込みに失敗しました。{loadError?.message || ""}</span>
          <button className="btn-ghost border border-app text-sm shrink-0" onClick={retryAll}>再読み込み</button>
        </div>
      )}

      <AiUsagePanel />

      <SiteRedirectPanel />

      <TetrisGuestRecoveryPanel />

      <section className="card space-y-3">
        <div className="flex items-center gap-2 font-bold"><Flag size={18} className="text-red-400" /> 通報 ({reportsData?.total ?? openReports.length}件)</div>
        {openReports.length === 0 ? (
          <div className="text-sm text-muted">対応中の通報はありません。</div>
        ) : (
          openReports.map((r: any) => (
            <div key={r.id} className="border border-app rounded-lg p-3 space-y-1">
              <div className="flex items-center gap-2 text-sm flex-wrap">
                <span className="font-medium">{r.target?.label || r.targetType}</span>
                <span className="text-xs text-muted">{r.reason}</span>
                <span className="text-xs text-muted ml-auto">{new Date(r.createdAt).toLocaleString("ja-JP")}</span>
              </div>
              {r.target?.snippet && <div className="text-sm text-muted break-words">{r.target.snippet}</div>}
              {r.details && <div className="text-sm break-words">{r.details}</div>}
              <div className="text-xs text-muted">通報者: @{r.reporter?.username}</div>
              <div className="flex gap-2 pt-1">
                {(r.targetType === "post" || r.targetType === "channel_message") && (
                  <button className="btn-ghost border border-app text-sm text-red-400" disabled={resolvingReportId === r.id} onClick={() => { if (confirm("通報対象を削除しますか？")) resolveReport(r.id, "remove"); }}>{resolvingReportId === r.id ? "処理中..." : "対象を削除"}</button>
                )}
                <button className="btn-ghost border border-app text-sm" disabled={resolvingReportId === r.id} onClick={() => resolveReport(r.id, "dismiss")}>{resolvingReportId === r.id ? "処理中..." : "問題なしとして閉じる"}</button>
              </div>
            </div>
          ))
        )}
        {reportsNextCursorValue && (
          <div className="flex justify-center">
            <button className="btn-ghost border border-app text-sm" disabled={loadingMoreReports} onClick={loadMoreReports}>
              {loadingMoreReports ? "読み込み中..." : "もっと見る（古い通報を表示）"}
            </button>
          </div>
        )}
      </section>

      <section className="card space-y-3">
        <div className="flex items-center gap-2 font-bold"><BadgeCheck size={18} className="text-sky-400" /> 認証バッジの申請 ({pendingVerificationTotal}件)</div>
        {pendingVerification.length === 0 ? (
          <div className="text-sm text-muted">審査中の申請はありません。</div>
        ) : (
          pendingVerification.map((r: any) => (
            <div key={r.id} className="border border-app rounded-lg p-3 space-y-1">
              <div className="flex items-center gap-2 text-sm flex-wrap">
                <Avatar src={r.user?.avatarUrl} name={r.user?.displayName} size={24} />
                <span className="font-medium">{r.user?.displayName}</span>
                <span className="text-xs text-muted">@{r.user?.username}</span>
                <span className="text-xs text-muted ml-auto">{new Date(r.createdAt).toLocaleString("ja-JP")}</span>
              </div>
              {r.user?.bio && <div className="text-sm text-muted break-words">{r.user.bio}</div>}
              <div className="text-sm break-words">申請理由：{r.reason}</div>
              <div className="flex gap-2 pt-1">
                <button className="btn text-sm" disabled={reviewingId === r.id} onClick={() => { if (confirm("この申請を承認しますか？")) reviewVerification(r.id, "approve"); }}>{reviewingId === r.id ? "処理中..." : "承認する"}</button>
                <button className="btn-ghost border border-app text-sm text-red-400" disabled={reviewingId === r.id} onClick={() => { setRejectingId(r.id); setRejectNote(""); }}>却下する</button>
              </div>
              {/* 2026-11-26 日次 #6: 却下時に理由入力欄を出し、note として送る。
                  理由は申請者の却下カードに表示される (adminNote)。 */}
              {rejectingId === r.id && (
                <div className="space-y-2 pt-1">
                  <textarea
                    className="input min-h-[64px]"
                    maxLength={500}
                    placeholder="却下理由（申請者に表示されます）"
                    value={rejectNote}
                    onChange={(e) => setRejectNote(e.target.value)}
                  />
                  <div className="flex gap-2">
                    <button
                      className="btn-ghost border border-app text-sm text-red-400"
                      disabled={reviewingId === r.id}
                      onClick={() => { if (confirm("この申請を却下しますか？")) { reviewVerification(r.id, "reject", rejectNote.trim()); setRejectingId(null); } }}
                    >
                      {reviewingId === r.id ? "処理中..." : "却下を確定する"}
                    </button>
                    <button className="btn-ghost border border-app text-sm" onClick={() => setRejectingId(null)}>キャンセル</button>
                  </div>
                </div>
              )}
            </div>
          ))
        )}
        {pendingNextCursorValue && (
          <div className="flex justify-center">
            <button className="btn-ghost border border-app text-sm" disabled={loadingMorePending} onClick={loadMorePending}>
              {loadingMorePending ? "読み込み中..." : "もっと見る（未審査の続きを表示）"}
            </button>
          </div>
        )}
        {reviewedVerification.length > 0 && (
          <details className="text-sm">
            <summary className="cursor-pointer text-muted">審査済み（{reviewedVerification.length}件）</summary>
            <div className="space-y-2 mt-2">
              {reviewedVerification.slice(0, 10).map((r: any) => (
                <div key={r.id} className="text-muted">
                  @{r.user?.username} — {r.status === "approved" ? "承認" : "却下"} ({new Date(r.reviewedAt || r.createdAt).toLocaleString("ja-JP")})
                </div>
              ))}
            </div>
          </details>
        )}
      </section>

      <section className="card space-y-3">
        <div className="flex items-center gap-2 font-bold"><Megaphone size={18} className="text-amber-400" /> 全ユーザーへ通知するツイート</div>
        <textarea className="input min-h-[120px]" maxLength={500} placeholder="重要なお知らせを入力..." value={broadcastText} onChange={(e) => setBroadcastText(e.target.value)} />
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="text-xs text-muted">管理アカウントは金色バッジで表示され、この投稿は通知一覧にも届きます。</div>
          <button className="btn" onClick={broadcast} disabled={broadcasting || !broadcastText.trim()}>{broadcasting ? "送信中..." : "全体通知を送信"}</button>
        </div>
      </section>

      <section className="card space-y-3">
        <div className="flex items-center gap-2 font-bold"><Sparkles size={18} className="text-sky-400" /> Xcordのアップデート告知キュー</div>
        <div className="flex gap-2">
          <input
            className="input flex-1"
            maxLength={300}
            placeholder="今回のアップデート内容を入力(例: DM画面の既読表示を修正)"
            value={updateNoteText}
            onChange={(e) => setUpdateNoteText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) addUpdateNote(); }}
          />
          <button className="btn text-sm shrink-0" onClick={addUpdateNote} disabled={addingNote || !updateNoteText.trim()}>
            {addingNote ? "追加中..." : "追加"}
          </button>
        </div>
        <div className="text-xs text-muted">
          毎日24:00(日本時間)に、ここに貯まっている未投稿の内容をもとに @Xcord が自分の言葉で1件のお知らせ投稿を書いて自動的に投稿します(内容の追加・省略はせず、文体だけAIが自然に整えます)。何も貯まっていない日は投稿されません。
        </div>
        {pendingUpdateNotes.length > 0 && (
          <div className="flex justify-end">
            <button
              className="btn-ghost text-sm"
              disabled={publishingNow}
              onClick={async () => {
                setPublishingNow(true);
                setMsg("");
                try {
                  const res = await fetch("/api/admin/update-notes/publish", { method: "POST" });
                  const data = await res.json().catch(() => ({}));
                  if (!res.ok) throw new Error(data.error || "投稿に失敗しました");
                  setMsg(data.posted ? "お知らせを投稿しました" : "投稿対象がありませんでした");
                  mutateUpdateNotes();
                } catch (e) {
                  setMsg(e instanceof Error ? e.message : "投稿に失敗しました");
                } finally {
                  setPublishingNow(false);
                }
              }}
            >
              {publishingNow ? "投稿中..." : "今すぐお知らせを投稿"}
            </button>
          </div>
        )}
        {pendingUpdateNotes.length > 0 && (
          <div className="space-y-2">
            <div className="text-xs text-muted font-medium">次回投稿予定({pendingUpdateNotes.length}件)</div>
            {pendingUpdateNotes.map((n: any) => (
              <div key={n.id} className="flex items-center gap-2 p-2.5 rounded-xl bg-tertiary/40">
                <div className="flex-1 min-w-0 text-sm">{n.content}</div>
                <button onClick={() => deleteUpdateNote(n.id)} disabled={deletingNoteId === n.id} className="btn-ghost p-1.5 text-red-400 disabled:opacity-50" title="削除">
                  <Trash2 size={15} />
                </button>
              </div>
            ))}
          </div>
        )}
        {postedUpdateNotes.length > 0 && (
          <div className="space-y-2">
            <div className="text-xs text-muted font-medium">投稿済み(最新5件)</div>
            {postedUpdateNotes.map((n: any) => (
              <div key={n.id} className="p-2.5 rounded-xl bg-tertiary/20 text-sm text-muted">
                {n.content}
                <span className="text-xs ml-2">({new Date(n.postedAt).toLocaleString("ja-JP")})</span>
              </div>
            ))}
          </div>
        )}
        {updateNotesNextCursor && (
          <div className="flex justify-center">
            <button className="btn-ghost border border-app text-sm" disabled={loadingMoreNotes} onClick={loadMoreNotes}>
              {loadingMoreNotes ? "読み込み中..." : "もっと見る（古いメモを表示）"}
            </button>
          </div>
        )}
      </section>

      <section className="card space-y-3">
        <div className="font-bold">ユーザー管理 / 青い認証マーク</div>
        <div className="relative">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
          <input className="input pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder="ユーザー名または表示名で検索" />
        </div>
        <div className="space-y-2">
          {allUsers.map((u: any) => (
            <div key={u.id} className="flex items-center gap-3 p-3 rounded-2xl bg-tertiary/40">
              <Avatar src={u.avatarUrl} name={u.displayName} size={44} />
              <div className="flex-1 min-w-0">
                <div className="font-medium inline-flex items-center gap-1.5 flex-wrap">
                  {u.displayName}
                  <UserBadge isPrivate={u.isPrivate} isVerified={u.isVerified} isAdmin={u.isAdmin} size={16} />
                </div>
                <div className="text-sm text-muted">@{u.username}</div>
                <div className="text-xs text-muted mt-1">投稿 {u._count.posts} · フォロワー {u._count.followers}</div>
              </div>
              {u.isAdmin ? (
                <div className="text-xs px-3 py-1 rounded-full bg-amber-400/15 text-amber-300">金色の管理バッジ</div>
              ) : (
                <button onClick={() => toggleVerify(u.id, !u.isVerified)} disabled={togglingVerifyId === u.id} className={u.isVerified ? "btn-ghost border border-app text-sm disabled:opacity-50" : "btn text-sm disabled:opacity-50"}>
                  {togglingVerifyId === u.id ? "処理中..." : u.isVerified ? "青バッジ解除" : "青バッジ付与"}
                </button>
              )}
            </div>
          ))}
          {allUsers.length === 0 && <div className="text-sm text-muted">一致するユーザーはいません</div>}
        </div>
        {usersNextCursorValue && (
          <div className="flex justify-center">
            <button className="btn-ghost border border-app text-sm" disabled={loadingMoreUsers} onClick={loadMoreUsers}>
              {loadingMoreUsers ? "読み込み中..." : "もっと見る"}
            </button>
          </div>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-bold">パスワード復旧チケット</h2>
        {ticketList.length === 0 && <div className="text-muted">チケットはありません</div>}
        {ticketList.map((t: any) => (
          <div key={t.id} className="card">
            <div className="flex justify-between items-start gap-3">
              <div className="flex-1">
                <div className="font-bold">
                  {t.kind && t.kind !== "password" ? (
                    <><span className="text-xs px-2 py-0.5 rounded-full bg-sky-400/15 text-sky-300 mr-2">{kindLabel(t.kind)}</span>{t.title || "(タイトルなし)"}</>
                  ) : (
                    <>@{t.username}</>
                  )}
                </div>
                <div className="text-sm text-muted">@{t.username} · 連絡先: {t.contactInfo || "(未指定)"}</div>
                <div className="text-xs text-muted mt-1">
                  ステータス: <span className={t.status === "open" ? "text-yellow-400" : "text-green-400"}>{t.status}</span> · {new Date(t.createdAt).toLocaleString("ja-JP")}
                </div>
              </div>
              <button onClick={() => setExpanded(expanded === t.id ? null : t.id)} className="btn-ghost text-sm">
                {expanded === t.id ? "閉じる" : "詳細"}
              </button>
            </div>
            {expanded === t.id && (
              <div className="mt-3 space-y-3 pt-3 border-t border-app">
                <div>
                  <div className="text-sm text-muted mb-1">{t.kind && t.kind !== "password" ? "内容" : "本人証明のヒント"}</div>
                  <div className="whitespace-pre-wrap bg-tertiary p-2 rounded text-sm">{t.reason}</div>
                </div>
                {t.steps && (
                  <div>
                    <div className="text-sm text-muted mb-1">再現手順</div>
                    <div className="whitespace-pre-wrap bg-tertiary p-2 rounded text-sm">{t.steps}</div>
                  </div>
                )}
                {t.status === "open" ? (
                  t.kind && t.kind !== "password" ? (
                    <div className="flex gap-2">
                      <button className="btn disabled:opacity-50" disabled={closingTicketId === t.id} onClick={() => closeTicket(t.id)}>{closingTicketId === t.id ? "処理中..." : "対応済みにする"}</button>
                    </div>
                  ) : (
                    <div className="flex gap-2 items-end">
                      <div className="flex-1">
                        <label className="text-sm text-muted">新しい一時パスワード</label>
                        <input className="input" value={newPwByTicket[t.id] || ""} onChange={(e) => setNewPwByTicket((prev) => ({ ...prev, [t.id]: e.target.value }))} placeholder="例: temp1234" />
                      </div>
                      <button className="btn disabled:opacity-50" disabled={resolvingTicketId === t.id} onClick={() => resolve(t.id)}>{resolvingTicketId === t.id ? "処理中..." : "リセット実行"}</button>
                    </div>
                  )
                ) : (
                  <div className="text-sm text-green-400">解決済み</div>
                )}
              </div>
            )}
          </div>
        ))}
        {ticketsNextCursorValue && (
          <div className="flex justify-center">
            <button className="btn-ghost border border-app text-sm" disabled={loadingMoreTickets} onClick={loadMoreTickets}>
              {loadingMoreTickets ? "読み込み中..." : "もっと見る（古いチケットを表示）"}
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
