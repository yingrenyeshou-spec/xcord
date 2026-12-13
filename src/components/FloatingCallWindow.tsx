"use client";
// ゲーム中に使うフローティングウィンドウの汎用シェル。
// - ヘッダーのドラッグで移動できる（タッチも可）。画面内に収まるようクランプする。
// - 最小化しても中身はマウントしたまま（映像・音声ストリームは止まらない）。
// - ゲームのキー入力を奪わない：キーボードハンドラは一切持たず、ボタンは
//   クリック後にフォーカスを外す（スペースキー等で誤って再押下されないように）。
// - onClose を渡さない場合は閉じるボタンを出さない（DM通話など、閉じる＝切断の場合は
//   呼び出し側の終了ボタンだけを使う）。
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp, GripVertical, X } from "lucide-react";

export default function FloatingCallWindow({
  title,
  subtitle,
  onClose,
  initialPos,
  children,
}: {
  title: string;
  subtitle?: string;
  /** 省略時は閉じるボタンを出さない。 */
  onClose?: () => void;
  initialPos?: { x: number; y: number };
  children: ReactNode;
}) {
  const [minimized, setMinimized] = useState(false);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; baseX: number; baseY: number } | null>(null);

  // 初期位置は右下。SSR との不一致を避けるためマウント後に決める。
  useEffect(() => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    setPos(
      initialPos ?? {
        x: Math.max(8, w - 336),
        y: Math.max(8, h - 520),
      },
    );
  }, [initialPos]);

  const onHeaderPointerDown = (e: React.PointerEvent) => {
    // ヘッダー内のボタン（最小化・閉じる）からのドラッグ開始はしない。
    if ((e.target as HTMLElement).closest("button")) return;
    if (!pos) return;
    e.preventDefault();
    dragRef.current = { startX: e.clientX, startY: e.clientY, baseX: pos.x, baseY: pos.y };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onHeaderPointerMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    // 2026-12-07 blitz #7: x の上限は窓幅 320px 分を引く。従来は
    // innerWidth - 110 だったため、右端に寄せると最小化・閉じるボタンが
    // 210px 分画面外に出た。狭い画面では 8px を下限にする。
    const nx = Math.min(Math.max(8, d.baseX + e.clientX - d.startX), Math.max(8, window.innerWidth - 320));
    const ny = Math.min(Math.max(8, d.baseY + e.clientY - d.startY), window.innerHeight - 52);
    setPos({ x: nx, y: ny });
  };
  const onHeaderPointerUp = () => {
    dragRef.current = null;
  };

  // 2026-12-07 blitz I班 #7: ブラウザウィンドウのリサイズでも窓を画面内に
  // 収め直す。従来はドラッグ中のクランプだけで、ウィンドウを小さくすると
  // 窓が画面外に取り残された。ドラッグ時と同じ式で再クランプする。
  useEffect(() => {
    const onResize = () => {
      setPos((p) => {
        if (!p) return p;
        return {
          x: Math.min(Math.max(8, p.x), Math.max(8, window.innerWidth - 320)),
          y: Math.min(Math.max(8, p.y), window.innerHeight - 52),
        };
      });
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  if (!pos) return null;

  return (
    <div
      className="fixed z-[70] w-[320px] max-w-[calc(100vw-16px)] rounded-2xl border border-app bg-primary shadow-2xl overflow-hidden"
      style={{ left: pos.x, top: pos.y }}
      role="dialog"
      aria-label={title}
      // ウィンドウ内のボタンをクリックしたらフォーカスを外す。ゲーム中に
      // スペースキー等を押したとき、フォーカスの残ったボタンが誤作動するのを防ぐ。
      // （ウィンドウ内にテキスト入力は無いので、フォーカスを外しても問題ない）
      onClickCapture={(e) => {
        if ((e.target as HTMLElement).closest("button")) {
          (document.activeElement as HTMLElement | null)?.blur?.();
        }
      }}
    >
      <div
        className="flex items-center gap-1.5 px-3 py-2 bg-secondary border-b border-app cursor-grab active:cursor-grabbing select-none"
        style={{ touchAction: "none" }}
        onPointerDown={onHeaderPointerDown}
        onPointerMove={onHeaderPointerMove}
        onPointerUp={onHeaderPointerUp}
        // 2026-12-13 連続スイープ 0541 #30: pointercancel（OSジェスチャ・
        // 通知割り込み等）でもドラッグ状態を落とす。従来は pointerup しか
        // 見ておらず、キャンセル後に指を動かすと窓が追従し続けた。
        onPointerCancel={onHeaderPointerUp}
        onLostPointerCapture={onHeaderPointerUp}
      >
        <GripVertical size={14} className="text-muted shrink-0" />
        <div className="flex-1 min-w-0">
          <div className="font-bold text-sm truncate">{title}</div>
          {subtitle && !minimized && <div className="text-[11px] text-muted truncate">{subtitle}</div>}
        </div>
        <button
          type="button"
          onClick={() => setMinimized((v) => !v)}
          className="p-1.5 rounded-full hover:bg-tertiary text-muted shrink-0"
          title={minimized ? "広げる" : "最小化"}
          aria-label={minimized ? "広げる" : "最小化"}
        >
          {minimized ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
        </button>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-full hover:bg-tertiary text-muted shrink-0"
            title="閉じる（通話は続きます）"
            aria-label="閉じる"
          >
            <X size={16} />
          </button>
        )}
      </div>
      {/* 最小化時は中身を隠すだけ（アンマウントしない＝通話は止まらない）。 */}
      <div style={{ display: minimized ? "none" : undefined }}>{children}</div>
    </div>
  );
}
