"use client";
import { useEffect, useRef } from "react";

// スクロール位置を sessionStorage に記憶し、一覧画面(タイムライン等)から
// ツイート詳細などに遷移して「戻る」で帰ってきたときに、元の位置まで
// 自動でスクロールを復元するためのフック。
//
// key: 画面ごとに一意な識別子(例: "home:all", "profile:alice:posts")
// ready: 復元してよいタイミングかどうか(データ取得が終わり、要素の高さが
//        確定してから true にする。false の間は復元をスキップする)
// retryKey: 復元の再試行のきっかけ (省略可)。コンテンツがページ追加で
//   増える画面では件数などを渡すと、追加読み込みのたびに復元を再試行する。
//   渡さない場合は従来どおり 1 回の復元試行だけを行う。
export function useScrollMemory(
  containerRef: React.RefObject<HTMLElement>,
  key: string,
  ready: boolean,
  retryKey?: unknown
) {
  const restoredRef = useRef(false);
  const keyRef = useRef(key);
  // 03:41 #5: 保存位置に届くまで復元を継続するための状態。無限ループ防止の
  // 上限として、開始から 10 秒・試行 30 回・1 実行回あたり 5 フレームを付ける。
  // 復元の目標位置はキーごとに 1 回だけ sessionStorage から読む (復元中の
  // scroll イベントが保存値をクランプ位置で上書きするため、再読すると
  // 本来の深い目標を見失う)。
  const restoreTargetRef = useRef<number | null>(null);
  const restoreDeadlineRef = useRef(0);
  const restoreAttemptsRef = useRef(0);
  const lastClampedRef = useRef<number | null>(null);

  // key が変わったら(タブ切り替え等)、新しいキーに対してもう一度復元できるようにする
  if (keyRef.current !== key) {
    keyRef.current = key;
    restoredRef.current = false;
    restoreTargetRef.current = null;
    restoreDeadlineRef.current = 0;
    restoreAttemptsRef.current = 0;
    lastClampedRef.current = null;
  }

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const storageKey = `scrollpos:${key}`;

    let restoreObserver: ResizeObserver | null = null;
    let restoreFrames = 0;
    if (ready && !restoredRef.current) {
      if (restoreTargetRef.current === null) {
        const saved = sessionStorage.getItem(storageKey);
        const y = saved ? parseInt(saved, 10) : 0;
        restoreTargetRef.current = Number.isNaN(y) ? 0 : y;
      }
      const y = restoreTargetRef.current;
      if (y <= 0) {
        restoredRef.current = true;
      } else {
        if (!restoreDeadlineRef.current) restoreDeadlineRef.current = Date.now() + 10000;
        const restore = () => {
          if (restoredRef.current) return;
          // ユーザーが前回のクランプ位置から離れていたら、復元はやめて
          // ユーザーを引っ張らない (スクロールで離れた = 復元不要の合図)。
          if (lastClampedRef.current !== null && Math.abs(el.scrollTop - lastClampedRef.current) > 4) {
            restoredRef.current = true;
            restoreObserver?.disconnect();
            return;
          }
          restoreAttemptsRef.current += 1;
          if (restoreAttemptsRef.current > 30 || Date.now() > restoreDeadlineRef.current) {
            restoredRef.current = true;
            restoreObserver?.disconnect();
            return;
          }
          // 画像・フォント・非同期カードの高さ変化を吸収して、戻る操作時の位置ズレを抑える。
          el.scrollTop = y;
          lastClampedRef.current = el.scrollTop;
          restoreFrames += 1;
          if (Math.abs(el.scrollTop - y) <= 2) {
            restoredRef.current = true;
            restoreObserver?.disconnect();
          } else if (restoreFrames >= 5) {
            // この実行回では打ち切り。restoredRef は立てないので、
            // ページ追加 (retryKey の変化) でこの effect が再実行された
            // ときに再試行される。追加読み込みが尽きれば retryKey は
            // 変わらず、期限切れまで再試行は起きない。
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
        }, 900);
      }
    }

    let frame = 0;
    const onScroll = () => {
      // 2026-11-25 0341 #3: 読込中 (ready===false・スケルトン表示中) は
      // 一覧が約300pxに縮んで scrollTop が 0 にクランプされるため、
      // そのスクロールを保存すると移動先タブの保存位置が 0 で上書きされる。
      // 復元してよいタイミング (ready===true) のスクロールだけ保存する。
      if (!ready) return;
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
  }, [key, ready, retryKey]);
}
