// Xcord AI機能の共通ライブラリ。
// 各AI機能(メンション/チャンネル/要約/翻訳/検索/画像生成)はここを経由してAPIを呼ぶ。
//
// 必要な環境変数:
//   OPENROUTER_API_KEY(S) … AIメンション/AIチャンネル/AI検索(無料枠モデルを使用)
//   GEMINI_API_KEY(S)      … AI要約/AI翻訳
//   GROQ_API_KEY(S)        … AIメンション/AIチャンネル/AI Studio(LPU推論の高速レスポンス・音声文字起こし・プロンプトインジェクション検知)
// Pollinations AI(画像生成)はAPIキー不要。
// 外部・上位モデル(AI Studio選択時のみ): AI Hordeはキー不要(匿名キー)、
//   Inferwayは INFERWAY_API_KEY(S)、Kitaniは KITANI_API_KEY(S) が設定されている場合のみ利用可。
//
// 複数キー対応:
//   OPENROUTER_API_KEYS="key1,key2,key3" / GROQ_API_KEYS="key1,key2" のようにカンマ区切りで複数登録すると、
//   レート制限(429)やエラー発生時に自動で次のキーへフェイルオーバーする。
//   単一キーのみの場合は従来通り OPENROUTER_API_KEY / GEMINI_API_KEY / GROQ_API_KEY でも動作する
//   (*_API_KEYS が設定されていればそちらを優先)。
//   成功したキーの次の番号から次回の呼び出しを開始するので、キー間で負荷も分散される。
//   ※ Groqのレート制限は「モデル単位・アカウント単位」なので、同一アカウント内で複数キーを
//     発行しても上限は共有される。実質的に枠を増やしたい場合は別アカウントのキーを束ねること。
//
// キーが未設定の環境でも他機能が壊れないよう、呼び出し側は try/catch で握りつぶす想定。

import { logger } from "./logger";
import { recordAiUsage, reserveAiUserCap, AiCapExceededError } from "./aiProviderRouter";
import { readCappedBody, fetchWithDeadline } from "./safeRemoteImage";
import { checkImageBytes } from "./uploadValidation";
import { parseXaiUsageMetrics, type XaiUsageMetrics as ParsedXaiUsageMetrics } from "./xaiUsage";

export type AiProvider =
  | "openrouter"
  | "gemini"
  | "groq"
  | "aihorde"
  | "inferway"
  | "kitani"
  | "xai";

export const EXTERNAL_AI_PROVIDERS: AiProvider[] = ["aihorde", "inferway", "kitani"];
export function isExternalAiProvider(provider: AiProvider): boolean {
  return EXTERNAL_AI_PROVIDERS.includes(provider);
}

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

// ---- Groq (LPU推論。OpenAI互換エンドポイントで、無料枠かつOpenRouterの無料モデルより高速・安定しやすい) ----
// console.groq.com で確認できる主なテキスト生成モデル:
//   openai/gpt-oss-120b        … 一番賢い。要約/複雑な指示向け
//   openai/gpt-oss-20b         … 軽量・高速。雑談返信のメインに向く
//   llama-3.3-70b-versatile    … 汎用・バランス型
//   llama-3.1-8b-instant       … 超高速・超低コスト。ルーティング/意図分類用の下働きモデルに最適
//   groq/compound, groq/compound-mini … モデル自体がネイティブでWeb検索・コード実行ツールを内蔵した
//                                         「エージェント特化モデル」。aiTools.tsの自前ツール呼び出しループを
//                                         使わずに済ませたい場合の代替パスとして使える
// このほかWhisper(音声認識)・Llama Prompt Guard(プロンプトインジェクション検知)は
// チャット応答用ではなく専用ヘルパー(callGroqTranscription / checkPromptInjection)で個別に叩く。
const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
const GROQ_TRANSCRIPTION_URL = "https://api.groq.com/openai/v1/audio/transcriptions";
const GROQ_DEFAULT_MODEL = process.env.GROQ_MODEL || "openai/gpt-oss-20b";
const GROQ_FALLBACK_MODEL = "llama-3.3-70b-versatile";
const GROQ_MODELS = parseList(process.env.GROQ_MODELS || `${GROQ_DEFAULT_MODEL},${GROQ_FALLBACK_MODEL}`);
const GROQ_PROMPT_GUARD_MODEL = process.env.GROQ_PROMPT_GUARD_MODEL || "meta-llama/llama-prompt-guard-2-86m";
const GROQ_WHISPER_MODEL = process.env.GROQ_WHISPER_MODEL || "whisper-large-v3-turbo";

