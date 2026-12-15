// トーナメント設定の後からの変更（作成者のみ表示される折りたたみパネル）。
// ロック判定は tournamentTypes.lockedTournamentSettings を共有する。
// ロック項目は現在値のまま送る（同じ値ならサーバーが通す契約）。
"use client";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ChevronDown, Lock, Settings } from "lucide-react";
import { updateTournament } from "@/lib/tournamentApi";
import {
  lockedTournamentSettings,
  type SeedMode,
  type TournamentSettings,
  type TournamentStatus,
  type WinMode,
} from "@/lib/tournamentTypes";

function toast(text: string) {
  window.dispatchEvent(new CustomEvent("app:toast", { detail: { text, kind: "discord" } }));
}

const SEED_MODE_LABEL: Record<SeedMode, string> = {
  approval: "承認順",
  random: "ランダム",
  manual: "手動",
  class: "クラス分散",
};

const inputCls =
  "w-full rounded-lg border border-app bg-secondary px-3 py-2 text-sm text-primary outline-none focus:border-[var(--accent)] disabled:opacity-50";

interface FormState {
  title: string;
  description: string;
  seedMode: SeedMode;
  roundDeadlineMinutes: Record<number, number | null>;
  /** datetime-local 文字列。空=すぐ投票可 */
  voteStartAtLocal: string;
  winMode: WinMode;
  firstToVotes: number;
  allowVoteChange: boolean;
  showLiveCounts: boolean;
  thirdPlace: boolean;
  losersBracket: boolean;
  skipHolidays: boolean;
}

/** ISO → datetime-local 用のローカル時刻文字列（過去の値もそのまま表示する）。 */
function isoToLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formFromProps(title: string, description: string | null | undefined, settings: TournamentSettings): FormState {
  const deadlines: Record<number, number | null> = {};
  for (let r = 1; r <= 6; r++) {
    const v = settings.roundDeadlineMinutes?.[r];
    deadlines[r] = typeof v === "number" ? v : null;
  }
  return {
    title,
    description: description ?? "",
    seedMode: settings.seedMode,
    roundDeadlineMinutes: deadlines,
    voteStartAtLocal: isoToLocalInput(settings.voteStartAt),
    winMode: settings.winMode,
    firstToVotes: settings.firstToVotes ?? 10,
    allowVoteChange: settings.allowVoteChange,
    showLiveCounts: settings.showLiveCounts,
    thirdPlace: settings.thirdPlace,
    losersBracket: settings.losersBracket,
    skipHolidays: settings.skipHolidays === true,
  };
}

function LockChip({ reason }: { reason?: string }) {
  if (!reason) return null;
  return (
    <span className="ml-2 inline-flex items-center gap-1 rounded-full bg-tertiary px-2 py-0.5 align-middle text-[11px] font-normal text-muted">
      <Lock size={11} />
      {reason}
    </span>
  );
}

