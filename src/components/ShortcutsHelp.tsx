"use client";
import { useEffect, useState } from "react";
import { Keyboard } from "lucide-react";
import { CHAT_COMMANDS } from "@/lib/chatCommands";

// Discordの「キーボードショートカット」設定画面を参考にした、
// このアプリで使えるキーボードショートカット & チャットコマンドの一覧モーダル。
// Shift+/ ("?") キー、またはサイドバーのボタンから開く。
const KEY_SHORTCUTS: { keys: string[]; desc: string }[] = [
  { keys: ["Ctrl", "K"], desc: "クイック切り替え(サーバー・チャンネル・DM・ユーザーへジャンプ)" },
  { keys: ["Shift", "?"], desc: "このショートカット一覧を開く" },
  { keys: ["Enter"], desc: "投稿・メッセージを送信" },
  { keys: ["Shift", "Enter"], desc: "投稿欄・複数行入力欄で改行" },
  { keys: ["Esc"], desc: "開いているモーダル・入力候補を閉じる" },
  { keys: ["↑", "↓"], desc: "メンション・絵文字・コマンド候補を選択" },
];

export default function ShortcutsHelp() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const keyHandler = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing = !!target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      if (!typing && e.key === "?") {
        e.preventDefault();
        setOpen(true);
      }
      if (e.key === "Escape") setOpen(false);
    };
    const openHandler = () => setOpen(true);
    window.addEventListener("keydown", keyHandler);
    window.addEventListener("app:shortcuts-open", openHandler);
    return () => {
      window.removeEventListener("keydown", keyHandler);
      window.removeEventListener("app:shortcuts-open", openHandler);
    };
  }, []);

  if (!open) return null;

  return (
    <div className="modal-overlay fixed inset-0 bg-black/60 flex items-center justify-center z-[95]" onClick={() => setOpen(false)}>
      <div className="modal-panel card w-full max-w-md max-h-[80vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <h3 className="font-bold mb-3 flex items-center gap-2">
          <Keyboard size={18} /> ショートカット
        </h3>

        <div className="text-[11px] font-bold text-muted uppercase tracking-wide mb-2">キーボード</div>
        <div className="space-y-2 mb-4">
          {KEY_SHORTCUTS.map((s, i) => (
            <div key={i} className="flex items-center justify-between gap-3 text-sm">
              <span className="text-muted flex-1">{s.desc}</span>
              <span className="flex items-center gap-1 shrink-0">
                {s.keys.map((k, ki) => (
                  <kbd key={ki} className="text-[11px] border border-app rounded px-1.5 py-0.5 bg-tertiary">
                    {k}
                  </kbd>
                ))}
              </span>
            </div>
          ))}
        </div>

        <div className="text-[11px] font-bold text-muted uppercase tracking-wide mb-2">チャットコマンド</div>
        <div className="text-xs text-muted mb-2">投稿欄・メッセージ欄の先頭で「/」を入力すると候補が出ます</div>
        <div className="space-y-2">
          {CHAT_COMMANDS.map((c) => (
            <div key={c.command} className="flex items-center justify-between gap-3 text-sm">
              <span className="text-muted flex-1">{c.description}</span>
              <kbd className="text-[11px] font-mono border border-app rounded px-1.5 py-0.5 bg-tertiary shrink-0">{c.usage}</kbd>
            </div>
          ))}
        </div>

        <div className="flex justify-end mt-4">
          <button className="btn-ghost" onClick={() => setOpen(false)}>
            閉じる
          </button>
        </div>
      </div>
    </div>
  );
}