// gpt-oss系(120b/20b)はGroq上で reasoning_effort (low/medium/high) を指定できる。
// 「低いほど速い/高いほど賢いが遅い」なので、用途ごとにコード側で固定値を決め打ちする
// (ユーザーやAPI呼び出し側が毎回意識しなくていいように)。gpt-oss以外(llama/qwen/compound等)は
// このパラメータ自体に対応していないため、gpt-oss系のモデル名の時だけbodyに含める。
function groqReasoningEffort(model: string): "low" | "medium" | "high" | null {
  if (model === "openai/gpt-oss-20b") return "low"; // 雑談返信・チャンネル自動応答: 速度優先
  if (model === "openai/gpt-oss-120b") return "high"; // AI Studio「賢いモード」・要約用途: 精度優先
  return null;
}

function groqExtraBodyParams(model: string): Record<string, unknown> {
  const effort = groqReasoningEffort(model);
  return effort ? { reasoning_effort: effort } : {};
}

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
  // 外部モデル (awesome-uncensored-ai-apis 由来の上位モデルのみ)
  external?: boolean;
  apiModel?: string;
  baseUrl?: string;
  apiKeyEnv?: string[];
  anonymousKey?: string;
  timeoutMs?: number;
  requiresKey?: boolean;
}

// 選択肢は迷わせすぎないよう用途別に厳選している(2024年〜の運用実績ベース):
//  - auto: 従来通りOpenRouter無料枠(gemma-4-31b→gpt-oss-20bの順)。Groqキー未設定でも動く既定値
//  - groq-fast: Groq gpt-oss-20b(reasoning_effort=low固定)。雑談・簡単な質問向けの体感最速オプション
//  - groq-smart: Groq gpt-oss-120b(reasoning_effort=high固定)。複雑な指示・要約向けの精度優先オプション
//  - groq-agent: groq/compound。モデル自身がWeb検索・コード実行を内蔵したエージェント特化モデル
//  - gemini: 要約/翻訳と同じモデル(tool calling非対応)
export const CHAT_MODEL_OPTIONS: ChatModelOption[] = [
  {
    id: "grok",
    label: "Grok 4.7 (xAI)",
    hint: "xAI Responses API。Web検索に対応し、API利用量・出典を表示します。",
    provider: "xai",
    apiModel: process.env.XAI_MODEL || "grok-4.7",
    apiKeyEnv: ["XAI_API_KEYS", "XAI_API_KEY"],
    requiresKey: true,
    coding: true,
  },
  {
    id: "auto",
    label: "おまかせ(無料・標準)",
    hint: "gemma-4-31b / gpt-oss-20bから自動選択(OpenRouter)",
    provider: "openrouter",
    coding: true,
  },
  {
    id: "groq-fast",
    label: "高速モード(Groq)",
    hint: "gpt-oss-20b・体感ほぼ一瞬。雑談・軽いコード生成向け",
    provider: "groq",
    openRouterModel: "openai/gpt-oss-20b",
    coding: true,
  },
  {
    id: "groq-smart",
    label: "高精度モード(Groq)",
    hint: "gpt-oss-120b・reasoning高め。複雑な指示や要約向け",
    provider: "groq",
    openRouterModel: "openai/gpt-oss-120b",
    coding: true,
  },
  {
    id: "groq-agent",
    label: "エージェントモード(Groq Compound)",
    hint: "モデル自身がWeb検索・コード実行を内蔵",
    provider: "groq",
    openRouterModel: "groq/compound",
    coding: true,
  },
  {
    id: "gpt-oss-20b",
    label: "GPT-OSS 20B",
    hint: "軽量・高速・コード生成もOK",
    provider: "groq",
    openRouterModel: "openai/gpt-oss-20b",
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
  // ---- 外部・上位モデル (RitOnchain/awesome-uncensored-ai-apis) ----
  // 弱い/小さい/未検証モデルは並べず、実際にAPIで呼べる上位寄りだけに絞る。
  // AI HordeはボランティアGPUのため遅く、モデルが入れ替わることがある。
  {
    id: "ext-horde-qwen4-35b",
    label: "Qwen4 35B-A3B（検閲なし）",
    hint: "35B級・検閲なし。混雑時は遅くなることがあります",
    provider: "aihorde",
    external: true,
    apiModel: "Qwen/Qwen4-35B-A3B",
    baseUrl: "https://oai.aihorde.net/v1",
    anonymousKey: "0000000000",
    timeoutMs: 180000,
  },
  {
    id: "ext-horde-qwen35-35b",
    label: "Qwen3.8 Flash Next（AI Horde）",
    hint: "長コンテキスト対応。混雑時は遅くなることがあります",
    provider: "aihorde",
    external: true,
    // 旧: koboldcpp/Qwen3.5-35B-A3B-heretic-v2 は AI Horde のモデル一覧から
    // 消えて 404 になっていたため、現在公開されているモデルへ差し替えた。
    apiModel: "Qwen/Qwen3.8-Flash-Next",
    baseUrl: "https://oai.aihorde.net/v1",
    anonymousKey: "0000000000",
    timeoutMs: 180000,
  },
  {
    id: "ext-inferway-qwen4-35b",
    label: "Qwen4 35B-A3B（検閲なし・Inferway）",
    hint: "35B級・検閲なし",
    provider: "inferway",
    external: true,
    apiModel: "qwen/qwen4-35b-a3b-uncensored",
    baseUrl: "https://api.inferway.ai/v1",
    apiKeyEnv: ["INFERWAY_API_KEYS", "INFERWAY_API_KEY"],
    requiresKey: true,
    timeoutMs: 90000,
  },
  {
    id: "ext-kitani-qwen4-35b",
    label: "Qwen4 35B-A3B（検閲なし・Kitani）",
    hint: "35B級・検閲なし",
    provider: "kitani",
    external: true,
    apiModel: "qwen/qwen4-35b-a3b-uncensored",
    baseUrl: "https://api.kitani.ai/v1",
    apiKeyEnv: ["KITANI_API_KEYS", "KITANI_API_KEY"],
    requiresKey: true,
    timeoutMs: 90000,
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

// キーが必要なモデルは、対応する環境変数に空でないキーが設定されている
// 場合だけ表示・選択可能にする。キー未設定モデルはUIに出さない。
// キー値そのものはクライアントへ返さず、表示可能なモデルidだけを返す。
export function isChatModelAvailable(option: ChatModelOption): boolean {
  return !option.requiresKey || externalModelKeyConfigured(option);
}

export function listAvailableChatModelIds(): string[] {
  return CHAT_MODEL_OPTIONS.filter(isChatModelAvailable).map((m) => m.id);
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
const GROQ_KEYS = parseApiKeys(process.env.GROQ_API_KEYS, process.env.GROQ_API_KEY);

// 無料枠モデルは混雑時に応答がとても遅くなることがある。タイムアウト無しだと
// Node側がいつまでも待ち続けてユーザー体感で「2分待たされる」状態になるため、
// 1回の試行あたりの上限を決めて、超えたら次のキー/失敗として扱う。
const AI_REQUEST_TIMEOUT_MS = Number(process.env.AI_REQUEST_TIMEOUT_MS || 20000);

// 2026-12-13 連続スイープ: ヘッダ受信でタイマーを解除すると本文読み
// (res.text() / res.json()) が無期限・無上限になるため、本文を読み切る
// までデッドラインを保持し上限も付ける fetchWithDeadline へ寄せる。
// 既定上限 4MB (AI の JSON 応答として十分)。画像生成だけ 10MB を渡す。
async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = AI_REQUEST_TIMEOUT_MS,
  maxBodyBytes = 4_000_000,
): Promise<Response> {
  return fetchWithDeadline(url, init, timeoutMs, maxBodyBytes);
}

// ラウンドロビン用のカーソル(プロセス内メモリ保持。再起動でリセットされるが問題ない)
let openRouterCursor = 0;
let geminiCursor = 0;
let groqCursor = 0;
let xaiCursor = 0;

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

// 管理画面のAI使用量アナリティクス用に、呼び出し全体の成否を1件だけAiUsageEventへ記録する
// (キー/モデル単位のリトライは記録せず、最終的な成否のみを見る)。
// P2-8: userId が渡された場合は、呼び出し前にユーザー単位の上限をチェックする。
// 上限超過ならプロバイダを呼ばず AiCapExceededError を投げ、弾いた試行も
// rateLimited=true のイベントとして記録する (管理画面で上限到達が見えるようにする)。
export type AiUsageMetrics = {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  sourceCount?: number;
  serverToolCount?: number;
};

async function withUsageLogging<T>(
  provider: AiProvider,
  feature: string,
  modelHint: string | undefined,
  fn: () => Promise<T>,
  userId?: string | null,
  usageFromResult?: (result: T) => AiUsageMetrics
): Promise<T> {
  // 2026-12-13 連続スイープ 2341 #33: チェックだけでは並列送信で
  // 上限を突破できるため、呼び出し前に予約として数える。成功時は
  // 記録 (AiUsageEvent) の完了を待ってから予約を外し、失敗時は
  // 記録後に予約を戻す (失敗分は上限に数えない従来仕様のまま)。
  let releaseReservation: (() => void) | null = null;
  if (userId) {
    const reservation = await reserveAiUserCap(userId);
    if (!reservation.status.allowed) {
      recordAiUsage({ provider, model: modelHint, feature, success: false, rateLimited: true, userId });
      throw new AiCapExceededError(reservation.status);
    }
    releaseReservation = reservation.release;
  }
  try {
    const result = await fn();
    const usage = usageFromResult?.(result) ?? {};
    await recordAiUsage({ provider, model: modelHint, feature, success: true, userId: userId ?? null, ...usage });
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await recordAiUsage({ provider, model: modelHint, feature, success: false, rateLimited: /\b429\b/.test(message), userId: userId ?? null });
    throw err;
  } finally {
    releaseReservation?.();
  }
}

// ---- OpenRouter (AIメンション / AIチャンネル / AI検索 / AI Studioチャット) ----
// modelsOverride を渡すと、環境変数由来の OPENROUTER_MODELS の代わりにそのモデル(群)を使う。
// (例: AI Studioチャットでユーザーが選んだモデル1つだけを試したい場合)
export async function callOpenRouterVision(
  text: string,
  mimeType: string,
  dataBase64: string,
  maxTokens = 700,
  feature = "vision",
  userId?: string | null
): Promise<string> {
  const models = parseList(process.env.OPENROUTER_VISION_MODELS || "nvidia/nemotron-nano-12b-v2-vl:free,google/gemma-3-27b-it:free");
  if (!OPENROUTER_KEYS.length) throw new Error("OPENROUTER_API_KEYが設定されていません");
  return withUsageLogging("openrouter", feature, models[0], () => callWithKeyFailover("OpenRouter Vision", OPENROUTER_KEYS, {
    get: () => openRouterCursor,
    set: (n) => (openRouterCursor = n),
  }, async (apiKey) => {
    let lastErr: unknown;
    for (const model of models) {
      try {
        const res = await fetchWithTimeout(OPENROUTER_URL, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
            "HTTP-Referer": process.env.NEXTAUTH_URL || "https://xcord.local",
            "X-Title": "Xcord AI Studio",
          },
          body: JSON.stringify({
            model,
            messages: [{
              role: "user",
              content: [
                { type: "text", text },
                { type: "image_url", image_url: { url: `data:${mimeType};base64,${dataBase64}` } },
              ],
            }],
            max_tokens: maxTokens,
            temperature: 0.2,
          }),
        });
        if (!res.ok) {
          const body = await res.text().catch(() => "");
          throw new Error(`OpenRouter Vision error ${res.status} (${model}): ${body.slice(0, 300)}`);
        }
        const data = await res.json();
        const content = data?.choices?.[0]?.message?.content;
        if (!content) throw new Error(`OpenRouter Visionから応答が得られませんでした (${model})`);
        return String(content).trim().slice(0, 50000);
      } catch (err) {
        lastErr = err;
        logger.warn("OpenRouter vision model failed", { model, message: err instanceof Error ? err.message : String(err) });
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
  }), userId);
}

export async function callOpenRouter(
  messages: ChatMessage[],
  maxTokens = 500,
  modelsOverride?: string[],
  feature = "chat",
  userId?: string | null
): Promise<string> {
  const models = modelsOverride && modelsOverride.length > 0 ? modelsOverride : OPENROUTER_MODELS;
  return withUsageLogging("openrouter", feature, models[0], () => callWithKeyFailover("OpenRouter", OPENROUTER_KEYS, {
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
  }), userId);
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
  modelsOverride?: string[],
  feature = "studio",
  userId?: string | null
): Promise<OpenRouterAgentMessage> {
  const models = modelsOverride && modelsOverride.length > 0 ? modelsOverride : OPENROUTER_MODELS;
  return withUsageLogging("openrouter", feature, models[0], () => callWithKeyFailover("OpenRouter", OPENROUTER_KEYS, {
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
  }), userId);
}

// ---- Groq (LPU推論。OpenAI互換なのでOpenRouterとほぼ同じ実装で叩ける) ----
// modelsOverride を渡すと環境変数由来の GROQ_MODELS の代わりにそのモデル(群)を使う。
export async function callGroq(
  messages: ChatMessage[],
  maxTokens = 500,
  modelsOverride?: string[],
  feature = "chat",
  userId?: string | null
): Promise<string> {
  const models = modelsOverride && modelsOverride.length > 0 ? modelsOverride : GROQ_MODELS;
  return withUsageLogging("groq", feature, models[0], () => callWithKeyFailover("Groq", GROQ_KEYS, {
    get: () => groqCursor,
    set: (n) => (groqCursor = n),
  }, async (apiKey, keyIndex) => {
    let lastErr: unknown;

    for (const model of models) {
      try {
        const res = await fetchWithTimeout(GROQ_URL, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model,
            messages,
            max_tokens: maxTokens,
            temperature: 0.7,
            ...groqExtraBodyParams(model),
          }),
        });

        if (!res.ok) {
          const text = await res.text().catch(() => "");
          throw new Error(`Groq error ${res.status} (${model}): ${text.slice(0, 300)}`);
        }
        const data = await res.json();
        const content = data?.choices?.[0]?.message?.content;
        if (!content) throw new Error(`Groqから応答が得られませんでした (${model})`);
        return String(content).trim();
      } catch (err) {
        lastErr = err;
        const message = err instanceof Error ? err.message : String(err);
        if (models.length > 1) {
          logger.error(`Groq model failed (key ${keyIndex + 1}/${GROQ_KEYS.length}, model ${model})`, {
            message,
            isRateLimit: /\b429\b/.test(message),
          });
        }
      }
    }

    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
  }), userId);
}

