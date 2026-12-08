// ノリチガ候補の一覧（C班）。
// 何組・学年・承認状態で絞り込める。承認済み／未承認を表示分けする。
// 作成者は承認／却下できる。承認された候補だけがブラケットに入る。
"use client";
import { useMemo, useState } from "react";
import { Check, X } from "lucide-react";
import {
  CANDIDATE_STATUS_LABEL,
  candidateFilterOptions,
  filterCandidates,
  tournamentCandidateApproveUrl,
  type CandidateFilter,
  type CandidateStatus,
  type TournamentCandidate,
} from "@/lib/tournamentTypes";
import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";

function toast(text: string) {
  window.dispatchEvent(new CustomEvent("app:toast", { detail: { text, kind: "discord" } }));
}

export default function CandidateList({
  tournamentId,
  candidates,
  isCreator,
  onChanged,
}: {
  tournamentId: string;
  candidates: TournamentCandidate[];
  isCreator: boolean;
  onChanged?: () => void;
}) {
  const [className, setClassName] = useState("");
  const [grade, setGrade] = useState("");
  const [status, setStatus] = useState<CandidateStatus | "all">("all");
  const [busyId, setBusyId] = useState<string | null>(null);

  const options = useMemo(() => candidateFilterOptions(candidates), [candidates]);
  const filter: CandidateFilter = useMemo(
    () => ({ className: className || undefined, grade: grade || undefined, status }),
    [className, grade, status],
  );
  const shown = useMemo(() => filterCandidates(candidates, filter), [candidates, filter]);

  const decide = async (candidateId: string, approved: boolean) => {
    if (busyId) return;
    setBusyId(candidateId);
    try {
      // A班への確認事項: 却下は approve に { approved: false } を送る想定。
      const res = await fetch(tournamentCandidateApproveUrl(tournamentId, candidateId), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ approved }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast(data.error || "更新できませんでした");
        return;
      }
      toast(approved ? "承認しました" : "却下しました");
      onChanged?.();
    } catch {
      toast("更新できませんでした");
    } finally {
      setBusyId(null);
    }
  };

  const selectCls =
    "rounded-full border border-app bg-secondary px-3 py-1.5 text-sm text-primary outline-none";

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <select className={selectCls} value={grade} onChange={(e) => setGrade(e.target.value)} aria-label="学年で絞り込む">
          <option value="">学年: すべて</option>
          {options.grades.map((g) => (
            <option key={g} value={g}>{g}</option>
          ))}
        </select>
        <select className={selectCls} value={className} onChange={(e) => setClassName(e.target.value)} aria-label="何組かで絞り込む">
          <option value="">組: すべて</option>
          {options.classNames.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
        <select
          className={selectCls}
          value={status}
          onChange={(e) => setStatus(e.target.value as CandidateStatus | "all")}
          aria-label="承認状態で絞り込む"
        >
          <option value="all">すべて</option>
          <option value="approved">承認済み</option>
          <option value="pending">承認待ち</option>
          <option value="rejected">却下</option>
        </select>
        <span className="text-sm text-muted">{shown.length}人</span>
      </div>

      {shown.length === 0 ? (
        <p className="mt-4 text-sm text-muted">候補がありません</p>
      ) : (
        <ul className="mt-3 space-y-2">
          {shown.map((c) => (
            <li key={c.id} className="flex items-center gap-3 rounded-xl border border-app bg-secondary px-3 py-2">
              {c.imageUrl && isAllowedPostImageUrl(c.imageUrl) ? (
                // 2026-12-07 連続スイープ 1741 #4: 任意ホストの画像 URL を
                // そのまま <img> すると候補一覧がトラッキングピクセルになる
                // ため、ImageKit / Giphy 以外は描画しない (Leaderboard と同じ
                // 描画時ガード。validateCandidateInput の isSafeImageUrl は
                // スキーム検査のみのため、ここで止める)。
                // eslint-disable-next-line @next/next/no-img-element
                <img src={c.imageUrl} alt="" className="h-10 w-10 shrink-0 rounded-full object-cover bg-tertiary" />
              ) : (
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-tertiary text-sm font-semibold">
                  {c.name.slice(0, 1)}
                </span>
              )}
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold">{c.name}</span>
                  <span className="text-xs text-muted">
                    {c.grade} {c.className}
                  </span>
                  <span
                    className={
                      c.status === "approved"
                        ? "rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] text-[var(--accent)]"
                        : c.status === "rejected"
                          ? "rounded-full bg-secondary px-2 py-0.5 text-[11px] text-muted"
                          : "rounded-full bg-secondary px-2 py-0.5 text-[11px] text-muted"
                    }
                  >
                    {CANDIDATE_STATUS_LABEL[c.status]}
                  </span>
                </span>
                {c.note && <span className="mt-0.5 block truncate text-xs text-muted">{c.note}</span>}
              </span>
              {isCreator && c.status !== "approved" && (
                <button
                  type="button"
                  disabled={busyId === c.id}
                  onClick={() => decide(c.id, true)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-full border border-app bg-secondary px-2.5 py-1.5 text-xs text-primary hover:bg-tertiary transition-colors disabled:opacity-50"
                >
                  <Check size={13} />
                  承認
                </button>
              )}
              {isCreator && c.status !== "rejected" && (
                <button
                  type="button"
                  disabled={busyId === c.id}
                  onClick={() => decide(c.id, false)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-full border border-app bg-secondary px-2.5 py-1.5 text-xs text-primary hover:bg-tertiary transition-colors disabled:opacity-50"
                >
                  <X size={13} />
                  却下
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
