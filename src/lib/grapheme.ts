// 2026-12-13 連続スイープ 1941 #32: 文字数クランプを書記素単位にする。
// 従来の UTF-16 slice は上限境界で絵文字 (サロゲートペア・ZWJ 連結・
// 肌色修飾子) を割り、高サロゲート単独の壊れた文字列を残していた。
// 上限自体はサーバー (zod max) と同じ UTF-16 コードユニット数で数え、
// 境界にかかる書記素は丸ごと落とす (上限を超えない・割らない)。

let segmenter: Intl.Segmenter | null | undefined;

function getSegmenter(): Intl.Segmenter | null {
  if (segmenter !== undefined) return segmenter;
  try {
    segmenter =
      typeof Intl !== "undefined" && "Segmenter" in Intl
        ? new Intl.Segmenter("ja", { granularity: "grapheme" })
        : null;
  } catch {
    segmenter = null;
  }
  return segmenter;
}

/** text を最大 maxUnits (UTF-16 コードユニット) まで、書記素を割らずに切る。 */
export function sliceToMaxUnits(text: string, maxUnits: number): string {
  if (text.length <= maxUnits) return text;
  const seg = getSegmenter();
  if (!seg) {
    // Segmenter が無い環境ではコードポイント単位で切る (サロゲートは割らない)。
    let out = "";
    for (const ch of text) {
      if (out.length + ch.length > maxUnits) break;
      out += ch;
    }
    return out;
  }
  let out = "";
  for (const part of seg.segment(text)) {
    if (out.length + part.segment.length > maxUnits) break;
    out += part.segment;
  }
  return out;
}