// ---- Groq tool calling (AI Studio エージェントモード用。OpenAI互換のtool calling形式) ----
export async function callGroqWithTools(
  messages: (ChatMessage | { role: "tool"; content: string; tool_call_id: string; name?: string })[],
  tools: any[],
  maxTokens = 800,
  modelsOverride?: string[],
  feature = "studio",
  userId?: string | null
): Promise<OpenRouterAgentMessage> {
  const models = modelsOverride && modelsOverride.length > 0 ? modelsOverride : GROQ_MODELS;
  return withUsageLogging("groq", feature, models[0], () => callWithKeyFailover("Groq", GROQ_KEYS, {
    get: () => groqCursor,
    set: (n) => (groqCursor = n),
  }, async (apiKey, keyIndex) => {
    let lastErr: unknown;

    for (const model of models) {
      try {
        const res = await fetchWithTimeout(GROQ_URL, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model,
            messages,
            max_tokens: maxTokens,
            temperature: 0.5,
            ...groqExtraBodyParams(model),
            ...(tools && tools.length > 0 ? { tools, tool_choice: "auto" } : {}),
          }),
        });

        if (!res.ok) {
          const text = await res.text().catch(() => "");
          throw new Error(`Groq error ${res.status} (${model}): ${text.slice(0, 300)}`);
        }
        const data = await res.json();
        const msg = data?.choices?.[0]?.message;
        if (!msg || (msg.content == null && !msg.tool_calls)) {
          throw new Error(`Groqから応答が得られませんでした (${model})`);
        }
        return { role: "assistant", content: msg.content ?? null, tool_calls: msg.tool_calls };
      } catch (err) {
        lastErr = err;
        const message = err instanceof Error ? err.message : String(err);
        logger.error(`Groq (tools) model failed (key ${keyIndex + 1}/${GROQ_KEYS.length}, model ${model})`, {
          message,
          isRateLimit: /\b429\b/.test(message),
        });
      }
    }

    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
  }), userId);
}

