// デイリークエストカード（DiscordのI提案）。
// ホームのタイムライン上部に「今日のクエスト3つ」を出す。進捗バー付き。
// 進捗はこの端末だけ（localStorage）。クエストイベントが起きると
// quests.ts が app:quest-updated を飛ばすので、それで再描画する。
"use client";
import { useEffect, useState } from "react";
import { Check, Flame, Heart, Mail, MessageCircle, Mic, PenLine, Smile, Trophy } from "lucide-react";
import { getTodayQuests, type QuestState, type QuestType } from "@/lib/quests";

const ICONS: Record<QuestType, React.ReactNode> = {
  post: <PenLine size={16} />,
  react: <Smile size={16} />,
  like: <Heart size={16} />,
  message: <MessageCircle size={16} />,
  dm: <Mail size={16} />,
  voice: <Mic size={16} />,
};

export default function QuestCard() {
  // SSR時は空で描画し、クライアントで進捗を読み込む（ハイドレーション差異を避ける）。
  const [state, setState] = useState<{ quests: QuestState[]; streak: number; allDone: boolean }>({
    quests: [],
    streak: 0,
    allDone: false,
  });

  useEffect(() => {
    const refresh = () => setState(getTodayQuests());
    refresh();
    window.addEventListener("app:quest-updated", refresh);
    // 日付が変わった後に開き直した時も進捗を取り直す。
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("app:quest-updated", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, []);

  return (
    <section aria-label="今日のクエスト" className="mx-4 mt-3 rounded-2xl border border-app bg-secondary/60 px-4 py-3">
      <div className="flex items-center gap-2">
        <Trophy size={16} className="text-amber-500 shrink-0" />
        <h2 className="font-bold text-sm">今日のクエスト</h2>
        {state.streak > 0 && (
          <span className="ml-auto inline-flex items-center gap-1 text-xs font-bold text-orange-500">
            <Flame size={14} /> {state.streak}日連続
          </span>
        )}
      </div>
      {state.allDone ? (
        <p className="text-sm font-bold mt-2 animate-fade-in">
          🎉 今日のクエスト、コンプリート！明日も待ってるよ
        </p>
      ) : (
        <ul className="mt-2 space-y-2">
          {state.quests.map((q: QuestState) => (
            <li key={q.id} className="flex items-center gap-2.5">
              <span
                className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 ${
                  q.done ? "bg-emerald-500 text-white" : "bg-tertiary text-muted"
                }`}
              >
                {q.done ? <Check size={14} /> : ICONS[q.id]}
              </span>
              <span className={`text-sm flex-1 min-w-0 ${q.done ? "text-muted line-through" : ""}`}>{q.label}</span>
              <span className="text-xs text-muted tabular-nums shrink-0">
                {q.progress}/{q.target}
                {q.unit ?? ""}
              </span>
              <span className="w-20 h-2 rounded-full bg-tertiary overflow-hidden shrink-0" aria-hidden>
                <span
                  className={`block h-full rounded-full transition-all ${q.done ? "bg-emerald-500" : "bg-[var(--accent)]"}`}
                  style={{ width: `${Math.min(100, (q.progress / q.target) * 100)}%` }}
                />
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="text-[11px] text-muted mt-2">進捗はこの端末だけに保存されます</p>
    </section>
  );
}
