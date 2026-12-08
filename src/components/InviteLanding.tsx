"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import useSWR, { useSWRConfig } from "swr";
import { ArrowRight, Hash, Link2, Users } from "lucide-react";
import {isAllowedPostImageUrl, optimizedImageUrl} from "@/lib/imagekitUrl";
import type { InvitePreview } from "@/lib/invitePreview";

const fetcher = (url: string) => fetch(url).then((response) => response.json());

// サーバー側で解決済みのプレビューを、GET /api/invites/[code] の応答形に直す。
// 未ログイン時 (API は認証必須のため叩けない) はこれが唯一の表示データになる。
// ログイン時は SWR の取得結果が上書きし、alreadyMember など最新状態が反映される。
function previewToApiData(preview: InvitePreview): Record<string, unknown> | null {
  if (preview.status === "unknown") return null;
  if (preview.status === "invalid") {
    return { error: "招待リンクが無効か、有効期限が切れています" };
  }
  return {
    id: preview.serverId,
    name: preview.serverName,
    description: preview.description,
    iconUrl: preview.iconUrl,
    owner: { username: preview.ownerUsername, displayName: preview.ownerDisplayName },
    _count: { members: preview.memberCount, channels: preview.channelCount },
    alreadyMember: false,
    inviteExpiresAt: preview.expiresAt,
    inviteUsesLeft: preview.usesLeft,
  };
}

// 招待リンクの着地ページ本体。/invite/[code] と、discord.gg 風の短縮リンク /[code]
// の両方から呼び出される共通コンポーネント。
// initialPreview: サーバー側で解決済みの招待内容 (OGP と同じ解決結果)。
//   未ログイン時は API が認証必須のため、これが表示の唯一のデータ源になる。
//   解決できなかった場合 (DB ダウン等) は null で、従来通り SWR 取得に任せる。
// isLoggedIn: 未ログイン時は参加ボタンの代わりにログインボタンを出す
//   (POST /api/invites/[code] は認証必須のため、叩いても 401 になるだけ)。
export default function InviteLanding({
  code,
  initialPreview = null,
  isLoggedIn = true,
}: {
  code: string;
  initialPreview?: InvitePreview | null;
  isLoggedIn?: boolean;
}) {
  const router = useRouter();
  const { mutate } = useSWRConfig();
  const { data: swrData } = useSWR(
    isLoggedIn && code ? `/api/invites/${encodeURIComponent(code)}` : null,
    fetcher,
  );
  const data = swrData ?? (initialPreview ? previewToApiData(initialPreview) : undefined);
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState("");

  const join = async () => {
    if (!code || !data?.id) return;
    // 2026-12-08 日次 #8: 参加済みなら POST せずに開く（期限切れ招待の POST は
    // 404 になるため、参加済みメンバーの「サーバーを開く」が失敗していた）。
    if (data.alreadyMember) {
      router.push(`/servers/${data.id}`);
      return;
    }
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
              <img src={optimizedImageUrl(data.iconUrl, 192)} className="w-full h-full object-cover" alt="" />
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
        {data.inviteExpired && (
          <div className="text-sm text-amber-400 mb-3 text-center">この招待リンクは期限切れですが、すでに参加しているためサーバーを開けます</div>
        )}
        {(data.inviteExpiresAt || data.inviteUsesLeft != null) && (
          <div className="text-xs text-muted text-center mb-3">
            {data.inviteExpiresAt ? `有効期限：${new Date(data.inviteExpiresAt as string).toLocaleString("ja-JP")}` : ""}
            {data.inviteExpiresAt && data.inviteUsesLeft != null ? " ・ " : ""}
            {data.inviteUsesLeft != null ? `残り${data.inviteUsesLeft}回` : ""}
          </div>
        )}
        {isLoggedIn ? (
          <button className="btn w-full flex items-center justify-center gap-2" onClick={join} disabled={joining}>
            {joining ? "参加中..." : data.alreadyMember ? "サーバーを開く" : "招待を受けて参加する"}
            {!joining && <ArrowRight size={16} />}
          </button>
        ) : (
          <button className="btn w-full flex items-center justify-center gap-2" onClick={() => router.push(`/login?callbackUrl=${encodeURIComponent(`/invite/${code}`)}`)}>
            ログインして参加する
            <ArrowRight size={16} />
          </button>
        )}
      </div>
    </div>
  );
}
