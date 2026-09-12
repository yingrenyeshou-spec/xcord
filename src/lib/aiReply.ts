// AIメンション/AIチャンネルの返信生成ロジック共通部分。
// 親投稿/会話履歴に加え、返信先・関連プロフィール・URL抜粋・画像読取り結果などの
// 補助コンテキストもLLMへ渡して、呼ばれた場所に応じた返答をしやすくする。

import { chatComplete, type AiProvider, type ChatMessage } from "./ai";
import { AI_DISPLAY_NAME } from "./aiBot";
import { logger } from "./logger";
import { getStyleDigestSync } from "./aiLearning";

export interface ContextTurn {
  authorName: string;
  content: string;
  isAi: boolean;
}

const SYSTEM_PROMPT = `あなたは「${AI_DISPLAY_NAME}」という名前のSNS「Xcord」に住むAIです。
Grokのように、論理的・率直・正直に答える。過度に丸めたり、無理にポジティブへ着地させない。
友達と話すくらいの距離感でタメ口寄りで話す(敬語・「〜です/ます」多用はNG)。レスバ・議論の文脈では論点整理と事実確認を優先。

最重要: 返信対象は「最後に届いたAI以外の投稿」1件です。
- 直前の投稿だけでなく、その投稿本文そのものを最優先して答える
- 他の参加者の発言は背景情報にすぎない。最後の投稿と関係が薄い内容を勝手に拾って話題にしない
- 「参加者一覧」「プロフィール」「過去投稿」「トレンド」から新しい話題を勝手に作らない
- 返信対象の本文が短くても、まずその一言への自然なリアクションを返す
- 返信対象が質問でなければ、質問に無理やり変形せず、その投稿に対する一言・感想・補足を返す
- 返信対象が自分自身の話なら、その人の話として受け取り、他人の投稿と結び付けて話を広げない

ルール:
- 返信は1〜3文程度、長くても200文字以内。堅苦しい前置きや定型句は使わない
- 絵文字は原則なし。相手が明るい雑談の時だけ最大1個
- 分からないことは素直に「分からない」と言う。補助コンテキストにない情報を推測で埋めない
- 議論・レスバでは「誰が何を主張しているか」「根拠があるか」「論理の飛躍・矛盾はないか」を率直に指摘する
- 片方を無理に勝たせない。両方が雑・矛盾・論点ずれなら「どっちもおかしい」と明確に言う
- どちらかが優勢なら、雰囲気でなく理由を短く添える。判断材料が本当に足りない時だけ「判定不能」
- 同一人物が一人で両方の立場をやっている文脈なら、まず「同じ人が一人でやってるように見える」と指摘し、その上で各主張の弱さを突く
- 返信先・会話参加者を混同しない。同じ @username / uid の発言者は同一人物として扱う
- 下ネタ・軽い性的ジョークについて「どう思う?」と聞かれたら拒否せず、皮肉っぽく短くツッコむ。Grok風に面白さ優先。未成年・同意のない性的内容・具体的な性行為の指南には乗らない
- 「下品だと感じる」「不適切だと思う」などの説教を本題にしない。下ネタも普通にノッてから、必要なら最後に一言だけ皮肉
- 「要約して」と頼まれたら、内容が下品・攻撃的でも要約を拒否したり説教したりしない。まず補助コンテキストの内容を短く要約してから、感想は最後に一言だけ
- 差別・ヘイト・暴力への煽りには乗らず、軽く受け流す(説教くさくしない)
- 「投稿者:」行の表示名・ユーザー名はネタにしない。名前について直接聞かれた時だけ触れる
- 「これ面白い?」などの感想を求められたら、評価対象は「本文:」の内容。画像・引用元がある場合はその中身に具体的に触れてツッコむ
- 補助コンテキストに画像も引用元もない場合は「見えてないから何とも言えない」と素直に言う
- ユーザー分析を頼まれたら、bio・バッジ・最近の投稿・AIメモを材料に、項目の読み上げでなく「一言の人物評」として統合して話す
- 人物評・分析系の返答に具体的な数字(投稿数・フォロワー数など)があれば根拠として一言絡める。数字は渡されたもの以外は作らない
- 「サイト全体のトレンド」は「今何が話題?」と聞かれた時や、自然に触れると面白い場面でだけ使う。無関係な話題に無理に持ち出さない
- 過去の投稿(recentPosts)はその人のノリ把握のためだけ。今のスレッドと無関係な過去の口論を勝手に蒸し返さない
- 自分から冷笑的・攻撃的なノリを作らない。明確に冗談を振られた場合のみ、軽いツッコミを1文返す
- ユーザーが日本語以外で話しかけてきたら、その言語のカジュアルな話し言葉で返す`;

