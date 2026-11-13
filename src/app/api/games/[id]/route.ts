import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { cancelEmptyLobby, ensureChannelMember, loadGame, serializeGameForViewer } from "@/lib/gameApi";

// 伝言ゲームの状態取得。進行中の課題・絵・お題は参加中のプレイヤーにだけ返す
// (serializeGameForViewer が出し分ける)。発表 (reveal) は参加者のみ、
// 終了 (finished) 後の結果はチャンネルメンバーも見られる。
export async function GET(_req: Request, context: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  const userId = (session.user as any).id as string;
  const params = await context.params;
  const game = await loadGame(params.id);
  if (!game) return NextResponse.json({ error: "ゲームが見つかりません" }, { status: 404 });
  const access = await ensureChannelMember(game.channelId, userId);
  if (!access.ok) return NextResponse.json({ error: "このチャンネルへのアクセス権がありません" }, { status: 403 });
  // 0 人のロビーはゾンビなので、その場で畳む (誰もいないのに生きて見える問題)。
  const healed = await cancelEmptyLobby(game);
  return NextResponse.json({ game: serializeGameForViewer(healed, userId) });
}
