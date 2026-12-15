import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { listAvailableChatModelIds } from "@/lib/ai";
import { isRateLimited } from "@/lib/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// モデル選択UI用。キーが必要なモデルは、サーバーにキーが設定されている
// 場合だけidを返す。キー値や設定有無以上の情報は返さない。
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (isRateLimited(`ai-models:${session.user.id}`, 60, 60_000)) {
    return NextResponse.json({ error: "少し待ってください" }, { status: 429 });
  }
  return NextResponse.json(
    { modelIds: listAvailableChatModelIds() },
    { headers: { "Cache-Control": "no-store" } }
  );
}
