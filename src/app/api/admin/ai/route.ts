import { NextResponse } from "next/server";
import { getAiUsageOverview, saveAiSettings } from "@/lib/aiProviderRouter";
import { requireAdminSession } from "@/lib/requireAdmin";
import { logAudit } from "@/lib/auditLog";
import type { AiProvider } from "@/lib/ai";

async function requireAdmin() {
  // C5: JWT クレームではなく DB の isAdmin を再確認する
  return requireAdminSession();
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
// 2026-12-10 日次 #15: 無効な値は無言で捨てず、適用した内容 (applied) と
// 無効で捨てた項目 (ignored) を応答に含める (400 にする案ではなく、
// 適用内容を返す案を採用。管理画面は全項目をまとめて送るため、1項目の
// 不備で全体を 400 にすると有効な変更まで保存できなくなるため)。
export async function PATCH(req: Request) {
  const session = await requireAdmin();
  if (!session) return NextResponse.json({ error: "権限がありません" }, { status: 403 });

  const body = await req.json().catch(() => ({}));
  const patch: Parameters<typeof saveAiSettings>[0] = {};
  const ignored: string[] = [];
  // "key" in body は body が文字列・数値・null だと投げるため、オブジェクトだけを対象にする。
  const has = (key: string) => body !== null && typeof body === "object" && key in body;

  if (has("defaultProvider")) {
    if (isProvider(body.defaultProvider)) patch.defaultProvider = body.defaultProvider;
    else ignored.push("defaultProvider");
  }
  if (has("autoFailoverEnabled")) {
    if (typeof body.autoFailoverEnabled === "boolean") patch.autoFailoverEnabled = body.autoFailoverEnabled;
    else ignored.push("autoFailoverEnabled");
  }
  if (has("failoverThresholdPct")) {
    if (typeof body.failoverThresholdPct === "number" && Number.isFinite(body.failoverThresholdPct)) {
      patch.failoverThresholdPct = Math.min(100, Math.max(1, body.failoverThresholdPct));
    } else ignored.push("failoverThresholdPct");
  }
  if (has("overrideProvider")) {
    if (body.overrideProvider === null || isProvider(body.overrideProvider)) {
      patch.overrideProvider = body.overrideProvider;
    } else ignored.push("overrideProvider");
  }
  for (const key of ["geminiDailyLimit", "groqDailyLimit", "openrouterDailyLimit"] as const) {
    if (has(key)) {
      if (typeof body[key] === "number" && Number.isFinite(body[key]) && body[key] >= 0) patch[key] = body[key];
      else ignored.push(key);
    }
  }
  if (has("autoPostEnabled")) {
    if (typeof body.autoPostEnabled === "boolean") patch.autoPostEnabled = body.autoPostEnabled;
    else ignored.push("autoPostEnabled");
  }
  if (has("autoPostIntervalMinutes")) {
    if (typeof body.autoPostIntervalMinutes === "number" && Number.isFinite(body.autoPostIntervalMinutes) && body.autoPostIntervalMinutes >= 15) {
      patch.autoPostIntervalMinutes = body.autoPostIntervalMinutes;
    } else ignored.push("autoPostIntervalMinutes");
  }

  await saveAiSettings(patch);
  const overview = await getAiUsageOverview();
  // 2026-12-10 日次 #1: サイト管理者の操作を監査ログに残す (serverId は NULL)。
  await logAudit({
    actorId: session.user.id,
    action: "admin.ai.settings",
    targetType: "ai_setting",
    details: { changedFields: Object.keys(patch), ignoredFields: ignored },
  });
  return NextResponse.json({ ...overview, applied: patch, ignored });
}
