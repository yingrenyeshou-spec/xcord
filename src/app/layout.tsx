import "./globals.css";
import "../styles/xcord-ultimate.css";
import type { Metadata, Viewport } from "next";
import { Inter, Noto_Sans_JP } from "next/font/google";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import Providers from "@/components/Providers";
import IllitBgmPlayer from "@/components/IllitBgmPlayer";
// LIGHT-2 (2026-11-24): ミニプレイヤーは遅延読み込み (GlobalMusicMiniPlayerLazy
// 経由の next/dynamic)。本体ファイルは音楽ボタン班が編集中のため触らない。
// BGM プレイヤー (IllitBgmPlayer) は自動再生の開始が遅れるため静的のまま。
import GlobalMusicMiniPlayerLazy from "@/components/GlobalMusicMiniPlayerLazy";
import GgSansFontLoader from "@/components/GgSansFontLoader";

// X寄りの英数字と、Discordで崩れにくい日本語本文の両方を安っぽく見せない構成にする。
const appFont = Inter({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800", "900"],
  variable: "--font-app",
  display: "swap",
});

const jpFont = Noto_Sans_JP({
  subsets: ["latin"],
  // LIGHT-1 (2026-11-20): ウェイト指定を可変フォント (variable) に変更。
  // 静的 4 ウェイト (400/500/700/900) だと @font-face が 496 件 (124 範囲 × 4)
  // になるが、可変フォントなら 124 件 (各範囲 1 件、font-weight: 100 900) で済む。
  // 400/500/700/900 の描画は可変フォントのインスタンスと同一。
  // 600/800 (font-semibold / font-extrabold) は従来は 700/900 へのフォールバック
  // だったが、可変フォントでは真の 600/800 で描かれる (意図した太さに近づく)。
  weight: "variable",
  variable: "--font-jp",
  display: "swap",
});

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
      <body className={`${appFont.variable} ${jpFont.variable}`}>
        <Providers>
          {/* N-06: gg sans を base64 経由で FontFace API に登録（.woff2 は
              push-files で送れないため。詳細は src/lib/ggSansFontLoader.ts）。 */}
          <GgSansFontLoader />
          {children}
          {session?.user ? <IllitBgmPlayer /> : null}
          {/* どこでも音楽を操作できるミニプレイヤー (/music・ゲーム中も常駐)。
              LIGHT-2: 遅延読み込み (初回はハイドレーション直後にチャンクを読む)。 */}
          {session?.user ? <GlobalMusicMiniPlayerLazy /> : null}
        </Providers>
      </body>
    </html>
  );
}
