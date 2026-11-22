import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { randomBytes, createHash } from "crypto";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";

// 1741 #3: トークン発行は状態変更 (未使用トークンの全削除 + 新規発行) を伴う
// ため GET では行わない。SameSite=Lax のセッション Cookie はトップレベル
// ナビゲーションの GET でも送られるため、他サイトからの遷移で保存済みの
// 切替トークンが無効化される (次回の切替時に再ログインを強いられる軽微な DoS)。
// POST 化によりクロスサイトからの発火は Cookie が送られない (Lax は
// クロスサイト POST に Cookie を付けない) ため成立しない。
// なおミドルウェアは /api/account-switch を CSRF チェックより前に素通り
// させる (activate が未ログイン時にも呼ばれるため) ので、ここで自オリジン
// 確認も行う。ブラウザからの fetch POST には必ず Origin が付く。
function isSameOriginRequest(req: Request): boolean {
  const host = req.headers.get("host") || "";
  const origin = req.headers.get("origin");
  if (origin) {
    try {
      return new URL(origin).host === host;
    } catch {
      return false;
    }
  }
  const referer = req.headers.get("referer");
  if (referer) {
    try {
      return new URL(referer).host === host;
    } catch {
      return false;
    }
  }
  return true;
}

export async function POST(req: Request) {
  if (!isSameOriginRequest(req)) {
    return NextResponse.json({ error: "オリジンが一致しません" }, { status: 403 });
  }
  const session = await getServerSession(authOptions);
  const userId = session?.user?.id;
  if (!userId) return NextResponse.json({ error: "未認証" }, { status: 401 });
  // 連続発火で未使用トークンが消され続けないようユーザー単位で制限する。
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

export async function GET() {
  // 1741 #3: 状態変更つき GET は廃止。発行は POST のみ。
  return NextResponse.json({ error: "Method Not Allowed" }, { status: 405 });
}
