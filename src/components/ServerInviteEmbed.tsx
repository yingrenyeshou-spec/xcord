"use client";
import useSWR from "swr";
import Link from "next/link";
import { Users, Hash } from "lucide-react";
import Avatar from "./Avatar";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export default function ServerInviteEmbed({ code }: { code: string }) {
  const { data } = useSWR(`/api/invites/${code}`, fetcher);

  if (!data) {
    return <div className="mt-1.5 max-w-sm rounded-lg border border-app bg-secondary/40 p-3 text-sm text-muted animate-pulse">サーバー情報を読み込み中...</div>;
  }
  if (data.error) {
    return <div className="mt-1.5 max-w-sm rounded-lg border border-app bg-secondary/40 p-3 text-sm text-muted">この招待リンクは無効です</div>;
  }

  return (
    <div className="mt-1.5 max-w-sm rounded-lg border border-app bg-secondary/40 p-3">
      <div className="flex items-center gap-3">
        <Avatar src={data.iconUrl} name={data.name} size={44} className="rounded-2xl" />
        <div className="min-w-0">
          <div className="font-bold truncate">{data.name}</div>
          <div className="text-xs text-muted flex items-center gap-2">
            <span className="flex items-center gap-1"><Users size={12} /> {data._count?.members ?? 0}</span>
            <span className="flex items-center gap-1"><Hash size={12} /> {data._count?.channels ?? 0}</span>
          </div>
        </div>
      </div>
      {data.description && <p className="text-sm text-muted mt-2 line-clamp-2">{data.description}</p>}
      <Link href={`/invite/${code}`}
        className="btn mt-2 w-full flex items-center justify-center text-sm">
        {data.alreadyMember ? "サーバーを開く" : "参加する"}
      </Link>
    </div>
  );
}
