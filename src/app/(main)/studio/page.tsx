"use client";
import AiStudioChat from "@/components/AiStudioChat";

// Xcord AI Studio: チャット・コード生成・画像生成をひとつの画面にまとめたページ。
// (以前は「AIチャット」「画像生成」の2タブに分かれていたが、Grokのように
// 単一の会話画面の中でモードを切り替えられる形に統合した。会話履歴の管理・
// タイトル付け・サイドバーなどはすべて AiStudioChat 側で完結する。)
export default function StudioPage() {
  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <AiStudioChat />
    </div>
  );
}
