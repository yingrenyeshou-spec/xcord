// フォートナイトの Compete（競技）タブ：大会・イベントの一覧とブックマーク。
// 2026-11-25 2302 #9（ロビーに Compete タブがない）。
// 本家の Compete タブは現在・過去・今後の競技イベントを一覧し、詳細・
// スコア方式・賞品・リーダーボードが見られ、今後のイベントをブックマーク
// して開始時に通知を受け取れる。xcord には大会の実データ・スコア集計・
// リーダーボードが無いため、このファイルは「開催予定の表示＋
// ブックマークの保存」までを扱う。実データが無い部分は UI 側で
// 「大会の実データはまだありません」と明記すること。
// 賞品は Vコイン（ゲーム内通貨）のみ。リアルマネーの賞品は扱わない。
// 保存先: localStorage "xcord:fortnite:compete:bookmarks"（ブックマークした
// イベント id の配列）。SSR 安全。

import type { GameMode } from "./fortniteTypes";

export type CompeteEventStatus = "upcoming" | "live" | "ended";

export interface CompeteEventDef {
  id: string;
  name: string;
  /** ソロ／デュオ／スクワッド。 */
  format: string;
  /** 対象モード。 */
  mode: GameMode;
  /** 開始日時（ISO文字列・ローカル時刻として扱う）。 */
  startsAt: string;
  /** 終了日時（ISO文字列）。 */
  endsAt: string;
  /** 賞品（Vコインのみ）。 */
  prize: string;
  /** 概要。 */
  desc: string;
}

/**
 * 開催予定の大会・イベント（実データではなく予定の表示）。
 * 日付は固定値のため、開催日を過ぎると ended になる。新しい大会の
 * 実データを入れる場合はこの配列を差し替えること。
 */
export const COMPETE_EVENTS: CompeteEventDef[] = [
  {
    id: "weekly-cup-solo",
    name: "ウィークリーカップ（ソロ）",
    format: "ソロ",
    mode: "br",
    startsAt: "2026-12-05T19:00:00",
    endsAt: "2026-12-05T22:00:00",
    prize: "優勝 1,000 Vコイン",
    desc: "毎週土曜夜のソロ大会。3試合の合計順位で競う。",
  },
  {
    id: "zero-build-cup-duo",
    name: "ゼロビルドカップ（デュオ）",
    format: "デュオ",
    mode: "zeroBuild",
    startsAt: "2026-12-12T19:00:00",
    endsAt: "2026-12-12T22:00:00",
    prize: "優勝 1,000 Vコイン",
    desc: "建築なしのデュオ大会。味方ボットとのチームで参加する。",
  },
  {
    id: "duel-championship",
    name: "1v1チャンピオンシップ",
    format: "ソロ（1v1）",
    mode: "duel",
    startsAt: "2026-12-19T18:00:00",
    endsAt: "2026-12-19T21:00:00",
    prize: "優勝 800 Vコイン",
    desc: "1v1のトーナメント形式。先取5の勝ち抜き戦。",
  },
  {
    id: "creative-build-contest",
    name: "クリエ建築コンテスト",
    format: "ソロ（クリエ）",
    mode: "creative",
    startsAt: "2026-12-26T10:00:00",
    endsAt: "2026-12-27T10:00:00",
    prize: "入賞 500 Vコイン",
    desc: "テーマに沿って島を作る建築コンテスト。審査基準は未定。",
  },
];

const COMPETE_BOOKMARKS_KEY = "xcord:fortnite:compete:bookmarks";

/** イベントの開催状態（現在時刻との比較。純粋関数）。 */
export function getCompeteEventStatus(
  event: CompeteEventDef,
  now: Date = new Date(),
): CompeteEventStatus {
  const t = now.getTime();
  if (t < Date.parse(event.startsAt)) return "upcoming";
  if (t <= Date.parse(event.endsAt)) return "live";
  return "ended";
}

export const COMPETE_STATUS_LABELS: Record<CompeteEventStatus, string> = {
  upcoming: "開催予定",
  live: "開催中",
  ended: "終了",
};

/** イベント一覧（状態付き。開催中→開催予定→終了の順）。 */
export function getCompeteEvents(now: Date = new Date()): {
  event: CompeteEventDef;
  status: CompeteEventStatus;
}[] {
  const order: Record<CompeteEventStatus, number> = {
    live: 0,
    upcoming: 1,
    ended: 2,
  };
  return COMPETE_EVENTS.map((event) => ({
    event,
    status: getCompeteEventStatus(event, now),
  })).sort(
    (a, b) =>
      order[a.status] - order[b.status] ||
      Date.parse(a.event.startsAt) - Date.parse(b.event.startsAt),
  );
}

function loadBookmarks(): string[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(COMPETE_BOOKMARKS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    // 実在するイベントの id だけ残す。
    return parsed.filter(
      (id): id is string =>
        typeof id === "string" &&
        COMPETE_EVENTS.some((e) => e.id === id),
    );
  } catch {
    return [];
  }
}

function saveBookmarks(ids: string[]): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(COMPETE_BOOKMARKS_KEY, JSON.stringify(ids));
  } catch {
    // 保存失敗時は無視（ゲームは続行できる）。
  }
}

/** ブックマークしたイベント id 一覧。 */
export function getCompeteBookmarks(): string[] {
  return loadBookmarks();
}

/** ブックマーク済みか。 */
export function isCompeteBookmarked(eventId: string): boolean {
  return loadBookmarks().includes(eventId);
}

/**
 * ブックマークの追加／解除を切り替える。
 * 返り値は切り替え後の状態（true = ブックマーク済み）。
 * 存在しないイベント id は false。
 * 開始時の通知はまだ無い（大会の実データが無いため。UI 側で明記する）。
 */
export function toggleCompeteBookmark(eventId: string): boolean {
  if (!COMPETE_EVENTS.some((e) => e.id === eventId)) return false;
  const list = loadBookmarks();
  const idx = list.indexOf(eventId);
  if (idx >= 0) {
    list.splice(idx, 1);
    saveBookmarks(list);
    return false;
  }
  list.push(eventId);
  saveBookmarks(list);
  return true;
}
