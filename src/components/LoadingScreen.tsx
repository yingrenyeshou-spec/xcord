"use client";
import { useMemo } from "react";
import { LogoMark } from "./Logo";

// Discord の起動画面にある小ネタメッセージを意識した、Xcord 版のロード中メッセージ集。
const LOADING_MESSAGES = [
  "ソシャってる?",
  "サーバーの空気を読み込んでいます…",
  "絵文字を並べ直しています…",
  "オンライン状態を数えています…",
  "メンションを呼び出しています…",
  "今日のノリを準備中…",
  "誰かのタイピングを検知しました…",
  "ボイスチャンネルを温めています…",
  "タイムラインを最適化しています…",
  "Xcord AIを起動中…",
  "音符を並べ直しています…♪",
  "スピーカーを温めています…",
  "次の曲をこっそり選んでいます…",
  "リズムを合わせています… 1、2、3、4!",
  "サビの盛り上がりを探しています…",
  "誰かの「いいね」を届けています…",
  "タイムラインの裏側を磨いています…",
  "今日の 1 曲目を決めています…",
];

export default function LoadingScreen({ className = "", fullPage = false }: { className?: string; fullPage?: boolean }) {
  const message = useMemo(
    () => LOADING_MESSAGES[Math.floor(Math.random() * LOADING_MESSAGES.length)],
    []
  );

  if (fullPage) {
    return (
      <div className={`min-h-screen flex flex-col items-center justify-center gap-5 bg-primary animate-fade-in ${className}`}>
        <div className="relative">
          <LogoMark size={64} rounded="rounded-[18px]" />
          {/* ローディングリング */}
          <span
            className="absolute inset-[-6px] rounded-[24px] border-2 border-transparent border-t-[var(--accent)] animate-spin"
            style={{ animationDuration: "1.1s" }}
          />
        </div>
        <span className="text-sm text-muted">{message}</span>
        {/* CSS だけのイコライザー風バー (読み込み中は動く)。 */}
        <span className="music-eq" aria-hidden="true">
          <span className="music-eq-bar" style={{ animationDelay: "0s" }} />
          <span className="music-eq-bar" style={{ animationDelay: ".18s" }} />
          <span className="music-eq-bar" style={{ animationDelay: ".09s" }} />
          <span className="music-eq-bar" style={{ animationDelay: ".27s" }} />
        </span>
      </div>
    );
  }

  return (
    <div className={`flex flex-col items-center justify-center gap-3 p-8 text-muted animate-fade-in ${className}`}>
      <span className="w-6 h-6 rounded-full border-2 border-current border-t-transparent animate-spin opacity-70" />
      <span className="text-sm">{message}</span>
    </div>
  );
}
