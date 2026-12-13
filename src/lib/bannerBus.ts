// 画面上部バナー（スマホの着信・通知バナー風）の共通基盤。
// 通話・DM・通知・不在着信をすべて同じキュー/イベントで扱う。
// 表示は TopBannerCenter（(main) レイアウト + フルスクリーンゲーム内に配置）が担当。
// 2026-11-21 D4: エラー系の app:toast も TopBannerCenter へ取り込み、
// 通知は上部バナーの1系統に統一した（旧・左下トースト DiscordToast は廃止）。

export type IncomingCallInfo = {
  callId: string;
  from: string;
  fromName: string;
  video: boolean;
};

export type BannerKind = "message" | "notification" | "missed-call";

export type BannerItemInput = {
  /** 同じタグのバナーは1枚にまとめて件数を増やす */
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
  /** 自動で消えるまでの時間 (ms)。未指定時は BANNER_AUTO_DISMISS_MS (7000)。
   * ランキング抜かれ通知のような短命バナー用。500ms 未満は 500ms に丸める
   * （TopBannerCenter の期限チェックは 500ms 間隔のため、それより短いと
   * 表示される前に消えることがある）。sticky の時は無視される。 */
  dismissMs?: number;
};

export type BannerItem = BannerItemInput & {
  id: number;
  count: number;
  expiresAt: number;
  /** 追加された時刻 (ms)。sticky の上限（BANNER_STICKY_MAX_MS）の判定に使う */
  createdAt: number;
};

export const BANNER_AUTO_DISMISS_MS = 7000;
export const BANNER_MAX_VISIBLE = 3;
/** sticky バナーもこの時間を超えたら消す（「ずっと残る」防止。5分）。 */
export const BANNER_STICKY_MAX_MS = 5 * 60 * 1000;
/** 短命バナーの表示時間の下限 (ms)。TopBannerCenter の期限チェックは 500ms 間隔。 */
export const BANNER_MIN_DISMISS_MS = 500;
/** dismissMs の上限 (ms)。長すぎる指定は通常バナーと同じ扱いにはしない。 */
export const BANNER_MAX_DISMISS_MS = 30000;

/** バナー1枚の表示時間 (ms) を決める。未指定・不正値は既定の 7000ms。 */
export function bannerTtlMs(input: Pick<BannerItemInput, "dismissMs">): number {
  const v = input.dismissMs;
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) return BANNER_AUTO_DISMISS_MS;
  return Math.min(BANNER_MAX_DISMISS_MS, Math.max(BANNER_MIN_DISMISS_MS, Math.floor(v)));
}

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

// 2026-12-13 連続スイープ 2141 #50: 現在の着信を保持する。TopBannerCenter は
// フルスクリーン用ホストが後からマウントされるため、イベント受信時だけ
// state 化すると着信中にフルスクリーンへ入った場合にバナーが出なかった。
// 後発マウントが初期 state として読めるよう、ここに残す。
let currentIncomingCall: { info: IncomingCallInfo; startedAt: number } | null = null;

/** 現在表示中の着信（後発マウントの TopBannerCenter の初期 state 用）。 */
export function getCurrentIncomingCallState(): { info: IncomingCallInfo; startedAt: number } | null {
  return currentIncomingCall;
}

/** 通話の着信を全バナーホストへ知らせる（GlobalCallManager が呼ぶ） */
export function emitIncomingCall(info: IncomingCallInfo): void {
  // 同じ通話の再送（video フラグ更新含む）では着信開始時刻を維持する。
  const startedAt =
    currentIncomingCall?.info.callId === info.callId ? currentIncomingCall.startedAt : Date.now();
  currentIncomingCall = { info, startedAt };
  dispatch(BANNER_EVENTS.callIncoming, info);
}

/** 着信の終了（応答・拒否・相手キャンセル・タイムアウト）を知らせる */
export function clearIncomingCall(callId?: string): void {
  if (!callId || currentIncomingCall?.info.callId === callId) currentIncomingCall = null;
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
  const expiresAt = now + bannerTtlMs(input);
  const existing = items.find((t) => t.tag === input.tag);
  if (existing) {
    return items.map((t) =>
      t.id === existing.id
        ? { ...t, ...input, count: t.count + 1, expiresAt, createdAt: now }
        : t
    );
  }
  const next: BannerItem[] = [
    ...items,
    { ...input, id: nextId, count: 1, expiresAt, createdAt: now },
  ];
  if (next.length <= BANNER_MAX_VISIBLE) return next;
  // 上限超え: 古い非 sticky を1枚落とす。全部 sticky なら古いものから落とす（バナーが画面を埋めないため）
  const dropIdx = next.findIndex((t) => !t.sticky);
  next.splice(dropIdx >= 0 ? dropIdx : 0, 1);
  return next;
}

/** 期限切れを落とす。非 sticky は expiresAt、sticky は作成から5分で消える */
export function pruneExpired(items: BannerItem[], now: number): BannerItem[] {
  return items.filter((t) =>
    t.sticky ? now - t.createdAt < BANNER_STICKY_MAX_MS : t.expiresAt > now
  );
}
