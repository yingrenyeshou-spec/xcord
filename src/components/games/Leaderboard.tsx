"use client";

// 全体ランキング (サーバー保存の戦績から集計)。
// - 対戦ゲーム: 勝利数順 (同数は勝率)。3 戦未満は載らない
// - ソロゲーム: ベストスコア順 (タイム系は最速が 1 位)
// 期間は「今週 / すべて」を切り替えられる。

import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import Link from "next/link";
import { Crown, Gem, Link2, Medal, Send, Star, Trophy, Users } from "lucide-react";
import { GAME_KEYS, GAME_LABELS, LEADERBOARD_JUMP_STORAGE_KEY, MINESWEEPER_DIFFICULTIES, MINESWEEPER_DIFFICULTY_LABELS, isMinesweeperDifficulty, type GameKey, type MinesweeperDifficulty } from "@/lib/gameStats";
import { detectRankUp, loadPrevRanks, rankStorageKey, watchLeaderboardRank } from "@/lib/rankWatch";
import { formatCountdown, prevWeekDelta, scoreGapText, seasonInfo, tierForGame, TIER_ICONS, type TierInfo } from "@/lib/rankTiers";
import { EmptyTrophy } from "./CraftBits";

const fetcher = async (url: string) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};

const VERSUS_GAMES: GameKey[] = ["tictactoe", "connectfour", "reversi", "fighter", "tabletennis"];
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
  difficulty?: string;
  versus: boolean;
  entries: Entry[];
  me: Entry | null;
  /** Team B の API が返す先週の上位 3 件 (先週の王者 + 2・3 位)。配列。
   * 先週データ無しなら []。未実装の古い API では undefined。 */
  prevWeekTop?: Entry[];
  /** Team B の API が返す自分の前週の順位とベストスコア (me があるときだけ)。
   * 先週未プレイ・圏外なら { rank: null, bestScore: null }。 */
  prevWeek?: { rank: number | null; bestScore: number | null } | null;
  /** Team B が API に追加予定 (未実装なら undefined)。自分が圏外のときの 1 つ上の人。 */
  rival?: Entry | null;
};

/** ティアバッジ (色 + ラベル + lucide アイコン。絵文字は使わない)。 */
function TierBadge({ tier }: { tier: TierInfo }) {
  const iconName = TIER_ICONS[tier.id];
  const Icon = iconName === "Crown" ? Crown : iconName === "Gem" ? Gem : iconName === "Trophy" ? Trophy : iconName === "Star" ? Star : Medal;
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-black whitespace-nowrap"
      style={{ color: tier.color, background: tier.bg, border: `1px solid ${tier.color}55` }}
    >
      <Icon size={12} />
      {tier.label}
    </span>
  );
}

/** 1 行分のティア判定 (対戦は勝利数、ソロはベストスコア)。 */
function tierOf(game: GameKey, e: Entry): TierInfo {
  return tierForGame(game, { wins: e.wins, winRate: e.winRate, bestScore: e.bestScore });
}

/**
 * マインスイーパー画面からの深リンク用。Minesweeper の「ランキングを見る」
 * が sessionStorage に { game: "minesweeper", difficulty } を置いて
 * #leaderboard へ遷移する。読んだら消す (次回の通常表示に残さない)。
 * 値が壊れていたら無視して既定 (三目並べ・全体) になる。
 */
const LEADERBOARD_JUMP_KEY = LEADERBOARD_JUMP_STORAGE_KEY;

