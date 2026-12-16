"use client";

// 全体ランキング (サーバー保存の戦績から集計)。
// - 対戦ゲーム: 勝利数順 (同数は勝率)。3 戦未満は載らない
// - ソロゲーム: ベストスコア順 (タイム系は最速が 1 位)
// 期間は「今週 / すべて」を切り替えられる。

import { useEffect, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import Link from "next/link";
import { Crown, Gem, Medal, Star, Trophy, Users } from "lucide-react";
import { GAME_KEYS, GAME_LABELS, LOCAL_ONLY_GAMES, LEADERBOARD_JUMP_STORAGE_KEY, MINESWEEPER_DIFFICULTIES, MINESWEEPER_DIFFICULTY_LABELS, RESULT_SYNCED_EVENT, flushGameResultQueue, isMinesweeperDifficulty, loadStats, type GameKey, type MinesweeperDifficulty } from "@/lib/gameStats";
import { detectRankUp, loadPrevRanks, rankStorageKey, watchLeaderboardRank } from "@/lib/rankWatch";
import { scoreGapText, tierForGame, tierScaleText, TIERS, TIER_ICONS, type TierInfo } from "@/lib/rankTiers";
import {isAllowedPostImageUrl, optimizedAvatarUrl} from "@/lib/imagekitUrl";
import { EmptyTrophy } from "./CraftBits";

const fetcher = async (url: string) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};

const VERSUS_GAMES: GameKey[] = ["tictactoe", "connectfour", "reversi", "fighter", "tabletennis", "rhythm-versus"];
/** 対戦ランキングに載るための最低戦数。API (leaderboard/route.ts の
 * MIN_GAMES_FOR_VERSUS) と同じ値にすること。UI 側は「あとN戦」の表示に使う。 */
const MIN_GAMES_FOR_VERSUS = 3;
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
  /** 今週シーズン { id, label, endsAt }。週は JST 月曜 0:00 始まり。
   * 未実装の古い API では undefined。 */
  season?: { id: string; label: string; endsAt: string } | null;
  /** API が返す先週の上位 3 件 (1〜3 位)。配列。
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

/** スコア列の見出し (ゲームごとに何の数値か分かる名前にする)。
 * 2048 は「ベストスコア」だと何の数値か分からないため「合計スコア」。 */
function scoreLabel(game: GameKey, versus: boolean): string {
  if (versus) return "勝利数";
  if (game === "rhythm") return "最高精度";
  if (TIME_GAMES.includes(game)) return "最速タイム";
  if (game === "clicker") return "累計コイン";
  if (game === "game2048") return "合計スコア";
  return "ベストスコア";
}

/** 何の順に並んでいるかを一文で説明する。2048 はタイルを合体して稼いだ
 * 合計点 (大きいタイル1枚の数字ではない) であることを明記する。 */
function criterionText(game: GameKey, versus: boolean): string {
  if (versus) return "勝利数の順（同じ勝利数なら勝率の順）・3戦以上が対象";
  if (game === "game2048") return "タイルを合体して稼いだ合計点の順（大きいタイル1枚の数字じゃないよ）";
  if (game === "rhythm") return "一番よかった1曲の精度の順";
  if (game === "clicker") return "累計で稼いだコインの順";
  if (TIME_GAMES.includes(game)) return "一番速くクリアしたタイムの順";
  return "ベストスコアの順";
}

function rankBadge(rank: number) {
  // 1〜3位は大きく・太くして一目で分かるようにする (4位以下も 28px→32px に拡大)。
  if (rank === 1) return <span className="w-8 h-8 rounded-full bg-amber-400 text-black text-base font-black flex items-center justify-center shrink-0 ring-2 ring-amber-200/70">1</span>;
  if (rank === 2) return <span className="w-8 h-8 rounded-full bg-slate-300 text-black text-base font-black flex items-center justify-center shrink-0">2</span>;
  if (rank === 3) return <span className="w-8 h-8 rounded-full bg-amber-700 text-white text-base font-black flex items-center justify-center shrink-0">3</span>;
  return <span className="w-8 h-8 rounded-full bg-black/20 text-base font-bold flex items-center justify-center shrink-0 tabular-nums">{rank}</span>;
}

