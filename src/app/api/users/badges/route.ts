import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

// 本文中の @メンションに認証マークを出すための軽量エンドポイント。
// ?usernames=a,b,c で最大50件までまとめて問い合わせられる
// (投稿1件ごとにメンション分だけリクエストが飛ぶのを避けるため)。
export async function GET(req: Request) {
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
    select: { username: true, isVerified: true, isAdmin: true },
  });

  return NextResponse.json(users);
}
