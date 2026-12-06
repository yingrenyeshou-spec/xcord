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
      className="modal-overlay fixed inset-0 flex items-end md:items-start justify-center z-[70] p-0 md:p-4 md:pt-[8vh]"
      onClick={() => setOpen(false)}
    >
      <div
        ref={panelRef}
        className="modal-panel card w-full md:max-w-lg rounded-t-2xl md:rounded-2xl pb-safe animate-slide-up md:animate-fade-in"
        onClick={(e) => e.stopPropagation()}
      >
        {/* ドラッグハンドル (モバイルのみ) */}
        <div className="flex justify-center pt-3 pb-1 md:hidden">
          <div className="w-10 h-1 rounded-full bg-muted/40" />
        </div>
        <div className="flex items-center justify-between px-4 py-2">
          <h3 className="text-base font-bold tracking-tight">投稿する</h3>
          <button
            onClick={() => setOpen(false)}
            className="text-muted hover:text-primary p-1.5 rounded-full hover:bg-tertiary transition-colors"
            aria-label="閉じる"
          >
            <X size={18} />
          </button>
        </div>
        <div className="border-t border-app">
          <PostComposer
            onPosted={(post, opts) => {
              // 2026-11-28 0341 #1: モーダルからの投稿もホームへ即時反映する。
              // 従来は onPosted={() => setOpen(false)} で投稿を捨てるだけだったため、
              // 投稿した本人のホームに自分の投稿がリロードまで出なかった。
              // ホームは app:post-created を購読して prependPost する。
              // 2026-12-06 日次 #11: スレッド追加の一部失敗時は閉じない
              // (残りの追加分と resumeThreadId がコンポーザーに残り、再試行
              // できる)。メイン投稿自体はホームへ先頭挿入する。
              if (post) window.dispatchEvent(new CustomEvent("app:post-created", { detail: { post } }));
              if (!opts?.partialFailure) setOpen(false);
            }}
          />
        </div>
      </div>
    </div>
  );
}