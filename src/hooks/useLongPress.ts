// 長押しフック（スーパーリアクション用）。
// 550ms 押し続けると onLongPress を発火する。発火した場合は直後の
// click を無視できるよう consumeFired() が true を返す。
// ReactionBar と PostCard のいいねボタンで共用する。
import { useCallback, useEffect, useRef, useState } from "react";

export function useLongPress(onLongPress: () => void, delayMs = 550) {
  const timerRef = useRef<number | null>(null);
  const firedRef = useRef(false);
  const [pressing, setPressing] = useState(false);

  const cancel = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setPressing(false);
  }, []);

  const start = useCallback(
    (e: React.PointerEvent) => {
      // 右クリックの長押しは対象外。
      if (e.pointerType === "mouse" && e.button !== 0) return;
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
      return true;
    }
    return false;
  }, []);

  useEffect(() => cancel, [cancel]);

  return { start, cancel, consumeFired, pressing };
}
