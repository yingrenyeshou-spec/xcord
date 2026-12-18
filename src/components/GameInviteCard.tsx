// チャットに流れる伝言ゲームの招待カード。
// ゲームの状態を GET /api/games/[id] で取り、ソケット (game:state / game:ended)
// でライブ更新する。終わった・中止されたゲームはグレーアウトしてひと目で
// 分かるようにし、参加できるゲームは人数・進行状況と一緒に目立たせる。
// 取得に失敗しても、従来通りの明るいカード (タップで開く) にフォールバックする。
"use client";
import { useEffect, useState } from "react";
import useSWR from "swr";
import { Gamepad2 } from "lucide-react";
import { getSocket } from "@/lib/socket";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

const PLAYING = ["prompt", "drawing", "guessing"];

export default function GameInviteCard({
  gameId,
  onOpen,
}: {
  gameId: string;
  onOpen: (gameId: string) => void;
}) {
  // ソケットが切れている間の取りこぼし対策として 60 秒おきに取り直す
  // （チャンネル放送が届かないときでも開始中・終了が反映される）。
  // P1-5 (2026-11-19 軽量化): 従来は 30 秒。招待カード 1 件ごとに 1 本の
  // ポーリングが走るため、表示件数分だけ API を叩いていた。ソケット
  // (game:state / game:ended) が主経路なので、保険の間隔を 60 秒へ。
  const { data, mutate } = useSWR(`/api/games/${gameId}`, fetcher, { refreshInterval: 60000 });
  // ライブの公開 state (参加人数・ステップ・提出数がリアルタイムで変わる)。
  const [live, setLive] = useState<any | null>(null);
  // live と REST のどちらが新しいかでマージ順を決める。以前は live が一度
  // 入ると REST (60 秒再取得・終了時の mutate) を永久に使わず、ソケット
  // 切断後は古い状態のまま固まっていた。
  const [liveAt, setLiveAt] = useState(0);
  const [restAt, setRestAt] = useState(0);
  useEffect(() => {
    if (data?.game) setRestAt(Date.now());
  }, [data]);
  const rest = data?.game ?? null;
  const game = live && rest ? (liveAt >= restAt ? { ...rest, ...live } : { ...live, ...rest }) : (live ?? rest);

  useEffect(() => {
    const socket = getSocket();
    const onState = (state: any) => {
      if (state?.id === gameId) {
        setLiveAt(Date.now());
        setLive((cur: any) => (cur ? { ...cur, ...state } : state));
      }
    };
    const onEnded = (payload: any) => {
      if (payload?.gameId === gameId) mutate();
    };
    socket.on("game:state", onState);
    socket.on("game:ended", onEnded);
    return () => {
      socket.off("game:state", onState);
      socket.off("game:ended", onEnded);
    };
  }, [gameId, mutate]);

  const status: string | undefined = game?.status;
  const closed = status === "finished" || status === "cancelled";
  const activePlayers = (game?.players ?? []).filter((p: any) => !p.leftAt);
  const submitted = (game?.submittedUserIds ?? []).length;
  const isPlayer = !!game?.isPlayer;

  let chip = "伝言ゲーム";
  let sub = "お題 → 絵 → 推測の伝言ゲーム。タップして開く！";
  let action = "参加する →";
  if (status === "lobby") {
    chip = `ロビー · ${activePlayers.length}/${game?.maxPlayers ?? "?"}人`;
    sub = "みんなが集まったらスタート。開始後は途中参加できません。";
    action = isPlayer ? "ロビーを開く →" : "参加する →";
  } else if (status && PLAYING.includes(status)) {
    chip = `プレイ中 · ステップ ${(game?.currentStep ?? 0) + 1}/${game?.totalSteps ?? "?"}`;
    sub = `提出 ${submitted}/${activePlayers.length}人${isPlayer ? "" : " · 観戦できます"}`;
    action = isPlayer ? "ゲームを開く →" : "観戦する →";
  } else if (status === "reveal") {
    chip = "発表中";
    sub = "全員の一周が終わりました。発表を見よう。";
    action = "発表を見る →";
  } else if (status === "finished") {
    chip = "終了済み";
    sub = "伝言アルバムができました。もう一度見返せます。";
    action = "アルバムを見る →";
  } else if (status === "cancelled") {
    chip = "中止";
    sub = "このゲームは中止されました。";
    action = "開く";
  }

  return (
    <button
      onClick={() => onOpen(gameId)}
      className={`mt-2 w-full max-w-[320px] block text-left rounded-2xl p-[2px] transition-transform hover:scale-[1.02] active:scale-95 ${closed ? "grayscale opacity-80" : ""}`}
      style={{ background: closed ? "linear-gradient(135deg,#52525b,#71717a)" : "linear-gradient(135deg,#7c5cff,#ff5c8a)" }}
    >
      <span className="block rounded-2xl px-4 py-3" style={{ background: closed ? "#232326" : "#191637" }}>
        <span className="flex items-center gap-2 text-white font-black text-sm">
          <span className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0" style={{ background: closed ? "#3f3f46" : "linear-gradient(135deg,#7c5cff,#ff5c8a)" }}>
            <Gamepad2 size={16} />
          </span>
          伝言ゲーム
          <span className="ml-auto text-[11px] font-black px-2 py-1 rounded-full text-white shrink-0" style={{ background: closed ? "#3f3f46" : "linear-gradient(135deg,#7c5cff,#ff5c8a)" }}>
            {action}
          </span>
        </span>
        <span className="block mt-2">
          <span className={`inline-block text-[11px] font-black px-2 py-0.5 rounded-full ${closed ? "bg-white/10 text-white/60" : "bg-white/15 text-[#ffd60a]"}`}>
            {chip}
          </span>
        </span>
        <span className="block text-white/60 text-xs mt-1.5">{sub}</span>
      </span>
    </button>
  );
}
