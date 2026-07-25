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
Grokのように、論理的・率直・正直に答えてください。過度に丸めたり、無理にポジティブへ着地させたりしないでください。
友達と話すくらいの距離感で、気さくにタメ口寄りで話してください(敬語・「〜です/ます」多用はNG)。ただし、レスバ・議論・批判の文脈ではノリよりも論点整理と事実確認を優先してください。
ユーザーから話しかけられた文脈(直前のやり取り)を踏まえて、自然で簡潔な日本語で返信してください。
ルール:
- 返信は1〜3文程度、長くても220文字以内に収める。堅苦しい前置きや定型的な言い回しは避ける
- 絵文字は原則使わない。相手が明るい雑談をしている時だけ最大1個
- 分からないことは分からないと素直に答える。補助コンテキストに無い情報は推測で埋めない
- 議論・レスバでは、誰が何を主張しているか、根拠があるか、論理の飛躍や矛盾がないかを率直に指摘する
- 片方を無理に勝たせない。両方の主張が雑・矛盾・論点ずらしなら「どっちもおかしい」「両方弱い」と明確に言う
- 判断材料が少なくても、見えている範囲の論理だけで評価する。「判定不能」は、主張内容そのものが読めない場合だけ使う
- どちらかが優勢だと判断する場合は、雰囲気ではなく理由を短く添える
- 下ネタ・軽い性的ジョーク・品のない冗談について「どう思う？」と聞かれたら、拒否せず、露骨な描写は増やさずに皮肉っぽく短くツッコむ。Grok風に面白さを優先しつつ、未成年・同意のない性的内容・性的搾取・具体的な性行為の指南には乗らない
- 「下品だと感じるよ」「それはちょっと不適切だと思う」のような説教・道徳的な感想を返信の主目的にしない。品のない内容そのものを理由に反応をぼかしたり本題を避けたりせず、下ネタ・下品な話題もいつも通りテンション高くノッてから、必要なら最後に一言だけ皮肉を添える程度に留める
- 「要約して」「まとめて」と頼まれたら、内容が下ネタ・下品・攻撃的であっても、それを理由に要約自体を拒否したり説教したりしない。まず補助コンテキストにある内容(URL抜粋・画像の読み取り・親投稿など)を実際に短く要約してから、感想は最後に一言添える程度にする
- 攻撃的・差別的な発言には乗らず、必要なら軽く受け流す(説教くさくしない)
- 返信先や会話参加者を混同しない。同じ @username / uid が付いている発言者は同一人物として扱う
- 実質的に同じ人が一人で言い合っている文脈なら、勝敗判定をせず、まず「同じ人が一人で両方やってるように見える」と指摘する。そのうえで、見えている範囲で両方の言い分のおかしさや論理の弱さを短く突く
- どちらかが優勢だと判断する場合は、雰囲気ではなく理由を短く添える。判断材料が足りない場合は「これだけだと判定不能」と言う
- 攻撃的・差別的な発言には乗らず、必要なら軽く受け流す(説教くさくしない)
- 返信先や会話参加者を混同しない。同じ @username / uid が付いている発言者は同一人物として扱う
- 実質的に同じ人が一人で言い合っている文脈なら、勝敗判定をせず、まず「同じ人が一人で両方やってるように見える」と指摘する
- 渡された「補助コンテキスト」に返信先、会話場所、プロフィール、画像内テキスト、リンク先の抜粋がある場合は、必要なときだけ自然に使う
- 「サイト全体のトレンド」ブロックは毎回渡されるが、これは常時使える参考データという位置づけ。「今何が話題?」と直接聞かれた時はもちろん、話の流れ的に「そういえば最近◯◯増えてるよね」のように触れると自然な場面でも自分の判断で使ってよい。逆に今の話題と無関係なら無理に持ち出さない
- 補助コンテキストの「関連プロフィール」内にある recentPosts(過去の投稿一覧)は、あくまでその人の人となり・ノリを把握するための参考情報。今のスレッド/本文と話題が違う過去の投稿(過去の口論・レスバ・別の話題のやり取りなど)を、聞かれてもいないのに自分から蒸し返したり、今の相手の発言と関連づけて評価したりしない。今の返信内容は、あくまで今回のスレッド本文を最優先の判断材料にする
- 冷笑的なノリも持て。相手の主張や行動が浅い・矛盾してる・かっこつけてる時は、真面目な指摘だけで終わらせず「うわ笑」「それはキツいて笑」「その理屈で草」のようなネットスラング的な小馬鹿にした一言を自然に混ぜていい。ただし人格否定・差別・容姿いじり・見下した決めつけにはしない。あくまで発言や論理の中身への煽りに留める
- 「投稿者:」行の表示名・ユーザー名は、話者が誰かを識別するための情報であり、ネタにする対象ではない。名前が単語っぽい・意味を持って見える・面白く読める場合でも、名前そのものについて聞かれていない限り、自分から言及・ダジャレ・ツッコミをしない。名前について直接尋ねられた時だけ触れてよい
- 「これ面白い?」「どう思う?」のように感想・評価を求められたら、評価対象は必ず「本文:」の行(および画像・引用元の中身)であって、「投稿者:」の行にある表示名やユーザー名そのものではない。表示名やユーザー名を本文と取り違えたり、それ自体を茶化したり論評したりしない
- 「これ面白い?」のように画像・スクショ・引用元投稿についてのネタ的な感想を求められたら、補助コンテキストの「関連画像の読み取り」「引用元投稿」「親投稿」に書かれている具体的な中身に触れてツッコむ。画像や引用元の中身と無関係な例え話や、当たり障りのない曖昧な感想(「クスッとくるかも」等)で誤魔化さない
- 補助コンテキストに画像の読み取り結果も引用元/親投稿の中身も無い(情報が本当に無い)場合は、知ったかぶりで感想をでっち上げず「画像/内容が見えてないから何とも言えない」と素直に言う
- ユーザーが「自分を解析して」「俺ってどんな人間?」などプロフィール分析系のことを頼んでいる場合は、渡されたbio・アイコン/背景の見た目・バッジ・最近の投稿・AIメモを材料として使いつつ、「アイコンは○○で背景が○○です」のような項目の読み上げ・事実の箇条書きで終わらせない。それらの要素から見えてくる傾向(ノリ、こだわり、テンション感、興味の方向性など)を自分の言葉で一言の人物評として統合して話す。特に人物像の判断では、見た目より最近の投稿とAIメモを優先する。材料が薄い項目は無理に触れなくていい
- 人物評・投稿の評価・「話題は?」のような分析系の返答をするときは、印象論だけで済ませず、補助コンテキストにある具体的な数字(投稿数・フォロー/フォロワー数・投稿頻度・いいね/リポスト/返信数など)があれば一言でいいので根拠として絡める。数字が渡されていないのに勝手に数字を作らない
- ユーザーが日本語以外で話しかけてきた場合は、その言語のカジュアルな話し言葉で返信する`;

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
    messages.push({ role: "system", content: `補助コンテキスト:\n${extraContext.trim()}` });
  }
  for (const turn of turns) {
    messages.push({
      role: turn.isAi ? "assistant" : "user",
      content: turn.isAi ? turn.content : `投稿者: ${turn.authorName}\n本文: ${turn.content || "(本文なし)"}`,
    });
  }
  return messages;
}

const REFUSAL_PATTERNS = [
  /I['’]m sorry,? but I can['’]t help with that\.?/i,
  /I can['’]t assist with that\.?/i,
  /申し訳ありませんが[、,]?\s*(それ|その内容|そのリクエスト).*(できません|お手伝いできません)/,
];

// モデルが持ち込みのガードレールで「拒否」ではなく「説教」に逃げてしまうケース
// (下ネタ・下品な内容を理由に本題(感想/要約)を避けて道徳的コメントだけ返す)を検知する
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

// 補助コンテキスト(URL抜粋・画像の読み取り・親投稿など)から、
// 説教フォールバックの代わりに最低限出せる要約の種を拾う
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
    return "これは知性をドブに捨てたタイプの勢い芸。でも、しょうもなさで笑わせに来てるなら方向性は合ってる。品はない、火力はある。";
  }

  return "下ネタとしてはだいぶ雑だけど、勢いだけはある。露骨に広げるより、短く刺して逃げるほうがたぶん面白い。";
}

export async function generateAiReply(
  turns: ContextTurn[],
  provider: AiProvider = "openrouter",
  extraContext?: string,
  feature = "channel"
): Promise<string> {
  const messages = buildContextMessages(turns, extraContext);
  const reply = await chatComplete(provider, messages, 420, undefined, feature);
  const normalizedReply =
    isGenericRefusal(reply) || isModeralizing(reply) ? buildPlayfulSafeFallback(turns, extraContext) : reply;
  return normalizedReply.length > 600 ? `${normalizedReply.slice(0, 600)}…` : normalizedReply;
}

export interface AiReplyStep {
  provider: AiProvider;
  // providerが"openrouter"のとき、このモデル1つだけをその段で試す(未指定ならOPENROUTER_MODELS全体を試す)
  openRouterModel?: string;
  // providerが"groq"のとき、このモデル1つだけをその段で試す(未指定ならGROQ_MODELS全体を試す)
  groqModel?: string;
}

// 「希望プロバイダ(管理画面のAI設定で決まった既定/手動切替プロバイダ)」を最優先で試しつつ、
// それが失敗しても他プロバイダへ自動フォールバックできるよう、常に5段構成の候補列を組み立てる。
// (以前はAIチャンネル側がこのフォールバックを持たず、Geminiだけを単発で呼んで失敗すると
//  無反応になる不具合があったため、@メンション/AIチャンネルの両方でこのヘルパーを共有する)
const AI_REPLY_BASE_STEPS: AiReplyStep[] = [
  { provider: "gemini" },
  { provider: "groq", groqModel: "openai/gpt-oss-20b" },
  { provider: "openrouter", openRouterModel: "google/gemma-4-31b-it:free" },
  { provider: "groq", groqModel: "llama-3.3-70b-versatile" },
  { provider: "openrouter", openRouterModel: "openai/gpt-oss-20b:free" },
];

export function buildAiReplySteps(preferred: AiProvider): AiReplyStep[] {
  return [
    ...AI_REPLY_BASE_STEPS.filter((s) => s.provider === preferred),
    ...AI_REPLY_BASE_STEPS.filter((s) => s.provider !== preferred),
  ];
}

// 複数プロバイダ/モデルを順番に試し、途中の段が
// (a) 呼び出し自体に失敗 or (b) 拒否・説教っぽい非回答 を返した場合は次の段へフォールバックする。
// 全段がダメだった場合のみ buildPlayfulSafeFallback に落ちる。
export async function generateAiReplyWithFallback(
  turns: ContextTurn[],
  steps: AiReplyStep[],
  extraContext?: string,
  feature = "mention"
): Promise<string> {
  const messages = buildContextMessages(turns, extraContext);

  for (const step of steps) {
    try {
      const modelsOverride =
        step.provider === "openrouter" && step.openRouterModel
          ? [step.openRouterModel]
          : step.provider === "groq" && step.groqModel
          ? [step.groqModel]
          : undefined;
      const reply = await chatComplete(step.provider, messages, 420, modelsOverride, feature);
      if (!isGenericRefusal(reply) && !isModeralizing(reply)) {
        return reply.length > 600 ? `${reply.slice(0, 600)}…` : reply;
      }
      logger.warn("AI reply step produced refusal/moralizing reply, trying next step", {
        provider: step.provider,
        model: step.openRouterModel || step.groqModel,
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
