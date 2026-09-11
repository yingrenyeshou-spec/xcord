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
  await prisma.accountSwitchToken.create({ data: { userId, tokenHash, deviceId, expiresAt: new Date(Date.now() + 14 * 86400000) } });
  await prisma.accountSwitchToken.deleteMany({ where: { userId, expiresAt: { lt: new Date() } } }).catch(() => {});
  return NextResponse.json({ switchToken: raw, username: (session.user as any).name || null });
}
