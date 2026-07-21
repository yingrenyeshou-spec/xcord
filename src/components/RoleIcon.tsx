"use client";
import useSWR from "swr";

// ロールの絵文字アイコン表示。EmojiPicker/ReactionBar と同じ表現規約を使う:
// - 通常のUnicode絵文字はそのまま文字列として保存
// - サーバーカスタム絵文字は ":絵文字名:" という形式で保存
const CUSTOM_EMOJI_RE = /^:([a-zA-Z0-9_]+):$/;
const fetcher = (url: string) => fetch(url).then((r) => r.json());

export function useCustomEmojiUrl(icon?: string | null) {
  const customMatch = icon ? icon.match(CUSTOM_EMOJI_RE) : null;
  const { data: serverEmojis } = useSWR(customMatch ? "/api/emojis" : null, fetcher);
  if (!customMatch) return null;
  const found = (serverEmojis || []).find((e: any) => e.name === customMatch[1]);
  return found?.imageUrl || null;
}

// ロールアイコンを名前の横などに表示する小さなバッジ。ロールに icon が設定されていなければ
// 何も描画しない。
export default function RoleIcon({
  role,
  size = 16,
  className = "",
}: {
  role?: { icon?: string | null; name?: string } | null;
  size?: number;
  className?: string;
}) {
  const icon = role?.icon;
  const customUrl = useCustomEmojiUrl(icon);

  if (!icon) return null;

  if (CUSTOM_EMOJI_RE.test(icon)) {
    if (!customUrl) return null;
    return (
      <img
        src={customUrl}
        alt={icon}
        title={role?.name}
        className={`inline-block object-contain shrink-0 align-middle ${className}`}
        style={{ width: size, height: size }}
      />
    );
  }

  return (
    <span
      className={`inline-block leading-none shrink-0 align-middle ${className}`}
      style={{ fontSize: size }}
      title={role?.name}
    >
      {icon}
    </span>
  );
}
