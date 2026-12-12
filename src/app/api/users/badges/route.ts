import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";

// 本文中の @メンションに認証マークを出すための軽量エンドポイント。
// ?usernames=a,b,c で最大50件までまとめて問い合わせられる
// (投稿1件ごとにメンション分だけリクエストが飛ぶのを避けるため)。
// 2026-12-12 連続スイープ 2341 #13: 未認証・無制限で存在確認と
// 管理者列挙に使えたため、認証必須＋30回/分にし、isAdmin は返さない
// (MentionText は isAdmin が無ければ認証マークのみ表示に落ちる)。
export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) return NextResponse.json({ error: "未認証" }, { status: 401 });
  if (isRateLimited(`user-badges:${session.user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: "取得回数が多すぎます。少し待ってください" }, { status: 429 });
  }
  const { searchParams } = new URL(req.url);
  const raw = searchParams.get("usernames") || "";
  const usernames = Array.from(
    new Set(
      raw
        .split(",")
        .map((u) => u.trim().toLowerCase())
        .filter(Boolean)
    )
  ).slice(0, 50);

  if (usernames.length === 0) return NextResponse.json([]);

  const users = await prisma.user.findMany({
    where: { username: { in: usernames } },
    select: { username: true, isVerified: true },
  });

  return NextResponse.json(users);
}
