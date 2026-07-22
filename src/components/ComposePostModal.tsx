"use client";
// モバイルの丸い投稿FAB(+ボタン)から開くモーダル。
// 以前は /home#compose に遷移して「ホーム最上部の入力欄までスクロール→フォーカス」
// させる方式だったが、既に /home にいる場合はNext.jsのクライアント遷移が同一ページ内
// ハッシュ変更で完結してしまい、mount専用のuseEffectが再実行されず「何も起きない」
// バグの原因になっていた。
// → FABはページ遷移をせず、この共通モーダルを直接開く方式にする(ページに依存しない)。
import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import PostComposer from "./PostComposer";

export default function ComposePostModal() {
  const [open, setOpen] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const openHandler = () => setOpen(true);
    window.addEventListener("app:compose-open", openHandler);
    return () => window.removeEventListener("app:compose-open", openHandler);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    // 開いた直後にテキストエリアへフォーカスする
    const t = window.setTimeout(() => {
      panelRef.current?.querySelector("textarea")?.focus();
    }, 50);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.clearTimeout(t);
    };
  }, [open]);

  if (!open) return null;

  return (
    <div
      className="modal-overlay fixed inset-0 bg-black/60 flex items-start justify-center z-[70] p-4 pt-[8vh] md:hidden"
      onClick={() => setOpen(false)}
    >
      <div ref={panelRef} className="modal-panel card w-full max-w-lg" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between px-1 pb-2">
          <h3 className="text-lg font-bold">投稿する</h3>
          <button onClick={() => setOpen(false)} className="text-muted hover:text-primary" aria-label="閉じる">
            <X size={20} />
          </button>
        </div>
        <PostComposer onPosted={() => setOpen(false)} />
      </div>
    </div>
  );
}