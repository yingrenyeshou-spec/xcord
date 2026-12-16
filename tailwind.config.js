/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  darkMode: "class",
  theme: {
    extend: {
      colors: {
        // Discord風カラーパレット (公式カラー準拠)
        discord: {
          bg: "#313338",         // Primary background
          sidebar: "#2B2D31",    // Channel list / secondary
          serverbar: "#1E1F22",  // Server rail / tertiary
          hover: "#35373C",
          input: "#383A40",
          text: "#DBDEE1",
          muted: "#949BA4",
          accent: "#5865F2",     // Blurple (公式)
          green: "#23A559",
          red: "#F23F43",
          yellow: "#F0B232",
          pink: "#EB459E",
        },
        // Close Friends (親しい友達) 専用のブランドカラー
        close: {
          DEFAULT: "#4CC38A",
          soft: "rgba(76,195,138,.14)",
          strong: "rgba(76,195,138,.35)",
        },
        // 公開範囲別のヒントカラー
        vis: {
          public: "#3BA55D",
          followers: "#5865F2",
          close: "#4CC38A",
          self: "#949BA4",
        },
      },
      // デザイン基準トークン (2026-12-17、DESIGN.md)。
      // primary/secondary/tertiary/accent は従来 config 未定義で、
      // hover:/透明度/border/ring 等が生成されず globals.css の手書きで補完していた。
      // 背景と文字で参照先が違うため backgroundColor/textColor を分けて定義する。
      // 透明度付き (bg-tertiary/40 等) は CSS変数がhexのため Tailwind では
      // 正しく生成できないので、globals.css の color-mix 手書きが引き続き正
      // (レイヤー無しの手書きが utilities レイヤーより優先される)。
      backgroundColor: {
        primary: "var(--bg-primary)",
        secondary: "var(--bg-secondary)",
        tertiary: "var(--bg-tertiary)",
        accent: "var(--accent)",
      },
      textColor: {
        primary: "var(--text-primary)",
        secondary: "var(--text-secondary)",
        accent: "var(--accent)",
      },
      borderColor: {
        primary: "var(--bg-primary)",
        secondary: "var(--bg-secondary)",
        tertiary: "var(--bg-tertiary)",
        accent: "var(--accent)",
      },
      ringColor: {
        accent: "var(--accent)",
      },
      fontFamily: {
        sans: ["var(--font-app)", "var(--font-jp)", "Noto Sans JP", "Hiragino Kaku Gothic ProN", "Hiragino Sans", "Yu Gothic", "system-ui", "sans-serif"], // F-04 (2026-11-26): next/font(--font-app/--font-jp)基軸の1系統に統一
      },
      boxShadow: {
        // Discord のフローティングパネルに近い立体感
        "discord-pop": "0 8px 24px rgba(0,0,0,0.45), 0 1px 0 rgba(255,255,255,.03) inset",
      },
      borderRadius: {
        // Composer/カード全体を Discord 準拠に少し丸く
        "discord": "10px",
        "discord-lg": "16px",
      },
      keyframes: {
        "poll-bar-grow": {
          "0%": { width: "0%" },
          "100%": { width: "var(--poll-pct, 0%)" },
        },
        "close-friends-pulse": {
          "0%, 100%": { boxShadow: "0 0 0 0 rgba(76,195,138,0)" },
          "50%":       { boxShadow: "0 0 0 6px rgba(76,195,138,.14)" },
        },
      },
      animation: {
        "poll-bar-grow": "poll-bar-grow .6s cubic-bezier(.2,.8,.2,1) both",
        "close-friends-pulse": "close-friends-pulse 2.4s ease-in-out infinite",
      },
    },
  },
  plugins: [],
};
