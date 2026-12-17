import { NextResponse } from "next/server";
import { SWITCH_TOKEN_TTL_MS } from "@/lib/switchTokenTtl";
import { getServerSession } from "next-auth";
import { randomBytes, createHash } from "crypto";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { isRateLimited } from "@/lib/rateLimit";
import { isSameOriginRequest } from "@/lib/sameOrigin";
import { lockAccountCredential } from "@/lib/accountCredentialLock";

// 1741 #3: トークン発行は状態変更 (未使用トークンの全削除 + 新規発行) を伴う
// ため GET では行わない。SameSite=Lax のセッション Cookie はトップレベル
// ナビゲーションの GET でも送られるため、他サイトからの遷移で保存済みの
// 切替トークンが無効化される (次回の切替時に再ログインを強いられる軽微な DoS)。
// POST 化によりクロスサイトからの発火は Cookie が送られない (Lax は
// クロスサイト POST に Cookie を付けない) ため成立しない。
// なおミドルウェアは /api/account-switch を CSRF チェックより前に素通り
// させる (activate が未ログイン時にも呼ばれるため) ので、ここで自オリジン
// 確認も行う。ブラウザからの fetch POST には必ず Origin が付く。
// 自オリジン確認は src/lib/sameOrigin.ts の共通関数を使う
// (activate / revoke ルートと同一)。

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
  // deviceId 無しの発行は拒否する。deviceId が null のトークンは activate 時に
  // 任意の端末を受け入れてしまい (初回紐付けの救済を除く)、端末紐付けの意味が
  // なくなるため。サーバー側で deviceId を生成して xcord.device Cookie に
  // httpOnly でセットする案は見送り: ensureDeviceId() が document.cookie から
  // 読む現行クライアント契約と衝突し (httpOnly 化すると JS から読めない)、
  // クライアント班と並行中の契約変更になるため。現行クライアントは
  // ensureDeviceId() で必ず x-xcord-device-id ヘッダーを送るので、正規フロー
  // には影響しない。既発行の null トークンは activate 側の初回紐付けで救済する。
  const deviceId = req.headers.get("x-xcord-device-id")?.trim().slice(0, 120) || null;
  if (!deviceId) {
    return NextResponse.json({ error: "端末情報が必要です" }, { status: 400 });
  }
  // 既存トークンは無効化してから新しいものを発行する (有効なトークンは端末ごとに 1 本)。
  // 2026-11-29 日次 #5: 削除は現在の deviceId に限定する。ユーザー単位で全削除すると、
  // 別端末でログインしただけで元の端末の未使用トークンが消え、ワンタップ切り替えが
  // 401「期限切れ」になる。
  // 2026-12-13 連続スイープ 0741 #2: 使用済み (lastUsedAt 付き) も含めて
  // 同一 userId+deviceId の既存行を全削除する。従来は未使用だけ消して
  // いたため、activate でローテーション済みの行が持つ現行トークンの
  // コピーが、次回パスワードログイン時の再発行後も14日間有効なまま
  // 新トークンと並行していた。
  // 2026-12-13 連続スイープ 1541 #49: 削除→作成をユーザー+端末単位
  // ロック内の単一 Tx で行う。従来は非原子的で、並走発行で有効な
  // 切替トークンが 2 本並行しえた。
  // 2026-12-13 連続スイープ 2341 #2: パスワード変更・端末ログアウトと
  // 同じ認証情報ロックを取り、ロック内で LoginSession の存続を
  // 再確認してから発行する。従来は失効コミット後に発行が走ると
  // 有効トークンが残り、パスワードなしで復帰できた。sid の無い
  // 旧 JWT は失効を確認できないため発行しない (再ログインで sid 付き
  // セッションになる)。username は改名で陳腐化する JWT の name では
  // なく DB の現在値を返す (#3 のクライアント側一致確認用)。
  const sid = (session.user as any).sid as string | undefined;
  let issuedUsername: string | null = null;
  try {
    issuedUsername = await prisma.$transaction(async (tx) => {
      await lockAccountCredential(tx, userId);
      if (!sid) throw new Error("SWITCH_TOKEN_NO_SESSION");
      const loginSession = await tx.loginSession.findUnique({
        where: { id: sid },
        select: { userId: true, deviceId: true },
      });
      if (!loginSession || loginSession.userId !== userId) throw new Error("SWITCH_TOKEN_NO_SESSION");
      // 2026-12-15 連続スイープ 0741 #1: 発行先 deviceId は現在の
      // ログインセッションの端末と一致必須。従来はヘッダーの任意
      // deviceId で発行でき、盗んだ JWT で別 deviceId のトークンを
      // 作ると端末単位のログアウト (me/sessions) の失効をすり抜けて
      // activate で再侵入できた。deviceId 無しセッション (旧ログイン)
      // も一致を確認できないため発行しない (再ログインで紐付く)。
      if (loginSession.deviceId !== deviceId) throw new Error("SWITCH_TOKEN_NO_SESSION");
      const user = await tx.user.findUnique({ where: { id: userId }, select: { username: true } });
      if (!user) throw new Error("SWITCH_TOKEN_NO_SESSION");
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"switch-token:" + userId + ":" + deviceId}))`;
      await tx.accountSwitchToken.deleteMany({ where: { userId, deviceId } });
      await tx.accountSwitchToken.create({ data: { userId, tokenHash, deviceId, expiresAt: new Date(Date.now() + SWITCH_TOKEN_TTL_MS) } });
      await tx.accountSwitchToken.deleteMany({ where: { userId, expiresAt: { lt: new Date() } } });
      return user.username;
    });
  } catch (e: any) {
    if (e?.message === "SWITCH_TOKEN_NO_SESSION") {
      return NextResponse.json({ error: "未認証" }, { status: 401 });
    }
    throw e;
  }
  return NextResponse.json({ switchToken: raw, username: issuedUsername });
}

export async function GET() {
  // 1741 #3: 状態変更つき GET は廃止。発行は POST のみ。
  return NextResponse.json({ error: "Method Not Allowed" }, { status: 405 });
}
