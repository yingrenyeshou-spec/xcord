"use client";
// ゲームハブ（/games）。ひとりでも、同じ画面でふたりでも遊べるミニゲーム集。
import { Gamepad2 } from "lucide-react";
import GamesHub from "@/components/games/GamesHub";

export default function GamesPage() {
  return (
    <div className="flex-1 overflow-y-auto">
      <div className="sticky top-0 z-10 bg-primary/80 backdrop-blur border-b border-app px-4 py-3 flex items-center gap-2">
        <Gamepad2 size={18} />
        <h1 className="font-bold text-lg">ゲーム</h1>
      </div>
      <div className="p-4 sm:p-6 w-full max-w-7xl">
        <GamesHub />
      </div>
    </div>
  );
}
