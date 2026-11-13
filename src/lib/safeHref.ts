// ユーザー入力 (bio の website、AI が返した URL、投稿本文のリンク等) を
// <a href> に入れる前の正規化。
// - http(s) 以外 (javascript: / data: / vbscript: 等) を弾く
// - URL にユーザー情報 (user:pass@host) を含むものは弾く (表示詐称の防止)
// - 長すぎる URL を弾く
// 返り値が null なら「リンクとして出さない」こと。
const MAX_URL_LENGTH = 2048;

export function safeHref(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!value || value.length > MAX_URL_LENGTH) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password) return null;
  if (!url.hostname) return null;
  return url.href;
}

/** 外部リンク用の属性 (新規タブ + opener を渡さない)。 */
export const SAFE_LINK_ATTRS = { target: "_blank", rel: "noopener noreferrer nofollow" } as const;
