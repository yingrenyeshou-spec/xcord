import "./globals.css";
import "./fonts.css";
import "../styles/xcord-ultimate.css";
import "../styles/premium-experience.css";
import "../styles/experience-system.css";
import type { Metadata, Viewport } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import Providers from "@/components/Providers";
import IllitBgmPlayerLazy from "@/components/IllitBgmPlayerLazy";
// LIGHT-2 (2026-11-24): ミニプレイヤーは遅延読み込み (GlobalMusicMiniPlayerLazy
// 経由の next/dynamic)。本体ファイルは音楽ボタン班が編集中のため触らない。
// BGM プレイヤー (IllitBgmPlayer) は自動再生の開始が遅れるため静的のまま。
import GlobalMusicMiniPlayerLazy from "@/components/GlobalMusicMiniPlayerLazy";
import GgSansFontLoader from "@/components/GgSansFontLoader";

// フォントは src/app/fonts.css のセルフホスト @font-face（Inter + Noto Sans JP）。
// 2026-12-07 までは next/font/google を使っていたが、Render のクリーンビルドで
// Google Fonts への fetch が断続的に失敗し（loader.js:122 null ext）、
// デプロイが3回連続 build_failed になったため、ビルド時のネットワーク依存を断った。
// --font-app / --font-jp は fonts.css の :root で定義する（描画は従来と同一）。

export const metadata: Metadata = {
  title: "Xcord",
  description: "高級感のあるUIとリアルタイム体験を両立したコミュニティ & AI Studioアプリ",
  manifest: "/manifest.json",
  icons: {
    icon: [
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Xcord",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // F-01 (2026-11-26): maximumScale を削除しピンチズームを許可する。
  viewportFit: "cover",
  themeColor: "#0b1018",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // BGM プレイヤーはルートに置く。(main)/layout.tsx に置くと、(main) の外
  // （ログイン画面など）へ移動したときにアンマウントされて音楽の同期が
  // 止まってしまう。ログイン中だけ鳴らす（ログアウト時は外れて止まる）。
  const session = await getServerSession(authOptions);
  return (
    <html lang="ja" className="dark">
      <head>
        {/* B-2026-12-07 (性能B班): 初回描画に必ず要るラテンサブセットだけ preload。
            inter-006 (Inter latin, 48KB) + noto-jp-123 (Noto Sans JP latin, 24KB)。
            日本語サブセットは表示文字次第で変わるため preload しない
            (preload しすぎると初回 JS と帯域を奪い合う)。 */}
        <link rel="preload" href="/fonts/inter-006.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
        <link rel="preload" href="/fonts/noto-jp-123.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
      </head>
      <body>
        <Providers>
          {/* N-06: gg sans を base64 経由で FontFace API に登録（.woff2 は
              push-files で送れないため。詳細は src/lib/ggSansFontLoader.ts）。 */}
          <GgSansFontLoader />
          {children}
          {session?.user ? <IllitBgmPlayerLazy /> : null}
          {/* どこでも音楽を操作できるミニプレイヤー (/music・ゲーム中も常駐)。
              LIGHT-2: 遅延読み込み (初回はハイドレーション直後にチャンクを読む)。 */}
          {session?.user ? <GlobalMusicMiniPlayerLazy /> : null}
        </Providers>
      </body>
    </html>
  );
}
