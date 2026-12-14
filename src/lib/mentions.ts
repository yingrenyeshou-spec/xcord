// @everyone / @here のような特殊メンションは、Discord風のサーバー文脈でのみ
// 「全員/オンライン参加者向けの通知」として扱う。DM/グループ/投稿では通常の
// @username として扱いたいので、パーサは呼び出し側から明示的に切り替えられる設計にする。
export const SPECIAL_MENTIONS = new Set(["everyone", "here"]);

export function isSpecialMention(username: string): boolean {
  return SPECIAL_MENTIONS.has(String(username || "").toLowerCase());
}

// 2026-12-13 連続スイープ 1941 #15: メンションの直前文字 (境界) 集合。
// 補完 (MentionInput の detectMention) と抽出 (extractMentions)・表示
// (tokenizeContent) で同じ集合を使う。従来は補完だけ全角句読点・閉じ括弧
// (，．・）」』】等) の直後でも開くのに抽出側に無く、補完で入れた
// メンションが通知・リンク化されなかった。集合は従来の両者の和集合
// (抽出側の既存挙動は狭めない。ハッシュタグの直前境界は別方式
// (1541 #20 の否定集合) のためここには含めない)。
export const MENTION_BOUNDARY_SOURCE =
  "[\\s([{\"<\'「『【（:;,.!?。、>)\\]}，．・）」』】〈〉《》［］｛｝]";
const MENTION_BOUNDARY_CHAR_RE = new RegExp(`^${MENTION_BOUNDARY_SOURCE}$`);

export function extractMentions(
  content: string,
  options?: { specialMentionsEnabled?: boolean }
): string[] {
  const specialMentionsEnabled = !!options?.specialMentionsEnabled;
  // 2026-11-20 11:41 #9: `@` の直前が文字列先頭・空白・開き括弧や
  // 引用符・句読点などの区切り文字のときだけメンションとする。
  // 従来は単語境界が無く、`tanaka@example.com` から `@example` を
  // 抽出して無関係なユーザーへメンション通知 (＋返信許可) を送っていた。
  // メールアドレスでは `@` の直前は必ず英数字・`_`・`.`・`-` のため、
  // 区切り文字限定で誤検出を防ぐ。文頭・空白後・改行後・括弧後の
  // 正規のメンションは引き続き抽出される。
  // 2026-12-13 0741 #25: 21文字以上は切り詰めず不一致。
  // 2026-12-13 1941 #15: 直前文字は補完と共通の MENTION_BOUNDARY_SOURCE。
  const MENTION_RE = new RegExp(`(?:^|${MENTION_BOUNDARY_SOURCE})@([a-zA-Z0-9_]{3,20})(?![a-zA-Z0-9_])`, "g");
  const usernames: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = MENTION_RE.exec(content))) {
    usernames.push(m[1].toLowerCase());
  }
  return Array.from(
    new Set(usernames.filter((name) => !(specialMentionsEnabled && SPECIAL_MENTIONS.has(name))))
  );
}

// サーバー側 (PostMention 行) と同じ抽出ロジックで「このユーザーが本文で
// メンションされているか」を判定する。`content.includes('@' + username)` は
// 前方一致の誤検出がある (例: 自分のユーザー名が tan で本文に @tanya があると
// true になるが、サーバーは @tanya を別ユーザーとして抽出するため 403 を返す)
// ので、返信可否のクライアント判定にはこれを使うこと。specialMentionsEnabled
// は作成時 (POST /api/posts) と同じ true にし、@everyone / @here を除外する。
export function mentionsUser(content: string, username: string): boolean {
  const name = (username || "").toLowerCase();
  if (!name) return false;
  return extractMentions(content || "", { specialMentionsEnabled: true }).includes(name);
}

