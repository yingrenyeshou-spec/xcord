// Xcord AI Studio: AI回答のMarkdownを安全に描画する軽量レンダラー。
// 2026-11-25 サポートチケット cmwvjc6wz: AIは **太字** などのMarkdownで
// 返してくるのに、AiStudioChat.tsx は素テキストで表示していたため
// 「**」がそのまま見えていた。ここで描画する。
// dangerouslySetInnerHTML は使わない(React要素だけを返すため、AI出力中の
// <script> や javascript: リンクが実行される心配がない)。
// 対応: 見出し(#-###)・太字・斜体・打ち消し・インラインコード・リンク・
// 箇条書き・番号付きリスト(ネスト可)・引用・水平線・表・段落内改行。
import type { ReactNode } from "react";
import React from "react";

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
  | { kind: "link"; text: string; href: string };

// リストのネスト深さ上限 (2026-12-11 連続スイープ 1741 #6)。
// parseList はインデントが深くなるたび再帰するため、深いネストの箇条書きで
// RangeError (Maximum call stack size exceeded) になり記事全体が描画不能に
// なる。引用の MAX_QUOTE_DEPTH と同じ 10段で打ち切り、それより深い項目は
// 親の項目へ平文で追記する。
const MAX_LIST_DEPTH = 10;

const MAX_LINK_LENGTH = 2048;

function isSafeLink(href: string): boolean {
  const h = href.trim();
  if (!h || h.length > MAX_LINK_LENGTH) return false;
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

function parseInline(text: string): InlineNode[] {
  const nodes: InlineNode[] = [];
  let i = 0;
  let buf = "";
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
    // リンク [text](url)
    if (text[i] === "[") {
      const closeBracket = text.indexOf("]", i + 1);
      if (closeBracket > i + 1 && text[closeBracket + 1] === "(") {
        const closeParen = text.indexOf(")", closeBracket + 2);
        if (closeParen > closeBracket + 2) {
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
      const m = /^https?:\/\/[^\s<>"')\]]+/.exec(text.slice(i));
      if (m) {
        let url = m[0].replace(/[.,;:!?」』）]+$/, "");
        if (!url.includes("(")) url = url.replace(/\)+$/, "");
        if (url.length > 10 && isSafeLink(url)) {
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
export function stripAiMarkdown(text: string): string {
  return text
    .replace(/```[a-zA-Z0-9_+-]*\n?/g, "")
    .replace(/```/g, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/~~(.*?)~~/g, "$1")
    // 斜体 *...* (中身に文字を含むものだけ。2*3 のような式は残す)
    .replace(/\*([^*]*[\p{L}][^*]*)\*/gu, "$1")
    // 斜体 _..._ (前後が空白・括弧・文頭/文末のものだけ。snake_case は残す)
    .replace(/(^|[\s(「『（])_([^_\n]+)_(?=$|[\s)。.！？!?,。、」』）])/g, "$1$2")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/^#{1,3}\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/^\s*([-*+]|\d+[.)])\s+/gm, "")
    .replace(/^\s*(-{3,}|\*{3,}|_{3,})\s*$/gm, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

// ---------- ブロック ----------

function isBlockStart(line: string, nextLine?: string): boolean {
  if (/^(#{1,3})\s+\S/.test(line)) return true;
  if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) return true;
  if (/^```/.test(line)) return true;
  if (/^\s*>/.test(line)) return true;
  if (/^(\s*)([-*+]|\d+[.)])\s+\S/.test(line)) return true;
  // 表の開始行(次行が区切り行のとき)
  if (
    /^\s*\|/.test(line) &&
    nextLine !== undefined &&
    /^\s*\|?[\s:|-]*\|[\s:|-]*$/.test(nextLine) &&
    nextLine.includes("-")
  ) {
    return true;
  }
  return false;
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
  if (!sep.every((c) => /^:?-{1,}:?$/.test(c))) return null;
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
    items.push({ text: m[3] });
    i++;
  }
  const ListTag = ordered ? "ol" : "ul";
  const listClass = ordered ? "list-decimal pl-5 my-1.5 space-y-1" : "list-disc pl-5 my-1.5 space-y-1";
  return {
    node: (
      <ListTag key={keyPrefix} className={listClass}>
        {items.map((item, idx) => (
          <li key={idx} className="leading-7 break-words">
            {renderInlineNodes(parseInline(item.text), `${keyPrefix}-i${idx}`)}
            {item.nested}
          </li>
        ))}
      </ListTag>
    ),
    next: i,
  };
}

// AI回答のMarkdown文字列をReact要素に変換する。
// depth は引用の再帰深さ (外部からは指定しない。既定 0)。
export function renderAiMarkdown(content: string, depth = 0): ReactNode {
  const lines = content
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.replace(/^\t/, "  "));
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
    const heading = /^(#{1,3})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      const children = renderInlineNodes(parseInline(heading[2]), nextKey());
      if (level === 1) {
        blocks.push(
          <h1 key={nextKey()} className="text-lg font-bold mt-3 mb-1.5 leading-7">
            {children}
          </h1>
        );
      } else if (level === 2) {
        blocks.push(
          <h2 key={nextKey()} className="text-base font-bold mt-3 mb-1 leading-7">
            {children}
          </h2>
        );
      } else {
        blocks.push(
          <h3 key={nextKey()} className="text-sm font-bold mt-2 mb-1 leading-6">
            {children}
          </h3>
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
            <p className="my-1.5 leading-7 break-words">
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
      <p key={nextKey()} className="my-1.5 leading-7 break-words">
        {buf.map((l, li) => (
          <React.Fragment key={li}>
            {li > 0 && <br />}
            {renderInlineNodes(parseInline(l), `${nextKey()}-${li}`)}
          </React.Fragment>
        ))}
      </p>
    );
  }
  return <>{blocks}</>;
}
