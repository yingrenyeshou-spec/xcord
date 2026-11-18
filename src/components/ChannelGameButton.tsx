// テキストチャンネルのヘッダーにある伝言ゲームボタン。
// そのチャンネルで進行中のゲームがあれば、作り直すのではなくそのゲームを
// 開く (作成 API は進行中があると 409 で弾くため)。進行中があるときは
// 緑のドット付きで目立たせる。進行状況は GET /api/games?channelId= で取り、
// ソケット (game:state / game:ended) で更新する。
"use client";
import { useEffect } from "react";
import useSWR from "swr";
import { Gamepad2 } from "lucide-react";
import { getSocket } from "@/lib/socket";

const fetcher = (url: string) => fetch(url).then((r) => r.json());
const ACTIVE_STATUSES = ["lobby", "prompt", "drawing", "guessing", "reveal"];

export default function ChannelGameButton({
  channelId,
  onOpenGame,
}: {
  channelId: string;
  onOpenGame: (gameId: string | null) => void;
}) {
  // ソケットが切れている間の取りこぼし対策として 60 秒おきに取り直す
  // （チャンネル放送が届かないときでも進行中の表示が反映される）。
  // P1-6 (2026-11-19 軽量化): 従来は 30 秒。ゲームが無いチャンネルでも
  // 常時叩いていた。ソケット (game:state / game:ended) が主経路なので、
  // 保険の間隔を 60 秒へ。
  const { data, mutate } = useSWR(`/api/games?channelId=${channelId}&active=1`, fetcher, { refreshInterval: 60000 });
  const games: any[] = data?.games ?? [];
  const active = games.find((g: any) => ACTIVE_STATUSES.includes(g.status)) ?? null;

  useEffect(() => {
    const socket = getSocket();
    const onState = (state: any) => {
      if (state?.channelId === channelId) mutate();
    };
    const onEnded = () => mutate();
    socket.on("game:state", onState);
    socket.on("game:ended", onEnded);
    return () => {
      socket.off("game:state", onState);
      socket.off("game:ended", onEnded);
    };
  }, [channelId, mutate]);

  const statusLabel =
    active?.status === "lobby" ? "ロビー" :
    active?.status === "reveal" ? "発表中" :
    active ? "プレイ中" : "";

  return (
    <button
      onClick={() => onOpenGame(active ? active.id : null)}
      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-black text-white shadow transition-transform hover:scale-105 active:scale-95"
      style={{ background: "linear-gradient(135deg,#7c5cff,#ff5c8a)" }}
      title={active ? `進行中の伝言ゲームを開く (${statusLabel})` : "伝言ゲームを始める"}
      aria-label={active ? "進行中の伝言ゲームを開く" : "伝言ゲームを始める"}
    >
      <Gamepad2 size={15} />
      <span className="hidden sm:inline">伝言ゲーム</span>
      {active && (
        <>
          <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" aria-hidden />
          <span className="hidden md:inline text-[10px] opacity-90">{statusLabel}</span>
        </>
      )}
    </button>
  );
}
