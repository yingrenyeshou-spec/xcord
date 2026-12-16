// Wiki 履歴の行単位 diff (LCS ベース)。
// 履歴モーダルの「差分」タブで使う。行数が多い場合でも
// 共通 prefix / suffix を先に除き、中間部が大きすぎる場合は
// LCS を諦めて全行 del/add に落とす (計算量の爆発を防ぐ)。
export type DiffLine = { type: "same" | "add" | "del"; text: string };

const MAX_LCS_CELLS = 250_000;

function diffMiddle(a: string[], b: string[]): DiffLine[] {
  if (a.length === 0) return b.map((text) => ({ type: "add" as const, text }));
  if (b.length === 0) return a.map((text) => ({ type: "del" as const, text }));
  if (a.length * b.length > MAX_LCS_CELLS) {
    return [
      ...a.map((text) => ({ type: "del" as const, text })),
      ...b.map((text) => ({ type: "add" as const, text })),
    ];
  }
  const n = a.length;
  const m = b.length;
  // dp[i][j] = a[i..] と b[j..] の LCS 長。Uint32Array の行で持つ。
  const dp: Uint32Array[] = [];
  for (let i = 0; i <= n; i++) dp.push(new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ type: "same", text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ type: "del", text: a[i] });
      i++;
    } else {
      out.push({ type: "add", text: b[j] });
      j++;
    }
  }
  while (i < n) {
    out.push({ type: "del", text: a[i] });
    i++;
  }
  while (j < m) {
    out.push({ type: "add", text: b[j] });
    j++;
  }
  return out;
}

export function diffLines(oldText: string, newText: string): DiffLine[] {
  const a = oldText.replace(/\r\n?/g, "\n").split("\n");
  const b = newText.replace(/\r\n?/g, "\n").split("\n");
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (
    suf < a.length - pre &&
    suf < b.length - pre &&
    a[a.length - 1 - suf] === b[b.length - 1 - suf]
  ) {
    suf++;
  }
  const out: DiffLine[] = [];
  for (let i = 0; i < pre; i++) out.push({ type: "same", text: a[i] });
  out.push(...diffMiddle(a.slice(pre, a.length - suf), b.slice(pre, b.length - suf)));
  for (let i = a.length - suf; i < a.length; i++) out.push({ type: "same", text: a[i] });
  return out;
}

/**
 * 1行内の変更箇所を共通の前後を除いて求める (日本語は単語区切りが無いため
 * 文字単位の prefix / suffix 方式)。行ペアの強調表示用。
 */
export function diffInline(
  oldLine: string,
  newLine: string,
): { pre: string; oldMid: string; newMid: string; suf: string } {
  let pre = 0;
  while (pre < oldLine.length && pre < newLine.length && oldLine[pre] === newLine[pre]) pre++;
  // サロゲートペアを割らない
  if (pre > 0 && /[\ud800-\udbff]/.test(oldLine[pre - 1])) pre--;
  let suf = 0;
  while (
    suf < oldLine.length - pre &&
    suf < newLine.length - pre &&
    oldLine[oldLine.length - 1 - suf] === newLine[newLine.length - 1 - suf]
  ) {
    suf++;
  }
  if (suf > 0 && /[\udc00-\udfff]/.test(oldLine[oldLine.length - suf])) suf--;
  return {
    pre: oldLine.slice(0, pre),
    oldMid: oldLine.slice(pre, oldLine.length - suf),
    newMid: newLine.slice(pre, newLine.length - suf),
    suf: oldLine.slice(oldLine.length - suf),
  };
}

type Hunk = { s: number; e: number; lines: string[] };

/** base から見た変更箇所 (base の [s, e) を lines に置き換える) の一覧。 */
function toHunks(base: string[], other: string[]): Hunk[] {
  const diff = diffLines(base.join("\n"), other.join("\n"));
  const hunks: Hunk[] = [];
  let baseIdx = 0;
  let cur: Hunk | null = null;
  for (const d of diff) {
    if (d.type === "same") {
      if (cur) {
        hunks.push(cur);
        cur = null;
      }
      baseIdx++;
    } else {
      if (!cur) cur = { s: baseIdx, e: baseIdx, lines: [] };
      if (d.type === "del") {
        baseIdx++;
        cur.e = baseIdx;
      } else {
        cur.lines.push(d.text);
      }
    }
  }
  if (cur) hunks.push(cur);
  return hunks;
}

/**
 * 行単位の3-wayマージ。base (自分が編集を始めた版) に対して mine (自分の編集) と
 * theirs (他の人が保存した最新版) の変更が重ならなければ自動で統合する。
 * 同じ箇所を別々に変えていた場合は ok: false (呼び出し側が手動解決を促す)。
 */
export function mergeThreeWay(
  base: string,
  mine: string,
  theirs: string,
): { ok: true; text: string } | { ok: false } {
  const norm = (t: string) => t.replace(/\r\n?/g, "\n");
  base = norm(base);
  mine = norm(mine);
  theirs = norm(theirs);
  if (mine === theirs) return { ok: true, text: mine };
  if (mine === base) return { ok: true, text: theirs };
  if (theirs === base) return { ok: true, text: mine };
  const b = base.split("\n");
  const ha = toHunks(b, mine.split("\n"));
  const hb = toHunks(b, theirs.split("\n"));
  const out: string[] = [];
  let pos = 0;
  let i = 0;
  let j = 0;
  const emitUntil = (idx: number) => {
    for (; pos < idx; pos++) out.push(b[pos]);
  };
  while (i < ha.length || j < hb.length) {
    const a = ha[i];
    const t = hb[j];
    if (a && t) {
      const overlap = (a.s < t.e && t.s < a.e) || a.s === t.s;
      if (overlap) {
        const same = a.s === t.s && a.e === t.e && a.lines.join("\n") === t.lines.join("\n");
        if (!same) return { ok: false };
        emitUntil(a.s);
        out.push(...a.lines);
        pos = a.e;
        i++;
        j++;
        continue;
      }
    }
    const takeA = a && (!t || a.s < t.s);
    const h = (takeA ? a : t) as Hunk;
    emitUntil(h.s);
    out.push(...h.lines);
    pos = h.e;
    if (takeA) i++;
    else j++;
  }
  emitUntil(b.length);
  return { ok: true, text: out.join("\n") };
}
