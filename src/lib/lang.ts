// 投稿本文が「日本語らしいか」を判定する軽量ヘルパー。
// AI呼び出し(Gemini)なしでクライアント側だけで判定したいので、正規表現による
// ヒューリスティックにとどめる。ひらがな/カタカナが含まれていれば日本語とみなす。
// (漢字だけの文は中国語の可能性もあるため、ひらがな/カタカナの有無で判定するのが無難)
//
// 用途: 投稿一覧に並ぶ大量の投稿すべてに対してAI翻訳APIを叩くのは無駄なので、
// 「外国語っぽい投稿だけ」自動翻訳の対象にするための事前フィルタとして使う。

const HIRAGANA_KATAKANA = /[\u3040-\u30ff]/;
// 絵文字・URL・メンション・記号・数字だけの短い投稿を「外国語」と誤判定しないための除外用
const ONLY_NON_TEXT = /^[\s\p{Emoji_Presentation}\p{Extended_Pictographic}0-9a-zA-Z@#._\-:/?=&%!,、。・…\n\r]*$/u;

export function looksJapanese(text: string): boolean {
  const trimmed = (text || "").trim();
  if (!trimmed) return true;
  if (HIRAGANA_KATAKANA.test(trimmed)) return true;
  return false;
}

// 翻訳対象にすべきか(=外国語らしい本文か)。
// URL/絵文字/記号/数字/半角英数の断片だけの投稿は誤爆しやすいので対象外にする。
export function isLikelyForeignPost(text: string): boolean {
  const trimmed = (text || "").trim();
  if (trimmed.length < 2) return false;
  if (looksJapanese(trimmed)) return false;
  if (ONLY_NON_TEXT.test(trimmed)) return false;
  return true;
}
