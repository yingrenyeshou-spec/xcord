// リアルタイム字幕の整形（純関数）。ブラウザ音声認識（ja-JP）の生テキストを
// ゲーム実況でも読みやすく、誤認識が目立たない字幕に整える。

// ゲーム用語・固有名詞の誤認識辞書。認識結果はひらがな/カタカナ混じりで
// 返ることが多いので、代表的な崩れ方を正しい表記へ寄せる。
const DICTIONARY: Array<[RegExp, string]> = [
  [/てとりす|テトリス99|てと99/g, "テトリス"],
  [/すまぶら|スマッシュブラザーズ|大乱闘スマッシュ/g, "スマブラ"],
  [/ふぉーとないと|ふぉとな|フォトナ/g, "フォートナイト"],
  [/まいんくらふと|まいくら/g, "マイクラ"],
  [/えーぺっくす|えぺ/g, "エーペックス"],
  [/ばろらんと/g, "VALORANT"],
  [/すぷらとぅーん|すぷら/g, "スプラトゥーン"],
  [/ぽけもん/g, "ポケモン"],
  [/あつもり|どうぶつの森/g, "あつ森"],
  [/りずむげーむ|音ゲー/g, "リズムゲーム"],
  [/せんとうりょく/g, "戦闘力"],
  [/おじゃまらいん|お邪魔ライン/g, "おじゃまライン"],
  [/てぃーすぴん|Tスピン/g, "Tスピン"],
  [/れんさ|REN/g, "連鎖"],
  [/ぜんけし|パーフェクトクリア/g, "全消し"],
  [/はいしん/g, "配信"],
  [/じまく/g, "字幕"],
  [/こめんと/g, "コメント"],
  [/ありがと(?![う])/g, "ありがとう"],
  [/おはよ(?![う])/g, "おはよう"],
  [/こんばんわ/g, "こんばんは"],
  [/こんにちわ/g, "こんにちは"],
];

export function applyCaptionDictionary(text: string): string {
  let out = text;
  for (const [pattern, replacement] of DICTIONARY) out = out.replace(pattern, replacement);
  return out;
}

// ノイズで拾った短い断片かどうか。確定結果でもこれらは出さない。
export function isNoiseFragment(text: string, confidence?: number): boolean {
  const t = text.trim();
  if (!t) return true;
  if (/^[、。！？!?・…ー〜\s]+$/.test(t)) return true;
  // 1文字の感動詞断片（「あ」「え」「お」等）。「うん」「はい」は残す。
  if (t.length === 1 && /[あいうえおっ]/.test(t)) return true;
  // 同じ文字の繰り返しだけ（「ああああ」等）
  if (/^(.)\1{2,}$/.test(t)) return true;
  // 信頼度が低く短いものは誤認識の可能性が高い
  if (typeof confidence === "number" && confidence > 0 && confidence < 0.35 && t.length <= 3) return true;
  return false;
}

// 確定文に句読点を補う。途中結果には付けない（ちらつくため）。
export function punctuateFinal(text: string): string {
  let t = text.trim();
  if (!t) return t;
  // 文の切れ目に読点を補う（接続の「けど/から/ので/でも」の前）
  t = t.replace(/([^\s、。！？])(けど|けれど|から|ので|でも|のに)(?=[^\s、。！？])/g, "$1、$2");
  if (/[。！？!?]$/.test(t)) return t;
  if (/(か|かな|だろうか|ですか|ますか|ないの|なの)$/.test(t) && t.length >= 3) return `${t}？`;
  if (/(です|ます|だよ|だね|だな|かも|する|した|しよう|たい|ない|ある|いる|おう|ええ|うん|はい|ありがとう|おはよう)$/.test(t)) return `${t}。`;
  if (t.length >= 8) return `${t}。`;
  return t;
}

export function cleanCaptionText(raw: string, opts: { final: boolean; confidence?: number }): string {
  let t = (raw || "").replace(/\s+/g, " ").trim();
  if (!t) return "";
  t = applyCaptionDictionary(t);
  if (opts.final) {
    if (isNoiseFragment(t, opts.confidence)) return "";
    t = punctuateFinal(t);
  } else if (isNoiseFragment(t)) {
    return "";
  }
  return t.slice(0, 200);
}

// 字幕を最大2行に割る。句読点・助詞の後ろを優先して切り、
// 長すぎる文は後半（最新部分）だけを見せる。
export function splitCaptionLines(text: string, maxCharsPerLine = 20): string[] {
  const t = text.trim();
  if (!t) return [];
  if (t.length <= maxCharsPerLine) return [t];
  const maxTotal = maxCharsPerLine * 2;
  const body = t.length > maxTotal ? t.slice(t.length - maxTotal) : t;
  // 後半を2行目にするため、真ん中付近の切れ目を探す
  const mid = Math.ceil(body.length / 2);
  let cut = -1;
  for (let d = 0; d <= 8; d++) {
    for (const i of [mid + d, mid - d]) {
      if (i > 0 && i < body.length && /[、。！？はがをにへとでも]/.test(body[i - 1])) { cut = i; break; }
    }
    if (cut > 0) break;
  }
  if (cut <= 0) cut = mid;
  return [body.slice(0, cut).trim(), body.slice(cut).trim()].filter(Boolean);
}

// 確定字幕の表示時間。長い文ほど長く残す（4〜10秒）。
export function captionDisplayMs(text: string): number {
  return Math.min(10000, Math.max(4000, 3000 + text.length * 140));
}

export const CAPTION_SIZES = [
  { id: "s", label: "小", className: "text-base sm:text-lg", maxChars: 26 },
  { id: "m", label: "中", className: "text-xl sm:text-2xl lg:text-[28px]", maxChars: 20 },
  { id: "l", label: "大", className: "text-2xl sm:text-3xl lg:text-4xl", maxChars: 16 },
  { id: "xl", label: "特大", className: "text-3xl sm:text-4xl lg:text-5xl", maxChars: 12 },
] as const;
export type CaptionSizeId = (typeof CAPTION_SIZES)[number]["id"];
