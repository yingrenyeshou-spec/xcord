"use client";

import { useMemo, useState } from "react";
import useSWR from "swr";
import Link from "next/link";
import { Check, Copy, Flame, Hash, Newspaper, PenLine, Search, Swords, Users, Video, MessageSquare, type LucideIcon } from "lucide-react";
import PostCard from "@/components/PostCard";

// ゲームまとめ。DB を増やさず、既存の「ハッシュタグ付き投稿」をカテゴリ別に集めて表示する。
// 誰でも #ゲーム攻略 などのタグを付けて投稿すれば、ここに自動でまとまる (まとめサイトの記事一覧のように使える)。
// - カテゴリ: 攻略 / 情報・ニュース / 募集 / 感想・レビュー / 動画・クリップ
// - 任意のゲーム名タグ (#マイクラ など) でも絞り込める
// - 人気順 (いいね+返信) / 新着順の切り替え (取得済み 50 件の範囲で並べ替え)

const fetcher = async (url: string) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};

type Category = { tag: string; label: string; desc: string; icon: LucideIcon };

const CATEGORIES: Category[] = [
  { tag: "ゲーム攻略", label: "攻略・テクニック", desc: "コツ・小技・ボス攻略・ビルド紹介", icon: Swords },
  { tag: "ゲーム情報", label: "情報・ニュース", desc: "アップデート・セール・新作情報", icon: Newspaper },
  { tag: "ゲーム募集", label: "メンバー募集", desc: "一緒に遊ぶ仲間・フレンド募集", icon: Users },
  { tag: "ゲーム感想", label: "感想・レビュー", desc: "遊んだ感想・おすすめ・レビュー", icon: MessageSquare },
  { tag: "ゲーム動画", label: "動画・クリップ", desc: "プレイ動画・名シーン・スクショ", icon: Video },
];

type Sort = "new" | "hot";

function popularity(p: any): number {
  // reactions は {emoji, count, reacted}[] に集計されている (旧形式の配列長もフォールバック)
  const reactions = Array.isArray(p?.reactions)
    ? p.reactions.reduce((sum: number, r: any) => sum + (typeof r?.count === "number" ? r.count : 1), 0)
    : 0;
  const replies = Number(p?._count?.replies ?? 0) || 0;
  const reposts = Number(p?._count?.reposts ?? 0) || 0;
  return reactions * 2 + replies * 2 + reposts * 3;
}

