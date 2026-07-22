"use client";
import Link from "next/link";
import useSWR from "swr";
import { tokenizeContent, parseInviteCode, parsePostId, SPECIAL_MENTIONS, analyzeEmojiOnlyContent, looksLikeHtmlSnippet } from "@/lib/mentions";
import ServerInviteEmbed from "./ServerInviteEmbed";
import PostEmbed from "./PostEmbed";
import LinkChip from "./LinkChip";
import HtmlSnippetCard from "./HtmlSnippetCard";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export default function MentionText({ content }: { content: string }) {
  const tokens = tokenizeContent(content);
  // カスタム絵文字(:name:)表示用に、自分が参加している全サーバーの絵文字をまとめて取得(SWRでキャッシュ共有)
  const { data: emojis } = useSWR(
    tokens.some((t) => t.type === "emoji") ? "/api/emojis" : null,
    fetcher
  );
  const emojiMap = new Map<string, { url: string; serverName?: string }>(
    (emojis || []).map((e: any) => [e.name, { url: e.imageUrl, serverName: e.server?.name }])
  );

  // 最初のURLだけ、下に埋め込みカードを表示する
  // (投稿リンクは投稿カード、招待リンクはサーバーカード、それ以外は簡易リンクカード)
  const firstUrl = tokens.find((t) => t.type === "url")?.value as string | undefined;
  const firstPostId = firstUrl ? parsePostId(firstUrl) : null;
  const inviteCode = firstUrl && !firstPostId ? parseInviteCode(firstUrl) : null;

  // Discordと同様、メッセージが絵文字(最大27個)だけで構成されている場合は大きく表示する
  const { isEmojiOnly, count: emojiCount } = analyzeEmojiOnlyContent(content);
  const isJumbo = isEmojiOnly && emojiCount <= 27;

  // 投稿内容がHTMLコードらしい場合、プレビュー/ダウンロードできるカードを本文の下に表示する
  const isHtml = looksLikeHtmlSnippet(content);

  return (
    <div>
      <span className={isJumbo ? "whitespace-pre-wrap break-words text-[2.75rem] leading-[1.15]" : "whitespace-pre-wrap break-words"}>
        {tokens.map((t, i) => {
          if (t.type === "mention") {
            // @everyone / @here は実ユーザーが居ない特殊メンションなので、プロフィールページや、
            // プロフィールを取りに行くAPIを発火させない。HTMLとしてもただのテキストとして描画する。
            if (SPECIAL_MENTIONS.has(t.value.toLowerCase())) {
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
            return (
              <Link key={i} href={`/profile/${t.value}`} className="accent hover:underline font-medium">
                @{t.value}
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
            // このアプリの投稿リンクは新規タブへ飛ばさず、その場でクライアントサイド遷移する
            // (サーバー/DMに貼られたリンクからすぐ投稿を開けるようにするため)
            const pid = parsePostId(t.value);
            if (pid) {
              return (
                <Link key={i} href={`/post/${pid}`}
                  onClick={(e) => e.stopPropagation()} className="accent hover:underline break-all">
                  {t.value}
                </Link>
              );
            }
            return (
              <a key={i} href={t.value} target="_blank" rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()} className="accent hover:underline break-all">
                {t.value}
              </a>
            );
          }
          if (t.type === "emoji") {
            const emojiData = emojiMap.get(t.value);
            if (emojiData) {
              return (
                <img key={i} src={emojiData.url} alt={`:${t.value}:`} 
                  title={`:${t.value}:${emojiData.serverName ? ` (${emojiData.serverName})` : ""}`}
                  className={isJumbo
                    ? "inline-block w-11 h-11 align-text-bottom object-contain"
                    : "inline-block w-8 h-8 align-text-bottom object-contain"} />
              );
            }
            return <span key={i}>:{t.value}:</span>;
          }
          return <span key={i}>{t.value}</span>;
        })}
      </span>
      {firstUrl && (
        firstPostId ? <PostEmbed postId={firstPostId} /> :
        inviteCode ? <ServerInviteEmbed code={inviteCode} /> :
        <LinkChip url={firstUrl} />
      )}
      {isHtml && <HtmlSnippetCard code={content} />}
    </div>
  );
}
