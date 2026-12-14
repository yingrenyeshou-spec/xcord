"use client";

// Wiki 編集者ランキング (Team C)。
// GET /api/wiki/editors?limit=20 を読み、上位 20 人の順位・編集回数・
// 追加文字数・スコアを表示する。順位は数字表示 (メダル絵文字は使わない)。
// 上位 3 人は行を目立たせ、自分の順位 (me) は上部カードにも出す。

import { useState } from "react";
import useSWR from "swr";
import Link from "next/link";
import { ArrowLeft, PenLine } from "lucide-react";
import Avatar from "@/components/Avatar";

const fetcher = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) {
    const data = await r.json().catch(() => ({}));
    throw new Error(data?.error || `読み込みに失敗しました (${r.status})`);
  }
  return r.json();
};

type EditorEntry = {
  user: { id: string; username: string; displayName: string; avatarUrl: string | null };
  edits: number;
  charsAdded: number;
  score: number;
  rank?: number;
};

type EditorsData = {
  editors: EditorEntry[];
  me?: (EditorEntry & { rank: number }) | null;
};

function rankBadge(rank: number) {
  // 1〜3 位は大きく・太くして一目で分かるようにする (数字表示のまま)。
  if (rank === 1)
    return (
      <span className="w-8 h-8 rounded-full bg-amber-400 text-black text-base font-black flex items-center justify-center shrink-0 ring-2 ring-amber-200/70">
        1
      </span>
    );
  if (rank === 2)
    return (
      <span className="w-8 h-8 rounded-full bg-slate-300 text-black text-base font-black flex items-center justify-center shrink-0">
        2
      </span>
    );
  if (rank === 3)
    return (
      <span className="w-8 h-8 rounded-full bg-amber-700 text-white text-base font-black flex items-center justify-center shrink-0">
        3
      </span>
    );
  return (
    <span className="w-8 h-8 rounded-full bg-black/20 text-base font-bold flex items-center justify-center shrink-0 tabular-nums">
      {rank}
    </span>
  );
}

function EditorRow({ entry, rank, isMe }: { entry: EditorEntry; rank: number; isMe: boolean }) {
  const rowTint = isMe
    ? "bg-accent/15 -mx-2 px-2 rounded-xl ring-1 ring-accent/60"
    : rank === 1
      ? "bg-amber-400/10 -mx-2 px-2 rounded-xl"
      : rank === 2
        ? "bg-slate-300/10 -mx-2 px-2 rounded-xl"
        : rank === 3
          ? "bg-amber-700/15 -mx-2 px-2 rounded-xl"
          : "";
  return (
    <Link href={`/profile/${encodeURIComponent(entry.user.username)}`} className={`flex items-center gap-3 py-2.5 ${rowTint}`}>
      {rankBadge(rank)}
      <Avatar src={entry.user.avatarUrl} name={entry.user.displayName} size={32} />
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-bold truncate leading-snug">
          {entry.user.displayName}
          {isMe && (
            <span className="ml-1.5 text-[11px] font-bold px-1.5 py-0.5 rounded-full badge-you">あなた</span>
          )}
        </span>
        <span className="block text-xs text-muted truncate">
          @{entry.user.username} ・ {entry.edits.toLocaleString()}回編集 ・ {entry.charsAdded.toLocaleString()}文字追加
        </span>
      </span>
      <span className="text-right shrink-0">
        <span className="block text-lg font-black tabular-nums">{entry.score.toLocaleString()}</span>
        <span className="block text-[11px] text-muted">スコア</span>
      </span>
    </Link>
  );
}

