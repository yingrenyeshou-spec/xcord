import { NextResponse } from "next/server";
import { getToken } from "next-auth/jwt";
import type { NextRequest } from "next/server";
import { isPublicInvitePath } from "@/lib/reserved-paths";

// ログイン(=アカウント登録済み)していないユーザーは、サイトのどこを開いても
// 必ずログイン/新規登録画面に誘導する。ログアウト時も同様。
// 公開してよいのは: ログイン/登録/パスワード復旧申請フォーム/認証API/ヘルスチェックのみ。
const PUBLIC_PATHS = ["/login", "/register", "/support", "/recover"];
// /api/internal/* は server.js (Next.jsの外側の素のNodeプロセス) が同一プロセス内の
// 自分自身へ叩く内部専用エンドポイント。ブラウザのセッションCookieを持たないため、
// ここでセッション必須にすると常に401になってしまう。認可は各ルート内の
// x-internal-secret チェックで担保しているので、ミドルウェアの認証は素通りさせる。
// /api/webhooks/* と /api/bot/* も同じく Cookie を使わない公開エンドポイント
// （URL トークン / Bearer トークンで各ルートが自前認証する。Discord の Webhook と
// 同じ考え方で、GitHub Actions 等の外部サービスが任意のオリジンから叩く）。
// ここに入れないと外部からの Webhook/Bot 呼び出しが 401 になる。
// 2026-12-16 連続スイープ 0941 #1: LiveKit webhook (/api/live/webhook) は
// Cookie を持たず署名検証をルート側で行うため公開扱いにする。従来は
// /api/webhooks/ (複数形) しか無く常時 401 で到達不能だった。完全一致のみ
// (配下の将来ルートまで公開しない)。ボディ上限・IP RL はルート側で
// 署名検証前に行う。
const PUBLIC_API_PREFIXES = ["/api/auth", "/api/register", "/api/support", "/api/health", "/api/account-switch", "/api/site-transfer", "/api/account-recovery", "/api/internal", "/api/webhooks/", "/api/bot/", "/api/live/webhook"];

// 全 API のボディ上限 (2MB)。/api/upload と /api/ai/ (base64 画像添付) は
// 個別の上限があるので対象外。Content-Length が無いチャンク転送はここでは
// 弾けない (parseJsonBody を使うルートは別途 1MB で弾く)。
const MAX_API_BODY_BYTES = 2 * 1024 * 1024;
const BODY_LIMIT_EXEMPT_API_PREFIXES = ["/api/upload", "/api/ai/"];

// CSRF: Cookie 認証に依存する書き込み API は、ブラウザが送る Origin/Referer が
// 自サイトと一致することだけを受け入れる。Origin・Referer の両方が無い
// リクエスト (curl・サーバー間呼び出し等) は通す。
// トークン認証の公開エンドポイント (/api/webhooks/*・/api/bot/*) は Cookie を
// 使わないため対象外 (PUBLIC_API_PREFIXES の素通りより後ろの判定でも二重に除外)。
const CSRF_EXEMPT_API_PREFIXES = ["/api/webhooks/", "/api/bot/", "/api/live/webhook"];
// テトリス独立サイト (別ドメイン) 向け API は Cookie 認証を使わない
// (ログインは ID/パスワード検証、ゲスト名チェックとゲスト救済申請は
// 未認証、結果送信は Bearer トークン) ため CSRF 対象外。Cookie で守る
// 書き込みではないので他サイトから叩かれても本人のセッションでは
// 実行されない。ここに載せた POST は下の認証チェックも素通りする
// (isPublicTetrisApi) ため、レート制限・検証は各ルート側が担う。
const CSRF_EXEMPT_TETRIS_PATHS = [
  "/api/tetris-standalone/login",
  "/api/tetris-standalone/guest-name",
  "/api/tetris-standalone/recover-guest",
];
// 独立サイトから直接叩く API の OPTIONS プリフライトだけは、未認証でも
// 各ルートの OPTIONS ハンドラへ通す。通さないとミドルウェアの 401/403 で
// 止まり、ブラウザ側は Failed to fetch になる。許可 Origin の判定と
// CORS ヘッダ付与は各ルート側 (tetrisStandaloneAuth) が行い、許可外
// Origin にはヘッダを付けない。Cookie 認証は跨オリジンへ広げない。
// 旧 Origin と移行先 (2026-12-18) の両方。tetrisStandaloneAuth /
// server.js の Socket CORS と同じリストに揃えること。
const TETRIS_STANDALONE_ORIGINS = [
  "https://tetris-standalone.onrender.com",
  "https://tetris-standalone-s71a.onrender.com",
];
const TETRIS_CORS_PREFLIGHT_PATHS = [
  "/api/tetris-standalone/login",
  "/api/tetris-standalone/guest-name",
  "/api/tetris-standalone/claim-guest",
  "/api/tetris-standalone/recover-guest",
  "/api/games/results",
  "/api/games/tetris-rank",
];

