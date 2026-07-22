// @everyone や @here のような特殊メンション(実ユーザーではないので通知対象のユーザー検索から除外する)
export const SPECIAL_MENTIONS = new Set(["everyone", "here"]);

// @username 形式のメンションを抽出するユーティリティ
export function extractMentions(content: string): string[] {
  const matches = content.match(/@([a-zA-Z0-9_]{3,20})/g) || [];
  const usernames = matches
    .map((m) => m.slice(1).toLowerCase())
    .filter((name) => !SPECIAL_MENTIONS.has(name));
  return Array.from(new Set(usernames));
}

// #ハッシュタグ を抽出するユーティリティ(日本語・英数字・アンダースコアに対応)
const HASHTAG_RE = /#([\p{L}\p{N}_]{1,50})/gu;
export function extractHashtags(content: string): string[] {
  const matches = content.match(HASHTAG_RE) || [];
  const tags = matches.map((m) => m.slice(1).toLowerCase());
  return Array.from(new Set(tags));
}

export type ContentToken =
  | { type: "text"; value: string }
  | { type: "mention"; value: string }
  | { type: "url"; value: string }
  | { type: "emoji"; value: string }
  | { type: "hashtag"; value: string };

const TRAILING_PUNCT = /[.,;:!?)\]}'"]+$/;

// contentを解析して { type, value } のトークン配列に分割(表示用)
// mention: @username / url: http(s)://... / emoji: :name: (カスタム絵文字ショートコード) / hashtag: #タグ
export function tokenizeContent(content: string): ContentToken[] {
  const parts: ContentToken[] = [];
  const regex = /(@[a-zA-Z0-9_]{3,20})|(https?:\/\/[^\s<>"']+)|(:[a-zA-Z0-9_]{2,20}:)|(#[\p{L}\p{N}_]{1,50})/gu;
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
    } else if (match[4]) {
      parts.push({ type: "hashtag", value: match[4].slice(1) });
      lastIndex = match.index + match[0].length;
    }
  }
  if (lastIndex < content.length) parts.push({ type: "text", value: content.slice(lastIndex) });
  return parts;
}

// 絵文字1個分にマッチする正規表現(Unicode絵文字のZWJ連結・肌色修飾子・国旗・キーキャップに対応)
const EMOJI_UNIT_SOURCE =
  "(?:\\p{Extended_Pictographic}(?:\\uFE0F)?(?:[\\u{1F3FB}-\\u{1F3FF}])?(?:\\u200D\\p{Extended_Pictographic}(?:\\uFE0F)?(?:[\\u{1F3FB}-\\u{1F3FF}])?)*|[#*0-9]\\uFE0F?\\u20E3|:[a-zA-Z0-9_]{2,20}:)";

// Discordの「ジャンボ絵文字」相当の判定: メッセージが絵文字(Unicode/カスタム)と空白のみで
// 構成されている場合に true。上限個数(count)を超えたら通常サイズに戻す想定で個数も返す。
export function analyzeEmojiOnlyContent(content: string): { isEmojiOnly: boolean; count: number } {
  const trimmed = content.trim();
  if (!trimmed) return { isEmojiOnly: false, count: 0 };

  const re = new RegExp(EMOJI_UNIT_SOURCE, "gu");
  let lastIndex = 0;
  let count = 0;
  let match: RegExpExecArray | null;

  while ((match = re.exec(trimmed))) {
    // 絵文字と絵文字の間に空白以外の文字があれば「絵文字だけのメッセージ」ではない
    if (trimmed.slice(lastIndex, match.index).trim() !== "") return { isEmojiOnly: false, count: 0 };
    count++;
    lastIndex = match.index + match[0].length;
  }
  if (count === 0 || trimmed.slice(lastIndex).trim() !== "") return { isEmojiOnly: false, count: 0 };

  return { isEmojiOnly: true, count };
}

// 投稿本文がHTMLコードの断片らしいかどうかを判定する。
// 「らしさ」の判定基準:
//  - <html>/<!DOCTYPE>のような文書全体を示すタグがあれば即HTML扱い
//  - それ以外は、開始/終了タグや自己終了タグを複数(2個以上)含み、
//    かつ全体に占めるタグ文字の割合がある程度高い場合にHTMLとみなす
//    (「<b>これ好き</b>」のような一言だけの装飾はプレビュー不要なので除外)
const HTML_DOC_MARKER_RE = /<!doctype html|<html[\s>]|<head[\s>]|<body[\s>]/i;
const HTML_TAG_RE = /<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s+[^<>]*)?\/?>/g;

export function looksLikeHtmlSnippet(content: string): boolean {
  const trimmed = content.trim();
  if (!trimmed) return false;

  if (HTML_DOC_MARKER_RE.test(trimmed)) return true;

  const tags = (trimmed.match(HTML_TAG_RE) || []) as string[];
  if (tags.length < 2) return false;

  const tagCharCount = tags.reduce((sum: number, t: string) => sum + t.length, 0);
  // タグ以外にもある程度長い普通の文章が続くだけの投稿(リンクや強調程度)は除外し、
  // タグらしい記述がメッセージの主要な部分を占めている場合のみHTMLとみなす
  return tagCharCount / trimmed.length >= 0.3;
}

// URL がこのアプリのサーバー招待リンクかどうかを判定し、コードを取り出す。
// 従来の /invite/{code} 形式に加え、discord.gg 風の短縮リンク /{code} にも対応。
// (文字種・長さはバニティコードの設定ルール = 英数字とハイフンで3〜32文字に合わせている)
import { isReservedTopLevelPath } from "./reserved-paths";

const CODE_PATTERN = "[a-zA-Z0-9-]{3,32}";
const INVITE_PATH_RE = new RegExp(`^/invite/(${CODE_PATTERN})$`);
const SHORT_PATH_RE = new RegExp(`^/(${CODE_PATTERN})$`);

export function parseInviteCode(url: string): string | null {
  try {
    const parsed = new URL(url, typeof window !== "undefined" ? window.location.origin : "http://localhost");
    if (typeof window !== "undefined" && parsed.origin !== window.location.origin) return null;

    const inviteMatch = parsed.pathname.match(INVITE_PATH_RE);
    if (inviteMatch) return inviteMatch[1];

    const shortMatch = parsed.pathname.match(SHORT_PATH_RE);
    if (shortMatch && !isReservedTopLevelPath(shortMatch[1])) return shortMatch[1];

    return null;
  } catch {
    return null;
  }
}

// URL がこのアプリの投稿詳細ページ (/post/{id}) を指しているかどうかを判定し、投稿IDを取り出す。
// DMやサーバーのチャンネルに貼られた投稿リンクを、埋め込みカード表示 & 同一タブでの
// クライアントサイド遷移(すぐに投稿へ飛べる)に使う。
const POST_PATH_RE = /^\/post\/([a-zA-Z0-9_-]+)$/;

export function parsePostId(url: string): string | null {
  try {
    const parsed = new URL(url, typeof window !== "undefined" ? window.location.origin : "http://localhost");
    if (typeof window !== "undefined" && parsed.origin !== window.location.origin) return null;

    const match = parsed.pathname.match(POST_PATH_RE);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}
