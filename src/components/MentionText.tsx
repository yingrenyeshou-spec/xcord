"use client";
import Link from "next/link";
import useSWR from "swr";
import { tokenizeContent, parseInviteCode } from "@/lib/mentions";
import ServerInviteEmbed from "./ServerInviteEmbed";
import LinkChip from "./LinkChip";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export default function MentionText({ content }: { content: string }) {
  const tokens = tokenizeContent(content);
  // カスタム絵文字(:name:)表示用に、自分が参加している全サーバーの絵文字をまとめて取得(SWRでキャッシュ共有)
  const { data: emojis } = useSWR(
    tokens.some((t) => t.type === "emoji") ? "/api/emojis" : null,
    fetcher
  );
  const emojiMap = new Map((emojis || []).map((e: any) => [e.name, e.imageUrl]));

  // 最初のURLだけ、下に埋め込みカードを表示する(招待リンクはサーバーカード、それ以外は簡易リンクカード)
  const firstUrl = tokens.find((t) => t.type === "url")?.value as string | undefined;
  const inviteCode = firstUrl ? parseInviteCode(firstUrl) : null;

  return (
    <div>
      <span className="whitespace-pre-wrap break-words">
        {tokens.map((t, i) => {
          if (t.type === "mention") {
            return (
              <Link key={i} href={`/profile/${t.value}`} className="accent hover:underline font-medium">
                @{t.value}
              </Link>
            );
          }
          if (t.type === "url") {
            return (
              <a key={i} href={t.value} target="_blank" rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()} className="accent hover:underline break-all">
                {t.value}
              </a>
            );
          }
          if (t.type === "emoji") {
            const url = emojiMap.get(t.value);
            if (url) {
              return (
                <img key={i} src={url as string} alt={`:${t.value}:`} title={`:${t.value}:`}
                  className="inline-block w-5 h-5 align-text-bottom object-contain" />
              );
            }
            return <span key={i}>:{t.value}:</span>;
          }
          return <span key={i}>{t.value}</span>;
        })}
      </span>
      {firstUrl && (inviteCode ? <ServerInviteEmbed code={inviteCode} /> : <LinkChip url={firstUrl} />)}
    </div>
  );
}
