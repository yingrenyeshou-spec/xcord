"use client";
import { useState, useRef, useEffect, useMemo } from "react";
import { createPortal } from "react-dom";
import { SmilePlus, Clock, Search, X } from "lucide-react";
import useSWR from "swr";
import { recordEmojiUse } from "@/lib/recentEmojis";
import { useRecentEmojis } from "@/hooks/useRecentEmojis";

const fetcher = (url: string) => fetch(url).then((r) => r.json());

// Discord風にカテゴリ分けした絵文字セット。
// keyword はローマ字/日本語検索の両方に引っかかるよう、簡単なタグを持たせている。
type EmojiEntry = { char: string; keywords: string[] };
type Category = { id: string; label: string; icon: string; emojis: EmojiEntry[] };

const CATEGORIES: Category[] = [
  {
    id: "smileys",
    label: "スマイル & 感情",
    icon: "😀",
    emojis: [
      { char: "😀", keywords: ["smile", "笑顔", "grin"] },
      { char: "😃", keywords: ["smile", "笑"] },
      { char: "😄", keywords: ["smile", "笑"] },
      { char: "😁", keywords: ["grin", "にこ"] },
      { char: "😆", keywords: ["laugh", "爆笑"] },
      { char: "😅", keywords: ["sweat", "汗"] },
      { char: "🤣", keywords: ["rofl", "爆笑"] },
      { char: "😂", keywords: ["joy", "涙"] },
      { char: "🙂", keywords: ["smile"] },
      { char: "😉", keywords: ["wink", "ウィンク"] },
      { char: "😊", keywords: ["blush", "照れ"] },
      { char: "😍", keywords: ["heart eyes", "好き"] },
      { char: "🥰", keywords: ["love", "愛"] },
      { char: "😘", keywords: ["kiss", "キス"] },
      { char: "🤔", keywords: ["thinking", "考え"] },
      { char: "🤨", keywords: ["raised brow"] },
      { char: "😐", keywords: ["neutral"] },
      { char: "🙄", keywords: ["eye roll"] },
      { char: "😏", keywords: ["smirk", "ニヤリ"] },
      { char: "😮", keywords: ["surprise", "驚き"] },
      { char: "😯", keywords: ["hushed"] },
      { char: "😲", keywords: ["astonished"] },
      { char: "🥺", keywords: ["pleading", "うるうる"] },
      { char: "😢", keywords: ["cry", "涙"] },
      { char: "😭", keywords: ["cry", "号泣"] },
      { char: "😤", keywords: ["huff", "ふん"] },
      { char: "😠", keywords: ["angry", "怒り"] },
      { char: "😡", keywords: ["angry", "激怒"] },
      { char: "🤬", keywords: ["cursing"] },
      { char: "😱", keywords: ["scream", "叫び"] },
      { char: "🥵", keywords: ["hot", "暑い"] },
      { char: "🥶", keywords: ["cold", "寒い"] },
      { char: "😎", keywords: ["cool", "サングラス"] },
      { char: "🤩", keywords: ["star struck", "キラキラ"] },
      { char: "🥳", keywords: ["party", "パーティ"] },
      { char: "😴", keywords: ["sleep", "寝る"] },
      { char: "🤯", keywords: ["mind blown", "衝撃"] },
    ],
  },
  {
    id: "gestures",
    label: "ハンドサイン",
    icon: "👍",
    emojis: [
      { char: "👍", keywords: ["thumbs up", "いいね"] },
      { char: "👎", keywords: ["thumbs down"] },
      { char: "👌", keywords: ["ok"] },
      { char: "✌️", keywords: ["peace", "ピース"] },
      { char: "🤞", keywords: ["fingers crossed"] },
      { char: "🤝", keywords: ["handshake", "握手"] },
      { char: "🙏", keywords: ["pray", "祈り"] },
      { char: "👏", keywords: ["clap", "拍手"] },
      { char: "🙌", keywords: ["raise", "万歳"] },
      { char: "💪", keywords: ["muscle", "筋肉"] },
      { char: "🫡", keywords: ["salute", "敬礼"] },
      { char: "🫶", keywords: ["heart hands"] },
    ],
  },
  {
    id: "hearts",
    label: "ハート & シンボル",
    icon: "❤️",
    emojis: [
      { char: "❤️", keywords: ["heart", "赤ハート"] },
      { char: "🧡", keywords: ["heart"] },
      { char: "💛", keywords: ["heart"] },
      { char: "💚", keywords: ["heart"] },
      { char: "💙", keywords: ["heart"] },
      { char: "💜", keywords: ["heart"] },
      { char: "🤍", keywords: ["heart"] },
      { char: "🖤", keywords: ["heart"] },
      { char: "💖", keywords: ["sparkle heart"] },
      { char: "💯", keywords: ["100", "百点"] },
      { char: "✨", keywords: ["sparkle", "キラキラ"] },
      { char: "⭐", keywords: ["star", "星"] },
      { char: "🌟", keywords: ["glowing star"] },
      { char: "🔥", keywords: ["fire", "炎"] },
      { char: "⚡", keywords: ["bolt", "雷"] },
      { char: "💥", keywords: ["boom", "爆発"] },
      { char: "✅", keywords: ["check", "OK"] },
      { char: "❌", keywords: ["cross", "NG"] },
      { char: "❓", keywords: ["question", "はてな"] },
      { char: "❗", keywords: ["excl"] },
    ],
  },
  {
    id: "animals",
    label: "動物 & 自然",
    icon: "🐱",
    emojis: [
      { char: "🐶", keywords: ["dog", "犬"] },
      { char: "🐱", keywords: ["cat", "猫"] },
      { char: "🦊", keywords: ["fox"] },
      { char: "🐻", keywords: ["bear", "熊"] },
      { char: "🐼", keywords: ["panda", "パンダ"] },
      { char: "🐨", keywords: ["koala"] },
      { char: "🐯", keywords: ["tiger"] },
      { char: "🦁", keywords: ["lion"] },
      { char: "🐮", keywords: ["cow"] },
      { char: "🐷", keywords: ["pig"] },
      { char: "🐸", keywords: ["frog"] },
      { char: "🐵", keywords: ["monkey"] },
      { char: "🐧", keywords: ["penguin"] },
      { char: "🐦", keywords: ["bird"] },
      { char: "🦄", keywords: ["unicorn"] },
      { char: "🌸", keywords: ["blossom", "桜"] },
      { char: "🌈", keywords: ["rainbow", "虹"] },
      { char: "☀️", keywords: ["sun", "太陽"] },
      { char: "🌙", keywords: ["moon", "月"] },
      { char: "🌊", keywords: ["wave", "波"] },
    ],
  },
  {
    id: "food",
    label: "食べ物 & 飲み物",
    icon: "🍕",
    emojis: [
      { char: "🍕", keywords: ["pizza"] },
      { char: "🍔", keywords: ["burger", "ハンバーガー"] },
      { char: "🍟", keywords: ["fries"] },
      { char: "🍜", keywords: ["ramen", "ラーメン"] },
      { char: "🍣", keywords: ["sushi", "寿司"] },
      { char: "🍱", keywords: ["bento", "弁当"] },
      { char: "🍙", keywords: ["onigiri", "おにぎり"] },
      { char: "🍩", keywords: ["donut"] },
      { char: "🍰", keywords: ["cake"] },
      { char: "🎂", keywords: ["birthday cake", "誕生日"] },
      { char: "🍫", keywords: ["chocolate"] },
      { char: "🍺", keywords: ["beer", "ビール"] },
      { char: "🍷", keywords: ["wine"] },
      { char: "🍹", keywords: ["cocktail"] },
      { char: "☕", keywords: ["coffee", "コーヒー"] },
      { char: "🍵", keywords: ["tea", "お茶"] },
    ],
  },
  {
    id: "objects",
    label: "アクティビティ & 物",
    icon: "🎮",
    emojis: [
      { char: "🎮", keywords: ["game", "ゲーム"] },
      { char: "🎯", keywords: ["dart"] },
      { char: "🎲", keywords: ["dice"] },
      { char: "🎧", keywords: ["headphones"] },
      { char: "🎵", keywords: ["music"] },
      { char: "🎶", keywords: ["notes"] },
      { char: "🎤", keywords: ["mic"] },
      { char: "📱", keywords: ["phone"] },
      { char: "💻", keywords: ["laptop", "PC"] },
      { char: "⌚", keywords: ["watch"] },
      { char: "🚀", keywords: ["rocket", "ロケット"] },
      { char: "✈️", keywords: ["airplane"] },
      { char: "🏆", keywords: ["trophy", "優勝"] },
      { char: "🎁", keywords: ["gift"] },
      { char: "🎉", keywords: ["party popper"] },
      { char: "💡", keywords: ["idea"] },
      { char: "💰", keywords: ["money"] },
      { char: "📚", keywords: ["books"] },
    ],
  },
];

