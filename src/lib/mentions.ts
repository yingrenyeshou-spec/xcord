// @username 形式のメンションを抽出するユーティリティ
export function extractMentions(content: string): string[] {
  const matches = content.match(/@([a-zA-Z0-9_]{3,20})/g) || [];
  const usernames = matches.map((m) => m.slice(1).toLowerCase());
  return Array.from(new Set(usernames));
}

export type ContentToken =
  | { type: "text"; value: string }
  | { type: "mention"; value: string }
  | { type: "url"; value: string }
  | { type: "emoji"; value: string };

const TRAILING_PUNCT = /[.,;:!?)\]}'"]+$/;

// contentを解析して { type, value } のトークン配列に分割(表示用)
// mention: @username / url: http(s)://... / emoji: :name: (カスタム絵文字ショートコード)
export function tokenizeContent(content: string): ContentToken[] {
  const parts: ContentToken[] = [];
  const regex = /(@[a-zA-Z0-9_]{3,20})|(https?:\/\/[^\s<>"']+)|(:[a-zA-Z0-9_]{2,20}:)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(content))) {
    if (match.index > lastIndex) parts.push({ type: "text", value: content.slice(lastIndex, match.index) });

    if (match[1]) {
      parts.push({ type: "mention", value: match[1].slice(1) });
      lastIndex = match.index + match[0].length;
    } else if (match[2]) {
      let url = match[2];
      const trailing = url.match(TRAILING_PUNCT);
      if (trailing) url = url.slice(0, url.length - trailing[0].length);
      parts.push({ type: "url", value: url });
      lastIndex = match.index + url.length;
    } else if (match[3]) {
      parts.push({ type: "emoji", value: match[3].slice(1, -1) });
      lastIndex = match.index + match[0].length;
    }
  }
  if (lastIndex < content.length) parts.push({ type: "text", value: content.slice(lastIndex) });
  return parts;
}

// URL がこのアプリのサーバー招待リンク(/invite/{code})かどうかを判定し、コードを取り出す
export function parseInviteCode(url: string): string | null {
  try {
    const parsed = new URL(url, typeof window !== "undefined" ? window.location.origin : "http://localhost");
    if (typeof window !== "undefined" && parsed.origin !== window.location.origin) return null;
    const match = parsed.pathname.match(/^\/invite\/([a-zA-Z0-9]{4,20})$/);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}
