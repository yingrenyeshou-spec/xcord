// フォートナイトのシーズン名・テーマ（1902 #1）。
// クエスト画面にしかシーズン終了日の表示がなく、バトルパス画面・ロビー
// には「シーズン」「season」の記述がゼロだったため、3画面で共通の
// シーズン表示（名前・テーマ＋終了日＋残り日数）を使えるようにする。
// 期間は現行の12週間を維持する（fortniteQuests.ts の QUEST_SEASON_WEEKS）。
// ここで定義するのはシーズン番号に応じた名前・テーマだけで、開始日・
// 終了日・シーズン番号はクエスト側の getSeasonInfo と同一のものを使う
// （クエスト画面の表示と矛盾しない。バトルパスの BP_SEASON_NAME
// 「シーズン1」とも番号が一致する）。
// SSR 安全（localStorage は getSeasonInfo 経由でガード済み）。

import { getSeasonInfo } from "./fortniteQuests";

/** シーズンの名前・テーマ。 */
export interface FortniteSeasonTheme {
  /** シーズン名（例：「ファーストドロップ」）。 */
  name: string;
  /** シーズンのテーマ文（例：「島に降り立つ、最初の戦い」）。 */
  theme: string;
}

/**
 * シーズン名・テーマの一覧（xcord 独自のシーズン名）。
 * シーズン番号が一覧を超えたら先頭から循環する。
 */
export const FORTNITE_SEASON_THEMES: FortniteSeasonTheme[] = [
  { name: "ファーストドロップ", theme: "島に降り立つ、最初の戦い" },
  { name: "ストームチェイサー", theme: "嵐を追い、嵐に挑む賞金稼ぎ" },
  { name: "トレジャーハンター", theme: "宝を求めて島を駆ける" },
  { name: "ネオンライダー", theme: "光の街を駆け抜けろ" },
  { name: "フロストフォート", theme: "雪と氷の要塞戦" },
  { name: "スカイパイレーツ", theme: "空を制する者たち" },
];

/** シーズン番号（1始まり）→ 名前・テーマ。番号が一覧を超えたら循環する。 */
export function getSeasonNameTheme(seasonIndex: number): FortniteSeasonTheme {
  const n = FORTNITE_SEASON_THEMES.length;
  const i =
    ((((Math.floor(seasonIndex) - 1) % n) + n) % n);
  return FORTNITE_SEASON_THEMES[i];
}

/** シーズンの表示用情報（名前・テーマ＋終了日＋残り日数・週数）。 */
export interface FortniteSeasonDisplay {
  /** シーズン番号（1始まり。クエスト側の seasonIndex と同一）。 */
  seasonIndex: number;
  /** シーズン名。 */
  name: string;
  /** シーズンのテーマ文。 */
  theme: string;
  /** シーズン開始日（月曜）。 */
  seasonStart: Date;
  /** シーズン終了日。 */
  seasonEnd: Date;
  /** シーズン終了までの残り日数（当日を含む切り上げ。0以上）。 */
  daysLeft: number;
  /** シーズン終了までの残り週数（getSeasonInfo と同じ値）。 */
  weeksLeft: number;
  /** 終了日の表示（「12月5日」）。 */
  endLabel: string;
  /** バトルパスの報酬期限（固定シーズンのみ。無いときは null）。 */
  passDeadline: Date | null;
}

/**
 * シーズンの表示用情報。名前・テーマはこのファイルの定義、開始日・
 * 終了日・番号・残り週数は getSeasonInfo と同一（クエスト画面の表示と
 * 矛盾しない）。残り日数は終了日までの日数を当日を含む切り上げで出す
 * （シーズン開始日は残り84日・12週、終了日当日は残り0日）。
 */
export function getSeasonDisplay(date: Date = new Date()): FortniteSeasonDisplay {
  const info = getSeasonInfo(date);
  const { name, theme } = getSeasonNameTheme(info.seasonIndex);
  const daysLeft = Math.max(
    0,
    Math.ceil(
      (info.seasonEnd.getTime() - date.getTime()) / (24 * 60 * 60 * 1000),
    ),
  );
  return {
    seasonIndex: info.seasonIndex,
    name,
    theme,
    seasonStart: info.seasonStart,
    seasonEnd: info.seasonEnd,
    daysLeft,
    weeksLeft: info.weeksLeft,
    endLabel: `${info.seasonEnd.getMonth() + 1}月${info.seasonEnd.getDate()}日`,
    passDeadline: info.passDeadline,
  };
}
