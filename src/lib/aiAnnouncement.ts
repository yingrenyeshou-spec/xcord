// 「お知らせ投稿の自動作文」機能。
//
// 管理画面(/admin)で貯めたSiteUpdateNote(事実ベースの箇条書き)を、
// そのまま機械的に貼り付けるのではなく、AI(@Xcord)自身の言葉・文体で
// 1つの自然な告知投稿にまとめて書かせる。
//
// 安全側の設計: 新しい事実を作文させない。渡された更新メモに無い内容を
// 推測で付け足したり、項目を勝手に省略・誇張しないことを明示的に指示する。
// 生成に失敗した場合(全プロバイダ失敗・拒否/説教っぽい出力しか返らない場合)は、
// 従来通りの機械的な箇条書き形式にフォールバックする(捏造や空振りより安全な方を優先)。

import { AI_DISPLAY_NAME } from "./aiBot";
import { chatComplete, type ChatMessage } from "./ai";
import { getAiSettings, resolveAiProvider } from "./aiProviderRouter";
import { buildAiReplySteps, isGenericRefusal, isModeralizing } from "./aiReply";
import { logger } from "./logger";

const MAX_CHARS = 2000;

const SYSTEM_PROMPT = `あなたは「${AI_DISPLAY_NAME}」という名前のSNS「Xcord」に住むAIです。
今から、管理者が用意した「本日のアップデート内容」のメモをもとに、あなた自身の言葉でお知らせ投稿を1つ書きます。
Grokのように率直・自然体で、タメ口寄りの気さくな文体にしつつも、お知らせとして内容が正確に伝わることを最優先にしてください。
絶対に守ること:
- 渡された更新メモに書かれている項目は、1つも省略・追加・誇張・改変しない。すべての項目に触れる
- 事実として書かれていないことを推測で付け足さない(機能の詳細や理由を勝手に想像して書き足さない)
- 冒頭に短い一言(挨拶やその日の空気感程度)を置いてもよいが、長い前置きにはしない
- 各更新項目は「・」で始まる箇条書きにし、元のメモの意味を保ったまま自然な日本語に整える程度に留める
- 全体で${MAX_CHARS}文字以内。絵文字は使っても最大1〜2個、ハッシュタグは使わない
- 出力は投稿本文のみ(前置きの説明や「以下の通りです」のようなメタ発言は書かない)`;

function buildMessages(notes: string[]): ChatMessage[] {
  return [
    { role: "system", content: SYSTEM_PROMPT },
    {
      role: "user",
      content: `本日のアップデート内容(管理者メモ、原文。この内容だけを使ってお知らせ投稿を書いてください):\n${notes
        .map((n, i) => `${i + 1}. ${n}`)
        .join("\n")}`,
    },
  ];
}

function fallbackText(notes: string[]): string {
  const bullets = notes.map((n) => `・${n}`).join("\n");
  return `【本日のアップデートのお知らせ】\n${bullets}`.slice(0, MAX_CHARS);
}

// notesが空なら投稿すべき内容が無いので空文字を返す(呼び出し側で投稿をスキップする)。
export async function generateAnnouncementText(notes: string[]): Promise<string> {
  if (notes.length === 0) return "";
  const messages = buildMessages(notes);

  try {
    const settings = await getAiSettings();
    const preferred = await resolveAiProvider(settings.defaultProvider);
    const steps = buildAiReplySteps(preferred);

    for (const step of steps) {
      try {
        const modelsOverride =
          step.provider === "openrouter" && step.openRouterModel
            ? [step.openRouterModel]
            : step.provider === "groq" && step.groqModel
            ? [step.groqModel]
            : undefined;
        const text = await chatComplete(step.provider, messages, 700, modelsOverride, "announcement");
        const trimmed = text.trim();
        if (!trimmed || isGenericRefusal(trimmed) || isModeralizing(trimmed)) {
          logger.warn("aiAnnouncement: step produced refusal/moralizing/empty output, trying next step", {
            provider: step.provider,
          });
          continue;
        }
        return trimmed.length > MAX_CHARS ? `${trimmed.slice(0, MAX_CHARS)}…` : trimmed;
      } catch (err) {
        logger.error("aiAnnouncement: generation step failed, trying next step", {
          provider: step.provider,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
  } catch (err) {
    logger.error("aiAnnouncement: generation failed entirely, falling back to bullet list", {
      message: err instanceof Error ? err.message : String(err),
    });
  }

  // 全段失敗 → 従来の機械的な箇条書き形式にフォールバック(投稿自体は必ず行う)
  return fallbackText(notes);
}
