import "./globals.css";
import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import Providers from "@/components/Providers";

// Discordの"gg sans"・Xの"Chirp"はどちらも幾何学的なグロテスク系サンセリフ。
// 従来のNunito Sansは丸みの強いヒューマニストサンセリフで両者と質感がズレていたため、
// より近い印象のInterに変更してアプリ全体の見た目の統一感を底上げする。
const appFont = Inter({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800", "900"],
  variable: "--font-app",
});

export const metadata: Metadata = {
  title: "Social Hub",
  description: "Discordライクな会話体験を強化したリアルタイムコミュニティアプリ",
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
    title: "Social Hub",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  viewportFit: "cover",
  themeColor: "#0f1115",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ja" className="dark">
      <body className={appFont.variable}>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
