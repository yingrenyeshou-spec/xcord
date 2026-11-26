"use client";
// 音楽ページの遊び心パーツ集 (site-craft Cチーム 2026-11-26)。
// CSS アニメーション中心・画像/動画/重いライブラリなし。
// 再生・音質には一切触らない。純粋な表示だけ。
import { useMemo } from "react";
import type { PlayHistory } from "@/lib/musicDiscovery";

/** 読み込み中の一言ネタ (音楽ページ用)。pickMusicQuip で 1 つ選ぶ。 */
export const MUSIC_LOADING_QUIPS = [
  "音符を並べ直しています…♪",
  "スピーカーを温めています…",
  "次の曲をこっそり選んでいます…",
  "リズムを合わせています… 1、2、3、4!",
  "ジャケットの色を決めています…",
  "シャンシャン音の準備中…",
  "低音をちょっとだけ盛っています…",
  "DJがレコードを拭いています…",
  "サビの盛り上がりを探しています…",
  "音の粒をそろえています…",
] as const;

/** 一言ネタを 1 つ選ぶ。seed を渡すと決定的 (プローブ用)。 */
export function pickMusicQuip(seed?: number): string {
  const i =
    seed === undefined
      ? Math.floor(Math.random() * MUSIC_LOADING_QUIPS.length)
      : ((seed % MUSIC_LOADING_QUIPS.length) + MUSIC_LOADING_QUIPS.length) % MUSIC_LOADING_QUIPS.length;
  return MUSIC_LOADING_QUIPS[i];
}

export interface ListenStats {
  /** 連続で聴いた日数 (今日まだ聴いていなければ昨日までの連続)。 */
  streakDays: number;
  /** 累計再生回数。 */
  totalPlays: number;
  /** 聴いた曲の種類数。 */
  distinctSongs: number;
  /** 今日の再生回数。 */
  todaySongs: number;
  /** 履歴が 1 件でもあるか。 */
  hasHistory: boolean;
}

function dayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

/**
 * 再生履歴 (localStorage 由来の既存データ) から聴取記録を計算する。
 * 連続日数は「今日聴いていれば今日から、まだなら昨日から」さかのぼって数える。
 */
export function computeListenStats(history: PlayHistory, now = Date.now()): ListenStats {
  const entries = Object.values(history);
  const totalPlays = entries.reduce((sum, e) => sum + (e.count ?? 0), 0);
  const distinctSongs = entries.length;
  const days = new Set(entries.map((e) => dayKey(e.lastPlayedAt)));
  const today = dayKey(now);
  // 履歴は曲ごとの累計回数 + 最終再生日だけなので、今日の「回数」は
  // 分からない。代わりに今日聴いた曲の種類数を出す (正確な数)。
  const todaySongs = entries.filter((e) => dayKey(e.lastPlayedAt) === today).length;
  let streakDays = 0;
  const cursor = new Date(now);
  if (!days.has(dayKey(cursor.getTime()))) cursor.setDate(cursor.getDate() - 1);
  while (days.has(dayKey(cursor.getTime()))) {
    streakDays += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return { streakDays, totalPlays, distinctSongs, todaySongs, hasHistory: distinctSongs > 0 };
}

/** 再生中のワクワク感: CSS だけのイコライザー風バー (常駐ループなし)。 */
export function EqualizerBars({
  playing,
  className = "",
}: {
  playing: boolean;
  className?: string;
}) {
  return (
    <span
      className={`music-eq ${playing ? "" : "music-eq-paused"} ${className}`}
      aria-hidden="true"
    >
      <span className="music-eq-bar" style={{ animationDelay: "0s" }} />
      <span className="music-eq-bar" style={{ animationDelay: ".18s" }} />
      <span className="music-eq-bar" style={{ animationDelay: ".09s" }} />
      <span className="music-eq-bar" style={{ animationDelay: ".27s" }} />
    </span>
  );
}

export type MusicEmptyVariant = "favorites" | "search" | "playlist" | "history" | "easy";

const EMPTY_COPY: Record<MusicEmptyVariant, { art: string; title: string; body: string }> = {
  favorites: {
    art: "💔🎵",
    title: "お気に入りはまだ空っぽ",
    body: "ハートを押した曲がここに集まるよ。気になる曲を見つけたら、まずは 1 曲ハートしてみて!",
  },
  search: {
    art: "🔍🎧",
    title: "その曲、見つからなかった…",
    body: "つづりを変えてみたり、アーティスト名だけで探してみたりすると見つかるかも。別の言葉でもう一度どうぞ!",
  },
  playlist: {
    art: "🎶🗂️",
    title: "プレイリストはまだ空っぽ",
    body: "全曲一覧の「＋追加」から曲を入れると、ここがあなただけのプレイリストになるよ!",
  },
  history: {
    art: "🎧🌱",
    title: "まだ聴いた記録がないよ",
    body: "1 曲聴くとここに記録が育っていくよ。今日の 1 曲目、どれにする?",
  },
  easy: {
    art: "🍃🎵",
    title: "EASYで遊べる曲がまだないよ",
    body: "EASY譜面のある曲が増えるとここに並ぶよ。まずはほかの曲でリズムゲームに慣れてみて!",
  },
};

/** 空の状態の面白い表示 (CSS・絵文字のみ。画像なし)。 */
export function MusicEmptyState({
  variant,
  query,
}: {
  variant: MusicEmptyVariant;
  query?: string;
}) {
  const copy = EMPTY_COPY[variant];
  return (
    <div className="card p-6 text-center animate-fade-in">
      <div className="music-empty-art text-4xl leading-none" aria-hidden="true">
        {copy.art}
      </div>
      <p className="font-bold mt-3">
        {copy.title}
        {variant === "search" && query ? `「${query}」` : ""}
      </p>
      <p className="text-sm text-muted mt-1">{copy.body}</p>
    </div>
  );
}

/**
 * 聴取記録ストリップ: 連続日数 🔥 + 累計 + 曲数 + 今日の分。
 * 履歴がなければ「まだ記録なし」の誘い文 (UI だけの表示)。
 */
export function ListenStreakStrip({ history }: { history: PlayHistory }) {
  const stats = useMemo(() => computeListenStats(history), [history]);
  if (!stats.hasHistory) {
    return (
      <div className="card px-3 py-2 mb-4 flex flex-wrap items-center gap-2 text-sm">
        <span className="music-empty-art text-lg" aria-hidden="true">
          🎧
        </span>
        <span className="font-bold">まだ聴いた記録がないよ</span>
        <span className="text-muted text-xs">1 曲聴くと連続日数 🔥 や聴いた曲数がここに育っていくよ!</span>
      </div>
    );
  }
  return (
    <div
      className="card px-3 py-2 mb-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm"
      title="この端末の再生履歴から計算しています"
    >
      <span className="font-bold">
        <span className="music-empty-art inline-block" aria-hidden="true">
          🔥
        </span>{" "}
        連続 {stats.streakDays} 日
      </span>
      <span>
        累計 <b className="tabular-nums">{stats.totalPlays}</b> 回再生
      </span>
      <span>
        <b className="tabular-nums">{stats.distinctSongs}</b> 曲聴いたよ
      </span>
      <span className="text-muted text-xs">
        今日は <b className="tabular-nums">{stats.todaySongs}</b> 曲聴いたよ
      </span>
    </div>
  );
}
