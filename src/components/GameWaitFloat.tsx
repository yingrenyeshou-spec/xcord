// 伝言ゲームのロビー待機中フローティング表示。(main) レイアウトに置き、
// チャンネル→タイムライン等の画面遷移でも残る。タップでロビーに戻り、
// ゲームが始まると自動でゲーム画面へ戻る。
"use client";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Gamepad2 } from "lucide-react";
import {
  getGameWait,
  subscribeGameWait,
  onGameWaitStarted,
  restoreGameWait,
  type GameWaitInfo,
} from "@/lib/gameWait";

export default function GameWaitFloat() {
  const router = useRouter();
  const [wait, setWait] = useState<GameWaitInfo | null>(() => {
    try {
      return getGameWait();
    } catch {
      return null;
    }
  });

  const openGame = useCallback(
    (info: GameWaitInfo) => {
      // 既に同じチャンネルを開いている場合はイベントでパネルを開く
      // (そのページの ?game= 処理はマウント時にしか走らないため)。
      // それ以外の画面では ?game= 付きで遷移し、マウント時の処理が開く。
      try {
        window.dispatchEvent(
          new CustomEvent("app:open-game", {
            detail: { gameId: info.gameId, channelId: info.channelId },
          }),
        );
      } catch {
        /* イベント送信の失敗は遷移で補う */
      }
      router.push(`/servers/${info.serverId}/channels/${info.channelId}?game=${info.gameId}`);
    },
    [router],
  );

  useEffect(() => {
    restoreGameWait();
    setWait(getGameWait());
    const off1 = subscribeGameWait(() => setWait(getGameWait()));
    const off2 = onGameWaitStarted((info) => openGame(info));
    return () => {
      off1();
      off2();
    };
  }, [openGame]);

  if (!wait) return null;
  return (
    <button
      type="button"
      onClick={() => openGame(wait)}
      className="fixed right-4 bottom-4 z-40 flex items-center gap-2 rounded-full px-4 py-3 font-black text-sm text-white shadow-xl transition-transform hover:scale-[1.03] active:scale-95"
      style={{ background: "linear-gradient(135deg,#7c5cff,#ff5c8a)" }}
      title="タップで伝言ゲームのロビーに戻る"
    >
      <span className="relative flex h-2.5 w-2.5">
        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-white opacity-75" />
        <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-white" />
      </span>
      <Gamepad2 size={18} />
      伝言ゲーム待機中
    </button>
  );
}
