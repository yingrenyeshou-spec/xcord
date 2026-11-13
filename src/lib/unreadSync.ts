"use client";
import { mutate as globalMutate } from "swr";

// 未読・通知バッジに関わる全てのSWRキャッシュをまとめて再取得する。
// 連続して届くイベント(複数メッセージ・複数端末)を 250ms でまとめて1回にする。
const KEYS = ["/api/unread", "/api/read-states", "/api/notifications", "/api/notifications?count=1", "/api/dm", "/api/groups"];
let timer: ReturnType<typeof setTimeout> | null = null;

export function refreshUnreadSoon() {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    for (const key of KEYS) void globalMutate(key);
  }, 250);
}
