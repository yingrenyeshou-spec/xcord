import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { fetchPollinationsImage } from "@/lib/ai";
import { getImageKit } from "@/lib/imagekit-server";
import { isRateLimited } from "@/lib/rateLimit";
import { logger } from "@/lib/logger";
import { fetchTrustedImage, fetchWithDeadline } from "@/lib/safeRemoteImage";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { checkImageBytes } from "@/lib/uploadValidation";

export const runtime = "nodejs";

const TEMPLATE_PRESETS: Record<string, { width: number; height: number; suffix: string }> = {
  icon: { width: 512, height: 512, suffix: "clean social avatar artwork, centered subject, simple background, crisp details" },
  banner: { width: 1500, height: 500, suffix: "wide social profile banner artwork, cinematic composition, no text" },
  background: { width: 1024, height: 1024, suffix: "abstract social app background wallpaper, clean composition, no text" },
};

const IMAGE_EDIT_MODELS = [
  process.env.GEMINI_IMAGE_MODEL || "gemini-3.1-flash-image",
  "gemini-3.1-flash-lite-image",
].filter((v, i, arr) => v && arr.indexOf(v) === i);

function cleanDataUrl(value: string) {
  const m = value.match(/^data:([^;]+);base64,(.+)$/);
  if (!m) return null;
  const mimeType = m[1].toLowerCase();
  if (!["image/jpeg", "image/png", "image/gif", "image/webp"].includes(mimeType)) return null;
  return { mimeType, base64: m[2] };
}

async function imageFromUrl(url: string): Promise<{ mimeType: string; base64: string }> {
  const source = await fetchTrustedImage(url);
  return { mimeType: source.mimeType, base64: source.buffer.toString("base64") };
}

function extractOutputImage(data: any): { data: string; mimeType: string } | null {
  if (typeof data?.output_image?.data === "string") {
    return {
      data: data.output_image.data,
      mimeType: data.output_image.mime_type || "image/png",
    };
  }
  for (const step of Array.isArray(data?.steps) ? data.steps : []) {
    for (const block of Array.isArray(step?.content) ? step.content : []) {
      if (block?.type === "image" && typeof block.data === "string") {
        return { data: block.data, mimeType: block.mime_type || "image/png" };
      }
    }
  }
  return null;
}

