import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { publishPendingSiteUpdates } from "@/lib/siteUpdates";

async function requireAdmin() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id || !session.user.isAdmin) return null;
  return session;
}

// POST: 管理画面の「今すぐお知らせを投稿」ボタン用。
// 通常は日次(JST 24:00)に自動実行されるが、貯めた内容をその場で確認・公開したい場合に使う。
export async function POST() {
  const session = await requireAdmin();
  if (!session) return NextResponse.json({ error: "権限がありません" }, { status: 403 });

  const result = await publishPendingSiteUpdates();
  return NextResponse.json(result);
}