const ALL_EMOJIS: EmojiEntry[] = CATEGORIES.flatMap((c) => c.emojis);

export default function EmojiPicker({ onSelect, align = "left" }: { onSelect: (emoji: string) => void; align?: "left" | "right" }) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<string>("recent");
  const [query, setQuery] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [anchorRect, setAnchorRect] = useState<DOMRect | null>(null);

  const { data: serverEmojis } = useSWR("/api/emojis", fetcher);
  const recents = useRecentEmojis(40);

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (ref.current && ref.current.contains(e.target as Node)) return;
      const target = e.target as Node | null;
      if (document.querySelector("[data-xcord-emoji-picker]")?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const update = () => {
      const rect = buttonRef.current?.getBoundingClientRect();
      if (rect) setAnchorRect(rect);
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open]);

  // 開いた瞬間、最近使ったものが無ければ最初のカテゴリを既定タブにする
  useEffect(() => {
    if (open) {
      setTab(recents.length > 0 ? "recent" : CATEGORIES[0].id);
      setQuery("");
      setTimeout(() => searchRef.current?.focus(), 30);
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (emoji: string) => {
    onSelect(emoji);
    recordEmojiUse(emoji);
    setOpen(false);
  };

  // 検索結果(絵文字 + サーバー絵文字を横断)
  const searchResults = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return null;
    const uni = ALL_EMOJIS.filter(
      (e) =>
        e.char.includes(q) ||
        e.keywords.some((k) => k.toLowerCase().includes(q))
    );
    const custom = (serverEmojis || []).filter((e: any) =>
      e.name.toLowerCase().includes(q)
    );
    return { uni, custom };
  }, [query, serverEmojis]);

  const currentCategory = CATEGORIES.find((c) => c.id === tab);

  return (
    <div className="relative inline-flex" ref={ref}>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="text-muted hover:text-yellow-400 transition-colors press-scale"
        title="リアクションを追加"
        aria-label="絵文字を追加"
      >
        <SmilePlus size={18} />
      </button>

      {open && anchorRect && typeof document !== "undefined" && createPortal(
        <div
          data-xcord-emoji-picker
          className="modal-panel fixed bg-secondary border border-app rounded-lg shadow-2xl z-[1200] w-[360px] max-w-[min(92vw,360px)] flex flex-col overflow-hidden"
          style={{
            maxHeight: 420,
            left: Math.max(8, Math.min(
              anchorRect.right - (align === "right" ? 360 : 0),
              window.innerWidth - Math.min(360, window.innerWidth - 16)
            )),
            top: Math.max(8, anchorRect.top - 428),
          }}
        >
          {/* 検索バー */}
          <div className="p-2 border-b border-app flex items-center gap-2">
            <Search size={14} className="text-muted shrink-0" />
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="絵文字を検索"
              className="flex-1 bg-transparent outline-none text-sm text-primary placeholder:text-muted"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                className="text-muted hover:text-primary"
                aria-label="検索をクリア"
              >
                <X size={14} />
              </button>
            )}
          </div>

          {/* カテゴリタブ(検索中は隠す) */}
          {!query && (
            <div className="flex items-center gap-0.5 px-2 py-1 border-b border-app overflow-x-auto no-scrollbar">
              <TabButton
                active={tab === "recent"}
                onClick={() => setTab("recent")}
                title="最近使用"
              >
                <Clock size={16} />
              </TabButton>
              {CATEGORIES.map((c) => (
                <TabButton
                  key={c.id}
                  active={tab === c.id}
                  onClick={() => setTab(c.id)}
                  title={c.label}
                >
                  <span className="text-base leading-none">{c.icon}</span>
                </TabButton>
              ))}
              {serverEmojis && serverEmojis.length > 0 && (
                <TabButton
                  active={tab === "server"}
                  onClick={() => setTab("server")}
                  title="サーバー絵文字"
                >
                  <span className="text-base leading-none">🏷️</span>
                </TabButton>
              )}
            </div>
          )}

          {/* 本体 */}
          <div className="overflow-y-auto p-2 flex-1">
            {searchResults ? (
              <>
                <SectionLabel>絵文字</SectionLabel>
                {searchResults.uni.length === 0 ? (
                  <div className="text-xs text-muted px-1 py-2">
                    「{query}」に一致する絵文字はありません
                  </div>
                ) : (
                  <EmojiGrid emojis={searchResults.uni.map((e) => e.char)} onPick={pick} />
                )}
                {searchResults.custom.length > 0 && (
                  <>
                    <SectionLabel>サーバー絵文字</SectionLabel>
                    <CustomEmojiGrid
                      list={searchResults.custom}
                      onPick={(name) => pick(`:${name}:`)}
                    />
                  </>
                )}
              </>
            ) : tab === "recent" ? (
              recents.length > 0 ? (
                <>
                  <SectionLabel>
                    <Clock size={11} className="inline mr-1 -mt-0.5" />
                    最近使用
                  </SectionLabel>
                  <EmojiGrid
                    emojis={recents.map((r) => r.emoji)}
                    onPick={pick}
                    renderCustom={(token) => {
                      // ":name:" 形式ならサーバー絵文字。imageUrl を引く。
                      if (!token.startsWith(":") || !token.endsWith(":")) return null;
                      const name = token.slice(1, -1);
                      const found = (serverEmojis || []).find((e: any) => e.name === name);
                      if (!found) return null;
                      return <img src={found.imageUrl} className="w-7 h-7 object-contain" alt={name} />;
                    }}
                  />
                </>
              ) : (
                <div className="text-xs text-muted px-1 py-6 text-center">
                  絵文字を使うと、ここに履歴が表示されます
                </div>
              )
            ) : tab === "server" ? (
              <>
                <SectionLabel>サーバー絵文字</SectionLabel>
                {serverEmojis && serverEmojis.length > 0 ? (
                  <CustomEmojiGrid list={serverEmojis} onPick={(name) => pick(`:${name}:`)} />
                ) : (
                  <div className="text-xs text-muted px-1 py-2">
                    このサーバーにカスタム絵文字はありません
                  </div>
                )}
              </>
            ) : currentCategory ? (
              <>
                <SectionLabel>{currentCategory.label}</SectionLabel>
                <EmojiGrid
                  emojis={currentCategory.emojis.map((e) => e.char)}
                  onPick={pick}
                />
              </>
            ) : null}
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}

function TabButton({
  children,
  active,
  onClick,
  title,
}: {
  children: React.ReactNode;
  active: boolean;
  onClick: () => void;
  title: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-label={title}
      className={`min-w-[32px] h-8 px-2 rounded-md flex items-center justify-center transition-colors ${
        active ? "accent-bg text-white" : "text-muted hover:bg-tertiary hover:text-primary"
      }`}
    >
      {children}
    </button>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="text-[10px] text-muted px-1 mb-1 mt-1 uppercase font-bold tracking-wider">
      {children}
    </div>
  );
}

function EmojiGrid({
  emojis,
  onPick,
  renderCustom,
}: {
  emojis: string[];
  onPick: (e: string) => void;
  renderCustom?: (token: string) => React.ReactNode;
}) {
  return (
    <div className="grid grid-cols-8 gap-0.5">
      {emojis.map((e, i) => {
        const custom = renderCustom?.(e);
        return (
          <button
            key={`${e}-${i}`}
            type="button"
            onClick={() => onPick(e)}
            className="emoji-btn text-2xl hover:bg-tertiary rounded p-1 transition-colors press-scale flex items-center justify-center aspect-square"
            title={e}
          >
            {custom || e}
          </button>
        );
      })}
    </div>
  );
}

function CustomEmojiGrid({
  list,
  onPick,
}: {
  list: any[];
  onPick: (name: string) => void;
}) {
  return (
    <div className="grid grid-cols-6 gap-1.5">
      {list.map((e: any) => (
        <button
          key={e.id}
          type="button"
          onClick={() => onPick(e.name)}
          className="hover:bg-tertiary rounded p-1 transition-colors press-scale"
          title={`${e.name} (${e.server?.name || "不明なサーバー"})`}
        >
          <img src={e.imageUrl} className="w-9 h-9 object-contain" alt={e.name} />
        </button>
      ))}
    </div>
  );
}
