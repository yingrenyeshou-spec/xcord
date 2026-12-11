import { NextResponse } from "next/server";
import { publishPendingSiteUpdates } from "@/lib/siteUpdates";
import { requireAdminSession } from "@/lib/requireAdmin";
import { isRateLimited } from "@/lib/rateLimit";
import { logAudit } from "@/lib/auditLog";

async function requireAdmin() {
  // C5: JWT クレームではなく DB の isAdmin を再確認する
  return requireAdminSession();
}

// POST: 管理画面の「今すぐお知らせを投稿」ボタン用。
// 通常は日次(JST 24:00)に自動実行されるが、貯めた内容をその場で確認・公開したい場合に使う。
export async function POST() {
  const session = await requireAdmin();
  if (!session) return NextResponse.json({ error: "権限がありません" }, { status: 403 });

  // 2026-12-10 日次 #12: 全体通知 (broadcast) と同じく管理者ごとに 5 回/時に
  // 制限する (連打・誤操作による二重公開の抑止。生成側の postingAt 確保と併用)。
  if (isRateLimited(`admin-update-notes-publish:${session.user.id}`, 5, 60 * 60_000)) {
    return NextResponse.json({ error: "お知らせの公開回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }

  const result = await publishPendingSiteUpdates();
  // 2026-12-10 日次 #1: サイト管理者の操作を監査ログに残す (serverId は NULL)。
  await logAudit({
    actorId: session.user.id,
    action: "admin.update_notes.publish",
    targetType: "site_update_note",
    details: { posted: result.posted, noteCount: result.noteCount, postId: result.postId ?? null },
  });
  return NextResponse.json(result);
}
