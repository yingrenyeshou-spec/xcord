import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";

// 2026-12-07 連続スイープ 0541 #7: 現在通話中のグループ一覧。
// DM一覧の通話中バッジ用。server.js の voiceRooms (global._voiceRooms)
// を読む (realtimeNotify.ts の pushGroupMemberRemoved と同じ経路)。
// ソケットの group:call-started だけでは、ページを開いた時点で既に
// 始まっていた通話が分からないため、初回表示＋30秒ポーリングで補う。
// 終了イベントを取りこぼしても、この再取得でバッジが消える。
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 2026-12-07 連続スイープ 1741 #9: 30秒ポーリング前提のエンドポイントにも
  // 兄弟 GET と同じユーザー単位 30回/分を付ける。
  if (isRateLimited(`group-active-calls:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const voiceRooms = (global as any)._voiceRooms as Map<string, Map<string, any>> | undefined;
  if (!voiceRooms) return NextResponse.json({ activeCalls: [] });
  const myGroupIds = new Set(
    (await prisma.groupMember.findMany({ where: { userId: session.user.id }, select: { conversationId: true } })).map(
      (m) => m.conversationId
    )
  );
  const activeCalls: { groupId: string; participantCount: number }[] = [];
  for (const [channelId, room] of voiceRooms.entries()) {
    if (!channelId.startsWith("group:")) continue;
    const groupId = channelId.slice(6);
    if (!myGroupIds.has(groupId)) continue;
    const participantCount = new Set(
      Array.from(room.values())
        .map((p: any) => p?.userId)
        .filter(Boolean)
    ).size;
    if (participantCount === 0) continue;
    activeCalls.push({ groupId, participantCount });
  }
  return NextResponse.json({ activeCalls });
}