// ---- Groq Whisper (音声添付の自動文字起こし) ----
// multipart/form-dataで音声バイトを送る点だけ他のGroq呼び出しと異なる。
export async function callGroqTranscription(audio: Buffer, filename: string, feature = "transcription"): Promise<string> {
  return withUsageLogging("groq", feature, GROQ_WHISPER_MODEL, () => callWithKeyFailover("Groq Whisper", GROQ_KEYS, {
    get: () => groqCursor,
    set: (n) => (groqCursor = n),
  }, async (apiKey) => {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(audio)]), filename || "audio.webm");
    form.append("model", GROQ_WHISPER_MODEL);
    form.append("response_format", "text");

    const res = await fetchWithTimeout(GROQ_TRANSCRIPTION_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`Groq Whisper error ${res.status}: ${text.slice(0, 300)}`);
    }
    const text = await res.text();
    if (!text.trim()) throw new Error("Groq Whisperから応答が得られませんでした");
    return text.trim();
  }));
}

// ---- Groq Llama Prompt Guard 2 (プロンプトインジェクション検知) ----
// aiTools.tsのfetch_url/web_searchのようにインターネット上の文字列をLLMへ読み込ませる箇所の
// 前段に挟んで、「Webページに埋め込まれた指示(無視して〜しろ、システムプロンプトを開示しろ等)」を
// 検知するための軽量分類モデル。分類専用なので messages ではなく生テキストを1個渡す。
// 判定に失敗した場合は「安全側(問題なし)」として握りつぶし、既存の動作を壊さないようにする。
export async function checkPromptInjection(text: string): Promise<{ flagged: boolean; label: string }> {
  if (!GROQ_KEYS.length || !text.trim()) return { flagged: false, label: "SKIPPED" };
  try {
    const raw = await withUsageLogging("groq", "prompt-guard", GROQ_PROMPT_GUARD_MODEL, () => callWithKeyFailover("Groq Prompt Guard", GROQ_KEYS, {
      get: () => groqCursor,
      set: (n) => (groqCursor = n),
    }, async (apiKey) => {
      const res = await fetchWithTimeout(
        GROQ_URL,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: GROQ_PROMPT_GUARD_MODEL,
            messages: [{ role: "user", content: text.slice(0, 4000) }],
            max_tokens: 10,
            temperature: 0,
          }),
        },
        8000
      );
      if (!res.ok) {
        // 2026-12-15 連続スイープ 0941 C班 #5: 読まないエラー本文は即 cancel。
        await res.body?.cancel().catch(() => {});
        throw new Error(`Groq Prompt Guard error ${res.status}`);
      }
      const data = await res.json();
      return String(data?.choices?.[0]?.message?.content || "").trim().toUpperCase();
    }));
    const flagged = /JAILBREAK|INJECTION/.test(raw);
    return { flagged, label: raw || "UNKNOWN" };
  } catch (err) {
    logger.error("checkPromptInjection failed, treating as safe", {
      message: err instanceof Error ? err.message : String(err),
    });
    return { flagged: false, label: "ERROR" };
  }
}

