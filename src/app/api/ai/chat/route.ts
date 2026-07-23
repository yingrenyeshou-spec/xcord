import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import {
  callOpenRouter,
  callGemini,
  callOpenRouterWithTools,
  findChatModelOption,
  type ChatMessage,
} from "@/lib/ai";
import { AGENT_TOOLS, executeTool } from "@/lib/aiTools";
import { isRateLimited } from "@/lib/rateLimit";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

// Xcord AI Studio: モデルを選んで会話できるチャット機能。
// 会話履歴はDBに保存せず、リクエストのたびにクライアントから渡してもらう(ステートレス)。
const BASE_SYSTEM_PROMPT =
  "あなたは「Xcord AI Studio」のチャットアシスタントです。日本語で、簡潔かつ丁寧に、分かりやすく回答してください。" +
  "分からないことは推測で断定せず、分からないと伝えてください。";

// gpt-oss-20b / gemma-4-31b はコーディング用途にも使う想定なので、
// 複数ファイル(プロジェクト一式)を求められたときに frontend が解析しやすい
// 「```言語:ファイルパス」形式でコードブロックを出すよう指示する。
// frontend(AiStudioChat.tsx)はこの形式のコードブロックをファイルとして抽出し、
// 個別ダウンロード/まとめてzipダウンロードのボタンを表示する。
const CODING_SYSTEM_PROMPT =
  BASE_SYSTEM_PROMPT +
  "\nコードを書くときのルール:\n" +
  "- コードは必ず ```言語:相対パス/ファイル名.拡張子 の形式のコードブロックで出す(例: ```ts:src/index.ts)。" +
  "パスが決められない1ファイルの場合でも、言語だけでなく適切なファイル名を必ずつける" +
  "(例: ```html:index.html であって ```html だけにはしない)\n" +
  "- 複数ファイル(プロジェクト一式)を求められた場合は、ファイルごとに独立したコードブロックにする\n" +
  "- 「サイトを作って」「ホームページを作って」のようにWebページ/簡単なWebサイトを求められた場合は、" +
  "特に指定がない限り単一の index.html に HTML/CSS/JavaScript をすべてインラインでまとめて、" +
  "そのままブラウザで開けば動く完結した1ファイルとして出す(複数ページや複数ファイル構成を求められた場合はその通りに分けてよい)\n" +
  "- 冗長な前置き・後書きは避け、必要なファイルを過不足なく出す\n" +
  "- 動作に必要な設定ファイル(package.json等)が要る場合は省略せずに含める";

// エージェントモード: ツール(Web検索/URL取得/電卓/Xcord内検索)を使って
// 複数ステップで調べ物をしてから最終回答を出す ReAct 風ループ。
// 対応はOpenRouter系モデルのみ(Geminiのtool calling形式は別実装が必要なため今回は非対応)。
const AGENT_SYSTEM_PROMPT =
  BASE_SYSTEM_PROMPT +
  "\nあなたは「エージェントモード」で動作しています。必要に応じて与えられたツールを使って調べてから答えてください。\n" +
  "- 自分の知識だけでは不確かなこと、最新情報、固有名詞の確認が必要なときは web_search を使う\n" +
  "- web_searchの結果からさらに詳しく読みたいページがあれば fetch_url を使う\n" +
  "- 計算は必ず calculator を使い、暗算しない\n" +
  "- Xcordアプリ内の投稿について聞かれたら xcord_search_posts を使う\n" +
  "- ツールの結果が期待外れでも、分かる範囲で正直に答える(存在しないと断定できるほど確認できていなければ「確認できませんでした」と伝える)\n" +
  "- 十分な情報が集まったら、それ以上ツールを呼ばずに日本語で最終回答をまとめる";

