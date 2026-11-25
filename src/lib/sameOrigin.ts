// 自オリジン確認。ブラウザからの fetch POST には Origin が付くため、
// Origin (無ければ Referer) のホストが自ホストと一致することだけを受け入れる。
// Origin・Referer の両方が無いリクエスト (curl・サーバー間呼び出し等) は通す。
// (token ルートの 1741 #3 と同じ方針。ミドルウェアは /api/account-switch を
// CSRF チェックより前に素通りさせるため、各ルートで個別に確認する。)
//
// 呼び出し元: token / activate / revoke ルート。
// 注意: middleware.ts にも同一ロジックのコピーがあるが、middleware.ts は
// 本タスクの変更対象外のため、そちらは既存のコピーを残している。
// 比較対象は Host ヘッダー (ブラウザが実際に使ったホスト)。
// req.nextUrl.origin は使えない: カスタムサーバー (server.js) が hostname
// "0.0.0.0" で起動しているため、nextUrl はバインド用アドレスになってしまう。
// スキームは比較しない (同一ホストなら http/https どちらも自サイト)。
export function isSameOriginRequest(req: Request): boolean {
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
