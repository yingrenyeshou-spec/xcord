// トーナメント作成フォーム (2026-12-07 B班)。
// 作成は認証マーク (verified) 持ち限定。API 側でも制限する。
"use client";
import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Trophy } from "lucide-react";
import { createTournament } from "@/lib/tournamentApi";
import type { CreateTournamentInput, SeedMode, WinMode } from "@/lib/tournamentTypes";
import { defaultCreateForm, validateCreateForm } from "@/lib/tournamentTypes";
import { useMe } from "@/hooks/useSharedData";

const SEED_MODE_LABEL: Record<SeedMode, string> = {
  random: "ランダム",
  manual: "手動",
  class: "クラス分散",
  approval: "承認順",
};

const inputCls =
  "w-full rounded-lg border border-app bg-secondary px-3 py-2 text-sm outline-none focus:border-[var(--accent)]";

export default function TournamentNewPage() {
  const router = useRouter();
  const { data: me } = useMe();
  const [form, setForm] = useState<CreateTournamentInput>(defaultCreateForm);
  // 投票開始日時 (datetime-local の文字列。空=すぐ投票可)。CreateTournamentInput
  // には含めず、送信時に ISO 文字列として別途送る (F班のサーバー側で settings.voteStartAt へ)。
  const [voteStartAt, setVoteStartAt] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);

  const canCreate = me?.isVerified === true;

  function set<K extends keyof CreateTournamentInput>(key: K, value: CreateTournamentInput[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  function setDeadline(round: number, minutes: number | null) {
    setForm((prev) => ({
      ...prev,
      roundDeadlineMinutes: { ...prev.roundDeadlineMinutes, [round]: minutes },
    }));
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (submitting || !canCreate) return;
    const errs = validateCreateForm(form);
    // 締切 (1〜6回戦分) は validateCreateForm が見る (D班: MAX_TOURNAMENT_ROUNDS=6)。
    // 投票開始日時: 空=すぐ投票可。過去時刻は作成前に弾く (サーバー側でも400)。
    let voteStartAtIso: string | null = null;
    if (voteStartAt) {
      const t = new Date(voteStartAt).getTime();
      if (Number.isNaN(t)) errs.push("投票開始日時が正しくありません");
      else if (t < Date.now()) errs.push("投票開始日時は過去の時刻にできません");
      else voteStartAtIso = new Date(t).toISOString();
    }
    if (errs.length > 0) {
      setErrors(errs);
      return;
    }
    setErrors([]);
    setSubmitting(true);
    try {
      const t = await createTournament(form, { voteStartAt: voteStartAtIso });
      router.push(`/tournaments/${t.id}`);
    } catch (err: any) {
      setErrors([err?.message || "作成できませんでした"]);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="sticky top-0 z-10 bg-primary/80 backdrop-blur border-b border-app px-4 py-3 flex items-center gap-2">
        <Trophy size={18} />
        <h1 className="font-bold text-lg">トーナメントを作成</h1>
      </div>

      <div className="p-4 sm:p-6 w-full max-w-4xl mx-auto">
        {me && !canCreate ? (
          <div className="rounded-2xl border border-app bg-secondary p-4">
            <p className="font-bold">作成できません</p>
            <p className="mt-1 text-sm text-secondary">トーナメントの作成は認証マークのあるアカウントのみできます。</p>
            <Link href="/tournaments" className="mt-3 inline-block text-sm font-bold text-accent">
              一覧へ戻る
            </Link>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-5">
            <div>
              <label className="block text-sm font-bold mb-1">タイトル</label>
              <input
                value={form.title}
                onChange={(e) => set("title", e.target.value)}
                maxLength={100}
                placeholder="例: ノリチガ決定トーナメント"
                className={inputCls}
              />
            </div>

            <div>
              <label className="block text-sm font-bold mb-1">説明</label>
              <textarea
                value={form.description}
                onChange={(e) => set("description", e.target.value)}
                maxLength={1000}
                rows={3}
                className={`${inputCls} resize-y`}
              />
            </div>

            <div>
              <label className="block text-sm font-bold mb-1">シード順</label>
              <select
                value={form.seedMode}
                onChange={(e) => set("seedMode", e.target.value as SeedMode)}
                className={inputCls}
              >
                {(Object.keys(SEED_MODE_LABEL) as SeedMode[]).map((m) => (
                  <option key={m} value={m}>
                    {SEED_MODE_LABEL[m]}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-xs text-secondary">承認順は早く承認された候補が上位シード。不戦勝は上位シードに入る</p>
            </div>

            <div>
              <span className="block text-sm font-bold mb-1">ラウンドごとの投票締切 (分)</span>
              <div className="space-y-2">
                {[1, 2, 3, 4, 5, 6].map((r) => (
                  <div key={r} className="flex items-center gap-2">
                    <label className="w-20 shrink-0 text-sm">{r}回戦</label>
                    <input
                      type="number"
                      min={0}
                      step={1}
                      value={form.roundDeadlineMinutes[r] ?? ""}
                      placeholder="1440"
                      onChange={(e) => {
                        const v = e.target.value === "" ? null : Number(e.target.value);
                        setDeadline(r, Number.isFinite(v as number) ? (v as number) : null);
                      }}
                      className={`${inputCls} w-32`}
                    />
                    <span className="text-xs text-secondary">分後 (空欄=締切なし)</span>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-sm font-bold mb-1">投票開始日時</label>
              <input
                type="datetime-local"
                value={voteStartAt}
                onChange={(e) => setVoteStartAt(e.target.value)}
                className={inputCls}
              />
              <p className="mt-1 text-xs text-secondary">空欄=すぐ投票できます。開始前は投票できない</p>
            </div>

            <div>
              <span className="block text-sm font-bold mb-1">勝敗方式</span>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => set("winMode", "majority" as WinMode)}
                  aria-pressed={form.winMode === "majority"}
                  className={`flex-1 rounded-full border py-2 text-sm font-bold ${
                    form.winMode === "majority" ? "bg-accent text-white border-transparent" : "border-app hover:bg-tertiary"
                  }`}
                >
                  締切時多数決
                </button>
                <button
                  type="button"
                  onClick={() => set("winMode", "firstTo" as WinMode)}
                  aria-pressed={form.winMode === "firstTo"}
                  className={`flex-1 rounded-full border py-2 text-sm font-bold ${
                    form.winMode === "firstTo" ? "bg-accent text-white border-transparent" : "border-app hover:bg-tertiary"
                  }`}
                >
                  先にN票
                </button>
              </div>
              {form.winMode === "firstTo" && (
                <div className="mt-2 flex items-center gap-2">
                  <label className="text-sm">先に取る票数</label>
                  <input
                    type="number"
                    min={1}
                    step={1}
                    value={form.firstToVotes}
                    onChange={(e) => set("firstToVotes", Number(e.target.value) || 0)}
                    className={`${inputCls} w-28`}
                  />
                </div>
              )}
              <p className="mt-1 text-xs text-secondary">
                {form.winMode === "firstTo"
                  ? "どちらかが先にN票に達した時点で即確定する"
                  : "締切の時点で票が多い方が勝ち。同票は先にその票数に達した方"}
              </p>
            </div>

            <div className="space-y-2">
              <div>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={form.allowVoteChange}
                    onChange={(e) => set("allowVoteChange", e.target.checked)}
                  />
                  投票の変更を許可する
                </label>
                <p className="mt-0.5 pl-6 text-xs text-secondary">オフにすると投票は1回きりで、取り消しもできない</p>
              </div>
              <div>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={form.showLiveCounts}
                    onChange={(e) => set("showLiveCounts", e.target.checked)}
                  />
                  ライブ集計 (票数) を表示する
                </label>
                <p className="mt-0.5 pl-6 text-xs text-secondary">オフにすると票数は表示されない</p>
              </div>
              <div>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={form.skipHolidays}
                    onChange={(e) => set("skipHolidays", e.target.checked)}
                  />
                  土日・祝日を自動でスキップする
                </label>
                <p className="mt-0.5 pl-6 text-xs text-secondary">休日はみんな見ないので、ラウンド開始が休日なら次の平日へ、締切が休日なら次の平日まで延ばす</p>
              </div>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={form.thirdPlace}
                  onChange={(e) => set("thirdPlace", e.target.checked)}
                />
                3位決定戦を行う
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={form.losersBracket}
                  onChange={(e) => set("losersBracket", e.target.checked)}
                />
                敗者復活戦を行う
              </label>
            </div>

            {errors.length > 0 && (
              <ul className="text-sm text-red-400">
                {errors.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            )}

            <button
              type="submit"
              disabled={submitting || !canCreate}
              className="w-full rounded-full bg-accent text-white font-bold py-3 disabled:opacity-50"
            >
              {submitting ? "作成中…" : "作成する"}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
