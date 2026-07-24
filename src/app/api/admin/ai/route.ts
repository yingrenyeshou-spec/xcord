import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getAiUsageOverview, saveAiSettings } from "@/lib/aiProviderRouter";
import type { AiProvider } from "@/lib/ai";

async function requireAdmin() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id || !session.user.isAdmin) return null;
  return session;
}

function isProvider(v: unknown): v is AiProvider {
  return v === "gemini" || v === "groq" || v === "openrouter";
}

// GET: 管理画面の「AI使用量・設定」パネル向けに、当日/月間の使用数・目安上限に対する
// 使用率・現在の実効プロバイダなどをまとめて返す。
export async function GET() {
  const session = await requireAdmin();
  if (!session) return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  const overview = await getAiUsageOverview();
  return NextResponse.json(overview);
}

// PATCH: 既定プロバイダ・自動フェイルオーバーの有効/閾値・手動切替(override)・
// 各プロバイダの1日あたり目安上限を更新する。
export async function PATCH(req: Request) {
  const session = await requireAdmin();
  if (!session) return NextResponse.json({ error: "権限がありません" }, { status: 403 });

  const body = await req.json().catch(() => ({}));
  const patch: Parameters<typeof saveAiSettings>[0] = {};

  if (isProvider(body.defaultProvider)) patch.defaultProvider = body.defaultProvider;
  if (typeof body.autoFailoverEnabled === "boolean") patch.autoFailoverEnabled = body.autoFailoverEnabled;
  if (typeof body.failoverThresholdPct === "number" && Number.isFinite(body.failoverThresholdPct)) {
    patch.failoverThresholdPct = Math.min(100, Math.max(1, body.failoverThresholdPct));
  }
  if (body.overrideProvider === null || isProvider(body.overrideProvider)) {
    patch.overrideProvider = body.overrideProvider;
  }
  if (typeof body.geminiDailyLimit === "number" && body.geminiDailyLimit >= 0) patch.geminiDailyLimit = body.geminiDailyLimit;
  if (typeof body.groqDailyLimit === "number" && body.groqDailyLimit >= 0) patch.groqDailyLimit = body.groqDailyLimit;
  if (typeof body.openrouterDailyLimit === "number" && body.openrouterDailyLimit >= 0) patch.openrouterDailyLimit = body.openrouterDailyLimit;
  if (typeof body.autoPostEnabled === "boolean") patch.autoPostEnabled = body.autoPostEnabled;
  if (typeof body.autoPostIntervalMinutes === "number" && body.autoPostIntervalMinutes >= 15) {
    patch.autoPostIntervalMinutes = body.autoPostIntervalMinutes;
  }

  await saveAiSettings(patch);
  const overview = await getAiUsageOverview();
  return NextResponse.json(overview);
}
