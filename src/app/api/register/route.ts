import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { usernameSchema, passwordSchema } from "@/lib/validation";
import { prismaErrorResponse } from "@/lib/apiErrors";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";

const schema = z.object({
  username: usernameSchema,
  password: passwordSchema,
  displayName: z.string().min(1).max(30).optional(),
  bio: z.string().max(300).optional(),
  xHandle: z.string().max(50).optional(),
  instagramHandle: z.string().max(50).optional(),
});

export async function POST(req: Request) {
  try {
    const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
    if (isRateLimited(`register:ip:${ip}`, 5, 60_000)) {
      return NextResponse.json({ error: "登録試行回数が多すぎます" }, { status: 429 });
    }
    let body: unknown;
    try {
      body = await parseJsonBody(req);
    } catch (e) {
      if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
      throw e;
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.errors[0].message }, { status: 400 });
    }
    const { username, password, displayName, bio, xHandle, instagramHandle } = parsed.data;
    const uname = username.toLowerCase();

    const exists = await prisma.user.findUnique({ where: { username: uname } });
    if (exists) return NextResponse.json({ error: "このユーザー名は既に使用されています" }, { status: 409 });

    const passwordHash = await bcrypt.hash(password, 10);
    const user = await prisma.user.create({
      data: {
        username: uname,
        displayName: displayName || username,
        bio: bio?.trim() || null,
        xHandle: xHandle?.trim().replace(/^@+/, "") || null,
        instagramHandle: instagramHandle?.trim().replace(/^@+/, "") || null,
        onboardingDone: true,
        passwordHash,
      },
    });

    return NextResponse.json({ ok: true, userId: user.id });
  } catch (e: unknown) {
    return prismaErrorResponse(e, "register.create");
  }
}
