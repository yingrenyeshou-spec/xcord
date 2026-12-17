import { getClientIp } from "@/lib/clientIp";
import { NextRequest, NextResponse } from "next/server";
import { getToken } from "next-auth/jwt";
import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { isValidProfileImageUrl } from "@/lib/imagekitUrl";
import { bioSchema, displayNameSchema, forbiddenControlChars, parseSocialHandle, passwordSchema } from "@/lib/validation";
import { parseJsonBody, isJsonBodyTooLargeError } from "@/lib/safeJson";
import { isReservedUsername } from "@/lib/reserved-paths";
import { isUsernameReservedForOther } from "@/lib/usernameReservation";
import { isSameOriginRequest } from "@/lib/sameOrigin";

const bodySchema = z.object({
  // 2026-12-12 連続スイープ 2341 #21: 設定時と同じ 8〜128字
  // (passwordSchema)。従来は 6〜200字で検証を迂回できた。
  password: passwordSchema,
  // C4: 使い捨ての復旧コード (設定画面でログイン中に発行したもの)。必須。
  recoveryCode: z.string().trim().min(10).max(200),
  displayName: displayNameSchema.optional(),
  // 2026-11-22 2341 #2: PATCH /api/me と同じ bio 検証 (160 字・制御文字なし)。
  // 従来は max(300) のみで、160 字制限と制御文字チェックを迂回できていた。
  bio: bioSchema,
  avatarUrl: z.string().url().max(2000).optional().nullable(),
  // 2026-11-28 0141 連続スイープ #1: PATCH /api/me・register と同じく
  // ハンドルにも制御文字チェックを付ける (復旧経路だけ漏れていた迂回路)。
  xHandle: z.string().trim().max(200).regex(forbiddenControlChars, "制御文字は使用できません").optional().nullable(),
  instagramHandle: z.string().trim().max(200).regex(forbiddenControlChars, "制御文字は使用できません").optional().nullable(),
});

