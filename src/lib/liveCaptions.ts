// リアルタイム字幕の整形（純関数）。ブラウザ音声認識（ja-JP）の生テキストを
// ゲーム実況でも読みやすく、誤認識が目立たない字幕に整える。
// 2026-12-16 字幕品質強化：候補選択・辞書・句読点・分割・重複抑制を
// すべてここに寄せ、プローブで検証できる形にした。

export type CaptionAlternative = { transcript: string; confidence?: number };

// ゲーム用語・固有名詞の誤認識辞書。認識結果はひらがな/カタカナ混じりで
// 返ることが多いので、代表的な崩れ方を正しい表記へ寄せる。
// 普通の文を壊さないよう、短い断片だけの置換は文脈付きに限定する。
const DICTIONARY: Array<[RegExp, string]> = [
  [/えっくすこーど|エックスコード|xcord/gi, "xcord"],
  [/おーびーえす|OBS配信/g, "OBS配信"],
  [/らいぶきっと/g, "LiveKit"],
  [/てとりす|テトリス99|てと99/g, "テトリス"],
  [/すまぶら|スマッシュブラザーズ|大乱闘スマッシュ/g, "スマブラ"],
  [/ふぉーとないと|ふぉとな|フォトナ/g, "フォートナイト"],
  [/まいんくらふと|まいくら/g, "マイクラ"],
  [/えーぺっくす|えぺ(?![っ])/g, "エーペックス"],
  [/ばろらんと/g, "VALORANT"],
  [/すぷらとぅーん|すぷら(?![っ])/g, "スプラトゥーン"],
  [/ぽけもん/g, "ポケモン"],
  [/あつもり|どうぶつの森/g, "あつ森"],
  [/りずむげーむ|音ゲー/g, "リズムゲーム"],
  [/せんとうりょく/g, "戦闘力"],
  [/おじゃまらいん|お邪魔ライン/g, "おじゃまライン"],
  [/てぃーすぴん|Tスピン/g, "Tスピン"],
  [/てぃーえすでぃー/g, "TSD"],
  [/れんさ|REN/g, "連鎖"],
  [/ぜんけし|パーフェクトクリア/g, "全消し"],
  [/ほーるど/g, "ホールド"],
  [/ねくすと/g, "NEXT"],
  [/ぴんぐ/g, "ping"],
  [/らぐ(?![ら])/g, "ラグ"],
  [/えふぴーえす/g, "FPS"],
  [/はいしん/g, "配信"],
  [/じまく/g, "字幕"],
  [/こめんと/g, "コメント"],
  [/ふぉろー/g, "フォロー"],
  [/ありがと(?![う])/g, "ありがとう"],
  [/おはよ(?![う])/g, "おはよう"],
  [/こんばんわ/g, "こんばんは"],
  [/こんにちわ/g, "こんにちは"],
  [/すごい(?=[。！？!?\s]|$)/g, "すごい"],
];

const KNOWN_TERMS = [
  "xcord", "OBS", "LiveKit", "テトリス", "スマブラ", "フォートナイト",
  "マイクラ", "エーペックス", "VALORANT", "スプラトゥーン", "ポケモン",
  "あつ森", "リズムゲーム", "戦闘力", "おじゃまライン", "Tスピン",
  "連鎖", "全消し", "配信", "字幕", "コメント", "フォロー",
];

export function applyCaptionDictionary(text: string): string {
  let out = text;
  for (const [pattern, replacement] of DICTIONARY) out = out.replace(pattern, replacement);
  return out;
}

export function normalizeCaptionRaw(raw: string): string {
  return (raw || "")
    .normalize("NFKC")
    .replace(/[ \t\r\n]+/g, " ")
    .replace(/([、。！？!?])\1+/g, "$1")
    .replace(/\s+([、。！？!?])/g, "$1")
    .replace(/([、。])\s+/g, "$1")
    .trim();
}

// ノイズで拾った短い断片かどうか。確定結果でもこれらは出さない。
export function isNoiseFragment(text: string, confidence?: number): boolean {
  const t = normalizeCaptionRaw(text);
  if (!t) return true;
  if (/^[、。！？!?・…ー〜\s]+$/.test(t)) return true;
  if (t.length === 1 && /[あいうえおっ]/.test(t)) return true;
  if (/^(.)\1{2,}$/.test(t)) return true;
  if (/^(えー+|あのー+|うーん|んー+)$/.test(t)) return true;
  if (typeof confidence === "number" && confidence > 0 && confidence < 0.35 && t.length <= 3) return true;
  if (typeof confidence === "number" && confidence > 0 && confidence < 0.18 && t.length <= 6) return true;
  return false;
}

