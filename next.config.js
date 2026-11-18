function configuredImageHosts() {
  const hosts = new Set();
  const addUrlHost = (raw) => {
    if (!raw) return;
    try {
      const url = new URL(raw);
      if (url.protocol === "https:" && (!url.port || url.port === "443")) {
        hosts.add(url.hostname.toLowerCase().replace(/\.$/, ""));
      }
    } catch {
      // Ignore malformed optional image-host configuration.
    }
  };

  addUrlHost(process.env.IMAGEKIT_URL_ENDPOINT);
  for (const raw of (process.env.AI_IMAGE_ALLOWED_HOSTS || "").split(",")) {
    const value = raw.trim();
    if (!value) continue;
    addUrlHost(value.includes("://") ? value : `https://${value}`);
  }

  return [...hosts].map((hostname) => ({ protocol: "https", hostname }));
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // C2: クリックジャッキング対策のため、iframe 埋め込みは自サイトのみ許可する。
  // 従来の `frame-ancestors *` は、見えない iframe に重ねて「フレンド追加」
  // 「アカウント削除」等のボタンを気づかず踏まされる攻撃を理論上可能にしていた。
  // 注意: プロキシサイト経由の iframe 埋め込みはこれで使えなくなる。
  // プロキシ経由で利用したい場合は、この設定を戻す前に別途の対策が必要。
  async headers() {
    return [
      // P1-1 (2026-11-19 軽量化): public/ の静的アセットに Cache-Control を付ける。
      // 従来は設定が無く、send の既定 max-age=0 のため再訪時も全ファイルが
      // 条件付き再検証(304 でも往復が発生)していた。
      // ・音源(*-audio 配下の .opus.b64/.part1/.part2 とカバー jpg)・公式動画は
      //   一度 push したら内容が変わらないため immutable(1年)。
      // ・ファイターフレーム / レンダーは V-FR7 のように内容が同じパスで
      //   差し替わるため immutable 不可。短めの max-age=3600 にする。
      {
        source: "/aespa-audio/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
      {
        source: "/h2h-audio/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
      {
        source: "/illit-audio/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
      {
        source: "/ive-audio/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
      {
        source: "/newjeans-audio/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
      {
        source: "/official-videos/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
      {
        source: "/fighter-frames/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      {
        source: "/fighter-renders/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      {
        source: "/(.*)",
        headers: [
          { key: "Content-Security-Policy", value: "frame-ancestors 'self';" },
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
          { key: "Strict-Transport-Security", value: "max-age=31536000" },
        ],
      },
    ];
  },
  images: { remotePatterns: configuredImageHosts() },
};
module.exports = nextConfig;