const MAX_HISTORY_MESSAGES = 20;
const MAX_MESSAGE_LENGTH = 6000;
const MAX_REPLY_TOKENS = 2000;
const MAX_AGENT_STEPS = 5;
const MAX_TOOL_RESULT_CHARS = 3500;

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  if (isRateLimited(`ai-studio-chat:${session.user.id}`, 20, 60_000)) {
    return NextResponse.json({ error: "送信回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }

  const body = await req.json().catch(() => ({}));
  const rawMessages = Array.isArray(body.messages) ? body.messages : [];
  const modelOption = findChatModelOption(typeof body.model === "string" ? body.model : undefined);
  const systemPrompt = modelOption.coding ? CODING_SYSTEM_PROMPT : BASE_SYSTEM_PROMPT;

  const history: ChatMessage[] = rawMessages
    .filter((m: any) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
    .slice(-MAX_HISTORY_MESSAGES)
    .map((m: any) => ({ role: m.role, content: String(m.content).trim().slice(0, MAX_MESSAGE_LENGTH) }))
    .filter((m: ChatMessage) => m.content.length > 0);

  if (history.length === 0) {
    return NextResponse.json({ error: "メッセージを入力してください" }, { status: 400 });
  }
  if (history[history.length - 1].role !== "user") {
    return NextResponse.json({ error: "不正なメッセージ形式です" }, { status: 400 });
  }

  const agentMode = Boolean(body.agentMode) && modelOption.provider === "openrouter";

  if (agentMode) {
    if (isRateLimited(`ai-studio-agent:${session.user.id}`, 8, 60_000)) {
      return NextResponse.json({ error: "エージェントモードの実行回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
    }

    type AgentMsg = ChatMessage | { role: "tool"; content: string; tool_call_id: string; name?: string };
    const conversation: AgentMsg[] = [{ role: "system", content: AGENT_SYSTEM_PROMPT }, ...history];
    const steps: { tool: string; args: Record<string, unknown>; result: string }[] = [];

    try {
      for (let step = 0; step < MAX_AGENT_STEPS; step++) {
        const msg = await callOpenRouterWithTools(
          conversation,
          AGENT_TOOLS,
          MAX_REPLY_TOKENS,
          modelOption.openRouterModel ? [modelOption.openRouterModel] : undefined
        );

        if (!msg.tool_calls || msg.tool_calls.length === 0) {
          const reply = (msg.content || "").trim() || "回答を生成できませんでした。もう一度お試しください";
          return NextResponse.json({ reply, model: modelOption.id, steps });
        }

        // モデルの発話(ツール呼び出し指示)を会話に積む
        conversation.push({ role: "assistant", content: msg.content ?? "", tool_calls: msg.tool_calls } as any);

        for (const call of msg.tool_calls.slice(0, 3)) {
          const name = call.function?.name || "unknown";
          let args: Record<string, unknown> = {};
          try {
            args = call.function?.arguments ? JSON.parse(call.function.arguments) : {};
          } catch {
            // 引数のパース失敗時は空引数のまま実行し、ツール側のエラーメッセージに任せる
          }
          const result = await executeTool(name, call.function?.arguments || "{}", {
            userId: session.user.id,
            isAdmin: !!(session.user as any).isAdmin,
          });
          const trimmedResult = result.length > MAX_TOOL_RESULT_CHARS ? result.slice(0, MAX_TOOL_RESULT_CHARS) + "…" : result;
          steps.push({ tool: name, args, result: trimmedResult });
          conversation.push({ role: "tool", tool_call_id: call.id, name, content: trimmedResult });
        }
      }

      // 上限ステップに達しても最終回答が出なかった場合、ツール呼び出しなしで最後にもう一度だけ聞く
      const finalMsg = await callOpenRouterWithTools(
        [...conversation, { role: "user", content: "これまでの情報をもとに、これ以上ツールを使わずに今分かる範囲で最終回答をまとめてください。" }],
        [],
        MAX_REPLY_TOKENS,
        modelOption.openRouterModel ? [modelOption.openRouterModel] : undefined
      );
      return NextResponse.json({
        reply: (finalMsg.content || "").trim() || "十分な情報が得られず、回答をまとめられませんでした",
        model: modelOption.id,
        steps,
      });
    } catch (err) {
      logger.error("AI Studio agent mode failed", {
        message: err instanceof Error ? err.message : String(err),
        model: modelOption.id,
      });
      return NextResponse.json({ error: "エージェントの実行に失敗しました。モデルを変えて試してみてください" }, { status: 502 });
    }
  }

  try {
    let reply: string;
    if (modelOption.provider === "gemini") {
      const transcript = [
        `[system]\n${systemPrompt}`,
        ...history.map((m) => `[${m.role}]\n${m.content}`),
      ].join("\n\n");
      reply = await callGemini(transcript, MAX_REPLY_TOKENS);
    } else {
      const messages: ChatMessage[] = [{ role: "system", content: systemPrompt }, ...history];
      reply = await callOpenRouter(
        messages,
        MAX_REPLY_TOKENS,
        modelOption.openRouterModel ? [modelOption.openRouterModel] : undefined
      );
    }
    return NextResponse.json({ reply, model: modelOption.id });
  } catch (err) {
    logger.error("AI Studio chat failed", {
      message: err instanceof Error ? err.message : String(err),
      model: modelOption.id,
    });
    return NextResponse.json({ error: "応答の生成に失敗しました。モデルを変えて試してみてください" }, { status: 502 });
  }
}
