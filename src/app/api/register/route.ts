import { getClientIp } from "@/lib/clientIp";
import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { bioSchema, displayNameSchema, forbiddenControlChars, parseSocialHandle, usernameSchema, passwordSchema } from "@/lib/validation";
import { isReservedUsername } from "@/lib/reserved-paths";
import { isUsernameReservedForOther } from "@/lib/usernameReservation";
import { prismaErrorResponse } from "@/lib/apiErrors";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { isSameOriginRequest } from "@/lib/sameOrigin";

const schema = z.object({
  username: usernameSchema,
  password: passwordSchema,
  // 2026-11-27 0941 #2: PATCH /api/me と同じく制御文字を弾く。
  // 登録経路だけチェック無しだと未認証で制御文字入りの表示名・自己紹介を作れる迂回路になる。
  // 2026-12-12 連続スイープ 2341 #21: PATCH /api/me と同じ検証に揃える。
  // displayName は trim 後 1〜30字 (空白のみ不可)、bio は 160字
  // (bioSchema)、SNS ハンドルは下で正規化＋文字種検証する。
  displayName: displayNameSchema.optional(),
  bio: bioSchema,
  xHandle: z.string().max(200).regex(forbiddenControlChars, "制御文字は使用できません").optional(),
  instagramHandle: z.string().max(200).regex(forbiddenControlChars, "制御文字は使用できません").optional(),
});

export async function POST(req: Request) {
  // 2026-12-17 連続スイープ 1741 #5: ミドルウェアは公開APIとして
  // /api/register を CSRF チェックより前に素通しするため、ここで
  // 自オリジン確認を行う。他サイトが訪問者のブラウザから単純
  // リクエストでアカウントを量産し IP 別制限を迂回するのを防ぐ
  // (同一オリジンの登録フォームと Origin・Referer 無しの
  // サーバー間呼び出しは従来どおり通る)。
  if (!isSameOriginRequest(req)) {
    return NextResponse.json({ error: "オリジンが一致しません" }, { status: 403 });
  }
  try {
    const ip = getClientIp(req.headers);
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
    // 2026-12-12 連続スイープ 2341 #23: 予約語・旧名予約中は登録不可。
    if (isReservedUsername(uname)) {
      return NextResponse.json({ error: "このユーザー名は使用できません" }, { status: 400 });
    }
    const parsedXHandle = parseSocialHandle(xHandle);
    if (parsedXHandle === undefined) {
      return NextResponse.json({ error: "Xハンドルは英数字と _ のみ使用できます" }, { status: 400 });
    }
    const parsedInstagramHandle = parseSocialHandle(instagramHandle, "instagram");
    if (parsedInstagramHandle === undefined) {
      return NextResponse.json({ error: "Instagramハンドルは英数字と _ と . のみ使用できます" }, { status: 400 });
    }

    const exists = await prisma.user.findUnique({ where: { username: uname } });
    if (exists) return NextResponse.json({ error: "このユーザー名は既に使用されています" }, { status: 409 });
    if (await isUsernameReservedForOther(uname)) {
      return NextResponse.json({ error: "このユーザー名はしばらく使用できません" }, { status: 409 });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const user = await prisma.user.create({
      data: {
        username: uname,
        displayName: displayName || username,
        bio: bio?.trim() || null,
        xHandle: parsedXHandle,
        instagramHandle: parsedInstagramHandle,
        onboardingDone: true,
        passwordHash,
      },
    });

    return NextResponse.json({ ok: true, userId: user.id });
  } catch (e: unknown) {
    return prismaErrorResponse(e, "register.create");
  }
}
