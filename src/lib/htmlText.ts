// 外部ページの HTML からメタ情報・本文テキストを抜くための線形スキャナ。
//
// 2026-12-12 連続スイープ 17:41 #1・#2 (ReDoS) 対策:
// 従来の正規表現 (<meta[^>]+...content=... / <script[\s\S]*?</script> 等) は
// 閉じタグの無い細工ページで二次式に爆発し、攻撃者ページへのリンク1つで
// サーバー全体 (Next + Socket.IO 同一プロセス) が長時間止まった。
// ここでは正規表現のバックトラックに頼らず、位置を前進させるだけの
// 一方向走査で同じ抽出を行う (入力長に対して線形時間)。
// このモジュールは依存を持たない (循環 import 回避)。

// ASCII の大文字小文字を区別しない部分文字列検索。needle は小文字で渡すこと。
// 一致しなければ -1。呼び出し側が from を単調に前進させる限り全体で線形。
function indexOfAsciiCI(haystack: string, needle: string, from: number): number {
  const n = needle.length;
  const last = haystack.length - n;
  for (let i = Math.max(0, from); i <= last; i++) {
    let j = 0;
    while (j < n) {
      const c = haystack.charCodeAt(i + j);
      const want = needle.charCodeAt(j);
      if (c !== want && !(c >= 65 && c <= 90 && c + 32 === want)) break;
      j++;
    }
    if (j === n) return i;
  }
  return -1;
}

function matchesAsciiCIAt(haystack: string, pos: number, needle: string): boolean {
  if (pos + needle.length > haystack.length) return false;
  for (let j = 0; j < needle.length; j++) {
    const c = haystack.charCodeAt(pos + j);
    const want = needle.charCodeAt(j);
    if (c !== want && !(c >= 65 && c <= 90 && c + 32 === want)) return false;
  }
  return true;
}

function isSpace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f";
}

// <meta> タグを線形走査し、property/name の値 (小文字化) → content の値 を返す。
// - 探索は先頭 maxScan 文字まで (OGP メタは通常 <head> 内にある)。
// - 属性順序はどちらでも可。ただし従来仕様に合わせ、property/name が
//   content より前に書かれたタグを、content が先のタグより優先する
//   (同種同士は先に現れたものが勝つ)。
// - 引用符はシングル/ダブル両対応。属性値内の ">" は引用符内として扱う。
//   引用符なしの値と "=" 前後の空白も許容する (従来より広く拾う)。
// - content が空 (空白のみ) のタグは無かったものとして後続タグに譲る。
// 値は生のまま返す (trim / エンティティ復号は呼び出し側)。
export function parseMetaContents(html: string, maxScan = 64 * 1024): Map<string, string> {
  const head = html.length > maxScan ? html.slice(0, maxScan) : html;
  const len = head.length;
  const keyFirst = new Map<string, string>();
  const contentFirst = new Map<string, string>();
  let pos = 0;
  while (pos < len) {
    const lt = indexOfAsciiCI(head, "<meta", pos);
    if (lt === -1) break;
    const after = lt + 5;
    const boundary = head[after];
    if (boundary !== undefined && !isSpace(boundary) && boundary !== "/" && boundary !== ">") {
      // <metadata> のような別タグは対象外。
      pos = after;
      continue;
    }
    // タグ内の属性を1つずつ読む。i は前進のみ。
    const attrs = new Map<string, { value: string; index: number }>();
    let i = after;
    let attrIndex = 0;
    while (i < len) {
      while (i < len && (isSpace(head[i]) || head[i] === "/")) i++;
      if (i >= len) break;
      if (head[i] === ">") {
        i++;
        break;
      }
      const nameStart = i;
      while (i < len && !isSpace(head[i]) && head[i] !== "=" && head[i] !== ">" && head[i] !== "/") i++;
      const name = head.slice(nameStart, i).toLowerCase();
      while (i < len && isSpace(head[i])) i++;
      let value = "";
      if (head[i] === "=") {
        i++;
        while (i < len && isSpace(head[i])) i++;
        const quote = head[i];
        if (quote === '"' || quote === "'") {
          i++;
          const valueStart = i;
          const valueEnd = head.indexOf(quote, i);
          if (valueEnd === -1) {
            value = head.slice(valueStart);
            i = len;
          } else {
            value = head.slice(valueStart, valueEnd);
            i = valueEnd + 1;
          }
        } else {
          const valueStart = i;
          while (i < len && !isSpace(head[i]) && head[i] !== ">") i++;
          value = head.slice(valueStart, i);
        }
      }
      if (name && !attrs.has(name)) attrs.set(name, { value, index: attrIndex });
      attrIndex++;
    }
    pos = Math.max(i, after);
    const content = attrs.get("content");
    if (content && content.value.trim()) {
      for (const keyName of ["property", "name"]) {
        const keyAttr = attrs.get(keyName);
        if (!keyAttr) continue;
        const key = keyAttr.value.trim().toLowerCase();
        if (!key) continue;
        const map = keyAttr.index < content.index ? keyFirst : contentFirst;
        if (!map.has(key)) map.set(key, content.value);
      }
    }
  }
  const result = new Map(contentFirst);
  for (const [key, value] of keyFirst) result.set(key, value);
  return result;
}

