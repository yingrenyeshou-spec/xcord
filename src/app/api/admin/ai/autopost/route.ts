import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { runAutoPostOnce } from "@/lib/aiAutoPost";

async function requireAdmin() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id || !session.user.isAdmin) return null;
  return session;
}

// POST: 管理画面の「今すぐ投稿させる」ボタン用。間隔設定を無視して即座に1件だけ自主投稿させる。
// autoPostEnabled が false のままでも、テスト目的で強制実行できるようにするかは
// あえて設定に従わせる(無効中に勝手に投稿されると事故のもとなので、有効化してから試す運用にする)。
export async function POST() {
  const session = await requireAdmin();
  if (!session) return NextResponse.json({ error: "権限がありません" }, { status: 403 });

  const result = await runAutoPostOnce(true);
  return NextResponse.json(result);
}