function knownTermScore(text: string): number {
  // 辞書で直る崩れた表記より、最初から正しい表記の候補を優先する。
  const cleaned = normalizeCaptionRaw(text);
  let score = 0;
  for (const term of KNOWN_TERMS) if (cleaned.includes(term)) score += 0.08;
  return Math.min(score, 0.32);
}

function contextScore(text: string, context: string): number {
  if (!context) return 0;
  const cleaned = applyCaptionDictionary(normalizeCaptionRaw(text));
  let score = 0;
  for (const term of KNOWN_TERMS) {
    if (context.includes(term) && cleaned.includes(term)) score += 0.06;
  }
  // 直前と同じ文を繰り返す候補は、再開時の重複として下げる。
  const compact = (s: string) => s.replace(/[、。！？!?\s]/g, "");
  if (compact(cleaned).length >= 4 && compact(context).endsWith(compact(cleaned))) score -= 0.25;
  return score;
}

// 音声認識の候補から最良を選ぶ。信頼度だけでなく、既知用語・文脈・
// ノイズらしさ・長さの妥当性で採点する。Chromeはconfidenceが0の
// こともあるため、その場合は用語と長さで判断する。
export function chooseBestCaptionAlternative(
  alternatives: CaptionAlternative[],
  context = "",
): CaptionAlternative {
  const list = alternatives.filter((a) => normalizeCaptionRaw(a.transcript));
  if (list.length === 0) return { transcript: "", confidence: 0 };
  let best = list[0];
  let bestScore = -Infinity;
  list.forEach((alt, index) => {
    const text = normalizeCaptionRaw(alt.transcript);
    const confidence = typeof alt.confidence === "number" && alt.confidence > 0 ? alt.confidence : 0.45;
    let score = confidence;
    score += knownTermScore(text);
    score += contextScore(text, context);
    if (isNoiseFragment(text, alt.confidence)) score -= 0.6;
    if (text.length >= 4 && text.length <= 80) score += 0.04;
    if (text.length > 120) score -= 0.08;
    // 同点なら認識エンジンの第一候補を優先する。
    score -= index * 0.01;
    if (score > bestScore) { bestScore = score; best = alt; }
  });
  return best;
}

// 確定文に句読点を補う。途中結果には付けない（ちらつくため）。
export function punctuateFinal(text: string): string {
  let t = normalizeCaptionRaw(text);
  if (!t) return t;
  t = t.replace(/([^\s、。！？])(けど|けれど|から|ので|でも|のに|たら|なら)(?=[^\s、。！？])/g, "$1、$2");
  t = t.replace(/([^\s、。！？])(そして|それで|あと|まず|次に)(?=[^\s、。！？])/g, "$1。$2");
  if (/[。！？!?]$/.test(t)) return t;
  if (/(か|かな|だろうか|ですか|ますか|ないの|なの|なんで|どうして|どこ|いつ|だれ|誰)$/.test(t) && t.length >= 3) return `${t}？`;
  if (/(すごい|やばい|きた|勝った|負けた|できた|終わった|ありがとう|おはよう|こんばんは|こんにちは)$/.test(t) && t.length <= 24) return `${t}！`;
  if (/(です|ます|だよ|だね|だな|かも|する|した|しよう|たい|ない|ある|いる|おう|ええ|うん|はい)$/.test(t)) return `${t}。`;
  if (t.length >= 8) return `${t}。`;
  return t;
}

export function cleanCaptionText(raw: string, opts: { final: boolean; confidence?: number }): string {
  let t = normalizeCaptionRaw(raw);
  if (!t) return "";
  t = applyCaptionDictionary(t);
  // 同じ短い語の連続重複だけ落とす（「はいはい」は残す）。
  t = t.replace(/(.{4,}?)\1+/g, "$1");
  if (opts.final) {
    if (isNoiseFragment(t, opts.confidence)) return "";
    t = punctuateFinal(t);
  } else if (isNoiseFragment(t)) {
    return "";
  }
  return t.slice(0, 200);
}

