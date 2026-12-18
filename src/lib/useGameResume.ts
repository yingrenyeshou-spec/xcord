// ゲームの途中状態の自動保存フック (チケット cmwvfuu1e 対応)。
// - getSnapshot が null を返すときは「保存する途中状態がない」
//   (まだ始めていない / 勝敗が決まった) ものとして、残っている保存を消す。
// - 保存タイミング: 10秒ごとの定期保存、タブが隠れたとき、
//   ページが閉じられるとき、アンマウント時 (一覧に戻る・別ページへ移動)。
//   どれも失敗してよい (localStorage が使えなくても遊べる)。
"use client";

import { useEffect, useRef } from "react";
import { clearResume, saveResume } from "./gameResume";

export function useGameResume<T>(gameId: string, getSnapshot: () => T | null, intervalMs = 10_000): void {
  const getRef = useRef(getSnapshot);
  getRef.current = getSnapshot;

  useEffect(() => {
    // このマウントで一度も途中状態 (非 null) を出していない間は、既存の
    // 途中保存を消さない。通常カードで開いてすぐ戻るだけで「つづきから」が
    // 消えていたため。開始済み (非 null を保存した) 後に null になった
    // とき (ゲームオーバー等) は従来どおり消す。
    let seenSnapshot = false;
    const save = () => {
      try {
        const snap = getRef.current();
        if (snap === null || snap === undefined) {
          if (seenSnapshot) clearResume(gameId);
        } else {
          seenSnapshot = true;
          saveResume(gameId, snap);
        }
      } catch {
        /* 保存できなくても遊べる */
      }
    };
    const onVisibility = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") save();
    };
    const onPageHide = () => save();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    const id = window.setInterval(save, intervalMs);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      save();
    };
    // gameId / intervalMs が変わることは想定しない (変わったら作り直す)。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gameId, intervalMs]);
}
