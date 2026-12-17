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
  // 2026-12-14 画像全滅修正: クライアント側の自アカウント ImageKit 判定
  // (src/lib/imagekitUrl.ts) は NEXT_PUBLIC_IMAGEKIT_URL_ENDPOINT を読むが、
  // Render には IMAGEKIT_URL_ENDPOINT しか無く、未設定のままデプロイされて
  // アバター・投稿画像・アイコン等が全部表示されなくなった。endpoint は
  // 画像 URL 自体に含まれる公開情報なので、ビルド時に既存の
  // IMAGEKIT_URL_ENDPOINT を NEXT_PUBLIC_ へ橋渡しして埋め込む。
  // これで Render の環境変数を追加・変更しなくても厳格判定が効く。
  env: {
    NEXT_PUBLIC_IMAGEKIT_URL_ENDPOINT:
      process.env.NEXT_PUBLIC_IMAGEKIT_URL_ENDPOINT ||
      process.env.IMAGEKIT_URL_ENDPOINT ||
      "",
  },
  // X-Powered-By: Next.js を出さない (使用フレームワークを教えて既知の脆弱性を狙われやすくなるため)。
  poweredByHeader: false,
  // 2026-12-17 ビルドOOM修正: Render無料ビルドで「Linting and checking
  // validity of types」段階が約2GBヒープを使い切りOOMで失敗したため、
  // next build 内の型チェックとESLintを止める。型安全性は落とさない:
  // push前に必ず `npm run gate:live`（tsc --noEmit を含むよう変更済み）と
  // `npx tsc --noEmit` を回す運用が前提。gateを通さずにpushしないこと。
  typescript: { ignoreBuildErrors: true },
  eslint: { ignoreDuringBuilds: true },
  experimental: {
    // LIGHT-2 (2026-11-24 初期ロード削減): lucide-react をバレル import
    // からアイコン単位の import に変換し、未使用アイコンの混入を防ぐ。
    // 128 ファイルが lucide-react を名前付き import している。
    // ツリーシェイクだけでも大半は落ちるが、ここで確実にアイコン単位にする。
    // 効果は親のビルドで First Load JS の前後比較で確認すること。
    optimizePackageImports: ["lucide-react"],
    // ビルド時のメモリ使用量を抑える (Render無料枠のOOM対策)。
    webpackMemoryOptimizations: true,
  },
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
      // ・音源(*-audio 配下の .opus.b64/.part1/.part2 とカバー jpg)は当初
      //   「一度 push したら内容が変わらない」として immutable(1年) にして
      //   いたが、2026-11-19 のアルバム版置換で同じパスの中身が変わり、
      //   旧MV版がブラウザに最大1年残って「アルバム版じゃねえ」になった。
      //   音源の中身は変わりうるため immutable をやめ max-age=3600 にする。
      //   既にキャッシュされた旧音源の破棄は ?v= (audioCacheVersion.ts)
      //   のバージョニングクエリで行う (ヘッダー変更だけでは既存キャッシュ
      //   は消えないため、クエリが本丸)。
      // ・ファイターフレーム / レンダーは V-FR7 のように内容が同じパスで
      //   差し替わるため immutable 不可。短めの max-age=3600 にする。
      {
        source: "/aespa-audio/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      {
        source: "/h2h-audio/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      {
        source: "/illit-audio/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      {
        source: "/ive-audio/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      {
        source: "/newjeans-audio/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      {
        source: "/ichijo-yuu-audio/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      {
        source: "/vaundy-audio/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      {
        source: "/ayumu-imazu-audio/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      {
        source: "/mrs-green-apple-audio/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      {
        source: "/milk-audio/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      {
        source: "/befirst-audio/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      {
        source: "/xg-audio/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      {
        source: "/ae-group-audio/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      {
        source: "/hana-audio/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      {
        source: "/genin-audio/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      // B-2026-12-07 (性能B班・再派遣): higedan-audio (Official HIGE DANdism)
      // が後から追加されたがルールが無く既定 max-age=0 のままだったので追加。
      // 音源と同じく中身が変わりうるため max-age=3600 (immutable 不可)。
      {
        source: "/higedan-audio/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      {
        source: "/tws-audio/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      {
        source: "/issue-audio/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      {
        source: "/twice-audio/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      {
        source: "/ateez-audio/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      {
        source: "/a2o-audio/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      {
        source: "/news-audio/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      {
        source: "/yena-audio/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      {
        source: "/yoasobi-audio/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      {
        source: "/riize-audio/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      {
        source: "/lessera-audio/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      {
        source: "/inmuking-audio/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      {
        source: "/kingnu-audio/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      {
        source: "/lyrics/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      {
        source: "/mv-video/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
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
      // B-2026-12-07 (性能B班): /fonts/* にも max-age=3600 を付ける。
      // 従来はルールが無く既定 max-age=0 のため、再訪のたびに全サブセットが
      // 条件付き再検証 (304 でも往復が発生) していた。音源・フレームと同じ
      // 3600 にする (immutable にはしない。フォントも中身が同じパスで
      // 差し替わることがあり、音源と同じ轍を踏まないため)。
      {
        source: "/fonts/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      // B-2026-12-07 (性能B班): PWA アイコン類も同じく max-age=3600。
      // 内容は滅多に変わらないが、差し替え時の取り残しを避けるため immutable にはしない。
      // (headers の source は :param(正規表現) を解釈しないため、個別に列挙する。)
      {
        source: "/icon-192.png",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      {
        source: "/icon-512.png",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      {
        source: "/apple-touch-icon.png",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      {
        source: "/favicon.ico",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      {
        source: "/icon.svg",
        headers: [{ key: "Cache-Control", value: "public, max-age=3600" }],
      },
      {
        source: "/(.*)",
        headers: [
          // script-src は Next.js のインラインスクリプトの都合で nonce 化が必要なため未設定。
          // 副作用なく追加できるものだけ足す: プラグイン(object/embed)全面禁止、<base> による
          // 相対 URL の乗っ取り防止、フォームの送信先を自サイトに限定 (注入された form による情報送信対策)。
          { key: "Content-Security-Policy", value: "frame-ancestors 'self'; object-src 'none'; base-uri 'self'; form-action 'self';" },
          // MIMEスニッフィングによるXSSの糸口を防ぐ
          { key: "X-Content-Type-Options", value: "nosniff" },
          // 2026-12-13 連続スイープ: COOP/CORP 未設定だった。
          // COOP same-origin: OAuth 等のポップアップ連携は無く (credentials
          // 認証のみ、window.open は noopener 付き) 副作用なし。
          // CORP same-site: 自リソースを他サイトの no-cors 埋め込みから守る。
          // 外部画像・埋め込みの読み込みは相手側ヘッダの話で影響しない。
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          { key: "Cross-Origin-Resource-Policy", value: "same-site" },
          // 他サイトへ遷移する際にフルURL(トークン付きURL等)を渡さない
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          // 通話機能で使うカメラ/マイク/画面共有は自サイトのみ許可、それ以外の強力な機能は無効化
          {
            key: "Permissions-Policy",
            value: "camera=(self), microphone=(self), display-capture=(self), geolocation=(), payment=(), usb=()",
          },
          // Renderは常時HTTPS配信のため、今後もHTTPへ格下げされないようブラウザに強制する
          // includeSubDomains: サブドメインもHTTPS必須に (Render の *.onrender.com は常時HTTPS)。
          // preload: hstspreload.org への登録申請の前提条件。ヘッダー追加だけでは
          // ブラウザのプリロードリストには載らないため、登録は別途申請が必要。
          { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains; preload" },
        ],
      },
    ];
  },
  images: { remotePatterns: configuredImageHosts() },
};
module.exports = nextConfig;
