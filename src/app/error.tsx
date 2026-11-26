"use client";

import { useEffect, useState } from "react";

export default function ErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    console.error("[error-boundary]", error);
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
    <div style={{ maxWidth: 640, margin: "40px auto", padding: 16, color: "var(--text-primary)" }}>
      <h1 style={{ fontSize: 20, marginBottom: 12 }}>エラーが発生しました</h1>
      <p style={{ opacity: 0.7, marginBottom: 12 }}>
        下のボタンでエラー内容をコピーして、開発者に共有してください。
      </p>
      <pre
        style={{
          whiteSpace: "pre-wrap",
          wordBreak: "break-word",
          background: "var(--bg-tertiary)",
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
            background: copied ? "var(--discord-green)" : "var(--bg-tertiary)",
            color: "var(--text-primary)",
            border: "1px solid var(--panel-strong)",
            borderRadius: 6,
          }}
        >
          {copied ? "コピーしました" : "エラーをコピー"}
        </button>
        <button
          onClick={() => reset()}
          style={{
            padding: "8px 16px",
            background: "var(--accent)",
            color: "#fff",
            border: "none",
            borderRadius: 6,
          }}
        >
          再読み込み
        </button>
      </div>
    </div>
  );
}