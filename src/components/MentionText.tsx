"use client";
import { memo } from "react";
import Link from "next/link";
import useSWR from "swr";
import { tokenizeContent, parseInviteCode, parsePostId, isSpecialMention, analyzeEmojiOnlyContent, looksLikeHtmlSnippet } from "@/lib/mentions";
import { safeHref } from "@/lib/safeHref";
import { isAllowedPostImageUrl, optimizedImageUrl } from "@/lib/imagekitUrl";
import ServerInviteEmbed from "./ServerInviteEmbed";
import PostEmbed from "./PostEmbed";
import OgpCard from "./OgpCard";
import HtmlSnippetCard from "./HtmlSnippetCard";
import UserBadge from "./UserBadge";

// 2026-12-15 連続スイープ 0341 #9: !r.ok (429 等) の { error } を
// そのまま data として返すと、下の .map が「is not a function」で
// 例外を投げ画面全体が落ちていた。エラーは throw して SWR の error に
// 落とし、data は undefined のまま (= バッジ/絵文字なし表示) にする。
const fetcher = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`fetch failed (${r.status})`);
  return r.json();
};

function MentionText({
  content,
  allowSpecialMentions = false,
  edited = false,
}: {
  content: string;
  allowSpecialMentions?: boolean;
  /** 編集済みマークを本文の直後に（Discord と同じ位置）出す。 */
  edited?: boolean;
}) {
  const tokens = tokenizeContent(content);
  // 429 時に SWR の自動リトライでさらに叩かない (装飾情報のため、
  // 次のマウント/フォーカス再検証で回復すればよい)。
  const { data: emojis } = useSWR(
    tokens.some((t) => t.type === "emoji") ? "/api/emojis" : null,
    fetcher,
    { shouldRetryOnError: false }
  );
  const emojiMap = new Map<string, { url: string; serverName?: string }>(
    (Array.isArray(emojis) ? emojis : []).map((e: any) => [e.name, { url: e.imageUrl, serverName: e.server?.name }])
  );

  // 本文中の @メンション先が認証済み/管理アカウントかどうかをまとめて取得し、
  // メンションの隣に認証マークを出せるようにする。
  const mentionUsernames = Array.from(
    new Set(
      tokens
        .filter((t) => t.type === "mention" && !(allowSpecialMentions && isSpecialMention(t.value)))
        .map((t) => t.value.toLowerCase())
    )
  );
  const { data: mentionBadges } = useSWR(
    mentionUsernames.length > 0 ? `/api/users/badges?usernames=${mentionUsernames.join(",")}` : null,
    fetcher,
    { shouldRetryOnError: false }
  );
  const mentionBadgeMap = new Map<string, { isVerified?: boolean; isAdmin?: boolean }>(
    (Array.isArray(mentionBadges) ? mentionBadges : []).map((u: any) => [u.username, u])
  );

  const firstUrl = tokens.find((t) => t.type === "url")?.value as string | undefined;
  const firstPostId = firstUrl ? parsePostId(firstUrl) : null;
  const inviteCode = firstUrl && !firstPostId ? parseInviteCode(firstUrl) : null;

  const { isEmojiOnly, count: emojiCount } = analyzeEmojiOnlyContent(content);
  const isJumbo = isEmojiOnly && emojiCount <= 27;
  // カスタム絵文字1つだけのメッセージはステッカーのように大きく出す（Discordと同じ）。
  const isSticker = tokens.length === 1 && tokens[0]?.type === "emoji";

  const isHtml = looksLikeHtmlSnippet(content);

  return (
    <div>
      <span className={isJumbo ? "whitespace-pre-wrap break-words text-[2.75rem] leading-[1.15]" : "whitespace-pre-wrap break-words"}>
        {tokens.map((t, i) => {
          if (t.type === "mention") {
            if (allowSpecialMentions && isSpecialMention(t.value)) {
              return (
                <span
                  key={i}
                  className="mention-special-chip"
                  data-mention="special"
                  aria-disabled="true"
                  title="@everyone / @here のような特殊メンション"
                >
                  @{t.value}
                </span>
              );
            }
            const badge = mentionBadgeMap.get(t.value.toLowerCase());
            return (
              <Link
                key={i}
                href={`/profile/${t.value}`}
                className="mention-chip accent hover:underline font-medium inline-flex items-center gap-0.5"
                onClick={(e) => e.stopPropagation()}
              >
                @{t.value}
                {(badge?.isVerified || badge?.isAdmin) && (
                  <UserBadge isVerified={badge.isVerified} isAdmin={badge.isAdmin} size={13} />
                )}
              </Link>
            );
          }
          if (t.type === "hashtag") {
            return (
              <Link key={i} href={`/explore/tag/${encodeURIComponent(t.value)}`}
                onClick={(e) => e.stopPropagation()} className="accent hover:underline font-medium">
                #{t.value}
              </Link>
            );
          }
          if (t.type === "url") {
            const pid = parsePostId(t.value);
            if (pid) {
              return (
                <Link key={i} href={`/post/${pid}`}
                  onClick={(e) => e.stopPropagation()} className="accent hover:underline break-all">
                  {t.value}
                </Link>
              );
            }
            // userinfo 付き URL (https://user:pass@host/...) は表示詐称に
            // 使えるため safeHref で弾き、弾かれたらプレーンテキストで出す。
            const href = safeHref(t.value);
            if (!href) {
              return (
                <span key={i} className="break-all">
                  {t.value}
                </span>
              );
            }
            return (
              <a key={i} href={href} target="_blank" rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()} className="accent hover:underline break-all">
                {t.value}
              </a>
            );
          }
          if (t.type === "emoji") {
            const emojiData = emojiMap.get(t.value);
            // B1以前の任意ホスト絵文字は描画側で弾き、:name: のまま出す。
            if (emojiData && isAllowedPostImageUrl(emojiData.url)) {
              return (
                <img loading="lazy" key={i} src={optimizedImageUrl(emojiData.url, 320)} alt={`:${t.value}:`} 
                  title={`:${t.value}:${emojiData.serverName ? ` (${emojiData.serverName})` : ""}`}
                  className={isSticker
                    ? "inline-block w-40 h-40 align-text-bottom object-contain"
                    : isJumbo
                      ? "inline-block w-11 h-11 align-text-bottom object-contain"
                      : "inline-block w-8 h-8 align-text-bottom object-contain"} />
              );
            }
            return <span key={i}>:{t.value}:</span>;
          }
          return <span key={i}>{t.value}</span>;
        })}
      </span>
      {edited && <span className="text-[11px] text-muted"> (編集済み)</span>}
      {firstUrl && (
        firstPostId ? <PostEmbed postId={firstPostId} /> :
        inviteCode ? <ServerInviteEmbed code={inviteCode} /> :
        <OgpCard url={firstUrl} />
      )}
      {isHtml && <HtmlSnippetCard code={content} />}
    </div>
  );
}

// 2026-12-14 連続スイープ 0941 #9: props は文字列・真偽値のみのため
// memo 化で一覧の再描画ごとの tokenize / HTML判定の再計算を避ける。
export default memo(MentionText);
