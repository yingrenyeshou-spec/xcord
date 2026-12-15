"use client";
// 投稿の公開範囲セレクタ (Discord風のフローティングメニュー)
import { useEffect, useRef, useState } from "react";
import { Globe, Users, Star, EyeOff, ChevronDown } from "lucide-react";

export type Visibility = "public" | "followers" | "close" | "self";

// B-A13: 公開範囲の色は「公開＝緑／限定＝青／自分だけ＝灰」の3色に減らす。
// 従来は全体公開と親しい友達がどちらも緑系で見分けがつかなかった。
// フォロワーと親しい友達は同じ「限定」青で、区別はアイコン＋ラベルで行う。
const OPTIONS: { key: Visibility; label: string; desc: string; icon: any; color: string }[] = [
  { key: "public",    label: "全員に公開",     desc: "誰でも見られます",                            icon: Globe,   color: "#3BA55D" },
  { key: "followers", label: "フォロワーのみ",  desc: "あなたのフォロワーだけが見られます",            icon: Users,   color: "#5865F2" },
  { key: "close",     label: "親しい友達",     desc: "あなたが指定した親しい友達だけに公開",           icon: Star,    color: "#5865F2" },
  { key: "self",      label: "自分だけ",       desc: "他の誰にも表示されません(メモ用途)",            icon: EyeOff,  color: "#949BA4" },
];

// 広い順。maxVisibility より狭い（＝後ろの）ものだけを選択肢に出す。
const VISIBILITY_ORDER: Visibility[] = ["public", "followers", "close", "self"];

export default function VisibilityPicker({
  value,
  onChange,
  compact = false,
  maxVisibility,
}: {
  value: Visibility;
  onChange: (v: Visibility) => void;
  compact?: boolean;
  // 返信モードなどで親投稿より広い公開範囲を選ばせないための上限。
  maxVisibility?: Visibility;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const options = maxVisibility
    ? OPTIONS.filter((o) => VISIBILITY_ORDER.indexOf(o.key) >= VISIBILITY_ORDER.indexOf(maxVisibility))
    : OPTIONS;
  const current = options.find((o) => o.key === value) || options[0];
  const Icon = current.icon;
  // compact=true のとき: X スタイルの細いピルボタン

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative inline-block">
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }}
        className={compact
          ? "visibility-compact min-w-[44px] min-h-[44px]"
          : "visibility-chip inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-app px-3 py-1.5 text-xs font-medium hover:bg-tertiary transition-colors"}
        style={{ color: current.color }}
        title="公開範囲を変更"
      >
        <Icon size={14} />
        {!compact && <span>{current.label}</span>}
        <ChevronDown size={12} className="opacity-60" />
      </button>
      {open && (
        <div className="absolute left-0 top-full mt-2 w-64 max-w-[85vw] rounded-2xl border border-app bg-secondary shadow-2xl overflow-y-auto overflow-x-hidden overscroll-contain max-h-[70dvh] z-50">
          <div className="px-3 py-2 text-xs font-bold text-muted uppercase tracking-wider border-b border-app">
            公開範囲を選択
          </div>
          {options.map((o) => {
            const OIcon = o.icon;
            const selected = o.key === value;
            return (
              <button
                key={o.key}
                type="button"
                onClick={(e) => { e.stopPropagation(); onChange(o.key); setOpen(false); }}
                className={`w-full text-left px-3 py-2.5 flex items-start gap-2.5 hover:bg-tertiary transition-colors ${selected ? "bg-tertiary/60" : ""}`}
              >
                <span
                  className="mt-0.5 w-8 h-8 rounded-full inline-flex items-center justify-center shrink-0"
                  style={{ background: `${o.color}22`, color: o.color }}
                >
                  <OIcon size={16} />
                </span>
                <span className="flex-1 min-w-0">
                  <span className="block text-sm font-semibold">{o.label}</span>
                  <span className="block text-xs text-muted mt-0.5">{o.desc}</span>
                </span>
                {selected && <span className="text-[var(--accent)] text-xs font-bold">✓</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
