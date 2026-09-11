"use client";
// Discord のメッセージ行を再現するコンポーネント。
// - 連続投稿(同一ユーザーが5分以内に続けて発言)は、アバター・ヘッダーを省いてコンパクト表示
// - ホバー時に右上ツールバー(リアクション/返信/編集/ピン/削除)を浮かせる
// - モバイルではタップで .is-selected を付与しツールバーを下段に展開する運用を想定
// - 「新着メッセージ」バーと日付区切りバーもここでエクスポート
import { ReactNode, useMemo } from "react";
import { Smile, Reply, Pencil, Pin, Trash2 } from "lucide-react";
import Avatar from "@/components/Avatar";
import { formatClockTime } from "@/lib/utils";

export type DiscordMessageRowProps = {
  message: {
    id: string;
    author: {
      id: string;
      name: string;
      avatarUrl?: string | null;
      badgeNode?: ReactNode;
      /** Ambient Role Tint 用のロールカラー(CSS色文字列)。未指定なら従来通り */
      roleColor?: string | null;
    };
    content: ReactNode;
    createdAt: string | number | Date;
    editedAt?: string | number | Date | null;
    isMentioned?: boolean;
    isPinned?: boolean;
  };
  /** 直前のメッセージ(連続投稿判定用) */
  previous?: {
    authorId: string;
    createdAt: string | number | Date;
  } | null;
  /** モバイル向け: タップで選択中のメッセージかどうか */
  selected?: boolean;
  onSelect?: (id: string) => void;
  onReact?: (id: string) => void;
  onReply?: (id: string) => void;
  onEdit?: (id: string) => void;
  onPin?: (id: string) => void;
  onDelete?: (id: string) => void;
  canEdit?: boolean;
  canDelete?: boolean;
  canPin?: boolean;
  /** メッセージ本体の下に置く追加ノード(添付画像・リアクションチップ・スレッドフッタ等) */
  footer?: ReactNode;
  /** 返信元プレビューがある場合の上部バナー */
  replyRef?: ReactNode;
};

const CONTINUATION_WINDOW_MS = 5 * 60 * 1000; // 5分

export default function DiscordMessageRow({
  message,
  previous,
  selected,
  onSelect,
  onReact,
  onReply,
  onEdit,
  onPin,
  onDelete,
  canEdit,
  canDelete,
  canPin,
  footer,
  replyRef,
}: DiscordMessageRowProps) {
  const created = new Date(message.createdAt);
  const isContinuation = useMemo(() => {
    if (!previous) return false;
    if (previous.authorId !== message.author.id) return false;
    const prev = new Date(previous.createdAt).getTime();
    return created.getTime() - prev < CONTINUATION_WINDOW_MS;
  }, [previous, message.author.id, created]);

  const classes = [
    "discord-msg-row",
    isContinuation ? "is-continuation" : "",
    message.isMentioned ? "is-mentioned" : "",
    message.isPinned ? "is-pinned" : "",
    selected ? "is-selected" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const roleColorStyle = message.author.roleColor
    ? ({ "--role-color": message.author.roleColor } as React.CSSProperties)
    : undefined;

  return (
    <div
      className={classes}
      style={roleColorStyle}
      onClick={() => onSelect?.(message.id)}
      data-msg-id={message.id}
    >
      {/* 返信元バナー(block-start行の場合のみ上に表示) */}
      {replyRef && !isContinuation && replyRef}

      {/* 連続投稿時にホバーで出す時刻ラベル */}
      {isContinuation && (
        <span className="discord-msg-hover-time" aria-hidden>
          {formatClockTime(created)}
        </span>
      )}

      {/* アバター: 連続投稿でも領域は確保して visibility:hidden */}
      <div className={`discord-msg-avatar-slot ${message.author.roleColor ? "msg-role-tint" : ""}`}>
        {!isContinuation && (
          <Avatar
            name={message.author.name}
            src={message.author.avatarUrl || undefined}
            size={40}
            roleColor={message.author.roleColor || undefined}
          />
        )}
      </div>

      {/* ヘッダー: 名前・バッジ・時刻 */}
      {!isContinuation && (
        <div className="discord-msg-header">
          <span
            className="discord-msg-author"
            style={message.author.roleColor ? { color: message.author.roleColor } : undefined}
          >
            {message.author.name}
          </span>
          {message.author.badgeNode}
          <span className="discord-msg-time">{formatFullTime(created)}</span>
        </div>
      )}

      {/* 本文 */}
      <div className="discord-msg-content">
        {message.content}
        {message.editedAt && (
          <span
            className="discord-msg-edited"
            title={new Date(message.editedAt).toLocaleString("ja-JP")}
          >
            (編集済み)
          </span>
        )}
      </div>

      {footer}

      {/* ホバーツールバー */}
      <div className="discord-msg-toolbar" role="toolbar" aria-label="メッセージ操作">
        {onReact && (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onReact(message.id); }}
            title="リアクションを追加"
            aria-label="リアクションを追加"
          >
            <Smile size={18} />
          </button>
        )}
        {onReply && (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onReply(message.id); }}
            title="返信"
            aria-label="返信"
          >
            <Reply size={18} />
          </button>
        )}
        {canEdit && onEdit && (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onEdit(message.id); }}
            title="編集"
            aria-label="編集"
          >
            <Pencil size={17} />
          </button>
        )}
        {canPin && onPin && (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onPin(message.id); }}
            title="ピン留め"
            aria-label="ピン留め"
          >
            <Pin size={17} />
          </button>
        )}
        {canDelete && onDelete && (
          <button
            type="button"
            className="danger"
            onClick={(e) => { e.stopPropagation(); onDelete(message.id); }}
            title="削除"
            aria-label="削除"
          >
            <Trash2 size={17} />
          </button>
        )}
      </div>
    </div>
  );
}

function formatFullTime(d: Date): string {
  const now = new Date();
  const isToday =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate();

  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (isToday) return `今日 ${hm}`;
  if (isYesterday) return `昨日 ${hm}`;
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

/** 「─── 2026年7月22日 ───」形式の日付区切りバー */
export function DiscordDateDivider({ date }: { date: Date | string | number }) {
  const d = new Date(date);
  const label = `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
  return (
    <div className="discord-date-divider" role="separator" aria-label={label}>
      <span>{label}</span>
    </div>
  );
}

/** 未読の境界に置く「新着メッセージ」バー */
export function DiscordNewMessagesBar({ label = "新着メッセージ" }: { label?: string }) {
  return (
    <div className="discord-new-messages-bar" role="separator" aria-label={label}>
      <span>{label}</span>
    </div>
  );
}

/** 2つのメッセージが同じ日付か */
export function isSameDay(a: Date | string | number, b: Date | string | number): boolean {
  const da = new Date(a);
  const db = new Date(b);
  return (
    da.getFullYear() === db.getFullYear() &&
    da.getMonth() === db.getMonth() &&
    da.getDate() === db.getDate()
  );
}
