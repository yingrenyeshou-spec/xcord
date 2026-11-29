import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { getClientIp } from "@/lib/clientIp";
import { getExcludedAuthorIds } from "@/lib/postAccess";

// おすすめフォロー: まだフォローしていない・ブロック関係にないユーザーをフォロワー数順に提案する
export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  const meId = session?.user?.id;
  // 2026-11-22 1541 #5: ユーザー検索と同じ 30回/分に制限する。
  if (isRateLimited(`user-suggested:${meId ?? `ip:${getClientIp(req.headers)}`}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const { searchParams } = new URL(req.url);
  // 2026-11-29 連続スイープ 0741 #16: limit に下限を付ける。従来は
  // Math.min のみで、?limit=-1 が take: -1 になり Prisma が末尾から
  // 1 件（フォロワー最少のユーザー）を返していた。
  const limit = Math.max(1, Math.min(Number(searchParams.get("limit")) || 5, 20));

  let excludeIds: string[] = meId ? [meId] : [];
  if (meId) {
    // 2026-11-29 連続スイープ 0741 #15: ミュートしたユーザーも除外する。
    // getExcludedAuthorIds はミュート＋双方向ブロックを返す（検索側と
    // 同じ除外条件）。フォロー済みは従来どおり別途取得する。
    const [follows, excluded] = await Promise.all([
      prisma.follow.findMany({ where: { followerId: meId }, select: { followingId: true } }),
      getExcludedAuthorIds(meId),
    ]);
    excludeIds = [
      ...excludeIds,
      ...follows.map((f) => f.followingId),
      ...Array.from(excluded),
    ];
  }

  const users = await prisma.user.findMany({
    where: { id: { notIn: excludeIds } },
    select: {
      id: true,
      username: true,
      displayName: true,
      avatarUrl: true,
      bio: true,
      isPrivate: true,
      isVerified: true,
      isAdmin: true,
      _count: { select: { followers: true } },
    },
    orderBy: { followers: { _count: "desc" } },
    take: limit,
  });

  // 2026-11-22 日次 #12: 鍵アカへのフォロー申請中かどうかを付ける。
  // 申請中のユーザーは一覧に残るため、再タップで黙って取り消されないよう
  // 「申請中」と表示する（プロフィール本体と同じ扱い）。
  let requestedIds = new Set<string>();
  if (meId && users.length > 0) {
    const pending = await prisma.followRequest.findMany({
      where: { requesterId: meId, targetId: { in: users.map((u) => u.id) }, status: "pending" },
      select: { targetId: true },
    });
    requestedIds = new Set(pending.map((r) => r.targetId));
  }

  return NextResponse.json(users.map((u) => ({ ...u, followRequested: requestedIds.has(u.id) })));
}