function isTetrisCorsPreflight(req: NextRequest): boolean {
  if (req.method !== "OPTIONS" || !TETRIS_CORS_PREFLIGHT_PATHS.includes(req.nextUrl.pathname)) {
    return false;
  }
  const origin = req.headers.get("origin");
  if (!origin) return false;
  if (TETRIS_STANDALONE_ORIGINS.includes(origin)) return true;
  // 2026-12-16 連続スイープ 0941 #12: API 側 (tetrisStandaloneAuth) が
  // CORS_ALLOWED_ORIGINS で許可する Origin もプリフライトを通す。従来は
  // 固定 Origin 完全一致のみで、環境変数で足した Origin が実際は使えなかった。
  // 判定は API 側と同じ正規化 (末尾スラッシュ除去・"*" は許可しない)。
  const normalized = origin.trim().replace(/\/+$/, "");
  return (process.env.CORS_ALLOWED_ORIGINS || "")
    .split(",")
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter((o) => o && o !== "*")
    .includes(normalized);
}

// 2026-12-13 連続スイープ: プレフィックス判定はパス境界付きにする。
// 境界なし前方一致だと /api/healthXYZ や /api/support-evil のような
// 別ルート (将来追加された場合) まで公開・免除扱いになる。
// 末尾スラッシュ付き (/api/webhooks/ 等) はそのまま前方一致、
// それ以外は完全一致か「プレフィックス + /」で始まるものだけ通す。
// 既存ルート確認済み: /api/register・/api/health は完全一致、
// /api/auth・/api/support は完全一致+配下、account-switch /
// account-recovery / internal / webhooks / bot は配下のみで効く。
function matchesPathPrefix(pathname: string, prefix: string): boolean {
  if (prefix.endsWith("/")) return pathname.startsWith(prefix);
  return pathname === prefix || pathname.startsWith(prefix + "/");
}

