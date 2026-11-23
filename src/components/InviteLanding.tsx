"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import useSWR, { useSWRConfig } from "swr";
import { ArrowRight, Hash, Link2, Users } from "lucide-react";
import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";

const fetcher = (url: string) => fetch(url).then((response) => response.json());

// 招待リンクの着地ページ本体。/invite/[code] と、discord.gg 風の短縮リンク /[code]
// の両方から呼び出される共通コンポーネント。
export default function InviteLanding({ code }: { code: string }) {
  const router = useRouter();
  const { mutate } = useSWRConfig();
  const { data } = useSWR(code ? `/api/invites/${encodeURIComponent(code)}` : null, fetcher);
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState("");

  const join = async () => {
    if (!code || !data?.id) return;
    setJoining(true);
    setError("");

    try {
      const response = await fetch(`/api/invites/${encodeURIComponent(code)}`, { method: "POST" });
      const result = await response.json();
      if (!response.ok) {
        setError(result.error || "サーバーに参加できませんでした");
        return;
      }

      await mutate("/api/servers/rail");
      router.push(`/servers/${result.serverId}`);
    } catch {
      setError("通信に失敗しました。時間をおいて再度お試しください");
    } finally {
      setJoining(false);
    }
  };

  if (!data) {
    return <div className="flex-1 grid place-items-center text-muted">招待を確認しています...</div>;
  }

  if (data.error) {
    return (
      <div className="flex-1 grid place-items-center p-6">
        <div className="card max-w-md w-full text-center">
          <Link2 size={36} className="mx-auto mb-3 text-muted" />
          <h1 className="text-xl font-bold mb-2">招待リンクを利用できません</h1>
          <p className="text-sm text-muted mb-4">{data.error}</p>
          <button className="btn" onClick={() => router.push("/home")}>ホームへ戻る</button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 grid place-items-center p-6 overflow-y-auto">
      <div className="card max-w-md w-full">
        <div className="text-center">
          <div className="w-20 h-20 rounded-3xl accent-bg flex items-center justify-center text-2xl font-bold text-white mx-auto mb-4 overflow-hidden">
            {/* B1以前の任意ホストアイコンは描画せずイニシャルに落とす。 */}
            {data.iconUrl && isAllowedPostImageUrl(data.iconUrl) ? (
              <img src={data.iconUrl} className="w-full h-full object-cover" alt="" />
            ) : (
              data.name.slice(0, 2).toUpperCase()
            )}
          </div>
          <div className="text-xs uppercase tracking-wide text-muted mb-1">サーバーへの招待</div>
          <h1 className="text-2xl font-bold mb-1">{data.name}</h1>
          <div className="text-sm text-muted">管理者: @{data.owner?.username}</div>
        </div>

        {data.description && (
          <p className="text-sm text-muted text-center mt-4">{data.description}</p>
        )}

        <div className="flex justify-center gap-5 text-sm text-muted my-5">
          <span className="flex items-center gap-1.5"><Users size={16} /> {data._count?.members ?? 0}人</span>
          <span className="flex items-center gap-1.5"><Hash size={16} /> {data._count?.channels ?? 0}チャンネル</span>
        </div>

        {error && <div className="text-sm text-red-400 mb-3 text-center">{error}</div>}
        <button className="btn w-full flex items-center justify-center gap-2" onClick={join} disabled={joining}>
          {joining ? "参加中..." : data.alreadyMember ? "サーバーを開く" : "招待を受けて参加する"}
          {!joining && <ArrowRight size={16} />}
        </button>
      </div>
    </div>
  );
}