// <title>...</title> の中身 (生テキスト) を返す。無ければ null。
// 従来の /<title[^>]*>([\s\S]*?)<\/title>/i と同じく、最初の <title から
// 最初の ">" の次を本文開始とし、最初の </title> までを中身とする。
export function extractTitleInner(html: string): string | null {
  const lt = indexOfAsciiCI(html, "<title", 0);
  if (lt === -1) return null;
  const gt = html.indexOf(">", lt + 6);
  if (gt === -1) return null;
  const close = indexOfAsciiCI(html, "</title>", gt + 1);
  if (close === -1) return null;
  return html.slice(gt + 1, close);
}

// OGP 用タイトル: 従来の /<title[^>]*>([^<]*)<\/title>/i 相当。
// 中身に "<" を含むものはタイトルとして扱わず、次の <title> を探す。
// 探索は先頭 maxScan 文字まで。trim 済み、空なら null。
// エンティティ復号はしない (従来仕様)。
export function extractPlainTitle(html: string, maxScan = 64 * 1024): string | null {
  const head = html.length > maxScan ? html.slice(0, maxScan) : html;
  let pos = 0;
  while (pos < head.length) {
    const lt = indexOfAsciiCI(head, "<title", pos);
    if (lt === -1) return null;
    const gt = head.indexOf(">", lt + 6);
    if (gt === -1) return null;
    const nextLt = head.indexOf("<", gt + 1);
    if (nextLt === -1) return null;
    if (matchesAsciiCIAt(head, nextLt, "</title>")) {
      return head.slice(gt + 1, nextLt).trim() || null;
    }
    pos = nextLt;
  }
  return null;
}

export interface StripHtmlOptions {
  // <noscript>...</noscript> も中身ごと除去する (aiRichContext の従来仕様)。
  noscript?: boolean;
  // <!-- ... --> コメントを除去する (aiTools の従来仕様)。
  comments?: boolean;
  // &quot; / &#39; も復号する (aiTools の従来仕様)。
  quotEntities?: boolean;
  // &nbsp; 等を大文字小文字区別なく復号する (aiRichContext の従来仕様。
  // aiTools は小文字のみ復号していた)。
  caseInsensitiveEntities?: boolean;
  // 改行を残し、空白・タブの連続と空行だけを正規化する (aiTools の従来仕様)。
  // false なら全空白を単一スペースに潰す (aiRichContext の従来仕様)。
  preserveNewlines?: boolean;
}

// script/style (と任意で noscript/コメント) を中身ごと除去し、残りのタグを
// スペースに置き換えてテキスト化する。線形走査のみで正規表現の
// バックトラックを使わない。閉じタグの無い script 等は通常タグとして
// 開きタグだけ除去し、中身はテキストとして残す (従来の正規表現と同じ)。
export function stripHtmlToText(html: string, options: StripHtmlOptions = {}): string {
  const rawTextTags = ["script", "style", ...(options.noscript ? ["noscript"] : [])];
  // 閉じタグが残り全体に無いと分かった要素は二度と探さない
  // (未閉鎖タグの繰り返しで二次式になるのを防ぐ)。
  const closeAbsent = new Set<string>();
  const parts: string[] = [];
  const len = html.length;
  let i = 0;
  while (i < len) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      parts.push(html.slice(i));
      break;
    }
    if (lt > i) parts.push(html.slice(i, lt));

    let consumed = false;
    if (options.comments && html.startsWith("<!--", lt) && !closeAbsent.has("!--")) {
      const close = html.indexOf("-->", lt + 4);
      if (close === -1) {
        closeAbsent.add("!--");
      } else {
        parts.push(" ");
        i = close + 3;
        consumed = true;
      }
    }
    if (!consumed) {
      for (const tag of rawTextTags) {
        if (closeAbsent.has(tag)) continue;
        if (!matchesAsciiCIAt(html, lt + 1, tag)) continue;
        const closeTag = `</${tag}>`;
        const close = indexOfAsciiCI(html, closeTag, lt + 1 + tag.length);
        if (close === -1) {
          closeAbsent.add(tag);
          break;
        }
        parts.push(" ");
        i = close + closeTag.length;
        consumed = true;
        break;
      }
    }
    if (consumed) continue;

    // 通常タグ: "<" から次の ">" までをスペースに置き換える。
    // "<>" や ">" の無い "<..." はタグではないので文字として残す
    // (従来の /<[^>]+>/ と同じ)。
    const gt = html.indexOf(">", lt + 1);
    if (gt === -1) {
      parts.push(html.slice(lt));
      break;
    }
    if (gt === lt + 1) {
      parts.push("<");
      i = lt + 1;
      continue;
    }
    parts.push(" ");
    i = gt + 1;
  }

  const entityFlags = options.caseInsensitiveEntities ? "gi" : "g";
  let text = parts
    .join("")
    .replace(new RegExp("&nbsp;", entityFlags), " ")
    .replace(new RegExp("&amp;", entityFlags), "&")
    .replace(new RegExp("&lt;", entityFlags), "<")
    .replace(new RegExp("&gt;", entityFlags), ">");
  if (options.quotEntities) {
    text = text.replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  }
  if (options.preserveNewlines) {
    return text
      .replace(/[ \t]+/g, " ")
      .replace(/\n\s*\n+/g, "\n")
      .trim();
  }
  return text.replace(/\s+/g, " ").trim();
}
