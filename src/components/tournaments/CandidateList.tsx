// ノリチガ候補の一覧（C班）。
// 何組・学年・承認状態で絞り込める。承認済み／未承認を表示分けする。
// 作成者は承認／却下できる。承認された候補だけがブラケットに入る。
"use client";
import { useMemo, useState } from "react";
import { Check, Pencil, Trash2, X } from "lucide-react";
import {
  CANDIDATE_STATUS_LABEL,
  canDeleteCandidate,
  candidateFilterOptions,
  filterCandidates,
  tournamentCandidateApproveUrl,
  validateCandidateInput,
  type CandidateFilter,
  type CandidateStatus,
  type TournamentCandidate,
  type TournamentStatus,
} from "@/lib/tournamentTypes";
import { deleteCandidate, updateCandidate } from "@/lib/tournamentApi";
import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";

function toast(text: string) {
  window.dispatchEvent(new CustomEvent("app:toast", { detail: { text, kind: "discord" } }));
}

export default function CandidateList({
  tournamentId,
  candidates,
  isCreator,
  tournamentStatus,
  onChanged,
}: {
  tournamentId: string;
  candidates: TournamentCandidate[];
  isCreator: boolean;
  tournamentStatus?: TournamentStatus;
  onChanged?: () => void;
}) {
  const [className, setClassName] = useState("");
  const [grade, setGrade] = useState("");
  const [status, setStatus] = useState<CandidateStatus | "all">("all");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState({ name: "", grade: "", className: "", note: "" });
  const deletable = tournamentStatus === undefined || canDeleteCandidate(tournamentStatus);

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

  const startEdit = (c: TournamentCandidate) => {
    setEditingId(c.id);
    setDraft({ name: c.name, grade: c.grade, className: c.className, note: c.note ?? "" });
  };

  const saveEdit = async (c: TournamentCandidate) => {
    if (busyId) return;
    const v = validateCandidateInput({ ...draft, imageUrl: c.imageUrl ?? undefined });
    if (!v.ok || !v.value) {
      toast(v.errors[0] || "入力が正しくありません");
      return;
    }
    setBusyId(c.id);
    try {
      await updateCandidate(tournamentId, c.id, {
        name: v.value.name,
        className: v.value.className,
        grade: v.value.grade,
        // 空文字でメモを消せるよう、undefined ではなく文字列のまま送る
        note: draft.note.trim(),
        imageUrl: c.imageUrl ?? undefined,
      });
      toast("保存しました");
      setEditingId(null);
      onChanged?.();
    } catch (err: any) {
      toast(err?.message || err?.error || "保存できませんでした");
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (c: TournamentCandidate) => {
    if (busyId || !deletable) return;
    if (!window.confirm(`「${c.name}」を削除しますか？`)) return;
    setBusyId(c.id);
    try {
      await deleteCandidate(tournamentId, c.id);
      toast("削除しました");
      if (editingId === c.id) setEditingId(null);
      onChanged?.();
    } catch (err: any) {
      toast(err?.message || err?.error || "削除できませんでした");
    } finally {
      setBusyId(null);
    }
  };

  const inputCls =
    "w-full rounded-lg border border-app bg-secondary px-3 py-2 text-sm text-primary outline-none focus:border-[var(--accent)]";
  const actionBtnCls =
    "inline-flex shrink-0 items-center gap-1 rounded-full border border-app bg-secondary px-2.5 py-1.5 text-xs text-primary hover:bg-tertiary transition-colors disabled:opacity-50";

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
          {shown.map((c) =>
            editingId === c.id ? (
              <li key={c.id} className="rounded-xl border border-app bg-secondary px-3 py-3">
                <div className="grid grid-cols-2 gap-2">
                  <label className="col-span-2 block">
                    <span className="mb-1 block text-xs text-muted">名前</span>
                    <input
                      className={inputCls}
                      value={draft.name}
                      maxLength={30}
                      onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-xs text-muted">学年</span>
                    <input
                      className={inputCls}
                      value={draft.grade}
                      maxLength={10}
                      onChange={(e) => setDraft((d) => ({ ...d, grade: e.target.value }))}
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-xs text-muted">何組</span>
                    <input
                      className={inputCls}
                      value={draft.className}
                      maxLength={10}
                      onChange={(e) => setDraft((d) => ({ ...d, className: e.target.value }))}
                    />
                  </label>
                  <label className="col-span-2 block">
                    <span className="mb-1 block text-xs text-muted">一言メモ</span>
                    <input
                      className={inputCls}
                      value={draft.note}
                      maxLength={200}
                      onChange={(e) => setDraft((d) => ({ ...d, note: e.target.value }))}
                    />
                  </label>
                </div>
                <div className="mt-3 flex justify-end gap-2">
                  <button
                    type="button"
                    disabled={busyId === c.id}
                    onClick={() => setEditingId(null)}
                    className={actionBtnCls}
                  >
                    キャンセル
                  </button>
                  <button
                    type="button"
                    disabled={busyId === c.id}
                    onClick={() => saveEdit(c)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-full bg-accent px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50"
                  >
                    <Check size={13} />
                    {busyId === c.id ? "保存中…" : "保存"}
                  </button>
                </div>
              </li>
            ) : (
            <li key={c.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-app bg-secondary px-3 py-2">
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
              {isCreator && (
                <button
                  type="button"
                  disabled={busyId === c.id}
                  onClick={() => startEdit(c)}
                  className={actionBtnCls}
                >
                  <Pencil size={13} />
                  編集
                </button>
              )}
              {isCreator && (
                <button
                  type="button"
                  disabled={busyId === c.id || !deletable}
                  title={deletable ? undefined : "開始後は削除できません"}
                  onClick={() => remove(c)}
                  className={actionBtnCls}
                >
                  <Trash2 size={13} />
                  削除
                </button>
              )}
            </li>
            ),
          )}
        </ul>
      )}
    </div>
  );
}