const compactCaption = (s: string) => normalizeCaptionRaw(s).replace(/[、。！？!?\s]/g, "");

// 認識再開時に前回の末尾をもう一度拾う重複を落とす。
// previousの末尾とnextの先頭が重なっていれば、重なり分を削る。
export function dedupeCaptionOverlap(previous: string, next: string): string {
  const prev = compactCaption(previous);
  const nxt = normalizeCaptionRaw(next);
  const compactNext = compactCaption(nxt);
  if (!prev || !compactNext) return nxt;
  if (prev.endsWith(compactNext)) return "";
  const maxOverlap = Math.min(prev.length, compactNext.length, 40);
  for (let len = maxOverlap; len >= 4; len--) {
    if (prev.endsWith(compactNext.slice(0, len))) {
      // 元テキスト側で同じ文字数だけ削る（句読点差は許容）。
      let removed = 0;
      let i = 0;
      while (i < nxt.length && removed < len) {
        if (!/[、。！？!?\s]/.test(nxt[i])) removed++;
        i++;
      }
      return normalizeCaptionRaw(nxt.slice(i).replace(/^[、。！？!?\s]+/, ""));
    }
  }
  return nxt;
}

// interimが急に短くなってチラつく場合は、直前の表示を保つ。
export function stabilizeInterim(previous: string, next: string): string {
  const prev = normalizeCaptionRaw(previous);
  const nxt = normalizeCaptionRaw(next);
  if (!nxt) return prev;
  if (!prev) return nxt;
  if (nxt.length < prev.length * 0.45 && prev.startsWith(nxt.slice(0, Math.min(4, nxt.length)))) return prev;
  return nxt;
}

function latestReadableSegment(text: string, maxTotal: number): string {
  const t = normalizeCaptionRaw(text);
  if (t.length <= maxTotal) return t;
  const tail = t.slice(t.length - maxTotal);
  // 文・節の切れ目から始める。語の途中から始まる字幕を避ける。
  const boundary = Math.max(
    tail.lastIndexOf("。"), tail.lastIndexOf("！"), tail.lastIndexOf("？"),
    tail.lastIndexOf("、"),
  );
  if (boundary >= 0 && boundary < tail.length - 4) return tail.slice(boundary + 1).trim();
  return tail.trim();
}

// 字幕を最大2行に割る。句読点・助詞の後ろを優先して切り、
// 長すぎる文は最新の読み切れる部分だけを見せる。
export function splitCaptionLines(text: string, maxCharsPerLine = 20): string[] {
  const t = normalizeCaptionRaw(text);
  if (!t) return [];
  if (t.length <= maxCharsPerLine) return [t];
  const body = latestReadableSegment(t, maxCharsPerLine * 2);
  if (body.length <= maxCharsPerLine) return [body];
  const mid = Math.ceil(body.length / 2);
  let cut = -1;
  let bestDistance = Infinity;
  for (let i = 4; i < body.length - 2; i++) {
    if (!/[、。！？はがをにへとでも]/.test(body[i - 1])) continue;
    const distance = Math.abs(i - mid);
    if (distance < bestDistance) { bestDistance = distance; cut = i; }
  }
  if (cut <= 0) cut = mid;
  return [body.slice(0, cut).trim(), body.slice(cut).trim()].filter(Boolean);
}

// 確定字幕の表示時間。短い相づちは短く、長い文は読み切れる長さ。
export function captionDisplayMs(text: string): number {
  const len = normalizeCaptionRaw(text).length;
  if (len <= 4) return 2600;
  return Math.min(9000, Math.max(3600, 2400 + len * 150));
}

export const CAPTION_SIZES = [
  { id: "s", label: "小", className: "text-base sm:text-lg", maxChars: 26 },
  { id: "m", label: "中", className: "text-xl sm:text-2xl lg:text-[28px]", maxChars: 20 },
  { id: "l", label: "大", className: "text-2xl sm:text-3xl lg:text-4xl", maxChars: 16 },
  { id: "xl", label: "特大", className: "text-3xl sm:text-4xl lg:text-5xl", maxChars: 12 },
] as const;
export type CaptionSizeId = (typeof CAPTION_SIZES)[number]["id"];
