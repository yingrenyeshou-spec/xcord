"use client";
import useSWR from "swr";
import EmojiPicker from "./EmojiPicker";

export interface ReactionItem { emoji: string; count: number; reacted: boolean; }

const fetcher = (url: string) => fetch(url).then((r) => r.json());
const CUSTOM_EMOJI_RE = /^:([a-zA-Z0-9_]+):$/;

export default function ReactionBar({ 
  reactions, 
  onToggle,
  showAddButton = true,
  addButtonHoverOnly = false,
}: { 
  reactions: ReactionItem[]; 
  onToggle: (emoji: string) => void;
  showAddButton?: boolean;
  // trueの場合、追加ボタンは常時表示せず、メッセージ行(親の.group)にカーソルを
  // 合わせたときだけメッセージの下に表示する
  addButtonHoverOnly?: boolean;
}) {
  const hasCustom = reactions.some((r) => CUSTOM_EMOJI_RE.test(r.emoji));
  const { data: serverEmojis } = useSWR(hasCustom ? "/api/emojis" : null, fetcher);
  const emojiMap = new Map<string, string>((serverEmojis || []).map((e: any) => [e.name, e.imageUrl]));

  return (
    <div className="flex items-center gap-1.5 flex-wrap mt-1.5">
      {reactions.filter(r => r.count > 0).map((r) => {
        const customMatch = r.emoji.match(CUSTOM_EMOJI_RE);
        const customUrl = customMatch ? emojiMap.get(customMatch[1]) : undefined;
        return (
          <button key={r.emoji} onClick={() => onToggle(r.emoji)}
            className={`flex items-center gap-1 text-xs px-2 py-0.5 rounded-full border transition-all press-scale
              ${r.reacted ? "border-[var(--accent)] bg-[var(--accent)]/15 animate-scale-in" : "border-app hover:bg-tertiary"}`}>
            {customUrl ? (
              <img src={customUrl} alt={r.emoji} title={r.emoji} className="w-5 h-5 object-contain inline-block" />
            ) : (
              <span className="text-base leading-none">{r.emoji}</span>
            )}
            <span key={r.count} className="count-bump text-muted">{r.count}</span>
          </button>
        );
      })}
      {showAddButton && (
        <span className={addButtonHoverOnly ? "opacity-0 group-hover:opacity-100 transition-opacity" : ""}>
          <EmojiPicker onSelect={onToggle} />
        </span>
      )}
    </div>
  );
}

// 生のリアクション配列([{userId, emoji}])を集計してReactionItem[]に変換
export function aggregateReactions(raw: { userId: string; emoji: string }[], meId?: string): ReactionItem[] {
  const map = new Map<string, ReactionItem>();
  for (const r of raw || []) {
    if (!map.has(r.emoji)) map.set(r.emoji, { emoji: r.emoji, count: 0, reacted: false });
    const item = map.get(r.emoji)!;
    item.count++;
    if (r.userId === meId) item.reacted = true;
  }
  return Array.from(map.values());
}
