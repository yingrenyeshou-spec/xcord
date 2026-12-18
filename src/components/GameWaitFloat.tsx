// 伝言ゲームのロビー待機中フローティング表示。(main) レイアウトに置き、
// チャンネル→タイムライン等の画面遷移でも残る。タップでロビーに戻り、
// ゲームが始まると自動でゲーム画面へ戻る。
"use client";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Gamepad2, X } from "lucide-react";
import {
  getGameWait,
  stopGameWait,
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
    // restoreGameWait は TTL＋REST 検証のため非同期。検証が終わるまで
    // 待機は表示しない (古いエントリが一瞬出るのを防ぐ)。
    let alive = true;
    void restoreGameWait().then(() => {
      if (alive) setWait(getGameWait());
    });
    const off1 = subscribeGameWait(() => setWait(getGameWait()));
    const off2 = onGameWaitStarted((info) => openGame(info));
    return () => {
      alive = false;
      off1();
      off2();
    };
  }, [openGame]);

  if (!wait) return null;
  return (
    <div className="fixed right-4 bottom-20 z-40 flex items-center gap-1.5">
    <button
      type="button"
      onClick={() => openGame(wait)}
      // #24: 常に bottom-20 (画面下端から 80px)。ビデオ通話 FAB
      // (GameVideoCall: fixed right-3 bottom-3 w-12 h-12 = 下端から
      // 12〜60px) と右下隅で重なるため、常に FAB 分だけ上に置く。
      // FAB の表示は GameVideoCall 内部の open state に依存し、こちら
      // からは観測できない (両者は (main)/layout.tsx の兄弟で、prop を
      // 渡すにはレイアウトの変更が要る)。パス名だけでの出し分けは、
      // 通話ウィンドウを開いたとき FAB が消えるのにウィンドウ自体が
      // 右下に残るため誤判定になる。常時ずらしなら表示の有無に関わらず
      // 重ならず、通話ボタンが無いときも表示は崩れない (80px 上に浮く
      // だけ)。モバイルも同じ bottom-20 で FAB (48px) と 20px 空く。
      className="flex items-center gap-2 rounded-full px-4 py-3 font-black text-sm text-white shadow-xl transition-transform hover:scale-[1.03] active:scale-95"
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
    <button
      type="button"
      onClick={() => stopGameWait()}
      aria-label="待機をやめる"
      title="待機をやめる（ゲームからは抜けません）"
      className="flex h-9 w-9 items-center justify-center rounded-full bg-black/55 text-white shadow-xl transition-transform hover:scale-105 active:scale-95"
    >
      <X size={16} />
    </button>
    </div>
  );
}