// #ハッシュタグ を抽出するユーティリティ(日本語・英数字・アンダースコアに対応)
// 2026-11-22 0741 #27: 全角 ＃ (U+FF03) も半角 # と同じタグとして扱う。
// 2026-12-12 連続スイープ 2341 #42: 51文字以上はタグとして扱わない。
// 従来は {1,50} で切り詰めてトレンドに載せていたため、タグページの
// 境界判定と一致せず到達できなかった。後続がタグ文字なら不一致にする。
// 2026-12-13 連続スイープ 1541 #20: 直前が英数字・_・/・# のときはタグにしない
// (C#sharp や URL フラグメント内の #tag を抽出していた)。日本語に直接続く
// 「今日は#tag」は従来通り抽出する。
const HASHTAG_RE = /(?<![A-Za-z0-9_/#＃])[#＃]([\p{L}\p{N}_]{1,50})(?![\p{L}\p{N}_])/gu;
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

// 2026-12-14 連続スイープ 0941 #2: 素URL末尾句読点の線形剥離。
// 従来の /[...]+$/ 置換は「https://」+ 句読点1.6万字 +「a」のような
// 入力で二次式になり数秒止まった (aiMarkdown / aiRichContext の双子と
// 共通化)。末尾から1文字ずつ剥がす線形走査にし、剥離前に長さ上限
// (safeHref と同じ2048字 + 末尾句読点の許容64字) を掛ける。
export const MAX_BARE_URL_LENGTH = 2048;
export const MAX_BARE_URL_RAW_LENGTH = MAX_BARE_URL_LENGTH + 64;

export function trimUrlTrailingPunct(url: string, punct: string): string {
  let end = url.length;
  while (end > 0 && punct.includes(url[end - 1])) end--;
  return end === url.length ? url : url.slice(0, end);
}

// contentを解析して { type, value } のトークン配列に分割(表示用)
// mention: @username / url: http(s)://... / emoji: :name: (カスタム絵文字ショートコード) / hashtag: #タグ
export function tokenizeContent(content: string): ContentToken[] {
  const parts: ContentToken[] = [];
  // 2026-11-22 0741 #27: 全角 ＃ (U+FF03) のハッシュタグもリンク化する。
  // 2026-12-12 連続スイープ 2341 #42: 51文字以上のハッシュタグは
  // リンク化しない (抽出・トレンド・タグ検索の上限50文字と統一)。
  const regex = /(@[a-zA-Z0-9_]{3,20}(?![a-zA-Z0-9_]))|(https?:\/\/[^\s<>"']+)|(:[a-zA-Z0-9_]{2,20}:)|([#＃][\p{L}\p{N}_]{1,50}(?![\p{L}\p{N}_]))/gu;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(content))) {
    if (match.index > lastIndex) parts.push({ type: "text", value: content.slice(lastIndex, match.index) });

    if (match[1]) {
      // 2026-12-13 日次 #26: 抽出側 (extractMentions) と同じ直前境界を
      // 表示側にも入れる。従来は境界が無く、メールアドレス内の @
      // (tanaka@example.com) がメンションリンクになっていた。
      const prevChar = match.index > 0 ? content[match.index - 1] : "";
      if (prevChar && !MENTION_BOUNDARY_CHAR_RE.test(prevChar)) {
        parts.push({ type: "text", value: match[0] });
        lastIndex = match.index + match[0].length;
        continue;
      }
      parts.push({ type: "mention", value: match[1].slice(1) });
      lastIndex = match.index + match[0].length;
    } else if (match[2]) {
      // 2026-12-14 連続スイープ 0941 #2: 長さ上限を剥離前に掛け、
      // 剥離は線形走査で行う。上限超のURLはリンク化せず平文にする
      // (safeHref でも弾かれる長さのため。OGP取得にも回さない)。
      let url = match[2];
      if (url.length > MAX_BARE_URL_RAW_LENGTH) {
        parts.push({ type: "text", value: match[0] });
        lastIndex = match.index + match[0].length;
        continue;
      }
      url = trimUrlTrailingPunct(url, ".,;:!?)]}'\"");
      if (url.length > MAX_BARE_URL_LENGTH) {
        parts.push({ type: "text", value: match[0] });
        lastIndex = match.index + match[0].length;
        continue;
      }
      parts.push({ type: "url", value: url });
      lastIndex = match.index + url.length;
    } else if (match[3]) {
      parts.push({ type: "emoji", value: match[3].slice(1, -1) });
      lastIndex = match.index + match[0].length;
    } else if (match[4]) {
      // 2026-12-13 連続スイープ 1541 #20: 抽出側と同じ直前境界を表示側にも入れる。
      const prevChar = match.index > 0 ? content[match.index - 1] : "";
      if (prevChar && /[A-Za-z0-9_/#＃]/.test(prevChar)) {
        parts.push({ type: "text", value: match[0] });
        lastIndex = match.index + match[0].length;
        continue;
      }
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
    if (trimmed.slice(lastIndex, match.index).trim() !== "") return { isEmojiOnly: false, count: 0 };
    count++;
    lastIndex = match.index + match[0].length;
  }
  if (count === 0 || trimmed.slice(lastIndex).trim() !== "") return { isEmojiOnly: false, count: 0 };

  return { isEmojiOnly: true, count };
}

const HTML_DOC_MARKER_RE = /<!doctype html|<html[\s>]|<head[\s>]|<body[\s>]/i;

// 2026-12-14 連続スイープ 0941 #9: タグ判定の線形スキャナ。
// 従来の /<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s+[^<>]*)?\/?>/g は
// 「<a」+ 空白1990字 +「<」のような入力で \s+ と [^<>]* が空白を
// 取り合って二次式になり、一覧の再描画ごとに増幅した。
// 旧 regex と同じ意味を手続き型で再現する: タグ名の直後は「>」か
// 「/>」か、空白で始まって次の「<」より前に「>」が来る属性部だけが
// 一致する (属性部に「>」は含められないため、最初に現れる「<」か
// 「>」のどちらが先かで決まる)。属性部の走査で「<」に当たった場合、
// 次の候補はその「<」に限られる (区間内に「<」は無い) ので、
// 全体の走査は線形になる。旧 regex との一致はランダム2万件で確認。
export function looksLikeHtmlSnippet(content: string): boolean {
  const trimmed = content.trim();
  if (!trimmed) return false;

  if (HTML_DOC_MARKER_RE.test(trimmed)) return true;

  const n = trimmed.length;
  let tagCount = 0;
  let tagCharCount = 0;
  let i = 0;
  while (i < n) {
    const lt = trimmed.indexOf("<", i);
    if (lt === -1) break;
    let j = lt + 1;
    if (trimmed[j] === "/") j++;
    const first = trimmed[j];
    if (!first || !/[a-zA-Z]/.test(first)) {
      i = lt + 1;
      continue;
    }
    j++;
    while (j < n && /[a-zA-Z0-9-]/.test(trimmed[j])) j++;
    let end = -1;
    let nextSearch = -1;
    if (trimmed[j] === ">") {
      end = j + 1;
    } else if (trimmed[j] === "/" && trimmed[j + 1] === ">") {
      end = j + 2;
    } else if (j < n && /\s/.test(trimmed[j])) {
      let k = j + 1;
      while (k < n && trimmed[k] !== "<" && trimmed[k] !== ">") k++;
      if (trimmed[k] === ">") end = k + 1;
      else nextSearch = k;
    }
    if (end === -1) {
      if (nextSearch >= n) break;
      i = nextSearch === -1 ? lt + 1 : nextSearch;
      continue;
    }
    tagCount++;
    tagCharCount += end - lt;
    if (tagCount >= 2 && tagCharCount / n >= 0.3) return true;
    i = end;
  }
  return tagCount >= 2 && tagCharCount / n >= 0.3;
}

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
