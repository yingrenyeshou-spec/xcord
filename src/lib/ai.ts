// Xcord AI機能の共通ライブラリ。
// 各AI機能(メンション/チャンネル/要約/翻訳/検索/画像生成)はここを経由してAPIを呼ぶ。
//
// 必要な環境変数:
//   OPENROUTER_API_KEY(S) … AIメンション/AIチャンネル/AI検索(無料枠モデルを使用)
//   GEMINI_API_KEY(S)      … AI要約/AI翻訳
// Pollinations AI(画像生成)はAPIキー不要。
//
// 複数キー対応:
//   OPENROUTER_API_KEYS="key1,key2,key3" のようにカンマ区切りで複数登録すると、
//   レート制限(429)やエラー発生時に自動で次のキーへフェイルオーバーする。
//   単一キーのみの場合は従来通り OPENROUTER_API_KEY / GEMINI_API_KEY でも動作する
//   (*_API_KEYS が設定されていればそちらを優先)。
//   成功したキーの次の番号から次回の呼び出しを開始するので、キー間で負荷も分散される。
//
// キーが未設定の環境でも他機能が壊れないよう、呼び出し側は try/catch で握りつぶす想定。

import { logger } from "./logger";

export type AiProvider = "openrouter" | "gemini";

const OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions";
// OpenRouterの無料枠モデル。将来的にサーバー設定から切替できるようにモデル名だけここに集約する。
// 実運用で確認できている無料枠モデルは google/gemma-4-31b-it:free と
// openai/gpt-oss-20b:free の2つ(他の無料モデルは提供終了/枠なしで使えないことが多い)。
// 雑談返信向け: どちらも会話・簡単なコード生成に使える汎用モデル。
// コード特化(poolside/laguna-*, cohere/north-mini-code)や安全性分類用
// (nvidia/nemotron-3.5-content-safety)、画像入力用(nemotron-nano-12b-v2-vl)は
// 雑談チャットには不向きなので除外。
// ※ 呼び出し側(callOpenRouter/callOpenRouterWithTools)は配列の先頭から順に試し、
//   「成功したらそこで確定」で以降のモデルは試さない(応答が来た時点で切替は起きず、
//   HTTPエラー/タイムアウト/空応答など明確な失敗時のみ次のモデルへフォールバックする)。
//   雑談・Grok風のノリはgemma-4-31bの方が自然なため、こちらを優先モデルにしている。
const OPENROUTER_FREE_MODEL = process.env.OPENROUTER_MODEL || "google/gemma-4-31b-it:free";
const OPENROUTER_FALLBACK_MODEL = "openai/gpt-oss-20b:free";
const OPENROUTER_MODELS = parseList(
  process.env.OPENROUTER_MODELS || `${OPENROUTER_FREE_MODEL},${OPENROUTER_FALLBACK_MODEL}`
);

const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const GEMINI_URL = (key: string) =>
  `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${key}`;

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

// ---- AI Studioチャット: 選択可能なモデル一覧 ----
// id はUIから渡ってくる識別子。provider="openrouter" の場合は openRouterModel を
// そのままOpenRouterへ渡す(サーバー側で許可リストとして検証するのに使う)。
// 無料枠で実際に動作確認できているモデルのみを載せる(gpt-oss-20b / gemma-4-31b)。
// coding: true のモデルはコーディング用途(複数ファイル生成・zip化)に向く想定。
export interface ChatModelOption {
  id: string;
  label: string;
  hint: string;
  provider: AiProvider;
  openRouterModel?: string;
  coding?: boolean;
}

export const CHAT_MODEL_OPTIONS: ChatModelOption[] = [
  {
    id: "auto",
    label: "おまかせ(自動選択)",
    hint: "gemma-4-31b / gpt-oss-20bから自動選択",
    provider: "openrouter",
    coding: true,
  },
  {
    id: "gpt-oss-20b",
    label: "GPT-OSS 20B",
    hint: "軽量・高速・コード生成もOK",
    provider: "openrouter",
    openRouterModel: "openai/gpt-oss-20b:free",
    coding: true,
  },
  {
    id: "gemma-4-31b",
    label: "Gemma 4 31B",
    hint: "やや高性能・コード生成もOK",
    provider: "openrouter",
    openRouterModel: "google/gemma-4-31b-it:free",
    coding: true,
  },
  {
    id: "gemini",
    label: "Gemini",
    hint: "要約/翻訳と同じモデル",
    provider: "gemini",
  },
];

