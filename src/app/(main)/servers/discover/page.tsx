"use client";
import useSWR from "swr";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import Link from "next/link";
import { Users, Hash, ArrowLeft, Plus, Search } from "lucide-react";
import CreateServerModal from "@/components/CreateServerModal";
import ExperiencePageHeader from "@/components/ExperiencePageHeader";
import { optimizedImageUrl, isAllowedPostImageUrl } from "@/lib/imagekitUrl";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

// Discordの「サーバーを探す」相当: 未参加の公開サーバー一覧 + 参加
// P2-4: 検索・並べ替え (新着/メンバー数)・ページングを追加。
// 参加に失敗した場合はサイレントにせず、画面にエラーを出す。
export default function DiscoverServersPage() {
  const router = useRouter();
  const [q, setQ] = useState("");
  // #38: 1文字ごとに SWR が発火しないよう 300ms デバウンスする
  // (ServerSearchModal.tsx と同じ方式)。
  const [debouncedQ, setDebouncedQ] = useState("");
  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQ(q), 300);
    return () => window.clearTimeout(t);
  }, [q]);
  const [sort, setSort] = useState<"newest" | "members">("newest");
  const [page, setPage] = useState(1);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [joiningId, setJoiningId] = useState<string | null>(null);
  const url = `/api/servers/discover?q=${encodeURIComponent(debouncedQ)}&sort=${sort}&page=${page}&limit=20`;
  const { data, mutate } = useSWR(url, fetcher);
  const servers = data?.servers ?? null;
  // #38: fetcher は res.ok を見ないため API が {error} を返すと servers は
  // 永遠に null。エラー時は読み込み中のままにせず表示する。
  const loadError = typeof data?.error === "string" ? data.error : null;
  const total = data?.total ?? 0;
  const hasMore = !!data?.hasMore;
  // P1-8: 作成モーダルは共通コンポーネントを使う (従来は「左のレールから作れます」の
  // 案内文だけで、ここから作成できなかった)。
  const [showCreate, setShowCreate] = useState(false);

  const join = async (id: string) => {
    setJoinError(null);
    setJoiningId(id);
    try {
      const res = await fetch(`/api/servers/${id}/join`, { method: "POST" });
      const body = await res.json().catch(() => ({}));
      if (res.ok) {
        router.push(`/servers/${id}`);
        return;
      }
      // P2-4: 従来は失敗時に何も表示されず、参加ボタンが無反応に見えた。
      setJoinError(body.error || `参加に失敗しました (${res.status})`);
    } catch {
      setJoinError("参加に失敗しました。ネットワークを確認してください。");
    } finally {
      setJoiningId(null);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto p-6 max-w-6xl mx-auto w-full">
      <ExperiencePageHeader
        eyebrow="FIND YOUR PEOPLE"
        title="サーバーを探す"
        description="興味のあるコミュニティに参加して、会話やイベントを楽しもう。"
        icon={<Users size={21} />}
      >
        <div className="flex items-center gap-2">
          <Link href="/home" className="xc-experience-hero__action">ホーム</Link>
          <button onClick={() => setShowCreate(true)} className="xc-experience-hero__action inline-flex items-center gap-2">
            <Plus size={15} />作成
          </button>
        </div>
      </ExperiencePageHeader>

      <div className="flex gap-2 mb-4">
        <div className="relative flex-1">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
          <input
            className="input w-full pl-9"
            placeholder="サーバー名や説明で検索…"
            value={q}
            onChange={(e) => { setQ(e.target.value); setPage(1); }}
          />
        </div>
        <select
          className="input"
          value={sort}
          onChange={(e) => { setSort(e.target.value as "newest" | "members"); setPage(1); }}
          aria-label="並べ替え"
        >
          <option value="newest">新着順</option>
          <option value="members">メンバー数順</option>
        </select>
      </div>

      {joinError && (
        <div className="mb-4 text-sm text-red-400 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">{joinError}</div>
      )}

      {loadError && (
        <div className="mb-4 text-sm text-red-400 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">サーバーの読み込みに失敗しました: {loadError}</div>
      )}

      {!servers && !loadError && <div className="text-muted">読み込み中...</div>}
      {servers?.length === 0 && <div className="text-muted">条件に合うサーバーがありません。</div>}
      {servers && servers.length > 0 && (
        <div className="text-sm text-muted mb-3">{total}件のサーバーが見つかりました</div>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        {servers?.map((s: any) => (
          <div key={s.id} className="card flex flex-col gap-2">
            {/* C-E1: 設定済みのバナー画像をカード上部に出す（無い場合は出さない）。 */}
            {s.bannerUrl && isAllowedPostImageUrl(s.bannerUrl) && (
              <div className="-mx-4 -mt-4 overflow-hidden rounded-t-lg">
                <img loading="lazy" src={optimizedImageUrl(s.bannerUrl, 640)} className="w-full h-24 object-cover" alt="" />
              </div>
            )}
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-2xl accent-bg flex items-center justify-center font-bold text-white shrink-0">
                {/* B1以前の任意ホストアイコンは描画せずイニシャルに落とす。 */}
                {s.iconUrl && isAllowedPostImageUrl(s.iconUrl) ? <img loading="lazy" src={optimizedImageUrl(s.iconUrl, 128)} className="w-full h-full rounded-2xl object-cover" alt="" /> : s.name.slice(0, 2).toUpperCase()}
              </div>
              <div className="flex-1 min-w-0">
                <div className="font-bold truncate">{s.name}</div>
                <div className="text-xs text-muted truncate">by @{s.owner?.username}</div>
              </div>
            </div>
            {s.description && <div className="text-sm text-muted line-clamp-2">{s.description}</div>}
            <div className="flex items-center gap-4 text-xs text-muted">
              <span className="flex items-center gap-1"><Users size={14} /> {s._count?.members ?? 0}人</span>
              <span className="flex items-center gap-1"><Hash size={14} /> {s._count?.channels ?? 0}チャンネル</span>
            </div>
            <button onClick={() => join(s.id)} disabled={joiningId === s.id} className="btn mt-1 disabled:opacity-50">
              {joiningId === s.id ? "参加中..." : "参加する"}
            </button>
          </div>
        ))}
      </div>
      {servers && (page > 1 || hasMore) && (
        <div className="flex items-center justify-between mt-6">
          <button onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1} className="btn disabled:opacity-50">← 前へ</button>
          <span className="text-sm text-muted">{page}ページ目</span>
          <button onClick={() => setPage((p) => p + 1)} disabled={!hasMore} className="btn disabled:opacity-50">次へ →</button>
        </div>
      )}
      {showCreate && (
        <CreateServerModal
          onClose={() => setShowCreate(false)}
          onCreated={async (data) => {
            await mutate();
            if (data?.id) router.push(`/servers/${data.id}`);
          }}
        />
      )}
    </div>
  );
}
