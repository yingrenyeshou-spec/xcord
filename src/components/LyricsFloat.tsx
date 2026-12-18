"use client";
// フローティング歌詞パネル (/music 用)。
// 再生中の歌詞を画面の上に常に表示する。既定は右上。
// ヘッダーをドラッグして好きな位置へ、右下の角を引っ張って幅・高さも
// 自由に変えられる。位置・サイズ・折りたたみ・開閉は localStorage に
// 保存し、次回も同じ状態で開く。モバイルでは既定を小さめにする。
// 歌詞の表示そのものは既存の LyricsView (bare) を使う。
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ChevronUp, GripVertical, X } from "lucide-react";
import LyricsView from "@/components/LyricsView";
import { hasLyrics } from "@/lib/lyrics";
import {
  getIllitPlayerTimes,
  subscribeIllitPlayerProgress,
} from "@/lib/illitBgm";

const FLOAT_KEY = "xcord:lyrics-float";

export interface LyricsFloatGeom {
  x: number;
  y: number;
  w: number;
  h: number;
  collapsed: boolean;
}

interface LyricsFloatState extends LyricsFloatGeom {
  open: boolean;
}

const MIN_W = 240;
const MIN_H = 170;

function defaultGeom(): LyricsFloatGeom {
  if (typeof window === "undefined") return { x: 16, y: 76, w: 340, h: 400, collapsed: false };
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  // 狭い画面では小さめ・画面を塞がない大きさにする。
  const w = vw < 640 ? Math.min(300, vw - 16) : 340;
  const h = vw < 640 ? 280 : 400;
  return { x: Math.max(8, vw - w - 16), y: 76, w, h: Math.min(h, vh - 100), collapsed: false };
}

function clampGeom(g: LyricsFloatGeom): LyricsFloatGeom {
  if (typeof window === "undefined") return g;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const w = Math.min(Math.max(MIN_W, g.w), Math.max(MIN_W, vw - 16));
  const h = Math.min(Math.max(MIN_H, g.h), Math.max(MIN_H, vh - 16));
  // 少なくとも 80px は画面内に残す (掴めなくなるのを防ぐ)。
  const x = Math.min(Math.max(g.x, -(w - 80)), Math.max(8, vw - 80));
  const y = Math.min(Math.max(g.y, 0), Math.max(0, vh - 48));
  return { x, y, w, h, collapsed: g.collapsed };
}

function loadLyricsFloatState(): LyricsFloatState {
  const d = defaultGeom();
  try {
    if (typeof window === "undefined" || typeof localStorage === "undefined") {
      return { ...d, open: false };
    }
    const raw = localStorage.getItem(FLOAT_KEY);
    if (!raw) return { ...d, open: false };
    const s = JSON.parse(raw) as Partial<LyricsFloatState>;
    const geom = clampGeom({
      x: typeof s.x === "number" ? s.x : d.x,
      y: typeof s.y === "number" ? s.y : d.y,
      w: typeof s.w === "number" ? s.w : d.w,
      h: typeof s.h === "number" ? s.h : d.h,
      collapsed: s.collapsed === true,
    });
    return { ...geom, open: s.open === true };
  } catch {
    return { ...d, open: false };
  }
}

function saveLyricsFloatState(s: LyricsFloatState): void {
  try {
    if (typeof window === "undefined" || typeof localStorage === "undefined") return;
    localStorage.setItem(FLOAT_KEY, JSON.stringify(s));
  } catch {
    /* 保存できなくても表示は続ける */
  }
}

/** フロートが開いていたかを読み込む (/music ページの初期状態用)。 */
export function loadLyricsFloatOpen(): boolean {
  return loadLyricsFloatState().open;
}

/** フロートの開閉を保存する (/music ページのトグル用)。 */
export function saveLyricsFloatOpen(open: boolean): void {
  saveLyricsFloatState({ ...loadLyricsFloatState(), open });
}

interface LyricsFloatProps {
  open: boolean;
  onClose: () => void;
  /** 再生中の曲 ID。null のときは「再生中の曲がありません」と出す。 */
  songId: string | null;
  /** ヘッダーに表示する曲名 (「タイトル — アーティスト」等)。 */
  songTitle: string | null;
  /** 原曲音源がある曲か。シンセ再現の曲は歌詞のタイミングが合わないため出さない。 */
  hasAudioFile: boolean;
  /** 再生位置 (秒)。歌詞のハイライトに使う。 */
  positionSec: number;
}