function Avatar({ entry }: { entry: Entry }) {
  // 2026-12-07 blitz 1741 #6: 許可外ホストのアバターを素通しで描画して
  // いた (共通 <Avatar> は描画時に弾く)。API 側でも弾くが、表示側でも
  // 同じチェックを通し、許可外は頭文字表示にする。
  if (entry.avatarUrl && isAllowedPostImageUrl(entry.avatarUrl)) {
    return <img loading="lazy" src={optimizedAvatarUrl(entry.avatarUrl, 64)} alt="" className="w-8 h-8 rounded-full object-cover shrink-0" />;
  }
  return (
    <span className="w-8 h-8 rounded-full bg-accent/20 text-accent font-bold flex items-center justify-center shrink-0">
      {(entry.displayName || entry.username || "?").slice(0, 1)}
    </span>
  );
}

/** 今週シーズンの見出しと残り時間。endsAt (ISO) から 1 分ごとに数え直す。 */
function SeasonLine({ season }: { season: LeaderboardData["season"] }) {
  const [remaining, setRemaining] = useState<string | null>(null);
  useEffect(() => {
    if (!season?.endsAt) return;
    const tick = () => {
      const ms = new Date(season.endsAt).getTime() - Date.now();
      if (!Number.isFinite(ms)) return;
      if (ms <= 0) {
        setRemaining("まもなく切り替わります");
        return;
      }
      const d = Math.floor(ms / 86400000);
      const h = Math.floor((ms % 86400000) / 3600000);
      const m = Math.floor((ms % 3600000) / 60000);
      setRemaining(d > 0 ? `残り${d}日${h}時間` : h > 0 ? `残り${h}時間${m}分` : `残り${m}分`);
    };
    tick();
    const id = setInterval(tick, 60_000);
    return () => clearInterval(id);
  }, [season?.endsAt]);
  if (!season) return null;
  return (
    <div className="flex items-center gap-2 flex-wrap rounded-xl border border-app px-3 py-2">
      <span className="text-xs font-black text-accent whitespace-nowrap">{season.label}</span>
      <span className="text-xs text-muted">今週のランキング</span>
      <span className="flex-1" />
      {remaining && (
        <span className="text-xs font-bold tabular-nums whitespace-nowrap">{remaining}</span>
      )}
    </div>
  );
}

