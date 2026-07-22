// Xcord AI機能の共通ライブラリ。
// 各AI機能(メンション/チャンネル/要約/翻訳/検索/画像生成)はここを経由してAPIを呼ぶ。
//
// 必要な環境変数:
//   OPENROUTER_API_KEY … AIメンション/AIチャンネル/AI検索(無料枠モデルを使用)
//   GEMINI_API_KEY      … AI要約/AI翻訳
// Pollinations AI(画像生成)はAPIキー不要。
//
// キーが未設定の環境でも他機能が壊れないよう、呼び出し側は try/catch で握りつぶす想定。

import { logger } from "./logger";

export type AiProvider = "openrouter" | "gemini";

const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
// OpenRouterの無料枠モデル。将来的にサーバー設定から切替できるようにモデル名だけここに集約する。
const OPENROUTER_FREE_MODEL = process.env.OPENROUTER_MODEL || "meta-llama/llama-3.1-8b-instruct:free";

const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-1.5-flash";
const GEMINI_URL = (key: string) =>
  `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${key}`;

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

// ---- OpenRouter (AIメンション / AIチャンネル / AI検索) ----
export async function callOpenRouter(messages: ChatMessage[], maxTokens = 500): Promise<string> {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error("OPENROUTER_API_KEY が設定されていません");

  const res = await fetch(OPENROUTER_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "HTTP-Referer": process.env.NEXTAUTH_URL || "https://xcord.app",
      "X-Title": "Xcord AI",
    },
    body: JSON.stringify({
      model: OPENROUTER_FREE_MODEL,
      messages,
      max_tokens: maxTokens,
      temperature: 0.7,
    }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`OpenRouter error ${res.status}: ${text.slice(0, 300)}`);
  }
  const data = await res.json();
  const content = data?.choices?.[0]?.message?.content;
  if (!content) throw new Error("OpenRouterから応答が得られませんでした");
  return String(content).trim();
}

// ---- Gemini (AI要約 / AI翻訳) ----
export async function callGemini(prompt: string, maxTokens = 500): Promise<string> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error("GEMINI_API_KEY が設定されていません");

  const res = await fetch(GEMINI_URL(apiKey), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { maxOutputTokens: maxTokens, temperature: 0.4 },
    }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Gemini error ${res.status}: ${text.slice(0, 300)}`);
  }
  const data = await res.json();
  const content = data?.candidates?.[0]?.content?.parts?.map((p: any) => p.text).join("");
  if (!content) throw new Error("Geminiから応答が得られませんでした");
  return String(content).trim();
}

// ---- Pollinations AI (画像生成: AI Studio) ----
// APIキー不要。プロンプトをURLエンコードしてGET一発で画像バイトが返る。
export function buildPollinationsUrl(prompt: string, opts?: { width?: number; height?: number; seed?: number; model?: string }) {
  const params = new URLSearchParams();
  params.set("width", String(opts?.width ?? 768));
  params.set("height", String(opts?.height ?? 768));
  if (opts?.seed !== undefined) params.set("seed", String(opts.seed));
  params.set("model", opts?.model || "flux");
  params.set("nologo", "true");
  return `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?${params.toString()}`;
}

export async function fetchPollinationsImage(
  prompt: string,
  opts?: { width?: number; height?: number; seed?: number; model?: string }
): Promise<{ buffer: Buffer; contentType: string }> {
  const url = buildPollinationsUrl(prompt, opts);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Pollinations error ${res.status}`);
  const arrayBuffer = await res.arrayBuffer();
  return { buffer: Buffer.from(arrayBuffer), contentType: res.headers.get("content-type") || "image/jpeg" };
}

// ---- 共通ヘルパー ----

// AIチャット系(メンション/チャンネル)は現状OpenRouterのみサポート。
// providerは将来Geminiにも切り替えられるよう分岐だけ用意しておく。
export async function chatComplete(provider: AiProvider, messages: ChatMessage[], maxTokens = 500): Promise<string> {
  if (provider === "gemini") {
    const prompt = messages.map((m) => `[${m.role}]\n${m.content}`).join("\n\n");
    return callGemini(prompt, maxTokens);
  }
  return callOpenRouter(messages, maxTokens);
}

export async function safeAiCall<T>(label: string, fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch (err) {
    logger.error(`AI call failed: ${label}`, { message: err instanceof Error ? err.message : String(err) });
    return null;
  }
}
