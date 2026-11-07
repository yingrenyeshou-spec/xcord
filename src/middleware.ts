import { NextResponse } from "next/server";
import { getToken } from "next-auth/jwt";
import type { NextRequest } from "next/server";

// ログイン(=アカウント登録済み)していないユーザーは、サイトのどこを開いても
// 必ずログイン/新規登録画面に誘導する。ログアウト時も同様。
// 公開してよいのは: ログイン/登録/パスワード復旧申請フォーム/認証API/ヘルスチェックのみ。
const PUBLIC_PATHS = ["/login", "/register", "/support", "/recover"];
// /api/internal/* は server.js (Next.jsの外側の素のNodeプロセス) が同一プロセス内の
// 自分自身へ叩く内部専用エンドポイント。ブラウザのセッションCookieを持たないため、
// ここでセッション必須にすると常に401になってしまう。認可は各ルート内の
// x-internal-secret チェックで担保しているので、ミドルウェアの認証は素通りさせる。
const PUBLIC_API_PREFIXES = ["/api/auth", "/api/register", "/api/support", "/api/health", "/api/account-switch", "/api/account-recovery", "/api/internal"];

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  const isPublicPage = PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(p + "/"));
  const isPublicApi = PUBLIC_API_PREFIXES.some((p) => pathname.startsWith(p));
  if (isPublicPage || isPublicApi) return NextResponse.next();

  // 注意: next-auth の getToken() は本来、NEXTAUTH_URL が "https://" で始まるか
  // (または Vercel 環境か) を見て Cookie 名 ("__Secure-" プレフィックス有無) を
  // 自動判定する。しかし Render 上のカスタムサーバー(server.js)では
  // NEXTAUTH_URL が未設定/設定ミスだと自動判定が外れ、auth.ts が実際に発行した
  // "__Secure-next-auth.session-token" を探しに行けず常に未認証扱いになる。
  // その結果 「/home は未ログイン→/loginへ」「/loginはgetServerSessionでは
  // ログイン済み→/homeへ」を無限に繰り返し、ブラウザが
  // "Load cannot follow more than 20 redirections" で止まっていた。
  // secureCookie を auth.ts の cookies.sessionToken 設定と同じ条件
  // (NODE_ENV === "production") で明示することで、Cookie名の判定を一致させる。
  const token = await getToken({
    req,
    secret: process.env.NEXTAUTH_SECRET,
    secureCookie: process.env.NODE_ENV === "production",
  });

  // API: 未認証は401(各ルート内でも二重チェック済みだが、ここでも早期return)
  if (pathname.startsWith("/api/")) {
    if (!token) return NextResponse.json({ error: "未認証" }, { status: 401 });
    return NextResponse.next();
  }

  // ページ: 未認証は問答無用でログイン画面へ
  if (!token) {
    const loginUrl = new URL("/login", req.url);
    return NextResponse.redirect(loginUrl);
  }
  return NextResponse.next();
}

export const config = {
  matcher: [
    /*
     * 以下を除く全パスに適用:
     * - _next (Next.jsの内部アセット)
     * - favicon.ico / manifest.json / manus-routes.json / PWAアイコンなどの静的ファイル
     *   (これらが未認証で/loginにリダイレクトされると、ホーム画面追加時の
     *    manifest取得やアイコン表示が壊れるため除外する)
     */
    "/((?!_next/static|_next/image|favicon.ico|manifest.json|manus-routes.json|icon.svg|icon-192.png|icon-512.png|apple-touch-icon.png).*)",
  ],
};