export default function WikiEditorsPage() {
  const [showAll, setShowAll] = useState(false);
  const { data, error, isLoading, mutate } = useSWR<EditorsData>("/api/wiki/editors?limit=20", fetcher, {
    keepPreviousData: true,
  });
  const editors = data?.editors ?? [];
  const me = data?.me ?? null;
  // me.rank が無い API でも一覧内から順位を拾えるようフォールバックする。
  const meRank =
    me?.rank ?? (me ? editors.findIndex((e) => e.user.id === me.user.id) + 1 || undefined : undefined);
  const visibleEditors = showAll ? editors : editors.slice(0, 10);

  return (
    <div className="flex-1 min-h-0 w-full overflow-y-auto"><div className="mx-auto max-w-2xl px-4 py-4 space-y-4">
      <div>
        <Link href="/wiki" className="inline-flex items-center gap-1 text-sm text-muted hover:text-primary">
          <ArrowLeft size={15} />
          Wiki一覧
        </Link>
        <h1 className="text-xl font-bold flex items-center gap-2 mt-1">
          <PenLine size={20} className="text-accent" />
          編集者ランキング
        </h1>
        <p className="mt-1 text-xs text-muted">スコア ＝ 追加した文字数 ＋ 50 × 編集回数</p>
      </div>

      {me && meRank !== undefined && (
        <div className="card sticky top-2 z-10 py-2" style={{ borderColor: "var(--accent)" }}>
          <div className="flex items-center gap-2.5">
            <span className="text-lg font-black tabular-nums text-accent whitespace-nowrap">{meRank}位</span>
            <Avatar src={me.user.avatarUrl} name={me.user.displayName} size={32} />
            <span className="min-w-0 flex-1 truncate text-sm font-bold">
              {me.user.displayName}
              <span className="ml-1.5 text-[11px] font-bold px-1.5 py-0.5 rounded-full badge-you">あなた</span>
            </span>
            <span className="text-right shrink-0">
              <span className="block text-lg font-black tabular-nums">{me.score.toLocaleString()}</span>
              <span className="block text-[11px] text-muted tabular-nums">
                {me.edits.toLocaleString()}回編集
              </span>
            </span>
          </div>
        </div>
      )}

      {isLoading && <div className="py-16 text-center text-sm text-muted animate-pulse">読み込み中…</div>}
      {error && (
        <div className="card text-sm text-error flex items-center justify-between gap-3">
          <span>ランキングを読み込めませんでした。しばらくしてからもう一度お試しください。</span>
          <button
            type="button"
            onClick={() => void mutate()}
            className="shrink-0 rounded-full border border-app bg-white/5 px-3 py-1.5 text-xs font-bold text-primary hover:border-accent"
          >
            もう一度試す
          </button>
        </div>
      )}

      {data && editors.length === 0 && (
        <div className="card text-center py-16 text-sm text-muted">
          まだ編集者がいません。Wikiの記事を編集すると、ここにランキングが表示されます。
        </div>
      )}

      {data && editors.length > 0 && (
        <div className="card divide-y divide-[var(--border-color)]">
          <div className="flex items-center gap-3 pb-2 text-xs font-bold text-muted">
            <span className="w-8 text-center shrink-0">順位</span>
            <span className="w-8 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1">編集者</span>
            <span className="text-right shrink-0">スコア</span>
          </div>
          {visibleEditors.map((e, i) => (
            <EditorRow key={e.user.id} entry={e} rank={i + 1} isMe={me?.user.id === e.user.id} />
          ))}
        </div>
      )}

      {data && editors.length > 10 && (
        <button
          type="button"
          onClick={() => setShowAll((v) => !v)}
          aria-expanded={showAll}
          className="w-full rounded-xl border border-app py-2.5 text-sm font-bold hover:border-accent active:scale-[0.98] transition-all"
        >
          {showAll ? "上位10件だけ表示する" : `11〜${editors.length}位を表示する（あと${editors.length - 10}件）`}
        </button>
      )}

      {data && !me && (
        <p className="text-xs text-muted">あなたの記録はまだありません。Wikiの記事を編集すると、ここにあなたの順位が表示されます。</p>
      )}
      </div>
    </div>
  );
}