function isSameOriginRequest(req: NextRequest): boolean {
  // 比較対象は Host ヘッダー (ブラウザが実際に使ったホスト)。
  // req.nextUrl.origin は使えない: カスタムサーバー (server.js) が
  // hostname "0.0.0.0" で起動しているため、nextUrl は http://0.0.0.0:3101
  // のようなバインド用アドレスになってしまう。
  // スキームは比較しない (同一ホストなら http/https どちらも自サイト)。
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

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // ボディ上限は認証の前に弾く (未ログインの /api/register 等にも巨大ボディを送れたため)。
  if (
    pathname.startsWith("/api/") &&
    req.method !== "GET" &&
    req.method !== "HEAD" &&
    !BODY_LIMIT_EXEMPT_API_PREFIXES.some((p) => matchesPathPrefix(pathname, p))
  ) {
    const len = Number(req.headers.get("content-length") || 0);
    if (Number.isFinite(len) && len > MAX_API_BODY_BYTES) {
      return NextResponse.json({ error: "リクエストボディが大きすぎます" }, { status: 413 });
    }
  }

  if (isTetrisCorsPreflight(req)) return NextResponse.next();

  const isPublicPage = PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(p + "/"));
  const isPublicApi = PUBLIC_API_PREFIXES.some((p) => matchesPathPrefix(pathname, p));
  if (isPublicPage || isPublicApi) return NextResponse.next();

  // 招待リンクの OGP: X / Discord / LINE のクローラは Cookie を持たないため、
  // ここで素通りさせないと /login へリダイレクトされてプレビューが出ない。
  // 対象は GET/HEAD の /invite/[code] と短縮リンク /[code] (予約語以外) のみ。
  // 着地ページは (main) の外にあり認証シェルを通らない。参加処理
  // (POST /api/invites/[code]) は従来通りこの下の認証チェックが守る。
  if ((req.method === "GET" || req.method === "HEAD") && isPublicInvitePath(pathname)) {
    return NextResponse.next();
  }

  // トーナメント詳細の公開 (2026-12-07 B班: ゲスト推薦)。
  // 詳細ページと、詳細表示に必要な2つの GET だけを未認証で通す
  // (一覧 /api/tournaments や export/share/matches/vote 等は対象外)。
  // POST /api/tournaments/[id]/candidates は下の API 判定で素通りさせる
  // (A班のゲスト受付と対になる。ルート側が nominatorId null・承認待ちで
  // 保存し、レート制限・入力検証も担う)。CSRF チェックはそのまま通るため
  // ログイン中の他サイトからの投稿はここで弾かれる。
  const isPublicTournamentGet =
    (req.method === "GET" || req.method === "HEAD") &&
    (/^\/tournaments\/[^/]+$/.test(pathname) ||
      /^\/api\/tournaments\/[^/]+$/.test(pathname) ||
      /^\/api\/tournaments\/[^/]+\/candidates$/.test(pathname));
  if (isPublicTournamentGet) return NextResponse.next();

  // OBSカスタムブラウザドック (2026-12-15): OBS側でログインし直さなくて
  // 済むよう、配信者が発行した署名付き・期限付き・読み取り専用トークンで
  // 開く専用ページと、その読み取りAPIだけ未認証で通す。トークンの検証は
  // API側が行い、トークンなし・期限切れ・改ざんは401になる。
  // 発行API (dock-link) は通常通りログイン必須のまま。
  const isLiveDockPage =
    (req.method === "GET" || req.method === "HEAD") &&
    /^\/live-dock\/[^/]+$/.test(pathname);
  const isLiveDockApi =
    (req.method === "GET" || req.method === "HEAD") &&
    /^\/api\/live\/rooms\/[^/]+\/dock$/.test(pathname);
  if (isLiveDockPage || isLiveDockApi) return NextResponse.next();

  // CSRF チェック: 非 GET の /api/* で Origin/Referer が自サイトと違うものは 403。
  const isBearerResultsPost =
    req.method === "POST" &&
    pathname === "/api/games/results" &&
    /^Bearer[ \t]+/.test(req.headers.get("authorization") || "");
  // ゲスト戦闘力の引き継ぎ (claim-guest) は独立サイトから Bearer で
  // 叩く。Bearer は Cookie 認証ではないため CSRF 対象外にし、下の
  // 認証チェックも素通りさせてルート側の resolveUserId (sid 失効
  // 含む) に判定させる。素通りさせないと失効・期限切れトークンが
  // CORS ヘッダ無しの 401 になり、独立サイト側で読めない。
  // Cookie で叩く場合は従来どおり CSRF + セッション必須のまま。
  const isBearerTetrisClaimPost =
    req.method === "POST" &&
    pathname === "/api/tetris-standalone/claim-guest" &&
    /^Bearer[ \t]+/.test(req.headers.get("authorization") || "");
  if (
    pathname.startsWith("/api/") &&
    req.method !== "GET" &&
    req.method !== "HEAD" &&
    !CSRF_EXEMPT_API_PREFIXES.some((p) => matchesPathPrefix(pathname, p)) &&
    !CSRF_EXEMPT_TETRIS_PATHS.includes(pathname) &&
    !isBearerResultsPost &&
    !isBearerTetrisClaimPost &&
    !isSameOriginRequest(req)
  ) {
    return NextResponse.json({ error: "オリジンが一致しません" }, { status: 403 });
  }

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

  // API: 未認証は401(各ルート内でも二重チェック済みだが、ここでも早期return)。
  // 例外はゲスト推薦の POST 1本のみ (2026-12-07 B班。A班のルート側で
  // 未認証を受け付けるよう変更中。CSRF チェックは上で済ませている)。
  if (pathname.startsWith("/api/")) {
    const isGuestCandidatePost =
      req.method === "POST" && /^\/api\/tournaments\/[^/]+\/candidates$/.test(pathname);
    // テトリス独立サイト (2026-12-15): ランキングは未ログインでも
    // 見られる公開情報。ログイン (トークン発行) とゲスト名チェックも
    // 未認証で叩く前提のエンドポイントのため素通りさせる
    // (各ルート側でレート制限・検証を行う)。
    const isPublicTetrisApi =
      ((req.method === "GET" || req.method === "HEAD") &&
        pathname === "/api/games/tetris-rank") ||
      // ジャムトラック音源の有無確認 (2026-12-18): 取得済み音源 URL は
      // 公開情報で、未ログインでも試聴・購入判定に使う。取得 (POST) は
      // UserTrack の持ち主が必要なためログイン必須のまま。
      ((req.method === "GET" || req.method === "HEAD") &&
        pathname === "/api/games/fortnite-jamtrack") ||
      (req.method === "POST" && CSRF_EXEMPT_TETRIS_PATHS.includes(pathname)) ||
      // claim-guest の Bearer 経路はルート側で認証する (上記コメント)。
      isBearerTetrisClaimPost;
    if (!token && !isGuestCandidatePost && !isPublicTetrisApi) {
      return NextResponse.json({ error: "未認証" }, { status: 401 });
    }
    return NextResponse.next();
  }

  // ページ: 未認証は問答無用でログイン画面へ
  if (!token) {
    const loginUrl = new URL("/login", req.url);
    // 2026-11-29 日次 #3: ログイン後に元の行き先へ戻れるよう、パス+クエリを
    // callbackUrl に付ける (LoginForm が相対パスだけを許可して遷移する)。
    loginUrl.searchParams.set("callbackUrl", `${req.nextUrl.pathname}${req.nextUrl.search}`);
    return NextResponse.redirect(loginUrl);
  }
  return NextResponse.next();
}

export const config = {
  matcher: [
    /*
     * 以下を除く全パスに適用:
     * - _next (Next.jsの内部アセット)
     * - fonts (セルフホストフォント Inter / Noto Sans JP。2026-12-07 の
     *   フォントセルフホスト化で /fonts/*.woff2 に置いた。未認証で/loginに
     *   リダイレクトされるとログイン画面のフォントが読めなくなるため除外する。
     *   旧 next/font の /_next/static/media/*.woff2 と同じ扱い)
     * - favicon.ico / manifest.json / manus-routes.json / PWAアイコンなどの静的ファイル
     *   (これらが未認証で/loginにリダイレクトされると、ホーム画面追加時の
     *    manifest取得やアイコン表示が壊れるため除外する)
     */
    "/((?!_next/static|_next/image|fonts|favicon.ico|manifest.json|manus-routes.json|icon.svg|icon-192.png|icon-512.png|apple-touch-icon.png).*)",
  ],
};
