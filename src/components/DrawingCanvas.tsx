// 伝言ゲームの描画キャンバス。本家 Gartic Phone の描画ツール風。
// <canvas> + Pointer Events (マウス/タッチ/ペン)。
// ツール: ペン / 直線 / 四角 / 楕円 / 塗りつぶし ( flood fill ) / 消しゴム / スポイト、
// 本家の 18 色 + 自由な色 (カラーピッカー)、太さ 6 段階、元に戻す / やり直す / クリア。
// キャンバス中央には薄い透かしが入る (表示のみ。提出 PNG には入らない)。
// 途中経過のストロークはソケットで送らない
// (初期実装の方針。完成品だけを PNG で送る)。
// touch-action: none でモバイルのスクロールと描画が競合しないようにする。
"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Brush, Eraser, PaintBucket, RotateCcw, RotateCw, Trash2,
  Minus, Square, Circle, Pipette, ZoomIn, ZoomOut,
} from "lucide-react";
/** 裏技 G2（Team C）：G キーの★スタンプ。 */
import {
  GARTIC_STAMP_COLOR,
  GARTIC_STAMP_SHORTCUT_LABEL,
  GARTIC_STAMP_WIDTH,
  starStampPoints,
} from "@/lib/garticSecrets";

// 本家のパレット 18 色 (black, white, pine, green, gold, yellow,
// dark gray, silver, burgundy, red, plum, pink, blue, cyan, brown, orange, coral, beige)。
const COLORS = [
  "#000000", "#ffffff", "#1f6f4a", "#2ea44f",
  "#d4a017", "#ffd60a", "#555555", "#c0c0c0",
  "#800020", "#e5484d", "#8e4ec6", "#ff8fb3",
  "#0090ff", "#00b8d9", "#7a4a21", "#f76b15",
  "#ff7f50", "#e8dcc4",
];
const WIDTHS = [2, 4, 7, 12, 18, 26];
const WIDTH_LABELS = ["極細", "細", "中", "太", "極太", "超極太"];
// G-10: ズーム倍率 (CSS の幅で拡大・縮小するだけなので再ラスタ不要・軽量)。
const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2];
const ZOOM_DEFAULT_INDEX = 2;
const GRID_STEP = 45;
const CANVAS_W = 720;
const CANVAS_H = 450;
// G-05 Animation: 1描画ステップあたりのコマ数。
const ANIMATION_FRAMES = 3;

type Point = { x: number; y: number };
type ShapeKind = "line" | "rect" | "ellipse";
type Stroke = {
  color: string;
  width: number;
  eraser: boolean;
  shape?: ShapeKind;
  /** G-10: 描いたときの不透明度 (0.1〜1)。 */
  opacity: number;
  /** G-10: 図形を塗りつぶすか (false = 中空・枠だけ)。直線・ペンでは無視。 */
  filled?: boolean;
  points: Point[];
};
type Tool = "pen" | "fill" | "eraser" | "pipette" | ShapeKind;

type HistoryEntry = { strokes: Stroke[]; fillSnapshot: string | null };

/** 2026-11-27 日次スイープ #34: アニメーション1コマ分の undo/redo 履歴。 */
type FrameHistory = { history: HistoryEntry[]; redo: HistoryEntry[] };