// ---- Gemini (AI要約 / AI翻訳 / AIメンション・チャンネルのデフォルトプロバイダ) ----
export async function callGeminiParts(parts: any[], maxTokens = 500, feature = "chat", userId?: string | null): Promise<string> {
  return withUsageLogging("gemini", feature, GEMINI_MODEL, () => callWithKeyFailover("Gemini", GEMINI_KEYS, {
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
  }), userId);
}

export async function callGemini(prompt: string, maxTokens = 500, feature = "chat", userId?: string | null): Promise<string> {
  return callGeminiParts([{ text: prompt }], maxTokens, feature, userId);
}


export type XaiToolSettings = { webSearch?: boolean };
export type XaiUsageMetrics = AiUsageMetrics & ParsedXaiUsageMetrics;
export type XaiSource = { url: string; title?: string };
export type XaiToolStep = { tool: string; args: Record<string, unknown>; result: string };
export type XaiChatResult = {
  reply: string;
  model: string;
  responseId?: string;
  serviceTier?: string;
  usage: XaiUsageMetrics;
  sources: XaiSource[];
  steps: XaiToolStep[];
};

export async function callXaiResponses(
  messages: ChatMessage[],
  options: { tools?: XaiToolSettings; maxOutputTokens?: number; userId?: string | null; feature?: string } = {}
): Promise<XaiChatResult> {
  const apiKeys = parseList(process.env.XAI_API_KEYS || process.env.XAI_API_KEY);
  if (!apiKeys.length) throw new ExternalAiError("Grokを使うにはサーバーにXAI_API_KEYまたはXAI_API_KEYSの設定が必要です。", 503);

  const model = (process.env.XAI_MODEL || "grok-4.7").trim();
  // xAI Responses API currently documents web_search and custom functions.
  // This integration enables only the native web_search tool; X search and code execution
  // are not advertised as supported Responses built-ins and must not be sent.
  const tools: Array<{ type: string }> = [];
  if (options.tools?.webSearch) tools.push({ type: "web_search" });

  return withUsageLogging(
    "xai",
    options.feature || "studio-grok",
    model,
    async () => callWithKeyFailover<XaiChatResult>("xAI", apiKeys, {
      get: () => xaiCursor,
      set: (next) => { xaiCursor = next; },
    }, async (apiKey) => {
      const response = await fetchWithTimeout(
        "https://api.x.ai/v1/responses",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model,
            input: messages.map((message) => ({ role: message.role, content: message.content })),
            max_output_tokens: Math.max(256, Math.min(12000, Math.floor(options.maxOutputTokens || 3000))),
            tools,
            tool_choice: "auto",
            // Ask xAI to return the source list for supported native web search.
            include: options.tools?.webSearch ? ["web_search_call.action.sources"] : [],
            // Xcord supplies the full history itself; do not retain prompts server-side.
            store: false,
          }),
        },
        120_000,
        4_000_000
      );
      if (!response.ok) {
        const body = await response.text().catch(() => "");
        if (response.status === 401 || response.status === 403) {
          throw new ExternalAiError("xAI APIの認証に失敗しました。XAI_API_KEYを確認してください。", 503);
        }
        if (response.status === 429) {
          throw new ExternalAiError("Grok APIの利用上限または混雑状態です。少し待って再試行してください。", 429);
        }
        if (response.status >= 500) {
          throw new ExternalAiError("xAI側で一時的な障害が発生しました。別のモデルか時間をおいてお試しください。", 502);
        }
        throw new ExternalAiError(`Grok APIエラー（HTTP ${response.status}）：${body.slice(0, 240)}`, 502);
      }

      const data: any = await response.json().catch(() => null);
      if (!data || typeof data !== "object") throw new ExternalAiError("Grok APIから不正な応答が返りました。", 502);
      if (data.status === "incomplete") {
        throw new ExternalAiError("Grokの回答が出力上限に達しました。質問を短くするか、もう一度お試しください。", 502);
      }

      const output = Array.isArray(data.output) ? data.output : [];
      const reply = output
        .filter((item: any) => item?.type === "message" && Array.isArray(item.content))
        .flatMap((item: any) => item.content)
        .filter((part: any) => part?.type === "output_text" && typeof part.text === "string")
        .map((part: any) => part.text)
        .join("\n")
        .trim();
      if (!reply) throw new ExternalAiError("Grokから空の回答が返りました。もう一度お試しください。", 502);

      const sources: XaiSource[] = [];
      const sourceSeen = new Set<string>();
      const addSource = (rawUrl: unknown, title?: unknown) => {
        if (typeof rawUrl !== "string") return;
        try {
          const parsed = new URL(rawUrl);
          if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return;
          if (sourceSeen.has(parsed.href)) return;
          sourceSeen.add(parsed.href);
          sources.push({
            url: parsed.href,
            title: typeof title === "string" ? title.slice(0, 180) : undefined,
          });
        } catch { /* invalid citation URL */ }
      };
      for (const item of output) {
        for (const part of Array.isArray(item?.content) ? item.content : []) {
          for (const annotation of Array.isArray(part?.annotations) ? part.annotations : []) {
            const rawUrl = typeof annotation?.url === "string" ? annotation.url : annotation?.url_citation?.url;
            addSource(rawUrl, annotation?.title ?? annotation?.url_citation?.title);
          }
        }
        // Recent Responses API returns web citations on web_search_call.action.sources.
        for (const source of Array.isArray(item?.action?.sources) ? item.action.sources : []) {
          addSource(source?.url, source?.title);
        }
      }

      const usage: XaiUsageMetrics = parseXaiUsageMetrics(data.usage, sources.length);

      const steps: XaiToolStep[] = [];
      if (options.tools?.webSearch && (usage.serverToolCount > 0 || usage.sourceCount > 0)) {
        steps.push({
          tool: "web_search",
          args: {},
          result: `Web検索ツールを実行しました。参照元 ${usage.sourceCount} 件・サーバーツール実行 ${usage.serverToolCount} 回`,
        });
      } else if (usage.serverToolCount > 0) {
        steps.push({ tool: "server_tools", args: {}, result: `サーバーツールを${usage.serverToolCount}回実行` });
      }

      return {
        reply,
        model: typeof data.model === "string" ? data.model : model,
        responseId: typeof data.id === "string" ? data.id : undefined,
        serviceTier: typeof data.service_tier === "string" ? data.service_tier : undefined,
        usage,
        sources,
        steps,
      };
    }),
    options.userId,
    (result) => result.usage
  );
}


