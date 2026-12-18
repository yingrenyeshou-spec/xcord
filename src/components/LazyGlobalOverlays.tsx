"use client";
// 全画面共通レイアウトに常駐するオーバーレイ類 (クイック切替・ショートカット
// ヘルプ・投稿モーダル) の遅延読み込み。
//
// どれも「開いたときだけ使う」部品なのに静的importだと、全ページの初期JSに
// 含まれてしまう。dynamic import にして初期バンドルから外し、ハイドレーション
// 後に読み込む (開く操作はイベント経由のため、読み込み完了後は従来通り動く)。
import dynamic from "next/dynamic";

const QuickSwitcher = dynamic(() => import("@/components/QuickSwitcher"), { ssr: false });
const ShortcutsHelp = dynamic(() => import("@/components/ShortcutsHelp"), { ssr: false });
const ComposePostModal = dynamic(() => import("@/components/ComposePostModal"), { ssr: false });

export default function LazyGlobalOverlays() {
  return (
    <>
      <QuickSwitcher />
      <ShortcutsHelp />
      <ComposePostModal />
    </>
  );
}
