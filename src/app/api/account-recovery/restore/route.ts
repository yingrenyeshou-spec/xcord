import { NextRequest, NextResponse } from "next/server";
import { getToken } from "next-auth/jwt";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";

const bodySchema = z.object({
  password: z.string().min(6).max(200),
  displayName: z.string().trim().min(1).max(30).optional(),
  bio: z.string().max(300).optional(),
  avatarUrl: z.string().url().max(2000).optional().nullable(),
  xHandle: z.string().trim().max(50).optional().nullable(),
  instagramHandle: z.string().trim().max(50).optional().nullable(),
});

export async function POST(req: NextRequest) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  if (isRateLimited(`account-recovery:${ip}`, 5, 10 * 60_000)) {
    return NextResponse.json({ error: "復旧の試行回数が多すぎます。しばらくしてからお試しください" }, { status: 429 });
  }

  const token = await getToken({
    req,
    secret: process.env.NEXTAUTH_SECRET,
    secureCookie: process.env.NODE_ENV === "production",
  });

  if (!token?.id || typeof token.id !== "string" || typeof token.name !== "string") {
    return NextResponse.json({ error: "復旧できるログイン情報が見つかりません" }, { status: 401 });
  }

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.errors[0]?.message || "入力内容を確認してください" }, { status: 400 });
  }

  const username = token.name.trim().toLowerCase();
  const existingById = await prisma.user.findUnique({ where: { id: token.id }, select: { id: true } }).catch(() => null);
  if (existingById) {
    return NextResponse.json({ error: "このアカウントはすでに復旧されています。通常のログインをお試しください" }, { status: 409 });
  }

  const existingByUsername = await prisma.user.findUnique({ where: { username }, select: { id: true } }).catch(() => null);
  if (existingByUsername) {
    return NextResponse.json({ error: "同じユーザー名のアカウントが既に存在します" }, { status: 409 });
  }

  const passwordHash = await bcrypt.hash(parsed.data.password, 12);
  const allowRoleRestore = process.env.ACCOUNT_RECOVERY_ALLOW_ROLE_RESTORE === "true";
  const restoredImage = parsed.data.avatarUrl || (typeof token.picture === "string" ? token.picture : null);

  try {
    const user = await prisma.user.create({
      data: {
        id: token.id,
        username,
        displayName: parsed.data.displayName || username,
        bio: parsed.data.bio?.trim() || null,
        avatarUrl: restoredImage,
        xHandle: parsed.data.xHandle?.trim().replace(/^@+/, "") || null,
        instagramHandle: parsed.data.instagramHandle?.trim().replace(/^@+/, "") || null,
        passwordHash,
        onboardingDone: true,
        // 古い署名済みCookieからの復旧で権限を勝手に昇格させないのが既定値。
        isAdmin: allowRoleRestore ? !!token.isAdmin : false,
        isVerified: allowRoleRestore ? !!token.isVerified : false,
      },
      select: { id: true, username: true, displayName: true, avatarUrl: true },
    });

    console.warn(`[account-recovery] restored account id=${user.id} username=${user.username}`);
    return NextResponse.json({ ok: true, user });
  } catch (error: any) {
    console.error("[account-recovery] restore failed", error);
    return NextResponse.json({ error: "アカウントの復旧に失敗しました。DBの状態を確認してください" }, { status: 500 });
  }
}