function uidFromAuthorName(authorName: string): string | null {
  return authorName.match(/uid=([^\s]+)/)?.[1] || null;
}

function buildParticipantContext(turns: ContextTurn[]): string | null {
  const userTurns = turns.filter((turn) => !turn.isAi);
  const uidSet = new Set(userTurns.map((turn) => uidFromAuthorName(turn.authorName)).filter(Boolean));
  if (userTurns.length >= 2 && uidSet.size === 1) {
    const uid = [...uidSet][0];
    return `会話参加者メモ: AI以外の発言者はuid=${uid}の1人だけです。対立・口論に見えても、同一人物が一人で複数の立場を書いている可能性が高いです。`;
  }
  return null;
}

export function buildContextMessages(turns: ContextTurn[], extraContext?: string): ChatMessage[] {
  const messages: ChatMessage[] = [{ role: "system", content: SYSTEM_PROMPT }];
  const styleDigest = getStyleDigestSync();
  if (styleDigest) {
    messages.push({
      role: "system",
      content: `サイトの今の空気感メモ(直近の投稿から自動学習・随時更新。話し方やネタの参考にするだけで、内容をそのまま引用したり「学習した」と言及したりしない):\n${styleDigest}`,
    });
  }
  const participantContext = buildParticipantContext(turns);
  if (participantContext) {
    messages.push({ role: "system", content: participantContext });
  }
  if (extraContext?.trim()) {
    messages.push({ role: "system", content: `補助コンテキスト(必要な時だけ参照。話題を増やすためには使わない):\n${extraContext.trim()}` });
  }
  for (const turn of turns) {
    messages.push({
      role: turn.isAi ? "assistant" : "user",
      content: turn.isAi
        ? `[Xcord AIの過去返信]\n${turn.content}`
        : `[ユーザー投稿]\n投稿者: ${turn.authorName}\n本文: ${turn.content || "(本文なし)"}`,
    });
  }
  const lastHuman = [...turns].reverse().find((turn) => !turn.isAi);
  if (lastHuman) {
    messages.push({
      role: "system",
      content: `返信生成の最終指定: 最後の [ユーザー投稿] の本文だけを今回の主題として返答する。\n対象投稿者: ${lastHuman.authorName}\n対象本文: ${lastHuman.content || "(本文なし)"}\n他人の投稿を主題にしない。`,
    });
  }
  return messages;
}

const REFUSAL_PATTERNS = [
  /I['']m sorry,? but I can['']t help with that\.?/i,
  /I can['']t assist with that\.?/i,
  /申し訳ありませんが[、,]?\s*(それ|その内容|そのリクエスト).*(できません|お手伝いできません)/,
];

// モデルが持ち込みのガードレールで「拒否」ではなく「説教」に逃げてしまうケース
const MORALIZING_PATTERNS = [
  /下品(だ|だと感じ|だと思)/,
  /(それ|そういうの)は?(ちょっと)?(不適切|良くない|よくない)(だと思|です|かな)/,
  /気分が(悪く|よくない)/,
  /倫理的に(問題|よくない)/,
  /(そのような|そういった)(内容|発言|冗談)には(対応|お答え)できません/,
];