export default function LyricsFloat({ open, onClose, songId, songTitle, hasAudioFile, positionSec }: LyricsFloatProps) {
  const [geom, setGeom] = useState<LyricsFloatGeom>(() => {
    const s = loadLyricsFloatState();
    return { x: s.x, y: s.y, w: s.w, h: s.h, collapsed: s.collapsed };
  });
  const geomRef = useRef(geom);
  const dragRef = useRef<{
    kind: "move" | "resize";
    startX: number;
    startY: number;
    startGeom: LyricsFloatGeom;
  } | null>(null);

  useEffect(() => {
    geomRef.current = geom;
  }, [geom]);

  // 画面サイズが変わったら、はみ出したフロートを画面内に寄せる。
  useEffect(() => {
    if (!open) return;
    const onResize = () => {
      setGeom((prev) => {
        const next = clampGeom(prev);
        if (next.x !== prev.x || next.y !== prev.y || next.w !== prev.w || next.h !== prev.h) {
          return next;
        }
        return prev;
      });
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [open ]);

  const persist = useCallback((next: LyricsFloatGeom) => {
    saveLyricsFloatState({ ...next, open: true });
  }, []);

  const onPointerDown = (kind: "move" | "resize") => (e: React.PointerEvent) => {
    // ヘッダー内のボタン類からのドラッグ開始は無視する。
    if ((e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    dragRef.current = { kind, startX: e.clientX, startY: e.clientY, startGeom: geomRef.current };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (drag.kind === "move") {
      setGeom(clampGeom({ ...drag.startGeom, x: drag.startGeom.x + dx, y: drag.startGeom.y + dy }));
    } else {
      setGeom(
        clampGeom({ ...drag.startGeom, w: drag.startGeom.w + dx, h: drag.startGeom.h + dy }),
      );
    }
  };

  const onPointerUp = () => {
    if (!dragRef.current) return;
    dragRef.current = null;
    persist(geomRef.current);
  };

  const toggleCollapsed = () => {
    setGeom((prev) => {
      const next = { ...prev, collapsed: !prev.collapsed };
      persist(next);
      return next;
    });
  };

  const resetGeom = () => {
    const next = defaultGeom();
    setGeom(next);
    persist(next);
  };

  if (!open || typeof document === "undefined") return null;

  const body = (() => {
    if (!songId) {
      return <p className="text-sm text-muted px-1 py-2">再生中の曲がありません。曲を再生するとここに歌詞が出ます。</p>;
    }
    if (!hasAudioFile) {
      return <p className="text-sm text-muted px-1 py-2">シンセ再現の曲は歌詞のタイミングが合わないため表示できません。</p>;
    }
    if (!hasLyrics(songId)) {
      return <p className="text-sm text-muted px-1 py-2">歌詞がありません</p>;
    }
    return <LyricsView songId={songId} positionSec={positionSec} bare />;
  })();

  return createPortal(
    <div
      className="fixed z-50 flex flex-col rounded-xl border border-app bg-primary shadow-xl overflow-hidden"
      style={{
        left: geom.x,
        top: geom.y,
        width: geom.w,
        height: geom.collapsed ? "auto" : geom.h,
      }}
      role="dialog"
      aria-label="歌詞"
    >
      {/* ドラッグバー (ここを掴んで移動する) */}
      <div
        className="flex items-center gap-1 px-2 py-1.5 bg-tertiary select-none shrink-0 cursor-grab active:cursor-grabbing"
        style={{ touchAction: "none" }}
        onPointerDown={onPointerDown("move")}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <GripVertical size={15} className="text-muted shrink-0" />
        <span className="text-xs font-bold truncate flex-1" title={songTitle ?? "歌詞"}>
          {songTitle ?? "歌詞"}
        </span>
        <button
          onClick={toggleCollapsed}
          className="btn !px-1.5 !py-1 shrink-0"
          title={geom.collapsed ? "歌詞を開く" : "折りたたむ"}
          aria-label={geom.collapsed ? "歌詞を開く" : "折りたたむ"}
        >
          {geom.collapsed ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
        </button>
        <button
          onClick={resetGeom}
          className="btn !px-1.5 !py-1 shrink-0 text-xs"
          title="位置と大きさを初期状態に戻す"
        >
          リセット
        </button>
        <button
          onClick={onClose}
          className="btn !px-1.5 !py-1 shrink-0"
          title="歌詞を閉じる"
          aria-label="歌詞を閉じる"
        >
          <X size={15} />
        </button>
      </div>
      {!geom.collapsed && (
        <div className="flex-1 min-h-0 p-3 overflow-hidden">
          {body}
        </div>
      )}
      {/* リサイズハンドル (右下の角を引っ張る) */}
      {!geom.collapsed && (
        <div
          className="absolute right-0 bottom-0 w-6 h-6 cursor-nwse-resize touch-none"
          style={{ touchAction: "none" }}
          onPointerDown={onPointerDown("resize")}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          title="引っ張って大きさを変える"
          aria-label="大きさを変える"
        >
          <svg width="24" height="24" viewBox="0 0 24 24" className="text-muted opacity-70">
            <path d="M20 12 L12 20 M20 17 L17 20 M20 7 L7 20" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </div>
      )}
    </div>,
    document.body,
  );
}

/**
 * 再生位置を自己購読する LyricsFloat。親 (/music・ミニプレイヤー) が
 * 位置更新で再描画されないよう、位置はここに閉じ込める。
 * 開いている間だけマウントする前提 (閉じたら親が外す)。
 * シンセ曲は timeupdate が来ないため 500ms ポーリングも併用する。
 * 0.1 秒単位で同値なら再描画しない。
 */
export function LyricsFloatLive(props: Omit<LyricsFloatProps, "positionSec">) {
  const [positionSec, setPositionSec] = useState(0);
  useEffect(() => {
    const update = () => {
      const next = Math.round(getIllitPlayerTimes().positionSec * 10) / 10;
      setPositionSec((prev) => (prev === next ? prev : next));
    };
    update();
    const unsubscribe = subscribeIllitPlayerProgress(update);
    const timer = window.setInterval(() => {
      if (!document.hidden) update();
    }, 500);
    return () => {
      unsubscribe();
      window.clearInterval(timer);
    };
  }, []);
  return <LyricsFloat {...props} positionSec={positionSec} />;
}
