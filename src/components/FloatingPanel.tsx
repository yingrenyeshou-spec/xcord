"use client";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

// メンバーリストやチャット等、overflow-y-auto なコンテナの中からポップオーバーを
// 開くと、絶対配置ではコンテナの枠でクリップされて「薄く見える/枠外に出ると消える/
// クリックできない」といった不具合が起きる。document.body に portal し、
// position: fixed で座標を計算することでコンテナの overflow / opacity から独立させる。
export default function FloatingPanel({
  open,
  onClose,
  anchorRef,
  children,
  align = "start",
  width = 256,
  className = "",
}: {
  open: boolean;
  onClose: () => void;
  anchorRef: React.RefObject<HTMLElement>;
  children: React.ReactNode;
  align?: "start" | "end";
  width?: number;
  className?: string;
}) {
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [mounted, setMounted] = useState(false);

  useLayoutEffect(() => setMounted(true), []);

  useLayoutEffect(() => {
    if (!open || !anchorRef.current) {
      setPos(null);
      return;
    }
    const margin = 8;
    const update = () => {
      const anchor = anchorRef.current;
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const panelHeight = panelRef.current?.offsetHeight || 0;

      let left = align === "end" ? rect.right - width : rect.left;
      left = Math.min(Math.max(margin, left), window.innerWidth - width - margin);

      let top = rect.bottom + 4;
      const overflowsBottom = top + panelHeight > window.innerHeight - margin;
      if (overflowsBottom) {
        const above = rect.top - panelHeight - 4;
        if (above >= margin) top = above;
      }
      top = Math.min(Math.max(margin, top), Math.max(margin, window.innerHeight - margin));

      setPos({ top, left });
    };
    update();
    // 少し遅らせてもう一度計算(パネルの実高さが確定してから位置を微調整)
    const raf = requestAnimationFrame(update);
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
    };
  }, [open, anchorRef, align, width]);

  if (!open || !mounted) return null;

  return createPortal(
    <>
      <div className="fixed inset-0 z-[100] cursor-default" onClick={onClose} aria-label="閉じる" />
      <div
        ref={panelRef}
        className={`fixed z-[101] max-h-[calc(100dvh-1rem)] overflow-y-auto overscroll-contain ${className}`}
        style={{
          top: pos ? pos.top : -9999,
          left: pos ? pos.left : -9999,
          width,
          visibility: pos ? "visible" : "hidden",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </>,
    document.body
  );
}