export default function DrawingCanvas({
  onSubmit,
  onSubmitFrames,
  animationMode,
  submitting,
  disabled,
  onError,
}: {
  onSubmit: (blob: Blob) => void;
  /** G-05 Animation: 3コマ分の提出 (animationMode 時のみ使う)。 */
  onSubmitFrames?: (blobs: Blob[]) => void;
  /** G-05 Animation: true なら3コマ描画モード (タブ＋オニオンスキン)。 */
  animationMode?: boolean;
  submitting: boolean;
  disabled?: boolean;
  /** #11 (2026-12-11 日次スイープ): キャンバス/Blob 生成の失敗を親へ伝える。 */
  onError?: (message: string) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fillLayerRef = useRef<HTMLCanvasElement | null>(null);
  // #8 (2026-12-11 日次スイープ): 塗りレイヤー復元の世代カウンタ。
  // img.onload は非同期のため、高速な undo / コマ切替で古い塗りが
  // 新しい状態に上書きされないよう、復元ごとに世代を進める。
  const fillGenRef = useRef(0);
  // 塗りレイヤーの PNG スナップショットキャッシュ。snapshot() はストローク
  // ごとに呼ばれるため、塗りが変わっていない間は toDataURL を再実行しない。
  const fillSnapshotCacheRef = useRef<string | null>(null);
  const fillDirtyRef = useRef(true);
  const strokesRef = useRef<Stroke[]>([]);
  /** 裏技 G2 用：このターンで★スタンプを押したか（1ターン1回まで。描画ステップごとに再マウントされるため自然にリセットされる）。 */
  const stampUsedRef = useRef(false);
  const currentRef = useRef<Stroke | null>(null);
  // 2026-11-20 日次スイープ #13: 描画中のポインター ID。2本目の指や
  // 右クリックの pointerdown が進行中のストロークを上書きしないようにする。
  const activePointerIdRef = useRef<number | null>(null);
  const shapeStartRef = useRef<Point | null>(null);
  const historyRef = useRef<HistoryEntry[]>([]);
  const redoRef = useRef<HistoryEntry[]>([]);
  // 2026-11-27 日次スイープ #34: アニメーションのコマごとに undo/redo 履歴を
  // 持つ。historyRef/redoRef は表示中のコマのスタックを指し、switchFrame で
  // ここへ保存・ここから復元する (非アニメーションモードでは使わない)。
  const frameHistoriesRef = useRef<FrameHistory[]>([
    { history: [], redo: [] },
    { history: [], redo: [] },
    { history: [], redo: [] },
  ]);
  const [color, setColor] = useState(COLORS[0]);
  // 自由な色 (カラーピッカーで選んだ色)。パレット外の色の保持用。
  const [customColor, setCustomColor] = useState("#ff5c8a");
  const [width, setWidth] = useState(WIDTHS[2]);
  const [tool, setTool] = useState<Tool>("pen");
  // G-10: 不透明度 (0.1〜1、既定 1)・ズーム・グリッド・中空/塗りつぶし図形。
  const [opacity, setOpacity] = useState(1);
  const [zoomIndex, setZoomIndex] = useState(ZOOM_DEFAULT_INDEX);
  const zoom = ZOOMS[zoomIndex];
  const [showGrid, setShowGrid] = useState(false);
  const [shapeFilled, setShapeFilled] = useState(false);
  const [strokeCount, setStrokeCount] = useState(0);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  // G-05 Animation: コマごとのストローク＋塗りスナップショット (3コマ)。
  // 表示中のコマだけ strokesRef / fillLayerRef に載せ、切替時に保存・復元する。
  const framesRef = useRef<Array<{ strokes: Stroke[]; fillSnapshot: string | null }>>([
    { strokes: [], fillSnapshot: null },
    { strokes: [], fillSnapshot: null },
    { strokes: [], fillSnapshot: null },
  ]);
  const [activeFrame, setActiveFrame] = useState(0);
  const [showOnionSkin, setShowOnionSkin] = useState(true);

  const getFillLayer = (): HTMLCanvasElement => {
    if (!fillLayerRef.current) {
      const c = document.createElement("canvas");
      c.width = CANVAS_W;
      c.height = CANVAS_H;
      fillLayerRef.current = c;
    }
    return fillLayerRef.current;
  };

  const drawStrokePath = (ctx: CanvasRenderingContext2D, stroke: Stroke, alphaMul = 1) => {
    ctx.save();
    // 消しゴムは白の source-over。destination-out だと透明ピクセルが
    // 焼き込まれ、消した場所への塗りつぶし (flood fill の境界判定) が
    // 効かなくなる。背景は白固定なので見た目は同じ。
    ctx.globalCompositeOperation = "source-over";
    // G-10: 不透明度。消しゴムは不透明度を引き継ぐと低不透明度で半分しか
    // 消えずゴースト線が残るため、alpha は 1 にする
    // (2026-11-27 日次スイープ #32)。オニオンスキン表示の alphaMul (0.35)
    // だけは消しゴムにも掛ける (前コマのプレビューを薄くするため)。
    ctx.globalAlpha = stroke.eraser ? alphaMul : (stroke.opacity ?? 1) * alphaMul;
    ctx.strokeStyle = stroke.eraser ? "#ffffff" : stroke.color;
    ctx.fillStyle = stroke.eraser ? "#ffffff" : stroke.color;
    ctx.lineWidth = stroke.width;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    if (stroke.shape === "line" && stroke.points.length >= 2) {
      ctx.moveTo(stroke.points[0].x, stroke.points[0].y);
      ctx.lineTo(stroke.points[1].x, stroke.points[1].y);
    } else if (stroke.shape === "rect" && stroke.points.length >= 2) {
      const [a, b] = stroke.points;
      ctx.rect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
    } else if (stroke.shape === "ellipse" && stroke.points.length >= 2) {
      const [a, b] = stroke.points;
      ctx.ellipse(
        (a.x + b.x) / 2, (a.y + b.y) / 2,
        Math.abs(b.x - a.x) / 2, Math.abs(b.y - a.y) / 2,
        0, 0, Math.PI * 2,
      );
    } else {
      if (stroke.points.length === 0) { ctx.restore(); return; }
      ctx.moveTo(stroke.points[0].x, stroke.points[0].y);
      for (const p of stroke.points.slice(1)) ctx.lineTo(p.x, p.y);
    }
    // G-10: 図形は既定で中空 (枠だけ)。塗りつぶしONの四角・楕円だけ fill する。
    if (stroke.filled && (stroke.shape === "rect" || stroke.shape === "ellipse")) ctx.fill();
    else ctx.stroke();
    ctx.restore();
  };

  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
    // 中央の薄い透かし (本家のキャンバスと同じ趣向)。
    ctx.save();
    ctx.fillStyle = "rgba(0, 0, 0, 0.045)";
    ctx.font = "900 54px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("伝言ゲーム", CANVAS_W / 2, CANVAS_H / 2);
    ctx.restore();
    // 塗りつぶしレイヤーは線の下に描く (仕上がりの PNG にも含まれる)。
    const fillLayer = fillLayerRef.current;
    if (fillLayer) ctx.drawImage(fillLayer, 0, 0);
    // G-10: グリッド表示 (表示のみ。提出 PNG には入らない)。
    if (showGrid) {
      ctx.save();
      ctx.strokeStyle = "rgba(0, 0, 0, 0.08)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = GRID_STEP; x < CANVAS_W; x += GRID_STEP) { ctx.moveTo(x, 0); ctx.lineTo(x, CANVAS_H); }
      for (let y = GRID_STEP; y < CANVAS_H; y += GRID_STEP) { ctx.moveTo(0, y); ctx.lineTo(CANVAS_W, y); }
      ctx.stroke();
      ctx.restore();
    }
    // G-05 Animation: オニオンスキン (1つ前のコマの線を薄く重ねて表示。
    // 塗りレイヤーは対象外。現在のストロークの下に描く)。
    if (animationMode && showOnionSkin && activeFrame > 0) {
      const prev = framesRef.current[activeFrame - 1];
      if (prev) {
        for (const stroke of prev.strokes) {
          if (stroke.points.length === 0) continue;
          drawStrokePath(ctx, stroke, 0.35);
        }
      }
    }
    for (const stroke of strokesRef.current) {
      if (stroke.points.length === 0) continue;
      drawStrokePath(ctx, stroke);
    }
  }, [showGrid, animationMode, showOnionSkin, activeFrame]);

  useEffect(() => { redraw(); }, [redraw]);

  const fillSnapshotUrl = useCallback((): string | null => {
    const fillLayer = fillLayerRef.current;
    if (!fillLayer) return null;
    if (fillDirtyRef.current || fillSnapshotCacheRef.current === null) {
      fillSnapshotCacheRef.current = fillLayer.toDataURL("image/png");
      fillDirtyRef.current = false;
    }
    return fillSnapshotCacheRef.current;
  }, []);

  const snapshot = useCallback((): HistoryEntry => {
    return { strokes: [...strokesRef.current], fillSnapshot: fillSnapshotUrl() };
  }, [fillSnapshotUrl]);

  const pushHistory = useCallback(() => {
    historyRef.current = [...historyRef.current.slice(-29), snapshot()];
    redoRef.current = [];
    setCanUndo(true);
    setCanRedo(false);
  }, [snapshot]);

  const restoreHistory = useCallback((entry: HistoryEntry) => {
    strokesRef.current = [...entry.strokes];
    setStrokeCount(strokesRef.current.length);
    const fillLayer = getFillLayer();
    const fctx = fillLayer.getContext("2d");
    fctx?.clearRect(0, 0, CANVAS_W, CANVAS_H);
    fillDirtyRef.current = true;
    if (entry.fillSnapshot) {
      // #8: 世代を捕捉し、陳腐化した onload は無視する。
      const gen = (fillGenRef.current += 1);
      const img = new Image();
      img.onload = () => {
        if (gen !== fillGenRef.current) return;
        fctx?.drawImage(img, 0, 0);
        redraw();
      };
      img.src = entry.fillSnapshot;
    } else {
      // 塗り無しの復元でも世代を進め、前の復元の onload を無効化する。
      fillGenRef.current += 1;
      redraw();
    }
  }, [redraw]);

  const undo = useCallback(() => {
    const prev = historyRef.current.pop();
    if (!prev) {
      setCanUndo(false);
      return;
    }
    redoRef.current = [...redoRef.current.slice(-29), snapshot()];
    restoreHistory(prev);
    setCanUndo(historyRef.current.length > 0);
    setCanRedo(true);
  }, [restoreHistory, snapshot]);

  const redo = useCallback(() => {
    const next = redoRef.current.pop();
    if (!next) {
      setCanRedo(false);
      return;
    }
    historyRef.current = [...historyRef.current.slice(-29), snapshot()];
    restoreHistory(next);
    setCanRedo(redoRef.current.length > 0);
    setCanUndo(true);
  }, [restoreHistory, snapshot]);

  const clear = useCallback(() => {
    pushHistory();
    strokesRef.current = [];
    setStrokeCount(0);
    const fillLayer = getFillLayer();
    fillLayer.getContext("2d")?.clearRect(0, 0, CANVAS_W, CANVAS_H);
    fillDirtyRef.current = true;
    redraw();
  }, [pushHistory, redraw]);

  // G-05 Animation: コマ切替。現在のコマのストローク＋塗りスナップショットを
  // 保存し、切り替え先のコマを復元する。Undo/Redo の履歴はコマごとに持つ
  // (2026-11-27 日次スイープ #34: 以前は切替時にクリアしていたため、
  // 1コマ目のミスが2コマ目を見た後にもう戻せなくなっていた)。
  const switchFrame = useCallback((next: number) => {
    if (!animationMode || next === activeFrame || next < 0 || next >= ANIMATION_FRAMES) return;
    // #9 (2026-12-11 日次スイープ): 描画ストロークの途中でコマを切り替えると
    // 描きかけの線が別コマに移るため、描画中は切替を無視する
    // (タブ・キーボード 1〜3 の両方の呼出に効く)。
    if (currentRef.current !== null) return;
    const cur = framesRef.current[activeFrame];
    if (cur) {
      cur.strokes = [...strokesRef.current];
      cur.fillSnapshot = fillSnapshotUrl();
    }
    // 現在のコマの履歴を保存し、切り替え先のコマの履歴を復元する。
    const histories = frameHistoriesRef.current;
    histories[activeFrame] = { history: historyRef.current, redo: redoRef.current };
    const nextHistory = histories[next] ?? { history: [], redo: [] };
    historyRef.current = nextHistory.history;
    redoRef.current = nextHistory.redo;
    const entry = framesRef.current[next];
    strokesRef.current = entry ? [...entry.strokes] : [];
    setStrokeCount(strokesRef.current.length);
    const fillLayer = getFillLayer();
    const fctx = fillLayer.getContext("2d");
    fctx?.clearRect(0, 0, CANVAS_W, CANVAS_H);
    fillDirtyRef.current = true;
    if (entry?.fillSnapshot) {
      // #8: 世代ガード (restoreHistory と共有)。
      const gen = (fillGenRef.current += 1);
      const img = new Image();
      img.onload = () => {
        if (gen !== fillGenRef.current) return;
        fctx?.drawImage(img, 0, 0);
        redraw();
      };
      img.src = entry.fillSnapshot;
    } else {
      // 塗り無しのコマへ移るときも世代を進め、前の onload を無効化する。
      fillGenRef.current += 1;
    }
    setCanUndo(historyRef.current.length > 0);
    setCanRedo(redoRef.current.length > 0);
    setActiveFrame(next);
    redraw();
  }, [animationMode, activeFrame, redraw]);

  // 196V: キーボードショートカット。Ctrl/Cmd+Z で元に戻す、Ctrl/Cmd+Shift+Z /
  // Ctrl+Y でやり直す。描画ステップ中だけマウントされるため、他の画面の
  // 入力欄には影響しない。
  // G-10: B=ブラシ、E=消しゴム、[ ]=太さを一段階 細く/太く (入力欄に
  // フォーカスがあるときは発火しない)。
  useEffect(() => {
    if (disabled || submitting) return;
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod) {
        const key = e.key.toLowerCase();
        if (key === "z" && !e.shiftKey) { e.preventDefault(); undo(); }
        else if ((key === "z" && e.shiftKey) || key === "y") { e.preventDefault(); redo(); }
        return;
      }
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
      const key = e.key.toLowerCase();
      if (key === "b") { e.preventDefault(); setTool("pen"); }
      else if (key === "e") { e.preventDefault(); setTool("eraser"); }
      else if (key === "g") {
        // 裏技 G2 (Team C)：G キーで金色の★スタンプを1ターンに1回だけ押せる。
        // 通常のストロークとして追加するため、元に戻す・提出の扱いは他の線と同じ。
        if (!stampUsedRef.current) {
          e.preventDefault();
          stampUsedRef.current = true;
          pushHistory();
          const star: Stroke = {
            color: GARTIC_STAMP_COLOR,
            width: GARTIC_STAMP_WIDTH,
            eraser: false,
            opacity: 1,
            points: starStampPoints(CANVAS_W / 2, CANVAS_H / 2),
          };
          strokesRef.current = [...strokesRef.current, star];
          setStrokeCount(strokesRef.current.length);
          redraw();
        }
      }
      else if (key === "1" || key === "2" || key === "3") {
        // G-05 Animation: コマ切替 (1/2/3 キー)。
        if (animationMode) { e.preventDefault(); switchFrame(Number(key) - 1); }
      }
      else if (e.key === "[") {
        e.preventDefault();
        setWidth((w) => WIDTHS[Math.max(0, WIDTHS.indexOf(w) - 1)]);
      } else if (e.key === "]") {
        e.preventDefault();
        setWidth((w) => WIDTHS[Math.min(WIDTHS.length - 1, WIDTHS.indexOf(w) + 1)]);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [disabled, submitting, undo, redo, animationMode, switchFrame, pushHistory, redraw]);

  const posFromEvent = (e: React.PointerEvent<HTMLCanvasElement>): Point | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    return {
      x: Math.floor(((e.clientX - rect.left) / rect.width) * CANVAS_W),
      y: Math.floor(((e.clientY - rect.top) / rect.height) * CANVAS_H),
    };
  };

  // 塗りつぶし (flood fill)。今の合成画像を境界として判定し、
  // 結果だけを塗りレイヤーに載せる (線はその上に残る)。
  const floodFill = useCallback((start: Point, fillColor: string) => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    redraw();
    const image = ctx.getImageData(0, 0, CANVAS_W, CANVAS_H);
    const data = image.data;
    const startIdx = (start.y * CANVAS_W + start.x) * 4;
    const target = [data[startIdx], data[startIdx + 1], data[startIdx + 2], data[startIdx + 3]];
    const [fr, fg, fb] = [parseInt(fillColor.slice(1, 3), 16), parseInt(fillColor.slice(3, 5), 16), parseInt(fillColor.slice(5, 7), 16)];
    if (target[0] === fr && target[1] === fg && target[2] === fb) return;
    const tolerance = 32;
    const matches = (idx: number) =>
      Math.abs(data[idx] - target[0]) <= tolerance &&
      Math.abs(data[idx + 1] - target[1]) <= tolerance &&
      Math.abs(data[idx + 2] - target[2]) <= tolerance &&
      Math.abs(data[idx + 3] - target[3]) <= tolerance;
    const filled = new Uint8Array(CANVAS_W * CANVAS_H);
    const stack: Point[] = [start];
    while (stack.length > 0) {
      const { x, y } = stack.pop()!;
      if (x < 0 || x >= CANVAS_W || y < 0 || y >= CANVAS_H) continue;
      if (filled[y * CANVAS_W + x]) continue;
      const idx = (y * CANVAS_W + x) * 4;
      if (!matches(idx)) continue;
      filled[y * CANVAS_W + x] = 1;
      stack.push({ x: x + 1, y }, { x: x - 1, y }, { x, y: y + 1 }, { x, y: y - 1 });
    }
    const mask = ctx.createImageData(CANVAS_W, CANVAS_H);
    // G-10: 塗りつぶしにも不透明度を反映する。
    const fillAlpha = Math.round(255 * opacity);
    for (let i = 0; i < filled.length; i++) {
      if (!filled[i]) continue;
      const o = i * 4;
      mask.data[o] = fr;
      mask.data[o + 1] = fg;
      mask.data[o + 2] = fb;
      mask.data[o + 3] = fillAlpha;
    }
    const maskCanvas = document.createElement("canvas");
    maskCanvas.width = CANVAS_W;
    maskCanvas.height = CANVAS_H;
    maskCanvas.getContext("2d")?.putImageData(mask, 0, 0);
    const fillLayer = getFillLayer();
    fillLayer.getContext("2d")?.drawImage(maskCanvas, 0, 0);
    fillDirtyRef.current = true;
    redraw();
  }, [redraw, opacity]);

  const drawShapePreview = useCallback((kind: ShapeKind, from: Point, to: Point) => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    redraw();
    drawStrokePath(ctx, { color, width, eraser: false, opacity, filled: shapeFilled, shape: kind, points: [from, to] });
  }, [color, width, opacity, shapeFilled, redraw]);

  const isShapeTool = (t: Tool): t is ShapeKind => t === "line" || t === "rect" || t === "ellipse";

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (disabled || submitting) return;
    // 2026-11-20 日次スイープ #13: プライマリポインター以外は無視する。
    // 右クリック (button=2) での描画と、2本目の指によるストロークの
    // 上書きを防ぐ。タッチ・ペンは button が 0 のため影響しない。
    if (!e.isPrimary) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (activePointerIdRef.current !== null) return;
    const p = posFromEvent(e);
    if (!p) return;
    if (tool === "fill") {
      pushHistory();
      floodFill(p, color);
      return;
    }
    // 196V: スポイト。タップした場所の色を拾ってペンに戻る。
    if (tool === "pipette") {
      const picked = pickColorAt(p);
      if (picked) {
        setColor(picked);
        setTool("pen");
      }
      return;
    }
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    activePointerIdRef.current = e.pointerId;
    if (isShapeTool(tool)) {
      shapeStartRef.current = p;
      currentRef.current = { color, width, eraser: false, opacity, filled: shapeFilled, shape: tool, points: [p, p] };
      return;
    }
    currentRef.current = { color, width, eraser: tool === "eraser", opacity, points: [p] };
  };
  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    // 2026-11-20 日次スイープ #13: 描画中のポインター以外からの
    // move は無視する (2本目の指がストロークに混ざらないように)。
    if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) return;
    if (!currentRef.current) return;
    const p = posFromEvent(e);
    if (!p) return;
    if (isShapeTool(tool) && shapeStartRef.current) {
      currentRef.current.points = [shapeStartRef.current, p];
      drawShapePreview(tool, shapeStartRef.current, p);
      return;
    }
    const prevPoint = currentRef.current.points[currentRef.current.points.length - 1];
    currentRef.current.points.push(p);
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (canvas && ctx && (currentRef.current.eraser || (currentRef.current.opacity ?? 1) >= 1)) {
      // 不透明なペン/消しゴムは新しい区間だけを描く。全ストローク再描画は
      // 線が増えるほど重くなっていた (表示中のキャンバスには確定分＋
      // ここまでの未確定分が既に描かれている)。
      drawStrokePath(ctx, { ...currentRef.current, points: [prevPoint, p] });
    } else {
      // 半透明は区間ごとに重ねると継ぎ目が濃くなるため従来どおり全描画。
      redraw();
      if (canvas && ctx && currentRef.current.points.length > 1) {
        drawStrokePath(ctx, currentRef.current);
      }
    }
  };
  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    // 2026-11-20 日次スイープ #13: 描画中のポインター以外からの
    // up/leave/cancel は無視する。
    if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) return;
    if (currentRef.current) {
      // 2026-11-20 日次スイープ #15: 面積ゼロの図形 (クリックだけで
      // [p, p] になった直線・四角・楕円) は不可視ストロークとして履歴に
      // 残さない。最大辺が 2px 未満なら破棄する。ペンのクリック
      // (丸い点として見える) は残す。
      const s = currentRef.current;
      const isZeroShape = !!s.shape && s.points.length >= 2 &&
        Math.max(Math.abs(s.points[1].x - s.points[0].x), Math.abs(s.points[1].y - s.points[0].y)) < 2;
      if (!isZeroShape && s.points.length > 0) {
        pushHistory();
        strokesRef.current = [...strokesRef.current, currentRef.current];
        setStrokeCount(strokesRef.current.length);
      }
      currentRef.current = null;
      shapeStartRef.current = null;
      activePointerIdRef.current = null;
      redraw();
    }
  };
  // 提出・スポイト用の合成画像 (白背景 + 塗りレイヤー + ストローク。透かしなし)。
  // 表示キャンバスには薄い透かしが入るが、提出 PNG に透かしが焼き込まれない
  // よう (196V P2-17)、提出はこの別キャンバスから出す。スポイトも同じ合成
  // 画像から色を拾うので、透かしの灰色に引っ張られない。
  const compositeImage = useCallback((): HTMLCanvasElement | null => {
    const out = document.createElement("canvas");
    out.width = CANVAS_W;
    out.height = CANVAS_H;
    const octx = out.getContext("2d");
    if (!octx) return null;
    octx.fillStyle = "#ffffff";
    octx.fillRect(0, 0, CANVAS_W, CANVAS_H);
    const fillLayer = fillLayerRef.current;
    if (fillLayer) octx.drawImage(fillLayer, 0, 0);
    for (const stroke of strokesRef.current) {
      if (stroke.points.length === 0) continue;
      drawStrokePath(octx, stroke);
    }
    return out;
  }, []);

  // G-05 Animation: 指定コマの合成画像 (白背景 + 塗りレイヤー + ストローク)。
  // 塗りスナップショットは Image へのデコードが必要なため非同期。
  const compositeFrame = useCallback(async (frameIndex: number): Promise<HTMLCanvasElement | null> => {
    const entry = framesRef.current[frameIndex];
    if (!entry) return null;
    const out = document.createElement("canvas");
    out.width = CANVAS_W;
    out.height = CANVAS_H;
    const octx = out.getContext("2d");
    if (!octx) return null;
    octx.fillStyle = "#ffffff";
    octx.fillRect(0, 0, CANVAS_W, CANVAS_H);
    if (entry.fillSnapshot) {
      await new Promise<void>((resolve) => {
        const img = new Image();
        img.onload = () => { octx.drawImage(img, 0, 0); resolve(); };
        img.onerror = () => resolve();
        img.src = entry.fillSnapshot as string;
      });
    }
    for (const stroke of entry.strokes) {
      if (stroke.points.length === 0) continue;
      drawStrokePath(octx, stroke);
    }
    return out;
  }, []);

  // スポイト: 指定位置の色を拾ってカレント色にする。
  const pickColorAt = useCallback((p: Point): string | null => {
    const out = compositeImage();
    if (!out) return null;
    const octx = out.getContext("2d");
    if (!octx) return null;
    const x = Math.max(0, Math.min(CANVAS_W - 1, Math.floor(p.x)));
    const y = Math.max(0, Math.min(CANVAS_H - 1, Math.floor(p.y)));
    const d = octx.getImageData(x, y, 1, 1).data;
    const hex = (v: number) => v.toString(16).padStart(2, "0");
    return `#${hex(d[0])}${hex(d[1])}${hex(d[2])}`;
  }, [compositeImage]);

  const submit = () => {
    // #11 (2026-12-11 日次スイープ): キャンバス/Blob 生成の失敗を無言で
    // 捨てない。親 (GamePanel) へエラー表示を出す。
    const out = compositeImage();
    if (!out) {
      onError?.("絵を作れませんでした。もう一度お試しください");
      return;
    }
    out.toBlob((blob) => {
      if (blob) onSubmit(blob);
      else onError?.("絵を作れませんでした。もう一度お試しください");
    }, "image/png");
  };

  // G-05 Animation: 3コマをそれぞれ PNG 化して提出する。提出前に現在のコマを保存する。
  const submitFrames = async () => {
    if (!onSubmitFrames) { submit(); return; }
    const cur = framesRef.current[activeFrame];
    if (cur) {
      cur.strokes = [...strokesRef.current];
      cur.fillSnapshot = fillSnapshotUrl();
    }
    const blobs: Blob[] = [];
    for (let i = 0; i < ANIMATION_FRAMES; i++) {
      const out = await compositeFrame(i);
      if (!out) {
        onError?.("絵を作れませんでした。もう一度お試しください");
        return;
      }
      const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, "image/png"));
      if (!blob) {
        onError?.("絵を作れませんでした。もう一度お試しください");
        return;
      }
      blobs.push(blob);
    }
    onSubmitFrames(blobs);
  };

  const toolBtn = (active: boolean) =>
    `p-2 rounded-xl transition-colors ${active ? "bg-[#7c5cff] text-white shadow" : "hover:bg-black/5 text-gray-600"}`;

  return (
    <div>
      {/* G-10: ズームは CSS の幅だけ (再ラスタなし・軽量)。posFromEvent は
          getBoundingClientRect 基準なので座標換算はズーム後も正しい。
          200% では横スクロールが出る。 */}
      <div className="overflow-auto rounded-2xl border-4 border-white shadow-lg bg-white">
        <div style={{ width: `${zoom * 100}%`, minWidth: `${zoom * 100}%` }}>
          <canvas
            ref={canvasRef}
            width={CANVAS_W}
            height={CANVAS_H}
            // 2026-11-27 日次スイープ #35: 支援技術から見える名前と役割を付ける。
            // 描画機能そのものは変えない (キーボード描画は非対応のまま)。
            role="img"
            aria-label="描画キャンバス"
            className="block w-full cursor-crosshair bg-white"
            style={{ touchAction: "none" }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerLeave={onPointerUp}
            onPointerCancel={onPointerUp}
            // 2026-11-20 日次スイープ #13: キャンバス上での右クリックメニューを
            // 抑止する (右クリックドラッグでの描画と一緒にメニューが出ていた)。
            onContextMenu={(e) => e.preventDefault()}
          />
        </div>
      </div>

      {/* G-05 Animation: コマ切替タブ＋オニオンスキン */}
      {animationMode && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="flex items-center gap-1 rounded-2xl bg-white px-1.5 py-1.5 shadow">
            {[0, 1, 2].map((i) => (
              <button
                key={i}
                type="button"
                onClick={() => switchFrame(i)}
                disabled={disabled || submitting}
                className={`px-3 py-1.5 rounded-xl text-xs font-black transition-colors ${activeFrame === i ? "bg-[#7c5cff] text-white shadow" : "text-gray-600 hover:bg-black/5"}`}
                aria-pressed={activeFrame === i}
              >
                {i + 1}コマ目
              </button>
            ))}
          </span>
          <button
            type="button"
            onClick={() => setShowOnionSkin((v) => !v)}
            disabled={disabled}
            className={`px-3 py-2 rounded-2xl text-xs font-black shadow transition-colors ${showOnionSkin ? "bg-[#7c5cff] text-white" : "bg-white text-gray-600 hover:bg-gray-50"}`}
            title="1つ前のコマを薄く重ねて表示する (線のみ)"
            aria-pressed={showOnionSkin}
          >
            オニオンスキン {showOnionSkin ? "ON" : "OFF"}
          </button>
          <span className="text-[11px] font-bold text-gray-500">3コマ描くとコマ撮りアニメになります</span>
        </div>
      )}

      {/* ズーム・グリッド行 (G-10) */}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <span className="flex items-center gap-1 rounded-2xl bg-white px-2 py-1.5 shadow">
          <button type="button" onClick={() => setZoomIndex((i) => Math.max(0, i - 1))} disabled={disabled || zoomIndex <= 0} className="p-1.5 rounded-lg hover:bg-black/5 text-gray-600 disabled:opacity-40" title="縮小" aria-label="縮小">
            <ZoomOut size={16} />
          </button>
          <span className="w-12 text-center text-xs font-black tabular-nums text-gray-700">{Math.round(zoom * 100)}%</span>
          <button type="button" onClick={() => setZoomIndex((i) => Math.min(ZOOMS.length - 1, i + 1))} disabled={disabled || zoomIndex >= ZOOMS.length - 1} className="p-1.5 rounded-lg hover:bg-black/5 text-gray-600 disabled:opacity-40" title="拡大" aria-label="拡大">
            <ZoomIn size={16} />
          </button>
          {zoomIndex !== ZOOM_DEFAULT_INDEX && (
            <button type="button" onClick={() => setZoomIndex(ZOOM_DEFAULT_INDEX)} disabled={disabled} className="px-2 py-1 rounded-lg text-[11px] font-black text-[#7c5cff] hover:bg-[#7c5cff]/10">
              100%に戻す
            </button>
          )}
        </span>
        <button
          type="button"
          onClick={() => setShowGrid((v) => !v)}
          disabled={disabled}
          className={`px-3 py-2 rounded-2xl text-xs font-black shadow transition-colors ${showGrid ? "bg-[#7c5cff] text-white" : "bg-white text-gray-600 hover:bg-gray-50"}`}
          title="グリッドの表示・非表示 (提出する絵には入りません)"
          aria-pressed={showGrid}
        >
          グリッド {showGrid ? "ON" : "OFF"}
        </button>
        <button
          type="button"
          onClick={() => setShapeFilled((v) => !v)}
          disabled={disabled}
          className={`px-3 py-2 rounded-2xl text-xs font-black shadow transition-colors ${shapeFilled ? "bg-[#7c5cff] text-white" : "bg-white text-gray-600 hover:bg-gray-50"}`}
          title="四角・楕円を枠だけ (中空) にするか、塗りつぶすか"
          aria-pressed={shapeFilled}
        >
          図形: {shapeFilled ? "塗りつぶし" : "中空"}
        </button>
      </div>

      {/* ツールバー (本家風: 下部にツール・色・太さを並べる) */}
      <div className="mt-3 rounded-2xl bg-white p-2.5 shadow-lg flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="flex items-center gap-1">
          <button type="button" onClick={() => setTool("pen")} disabled={disabled} className={toolBtn(tool === "pen")} title="ペン" aria-label="ペン">
            <Brush size={18} />
          </button>
          <button type="button" onClick={() => setTool("line")} disabled={disabled} className={toolBtn(tool === "line")} title="直線" aria-label="直線">
            <Minus size={18} />
          </button>
          <button type="button" onClick={() => setTool("rect")} disabled={disabled} className={toolBtn(tool === "rect")} title="四角" aria-label="四角">
            <Square size={18} />
          </button>
          <button type="button" onClick={() => setTool("ellipse")} disabled={disabled} className={toolBtn(tool === "ellipse")} title="楕円" aria-label="楕円">
            <Circle size={18} />
          </button>
          <button type="button" onClick={() => setTool("fill")} disabled={disabled} className={toolBtn(tool === "fill")} title="塗りつぶし" aria-label="塗りつぶし">
            <PaintBucket size={18} />
          </button>
          <button type="button" onClick={() => setTool("eraser")} disabled={disabled} className={toolBtn(tool === "eraser")} title="消しゴム" aria-label="消しゴム">
            <Eraser size={18} />
          </button>
          <button type="button" onClick={() => setTool("pipette")} disabled={disabled} className={toolBtn(tool === "pipette")} title="スポイト (タップした場所の色を拾う)" aria-label="スポイト">
            <Pipette size={18} />
          </button>
        </span>

        <span className="w-px self-stretch bg-black/10 hidden sm:block" />

        <span className="flex items-center gap-1.5 flex-wrap max-w-[300px]">
          {COLORS.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => { setColor(c); if (tool === "eraser") setTool("pen"); }}
              disabled={disabled}
              className={`w-6 h-6 rounded-full border transition-transform hover:scale-110 ${color === c && tool !== "eraser" ? "ring-2 ring-offset-2 ring-[#7c5cff] scale-110" : "border-black/20"}`}
              style={{ backgroundColor: c }}
              title={c}
              aria-label={`色 ${c}`}
            />
          ))}
          {/* 自由な色: カラーピッカーで好きな色を選べる (パレットの 18 色以外)。
              選んだ色は丸に反映され、ペンの色になる (消しゴム中ならペンに戻る)。 */}
          <label
            className={`relative w-6 h-6 rounded-full border border-black/20 cursor-pointer flex items-center justify-center text-[11px] font-black text-white transition-transform hover:scale-110 ${!COLORS.includes(color) && tool !== "eraser" ? "ring-2 ring-offset-2 ring-[#7c5cff] scale-110" : ""}`}
            style={{ background: !COLORS.includes(color) && tool !== "eraser" ? color : `conic-gradient(#e5484d, #f76b15, #ffd60a, #2ea44f, #0090ff, #8e4ec6, #e5484d)` }}
            title="自由な色を選ぶ"
          >
            <span aria-hidden className="pointer-events-none drop-shadow">+</span>
            <input
              type="color"
              value={customColor}
              disabled={disabled}
              onChange={(e) => {
                setCustomColor(e.target.value);
                setColor(e.target.value);
                if (tool === "eraser") setTool("pen");
              }}
              className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
              aria-label="自由な色を選ぶ"
            />
          </label>
        </span>

        <span className="w-px self-stretch bg-black/10 hidden sm:block" />

        <span className="flex items-center gap-1">
          {WIDTHS.map((w, i) => (
            <button
              key={w}
              type="button"
              onClick={() => setWidth(w)}
              disabled={disabled}
              className={`w-8 h-8 rounded-full flex items-center justify-center transition-colors ${width === w ? "bg-[#7c5cff]/15 ring-2 ring-[#7c5cff]" : "hover:bg-black/5"}`}
              title={`太さ: ${WIDTH_LABELS[i]}`}
              aria-label={`太さ ${WIDTH_LABELS[i]}`}
            >
              <span className="rounded-full bg-gray-800" style={{ width: Math.max(4, w), height: Math.max(4, w) }} />
            </button>
          ))}
        </span>

        <span className="w-px self-stretch bg-black/10 hidden sm:block" />

        {/* G-10: 不透明度スライダー (10〜100%) */}
        <span className="flex items-center gap-2" title="不透明度">
          <span className="text-[11px] font-black text-gray-500 whitespace-nowrap">不透明度</span>
          <input
            type="range"
            min={10}
            max={100}
            step={5}
            value={Math.round(opacity * 100)}
            disabled={disabled}
            onChange={(e) => setOpacity(Number(e.target.value) / 100)}
            className="w-24 accent-[#7c5cff]"
            aria-label="不透明度"
          />
          <span className="w-10 text-xs font-black tabular-nums text-gray-700">{Math.round(opacity * 100)}%</span>
        </span>

        <span className="ml-auto flex items-center gap-1">
          <button type="button" onClick={undo} disabled={disabled || !canUndo} className="p-2 rounded-xl hover:bg-black/5 text-gray-600 disabled:opacity-40" title="元に戻す" aria-label="元に戻す">
            <RotateCcw size={18} />
          </button>
          <button type="button" onClick={redo} disabled={disabled || !canRedo} className="p-2 rounded-xl hover:bg-black/5 text-gray-600 disabled:opacity-40" title="やり直す" aria-label="やり直す">
            <RotateCw size={18} />
          </button>
          <button type="button" onClick={clear} disabled={disabled || (strokeCount === 0 && !canUndo)} className="p-2 rounded-xl hover:bg-black/5 text-gray-600 disabled:opacity-40" title="クリア" aria-label="クリア">
            <Trash2 size={18} />
          </button>
        </span>
      </div>

      <p className="text-xs text-white/70 mt-2">
        塗りつぶしは囲んだところに色がつきます。白紙のままでも提出できます。描いた絵は発表まで他のプレイヤーには見えません。
        ショートカット: Ctrl+Z 元に戻す / Ctrl+Y やり直す / B ブラシ / E 消しゴム / [ ] 太さ / {GARTIC_STAMP_SHORTCUT_LABEL}
        {animationMode ? " / 1・2・3 コマ切替" : ""}
      </p>
      <button
        type="button"
        onClick={animationMode ? submitFrames : submit}
        disabled={disabled || submitting}
        className="mt-3 w-full py-3.5 rounded-2xl font-black text-lg text-white shadow-lg transition-transform hover:scale-[1.01] active:scale-95 disabled:opacity-50"
        style={{ background: "linear-gradient(135deg,#7c5cff,#ff5c8a)" }}
      >
        {submitting ? "アップロード中…" : animationMode ? "3コマを提出する ✓ DONE!" : "絵を提出する ✓ DONE!"}
      </button>
    </div>
  );
}
