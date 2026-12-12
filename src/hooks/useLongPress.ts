// 長押しフック（スーパーリアクション用）。
// 550ms 押し続けると onLongPress を発火する。発火した場合は直後の
// click を無視できるよう consumeFired() が true を返す。
// ReactionBar と PostCard のいいねボタンで共用する。
import { useCallback, useEffect, useRef, useState } from "react";

export function useLongPress(onLongPress: () => void, delayMs = 550) {
  const timerRef = useRef<number | null>(null);
  const firedRef = useRef(false);
  // 2026-12-12 連続スイープ 1941 #23: 発火後にボタン外で離すと click が
  // 来ず firedRef が残り、次の通常タップ1回が consumeFired に食われていた。
  // 離した時点 (cancel) から短い失効を付ける。押し続けている間は失効
  // させない (長く押してから離した click も消費する必要があるため)。
  const firedExpiryRef = useRef<number | null>(null);
  const [pressing, setPressing] = useState(false);

  const cancel = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setPressing(false);
    if (firedRef.current) {
      if (firedExpiryRef.current !== null) window.clearTimeout(firedExpiryRef.current);
      firedExpiryRef.current = window.setTimeout(() => {
        firedRef.current = false;
        firedExpiryRef.current = null;
      }, 400);
    }
  }, []);

  const start = useCallback(
    (e: React.PointerEvent) => {
      // 右クリックの長押しは対象外。
      if (e.pointerType === "mouse" && e.button !== 0) return;
      if (firedExpiryRef.current !== null) {
        window.clearTimeout(firedExpiryRef.current);
        firedExpiryRef.current = null;
      }
      firedRef.current = false;
      setPressing(true);
      timerRef.current = window.setTimeout(() => {
        firedRef.current = true;
        setPressing(false);
        onLongPress();
      }, delayMs);
    },
    [onLongPress, delayMs]
  );

  // click ハンドラの先頭で呼ぶ。長押し発火済みなら true を返して消費する。
  const consumeFired = useCallback(() => {
    if (firedRef.current) {
      firedRef.current = false;
      if (firedExpiryRef.current !== null) {
        window.clearTimeout(firedExpiryRef.current);
        firedExpiryRef.current = null;
      }
      return true;
    }
    return false;
  }, []);

  useEffect(() => cancel, [cancel]);
  useEffect(
    () => () => {
      if (firedExpiryRef.current !== null) window.clearTimeout(firedExpiryRef.current);
    },
    []
  );

  return { start, cancel, consumeFired, pressing };
}
