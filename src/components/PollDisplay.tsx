"use client";
// 投稿カード内で使う投票 (Poll) 表示。
// - 未投票の場合: クリック可能な選択肢
// - 投票済み or 締切後: 結果バー付きの表示
// - multiSelect の場合は「投票を確定」ボタンで最終送信
import { useEffect, useMemo, useState } from "react";
import { useSession } from "next-auth/react";
import { Vote, Users } from "lucide-react";
import { PollShape, formatPollRemaining, largestRemainderPercentages } from "@/lib/pollTypes";
import { formatCount } from "@/lib/utils";

export default function PollDisplay({ poll: initial, readOnly = false }: { poll: PollShape; readOnly?: boolean }) {
  const [poll, setPoll] = useState<PollShape>(initial);
  const [pending, setPending] = useState<string[]>([]); // 複数選択時の一時選択
  const [busy, setBusy] = useState(false);
  // 2026-11-23 1141 #10: 締切を過ぎても開きっぱなしの画面では投票ボタンが
  // 残り続けたため、30 秒間隔で再描画して締切を反映する。
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => setTick((x) => x + 1), 30_000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => setPoll(initial), [initial.id, initial.closesAt, initial.totalVotes]);

  const closed = poll.closed || new Date(poll.closesAt).getTime() <= Date.now();
  const alreadyVoted = poll.myVotes.length > 0;
  // 2026-11-28 0341 #14: 未ログインだと投票ボタンが押せて「未認証」アラートが出るため、
  // ゲストは結果表示 (読み取り専用) にする。読み込み中 (loading) は従来通り
  // 投票フォームのままにし、ログイン済みユーザーに結果が一瞬見えるのを防ぐ。
  const { status: sessionStatus } = useSession();
  const isGuest = sessionStatus === "unauthenticated";
  // 2026-11-23 1141 #13: 引用枠の投票は結果表示のみ (投票できない)。
  const showResults = readOnly || closed || alreadyVoted || isGuest;

  const total = poll.totalVotes || 0;
  // 2026-11-28 0341 #19: 各選択肢を独立に丸めると合計が 99% / 101% になるため、
  // 最大剰余法で合計ちょうど 100 にする。
  const percentages = useMemo(
    () => largestRemainderPercentages(poll.options.map((o) => o.count), total),
    [poll.options, total]
  );
  const leader = useMemo(() => {
    if (total === 0) return null;
    let best = poll.options[0];
    for (const o of poll.options) if (o.count > (best?.count || 0)) best = o;
    return best;
  }, [poll.options, total]);

  const submit = async (optionIds: string[]) => {
    if (busy || closed || readOnly || isGuest || optionIds.length === 0) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/polls/${poll.id}/vote`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ optionIds }),
      });
      // 2026-11-23 日次 #14: 通信失敗 (fetch の throw や非 JSON の 500) が
      // 無言で、finally の setPending([]) で複数選択の一時選択まで消えていた。
      // 失敗時は alert を出し、選択は残す。成功時のみ選択を消す。
      let data: any = {};
      try {
        data = await res.json();
      } catch {
        data = {};
      }
      if (res.ok) {
        setPoll(data);
        setPending([]);
      } else {
        alert(data.error || "投票に失敗しました");
      }
    } catch {
      alert("投票に失敗しました。通信状態を確認してください");
    } finally {
      setBusy(false);
    }
  };

  const toggleOption = (id: string) => {
    if (closed || readOnly || isGuest) return;
    if (poll.multiSelect) {
      setPending((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
    } else {
      submit([id]);
    }
  };

  return (
    <div className="poll mt-3 rounded-2xl border border-app bg-tertiary/25 p-3" onClick={(e) => e.stopPropagation()}>
      {poll.question && (
        <div className="text-sm font-semibold mb-2 flex items-start gap-1.5">
          <Vote size={14} className="text-[var(--accent)] mt-0.5 shrink-0" />
          <span className="min-w-0 break-words">{poll.question}</span>
        </div>
      )}
      <div className="space-y-1.5">
        {poll.options.map((o, idx) => {
          const pct = percentages[idx] ?? 0;
          const chosen = poll.myVotes.includes(o.id) || pending.includes(o.id);
          const isLeader = leader?.id === o.id && total > 0;
          if (showResults) {
            return (
              <div key={o.id} className="poll-result relative rounded-xl overflow-hidden border border-app">
                <div
                  className={`absolute inset-y-0 left-0 ${chosen ? "bg-[var(--accent)]/25" : "bg-[var(--accent)]/10"} transition-all`}
                  style={{ width: `${pct}%` }}
                />
                <div className="relative flex items-center gap-2 px-3 py-2 text-sm">
                  <span className="text-[10px] font-bold text-muted w-5 text-center rounded-full border border-app px-1 py-0.5">
                    {String.fromCharCode(65 + o.position)}
                  </span>
                  <span className={`flex-1 min-w-0 truncate ${chosen ? "font-semibold" : ""}`}>{o.label}</span>
                  {chosen && <span className="text-[var(--accent)] text-xs">✓</span>}
                  {isLeader && !chosen && <span className="text-[10px] text-muted">首位</span>}
                  <span className="text-xs tabular-nums text-muted">{pct}%</span>
                </div>
              </div>
            );
          }
          const selected = pending.includes(o.id);
          return (
            <button
              key={o.id}
              type="button"
              onClick={() => toggleOption(o.id)}
              disabled={busy}
              className={`w-full text-left rounded-xl border transition-all px-3 py-2 text-sm inline-flex items-center gap-2
                ${selected ? "border-[var(--accent)] bg-[var(--accent)]/10 text-primary" : "border-app hover:border-[var(--accent)] hover:bg-[var(--accent)]/5"}`}
            >
              <span className="text-[10px] font-bold text-muted w-5 text-center rounded-full border border-app px-1 py-0.5">
                {String.fromCharCode(65 + o.position)}
              </span>
              <span className="flex-1 min-w-0 truncate">{o.label}</span>
              {selected && <span className="text-[var(--accent)] text-xs">✓</span>}
            </button>
          );
        })}
      </div>
      <div className="mt-2 text-[11px] text-muted flex items-center gap-2 flex-wrap">
        <Users size={12} />
        <span className="tabular-nums">{formatCount(total)}票</span>
        <span>·</span>
        <span>{closed ? "終了" : formatPollRemaining(poll.closesAt)}</span>
        {poll.multiSelect && <span className="ml-1 px-1.5 py-0.5 rounded-full border border-app text-[10px]">複数選択可</span>}
        {!showResults && poll.multiSelect && pending.length > 0 && (
          <button
            type="button"
            onClick={() => submit(pending)}
            disabled={busy}
            className="btn ml-auto py-1 px-3 text-xs"
          >
            投票を確定
          </button>
        )}
      </div>
    </div>
  );
}
