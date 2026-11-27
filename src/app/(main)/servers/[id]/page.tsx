"use client";
import { useEffect, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import useSWR from "swr";
import Link from "next/link";
import { Users, MessageSquare } from "lucide-react";
import { usePresence } from "@/hooks/usePresence";
import { hasServerPermission, topColorRole } from "@/lib/permissions";
import { optimizedImageUrl, isAllowedPostImageUrl } from "@/lib/imagekitUrl";
import Avatar from "@/components/Avatar";
import LoadingScreen from "@/components/LoadingScreen";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

// サーバーを開いたら前回のテキストチャンネルへ直行する（Discord と同じ動き）。
// 以前は概要画面を挟んでいたため「サーバーを開いたら変な画面が出る」状態だった。
// チャンネルが1つも無い場合も概要ページは出さない（本家に概要ページは無い）。
// 代わりにチャンネル画面の枠（ヘッダー＋空のチャンネル一覧＋作成ボタン）を出す。
// チャンネルを「開く」先の選択は、従来のリダイレクト先選択
// (lastChannel → 先頭のテキストチャンネル → 先頭チャンネル) を再利用する。
export default function ServerHome() {
  const params = useParams();
  const router = useRouter();
  const serverId = params?.id as string;
  // 2026-11-24 日次 #4: サーバー詳細はメンバー50件ずつページングで取る。
  const [membersLimit, setMembersLimit] = useState(50);
  const { data: server } = useSWR(serverId ? `/api/servers/${serverId}?membersLimit=${membersLimit}` : null, fetcher);
  const { data: session } = useSession();
  // ページングで切れた分は、自分の権限判定など全件を前提にする箇所のため
  // 別途全件で取る。50人以下のサーバーではページング結果がそのまま全件。
  const membersTotal = (server as any)?.membersTotal ?? server?.members?.length ?? 0;
  const { data: fullServer } = useSWR(
    server && membersTotal > (server.members?.length ?? 0) ? `/api/servers/${serverId}` : null,
    fetcher
  );
  const allMembers = (fullServer as any)?.members ?? server?.members ?? [];

  const memberIds = allMembers.map((m: any) => m.user?.id).filter(Boolean);
  const onlineMap = usePresence(memberIds);
  const onlineCount = allMembers.filter((m: any) => onlineMap[m.user?.id]).length;

  const channels = server?.channels || [];
  const meId = (session?.user as any)?.id;
  const me = allMembers.find((m: any) => m.userId === meId);
  const isOwner = server?.ownerId === meId;
  const canManageChannels = !!server && (isOwner || hasServerPermission("MANAGE_CHANNELS", { isOwner: false, roles: me?.roles || [] }));
  // 閲覧できるチャンネルが 0 件でも、チャンネル自体は存在する場合がある（非公開など）。
  // サーバー GET は canViewChannel でフィルタ済みのため、総数（totalChannels）と見分ける。
  const hasHiddenChannels = channels.length === 0 && (server?.totalChannels || 0) > 0;

  const [newChannelName, setNewChannelName] = useState("");
  const [creating, setCreating] = useState(false);
  const createChannel = async () => {
    const name = newChannelName.trim();
    if (!name || creating) return;
    setCreating(true);
    const res = await fetch(`/api/servers/${serverId}/channels`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, type: "text" }),
    });
    setCreating(false);
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: (data as any)?.error || "チャンネルの作成に失敗しました。", kind: "discord" } }));
      return;
    }
    const created = await res.json().catch(() => null);
    if (created?.id) router.replace(`/servers/${serverId}/channels/${created.id}`);
  };

  const redirectedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!server || redirectedRef.current === server.id) return;
    const list = server.channels || [];
    if (!list.length) return;
    redirectedRef.current = server.id;
    let target: any = null;
    try {
      const savedId = localStorage.getItem(`lastChannel:${server.id}`);
      if (savedId) target = list.find((c: any) => c.id === savedId && c.type !== "voice") || null;
    } catch {}
    if (!target) target = list.find((c: any) => c.type !== "voice") || list[0];
    if (target) {
      // B班 2026-11-24: 遷移先を先にプリフェッチしてから置き換える。
      // レール側は前回チャンネルへ直行するリンクになっているため、ここに来るのは
      // 初回・保存なし・保存先が消えた場合のみ。プリフェッチで1往復分早く見える。
      const dest = `/servers/${server.id}/channels/${target.id}`;
      try { router.prefetch(dest); } catch {}
      router.replace(dest);
    }
  }, [server, router]);

  if (!server) return <LoadingScreen />;

  // キックされた／削除されたサーバーの URL を開いた場合、API は { error } を返す。
  // fetcher はエラーボディもそのまま返すため、ここで検出してエラー表示にする。
  if ((server as any).error) {
    return (
      <div className="discord-surface flex-1 overflow-y-auto p-6 max-w-3xl mx-auto w-full">
        <div className="card">
          <h1 className="text-lg font-bold">サーバーを開けませんでした</h1>
          <p className="text-sm text-muted mt-2">{(server as any).error || "このサーバーは見つからないか、アクセスできません。"}</p>
          <Link href="/dm" className="btn mt-4 inline-block">DMに戻る</Link>
        </div>
      </div>
    );
  }

  const membersSorted = [...(server.members || [])].sort(
    (a: any, b: any) => Number(!!onlineMap[b.user?.id]) - Number(!!onlineMap[a.user?.id])
  );

  return (
    <div className="discord-surface flex-1 overflow-y-auto p-6 max-w-3xl mx-auto w-full">
      {/* チャンネル画面の枠（チャンネル0件でも概要ページにはしない） */}
      <div className="card mb-4">
        <div className="flex items-start gap-4">
          <div className="w-16 h-16 rounded-2xl accent-bg flex items-center justify-center font-bold text-white text-2xl shrink-0 overflow-hidden">
            {/* B1以前の任意ホストアイコンは描画せずイニシャルに落とす。 */}
            {server.iconUrl && isAllowedPostImageUrl(server.iconUrl) ? <img loading="lazy" src={optimizedImageUrl(server.iconUrl, 128)} className="w-full h-full object-cover" alt="" /> : (server.name || "?").slice(0, 2).toUpperCase()}
          </div>
          <div className="flex-1 min-w-0">
            <h1 className="text-2xl font-bold truncate">{server.name}</h1>
            {server.description ? (
              <p className="text-sm text-muted mt-1">{server.description}</p>
            ) : (
              <p className="text-sm text-muted mt-1">説明はありません</p>
            )}
            <div className="flex items-center gap-4 text-xs text-muted mt-2">
              <span className="flex items-center gap-1"><Users size={13} /> {membersTotal}人</span>
              <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-green-500 inline-block" /> {onlineCount}人オンライン</span>
              <span className="flex items-center gap-1"><MessageSquare size={13} /> {channels.length}チャンネル</span>
            </div>
          </div>
        </div>
        {/* 空のチャンネル一覧 */}
        <div className="mt-4 pt-3 border-t border-[var(--panel-border)]">
          <h2 className="font-bold text-sm mb-2">チャンネル</h2>
          <p className="text-sm text-muted">
            {hasHiddenChannels
              ? "閲覧できるチャンネルがありません。非公開チャンネルは表示されません。"
              : "まだチャンネルがありません。"}
          </p>
          {canManageChannels && !hasHiddenChannels && (
            <div className="mt-3 flex gap-2">
              <input
                className="input flex-1 min-w-0"
                placeholder="チャンネル名（例：一般）"
                value={newChannelName}
                onChange={(e) => setNewChannelName(e.target.value.slice(0, 40))}
                onKeyDown={(e) => { if (e.key === "Enter") createChannel(); }}
              />
              <button className="btn shrink-0" onClick={createChannel} disabled={!newChannelName.trim() || creating}>
                チャンネルを作成
              </button>
            </div>
          )}
        </div>
      </div>

      {/* メンバー一覧 (オンライン順) */}
      <div className="card">
        <h2 className="font-bold mb-2">メンバー ({membersTotal})</h2>
        <div className="space-y-1.5">
          {membersSorted.map((m: any) => {
            // C-B5: メンバー名に最上位の色付きロールの色を付ける
            // （チャンネル画面と同じ topColorRole を使用）。
            const colorRole = topColorRole(m.roles || []);
            return (
              <div key={m.id} className="flex items-center gap-2 text-sm">
                <span className="relative shrink-0">
                  <Avatar src={m.user?.avatarUrl} name={m.user?.displayName} size={28} />
                  <span className={`absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-[var(--bg-primary)] ${onlineMap[m.user?.id] ? "bg-green-500" : "bg-gray-500"}`} />
                </span>
                <span className="truncate" style={colorRole?.color ? { color: colorRole.color } : undefined}>{m.user?.displayName}</span>
                {m.userId === server.ownerId && <span className="text-xs text-muted shrink-0">オーナー</span>}
              </div>
            );
          })}
        </div>
        {/* 2026-11-24 日次 #4: メンバーは50件ずつ読み込む。 */}
        {membersTotal > (server.members?.length ?? 0) && (
          <button type="button" className="btn-ghost w-full text-sm mt-3" onClick={() => setMembersLimit((v) => v + 50)}>
            もっと見る（残り{membersTotal - (server.members?.length ?? 0)}人）
          </button>
        )}
      </div>
    </div>
  );
}
