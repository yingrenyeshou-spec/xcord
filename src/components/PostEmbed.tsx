"use client";
import { useEffect, useState } from "react";
import useSWR from "swr";
import Link from "next/link";
import { useSession } from "next-auth/react";
import { MessageCircle, Repeat2, Heart, Megaphone, Sparkles, EyeOff } from "lucide-react";
import Avatar from "./Avatar";
import UserBadge from "./UserBadge";
import { timeAgo, formatCount } from "@/lib/utils";
import { normalizeHandle } from "@/lib/displayName";
import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";
import { getAttachmentKind } from "@/lib/attachments";

const fetcher = (url: string) => fetch(url).then((r) => r.json());
// 2026-12-14 連続スイープ 1941 #15: preview 用 fetcher はステータスを
// 見て throw する。従来は 429 でも error JSON を data として受け取り
// 「表示できません」と誤表示し、通信失敗 (fetch throw) では SWR の
// error を見ていないため「読み込み中...」のままだった。
const previewFetcher = async (url: string) => {
  const r = await fetch(url);
  const data = await r.json().catch(() => null);
  if (!r.ok) {
    const err: any = new Error(data?.error || `preview ${r.status}`);
    err.status = r.status;
    throw err;
  }
  return data;
};

// DM・サーバーのチャンネルに貼られた投稿リンクを、Xの引用カードのように埋め込み表示する。
// カード自体がLinkなので、クリックすると新しいタブを開かずそのまま投稿へ遷移する。
export default function PostEmbed({ postId }: { postId: string }) {
  const { data, error, mutate } = useSWR(`/api/posts/${postId}/preview`, previewFetcher, {
    // 429・通信失敗・5xx は自動再試行する (表示不可の 403/404 は再試行しない)。
    onErrorRetry: (err: any, _key, _config, revalidate, { retryCount }) => {
      const status = err?.status;
      if (status === 403 || status === 404) return;
      if (retryCount >= 3) return;
      setTimeout(() => revalidate({ retryCount }), status === 429 ? 5000 : 2000 * (retryCount + 1));
    },
  });
  const { data: session } = useSession();
  // 2026-12-13 連続スイープ 1941 #8: センシティブ表示設定（閲覧者側）。
  // PostCard と同じくセンシティブな投稿のときだけ /api/me を読む
  // (SWR キー共有で取得は1回。未取得時は既定の blur)。
  const { data: meData } = useSWR(data?.isSensitive ? "/api/me" : null, fetcher);
  const [sensitiveRevealed, setSensitiveRevealed] = useState(false);
  useEffect(() => { setSensitiveRevealed(false); }, [postId]);

  if (!data && error) {
    const status = (error as any)?.status;
    // 403/404 は本当に表示できない投稿。それ以外 (429・通信失敗・5xx) は
    // 一時的な失敗として区別し、再試行できるようにする。
    if (status === 403 || status === 404) {
      return <div className="mt-1.5 max-w-sm rounded-lg border border-app bg-secondary/40 p-3 text-sm text-muted">この投稿は表示できません</div>;
    }
    return (
      <div className="mt-1.5 max-w-sm rounded-lg border border-app bg-secondary/40 p-3 text-sm text-muted">
        {status === 429 ? "アクセスが集中しています。少し待ってから再試行してください" : "投稿を読み込めませんでした"}
        <button
          type="button"
          onClick={(e) => { e.preventDefault(); e.stopPropagation(); void mutate(); }}
          className="ml-2 underline underline-offset-2 hover:text-primary"
        >
          再試行
        </button>
      </div>
    );
  }
  if (!data) {
    return <div className="mt-1.5 max-w-sm rounded-lg border border-app bg-secondary/40 p-3 text-sm text-muted animate-pulse">投稿を読み込み中...</div>;
  }
  if (data.error) {
    return <div className="mt-1.5 max-w-sm rounded-lg border border-app bg-secondary/40 p-3 text-sm text-muted">この投稿は表示できません</div>;
  }

  // 2026-12-13 連続スイープ 1941 #8: 自分の投稿は常にそのまま表示する
  // (PostCard と同じ)。hide 設定では本文・画像を出さず、blur 設定では
  // ぼかして「表示」操作で開く。
  const sensitiveVisibility = ["show", "blur", "hide"].includes(meData?.sensitiveVisibility) ? meData.sensitiveVisibility : "blur";
  const isMine = !!session?.user?.id && (data.authorId === session.user.id || data.author?.id === session.user.id);
  const isSensitivePost = !!data.isSensitive && !isMine;
  const sensitiveBlurred = isSensitivePost && sensitiveVisibility === "blur" && !sensitiveRevealed;
  if (isSensitivePost && sensitiveVisibility === "hide") {
    return <div className="mt-1.5 max-w-sm rounded-lg border border-app bg-secondary/40 p-3 text-sm text-muted">センシティブな内容を含む投稿のため、表示設定により表示していません</div>;
  }

  // B1以前の任意ホスト画像付き投稿は、プレビューAPIがDB値を素で返すため
  // 描画側で allowlist を通す (タイムラインの PostImages と同じ方針)。
  // 許可外は画像なしでカードだけ出す。
  // 2026-12-13 連続スイープ 1941 #27: 動画・音声・ファイル添付を <img> で
  // 描画しないよう、画像種別の添付だけを選ぶ (先頭が動画でも後続の画像を出す)。
  const image =
    (data.images || []).find((u: any) => typeof u === "string" && isAllowedPostImageUrl(u) && getAttachmentKind(u) === "image") ||
    (typeof data.imageUrl === "string" && isAllowedPostImageUrl(data.imageUrl) && getAttachmentKind(data.imageUrl) === "image" ? data.imageUrl : undefined);

  return (
    <Link
      href={`/post/${data.id}`}
      onClick={(e) => e.stopPropagation()}
      className="mt-1.5 block max-w-sm rounded-lg border border-app bg-secondary/40 p-3 hover:bg-secondary/70 transition-colors"
    >
      {data.isAnnouncement && (
        <div className="flex items-center gap-1.5 text-[11px] text-amber-300 mb-1.5">
          <Megaphone size={11} /> 管理アカウントからの全体通知
        </div>
      )}
      <div className="flex items-center gap-2 text-xs text-muted min-w-0">
        <Avatar src={data.author.avatarUrl} name={data.author.displayName} size={20} />
        <span className="font-semibold text-primary truncate">{data.author.displayName}</span>
        <UserBadge isPrivate={data.author.isPrivate} isVerified={data.author.isVerified} isAdmin={data.author.isAdmin} size={12} />
        <span className="truncate">@{normalizeHandle(data.author.username)}</span>
        <span className="shrink-0">·</span>
        <span className="shrink-0">{timeAgo(data.createdAt)}</span>
      </div>
      <div className="relative">
        <div className={sensitiveBlurred ? "blur-md select-none pointer-events-none" : undefined}>
          {data.aiAnswer && (
            <div className="mt-2 inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--accent)]">
              <Sparkles size={11} /> AI Studio の回答・全文を開く
            </div>
          )}
          {data.content && (
            <div className={`mt-1 text-sm whitespace-pre-wrap break-words ${data.aiAnswer ? "font-semibold line-clamp-2" : "line-clamp-3"}`}>{data.content}</div>
          )}
          {image && <img loading="lazy" src={image} alt="" className="mt-2 max-h-52 w-full object-cover rounded-md" />}
        </div>
        {sensitiveBlurred && (
          // カード全体が Link (<a>) のため button は入れ子にせず span で受ける。
          // preventDefault で投稿への遷移を止めてぼかしだけ解除する。
          <span
            role="button"
            tabIndex={0}
            aria-label="センシティブな内容を表示"
            onClick={(e) => { e.preventDefault(); e.stopPropagation(); setSensitiveRevealed(true); }}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); setSensitiveRevealed(true); } }}
            className="absolute inset-0 flex items-center justify-center cursor-pointer"
          >
            <span className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-tertiary border border-app text-xs font-semibold">
              <EyeOff size={14} />
              センシティブな内容を表示
            </span>
          </span>
        )}
      </div>
      <div className="mt-2 flex items-center gap-4 text-[11px] text-muted">
        <span className="inline-flex items-center gap-1"><MessageCircle size={12} /> {formatCount(data.counts?.replies || 0)}</span>
        <span className="inline-flex items-center gap-1"><Repeat2 size={12} /> {formatCount(data.counts?.reposts || 0)}</span>
        <span className="inline-flex items-center gap-1"><Heart size={12} /> {formatCount(data.counts?.likes || 0)}</span>
      </div>
    </Link>
  );
}
