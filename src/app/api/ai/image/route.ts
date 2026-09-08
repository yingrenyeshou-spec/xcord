import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { fetchPollinationsImage } from "@/lib/ai";
import { getImageKit } from "@/lib/imagekit-server";
import { isRateLimited } from "@/lib/rateLimit";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

const TEMPLATE_PRESETS: Record<string, { width: number; height: number; suffix: string }> = {
  icon: { width: 512, height: 512, suffix: "clean social avatar artwork, centered subject, simple background, crisp details" },
  banner: { width: 1500, height: 500, suffix: "wide social profile banner artwork, cinematic composition, no text" },
  background: { width: 1024, height: 1024, suffix: "abstract social app background wallpaper, clean composition, no text" },
};

const IMAGE_EDIT_MODEL = process.env.GEMINI_IMAGE_MODEL || "gemini-3.1-flash-image";

function cleanDataUrl(value: string) {
  const m = value.match(/^data:([^;]+);base64,(.+)$/);
  if (!m) return null;
  return { mimeType: m[1], base64: m[2] };
}

async function editWithGemini(prompt: string, imageDataUrl: string) {
  const apiKey = process.env.GEMINI_API_KEY || process.env.GEMINI_API_KEYS?.split(",")[0]?.trim();
  if (!apiKey) throw new Error("GEMINI_API_KEYが設定されていません");
  const image = cleanDataUrl(imageDataUrl);
  if (!image) throw new Error("編集元画像の形式が不正です");

  const response = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
    method: "POST",
    headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: IMAGE_EDIT_MODEL,
      input: [
        { type: "text", text: prompt.slice(0, 1200) },
        { type: "image", mime_type: image.mimeType, data: image.base64 },
      ],
    }),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`Gemini image edit ${response.status}: ${text.slice(0, 300)}`);
  }
  const data = await response.json();
  const output = data?.output_image?.data;
  if (!output) throw new Error("Geminiから編集済み画像が返りませんでした");
  return Buffer.from(output, "base64");
}

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  if (isRateLimited(`ai-image:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "生成/編集回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }

  const body = await req.json().catch(() => ({}));
  const prompt = String(body.prompt || "").trim().slice(0, 1200);
  const template = typeof body.template === "string" && TEMPLATE_PRESETS[body.template] ? body.template : "icon";
  const editImage = typeof body.editImage === "string" ? body.editImage : "";
  if (!prompt) return NextResponse.json({ error: "指示を入力してください" }, { status: 400 });

  try {
    let buffer: Buffer;
    let provider: "gemini" | "pollinations" = "pollinations";
    if (editImage) {
      buffer = await editWithGemini(prompt, editImage);
      provider = "gemini";
    } else {
      const preset = TEMPLATE_PRESETS[template];
      const fullPrompt = `${prompt}, ${preset.suffix}`;
      const seed = Number.isFinite(Number(body.seed)) ? Number(body.seed) : Math.floor(Math.random() * 1_000_000);
      buffer = (await fetchPollinationsImage(fullPrompt, { width: preset.width, height: preset.height, seed })).buffer;
    }

    const result = await getImageKit().upload({
      file: buffer,
      fileName: `ai-${editImage ? "edited" : template}-${session.user.id}-${Date.now()}.png`,
      folder: "/ai-studio",
      useUniqueFileName: true,
    });

    return NextResponse.json({ url: result.url, template, edited: !!editImage, provider });
  } catch (err) {
    logger.error("AI Studio image generation/edit failed", { message: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ error: err instanceof Error ? err.message : "画像処理に失敗しました" }, { status: 502 });
  }
}
