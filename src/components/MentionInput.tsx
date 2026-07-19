"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import { CHAT_COMMANDS, type ChatCommandMeta } from "@/lib/chatCommands";

type Suggestion = {
  id: string;
  username: string;
  displayName: string;
  avatarUrl?: string | null;
};

type EmojiSuggestion = {
  id: string;
  name: string;
  imageUrl: string;
  server?: { name: string } | null;
};

type MentionInputProps = {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  multiline?: boolean;
  rows?: number;
  maxLength?: number;
  className?: string;
  autoFocus?: boolean;
  onSubmit?: () => void;
};

const emojiFetcher = (url: string) => fetch(url).then((r) => r.json());

// 候補一覧のだいたいの最大高さ(上下どちらに開くか判定するための見積もり値)
const DROPDOWN_HEIGHT_ESTIMATE = 320;

function detectMention(text: string, cursor: number) {
  const before = text.slice(0, cursor);
  const match = before.match(/(?:^|\s)@([a-zA-Z0-9_]{0,20})$/);
  if (!match) return null;

  return {
    start: cursor - match[1].length - 1,
    query: match[1],
  };
}

// :name のように入力し始めた時点(0文字でも)でカスタム絵文字の候補を出すためのトリガー検出。
// 既存の @メンション と同じ「直前が空白か行頭」というルールに合わせている。
function detectEmojiTrigger(text: string, cursor: number) {
  const before = text.slice(0, cursor);
  const match = before.match(/(?:^|\s):([a-zA-Z0-9_]{0,20})$/);
  if (!match) return null;

  return {
    start: cursor - match[1].length - 1,
    query: match[1],
  };
}

// "/" ショートカットコマンド(Discordの/shrugなどを参考)のトリガー検出。
// メッセージの一番先頭で "/" を打ち始めた場合のみ候補を出す(Discordの挙動に合わせる)。
// スペースが入る = コマンド部分の入力が終わって引数を書き始めた合図なので、その時点で候補は閉じる。
function detectCommandTrigger(text: string, cursor: number) {
  const before = text.slice(0, cursor);
  const match = before.match(/^\/([a-zA-Z0-9]{0,20})$/);
  if (!match) return null;

  return {
    start: 0,
    query: match[1],
  };
}

