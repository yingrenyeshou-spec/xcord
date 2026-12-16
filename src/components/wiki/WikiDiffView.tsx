// Wiki 差分表示 (行単位 + 変更行ペアの文字単位ハイライト)。
// 履歴モーダルと編集競合パネルで共用する。長い共通部分は折りたたむ。
"use client";
import { diffInline, diffLines, type DiffLine } from "@/lib/wikiDiff";

type Row =
  | { kind: "same"; text: string }
  | { kind: "fold"; count: number }
  | { kind: "del" | "add"; text: string; mark?: [string, string, string] };

function buildRows(lines: DiffLine[], context: number): Row[] {
  // del の連続の直後に同数の add が続くなら、行ごとに対応づけて文字単位で強調する。
  const rows: Row[] = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (l.type === "same") {
      let j = i;
      while (j < lines.length && lines[j].type === "same") j++;
      const run = lines.slice(i, j);
      const atStart = i === 0;
      const atEnd = j === lines.length;
      const head = atStart ? 0 : context;
      const tail = atEnd ? 0 : context;
      if (run.length > head + tail + 1) {
        run.slice(0, head).forEach((r) => rows.push({ kind: "same", text: r.text }));
        rows.push({ kind: "fold", count: run.length - head - tail });
        run.slice(run.length - tail).forEach((r) => rows.push({ kind: "same", text: r.text }));
      } else {
        run.forEach((r) => rows.push({ kind: "same", text: r.text }));
      }
      i = j;
      continue;
    }
    let d = i;
    while (d < lines.length && lines[d].type === "del") d++;
    let a = d;
    while (a < lines.length && lines[a].type === "add") a++;
    const dels = lines.slice(i, d);
    const adds = lines.slice(d, a);
    const paired = dels.length > 0 && dels.length === adds.length;
    dels.forEach((x, k) => {
      const m = paired ? diffInline(x.text, adds[k].text) : null;
      rows.push({ kind: "del", text: x.text, mark: m ? [m.pre, m.oldMid, m.suf] : undefined });
    });
    adds.forEach((x, k) => {
      const m = paired ? diffInline(dels[k].text, x.text) : null;
      rows.push({ kind: "add", text: x.text, mark: m ? [m.pre, m.newMid, m.suf] : undefined });
    });
    i = a > i ? a : i + 1;
  }
  return rows;
}

export default function WikiDiffView({
  oldText,
  newText,
  context = 3,
}: {
  oldText: string;
  newText: string;
  context?: number;
}) {
  const lines = diffLines(oldText, newText);
  if (!lines.some((l) => l.type !== "same")) {
    return <p className="text-sm text-muted">変更はありません</p>;
  }
  const rows = buildRows(lines, context);
  return (
    <div className="font-mono text-xs leading-relaxed" role="table" aria-label="差分">
      {rows.map((r, idx) => {
        if (r.kind === "fold") {
          return (
            <div key={idx} className="px-2 py-0.5 text-xs text-muted">
              … {r.count}行省略
            </div>
          );
        }
        if (r.kind === "same") {
          return (
            <div key={idx} className="px-2 py-0.5 whitespace-pre-wrap break-words text-muted">
              {"  "}
              {r.text || " "}
            </div>
          );
        }
        const isAdd = r.kind === "add";
        return (
          <div
            key={idx}
            className={`px-2 py-0.5 whitespace-pre-wrap break-words ${
              isAdd ? "bg-green-500/10 text-ok" : "bg-red-500/10 text-error"
            }`}
          >
            <span aria-label={isAdd ? "追加" : "削除"}>{isAdd ? "+ " : "− "}</span>
            {r.mark ? (
              <>
                {r.mark[0]}
                <mark
                  className={`rounded-sm px-0.5 font-bold text-inherit ${
                    isAdd ? "bg-green-500/30" : "bg-red-500/30 line-through"
                  }`}
                >
                  {r.mark[1] || "↵"}
                </mark>
                {r.mark[2]}
              </>
            ) : (
              r.text || " "
            )}
          </div>
        );
      })}
    </div>
  );
}