function readLeaderboardJump(): { game: GameKey; difficulty: MinesweeperDifficulty } | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(LEADERBOARD_JUMP_KEY);
    if (!raw) return null;
    window.sessionStorage.removeItem(LEADERBOARD_JUMP_KEY);
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const g = (parsed as { game?: unknown }).game;
    const d = (parsed as { difficulty?: unknown }).difficulty;
    if (g !== "minesweeper" || !isMinesweeperDifficulty(d)) return null;
    return { game: "minesweeper", difficulty: d };
  } catch {
    return null;
  }
}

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
  // 1〜3位は大きく・太くして一目で分かるようにする (4位以下も 28px→32px に拡大)。
  if (rank === 1) return <span className="w-8 h-8 rounded-full bg-amber-400 text-black text-base font-black flex items-center justify-center shrink-0 ring-2 ring-amber-200/70">1</span>;
  if (rank === 2) return <span className="w-8 h-8 rounded-full bg-slate-300 text-black text-base font-black flex items-center justify-center shrink-0">2</span>;
  if (rank === 3) return <span className="w-8 h-8 rounded-full bg-amber-700 text-white text-base font-black flex items-center justify-center shrink-0">3</span>;
  return <span className="w-8 h-8 rounded-full bg-black/20 text-base font-bold flex items-center justify-center shrink-0 tabular-nums">{rank}</span>;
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
  // マインスイーパーからの深リンクがあれば、そのゲーム・難易度で開く。
  const [jump] = useState(readLeaderboardJump);
  const [game, setGame] = useState<GameKey>(jump?.game ?? "tictactoe");
  const [period, setPeriod] = useState<"week" | "all">("all");
  // マインスイーパーの難易度フィルタ。"all" は全難易度混合 (従来どおり)。
  const [difficulty, setDifficulty] = useState<MinesweeperDifficulty | "all">(jump?.difficulty ?? "all");
  // 上位 10 件だけを一覧表示し、11〜20 位はボタンで開く (20 行すべてを
  // 並べると上位 10 件が 1 画面に入らず、自分の順位まで埋もれるため)。
  const [showAll, setShowAll] = useState(false);
  // フレンド絞り込み。?friends=1 を API に付ける (API 側は Team B が実装。
  // 未実装の間は API がパラメータを無視して全体を返す)。
  const [friendsOnly, setFriendsOnly] = useState(false);
  // シーズンカウントダウン用 (1 分ごとに更新)。
  const [now, setNow] = useState(() => new Date());
  // 順位アップのお祝い演出 (前回より順位が上がっていたら 1 回だけ)。
  const [rankUp, setRankUp] = useState(false);
  // H-09: ランキングの共有 (投稿・リンクコピー) の状態。
  const [sharingRank, setSharingRank] = useState(false);
  const [rankShareMsg, setRankShareMsg] = useState("");
  const activeGameBtnRef = useRef<HTMLButtonElement | null>(null);
  const { data, error, isLoading } = useSWR<LeaderboardData>(
    `/api/games/leaderboard?game=${game}&period=${period}${game === "minesweeper" ? `&difficulty=${difficulty}` : ""}${friendsOnly ? "&friends=1" : ""}`,
    fetcher,
  );
  const versus = VERSUS_GAMES.includes(game);
  const visibleEntries = showAll ? (data?.entries ?? []) : (data?.entries ?? []).slice(0, 10);
  const season = seasonInfo(now);
  const countdown = formatCountdown(season.endsAt.getTime() - now.getTime());
  // 自分の 1 つ上の順位の人 (自分のカードの「あと○で○位」用)。
  const aboveMe = data?.me ? data.entries.find((e) => e.rank === data.me!.rank - 1) ?? null : null;
  const myGap = data?.me && aboveMe
    ? scoreGapText(game, versus ? data.me.wins : data.me.bestScore, versus ? aboveMe.wins : aboveMe.bestScore)
    : null;
  const myPrevWeek = data?.me ? prevWeekDelta(data.prevWeek?.rank ?? null, data.me.rank) : null;
  // 先週の上位 3 件 (API は Entry[] を返す)。[0] が先週の王者。
  const prevWeekTop = data?.prevWeekTop ?? [];
  const prevChampion = prevWeekTop[0] ?? null;
  const myTier = data?.me ? tierOf(game, data.me) : null;

  // シーズンカウントダウンを 1 分ごとに更新する (軽い setInterval)。
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  // ゲーム・期間・難易度・フレンド絞り込みを切り替えたら上位 10 件表示に戻す。
  useEffect(() => {
    setShowAll(false);
    setRankUp(false);
  }, [game, period, difficulty, friendsOnly]);

  // 選択中のゲームボタン (リズムは 13 番目で初期表示では画面外) を中央へ寄せる。
  useEffect(() => {
    activeGameBtnRef.current?.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
  }, [game]);

  // 順位が抜かれたら 1 秒だけバナー通知（前回保存した順位との比較。悪化時のみ）。
  // SWR の再取得でも保存済み順位との比較になるため、同じ抜かれで二重に出ない。
  // 難易度別タブの順位は「全体」と集計が違うため、誤って抜かれ判定しないよう
  // difficulty === "all" のときだけ監視する (難易度別の抜かれ通知は未対応)。
  // 順位アップのお祝いもここで判定する: watchLeaderboardRank が今回の順位を
  // 保存する「前」に前回順位を読み、上がっていたら 1 回だけ光らせる。
  // 初見・圏外・変わらない・悪化時は出さない (detectRankUp が null を返す)。
  useEffect(() => {
    if (difficulty !== "all" || !data?.me?.rank) return;
    const prev = loadPrevRanks()[rankStorageKey(game, period)] ?? null;
    setRankUp(detectRankUp(prev, data.me.rank) !== null);
    watchLeaderboardRank(game, period, data.me.rank);
  }, [data, game, period, difficulty]);

  // H-09: ランキングの共有。投稿は既存の投稿 API (/api/posts) を使う。
  const flashRankMsg = (msg: string) => {
    setRankShareMsg(msg);
    setTimeout(() => setRankShareMsg(""), 3000);
  };
  const postRankShare = async (text: string) => {
    if (sharingRank) return;
    setSharingRank(true);
    try {
      const res = await fetch("/api/posts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: text }),
      });
      flashRankMsg(res.ok ? "投稿しました！" : "投稿に失敗しました");
    } catch {
      flashRankMsg("投稿に失敗しました");
    } finally {
      setSharingRank(false);
    }
  };
  const copyRankLink = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${window.location.pathname}#leaderboard`);
      flashRankMsg("リンクをコピーしました");
    } catch {
      flashRankMsg("コピーできませんでした");
    }
  };
  const shareMyRank = () => {
    if (!data?.me) return;
    const score = versus
      ? `${data.me.wins}勝（${data.me.wins + data.me.losses + data.me.draws}戦）`
      : formatBestScore(game, data.me.bestScore);
    void postRankShare(`🎮 xcord ${GAME_LABELS[game]}ランキングで${data.me.rank}位！\n${versus ? "勝利数" : "ベストスコア"}: ${score}\n#ゲーム`);
  };
  const shareTop3 = () => {
    const top = (data?.entries ?? []).slice(0, 3);
    if (top.length === 0) return;
    const lines = top.map((e) => `${e.rank}位 ${e.displayName}（${versus ? `${e.wins}勝` : formatBestScore(game, e.bestScore)}）`).join("\n");
    void postRankShare(`🎮 xcord ${GAME_LABELS[game]}ランキング TOP3\n${lines}\n#ゲーム`);
  };

  return (
    <div className="space-y-4">
      {/* ゲーム切り替え */}
      <div className="flex gap-2 overflow-x-auto pb-1 -mx-1 px-1">
        {GAME_KEYS.map((k) => (
          <button
            key={k}
            type="button"
            ref={game === k ? activeGameBtnRef : undefined}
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
      <div className="flex items-center justify-between gap-2 flex-wrap">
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
        {/* フレンド絞り込み (?friends=1 を API に付ける。API 側は Team B が実装済み)。 */}
        <button
          type="button"
          onClick={() => setFriendsOnly((v) => !v)}
          aria-pressed={friendsOnly}
          title={friendsOnly ? "フレンドだけを表示中" : "フレンドだけを表示する"}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-sm font-bold border border-app transition-colors ${
            friendsOnly ? "bg-accent/15 border-accent" : "hover:border-accent"
          }`}
        >
          <Users size={14} />
          フレンドのみ
        </button>
        <span className="text-xs text-muted">
          {versus ? "勝利数順 ・ 3戦以上が対象" : game === "rhythm" ? "最高精度順" : "ベストスコア順"}
        </span>
      </div>

      {/* H-09: ランキングの共有 (TOP3 の投稿・リンクをコピー) */}
      <div className="flex items-center gap-2 flex-wrap">
        <button
          type="button"
          onClick={shareTop3}
          disabled={sharingRank || !data || data.entries.length === 0}
          className="game-btn-primary px-3 py-1.5 rounded-xl text-xs font-bold inline-flex items-center gap-1 disabled:opacity-50"
        >
          <Send size={13} /> このランキングを投稿する
        </button>
        <button
          type="button"
          onClick={() => void copyRankLink()}
          className="px-3 py-1.5 rounded-xl text-xs font-bold inline-flex items-center gap-1 border border-app hover:border-accent"
        >
          <Link2 size={13} /> リンクをコピー
        </button>
        {rankShareMsg && <span className="text-xs font-bold text-emerald-400">{rankShareMsg}</span>}
      </div>

      {/* シーズンヘッダー: 今週のシーズン名 + 終了までのカウントダウン。
          先週の王者 (prevWeekTop[0]) と 2・3 位も出す (API は Entry[] を返す)。 */}
      <div className="card flex items-center justify-between gap-3 py-2.5">
        <span className="min-w-0">
          <span className="block text-sm font-black truncate">シーズン: {season.label}</span>
          <span className="block text-xs text-muted truncate">
            {prevChampion
              ? `先週の王者: ${prevChampion.displayName} (@${prevChampion.username})`
              : "今週のランキング (月曜 0:00 にリセット)"}
          </span>
          {prevWeekTop.length > 1 && (
            <span className="block text-xs text-muted truncate">
              {prevWeekTop.slice(1).map((e) => `${e.rank}位 ${e.displayName}`).join(" ・ ")}
            </span>
          )}
        </span>
        <span className="text-xs font-bold text-accent whitespace-nowrap tabular-nums">終了まで {countdown}</span>
      </div>

      {/* 難易度切り替え (マインスイーパーのみ)。「全体」は全難易度混合の従来集計。
          難易度指定時はその難易度で保存された記録だけを集計する (難易度なしの
          古い記録は含まれない)。 */}
      {game === "minesweeper" && (
        <div className="flex items-center gap-2 flex-wrap">
          <div className="inline-flex rounded-xl border border-app overflow-hidden">
            {(
              [
                { id: "all", label: "全体" },
                ...MINESWEEPER_DIFFICULTIES.map((d) => ({ id: d, label: MINESWEEPER_DIFFICULTY_LABELS[d] })),
              ] as const
            ).map((d) => (
              <button
                key={d.id}
                type="button"
                onClick={() => setDifficulty(d.id)}
                aria-pressed={difficulty === d.id}
                className={`px-3 py-1.5 text-sm font-bold ${difficulty === d.id ? "bg-accent/15" : "text-muted"}`}
              >
                {d.label}
              </button>
            ))}
          </div>
          <span className="text-xs text-muted">
            {difficulty === "all" ? "全難易度まとめて表示" : `${MINESWEEPER_DIFFICULTY_LABELS[difficulty]}の記録だけを表示`}
          </span>
        </div>
      )}

      {/* 自分の順位カード: リストの一番下 (旧位置) では 20 行分スクロール
          しないと見えなかったため、リストの上に固定表示する。スクロール中も
          画面上部に残る (sticky) ので、どの位置でも自分の順位がすぐ分かる。 */}
      {data?.me && (
        <div className={`card sticky top-2 z-10 ${rankUp ? "rank-up-celebrate" : ""}`} style={{ borderColor: "var(--accent)" }}>
          {/* 順位アップ時のお祝い: 軽い CSS アニメーション (キラッと光る + 跳ねる) を
              1 回だけ。重いアセット・外部ライブラリは使わない。 */}
          <style>{`@keyframes xcord-rankup-shine { 0% { box-shadow: 0 0 0 0 rgba(250,204,21,0.0); } 30% { box-shadow: 0 0 24px 4px rgba(250,204,21,0.55); } 100% { box-shadow: 0 0 0 0 rgba(250,204,21,0.0); } } @keyframes xcord-rankup-bounce { 0% { transform: translateY(0); } 30% { transform: translateY(-4px); } 60% { transform: translateY(0); } 100% { transform: translateY(0); } } .rank-up-celebrate { animation: xcord-rankup-shine 1.2s ease-out 1, xcord-rankup-bounce 0.9s ease-out 1; }`}</style>
          <div className="flex items-center gap-3">
            <span className="shrink-0 text-center">
              <span className="block text-2xl font-black leading-none tabular-nums text-accent">{data.me.rank}位</span>
              <span className="mt-1 block text-[10px] font-bold text-muted">あなたの順位</span>
            </span>
            <Avatar entry={data.me} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[15px] font-bold leading-snug">
                {data.me.displayName}
                <span className="ml-1.5 text-[11px] font-bold px-1.5 py-0.5 rounded-full bg-accent/20 text-accent">あなた</span>
                {myTier && <span className="ml-1.5 align-middle"><TierBadge tier={myTier} /></span>}
              </span>
              <span className="block truncate text-xs text-muted">
                @{data.me.username} ・ {data.me.wins + data.me.losses + data.me.draws}戦
              </span>
              {/* 1 つ上の順位との差 (1 位のときは出さない)。前週比は上がっていれば目立たせる。 */}
              {(myGap || myPrevWeek) && (
                <span className="mt-1 flex items-center gap-2 flex-wrap">
                  {myGap && (
                    <span className="text-xs font-bold text-accent">
                      {myGap}で{data.me.rank - 1}位
                    </span>
                  )}
                  {myPrevWeek && (
                    <span className={`text-xs font-bold ${myPrevWeek.up ? "text-amber-400" : "text-muted"}`}>
                      {myPrevWeek.up ? "▲ " : ""}
                      {myPrevWeek.text}
                    </span>
                  )}
                </span>
              )}
            </span>
            <span className="text-right shrink-0">
              <span className="block text-base font-black tabular-nums">
                {versus ? `${data.me.wins}勝` : formatBestScore(game, data.me.bestScore)}
              </span>
              <span className="block text-xs text-muted tabular-nums">
                {versus ? `勝率 ${Math.round(data.me.winRate * 100)}%` : game === "rhythm" ? "最高精度" : "ベストスコア"}
              </span>
            </span>
          </div>
          {/* H-09: 自分の順位の共有 (投稿・リンクをコピー) */}
          <div className="flex gap-2 pt-2 flex-wrap">
            <button
              type="button"
              onClick={shareMyRank}
              disabled={sharingRank}
              className="game-btn-primary px-3 py-1.5 rounded-xl text-xs font-bold inline-flex items-center gap-1 disabled:opacity-50"
            >
              <Send size={13} /> 順位を投稿する
            </button>
            <button
              type="button"
              onClick={() => void copyRankLink()}
              className="px-3 py-1.5 rounded-xl text-xs font-bold inline-flex items-center gap-1 border border-app hover:border-accent"
            >
              <Link2 size={13} /> リンクをコピー
            </button>
          </div>
        </div>
      )}

      {isLoading && <div className="py-16 text-center text-sm text-muted animate-pulse">読み込み中…</div>}
      {error && <div className="card text-sm text-red-400">ランキングを読み込めませんでした。しばらくしてからもう一度お試しください。</div>}

      {data && data.entries.length === 0 && (
        <div className="card text-center">
          <EmptyTrophy gameLabel={GAME_LABELS[game]} />
          <p className="text-xs text-muted pb-4 -mt-6">
            {game === "minesweeper" && difficulty !== "all"
              ? `${MINESWEEPER_DIFFICULTY_LABELS[difficulty]}で遊ぶと、ここにランキングが表示されます。「全体」には全難易度の記録があります。`
              : "このゲームで遊ぶと、ここにランキングが表示されます。"}
          </p>
        </div>
      )}

      {data && !data.me && data.entries.length > 0 && (
        <p className="text-xs text-muted">あなたの記録はまだありません。このゲームで遊ぶと、ここにあなたの順位が表示されます。</p>
      )}

      {data && data.entries.length > 0 && (
        <div className="card divide-y divide-[var(--border-color)]">
          {/* 列見出し: 何の順に並んでいるか (順位 / プレイヤー / スコア) を明示する */}
          <div className="flex items-center gap-3 pb-2 text-xs font-bold text-muted">
            <span className="w-8 text-center shrink-0">順位</span>
            <span className="w-8 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1">プレイヤー</span>
            <span className="text-right shrink-0">{versus ? "勝利数" : game === "rhythm" ? "最高精度" : "ベストスコア"}</span>
          </div>
          {visibleEntries.map((e) => {
            const isMe = data.me?.userId === e.userId;
            // 1〜3位は行全体にメダル色を付け、自分の行は枠線 + 濃い背景で強調する。
            const rowTint = isMe
              ? "bg-accent/15 -mx-2 px-2 rounded-xl ring-1 ring-accent/60"
              : e.rank === 1
                ? "bg-amber-400/10 -mx-2 px-2 rounded-xl"
                : e.rank === 2
                  ? "bg-slate-300/10 -mx-2 px-2 rounded-xl"
                  : e.rank === 3
                    ? "bg-amber-700/15 -mx-2 px-2 rounded-xl"
                    : "";
            return (
              <Link
                key={e.userId}
                href={`/profile/${encodeURIComponent(e.username)}`}
                className={`flex items-center gap-3 py-2.5 ${rowTint}`}
              >
                {rankBadge(e.rank)}
                <Avatar entry={e} />
                <span className="min-w-0 flex-1">
                  <span className="block text-[15px] font-bold truncate leading-snug">
                    {e.displayName}
                    {isMe && <span className="ml-1.5 text-[11px] font-bold px-1.5 py-0.5 rounded-full bg-accent/20 text-accent">あなた</span>}
                    {e.rank === 1 && <Crown size={14} className="inline ml-1.5 text-amber-400" />}
                    <span className="ml-1.5 align-middle"><TierBadge tier={tierOf(game, e)} /></span>
                  </span>
                  <span className="block text-xs text-muted truncate">@{e.username}</span>
                </span>
                {versus ? (
                  <span className="text-right shrink-0">
                    <span className="block text-base font-black tabular-nums">{e.wins}勝</span>
                    <span className="block text-xs text-muted tabular-nums">
                      {e.wins + e.losses + e.draws}戦 ・ 勝率 {Math.round(e.winRate * 100)}%
                    </span>
                  </span>
                ) : (
                  <span className="text-right shrink-0">
                    <span className="block text-base font-black tabular-nums">{formatBestScore(game, e.bestScore)}</span>
                    <span className="block text-xs text-muted tabular-nums">{e.wins + e.losses + e.draws}戦</span>
                  </span>
                )}
              </Link>
            );
          })}
        </div>
      )}

      {/* ライバル行: 自分がトップ 20 圏外のとき、1 つ上の人 (API の rival)
          をリストの下に常時表示する。rival が無ければ出さない。 */}
      {data && data.me && data.me.rank > 20 && data.rival && (
        <div className="card">
          <p className="text-xs font-bold text-muted pb-2">ライバル ・ 1つ上の順位</p>
          <Link
            href={`/profile/${encodeURIComponent(data.rival.username)}`}
            className="flex items-center gap-3 py-2.5 bg-accent/10 -mx-2 px-2 rounded-xl ring-1 ring-accent/40"
          >
            {rankBadge(data.rival.rank)}
            <Avatar entry={data.rival} />
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] font-bold truncate leading-snug">
                {data.rival.displayName}
                <span className="ml-1.5 align-middle"><TierBadge tier={tierOf(game, data.rival)} /></span>
              </span>
              <span className="block text-xs text-muted truncate">@{data.rival.username}</span>
            </span>
            {versus ? (
              <span className="text-right shrink-0">
                <span className="block text-base font-black tabular-nums">{data.rival.wins}勝</span>
                <span className="block text-xs text-muted tabular-nums">
                  {data.rival.wins + data.rival.losses + data.rival.draws}戦 ・ 勝率 {Math.round(data.rival.winRate * 100)}%
                </span>
              </span>
            ) : (
              <span className="text-right shrink-0">
                <span className="block text-base font-black tabular-nums">{formatBestScore(game, data.rival.bestScore)}</span>
                <span className="block text-xs text-muted tabular-nums">{data.rival.wins + data.rival.losses + data.rival.draws}戦</span>
              </span>
            )}
          </Link>
          {myGap && <p className="pt-2 text-xs font-bold text-accent">{myGap}で{data.me.rank - 1}位に上がれるよ！</p>}
        </div>
      )}

      {/* 11〜20位は折りたたみ: 上位10件が一覧で読める長さに収める */}
      {data && data.entries.length > 10 && (
        <button
          type="button"
          onClick={() => setShowAll((v) => !v)}
          aria-expanded={showAll}
          className="w-full rounded-xl border border-app py-2.5 text-sm font-bold hover:border-accent active:scale-[0.98] transition-all"
        >
          {showAll ? "上位10件だけ表示する" : `11〜${data.entries.length}位を表示する（あと${data.entries.length - 10}件）`}
        </button>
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
