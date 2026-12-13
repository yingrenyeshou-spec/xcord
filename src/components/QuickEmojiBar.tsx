"use client";
// メッセージ入力欄の横に置く「よく使う絵文字」ワンタップバー。
// - 最近使った絵文字の上位3〜6件を横並びで表示
// - タップで即入力欄に挿入(EmojiPicker を開かなくてOK)
// - モバイルではスクロール可能、PC ではホバーで拡大
import { useQuickEmojis } from "@/hooks/useRecentEmojis";
import { recordEmojiUse } from "@/lib/recentEmojis";
import { isAllowedPostImageUrl, optimizedImageUrl } from "@/lib/imagekitUrl";
import useSWR from "swr";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export default function QuickEmojiBar({
  onInsert,
  max = 4,
  compact = false,
}: {
  onInsert: (token: string) => void;
  max?: number;
  compact?: boolean;
}) {
  const quick = useQuickEmojis().slice(0, max);
  const { data: serverEmojis } = useSWR("/api/emojis", fetcher);

  if (quick.length === 0) return null;

  const pick = (token: string) => {
    onInsert(token);
    recordEmojiUse(token);
  };

  return (
    <div
      className={`quick-emoji-bar flex items-center gap-0.5 ${
        compact ? "" : "px-1"
      }`}
      aria-label="よく使う絵文字"
    >
      {quick.map((q) => {
        const isCustom = q.emoji.startsWith(":") && q.emoji.endsWith(":");
        const name = isCustom ? q.emoji.slice(1, -1) : "";
        const custom = isCustom
          ? (serverEmojis || []).find((e: any) => e.name === name)
          : null;
        return (
          <button
            key={q.emoji}
            type="button"
            onClick={() => pick(q.emoji)}
            className="quick-emoji-btn text-lg hover:bg-tertiary rounded p-1 transition-colors press-scale flex items-center justify-center"
            title={`${q.emoji}(${q.count}回使用)`}
          >
            {custom && isAllowedPostImageUrl(custom.imageUrl) ? (
              <img loading="lazy"
                src={optimizedImageUrl(custom.imageUrl, 64)}
                alt={name}
                className="w-5 h-5 object-contain"
              />
            ) : (
              <span aria-hidden>{q.emoji}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