async function editWithGemini(prompt: string, imageInput: string) {
  const keys = (process.env.GEMINI_API_KEYS || process.env.GEMINI_API_KEY || "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
  if (!keys.length) throw new Error("GEMINI_API_KEYが設定されていません");

  const source = imageInput.startsWith("data:") ? cleanDataUrl(imageInput) : await imageFromUrl(imageInput);
  if (!source) throw new Error("編集元画像の形式が不正です");
  if (source.base64.length > 8_500_000) throw new Error("編集元画像が大きすぎます");

  let lastError: unknown;
  for (const model of IMAGE_EDIT_MODELS) {
    for (const key of keys) {
      try {
        // 画像編集は時間がかかることがあるため 1 回の試行は 120 秒まで。
        // タイムアウト時は次のモデル/キーへフォールオーバーする。
        // 2026-12-13 連続スイープ: デッドラインは本文 (base64 画像 JSON)
        // を読み切るまで保持し、上限 32MB を付ける (従来はヘッダ受信で
        // タイマー解除・本文無上限だった)。
        const response = await fetchWithDeadline(
          "https://generativelanguage.googleapis.com/v1beta/interactions",
          {
            method: "POST",
            headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
            body: JSON.stringify({
              model,
              input: [
                { type: "image", mime_type: source.mimeType, data: source.base64 },
                {
                  type: "text",
                  text:
                    `${prompt.slice(0, 1800)}\n\n` +
                    "元画像の構図や主要な被写体は、指示がない限りできるだけ維持してください。" +
                    "編集対象だけを自然に変更し、変更していない部分は不要に作り替えないでください。",
                },
              ],
              response_format: { type: "image", mime_type: "image/png", image_size: "1K" },
            }),
          },
          120_000,
          32_000_000,
        );
        if (!response.ok) {
          const text = await response.text().catch(() => "");
          throw new Error(`Gemini image edit ${response.status}: ${text.slice(0, 300)}`);
        }
        const data = await response.json();
        const output = extractOutputImage(data);
        if (!output) throw new Error("Geminiから編集済み画像が返りませんでした");
        return { buffer: Buffer.from(output.data, "base64"), mimeType: output.mimeType, model };
      } catch (err) {
        lastError = err;
        logger.warn("AI image edit attempt failed", {
          model,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error("画像編集に失敗しました");
}

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  if (isRateLimited(`ai-image:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "画像処理の回数が多すぎます。少し待ってからお試しください" }, { status: 429 });
  }

  // 2026-12-11 連続スイープ 1741 #1: 生 req.json() ではボディ上限がなく、
  // /api/ai/ はミドルウェアの 2MB 上限からも除外されているため、巨大 JSON
  // 1発で OOM する。parseJsonBody に寄せる。編集元画像の base64 は最大
  // 8.5MB まで正規に受け付けるため、上限は 10MB。
  let body: any;
  try {
    body = (await parseJsonBody(req, 10 * 1024 * 1024)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) {
      return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    }
    body = {};
  }
  const prompt = String(body.prompt || "").trim().slice(0, 1800);
  // Object.hasOwn: "constructor" 等の継承プロパティを通さない
  // (通ると preset.suffix が undefined のまま生成へ進んでいた)。
  const template =
    typeof body.template === "string" && Object.hasOwn(TEMPLATE_PRESETS, body.template)
      ? body.template
      : "icon";
  const editImage = typeof body.editImage === "string" ? body.editImage : "";
  const editImageUrl = typeof body.editImageUrl === "string" ? body.editImageUrl : "";
  if (!prompt) return NextResponse.json({ error: "画像への指示を入力してください" }, { status: 400 });

  try {
    let buffer: Buffer;
    let provider: "gemini" | "pollinations" = "pollinations";
    let model: string | undefined;
    let mimeType = "image/png";

    if (editImage || editImageUrl) {
      const edited = await editWithGemini(prompt, editImage || editImageUrl);
      buffer = edited.buffer;
      provider = "gemini";
      model = edited.model;
      mimeType = edited.mimeType;
    } else {
      const preset = TEMPLATE_PRESETS[template];
      const fullPrompt = `${prompt}, ${preset.suffix}`;
      const seed = Number.isFinite(Number(body.seed)) ? Number(body.seed) : Math.floor(Math.random() * 1_000_000);
      const generated = await fetchPollinationsImage(fullPrompt, {
        width: preset.width,
        height: preset.height,
        seed,
      });
      buffer = generated.buffer;
      mimeType = generated.contentType;
    }

    // 2026-12-15 連続スイープ 0141 #14: 保存前にマジック＋寸法上限を
    // 検査する (Gemini/Pollinations の申告 MIME を信用しない)。
    // 不一致・非画像・巨大寸法は保存せず 502。
    const verifiedMime = checkImageBytes(buffer, mimeType);
    if (!verifiedMime) {
      return NextResponse.json({ error: "生成された画像を確認できませんでした。少し待ってから、もう一度試してください。" }, { status: 502 });
    }
    mimeType = verifiedMime;
    const ext = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" }[verifiedMime] || "png";

    const result = await getImageKit().upload({
      file: buffer,
      fileName: `ai-${editImage || editImageUrl ? "edited" : template}-${session.user.id}-${Date.now()}.${ext}`,
      folder: "/ai-studio",
      useUniqueFileName: true,
    });

    return NextResponse.json({ url: result.url, template, edited: !!(editImage || editImageUrl), provider, model, mimeType });
  } catch (err) {
    logger.error("AI Studio image generation/edit failed", {
      message: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json({ error: "画像を処理できませんでした。少し待ってから、もう一度試してください。" }, { status: 502 });
  }
}
