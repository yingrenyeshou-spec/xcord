"use client";
import { useEffect, useRef } from "react";

// スクロール位置を sessionStorage に記憶し、一覧画面(タイムライン等)から
// ツイート詳細などに遷移して「戻る」で帰ってきたときに、元の位置まで
// 自動でスクロールを復元するためのフック。
//
// key: 画面ごとに一意な識別子(例: "home:all", "profile:alice:posts")
// ready: 復元してよいタイミングかどうか(データ取得が終わり、要素の高さが
//        確定してから true にする。false の間は復元をスキップする)
export function useScrollMemory(
  containerRef: React.RefObject<HTMLElement>,
  key: string,
  ready: boolean
) {
  const restoredRef = useRef(false);
  const keyRef = useRef(key);

  // key が変わったら(タブ切り替え等)、新しいキーに対してもう一度復元できるようにする
  if (keyRef.current !== key) {
    keyRef.current = key;
    restoredRef.current = false;
  }

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const storageKey = `scrollpos:${key}`;

    let restoreObserver: ResizeObserver | null = null;
    let restoreFrames = 0;
    if (ready && !restoredRef.current) {
      const saved = sessionStorage.getItem(storageKey);
      const y = saved ? parseInt(saved, 10) : 0;
      const restore = () => {
        if (restoredRef.current || Number.isNaN(y) || y <= 0) {
          restoredRef.current = true;
          return;
        }
        // 画像・フォント・非同期カードの高さ変化を吸収して、戻る操作時の位置ズレを抑える。
        el.scrollTop = y;
        restoreFrames += 1;
        if (restoreFrames >= 5) {
          restoredRef.current = true;
          restoreObserver?.disconnect();
        }
      };
      requestAnimationFrame(restore);
      requestAnimationFrame(() => requestAnimationFrame(restore));
      if (typeof ResizeObserver !== "undefined") {
        restoreObserver = new ResizeObserver(() => restore());
        restoreObserver.observe(el);
      }
      window.setTimeout(() => {
        restore();
        restoreObserver?.disconnect();
        restoredRef.current = true;
      }, 900);
    }

    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        sessionStorage.setItem(storageKey, String(el.scrollTop));
      });
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      if (frame) cancelAnimationFrame(frame);
      restoreObserver?.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ready]);
}
