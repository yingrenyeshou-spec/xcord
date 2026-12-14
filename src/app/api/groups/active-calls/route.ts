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
  // 2026-12-14 連続スイープ 2141 #1: ブロック相手だけの通話は
  // 通話中バッジにも出さない (人数からブロック相手の在籍を漏らさない)。
  // DBエラー時は fail-closed で空を返す。
  const blockRows = await prisma.block.findMany({
    where: { OR: [{ blockerId: session.user.id }, { blockedId: session.user.id }] },
    select: { blockerId: true, blockedId: true },
  }).catch(() => null);
  if (!blockRows) return NextResponse.json({ activeCalls: [] });
  const blockedIds = new Set(
    blockRows.map((r) => (r.blockerId === session.user.id ? r.blockedId : r.blockerId)),
  );
  const activeCalls: { groupId: string; participantCount: number }[] = [];
  for (const [channelId, room] of voiceRooms.entries()) {
    if (!channelId.startsWith("group:")) continue;
    const groupId = channelId.slice(6);
    if (!myGroupIds.has(groupId)) continue;
    const participantCount = new Set(
      Array.from(room.values())
        .map((p: any) => p?.userId)
        .filter((id: any) => id && (id === session.user.id || !blockedIds.has(id)))
    ).size;
    if (participantCount === 0) continue;
    activeCalls.push({ groupId, participantCount });
  }
  return NextResponse.json({ activeCalls });
}
