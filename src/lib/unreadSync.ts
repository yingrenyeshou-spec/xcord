"use client";
import { mutate as globalMutate } from "swr";

// 未読・通知バッジに関わるSWRキャッシュをまとめて再取得する。
// P1-3 (2026-11-19 軽量化): 従来はソケットイベント1件で 6キーすべてを
// 250ms デバウンスで同時に再取得していた。活発なチャンネルでは受信の
// たびに最大 6 本の API が飛んでいたため、キーを 2 群に分離した。
// ・バッジ系 (/api/unread・/api/read-states・/api/notifications?count=1):
//   赤バッジの即時性が要るため 500ms デバウンスで再取得する。
// ・一覧系 (/api/notifications・/api/dm・/api/groups):
//   それぞれ 30〜60 秒ポーリングもしているため、ソケット由来の再取得は
//   1500ms デバウンスに延ばす。連続イベントが 1.5 秒に 1 回にまとまる。
// 呼び出し側 (RealtimeConnector) は従来通り refreshUnreadSoon() だけ呼ぶ。
const BADGE_KEYS = ["/api/unread", "/api/read-states", "/api/notifications?count=1"];
const LIST_KEYS = ["/api/notifications", "/api/dm", "/api/groups"];
let badgeTimer: ReturnType<typeof setTimeout> | null = null;
let listTimer: ReturnType<typeof setTimeout> | null = null;

export function refreshUnreadSoon() {
  if (!badgeTimer) {
    badgeTimer = setTimeout(() => {
      badgeTimer = null;
      for (const key of BADGE_KEYS) void globalMutate(key);
    }, 500);
  }
  if (!listTimer) {
    listTimer = setTimeout(() => {
      listTimer = null;
      for (const key of LIST_KEYS) void globalMutate(key);
    }, 1500);
  }
}