export async function POST(req: NextRequest) {
  // 2026-12-17 連続スイープ 1741 #5: 多層防御。token ルートと同じく
  // 自オリジン確認を冒頭で行う (ミドルウェアは /api/account-recovery
  // を CSRF チェックより前に素通しするため)。
  if (!isSameOriginRequest(req)) {
    return NextResponse.json({ error: "オリジンが一致しません" }, { status: 403 });
  }
  const ip = getClientIp(req.headers);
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

  // 2026-12-13 連続スイープ 1541 K1: 生 req.json() を parseJsonBody
  // (1MB 上限・413) に寄せる。
  let rawBody: unknown;
  try {
    rawBody = await parseJsonBody(req);
  } catch (e) {
    if (isJsonBodyTooLargeError(e)) return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    throw e;
  }
  const parsed = bodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.errors[0]?.message || "入力内容を確認してください" }, { status: 400 });
  }

  // 2026-11-22 2341 #2: アバターも PATCH /api/me と同じホスト限定
  // (ImageKit/Giphy)。任意ホストを許すと、復旧経由で設定した
  // トラッキングピクセル付きアバターが全プロフィール閲覧者に表示される。
  // 2026-12-12 連続スイープ 2341 #21: SNS ハンドルも PATCH /api/me と
  // 同じ正規化＋文字種検証を通す。
  const parsedXHandle = parseSocialHandle(parsed.data.xHandle);
  if (parsedXHandle === undefined) {
    return NextResponse.json({ error: "Xハンドルは英数字と _ のみ使用できます" }, { status: 400 });
  }
  const parsedInstagramHandle = parseSocialHandle(parsed.data.instagramHandle, "instagram");
  if (parsedInstagramHandle === undefined) {
    return NextResponse.json({ error: "Instagramハンドルは英数字と _ と . のみ使用できます" }, { status: 400 });
  }
  // 2026-12-13 連続スイープ 0741 #8: PATCH /api/me と同じ厳格判定
  // (DM フォルダ・非画像拡張子を拒否) を通す。
  if (parsed.data.avatarUrl && !isValidProfileImageUrl(parsed.data.avatarUrl)) {
    return NextResponse.json({ error: "アバター画像はアップロードした画像を指定してください" }, { status: 400 });
  }

  // C4: JWT だけでは復旧させない。短命・使い捨ての復旧コードを必須にする。
  // LoginSession 照合は選ばなかった。LoginSession は User 削除で FK 連鎖削除
  // される (onDelete: Cascade) ため、削除済みアカウントの復旧では照合対象が
  // 常に存在せず、復旧自体が不可能になる。アプリ内にユーザー削除エンドポイントは
  // なく、削除は DB 直操作などで行われるため、この問題は必ず発生する。
  // 代わりに、ログイン中に発行した復旧コード (ハッシュのみ保存・7 日有効・
  // 1 回限り) を第二の鍵にする。発行には getServerSession が通る有効な
  // ログインセッションが必要なため、失効済みセッションから新しいコードは
  // 発行できない。JWT を盗んだだけの攻撃者はコードを持っていない。
  const username = token.name.trim().toLowerCase();
  const tokenHash = crypto.createHash("sha256").update(parsed.data.recoveryCode.trim()).digest("hex");
  const recoveryToken = await prisma.accountRecoveryToken
    .findUnique({ where: { tokenHash }, select: { id: true, userId: true, username: true, expiresAt: true, usedAt: true } })
    .catch(() => null);
  // 2026-11-22 0941 #1 (07:41 設定 #1): ユーザー名の照合は userId + ハッシュ
  // だけにする。JWT の token.name はログイン時にしか更新されず、改名後に
  // 陳腐化する (auth.ts の jwt コールバックは初回サインイン時のみ設定)。
  // 一方 AccountRecoveryToken.username は改名時に me/route.ts が更新する
  // ため、復旧するユーザー名はそちらを正とする。JWT 名との不一致で 401 に
  // すると、改名→削除→復旧が恒久的に不可能になる。
  if (
    !recoveryToken ||
    recoveryToken.userId !== token.id ||
    recoveryToken.usedAt ||
    new Date(recoveryToken.expiresAt) <= new Date()
  ) {
    return NextResponse.json({ error: "復旧コードが無効か、有効期限が切れています" }, { status: 401 });
  }
  const restoredUsername = (recoveryToken.username || username).trim().toLowerCase();

  const existingById = await prisma.user.findUnique({ where: { id: token.id }, select: { id: true } }).catch(() => null);
  if (existingById) {
    return NextResponse.json({ error: "このアカウントはすでに復旧されています。通常のログインをお試しください" }, { status: 409 });
  }

  const existingByUsername = await prisma.user.findUnique({ where: { username: restoredUsername }, select: { id: true } }).catch(() => null);
  if (existingByUsername) {
    return NextResponse.json({ error: "同じユーザー名のアカウントが既に存在します" }, { status: 409 });
  }
  // 2026-12-13 連続スイープ 2341 #8: 予約語・他ユーザーの旧名予約中
  // の名前では復旧できない (改名・登録と同じチェック)。本人の
  // 予約 (改名後に削除した場合) は通す。
  if (isReservedUsername(restoredUsername)) {
    return NextResponse.json({ error: "そのユーザー名は使用できません" }, { status: 409 });
  }
  if (await isUsernameReservedForOther(restoredUsername, token.id)) {
    return NextResponse.json({ error: "そのユーザー名はしばらく使用できません" }, { status: 409 });
  }

  const passwordHash = await bcrypt.hash(parsed.data.password, 12);
  const allowRoleRestore = process.env.ACCOUNT_RECOVERY_ALLOW_ROLE_RESTORE === "true";
  // 2026-11-22 0941 #1: token.picture フォールバックにもホスト限定チェック
  // を適用する。token.picture はログイン時点の DB avatarUrl そのもので、
  // 修正前 (2026-11-20 07:41 以前) の任意ホスト値が残る行だと、body の
  // avatarUrl チェックを迂回して書き戻されてしまう。許可外なら null。
  const rawImage = parsed.data.avatarUrl || (typeof token.picture === "string" ? token.picture : null);
  const restoredImage = rawImage && isValidProfileImageUrl(rawImage) ? rawImage : null;

  // 2026-12-13 連続スイープ 2341 #8: 復旧コードを CAS で先に
  // claim する。従来は作成後に usedAt 更新の失敗を握りつぶして
  // いたため、使い捨て保証が無く並行 restore も両方通った。
  // 作成に失敗したら claim を戻し、コードを再利用可能にする。
  const claimedAt = new Date();
  const claimed = await prisma.accountRecoveryToken.updateMany({
    where: { id: recoveryToken.id, usedAt: null, expiresAt: { gt: claimedAt } },
    data: { usedAt: claimedAt },
  });
  if (claimed.count === 0) {
    return NextResponse.json({ error: "復旧コードが無効か、有効期限が切れています" }, { status: 401 });
  }
  try {
    const user = await prisma.user.create({
      data: {
        id: token.id,
        username: restoredUsername,
        displayName: parsed.data.displayName || restoredUsername,
        bio: parsed.data.bio?.trim() || null,
        avatarUrl: restoredImage,
        xHandle: parsedXHandle,
        instagramHandle: parsedInstagramHandle,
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
    // 作成失敗時は claim を戻す (自分の claim 分だけ)。
    await prisma.accountRecoveryToken
      .updateMany({ where: { id: recoveryToken.id, usedAt: claimedAt }, data: { usedAt: null } })
      .catch(() => null);
    console.error("[account-recovery] restore failed", error);
    return NextResponse.json({ error: "アカウントの復旧に失敗しました。DBの状態を確認してください" }, { status: 500 });
  }
}