export default function TournamentSettingsEditor({
  tournamentId,
  status,
  settings,
  title,
  description,
  votingOpen,
  onSaved,
}: {
  tournamentId: string;
  status: TournamentStatus;
  settings: TournamentSettings;
  title: string;
  description?: string | null;
  votingOpen?: boolean;
  onSaved?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<FormState>(() => formFromProps(title, description, settings));
  const [saving, setSaving] = useState(false);
  // 最後に同期した現在値。編集中（form がこれと違う間）は props 変化で上書きしない。
  const baselineRef = useRef<string>(JSON.stringify(formFromProps(title, description, settings)));

  const locked = useMemo(
    () => lockedTournamentSettings(status, status === "running" && votingOpen === true),
    [status, votingOpen],
  );

  const dirty = JSON.stringify(form) !== baselineRef.current;

  // settings / title / description が変わったら、編集中でないときだけ再初期化する。
  useEffect(() => {
    const next = formFromProps(title, description, settings);
    const nextJson = JSON.stringify(next);
    if (nextJson === baselineRef.current) return;
    setForm((prev) => (JSON.stringify(prev) === baselineRef.current ? next : prev));
    baselineRef.current = nextJson;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title, description, JSON.stringify(settings)]);

  const toggleOpen = () => {
    if (!open && !dirty) {
      const next = formFromProps(title, description, settings);
      baselineRef.current = JSON.stringify(next);
      setForm(next);
    }
    setOpen((v) => !v);
  };

  function set<K extends keyof FormState>(key: K, value: FormState[K]) {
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
    if (saving) return;
    if (!form.title.trim()) {
      toast("タイトルを入力してください");
      return;
    }
    if (form.winMode === "firstTo" && (!Number.isInteger(form.firstToVotes) || form.firstToVotes < 1)) {
      toast("先に取る票数は1以上の整数にしてください");
      return;
    }
    // voteStartAt: ロック中・未変更なら現在値の ISO をそのまま送る
    // （datetime-local 変換で秒以下が落ちて「違う値」扱いになるのを防ぐ）。
    let voteStartAt: string | null;
    if (locked.voteStartAt || form.voteStartAtLocal === isoToLocalInput(settings.voteStartAt)) {
      voteStartAt = settings.voteStartAt ?? null;
    } else if (!form.voteStartAtLocal) {
      voteStartAt = null;
    } else {
      const t = new Date(form.voteStartAtLocal).getTime();
      if (Number.isNaN(t)) {
        toast("投票開始日時が正しくありません");
        return;
      }
      voteStartAt = new Date(t).toISOString();
    }

    const payload = {
      title: form.title.trim(),
      description: form.description.trim(),
      seedMode: locked.seedMode ? settings.seedMode : form.seedMode,
      roundDeadlineMinutes: form.roundDeadlineMinutes,
      voteStartAt,
      winMode: locked.winMode ? settings.winMode : form.winMode,
      firstToVotes: locked.firstToVotes ? settings.firstToVotes : form.firstToVotes,
      allowVoteChange: locked.allowVoteChange ? settings.allowVoteChange : form.allowVoteChange,
      showLiveCounts: form.showLiveCounts,
      thirdPlace: locked.thirdPlace ? settings.thirdPlace : form.thirdPlace,
      losersBracket: locked.losersBracket ? settings.losersBracket : form.losersBracket,
      skipHolidays: form.skipHolidays,
    };

    setSaving(true);
    try {
      await updateTournament(tournamentId, payload);
      baselineRef.current = JSON.stringify(form);
      toast("設定を保存しました");
      onSaved?.();
    } catch (err: any) {
      toast(err?.message || err?.error || "保存できませんでした");
    } finally {
      setSaving(false);
    }
  }

  const winModeLocked = !!locked.winMode;
  const firstToLocked = !!locked.firstToVotes;

  return (
    // contents: ボタンは親の flex 行に並び、開いたフォームは w-full で次の行に広がる
    <div className="contents">
      <button
        type="button"
        onClick={toggleOpen}
        aria-expanded={open}
        className="inline-flex items-center gap-1.5 rounded-full border border-app bg-secondary px-3 py-2 text-sm text-primary hover:bg-tertiary transition-colors"
      >
        <Settings size={15} />
        設定
        <ChevronDown size={14} className={open ? "rotate-180 transition-transform" : "transition-transform"} />
      </button>

      {open && (
        <form
          onSubmit={submit}
          className="mt-3 w-full space-y-5 rounded-2xl border border-app bg-secondary p-4"
        >
          <div>
            <label className="mb-1 block text-sm font-bold">タイトル</label>
            <input
              value={form.title}
              onChange={(e) => set("title", e.target.value)}
              maxLength={100}
              className={inputCls}
            />
          </div>

          <div>
            <label className="mb-1 block text-sm font-bold">説明</label>
            <textarea
              value={form.description}
              onChange={(e) => set("description", e.target.value)}
              maxLength={1000}
              rows={3}
              className={`${inputCls} resize-y`}
            />
          </div>

          <div>
            <label className="mb-1 block text-sm font-bold">
              シード順
              <LockChip reason={locked.seedMode} />
            </label>
            <select
              value={form.seedMode}
              disabled={!!locked.seedMode}
              onChange={(e) => set("seedMode", e.target.value as SeedMode)}
              className={inputCls}
            >
              {(Object.keys(SEED_MODE_LABEL) as SeedMode[]).map((m) => (
                <option key={m} value={m}>
                  {SEED_MODE_LABEL[m]}
                </option>
              ))}
            </select>
          </div>

          <div>
            <span className="mb-1 block text-sm font-bold">
              ラウンドごとの投票締切 (分)
              {status === "running" && (
                <span className="ml-2 rounded-full bg-tertiary px-2 py-0.5 align-middle text-[11px] font-normal text-muted">
                  延長のみ
                </span>
              )}
            </span>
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
                      setDeadline(r, v !== null && Number.isFinite(v) ? v : null);
                    }}
                    className={`${inputCls} w-32`}
                  />
                  <span className="text-xs text-secondary">分後 (空欄=締切なし)</span>
                </div>
              ))}
            </div>
          </div>

          <div>
            <label className="mb-1 block text-sm font-bold">
              投票開始日時
              <LockChip reason={locked.voteStartAt} />
            </label>
            <input
              type="datetime-local"
              value={form.voteStartAtLocal}
              disabled={!!locked.voteStartAt}
              onChange={(e) => set("voteStartAtLocal", e.target.value)}
              className={inputCls}
            />
            <p className="mt-1 text-xs text-secondary">空欄=すぐ投票できます</p>
          </div>

          <div>
            <span className="mb-1 block text-sm font-bold">
              勝敗方式
              <LockChip reason={locked.winMode} />
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={winModeLocked}
                onClick={() => set("winMode", "majority" as WinMode)}
                aria-pressed={form.winMode === "majority"}
                className={`flex-1 rounded-full border py-2 text-sm font-bold disabled:opacity-50 ${
                  form.winMode === "majority" ? "bg-accent text-white border-transparent" : "border-app hover:bg-tertiary"
                }`}
              >
                締切時多数決
              </button>
              <button
                type="button"
                disabled={winModeLocked}
                onClick={() => set("winMode", "firstTo" as WinMode)}
                aria-pressed={form.winMode === "firstTo"}
                className={`flex-1 rounded-full border py-2 text-sm font-bold disabled:opacity-50 ${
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
                  disabled={firstToLocked}
                  onChange={(e) => set("firstToVotes", Number(e.target.value) || 0)}
                  className={`${inputCls} w-28`}
                />
                <LockChip reason={locked.firstToVotes} />
              </div>
            )}
          </div>

          <div className="space-y-2">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={form.allowVoteChange}
                disabled={!!locked.allowVoteChange}
                onChange={(e) => set("allowVoteChange", e.target.checked)}
              />
              投票の変更を許可する
              <LockChip reason={locked.allowVoteChange} />
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={form.showLiveCounts}
                onChange={(e) => set("showLiveCounts", e.target.checked)}
              />
              ライブ集計 (票数) を表示する
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={form.thirdPlace}
                disabled={!!locked.thirdPlace}
                onChange={(e) => set("thirdPlace", e.target.checked)}
              />
              3位決定戦を行う
              <LockChip reason={locked.thirdPlace} />
            </label>
            <div>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={form.skipHolidays}
                  onChange={(e) => set("skipHolidays", e.target.checked)}
                />
                土日・祝日を自動でスキップする
              </label>
              <p className="mt-0.5 pl-6 text-xs text-secondary">
                休日はみんな見ないので、ラウンド開始が休日なら次の平日へ、締切が休日なら次の平日まで延ばす。オンにした時点で進行中のラウンドにも反映される
              </p>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={form.losersBracket}
                disabled={!!locked.losersBracket}
                onChange={(e) => set("losersBracket", e.target.checked)}
              />
              敗者復活戦を行う
              <LockChip reason={locked.losersBracket} />
            </label>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setOpen(false)}
              disabled={saving}
              className="rounded-full border border-app bg-secondary px-4 py-2 text-sm text-primary hover:bg-tertiary transition-colors disabled:opacity-50"
            >
              閉じる
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-full bg-accent px-5 py-2 text-sm font-bold text-white disabled:opacity-50"
            >
              {saving ? "保存中…" : "保存する"}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
