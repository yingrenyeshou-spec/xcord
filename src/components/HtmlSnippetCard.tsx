"use client";
import { useState } from "react";
import { Code2, Eye, EyeOff, Download } from "lucide-react";

// 投稿本文がHTMLらしいときに、その下に表示するカード。
// 「プレビュー」: サンドボックス化した iframe に srcdoc で流し込んで安全に描画する
//   (allow-same-origin を付けないことで、埋め込まれたスクリプトが親ページの
//    Cookie やDOMにアクセスできないようにしている)
// 「ダウンロード」: 内容を .txt ファイルとして書き出す
// (2026-12-11 連続スイープ 1741 #7: 従来は .html で書き出していたため、
// 保存して開くと file:// オリジンで攻撃者 HTML が動き、偽ログインフォーム
// 等が出せた。テキストとして保存すれば実行されない)
export default function HtmlSnippetCard({ code }: { code: string }) {
  const [previewOpen, setPreviewOpen] = useState(false);

  const download = () => {
    const blob = new Blob([code], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "snippet.txt";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div
      className="mt-2 max-w-lg rounded-lg border border-app bg-secondary/40 overflow-hidden"
      data-no-thread-link
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex items-center gap-2 px-3 py-2 text-sm">
        <Code2 size={14} className="text-muted shrink-0" />
        <span className="text-muted">HTMLコード</span>
        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            onClick={() => setPreviewOpen((v) => !v)}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs hover:bg-tertiary transition-colors"
          >
            {previewOpen ? <EyeOff size={13} /> : <Eye size={13} />}
            {previewOpen ? "プレビューを閉じる" : "プレビュー"}
          </button>
          <button
            type="button"
            onClick={download}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs hover:bg-tertiary transition-colors"
          >
            <Download size={13} />
            ダウンロード
          </button>
        </div>
      </div>
      {previewOpen && (
        <iframe
          title="HTMLプレビュー"
          sandbox="allow-scripts"
          srcDoc={code}
          className="w-full h-72 bg-white border-t border-app"
        />
      )}
    </div>
  );
}
