import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { randomBytes, createHash } from "crypto";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  const userId = session?.user?.id;
  if (!userId) return NextResponse.json({ error: "未認証" }, { status: 401 });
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
