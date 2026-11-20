import "./globals.css";
import "../styles/xcord-ultimate.css";
import type { Metadata, Viewport } from "next";
import { Inter, Noto_Sans_JP } from "next/font/google";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import Providers from "@/components/Providers";
import IllitBgmPlayer from "@/components/IllitBgmPlayer";
import GlobalMusicMiniPlayer from "@/components/GlobalMusicMiniPlayer";

// X寄りの英数字と、Discordで崩れにくい日本語本文の両方を安っぽく見せない構成にする。
const appFont = Inter({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800", "900"],
  variable: "--font-app",
  display: "swap",
});

const jpFont = Noto_Sans_JP({
  subsets: ["latin"],
  weight: ["400", "500", "700", "900"],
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
  maximumScale: 1,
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
          {children}
          {session?.user ? <IllitBgmPlayer /> : null}
          {/* どこでも音楽を操作できるミニプレイヤー (/music・ゲーム中も常駐)。 */}
          {session?.user ? <GlobalMusicMiniPlayer /> : null}
        </Providers>
      </body>
    </html>
  );
}
