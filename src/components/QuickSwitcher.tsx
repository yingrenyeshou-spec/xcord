"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import useSWR from "swr";
import { Search, Home, Bell, Mail, Settings, Compass, Bookmark, Users, Hash, Volume2, Keyboard } from "lucide-react";
import Avatar from "./Avatar";

const fetcher = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
};

type SwitcherItem = {
  id: string;
  label: string;
  sub?: string;
  href?: string;
  action?: () => void;
  icon?: React.ReactNode;
  avatarUrl?: string | null;
  keywords?: string;
};

// Discordの「クイック切り替え(Ctrl+K)」を参考にした、サーバー・チャンネル・DM・ユーザー・
// 主要画面へすぐ移動できるコマンドパレット。Ctrl/Cmd+K、またはサイドバーの検索ボタンで開く。
export default function QuickSwitcher() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const [userResults, setUserResults] = useState<SwitcherItem[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  const { data: servers } = useSWR(open ? "/api/servers" : null, fetcher);
  const { data: conversations } = useSWR(open ? "/api/dm" : null, fetcher);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((o) => !o);
      } else if (e.key === "Escape" && open) {
        setOpen(false);
      }
    };
    const openHandler = () => setOpen(true);
    window.addEventListener("keydown", handler);
    window.addEventListener("app:quickswitcher-open", openHandler);
    return () => {
      window.removeEventListener("keydown", handler);
      window.removeEventListener("app:quickswitcher-open", openHandler);
    };
  }, [open]);

  useEffect(() => {
    if (open) {
      setQuery("");
      setHighlight(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  // ユーザー検索(デバウンス付き)
  useEffect(() => {
    if (!open || query.trim().length === 0) {
      setUserResults([]);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(`/api/users/search?q=${encodeURIComponent(query.trim())}`, { signal: controller.signal });
        if (!res.ok) return;
        const data = await res.json();
        setUserResults(
          Array.isArray(data)
            ? data.slice(0, 5).map((u: any) => ({
                id: `user-${u.id}`,
                label: u.displayName,
                sub: `@${u.username}`,
                href: `/profile/${u.username}`,
                avatarUrl: u.avatarUrl,
              }))
            : []
        );
      } catch {
        // AbortError は無視(入力中の中間リクエストのキャンセル)
      }
    }, 150);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, query]);

  const staticItems: SwitcherItem[] = useMemo(
    () => [
      { id: "nav-home", label: "ホーム", href: "/home", icon: <Home size={16} /> },
      { id: "nav-explore", label: "話題を検索", href: "/explore", icon: <Compass size={16} /> },
      { id: "nav-notifications", label: "通知", href: "/notifications", icon: <Bell size={16} /> },
      { id: "nav-dm", label: "メッセージ", href: "/dm", icon: <Mail size={16} /> },
      { id: "nav-bookmarks", label: "ブックマーク", href: "/bookmarks", icon: <Bookmark size={16} /> },
      { id: "nav-friends", label: "フレンド", href: "/friends", icon: <Users size={16} /> },
      { id: "nav-settings", label: "設定", href: "/settings", icon: <Settings size={16} /> },
      { id: "nav-discover", label: "サーバーを探す", href: "/servers/discover", icon: <Compass size={16} /> },
      {
        id: "nav-shortcuts",
        label: "ショートカット一覧を開く",
        icon: <Keyboard size={16} />,
        action: () => window.dispatchEvent(new CustomEvent("app:shortcuts-open")),
      },
    ],
    []
  );

  const channelItems: SwitcherItem[] = useMemo(() => {
    const items: SwitcherItem[] = [];
    // /api/servers は 401 などで { error } を返すことがある。配列でなければ空扱い。
    for (const s of Array.isArray(servers) ? servers : []) {
      for (const c of s.channels || []) {
        items.push({
          id: `channel-${c.id}`,
          label: c.name,
          sub: s.name,
          href: `/servers/${s.id}/channels/${c.id}`,
          icon: c.type === "voice" ? <Volume2 size={16} /> : <Hash size={16} />,
          keywords: `${s.name} ${c.name}`,
        });
      }
    }
    return items;
  }, [servers]);

  const dmItems: SwitcherItem[] = useMemo(
    () =>
      // /api/dm は 401 などで { error } を返すことがある。配列でなければ空扱い
      // （でないと (conversations || []).map が「b.map is not a function」で落ちる）。
      (Array.isArray(conversations) ? conversations : []).map((c: any) => ({
        id: `dm-${c.partner.id}`,
        label: c.partner.displayName,
        sub: `@${c.partner.username}`,
        href: `/dm/${c.partner.id}`,
        avatarUrl: c.partner.avatarUrl,
        keywords: `${c.partner.displayName} ${c.partner.username}`,
      })),
    [conversations]
  );

  const q = query.trim().toLowerCase();
  const filteredStatic = q ? staticItems.filter((i) => i.label.toLowerCase().includes(q)) : staticItems;
  const filteredChannels = q
    ? channelItems.filter((i) => (i.keywords || i.label).toLowerCase().includes(q))
    : channelItems.slice(0, 6);
  const filteredDms = q ? dmItems.filter((i) => (i.keywords || i.label).toLowerCase().includes(q)) : dmItems.slice(0, 6);

  const sections = [
    { title: "ユーザー", items: userResults },
    { title: "移動", items: filteredStatic },
    { title: "サーバー・チャンネル", items: filteredChannels },
    { title: "ダイレクトメッセージ", items: filteredDms },
  ].filter((s) => s.items.length > 0);

  const flatItems = sections.flatMap((s) => s.items);

  const go = (item: SwitcherItem) => {
    setOpen(false);
    if (item.action) item.action();
    else if (item.href) router.push(item.href);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlight((h) => Math.min(h + 1, Math.max(flatItems.length - 1, 0)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlight((h) => Math.max(h - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (flatItems[highlight]) go(flatItems[highlight]);
    }
  };

  if (!open) return null;

  let runningIndex = -1;

  return (
    <div className="modal-overlay fixed inset-0 bg-black/60 flex items-start justify-center pt-[12vh] z-[90]" onClick={() => setOpen(false)}>
      <div className="modal-panel card w-full max-w-lg p-0 overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 px-4 py-3 border-b border-app">
          <Search size={16} className="text-muted shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setHighlight(0);
            }}
            onKeyDown={handleKeyDown}
            placeholder="サーバー・チャンネル・DM・ユーザーへ移動..."
            className="flex-1 bg-transparent outline-none text-sm"
          />
          <kbd className="text-[10px] text-muted border border-app rounded px-1.5 py-0.5 shrink-0">Esc</kbd>
        </div>
        <div className="max-h-[50vh] overflow-y-auto py-1">
          {flatItems.length === 0 && <div className="px-4 py-6 text-center text-sm text-muted">見つかりませんでした</div>}
          {sections.map((section) => (
            <div key={section.title}>
              <div className="px-4 pt-2 pb-1 text-[11px] font-bold text-muted uppercase tracking-wide">{section.title}</div>
              {section.items.map((item) => {
                runningIndex++;
                const index = runningIndex;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onMouseEnter={() => setHighlight(index)}
                    onClick={() => go(item)}
                    className={`w-full flex items-center gap-3 px-4 py-2 text-left text-sm transition-colors ${
                      index === highlight ? "bg-tertiary" : "hover:bg-tertiary/60"
                    }`}
                  >
                    {item.avatarUrl !== undefined ? (
                      <Avatar src={item.avatarUrl} name={item.label} size={24} />
                    ) : (
                      <span className="text-muted shrink-0">{item.icon}</span>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium leading-tight">{item.label}</div>
                      {item.sub && <div className="truncate text-xs text-muted leading-tight">{item.sub}</div>}
                    </div>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
        <div className="px-4 py-2 border-t border-app flex items-center gap-3 text-[11px] text-muted">
          <span className="flex items-center gap-1">
            <kbd className="border border-app rounded px-1">↑↓</kbd> 選択
          </span>
          <span className="flex items-center gap-1">
            <kbd className="border border-app rounded px-1">Enter</kbd> 移動
          </span>
        </div>
      </div>
    </div>
  );
}