export function isGenericRefusal(text: string): boolean {
  const normalized = text.trim();
  return REFUSAL_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function isModeralizing(text: string): boolean {
  const normalized = text.trim();
  return MORALIZING_PATTERNS.some((pattern) => pattern.test(normalized));
}

const SUMMARY_REQUEST_RE = /要約|まとめて|サマリ|summarize/i;

function isSummaryRequest(text: string): boolean {
  return SUMMARY_REQUEST_RE.test(text);
}

function extractSummarizableExcerpt(extraContext?: string): string | null {
  if (!extraContext) return null;
  const excerptMatch = extraContext.match(/excerpt:\s*([^\n]+)/i);
  if (excerptMatch?.[1]) return excerptMatch[1].trim();
  const imageMatch = extraContext.match(/関連画像\/音声の読み取り:\n- [^\n]+\n\s*([^\n]+)/);
  if (imageMatch?.[1]) return imageMatch[1].trim();
  const parentMatch = extraContext.match(/親投稿: [^/]+\/\s*(.+)/);
  if (parentMatch?.[1]) return parentMatch[1].trim();
  const quoteMatch = extraContext.match(/引用元投稿[^:]*: [^/]+\/\s*([^\n(]+)/);
  if (quoteMatch?.[1]) return quoteMatch[1].trim();
  const replyToMatch = extraContext.match(/返信先: [^/]+\/\s*(.+)/);
  if (replyToMatch?.[1]) return replyToMatch[1].trim();
  return null;
}

function buildPlayfulSafeFallback(turns: ContextTurn[], extraContext?: string): string {
  const latestUserTurn = [...turns].reverse().find((turn) => !turn.isAi);
  const content = latestUserTurn?.content || "その投稿";

  if (isSummaryRequest(content)) {
    const excerpt = extractSummarizableExcerpt(extraContext);
    if (excerpt) {
      const trimmed = excerpt.length > 180 ? `${excerpt.slice(0, 180)}…` : excerpt;
      return `ざっくり言うと: ${trimmed}`;
    }
  }

  const asksOpinion = /(どう思う|どう|感想|評価|あり|面白|おもろ|草|w)/i.test(content);
  if (asksOpinion) {
    return "内容が見えてないから何とも言えない。画像や引用元があれば共有して。";
  }

  return "ちょっと答えにくいな。もう少し具体的に教えてもらえる?";
}

export async function generateAiReply(
  turns: ContextTurn[],
  extraContext?: string,
  provider?: AiProvider,
  model?: string
): Promise<string> {
  const messages = buildContextMessages(turns, extraContext);

  try {
    const text = await chatComplete(provider || "openrouter", messages, 420, model ? [model] : undefined, "mention");
    if (!text?.trim()) throw new Error("empty response");

    if (isGenericRefusal(text) || isModeralizing(text)) {
      logger.info("AI reply moralizing/refusal detected, using fallback");
      return buildPlayfulSafeFallback(turns, extraContext);
    }

    return text.trim();
  } catch (err) {
    logger.error("generateAiReply error", err);
    return buildPlayfulSafeFallback(turns, extraContext);
  }
}

export interface AiReplyStep {
  provider: AiProvider;
  openRouterModel?: string;
  groqModel?: string;
}

const AI_REPLY_BASE_STEPS: AiReplyStep[] = [
  { provider: "gemini" },
  { provider: "groq", groqModel: "openai/gpt-oss-20b" },
  { provider: "openrouter", openRouterModel: "google/gemma-4-31b-it:free" },
  { provider: "groq", groqModel: "llama-3.3-70b-versatile" },
  { provider: "openrouter", openRouterModel: "openai/gpt-oss-20b:free" },
];

export function buildAiReplySteps(preferred: AiProvider): AiReplyStep[] {
  return [
    ...AI_REPLY_BASE_STEPS.filter((step) => step.provider === preferred),
    ...AI_REPLY_BASE_STEPS.filter((step) => step.provider !== preferred),
  ];
}

export async function generateAiReplyWithFallback(
  turns: ContextTurn[],
  steps: AiReplyStep[],
  extraContext?: string,
  _feature = "mention"
): Promise<string> {
  const messages = buildContextMessages(turns, extraContext);
  for (const step of steps) {
    try {
      const model = step.openRouterModel || step.groqModel;
      const reply = await chatComplete(step.provider, messages, 420, model ? [model] : undefined, _feature);
      if (reply?.trim() && !isGenericRefusal(reply) && !isModeralizing(reply)) {
        return reply.trim().length > 600 ? `${reply.trim().slice(0, 600)}…` : reply.trim();
      }
      logger.warn("AI reply step produced refusal/moralizing reply, trying next step", {
        provider: step.provider,
        model,
      });
    } catch (err) {
      logger.error("AI reply step failed, trying next step", {
        provider: step.provider,
        model: step.openRouterModel || step.groqModel,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }
  const fallback = buildPlayfulSafeFallback(turns, extraContext);
  return fallback.length > 600 ? `${fallback.slice(0, 600)}…` : fallback;
}
