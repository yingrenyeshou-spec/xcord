// Xcord AI Studio: AI回答のMarkdownを安全に描画する軽量レンダラー。
// 2026-11-25 サポートチケット cmwvjc6wz: AIは **太字** などのMarkdownで
// 返してくるのに、AiStudioChat.tsx は素テキストで表示していたため
// 「**」がそのまま見えていた。ここで描画する。
// dangerouslySetInnerHTML は使わない(React要素だけを返すため、AI出力中の
// <script> や javascript: リンクが実行される心配がない)。
// 対応: 見出し(#-######)・太字・斜体・打ち消し・インラインコード・リンク・
// Wiki内部リンク([[slug]] / [[slug|表示]]。[[カテゴリ:名前]] は本文に
// 出さない)・画像・脚注・タスクリスト・箇条書き・番号付きリスト(ネスト可)・
// 引用・水平線・表・段落内改行。
import type { ReactNode } from "react";
import React from "react";
import { isAllowedPostImageUrl } from "./imagekitUrl";
import { MAX_BARE_URL_LENGTH, MAX_BARE_URL_RAW_LENGTH, trimUrlTrailingPunct } from "./mentions";

// ---------- インライン ----------

// 引用の再帰の深さ上限 (2026-12-09 1741 #1)。
// ">" を1行に数千字並べた入力は、再帰1回で1文字しか剥がれず
// 深さ数千の再帰になり RangeError (Maximum call stack size exceeded)
// で描画が死ぬ。10段で打ち切り、それより深い引用は平文で描く。
const MAX_QUOTE_DEPTH = 10;

type InlineNode =
  | { kind: "text"; text: string }
  | { kind: "bold"; children: InlineNode[] }
  | { kind: "italic"; children: InlineNode[] }
  | { kind: "strike"; children: InlineNode[] }
  | { kind: "code"; text: string }
  | { kind: "link"; text: string; href: string }
  | { kind: "image"; alt: string; src: string; placement?: "right" | "left" | "center" }
  | { kind: "footnoteRef"; label: string };

// リストのネスト深さ上限 (2026-12-11 連続スイープ 1741 #6)。
// parseList はインデントが深くなるたび再帰するため、深いネストの箇条書きで
// RangeError (Maximum call stack size exceeded) になり記事全体が描画不能に
// なる。引用の MAX_QUOTE_DEPTH と同じ 10段で打ち切り、それより深い項目は
// 親の項目へ平文で追記する。
const MAX_LIST_DEPTH = 10;

// ---------- 記事単位の描画状態 (2026-12-11 wiki改善第1波 レンダラ班) ----------
// renderAiMarkdown は同期的に1記事分を描き切るため、トップレベル呼び出し
// (depth === 0) で初期化し、引用の再帰呼び出しでは共有する。
// 画像は1記事20枚まで (それ以上はリンク扱いにする)。
const MAX_IMAGES_PER_ARTICLE = 50;
let articleImageCount = 0;
let articleFootnoteDefs = new Map<string, string>();
let articleHeadingState: { used: Map<string, number>; seq: number } = {
  used: new Map(),
  seq: 0,
};

// 脚注ラベルの長さ上限 (2026-12-14 連続スイープ 0941 #19)。
// ラベル無制限だと「[^」の繰り返し +「]」で参照側の slice・regex 走査が
// 二次式になった。定義・参照とも上限を slice 前に掛ける。
const MAX_FOOTNOTE_LABEL = 64;

