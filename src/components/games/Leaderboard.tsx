"use client";

// 全体ランキング (サーバー保存の戦績から集計)。
// - 対戦ゲーム: 勝利数順 (同数は勝率)。3 戦未満は載らない
// - ソロゲーム: ベストスコア順 (タイム系は最速が 1 位)
// 期間は「今週 / すべて」を切り替えられる。

import { useEffect, useState } from "react";
import useSWR from "swr";
import Link from "next/link";
import { Crown, Medal, Trophy } from "lucide-react";
import { GAME_KEYS, GAME_LABELS, type GameKey } from "@/lib/gameStats";
import { watchLeaderboardRank } from "@/lib/rankWatch";

const fetcher = async (url: string) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};

const VERSUS_GAMES: GameKey[] = ["tictactoe", "connectfour", "reversi", "fighter"];
/** タイム系のゲーム (score は負の秒数で保存されている)。 */
const TIME_GAMES: GameKey[] = ["minesweeper", "memory", "solitaire"];

type Entry = {
  userId: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  wins: number;
  losses: number;
  draws: number;
  winRate: number;
  bestScore: number | null;
  rank: number;
};

type LeaderboardData = {
  game: string;
  period: string;
  versus: boolean;
  entries: Entry[];
  me: Entry | null;
};

function formatBestScore(game: GameKey, score: number | null): string {
  if (score === null || score === undefined) return "—";
  if (game === "rhythm") {
    // #18 (2026-11-20): リズムの score は精度 (0〜10000 = 0.00〜100.00%)。
    return `${(score / 100).toFixed(2)}%`;
  }
  if (TIME_GAMES.includes(game)) {
    const sec = -score;
    if (sec >= 60) return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
    return `${sec}秒`;
  }
  if (game === "clicker") {
    // クリッカーの累計はすぐに億・兆を超えるため、K/M/B/T/Qa… の短い表記に
    // する。toLocaleString() だと 1e60 で 61 桁の数字が並んでしまう。
    // 上限は 1e45 まで (クリッカーの formatNumber と同じ単位)。
    const units = ["", "K", "M", "B", "T", "Qa", "Qi", "Sx", "Sp", "Oc", "No", "Dc", "Ud", "Dd", "Td"];
    if (score < 1000) return `${Math.floor(score).toLocaleString()} コイン`;
    const idx = Math.floor(Math.log10(score) / 3);
    if (idx >= units.length) return `${score.toExponential(2)} コイン`;
    const scaled = score / Math.pow(10, idx * 3);
    return `${scaled.toFixed(2)}${units[idx]} コイン`;
  }
  return score.toLocaleString();
}

function rankBadge(rank: number) {
  if (rank === 1) return <span className="w-7 h-7 rounded-full bg-amber-400 text-black text-sm font-bold flex items-center justify-center shrink-0">1</span>;
  if (rank === 2) return <span className="w-7 h-7 rounded-full bg-slate-300 text-black text-sm font-bold flex items-center justify-center shrink-0">2</span>;
  if (rank === 3) return <span className="w-7 h-7 rounded-full bg-amber-700 text-white text-sm font-bold flex items-center justify-center shrink-0">3</span>;
  return <span className="w-7 h-7 rounded-full bg-black/20 text-sm font-bold flex items-center justify-center shrink-0 tabular-nums">{rank}</span>;
}

function Avatar({ entry }: { entry: Entry }) {
  if (entry.avatarUrl) {
    return <img loading="lazy" src={entry.avatarUrl} alt="" className="w-8 h-8 rounded-full object-cover shrink-0" />;
  }
  return (
    <span className="w-8 h-8 rounded-full bg-accent/20 text-accent font-bold flex items-center justify-center shrink-0">
      {(entry.displayName || entry.username || "?").slice(0, 1)}
    </span>
  );
}

