import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";

// 2026-12-14 連続スイープ 1941 #13: ホームのフォロー中／おすすめ
// ライブ判定用に、フォロー中ユーザー ID の集合だけを返す軽量 API。
// 従来は作者ごとに /api/users/:username (30回/分、プロフィール閲覧と
// 共有) を叩いて isFollowing を確認していたため、新着が多いと上限に
// 当たって判定が fail-open になっていた。こちらは ID のみで、
// クライアント側で短時間キャッシュして使い回す想定のため上限は緩め。
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (isRateLimited(`me-following-ids:${session.user.id}`, 60, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  // 2026-12-16 連続スイープ 0741 #6: 全件返却に上限を付ける。
  const rows = await prisma.follow.findMany({
    where: { followerId: session.user.id },
    select: { followingId: true },
    take: 10000,
  });
  return NextResponse.json({ followingIds: rows.map((r) => r.followingId) });
}
