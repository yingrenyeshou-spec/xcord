"use client";
import { useParams, useRouter } from "next/navigation";
import useSWR from "swr";
import { useEffect } from "react";
import LoadingScreen from "@/components/LoadingScreen";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

// サーバーTOPは「前回開いていたチャンネル」へリダイレクト。
// 以前はチャンネル一覧の先頭(channels[0])に固定でリダイレクトしており、
// 先頭がボイスチャンネルの場合に毎回ボイスチャンネル画面が開いてしまう不具合があった。
// (参加ボタンを押さない限り実際には接続されないが、画面上「ボイスチャットが始まる」ように見えていた)
// → localStorageに保存した最後に開いたテキストチャンネルを優先し、
//   記録が無ければ先頭のテキストチャンネル、テキストチャンネルが1つも無い場合のみ
//   先頭チャンネル(ボイス含む)にフォールバックする。
export default function ServerHome() {
  const params = useParams();
  const router = useRouter();
  const serverId = params?.id as string;
  const { data: server } = useSWR(serverId ? `/api/servers/${serverId}` : null, fetcher);

  useEffect(() => {
    const channels = server?.channels;
    if (!channels?.length) return;

    let target = null as (typeof channels)[number] | null;
    try {
      const savedId = localStorage.getItem(`lastChannel:${server.id}`);
      if (savedId) {
        target = channels.find((c: any) => c.id === savedId && c.type !== "voice") || null;
      }
    } catch {}

    if (!target) {
      target = channels.find((c: any) => c.type !== "voice") || channels[0];
    }

    if (target) router.replace(`/servers/${server.id}/channels/${target.id}`);
  }, [server, router]);

  return <LoadingScreen />;
}