// 脚注定義 `[^n]: テキスト` を行から抜き出す。フェンス内は対象外。
// 重複定義は最初のものを採用し、定義行自体は本文から除く。
// 2026-12-14 連続スイープ 0941 #19: regex をやめ線形走査にし、
// ラベル長上限を slice 前に掛ける (旧 regex と同じ解釈。定義テキストに
// 行終端文字 U+2028 等を含む行は旧 regex 同様に定義として扱わない)。
function extractFootnoteDefs(lines: string[]): { lines: string[]; defs: Map<string, string> } {
  const defs = new Map<string, string>();
  const kept: string[] = [];
  let inFence = false;
  for (const line of lines) {
    if (/^```/.test(line)) inFence = !inFence;
    if (!inFence && line.startsWith("[^")) {
      const close = line.indexOf("]", 2);
      if (close > 2 && close - 2 <= MAX_FOOTNOTE_LABEL && line[close + 1] === ":") {
        let restStart = close + 2;
        while (restStart < line.length && /\s/.test(line[restStart])) restStart++;
        const rest = line.slice(restStart);
        if (!/[\n\r\u2028\u2029]/.test(rest)) {
          const label = line.slice(2, close);
          if (!defs.has(label)) defs.set(label, rest);
          continue;
        }
      }
    }
    kept.push(line);
  }
  return { lines: kept, defs };
}

// 見出しテキストを slug 化する (英小文字・数字・ハイフンのみ)。
// 日本語のみ等で空になる場合は "" を返す (呼び出し側が h-<連番> にする)。
function slugifyHeadingText(plain: string): string {
  return plain
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "");
}

// 見出し id を採番する。同一記事内の重複には -2・-3 を付ける。
function nextHeadingId(
  plain: string,
  state: { used: Map<string, number>; seq: number }
): string {
  state.seq += 1;
  // slug に英字が1つも無い場合 (日本語のみ・数字のみ等) は h-<連番> にする。
  // 数字だけの id ("1" 等) は意味が無く、CSSセレクタでも扱いづらいため。
  const slug = slugifyHeadingText(plain);
  const base = slug && /[a-z]/.test(slug) ? slug : `h-${state.seq}`;
  const count = (state.used.get(base) ?? 0) + 1;
  state.used.set(base, count);
  return count === 1 ? base : `${base}-${count}`;
}

// 見出し行の線形パース (2026-12-13 連続スイープ: 見出し regex の三次式 ReDoS 対策)。
// 旧 /^(#{1,6})\s+(.+?)\s*#*\s*$/ は「# a」+ 空白1600字 +「b」のような行で
// バックトラックが三次式になり数秒止まった (実測 1705ms)。同じ解釈を
// 手続き型で再現する: 先頭の # (1〜6個) + 空白の後に本文が続き、末尾の
// 「空白* #* 空白*」は見出し記号として落とす (本文は最短 = 末尾記号は最長)。
// 旧 regex との一致は通常ケース49件 + 小アルファベット全数97,656件で確認済み。
const HEADING_WS_RE = /\s/;
function parseHeadingLine(line: string): { level: number; text: string } | null {
  let level = 0;
  while (level < line.length && line[level] === "#") level++;
  if (level === 0 || level > 6) return null;
  if (level >= line.length || !HEADING_WS_RE.test(line[level])) return null;
  let start = level;
  while (start < line.length && HEADING_WS_RE.test(line[start])) start++;
  if (start === line.length) {
    // # の後が空白だけ: 旧 regex は \s+ を1字戻して最後の空白を本文にする
    // ("# " は不一致、"#  " は本文 " ")。その挙動をそのまま残す。
    if (line.length - level < 2) return null;
    return { level, text: line[line.length - 1] };
  }
  // 末尾の「空白* #* 空白*」を後ろから線形に剥がす。
  let end = line.length;
  while (end > start && HEADING_WS_RE.test(line[end - 1])) end--;
  while (end > start && line[end - 1] === "#") end--;
  while (end > start && HEADING_WS_RE.test(line[end - 1])) end--;
  if (end === start) end = start + 1; // 本文は最低1字 ("# ##" の本文は "#")
  const text = line.slice(start, end);
  // 旧 regex の . は行終端文字 (U+2028 等) を跨げないため、本文に含む行は不一致。
  if (/[\n\r\u2028\u2029]/.test(text)) return null;
  return { level, text };
}

// 目次用: Markdown文字列から見出し一覧を抜き出す (wiki改善第1波)。
// renderAiMarkdown と同じ slug 化・重複採番規則を使うため、返る id は
// 描画される見出しの id と一致する (引用内・フェンス内の見出しを除く)。
// 見出しテキストはインライン記法を除去した素テキストにする。
export function extractMarkdownHeadings(
  content: string
): { level: number; text: string; id: string }[] {
  const state = { used: new Map<string, number>(), seq: 0 };
  const out: { level: number; text: string; id: string }[] = [];
  let inFence = false;
  for (const line of content.replace(/\r\n?/g, "\n").split("\n")) {
    if (/^```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = parseHeadingLine(line);
    if (!m) continue;
    const text = stripAiMarkdown(m.text);
    out.push({ level: m.level, text, id: nextHeadingId(text, state) });
  }
  return out;
}

const MAX_LINK_LENGTH = MAX_BARE_URL_LENGTH;

function isSafeLink(href: string): boolean {
  const h = href.trim();
  if (!h || h.length > MAX_LINK_LENGTH) return false;
  // 2026-12-13 連続スイープ: /\evil.example や /\t/evil.example は
  // ブラウザの URL 解釈で //evil.example (プロトコル相対) になり得るため、
  // 空白・バックスラッシュを含む href は相対・絶対を問わず弾く
  // (正規の URL は %20 等にエンコードされている)。
  if (/[\s\\]/.test(h)) return false;
  // 2026-12-11 連続スイープ 1741 #5: https://xcord.com@evil.example/ の
  // ような userinfo 付き URL を弾く (safeHref と同じ判定)。表示テキストと
  // 実際のホストが食い違うフィッシングを防ぐ。
  if (/^https?:\/\//i.test(h)) {
    try {
      const url = new URL(h);
      if (url.username || url.password) return false;
      if (!url.hostname) return false;
      return true;
    } catch {
      return false;
    }
  }
  if (h.startsWith("/") && !h.startsWith("//")) return true;
  if (h.startsWith("#")) return true;
  return false;
}

// Wiki内部リンク [[slug]] / [[slug|表示]] とカテゴリ指定
// [[カテゴリ:名前]] / [[Category:名前]] の判定 (2026-12-14 Wiki品質改善)。
// slug は英数・ハイフンのみ・100字まで (wikiSlugSchema と同じ上限。
// 実在 slug は小文字のみのため href は小文字化する)。カテゴリ名の規則は
// src/lib/wiki.ts の extractWikiCategories と同じ (前後空白を落とし
// 1〜50字、[ ] | 制御文字なし、|以降はソートキーとして捨てる)。
// どちらにも当てはまらない [[...]] は素テキストのまま描く。
// 内側全体の上限200字は抽出側の正規表現と揃えてある。
const MAX_WIKI_LINK_INNER = 200;

type WikiInner =
  | { kind: "category"; name: string }
  | { kind: "link"; slug: string; display: string };

function parseWikiInner(inner: string): WikiInner | null {
  if (/[\[\]\u0000-\u001f\u007f]/.test(inner)) return null;
  const categoryPrefix = inner.startsWith("カテゴリ:")
    ? "カテゴリ:"
    : inner.startsWith("Category:")
      ? "Category:"
      : null;
  if (categoryPrefix) {
    const name = inner.slice(categoryPrefix.length).split("|")[0].trim();
    if (!name || name.length > 50) return null;
    return { kind: "category", name };
  }
  const pipe = inner.indexOf("|");
  const slugRaw = (pipe === -1 ? inner : inner.slice(0, pipe)).trim();
  const display = pipe === -1 ? "" : inner.slice(pipe + 1).trim();
  if (
    slugRaw.length === 0 ||
    slugRaw.length > 100 ||
    !/^[A-Za-z0-9-]+$/.test(slugRaw) ||
    !/[A-Za-z0-9]/.test(slugRaw)
  ) {
    return null;
  }
  return { kind: "link", slug: slugRaw.toLowerCase(), display: display || slugRaw };
}

// 単一 * の閉じ位置を探す(** の一部は閉じとして認めない)。
function findSingleStarEnd(text: string, from: number): number {
  for (let j = from; j < text.length; j++) {
    if (text[j] !== "*") continue;
    if (text[j + 1] === "*") {
      j++;
      continue;
    }
    if (text[j - 1] === "*") continue;
    return j;
  }
  return -1;
}

// 素URLの本体 (空白・引用符・閉じ括弧で終わる)。sticky で使うため
// lastIndex を設定してから exec する (再帰呼び出しでも毎回設定する)。
const BARE_URL_RE = /https?:\/\/[^\s<>"')\]]+/y;

function parseInline(text: string): InlineNode[] {
  const nodes: InlineNode[] = [];
  let i = 0;
  let buf = "";
  // 2026-12-14 連続スイープ 0941 #19: 次の「]」位置のキャッシュ。
  // 「[^」の繰り返しでは各位置から末尾の「]」まで indexOf が走り
  // 二次式になる。i は単調に進むため、前回の探索区間内に「]」が
  // 無いことが分かっていれば結果を再利用できる (全体で線形)。
  let closeBracketFrom = -1;
  let closeBracketPos = -2;
  const findCloseBracket = (from: number): number => {
    if (
      closeBracketFrom !== -1 &&
      from >= closeBracketFrom &&
      (closeBracketPos === -1 || from <= closeBracketPos)
    ) {
      return closeBracketPos;
    }
    const pos = text.indexOf("]", from);
    closeBracketFrom = from;
    closeBracketPos = pos;
    return pos;
  };
  // 「]]」位置も同じ理由でキャッシュする (「[[」の繰り返しで
  // indexOf("]]") が二次式にならないように。2026-12-14 Wiki品質改善)。
  let closeDoubleFrom = -1;
  let closeDoublePos = -2;
  const findCloseDouble = (from: number): number => {
    if (
      closeDoubleFrom !== -1 &&
      from >= closeDoubleFrom &&
      (closeDoublePos === -1 || from <= closeDoublePos)
    ) {
      return closeDoublePos;
    }
    const pos = text.indexOf("]]", from);
    closeDoubleFrom = from;
    closeDoublePos = pos;
    return pos;
  };
  // 2026-12-15 連続スイープ 0941 C班 #3: 「)」位置も同じ理由でキャッシュ
  // する (「[a](」の繰り返しで indexOf(")") が二次式になっていた。
  // Wiki上限5万字で約186ms、長さ2倍で約10倍)。href/inner の slice も
  // 長さ上限 (isSafeLink の2048字+余白) を slice 前に掛ける。
  let closeParenFrom = -1;
  let closeParenPos = -2;
  const findCloseParen = (from: number): number => {
    if (
      closeParenFrom !== -1 &&
      from >= closeParenFrom &&
      (closeParenPos === -1 || from <= closeParenPos)
    ) {
      return closeParenPos;
    }
    const pos = text.indexOf(")", from);
    closeParenFrom = from;
    closeParenPos = pos;
    return pos;
  };
  const flush = () => {
    if (buf) {
      nodes.push({ kind: "text", text: buf });
      buf = "";
    }
  };
  while (i < text.length) {
    // 太字 **...**
    if (text.startsWith("**", i)) {
      const end = text.indexOf("**", i + 2);
      if (end > i + 2) {
        flush();
        nodes.push({ kind: "bold", children: parseInline(text.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }
    // 打ち消し ~~...~~
    if (text.startsWith("~~", i)) {
      const end = text.indexOf("~~", i + 2);
      if (end > i + 2) {
        flush();
        nodes.push({ kind: "strike", children: parseInline(text.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }
    // インラインコード `...`(中身は解釈しない)
    if (text[i] === "`") {
      const end = text.indexOf("`", i + 1);
      if (end > i + 1) {
        flush();
        nodes.push({ kind: "code", text: text.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }
    // 画像 ![alt](url) (2026-12-11 wiki改善第1波)。
    // URL判定は isSafeLink と同じ (https/httpのみ・userinfo付きは弾く・
    // //始まりは弾く・相対パス許可)。data: URL は isSafeLink が false を
    // 返すため描画しない。1記事20枚を超えた分はリンク扱いにする。
    // 2026-12-12 連続スイープ 0941 #1: isSafeLink は任意の https ホストを
    // 通すため、allowlist 外のホストはトラッキングピクセルになる。
    // 画像として描画するのは isAllowedPostImageUrl (ImageKit＋Giphy) を
    // 通った URL だけにし、通らない URL は20枚超と同じくリンク扱いに
    // 落とす。相対パス画像もリンク扱いに落ちるが、Wiki・AI回答の正規の
    // 画像は ImageKit 絶対 URL のため影響なし。
    if (text.startsWith("![", i)) {
      const closeBracket = findCloseBracket(i + 2);
      if (closeBracket >= i + 2 && text[closeBracket + 1] === "(") {
        const closeParen = findCloseParen(closeBracket + 2);
        if (closeParen > closeBracket + 2 && closeParen - (closeBracket + 2) <= MAX_LINK_LENGTH + 64) {
          // ![説明](URL "right") の配置指定 (2026-12-14 Wiki MediaWiki化)。
          // right=本文右のサムネイル+キャプション、left=左、center=中央。
          const inner = text.slice(closeBracket + 2, closeParen).trim();
          const titleMatch = /^(\S+)\s+"(right|left|center|thumb)"$/.exec(inner);
          const src = titleMatch ? titleMatch[1] : inner;
          const placement = titleMatch
            ? titleMatch[2] === "thumb"
              ? ("right" as const)
              : (titleMatch[2] as "right" | "left" | "center")
            : undefined;
          const alt = text.slice(i + 2, closeBracket);
          if (isSafeLink(src)) {
            flush();
            if (isAllowedPostImageUrl(src, { requireImageExtension: true }) && articleImageCount < MAX_IMAGES_PER_ARTICLE) {
              articleImageCount++;
              nodes.push({ kind: "image", alt, src, placement });
            } else {
              nodes.push({ kind: "link", text: alt || src, href: src });
            }
            i = closeParen + 1;
            continue;
          }
        }
      }
    }
    // 脚注参照 [^n] (2026-12-11 wiki改善第1波)。
    // 定義があるものだけ上付きリンクにし、定義のない参照は素テキストのまま残す。
    if (text.startsWith("[^", i)) {
      const closeBracket = findCloseBracket(i + 2);
      // ラベル長上限を slice 前に掛ける (0941 #19)。
      if (closeBracket > i + 2 && closeBracket - (i + 2) <= MAX_FOOTNOTE_LABEL) {
        const label = text.slice(i + 2, closeBracket);
        if (!/[\s\]]/.test(label) && articleFootnoteDefs.has(label)) {
          flush();
          nodes.push({ kind: "footnoteRef", label });
          i = closeBracket + 1;
          continue;
        }
      }
    }
    // Wiki内部リンク [[slug]] / [[slug|表示]] とカテゴリ指定
    // [[カテゴリ:名前]] (2026-12-14 Wiki品質改善)。カテゴリ指定は
    // 本文に表示しない。不正な slug・カテゴリ名は素テキストのまま残す
    // (作者が書き間違いに気付けるように)。コードスパン内は手前の
    // `...` 処理で消費済みのため、ここには来ない。
    if (text.startsWith("[[", i)) {
      const closeDouble = findCloseDouble(i + 2);
      if (closeDouble > i + 2 && closeDouble - (i + 2) <= MAX_WIKI_LINK_INNER) {
        const inner = text.slice(i + 2, closeDouble);
        const parsed = parseWikiInner(inner);
        if (parsed?.kind === "category") {
          i = closeDouble + 2;
          continue;
        }
        if (parsed?.kind === "link") {
          flush();
          nodes.push({ kind: "link", text: parsed.display, href: `/wiki/${parsed.slug}` });
          i = closeDouble + 2;
          continue;
        }
        buf += text.slice(i, closeDouble + 2);
        i = closeDouble + 2;
        continue;
      }
    }
    // リンク [text](url)
    if (text[i] === "[") {
      const closeBracket = findCloseBracket(i + 1);
      if (closeBracket > i + 1 && text[closeBracket + 1] === "(") {
        const closeParen = findCloseParen(closeBracket + 2);
        if (closeParen > closeBracket + 2 && closeParen - (closeBracket + 2) <= MAX_LINK_LENGTH + 64) {
          const href = text.slice(closeBracket + 2, closeParen).trim();
          if (isSafeLink(href)) {
            flush();
            nodes.push({ kind: "link", text: text.slice(i + 1, closeBracket), href });
            i = closeParen + 1;
            continue;
          }
        }
      }
    }
    // 斜体 *...*
    if (text[i] === "*" && !text.startsWith("**", i)) {
      const end = findSingleStarEnd(text, i + 1);
      if (end > i + 1) {
        flush();
        nodes.push({ kind: "italic", children: parseInline(text.slice(i + 1, end)) });
        i = end + 1;
        continue;
      }
    }
    // 斜体 _..._(単語中のアンダースコアは対象外)
    if (text[i] === "_" && (i === 0 || /[\s(「『（]/.test(text[i - 1]))) {
      const end = text.indexOf("_", i + 1);
      if (
        end > i + 1 &&
        (end + 1 >= text.length || /[\s)。.！？!?,。、」』）]/.test(text[end + 1]))
      ) {
        flush();
        nodes.push({ kind: "italic", children: parseInline(text.slice(i + 1, end)) });
        i = end + 1;
        continue;
      }
    }
    // 素のURL(末尾の句読点・閉じ括弧は含めない)
    // 2026-12-11 連続スイープ 1741 #5: userinfo 付き URL もここで弾く
    // (Markdown リンクと同じ isSafeLink 判定。弾かれたものは平文になる)。
    if (text.startsWith("http://", i) || text.startsWith("https://", i)) {
      // 2026-12-14 連続スイープ 0941 #2: text.slice(i) のコピーをやめ
      // sticky regex でその場で読み、長さ上限を剥離前に掛けてから
      // 末尾句読点を線形走査で剥がす (旧 /[...]+$/ は二次式だった)。
      BARE_URL_RE.lastIndex = i;
      const m = BARE_URL_RE.exec(text);
      if (m && m[0].length <= MAX_BARE_URL_RAW_LENGTH) {
        let url = trimUrlTrailingPunct(m[0], ".,;:!?」』）");
        if (!url.includes("(")) url = trimUrlTrailingPunct(url, ")");
        if (url.length > 10 && url.length <= MAX_LINK_LENGTH && isSafeLink(url)) {
          flush();
          nodes.push({ kind: "link", text: url, href: url });
          i += url.length;
          continue;
        }
      }
    }
    buf += text[i];
    i++;
  }
  flush();
  return nodes;
}

function renderInlineNodes(nodes: InlineNode[], keyPrefix: string): ReactNode[] {
  return nodes.map((n, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (n.kind) {
      case "text":
        return <React.Fragment key={key}>{n.text}</React.Fragment>;
      case "bold":
        return (
          <strong key={key} className="font-bold">
            {renderInlineNodes(n.children, key)}
          </strong>
        );
      case "italic":
        return <em key={key}>{renderInlineNodes(n.children, key)}</em>;
      case "strike":
        return (
          <del key={key} className="opacity-80">
            {renderInlineNodes(n.children, key)}
          </del>
        );
      case "code":
        return (
          <code
            key={key}
            className="px-1 py-0.5 rounded bg-tertiary text-[13px] font-mono break-words"
          >
            {n.text}
          </code>
        );
      case "image": {
        if (n.placement === "right" || n.placement === "left") {
          // MediaWiki の thumb: 本文の横に浮かせ、説明を画像の下に出す。
          return (
            <span
              key={key}
              className={`block w-60 max-w-[58%] border border-app bg-secondary p-1.5 mb-2 ${
                n.placement === "right" ? "float-right ml-3 clear-right" : "float-left mr-3 clear-left"
              }`}
            >
              <img src={n.src} alt={n.alt} loading="lazy" className="w-full" />
              {n.alt && (
                <span className="block pt-1 text-xs leading-snug text-secondary">{n.alt}</span>
              )}
            </span>
          );
        }
        if (n.placement === "center") {
          return (
            <span key={key} className="block my-2 text-center clear-both">
              <img
                src={n.src}
                alt={n.alt}
                loading="lazy"
                className="mx-auto max-w-full border border-app"
              />
              {n.alt && (
                <span className="block pt-1 text-xs text-secondary">{n.alt}</span>
              )}
            </span>
          );
        }
        return (
          <img
            key={key}
            src={n.src}
            alt={n.alt}
            loading="lazy"
            className="my-2 max-w-full rounded-lg border border-app"
          />
        );
      }
      case "footnoteRef":
        return (
          <sup key={key}>
            <a href={`#fn-${n.label}`} className="text-accent text-xs">
              {n.label}
            </a>
          </sup>
        );
      case "link": {
        const external = /^https?:\/\//i.test(n.href);
        return (
          <a
            key={key}
            href={n.href}
            {...(external ? { target: "_blank", rel: "noreferrer noopener" } : {})}
            className="text-accent underline underline-offset-2 break-all"
          >
            {n.text}
          </a>
        );
      }
    }
  });
}

// ---------- プレビュー用：記法除去 ----------

// プレビュー表示用: Markdown記法を外して素のテキストにする。
// ツール実行結果の4行プレビューなど、Markdown描画しない場所で使う。
// (** がそのまま見えるのを防ぐ。リンクは表示テキストだけ残す。)
// 2026-12-13 連続スイープ 0141 #7: 画像/リンク除去の線形走査。
// 従来の /!\[([^\]]*)\]\([^)]*\)/g 等は `![` の繰り返しで二次式
// になり、Wiki 本文上限5万字の見出し1行で閲覧タブが数秒止まった。
// 正規表現と同じ意味 (alt/表示テキストに ] を含まない、URL に ) を
// 含まない) で indexOf 走査する。`]` の次が `(` でない場合は、その
// `]` より前の `[` はどれも一致しないため一括で読み飛ばす。
function stripMdLinks(text: string): string {
  let out = "";
  let i = 0;
  const n = text.length;
  while (i < n) {
    const open = text.indexOf("[", i);
    if (open === -1) break;
    const close = text.indexOf("]", open + 1);
    if (close === -1) break;
    if (text[close + 1] !== "(") {
      out += text.slice(i, close + 1);
      i = close + 1;
      continue;
    }
    const paren = text.indexOf(")", close + 2);
    if (paren === -1) break;
    const start = open > i && text[open - 1] === "!" ? open - 1 : open;
    out += text.slice(i, start);
    out += text.slice(open + 1, close);
    i = paren + 1;
  }
  return out + text.slice(i);
}

// 斜体 *...* の除去 (2026-12-13 連続スイープ: 二次式 ReDoS 対策)。
// 旧 /\*([^*]*[\p{L}][^*]*)\*/gu は閉じ * のない「*」+文字5万字で
// バックトラックが二次式になり数秒止まった (実測 2771ms)。
// 中身に * を含めない以上、閉じは次の * に限られるため indexOf 走査で
// 同じ意味を線形に再現する (中身に文字を含むものだけ外す。2*3 のような
// 式は残す)。旧 regex との一致は通常ケース24件 + 全数97,656件で確認済み。
function stripItalicStars(text: string): string {
  const parts: string[] = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    const open = text.indexOf("*", i);
    if (open === -1) break;
    const close = text.indexOf("*", open + 1);
    if (close === -1) break;
    const content = text.slice(open + 1, close);
    if (/[\p{L}]/u.test(content)) {
      parts.push(text.slice(i, open), content);
      i = close + 1;
    } else {
      // この * では一致しない。次に開きになり得るのは閉じ位置の * だけ
      // (中身に * は無い) なので、そこまでを素通しして再開する。
      parts.push(text.slice(i, close));
      i = close;
    }
  }
  parts.push(text.slice(i));
  return parts.join("");
}

// Wiki内部リンクの除去 (2026-12-14 Wiki品質改善)。[[slug|表示]] は
// 表示だけ、[[slug]] は slug だけ残し、有効な [[カテゴリ:名前]] は
// 消す。不正なものは描画と同じく素テキストのまま残す。内側に [ ] を
// 含めないため [[ の繰り返しでも線形に近い。
function stripWikiLinks(text: string): string {
  return text.replace(/\[\[([^\[\]\n]{1,200})\]\]/g, (whole, inner: string) => {
    const parsed = parseWikiInner(inner);
    if (!parsed) return whole;
    return parsed.kind === "category" ? "" : parsed.display;
  });
}

export function stripAiMarkdown(text: string): string {
  return stripItalicStars(
    stripMdLinks(
      stripWikiLinks(text)
        .replace(/```[a-zA-Z0-9_+-]*\n?/g, "")
        .replace(/```/g, "")
        .replace(/(\*\*|__)(.*?)\1/g, "$2")
        .replace(/~~(.*?)~~/g, "$1")
    )
  )
    // 斜体 _..._ (前後が空白・括弧・文頭/文末のものだけ。snake_case は残す)
    .replace(/(^|[\s(「『（])_([^_\n]+)_(?=$|[\s)。.！？!?,。、」』）])/g, "$1$2")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    // 2026-12-14 連続スイープ 0941 #19: 行頭の \s* は改行を跨いで
    // 走査するため、空白行の繰り返しで二次式になった。[ \t]* にして
    // 行内に閉じ込める (通常のインデントは空白・タブのみ)。
    .replace(/^[ \t]*>\s?/gm, "")
    .replace(/^[ \t]*([-*+]|\d+[.)])\s+/gm, "")
    .replace(/^[ \t]*(-{3,}|\*{3,}|_{3,})[ \t]*$/gm, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

// ---------- ブロック ----------

function isBlockStart(line: string, nextLine?: string): boolean {
  if (/^\{\{(infobox|gallery)\b/.test(line.trim())) return true;
  if (/^(#{1,6})\s+\S/.test(line)) return true;
  if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) return true;
  if (/^```/.test(line)) return true;
  if (/^\s*>/.test(line)) return true;
  if (/^(\s*)([-*+]|\d+[.)])\s+\S/.test(line)) return true;
  // 表の開始行(次行が区切り行のとき)
  if (/^\s*\|/.test(line) && nextLine !== undefined && isTableSeparatorLine(nextLine)) {
    return true;
  }
  return false;
}

// 表の区切りセル判定 (2026-12-14 連続スイープ 0941 #1)。
// 旧 isBlockStart の /^\s*\|?[\s:|-]*\|[\s:|-]*$/ は空白の取り合いで
// 二次式になり、細工した区切り行を保存した Wiki 記事で閲覧者全員の
// タブが数秒〜十数秒凍結した。| split + セルごとの線形検査に替え、
// parseTable のセル検査と共通化する。区切りとして不正な行 (空セル等)
// は parseTable でも弾かれるため、段落をそこで切らなくなるだけである。
function isTableSeparatorCell(cell: string): boolean {
  let i = 0;
  if (cell[i] === ":") i++;
  let dashes = 0;
  while (cell[i] === "-") {
    i++;
    dashes++;
  }
  if (cell[i] === ":") i++;
  return dashes >= 1 && i === cell.length;
}

function isTableSeparatorLine(line: string): boolean {
  if (!line.includes("|")) return false;
  const cells = splitTableRow(line);
  return cells !== null && cells.every(isTableSeparatorCell);
}

function splitTableRow(line: string): string[] | null {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|")) s = s.slice(0, -1);
  if (!s.trim()) return null;
  return s.split("|").map((c) => c.trim());
}

interface ParsedTable {
  node: ReactNode;
  next: number;
}

function parseTable(lines: string[], start: number, key: string): ParsedTable | null {
  const header = splitTableRow(lines[start]);
  const sep = splitTableRow(lines[start + 1]);
  if (!header || !sep || header.length !== sep.length) return null;
  if (!sep.every(isTableSeparatorCell)) return null;
  const aligns = sep.map((c) => {
    if (c.startsWith(":") && c.endsWith(":")) return "center";
    if (c.endsWith(":")) return "right";
    return "left";
  });
  const rows: string[][] = [];
  let i = start + 2;
  while (i < lines.length && /^\s*\|/.test(lines[i]) && lines[i].trim() !== "") {
    const cells = splitTableRow(lines[i]);
    if (cells) rows.push(cells);
    i++;
  }
  return {
    node: (
      <div key={key} className="overflow-x-auto my-2">
        <table className="text-xs border-collapse w-full">
          <thead>
            <tr>
              {header.map((h, hi) => (
                <th
                  key={hi}
                  style={{ textAlign: aligns[hi] }}
                  className="border border-app px-2 py-1 bg-tertiary text-left font-bold"
                >
                  {renderInlineNodes(parseInline(h), `${key}-h${hi}`)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, ri) => (
              <tr key={ri}>
                {row.map((cell, ci) => (
                  <td
                    key={ci}
                    style={{ textAlign: aligns[ci] ?? "left" }}
                    className="border border-app px-2 py-1 align-top"
                  >
                    {renderInlineNodes(parseInline(cell), `${key}-r${ri}c${ci}`)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    ),
    next: i,
  };
}

interface ListItem {
  text: string;
  nested?: ReactNode;
  // タスクリスト項目の場合のみ設定 (2026-12-11 wiki改善第1波)。
  // undefined = 通常の項目、true/false = [x]/[ ] のチェック状態。
  taskChecked?: boolean;
}

function parseList(
  lines: string[],
  start: number,
  baseIndent: number,
  ordered: boolean,
  keyPrefix: string,
  depth = 0
): { node: ReactNode; next: number } {
  const items: ListItem[] = [];
  let i = start;
  let key = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*$/.test(line)) break;
    const m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (!m) {
      // インデントされた継続行は直前の項目に追記する
      const indent = line.length - line.trimStart().length;
      if (items.length > 0 && indent > baseIndent && line.trim()) {
        items[items.length - 1].text += " " + line.trim();
        i++;
        continue;
      }
      break;
    }
    const indent = m[1].length;
    const isOrdered = /^\d/.test(m[2]);
    if (indent < baseIndent || isOrdered !== ordered) break;
    if (indent > baseIndent) {
      // ネストしたリストは直前の項目の子にする
      if (items.length === 0) break;
      // 2026-12-11 連続スイープ 1741 #6: 深さ上限を超えたネストは子リストに
      // せず、行テキストを直前の項目へ平文で追記する (再帰が深くならない)。
      if (depth + 1 >= MAX_LIST_DEPTH) {
        items[items.length - 1].text += " " + m[3];
        i++;
        continue;
      }
      const nested = parseList(lines, i, indent, isOrdered, `${keyPrefix}-n${key++}`, depth + 1);
      items[items.length - 1].nested = nested.node;
      i = nested.next;
      continue;
    }
    // タスクリスト `- [ ]` / `- [x]` / `- [X]` (2026-12-11 wiki改善第1波)。
    const taskMatch = /^\[([ xX])\]\s+(.*)$/.exec(m[3]);
    if (taskMatch) {
      items.push({ text: taskMatch[2], taskChecked: taskMatch[1] !== " " });
    } else {
      items.push({ text: m[3] });
    }
    i++;
  }
  const ListTag = ordered ? "ol" : "ul";
  const listClass = ordered ? "list-decimal pl-5 my-1.5 space-y-1" : "list-disc pl-5 my-1.5 space-y-1";
  return {
    node: (
      <ListTag key={keyPrefix} className={listClass}>
        {items.map((item, idx) => (
          <li
            key={idx}
            className="leading-6 break-words"
            style={item.taskChecked !== undefined ? { listStyleType: "none" } : undefined}
          >
            {item.taskChecked !== undefined && (
              <input
                type="checkbox"
                disabled
                readOnly
                checked={item.taskChecked}
                className="checkbox-custom"
                style={{ marginRight: 6, verticalAlign: "middle" }}
              />
            )}
            {renderInlineNodes(parseInline(item.text), `${keyPrefix}-i${idx}`)}
            {item.nested}
          </li>
        ))}
      </ListTag>
    ),
    next: i,
  };
}


// ---------- Wiki: インフォボックス / ギャラリー (2026-12-14 MediaWiki化) ----------
// {{infobox
// title=名前
// image=https://ik.imagekit.io/.../x.jpg
// caption=説明
// 生年月日=2000年1月1日
// 所属=...
// }}
// 画像を上に、プロフィール情報をその下に表で出す右寄せボックス。
// {{gallery
// https://.../a.jpg|説明
// https://.../b.jpg|説明
// }}
// 画像は isAllowedPostImageUrl を通ったものだけ描画する (通常画像と同じ)。
function parseWikiBlock(
  lines: string[],
  start: number,
  key: string
): { node: ReactNode; next: number } | null {
  const open = /^\{\{(infobox|gallery)\s*$/.exec(lines[start].trim());
  if (!open) return null;
  const kind = open[1];
  const body: string[] = [];
  let i = start + 1;
  while (i < lines.length && lines[i].trim() !== "}}") {
    body.push(lines[i]);
    i++;
    if (body.length > 200) break;
  }
  if (i >= lines.length) return null; // 閉じが無いものは通常段落として描く
  const next = i + 1;

  if (kind === "gallery") {
    const items: { src: string; caption: string }[] = [];
    for (const raw of body) {
      const line = raw.trim().replace(/^\|\s*/, "");
      if (!line) continue;
      const sep = line.indexOf("|");
      const src = (sep === -1 ? line : line.slice(0, sep)).trim();
      const caption = sep === -1 ? "" : line.slice(sep + 1).trim();
      if (isAllowedPostImageUrl(src, { requireImageExtension: true }) && articleImageCount < MAX_IMAGES_PER_ARTICLE) {
        articleImageCount++;
        items.push({ src, caption });
      }
    }
    if (items.length === 0) return { node: null, next };
    return {
      node: (
        <div
          key={key}
          className="clear-both my-3 grid grid-cols-2 gap-2 sm:grid-cols-3"
        >
          {items.map((it, idx) => (
            <figure key={idx} className="border border-app bg-secondary p-1.5">
              <img
                src={it.src}
                alt={it.caption}
                loading="lazy"
                className="aspect-[4/3] w-full object-cover"
              />
              {it.caption && (
                <figcaption className="pt-1 text-xs leading-snug text-secondary">
                  {renderInlineNodes(parseInline(it.caption), `${key}-g${idx}`)}
                </figcaption>
              )}
            </figure>
          ))}
        </div>
      ),
      next,
    };
  }

  // infobox
  let title = "";
  let image = "";
  let caption = "";
  const rows: { label: string; value: string }[] = [];
  for (const raw of body) {
    const line = raw.trim().replace(/^\|\s*/, "");
    if (!line) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const label = line.slice(0, eq).trim().slice(0, 60);
    const value = line.slice(eq + 1).trim().slice(0, 500);
    if (!label || !value) continue;
    if (label === "title") { title = value; continue; }
    if (label === "image" || label === "画像") { image = value; continue; }
    if (label === "caption" || label === "説明") { caption = value; continue; }
    if (rows.length < 40) rows.push({ label, value });
  }
  const showImage =
    image && isAllowedPostImageUrl(image, { requireImageExtension: true }) && articleImageCount < MAX_IMAGES_PER_ARTICLE;
  if (showImage) articleImageCount++;
  if (!title && !showImage && rows.length === 0) return { node: null, next };
  return {
    node: (
      <aside
        key={key}
        className="mb-3 w-full border border-app bg-secondary text-sm sm:float-right sm:ml-4 sm:w-[300px] sm:max-w-[46%] sm:clear-right"
      >
        {title && (
          <div className="bg-tertiary px-3 py-2 text-center text-base font-bold break-words">
            {renderInlineNodes(parseInline(title), `${key}-t`)}
          </div>
        )}
        {showImage && (
          <figure className="p-1.5">
            <img src={image} alt={caption || title} loading="lazy" className="w-full" />
            {caption && (
              <figcaption className="pt-1 text-center text-xs leading-snug text-secondary">
                {renderInlineNodes(parseInline(caption), `${key}-c`)}
              </figcaption>
            )}
          </figure>
        )}
        {rows.length > 0 && (
          <dl>
            {rows.map((row, idx) => (
              <div
                key={idx}
                className="flex gap-2 border-t border-app px-3 py-1.5"
              >
                <dt className="w-24 shrink-0 font-bold break-words">{row.label}</dt>
                <dd className="min-w-0 flex-1 break-words">
                  {renderInlineNodes(parseInline(row.value), `${key}-r${idx}`)}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </aside>
    ),
    next,
  };
}

// AI回答のMarkdown文字列をReact要素に変換する。
// depth は引用の再帰深さ (外部からは指定しない。既定 0)。
export function renderAiMarkdown(content: string, depth = 0): ReactNode {
  const rawLines = content
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.replace(/^\t/, "  "));
  // 記事単位の状態はトップレベル呼び出しで初期化する (2026-12-11 wiki改善第1波)。
  // 脚注定義行はここで抜き出し、本文の段落として描画しない。
  let lines = rawLines;
  if (depth === 0) {
    articleImageCount = 0;
    articleFootnoteDefs = new Map();
    articleHeadingState = { used: new Map(), seq: 0 };
    const extracted = extractFootnoteDefs(rawLines);
    lines = extracted.lines;
    articleFootnoteDefs = extracted.defs;
  }
  const blocks: ReactNode[] = [];
  let i = 0;
  let key = 0;
  const nextKey = () => `md-${key++}`;
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*$/.test(line)) {
      i++;
      continue;
    }
    const wikiBlock = parseWikiBlock(lines, i, nextKey());
    if (wikiBlock) {
      if (wikiBlock.node) blocks.push(wikiBlock.node);
      i = wikiBlock.next;
      continue;
    }
    const heading = parseHeadingLine(line);
    if (heading) {
      const level = heading.level;
      // 見出し id は extractMarkdownHeadings と同じ規則で採番する
      // (2026-12-11 wiki改善第1波: 目次用)。
      const id = nextHeadingId(stripAiMarkdown(heading.text), articleHeadingState);
      const children = renderInlineNodes(parseInline(heading.text), nextKey());
      // 見出しは clear しない: infobox (float-right) の横に本文・見出しが回り込むのが
      // MediaWiki の普通の形。clear-both だと短い導入文の後の見出しが枠の下まで落ち、
      // 枠の横が大きな空白になる (2026-12-14 ユーザー指摘)。overflow-hidden で
      // 見出しボックス自体を枠の横幅に収め、下線が枠の下に潜らないようにする。
      if (level === 1) {
        blocks.push(
          <h1 key={nextKey()} id={id} className="text-xl font-bold mt-3 mb-1.5 leading-6 overflow-hidden">
            {children}
          </h1>
        );
      } else if (level === 2) {
        blocks.push(
          <h2
            key={nextKey()}
            id={id}
            className="text-lg font-bold mt-4 mb-1.5 leading-6 border-b border-app pb-1 overflow-hidden"
          >
            {children}
          </h2>
        );
      } else if (level === 3) {
        blocks.push(
          <h3 key={nextKey()} id={id} className="text-base font-bold mt-2 mb-1 leading-6">
            {children}
          </h3>
        );
      } else if (level === 4) {
        blocks.push(
          <h4 key={nextKey()} id={id} className="text-sm font-bold mt-2 mb-1 leading-6">
            {children}
          </h4>
        );
      } else if (level === 5) {
        blocks.push(
          <h5 key={nextKey()} id={id} className="text-sm font-semibold mt-2 mb-1 leading-6">
            {children}
          </h5>
        );
      } else {
        blocks.push(
          <h6
            key={nextKey()}
            id={id}
            className="text-xs font-bold mt-2 mb-1 leading-6 text-secondary"
          >
            {children}
          </h6>
        );
      }
      i++;
      continue;
    }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      blocks.push(<hr key={nextKey()} className="border-app my-3" />);
      i++;
      continue;
    }
    // フェンス付きコード(通常はparseContentが先に抜くが、念のため)
    if (/^```/.test(line)) {
      const buf: string[] = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) {
        buf.push(lines[i]);
        i++;
      }
      i++;
      blocks.push(
        <pre
          key={nextKey()}
          className="p-2.5 text-xs overflow-x-auto max-h-72 rounded-lg border border-app bg-primary/40 my-1.5"
        >
          <code>{buf.join("\n")}</code>
        </pre>
      );
      continue;
    }
    // 表
    if (/^\s*\|/.test(line) && i + 1 < lines.length) {
      const table = parseTable(lines, i, nextKey());
      if (table) {
        blocks.push(table.node);
        i = table.next;
        continue;
      }
    }
    // 引用 (深さ制限あり: 2026-12-09 1741 #1。MAX_QUOTE_DEPTH を超えた
    // 深さは再帰せず、">" を剥がした残りを段落として平文で描く)。
    if (/^\s*>/.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) {
        buf.push(lines[i].replace(/^\s*>\s?/, ""));
        i++;
      }
      const inner = buf.join("\n");
      blocks.push(
        <blockquote
          key={nextKey()}
          className="border-l-2 border-accent/60 pl-3 my-1.5 text-muted"
        >
          {depth + 1 >= MAX_QUOTE_DEPTH ? (
            <p className="my-1.5 leading-6 break-words">
              {renderInlineNodes(parseInline(inner.replace(/\n/g, " ")), nextKey())}
            </p>
          ) : (
            renderAiMarkdown(inner, depth + 1)
          )}
        </blockquote>
      );
      continue;
    }
    // リスト
    const listMatch = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (listMatch) {
      const parsed = parseList(lines, i, listMatch[1].length, /^\d/.test(listMatch[2]), nextKey());
      blocks.push(parsed.node);
      i = parsed.next;
      continue;
    }
    // 段落(ブロック開始行までを集め、行ごとに改行する)
    const buf: string[] = [line];
    i++;
    while (
      i < lines.length &&
      !/^\s*$/.test(lines[i]) &&
      !isBlockStart(lines[i], lines[i + 1])
    ) {
      buf.push(lines[i]);
      i++;
    }
    blocks.push(
      <p key={nextKey()} className="my-1.5 leading-6 break-words">
        {buf.map((l, li) => (
          <React.Fragment key={li}>
            {li > 0 && <br />}
            {renderInlineNodes(parseInline(l), `${nextKey()}-${li}`)}
          </React.Fragment>
        ))}
      </p>
    );
  }
  // 脚注一覧 (2026-12-11 wiki改善第1波)。定義順に記事末尾へ集める。
  if (depth === 0 && articleFootnoteDefs.size > 0) {
    blocks.push(
      <div key={nextKey()} className="mt-4 border-t border-app pt-2 text-xs">
        <ol className="list-none space-y-1">
          {[...articleFootnoteDefs.entries()].map(([label, defText]) => (
            <li key={label} id={`fn-${label}`} className="break-words">
              <span className="font-bold">[{label}] </span>
              {renderInlineNodes(parseInline(defText), `${nextKey()}-fn-${label}`)}
            </li>
          ))}
        </ol>
      </div>
    );
  }
  return <>{blocks}</>;
}
