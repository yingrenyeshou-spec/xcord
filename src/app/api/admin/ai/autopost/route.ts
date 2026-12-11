import { NextResponse } from "next/server";
import { runAutoPostOnce } from "@/lib/aiAutoPost";
import { requireAdminSession } from "@/lib/requireAdmin";
import { isRateLimited } from "@/lib/rateLimit";
import { logAudit } from "@/lib/auditLog";

async function requireAdmin() {
  // C5: JWT クレームではなく DB の isAdmin を再確認する
  return requireAdminSession();
}

// POST: 管理画面の「今すぐ投稿させる」ボタン用。間隔設定を無視して即座に1件だけ自主投稿させる。
// autoPostEnabled が false のままでも、テスト目的で強制実行できるようにするかは
// あえて設定に従わせる(無効中に勝手に投稿されると事故のもとなので、有効化してから試す運用にする)。
export async function POST() {
  const session = await requireAdmin();
  if (!session) return NextResponse.json({ error: "権限がありません" }, { status: 403 });

  // 2026-12-10 日次 #14: runAutoPostOnce(true) は間隔チェックを迂回するため、
  // 全体通知 (broadcast) と同じく管理者ごとに 5 回/時に制限する
  // (乗っ取られた管理者セッションによる連続投稿の抑止)。
  if (isRateLimited(`admin-ai-autopost:${session.user.id}`, 5, 60 * 60_000)) {
    return NextResponse.json({ error: "自動投稿の実行回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }

  const result = await runAutoPostOnce(true);
  // 2026-12-10 日次 #1: サイト管理者の操作を監査ログに残す (serverId は NULL)。
  await logAudit({
    actorId: session.user.id,
    action: "admin.ai.autopost",
    targetType: "ai_auto_post",
    details: { posted: result.posted, reason: result.reason ?? null, postId: result.postId ?? null },
  });
  return NextResponse.json(result);
}
