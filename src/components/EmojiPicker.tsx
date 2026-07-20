"use client";
import { useState, useRef, useEffect } from "react";
import { SmilePlus } from "lucide-react";
import useSWR from "swr";

const EMOJIS = [
  "😀","😂","😍","🤔","😮","😢","😡","👍","👎","❤️","🔥","🎉",
  "👏","🙏","😎","🤯","😭","😴","🤩","😱","💯","✅","❌","👀",
  "🚀","⭐","💡","🎮","🍕","☕","🐱","🐶",
];

const fetcher = (url: string) => fetch(url).then((r) => r.json());

export default function EmojiPicker({ onSelect }: { onSelect: (emoji: string) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const { data: serverEmojis } = useSWR("/api/emojis", fetcher);

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, []);

  return (
    <div className="relative inline-block" ref={ref}>
      <button type="button" onClick={() => setOpen(!open)} className="text-muted hover:text-yellow-400 transition-colors press-scale" title="リアクションを追加">
        <SmilePlus size={18} />
      </button>
      {open && (
        // Discord 風の大きな絵文字ピッカー: ボタンを一回り大きく、サーバー絵文字は 32px グリッドで
        // 押しやすいサイズにする。
        <div className="modal-panel absolute bottom-full mb-2 left-0 bg-secondary border border-app rounded-lg p-2 shadow-xl z-50 w-80 max-h-[360px] overflow-y-auto">
          <div className="grid grid-cols-8 gap-1">
            {EMOJIS.map((e) => (
              <button key={e} type="button"
                onClick={() => { onSelect(e); setOpen(false); }}
                className="emoji-btn text-2xl hover:bg-tertiary rounded p-1 transition-colors press-scale">
                {e}
              </button>
            ))}
          </div>
          {serverEmojis && serverEmojis.length > 0 && (
            <div className="mt-2 pt-2 border-t border-app">
              <div className="text-[10px] text-muted px-1 mb-1 uppercase font-bold tracking-wider">サーバー絵文字</div>
              <div className="grid grid-cols-6 gap-1.5">
                {serverEmojis.map((e: any) => (
                  <button key={e.id} type="button"
                    onClick={() => { onSelect(`:${e.name}:`); setOpen(false); }}
                    className="hover:bg-tertiary rounded p-1 transition-colors press-scale"
                    title={`${e.name} (${e.server?.name || "不明なサーバー"})`}>
                    <img src={e.imageUrl} className="w-9 h-9 object-contain" alt={e.name} />
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
