// 伝言ゲームの描画キャンバス。<canvas> + Pointer Events (マウス/タッチ/ペン)。
// 途中経過のストロークはソケットで送らない (初期実装の方針。完成品だけを PNG で送る)。
// touch-action: none でモバイルのスクロールと描画が競合しないようにする。
"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Brush, Eraser, RotateCcw, Trash2 } from "lucide-react";

const COLORS = [
  "#000000", "#ffffff", "#e5484d", "#f76b15", "#f5d90a",
  "#46a758", "#0090ff", "#8e4ec6", "#d6409f", "#7a4a21",
];
const WIDTHS = [3, 7, 14];
const CANVAS_W = 640;
const CANVAS_H = 400;

type Point = { x: number; y: number };
type Stroke = { color: string; width: number; eraser: boolean; points: Point[] };

export default function DrawingCanvas({
  onSubmit,
  submitting,
  disabled,
}: {
  onSubmit: (blob: Blob) => void;
  submitting: boolean;
  disabled?: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const strokesRef = useRef<Stroke[]>([]);
  const currentRef = useRef<Stroke | null>(null);
  const [color, setColor] = useState(COLORS[0]);
  const [width, setWidth] = useState(WIDTHS[1]);
  const [tool, setTool] = useState<"pen" | "eraser">("pen");
  const [strokeCount, setStrokeCount] = useState(0);

  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
    for (const stroke of strokesRef.current) {
      if (stroke.points.length === 0) continue;
      ctx.save();
      ctx.globalCompositeOperation = stroke.eraser ? "destination-out" : "source-over";
      ctx.strokeStyle = stroke.color;
      ctx.lineWidth = stroke.width;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(stroke.points[0].x, stroke.points[0].y);
      for (const p of stroke.points.slice(1)) ctx.lineTo(p.x, p.y);
      ctx.stroke();
      ctx.restore();
    }
  }, []);

  useEffect(() => { redraw(); }, [redraw]);

  const posFromEvent = (e: React.PointerEvent<HTMLCanvasElement>): Point | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * CANVAS_W,
      y: ((e.clientY - rect.top) / rect.height) * CANVAS_H,
    };
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (disabled || submitting) return;
    const p = posFromEvent(e);
    if (!p) return;
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    currentRef.current = { color, width, eraser: tool === "eraser", points: [p] };
  };
  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!currentRef.current) return;
    const p = posFromEvent(e);
    if (!p) return;
    currentRef.current.points.push(p);
    redraw();
    // 未確定のストロークも描く (redraw 後に現在のストローク全体を重ねる)。
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (canvas && ctx && currentRef.current.points.length > 1) {
      const s = currentRef.current;
      ctx.save();
      ctx.globalCompositeOperation = s.eraser ? "destination-out" : "source-over";
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.width;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(s.points[0].x, s.points[0].y);
      for (const pt of s.points.slice(1)) ctx.lineTo(pt.x, pt.y);
      ctx.stroke();
      ctx.restore();
    }
  };
  const onPointerUp = () => {
    if (currentRef.current) {
      if (currentRef.current.points.length > 0) {
        strokesRef.current = [...strokesRef.current, currentRef.current];
        setStrokeCount(strokesRef.current.length);
      }
      currentRef.current = null;
      redraw();
    }
  };
  const undo = () => {
    strokesRef.current = strokesRef.current.slice(0, -1);
    setStrokeCount(strokesRef.current.length);
    redraw();
  };
  const clear = () => {
    strokesRef.current = [];
    setStrokeCount(0);
    redraw();
  };
  const submit = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.toBlob((blob) => {
      if (blob) onSubmit(blob);
    }, "image/png");
  };

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 mb-2">
        <button
          type="button"
          onClick={() => setTool("pen")}
          disabled={disabled}
          className={`p-1.5 rounded-md ${tool === "pen" ? "accent-bg text-white" : "hover:bg-tertiary text-muted"}`}
          title="ペン"
          aria-label="ペン"
        >
          <Brush size={16} />
        </button>
        <button
          type="button"
          onClick={() => setTool("eraser")}
          disabled={disabled}
          className={`p-1.5 rounded-md ${tool === "eraser" ? "accent-bg text-white" : "hover:bg-tertiary text-muted"}`}
          title="消しゴム"
          aria-label="消しゴム"
        >
          <Eraser size={16} />
        </button>
        <span className="flex items-center gap-1">
          {COLORS.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => { setColor(c); setTool("pen"); }}
              disabled={disabled}
              className={`w-5 h-5 rounded-full border ${color === c && tool === "pen" ? "ring-2 ring-offset-1 ring-offset-transparent ring-blue-400" : "border-black/30"}`}
              style={{ backgroundColor: c }}
              title={c}
              aria-label={`色 ${c}`}
            />
          ))}
        </span>
        <span className="flex items-center gap-1 ml-1">
          {WIDTHS.map((w) => (
            <button
              key={w}
              type="button"
              onClick={() => setWidth(w)}
              disabled={disabled}
              className={`px-2 py-1 text-xs rounded-md ${width === w ? "accent-bg text-white" : "hover:bg-tertiary text-muted"}`}
              title={`太さ ${w}`}
            >
              {w === WIDTHS[0] ? "細" : w === WIDTHS[1] ? "中" : "太"}
            </button>
          ))}
        </span>
        <span className="ml-auto flex items-center gap-1">
          <button type="button" onClick={undo} disabled={disabled || strokeCount === 0} className="p-1.5 rounded-md hover:bg-tertiary text-muted disabled:opacity-40" title="元に戻す" aria-label="元に戻す">
            <RotateCcw size={16} />
          </button>
          <button type="button" onClick={clear} disabled={disabled || strokeCount === 0} className="p-1.5 rounded-md hover:bg-tertiary text-muted disabled:opacity-40" title="クリア" aria-label="クリア">
            <Trash2 size={16} />
          </button>
        </span>
      </div>
      <canvas
        ref={canvasRef}
        width={CANVAS_W}
        height={CANVAS_H}
        className="w-full rounded-lg border border-app cursor-crosshair bg-white"
        style={{ touchAction: "none" }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={onPointerUp}
        onPointerCancel={onPointerUp}
      />
      <p className="text-xs text-muted mt-1">白紙のままでも提出できます。描いた絵は PNG として保存され、発表まで他のプレイヤーには見えません。</p>
      <button
        type="button"
        onClick={submit}
        disabled={disabled || submitting}
        className="btn w-full mt-2 accent-bg text-white disabled:opacity-50"
      >
        {submitting ? "アップロード中…" : "絵を提出する"}
      </button>
    </div>
  );
}
