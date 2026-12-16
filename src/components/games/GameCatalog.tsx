"use client";
// ゲームハブの「遊ぶ」タブの中身。
// - 上: 今日のお題 + レベルのヒーロー帯 (1 タップで今日のゲームへ)
// - 検索 + カテゴリの絞り込み (対戦 / パズル / アクション / リズム / のんびり)
// - 「つづきから」(途中保存のあるゲーム)・旗艦ゲームの大型カード・ミニゲームの一覧
// - お気に入り (☆・並べ替え) は従来どおり。お気に入りは各セクションの先頭に来る
import { useMemo, useState } from "react";
import { CalendarCheck, ChevronDown, ChevronUp, Flame, Play, Search, Sparkles, Star, User, Users, Wifi, type LucideIcon } from "lucide-react";
import type { GameStats } from "@/lib/gameStats";
import { moveFavoriteId, sortByFavorites, toggleFavoriteId } from "@/lib/gameFavorites";
import { formatResumeAge, type ResumeSummary } from "@/lib/gameResume";
import { FighterSmashEmblem } from "./FighterKeyVisual";

export type CatalogCategory = "versus" | "puzzle" | "action" | "music" | "casual";
export type CatalogGame = {
  id: string;
  title: string;
  desc: string;
  players: string;
  solo: boolean;
  icon: LucideIcon;
  cat: CatalogCategory;
  /** カードの絵の左上 → 右下のグラデーション */
  grad: [string, string];
  flagship?: boolean;
  badge?: string;
};

export type CatalogExtra = { label: string; icon: LucideIcon; onClick: () => void };

const CATS: { id: "all" | CatalogCategory; label: string }[] = [
  { id: "all", label: "すべて" },
  { id: "versus", label: "対戦" },
  { id: "puzzle", label: "パズル" },
  { id: "action", label: "アクション" },
  { id: "music", label: "リズム" },
  { id: "casual", label: "のんびり" },
];

type Props = {
  games: CatalogGame[];
  stats: GameStats | null;
  level: { level: number; progress: number; current: number; next: number; title: string } | null;
  dailyId: string;
  dailyTitle: string;
  favoriteIds: string[];
  onFavorites: (next: string[]) => void;
  resumes: ResumeSummary[];
  resumableIds: string[];
  peek: (id: string) => string | null;
  extraFor: (id: string) => CatalogExtra | null;
  onOpen: (id: string) => void;
  onResume: (id: string) => void;
  onOpenStats: () => void;
};

