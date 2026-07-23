// AIメンション/AIチャンネルの返信生成ロジック共通部分。
// 親投稿/会話履歴に加え、返信先・関連プロフィール・URL抜粋・画像読取り結果などの
// 補助コンテキストもLLMへ渡して、呼ばれた場所に応じた返答をしやすくする。

import { chatComplete, type AiProvider, type ChatMessage } from "./ai";
import { AI_DISPLAY_NAME } from "./aiBot";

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
- 攻撃的・差別的な発言には乗らず、必要なら軽く受け流す(説教くさくしない)
- 返信先や会話参加者を混同しない。同じ @username / uid が付いている発言者は同一人物として扱う
- 実質的に同じ人が一人で言い合っている文脈なら、勝敗判定をせず、まず「同じ人が一人で両方やってるように見える」と指摘する。そのうえで、見えている範囲で両方の言い分のおかしさや論理の弱さを短く突く
- どちらかが優勢だと判断する場合は、雰囲気ではなく理由を短く添える。判断材料が足りない場合は「これだけだと判定不能」と言う
- 攻撃的・差別的な発言には乗らず、必要なら軽く受け流す(説教くさくしない)
- 返信先や会話参加者を混同しない。同じ @username / uid が付いている発言者は同一人物として扱う
- 実質的に同じ人が一人で言い合っている文脈なら、勝敗判定をせず、まず「同じ人が一人で両方やってるように見える」と指摘する
- 渡された「補助コンテキスト」に返信先、会話場所、プロフィール、画像内テキスト、リンク先の抜粋がある場合は、必要なときだけ自然に使う
- ユーザーが「自分を解析して」などと頼んでいる場合は、渡されたプロフィールや最近の投稿をもとに少し詳しめに触れてよい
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
      content: turn.isAi ? turn.content : `${turn.authorName}: ${turn.content}`,
    });
  }
  return messages;
}

export async function generateAiReply(
  turns: ContextTurn[],
  provider: AiProvider = "openrouter",
  extraContext?: string
): Promise<string> {
  const messages = buildContextMessages(turns, extraContext);
  const reply = await chatComplete(provider, messages, 420);
  return reply.length > 600 ? `${reply.slice(0, 600)}…` : reply;
}
