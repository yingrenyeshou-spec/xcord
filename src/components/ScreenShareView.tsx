"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Maximize, Minimize, ScreenShare } from "lucide-react";

// 通話中の画面共有をカメラタイルとは別に大きく表示する専用パネル（Discord の画面共有のような配置）。
// - 画面全体が見えるよう object-contain（カメラタイルの object-cover だと画面が切れる）。
// - 音声はカメラタイル側の video 要素が再生しているため、こちらは常に muted（二重再生防止）。
// - フルスクリーンボタン付き。Esc でも閉じられる（ブラウザ標準）。
// - iOS Safari は video 要素の webkitEnterFullscreen しかないためフォールバックする。
export default function ScreenShareView({ stream, name, isLocal }: { stream: MediaStream | null; name: string; isLocal?: boolean }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    el.srcObject = stream;
    // 2026-12-15 グループ通話調査: autoPlay 任せで再生が始まらず
    // 黒画面のままになる場合に備え、明示的に play を試す (muted)。
    if (stream) void el.play().catch(() => {});
  }, [stream]);

  useEffect(() => {
    // 2026-12-04 1341 #14: 自分のコンテナがフルスクリーンのときだけ
    // true にする。従来はどの要素でも true になり、ゲーム本体のフルスク
    // リーン中にボタンが「終了」表示になってゲームの全画面を抜けてしまった。
    const onChange = () => {
      setIsFullscreen(document.fullscreenElement === containerRef.current);
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const toggleFullscreen = useCallback(() => {
    const container = containerRef.current;
    const video = videoRef.current;
    if (!container) return;
    try {
      // 2026-12-04 1341 #14: 自分のコンテナがフルスクリーンのときだけ終了
      // し、それ以外 (ゲーム本体が全画面中でも) は共有コンテナを全画面化する。
      if (document.fullscreenElement === container) {
        void document.exitFullscreen().catch(() => {});
        return;
      }
      const req =
        container.requestFullscreen?.bind(container) ||
        (container as any).webkitRequestFullscreen?.bind(container);
      if (req) {
        void req().catch(() => {
          // フルスクリーンが拒否された場合は video 要素の全画面にフォールバック
          (video as any)?.webkitEnterFullscreen?.();
        });
      } else {
        (video as any)?.webkitEnterFullscreen?.();
      }
    } catch {
      (video as any)?.webkitEnterFullscreen?.();
    }
  }, []);

  return (
    <div
      ref={containerRef}
      className="group relative w-full aspect-video bg-black rounded-lg overflow-hidden flex items-center justify-center"
    >
      {stream ? (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className="w-full h-full object-contain"
          onDoubleClick={toggleFullscreen}
        />
      ) : (
        <div className="text-white/70 text-sm flex items-center gap-2">
          <ScreenShare size={18} />
          画面共有を待っています…
        </div>
      )}
      <div className="absolute top-2 left-2 flex items-center gap-1.5 text-xs bg-black/60 text-white px-2 py-1 rounded">
        <ScreenShare size={12} />
        {name} の画面{isLocal ? "（あなた）" : ""}を共有中
      </div>
      <button
        onClick={toggleFullscreen}
        className="absolute top-2 right-2 w-8 h-8 rounded-full bg-black/60 text-white flex items-center justify-center hover:bg-black/80"
        title={isFullscreen ? "フルスクリーンを終了（Esc）" : "フルスクリーンで見る"}
        aria-label={isFullscreen ? "フルスクリーンを終了" : "フルスクリーンで見る"}
      >
        {isFullscreen ? <Minimize size={16} /> : <Maximize size={16} />}
      </button>
    </div>
  );
}
