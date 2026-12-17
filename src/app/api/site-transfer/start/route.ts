import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { isSameOriginRequest } from "@/lib/sameOrigin";
import { getClientIp } from "@/lib/clientIp";
import { shouldShowSiteRedirect } from "@/lib/siteRedirect";
import {
  issueSiteTransferToken,
  siteTransferClientHash,
  siteTransferSecret,
  siteTransferTokenHash,
} from "@/lib/siteTransfer";

// サイト間ログイン引き継ぎの発行側。
// 移転案内バナーの「今すぐ移動」／自動リダイレクトから POST される。
// ログイン済みなら60秒・1回限りの署名付きトークンを発行して移動先の
// 受付URLを返し、未ログインなら移動先URLをそのまま返す（通常の移動）。
// 移動先は管理画面設定のURLのみ（リクエストでは指定できない）。
export async function POST(req: Request) {
  if (!isSameOriginRequest(req)) {
    return NextResponse.json({ error: "オリジンが一致しません" }, { status: 403 });
  }
  const host = (req.headers.get("host") || "").split(":")[0].toLowerCase();

  let setting: { mode: string; targetUrl: string } | null = null;
  try {
    setting = await (prisma as any).siteRedirectSetting.findUnique({ where: { id: "global" } });
  } catch {
    setting = null;
  }
  if (!setting || !shouldShowSiteRedirect(setting as any, host, "/")) {
    return NextResponse.json({ error: "移転案内は設定されていません" }, { status: 404 });
  }
  const target = new URL(setting.targetUrl);

  const session = await getServerSession(authOptions);
  const userId = session?.user?.id;
  const secret = siteTransferSecret();
  if (!userId || !secret) {
    // 未ログイン（または署名鍵なし）は引き継ぎなしで通常移動
    return NextResponse.json({ url: target.toString(), transferred: false });
  }
  if (isRateLimited(`site-transfer-start:${userId}`, 10, 60_000)) {
    return NextResponse.json({ url: target.toString(), transferred: false });
  }

  const { token, payload } = issueSiteTransferToken(userId, host, target.hostname, secret);
  try {
    await (prisma as any).siteTransferToken.create({
      data: {
        id: payload.jti,
        userId,
        tokenHash: siteTransferTokenHash(token),
        clientHash: siteTransferClientHash(
          getClientIp(req.headers),
          req.headers.get("user-agent") || ""
        ),
        expiresAt: new Date(payload.exp),
      },
    });
    // 期限切れの掃除（発行ついで、失敗しても発行は続行）
    await (prisma as any).siteTransferToken
      .deleteMany({ where: { expiresAt: { lt: new Date(Date.now() - 3600_000) } } })
      .catch(() => {});
  } catch {
    // DBに残せないトークンは使い捨てを保証できないので発行しない
    return NextResponse.json({ url: target.toString(), transferred: false });
  }

  const accept = new URL("/api/site-transfer/accept", target.origin);
  accept.searchParams.set("token", token);
  const next = target.pathname + target.search;
  if (next && next !== "/") accept.searchParams.set("next", next);
  return NextResponse.json({ url: accept.toString(), transferred: true });
}
