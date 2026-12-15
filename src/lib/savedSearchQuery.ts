// 2026-12-15 連続スイープ 0741 #22: 保存済み検索の正規化。
// 引用符 ("..." / '...') の外の空白だけを半角スペース1つに圧縮し、
// 引用符内の空白は保持する。従来は全体を圧縮していたため
// `"a  b"` が `"a b"` に化けてフレーズ検索の意味が変わり、保存済み
// 判定でも同一視されて保存ボタン自体が出なかった。
// サーバー (me/saved-searches) と探索ページの保存済み判定で共有する。
export function normalizeSavedSearchQuery(input: string): string {
  const s = input.trim().toLowerCase();
  let out = "";
  let inDouble = false;
  let inSingle = false;
  let pendingSpace = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '"' && !inSingle) {
      if (pendingSpace && out) out += " ";
      pendingSpace = false;
      inDouble = !inDouble;
      out += ch;
      continue;
    }
    if (ch === "'" && !inDouble) {
      // シングルクォートは語境界にあるときだけフレーズの区切りとみなす
      // (don't のような語中のアポストロフィで開かない。posts 検索の
      // フレーズ抽出と同じ境界条件)。
      const prev = i === 0 ? "" : s[i - 1];
      const next = i + 1 >= s.length ? "" : s[i + 1];
      const isBoundary = inSingle
        ? next === "" || /\s/.test(next)
        : prev === "" || /\s/.test(prev);
      if (isBoundary) {
        if (pendingSpace && out) out += " ";
        pendingSpace = false;
        inSingle = !inSingle;
        out += ch;
        continue;
      }
    }
    if (/\s/.test(ch) && !inDouble && !inSingle) {
      pendingSpace = true;
      continue;
    }
    if (pendingSpace && out) out += " ";
    pendingSpace = false;
    out += ch;
  }
  return out;
}