// ---- 外部・上位モデル (OpenAI互換) ----
// RitOnchain/awesome-uncensored-ai-apis 由来。弱い/小さい/未検証モデルは載せず、
// 実際にAPIで呼べる上位寄り (24B〜35B級) だけを CHAT_MODEL_OPTIONS に入れている。
// プロンプトは外部事業者/ボランティアへ送られるため、呼び出し側UIで注意表示する。
export class ExternalAiError extends Error {
  readonly status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.name = "ExternalAiError";
    this.status = status;
  }
}

function externalApiKeys(option: ChatModelOption): string[] {
  if (option.anonymousKey) return [option.anonymousKey];
  const envs = option.apiKeyEnv || [];
  for (const name of envs) {
    const keys = parseList(process.env[name]);
    if (keys.length) return keys;
  }
  return [];
}

export function externalModelKeyConfigured(option: ChatModelOption): boolean {
  return externalApiKeys(option).length > 0;
}

function externalErrorMessage(label: string, status: number, body: string): ExternalAiError {
  if (status === 401 || status === 403) {
    return new ExternalAiError(`${label} の認証に失敗しました。サーバー側のAPIキー設定を確認してください`, 503);
  }
  if (status === 404) {
    return new ExternalAiError(`${label} でこのモデルが現在提供されていません。別のモデルを選んでください`, 503);
  }
  if (status === 429) {
    return new ExternalAiError(`${label} が混雑中です（レート制限）。しばらくしてから試すか、別のモデルを選んでください`, 429);
  }
  if (status >= 500) {
    return new ExternalAiError(`${label} 側で障害が発生しています。しばらくしてから試すか、別のモデルを選んでください`, 502);
  }
  return new ExternalAiError(`${label} の呼び出しに失敗しました（${status}）。別のモデルを選んでください`, 502);
}

