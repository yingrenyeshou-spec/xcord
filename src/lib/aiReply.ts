// AIメンション/AIチャンネルの返信生成ロジック共通部分。
// 「親投稿やスレッド文脈をまとめてLLMに渡し、AI返信を自動生成する」処理。

import { chatComplete, type AiProvider, type ChatMessage } from "./ai";
import { AI_DISPLAY_NAME } from "./aiBot";

export interface ContextTurn {
  authorName: string;
  content: string;
  isAi: boolean;
}

const SYSTEM_PROMPT = `あなたは「${AI_DISPLAY_NAME}」という名前のSNS「Xcord」に住むAIアシスタントです。
ユーザーから話しかけられた文脈(直前のやり取り)を踏まえて、自然で簡潔な日本語で返信してください。
ルール:
- 返信は2〜4文程度、長くても280文字以内に収める
- 絵文字は使いすぎない(0〜1個まで)
- 分からないことは分からないと素直に答える
- 攻撃的・差別的な発言には乗らず、穏当に受け流す
- ユーザーが日本語以外で話しかけてきた場合は、その言語で返信する`;

export function buildContextMessages(turns: ContextTurn[]): ChatMessage[] {
  const messages: ChatMessage[] = [{ role: "system", content: SYSTEM_PROMPT }];
  for (const turn of turns) {
    messages.push({
      role: turn.isAi ? "assistant" : "user",
      content: turn.isAi ? turn.content : `${turn.authorName}: ${turn.content}`,
    });
  }
  return messages;
}

export async function generateAiReply(turns: ContextTurn[], provider: AiProvider = "openrouter"): Promise<string> {
  const messages = buildContextMessages(turns);
  const reply = await chatComplete(provider, messages, 400);
  // 念のため長すぎる場合は切り詰める
  return reply.length > 600 ? `${reply.slice(0, 600)}…` : reply;
}
