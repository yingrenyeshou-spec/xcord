import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { randomBytes, createHash } from "crypto";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";

export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  const userId = session?.user?.id;
  if (!userId) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // GET でも毎回トークンをローテーションするため、トップレベルナビゲーション等
  // での連続発火で未使用トークンが消され続けないようユーザー単位で制限する。
  // 正規フロー（アカウント切替のたびの発行）は 10回/分で十分に収まる。
  // 隣の activate ルートと同じヘルパー・同じ制限値を使う。
  if (isRateLimited(`account-switch-token:${userId}`, 10, 60_000)) {
    return NextResponse.json({ error: "試行回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }
  const raw = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(raw).digest("hex");
  const deviceId = req.headers.get("x-xcord-device-id")?.slice(0, 120) || null;
  // 既存の未使用トークンは無効化してから新しいものを発行する (有効なトークンは常に 1 本)。
  // アカウント復旧コードと同じパターン。ローテーション済み (lastUsedAt 付き) のものは残す。
  await prisma.accountSwitchToken.deleteMany({ where: { userId, lastUsedAt: null } }).catch(() => {});
  await prisma.accountSwitchToken.create({ data: { userId, tokenHash, deviceId, expiresAt: new Date(Date.now() + 14 * 86400000) } });
  await prisma.accountSwitchToken.deleteMany({ where: { userId, expiresAt: { lt: new Date() } } }).catch(() => {});
  return NextResponse.json({ switchToken: raw, username: (session.user as any).name || null });
}
