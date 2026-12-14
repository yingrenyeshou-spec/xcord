"use client";
import { useEffect, useState } from "react";
import useSWR from "swr";
import { Heart, Quote, Repeat2, X } from "lucide-react";
import Avatar from "@/components/Avatar";
import UserBadge from "@/components/UserBadge";
import { normalizeHandle } from "@/lib/displayName";
import { formatCount } from "@/lib/utils";
import Link from "next/link";

const fetcher = (url: string) => fetch(url).then((r) => r.json());
type Tab = "likes" | "reposts" | "quotes";

type Props = { postId: string; initialTab?: Tab; count: number; className?: string };

export default function PostEngagementDetails({ postId, initialTab = "likes", count, className = "" }: Props) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>(initialTab);
  const { data, isLoading } = useSWR(open ? `/api/posts/${postId}/engagements` : null, fetcher, { revalidateOnFocus: false });

  useEffect(() => { setTab(initialTab); }, [initialTab]);
  // 2026-12-13 日次 #22: offset ページングの追加分。開き直すたびに捨てる。
  const [extra, setExtra] = useState<Record<Tab, any[]>>({ likes: [], reposts: [], quotes: [] });
  const [loadingMore, setLoadingMore] = useState(false);
  // 2026-12-14 連続スイープ 1941 #16: ページングは表示件数ではなく
  // 「取得済みの生件数」で進める。従来は offset=表示件数 (dedup 後)
  // だったため、取得中に新規いいねが100件入ると次ページが全て重複に
  // なり、表示件数が増えず同じ offset を永久に叩き続けた。
  // rawFetched: タブごとの取得済み生件数 (null = 初回ページ分のみ)。
  // countsOverride / exhausted: loadMore 応答の最新件数と終端判定。
  const [rawFetched, setRawFetched] = useState<Record<Tab, number | null>>({ likes: null, reposts: null, quotes: null });
  const [countsOverride, setCountsOverride] = useState<Record<Tab, number | null>>({ likes: null, reposts: null, quotes: null });
  const [exhausted, setExhausted] = useState<Record<Tab, boolean>>({ likes: false, reposts: false, quotes: false });
  useEffect(() => {
    if (open) {
      setExtra({ likes: [], reposts: [], quotes: [] });
      setRawFetched({ likes: null, reposts: null, quotes: null });
      setCountsOverride({ likes: null, reposts: null, quotes: null });
      setExhausted({ likes: false, reposts: false, quotes: false });
    }
  }, [open, postId]);
  const users = [...((data?.[tab] || []) as any[]), ...extra[tab]];
  const total = countsOverride[tab] ?? data?.counts?.[tab] ?? users.length;
  const loadMore = async () => {
    if (loadingMore) return;
    // 初回ページ (data[tab]) の生件数から始め、以降は取得済み生件数。
    const offset = rawFetched[tab] ?? ((data?.[tab] || []) as any[]).length;
    setLoadingMore(true);
    try {
      const res = await fetch(`/api/posts/${postId}/engagements?offset=${offset}`);
      if (!res.ok) return;
      const d = await res.json().catch(() => null);
      if (!d) return;
      const rows = (d[tab] || []) as any[];
      // offset は現在のタブ基準のため、追加分は現在のタブだけ取り込む
      // (他タブは取得済み件数が違うと行を飛ばしてしまう)。
      setExtra((prev) => {
        const seen = new Set(users.map((u: any) => u.id));
        return { ...prev, [tab]: [...prev[tab], ...rows.filter((u: any) => !seen.has(u.id))] };
      });
      // 重複で表示が増えなくても生件数分だけ offset を進める。
      setRawFetched((prev) => ({ ...prev, [tab]: offset + rows.length }));
      if (typeof d.counts?.[tab] === "number") {
        setCountsOverride((prev) => ({ ...prev, [tab]: d.counts[tab] }));
        // 応答時点の全件を取り切ったら終端 (新規分は開き直しで出る)。
        if (rows.length === 0 || offset + rows.length >= d.counts[tab]) {
          setExhausted((prev) => ({ ...prev, [tab]: true }));
        }
      } else if (rows.length === 0) {
        setExhausted((prev) => ({ ...prev, [tab]: true }));
      }
    } catch { /* 失敗時は一覧をそのままにする */ } finally {
      setLoadingMore(false);
    }
  };

  return (
    <>
      <span
        role="button"
        tabIndex={0}
        className={`count-bump tabular-nums hover:underline underline-offset-2 cursor-pointer ${className}`}
        onClick={(e) => { e.stopPropagation(); setTab(initialTab); setOpen(true); }}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); setTab(initialTab); setOpen(true); } }}
        title={`${labelFor(initialTab)}したユーザーを見る`}
        aria-label={`${count}件の${labelFor(initialTab)}。ユーザー一覧を開く`}
      >
        {formatCount(count)}
      </span>
      {open && (
        <div className="fixed inset-0 z-[80] bg-black/60 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={() => setOpen(false)}>
          <div className="w-full sm:max-w-lg max-h-[78vh] bg-secondary border border-app rounded-t-2xl sm:rounded-2xl shadow-2xl overflow-hidden" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between px-4 py-3 border-b border-app">
              {/* B-C04: 見出しはタブに応じた具体的な文言にする。「エンゲージメント」は専門用語のため使わない。 */}
              <div className="font-bold">{tab === "likes" ? "いいねしたユーザー" : tab === "reposts" ? "リポストしたユーザー" : "引用したユーザー"}</div>
              <button type="button" className="text-muted hover:text-primary p-1.5 rounded-lg hover:bg-tertiary" onClick={() => setOpen(false)} aria-label="閉じる"><X size={18} /></button>
            </div>
            <div className="flex border-b border-app px-2">
              {/* 2026-11-20 19:41 #15: 一覧は 100 件で打ち切られるため、タブには
              サーバーが返す全体件数 (counts) を出す。従来は一覧の長さを件数にし、
              500件いいねの投稿が「100」と表示された。 */}
              <TabButton active={tab === "likes"} onClick={() => setTab("likes")} icon={<Heart size={15} />}>いいね {data ? `(${data.counts?.likes ?? data.likes?.length ?? 0})` : ""}</TabButton>
              <TabButton active={tab === "reposts"} onClick={() => setTab("reposts")} icon={<Repeat2 size={15} />}>リポスト {data ? `(${data.counts?.reposts ?? data.reposts?.length ?? 0})` : ""}</TabButton>
              <TabButton active={tab === "quotes"} onClick={() => setTab("quotes")} icon={<Quote size={15} />}>引用 {data ? `(${data.counts?.quotes ?? data.quotes?.length ?? 0})` : ""}</TabButton>
            </div>
            <div className="p-3 overflow-y-auto max-h-[60vh] space-y-1.5">
              {isLoading && <div className="py-10 text-center text-sm text-muted">読み込み中...</div>}
              {/* 2026-12-13 日次 #22: 100件超は「もっと見る」で offset 取得する
              (従来は100件で打ち切り、残りを見る手段が無かった)。 */}
              {!isLoading && data && !exhausted[tab] && users.length < total && (
                <div className="pb-1 text-center">
                  <button type="button" onClick={loadMore} disabled={loadingMore} className="text-xs text-muted hover:text-primary underline underline-offset-2 disabled:opacity-50">
                    {loadingMore ? "読み込み中..." : `もっと見る（${users.length} / ${total}）`}
                  </button>
                </div>
              )}
              {!isLoading && users.length === 0 && <div className="py-10 text-center text-sm text-muted">まだありません</div>}
              {!isLoading && users.map((u: any) => (
                // 2026-12-13 日次 #22: 行をプロフィールへのリンクにする
                // (従来は押せない素の行だった)。
                <Link key={`${tab}-${u.id}`} href={`/profile/${u.username}`} onClick={(e) => e.stopPropagation()} className="flex items-center gap-3 rounded-xl px-2 py-2 hover:bg-tertiary">
                  <Avatar src={u.avatarUrl} name={u.displayName} size={38} />
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold truncate inline-flex items-center gap-1">{u.displayName}<UserBadge isPrivate={u.isPrivate} isVerified={u.isVerified} isAdmin={u.isAdmin} size={12} /></div>
                    <div className="text-xs text-muted truncate">@{normalizeHandle(u.username)}</div>
                  </div>
                </Link>
              ))}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function TabButton({ active, onClick, children, icon }: any) {
  return <button type="button" onClick={(e) => { e.stopPropagation(); onClick(); }} className={`flex-1 px-3 py-2.5 text-sm font-semibold border-b-2 inline-flex items-center justify-center gap-1.5 ${active ? "border-[var(--accent)] text-primary" : "border-transparent text-muted hover:text-primary"}`}>{icon}{children}</button>;
}

function labelFor(tab: Tab) { return tab === "likes" ? "いいね" : tab === "reposts" ? "リポスト" : "引用ポスト"; }
