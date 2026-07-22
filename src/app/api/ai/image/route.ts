import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { fetchPollinationsImage } from "@/lib/ai";
import { getImageKit } from "@/lib/imagekit-server";
import { isRateLimited } from "@/lib/rateLimit";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

// Xcord AI Studio: アイコン/バナー/背景のテンプレート画像生成(Pollinations AI)。
// 生成した画像はそのままImageKitに保存し、URLを返す(アイコン/バナーとしてすぐ使えるように)。
const TEMPLATE_PRESETS: Record<string, { width: number; height: number; suffix: string }> = {
  icon: { width: 512, height: 512, suffix: "flat vector app icon, centered subject, simple background, high contrast" },
  banner: { width: 1500, height: 500, suffix: "wide banner artwork, cinematic lighting, no text" },
  background: { width: 1024, height: 1024, suffix: "abstract background wallpaper, seamless, no text" },
};

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });

  if (isRateLimited(`ai-image:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "生成回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }

  const body = await req.json().catch(() => ({}));
  const prompt = String(body.prompt || "").trim().slice(0, 400);
  const template = typeof body.template === "string" && TEMPLATE_PRESETS[body.template] ? body.template : "icon";
  if (!prompt) return NextResponse.json({ error: "プロンプトを入力してください" }, { status: 400 });

  const preset = TEMPLATE_PRESETS[template];
  const fullPrompt = `${prompt}, ${preset.suffix}`;
  const seed = Number.isFinite(Number(body.seed)) ? Number(body.seed) : Math.floor(Math.random() * 1_000_000);

  try {
    const { buffer } = await fetchPollinationsImage(fullPrompt, {
      width: preset.width,
      height: preset.height,
      seed,
    });

    const result = await getImageKit().upload({
      file: buffer,
      fileName: `ai-${template}-${session.user.id}-${Date.now()}.jpg`,
      folder: "/ai-studio",
      useUniqueFileName: true,
    });

    return NextResponse.json({ url: result.url, seed, template });
  } catch (err) {
    logger.error("AI Studio image generation failed", { message: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ error: "画像の生成に失敗しました" }, { status: 502 });
  }
}
