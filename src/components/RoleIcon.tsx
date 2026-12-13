"use client";
import useSWR from "swr";
import { isAllowedPostImageUrl, optimizedImageUrl } from "@/lib/imagekitUrl";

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
  // 2026-12-13 連続スイープ: 描画 allowlist (EmojiPicker 等と同じ)。
  // ここで弾くと RoleIcon 本体と利用側の両方を覆える。
  return found?.imageUrl && isAllowedPostImageUrl(found.imageUrl) ? found.imageUrl : null;
}

// ロールアイコンを名前の横などに表示する小さなバッジ。ロールに icon が設定されていなければ
// 何も描画しない。
export default function RoleIcon({
  role,
  size = 16,
  className = "",
}: {
  role?: { icon?: string | null; name?: string; color?: string | null; secondaryColor?: string | null; gradientEnabled?: boolean } | null;
  size?: number;
  className?: string;
}) {
  const icon = role?.icon;
  const customUrl = useCustomEmojiUrl(icon);
  const roleColor = role?.color || "#5865F2";
  const roleSecondary = role?.secondaryColor || roleColor;
  const cssVars = {
    "--role-icon-a": roleColor,
    "--role-icon-b": roleSecondary,
    "--role-icon-color": roleColor,
  } as Record<string, string>;

  if (!icon) return null;

  if (CUSTOM_EMOJI_RE.test(icon)) {
    if (!customUrl) return null;
    return (
      <img loading="lazy"
        src={optimizedImageUrl(customUrl, 64)}
        alt={icon}
        title={role?.name}
        className={`role-icon-chip role-icon-chip-image inline-flex object-contain shrink-0 align-middle ${className}`}
        style={{ ...cssVars, width: size + 8, height: size + 8 }}
      />
    );
  }

  return (
    <span
      className={`role-icon-chip inline-flex leading-none shrink-0 align-middle ${className}`}
      style={{ ...cssVars, fontSize: size, width: size + 8, height: size + 8 }}
      title={role?.name}
    >
      {icon}
    </span>
  );
}
