import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import {
  callOpenRouter,
  callGemini,
  callGeminiParts,
  callOpenRouterWithTools,
  findChatModelOption,
  safeAiCall,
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
  "- 具体的なキーワード・話題についてXcord内の投稿を調べたいときは xcord_search_posts を使う\n" +
  "- 「一番面白い投稿は?」「おすすめは?」のようにキーワードのない主観的な質問には xcord_search_posts ではなく xcord_recent_posts を使う\n" +
  "- ユーザーの質問文に「@ユーザー名」のメンションが含まれていて、その人の投稿について聞かれている場合" +
  "(例:「@taro123 の投稿で一番面白いのは?」)は、必ず xcord_user_posts を使う。" +
  "プロフィールページのURL(/profile/ユーザー名 など)が貼られていても fetch_url では投稿本文は取得できないので使わない。" +
  "URLからユーザー名を読み取れる場合はそれを username 引数として渡してよい\n" +
  "- xcord_user_posts が「ユーザーが見つかりません」と返した場合、似た名前で1〜2回だけ言い換えて試してよいが、" +
  "それでも見つからなければ正直に「そのユーザーが見つかりません」と伝える(存在すると決めつけない)\n" +
  "- xcord_search_posts / xcord_recent_posts / xcord_user_posts の結果からXcordの投稿を紹介するときは、本文を長々引用せず「/post/投稿ID」のリンクを提示することを基本とする。" +
  "投稿を選んだ理由やどんな内容かの感想は、ユーザーが「感想」「どう思う」のように明示的に求めたときだけ短く添える\n" +
  "- xcord_recent_posts / xcord_user_posts で投稿を選ぶときは、いいね数などで機械的に1位を選ばず実際に本文を読んで選ぶ\n" +
  "- 同じような言い換えのキーワードで xcord_search_posts を何度も呼び直さない。1〜2回試して結果が空なら、別のツール(xcord_recent_posts など)に切り替えるか、その旨を正直に伝える\n" +
  "- ツールの結果が期待外れでも、分かる範囲で正直に答える(存在しないと断定できるほど確認できていなければ「確認できませんでした」と伝える)\n" +
  "- 十分な情報が集まったら、それ以上ツールを呼ばずに日本語で最終回答をまとめる";

const MAX_HISTORY_MESSAGES = 20;
const MAX_MESSAGE_LENGTH = 6000;
const MAX_REPLY_TOKENS = 2000;
const MAX_AGENT_STEPS = 5;
const MAX_TOOL_RESULT_CHARS = 3500;

// ---- AI Studio: ファイル添付(テキスト/画像) ----
// テキストファイルはそのまま本文に埋め込む。画像はGeminiで内容を説明文にしてから埋め込む
// (無料枠のOpenRouterモデルは画像入力に対応していないため、常にテキスト化して渡す)。
const MAX_ATTACHMENTS = 3;
const MAX_ATTACHMENT_NAME_LENGTH = 100;
const MAX_ATTACHMENT_TEXT_CHARS = 4000;
const MAX_TOTAL_ATTACHMENT_TEXT_CHARS = 9000;
const MAX_ATTACHMENT_IMAGES = 2;
const MAX_IMAGE_BASE64_CHARS = 7_000_000; // 約5.25MB(base64換算)
const ALLOWED_ATTACHMENT_IMAGE_MIME = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

interface RawAttachment {
  kind?: string;
  name?: string;
  content?: string;
  mimeType?: string;
  dataBase64?: string;
}

interface AttachmentNote {
  name: string;
  kind: "text" | "image";
  note: string;
}

function safeAttachmentName(name: unknown, fallback: string): string {
  const s = typeof name === "string" && name.trim() ? name.trim() : fallback;
  return s.length > MAX_ATTACHMENT_NAME_LENGTH ? s.slice(0, MAX_ATTACHMENT_NAME_LENGTH) + "…" : s;
}

function attachmentBlock(label: string, name: string, body: string): string {
  return `\n\n--- ${label}: ${name} ---\n${body}\n--- ここまで ---`;
}

async function describeAttachmentImage(mimeType: string, dataBase64: string): Promise<string> {
  const answer = await safeAiCall("describeAttachmentImage", () =>
    callGeminiParts(
      [
        {
          text:
            "この画像の内容を日本語で詳しく説明してください。書かれている文字、図表やグラフの数値、" +
            "コードのスクリーンショットならコード内容も、できるだけ正確に書き出してください。" +
            "読み取れない部分は推測せず「読み取れません」と書いてください。",
        },
        { inline_data: { mime_type: mimeType, data: dataBase64 } },
      ],
      700
    )
  );
  return answer || "(画像の解析に失敗しました)";
}

// 添付ファイル群を処理し、(a) モデルへの入力に追記するコンテキスト文字列と
// (b) クライアントに返して会話履歴として保存してもらうノート、の2つを返す。
async function processAttachments(
  rawAttachments: unknown,
  userId: string
): Promise<{ context: string; notes: AttachmentNote[] }> {
  const list: RawAttachment[] = Array.isArray(rawAttachments) ? rawAttachments.slice(0, MAX_ATTACHMENTS) : [];
  const notes: AttachmentNote[] = [];
  let context = "";
  let totalTextChars = 0;
  let imageCount = 0;

  if (list.length === 0) return { context, notes };

  if (isRateLimited(`ai-studio-attachment:${userId}`, 15, 60_000)) {
    throw new Error("RATE_LIMITED");
  }

  for (const raw of list) {
    if (raw && raw.kind === "text" && typeof raw.content === "string") {
      if (totalTextChars >= MAX_TOTAL_ATTACHMENT_TEXT_CHARS) continue;
      const name = safeAttachmentName(raw.name, "ファイル.txt");
      const remaining = MAX_TOTAL_ATTACHMENT_TEXT_CHARS - totalTextChars;
      const perFileLimit = Math.min(MAX_ATTACHMENT_TEXT_CHARS, remaining);
      const trimmed = raw.content.trim();
      let text = trimmed.slice(0, perFileLimit);
      if (trimmed.length > perFileLimit) text += "\n…(以下省略)";
      if (!text) continue;
      totalTextChars += text.length;
      context += attachmentBlock("添付ファイル", name, text);
      notes.push({ name, kind: "text", note: text });
    } else if (raw && raw.kind === "image" && typeof raw.dataBase64 === "string") {
      if (imageCount >= MAX_ATTACHMENT_IMAGES) continue;
      const name = safeAttachmentName(raw.name, "image.jpg");
      if (raw.dataBase64.length > MAX_IMAGE_BASE64_CHARS) {
        notes.push({ name, kind: "image", note: "(画像サイズが大きすぎるため解析を省略しました)" });
        continue;
      }
      const mimeType = ALLOWED_ATTACHMENT_IMAGE_MIME.has(raw.mimeType || "") ? (raw.mimeType as string) : "image/jpeg";
      imageCount++;
      const description = await describeAttachmentImage(mimeType, raw.dataBase64);
      context += attachmentBlock("添付画像", name, description);
      notes.push({ name, kind: "image", note: description });
    }
  }

  return { context, notes };
}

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

  let attachmentNotes: AttachmentNote[] = [];
  try {
    const processed = await processAttachments(body.attachments, session.user.id);
    attachmentNotes = processed.notes;
    if (processed.context) {
      const last = history[history.length - 1];
      history[history.length - 1] = { ...last, content: last.content + processed.context };
    }
  } catch (err) {
    if (err instanceof Error && err.message === "RATE_LIMITED") {
      return NextResponse.json(
        { error: "添付ファイルの処理回数が多すぎます。しばらくしてからお試しください" },
        { status: 429 }
      );
    }
    logger.error("AI Studio attachment processing failed", {
      message: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json({ error: "添付ファイルの処理に失敗しました" }, { status: 502 });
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
          return NextResponse.json({
            reply,
            model: modelOption.id,
            steps,
            ...(attachmentNotes.length ? { attachmentNotes } : {}),
          });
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
        ...(attachmentNotes.length ? { attachmentNotes } : {}),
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
    return NextResponse.json({
      reply,
      model: modelOption.id,
      ...(attachmentNotes.length ? { attachmentNotes } : {}),
    });
  } catch (err) {
    logger.error("AI Studio chat failed", {
      message: err instanceof Error ? err.message : String(err),
      model: modelOption.id,
    });
    return NextResponse.json({ error: "応答の生成に失敗しました。モデルを変えて試してみてください" }, { status: 502 });
  }
}
