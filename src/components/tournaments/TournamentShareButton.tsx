// トーナメント共有ボタン（C班）。
// POST /api/tournaments/[id]/share でタイムラインへ投稿カード形式で投稿し、
// リンクコピーも行う。投稿文面・カード表示は API 側（A班）が作る投稿に依存し、
// 投稿本文に含まれる /tournaments/[id] のリンクは MentionText 経由で
// OgpCard（リンクカード）として表示される。
"use client";
import { useState } from "react";
import Link from "next/link";
import { Link2, Share2 } from "lucide-react";
import { tournamentShareUrl, tournamentUrl } from "@/lib/tournamentTypes";

function toast(text: string) {
  window.dispatchEvent(new CustomEvent("app:toast", { detail: { text, kind: "discord" } }));
}

export default function TournamentShareButton({
  tournamentId,
  title,
  onShared,
}: {
  tournamentId: string;
  title: string;
  onShared?: (postId: string | null) => void;
}) {
  const [sharing, setSharing] = useState(false);
  const [sharedPostId, setSharedPostId] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const url = tournamentUrl(tournamentId, typeof window !== "undefined" ? window.location.origin : "");

  const share = async () => {
    if (sharing) return;
    setSharing(true);
    try {
      const res = await fetch(tournamentShareUrl(tournamentId), { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast(data.error || "共有できませんでした");
        return;
      }
      const postId = typeof data.postId === "string" ? data.postId : (typeof data.post?.id === "string" ? data.post.id : null);
      setSharedPostId(postId);
      onShared?.(postId);
      toast("タイムラインに投稿しました");
    } catch {
      toast("共有できませんでした");
    } finally {
      setSharing(false);
    }
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      toast("リンクのコピーに失敗しました");
      return;
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" onClick={share} disabled={sharing} className="x-post-btn press-scale" aria-label={`${title}を共有`}>
        <span className="inline-flex items-center gap-1.5">
          <Share2 size={15} />
          {sharing ? "投稿中…" : "共有"}
        </span>
      </button>
      <button
        type="button"
        onClick={copyLink}
        className="inline-flex items-center gap-1.5 rounded-full border border-app bg-secondary px-3 py-2 text-sm text-primary hover:bg-tertiary transition-colors"
      >
        <Link2 size={15} />
        {copied ? "コピー済み" : "リンクをコピー"}
      </button>
      {sharedPostId && (
        <Link href={`/post/${sharedPostId}`} className="text-sm text-[var(--accent)] hover:underline">
          投稿を見る
        </Link>
      )}
    </div>
  );
}