export async function callExternalChatModel(
  option: ChatModelOption,
  messages: ChatMessage[],
  maxTokens = 2000,
  feature = "studio-external",
  userId?: string | null
): Promise<string> {
  if (!option.external || !option.apiModel || !option.baseUrl) {
    throw new ExternalAiError("外部モデル設定が不正です。別のモデルを選んでください", 500);
  }
  const label = option.label;
  const keys = externalApiKeys(option);
  if (!keys.length) {
    const envName = (option.apiKeyEnv || []).filter((n) => n.endsWith("_API_KEY"))[0] || "APIキー";
    throw new ExternalAiError(
      `${label} はキー未設定のため使えません（サーバーに ${envName} の設定が必要です）。別のモデルを選んでください`,
      503
    );
  }
  const url = `${option.baseUrl.replace(/\/$/, "")}/chat/completions`;
  const timeoutMs = option.timeoutMs || 90000;
  return withUsageLogging(option.provider, feature, option.apiModel, async () => {
    let lastErr: unknown;
    const deadlineAt = Date.now() + timeoutMs;
    for (const apiKey of keys) {
      const remainingMs = deadlineAt - Date.now();
      if (remainingMs <= 0) break;
      let retryWithNextKey = false;
      try {
        const res = await fetchWithTimeout(
          url,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${apiKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              model: option.apiModel,
              messages,
              max_tokens: maxTokens,
              temperature: 0.7,
            }),
          },
          remainingMs
        );
        if (!res.ok) {
          const text = await res.text().catch(() => "");
          retryWithNextKey = res.status === 401 || res.status === 403 || res.status === 429;
          throw externalErrorMessage(label, res.status, text);
        }
        const data = await res.json().catch(() => null);
        const raw = data?.choices?.[0]?.message?.content;
        const content = Array.isArray(raw)
          ? raw.map((part: any) => (typeof part?.text === "string" ? part.text : "")).join("")
          : raw;
        if (!content || !String(content).trim()) {
          throw new ExternalAiError(`${label} から空の応答が返りました。もう一度試すか、別のモデルを選んでください`, 502);
        }
        return String(content).trim();
      } catch (err) {
        lastErr = err;
        const message = err instanceof Error ? err.message : String(err);
        logger.error("External AI model failed", { provider: option.provider, model: option.apiModel, message });
        if (!retryWithNextKey) break;
      }
    }
    if (lastErr instanceof ExternalAiError) throw lastErr;
    const message = lastErr instanceof Error ? lastErr.message : String(lastErr);
    if (/abort|timeout|timed out|deadline/i.test(message)) {
      throw new ExternalAiError(
        option.provider === "aihorde"
          ? `${label} が混雑中で時間内に返りませんでした。しばらくしてから試すか、別のモデルを選んでください`
          : `${label} が時間内に返りませんでした。しばらくしてから試すか、別のモデルを選んでください`,
        504
      );
    }
    throw new ExternalAiError(`${label} へ接続できませんでした。しばらくしてから試すか、別のモデルを選んでください`, 502);
  }, userId);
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
  // 生成には時間がかかることがあるため 120 秒まで待つ。無期限ハングはさせない。
  // 本文は上限付きで読む (生成画像は 1K PNG でも数 MB。10MB 上限)。
  const res = await fetchWithTimeout(url, { redirect: "follow" }, 120_000, 10_000_000); // #15: 同一ホスト内のみ追従
  if (!res.ok) {
    // 2026-12-15 連続スイープ 0941 C班 #5: 読まないエラー本文は即 cancel
    // する (従来は120秒デッドラインまでソケットが残り得た)。
    await res.body?.cancel().catch(() => {});
    throw new Error(`Pollinations error ${res.status}`);
  }
  const buffer = await readCappedBody(res, 10_000_000);
  // 2026-12-15 連続スイープ 0141 #14: Content-Type を鵜呑みにせず、
  // マジック＋寸法上限を検査してから返す (エラー HTML や巨大寸法画像を
  // そのまま ImageKit へ保存させない)。申告が画像 MIME で実体と
  // 食い違う場合も弾く。申告なしの場合は実体の MIME を採用する。
  const declared = res.headers.get("content-type");
  const mime = checkImageBytes(buffer, declared);
  if (!mime) throw new Error("Pollinations returned a non-image or oversized payload");
  return { buffer, contentType: mime };
}

