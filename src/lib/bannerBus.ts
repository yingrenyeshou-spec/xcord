// 画面上部バナー（スマホの着信・通知バナー風）の共通基盤。
// 通話・DM・通知・不在着信をすべて同じキュー/イベントで扱う。
// 表示は TopBannerCenter（(main) レイアウト + フルスクリーンゲーム内に配置）が担当。
// DiscordToast（左下・エラー系トースト）とは別系統。通知系は app:toast ではなく
// こちらへ送ることで、同じ通知が上下2か所に出る二重表示を防ぐ。

export type IncomingCallInfo = {
  callId: string;
  from: string;
  fromName: string;
  video: boolean;
};

export type BannerKind = "message" | "notification" | "missed-call";

export type BannerItemInput = {
  /** 同じタグのバナーは1枚にまとめて件数を増やす（DiscordToast と同じ方式） */
  tag: string;
  kind: BannerKind;
  /** 太字で出す見出し（送信者名など）。無ければ "Xcord" */
  title?: string;
  /** 本文（DM は冒頭だけ、通知は内容） */
  text: string;
  avatarUrl?: string | null;
  /** タップ時の遷移先。無ければタップで閉じるだけ */
  href?: string;
  /** true の時は自動で消えない（不在着信など） */
  sticky?: boolean;
};

export type BannerItem = BannerItemInput & {
  id: number;
  count: number;
  expiresAt: number;
};

export const BANNER_AUTO_DISMISS_MS = 7000;
export const BANNER_MAX_VISIBLE = 3;

export const BANNER_EVENTS = {
  push: "app:banner-push",
  dismiss: "app:banner-dismiss",
  callIncoming: "app:call-incoming",
  callCleared: "app:call-incoming-cleared",
  callAcceptRequest: "app:call-accept-request",
  callDeclineRequest: "app:call-decline-request",
} as const;

function dispatch(name: string, detail: unknown) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(name, { detail }));
}

/** DM・通知バナーをキューへ入れる（TopBannerCenter が描画する） */
export function pushBanner(item: BannerItemInput): void {
  dispatch(BANNER_EVENTS.push, item);
}

/** タグ指定でバナーを消す（DM ページの app:toast-dismiss と同じタグ体系） */
export function dismissBanner(tag: string): void {
  dispatch(BANNER_EVENTS.dismiss, { tag });
}

/** 通話の着信を全バナーホストへ知らせる（GlobalCallManager が呼ぶ） */
export function emitIncomingCall(info: IncomingCallInfo): void {
  dispatch(BANNER_EVENTS.callIncoming, info);
}

/** 着信の終了（応答・拒否・相手キャンセル・タイムアウト）を知らせる */
export function clearIncomingCall(callId?: string): void {
  dispatch(BANNER_EVENTS.callCleared, { callId });
}

/** バナー側（フルスクリーン内ホスト含む）からの応答・拒否要求 */
export function requestAcceptCall(callId: string): void {
  dispatch(BANNER_EVENTS.callAcceptRequest, { callId });
}
export function requestDeclineCall(callId: string): void {
  dispatch(BANNER_EVENTS.callDeclineRequest, { callId });
}

// ---- 純粋関数（キュー操作。node プローブで単体検証できるよう DOM 非依存） ----

/** 同じタグがあれば最新文面に差し替えて件数+1、無ければ追加。表示上限を超えたら古い非 sticky から落とす */
export function coalescePush(items: BannerItem[], input: BannerItemInput, now: number, nextId: number): BannerItem[] {
  const existing = items.find((t) => t.tag === input.tag);
  if (existing) {
    return items.map((t) =>
      t.id === existing.id
        ? { ...t, ...input, count: t.count + 1, expiresAt: now + BANNER_AUTO_DISMISS_MS }
        : t
    );
  }
  const next: BannerItem[] = [
    ...items,
    { ...input, id: nextId, count: 1, expiresAt: now + BANNER_AUTO_DISMISS_MS },
  ];
  if (next.length <= BANNER_MAX_VISIBLE) return next;
  // 上限超え: 古い非 sticky を1枚落とす。全部 sticky なら古いものから落とす（バナーが画面を埋めないため）
  const dropIdx = next.findIndex((t) => !t.sticky);
  next.splice(dropIdx >= 0 ? dropIdx : 0, 1);
  return next;
}

/** 期限切れ（非 sticky のみ）を落とす */
export function pruneExpired(items: BannerItem[], now: number): BannerItem[] {
  return items.filter((t) => t.sticky || t.expiresAt > now);
}
