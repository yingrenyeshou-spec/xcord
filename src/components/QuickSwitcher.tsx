"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import useSWR from "swr";
import { Search, Home, Bell, Mail, Settings, Compass, Bookmark, Users, Hash, Volume2, Keyboard, Radio } from "lucide-react";
import Avatar from "./Avatar";
import { registerEsc } from "@/lib/escStack";
import { useSession } from "next-auth/react";

type SwitcherKind = "channel" | "voice" | "dm" | "user" | "nav" | "server";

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
  kind?: SwitcherKind;
};

// Discordの「クイック切り替え(Ctrl+K)」を参考にした、サーバー・チャンネル・DM・ユーザー・
// 主要画面へすぐ移動できるコマンドパレット。Ctrl/Cmd+K、またはサイドバーの検索ボタンで開く。
export default function QuickSwitcher() {
  const router = useRouter();
  const { data: session } = useSession();
  const meId = session?.user?.id ?? null;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  // 2026-12-13 連続スイープ 2341 #38: highlight は index ではなく
  // 項目 id で保持する。ユーザー候補が後から到着して一覧の並びが
  // 変わっても、選択中の項目が別項目へずれない (null は先頭)。
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [userResults, setUserResults] = useState<SwitcherItem[]>([]);
  // 2026-12-10 連続スイープ 2341 #6: ユーザー検索の失敗表示。
  // 従来は !res.ok で結果を空にするだけで、429 時も「見つかりませんでした」
  // になり制限か不一致か区別できなかった（1541 #12 と同クラス）。
  const [userSearchError, setUserSearchError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef(new Map<string, HTMLButtonElement>());
  // D3: 直近の移動履歴（localStorage、最大8件）。クエリが空のときに「最近」として出す。
  // 2026-12-13 連続スイープ 1541 #64: 履歴キーはアカウント別にする。
  // 従来はアカウント共通で、切替後に前任者のDM相手・チャンネル名が見えた。
  // 未ログイン時は履歴を読まない・書かない。旧共通キーは開いたときに消す。
  const LEGACY_HISTORY_KEY = "xcord:quickswitcher-history";
  const HISTORY_KEY = meId ? `xcord:quickswitcher-history:${meId}` : null;
  type HistoryEntry = { id: string; label: string; sub?: string; href: string; kind: SwitcherKind; avatarUrl?: string | null };
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  // 2026-12-13 連続スイープ 1541 #72: 履歴行は全フィールドを型検証する
  // (壊れた行で表示・移動が誤動作しないように)。
  const isValidHistoryEntry = (h: any): h is HistoryEntry =>
    !!h &&
    typeof h.id === "string" && h.id.length > 0 &&
    typeof h.label === "string" && h.label.length > 0 &&
    typeof h.href === "string" && h.href.startsWith("/") && !h.href.startsWith("//") &&
    ["channel", "voice", "dm", "user", "nav", "server"].includes(h.kind) &&
    (h.sub === undefined || typeof h.sub === "string") &&
    (h.avatarUrl === undefined || h.avatarUrl === null || typeof h.avatarUrl === "string");

  // 2026-12-07 連続スイープ 1541 #11: 500/401 時に開いている間ずっと
  // 無限リトライしないよう shouldRetryOnError: false を付ける
  // (2341 #9 の blitz C2 修正と同じ方式)。
  const { data: serversData, error: serversError } = useSWR(open ? "/api/servers" : null, fetcher, { shouldRetryOnError: false });
  const { data: conversationsData, error: conversationsError } = useSWR(open ? "/api/dm" : null, fetcher, { shouldRetryOnError: false });
  // 2026-12-13 連続スイープ 2341 #37: サーバー／DM 一覧の取得失敗を
  // 無言で「見つかりませんでした」にしない。失敗時は SWR キャッシュの
  // 旧行も出さず (undefined 扱い)、エラー行を表示する。履歴の
  // 突き合わせも undefined 判定で自然に止まる。
  const servers = serversError ? undefined : serversData;
  const conversations = conversationsError ? undefined : conversationsData;
  const listLoadError = !!(serversError || conversationsError);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((o) => !o);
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

  // D3: Esc は優先順位スタックへ（モーダル扱い・優先度100）。
  useEffect(() => {
    if (!open) return;
    return registerEsc({
      id: "quickswitcher",
      priority: 100,
      close: () => {
        setOpen(false);
        return true;
      },
    });
  }, [open ]);

  // 2026-12-13 連続スイープ 1541 #64: アカウントが変わったら表示中の
  // 履歴も即消す (開いたまま切替えた場合に前任者の行を残さない)。
  useEffect(() => {
    setHistory([]);
  }, [meId]);

  // D3: 開くたびに履歴を読み直す。
  // 2026-12-07 連続スイープ 2341 #26: 読み直し時に href の無い死んだ行を
  // 落とす（#25 の修正前に保存された { href: undefined } の残り）。
  useEffect(() => {
    if (!open) return;
    try { localStorage.removeItem(LEGACY_HISTORY_KEY); } catch {}
    if (!HISTORY_KEY) {
      setHistory([]);
      return;
    }
    try {
      const parsed = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
      setHistory(Array.isArray(parsed) ? parsed.filter(isValidHistoryEntry) : []);
    } catch {
      setHistory([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, HISTORY_KEY]);

  // 2026-12-07 連続スイープ 2341 #26: サーバー／DM 一覧が読めたら履歴を
  // 現在のものと突き合わせて絞り、退出・削除したサーバー／チャンネルや
  // DM相手の死んだ行を消す（localStorage 側も書き戻す）。読込前は絞らない。
  useEffect(() => {
    if (!open || servers === undefined || conversations === undefined) return;
    const validIds = new Set<string>([
      ...(Array.isArray(servers) ? servers : []).flatMap((s: any) => [`server-${s.id}`, ...(s.channels || []).map((c: any) => `channel-${c.id}`)]),
      ...(Array.isArray(conversations) ? conversations : []).map((c: any) => `dm-${c.partner.id}`),
    ]);
    setHistory((prev) => {
      const next = prev.filter((h) => {
        if (!h.href) return false;
        if (h.kind === "server" || h.kind === "channel" || h.kind === "voice" || h.kind === "dm") return validIds.has(h.id);
        return true;
      });
      if (next.length !== prev.length && HISTORY_KEY) {
        try { localStorage.setItem(HISTORY_KEY, JSON.stringify(next)); } catch {}
      }
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, servers, conversations, HISTORY_KEY]);

  // 2026-12-09 連続スイープ 0741 #8: ユーザー行も開くときに現在値で検証する。
  // user 行の id は `user-<ユーザーID>`、href は保存時の `/profile/<ユーザー名>`。
  // 既存の GET /api/users/id/[id] で現在のユーザー名・表示名を引き、改名して
  // いれば href・ラベルを張り替える。404（削除済み）の行だけ落とす。
  // 429 等の一時的な失敗では行を残す（誤って消さない）。履歴は最大8件のため
  // 1回の開示で最大8リクエスト（30回/分のバケット内）。
  // id にユーザーIDが無い古い行は href のユーザー名で /api/users/[username]
  // に問い合わせ、404 なら落とす。ユーザー検索のデバウンス effect とは
  // 別系統（history を読むだけ）で干渉しない。
  const userHistoryValidatedRef = useRef("");
  useEffect(() => {
    if (!open) {
      userHistoryValidatedRef.current = "";
      return;
    }
    const userRows = history.filter((h) => h.kind === "user" && h.href);
    if (userRows.length === 0) return;
    const key = JSON.stringify(userRows.map((h) => [h.id, h.href]));
    if (userHistoryValidatedRef.current === key) return;
    let cancelled = false;
    (async () => {
      const results = await Promise.all(
        userRows.map(async (h) => {
          const idMatch = h.id.match(/^user-(.+)$/);
          try {
            if (idMatch) {
              const res = await fetch(`/api/users/id/${encodeURIComponent(idMatch[1])}`);
              if (res.status === 404) return { h, drop: true as const };
              if (!res.ok) return { h, keep: true as const };
              const u = await res.json();
              if (!u?.username) return { h, keep: true as const };
              return { h, user: u as { username: string; displayName: string; avatarUrl?: string | null } };
            }
            const nameMatch = h.href.match(/^\/profile\/([^/?#]+)$/);
            if (!nameMatch) return { h, keep: true as const };
            const res = await fetch(`/api/users/${encodeURIComponent(decodeURIComponent(nameMatch[1]))}`);
            if (res.status === 404) return { h, drop: true as const };
            return { h, keep: true as const };
          } catch {
            return { h, keep: true as const };
          }
        })
      );
      if (cancelled) return;
      // 検証後の user 行キー（再 fetch 防止用。反映後の history と一致する想定）。
      const rewritten = userRows.flatMap((h) => {
        const r = results.find((x) => x.h === h);
        if (!r) return [h];
        if ("drop" in r) return [];
        if ("user" in r) {
          return [{ ...h, href: `/profile/${r.user.username}`, label: r.user.displayName || h.label, sub: `@${r.user.username}`, avatarUrl: r.user.avatarUrl ?? h.avatarUrl }];
        }
        return [h];
      });
      userHistoryValidatedRef.current = JSON.stringify(rewritten.map((h) => [h.id, h.href]));
      setHistory((prev) => {
        let changed = false;
        const next = prev.flatMap((h) => {
          const r = results.find((x) => x.h === h);
          if (!r) return [h];
          if ("drop" in r) {
            changed = true;
            return [];
          }
          if ("user" in r) {
            const newHref = `/profile/${r.user.username}`;
            const newSub = `@${r.user.username}`;
            // 2026-12-13 連続スイープ 2341 #56: アバターだけ変わった
            // 場合も changed にする (従来は履歴アバターが古いまま残った)。
            if (newHref !== h.href || r.user.displayName !== h.label || newSub !== h.sub || (r.user.avatarUrl && r.user.avatarUrl !== h.avatarUrl)) {
              changed = true;
              return [{ ...h, href: newHref, label: r.user.displayName || h.label, sub: newSub, avatarUrl: r.user.avatarUrl ?? h.avatarUrl }];
            }
          }
          return [h];
        });
        if (changed) {
          if (HISTORY_KEY) {
            try {
              localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
            } catch {}
          }
          return next;
        }
        return prev;
      });
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, history, HISTORY_KEY]);

  // D3: プレフィックス絞り込み（Discord）。# チャンネル / @ ユーザー・DM / ! ボイス / * サーバー。
  const rawQuery = query.trim();
  const prefixMode = rawQuery[0] === "#" || rawQuery[0] === "@" || rawQuery[0] === "!" || rawQuery[0] === "*"
    ? (rawQuery[0] as "#" | "@" | "!" | "*")
    : null;
  const searchTerm = prefixMode ? rawQuery.slice(1).trim() : rawQuery;

  useEffect(() => {
    if (open) {
      setQuery("");
      setHighlightId(null);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  // ユーザー検索(デバウンス付き)
  useEffect(() => {
    if (!open || searchTerm.length === 0) {
      setUserResults([]);
      return;
    }
    // 2026-12-11 連続スイープ 0741 #11: #/!/ * の絞り込み中はユーザー検索を
    // 叩かない。表示側はユーザー欄を空にするため、叩いても結果は捨てられ、
    // 共有の user-search 枠 (30回/分) だけを消費していた。
    if (prefixMode && prefixMode !== "@") {
      setUserResults([]);
      setUserSearchError(null);
      return;
    }
    // 2026-12-13 連続スイープ 1541 #72: デバウンス待ちの間も旧クエリの
    // 候補を残さない (Enter・クリックで誤移動できるため即クリア)。
    setUserResults([]);
    setUserSearchError(null);
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(`/api/users/search?q=${encodeURIComponent(searchTerm)}`, { signal: controller.signal });
        if (!res.ok) {
          setUserResults([]);
          // 2026-12-10 連続スイープ 2341 #6: 429 等は無言にせず一行出す。
          setUserSearchError("検索が混み合っています。少し待ってください");
          return;
        }
        setUserSearchError(null);
        const data = await res.json();
        setUserResults(
          Array.isArray(data)
            ? data.slice(0, 5).map((u: any) => ({
                id: `user-${u.id}`,
                label: u.displayName,
                sub: `@${u.username}`,
                href: `/profile/${u.username}`,
                avatarUrl: u.avatarUrl,
                kind: "user" as SwitcherKind,
              }))
            : []
        );
      } catch (err) {
        // AbortError は無視(入力中の中間リクエストのキャンセル)
        // 2026-12-11 連続スイープ 0741 #8: Abort 以外の通信失敗は無言にせず
        // エラー行を出す。従来は素の catch {} で握りつぶされ、オフライン時に
        // 「見つかりませんでした」と誤表示された。
        if ((err as any)?.name !== "AbortError") {
          setUserSearchError("検索できませんでした。通信を確認してください");
        }
      }
    }, 150);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, searchTerm, prefixMode]);

  const staticItems: SwitcherItem[] = useMemo(
    () => [
      { id: "nav-home", label: "ホーム", href: "/home", icon: <Home size={16} /> },
      { id: "nav-explore", label: "話題を検索", href: "/explore", icon: <Compass size={16} /> },
      { id: "nav-notifications", label: "通知", href: "/notifications", icon: <Bell size={16} /> },
      { id: "nav-dm", label: "メッセージ", href: "/dm", icon: <Mail size={16} /> },
      { id: "nav-bookmarks", label: "ブックマーク", href: "/bookmarks", icon: <Bookmark size={16} /> },
      { id: "nav-live", label: "ライブ配信", href: "/live", icon: <Radio size={16} /> },
      { id: "nav-friends", label: "フレンド", href: "/friends", icon: <Users size={16} /> },
      { id: "nav-settings", label: "設定", href: "/settings", icon: <Settings size={16} /> },
      { id: "nav-discover", label: "サーバーを探す", href: "/servers/discover", icon: <Compass size={16} /> },
      {
        id: "nav-shortcuts",
        label: "ショートカット一覧を開く",
        icon: <Keyboard size={16} />,
        action: () => window.dispatchEvent(new CustomEvent("app:shortcuts-open")),
      },
    ].map((i) => ({ ...i, kind: "nav" as SwitcherKind })),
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
          kind: c.type === "voice" ? "voice" : "channel",
        });
      }
    }
    return items;
  }, [servers]);

  // D3: `*` プレフィックス用のサーバー一覧。
  const serverItems: SwitcherItem[] = useMemo(() => {
    return (Array.isArray(servers) ? servers : []).map((s: any) => ({
      id: `server-${s.id}`,
      label: s.name,
      sub: "サーバー",
      href: `/servers/${s.id}`,
      icon: <Compass size={16} />,
      keywords: s.name,
      kind: "server" as SwitcherKind,
    }));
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
        kind: "dm" as SwitcherKind,
      })),
    [conversations]
  );

  const q = searchTerm.toLowerCase();
  const matches = (i: SwitcherItem) => !q || (i.keywords || i.label).toLowerCase().includes(q);
  // 2026-12-12 連続スイープ 1541 #14: 「最近」に出す履歴行は下の
  // セクションから除く。従来は同じ項目が両方に出て、item.id キーの
  // ref Map が後勝ちで上書きされ、キーボード選択のスクロール追従が
  // 下の重複行へ飛んだ (履歴はクエリ空のときだけ表示)。
  const historyIdSet = new Set(!rawQuery ? history.map((h) => h.id) : []);
  const notInHistory = (i: SwitcherItem) => !historyIdSet.has(i.id);
  const filteredStatic = prefixMode ? [] : (q ? staticItems.filter((i) => i.label.toLowerCase().includes(q)) : staticItems).filter(notInHistory);
  const filteredChannels =
    prefixMode === "@" || prefixMode === "*"
      ? []
      : prefixMode === "!"
        ? channelItems.filter((i) => i.kind === "voice" && matches(i) && notInHistory(i)).slice(0, q ? 20 : 6)
        : prefixMode === "#"
          ? channelItems.filter((i) => i.kind !== "voice" && matches(i) && notInHistory(i)).slice(0, q ? 20 : 6)
          : q
            ? channelItems.filter((i) => (i.keywords || i.label).toLowerCase().includes(q) && notInHistory(i)).slice(0, 20)
            : channelItems.filter(notInHistory).slice(0, 6);
  const filteredDms =
    prefixMode && prefixMode !== "@"
      ? []
      : q
        ? dmItems.filter((i) => (i.keywords || i.label).toLowerCase().includes(q) && notInHistory(i)).slice(0, 20)
        : dmItems.filter(notInHistory).slice(0, 6);
  // 2026-12-12 連続スイープ 0741 #7: サーバー一覧も 20 件に切る。
  // 従来は無制限で、参加サーバー全件が描画されうる。
  const filteredServers = prefixMode === "*" ? serverItems.filter((i) => matches(i) && notInHistory(i)).slice(0, 20) : [];
  // D3: 履歴はクエリが空のときだけ「最近」に出す。
  const historyItems: SwitcherItem[] =
    !rawQuery && history.length > 0
      ? history
          // 1541 #14: 履歴内に同じ id が残っていても1行だけ出す
          // (ref Map のキー衝突を履歴内でも起こさない)。
          .filter((h, idx) => history.findIndex((x) => x.id === h.id) === idx)
          .map((h) => {
          // 2026-12-07 連続スイープ 2341 #26: 表示時に現在の項目と突き
          // 合わせ、改名後の最新ラベルを使う（存在しない行は上の effect で
          // 履歴自体から消えている。読込前は保存時のラベルのまま）。
          const current = [...serverItems, ...channelItems, ...dmItems, ...staticItems].find((i) => i.id === h.id);
          return {
            id: h.id,
            label: current?.label ?? h.label,
            sub: current?.sub ?? h.sub,
            href: h.href,
            avatarUrl: h.avatarUrl,
            kind: h.kind,
            icon:
              h.kind === "channel"
                ? <Hash size={16} />
                : h.kind === "voice"
                  ? <Volume2 size={16} />
                  : h.kind === "server"
                    ? <Compass size={16} />
                    : h.kind === "nav"
                      ? staticItems.find((s) => s.id === h.id)?.icon
                      : undefined,
            };
          })
      : [];

  const sections = [
    { title: "最近", items: historyItems },
    // 2026-11-28 日次 #8: プレフィックス絞り込みが #/!/* のときはユーザー欄を
    // 出さない（@ のときだけ出す。絞り込み無しのときは従来どおり出す）。
    { title: "ユーザー", items: prefixMode && prefixMode !== "@" ? [] : userResults.filter(notInHistory) },
    { title: "移動", items: filteredStatic },
    { title: "サーバー", items: filteredServers },
    { title: "サーバー・チャンネル", items: filteredChannels },
    { title: "ダイレクトメッセージ", items: filteredDms },
  ].filter((s) => s.items.length > 0);

  const flatItems = sections.flatMap((s) => s.items);
  // 2026-12-13 連続スイープ 2341 #38: id から現在の index を引く。
  // 項目が消えた場合は先頭にフォールバックする。
  const highlightIndex = highlightId ? flatItems.findIndex((i) => i.id === highlightId) : -1;
  const safeHighlight = highlightIndex >= 0 ? highlightIndex : 0;

  // D3: ハイライト行が一覧の外に出ないようスクロールで追従する。
  useEffect(() => {
    const el = itemRefs.current.get(flatItems[safeHighlight]?.id || "");
    el?.scrollIntoView({ block: "nearest" });
  }, [safeHighlight, flatItems]);

  const go = (item: SwitcherItem) => {
    setOpen(false);
    if (item.action) {
      item.action();
      return;
    }
    if (!item.href) return;
    // D3: 移動履歴に残す（localStorage、最大8件。アカウント別キー）。
    if (!HISTORY_KEY) {
      router.push(item.href);
      return;
    }
    try {
      const parsedPrev = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
      const prev: HistoryEntry[] = Array.isArray(parsedPrev) ? parsedPrev.filter(isValidHistoryEntry) : [];
      const next = [
        { id: item.id, label: item.label, sub: item.sub, href: item.href, kind: item.kind || "nav", avatarUrl: item.avatarUrl || null },
        ...prev.filter((h) => h.href !== item.href),
      ].slice(0, 8);
      localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
    } catch {}
    router.push(item.href);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    const max = Math.max(flatItems.length - 1, 0);
    const moveHighlight = (index: number) => {
      const clamped = Math.min(Math.max(index, 0), max);
      setHighlightId(flatItems[clamped]?.id ?? null);
    };
    if (e.key === "ArrowDown") {
      e.preventDefault();
      moveHighlight(safeHighlight + 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      moveHighlight(safeHighlight - 1);
    } else if (e.key === "Home") {
      e.preventDefault();
      moveHighlight(0);
    } else if (e.key === "End") {
      e.preventDefault();
      moveHighlight(max);
    } else if (e.key === "PageDown") {
      e.preventDefault();
      moveHighlight(safeHighlight + 10);
    } else if (e.key === "PageUp") {
      e.preventDefault();
      moveHighlight(safeHighlight - 10);
    } else if (e.key === "Enter") {
      // 2026-12-13 連続スイープ 0741 #40: IME 変換確定の Enter で
      // 移動しない (変換中は無視する)。
      if (e.nativeEvent.isComposing) return;
      e.preventDefault();
      if (flatItems[safeHighlight]) go(flatItems[safeHighlight]);
    }
  };

  if (!open) return null;

  let runningIndex = -1;

  return (
    <div data-quickswitcher className="modal-overlay fixed inset-0 bg-black/60 flex items-start justify-center pt-[12dvh] px-3 z-[90]" onClick={() => setOpen(false)}>
      <div className="modal-panel card w-full max-w-lg p-0 overflow-hidden flex flex-col max-h-[calc(100dvh-12dvh-1rem)]" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 px-4 py-3 border-b border-app">
          <Search size={16} className="text-muted shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setHighlightId(null);
              // 2026-12-13 連続スイープ 1541 #72: 入力した瞬間に旧候補を消す。
              setUserResults([]);
              setUserSearchError(null);
            }}
            onKeyDown={handleKeyDown}
            placeholder="サーバー・チャンネル・DM・ユーザーへ移動..."
            className="flex-1 bg-transparent outline-none text-sm"
          />
          <kbd className="text-[11px] text-muted border border-app rounded px-1.5 py-0.5 shrink-0">Esc</kbd>
        </div>
        <div className="max-h-[50dvh] min-h-0 overflow-y-auto overscroll-contain py-1">
          {userSearchError && searchTerm && (
            <div className="px-4 py-3 text-center text-sm text-red-400">{userSearchError}</div>
          )}
          {/* 2026-12-13 連続スイープ 2341 #37: サーバー／DM 一覧の
              取得失敗は無言にせず一行出す。 */}
          {listLoadError && (
            <div className="px-4 py-3 text-center text-sm text-red-400">
              サーバー／DMの一覧を読み込めませんでした。少し待ってから開き直してください
            </div>
          )}
          {flatItems.length === 0 && !userSearchError && !listLoadError && <div className="px-4 py-6 text-center text-sm text-muted">見つかりませんでした</div>}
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
                    ref={(el) => {
                      if (el) itemRefs.current.set(item.id, el);
                      else itemRefs.current.delete(item.id);
                    }}
                    onMouseEnter={() => setHighlightId(item.id)}
                    onClick={() => go(item)}
                    className={`w-full flex items-center gap-3 px-4 py-2 text-left text-sm transition-colors ${
                      index === safeHighlight ? "bg-tertiary" : "hover:bg-tertiary/60"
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
          <span className="hidden sm:inline"># チャンネル / @ ユーザー / ! ボイス / * サーバー</span>
        </div>
      </div>
    </div>
  );
}
