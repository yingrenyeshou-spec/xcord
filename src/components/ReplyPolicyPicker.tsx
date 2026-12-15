"use client";
// 投稿への返信を許可する範囲のセレクタ（VisibilityPicker と同じ見た目）。
import { useEffect, useRef, useState } from "react";
import { Globe, Users, AtSign, ChevronDown } from "lucide-react";

export type ReplyPolicy = "everyone" | "following" | "mentioned";

// B-A13: 返信制限の色は紫系に統一し、公開範囲の緑・青・灰と重ならないようにする。
// コンポーザーで2つのピルが並んだとき、色だけでどちらか分かるようにするため。
// フォロー中とメンションは同じ紫系で、区別はアイコン＋ラベルで行う。
const OPTIONS: { key: ReplyPolicy; label: string; desc: string; icon: any; color: string }[] = [
  { key: "everyone",  label: "全員が返信可能",            desc: "誰でも返信できます",                                icon: Globe,  color: "#8B5CF6" },
  { key: "following", label: "フォロー中のアカウント",    desc: "投稿者がフォローしているアカウントだけが返信できます", icon: Users,  color: "#7C3AED" },
  { key: "mentioned", label: "メンションされたアカウント", desc: "投稿でメンションされたアカウントだけが返信できます", icon: AtSign, color: "#A855F7" },
];

export default function ReplyPolicyPicker({
  value,
  onChange,
  compact = false,
}: {
  value: ReplyPolicy;
  onChange: (v: ReplyPolicy) => void;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const current = OPTIONS.find((o) => o.key === value) || OPTIONS[0];
  const Icon = current.icon;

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
        title="返信できる人を変更"
      >
        <Icon size={14} />
        {!compact && <span>{current.label}</span>}
        <ChevronDown size={12} className="opacity-60" />
      </button>
      {open && (
        <div className="absolute left-0 top-full mt-2 w-64 max-w-[85vw] rounded-2xl border border-app bg-secondary shadow-2xl overflow-y-auto overflow-x-hidden overscroll-contain max-h-[70dvh] z-50">
          <div className="px-3 py-2 text-xs font-bold text-muted uppercase tracking-wider border-b border-app">
            返信できる人を選択
          </div>
          {OPTIONS.map((o) => {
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
