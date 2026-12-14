"use client";
// 投稿画面 (Composer) 内で使う投票エディタ。
// - 選択肢は 2〜4 個
// - 期間は 1時間〜7日
// - 単一/複数選択の切替
import { useEffect, useState } from "react";
import { Plus, X, Vote } from "lucide-react";
// 2026-12-13 連続スイープ 1941 #32: 文字数クランプは書記素単位で切る
// (UTF-16 slice / ネイティブ maxLength は上限境界の絵文字を割る)。
import { sliceToMaxUnits } from "@/lib/grapheme";

export type PollComposerValue = {
  question: string;
  options: string[];
  durationHours: number;
  multiSelect: boolean;
};

export const DEFAULT_POLL: PollComposerValue = {
  question: "",
  options: ["", ""],
  durationHours: 24,
  multiSelect: false,
};

const DURATION_PRESETS: { label: string; hours: number }[] = [
  { label: "1時間", hours: 1 },
  { label: "6時間", hours: 6 },
  { label: "1日", hours: 24 },
  { label: "3日", hours: 72 },
  { label: "1週間", hours: 168 },
];

export default function PollComposer({
  value,
  onChange,
  onClose,
}: {
  value: PollComposerValue;
  onChange: (v: PollComposerValue) => void;
  onClose: () => void;
}) {
  const [local, setLocal] = useState<PollComposerValue>(value);
  useEffect(() => setLocal(value), [value.question, value.durationHours, value.multiSelect, value.options.join("|")]);

  const setLocalAndEmit = (patch: Partial<PollComposerValue>) => {
    const next = { ...local, ...patch };
    setLocal(next);
    onChange(next);
  };

  const setOption = (i: number, v: string) => {
    const options = [...local.options];
    // 2026-12-13 連続スイープ 1941 #32: 書記素単位で 60 字に切る。
    options[i] = sliceToMaxUnits(v, 60);
    setLocalAndEmit({ options });
  };

  // 2026-11-23 19:41 #17: 重複した選択肢があればインラインで警告する
  // (投稿ボタン側でも重複を 1 つと数えて無効化する)。
  const trimmedOptions = local.options.map((o) => o.trim()).filter(Boolean);
  // 2026-12-08 0341 #7: 重複判定もサーバーと同じく小文字化する
  // (従来は大文字小文字を区別し、「Yes」「yes」で警告なしに投稿ボタンだけ無効になっていた)。
  const hasDuplicateOptions = new Set(trimmedOptions.map((o) => o.toLowerCase())).size !== trimmedOptions.length;
  // 2026-11-23 19:41 #19: 下書き復元でプリセット外の期間 (例: 48時間)
  // だとセレクトが空白になるため、現在の値を option として追加する。
  const durationIsPreset = DURATION_PRESETS.some((d) => d.hours === local.durationHours);

  const addOption = () => {
    if (local.options.length >= 4) return;
    setLocalAndEmit({ options: [...local.options, ""] });
  };

  const removeOption = (i: number) => {
    if (local.options.length <= 2) return;
    setLocalAndEmit({ options: local.options.filter((_, idx) => idx !== i) });
  };

  return (
    <div className="poll-composer mt-3 rounded-2xl border border-app bg-tertiary/30 p-3">
      <div className="flex items-center gap-2 mb-2">
        <Vote size={16} className="text-[var(--accent)]" />
        <span className="text-sm font-semibold">投票を作成</span>
        <button
          type="button"
          className="ml-auto icon-action icon-action-round text-muted hover:text-primary"
          onClick={onClose}
          title="投票を削除"
        >
          <X size={16} />
        </button>
      </div>
      <input
        className="input w-full mb-2 text-sm"
        placeholder="質問(任意)"
        value={local.question}
        onChange={(e) => setLocalAndEmit({ question: sliceToMaxUnits(e.target.value, 140) })}
      />
      <div className="space-y-1.5">
        {local.options.map((opt, i) => (
          <div key={i} className="flex items-center gap-2">
            <span className="text-[10px] font-bold text-muted w-5 text-center rounded-full border border-app px-1 py-0.5">
              {String.fromCharCode(65 + i)}
            </span>
            <input
              className="input flex-1 min-w-0 text-sm"
              placeholder={`選択肢 ${i + 1}`}
              value={opt}
              onChange={(e) => setOption(i, e.target.value)}
            />
            {local.options.length > 2 && (
              <button
                type="button"
                className="icon-action icon-action-round text-muted hover:text-red-400"
                onClick={() => removeOption(i)}
                title="この選択肢を削除"
              >
                <X size={14} />
              </button>
            )}
          </div>
        ))}
      </div>
      {local.options.length < 4 && (
        <button
          type="button"
          onClick={addOption}
          className="mt-2 text-xs inline-flex items-center gap-1 text-[var(--accent)] hover:underline"
        >
          <Plus size={13} /> 選択肢を追加
        </button>
      )}
      {hasDuplicateOptions && (
        <div className="mt-2 text-xs text-red-400">選択肢が重複しています</div>
      )}
      <div className="mt-3 flex items-center gap-3 flex-wrap">
        <label className="text-xs text-muted inline-flex items-center gap-1">
          期間
          <select
            className="input py-1 text-xs"
            value={local.durationHours}
            onChange={(e) => setLocalAndEmit({ durationHours: Number(e.target.value) })}
          >
            {DURATION_PRESETS.map((d) => (
              <option key={d.hours} value={d.hours}>{d.label}</option>
            ))}
            {!durationIsPreset && (
              <option key={local.durationHours} value={local.durationHours}>{local.durationHours}時間</option>
            )}
          </select>
        </label>
        <label className="text-xs text-muted inline-flex items-center gap-1.5 cursor-pointer select-none">
          <input
            type="checkbox"
            className="accent-[var(--accent)]"
            checked={local.multiSelect}
            onChange={(e) => setLocalAndEmit({ multiSelect: e.target.checked })}
          />
          複数選択を許可
        </label>
      </div>
    </div>
  );
}
