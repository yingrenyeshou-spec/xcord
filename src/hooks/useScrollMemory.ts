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

    if (ready && !restoredRef.current) {
      const saved = sessionStorage.getItem(storageKey);
      if (saved) {
        const y = parseInt(saved, 10);
        if (!Number.isNaN(y) && y > 0) {
          // レイアウト確定後に反映(画像等の読み込みで高さが伸びる前でもズレを最小化)
          requestAnimationFrame(() => {
            el.scrollTop = y;
          });
        }
      }
      restoredRef.current = true;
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
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ready]);
}
