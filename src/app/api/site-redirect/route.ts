import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdminSession } from "@/lib/requireAdmin";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { logAudit } from "@/lib/auditLog";
import { isRateLimited } from "@/lib/rateLimit";
import {
  SITE_REDIRECT_DEFAULT,
  validateSiteRedirectInput,
  type SiteRedirectSetting,
} from "@/lib/siteRedirect";

// サイト移転案内の設定。読み取りは公開（バナー表示用）、変更は管理者のみ。
// 全ページから読まれるため、プロセス内10秒キャッシュでDB負荷を抑える。
let cache: { at: number; value: SiteRedirectSetting } | null = null;

async function readSetting(): Promise<SiteRedirectSetting> {
  if (cache && Date.now() - cache.at < 10_000) return cache.value;
  let value: SiteRedirectSetting = SITE_REDIRECT_DEFAULT;
  try {
    const row = await (prisma as any).siteRedirectSetting.findUnique({ where: { id: "global" } });
    if (row) {
      value = {
        mode: row.mode === "link" || row.mode === "redirect" ? row.mode : "off",
        targetUrl: row.targetUrl || "",
        message: row.message || "",
        delaySeconds: Math.min(30, Math.max(0, row.delaySeconds ?? 3)),
        updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : null,
      };
    }
  } catch {
    // マイグレーション未適用などでは案内なしとして扱う（サイトを止めない）
    value = SITE_REDIRECT_DEFAULT;
  }
  cache = { at: Date.now(), value };
  return value;
}

export async function GET() {
  const value = await readSetting();
  return NextResponse.json(value, {
    headers: { "Cache-Control": "public, max-age=10, s-maxage=10" },
  });
}

export async function PUT(req: Request) {
  const session = await requireAdminSession();
  if (!session?.user?.id) return NextResponse.json({ error: "権限なし" }, { status: 403 });
  // 2026-12-17 連続スイープ 1741 #9: 毎回upsert＋監査ログの管理書き込みに
  // RLが無かった。他の管理書き込みと同じ10回/分。
  if (isRateLimited(`admin-site-redirect:${session.user.id}`, 10, 60_000)) {
    return NextResponse.json({ error: "操作が多すぎます。少し待ってください" }, { status: 429 });
  }

  let body: any;
  try {
    body = (await parseJsonBody(req)) ?? {};
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const checked = validateSiteRedirectInput(body);
  if (!checked.ok) return NextResponse.json({ error: (checked as { error: string }).error }, { status: 400 });

  const row = await (prisma as any).siteRedirectSetting.upsert({
    where: { id: "global" },
    create: { id: "global", ...checked.value },
    update: { ...checked.value },
  });
  cache = null;
  await logAudit({
    actorId: session.user.id,
    action: "admin.site_redirect",
    targetType: "site_redirect",
    targetId: "global",
    targetName: checked.value.mode,
    details: { mode: checked.value.mode, targetUrl: checked.value.targetUrl, delaySeconds: checked.value.delaySeconds },
  });
  return NextResponse.json({
    ...checked.value,
    updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : null,
  });
}
