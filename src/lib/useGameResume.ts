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
    const save = () => {
      try {
        const snap = getRef.current();
        if (snap === null || snap === undefined) clearResume(gameId);
        else saveResume(gameId, snap);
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