/** 入力から安全なタグ文字列を作る (先頭の # と記号・空白を除去、最大 30 文字)。 */
function sanitizeTag(input: string): string {
  return input
    .replace(/^#+/, "")
    .replace(/[^\p{L}\p{N}_]/gu, "")
    .slice(0, 30);
}

export default function GameMatome() {
  const [tag, setTag] = useState(CATEGORIES[0].tag);
  const [sort, setSort] = useState<Sort>("new");
  const [custom, setCustom] = useState("");
  const [copied, setCopied] = useState(false);

  const { data: posts, error, isLoading, mutate } = useSWR<any[]>(
    tag ? `/api/posts?scope=hashtag&tag=${encodeURIComponent(tag)}` : null,
    fetcher,
    { revalidateOnFocus: false, dedupingInterval: 15000 },
  );
  // 話題のタグはページを開いたときの 1 回だけ取得 (重くしない)
  const { data: trending } = useSWR<{ trending: { tag: string; postCount: number }[] }>(
    "/api/trending/hashtags?limit=12",
    fetcher,
    { revalidateOnFocus: false, revalidateIfStale: false, dedupingInterval: 60000 },
  );

  // 2026-11-22 2341 #12: ハッシュタグ API は {items, ...} を返す。
  // 旧形式 (配列) が返ってきた場合も読めるよう両対応する。
  const list = useMemo(() => {
    const arr: any[] = Array.isArray(posts) ? posts : (((posts as any)?.items ?? []) as any[]);
    if (sort === "new") return arr;
    return [...arr].sort((a, b) => popularity(b) - popularity(a));
  }, [posts, sort]);

  const activeCategory = CATEGORIES.find((c) => c.tag === tag);

  const applyCustom = () => {
    const t = sanitizeTag(custom);
    if (t) {
      setTag(t);
      setCustom("");
    }
  };

  const copyTag = async () => {
    try {
      await navigator.clipboard.writeText(`#${tag} `);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      /* クリップボードが使えない環境では何もしない */
    }
  };

  const trendingTags = (trending?.trending ?? []).filter((t) => t && typeof t.tag === "string");

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">
        ゲームのタグが付いた投稿をカテゴリ別に集めています。投稿に <span className="font-bold">#ゲーム攻略</span> のようなタグを付けると、ここに載ります。
      </p>

      {/* カテゴリ */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {CATEGORIES.map((c) => (
          <button
            key={c.tag}
            type="button"
            onClick={() => setTag(c.tag)}
            aria-pressed={tag === c.tag}
            className={`card text-left flex items-center gap-3 py-3 press-scale transition-colors ${
              tag === c.tag ? "border-accent" : "hover:border-accent"
            }`}
          >
            <span className="w-10 h-10 rounded-xl bg-accent/15 flex items-center justify-center shrink-0">
              <c.icon size={20} className="accent" />
            </span>
            <span className="min-w-0">
              <span className="block font-bold text-sm">{c.label}</span>
              <span className="block text-xs text-muted truncate">{c.desc}</span>
            </span>
          </button>
        ))}
      </div>

      {/* ゲーム名・任意タグで絞り込み */}
      <div className="flex gap-2">
        <div className="relative flex-1">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
          <input
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) applyCustom();
            }}
            maxLength={31}
            placeholder="ゲーム名などのタグで探す (例: マイクラ)"
            className="input w-full pl-9"
            aria-label="タグで探す"
          />
        </div>
        <button type="button" onClick={applyCustom} disabled={!sanitizeTag(custom)} className="btn px-4 disabled:opacity-50">
          探す
        </button>
      </div>

      {/* 話題のタグ */}
      {trendingTags.length > 0 && (
        <div>
          <div className="text-xs text-muted mb-1.5 inline-flex items-center gap-1">
            <Flame size={13} /> いま話題のタグ
          </div>
          <div className="flex flex-wrap gap-1.5">
            {trendingTags.map((t) => (
              <button
                key={t.tag}
                type="button"
                onClick={() => setTag(t.tag)}
                className={`px-2.5 py-1 rounded-full text-xs border border-app hover:border-accent transition-colors ${
                  tag === t.tag ? "bg-accent/15 border-accent" : ""
                }`}
              >
                #{t.tag}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* 見出し + 並び替え */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="min-w-0">
          <h3 className="font-bold inline-flex items-center gap-1">
            <Hash size={16} className="accent" />
            {tag}
          </h3>
          <p className="text-xs text-muted">
            {activeCategory ? activeCategory.desc : "このタグが付いた投稿"}
            {Array.isArray(posts) ? ` ・ ${posts.length} 件` : ""}
          </p>
        </div>
        <div className="flex gap-1.5" role="group" aria-label="並び替え">
          {(
            [
              ["new", "新着"],
              ["hot", "人気"],
            ] as [Sort, string][]
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setSort(id)}
              aria-pressed={sort === id}
              className={`px-3 py-1 rounded-full text-xs font-bold border border-app ${sort === id ? "bg-accent/15 border-accent" : "hover:border-accent"}`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* 投稿一覧 */}
      {isLoading && (
        <div className="space-y-3" aria-busy="true">
          {[0, 1, 2].map((i) => (
            <div key={i} className="card h-24 animate-pulse opacity-60" />
          ))}
        </div>
      )}

      {!isLoading && error && (
        <div className="card text-center space-y-2 py-6">
          <p className="text-sm">読み込めませんでした。</p>
          <button type="button" onClick={() => mutate()} className="btn-ghost border border-app text-sm">
            もう一度読み込む
          </button>
        </div>
      )}

      {!isLoading && !error && list.length === 0 && (
        <div className="card text-center space-y-3 py-8">
          <p className="text-sm font-bold">まだ「#{tag}」の投稿がありません</p>
          <p className="text-xs text-muted">最初の 1 件を投稿して、まとめを始めよう。</p>
          <div className="flex items-center justify-center gap-2 flex-wrap">
            <button type="button" onClick={copyTag} className="btn-ghost border border-app text-sm inline-flex items-center gap-1.5">
              {copied ? <Check size={15} /> : <Copy size={15} />} {copied ? "コピーしました" : `#${tag} をコピー`}
            </button>
            <Link href="/home" className="btn text-sm inline-flex items-center gap-1.5">
              <PenLine size={15} /> 投稿しに行く
            </Link>
          </div>
        </div>
      )}

      {!isLoading && !error && list.length > 0 && (
        <div className="space-y-3">
          {list.map((p, i) => (
            <PostCard key={p.id} post={p} onDelete={() => mutate()} index={i} />
          ))}
          <div className="flex items-center justify-center gap-2 pt-2">
            <button type="button" onClick={copyTag} className="btn-ghost border border-app text-xs inline-flex items-center gap-1.5">
              {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? "コピーしました" : `#${tag} をコピーして投稿に使う`}
            </button>
            <Link href={`/explore/tag/${encodeURIComponent(tag)}`} className="text-xs text-muted hover:text-primary underline">
              タグのページを開く
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