function GameCard({
  g, size, stats, peek, favorite, favIndex, favCount, onFavorite, onMove, onOpen, extra, resumeLabel, onResume, isDaily,
}: {
  g: CatalogGame;
  size: "lg" | "sm";
  stats: GameStats | null;
  peek: string | null;
  favorite: boolean;
  favIndex: number;
  favCount: number;
  onFavorite: () => void;
  onMove: (dir: -1 | 1) => void;
  onOpen: () => void;
  extra: CatalogExtra | null;
  resumeLabel: string | null;
  onResume: () => void;
  isDaily: boolean;
}) {
  const rec = stats?.games[g.id as keyof GameStats["games"]];
  const played = rec && rec.played > 0 ? `${rec.played}戦 ${rec.wins}勝` : null;
  const Icon = g.icon;
  const ExtraIcon = extra?.icon;
  return (
    <div
      className="group relative flex h-full flex-col overflow-hidden rounded-2xl border border-white/10 bg-white/[0.04] transition-all duration-200 hover:-translate-y-1 hover:border-white/25 hover:shadow-[0_18px_40px_-14px_var(--gc)] focus-within:border-white/40"
      style={{ ["--gc" as string]: g.grad[0] }}
    >
      <button type="button" onClick={onOpen} className="flex flex-1 flex-col text-left outline-none" aria-label={`${g.title}を遊ぶ`}>
        <span
          className={`relative block w-full overflow-hidden ${size === "lg" ? "h-32 sm:h-36" : "h-20"}`}
          style={{ background: `linear-gradient(135deg, ${g.grad[0]}, ${g.grad[1]})` }}
          aria-hidden="true"
        >
          <span className="absolute inset-0 opacity-40" style={{ background: "radial-gradient(120% 90% at 85% 0%, rgba(255,255,255,0.55), transparent 55%)" }} />
          {g.id === "fighter" ? (
            <span className="absolute inset-0 flex items-center justify-center transition-transform duration-300 group-hover:scale-110">
              <FighterSmashEmblem size={size === "lg" ? 84 : 56} />
            </span>
          ) : (
            <Icon className="absolute -bottom-4 -right-3 text-white/25 transition-transform duration-300 group-hover:scale-110 group-hover:-rotate-6" size={size === "lg" ? 128 : 84} strokeWidth={1.5} />
          )}
          <span className={`absolute left-3 bottom-3 inline-flex items-center justify-center rounded-2xl bg-black/25 text-white shadow-lg ring-1 ring-white/30 backdrop-blur-sm ${size === "lg" ? "h-14 w-14" : "h-10 w-10"}`}>
            <Icon size={size === "lg" ? 30 : 22} />
          </span>
          <span className="absolute left-3 top-2.5 flex gap-1.5">
            {g.badge && <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-black tracking-wide text-slate-900">{g.badge}</span>}
            {isDaily && <span className="rounded-full bg-emerald-400 px-2 py-0.5 text-[10px] font-black text-emerald-950">今日のお題</span>}
          </span>
          <span className="absolute bottom-3 right-3 flex h-9 w-9 items-center justify-center rounded-full bg-white text-slate-900 opacity-0 shadow-lg transition-all duration-200 group-hover:opacity-100 group-focus-within:opacity-100 max-sm:opacity-100 sm:translate-y-1 sm:group-hover:translate-y-0">
            <Play size={16} fill="currentColor" />
          </span>
        </span>
        <span className="flex flex-1 flex-col gap-1 p-3">
          <span className={`${size === "lg" ? "text-lg" : "text-[15px]"} font-black leading-tight`}>{g.title}</span>
          <span className="inline-flex items-center gap-1 text-xs text-muted">
            {g.solo ? <User size={12} /> : <Users size={12} />}
            <span className="truncate">{g.players}</span>
          </span>
          <span className={`text-[13px] leading-snug text-muted ${size === "lg" ? "line-clamp-3" : "line-clamp-2"}`}>{g.desc}</span>
          {(played || peek) && (
            <span className="mt-auto flex flex-wrap items-center gap-x-2 pt-1 text-[11px] font-bold tabular-nums">
              {played && <span className="text-muted">{played}</span>}
              {peek && <span className="text-amber-400/90">🏆 {peek}</span>}
            </span>
          )}
        </span>
      </button>

      {(resumeLabel || extra) && (
        <div className="flex flex-wrap gap-1.5 px-3 pb-3">
          {resumeLabel && (
            <button type="button" onClick={onResume} className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-accent bg-accent/10 px-2 py-1.5 text-xs font-black transition-colors hover:bg-accent/20 active:scale-[0.98]">
              <Play size={13} /> {resumeLabel}
            </button>
          )}
          {extra && ExtraIcon && (
            <button type="button" onClick={extra.onClick} className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-white/15 bg-white/5 px-2 py-1.5 text-xs font-black transition-colors hover:bg-white/10 active:scale-[0.98]">
              <ExtraIcon size={13} /> {extra.label}
            </button>
          )}
        </div>
      )}

      <span className="absolute right-1.5 top-1.5 z-10 inline-flex items-center gap-0.5 rounded-full bg-black/35 p-0.5 backdrop-blur-sm">
        {favorite && (
          <>
            <button type="button" aria-label={`${g.title}を上へ`} title="上へ" disabled={favIndex === 0} onClick={() => onMove(-1)} className="rounded-full p-1 text-white/80 hover:bg-white/15 disabled:opacity-30 active:scale-90">
              <ChevronUp size={15} />
            </button>
            <button type="button" aria-label={`${g.title}を下へ`} title="下へ" disabled={favIndex === favCount - 1} onClick={() => onMove(1)} className="rounded-full p-1 text-white/80 hover:bg-white/15 disabled:opacity-30 active:scale-90">
              <ChevronDown size={15} />
            </button>
          </>
        )}
        <button
          type="button"
          aria-label={favorite ? `${g.title}のお気に入りを外す` : `${g.title}をお気に入りにする`}
          aria-pressed={favorite}
          title={favorite ? "お気に入りを外す" : "お気に入り"}
          onClick={onFavorite}
          className={`rounded-full p-1.5 transition-all active:scale-90 ${favorite ? "text-amber-300" : "text-white/80 hover:text-amber-300"}`}
        >
          <Star size={16} fill={favorite ? "currentColor" : "none"} />
        </button>
      </span>
    </div>
  );
}

export default function GameCatalog(p: Props) {
  const [cat, setCat] = useState<"all" | CatalogCategory>("all");
  const [query, setQuery] = useState("");

  const q = query.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      sortByFavorites(
        p.games.filter((g) => (cat === "all" || g.cat === cat) && (!q || `${g.title} ${g.desc} ${g.players}`.toLowerCase().includes(q))),
        p.favoriteIds,
      ) as CatalogGame[],
    [p.games, p.favoriteIds, cat, q],
  );
  const showSections = cat === "all" && !q;
  const flagships = showSections ? filtered.filter((g) => g.flagship) : [];
  const rest = showSections ? filtered.filter((g) => !g.flagship) : filtered;
  const resumeGames = showSections ? p.games.filter((g) => p.resumableIds.includes(g.id) && p.resumes.some((r) => r.gameId === g.id)) : [];
  const dailyGame = p.games.find((g) => g.id === p.dailyId);

  const card = (g: CatalogGame, size: "lg" | "sm") => {
    const resume = p.resumableIds.includes(g.id) ? p.resumes.find((r) => r.gameId === g.id) : undefined;
    const fi = p.favoriteIds.indexOf(g.id);
    return (
      <div key={g.id} className="game-pop h-full">
        <GameCard
          g={g}
          size={size}
          stats={p.stats}
          peek={p.peek(g.id)}
          favorite={fi >= 0}
          favIndex={fi}
          favCount={p.favoriteIds.length}
          onFavorite={() => p.onFavorites(toggleFavoriteId(p.favoriteIds, g.id))}
          onMove={(d) => p.onFavorites(moveFavoriteId(p.favoriteIds, g.id, d))}
          onOpen={() => p.onOpen(g.id)}
          extra={p.extraFor(g.id)}
          resumeLabel={resume ? `つづきから（${formatResumeAge(resume.savedAt)}）` : null}
          onResume={() => p.onResume(g.id)}
          isDaily={g.id === p.dailyId && !!p.stats && !p.stats.daily.done}
        />
      </div>
    );
  };

  return (
    <div className="space-y-5">
      {/* ヒーロー帯: 今日のお題 + レベル */}
      <div className={`grid gap-3 ${p.stats && p.level ? "md:grid-cols-[1.4fr_1fr]" : ""}`}>
        <button
          type="button"
          onClick={() => p.onOpen(p.dailyId)}
          className="group relative flex items-center gap-4 overflow-hidden rounded-2xl border border-white/10 p-4 text-left transition-all hover:-translate-y-0.5 hover:border-white/30"
          style={{ background: dailyGame ? `linear-gradient(120deg, ${dailyGame.grad[0]}cc, ${dailyGame.grad[1]})` : undefined }}
        >
          <span className="absolute inset-0 opacity-30" style={{ background: "radial-gradient(90% 120% at 100% 0%, rgba(255,255,255,0.6), transparent 60%)" }} aria-hidden="true" />
          <span className="relative flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-black/25 text-white ring-1 ring-white/30">
            <CalendarCheck size={28} />
          </span>
          <span className="relative min-w-0 flex-1 text-white">
            <span className="flex items-center gap-2 text-xs font-bold text-white/85">
              <Sparkles size={13} /> 今日のお題
              {p.stats && p.stats.daily.streak > 0 && (
                <span className="inline-flex items-center gap-0.5 rounded-full bg-black/25 px-2 py-0.5 text-[11px] text-orange-200">
                  <Flame size={11} /> {p.stats.daily.streak}日連続
                </span>
              )}
            </span>
            <span className="block truncate text-xl font-black">{p.dailyTitle}</span>
            <span className="block text-xs font-bold text-white/85">{p.stats?.daily.done ? "今日は達成済み。おつかれさま！" : "勝つかクリアで +50 XP"}</span>
          </span>
          <span className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white text-slate-900 transition-transform group-hover:scale-110">
            <Play size={18} fill="currentColor" />
          </span>
        </button>

        {p.stats && p.level && (
          <button type="button" onClick={p.onOpenStats} className="flex flex-col justify-center gap-2 rounded-2xl border border-white/10 bg-white/[0.04] p-4 text-left transition-colors hover:border-accent">
            <span className="flex items-baseline justify-between gap-2">
              <span className="text-xl font-black">Lv.{p.level.level}</span>
              <span className="text-xs font-bold text-muted">{p.level.title}</span>
            </span>
            <span className="h-2 w-full overflow-hidden rounded-full bg-black/25" role="progressbar" aria-valuenow={Math.round(p.level.progress * 100)} aria-valuemin={0} aria-valuemax={100}>
              <span className="block h-full rounded-full game-btn-primary transition-[width] duration-700 ease-out" style={{ width: `${Math.round(p.level.progress * 100)}%` }} />
            </span>
            <span className="text-[11px] tabular-nums text-muted">{p.level.current} / {p.level.next} XP ・ 戦績と実績を見る</span>
          </button>
        )}
      </div>

      {/* 検索 + カテゴリ */}
      <div className="space-y-2.5">
        <label className="relative block">
          <span className="sr-only">ゲームを検索</span>
          <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="ゲームを探す（例: パズル、2人、CPU）"
            className="w-full rounded-xl border border-white/10 bg-white/[0.04] py-2.5 pl-9 pr-3 text-sm outline-none transition-colors focus:border-white/40"
          />
        </label>
        <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1 [scrollbar-width:none]" role="tablist" aria-label="カテゴリ">
          {CATS.map((c) => {
            const n = c.id === "all" ? p.games.length : p.games.filter((g) => g.cat === c.id).length;
            if (n === 0) return null;
            return (
              <button
                key={c.id}
                type="button"
                role="tab"
                aria-selected={cat === c.id}
                onClick={() => setCat(c.id)}
                className={`shrink-0 rounded-full border px-3.5 py-1.5 text-sm font-bold transition-all active:scale-95 ${cat === c.id ? "game-btn-primary border-transparent" : "border-white/10 bg-white/[0.04] hover:border-white/30"}`}
              >
                {c.label} <span className={`text-xs tabular-nums ${cat === c.id ? "text-white/80" : "text-muted"}`}>{n}</span>
              </button>
            );
          })}
        </div>
      </div>

      {resumeGames.length > 0 && (
        <section aria-label="つづきから">
          <h3 className="mb-2 text-sm font-black text-muted">つづきから遊ぶ</h3>
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {resumeGames.map((g) => {
              const r = p.resumes.find((x) => x.gameId === g.id)!;
              const Icon = g.icon;
              return (
                <button key={g.id} type="button" onClick={() => p.onResume(g.id)} className="flex items-center gap-3 rounded-xl border border-white/10 bg-white/[0.04] p-2.5 text-left transition-all hover:-translate-y-0.5 hover:border-white/30">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-white" style={{ background: `linear-gradient(135deg, ${g.grad[0]}, ${g.grad[1]})` }}>
                    <Icon size={20} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-black">{g.title}</span>
                    <span className="block text-xs text-muted">{formatResumeAge(r.savedAt)}の続き</span>
                  </span>
                  <Play size={16} className="shrink-0 text-muted" />
                </button>
              );
            })}
          </div>
        </section>
      )}

      {flagships.length > 0 && (
        <section aria-label="おすすめの大型ゲーム">
          <h3 className="mb-2 text-sm font-black text-muted">じっくり遊ぶ</h3>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{flagships.map((g) => card(g, "lg"))}</div>
        </section>
      )}

      <section aria-label={showSections ? "ミニゲーム" : "ゲーム一覧"}>
        {showSections && <h3 className="mb-2 text-sm font-black text-muted">サクッと遊ぶ</h3>}
        {rest.length > 0 ? (
          <div className="grid grid-cols-1 gap-3 min-[520px]:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">{rest.map((g) => card(g, "sm"))}</div>
        ) : (
          <div className="rounded-2xl border border-dashed border-white/15 py-10 text-center text-sm text-muted">
            <Wifi size={22} className="mx-auto mb-2 opacity-40" />
            「{query}」に合うゲームが見つかりませんでした
            <div>
              <button type="button" onClick={() => { setQuery(""); setCat("all"); }} className="mt-3 rounded-lg border border-white/15 px-3 py-1.5 text-xs font-bold hover:bg-white/10">
                絞り込みを解除
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