export default function MentionInput({
  value,
  onChange,
  placeholder,
  multiline = false,
  rows = 3,
  maxLength,
  className,
  autoFocus,
  onSubmit,
}: MentionInputProps) {
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const activeMentionRef = useRef("");
  const listboxId = useId();

  // "mention" = @ユーザー検索, "emoji" = :カスタム絵文字, "command" = /ショートカットコマンド
  const [mode, setMode] = useState<"mention" | "emoji" | "command" | null>(null);
  const [query, setQuery] = useState<string | null>(null);
  const [triggerStart, setTriggerStart] = useState(-1);
  const [results, setResults] = useState<Suggestion[]>([]);
  const [loading, setLoading] = useState(false);
  const [highlight, setHighlight] = useState(0);
  // 候補一覧を入力欄の上/下どちらに開くか。デフォルトは上(SNS投稿欄など多くの場面でその方が自然)だが、
  // 投稿欄が画面上部にあるなど上に十分な余白が無い場合は下に開く。
  const [dropUp, setDropUp] = useState(true);

  // 自分が参加している全サーバーのカスタム絵文字。メッセージ入力のたびに取り直す必要はないのでSWRでキャッシュ共有。
  const { data: allEmojis } = useSWR<EmojiSuggestion[]>("/api/emojis", emojiFetcher);

  const closeDropdown = () => {
    activeMentionRef.current = "";
    setMode(null);
    setQuery(null);
    setTriggerStart(-1);
    setResults([]);
    setLoading(false);
  };

  const updateSuggestions = (text: string, cursor: number) => {
    const mention = detectMention(text, cursor);
    if (mention) {
      const mentionKey = `mention:${mention.start}:${mention.query}`;
      if (activeMentionRef.current !== mentionKey) {
        activeMentionRef.current = mentionKey;
        setResults([]);
        setLoading(false);
        setHighlight(0);
      }
      setMode("mention");
      setTriggerStart(mention.start);
      setQuery(mention.query);
      return;
    }

    const emoji = detectEmojiTrigger(text, cursor);
    if (emoji) {
      const emojiKey = `emoji:${emoji.start}:${emoji.query}`;
      if (activeMentionRef.current !== emojiKey) {
        activeMentionRef.current = emojiKey;
        setHighlight(0);
      }
      setMode("emoji");
      setTriggerStart(emoji.start);
      setQuery(emoji.query);
      return;
    }

    const command = detectCommandTrigger(text, cursor);
    if (command) {
      const commandKey = `command:${command.query}`;
      if (activeMentionRef.current !== commandKey) {
        activeMentionRef.current = commandKey;
        setHighlight(0);
      }
      setMode("command");
      setTriggerStart(command.start);
      setQuery(command.query);
      return;
    }

    closeDropdown();
  };

  const handleChange = (event: React.ChangeEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    const text = event.target.value;
    onChange(text);
    updateSuggestions(text, event.target.selectionStart ?? text.length);
  };

  const handleCursorChange = (event: React.SyntheticEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    const target = event.currentTarget;
    updateSuggestions(target.value, target.selectionStart ?? target.value.length);
  };

  // @メンション: サーバー検索(デバウンス付き)
  useEffect(() => {
    if (mode !== "mention" || !query) {
      if (mode !== "mention") setResults([]);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const response = await fetch(`/api/users/search?q=${encodeURIComponent(query)}`, {
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("ユーザー検索に失敗しました");
        const data = await response.json();
        setResults(Array.isArray(data) ? data.slice(0, 6) : []);
      } catch (error) {
        if (!(error instanceof DOMException && error.name === "AbortError")) {
          setResults([]);
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 150);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [mode, query]);

  // :絵文字 候補: 既に取得済みのサーバー絵文字一覧をクライアント側で前方一致フィルタするだけなので即時表示できる
  const emojiResults = useMemo(() => {
    if (mode !== "emoji" || query === null || !allEmojis?.length) return [];
    const q = query.toLowerCase();
    return allEmojis.filter((e) => e.name.toLowerCase().startsWith(q)).slice(0, 8);
  }, [mode, query, allEmojis]);

  // /コマンド 候補: ローカルの一覧を前方一致フィルタするだけ
  const commandResults = useMemo(() => {
    if (mode !== "command" || query === null) return [];
    const q = query.toLowerCase();
    return CHAT_COMMANDS.filter((c) => c.command.slice(1).toLowerCase().startsWith(q)).slice(0, 7);
  }, [mode, query]);

  const selectUser = (user: Suggestion) => {
    if (triggerStart < 0) return;

    const input = inputRef.current;
    const cursor = input?.selectionStart ?? value.length;
    const before = value.slice(0, triggerStart);
    const after = value.slice(cursor);
    const inserted = `@${user.username} `;
    onChange(`${before}${inserted}${after}`);
    closeDropdown();

    requestAnimationFrame(() => {
      const position = before.length + inserted.length;
      input?.focus();
      input?.setSelectionRange(position, position);
    });
  };

  const selectEmoji = (emoji: EmojiSuggestion) => {
    if (triggerStart < 0) return;

    const input = inputRef.current;
    const cursor = input?.selectionStart ?? value.length;
    const before = value.slice(0, triggerStart);
    const after = value.slice(cursor);
    const inserted = `:${emoji.name}: `;
    onChange(`${before}${inserted}${after}`);
    closeDropdown();

    requestAnimationFrame(() => {
      const position = before.length + inserted.length;
      input?.focus();
      input?.setSelectionRange(position, position);
    });
  };

  const selectCommand = (cmd: ChatCommandMeta) => {
    if (triggerStart < 0) return;

    const input = inputRef.current;
    const cursor = input?.selectionStart ?? value.length;
    const before = value.slice(0, triggerStart);
    const after = value.slice(cursor);
    const inserted = `${cmd.command} `;
    onChange(`${before}${inserted}${after}`);
    closeDropdown();

    requestAnimationFrame(() => {
      const position = before.length + inserted.length;
      input?.focus();
      input?.setSelectionRange(position, position);
    });
  };

  const mentionOpen = mode === "mention" && query !== null && query.length > 0 && (loading || results.length > 0);
  const emojiOpen = mode === "emoji" && query !== null && emojiResults.length > 0;
  const commandOpen = mode === "command" && query !== null && commandResults.length > 0;
  const open = mentionOpen || emojiOpen || commandOpen;
  const activeCount = mentionOpen ? results.length : emojiOpen ? emojiResults.length : commandResults.length;

  // 候補一覧を入力欄の上/下どちらに開くか判定する。
  // ツイート投稿欄のように画面上部にあり上の余白が足りない場合は下に開く。
  useEffect(() => {
    if (!open) return;
    const measure = () => {
      const el = wrapperRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const spaceAbove = rect.top;
      const spaceBelow = window.innerHeight - rect.bottom;
      setDropUp(spaceAbove >= DROPDOWN_HEIGHT_ESTIMATE || spaceAbove >= spaceBelow);
    };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [open]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    if (open) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        if (activeCount) setHighlight((current) => (current + 1) % activeCount);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        if (activeCount) setHighlight((current) => (current - 1 + activeCount) % activeCount);
        return;
      }
      if ((event.key === "Enter" || event.key === "Tab") && activeCount > 0) {
        event.preventDefault();
        if (mentionOpen) selectUser(results[highlight]);
        else if (emojiOpen) selectEmoji(emojiResults[highlight]);
        else selectCommand(commandResults[highlight]);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        closeDropdown();
        return;
      }
    }

    if (!multiline && event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      onSubmit?.();
      return;
    }

    if (multiline && (event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      onSubmit?.();
    }
  };

  useEffect(() => {
    const handleOutsideClick = (event: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(event.target as Node)) {
        closeDropdown();
      }
    };

    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, []);

  const sharedProps = {
    value,
    placeholder,
    maxLength,
    autoFocus,
    className: className || "input",
    onChange: handleChange,
    onClick: handleCursorChange,
    onKeyUp: handleCursorChange,
    onKeyDown: handleKeyDown,
    role: "combobox",
    "aria-autocomplete": "list" as const,
    "aria-expanded": open,
    "aria-controls": open ? listboxId : undefined,
    "aria-activedescendant":
      open
        ? mentionOpen
          ? (results[highlight] ? `${listboxId}-${results[highlight].id}` : undefined)
          : emojiOpen
          ? (emojiResults[highlight] ? `${listboxId}-${emojiResults[highlight].id}` : undefined)
          : (commandResults[highlight] ? `${listboxId}-${commandResults[highlight].command}` : undefined)
        : undefined,
  };

  const dropdownPositionClass = dropUp ? "bottom-full mb-1" : "top-full mt-1";

  return (
    <div className="relative flex-1 min-w-0" ref={wrapperRef}>
      {multiline ? (
        <textarea ref={inputRef as React.RefObject<HTMLTextAreaElement>} rows={rows} {...sharedProps} />
      ) : (
        <input ref={inputRef as React.RefObject<HTMLInputElement>} type="text" {...sharedProps} />
      )}
      {mentionOpen && (
        <div
          id={listboxId}
          role="listbox"
          className={`absolute ${dropdownPositionClass} left-0 w-72 max-w-[90vw] bg-secondary border border-app rounded-lg shadow-xl overflow-hidden z-50`}
        >
          {loading && results.length === 0 && (
            <div className="px-3 py-2 text-xs text-muted">検索中...</div>
          )}
          {results.map((user, index) => (
            <button
              id={`${listboxId}-${user.id}`}
              key={user.id}
              type="button"
              role="option"
              aria-selected={index === highlight}
              onMouseDown={(event) => {
                event.preventDefault();
                selectUser(user);
              }}
              onMouseEnter={() => setHighlight(index)}
              className={`w-full flex items-center gap-2 px-3 py-2 text-left text-sm transition-colors ${
                index === highlight ? "bg-tertiary" : "hover:bg-tertiary/60"
              }`}
            >
              <div className="w-6 h-6 rounded-full accent-bg flex items-center justify-center text-white text-[10px] font-bold shrink-0 overflow-hidden">
                {user.avatarUrl ? (
                  <img src={user.avatarUrl} className="w-full h-full object-cover" alt="" />
                ) : (
                  user.displayName?.[0]
                )}
              </div>
              <div className="min-w-0">
                <div className="truncate font-medium leading-tight">{user.displayName}</div>
                <div className="truncate text-xs text-muted leading-tight">@{user.username}</div>
              </div>
            </button>
          ))}
        </div>
      )}
      {emojiOpen && (
        <div
          id={listboxId}
          role="listbox"
          className={`absolute ${dropdownPositionClass} left-0 w-64 max-w-[90vw] bg-secondary border border-app rounded-lg shadow-xl overflow-hidden z-50`}
        >
          {emojiResults.map((emoji, index) => (
            <button
              id={`${listboxId}-${emoji.id}`}
              key={emoji.id}
              type="button"
              role="option"
              aria-selected={index === highlight}
              onMouseDown={(event) => {
                event.preventDefault();
                selectEmoji(emoji);
              }}
              onMouseEnter={() => setHighlight(index)}
              className={`w-full flex items-center gap-2 px-3 py-2 text-left text-sm transition-colors ${
                index === highlight ? "bg-tertiary" : "hover:bg-tertiary/60"
              }`}
            >
              <img src={emoji.imageUrl} className="w-6 h-6 object-contain shrink-0" alt={emoji.name} />
              <div className="min-w-0">
                <div className="truncate font-medium leading-tight">:{emoji.name}:</div>
                {emoji.server?.name && (
                  <div className="truncate text-xs text-muted leading-tight">{emoji.server.name}</div>
                )}
              </div>
            </button>
          ))}
        </div>
      )}
      {commandOpen && (
        <div
          id={listboxId}
          role="listbox"
          className={`absolute ${dropdownPositionClass} left-0 w-80 max-w-[92vw] bg-secondary border border-app rounded-lg shadow-xl overflow-hidden z-50`}
        >
          {commandResults.map((cmd, index) => (
            <button
              id={`${listboxId}-${cmd.command}`}
              key={cmd.command}
              type="button"
              role="option"
              aria-selected={index === highlight}
              onMouseDown={(event) => {
                event.preventDefault();
                selectCommand(cmd);
              }}
              onMouseEnter={() => setHighlight(index)}
              className={`w-full flex items-center gap-2.5 px-3 py-2 text-left text-sm transition-colors ${
                index === highlight ? "bg-tertiary" : "hover:bg-tertiary/60"
              }`}
            >
              <span className="text-xs font-mono accent shrink-0 min-w-[6.5rem] truncate">{cmd.usage}</span>
              <span className="text-xs text-muted truncate">{cmd.description}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
