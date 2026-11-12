import { NextResponse } from "next/server";
import { publishPendingSiteUpdates } from "@/lib/siteUpdates";
import { requireAdminSession } from "@/lib/requireAdmin";

async function requireAdmin() {
  // C5: JWT クレームではなく DB の isAdmin を再確認する
  return requireAdminSession();
}

// POST: 管理画面の「今すぐお知らせを投稿」ボタン用。
// 通常は日次(JST 24:00)に自動実行されるが、貯めた内容をその場で確認・公開したい場合に使う。
export async function POST() {
  const session = await requireAdmin();
  if (!session) return NextResponse.json({ error: "権限がありません" }, { status: 403 });

  const result = await publishPendingSiteUpdates();
  return NextResponse.json(result);
}
