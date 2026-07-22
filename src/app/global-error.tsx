"use client";

import { useEffect } from "react";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // ブラウザのコンソールにも出す(PCで開いたときに拾えるように)
    console.error("[global-error]", error);
  }, [error]);

  return (
    <html lang="ja">
      <body style={{ background: "#0f1115", color: "#fff", fontFamily: "sans-serif" }}>
        <div style={{ maxWidth: 640, margin: "40px auto", padding: 16 }}>
          <h1 style={{ fontSize: 20, marginBottom: 12 }}>エラーが発生しました</h1>
          <p style={{ opacity: 0.7, marginBottom: 12 }}>
            この画面を開発者に共有してください(スクリーンショットでOKです)。
          </p>
          <pre
            style={{
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
              background: "#1a1d23",
              padding: 12,
              borderRadius: 8,
              fontSize: 13,
              lineHeight: 1.5,
            }}
          >
            {error?.message || "(no message)"}
            {"\n\n"}
            {error?.stack || ""}
            {error?.digest ? `\n\ndigest: ${error.digest}` : ""}
          </pre>
          <button
            onClick={() => reset()}
            style={{
              marginTop: 16,
              padding: "8px 16px",
              background: "#5865f2",
              color: "#fff",
              border: "none",
              borderRadius: 6,
            }}
          >
            再読み込み
          </button>
        </div>
      </body>
    </html>
  );
}