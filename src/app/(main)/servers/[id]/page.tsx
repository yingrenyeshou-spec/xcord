"use client";
import { useParams, useRouter } from "next/navigation";
import useSWR from "swr";
import Link from "next/link";
import { Hash, Volume2, Users, MessageSquare, ArrowRight, Lock } from "lucide-react";
import { usePresence } from "@/hooks/usePresence";
import { optimizedImageUrl } from "@/lib/imagekitUrl";
import Avatar from "@/components/Avatar";
import LoadingScreen from "@/components/LoadingScreen";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

// P1-8: サーバーTOPは「前回開いていたチャンネル」へ即リダイレクトするだけだったため、
// サーバーの概要(説明・人数・オンライン数) + チャンネル一覧 + メンバー一覧の
// ホーム画面にした。チャンネルを「開く」ボタンは従来のリダイレクト先選択
// (lastChannel → 先頭のテキストチャンネル → 先頭チャンネル) を再利用する。
// チャンネルが1つも無い場合はリダイレクト先が存在しないため、
// 自動リダイレクトはせず、チャンネル作成への案内を表示する
// (従来の「bare redirect」を「フォールバック」として残す意図はここで満たす:
//  チャンネルがある場合はボタン一発で従来と同じ場所へ遷移できる)。
export default function ServerHome() {
  const params = useParams();
  const router = useRouter();
  const serverId = params?.id as string;
  const { data: server } = useSWR(serverId ? `/api/servers/${serverId}` : null, fetcher);
  const { data: readStates } = useSWR("/api/read-states", fetcher);

  const memberIds = (server?.members || []).map((m: any) => m.user?.id).filter(Boolean);
  const onlineMap = usePresence(memberIds);
  const onlineCount = (server?.members || []).filter((m: any) => onlineMap[m.user?.id]).length;

  const channels = server?.channels || [];
  const categories = (server as any)?.categories || [];
  const uncategorized = channels.filter((c: any) => !c.categoryId);
  const unreadByChannel = new Map<string, number>(
    (readStates?.channels || []).filter((c: any) => !c.read).map((c: any) => [c.channelId, c.unreadCount])
  );
  const mentionsByChannel = new Map<string, number>();
  for (const m of readStates?.mentions || []) {
    if (m.read) continue;
    mentionsByChannel.set(m.channelId, (mentionsByChannel.get(m.channelId) || 0) + (m.count || 0));
  }

  const openChannel = () => {
    if (!channels.length) return;
    let target: any = null;
    try {
      const savedId = localStorage.getItem(`lastChannel:${server.id}`);
      if (savedId) target = channels.find((c: any) => c.id === savedId && c.type !== "voice") || null;
    } catch {}
    if (!target) target = channels.find((c: any) => c.type !== "voice") || channels[0];
    if (target) router.push(`/servers/${server.id}/channels/${target.id}`);
  };

  if (!server) return <LoadingScreen />;

  const membersSorted = [...(server.members || [])].sort(
    (a: any, b: any) => Number(!!onlineMap[b.user?.id]) - Number(!!onlineMap[a.user?.id])
  );

  const channelRow = (c: any) => {
    const unread = unreadByChannel.get(c.id) || 0;
    const mentions = mentionsByChannel.get(c.id) || 0;
    return (
      <Link key={c.id} href={`/servers/${server.id}/channels/${c.id}`}
        className="flex items-center gap-2 px-3 py-1.5 rounded hover:bg-tertiary/40 text-sm">
        {c.type === "voice" ? <Volume2 size={16} className="text-muted shrink-0" /> : <Hash size={16} className="text-muted shrink-0" />}
        <span className={`truncate ${unread > 0 ? "font-bold" : "text-muted"}`}>{c.name}</span>
        {c.isPrivate && <Lock size={12} className="text-muted shrink-0" />}
        <span className="ml-auto flex items-center gap-1.5 shrink-0">
          {mentions > 0 && (
            <span className="text-xs px-1.5 py-0.5 rounded-full bg-red-500 text-white" title={`あなた宛のメンション ${mentions}件`}>@{mentions > 99 ? "99+" : mentions}</span>
          )}
          {unread > 0 && (
            <span className="text-xs px-1.5 py-0.5 rounded-full bg-white text-black font-bold">{unread > 99 ? "99+" : unread}</span>
          )}
        </span>
      </Link>
    );
  };

  return (
    <div className="flex-1 overflow-y-auto p-6 max-w-3xl mx-auto w-full">
      {/* 概要 */}
      <div className="card mb-4">
        <div className="flex items-start gap-4">
          <div className="w-16 h-16 rounded-2xl accent-bg flex items-center justify-center font-bold text-white text-2xl shrink-0 overflow-hidden">
            {server.iconUrl ? <img src={optimizedImageUrl(server.iconUrl, 128)} className="w-full h-full object-cover" alt="" /> : (server.name || "?").slice(0, 2).toUpperCase()}
          </div>
          <div className="flex-1 min-w-0">
            <h1 className="text-2xl font-bold truncate">{server.name}</h1>
            {server.description ? (
              <p className="text-sm text-muted mt-1">{server.description}</p>
            ) : (
              <p className="text-sm text-muted mt-1">説明はありません</p>
            )}
            <div className="flex items-center gap-4 text-xs text-muted mt-2">
              <span className="flex items-center gap-1"><Users size={13} /> {server.members?.length ?? 0}人</span>
              <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-green-500 inline-block" /> {onlineCount}人オンライン</span>
              <span className="flex items-center gap-1"><MessageSquare size={13} /> {channels.length}チャンネル</span>
            </div>
          </div>
        </div>
        {channels.length > 0 ? (
          <button onClick={openChannel} className="btn w-full mt-4 inline-flex items-center justify-center gap-1.5">
            チャンネルを開く <ArrowRight size={16} />
          </button>
        ) : (
          <div className="mt-4 text-sm text-muted">
            まだチャンネルがありません。チャンネル一覧の右クリックメニューから最初のチャンネルを作成してください。
          </div>
        )}
      </div>

      {/* チャンネル一覧 */}
      <div className="card mb-4">
        <h2 className="font-bold mb-2">チャンネル</h2>
        {channels.length === 0 && <div className="text-sm text-muted">チャンネルがありません</div>}
        <div className="space-y-0.5">
          {uncategorized.map(channelRow)}
          {categories.map((cat: any) => (
            <div key={cat.id} className="pt-2">
              <div className="text-xs font-bold text-muted px-3 pb-1 uppercase tracking-wide truncate">{cat.name}</div>
              {channels.filter((c: any) => c.categoryId === cat.id).map(channelRow)}
            </div>
          ))}
        </div>
      </div>

      {/* メンバー一覧 (オンライン順) */}
      <div className="card">
        <h2 className="font-bold mb-2">メンバー ({server.members?.length ?? 0})</h2>
        <div className="space-y-1.5">
          {membersSorted.map((m: any) => (
            <div key={m.id} className="flex items-center gap-2 text-sm">
              <span className="relative shrink-0">
                <Avatar src={m.user?.avatarUrl} name={m.user?.displayName} size={28} />
                <span className={`absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-[var(--bg-primary)] ${onlineMap[m.user?.id] ? "bg-green-500" : "bg-gray-500"}`} />
              </span>
              <span className="truncate">{m.user?.displayName}</span>
              {m.userId === server.ownerId && <span className="text-xs text-muted shrink-0">オーナー</span>}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
