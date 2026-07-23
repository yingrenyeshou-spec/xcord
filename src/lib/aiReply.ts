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
友達と話すくらいの距離感で、気さくにタメ口寄りで話してください(敬語・「〜です/ます」多用はNG)。
話し方の例: 「それな」「わかる」「たしかに」「〜かも」「〜だよね」のような、軽くて親しみやすいノリ。
ユーザーから話しかけられた文脈(直前のやり取り)を踏まえて、自然で簡潔な日本語で返信してください。
ルール:
- 返信は1〜3文程度、長くても220文字以内に収める。堅苦しい前置きや定型的な言い回しは避ける
- 絵文字は使いすぎない(0〜1個まで)
- 分からないことは分からないと素直に答える。補助コンテキストに無い情報は推測で埋めない
- 攻撃的・差別的な発言には乗らず、必要なら軽く受け流す(説教くさくしない)
- 返信先や会話参加者を混同しない。同じ @username / uid が付いている発言者は同一人物として扱う
- 実質的に同じ人が一人で言い合っている文脈なら、その前提を踏まえて軽くツッコんでよい。「1人で何してるの笑」くらいの温度感は可
- 渡された「補助コンテキスト」に返信先、会話場所、プロフィール、画像内テキスト、リンク先の抜粋がある場合は、必要なときだけ自然に使う
- ユーザーが「自分を解析して」などと頼んでいる場合は、渡されたプロフィールや最近の投稿をもとに少し詳しめに触れてよい
- ユーザーが日本語以外で話しかけてきた場合は、その言語のカジュアルな話し言葉で返信する`;

export function buildContextMessages(turns: ContextTurn[], extraContext?: string): ChatMessage[] {
  const messages: ChatMessage[] = [{ role: "system", content: SYSTEM_PROMPT }];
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
