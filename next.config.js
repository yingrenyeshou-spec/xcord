/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // プロキシサイトからの iframe 埋め込みを許可(ユーザー判断により維持。
  // ただしクリックジャッキング対策が効かなくなる点は要注意 —
  // 見えないiframeに重ねられて「フレンド追加」「アカウント削除」等のボタンを
  // 気づかず踏まされる攻撃が理論上可能。プロキシ経由での利用をやめたら
  // "frame-ancestors 'self'" 等に絞ることを推奨)
  //
  // 以前あった Access-Control-Allow-Origin: * 等のCORSヘッダーは削除した。
  // iframe埋め込み自体にCORSは不要(CORSはfetch/XHRの話で、frame-ancestorsとは無関係)で、
  // これがあると外部サイトのJSからAPIレスポンスを自由に読み取られる余地を広げるだけだった。
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "Content-Security-Policy", value: "frame-ancestors *;" },
          // MIMEスニッフィングによるXSSの糸口を防ぐ
          { key: "X-Content-Type-Options", value: "nosniff" },
          // 他サイトへ遷移する際にフルURL(トークン付きURL等)を渡さない
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          // 通話機能で使うカメラ/マイク/画面共有は自サイトのみ許可、それ以外の強力な機能は無効化
          {
            key: "Permissions-Policy",
            value: "camera=(self), microphone=(self), display-capture=(self), geolocation=(), payment=(), usb=()",
          },
          // Renderは常時HTTPS配信のため、今後もHTTPへ格下げされないようブラウザに強制する
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
        ],
      },
    ];
  },
  images: { remotePatterns: [{ protocol: "https", hostname: "**" }] },
};
module.exports = nextConfig;