/** 先週からの順位変動バッジ。prevRank が null なら「先週は圏外」= NEW。 */
function RankDelta({ prevRank, myRank }: { prevRank: number | null | undefined; myRank: number }) {
  if (prevRank === null || prevRank === undefined) {
    return (
      <span className="rounded-full bg-accent/20 px-1.5 py-0.5 text-[10px] font-black text-accent" title="先週はランキング圏外でした">
        NEW
      </span>
    );
  }
  const diff = prevRank - myRank;
  if (diff === 0) {
    return <span className="text-[11px] font-bold text-muted" title={`先週も${prevRank}位`}>→ 変わらず</span>;
  }
  return diff > 0 ? (
    <span className="text-[11px] font-black text-emerald-400" title={`先週は${prevRank}位`}>↑{diff}</span>
  ) : (
    <span className="text-[11px] font-black text-red-400" title={`先週は${prevRank}位`}>↓{Math.abs(diff)}</span>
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
  // 順位アップのお祝い演出 (前回より順位が上がっていたら 1 回だけ)。
  const [rankUp, setRankUp] = useState(false);
  const activeGameBtnRef = useRef<HTMLButtonElement | null>(null);
  // 2026-12-06 日次 #22: keepPreviousData を付け、ゲーム/期間の切替時に
  // 前の一覧を残す (既定ではキー変更時に data が undefined になり
  // 「読み込み中…」で一覧全体が消える)。
  const { data, error, isLoading, mutate } = useSWR<LeaderboardData>(
    `/api/games/leaderboard?game=${game}&period=${period}${game === "minesweeper" ? `&difficulty=${difficulty}` : ""}${friendsOnly ? "&friends=1" : ""}`,
    fetcher,
    // 2026-12-15: ベスト更新直後に開いても古い順位が出ないよう、キャッシュを
    // 使わず毎回取り直す (表示中も 30 秒ごとに更新)。
    { keepPreviousData: true, dedupingInterval: 0, revalidateOnMount: true, revalidateOnFocus: true, refreshInterval: 30_000 },
  );
  const versus = VERSUS_GAMES.includes(game);
  // 未送信キュー (送信失敗したベスト等) を先に送ってから取り直す。
  // 送信成功イベントでも再取得し、更新したベストがすぐ順位に反映される。
  useEffect(() => {
    void flushGameResultQueue().then(() => mutate());
    const onSynced = () => void mutate();
    window.addEventListener(RESULT_SYNCED_EVENT, onSynced);
    return () => window.removeEventListener(RESULT_SYNCED_EVENT, onSynced);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // この端末での自分の対戦数 (ローカル戦績)。API は 3 戦未満の自分を
  // me=null で返すため、サーバー側の戦数はここからは分からない。
  // 通算 (period=all) で 1〜2 戦のときだけ「あとN戦」を出す。0 戦・
  // 今週表示・他端末での対戦は exact な N が分からないので出さない。
  const localPlayed = useMemo(() => {
    try {
      return loadStats().games[game]?.played ?? 0;
    } catch {
      return 0;
    }
  }, [game]);
  const versusGamesToRank =
    versus && period === "all" && localPlayed > 0 && localPlayed < MIN_GAMES_FOR_VERSUS
      ? MIN_GAMES_FOR_VERSUS - localPlayed
      : null;
  const visibleEntries = showAll ? (data?.entries ?? []) : (data?.entries ?? []).slice(0, 10);
  // 自分の 1 つ上の順位の人 (自分のカードの「あと○で○位」用)。
  // 20 位以下だと entries (上位 20 件) にはいないため、API が返す
  // data.rival (me.rank − 1 位) をフォールバックにする。rival が無ければ出ない。
  const aboveMe = data?.me
    ? (data.entries.find((e) => e.rank === data.me!.rank - 1) ??
      (data.me.rank > 20 && data.rival?.rank === data.me.rank - 1 ? data.rival : null))
    : null;
  const myGap = data?.me && aboveMe
    ? scoreGapText(game, versus ? data.me.wins : data.me.bestScore, versus ? aboveMe.wins : aboveMe.bestScore)
    : null;
  const myTier = data?.me ? tierOf(game, data.me) : null;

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

  return (
    <div className="space-y-4">
      {/* ゲーム切り替え */}
      <div className="flex gap-2 overflow-x-auto overscroll-x-contain pb-1 -mx-1 px-1">
        {GAME_KEYS.filter((k) => !LOCAL_ONLY_GAMES.includes(k)).map((k) => (
          <button
            key={k}
            type="button"
            ref={game === k ? activeGameBtnRef : undefined}
            onClick={() => setGame(k)}
            aria-pressed={game === k}
            className={`px-3 py-1.5 rounded-full text-sm font-bold whitespace-nowrap border transition-colors ${
              game === k ? "bg-accent/25 border-accent ring-1 ring-accent/60" : "border-app hover:border-accent"
            }`}
          >
            {GAME_LABELS[k]}
          </button>
        ))}
      </div>

      {/* ランク凡例: 6つのランクを色＋アイコン＋文字で並べ、上がる目安も書く。
          色だけでは分からない (2026-11-27 ユーザー指摘) ため、文字でも分かるようにする。 */}
      {tierScaleText(game) !== "" && (
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-xs font-bold text-muted shrink-0">ランク：</span>
          {TIERS.map((t) => (
            <TierBadge key={t.id} tier={t} />
          ))}
          <span className="text-xs text-muted">{tierScaleText(game)}</span>
        </div>
      )}

      {/* シーズン (JST 月曜始まり)。いつ切り替わるかが分かるようにする。 */}
      <SeasonLine season={data?.season} />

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
        {/* ランキングを見たあと、そのまま遊べる導線。ハッシュを変えると
            GamesHub の hashchange が拾って「遊ぶ」タブに切り替わる
            (LOCAL_ONLY_GAMES はランキングに載らないので出さない)。 */}
        <button
          type="button"
          onClick={() => {
            window.location.hash = game;
          }}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-sm font-bold border border-app hover:border-accent transition-colors"
        >
          {GAME_LABELS[game]}で遊ぶ
        </button>
        <span className="text-xs text-muted">
          {criterionText(game, versus)}
        </span>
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

      {/* 自分の順位カード (Team F 【2】: 行との重複を解消してスリムに。
          順位・名前・スコアの1行だけ。@ユーザー名・戦数・勝率の副行と
          「あなたの順位」見出し・前週比は出さない)。 */}
      {data?.me && (
        <div className={`card sticky top-2 z-10 py-2 ${rankUp ? "rank-up-celebrate" : ""}`} style={{ borderColor: "var(--accent)" }}>
          {/* 順位アップ時のお祝い: 軽い CSS アニメーション (キラッと光る + 跳ねる) を
              1 回だけ。重いアセット・外部ライブラリは使わない。 */}
          <style>{`@keyframes xcord-rankup-shine { 0% { box-shadow: 0 0 0 0 rgba(250,204,21,0.0); } 30% { box-shadow: 0 0 24px 4px rgba(250,204,21,0.55); } 100% { box-shadow: 0 0 0 0 rgba(250,204,21,0.0); } } @keyframes xcord-rankup-bounce { 0% { transform: translateY(0); } 30% { transform: translateY(-4px); } 60% { transform: translateY(0); } 100% { transform: translateY(0); } } .rank-up-celebrate { animation: xcord-rankup-shine 1.2s ease-out 1, xcord-rankup-bounce 0.9s ease-out 1; }`}</style>
          <div className="flex items-center gap-2.5">
            <span className="text-lg font-black tabular-nums text-accent whitespace-nowrap">{data.me.rank}位</span>
            <Avatar entry={data.me} />
            <span className="min-w-0 flex-1 truncate text-sm font-bold">
              {data.me.displayName}
              <span className="ml-1.5 text-[11px] font-bold px-1.5 py-0.5 rounded-full bg-accent/20 text-accent">あなた</span>
              {myTier && <span className="ml-1.5 align-middle"><TierBadge tier={myTier} /></span>}
            </span>
            <span className="text-right shrink-0">
              <span className="block text-lg font-black tabular-nums">
                {versus ? `${data.me.wins}勝` : formatBestScore(game, data.me.bestScore)}
              </span>
              {myGap && (
                <span className="block text-[11px] font-bold text-accent whitespace-nowrap">
                  {myGap}で{data.me.rank - 1}位
                </span>
              )}
              {data.prevWeek && (
                <span className="mt-0.5 flex items-center justify-end gap-1">
                  <RankDelta prevRank={data.prevWeek.rank} myRank={data.me.rank} />
                </span>
              )}
            </span>
          </div>
        </div>
      )}

      {isLoading && <div className="py-16 text-center text-sm text-muted animate-pulse">読み込み中…</div>}
      {error && (
        <div className="card text-sm text-red-400 flex items-center justify-between gap-3">
          <span>ランキングを読み込めませんでした。しばらくしてからもう一度お試しください。</span>
          {/* 2026-12-06 日次 #21: 再試行ボタンを付ける (従来はテキストだけで
              タブ切替まで再取得できなかった)。 */}
          <button
            type="button"
            onClick={() => void mutate()}
            className="shrink-0 rounded-full border border-app bg-white/5 px-3 py-1.5 text-xs font-bold text-primary hover:border-accent"
          >
            もう一度試す
          </button>
        </div>
      )}

      {data && data.entries.length === 0 && (
        <div className="card text-center">
          <EmptyTrophy gameLabel={GAME_LABELS[game]} />
          <p className="text-xs text-muted pb-4 -mt-6">
            {game === "minesweeper" && difficulty !== "all"
              ? `${MINESWEEPER_DIFFICULTY_LABELS[difficulty]}で遊ぶと、ここにランキングが表示されます。「全体」には全難易度の記録があります。`
              : versus && versusGamesToRank !== null
                ? `あと${versusGamesToRank}戦すると、ここにランキングが表示されます。`
                : versus
                  ? "対戦のランキングは3戦以上が対象です。このゲームで遊ぶと、ここにランキングが表示されます。"
                  : "このゲームで遊ぶと、ここにランキングが表示されます。"}
          </p>
        </div>
      )}

      {/* 自分の記録がまだランキングに無いときのヒント。以前は
          entries.length > 0 が条件で、誰も 3 戦していない空の対戦
          ランキングでは 1〜2 戦の人にも何も出なかったため、条件を外した。
          空カードと文言が重ならないよう、こちらは自分の順位側の文言にする。 */}
      {data && !data.me && (
        <p className="text-xs text-muted">
          {versus && versusGamesToRank !== null
            ? `あと${versusGamesToRank}戦するとランキングに載ります。対戦のランキングは3戦以上が対象です。`
            : versus
              ? "あと少し遊ぶと、ここにあなたの順位が表示されます。"
              : "あなたの記録はまだありません。このゲームで遊ぶと、ここにあなたの順位が表示されます。"}
        </p>
      )}

      {data && data.entries.length > 0 && (
        <div className="card divide-y divide-[var(--border-color)]">
          {/* 列見出し: 何の順に並んでいるか (順位 / プレイヤー / スコア) を明示する */}
          <div className="flex items-center gap-3 pb-2 text-xs font-bold text-muted">
            <span className="w-8 text-center shrink-0">順位</span>
            <span className="w-8 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1">プレイヤー</span>
            <span className="text-right shrink-0">{scoreLabel(game, versus)}</span>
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
                    {(e.rank <= 3 || isMe) && (
                      <span className="ml-1.5 align-middle"><TierBadge tier={tierOf(game, e)} /></span>
                    )}
                  </span>
                  {versus ? (
                    <span className="block text-xs text-muted tabular-nums">勝率 {Math.round(e.winRate * 100)}%</span>
                  ) : e.wins + e.losses + e.draws > 0 ? (
                    <span className="block text-xs text-muted tabular-nums">{e.wins + e.losses + e.draws}戦</span>
                  ) : null}
                </span>
                <span className="text-right shrink-0">
                  <span className="block text-lg font-black tabular-nums">
                    {versus ? `${e.wins}勝` : formatBestScore(game, e.bestScore)}
                  </span>
                </span>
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
              <span className="block text-[15px] font-bold truncate leading-snug">{data.rival.displayName}</span>
              {versus ? (
                <span className="block text-xs text-muted tabular-nums">勝率 {Math.round(data.rival.winRate * 100)}%</span>
              ) : data.rival.wins + data.rival.losses + data.rival.draws > 0 ? (
                <span className="block text-xs text-muted tabular-nums">{data.rival.wins + data.rival.losses + data.rival.draws}戦</span>
              ) : null}
            </span>
            <span className="text-right shrink-0">
              <span className="block text-lg font-black tabular-nums">
                {versus ? `${data.rival.wins}勝` : formatBestScore(game, data.rival.bestScore)}
              </span>
            </span>
          </Link>
          {myGap && <p className="pt-2 text-xs font-bold text-accent">{myGap}で{data.me.rank - 1}位に上がれるよ！</p>}
        </div>
      )}

      {/* 先週の王者 (API の prevWeekTop) と、先週の自分の順位。
          API は前週を別に集計しているのに画面に出しておらず、
          何のための集計か分からない状態だったため表示する。 */}
      {data && (data.prevWeekTop?.length ?? 0) > 0 && (
        <div className="card">
          <div className="flex items-center gap-2 pb-2">
            <Trophy size={14} className="text-amber-400 shrink-0" />
            <p className="text-xs font-bold text-muted">先週の王者</p>
            <span className="flex-1" />
            {data.prevWeek?.bestScore !== undefined && data.prevWeek !== null && (
              <span className="text-xs text-muted">
                先週のあなた：
                {data.prevWeek.rank ? `${data.prevWeek.rank}位` : "圏外"}
                {data.prevWeek.bestScore !== null && !versus ? `（${formatBestScore(game, data.prevWeek.bestScore)}）` : ""}
              </span>
            )}
          </div>
          <div className="divide-y divide-[var(--border-color)]">
            {data.prevWeekTop!.map((e) => (
              <Link
                key={e.userId}
                href={`/profile/${encodeURIComponent(e.username)}`}
                className="flex items-center gap-3 py-2"
              >
                {rankBadge(e.rank)}
                <Avatar entry={e} />
                <span className="min-w-0 flex-1">
                  <span className="block text-[15px] font-bold truncate leading-snug">
                    {e.displayName}
                    {e.rank === 1 && <Crown size={14} className="inline ml-1.5 text-amber-400" />}
                  </span>
                </span>
                <span className="text-right shrink-0 text-sm font-black tabular-nums">
                  {versus ? `${e.wins}勝` : formatBestScore(game, e.bestScore)}
                </span>
              </Link>
            ))}
          </div>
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
          : `ソロゲームのランキングはサーバーに送られた${scoreLabel(game, false)}から集計しています。`}
      </p>
    </div>
  );
}
