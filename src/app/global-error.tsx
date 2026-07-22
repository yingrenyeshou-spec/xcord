　"use client";

import { useEffect, useState } from "react";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    console.error("[global-error]", error);
  }, [error]);

  const errorText = [
    error?.message || "(no message)",
    "",
    error?.stack || "",
    error?.digest ? `digest: ${error.digest}` : "",
  ].join("\n");

  const handleCopy = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(errorText);
      } else {
        const ta = document.createElement("textarea");
        ta.value = errorText;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* noop */
    }
  };

  return (
    <html lang="ja">
      <body style={{ background: "#0f1115", color: "#fff", fontFamily: "sans-serif" }}>
        <div style={{ maxWidth: 640, margin: "40px auto", padding: 16 }}>
          <h1 style={{ fontSize: 20, marginBottom: 12 }}>エラーが発生しました</h1>
          <p style={{ opacity: 0.7, marginBottom: 12 }}>
            下のボタンでエラー内容をコピーして、開発者に共有してください。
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
            {errorText}
          </pre>
          <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
            <button
              onClick={handleCopy}
              style={{
                padding: "8px 16px",
                background: copied ? "#3ba55d" : "#2b2d31",
                color: "#fff",
                border: "1px solid rgba(255,255,255,0.15)",
                borderRadius: 6,
              }}
            >
              {copied ? "コピーしました" : "エラーをコピー"}
            </button>
            <button
              onClick={() => reset()}
              style={{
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
        </div>
      </body>
    </html>
  );
}