export default function Leaderboard() {
  const [game, setGame] = useState<GameKey>("tictactoe");
  const [period, setPeriod] = useState<"week" | "all">("all");
  const { data, error, isLoading } = useSWR<LeaderboardData>(`/api/games/leaderboard?game=${game}&period=${period}`, fetcher);
  const versus = VERSUS_GAMES.includes(game);
  const meInTop = data?.me && data.entries.some((e) => e.userId === data.me!.userId);

  // 順位が抜かれたら 1 秒だけバナー通知（前回保存した順位との比較。悪化時のみ）。
  // SWR の再取得でも保存済み順位との比較になるため、同じ抜かれで二重に出ない。
  useEffect(() => {
    if (data?.me?.rank) watchLeaderboardRank(game, period, data.me.rank);
  }, [data, game, period]);

  return (
    <div className="space-y-4">
      {/* ゲーム切り替え */}
      <div className="flex gap-2 overflow-x-auto pb-1 -mx-1 px-1">
        {GAME_KEYS.map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => setGame(k)}
            className={`px-3 py-1.5 rounded-full text-sm font-bold whitespace-nowrap border border-app transition-colors ${
              game === k ? "bg-accent/15 border-accent" : "hover:border-accent"
            }`}
          >
            {GAME_LABELS[k]}
          </button>
        ))}
      </div>

      {/* 期間切り替え */}
      <div className="flex items-center justify-between gap-2">
        <div className="inline-flex rounded-xl border border-app overflow-hidden">
          {(
            [
              { id: "all", label: "すべて" },
              { id: "week", label: "今週" },
            ] as const
          ).map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setPeriod(p.id)}
              className={`px-3 py-1.5 text-sm font-bold ${period === p.id ? "bg-accent/15" : "text-muted"}`}
            >
              {p.label}
            </button>
          ))}
        </div>
        <span className="text-xs text-muted">
          {versus ? "勝利数順 ・ 3戦以上が対象" : "ベストスコア順"}
        </span>
      </div>

      {isLoading && <div className="py-16 text-center text-sm text-muted animate-pulse">読み込み中…</div>}
      {error && <div className="card text-sm text-red-400">ランキングを読み込めませんでした。しばらくしてからもう一度お試しください。</div>}

      {data && data.entries.length === 0 && (
        <div className="card text-center py-10 space-y-1">
          <Trophy size={28} className="mx-auto text-muted" />
          <p className="font-bold text-sm">まだ記録がありません</p>
          <p className="text-xs text-muted">このゲームで遊ぶと、ここにランキングが表示されます。</p>
        </div>
      )}

      {data && data.entries.length > 0 && (
        <div className="card divide-y divide-[var(--border-color)]">
          {data.entries.map((e) => {
            const isMe = data.me?.userId === e.userId;
            return (
              <Link
                key={e.userId}
                href={`/profile/${encodeURIComponent(e.username)}`}
                className={`flex items-center gap-3 py-2.5 ${isMe ? "bg-accent/10 -mx-2 px-2 rounded-xl" : ""}`}
              >
                {rankBadge(e.rank)}
                <Avatar entry={e} />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-bold truncate">
                    {e.displayName}
                    {isMe && <span className="ml-1.5 text-[11px] font-bold px-1.5 py-0.5 rounded-full bg-accent/20 text-accent">あなた</span>}
                    {e.rank === 1 && <Crown size={14} className="inline ml-1.5 text-amber-400" />}
                  </span>
                  <span className="block text-xs text-muted truncate">@{e.username}</span>
                </span>
                {versus ? (
                  <span className="text-right shrink-0">
                    <span className="block text-sm font-bold tabular-nums">{e.wins}勝</span>
                    <span className="block text-xs text-muted tabular-nums">
                      {e.wins + e.losses + e.draws}戦 ・ 勝率 {Math.round(e.winRate * 100)}%
                    </span>
                  </span>
                ) : (
                  <span className="text-right shrink-0">
                    <span className="block text-sm font-bold tabular-nums">{formatBestScore(game, e.bestScore)}</span>
                    <span className="block text-xs text-muted tabular-nums">{e.wins + e.losses + e.draws}戦</span>
                  </span>
                )}
              </Link>
            );
          })}
        </div>
      )}

      {/* 自分が 20 位圏外のときは自分の順位を別枠で表示 */}
      {data?.me && !meInTop && (
        <div className="card">
          <div className="flex items-center gap-3">
            {rankBadge(data.me.rank)}
            <Avatar entry={data.me} />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-bold truncate">
                {data.me.displayName}
                <span className="ml-1.5 text-[11px] font-bold px-1.5 py-0.5 rounded-full bg-accent/20 text-accent">あなた</span>
              </span>
              <span className="block text-xs text-muted">あなたの順位: {data.me.rank}位</span>
            </span>
            {versus ? (
              <span className="text-right shrink-0">
                <span className="block text-sm font-bold tabular-nums">{data.me.wins}勝</span>
                <span className="block text-xs text-muted tabular-nums">勝率 {Math.round(data.me.winRate * 100)}%</span>
              </span>
            ) : (
              <span className="text-right shrink-0">
                <span className="block text-sm font-bold tabular-nums">{formatBestScore(game, data.me.bestScore)}</span>
              </span>
            )}
          </div>
        </div>
      )}

      <p className="text-xs text-muted inline-flex items-center gap-1.5">
        <Medal size={14} />
        {versus
          ? "対戦ゲームのランキングはサーバーに送られた対戦結果から集計しています。"
          : "ソロゲームのランキングはサーバーに送られたベストスコアから集計しています。"}
      </p>
    </div>
  );
}
