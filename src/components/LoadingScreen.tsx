"use client";
import { useMemo } from "react";

// Discordの起動画面にある小ネタメッセージ("Wumpusと友達になっています…"等)を意識した、
// ソーシャルハブ版のロード中メッセージ集。ページを開くたびにランダムで1つ選ばれる。
const LOADING_MESSAGES = [
  "ソシャってる?",
  "サーバーの空気を読み込んでいます…",
  "絵文字を並べ直しています…",
  "オンライン状態を数えています…",
  "メンションを呼び出しています…",
  "今日のノリを準備中…",
  "誰かのタイピングを検知しました…",
  "ボイスチャンネルを温めています…",
];

export default function LoadingScreen({ className = "" }: { className?: string }) {
  // レンダーの度に変わってチラつくと落ち着かないので、マウント時に1つだけ選んで固定する
  const message = useMemo(
    () => LOADING_MESSAGES[Math.floor(Math.random() * LOADING_MESSAGES.length)],
    []
  );

  return (
    <div className={`flex flex-col items-center justify-center gap-3 p-8 text-muted animate-fade-in ${className}`}>
      <span className="w-6 h-6 rounded-full border-2 border-current border-t-transparent animate-spin opacity-70" />
      <span className="text-sm">{message}</span>
    </div>
  );
}
