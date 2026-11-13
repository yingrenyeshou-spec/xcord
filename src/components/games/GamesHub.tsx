"use client";
// ゲームハブ（/games）。ひとりでも、同じ画面でふたりでも遊べるミニゲーム集。
// 各ゲームは src/components/games/ のローカル対戦コンポーネントで、
// サーバー通信・ソケットは使わない。オンライン対戦は今後の拡張。
import { useState } from "react";
import { ArrowLeft, CircleDot, Gamepad2, Hash, LayoutGrid, Play, RefreshCw, User, Users, type LucideIcon } from "lucide-react";
import TicTacToe from "./TicTacToe";
import ConnectFour from "./ConnectFour";
import Reversi from "./Reversi";
import Game2048 from "./Game2048";

type GameId = "tictactoe" | "connectfour" | "reversi" | "game2048";

const GAMES: { id: GameId; title: string; desc: string; players: string; icon: LucideIcon }[] = [
  { id: "tictactoe", title: "三目並べ", desc: "3×3のマスに ○× を並べる、定番の対戦ゲーム", players: "CPU対戦・2人対戦", icon: Hash },
  { id: "connectfour", title: "四目並べ", desc: "コマを落として4つ並べる、頭脳戦の対戦ゲーム", players: "CPU対戦・2人対戦", icon: CircleDot },
  { id: "reversi", title: "リバーシ", desc: "石をひっくり返して陣地を奪う、奥深い対戦ゲーム", players: "CPU対戦・2人対戦", icon: RefreshCw },
  { id: "game2048", title: "2048", desc: "数字を合体させて2048を目指す、ひとり用パズル", players: "ひとり用", icon: LayoutGrid },
];

export default function GamesHub() {
  const [activeId, setActiveId] = useState<GameId | null>(null);
  const active = GAMES.find((g) => g.id === activeId);

  // ゲームを開いているときは一覧の代わりにゲーム本体を表示する。
  if (active) {
    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={() => setActiveId(null)}
          className="btn-ghost border border-app text-sm inline-flex items-center gap-1.5"
        >
          <ArrowLeft size={16} /> 一覧に戻る
        </button>
        <div className="flex items-center gap-2">
          <active.icon size={22} className="accent" />
          <h2 className="font-bold text-lg">{active.title}</h2>
          <span className="text-xs text-muted inline-flex items-center gap-1">
            {active.players.includes("ひとり") ? <User size={13} /> : <Users size={13} />}
            {active.players}
          </span>
        </div>
        <div className="game-card">
          {activeId === "tictactoe" && <TicTacToe />}
          {activeId === "connectfour" && <ConnectFour />}
          {activeId === "reversi" && <Reversi />}
          {activeId === "game2048" && <Game2048 />}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">
        ひとりでも、同じ画面でふたりでも遊べます。オンライン対戦はこれから追加予定です。
      </p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {GAMES.map((g) => (
          <button
            key={g.id}
            type="button"
            onClick={() => setActiveId(g.id)}
            className="card text-left space-y-3 hover:border-accent transition-colors press-scale"
          >
            <div className="flex items-center gap-3">
              <span className="w-12 h-12 rounded-2xl bg-accent/15 flex items-center justify-center shrink-0">
                <g.icon size={26} className="accent" />
              </span>
              <span className="min-w-0">
                <span className="block font-bold text-base">{g.title}</span>
                <span className="block text-xs text-muted inline-flex items-center gap-1">
                  {g.players.includes("ひとり") ? <User size={12} /> : <Users size={12} />}
                  {g.players}
                </span>
              </span>
            </div>
            <span className="block text-sm text-muted">{g.desc}</span>
            <span className="game-btn-primary w-full py-2.5 rounded-xl font-bold text-sm inline-flex items-center justify-center gap-1.5">
              <Play size={16} /> 遊ぶ
            </span>
          </button>
        ))}
      </div>
      <p className="text-xs text-muted inline-flex items-center gap-1.5">
        <Gamepad2 size={14} /> 伝言ゲームはサーバー内のチャンネルから遊べます。
      </p>
    </div>
  );
}
