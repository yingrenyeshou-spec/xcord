"use client";
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import dynamic from "next/dynamic";
// P1-6: 絵文字ピッカーはリアクション追加ボタンを表示するときに読み込む
// (タイムラインの初期バンドルから外す)。
const EmojiPicker = dynamic(() => import("./EmojiPicker"), { ssr: false });
import { timeAgo } from "@/lib/utils";
import UserBadge from "./UserBadge";
import { normalizeHandle } from "@/lib/displayName";
import { useLongPress } from "@/hooks/useLongPress";
import { isSuperEmoji, baseEmoji, isSuperEligible, toggleSuperEmoji } from "@/lib/superReaction";
import { playUiSound } from "@/lib/uiSounds";
import {isAllowedPostImageUrl, optimizedAvatarUrl, optimizedImageUrl} from "@/lib/imagekitUrl";

export interface ReactionItem { emoji: string; count: number; reacted: boolean; }

const fetcher = (url: string) => fetch(url).then((r) => r.json());
const CUSTOM_EMOJI_RE = /^:([a-zA-Z0-9_]+):$/;

// 「誰がリアクションしたか」チップ: ホバーで詳細ポップオーバーを出す。
// トリガーはチップボタン自体（以前はポップオーバーだけの空の span が
// トリガーで、閉じている時は幅・高さ 0 のためホバーが発火しなかった）。
function ReactionDetails({ emoji, postId, channelMessageId, dmMessageId, groupMessageId, children }: { emoji: string; postId?: string; channelMessageId?: string; dmMessageId?: string; groupMessageId?: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  let url = "";
  if (postId) url = `/api/posts/${postId}/reactions?emoji=${encodeURIComponent(emoji)}`;
  else if (channelMessageId) url = `/api/channels/messages/${channelMessageId}/reactions?emoji=${encodeURIComponent(emoji)}`;
  else if (dmMessageId) url = `/api/dm/messages/${dmMessageId}/reactions?emoji=${encodeURIComponent(emoji)}`;
  // 2026-12-13 連続スイープ 0541 #22: グループは詳細APIが無く常に「0人」だった。
  else if (groupMessageId) url = `/api/groups/messages/${groupMessageId}/reactions?emoji=${encodeURIComponent(emoji)}`;
  const { data, isLoading } = useSWR(open ? url : null, fetcher);

  return (
    <span
      className="relative inline-block"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      {children}
      {open && (
        <span
          className="reaction-detail-popover absolute bottom-full left-1/2 -translate-x-1/2 mb-2 bg-secondary border border-app rounded-xl shadow-xl px-3 py-2 text-xs min-w-[180px] z-50 text-primary"
          data-no-thread-link
          onClick={(e) => e.stopPropagation()}
        >
          <div className="font-bold mb-1.5 flex items-center gap-1.5">
            <span className="text-base leading-none">{baseEmoji(emoji)}</span>
            {isSuperEmoji(emoji) && <span className="text-[11px] font-bold text-amber-500">SUPER</span>}
            <span className="text-muted">{isLoading ? "読み込み中..." : `${data?.users?.length ?? 0}人`}</span>
          </div>
          <div className="space-y-1 max-h-48 overflow-y-auto">
            {(data?.users || []).slice(0, 12).map((u: any) => (
              <div key={u.id} className="flex items-center gap-2">
                <span className="w-6 h-6 rounded-full bg-tertiary flex items-center justify-center text-[11px] font-bold overflow-hidden">
                  {u.avatarUrl && isAllowedPostImageUrl(u.avatarUrl) ? <img loading="lazy" src={optimizedAvatarUrl(u.avatarUrl, 64)} alt="" className="w-full h-full object-cover" /> : u.displayName?.[0]}
                </span>
                <div className="flex-1 min-w-0 truncate">
                  <div className="font-medium inline-flex items-center gap-1">
                    {u.displayName}
                    <UserBadge isPrivate={u.isPrivate} isVerified={u.isVerified} isAdmin={u.isAdmin} size={11} />
                  </div>
                  <div className="text-[11px] text-muted">@{normalizeHandle(u.username)}</div>
                </div>
                {u.reactedAt && <span className="text-[11px] text-muted">{timeAgo(u.reactedAt)}</span>}
              </div>
            ))}
            {(data?.users || []).length === 0 && !isLoading && (
              <div className="text-muted text-[11px] text-center py-1">まだ誰もリアクションしていません</div>
            )}
            {(data?.users || []).length > 12 && (
              <div className="text-muted text-[11px] text-center pt-1">他 {(data.users.length - 12)} 人</div>
            )}
          </div>
        </span>
      )}
    </span>
  );
}

export default function ReactionBar({
  reactions,
  onToggle,
  // 2026-12-14 ユーザー報告: 全メッセージに絵文字追加マークが常時出ていた。
  // 追加はホバー/タップ時のアクションバー側 (Discord式) に集約し、既定OFF。
  showAddButton = false,
  addButtonHoverOnly = false,
  postId,
  channelMessageId,
  dmMessageId,
  groupMessageId,
}: {
  reactions: ReactionItem[];
  onToggle: (emoji: string) => void;
  showAddButton?: boolean;
  addButtonHoverOnly?: boolean;
  postId?: string;
  channelMessageId?: string;
  dmMessageId?: string;
  groupMessageId?: string;
}) {
  const hasCustom = reactions.some((r) => CUSTOM_EMOJI_RE.test(baseEmoji(r.emoji)));
  const { data: serverEmojis } = useSWR(hasCustom ? "/api/emojis" : null, fetcher);
  const emojiMap = new Map<string, string>((serverEmojis || []).map((e: any) => [e.name, e.imageUrl]));

  // スーパーリアクション（DiscordのE提案）：チップを長押し（550ms）すると
  // その絵文字のスーパー版（`super:` 付き）に切り替わる。長押し中はチップが膨らむ。
  const pressTargetRef = useRef<string | null>(null);
  const doSuperToggle = (emoji: string) => {
    const wasSuper = isSuperEmoji(emoji);
    onToggle(toggleSuperEmoji(emoji));
    playUiSound("react");
  };
  const lp = useLongPress(() => {
    const target = pressTargetRef.current;
    if (target) doSuperToggle(target);
  });
  const handleChipClick = (r: ReactionItem) => {
    if (lp.consumeFired()) return;
    onToggle(r.emoji);
    playUiSound("react");
  };

  const hasReactions = reactions.some((r) => r.count > 0);
  // リアクションが無く追加ボタンも出さないときは空行自体を描画しない。
  if (!hasReactions && !showAddButton) return null;
  const hasSuperEligible = reactions.some((r) => r.count > 0 && (isSuperEligible(r.emoji) || isSuperEmoji(r.emoji)));
  return (
    <div className={`flex items-center gap-1.5 flex-wrap ${hasReactions ? "mt-1.5" : ""}`}>
      {reactions.filter(r => r.count > 0).map((r) => {
        const displayEmoji = baseEmoji(r.emoji);
        const customMatch = displayEmoji.match(CUSTOM_EMOJI_RE);
        // B1以前の任意ホスト絵文字は描画せず :name: テキストに落とす。
        const customUrl = customMatch ? emojiMap.get(customMatch[1]) : undefined;
        const safeCustomUrl = customUrl && isAllowedPostImageUrl(customUrl) ? customUrl : undefined;
        const isSuper = isSuperEmoji(r.emoji);
        const superCapable = isSuperEligible(r.emoji) || isSuper;
        const pressingThis = lp.pressing && pressTargetRef.current === r.emoji;
        return (
          <span key={r.emoji} className="inline-flex items-center">
            <ReactionDetails emoji={r.emoji} postId={postId} channelMessageId={channelMessageId} dmMessageId={dmMessageId} groupMessageId={groupMessageId}>
              <button
                onClick={() => handleChipClick(r)}
                onPointerDown={(e) => { if (superCapable) { pressTargetRef.current = r.emoji; lp.start(e); } }}
                onPointerUp={lp.cancel}
                onPointerLeave={lp.cancel}
                onPointerCancel={lp.cancel}
                onContextMenu={(e) => { if (superCapable) e.preventDefault(); }}
                title={isSuper ? "スーパーリアクション（長押しで解除）" : superCapable ? "長押しでスーパーリアクション" : undefined}
                className={`flex items-center gap-1 text-xs px-2 py-0.5 rounded-md border transition-all press-scale select-none
                  ${isSuper
                    ? "border-amber-400/80 bg-gradient-to-r from-amber-400/25 to-yellow-400/15 shadow-[0_0_10px_rgba(251,191,36,0.25)]"
                    : r.reacted ? "border-[var(--accent)] bg-[var(--accent)]/15 animate-scale-in" : "border-app hover:bg-tertiary"}
                  ${pressingThis ? "scale-125" : ""}`}>
                {isSuper && <span className="leading-none" aria-hidden>⚡</span>}
                {safeCustomUrl ? (
                  <img loading="lazy" src={optimizedImageUrl(safeCustomUrl, 64)} alt={displayEmoji} title={displayEmoji} className="emoji-btn-img" />
                ) : (
                  <span className={`${isSuper ? "text-xl" : "text-base"} leading-none`}>{displayEmoji}</span>
                )}
                <span key={r.count} className={`count-bump ${isSuper ? "text-amber-500 font-bold" : r.reacted ? "text-[var(--accent)] font-bold" : "text-muted"}`}>{r.count}</span>
              </button>
            </ReactionDetails>
          </span>
        );
      })}
      {hasSuperEligible && (
        <span className="text-[11px] text-muted select-none">長押しでスーパー</span>
      )}
      {showAddButton && (
        <span className={`reaction-bar-add ${addButtonHoverOnly ? "hidden group-hover:inline-flex" : ""}`}>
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

// P0-9: サーバーは投稿の reactions を全件ではなく集計済み
// [{emoji, count, reacted}] で返すようになった。集計済みならそのまま使い、
// 旧形式（{userId, emoji} の羅列）の場合だけ aggregateReactions に回す。
export function toReactionItems(raw: any, meId?: string): ReactionItem[] {
  if (!Array.isArray(raw)) return [];
  if (raw.length > 0 && typeof raw[0]?.count === "number") {
    return raw.map((r: any) => ({ emoji: r.emoji, count: r.count || 0, reacted: !!r.reacted }));
  }
  return aggregateReactions(raw, meId);
}