export const DEFAULT_CHAT_MODEL_ID = "auto";

export function findChatModelOption(id: string | undefined): ChatModelOption {
  return CHAT_MODEL_OPTIONS.find((m) => m.id === id) || CHAT_MODEL_OPTIONS.find((m) => m.id === DEFAULT_CHAT_MODEL_ID)!;
}

// ---- APIキーの複数登録 & フェイルオーバー共通処理 ----

// "key1, key2,,key3" のようなカンマ区切り文字列をパースして配列にする。
// *_API_KEYS が空/未設定なら単一キーの環境変数(*_API_KEY)にフォールバックする。
function parseList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseApiKeys(multi: string | undefined, single: string | undefined): string[] {
  const raw = multi && multi.trim() ? multi : single;
  return parseList(raw);
}

const OPENROUTER_KEYS = parseApiKeys(process.env.OPENROUTER_API_KEYS, process.env.OPENROUTER_API_KEY);
const GEMINI_KEYS = parseApiKeys(process.env.GEMINI_API_KEYS, process.env.GEMINI_API_KEY);

// 無料枠モデルは混雑時に応答がとても遅くなることがある。タイムアウト無しだと
// Node側がいつまでも待ち続けてユーザー体感で「2分待たされる」状態になるため、
// 1回の試行あたりの上限を決めて、超えたら次のキー/失敗として扱う。
const AI_REQUEST_TIMEOUT_MS = Number(process.env.AI_REQUEST_TIMEOUT_MS || 20000);

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = AI_REQUEST_TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error(`timeout after ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// ラウンドロビン用のカーソル(プロセス内メモリ保持。再起動でリセットされるが問題ない)
let openRouterCursor = 0;
let geminiCursor = 0;

interface Cursor {
  get: () => number;
  set: (n: number) => void;
}

// keys を先頭(カーソル位置)から順に試し、失敗したら次のキーにフェイルオーバーする。
// 全キー失敗した場合は最後のエラーを投げる。
async function callWithKeyFailover<T>(
  label: string,
  keys: string[],
  cursor: Cursor,
  attempt: (apiKey: string, keyIndex: number) => Promise<T>
): Promise<T> {
  if (keys.length === 0) throw new Error(`${label} のAPIキーが設定されていません`);

  const start = cursor.get() % keys.length;
  let lastErr: unknown;

  for (let i = 0; i < keys.length; i++) {
    const idx = (start + i) % keys.length;
    const key = keys[idx];
    try {
      const result = await attempt(key, idx);
      // 次回はこのキーの次から開始する(負荷分散)
      cursor.set((idx + 1) % keys.length);
      return result;
    } catch (err) {
      lastErr = err;
      const message = err instanceof Error ? err.message : String(err);
      const isRateLimit = /\b429\b/.test(message);
      logger.error(`${label} call failed (key ${idx + 1}/${keys.length})`, {
        message,
        isRateLimit,
      });
      // レート制限でもそれ以外のエラーでも、次のキーがあればフェイルオーバーして続行
    }
  }

  // 全滅した場合もカーソルは進めておく(毎回同じキーから失敗し続けるのを避ける)
  cursor.set((start + 1) % keys.length);
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

// ---- OpenRouter (AIメンション / AIチャンネル / AI検索 / AI Studioチャット) ----
// modelsOverride を渡すと、環境変数由来の OPENROUTER_MODELS の代わりにそのモデル(群)を使う。
// (例: AI Studioチャットでユーザーが選んだモデル1つだけを試したい場合)
export async function callOpenRouter(
  messages: ChatMessage[],
  maxTokens = 500,
  modelsOverride?: string[]
): Promise<string> {
  const models = modelsOverride && modelsOverride.length > 0 ? modelsOverride : OPENROUTER_MODELS;
  return callWithKeyFailover("OpenRouter", OPENROUTER_KEYS, {
    get: () => openRouterCursor,
    set: (n) => (openRouterCursor = n),
  }, async (apiKey, keyIndex) => {
    let lastErr: unknown;

    for (const model of models) {
      try {
        const res = await fetchWithTimeout(OPENROUTER_URL, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
            "HTTP-Referer": process.env.NEXTAUTH_URL || "https://xcord.app",
            "X-Title": "Xcord AI",
          },
          body: JSON.stringify({
            model,
            messages,
            max_tokens: maxTokens,
            temperature: 0.7,
          }),
        });

        if (!res.ok) {
          const text = await res.text().catch(() => "");
          throw new Error(`OpenRouter error ${res.status} (${model}): ${text.slice(0, 300)}`);
        }
        const data = await res.json();
        const content = data?.choices?.[0]?.message?.content;
        if (!content) throw new Error(`OpenRouterから応答が得られませんでした (${model})`);
        return String(content).trim();
      } catch (err) {
        lastErr = err;
        const message = err instanceof Error ? err.message : String(err);
        if (models.length > 1) {
          logger.error(`OpenRouter model failed (key ${keyIndex + 1}/${OPENROUTER_KEYS.length}, model ${model})`, {
            message,
            isRateLimit: /\b429\b/.test(message),
          });
        }
      }
    }

    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
  });
}

// ---- OpenRouter tool calling (AI Studio エージェントモード用) ----
// callOpenRouter() はテキストのみを返すが、エージェントモードでは
// モデルが「ツールを呼びたい」と言ってきた場合(tool_calls)をハンドリングする必要があるため、
// レスポンスメッセージ全体(content / tool_calls)を返す版を別に用意する。
export interface OpenRouterToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface OpenRouterAgentMessage {
  role: "assistant";
  content: string | null;
  tool_calls?: OpenRouterToolCall[];
}

export async function callOpenRouterWithTools(
  messages: (ChatMessage | { role: "tool"; content: string; tool_call_id: string; name?: string })[],
  tools: any[],
  maxTokens = 800,
  modelsOverride?: string[]
): Promise<OpenRouterAgentMessage> {
  const models = modelsOverride && modelsOverride.length > 0 ? modelsOverride : OPENROUTER_MODELS;
  return callWithKeyFailover("OpenRouter", OPENROUTER_KEYS, {
    get: () => openRouterCursor,
    set: (n) => (openRouterCursor = n),
  }, async (apiKey, keyIndex) => {
    let lastErr: unknown;

    for (const model of models) {
      try {
        const res = await fetchWithTimeout(OPENROUTER_URL, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
            "HTTP-Referer": process.env.NEXTAUTH_URL || "https://xcord.app",
            "X-Title": "Xcord AI",
          },
          body: JSON.stringify({
            model,
            messages,
            max_tokens: maxTokens,
            temperature: 0.5,
            ...(tools && tools.length > 0 ? { tools, tool_choice: "auto" } : {}),
          }),
        });

        if (!res.ok) {
          const text = await res.text().catch(() => "");
          throw new Error(`OpenRouter error ${res.status} (${model}): ${text.slice(0, 300)}`);
        }
        const data = await res.json();
        const msg = data?.choices?.[0]?.message;
        if (!msg || (msg.content == null && !msg.tool_calls)) {
          throw new Error(`OpenRouterから応答が得られませんでした (${model})`);
        }
        return { role: "assistant", content: msg.content ?? null, tool_calls: msg.tool_calls };
      } catch (err) {
        lastErr = err;
        const message = err instanceof Error ? err.message : String(err);
        logger.error(`OpenRouter (tools) model failed (key ${keyIndex + 1}/${OPENROUTER_KEYS.length}, model ${model})`, {
          message,
          isRateLimit: /\b429\b/.test(message),
        });
      }
    }

    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
  });
}

// ---- Gemini (AI要約 / AI翻訳) ----
export async function callGeminiParts(parts: any[], maxTokens = 500): Promise<string> {
  return callWithKeyFailover("Gemini", GEMINI_KEYS, {
    get: () => geminiCursor,
    set: (n) => (geminiCursor = n),
  }, async (apiKey) => {
    const res = await fetchWithTimeout(GEMINI_URL(apiKey), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts }],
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
  });
}

export async function callGemini(prompt: string, maxTokens = 500): Promise<string> {
  return callGeminiParts([{ text: prompt }], maxTokens);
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
export async function chatComplete(
  provider: AiProvider,
  messages: ChatMessage[],
  maxTokens = 500,
  openRouterModelsOverride?: string[]
): Promise<string> {
  if (provider === "gemini") {
    const prompt = messages.map((m) => `[${m.role}]\n${m.content}`).join("\n\n");
    return callGemini(prompt, maxTokens);
  }
  return callOpenRouter(messages, maxTokens, openRouterModelsOverride);
}

export async function safeAiCall<T>(label: string, fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch (err) {
    logger.error(`AI call failed: ${label}`, { message: err instanceof Error ? err.message : String(err) });
    return null;
  }
}