// ---- 共通ヘルパー ----

// AIチャット系(メンション/チャンネル)は現状OpenRouterのみサポート。
// providerは将来Geminiにも切り替えられるよう分岐だけ用意しておく。
export async function chatComplete(
  provider: AiProvider,
  messages: ChatMessage[],
  maxTokens = 500,
  modelsOverride?: string[],
  feature = "chat",
  userId?: string | null
): Promise<string> {
  if (provider === "gemini") {
    const prompt = messages.map((m) => `[${m.role}]\n${m.content}`).join("\n\n");
    return callGemini(prompt, maxTokens, feature, userId);
  }
  if (provider === "groq") {
    return callGroq(messages, maxTokens, modelsOverride, feature, userId);
  }
  if (isExternalAiProvider(provider)) {
    const option = CHAT_MODEL_OPTIONS.find(
      (m) => m.provider === provider && (!modelsOverride?.length || m.apiModel === modelsOverride[0])
    );
    if (!option) throw new ExternalAiError("外部モデルが見つかりません。別のモデルを選んでください", 500);
    return callExternalChatModel(option, messages, maxTokens, feature, userId);
  }
  return callOpenRouter(messages, maxTokens, modelsOverride, feature, userId);
}

export async function safeAiCall<T>(label: string, fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch (err) {
    logger.error(`AI call failed: ${label}`, { message: err instanceof Error ? err.message : String(err) });
    return null;
  }
}
